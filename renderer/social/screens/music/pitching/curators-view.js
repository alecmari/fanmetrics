// screens/music/pitching/curators-view.js — Pitching › Curators (DESIGN-1.6
// §5.4; optimize-16 w2b1, unit u25, 2026-09-25).
//
// One row per curator, with ONE curator identity (unit 0.8,
// adapters/curator-identity.js via compute.computeCuratorRollup): the tier
// line is dropped and slug spellings fold together, so "Velvet Arcade
// Music\nStandard" and "Velvet Arcade Music" are one curator. Ranked by
// approvals (the shared ranking rule). The approval rate is the one rate:
// approved ÷ decided, with its denominator. An email-like handle is never
// printed.
import { escapeHtml } from '../../../lib.js';
import { fmtCount, fmtPct, fmtDay } from '../../../lib/passport-format.js';
import { curatorIdentityKey } from '../../../adapters/curator-identity.js';
import { computeCuratorRollup } from './compute.js';
import { isEmailLikeHandle } from './adapter.js';
import { curatorBadge } from '../../../components/kit/index.js';

const e = escapeHtml;
export const CURATOR_PAGE = 25;

/** curatorRows(vm, { query }) → [{ key, name, withheld, playlist, platform, pitches, approved, declined, awaiting, rate, last, songs }] */
export function curatorRows(vm, { query = '' } = {}) {
  const list = computeCuratorRollup((vm && vm.submissions) || []);
  const q = String(query || '').trim().toLowerCase();
  const qk = curatorIdentityKey(q);
  return list
    .map((c) => {
      const withheld = isEmailLikeHandle(c.curator);
      const name = c.curator && c.curator !== '—' && !withheld ? c.curator : '';
      const declined = c.responded - c.accepted;
      return {
        key: c.curatorKey, name, withheld,
        playlist: c.playlist && c.playlist !== '—' ? c.playlist : '',
        platform: c.platformName || '',
        pitches: c.pitches, approved: c.accepted, declined, awaiting: c.pitches - c.responded,
        rate: c.responded > 0 ? { pct: c.acceptanceRate, approved: c.accepted, decided: c.responded } : null,
        last: c.lastInteraction || null,
        songs: c.tracks,
        followers: c.largestPlacedSaves != null ? c.largestPlacedSaves : c.playlistSaves,
      };
    })
    .filter((c) => !q || (c.name && (c.name.toLowerCase().includes(q) || (qk && curatorIdentityKey(c.name) === qk)))
      || (c.playlist && c.playlist.toLowerCase().includes(q)));
}

export function renderCurators(vm, ctx = {}) {
  const ui = (ctx.musicPitchUi && typeof ctx.musicPitchUi === 'object') ? ctx.musicPitchUi : {};
  const query = ui.curatorQuery || '';
  const rows = curatorRows(vm, { query });
  const all = !!(ui.open && ui.open.curators);
  const shown = all ? rows : rows.slice(0, CURATOR_PAGE);
  const approving = rows.filter((r) => r.approved > 0).length;
  const body = shown.map((c) => {
    // 1.9 Plan D Task 11 (D26): the curator's K15 badge beside the name.
    const nameHtml = c.name ? `${curatorBadge({ name: c.name, decorative: true })}<span class="ptc-cur__n">${e(c.name)}</span>` : `<span class="ptc-absent">${e(c.withheld ? 'curator name not shown' : 'curator not recorded')}</span>`;
    const rate = c.rate
      ? `<span class="ptc-rate">${e(fmtPct(c.rate.pct))}</span><span class="ptc-rate__sub">${e(`${fmtCount(c.rate.approved)} of ${fmtCount(c.rate.decided)}`)}</span>`
      : '<span class="ptc-absent">none decided</span>';
    return '<tr>'
      + `<th scope="row" class="ptc-cur__n">${nameHtml}${c.playlist ? `<span class="ptc-cur__pl">${e(c.playlist)}</span>` : ''}</th>`
      + `<td>${e(c.platform)}</td>`
      + `<td class="r n">${e(fmtCount(c.pitches))}</td><td class="r n">${e(fmtCount(c.approved))}</td>`
      + `<td class="r n">${e(fmtCount(c.declined))}</td><td class="r n">${e(fmtCount(c.awaiting))}</td>`
      + `<td class="r n">${rate}</td>`
      + `<td class="r n">${c.followers != null ? e(fmtCount(c.followers)) : '<span class="ptc-absent">not shown</span>'}</td>`
      + `<td class="n">${c.last ? e(fmtDay(c.last)) : '<span class="ptc-absent">date unknown</span>'}</td>`
      + '</tr>';
  }).join('');
  const more = !all && rows.length > CURATOR_PAGE
    ? `<p class="ptc-more ptc-more--block"><span>${e(`${fmtCount(rows.length - CURATOR_PAGE)} more curators`)}</span><button type="button" class="ptc-link" data-action="pitching-ui" data-key="curators">Show all</button></p>`
    : '';
  const lede = query
    ? `${fmtCount(rows.length)} ${rows.length === 1 ? 'curator matches' : 'curators match'} “${query}”.`
    : `${fmtCount(rows.length)} curators; ${fmtCount(approving)} approved at least one song. Ranked by approvals.`;
  return '<section class="ptc-curators" aria-labelledby="ptc-cur-h">'
    + `<header class="ptc-log__head"><h2 class="ptc-h2" id="ptc-cur-h">Curators</h2><p class="ptc-log__count">${e(lede)}</p>`
    + '<div class="ptc-filters">'
    + `<input type="search" class="ptc-search" placeholder="Find a curator or playlist" value="${e(query)}" data-action="pitching-curator-search" aria-label="Find a curator or playlist">`
    + (query ? '<button type="button" class="btn sm ghost" data-action="pitching-curator-clear">Clear</button>' : '')
    + '</div></header>'
    + (rows.length
      ? '<div class="ptc-log__scroll" data-scroll-preserve="pitch-curators-table" tabindex="0" role="region" aria-label="Curators table"><table class="ptc-tbl ptc-cur__t"><caption class="ptc-vh">Curators ranked by approvals</caption><thead><tr>'
        + '<th scope="col">Curator · playlist</th><th scope="col">Platform</th><th scope="col" class="r">Pitches</th>'
        + '<th scope="col" class="r">Approved</th><th scope="col" class="r">Declined</th><th scope="col" class="r">Awaiting</th>'
        + '<th scope="col" class="r">Approval rate</th><th scope="col" class="r">Followers</th><th scope="col">Last activity</th>'
        + `</tr></thead><tbody>${body}</tbody></table></div>${more}`
      : '<p class="ptc-quiet">No curator matches.</p>')
    + '<p class="ptc-note">Followers as the platform last showed them; not dated. Approval rate is approved ÷ decided.</p>'
    + '</section>';
}
