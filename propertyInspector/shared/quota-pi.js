/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />

(function (global) {
    const VARIANT_META = {
        fiveh: {
            title: '5小时限额（方案 2 仪表板风）',
            desc: '实时显示 gemini.google.com/usage 5H 余量与重置倒计时'
        },
        weekly: {
            title: '周限额（方案 2 仪表板风）',
            desc: '实时显示 gemini.google.com/usage 每周余量与重置倒计时'
        }
    };

    const DEFAULT_SIGNATURE = '2/dWbCvkVB0X16r9NPnxifeOAAqdCqMf0xeWvau9yPy7g=';

    const DEFAULT_FORM = {
        mode: 'demo',
        cookie: '',
        proxyUrl: '',
        refreshIntervalSec: 300,
        querySignature: DEFAULT_SIGNATURE
    };

    function formatReset(sec) {
        if (typeof sec !== 'number' || !Number.isFinite(sec)) return '--';
        const s = Math.max(0, Math.round(sec));
        if (s < 60) return `${s}s`;
        const m = Math.floor(s / 60);
        if (m < 60) return `${m}m`;
        const h = Math.floor(m / 60);
        const rm = m % 60;
        if (h < 24) return `${h}h${String(rm).padStart(2, '0')}m`;
        const d = Math.floor(h / 24);
        return `${d}d${String(h % 24).padStart(2, '0')}h`;
    }

    function formatMetricSummary(metric) {
        if (!metric || metric.available === false || typeof metric.remainingPct !== 'number') {
            return '--';
        }
        const usedStr = typeof metric.usedPct === 'number' ? `已用 ${metric.usedPct}%` : '';
        const rstStr = formatReset(metric.resetSeconds);
        return `余 ${metric.remainingPct}%${usedStr ? ` (${usedStr})` : ''} · ${rstStr}`;
    }

    function createController(variant) {
        const meta = VARIANT_META[variant] || VARIANT_META.fiveh;
        document.getElementById('variantTitle').textContent = meta.title;
        document.getElementById('variantDesc').textContent = meta.desc;

        const els = {
            mode: document.getElementById('mode'),
            cookie: document.getElementById('cookie'),
            proxyUrl: document.getElementById('proxyUrl'),
            refreshIntervalSec: document.getElementById('refreshIntervalSec'),
            querySignature: document.getElementById('querySignature'),
            secDemo: document.getElementById('secDemo'),
            secGeminiWeb: document.getElementById('secGeminiWeb'),
            btnOpenUsage: document.getElementById('btnOpenUsage'),
            btnSave: document.getElementById('btnSave'),
            btnRefresh: document.getElementById('btnRefresh'),
            statusBadge: document.getElementById('statusBadge'),
            statusDetail: document.getElementById('statusDetail'),
            metric5h: document.getElementById('metric5h'),
            metricWk: document.getElementById('metricWk')
        };

        function toggleSections(mode) {
            els.secDemo.classList.toggle('hidden', mode !== 'demo');
            els.secGeminiWeb.classList.toggle('hidden', mode !== 'gemini_web');
        }

        function fillForm(cfg) {
            const c = Object.assign({}, DEFAULT_FORM, cfg || {});
            els.mode.value = c.mode === 'gemini_web' ? 'gemini_web' : 'demo';
            els.cookie.value = c.cookie || '';
            els.proxyUrl.value = c.proxyUrl || '';
            els.refreshIntervalSec.value = String(c.refreshIntervalSec || 300);
            els.querySignature.value = c.querySignature || DEFAULT_SIGNATURE;
            toggleSections(els.mode.value);
        }

        function readForm() {
            const cookieText = els.cookie.value.trim();
            let mode = els.mode.value === 'gemini_web' ? 'gemini_web' : 'demo';
            if (cookieText && mode === 'demo') {
                mode = 'gemini_web';
                els.mode.value = 'gemini_web';
                toggleSections('gemini_web');
            }
            return {
                mode,
                cookie: cookieText,
                proxyUrl: els.proxyUrl.value.trim(),
                refreshIntervalSec: Math.max(15, Number(els.refreshIntervalSec.value) || 300),
                querySignature: els.querySignature.value.trim() || DEFAULT_SIGNATURE
            };
        }

        function updateStatusView({ snapshot, syncing }) {
            if (syncing) {
                els.statusBadge.className = 'status-pill status-sync';
                els.statusBadge.textContent = '正在刷新...';
                els.statusDetail.textContent = '正在请求 gemini.google.com/usage...';
                return;
            }
            if (!snapshot) {
                els.statusBadge.className = 'status-pill status-demo';
                els.statusBadge.textContent = '等待同步';
                return;
            }
            if (snapshot.ok) {
                els.statusBadge.className = snapshot.isDemo ? 'status-pill status-demo' : 'status-pill status-ok';
                els.statusBadge.textContent = snapshot.isDemo ? '演示模式' : (snapshot.planName || '已连接');
                const ts = new Date(snapshot.updatedAt || Date.now()).toLocaleTimeString();
                els.statusDetail.textContent = `${snapshot.sourceNote || ''} · 更新于 ${ts}`;
                els.metric5h.textContent = formatMetricSummary(snapshot.fiveHour);
                els.metricWk.textContent = formatMetricSummary(snapshot.weekly);
            } else {
                els.statusBadge.className = 'status-pill status-err';
                els.statusBadge.textContent = snapshot.errorCode || '错误';
                els.statusDetail.textContent = snapshot.errorMessage || '请求失败';
                els.metric5h.textContent = '--';
                els.metricWk.textContent = '--';
            }
        }

        els.mode.addEventListener('change', () => {
            toggleSections(els.mode.value);
        });

        els.cookie.addEventListener('input', () => {
            if (els.cookie.value.trim() && els.mode.value !== 'gemini_web') {
                els.mode.value = 'gemini_web';
                toggleSections('gemini_web');
            }
        });

        els.btnOpenUsage.addEventListener('click', () => {
            $websocket.sendToPlugin({ cmd: 'openUsagePage' });
        });

        els.btnSave.addEventListener('click', () => {
            const config = readForm();
            $websocket.sendToPlugin({ cmd: 'saveGlobalConfig', config });
        });

        els.btnRefresh.addEventListener('click', () => {
            $websocket.sendToPlugin({ cmd: 'manualRefresh' });
        });

        return {
            onSettings() {
                if ($websocket) {
                    $websocket.getGlobalSettings();
                    $websocket.sendToPlugin({ cmd: 'requestStatus' });
                }
            },
            onGlobalSettings(settings) {
                if (settings && typeof settings === 'object' && Object.keys(settings).length > 0) {
                    fillForm(settings);
                } else {
                    fillForm(DEFAULT_FORM);
                }
            },
            onPluginMessage(payload) {
                if (!payload || payload.type !== 'quotaStatus') return;
                if (payload.config) fillForm(payload.config);
                updateStatusView({ snapshot: payload.snapshot, syncing: payload.syncing });
            }
        };
    }

    global.QuotaPI = { createController };
})(window);
