const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const {
    parseAgyUsageOutput,
    quoteVbsString,
    buildHiddenCmdLine,
    buildVbsWrapperScript,
    fetchAntigravityQuota
} = require('../src/antigravityCliClient');
const {
    DEFAULT_CONFIG,
    DEFAULT_QUERY_SIGNATURE,
    normalizeCookieInput,
    parseUsageResponse,
    formatQuotaError,
    fetchQuotaSnapshot
} = require('../src/geminiWebClient');
const {
    renderVariantSvg,
    formatDuration
} = require('../src/svgRenderer');

const rootDir = path.resolve(__dirname, '../..');

function verifyManifestAndLocales() {
    const manifestPath = path.join(rootDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.strictEqual(manifest.SDKVersion, 3, 'SDKVersion must be 3');
    assert.strictEqual(manifest.Nodejs.Version, '20', 'Nodejs.Version must be 20');
    assert.strictEqual(manifest.Actions.length, 2, 'Must have 2 actions (fiveh, weekly)');

    const indexJs = fs.readFileSync(path.join(rootDir, 'plugin', 'index.js'), 'utf8');
    assert(fs.existsSync(path.join(rootDir, manifest.Icon)), `Missing icon ${manifest.Icon}`);

    const langFiles = [
        'zh_CN.json', 'zh_HK.json', 'en.json', 'de.json', 'el.json',
        'es.json', 'fr.json', 'it.json', 'ja.json', 'ko.json',
        'pl.json', 'pt.json', 'ru.json', 'tr.json'
    ];

    for (const action of manifest.Actions) {
        const lastSeg = action.UUID.split('.').pop();
        assert(indexJs.includes(`plugin.${lastSeg}`), `plugin.${lastSeg} missing in plugin/index.js`);
        assert(fs.existsSync(path.join(rootDir, action.PropertyInspectorPath)), `Missing PI ${action.PropertyInspectorPath}`);
        assert(fs.existsSync(path.join(rootDir, action.Icon)), `Missing action icon ${action.Icon}`);
        for (const st of action.States || []) {
            if (st.Image) assert(fs.existsSync(path.join(rootDir, st.Image)), `Missing state image ${st.Image}`);
        }
    }

    for (const lf of langFiles) {
        const lpath = path.join(rootDir, lf);
        assert(fs.existsSync(lpath), `Missing language file ${lf}`);
        const data = JSON.parse(fs.readFileSync(lpath, 'utf8'));
        for (const action of manifest.Actions) {
            assert(data[action.UUID] && data[action.UUID].Name, `${lf} missing action ${action.UUID}`);
        }
    }
    assert.strictEqual(DEFAULT_CONFIG.configVersion, 3, 'DEFAULT_CONFIG.configVersion must be 3');
    assert.strictEqual(DEFAULT_CONFIG.refreshIntervalSec, 0, 'Default must be manual-only refresh (0)');
    const backendSrc = fs.readFileSync(path.join(rootDir, 'plugin', 'index.js'), 'utf8');
    const piSrc = fs.readFileSync(path.join(rootDir, 'propertyInspector', 'shared', 'quota-pi.js'), 'utf8');
    assert(!backendSrc.includes('refreshIntervalSec) || 300'), 'Backend must not coerce 0 refreshIntervalSec to 300');
    assert(!piSrc.includes('refreshIntervalSec || 300'), 'PI must not coerce 0 refreshIntervalSec to 300');

    console.log('[PASS] Manifest, icons, PI paths, manual-only defaults, and all 14 language files verified.');
}

async function verifyAntigravityCliParsingAndClient() {
    const nowMs = Date.parse('2026-12-05T09:13:00Z');
    const agyFixture = JSON.stringify({
        conversation_id: '',
        status: 'SUCCESS',
        response: '...',
        duration_seconds: 0,
        num_turns: 0,
        usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
        command: {
            name: 'usage',
            data: {
                groups: [
                    {
                        name: 'Gemini Models',
                        buckets: [
                            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.832064, reset_time: '2026-12-08T10:14:07Z' },
                            { id: 'gemini-5h', window: '5h', remaining_fraction: 0.934567, reset_time: '2026-12-05T11:25:30Z' }
                        ]
                    },
                    {
                        name: 'Claude and GPT models',
                        buckets: [
                            { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
                            { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
                        ]
                    }
                ]
            }
        }
    });

    const parsed = parseAgyUsageOutput(agyFixture, nowMs);
    assert.strictEqual(parsed.groups.gemini.fiveHour.remainingPct, 93);
    assert.strictEqual(parsed.groups.gemini.fiveHour.usedPct, 6.5);
    assert.strictEqual(parsed.groups.gemini.fiveHour.resetSeconds, 7950);
    assert.strictEqual(parsed.groups.gemini.weekly.remainingPct, 83);
    assert(parsed.groups.gemini.weekly.resetSeconds > 3 * 86400);

    // 1970-01-01T00:00:00Z placeholder must normalize to resetSeconds: null
    assert.strictEqual(parsed.groups['3p'].fiveHour.remainingPct, 100);
    assert.strictEqual(parsed.groups['3p'].fiveHour.resetSeconds, null);
    assert.strictEqual(parsed.groups['3p'].weekly.remainingPct, 100);
    assert.strictEqual(parsed.groups['3p'].weekly.resetSeconds, null);

    // Auth error status handling
    assert.throws(
        () => parseAgyUsageOutput(JSON.stringify({ status: 'ERROR', error: 'authentication required' }), nowMs),
        (e) => e.code === 'AUTH_ERR'
    );

    // Mocked execFile end-to-end test via fetchQuotaSnapshot
    const mockExecFile = (bin, args, opts, cb) => {
        assert.deepStrictEqual(args, ['-p', '/usage', '--output-format', 'json']);
        assert.strictEqual(opts.windowsHide, true);
        assert.strictEqual(opts.env.HTTPS_PROXY, 'http://127.0.0.1:7890');
        cb(null, agyFixture, '');
    };

    const snap = await fetchQuotaSnapshot({
        mode: 'antigravity_cli',
        agyGroup: 'gemini',
        proxyUrl: '127.0.0.1:7890'
    }, { nowMs, execFile: mockExecFile });

    assert.strictEqual(snap.ok, true);
    assert.strictEqual(snap.source, 'antigravity_cli');
    assert.strictEqual(snap.fiveHour.remainingPct, 93);
    assert.strictEqual(snap.weekly.remainingPct, 83);
    assert.strictEqual(snap.groups['3p'].fiveHour.remainingPct, 100);

    // ENOENT handling
    await assert.rejects(
        () => fetchAntigravityQuota({}, {
            execFile: (_b, _a, _o, cb) => {
                const err = new Error('spawn ENOENT');
                err.code = 'ENOENT';
                cb(err, '', '');
            }
        }),
        (e) => e.code === 'NO_AGY'
    );
    assert.strictEqual(formatQuotaError({ code: 'NO_AGY', message: 'missing' }).errorCode, 'NO AGY');

    // Verify VBS hidden-console wrapper escaping
    assert.strictEqual(quoteVbsString('a"b'), '"a""b"');
    const cmdLine = buildHiddenCmdLine('C:\\Program Files\\agy\\agy.exe', ['-p', '/usage', '--output-format', 'json'], 'C:\\temp\\a.out', 'C:\\temp\\a.err');
    assert(cmdLine.startsWith('cmd.exe /d /s /c "') && cmdLine.endsWith('"'));
    const vbs = buildVbsWrapperScript(cmdLine);
    assert(vbs.includes('CreateObject("WScript.Shell")'));
    assert(vbs.includes(', 0, True)'));
    assert(vbs.includes('WScript.Quit rc'));

    console.log('[PASS] Antigravity CLI (/usage JSON) parsing, VBS hidden wrapper, proxy env, group mapping, and error handling verified.');
}

function verifyCookieNormalization() {
    assert.strictEqual(
        normalizeCookieInput('__Secure-1PSID=abc; __Secure-1PSIDTS=xyz'),
        '__Secure-1PSID=abc; __Secure-1PSIDTS=xyz'
    );
    assert.strictEqual(
        normalizeCookieInput('Cookie: __Secure-1PSID=abc; SID=123\r\n'),
        '__Secure-1PSID=abc; SID=123'
    );
    const curlBashB = `curl 'https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery' \\
      -H 'accept: application/json' \\
      -b '__Secure-1PSID=bash_b; __Secure-1PSIDTS=ts_b'`;
    assert.strictEqual(normalizeCookieInput(curlBashB), '__Secure-1PSID=bash_b; __Secure-1PSIDTS=ts_b');

    const curlBashH = `curl 'https://gemini.google.com/usage' -H 'cookie: __Secure-1PSID=bash_h; SID=s1' -H 'referer: https://gemini.google.com/usage'`;
    assert.strictEqual(normalizeCookieInput(curlBashH), '__Secure-1PSID=bash_h; SID=s1');

    const curlCmd = `curl ^"https://gemini.google.com/usage^" ^\r\n  -H ^"cookie: __Secure-1PSID=cmd_1; SID=cmd_2^"`;
    assert.strictEqual(normalizeCookieInput(curlCmd), '__Secure-1PSID=cmd_1; SID=cmd_2');

    const fetchSnippet = `fetch("https://gemini.google.com/usage", { "headers": { "cookie": "__Secure-1PSID=fetch_1; SID=fetch_2" } });`;
    assert.strictEqual(normalizeCookieInput(fetchSnippet), '__Secure-1PSID=fetch_1; SID=fetch_2');

    console.log('[PASS] Cookie/cURL/fetch normalization verified.');
}

async function verifyGeminiWebParsingAndClient() {
    const nowMs = Date.parse('2026-10-15T01:43:53.558Z');
    const xssiFixture = `)]}'
[{"data":{"viewer":{"rpcs":{"getUsageInfo":{"subscriptionTier":"TIER1","pools":[
  {"poolType":"GXU_FIVE_HOURLY","percentageUsed":0.24,
   "gxu":{"windowRefreshesAt":"2026-10-15T05:43:53.558200Z"}},
  {"poolType":"GXU_WEEKLY","percentageUsed":0.01786011,
   "gxu":{"windowRefreshesAt":"2026-10-21T04:43:53.558273Z"}}
]}}}},"errors":[{"message":"Unrelated upsell unavailable"}]}]`;

    const parsed = parseUsageResponse(200, xssiFixture, nowMs);
    assert.strictEqual(parsed.planName, 'Google AI Pro');
    assert.strictEqual(parsed.fiveHour.remainingPct, 76);
    assert.strictEqual(parsed.weekly.remainingPct, 98);

    const mockHttp = {
        async requestText(url, opts) {
            assert(url.includes(encodeURIComponent(DEFAULT_QUERY_SIGNATURE)));
            assert.strictEqual(opts.headers.Cookie, '__Secure-1PSID=test_sid');
            return { status: 200, headers: {}, rawBody: xssiFixture };
        }
    };

    const liveSnap = await fetchQuotaSnapshot({
        mode: 'gemini_web',
        cookie: 'Cookie: __Secure-1PSID=test_sid'
    }, { nowMs, http: mockHttp });
    assert.strictEqual(liveSnap.ok, true);
    assert.strictEqual(liveSnap.source, 'gemini_web');

    const demoSnap = await fetchQuotaSnapshot({ mode: 'demo' }, { manual: true, nowMs });
    assert.strictEqual(demoSnap.ok, true);
    assert.strictEqual(demoSnap.isDemo, true);
    assert(demoSnap.groups && demoSnap.groups.gemini && demoSnap.groups['3p']);

    console.log('[PASS] Gemini web GraphQL & demo mode verified.');
}

function assertSvgTiny12(dataUri, label) {
    assert(dataUri.startsWith('data:image/svg+xml;charset=utf8,'), `${label}: missing SVG data URI prefix`);
    const encoded = dataUri.slice('data:image/svg+xml;charset=utf8,'.length);
    assert(!encoded.includes('#'), `${label}: raw # found in encoded URI`);
    const svg = decodeURIComponent(encoded);
    assert(svg.startsWith('<svg ') && svg.endsWith('</svg>'), `${label}: invalid root svg tags`);

    const forbidden = ['<style', 'class=', '<filter', 'filter=', '<clipPath', '<mask', '<foreignObject', '<script'];
    for (const token of forbidden) {
        assert(!svg.includes(token), `${label}: forbidden SVG Tiny 1.2 feature "${token}"`);
    }
    assert(!/#[0-9a-fA-F]{3,8}/.test(svg), `${label}: hex color found, must use rgb(...)`);
    return svg;
}

function verifySvgRenderersAndGeneratePreview() {
    assert.strictEqual(formatDuration(45), '45s');
    assert.strictEqual(formatDuration(2700), '45m');
    assert.strictEqual(formatDuration(4 * 3600 + 12 * 60), '4h12m');
    assert.strictEqual(formatDuration(3 * 86400 + 6 * 3600), '3d06h');

    const states = [
        {
            label: 'Antigravity Gemini (93% / 83%)',
            state: {
                ok: true, isDemo: false, activeGroup: 'gemini', updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 93, resetSeconds: 7950 },
                weekly: { available: true, remainingPct: 83, resetSeconds: 262800 }
            }
        },
        {
            label: 'Antigravity Claude/GPT (100% / 100%, no reset)',
            state: {
                ok: true, isDemo: false, activeGroup: '3p', updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 100, resetSeconds: null },
                weekly: { available: true, remainingPct: 100, resetSeconds: null }
            }
        },
        {
            label: 'Warning Demo (34% / 42%)',
            state: {
                ok: true, isDemo: true, activeGroup: 'gemini', updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 34, resetSeconds: 3200 },
                weekly: { available: true, remainingPct: 42, resetSeconds: 180000 }
            }
        },
        {
            label: 'Critical (8% / 15%)',
            state: {
                ok: true, isDemo: false, activeGroup: 'gemini', updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 8, resetSeconds: 900 },
                weekly: { available: true, remainingPct: 15, resetSeconds: 90000 }
            }
        },
        {
            label: 'Syncing',
            state: { ok: true, syncing: true, activeGroup: 'gemini', fiveHour: { remainingPct: 93 }, weekly: { remainingPct: 83 } }
        },
        {
            label: 'Error (NO AGY)',
            state: { ok: false, errorCode: 'NO AGY', activeGroup: 'gemini', errorMessage: 'Missing agy' }
        }
    ];

    const sizes = [[144, 144], [112, 112], [200, 200]];
    const variants = ['fiveh', 'weekly'];
    const previewRows = [];

    for (const s of states) {
        const cards = [];
        for (const v of variants) {
            for (const [w, h] of sizes) {
                const uri = renderVariantSvg(v, s.state, w, h);
                const svg = assertSvgTiny12(uri, `${v}-${w}x${h}-${s.label}`);
                if (s.state.ok && !s.state.syncing) {
                    assert(!svg.includes('>LIVE<'), `${v}: should not render LIVE badge`);
                    assert(!/>\d{2}:\d{2}</.test(svg), `${v}: should not render sync clock HH:MM`);
                    assert(svg.includes('>RST '), `${v}: missing RST reset countdown`);
                    const expectedTitle = s.state.isDemo
                        ? (s.state.activeGroup === '3p'
                            ? (v === 'weekly' ? '3P WK DEMO' : '3P 5H DEMO')
                            : (v === 'weekly' ? 'WK DEMO' : '5H DEMO'))
                        : (s.state.activeGroup === '3p'
                            ? (v === 'weekly' ? '3P WK' : '3P 5H')
                            : (v === 'weekly' ? 'WK QUOTA' : '5H QUOTA'));
                    assert(svg.includes(expectedTitle), `${v}: missing ${expectedTitle} label`);
                }
                if (w === 144 && h === 144) {
                    const label = v === 'fiveh' ? '5H QUOTA (5小时限额)' : 'WK QUOTA (周限额)';
                    cards.push(`<div class="card"><div class="tag">${label}</div>${svg}</div>`);
                }
            }
        }
        previewRows.push(`<div class="row"><h3>${s.label}</h3><div class="grid">${cards.join('')}</div></div>`);
    }

    const previewHtml = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>StreamDock Google AI Pro — Antigravity UI</title>
<style>
body{background:#090b10;color:#e2e8f0;font-family:Arial,sans-serif;padding:24px;}
h1{font-size:20px;margin-bottom:16px;}
h3{font-size:14px;color:#94a3b8;margin:18px 0 8px;}
.grid{display:flex;gap:20px;flex-wrap:wrap;}
.card{background:#111827;border:1px solid #334155;border-radius:14px;padding:12px;display:flex;flex-direction:column;align-items:center;gap:8px;}
.tag{font-size:11px;font-weight:bold;color:#60a5fa;letter-spacing:1px;}
</style></head><body>
<h1>StreamDock Google AI Pro Quota — Antigravity CLI 双键预览 (144×144)</h1>
${previewRows.join('\n')}
</body></html>`;

    fs.writeFileSync(path.join(__dirname, 'ui-preview.html'), previewHtml, 'utf8');
    console.log('[PASS] Both 5H and Weekly SVG renderers passed SVG Tiny 1.2 checks across Gemini & 3P groups.');
}

(async () => {
    verifyManifestAndLocales();
    await verifyAntigravityCliParsingAndClient();
    verifyCookieNormalization();
    await verifyGeminiWebParsingAndClient();
    verifySvgRenderersAndGeneratePreview();
    console.log('ALL VERIFICATION TESTS PASSED.');
})().catch((err) => {
    console.error('VERIFICATION FAILED:', err);
    process.exit(1);
});
