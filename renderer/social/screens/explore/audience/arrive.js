// screens/explore/audience/arrive.js — §5.5 item 6, "How they arrive"
// (restored; optimize-16 w2a1, unit u26, 2026-09-25).
//
// Amazon Music's own source mix (Library, Browse, Playlist, Station …) over
// its capture windows: one 100% bar per capture, the latest shares in the key
// with their change in PERCENTAGE POINTS against the capture before. Shares of
// what the service measured, never a count of listeners (no compatible total
// is stored beside them), and only the services that report a mix are named.
// A source missing from a capture is a gap in the bar's key, never 0%.
import { fmtDay, fmtSigned, fmtPct } from '../../../lib/passport-format.js';
import { newestOf } from '../../../components/updated-line.js';
import { escapeHtml } from '../../../lib.js';
import {
  sectionFrame, sectionError, quietLine, joinAnd, pName,
} from './common.js';

const e = escapeHtml;

const SHOW_WINDOWS = 8;

// w2a1i (2026-09-25): shares print through the format kernel (§4.2) and bar
// widths travel as unitless fractions the CSS scales — no hand-built percent
// strings (tests/opt-w0bi-sweep-ratchet.test.js).
const share = (v) => fmtPct(v);
const frac = (w) => String(Math.round(w * 100) / 10000);

function pts(v) {
  return v === 0 ? 'no change' : `${fmtSigned(v)} pts`;
}

function mixBlock(p, range, o) {
  const inRange = p.windows.filter((w) => !range || !range.from || String(w.capturedAt).slice(0, 10) >= range.from);
  const wins = (inRange.length >= 2 ? inRange : p.windows).slice(-SHOW_WINDOWS);
  // One stable order and tone per source across every bar: largest on average first.
  const avg = new Map();
  for (const w of wins) for (const s of w.segments) avg.set(s.source, (avg.get(s.source) || 0) + s.pct);
  const order = Array.from(avg.keys()).sort((a, b) => avg.get(b) - avg.get(a));
  const tone = (src) => (order.indexOf(src) % 6) + 1;
  const rows = wins.map((w) => {
    const sum = w.segments.reduce((n, s) => n + s.pct, 0);
    const segs = order.map((src) => {
      const s = w.segments.find((x) => x.source === src);
      if (!s || !(s.pct > 0) || !(sum > 0)) return '';
      const width = (s.pct / sum) * 100;
      return `<span class="aud-mix__s" data-tone="${tone(src)}" style="--w:${frac(width)}" title="${e(`${src} ${share(s.pct)}`)}">`
        + (width >= 14 ? `<span class="aud-mix__l n">${e(share(s.pct))}</span>` : '') + '</span>';
    }).join('');
    return `<li class="aud-mix__r"><span class="aud-mix__d n">${e(fmtDay(w.capturedAt, o))}</span>`
      + `<span class="aud-mix__bar" role="img" aria-label="${e(`${fmtDay(w.capturedAt, o)}: ${w.segments.map((s) => `${s.source} ${share(s.pct)}`).join(', ')}`)}">${segs}</span></li>`;
  }).join('');
  const last = wins[wins.length - 1];
  const prev = wins.length > 1 ? wins[wins.length - 2] : null;
  const prevBy = new Map(prev ? prev.segments.map((s) => [s.source, s.pct]) : []);
  const key = order.map((src) => {
    const s = last.segments.find((x) => x.source === src);
    if (!s) {
      // Measured before and absent now: named with its prior share, never a
      // fall to 0% (absent from a breakdown is not a measured zero).
      const was = prevBy.has(src) ? ` (was ${share(prevBy.get(src))})` : '';
      return `<li class="aud-mix__k is-gap"><span class="aud-mix__sw" data-tone="${tone(src)}" aria-hidden="true"></span>${e(src)} <span class="aud-mix__kd">${e(`not in the latest capture${was}`)}</span></li>`;
    }
    const d = prevBy.has(src) ? Math.round((s.pct - prevBy.get(src)) * 10) / 10 : null;
    return `<li class="aud-mix__k"><span class="aud-mix__sw" data-tone="${tone(src)}" aria-hidden="true"></span>${e(src)} `
      + `<span class="n aud-mix__kv">${e(share(s.pct))}</span>`
      + `<span class="aud-mix__kd n">${e(d == null ? 'no earlier share' : pts(d))}</span></li>`;
  }).join('');
  // Round 4 (2026-09-27): the 100% bars in one card, and "Latest vs
  // previous" as its own key card beside them (pp = percentage points).
  return `<div class="aud-arrive" data-aud-mix="${e(p.platformKey)}"><div class="aud-mix">`
    + `<h3 class="aud-sub">${e(`${pName(p.platformKey)} · where listening started`)}<span class="aud-sub__s">${e(`share of each capture’s own breakdown · ${wins.length} of ${p.windows.length} captures`)}</span></h3>`
    + `<ol class="aud-mix__rows">${rows}</ol></div>`
    + '<div class="aud-mix aud-mix--key">'
    + `<h3 class="aud-sub">Latest<span class="aud-sub__s n">${e(`${fmtDay(last.capturedAt, o)}${prev ? ` vs ${fmtDay(prev.capturedAt, o)}` : ''}`)}</span></h3>`
    + `<ul class="aud-mix__key" aria-label="${e(`Latest capture, ${fmtDay(last.capturedAt, o)}`)}">${key}</ul>`
    + (prev ? `<p class="aud-note">${e(`Changes are in percentage points (pts) against the ${fmtDay(prev.capturedAt, o)} capture: a share, never a number of listeners.`)}</p>` : '')
    + '</div></div>';
}

export function renderArrive(aud, { range = null, o = {} } = {}) {
  const mix = aud && aud.sourceMix;
  if (!mix || mix.unread) {
    return sectionFrame({ id: 'arrive', title: 'How they arrive', body: sectionError('the source mix') });
  }
  if (!mix.platforms.length) {
    return sectionFrame({ id: 'arrive', title: 'How they arrive', body: `<div class="aud-card aud-empty">${quietLine('No service has reported where its listening comes from.')}</div>` });
  }
  const names = mix.platforms.map((p) => pName(p.platformKey));
  return sectionFrame({
    id: 'arrive',
    title: 'How they arrive',
    shared: [`Only ${joinAnd(names)} ${names.length === 1 ? 'reports' : 'report'} this`],
    body: mix.platforms.map((p) => mixBlock(p, range, o)).join(''),
    // release-18 insights: the newest source-mix capture across the services.
    updated: newestOf(mix.platforms.flatMap((p) => (Array.isArray(p.windows) ? p.windows : []).map((w) => (w && w.capturedAt ? String(w.capturedAt) : null)))),
  });
}
