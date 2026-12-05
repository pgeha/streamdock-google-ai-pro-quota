/**
 * SVG Tiny 1.2 Renderer for StreamDock keys (Scheme 2 Dashboard Bar Style).
 * Supports two independent actions: 'fiveh' (5-Hour Quota) and 'weekly' (Weekly Quota).
 *
 * Rules enforced:
 * - NO <style>, class=, <filter>, <clipPath>, <mask>, <foreignObject>, or raw #hex colors.
 * - ALL colors use rgb(r,g,b) or named colors.
 * - ALL output is URL-encoded with encodeURIComponent(svg) inside data:image/svg+xml;charset=utf8,...
 * - ALL layouts scale dynamically to payload.width x payload.height.
 */

const COLORS = {
    bgSlate: 'rgb(15,23,42)',
    track: 'rgb(45,56,76)',
    textWhite: 'rgb(248,250,252)',
    textMuted: 'rgb(148,163,184)',
    textDim: 'rgb(100,116,139)',
    green: 'rgb(34,197,94)',
    amber: 'rgb(245,158,11)',
    red: 'rgb(239,68,68)',
    blue: 'rgb(66,133,244)',
    gRed: 'rgb(234,67,53)',
    gYellow: 'rgb(251,188,5)',
    gGreen: 'rgb(52,168,83)'
};

function getStatusColor(pct) {
    if (pct >= 50) return COLORS.green;
    if (pct >= 20) return COLORS.amber;
    return COLORS.red;
}

/**
 * Format seconds into compact readable countdown (e.g. 4h12m, 45m, 3d06h).
 * @param {number} seconds
 * @returns {string}
 */
function formatDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s < 60) return `${s}s`;
    const totalMin = Math.floor(s / 60);
    if (totalMin < 60) return `${totalMin}m`;
    const totalHours = Math.floor(totalMin / 60);
    const remMin = totalMin % 60;
    if (totalHours < 24) {
        return `${totalHours}h${String(remMin).padStart(2, '0')}m`;
    }
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    return `${days}d${String(remHours).padStart(2, '0')}h`;
}

function formatClockTime(tsMs) {
    const d = new Date(tsMs || Date.now());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function escapeXml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function toDataUri(svg) {
    return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}

function buildGoogleAccentStripe(padX, stripeY, innerW, stripeH) {
    const gap = Math.max(2, Math.round(innerW * 0.025));
    const segW = Math.round((innerW - gap * 3) / 4);
    const lastW = innerW - (segW + gap) * 3;
    const rx = Math.max(1, Math.round(stripeH / 2));
    return `<rect x="${padX}" y="${stripeY}" width="${segW}" height="${stripeH}" rx="${rx}" fill="${COLORS.blue}"/>` +
        `<rect x="${padX + segW + gap}" y="${stripeY}" width="${segW}" height="${stripeH}" rx="${rx}" fill="${COLORS.gRed}"/>` +
        `<rect x="${padX + (segW + gap) * 2}" y="${stripeY}" width="${segW}" height="${stripeH}" rx="${rx}" fill="${COLORS.gYellow}"/>` +
        `<rect x="${padX + (segW + gap) * 3}" y="${stripeY}" width="${lastW}" height="${stripeH}" rx="${rx}" fill="${COLORS.gGreen}"/>`;
}

function getScopeHeaderTitle(scope, activeGroup) {
    if (activeGroup === '3p') {
        return scope === 'weekly' ? '3P WK' : '3P 5H';
    }
    return scope === 'weekly' ? 'WK QUOTA' : '5H QUOTA';
}

function renderSyncingOrError({ scope, activeGroup, syncing, errorCode, width, height }) {
    const w = width;
    const h = height;
    const s = Math.min(w, h);
    const padX = Math.round(w * 0.095);
    const innerW = w - padX * 2;
    const stripeY = Math.round(h * 0.065);
    const stripeH = Math.max(4, Math.round(s * 0.036));
    const headerFs = Math.max(9, Math.round(s * 0.095));
    const mainFs = Math.max(13, Math.round(s * (syncing ? 0.19 : 0.165)));
    const subFs = Math.max(9, Math.round(s * 0.092));
    const accent = syncing ? COLORS.blue : COLORS.red;
    const title = getScopeHeaderTitle(scope, activeGroup);
    const statusBadge = syncing ? 'SYNC' : 'ERR';
    const mainText = syncing ? 'SYNC...' : escapeXml(errorCode || 'API ERR');
    const hintText = syncing ? 'REFRESHING' : 'TAP RETRY';

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" rx="${Math.round(s * 0.14)}" fill="${COLORS.bgSlate}"/>` +
        buildGoogleAccentStripe(padX, stripeY, innerW, stripeH) +
        `<text x="${padX}" y="${Math.round(h * 0.24)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${COLORS.textWhite}">${title}</text>` +
        `<text x="${w - padX}" y="${Math.round(h * 0.24)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${accent}" text-anchor="end">${statusBadge}</text>` +
        `<text x="${Math.round(w / 2)}" y="${Math.round(h * 0.56)}" font-family="Arial, Helvetica, sans-serif" font-size="${mainFs}" font-weight="bold" fill="${COLORS.textWhite}" text-anchor="middle">${mainText}</text>` +
        `<text x="${Math.round(w / 2)}" y="${Math.round(h * 0.80)}" font-family="Arial, Helvetica, sans-serif" font-size="${subFs}" font-weight="bold" fill="${accent}" text-anchor="middle">${hintText}</text>` +
        `</svg>`;
    return toDataUri(svg);
}

/**
 * Render Scheme 2 Dashboard Card for a single quota scope ('fiveh' | 'weekly').
 */
function renderQuotaBarCard({ scope, state, width = 144, height = 144 }) {
    const activeGroup = state.activeGroup || 'gemini';
    if (state.syncing || !state.ok) {
        return renderSyncingOrError({
            scope,
            activeGroup,
            syncing: !!state.syncing,
            errorCode: state.errorCode,
            width,
            height
        });
    }

    const w = width;
    const h = height;
    const s = Math.min(w, h);
    const padX = Math.round(w * 0.095);
    const innerW = w - padX * 2;

    const metric = (scope === 'weekly' ? state.weekly : state.fiveHour) || {};
    const isAvailable = metric.available !== false && typeof metric.remainingPct === 'number' && Number.isFinite(metric.remainingPct);
    const pct = isAvailable ? Math.max(0, Math.min(100, Math.round(metric.remainingPct))) : null;
    const statusColor = isAvailable ? getStatusColor(pct) : COLORS.textMuted;
    const pctDisplay = isAvailable ? `${pct}%` : '--%';
    const title = getScopeHeaderTitle(scope, activeGroup);
    const badgeText = state.isDemo ? 'DEMO' : 'LIVE';
    const badgeColor = state.isDemo ? COLORS.gYellow : COLORS.green;

    const stripeY = Math.round(h * 0.065);
    const stripeH = Math.max(4, Math.round(s * 0.036));
    const headerFs = Math.max(9, Math.round(s * 0.095));
    const heroFs = Math.max(20, Math.round(s * 0.30));
    const footerFs = Math.max(8, Math.round(s * 0.09));

    const barH = Math.max(10, Math.round(s * 0.105));
    const barY = Math.round(h * 0.65);
    const fillW = isAvailable && pct > 0 ? Math.max(barH, Math.round((innerW * pct) / 100)) : 0;
    const fillRect = fillW > 0
        ? `<rect x="${padX}" y="${barY}" width="${fillW}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${statusColor}"/>`
        : '';

    const hasReset = typeof metric.resetSeconds === 'number' && Number.isFinite(metric.resetSeconds);
    const resetTxt = hasReset ? escapeXml(formatDuration(metric.resetSeconds)) : '--';
    const syncClock = escapeXml(formatClockTime(state.updatedAt));

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" rx="${Math.round(s * 0.14)}" fill="${COLORS.bgSlate}"/>` +
        buildGoogleAccentStripe(padX, stripeY, innerW, stripeH) +
        `<text x="${padX}" y="${Math.round(h * 0.24)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${COLORS.textWhite}">${title}</text>` +
        `<text x="${w - padX}" y="${Math.round(h * 0.24)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${badgeColor}" text-anchor="end">${badgeText}</text>` +
        `<text x="${Math.round(w / 2)}" y="${Math.round(h * 0.55)}" font-family="Arial, Helvetica, sans-serif" font-size="${heroFs}" font-weight="bold" fill="${statusColor}" text-anchor="middle">${pctDisplay}</text>` +
        `<rect x="${padX}" y="${barY}" width="${innerW}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${COLORS.track}"/>` +
        fillRect +
        `<text x="${padX}" y="${Math.round(h * 0.915)}" font-family="Arial, Helvetica, sans-serif" font-size="${footerFs}" font-weight="bold" fill="${COLORS.textWhite}">RST ${resetTxt}</text>` +
        `<text x="${w - padX}" y="${Math.round(h * 0.915)}" font-family="Arial, Helvetica, sans-serif" font-size="${footerFs}" font-weight="bold" fill="${COLORS.textMuted}" text-anchor="end">${syncClock}</text>` +
        `</svg>`;

    return toDataUri(svg);
}

function renderFiveHourSvg(state, width = 144, height = 144) {
    return renderQuotaBarCard({ scope: 'fiveh', state, width, height });
}

function renderWeeklySvg(state, width = 144, height = 144) {
    return renderQuotaBarCard({ scope: 'weekly', state, width, height });
}

function renderVariantSvg(variant, state, width = 144, height = 144) {
    if (variant === 'weekly') return renderWeeklySvg(state, width, height);
    return renderFiveHourSvg(state, width, height);
}

module.exports = {
    COLORS,
    getStatusColor,
    formatDuration,
    renderQuotaBarCard,
    renderFiveHourSvg,
    renderWeeklySvg,
    renderVariantSvg
};
