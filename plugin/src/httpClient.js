const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { URL } = require('node:url');

/**
 * Resolve effective proxy URL from explicit config or environment variables.
 * @param {string} [proxyUrl]
 * @returns {string}
 */
function resolveProxyUrl(proxyUrl) {
    const raw = (proxyUrl || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
    if (!raw) return '';
    return /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
}

/**
 * Create a structured HTTP/network error object.
 */
function makeHttpError({ status = 0, code = 'API_ERR', message = 'Request failed', body = '' }) {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    err.body = body;
    return err;
}

/**
 * Open an HTTPS request either directly or over an HTTP CONNECT tunnel.
 */
function requestOverTunnel(targetUrl, proxyUrlStr, options) {
    return new Promise((resolve, reject) => {
        const proxyUrl = new URL(proxyUrlStr);
        const proxyPort = Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80);
        const targetPort = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);
        const authority = `${targetUrl.hostname}:${targetPort}`;
        const timeoutMs = options.timeoutMs || 12000;
        let settled = false;

        const finishReject = (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        };

        const connectHeaders = { Host: authority };
        if (proxyUrl.username || proxyUrl.password) {
            const auth = Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64');
            connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
        }

        const proxyTransport = proxyUrl.protocol === 'https:' ? https : http;
        const connectReq = proxyTransport.request({
            host: proxyUrl.hostname,
            port: proxyPort,
            method: 'CONNECT',
            path: authority,
            headers: connectHeaders,
            timeout: timeoutMs
        });

        connectReq.on('timeout', () => {
            connectReq.destroy();
            finishReject(makeHttpError({ code: 'TIMEOUT', message: `Proxy connect timed out after ${timeoutMs}ms` }));
        });

        connectReq.on('error', (err) => {
            finishReject(makeHttpError({ code: 'PROXY_ERR', message: `Proxy connection failed: ${err.message}` }));
        });

        connectReq.on('connect', (res, socket) => {
            if (res.statusCode !== 200) {
                socket.destroy();
                finishReject(makeHttpError({
                    status: res.statusCode || 0,
                    code: 'PROXY_ERR',
                    message: `Proxy CONNECT rejected with HTTP ${res.statusCode}`
                }));
                return;
            }

            const tlsSocket = tls.connect({
                socket,
                servername: targetUrl.hostname
            });

            tlsSocket.on('error', (err) => {
                finishReject(makeHttpError({ code: 'PROXY_ERR', message: `TLS over proxy failed: ${err.message}` }));
            });

            const req = https.request({
                hostname: targetUrl.hostname,
                port: targetPort,
                path: targetUrl.pathname + targetUrl.search,
                method: options.method || 'GET',
                headers: options.headers || {},
                createConnection: () => tlsSocket,
                timeout: timeoutMs
            }, (apiRes) => {
                const chunks = [];
                apiRes.on('data', (chunk) => chunks.push(chunk));
                apiRes.on('end', () => {
                    if (settled) return;
                    settled = true;
                    resolve({
                        status: apiRes.statusCode || 0,
                        headers: apiRes.headers,
                        rawBody: Buffer.concat(chunks).toString('utf8')
                    });
                });
            });

            req.on('timeout', () => {
                req.destroy();
                finishReject(makeHttpError({ code: 'TIMEOUT', message: `Request timed out after ${timeoutMs}ms` }));
            });

            req.on('error', (err) => {
                finishReject(makeHttpError({ code: 'NET_ERR', message: err.message }));
            });

            if (options.body) req.write(options.body);
            req.end();
        });

        connectReq.end();
    });
}

/**
 * Perform a direct HTTP/HTTPS request (no tunnel).
 */
function requestDirect(targetUrl, options) {
    return new Promise((resolve, reject) => {
        const isHttps = targetUrl.protocol === 'https:';
        const transport = isHttps ? https : http;
        const timeoutMs = options.timeoutMs || 12000;
        let settled = false;

        const finishReject = (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        };

        const req = transport.request({
            hostname: targetUrl.hostname,
            port: Number(targetUrl.port) || (isHttps ? 443 : 80),
            path: targetUrl.pathname + targetUrl.search,
            method: options.method || 'GET',
            headers: options.headers || {},
            timeout: timeoutMs
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                if (settled) return;
                settled = true;
                resolve({
                    status: res.statusCode || 0,
                    headers: res.headers,
                    rawBody: Buffer.concat(chunks).toString('utf8')
                });
            });
        });

        req.on('timeout', () => {
            req.destroy();
            finishReject(makeHttpError({ code: 'TIMEOUT', message: `Request timed out after ${timeoutMs}ms` }));
        });

        req.on('error', (err) => {
            finishReject(makeHttpError({ code: 'NET_ERR', message: err.message }));
        });

        if (options.body) req.write(options.body);
        req.end();
    });
}

/**
 * Execute an HTTP/HTTPS request with optional proxy support and return raw { status, headers, rawBody }.
 * Does not throw on non-2xx HTTP status codes so callers can inspect redirects, HTML walls, or XSSI prefixes.
 * @param {string} urlStr
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, proxyUrl?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ status: number, headers: object, rawBody: string }>}
 */
async function requestText(urlStr, options = {}) {
    const targetUrl = new URL(urlStr);
    const proxyUrl = resolveProxyUrl(options.proxyUrl);
    const reqHeaders = Object.assign({ Accept: 'application/json' }, options.headers || {});

    return proxyUrl && targetUrl.protocol === 'https:'
        ? requestOverTunnel(targetUrl, proxyUrl, { ...options, headers: reqHeaders })
        : requestDirect(targetUrl, { ...options, headers: reqHeaders });
}

/**
 * Execute an HTTP/HTTPS JSON request with optional proxy support.
 * @param {string} urlStr
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, proxyUrl?: string, timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
async function requestJson(urlStr, options = {}) {
    const res = await requestText(urlStr, options);

    let parsed = null;
    if (res.rawBody) {
        try {
            parsed = JSON.parse(res.rawBody);
        } catch {
            parsed = null;
        }
    }

    if (res.status < 200 || res.status >= 300) {
        const apiMessage = parsed?.error?.message || parsed?.error_description || parsed?.error || res.rawBody?.slice(0, 200) || `HTTP ${res.status}`;
        let code = 'API_ERR';
        if (res.status === 401) code = 'AUTH_ERR';
        else if (res.status === 403) code = '403_IAM';
        else if (res.status === 404) code = '404_PRJ';
        else if (res.status === 429) code = '429_LIM';
        throw makeHttpError({
            status: res.status,
            code,
            message: `HTTP ${res.status}: ${apiMessage}`,
            body: res.rawBody
        });
    }

    return parsed !== null ? parsed : { raw: res.rawBody };
}

/**
 * Execute an application/x-www-form-urlencoded POST request and parse JSON response.
 */
function postForm(urlStr, formParams, options = {}) {
    const body = new URLSearchParams(formParams).toString();
    const headers = Object.assign({
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(Buffer.byteLength(body))
    }, options.headers || {});
    return requestJson(urlStr, { ...options, method: 'POST', headers, body });
}

module.exports = {
    resolveProxyUrl,
    makeHttpError,
    requestText,
    requestJson,
    postForm
};
