/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />

(function (global) {
    const VARIANT_META = {
        gauge: {
            title: '方案 A：环形仪表风',
            desc: '5H 环形弧线 + 周余量条 + 倒计时'
        },
        bars: {
            title: '方案 B：双进度条仪表板',
            desc: '5H 与 WK 双条直观对比 + 同步时间'
        },
        minimal: {
            title: '方案 C：高对比大字卡片',
            desc: '超大字号主余量 + 底部分栏信息'
        }
    };

    const DEFAULT_FORM = {
        authMode: 'demo',
        projectId: '',
        service: 'generativelanguage.googleapis.com',
        serviceAccountJson: '',
        serviceAccountPath: '',
        oauthClientId: '',
        oauthClientSecret: '',
        oauthRefreshToken: '',
        oauthJsonPath: '',
        accessToken: '',
        proxyUrl: '',
        refreshIntervalSec: 300,
        limit5h: 0,
        limitWeekly: 0
    };

    function formatReset(sec) {
        const s = Math.max(0, Math.round(Number(sec) || 0));
        if (s < 60) return `${s}s`;
        const m = Math.floor(s / 60);
        if (m < 60) return `${m}m`;
        const h = Math.floor(m / 60);
        const rm = m % 60;
        if (h < 24) return `${h}h${String(rm).padStart(2, '0')}m`;
        const d = Math.floor(h / 24);
        return `${d}d${String(h % 24).padStart(2, '0')}h`;
    }

    function createController(variant) {
        const meta = VARIANT_META[variant] || VARIANT_META.gauge;
        document.getElementById('variantTitle').textContent = meta.title;
        document.getElementById('variantDesc').textContent = meta.desc;

        const els = {
            authMode: document.getElementById('authMode'),
            projectId: document.getElementById('projectId'),
            service: document.getElementById('service'),
            serviceAccountPath: document.getElementById('serviceAccountPath'),
            serviceAccountJson: document.getElementById('serviceAccountJson'),
            saFilePicker: document.getElementById('saFilePicker'),
            oauthJsonPath: document.getElementById('oauthJsonPath'),
            oauthFilePicker: document.getElementById('oauthFilePicker'),
            oauthClientId: document.getElementById('oauthClientId'),
            oauthClientSecret: document.getElementById('oauthClientSecret'),
            oauthRefreshToken: document.getElementById('oauthRefreshToken'),
            accessToken: document.getElementById('accessToken'),
            proxyUrl: document.getElementById('proxyUrl'),
            refreshIntervalSec: document.getElementById('refreshIntervalSec'),
            limit5h: document.getElementById('limit5h'),
            limitWeekly: document.getElementById('limitWeekly'),
            secDemo: document.getElementById('secDemo'),
            secServiceAccount: document.getElementById('secServiceAccount'),
            secOAuth: document.getElementById('secOAuth'),
            secAccessToken: document.getElementById('secAccessToken'),
            secGcpCommon: document.getElementById('secGcpCommon'),
            btnSave: document.getElementById('btnSave'),
            btnRefresh: document.getElementById('btnRefresh'),
            statusBadge: document.getElementById('statusBadge'),
            statusDetail: document.getElementById('statusDetail'),
            metric5h: document.getElementById('metric5h'),
            metricWk: document.getElementById('metricWk')
        };

        function toggleSections(mode) {
            els.secDemo.classList.toggle('hidden', mode !== 'demo');
            els.secServiceAccount.classList.toggle('hidden', mode !== 'service_account');
            els.secOAuth.classList.toggle('hidden', mode !== 'oauth_refresh');
            els.secAccessToken.classList.toggle('hidden', mode !== 'access_token');
            els.secGcpCommon.classList.toggle('hidden', mode === 'demo');
        }

        function fillForm(cfg) {
            const c = Object.assign({}, DEFAULT_FORM, cfg || {});
            els.authMode.value = c.authMode || 'demo';
            els.projectId.value = c.projectId || '';
            els.service.value = c.service || 'generativelanguage.googleapis.com';
            els.serviceAccountPath.value = c.serviceAccountPath || '';
            els.serviceAccountJson.value = c.serviceAccountJson || '';
            els.oauthJsonPath.value = c.oauthJsonPath || '';
            els.oauthClientId.value = c.oauthClientId || '';
            els.oauthClientSecret.value = c.oauthClientSecret || '';
            els.oauthRefreshToken.value = c.oauthRefreshToken || '';
            els.accessToken.value = c.accessToken || '';
            els.proxyUrl.value = c.proxyUrl || '';
            els.refreshIntervalSec.value = String(c.refreshIntervalSec || 300);
            els.limit5h.value = String(c.limit5h || 0);
            els.limitWeekly.value = String(c.limitWeekly || 0);
            toggleSections(els.authMode.value);
        }

        function readForm() {
            return {
                authMode: els.authMode.value || 'demo',
                projectId: els.projectId.value.trim(),
                service: els.service.value,
                serviceAccountPath: els.serviceAccountPath.value.trim(),
                serviceAccountJson: els.serviceAccountJson.value.trim(),
                oauthJsonPath: els.oauthJsonPath.value.trim(),
                oauthClientId: els.oauthClientId.value.trim(),
                oauthClientSecret: els.oauthClientSecret.value.trim(),
                oauthRefreshToken: els.oauthRefreshToken.value.trim(),
                accessToken: els.accessToken.value.trim(),
                proxyUrl: els.proxyUrl.value.trim(),
                refreshIntervalSec: Math.max(15, Number(els.refreshIntervalSec.value) || 300),
                limit5h: Math.max(0, Number(els.limit5h.value) || 0),
                limitWeekly: Math.max(0, Number(els.limitWeekly.value) || 0)
            };
        }

        function updateStatusView({ snapshot, syncing }) {
            if (syncing) {
                els.statusBadge.className = 'status-pill status-sync';
                els.statusBadge.textContent = '正在刷新...';
                els.statusDetail.textContent = '正在请求最新配额数据...';
                return;
            }
            if (!snapshot) {
                els.statusBadge.className = 'status-pill status-demo';
                els.statusBadge.textContent = '等待同步';
                return;
            }
            if (snapshot.ok) {
                els.statusBadge.className = snapshot.isDemo ? 'status-pill status-demo' : 'status-pill status-ok';
                els.statusBadge.textContent = snapshot.isDemo ? '演示模式' : '已连接 GCP';
                const ts = new Date(snapshot.updatedAt || Date.now()).toLocaleTimeString();
                els.statusDetail.textContent = `${snapshot.sourceNote || ''} · 更新于 ${ts}`;
                els.metric5h.textContent = `${snapshot.fiveHour.remainingPct}% (${snapshot.fiveHour.used}/${snapshot.fiveHour.limit}) · ${formatReset(snapshot.fiveHour.resetSeconds)}`;
                els.metricWk.textContent = `${snapshot.weekly.remainingPct}% (${snapshot.weekly.used}/${snapshot.weekly.limit})`;
            } else {
                els.statusBadge.className = 'status-pill status-err';
                els.statusBadge.textContent = snapshot.errorCode || '错误';
                els.statusDetail.textContent = snapshot.errorMessage || '请求失败';
                els.metric5h.textContent = '--';
                els.metricWk.textContent = '--';
            }
        }

        // Event bindings
        els.authMode.addEventListener('change', () => {
            toggleSections(els.authMode.value);
        });

        $emit.on('File-saFilePicker', (data) => {
            const chosen = Array.isArray(data) ? data[0] : (data?.path || data || '');
            if (chosen) els.serviceAccountPath.value = String(chosen);
        });

        $emit.on('File-oauthFilePicker', (data) => {
            const chosen = Array.isArray(data) ? data[0] : (data?.path || data || '');
            if (chosen) els.oauthJsonPath.value = String(chosen);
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
