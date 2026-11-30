const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
    signServiceAccountJwt,
    aggregateTimeSeries,
    formatQuotaError,
    fetchQuotaSnapshot,
    clearTokenCache
} = require('../src/gcpQuotaClient');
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

function verifyJwtSigning() {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    const jwt = signServiceAccountJwt({
        client_email: 'quota-reader@test-project.iam.gserviceaccount.com',
        private_key: privateKey,
        private_key_id: 'key-123'
    }, 'https://www.googleapis.com/auth/monitoring.read', 1700000000);

    const parts = jwt.split('.');
    assert.strictEqual(parts.length, 3, 'JWT must have 3 parts');
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    assert.strictEqual(header.alg, 'RS256');
    assert.strictEqual(header.kid, 'key-123');
    assert.strictEqual(payload.iss, 'quota-reader@test-project.iam.gserviceaccount.com');
    assert.strictEqual(payload.exp - payload.iat, 3600);

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    assert.strictEqual(verifier.verify(publicKey, parts[2], 'base64url'), true, 'RS256 signature must verify');
    console.log('[PASS] Service Account RS256 JWT generation & signature verified.');
}

async function verifyMonitoringParsingAndClient() {
    const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
    const fiveHoursMs = 5 * 3600 * 1000;

    // Normal aggregation test
    const agg = aggregateTimeSeries({
        timeSeries: [
            {
                points: [
                    { interval: { startTime: new Date(nowMs - 2 * 3600 * 1000).toISOString() }, value: { int64Value: '40' } },
                    { interval: { startTime: new Date(nowMs - 1 * 3600 * 1000).toISOString() }, value: { doubleValue: 35.4 } }
                ]
            }
        ]
    }, fiveHoursMs, nowMs);
    assert.strictEqual(agg.total, 75);
    assert.strictEqual(agg.resetSeconds, 3 * 3600);

    // Zero usage test
    const zeroAgg = aggregateTimeSeries({ timeSeries: [] }, fiveHoursMs, nowMs);
    assert.strictEqual(zeroAgg.total, 0);
    assert(zeroAgg.resetSeconds >= 60);

    // Mocked end-to-end fetchQuotaSnapshot in oauth_refresh mode
    clearTokenCache();
    const mockHttp = {
        async postForm(url, form) {
            assert.strictEqual(url, 'https://oauth2.googleapis.com/token');
            assert.strictEqual(form.grant_type, 'refresh_token');
            return { access_token: 'mock-access-token', expires_in: 3600 };
        },
        async requestJson(url) {
            if (url.includes('quotaInfos')) {
                return {
                    quotaInfos: [
                        { metric: 'generativelanguage.googleapis.com/generate_requests', refreshInterval: 'DAY', dimensionsInfos: [{ details: { value: '1200' } }] }
                    ]
                };
            }
            if (url.includes('quota%2Frate%2Fnet_usage')) {
                return {
                    timeSeries: [
                        { points: [{ interval: { startTime: new Date(nowMs - 3600 * 1000).toISOString() }, value: { int64Value: '50' } }] }
                    ]
                };
            }
            return { timeSeries: [] };
        }
    };

    const snap = await fetchQuotaSnapshot({
        authMode: 'oauth_refresh',
        projectId: 'my-ai-proj',
        oauthClientId: 'cid',
        oauthRefreshToken: 'rtok',
        limit5h: 0,
        limitWeekly: 0
    }, { nowMs, http: mockHttp });

    assert.strictEqual(snap.ok, true);
    assert.strictEqual(snap.isDemo, false);
    assert.strictEqual(snap.fiveHour.used, 50);
    assert.strictEqual(snap.fiveHour.limit, 250); // 1200 * 5 / 24 = 250
    assert.strictEqual(snap.fiveHour.remainingPct, 80);
    assert.strictEqual(snap.weekly.limit, 8400); // 1200 * 7 = 8400
    assert.strictEqual(snap.limitSource, 'auto');

    // Error code mapping
    assert.strictEqual(formatQuotaError({ code: '403_IAM', message: 'denied' }).errorCode, '403 IAM');
    assert.strictEqual(formatQuotaError({ code: 'PROXY_ERR', message: 'bad proxy' }).errorCode, 'PROXY ERR');

    // Demo mode test
    const demo1 = await fetchQuotaSnapshot({ authMode: 'demo' }, { manual: true, nowMs });
    assert.strictEqual(demo1.ok, true);
    assert.strictEqual(demo1.isDemo, true);
    console.log('[PASS] Cloud Monitoring parsing, auto-limit discovery, error mapping, and demo mode verified.');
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
    // Check no raw hex colors inside attributes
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
            label: 'Healthy (78% / 64%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { used: 110, limit: 500, remainingPct: 78, resetSeconds: 15120 },
                weekly: { used: 1800, limit: 5000, remainingPct: 64, resetSeconds: 280800 }
            }
        },
        {
            label: 'Warning (34% / 42%)',
            state: {
                ok: true, isDemo: true, updatedAt: Date.now(),
                fiveHour: { used: 330, limit: 500, remainingPct: 34, resetSeconds: 3200 },
                weekly: { used: 2900, limit: 5000, remainingPct: 42, resetSeconds: 180000 }
            }
        },
        {
            label: 'Critical (8% / 15%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { used: 460, limit: 500, remainingPct: 8, resetSeconds: 900 },
                weekly: { used: 4250, limit: 5000, remainingPct: 15, resetSeconds: 90000 }
            }
        },
        {
            label: 'Full (100% / 100%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { used: 0, limit: 500, remainingPct: 100, resetSeconds: 18000 },
                weekly: { used: 0, limit: 5000, remainingPct: 100, resetSeconds: 604800 }
            }
        },
        {
            label: 'Zero (0% / 0%)',
            state: {
                ok: true, isDemo: false, updatedAt: Date.now(),
                fiveHour: { used: 500, limit: 500, remainingPct: 0, resetSeconds: 600 },
                weekly: { used: 5000, limit: 5000, remainingPct: 0, resetSeconds: 7200 }
            }
        },
        {
            label: 'Syncing',
            state: { ok: true, syncing: true, fiveHour: { remainingPct: 78, resetSeconds: 100 }, weekly: { remainingPct: 64 } }
        },
        {
            label: 'Error (403 IAM)',
            state: { ok: false, errorCode: '403 IAM', errorMessage: 'Missing monitoring.viewer' }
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
<h1>StreamDock Google AI Pro Quota — 方案 2 独立双键预览 (144×144)</h1>
${previewRows.join('\n')}
</body></html>`;

    fs.writeFileSync(path.join(__dirname, 'ui-preview.html'), previewHtml, 'utf8');
    console.log('[PASS] Both 5H and Weekly SVG renderers passed SVG Tiny 1.2 checks across sizes & states; preview generated.');
}

(async () => {
    verifyManifestAndLocales();
    verifyJwtSigning();
    await verifyMonitoringParsingAndClient();
    verifySvgRenderersAndGeneratePreview();
    console.log('ALL VERIFICATION TESTS PASSED.');
})().catch((err) => {
    console.error('VERIFICATION FAILED:', err);
    process.exit(1);
});
