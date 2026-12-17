// screens/explore/report/share.js — the Reports Share menu's two renderer-side
// items and the Recent-exports flags (DESIGN-1.6 §5.7).
//
// 2026-09-25 optimize-16 w2b2 (u28).
//
//   copySummaryImage(doc, { orgName })  "Copy summary as image": draws the
//       VALIDATED cover model (compose.js cover — the brief sentence, the
//       figures the engine let onto the cover with their captions, the period,
//       the footer) onto a canvas and puts the PNG on the clipboard. Nothing
//       is computed: every string is the engine's; numbers are only grouped.
//   (Share… is the macOS share menu over the saved PDF, opened by the main
//   process — screens/explore/report/actions.js 'x-rpt-share'.)
//   exportFlags(record)  existence and temporary-folder flags for a Recent
//       exports row (`exists` comes from the export-history handler; the
//       temporary-folder test reads the stored path).

import { fmtWindow, fmtDay, fmtCount } from '../../../lib/passport-format.js';

const TEMP_PATH = /^(?:\/private)?\/(?:var\/folders|tmp)\/|\/T\/|\\Temp\\|\/Temp\//i;

/** exportFlags(record) → { missing, temporary } for a Recent exports row. */
export function exportFlags(e) {
  const path = e && typeof e.filePath === 'string' ? e.filePath : '';
  return {
    missing: !!(e && e.exists === false),
    temporary: !!(e && (e.temporary === true || (path && TEMP_PATH.test(path)))),
  };
}

/** summaryLines(doc, { orgName }) → the text the image and the share carry. Pure. */
export function summaryLines(doc, { orgName = '' } = {}) {
  const c = doc && doc.cover ? doc.cover : {};
  const period = c.windowStart && c.windowEnd && c.windowDays > 0
    ? fmtWindow(c.windowStart, c.windowEnd) + ' (' + c.windowDays + ' days)'
    : (c.datasetClock ? 'All captures, through ' + fmtDay(String(c.datasetClock).slice(0, 10)) : 'All captures');
  const figures = (Array.isArray(c.figures) ? c.figures : [])
    // The same refusal as the cover: a unit and a window (or an all-time basis).
    .filter((f) => f && f.figure != null && Number.isFinite(Number(f.figure)) && f.caption && f.unit
      && ((f.window && (f.window.end || f.window.start)) || f.basis === 'lifetime'))
    .slice(0, 4)
    .map((f) => ({ value: fmtCount(Number(f.figure)), caption: String(f.caption), label: String(f.label || '') }));
  return {
    org: orgName || '',
    artist: String(c.artistName || ''),
    period,
    brief: c.brief && c.brief.sentence ? String(c.brief.sentence) : '',
    figures,
    footer: String(c.footer || ''),
  };
}

function _wrap(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (ctx.measureText(next).width > maxWidth && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** drawSummary(canvas, lines) — paints the card (fixed print palette). */
export function drawSummary(canvas, m) {
  const W = 1200;
  const scale = 2;
  const ctx = canvas.getContext('2d');
  const pad = 64;
  const sans = "'Hanken Grotesk', -apple-system, 'Helvetica Neue', sans-serif";
  const serif = "'Fraunces', Georgia, serif";
  // Measure first to size the card.
  ctx.font = `500 26px ${sans}`;
  const briefLines = m.brief ? _wrap(ctx, m.brief, W - pad * 2) : [];
  const figRows = Math.ceil(m.figures.length / 2);
  const H = pad + 28 + 18 + 70 + 36 + (briefLines.length ? briefLines.length * 36 + 24 : 0) + figRows * 150 + 70 + pad;
  canvas.width = W * scale;
  canvas.height = H * scale;
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  let y = pad;
  ctx.fillStyle = '#4b5563';
  ctx.font = `500 20px ${sans}`;
  ctx.fillText(m.org ? m.org : 'Fanmetrics', pad, y + 20);
  y += 46;
  ctx.fillStyle = '#16181d';
  ctx.font = `600 64px ${serif}`;
  ctx.fillText(m.artist, pad, y + 58);
  y += 88;
  ctx.fillStyle = '#374151';
  ctx.font = `500 26px ${sans}`;
  ctx.fillText(m.period, pad, y + 20);
  y += 44;
  if (briefLines.length) {
    ctx.fillStyle = '#16181d';
    ctx.font = `500 26px ${sans}`;
    for (const l of briefLines) { ctx.fillText(l, pad, y + 24); y += 36; }
    y += 24;
  }
  const colW = (W - pad * 2 - 40) / 2;
  m.figures.forEach((f, i) => {
    const x = pad + (i % 2) * (colW + 40);
    const top = y + Math.floor(i / 2) * 150;
    ctx.strokeStyle = '#c9ccd2';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x + colW, top); ctx.stroke();
    ctx.fillStyle = '#4b5563';
    ctx.font = `500 20px ${sans}`;
    ctx.fillText(f.label, x, top + 32);
    ctx.fillStyle = '#16181d';
    ctx.font = `600 48px ${sans}`;
    ctx.fillText(f.value, x, top + 86);
    ctx.fillStyle = '#374151';
    ctx.font = `500 18px ${sans}`;
    const cap = _wrap(ctx, f.caption, colW)[0] || '';
    ctx.fillText(cap, x, top + 116);
  });
  y += figRows * 150 + 30;
  ctx.fillStyle = '#6b7280';
  ctx.font = `500 18px ${sans}`;
  ctx.fillText(m.footer, pad, y + 18);
  return { width: W, height: H };
}

async function _pngBlob(doc, opts) {
  if (typeof document === 'undefined') throw new Error('No document to draw on.');
  try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (_) { /* draw with fallbacks */ }
  const canvas = document.createElement('canvas');
  drawSummary(canvas, summaryLines(doc, opts));
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The image could not be drawn.'))), 'image/png');
  });
}

/** copySummaryImage(doc, opts) → Promise<void>; throws with a plain sentence. */
export async function copySummaryImage(doc, opts = {}) {
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : null;
  if (!clip || typeof clip.write !== 'function' || typeof ClipboardItem === 'undefined') {
    throw new Error('Copying images is not available in this window.');
  }
  const blob = await _pngBlob(doc, opts);
  await clip.write([new ClipboardItem({ 'image/png': blob })]);
}
