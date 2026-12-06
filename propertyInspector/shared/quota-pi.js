/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />

(function (global) {
    const VARIANT_META = {
        fiveh: {
            title: '5小时限额（方案 2 仪表板风）',
            desc: '实时显示 Antigravity / Gemini Pro 5H 余量与重置倒计时'
        },
        weekly: {
            title: '周限额（方案 2 仪表板风）',
            desc: '实时显示 Antigravity / Gemini Pro 每周余量与重置倒计时'
        }
    };

    const DEFAULT_SIGNATURE = '2/dWbCvkVB0X16r9NPnxifeOAAqdCqMf0xeWvau9yPy7g=';

    const DEFAULT_FORM = {
        configVersion: 3,
        mode: 'antigravity_cli',
        agyPath: '',
        agyGroup: 'gemini',
        cookie: '',
        proxyUrl: '',
        refreshIntervalSec: 0,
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
            keyGroup: document.getElementById('keyGroup'),
            agyPath: document.getElementById('agyPath'),
            cookie: document.getElementById('cookie'),
            proxyUrl: document.getElementById('proxyUrl'),
            refreshIntervalSec: document.getElementById('refreshIntervalSec'),
            querySignature: document.getElementById('querySignature'),
            secAgyCli: document.getElementById('secAgyCli'),
            secGeminiWeb: document.getElementById('secGeminiWeb'),
            secDemo: document.getElementById('secDemo'),
            secWebAdvanced: document.getElementById('secWebAdvanced'),
            btnOpenUsage: document.getElementById('btnOpenUsage'),
            btnSave: document.getElementById('btnSave'),
            btnRefresh: document.getElementById('btnRefresh'),
            statusBadge: document.getElementById('statusBadge'),
            statusDetail: document.getElementById('statusDetail'),
            metric5h: document.getElementById('metric5h'),
            metricWk: document.getElementById('metricWk'),
            groupSummary: document.getElementById('groupSummary')
        };

        function normalizeMode(val) {
            if (val === 'gemini_web' || val === 'demo') return val;
            return 'antigravity_cli';
        }

        function toggleSections(mode) {
            els.secAgyCli.classList.toggle('hidden', mode !== 'antigravity_cli');
            els.secGeminiWeb.classList.toggle('hidden', mode !== 'gemini_web');
            els.secWebAdvanced.classList.toggle('hidden', mode !== 'gemini_web');
            els.secDemo.classList.toggle('hidden', mode !== 'demo');
        }

        function fillForm(cfg, keyGroup) {
            const c = Object.assign({}, DEFAULT_FORM, cfg || {});
            const mode = normalizeMode(c.mode);
            els.mode.value = mode;
            els.agyPath.value = c.agyPath || '';
            els.cookie.value = c.cookie || '';
            els.proxyUrl.value = c.proxyUrl || '';
            const iv = Number(c.refreshIntervalSec);
            els.refreshIntervalSec.value = String(Number.isFinite(iv) && iv > 0 ? Math.round(iv) : 0);
            els.querySignature.value = c.querySignature || DEFAULT_SIGNATURE;
            if (keyGroup) {
                els.keyGroup.value = ['inherit', 'gemini', '3p'].includes(keyGroup) ? keyGroup : 'inherit';
            }
            toggleSections(mode);
        }

        function readForm() {
            const cookieText = els.cookie.value.trim();
            const mode = normalizeMode(els.mode.value);
            const iv = Number(els.refreshIntervalSec.value);
            return {
                configVersion: 3,
                mode,
                agyPath: els.agyPath.value.trim(),
                agyGroup: els.keyGroup.value === '3p' ? '3p' : 'gemini',
                cookie: cookieText,
                proxyUrl: els.proxyUrl.value.trim(),
                refreshIntervalSec: (Number.isFinite(iv) && iv > 0) ? Math.max(15, Math.round(iv)) : 0,
                querySignature: els.querySignature.value.trim() || DEFAULT_SIGNATURE
            };
        }

        function updateStatusView({ snapshot, syncing, activeGroup }) {
            if (syncing) {
                els.statusBadge.className = 'status-pill status-sync';
                els.statusBadge.textContent = '正在刷新...';
                els.statusDetail.textContent = '正在获取最新配额余量...';
                return;
            }
            if (!snapshot) {
                els.statusBadge.className = 'status-pill status-demo';
                els.statusBadge.textContent = '等待同步';
                return;
            }
            if (snapshot.ok) {
                els.statusBadge.className = snapshot.isDemo ? 'status-pill status-demo' : 'status-pill status-ok';
                const groupLabel = activeGroup === '3p' ? 'Claude/GPT' : 'Gemini';
                els.statusBadge.textContent = snapshot.isDemo
                    ? '演示模式'
                    : (snapshot.source === 'antigravity_cli' ? `Antigravity · ${groupLabel}` : (snapshot.planName || '已连接'));
                const ts = new Date(snapshot.updatedAt || Date.now()).toLocaleTimeString();
                els.statusDetail.textContent = `${snapshot.sourceNote || ''} · 更新于 ${ts}`;
                els.metric5h.textContent = formatMetricSummary(snapshot.fiveHour);
                els.metricWk.textContent = formatMetricSummary(snapshot.weekly);

                if (snapshot.groups && snapshot.groups.gemini && snapshot.groups['3p']) {
                    const g = snapshot.groups.gemini;
                    const t = snapshot.groups['3p'];
                    els.groupSummary.classList.remove('hidden');
                    els.groupSummary.textContent =
                        `Gemini 组: 5H ${g.fiveHour.remainingPct ?? '--'}% / 周 ${g.weekly.remainingPct ?? '--'}%  |  ` +
                        `Claude/GPT 组: 5H ${t.fiveHour.remainingPct ?? '--'}% / 周 ${t.weekly.remainingPct ?? '--'}%`;
                } else {
                    els.groupSummary.classList.add('hidden');
                }
            } else {
                els.statusBadge.className = 'status-pill status-err';
                els.statusBadge.textContent = snapshot.errorCode || '错误';
                els.statusDetail.textContent = snapshot.errorMessage || '请求失败';
                els.metric5h.textContent = '--';
                els.metricWk.textContent = '--';
                els.groupSummary.classList.add('hidden');
            }
        }

        els.mode.addEventListener('change', () => {
            toggleSections(els.mode.value);
        });

        els.keyGroup.addEventListener('change', () => {
            $websocket.sendToPlugin({ cmd: 'setKeyGroup', keyGroup: els.keyGroup.value });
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
            $websocket.sendToPlugin({
                cmd: 'saveGlobalConfig',
                config,
                keyGroup: els.keyGroup.value
            });
        });

        els.btnRefresh.addEventListener('click', () => {
            $websocket.sendToPlugin({ cmd: 'manualRefresh' });
        });

        return {
            onSettings(settings) {
                if (settings && typeof settings === 'object' && settings.agyGroup) {
                    els.keyGroup.value = ['inherit', 'gemini', '3p'].includes(settings.agyGroup) ? settings.agyGroup : 'inherit';
                }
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
                if (payload.config) fillForm(payload.config, payload.keyGroup);
                updateStatusView({
                    snapshot: payload.snapshot,
                    syncing: payload.syncing,
                    activeGroup: payload.activeGroup
                });
            }
        };
    }

    global.QuotaPI = { createController };
})(window);
