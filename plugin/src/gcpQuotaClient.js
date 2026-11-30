const crypto = require('node:crypto');
const fs = require('node:fs');
const { requestJson, postForm, makeHttpError } = require('./httpClient');

const DEFAULT_CONFIG = {
    authMode: 'demo', // 'demo' | 'service_account' | 'oauth_refresh' | 'access_token'
    projectId: '',
    service: 'generativelanguage.googleapis.com', // 'generativelanguage.googleapis.com' | 'aiplatform.googleapis.com' | 'both'
    serviceAccountJson: '',
    serviceAccountPath: '',
    oauthClientId: '',
    oauthClientSecret: '',
    oauthRefreshToken: '',
    oauthJsonPath: '',
    accessToken: '',
    proxyUrl: '',
    refreshIntervalSec: 300,
    limit5h: 0,      // 0 = auto-discover or default 500
    limitWeekly: 0   // 0 = auto-discover or default 5000
};

const FALLBACK_LIMIT_5H = 500;
const FALLBACK_LIMIT_WEEKLY = 5000;
const FIVE_HOURS_MS = 5 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const MONITORING_SCOPE = 'https://www.googleapis.com/auth/monitoring.read https://www.googleapis.com/auth/cloud-platform.read-only';

// Token cache keyed by credential fingerprint
const tokenCache = new Map();
let demoTick = 0;

function clearTokenCache() {
    tokenCache.clear();
}

function base64UrlEncode(input) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
    return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Create and RS256-sign a Google Service Account JWT assertion.
 */
function signServiceAccountJwt(sa, scope = MONITORING_SCOPE, nowSec = Math.floor(Date.now() / 1000)) {
    if (!sa || !sa.client_email || !sa.private_key) {
        throw makeHttpError({ code: 'AUTH_ERR', message: 'Service Account JSON 缺少 client_email 或 private_key' });
    }
    const header = { alg: 'RS256', typ: 'JWT' };
    if (sa.private_key_id) header.kid = sa.private_key_id;

    const payload = {
        iss: sa.client_email,
        scope,
        aud: sa.token_uri || TOKEN_ENDPOINT,
        exp: nowSec + 3600,
        iat: nowSec
    };

    const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(sa.private_key);
    return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * Load JSON text either from inline string or local file path.
 */
function loadCredentialJson(inlineJson, filePath, label) {
    let raw = (inlineJson || '').trim();
    if (!raw && filePath && filePath.trim()) {
        const resolved = filePath.trim();
        if (!fs.existsSync(resolved)) {
            throw makeHttpError({ code: 'NO_CFG', message: `${label} 文件不存在: ${resolved}` });
        }
        raw = fs.readFileSync(resolved, 'utf8').trim();
    }
    if (!raw) {
        throw makeHttpError({ code: 'NO_CFG', message: `请先在属性面板填写 ${label} 或选择本地 JSON 文件` });
    }
    try {
        return JSON.parse(raw);
    } catch (err) {
        throw makeHttpError({ code: 'AUTH_ERR', message: `${label} JSON 解析失败: ${err.message}` });
    }
}

/**
 * Resolve a valid OAuth2 Bearer access token for the configured authMode.
 */
async function resolveAccessToken(config, http = { requestJson, postForm }) {
    const mode = config.authMode || 'demo';
    if (mode === 'access_token') {
        const token = (config.accessToken || '').trim();
        if (!token) {
            throw makeHttpError({ code: 'NO_CFG', message: '请先填写 Bearer Access Token' });
        }
        return { token, inferredProjectId: '' };
    }

    if (mode === 'service_account') {
        const sa = loadCredentialJson(config.serviceAccountJson, config.serviceAccountPath, 'Service Account JSON');
        const cacheKey = `sa:${sa.client_email}:${sa.private_key_id || ''}`;
        const cached = tokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs > Date.now() + 120000) {
            return { token: cached.token, inferredProjectId: sa.project_id || '' };
        }
        const assertion = signServiceAccountJwt(sa);
        const tokenRes = await http.postForm(sa.token_uri || TOKEN_ENDPOINT, {
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion
        }, { proxyUrl: config.proxyUrl });
        if (!tokenRes || !tokenRes.access_token) {
            throw makeHttpError({ code: 'AUTH_ERR', message: 'Service Account 换取 access_token 失败' });
        }
        tokenCache.set(cacheKey, {
            token: tokenRes.access_token,
            expiresAtMs: Date.now() + (Number(tokenRes.expires_in) || 3600) * 1000
        });
        return { token: tokenRes.access_token, inferredProjectId: sa.project_id || '' };
    }

    if (mode === 'oauth_refresh') {
        let clientId = (config.oauthClientId || '').trim();
        let clientSecret = (config.oauthClientSecret || '').trim();
        let refreshToken = (config.oauthRefreshToken || '').trim();
        let inferredProjectId = '';

        if ((!clientId || !refreshToken) && config.oauthJsonPath && config.oauthJsonPath.trim()) {
            const adc = loadCredentialJson('', config.oauthJsonPath, 'OAuth/ADC JSON');
            clientId = clientId || adc.client_id || '';
            clientSecret = clientSecret || adc.client_secret || '';
            refreshToken = refreshToken || adc.refresh_token || '';
            inferredProjectId = adc.quota_project_id || adc.project_id || '';
        }

        if (!clientId || !refreshToken) {
            throw makeHttpError({ code: 'NO_CFG', message: '请填写 OAuth Client ID 与 Refresh Token（或选择 ADC JSON 文件）' });
        }

        const cacheKey = `oauth:${clientId}:${refreshToken.slice(0, 12)}`;
        const cached = tokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs > Date.now() + 120000) {
            return { token: cached.token, inferredProjectId };
        }

        const form = {
            grant_type: 'refresh_token',
            client_id: clientId,
            refresh_token: refreshToken
        };
        if (clientSecret) form.client_secret = clientSecret;

        const tokenRes = await http.postForm(TOKEN_ENDPOINT, form, { proxyUrl: config.proxyUrl });
        if (!tokenRes || !tokenRes.access_token) {
            throw makeHttpError({ code: 'AUTH_ERR', message: 'OAuth Refresh Token 刷新 access_token 失败' });
        }
        tokenCache.set(cacheKey, {
            token: tokenRes.access_token,
            expiresAtMs: Date.now() + (Number(tokenRes.expires_in) || 3600) * 1000
        });
        return { token: tokenRes.access_token, inferredProjectId };
    }

    throw makeHttpError({ code: 'NO_CFG', message: `不支持的认证方式: ${mode}` });
}

function parsePointValue(point) {
    if (!point || !point.value) return 0;
    if (point.value.int64Value !== undefined) return Number(point.value.int64Value) || 0;
    if (point.value.doubleValue !== undefined) return Number(point.value.doubleValue) || 0;
    return 0;
}

/**
 * Sum Cloud Monitoring timeSeries points and determine oldest active timestamp for rolling reset.
 */
function aggregateTimeSeries(response, windowMs, nowMs = Date.now()) {
    const seriesList = Array.isArray(response?.timeSeries) ? response.timeSeries : [];
    let total = 0;
    let earliestActiveMs = null;

    for (const series of seriesList) {
        const points = Array.isArray(series.points) ? series.points : [];
        for (const pt of points) {
            const val = parsePointValue(pt);
            if (val > 0) {
                total += val;
                const tsStr = pt.interval?.startTime || pt.interval?.endTime;
                if (tsStr) {
                    const tsMs = Date.parse(tsStr);
                    if (Number.isFinite(tsMs) && (earliestActiveMs === null || tsMs < earliestActiveMs)) {
                        earliestActiveMs = tsMs;
                    }
                }
            }
        }
    }

    let resetSeconds;
    if (earliestActiveMs !== null) {
        resetSeconds = Math.max(0, Math.round((earliestActiveMs + windowMs - nowMs) / 1000));
    } else {
        // When usage is 0, show time until next clean UTC boundary
        if (windowMs === FIVE_HOURS_MS) {
            const nextBoundary = Math.ceil((nowMs + 1000) / FIVE_HOURS_MS) * FIVE_HOURS_MS;
            resetSeconds = Math.max(60, Math.round((nextBoundary - nowMs) / 1000));
        } else {
            const d = new Date(nowMs);
            const day = d.getUTCDay(); // 0=Sun..6=Sat
            const daysUntilMon = day === 1 ? 7 : ((8 - day) % 7 || 7);
            const nextMonUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysUntilMon, 0, 0, 0);
            resetSeconds = Math.max(60, Math.round((nextMonUtc - nowMs) / 1000));
        }
    }

    return {
        total: Math.round(total),
        seriesCount: seriesList.length,
        resetSeconds
    };
}

/**
 * Query Cloud Monitoring v3 timeSeries for a given metric filter and time window.
 */
async function queryMonitoringWindow({ projectId, serviceFilter, metricType, startMs, endMs, alignmentPeriodSec, token, proxyUrl, http }) {
    const filter = `metric.type="${metricType}" AND ${serviceFilter}`;
    const params = new URLSearchParams({
        filter,
        'interval.startTime': new Date(startMs).toISOString(),
        'interval.endTime': new Date(endMs).toISOString(),
        'aggregation.alignmentPeriod': `${alignmentPeriodSec}s`,
        'aggregation.perSeriesAligner': 'ALIGN_SUM',
        pageSize: '500'
    });
    const url = `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(projectId)}/timeSeries?${params.toString()}`;
    return http.requestJson(url, {
        headers: { Authorization: `Bearer ${token}` },
        proxyUrl
    });
}

/**
 * Build Google Cloud Monitoring service filter string.
 */
function buildServiceFilter(service) {
    if (service === 'both') {
        return '(resource.labels.service="generativelanguage.googleapis.com" OR resource.labels.service="aiplatform.googleapis.com")';
    }
    return `resource.labels.service="${service || 'generativelanguage.googleapis.com'}"`;
}

/**
 * Attempt to discover daily/minute quota ceilings via Monitoring quota/limit or Cloud Quotas v1.
 */
async function discoverLimits({ projectId, service, token, proxyUrl, nowMs, http }) {
    const services = service === 'both'
        ? ['generativelanguage.googleapis.com', 'aiplatform.googleapis.com']
        : [service || 'generativelanguage.googleapis.com'];

    let discoveredDaily = 0;

    // 1. Try Monitoring serviceruntime.googleapis.com/quota/limit first
    try {
        const res = await queryMonitoringWindow({
            projectId,
            serviceFilter: buildServiceFilter(service),
            metricType: 'serviceruntime.googleapis.com/quota/limit',
            startMs: nowMs - 24 * 3600 * 1000,
            endMs: nowMs,
            alignmentPeriodSec: 3600,
            token,
            proxyUrl,
            http
        });
        for (const s of res?.timeSeries || []) {
            const quotaName = String(s.metric?.labels?.quota_metric || '').toLowerCase();
            if (!quotaName.includes('request') && !quotaName.includes('generate')) continue;
            const val = parsePointValue(s.points?.[0]);
            if (val > discoveredDaily && val <= 10000000) {
                discoveredDaily = val;
            }
        }
    } catch {
        // Optional discovery; fall back gracefully
    }

    // 2. Try Cloud Quotas API v1 quotaInfos for default limits
    if (!discoveredDaily) {
        for (const svc of services) {
            try {
                const url = `https://cloudquotas.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/locations/global/services/${encodeURIComponent(svc)}/quotaInfos?pageSize=100`;
                const infoRes = await http.requestJson(url, {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'x-goog-user-project': projectId
                    },
                    proxyUrl
                });
                for (const qi of infoRes?.quotaInfos || []) {
                    const metric = String(qi.metric || qi.quotaId || '').toLowerCase();
                    if (!metric.includes('request') && !metric.includes('generate')) continue;
                    for (const dim of qi.dimensionsInfos || []) {
                        const val = Number(dim.details?.value || 0);
                        if (val > 0 && val <= 10000000) {
                            if (qi.refreshInterval === 'DAY' && val > discoveredDaily) discoveredDaily = val;
                            else if (qi.refreshInterval === 'MINUTE' && !discoveredDaily) discoveredDaily = val * 60;
                        }
                    }
                }
            } catch {
                // Cloud Quotas API may not be enabled on every project; ignore silently
            }
        }
    }

    if (discoveredDaily > 0) {
        return {
            limit5h: Math.max(10, Math.round((discoveredDaily * 5) / 24)),
            limitWeekly: Math.max(50, Math.round(discoveredDaily * 7)),
            source: 'auto'
        };
    }

    return {
        limit5h: FALLBACK_LIMIT_5H,
        limitWeekly: FALLBACK_LIMIT_WEEKLY,
        source: 'default'
    };
}

function clampPct(used, limit) {
    if (!limit || limit <= 0) return 100;
    const pct = ((limit - used) / limit) * 100;
    return Math.max(0, Math.min(100, Math.round(pct)));
}

/**
 * Normalize error object into a concise key label + diagnostic message.
 */
function formatQuotaError(err) {
    const rawCode = err?.code || 'API_ERR';
    let shortCode = 'API ERR';
    if (rawCode === 'NO_CFG') shortCode = 'NO CFG';
    else if (rawCode === 'AUTH_ERR') shortCode = 'AUTH ERR';
    else if (rawCode === '403_IAM') shortCode = '403 IAM';
    else if (rawCode === '404_PRJ') shortCode = '404 PRJ';
    else if (rawCode === '429_LIM') shortCode = '429 LIM';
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
 * Generate a realistic Demo snapshot that gently varies on each manual tap so users can test UI & refresh immediately.
 */
function buildDemoSnapshot(config, { manual = false, nowMs = Date.now() } = {}) {
    if (manual) demoTick = (demoTick + 1) % 6;
    const preset5hUsed = [110, 145, 290, 415, 75, 220][demoTick];
    const presetWkUsed = [1800, 2050, 2950, 4100, 1250, 2400][demoTick];
    const limit5h = Number(config.limit5h) > 0 ? Number(config.limit5h) : FALLBACK_LIMIT_5H;
    const limitWeekly = Number(config.limitWeekly) > 0 ? Number(config.limitWeekly) : FALLBACK_LIMIT_WEEKLY;

    const used5h = Math.min(limit5h, Math.round((preset5hUsed / FALLBACK_LIMIT_5H) * limit5h));
    const usedWk = Math.min(limitWeekly, Math.round((presetWkUsed / FALLBACK_LIMIT_WEEKLY) * limitWeekly));

    return {
        ok: true,
        isDemo: true,
        projectId: (config.projectId || '').trim() || 'demo-ai-pro-project',
        service: config.service || 'generativelanguage.googleapis.com',
        fiveHour: {
            used: used5h,
            limit: limit5h,
            remainingPct: clampPct(used5h, limit5h),
            resetSeconds: (3 * 3600) + (42 - demoTick * 4) * 60
        },
        weekly: {
            used: usedWk,
            limit: limitWeekly,
            remainingPct: clampPct(usedWk, limitWeekly),
            resetSeconds: (3 * 86400) + (6 * 3600) - demoTick * 1800
        },
        limitSource: (Number(config.limit5h) > 0 || Number(config.limitWeekly) > 0) ? 'manual' : 'demo',
        updatedAt: nowMs,
        latencyMs: 12,
        sourceNote: '演示模式（可在属性面板切换 Google Cloud 真实凭据）'
    };
}

/**
 * Fetch Google AI Pro / Google Cloud Vertex AI quota snapshot.
 * @param {object} rawConfig
 * @param {{ manual?: boolean, nowMs?: number, http?: { requestJson: Function, postForm: Function } }} [opts]
 */
async function fetchQuotaSnapshot(rawConfig, opts = {}) {
    const config = Object.assign({}, DEFAULT_CONFIG, rawConfig || {});
    const nowMs = opts.nowMs || Date.now();
    const startedMs = Date.now();
    const http = opts.http || { requestJson, postForm };

    if ((config.authMode || 'demo') === 'demo') {
        return buildDemoSnapshot(config, { manual: opts.manual, nowMs });
    }

    const { token, inferredProjectId } = await resolveAccessToken(config, http);
    const projectId = (config.projectId || inferredProjectId || '').trim();
    if (!projectId) {
        throw makeHttpError({ code: 'NO_CFG', message: '请填写 GCP Project ID（例如 my-ai-project-123）' });
    }

    const serviceFilter = buildServiceFilter(config.service);

    // Query 5H window (300s alignment) & Weekly window (3600s alignment) in parallel
    let res5h = await queryMonitoringWindow({
        projectId,
        serviceFilter,
        metricType: 'serviceruntime.googleapis.com/quota/rate/net_usage',
        startMs: nowMs - FIVE_HOURS_MS,
        endMs: nowMs,
        alignmentPeriodSec: 300,
        token,
        proxyUrl: config.proxyUrl,
        http
    });

    let resWk = await queryMonitoringWindow({
        projectId,
        serviceFilter,
        metricType: 'serviceruntime.googleapis.com/quota/rate/net_usage',
        startMs: nowMs - SEVEN_DAYS_MS,
        endMs: nowMs,
        alignmentPeriodSec: 3600,
        token,
        proxyUrl: config.proxyUrl,
        http
    });

    let metricUsed = 'quota/rate/net_usage';

    // Fallback to serviceruntime.googleapis.com/api/request_count when rate/net_usage has no series
    if ((!res5h?.timeSeries || res5h.timeSeries.length === 0) && (!resWk?.timeSeries || resWk.timeSeries.length === 0)) {
        res5h = await queryMonitoringWindow({
            projectId,
            serviceFilter,
            metricType: 'serviceruntime.googleapis.com/api/request_count',
            startMs: nowMs - FIVE_HOURS_MS,
            endMs: nowMs,
            alignmentPeriodSec: 300,
            token,
            proxyUrl: config.proxyUrl,
            http
        });
        resWk = await queryMonitoringWindow({
            projectId,
            serviceFilter,
            metricType: 'serviceruntime.googleapis.com/api/request_count',
            startMs: nowMs - SEVEN_DAYS_MS,
            endMs: nowMs,
            alignmentPeriodSec: 3600,
            token,
            proxyUrl: config.proxyUrl,
            http
        });
        metricUsed = 'api/request_count';
    }

    const agg5h = aggregateTimeSeries(res5h, FIVE_HOURS_MS, nowMs);
    const aggWk = aggregateTimeSeries(resWk, SEVEN_DAYS_MS, nowMs);

    const manual5h = Number(config.limit5h) || 0;
    const manualWk = Number(config.limitWeekly) || 0;
    let discovered = { limit5h: FALLBACK_LIMIT_5H, limitWeekly: FALLBACK_LIMIT_WEEKLY, source: 'default' };
    if (manual5h <= 0 || manualWk <= 0) {
        discovered = await discoverLimits({
            projectId,
            service: config.service,
            token,
            proxyUrl: config.proxyUrl,
            nowMs,
            http
        });
    }

    const limit5h = manual5h > 0 ? manual5h : discovered.limit5h;
    const limitWeekly = manualWk > 0 ? manualWk : discovered.limitWeekly;

    return {
        ok: true,
        isDemo: false,
        projectId,
        service: config.service,
        fiveHour: {
            used: agg5h.total,
            limit: limit5h,
            remainingPct: clampPct(agg5h.total, limit5h),
            resetSeconds: agg5h.resetSeconds
        },
        weekly: {
            used: aggWk.total,
            limit: limitWeekly,
            remainingPct: clampPct(aggWk.total, limitWeekly),
            resetSeconds: aggWk.resetSeconds
        },
        limitSource: (manual5h > 0 && manualWk > 0) ? 'manual' : discovered.source,
        updatedAt: nowMs,
        latencyMs: Math.max(1, Date.now() - startedMs),
        sourceNote: `GCP Monitoring (${metricUsed})`
    };
}

module.exports = {
    DEFAULT_CONFIG,
    clearTokenCache,
    signServiceAccountJwt,
    aggregateTimeSeries,
    formatQuotaError,
    buildDemoSnapshot,
    fetchQuotaSnapshot
};
