// screens/present/slides/followers.js — the Followers board (deck-17, U4).
// DECK-MEETING-ORDER-17.md slide 10. Pure HTML strings; nothing is computed
// here: every count, change, bar position, verdict and status word is a field
// electron/v2/report/deck-followers.js wrote. One row per platform: logo, the
// count in mono, a change bar over the shaded usual zone with a tick at the
// usual week, a verdict chip, and an ⓘ that holds the compare window. A stale or
// not-comparable platform keeps a dimmed logo and the status word in place of
// a bar; it never prints 0. Counts are never added across platforms.

import { escapeHtml } from '../../../lib.js';
import { platformMark } from '../../../components/platform.js';

const e = escapeHtml;

function _pct(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

function _bar(r) {
  const g = r.geo;
  if (r.dimmed || !g) {
    return '<div class="pr-fb-bar is-empty" aria-hidden="true"></div>';
  }
  const bands = (g.bands || []).map((z) => `<i class="pr-fb-band" style="--from:${_pct(z.from)};--to:${_pct(z.to)}"></i>`).join('');
  const zero = g.zeroPct > 0.5 ? `<i class="pr-fb-axis" style="--at:${_pct(g.zeroPct)}"></i>` : '';
  const side = r.change < 0 ? 'neg' : 'pos';
  const tick = g.tickPct == null ? ''
    : `<i class="pr-fb-tick" style="--at:${_pct(g.tickPct)}" title="${e(r.usual && r.usual.medianText ? 'Usual week ' + r.usual.medianText : 'Usual week')}"></i>`;
  return `<div class="pr-fb-bar" aria-hidden="true">${bands}${zero}`
    + `<i class="pr-fb-fill" data-side="${side}" data-verdict="${e(r.verdict || 'none')}" style="--from:${_pct(g.fillFrom)};--to:${_pct(g.fillTo)}"></i>${tick}</div>`;
}

function _change(r) {
  if (r.dimmed || r.changeText == null) {
    return `<span class="pr-fb-status">${e(r.statusText || 'No comparison yet')}</span>`;
  }
  return `<span class="pr-fb-change n" data-dir="${e(r.dir || 'none')}">${e(r.changeText)}</span>`
    + (r.spanText && r.spanText !== 'over 7 days' ? `<span class="pr-fb-span">${e(r.spanText)}</span>` : '');
}

function _verdict(r) {
  if (r.dimmed) return `<span class="pr-fb-chip is-quiet">${e(r.throughText || '')}</span>`;
  if (!r.verdict) return `<span class="pr-fb-chip is-quiet">${e(r.usual && r.usual.need ? `${r.usual.k} of ${r.usual.need} weeks` : 'No usual yet')}</span>`;
  return `<span class="pr-fb-chip" data-verdict="${e(r.verdict)}">${e(r.verdictText || '')}</span>`;
}

const _cap = (t) => { const x = String(t || '').trim().replace(/[.\s]+$/, ''); return x ? x.charAt(0).toUpperCase() + x.slice(1) : ''; };

function _info(r) {
  const text = [r.infoText, r.throughText, r.otherAccounts ? `${r.otherAccounts} more ${r.otherAccounts === 1 ? 'account' : 'accounts'} on this platform in the app` : null]
    .map(_cap).filter(Boolean).join('. ');
  if (!text) return '<span class="pr-fb-info" aria-hidden="true"></span>';
  return `<span class="pr-fb-info" tabindex="0" role="note" aria-label="${e(text)}">ⓘ<span class="pr-fb-tip">${e(text)}</span></span>`;
}

function _row(r) {
  return `<li class="pr-fb-row${r.dimmed ? ' is-dimmed' : ''}" data-platform="${e(r.platform)}"${r.verdict ? ` data-verdict="${e(r.verdict)}"` : ''}>`
    + `<span class="pr-fb-logo" title="${e(r.platformName)}">${platformMark(r.platform, 28)}</span>`
    + `<span class="pr-fb-name">${e(r.platformName)}<span class="pr-fb-noun">${e(r.noun || '')}</span></span>`
    + `<span class="pr-fb-count n">${e(r.valueText)}</span>`
    + _bar(r)
    + `<span class="pr-fb-delta">${_change(r)}</span>`
    + _verdict(r)
    + _info(r)
    + '</li>';
}

function slideFollowersBoard(s, ctx) {
  const rows = (s.rows || []).map(_row).join('');
  const prov = [ctx && ctx.artistName, ctx && ctx.weekText, s.weekText ? 'Change over ' + s.weekText : null].filter(Boolean).join(' · ');
  return '<div class="pr-safe pr-fb">'
    + (s.headline ? `<h2 class="pr-headline">${e(s.headline)}</h2>` : '')
    + `<ul class="pr-fb-list" data-rows="${(s.rows || []).length}">${rows}</ul>`
    + '</div>'
    + `<footer class="pr-foot"><span class="pr-prov">${e(prov)}</span><span class="pr-count">${e((ctx && ctx.countText) || '')}</span></footer>`;
}

export const SLIDES = Object.freeze({ 'followers-board': slideFollowersBoard });
export default SLIDES;
