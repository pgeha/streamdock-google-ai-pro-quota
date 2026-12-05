const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeHttpError, resolveProxyUrl } = require('./httpClient');

const AGY_USAGE_ARGS = ['-p', '/usage', '--output-format', 'json'];
const EPOCH_THRESHOLD_MS = 86400000;

/**
 * Resolve the official Antigravity CLI (`agy`) binary path.
 * @param {string} [customPath]
 * @returns {string}
 */
function resolveAgyBinary(customPath) {
    const trimmed = String(customPath || '').trim();
    if (trimmed && fs.existsSync(trimmed)) {
        return trimmed;
    }

    if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
        const winDefault = path.join(localAppData, 'agy', 'bin', 'agy.exe');
        if (fs.existsSync(winDefault)) return winDefault;
    } else {
        const unixDefault = path.join(os.homedir(), '.local', 'bin', 'agy');
        if (fs.existsSync(unixDefault)) return unixDefault;
    }

    return 'agy';
}

function emptyWindow() {
    return {
        available: false,
        usedPct: null,
        remainingPct: null,
        resetSeconds: null,
        refreshesAt: null
    };
}

function parseBucket(bucket, nowMs) {
    if (!bucket || typeof bucket !== 'object') return emptyWindow();
    const frac = Number(bucket.remaining_fraction);
    if (!Number.isFinite(frac)) return emptyWindow();

    const clamped = Math.max(0, Math.min(1, frac));
    const remainingPct = Math.round(clamped * 100);
    const usedPct = Number(((1 - clamped) * 100).toFixed(1));

    let resetSeconds = null;
    let refreshesAt = null;
    if (typeof bucket.reset_time === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(bucket.reset_time)) {
        const ts = Date.parse(bucket.reset_time);
        if (Number.isFinite(ts) && ts > EPOCH_THRESHOLD_MS) {
            resetSeconds = Math.max(0, Math.round((ts - nowMs) / 1000));
            refreshesAt = bucket.reset_time;
        }
    }

    return {
        available: true,
        usedPct,
        remainingPct,
        resetSeconds,
        refreshesAt
    };
}

function matchGroupKey(group) {
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    const hasGeminiId = buckets.some((b) => /^gemini-/i.test(String(b?.id || '')));
    if (hasGeminiId || /gemini/i.test(String(group?.name || ''))) return 'gemini';

    const has3pId = buckets.some((b) => /^3p-/i.test(String(b?.id || '')));
    if (has3pId || /claude|gpt|3p/i.test(String(group?.name || ''))) return '3p';

    return null;
}

/**
 * Parse stdout from `agy -p "/usage" --output-format json`.
 * @param {string} stdout
 * @param {number} [nowMs]
 */
function parseAgyUsageOutput(stdout, nowMs = Date.now()) {
    const raw = String(stdout || '').trim();
    if (!raw) {
        throw makeHttpError({ code: 'CLI_ERR', message: 'agy /usage 未返回任何输出' });
    }

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        const firstBrace = raw.indexOf('{');
        const lastBrace = raw.lastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace) {
            try {
                parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1));
            } catch {
                parsed = null;
            }
        }
    }

    if (!parsed || typeof parsed !== 'object') {
        throw makeHttpError({ code: 'PARSE_ERR', message: 'agy /usage 输出无法解析为 JSON' });
    }

    if (parsed.status && parsed.status !== 'SUCCESS') {
        const errText = String(parsed.error || parsed.response || `agy 状态异常: ${parsed.status}`);
        if (/auth|login|sign\s*in|credential/i.test(errText)) {
            throw makeHttpError({ code: 'AUTH_ERR', message: `agy 未登录: ${errText}` });
        }
        throw makeHttpError({ code: 'CLI_ERR', message: errText });
    }

    const groups = parsed.command?.data?.groups;
    if (!Array.isArray(groups) || groups.length === 0) {
        throw makeHttpError({ code: 'NO_DATA', message: 'agy /usage 未返回任何模型配额分组' });
    }

    const resultGroups = {
        gemini: { label: 'Gemini', fiveHour: emptyWindow(), weekly: emptyWindow() },
        '3p': { label: 'Claude/GPT', fiveHour: emptyWindow(), weekly: emptyWindow() }
    };

    for (const grp of groups) {
        const key = matchGroupKey(grp);
        if (!key) continue;
        const buckets = Array.isArray(grp.buckets) ? grp.buckets : [];
        for (const b of buckets) {
            const win = String(b?.window || '').toLowerCase();
            const id = String(b?.id || '').toLowerCase();
            if (win === '5h' || /-5h$/i.test(id)) {
                resultGroups[key].fiveHour = parseBucket(b, nowMs);
            } else if (win === 'weekly' || /-weekly$/i.test(id)) {
                resultGroups[key].weekly = parseBucket(b, nowMs);
            }
        }
    }

    const anyAvailable =
        resultGroups.gemini.fiveHour.available ||
        resultGroups.gemini.weekly.available ||
        resultGroups['3p'].fiveHour.available ||
        resultGroups['3p'].weekly.available;

    if (!anyAvailable) {
        throw makeHttpError({ code: 'NO_DATA', message: 'agy /usage 未返回可用的 5H 或周限额数据' });
    }

    return {
        groups: resultGroups,
        rawGroupsCount: groups.length
    };
}

function runExecFile(execFileFn, bin, args, options) {
    return new Promise((resolve, reject) => {
        execFileFn(bin, args, options, (err, stdout, stderr) => {
            if (err) {
                err.stdout = stdout;
                err.stderr = stderr;
                reject(err);
                return;
            }
            resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        });
    });
}

function quoteVbsString(str) {
    return `"${String(str).replace(/"/g, '""')}"`;
}

function quoteCmdArg(str) {
    return `"${String(str).replace(/"/g, '\\"')}"`;
}

function buildHiddenCmdLine(agyBin, args, outFile, errFile) {
    const inner = `${quoteCmdArg(agyBin)} ${args.map(quoteCmdArg).join(' ')} > ${quoteCmdArg(outFile)} 2> ${quoteCmdArg(errFile)}`;
    return `cmd.exe /d /s /c "${inner}"`;
}

function buildVbsWrapperScript(cmdLine) {
    return `Dim sh, rc\r\nSet sh = CreateObject("WScript.Shell")\r\nrc = sh.Run(${quoteVbsString(cmdLine)}, 0, True)\r\nWScript.Quit rc\r\n`;
}

function safeUnlink(filePath) {
    try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
        // Ignore temp cleanup failures
    }
}

/**
 * Execute `agy` inside an already-hidden Windows console via GUI `wscript.exe`
 * so child processes spawned by `agy.exe` inherit SW_HIDE and never flash a window.
 */
async function runAgyHiddenWindows(agyBin, args, { env, timeout = 20000 }) {
    if (path.isAbsolute(agyBin) && !fs.existsSync(agyBin)) {
        const err = new Error(`Binary not found: ${agyBin}`);
        err.code = 'ENOENT';
        throw err;
    }

    const tmpDir = os.tmpdir();
    const id = `sd-agy-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const vbsFile = path.join(tmpDir, `${id}.vbs`);
    const outFile = path.join(tmpDir, `${id}.out`);
    const errFile = path.join(tmpDir, `${id}.err`);

    const cmdLine = buildHiddenCmdLine(agyBin, args, outFile, errFile);
    fs.writeFileSync(vbsFile, buildVbsWrapperScript(cmdLine), 'utf8');

    try {
        try {
            await runExecFile(execFile, 'wscript.exe', ['//B', '//Nologo', vbsFile], {
                timeout,
                windowsHide: true,
                stdio: 'ignore',
                env,
                cwd: tmpDir
            });
        } catch (wshErr) {
            const stdout = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
            const stderr = fs.existsSync(errFile) ? fs.readFileSync(errFile, 'utf8') : '';

            // If WSH itself is unavailable or disabled by policy and nothing ran, fall back cleanly
            const nothingProduced = !stdout.trim() && !stderr.trim();
            if (nothingProduced && (wshErr.code === 'ENOENT' || /disabled|access|wscript/i.test(String(wshErr.message || '')))) {
                return await runExecFile(execFile, agyBin, args, {
                    timeout,
                    windowsHide: true,
                    maxBuffer: 2 * 1024 * 1024,
                    env,
                    cwd: tmpDir
                });
            }

            if (wshErr.code === 9009) {
                const notFoundErr = new Error('agy command not found');
                notFoundErr.code = 'ENOENT';
                throw notFoundErr;
            }

            wshErr.stdout = stdout;
            wshErr.stderr = stderr;
            throw wshErr;
        }

        const stdout = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
        const stderr = fs.existsSync(errFile) ? fs.readFileSync(errFile, 'utf8') : '';
        return { stdout, stderr };
    } finally {
        safeUnlink(vbsFile);
        safeUnlink(outFile);
        safeUnlink(errFile);
    }
}

/**
 * Fetch real-time Antigravity quota snapshot via official `agy -p "/usage" --output-format json`.
 * @param {object} config
 * @param {{ nowMs?: number, execFile?: Function }} [opts]
 */
async function fetchAntigravityQuota(config = {}, opts = {}) {
    const nowMs = opts.nowMs || Date.now();
    const startedMs = Date.now();
    const execFileFn = opts.execFile || execFile;
    const agyBin = resolveAgyBinary(config.agyPath);

    const env = Object.assign({}, process.env);
    const proxy = resolveProxyUrl(config.proxyUrl);
    if (proxy) {
        env.HTTPS_PROXY = proxy;
        env.HTTP_PROXY = proxy;
        env.https_proxy = proxy;
        env.http_proxy = proxy;
    }

    let output;
    try {
        if (!opts.execFile && process.platform === 'win32') {
            output = await runAgyHiddenWindows(agyBin, AGY_USAGE_ARGS, {
                env,
                timeout: 20000
            });
        } else {
            output = await runExecFile(execFileFn, agyBin, AGY_USAGE_ARGS, {
                timeout: 20000,
                windowsHide: true,
                maxBuffer: 2 * 1024 * 1024,
                env,
                cwd: os.tmpdir()
            });
        }
    } catch (err) {
        if (err.code === 'ENOENT') {
            throw makeHttpError({ code: 'NO_AGY', message: '未找到 agy CLI，请先安装或填写 agy.exe 路径' });
        }
        if (err.killed || err.code === 'ETIMEDOUT') {
            throw makeHttpError({ code: 'TIMEOUT', message: 'agy /usage 查询超时，请检查网络或代理设置' });
        }
        const combined = `${err.stderr || ''}\n${err.stdout || ''}\n${err.message || ''}`;
        if (/auth|login|sign\s*in|unauthenticated/i.test(combined)) {
            throw makeHttpError({ code: 'AUTH_ERR', message: 'agy 尚未登录，请在终端运行 agy 完成登录' });
        }
        throw makeHttpError({ code: 'CLI_ERR', message: `agy 执行失败: ${(err.stderr || err.message || '').trim().slice(0, 200)}` });
    }

    const parsed = parseAgyUsageOutput(output.stdout, nowMs);
    const preferredKey = config.agyGroup === '3p' ? '3p' : 'gemini';
    const selectedGroup = parsed.groups[preferredKey] || parsed.groups.gemini;

    return {
        ok: true,
        isDemo: false,
        source: 'antigravity_cli',
        planName: 'Antigravity',
        groups: parsed.groups,
        fiveHour: selectedGroup.fiveHour,
        weekly: selectedGroup.weekly,
        updatedAt: nowMs,
        latencyMs: Math.max(1, Date.now() - startedMs),
        sourceNote: 'Antigravity CLI (agy /usage)'
    };
}

module.exports = {
    AGY_USAGE_ARGS,
    resolveAgyBinary,
    parseAgyUsageOutput,
    quoteVbsString,
    buildHiddenCmdLine,
    buildVbsWrapperScript,
    fetchAntigravityQuota
};
