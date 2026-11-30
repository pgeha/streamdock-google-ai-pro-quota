// ============================================================
// Google AI Pro Quota — StreamDock Plugin Backend (SDK v3)
// Data source: https://gemini.google.com/usage (Web GraphQL)
// Two independent Scheme-2 actions: fiveh (5H) & weekly (WK)
// ============================================================
const { Plugins, Actions, log } = require('./utils/plugin');
const {
    USAGE_PAGE_URL,
    DEFAULT_CONFIG,
    normalizeCookieInput,
    formatQuotaError,
    buildDemoSnapshot,
    fetchQuotaSnapshot
} = require('./src/geminiWebClient');
const { renderVariantSvg } = require('./src/svgRenderer');

const plugin = new Plugins();

// Active key registry: context -> { variant, width, height }
const activeKeys = new Map();

// Shared runtime state across both action variants
let globalConfig = { ...DEFAULT_CONFIG };
let currentSnapshot = buildDemoSnapshot();
let isSyncing = false;
let inFlightPromise = null;
let pollTimer = null;
let countdownTimer = null;
let lastSnapshotFetchedAt = 0;

function getRenderState() {
    if (isSyncing) {
        return { ...currentSnapshot, syncing: true };
    }
    return currentSnapshot;
}

function renderContext(context) {
    const entry = activeKeys.get(context);
    if (!entry) return;
    const width = entry.width || 144;
    const height = entry.height || 144;
    const dataUri = renderVariantSvg(entry.variant, getRenderState(), width, height);
    plugin.setImage(context, dataUri);
}

function renderAllActiveKeys() {
    for (const context of activeKeys.keys()) {
        renderContext(context);
    }
}

function pushStatusToPI() {
    if (!Actions.currentContext) return;
    try {
        plugin.sendToPropertyInspector({
            type: 'quotaStatus',
            config: globalConfig,
            snapshot: currentSnapshot,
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

function startTimers() {
    if (activeKeys.size === 0) return;

    if (pollTimer) clearInterval(pollTimer);
    const intervalSec = Math.max(15, Number(globalConfig.refreshIntervalSec) || 300);
    pollTimer = setInterval(() => {
        refreshQuota({ manual: false });
    }, intervalSec * 1000);

    if (!countdownTimer) {
        countdownTimer = setInterval(() => {
            if (!currentSnapshot || !currentSnapshot.ok || isSyncing) return;
            let changed = false;
            if (typeof currentSnapshot.fiveHour?.resetSeconds === 'number' && currentSnapshot.fiveHour.resetSeconds > 0) {
                currentSnapshot.fiveHour.resetSeconds = Math.max(0, currentSnapshot.fiveHour.resetSeconds - 60);
                changed = true;
            }
            if (typeof currentSnapshot.weekly?.resetSeconds === 'number' && currentSnapshot.weekly.resetSeconds > 0) {
                currentSnapshot.weekly.resetSeconds = Math.max(0, currentSnapshot.weekly.resetSeconds - 60);
                changed = true;
            }
            if (changed) renderAllActiveKeys();
        }, 60000);
    }
}

async function refreshQuota({ manual = false, triggerContext = null } = {}) {
    if (inFlightPromise) return inFlightPromise;

    isSyncing = true;
    renderAllActiveKeys();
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
    const incoming = settings && typeof settings === 'object' ? settings : {};
    globalConfig = Object.assign({}, DEFAULT_CONFIG, incoming);
    log.info('didReceiveGlobalSettings loaded, mode =', globalConfig.mode);
    if (activeKeys.size > 0) {
        startTimers();
        refreshQuota({ manual: false });
    }
    pushStatusToPI();
};

function updateContextDimensions(context, variant, payload = {}) {
    const prev = activeKeys.get(context) || { variant, width: 144, height: 144 };
    const nextWidth = Number.isFinite(payload.width) && payload.width > 0 ? payload.width : prev.width;
    const nextHeight = Number.isFinite(payload.height) && payload.height > 0 ? payload.height : prev.height;
    activeKeys.set(context, { variant, width: nextWidth, height: nextHeight });
}

/**
 * Factory creating each of the 2 UI variant action handlers.
 */
function createQuotaAction(variant) {
    return new Actions({
        default: {},

        _willAppear({ context, payload }) {
            updateContextDimensions(context, variant, payload);
            renderContext(context);
            startTimers();
            if (Date.now() - lastSnapshotFetchedAt > 15000) {
                refreshQuota({ manual: false });
            }
        },

        keyUp({ context, payload }) {
            updateContextDimensions(context, variant, payload);
            refreshQuota({ manual: true, triggerContext: context });
        },

        _didReceiveSettings({ context, payload }) {
            updateContextDimensions(context, variant, payload);
            renderContext(context);
        },

        _propertyInspectorDidAppear({ context }) {
            updateContextDimensions(context, variant);
            pushStatusToPI();
        },

        sendToPlugin({ context, payload }) {
            if (!payload || typeof payload !== 'object') return;
            if (payload.cmd === 'saveGlobalConfig' && payload.config) {
                const nextConfig = Object.assign({}, DEFAULT_CONFIG, payload.config);
                nextConfig.cookie = normalizeCookieInput(nextConfig.cookie);
                globalConfig = nextConfig;
                plugin.setGlobalSettings(globalConfig);
                startTimers();
                refreshQuota({ manual: true, triggerContext: context });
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
