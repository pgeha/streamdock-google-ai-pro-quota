const { requestText, makeHttpError } = require('./httpClient');
const { fetchAntigravityQuota } = require('./antigravityCliClient');

const USAGE_PAGE_URL = 'https://gemini.google.com/usage';
const GRAPHQL_ENDPOINT = 'https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery';
const DEFAULT_QUERY_SIGNATURE = '2/dWbCvkVB0X16r9NPnxifeOAAqdCqMf0xeWvau9yPy7g=';
const QUERY_VARIABLES = JSON.stringify({
    g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
    workspaceRequest: { recommendationsForSurfaceRequests: [] }
});
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_CONFIG = {
    configVersion: 3,
    mode: 'antigravity_cli', // 'antigravity_cli' | 'gemini_web' | 'demo'
    agyPath: '',
    agyGroup: 'gemini',      // 'gemini' | '3p'
    cookie: '',
    proxyUrl: '',
    refreshIntervalSec: 0,   // 0 = manual tap-to-refresh only
    querySignature: DEFAULT_QUERY_SIGNATURE
};

let demoTick = 0;

function cleanCookieText(val) {
    return String(val || '')
        .replace(/\r?\n/g, ' ')
        .replace(/^\s*cookie\s*:\s*/i, '')
        .trim();
}

/**
 * Extract a clean Cookie header string from:
 * - DevTools Copy as cURL (bash): -b '...' / --cookie '...' / -H 'cookie: ...'
 * - DevTools Copy as cURL (cmd):  -b "..." / -H "cookie: ..." with ^ escapes
 * - DevTools Copy as fetch:       "cookie": "..."
 * - Raw header line:              Cookie: __Secure-1PSID=...
 * - Plain cookie string:          __Secure-1PSID=...; __Secure-1PSIDTS=...
 * @param {string} raw
 * @returns {string}
 */
function normalizeCookieInput(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';

    // Normalize Windows cmd line continuations (^ at EOL) and ^-escaped quotes/chars when input looks like cURL
    if (/^\s*curl\b/i.test(text)) {
        text = text
            .replace(/\^\r?\n/g, ' ')
            .replace(/\\\r?\n/g, ' ')
            .replace(/\^(["^%&|<>])/g, '$1');

        // 1. -b '...' or --cookie '...' (handle single/double quoted)
        const bMatch = text.match(/(?:^|\s)(?:-b|--cookie)\s+(?:'([^']*)'|"((?:[^"\\]|\\.)*)")/i);
        if (bMatch) {
            const extracted = (bMatch[1] ?? bMatch[2] ?? '').replace(/\\"/g, '"');
            return cleanCookieText(extracted);
        }

        // 2. -H 'cookie: ...' or --header "Cookie: ..."
        const hMatch = text.match(/(?:^|\s)(?:-H|--header)\s+(?:'(\s*cookie\s*:[^']*)'|"(\s*cookie\s*:(?:[^"\\]|\\.)*)")/i);
        if (hMatch) {
            const extracted = (hMatch[1] ?? hMatch[2] ?? '').replace(/\\"/g, '"');
            return cleanCookieText(extracted);
        }
    }

    // 3. Copy as fetch ("cookie": "..." or 'cookie': '...')
    const fetchMatch = text.match(/["']cookie["']\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/i);
    if (fetchMatch) {
        const extracted = (fetchMatch[1] ?? fetchMatch[2] ?? '').replace(/\\"/g, '"');
        return cleanCookieText(extracted);
    }

    // 4 & 5. Raw "Cookie: ..." header or plain cookie pairs
    return cleanCookieText(text);
}

function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function mapSubscriptionTier(tier) {
    if (tier === 'TIER1') return 'Google AI Pro';
    if (tier === 'TIER2') return 'Google AI Ultra';
    return 'Gemini';
}

function parsePoolWindow(pools, poolType, nowMs) {
    const pool = pools.find((item) => isPlainObject(item) && item.poolType === poolType);
    const pctRaw = pool?.percentageUsed;
    if (typeof pctRaw !== 'number' || !Number.isFinite(pctRaw) || pctRaw < 0) {
        return {
            available: false,
            usedPct: null,
            remainingPct: null,
            resetSeconds: null,
            refreshesAt: null
        };
    }

    const usedPct = Math.min(100, Math.max(0, pctRaw * 100));
    const remainingPct = Math.max(0, Math.min(100, Math.round(100 - usedPct)));
    const rawReset = isPlainObject(pool?.gxu) ? pool.gxu.windowRefreshesAt : undefined;
    let resetSeconds = null;
    let refreshesAt = null;
    if (typeof rawReset === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(rawReset)) {
        const ts = Date.parse(rawReset);
        if (Number.isFinite(ts)) {
            resetSeconds = Math.max(0, Math.round((ts - nowMs) / 1000));
            refreshesAt = rawReset;
        }
    }

    return {
        available: true,
        usedPct: Number(usedPct.toFixed(1)),
        remainingPct,
        resetSeconds,
        refreshesAt
    };
}

/**
 * Parse and validate Gemini web GraphQL UsagePageQuery response.
 * @param {number} status
 * @param {string} rawBody
 * @param {number} [nowMs]
 */
function parseUsageResponse(status, rawBody, nowMs = Date.now()) {
    const body = String(rawBody || '');
    if (status === 429) {
        throw makeHttpError({ status, code: '429_LIM', message: 'Gemini 请求过于频繁，请稍后重试' });
    }
    if (status >= 500) {
        throw makeHttpError({ status, code: '5XX_ERR', message: `Gemini 服务暂时不可用 (HTTP ${status})` });
    }
    if (status === 301 || status === 302 || status === 401 || status === 403) {
        throw makeHttpError({ status, code: 'AUTH_ERR', message: 'Cookie 已失效或未登录，请重新从 gemini.google.com/usage 复制 Cookie' });
    }
    if (status !== 200) {
        throw makeHttpError({ status, code: 'API_ERR', message: `Gemini 接口返回 HTTP ${status}` });
    }
    if (body.trimStart().startsWith('<')) {
        throw makeHttpError({ status, code: 'AUTH_ERR', message: '登录态已过期（返回了登录页面），请重新登录 gemini.google.com/usage 并更新 Cookie' });
    }

    let results;
    try {
        results = JSON.parse(body.trim().replace(/^\)\]\}'\s*/, ''));
    } catch {
        throw makeHttpError({ status, code: 'PARSE_ERR', message: '接口返回无法解析为 JSON，请检查代理或 query_signature' });
    }

    if (!Array.isArray(results)) {
        throw makeHttpError({ status, code: 'PARSE_ERR', message: '接口返回结构已变更，请更新 query_signature 或稍后重试' });
    }

    const dataEntries = results
        .map((item) => (isPlainObject(item) && isPlainObject(item.data) ? item.data : null))
        .filter(Boolean);

    if (dataEntries.length === 0) {
        throw makeHttpError({ status, code: 'PARSE_ERR', message: '接口返回缺少 data 字段，请更新 query_signature 或稍后重试' });
    }

    const viewerEntry = dataEntries.find((entry) => Object.prototype.hasOwnProperty.call(entry, 'viewer'));
    if (!viewerEntry) {
        throw makeHttpError({ status, code: 'PARSE_ERR', message: '接口返回缺少 viewer 字段，请更新 query_signature 或稍后重试' });
    }

    if (viewerEntry.viewer === null) {
        throw makeHttpError({ status, code: 'AUTH_ERR', message: '登录态已过期，请重新登录 gemini.google.com/usage 并更新 Cookie' });
    }

    const viewer = isPlainObject(viewerEntry.viewer) ? viewerEntry.viewer : null;
    const usage = viewer && isPlainObject(viewer.rpcs) && isPlainObject(viewer.rpcs.getUsageInfo)
        ? viewer.rpcs.getUsageInfo
        : null;

    if (!usage || !Array.isArray(usage.pools)) {
        throw makeHttpError({ status, code: 'PARSE_ERR', message: '接口返回结构已变更（缺少 getUsageInfo.pools）' });
    }

    const fiveHour = parsePoolWindow(usage.pools, 'GXU_FIVE_HOURLY', nowMs);
    const weekly = parsePoolWindow(usage.pools, 'GXU_WEEKLY', nowMs);

    if (!fiveHour.available && !weekly.available) {
        throw makeHttpError({ status, code: 'NO_DATA', message: '当前 Google 账号未返回 Gemini 用量窗口数据' });
    }

    return {
        planName: mapSubscriptionTier(usage.subscriptionTier),
        subscriptionTier: usage.subscriptionTier || '',
        fiveHour,
        weekly
    };
}

function buildDemoSnapshot({ manual = false, nowMs = Date.now() } = {}) {
    if (manual) demoTick = (demoTick + 1) % 6;
    const used5hPresets = [22, 29, 58, 83, 15, 44];
    const usedWkPresets = [36, 41, 59, 82, 25, 48];

    const used5h = used5hPresets[demoTick];
    const usedWk = usedWkPresets[demoTick];
    const reset5hSec = (3 * 3600) + (42 - demoTick * 4) * 60;
    const resetWkSec = (3 * 86400) + (6 * 3600) - demoTick * 1800;

    const geminiFiveHour = {
        available: true,
        usedPct: used5h,
        remainingPct: 100 - used5h,
        resetSeconds: reset5hSec,
        refreshesAt: new Date(nowMs + reset5hSec * 1000).toISOString()
    };
    const geminiWeekly = {
        available: true,
        usedPct: usedWk,
        remainingPct: 100 - usedWk,
        resetSeconds: resetWkSec,
        refreshesAt: new Date(nowMs + resetWkSec * 1000).toISOString()
    };
    const thirdPartyFiveHour = {
        available: true,
        usedPct: 0,
        remainingPct: 100,
        resetSeconds: null,
        refreshesAt: null
    };
    const thirdPartyWeekly = {
        available: true,
        usedPct: Math.max(0, Math.round(usedWk / 3)),
        remainingPct: 100 - Math.max(0, Math.round(usedWk / 3)),
        resetSeconds: resetWkSec,
        refreshesAt: new Date(nowMs + resetWkSec * 1000).toISOString()
    };

    return {
        ok: true,
        isDemo: true,
        source: 'demo',
        planName: 'Google AI Pro',
        groups: {
            gemini: { label: 'Gemini', fiveHour: geminiFiveHour, weekly: geminiWeekly },
            '3p': { label: 'Claude/GPT', fiveHour: thirdPartyFiveHour, weekly: thirdPartyWeekly }
        },
        fiveHour: geminiFiveHour,
        weekly: geminiWeekly,
        updatedAt: nowMs,
        latencyMs: 8,
        sourceNote: '演示模式（可在属性面板切换 Antigravity CLI 或网页 Cookie）'
    };
}

function formatQuotaError(err) {
    const rawCode = err?.code || 'API_ERR';
    let shortCode = 'API ERR';
    if (rawCode === 'NO_CFG') shortCode = 'NO CFG';
    else if (rawCode === 'NO_AGY') shortCode = 'NO AGY';
    else if (rawCode === 'CLI_ERR') shortCode = 'CLI ERR';
    else if (rawCode === 'AUTH_ERR') shortCode = 'AUTH ERR';
    else if (rawCode === '429_LIM') shortCode = '429 LIM';
    else if (rawCode === '5XX_ERR') shortCode = '5XX ERR';
    else if (rawCode === 'PARSE_ERR') shortCode = 'PARSE ERR';
    else if (rawCode === 'NO_DATA') shortCode = 'NO DATA';
    else if (rawCode === 'PROXY_ERR') shortCode = 'PROXY ERR';
    else if (rawCode === 'TIMEOUT') shortCode = 'TIMEOUT';
    else if (rawCode === 'NET_ERR') shortCode = 'NET ERR';

    return {
        ok: false,
        errorCode: shortCode,
        errorMessage: err?.message || '未知错误',
        updatedAt: Date.now()
    };
}

/**
 * Fetch quota snapshot using the configured source ('antigravity_cli' | 'gemini_web' | 'demo').
 * @param {object} rawConfig
 * @param {{ manual?: boolean, nowMs?: number, http?: { requestText: Function }, execFile?: Function }} [opts]
 */
async function fetchQuotaSnapshot(rawConfig, opts = {}) {
    const config = Object.assign({}, DEFAULT_CONFIG, rawConfig || {});
    const nowMs = opts.nowMs || Date.now();
    const startedMs = Date.now();
    const http = opts.http || { requestText };
    const mode = config.mode || 'antigravity_cli';

    if (mode === 'demo') {
        return buildDemoSnapshot({ manual: opts.manual, nowMs });
    }

    if (mode === 'antigravity_cli') {
        return fetchAntigravityQuota(config, opts);
    }

    const cookie = normalizeCookieInput(config.cookie);
    if (!cookie) {
        throw makeHttpError({ code: 'NO_CFG', message: '请先在属性面板粘贴 gemini.google.com/usage 的 Cookie 或 cURL' });
    }

    const signature = (config.querySignature || '').trim() || DEFAULT_QUERY_SIGNATURE;
    const url = `${GRAPHQL_ENDPOINT}?query_signature=${encodeURIComponent(signature)}&variables=${encodeURIComponent(QUERY_VARIABLES)}`;

    const res = await http.requestText(url, {
        method: 'GET',
        headers: {
            Accept: 'application/json',
            Referer: USAGE_PAGE_URL,
            Cookie: cookie,
            'User-Agent': DEFAULT_USER_AGENT
        },
        proxyUrl: config.proxyUrl
    });

    const parsed = parseUsageResponse(res.status, res.rawBody, nowMs);

    return {
        ok: true,
        isDemo: false,
        source: 'gemini_web',
        planName: parsed.planName,
        subscriptionTier: parsed.subscriptionTier,
        fiveHour: parsed.fiveHour,
        weekly: parsed.weekly,
        updatedAt: nowMs,
        latencyMs: Math.max(1, Date.now() - startedMs),
        sourceNote: `${parsed.planName} · gemini.google.com/usage`
    };
}

module.exports = {
    USAGE_PAGE_URL,
    GRAPHQL_ENDPOINT,
    DEFAULT_QUERY_SIGNATURE,
    QUERY_VARIABLES,
    DEFAULT_CONFIG,
    normalizeCookieInput,
    parseUsageResponse,
    buildDemoSnapshot,
    formatQuotaError,
    fetchQuotaSnapshot
};
