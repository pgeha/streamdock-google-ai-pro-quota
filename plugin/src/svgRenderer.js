/**
 * SVG Tiny 1.2 Renderer for StreamDock keys (3 distinct high-legibility UI styles).
 *
 * Rules enforced:
 * - NO <style>, class=, <filter>, <clipPath>, <mask>, <foreignObject>, or raw #hex colors.
 * - ALL colors use rgb(r,g,b) or named colors.
 * - ALL output is URL-encoded with encodeURIComponent(svg) inside data:image/svg+xml;charset=utf8,...
 * - ALL layouts scale dynamically to payload.width x payload.height.
 */

const COLORS = {
    bgSlate: 'rgb(15,23,42)',
    bgCard: 'rgb(24,33,52)',
    bgBlack: 'rgb(10,12,18)',
    track: 'rgb(45,56,76)',
    divider: 'rgb(42,52,72)',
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

/**
 * Build an SVG arc path starting at 12 o'clock going clockwise.
 */
function describeClockwiseArc(cx, cy, r, pct) {
    const clamped = Math.max(0, Math.min(100, pct));
    const angleDeg = (clamped / 100) * 360;
    const startRad = -Math.PI / 2;
    const endRad = startRad + (angleDeg * Math.PI) / 180;
    const x1 = (cx + r * Math.cos(startRad)).toFixed(2);
    const y1 = (cy + r * Math.sin(startRad)).toFixed(2);
    const x2 = (cx + r * Math.cos(endRad)).toFixed(2);
    const y2 = (cy + r * Math.sin(endRad)).toFixed(2);
    const largeArc = angleDeg > 180 ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2}`;
}

function renderSyncingOrError({ variant, syncing, errorCode, width, height }) {
    const w = width;
    const h = height;
    const s = Math.min(w, h);
    const bg = variant === 'minimal' ? COLORS.bgBlack : COLORS.bgSlate;
    const accent = syncing ? COLORS.blue : COLORS.red;
    const badge = syncing ? 'SYNC...' : escapeXml(errorCode || 'API ERR');
    const hint = syncing ? 'REFRESHING' : 'TAP RETRY';
    const mainFs = Math.max(12, Math.round(s * (syncing ? 0.19 : 0.17)));
    const subFs = Math.max(9, Math.round(s * 0.10));
    const pad = Math.round(s * 0.08);

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" rx="${Math.round(s * 0.14)}" fill="${bg}"/>` +
        `<rect x="${pad}" y="${pad}" width="${w - pad * 2}" height="${Math.max(4, Math.round(s * 0.04))}" rx="2" fill="${accent}"/>` +
        `<text x="${Math.round(w / 2)}" y="${Math.round(h * 0.28)}" font-family="Arial, Helvetica, sans-serif" font-size="${subFs}" font-weight="bold" fill="${COLORS.textMuted}" text-anchor="middle">AI PRO</text>` +
        `<text x="${Math.round(w / 2)}" y="${Math.round(h * 0.56)}" font-family="Arial, Helvetica, sans-serif" font-size="${mainFs}" font-weight="bold" fill="${COLORS.textWhite}" text-anchor="middle">${badge}</text>` +
        `<text x="${Math.round(w / 2)}" y="${Math.round(h * 0.78)}" font-family="Arial, Helvetica, sans-serif" font-size="${subFs}" font-weight="bold" fill="${accent}" text-anchor="middle">${hint}</text>` +
        `</svg>`;
    return toDataUri(svg);
}

/**
 * Style A: Ring Gauge (环形仪表风)
 */
function renderGaugeSvg(state, width = 144, height = 144) {
    if (state.syncing || !state.ok) {
        return renderSyncingOrError({
            variant: 'gauge',
            syncing: !!state.syncing,
            errorCode: state.errorCode,
            width,
            height
        });
    }

    const w = width;
    const h = height;
    const s = Math.min(w, h);
    const pct5h = state.fiveHour.remainingPct;
    const pctWk = state.weekly.remainingPct;
    const color5h = getStatusColor(pct5h);
    const colorWk = getStatusColor(pctWk);
    const resetTxt = escapeXml(formatDuration(state.fiveHour.resetSeconds));
    const tagTxt = state.isDemo ? 'DEMO' : 'AI PRO';

    const cx = Math.round(w / 2);
    const cy = Math.round(h * 0.49);
    const r = Math.round(s * 0.255);
    const strokeW = Math.max(6, Math.round(s * 0.075));

    const headerFs = Math.max(9, Math.round(s * 0.095));
    const pctFs = Math.max(16, Math.round(s * 0.215));
    const subFs = Math.max(8, Math.round(s * 0.088));
    const barW = Math.round(w * 0.76);
    const barX = Math.round((w - barW) / 2);
    const barY = Math.round(h * 0.875);
    const barH = Math.max(6, Math.round(s * 0.058));
    const fillW = Math.max(pctWk > 0 ? barH : 0, Math.round((barW * pctWk) / 100));

    let arcElement = '';
    if (pct5h >= 99.5) {
        arcElement = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color5h}" stroke-width="${strokeW}"/>`;
    } else if (pct5h > 0.5) {
        arcElement = `<path d="${describeClockwiseArc(cx, cy, r, pct5h)}" fill="none" stroke="${color5h}" stroke-width="${strokeW}" stroke-linecap="round"/>`;
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" rx="${Math.round(s * 0.14)}" fill="${COLORS.bgSlate}"/>` +
        `<text x="${Math.round(w * 0.09)}" y="${Math.round(h * 0.145)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${state.isDemo ? COLORS.gYellow : COLORS.textMuted}">${tagTxt}</text>` +
        `<text x="${Math.round(w * 0.91)}" y="${Math.round(h * 0.145)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${COLORS.textWhite}" text-anchor="end">${resetTxt}</text>` +
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${COLORS.track}" stroke-width="${strokeW}"/>` +
        arcElement +
        `<text x="${cx}" y="${Math.round(cy + pctFs * 0.24)}" font-family="Arial, Helvetica, sans-serif" font-size="${pctFs}" font-weight="bold" fill="${COLORS.textWhite}" text-anchor="middle">${pct5h}%</text>` +
        `<text x="${cx}" y="${Math.round(cy + pctFs * 0.24 + subFs * 1.15)}" font-family="Arial, Helvetica, sans-serif" font-size="${subFs}" font-weight="bold" fill="${color5h}" text-anchor="middle">5H</text>` +
        `<text x="${barX}" y="${Math.round(barY - barH * 0.5)}" font-family="Arial, Helvetica, sans-serif" font-size="${subFs}" font-weight="bold" fill="${COLORS.textMuted}">WK</text>` +
        `<text x="${barX + barW}" y="${Math.round(barY - barH * 0.5)}" font-family="Arial, Helvetica, sans-serif" font-size="${subFs}" font-weight="bold" fill="${colorWk}" text-anchor="end">${pctWk}%</text>` +
        `<rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${COLORS.track}"/>` +
        `<rect x="${barX}" y="${barY}" width="${fillW}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${colorWk}"/>` +
        `</svg>`;

    return toDataUri(svg);
}

/**
 * Style B: Dual-Bar Dashboard (双进度条仪表板风)
 */
function renderBarsSvg(state, width = 144, height = 144) {
    if (state.syncing || !state.ok) {
        return renderSyncingOrError({
            variant: 'bars',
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
    const pct5h = state.fiveHour.remainingPct;
    const pctWk = state.weekly.remainingPct;
    const color5h = getStatusColor(pct5h);
    const colorWk = getStatusColor(pctWk);

    const headerFs = Math.max(9, Math.round(s * 0.095));
    const labelFs = Math.max(10, Math.round(s * 0.115));
    const pctFs = Math.max(13, Math.round(s * 0.145));
    const footerFs = Math.max(8, Math.round(s * 0.088));

    const stripeY = Math.round(h * 0.06);
    const stripeH = Math.max(4, Math.round(s * 0.032));
    const segW = Math.round((innerW - 9) / 4);

    const barH = Math.max(8, Math.round(s * 0.085));
    const bar1Y = Math.round(h * 0.43);
    const bar2Y = Math.round(h * 0.72);
    const fill1W = Math.max(pct5h > 0 ? barH : 0, Math.round((innerW * pct5h) / 100));
    const fill2W = Math.max(pctWk > 0 ? barH : 0, Math.round((innerW * pctWk) / 100));

    const badgeText = state.isDemo ? 'DEMO' : 'LIVE';
    const badgeColor = state.isDemo ? COLORS.gYellow : COLORS.green;
    const resetTxt = escapeXml(formatDuration(state.fiveHour.resetSeconds));
    const syncClock = escapeXml(formatClockTime(state.updatedAt));

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" rx="${Math.round(s * 0.14)}" fill="${COLORS.bgSlate}"/>` +
        `<rect x="${padX}" y="${stripeY}" width="${segW}" height="${stripeH}" rx="2" fill="${COLORS.blue}"/>` +
        `<rect x="${padX + segW + 3}" y="${stripeY}" width="${segW}" height="${stripeH}" rx="2" fill="${COLORS.gRed}"/>` +
        `<rect x="${padX + (segW + 3) * 2}" y="${stripeY}" width="${segW}" height="${stripeH}" rx="2" fill="${COLORS.gYellow}"/>` +
        `<rect x="${padX + (segW + 3) * 3}" y="${stripeY}" width="${innerW - (segW + 3) * 3}" height="${stripeH}" rx="2" fill="${COLORS.gGreen}"/>` +
        `<text x="${padX}" y="${Math.round(h * 0.22)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${COLORS.textWhite}">AI PRO</text>` +
        `<text x="${w - padX}" y="${Math.round(h * 0.22)}" font-family="Arial, Helvetica, sans-serif" font-size="${headerFs}" font-weight="bold" fill="${badgeColor}" text-anchor="end">${badgeText}</text>` +
        `<text x="${padX}" y="${Math.round(bar1Y - barH * 0.55)}" font-family="Arial, Helvetica, sans-serif" font-size="${labelFs}" font-weight="bold" fill="${COLORS.textMuted}">5H</text>` +
        `<text x="${w - padX}" y="${Math.round(bar1Y - barH * 0.45)}" font-family="Arial, Helvetica, sans-serif" font-size="${pctFs}" font-weight="bold" fill="${color5h}" text-anchor="end">${pct5h}%</text>` +
        `<rect x="${padX}" y="${bar1Y}" width="${innerW}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${COLORS.track}"/>` +
        `<rect x="${padX}" y="${bar1Y}" width="${fill1W}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${color5h}"/>` +
        `<text x="${padX}" y="${Math.round(bar2Y - barH * 0.55)}" font-family="Arial, Helvetica, sans-serif" font-size="${labelFs}" font-weight="bold" fill="${COLORS.textMuted}">WK</text>` +
        `<text x="${w - padX}" y="${Math.round(bar2Y - barH * 0.45)}" font-family="Arial, Helvetica, sans-serif" font-size="${pctFs}" font-weight="bold" fill="${colorWk}" text-anchor="end">${pctWk}%</text>` +
        `<rect x="${padX}" y="${bar2Y}" width="${innerW}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${COLORS.track}"/>` +
        `<rect x="${padX}" y="${bar2Y}" width="${fill2W}" height="${barH}" rx="${Math.round(barH / 2)}" fill="${colorWk}"/>` +
        `<text x="${padX}" y="${Math.round(h * 0.925)}" font-family="Arial, Helvetica, sans-serif" font-size="${footerFs}" font-weight="bold" fill="${COLORS.textWhite}">RST ${resetTxt}</text>` +
        `<text x="${w - padX}" y="${Math.round(h * 0.925)}" font-family="Arial, Helvetica, sans-serif" font-size="${footerFs}" font-weight="bold" fill="${COLORS.textDim}" text-anchor="end">${syncClock}</text>` +
        `</svg>`;

    return toDataUri(svg);
}

/**
 * Style C: High-Contrast Large Type Card (高对比大字卡片风)
 */
function renderMinimalSvg(state, width = 144, height = 144) {
    if (state.syncing || !state.ok) {
        return renderSyncingOrError({
            variant: 'minimal',
            syncing: !!state.syncing,
            errorCode: state.errorCode,
            width,
            height
        });
    }

    const w = width;
    const h = height;
    const s = Math.min(w, h);
    const pct5h = state.fiveHour.remainingPct;
    const pctWk = state.weekly.remainingPct;
    const color5h = getStatusColor(pct5h);
    const colorWk = getStatusColor(pctWk);

    const stripeW = Math.max(6, Math.round(w * 0.065));
    const contentLeft = stripeW + Math.round(w * 0.05);
    const contentRight = w - Math.round(w * 0.06);
    const contentCx = Math.round((contentLeft + contentRight) / 2);

    const tagFs = Math.max(9, Math.round(s * 0.095));
    const heroFs = Math.max(22, Math.round(s * 0.335));
    const subLabelFs = Math.max(8, Math.round(s * 0.085));
    const subValFs = Math.max(12, Math.round(s * 0.145));

    const divY = Math.round(h * 0.59);
    const col1X = Math.round(contentLeft + (contentRight - contentLeft) * 0.25);
    const col2X = Math.round(contentLeft + (contentRight - contentLeft) * 0.74);

    const topTag = state.isDemo ? '5H DEMO' : '5H PRO';
    const resetTxt = escapeXml(formatDuration(state.fiveHour.resetSeconds));

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<rect width="${w}" height="${h}" rx="${Math.round(s * 0.14)}" fill="${COLORS.bgBlack}"/>` +
        `<rect x="0" y="0" width="${stripeW}" height="${h}" rx="${Math.round(stripeW / 2)}" fill="${color5h}"/>` +
        `<text x="${contentLeft}" y="${Math.round(h * 0.155)}" font-family="Arial, Helvetica, sans-serif" font-size="${tagFs}" font-weight="bold" fill="${state.isDemo ? COLORS.gYellow : COLORS.textMuted}">${topTag}</text>` +
        `<text x="${contentCx}" y="${Math.round(h * 0.49)}" font-family="Arial, Helvetica, sans-serif" font-size="${heroFs}" font-weight="bold" fill="${COLORS.textWhite}" text-anchor="middle">${pct5h}%</text>` +
        `<line x1="${contentLeft}" y1="${divY}" x2="${contentRight}" y2="${divY}" stroke="${COLORS.divider}" stroke-width="2"/>` +
        `<line x1="${contentCx}" y1="${divY + 6}" x2="${contentCx}" y2="${h - Math.round(h * 0.08)}" stroke="${COLORS.divider}" stroke-width="2"/>` +
        `<text x="${col1X}" y="${Math.round(h * 0.73)}" font-family="Arial, Helvetica, sans-serif" font-size="${subLabelFs}" font-weight="bold" fill="${COLORS.textMuted}" text-anchor="middle">WK</text>` +
        `<text x="${col1X}" y="${Math.round(h * 0.90)}" font-family="Arial, Helvetica, sans-serif" font-size="${subValFs}" font-weight="bold" fill="${colorWk}" text-anchor="middle">${pctWk}%</text>` +
        `<text x="${col2X}" y="${Math.round(h * 0.73)}" font-family="Arial, Helvetica, sans-serif" font-size="${subLabelFs}" font-weight="bold" fill="${COLORS.textMuted}" text-anchor="middle">RST</text>` +
        `<text x="${col2X}" y="${Math.round(h * 0.90)}" font-family="Arial, Helvetica, sans-serif" font-size="${subValFs}" font-weight="bold" fill="${COLORS.textWhite}" text-anchor="middle">${resetTxt}</text>` +
        `</svg>`;

    return toDataUri(svg);
}

function renderVariantSvg(variant, state, width = 144, height = 144) {
    if (variant === 'gauge') return renderGaugeSvg(state, width, height);
    if (variant === 'bars') return renderBarsSvg(state, width, height);
    return renderMinimalSvg(state, width, height);
}

module.exports = {
    COLORS,
    getStatusColor,
    formatDuration,
    describeClockwiseArc,
    renderGaugeSvg,
    renderBarsSvg,
    renderMinimalSvg,
    renderVariantSvg
};
