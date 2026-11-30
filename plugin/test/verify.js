const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const {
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
    console.log('[PASS] Manifest, icons, PI paths, and all 14 language files verified.');
}

function verifyCookieNormalization() {
    // 1. Plain cookie
    assert.strictEqual(
        normalizeCookieInput('__Secure-1PSID=abc; __Secure-1PSIDTS=xyz'),
        '__Secure-1PSID=abc; __Secure-1PSIDTS=xyz'
    );

    // 2. Cookie: header prefix
    assert.strictEqual(
        normalizeCookieInput('Cookie: __Secure-1PSID=abc; SID=123\r\n'),
        '__Secure-1PSID=abc; SID=123'
    );

    // 3. Chrome DevTools Copy as cURL (bash) -b '...'
    const curlBashB = `curl 'https://gemini.google.com/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery' \\
      -H 'accept: application/json' \\
      -b '__Secure-1PSID=bash_b; __Secure-1PSIDTS=ts_b'`;
    assert.strictEqual(normalizeCookieInput(curlBashB), '__Secure-1PSID=bash_b; __Secure-1PSIDTS=ts_b');

    // 4. Chrome DevTools Copy as cURL (bash) -H 'cookie: ...'
    const curlBashH = `curl 'https://gemini.google.com/usage' -H 'cookie: __Secure-1PSID=bash_h; SID=s1' -H 'referer: https://gemini.google.com/usage'`;
    assert.strictEqual(normalizeCookieInput(curlBashH), '__Secure-1PSID=bash_h; SID=s1');

    // 5. Chrome DevTools Copy as cURL (cmd) with ^ line continuations & ^"
    const curlCmd = `curl ^"https://gemini.google.com/usage^" ^\r\n  -H ^"cookie: __Secure-1PSID=cmd_1; SID=cmd_2^"`;
    assert.strictEqual(normalizeCookieInput(curlCmd), '__Secure-1PSID=cmd_1; SID=cmd_2');

    // 6. Chrome DevTools Copy as fetch
    const fetchSnippet = `fetch("https://gemini.google.com/usage", { "headers": { "cookie": "__Secure-1PSID=fetch_1; SID=fetch_2" } });`;
    assert.strictEqual(normalizeCookieInput(fetchSnippet), '__Secure-1PSID=fetch_1; SID=fetch_2');

    console.log('[PASS] Cookie/cURL/fetch normalization verified.');
}

async function verifyGeminiWebParsingAndClient() {
    const nowMs = Date.parse('2026-10-15T01:43:53.558Z');

    // 1. CodexBar-compatible XSSI fixture with unrelated errors
    const xssiFixture = `)]}'
[{"data":{"viewer":{"rpcs":{"getUsageInfo":{"subscriptionTier":"TIER1","pools":[
  {"poolType":"GXU_FIVE_HOURLY","percentageUsed":0.24,
   "gxu":{"windowRefreshesAt":"2026-10-15T05:43:53.558200Z"}},
  {"poolType":"GXU_WEEKLY","percentageUsed":0.01786011,
   "gxu":{"windowRefreshesAt":"2026-10-21T04:43:53.558273Z"}}
]}}}},"errors":[{"message":"Unrelated upsell unavailable"}]}]`;

    const parsed = parseUsageResponse(200, xssiFixture, nowMs);
    assert.strictEqual(parsed.planName, 'Google AI Pro');
    assert.strictEqual(parsed.fiveHour.available, true);
    assert.strictEqual(parsed.fiveHour.usedPct, 24);
    assert.strictEqual(parsed.fiveHour.remainingPct, 76);
    assert.strictEqual(parsed.fiveHour.resetSeconds, 4 * 3600);
    assert.strictEqual(parsed.weekly.available, true);
    assert.strictEqual(parsed.weekly.remainingPct, 98);
    assert(parsed.weekly.resetSeconds > 6 * 86400);

    // 2. Null window + unknown reset timestamp
    const partialBody = JSON.stringify([{
        data: {
            viewer: {
                rpcs: {
                    getUsageInfo: {
                        subscriptionTier: 'UNRECOGNIZED',
                        pools: [
                            { poolType: 'GXU_FIVE_HOURLY', percentageUsed: null },
                            { poolType: 'GXU_WEEKLY', percentageUsed: 0, gxu: { windowRefreshesAt: 'unknown' } }
                        ]
                    }
                }
            }
        }
    }]);
    const partial = parseUsageResponse(200, partialBody, nowMs);
    assert.strictEqual(partial.fiveHour.available, false);
    assert.strictEqual(partial.fiveHour.remainingPct, null);
    assert.strictEqual(partial.weekly.available, true);
    assert.strictEqual(partial.weekly.remainingPct, 100);
    assert.strictEqual(partial.weekly.resetSeconds, null);

    // 3. Error cases
    assert.throws(() => parseUsageResponse(200, JSON.stringify([{ data: { viewer: { rpcs: { getUsageInfo: { pools: [] } } } } }]), nowMs), (e) => e.code === 'NO_DATA');
    assert.throws(() => parseUsageResponse(200, JSON.stringify([{ data: { viewer: null } }]), nowMs), (e) => e.code === 'AUTH_ERR');
    assert.throws(() => parseUsageResponse(200, '<!DOCTYPE html><html>Sign in</html>', nowMs), (e) => e.code === 'AUTH_ERR');
    assert.throws(() => parseUsageResponse(429, '', nowMs), (e) => e.code === '429_LIM');
    assert.throws(() => parseUsageResponse(503, '<html>Unavailable</html>', nowMs), (e) => e.code === '5XX_ERR');

    // 4. End-to-end mocked fetchQuotaSnapshot in gemini_web mode
    const mockHttp = {
        async requestText(url, opts) {
            assert(url.includes('GEMINI_WEB_GRAPHQL/executeQuery'));
            assert(url.includes(encodeURIComponent(DEFAULT_QUERY_SIGNATURE)));
            assert.strictEqual(opts.headers.Cookie, '__Secure-1PSID=test_sid');
            assert.strictEqual(opts.headers.Referer, 'https://gemini.google.com/usage');
            return { status: 200, headers: {}, rawBody: xssiFixture };
        }
    };

    const liveSnap = await fetchQuotaSnapshot({
        mode: 'gemini_web',
        cookie: `Cookie: __Secure-1PSID=test_sid`
    }, { nowMs, http: mockHttp });

    assert.strictEqual(liveSnap.ok, true);
    assert.strictEqual(liveSnap.isDemo, false);
    assert.strictEqual(liveSnap.planName, 'Google AI Pro');
    assert.strictEqual(liveSnap.fiveHour.remainingPct, 76);
    assert.strictEqual(liveSnap.weekly.remainingPct, 98);

    // 5. Error code formatting
    assert.strictEqual(formatQuotaError({ code: 'AUTH_ERR', message: 'expired' }).errorCode, 'AUTH ERR');
    assert.strictEqual(formatQuotaError({ code: 'PROXY_ERR', message: 'bad proxy' }).errorCode, 'PROXY ERR');

    // 6. Demo mode
    const demoSnap = await fetchQuotaSnapshot({ mode: 'demo' }, { manual: true, nowMs });
    assert.strictEqual(demoSnap.ok, true);
    assert.strictEqual(demoSnap.isDemo, true);

    console.log('[PASS] Gemini web GraphQL parsing, error handling, and client fetch verified.');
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
            label: 'Healthy Live (76% / 98%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 76, resetSeconds: 14400 },
                weekly: { available: true, remainingPct: 98, resetSeconds: 520000 }
            }
        },
        {
            label: 'Warning Demo (34% / 42%)',
            state: {
                ok: true, isDemo: true, updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 34, resetSeconds: 3200 },
                weekly: { available: true, remainingPct: 42, resetSeconds: 180000 }
            }
        },
        {
            label: 'Critical (8% / 15%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 8, resetSeconds: 900 },
                weekly: { available: true, remainingPct: 15, resetSeconds: 90000 }
            }
        },
        {
            label: 'Partial / Unknown Reset (null 5H, 100% WK w/ null reset)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { available: false, remainingPct: null, resetSeconds: null },
                weekly: { available: true, remainingPct: 100, resetSeconds: null }
            }
        },
        {
            label: 'Zero (0% / 0%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { available: true, remainingPct: 0, resetSeconds: 600 },
                weekly: { available: true, remainingPct: 0, resetSeconds: 7200 }
            }
        },
        {
            label: 'Syncing',
            state: { ok: true, syncing: true, fiveHour: { remainingPct: 76, resetSeconds: 100 }, weekly: { remainingPct: 98 } }
        },
        {
            label: 'Error (AUTH ERR)',
            state: { ok: false, errorCode: 'AUTH ERR', errorMessage: 'Cookie expired' }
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
                if (v === 'fiveh' && s.state.ok && !s.state.syncing) {
                    assert(svg.includes('5H QUOTA'), `${v}: missing 5H QUOTA label`);
                }
                if (v === 'weekly' && s.state.ok && !s.state.syncing) {
                    assert(svg.includes('WK QUOTA'), `${v}: missing WK QUOTA label`);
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
<html><head><meta charset="utf-8"><title>StreamDock Google AI Pro — 5H & Weekly UI</title>
<style>
body{background:#090b10;color:#e2e8f0;font-family:Arial,sans-serif;padding:24px;}
h1{font-size:20px;margin-bottom:16px;}
h3{font-size:14px;color:#94a3b8;margin:18px 0 8px;}
.grid{display:flex;gap:20px;flex-wrap:wrap;}
.card{background:#111827;border:1px solid #334155;border-radius:14px;padding:12px;display:flex;flex-direction:column;align-items:center;gap:8px;}
.tag{font-size:11px;font-weight:bold;color:#60a5fa;letter-spacing:1px;}
</style></head><body>
<h1>StreamDock Google AI Pro Quota — gemini.google.com/usage 双键预览 (144×144)</h1>
${previewRows.join('\n')}
</body></html>`;

    fs.writeFileSync(path.join(__dirname, 'ui-preview.html'), previewHtml, 'utf8');
    console.log('[PASS] Both 5H and Weekly SVG renderers passed SVG Tiny 1.2 checks across sizes & states; preview generated.');
}

(async () => {
    verifyManifestAndLocales();
    verifyCookieNormalization();
    await verifyGeminiWebParsingAndClient();
    verifySvgRenderersAndGeneratePreview();
    console.log('ALL VERIFICATION TESTS PASSED.');
})().catch((err) => {
    console.error('VERIFICATION FAILED:', err);
    process.exit(1);
});
