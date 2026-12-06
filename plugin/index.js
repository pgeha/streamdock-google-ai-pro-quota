// ============================================================
// Google AI Pro Quota — StreamDock Plugin Backend (SDK v3)
// Default source: Official Antigravity CLI (`agy -p "/usage" --output-format json`)
// Alternative sources: gemini.google.com/usage (Web Cookie) & Demo mode
// Two independent Scheme-2 actions: fiveh (5H) & weekly (WK)
// ============================================================
const { Plugins, Actions, log } = require('./utils/plugin');
const {
    USAGE_PAGE_URL,
    DEFAULT_CONFIG,
    normalizeCookieInput,
    formatQuotaError,
    fetchQuotaSnapshot
} = require('./src/geminiWebClient');
const { renderVariantSvg } = require('./src/svgRenderer');

const plugin = new Plugins();

// Active key registry: context -> { variant, width, height, agyGroup }
const activeKeys = new Map();

// Shared runtime state across both action variants
let globalConfig = { ...DEFAULT_CONFIG };
let currentSnapshot = { ok: true, syncing: true, fiveHour: {}, weekly: {} };
let isSyncing = false;
let inFlightPromise = null;
let pollTimer = null;
let countdownTimer = null;
let lastSnapshotFetchedAt = 0;

function resolveEffectiveGroup(entry) {
    const keyGroup = entry?.agyGroup;
    if (keyGroup === 'gemini' || keyGroup === '3p') return keyGroup;
    return globalConfig.agyGroup === '3p' ? '3p' : 'gemini';
}

function buildRenderStateForEntry(entry) {
    const activeGroup = resolveEffectiveGroup(entry);
    if (isSyncing) {
        return { ...currentSnapshot, syncing: true, activeGroup };
    }
    if (!currentSnapshot.ok || !currentSnapshot.groups) {
        return { ...currentSnapshot, activeGroup };
    }
    const groupData = currentSnapshot.groups[activeGroup] || currentSnapshot.groups.gemini;
    if (!groupData) {
        return { ...currentSnapshot, activeGroup };
    }
    return {
        ...currentSnapshot,
        activeGroup,
        fiveHour: groupData.fiveHour,
        weekly: groupData.weekly
    };
}

function renderContext(context) {
    const entry = activeKeys.get(context);
    if (!entry) return;
    const width = entry.width || 144;
    const height = entry.height || 144;
    const dataUri = renderVariantSvg(entry.variant, buildRenderStateForEntry(entry), width, height);
    plugin.setImage(context, dataUri);
}

function renderAllActiveKeys() {
    for (const context of activeKeys.keys()) {
        renderContext(context);
    }
}

function pushStatusToPI() {
    if (!Actions.currentContext) return;
    const entry = activeKeys.get(Actions.currentContext);
    const activeGroup = resolveEffectiveGroup(entry);
    const resolvedSnapshot = buildRenderStateForEntry(entry);
    try {
        plugin.sendToPropertyInspector({
            type: 'quotaStatus',
            config: globalConfig,
            keyGroup: entry?.agyGroup || 'inherit',
            activeGroup,
            snapshot: isSyncing ? currentSnapshot : resolvedSnapshot,
            syncing: isSyncing
        });
    } catch (err) {
        log.error('sendToPropertyInspector failed:', err);
    }
}

function stopTimers() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
    }
}

function tickWindowReset(win) {
    if (win && typeof win.resetSeconds === 'number' && win.resetSeconds > 0) {
        win.resetSeconds = Math.max(0, win.resetSeconds - 60);
        return true;
    }
    return false;
}

function normalizeRefreshIntervalSec(val) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) {
        return Math.max(15, Math.round(num));
    }
    return 0;
}

function startTimers() {
    if (activeKeys.size === 0) return;

    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    const intervalSec = normalizeRefreshIntervalSec(globalConfig.refreshIntervalSec);
    if (intervalSec > 0) {
        pollTimer = setInterval(() => {
            refreshQuota({ manual: false });
        }, intervalSec * 1000);
    }

    if (!countdownTimer) {
        countdownTimer = setInterval(() => {
            if (!currentSnapshot || !currentSnapshot.ok || isSyncing) return;
            let changed = false;
            if (tickWindowReset(currentSnapshot.fiveHour)) changed = true;
            if (tickWindowReset(currentSnapshot.weekly)) changed = true;
            if (currentSnapshot.groups) {
                for (const grp of Object.values(currentSnapshot.groups)) {
                    if (tickWindowReset(grp?.fiveHour)) changed = true;
                    if (tickWindowReset(grp?.weekly)) changed = true;
                }
            }
            if (changed) renderAllActiveKeys();
        }, 60000);
    }
}

async function refreshQuota({ manual = false, triggerContext = null } = {}) {
    if (inFlightPromise) return inFlightPromise;

    const showSyncOverlay = manual || !currentSnapshot || !currentSnapshot.ok || currentSnapshot.syncing;
    isSyncing = showSyncOverlay;
    if (showSyncOverlay) {
        renderAllActiveKeys();
    }
    pushStatusToPI();

    inFlightPromise = (async () => {
        try {
            const snapshot = await fetchQuotaSnapshot(globalConfig, { manual });
            currentSnapshot = snapshot;
            lastSnapshotFetchedAt = Date.now();
            isSyncing = false;
            renderAllActiveKeys();
            pushStatusToPI();
            if (triggerContext) plugin.showOk(triggerContext);
            return snapshot;
        } catch (err) {
            log.error('fetchQuotaSnapshot error:', err);
            currentSnapshot = formatQuotaError(err);
            lastSnapshotFetchedAt = Date.now();
            isSyncing = false;
            renderAllActiveKeys();
            pushStatusToPI();
            if (triggerContext) plugin.showAlert(triggerContext);
            return currentSnapshot;
        } finally {
            inFlightPromise = null;
        }
    })();

    return inFlightPromise;
}

plugin.didReceiveGlobalSettings = ({ payload: { settings } }) => {
    const incoming = settings && typeof settings === 'object' ? { ...settings } : {};
    // Seamless v1 -> v2 -> v3 upgrade
    const version = Number(incoming.configVersion) || 0;
    if (version < 2 && (!incoming.cookie || !String(incoming.cookie).trim())) {
        incoming.mode = 'antigravity_cli';
    }
    if (version < 3) {
        incoming.refreshIntervalSec = 0;
        incoming.configVersion = 3;
    }
    globalConfig = Object.assign({}, DEFAULT_CONFIG, incoming);
    globalConfig.refreshIntervalSec = normalizeRefreshIntervalSec(globalConfig.refreshIntervalSec);
    log.info('didReceiveGlobalSettings loaded, mode =', globalConfig.mode, 'refreshIntervalSec =', globalConfig.refreshIntervalSec);
    if (activeKeys.size > 0) {
        startTimers();
        if (lastSnapshotFetchedAt === 0 || normalizeRefreshIntervalSec(globalConfig.refreshIntervalSec) > 0) {
            refreshQuota({ manual: false });
        }
    }
    pushStatusToPI();
};

function updateContextEntry(context, variant, payload = {}, agyGroup) {
    const prev = activeKeys.get(context) || { variant, width: 144, height: 144, agyGroup: 'inherit' };
    const nextWidth = Number.isFinite(payload.width) && payload.width > 0 ? payload.width : prev.width;
    const nextHeight = Number.isFinite(payload.height) && payload.height > 0 ? payload.height : prev.height;
    const nextGroup = agyGroup !== undefined ? agyGroup : prev.agyGroup;
    activeKeys.set(context, { variant, width: nextWidth, height: nextHeight, agyGroup: nextGroup });
}

/**
 * Factory creating each of the 2 UI variant action handlers.
 */
function createQuotaAction(variant) {
    return new Actions({
        default: { agyGroup: 'inherit' },

        _willAppear({ context, payload }) {
            updateContextEntry(context, variant, payload, this.data[context]?.agyGroup);
            renderContext(context);
            startTimers();
            const hasInterval = normalizeRefreshIntervalSec(globalConfig.refreshIntervalSec) > 0;
            if (lastSnapshotFetchedAt === 0 || (hasInterval && Date.now() - lastSnapshotFetchedAt > 15000)) {
                refreshQuota({ manual: false });
            }
        },

        keyUp({ context, payload }) {
            updateContextEntry(context, variant, payload, this.data[context]?.agyGroup);
            refreshQuota({ manual: true, triggerContext: context });
        },

        _didReceiveSettings({ context, payload }) {
            updateContextEntry(context, variant, payload, this.data[context]?.agyGroup);
            renderContext(context);
            pushStatusToPI();
        },

        _propertyInspectorDidAppear({ context }) {
            updateContextEntry(context, variant, {}, this.data[context]?.agyGroup);
            pushStatusToPI();
        },

        sendToPlugin({ context, payload }) {
            if (!payload || typeof payload !== 'object') return;
            if (payload.cmd === 'saveGlobalConfig' && payload.config) {
                const nextConfig = Object.assign({}, DEFAULT_CONFIG, payload.config, { configVersion: 3 });
                nextConfig.cookie = normalizeCookieInput(nextConfig.cookie);
                nextConfig.refreshIntervalSec = normalizeRefreshIntervalSec(nextConfig.refreshIntervalSec);
                globalConfig = nextConfig;
                plugin.setGlobalSettings(globalConfig);

                if (payload.keyGroup && this.data[context]) {
                    this.data[context].agyGroup = payload.keyGroup;
                    plugin.setSettings(context, this.data[context]);
                    updateContextEntry(context, variant, {}, payload.keyGroup);
                }

                startTimers();
                refreshQuota({ manual: true, triggerContext: context });
            } else if (payload.cmd === 'setKeyGroup' && payload.keyGroup) {
                if (this.data[context]) {
                    this.data[context].agyGroup = payload.keyGroup;
                    plugin.setSettings(context, this.data[context]);
                    updateContextEntry(context, variant, {}, payload.keyGroup);
                    renderContext(context);
                    pushStatusToPI();
                }
            } else if (payload.cmd === 'manualRefresh') {
                refreshQuota({ manual: true, triggerContext: context });
            } else if (payload.cmd === 'openUsagePage') {
                plugin.openUrl(USAGE_PAGE_URL);
            } else if (payload.cmd === 'requestStatus') {
                pushStatusToPI();
            }
        },

        _willDisappear({ context }) {
            activeKeys.delete(context);
            if (activeKeys.size === 0) {
                stopTimers();
            }
        }
    });
}

// Property names MUST match the last segment of each action UUID in manifest.json
plugin.fiveh = createQuotaAction('fiveh');
plugin.weekly = createQuotaAction('weekly');
