// screens/music/source-cards.js — the Releases screen's source cards and the
// window its numbers name (1.9 Plan D, Releases Task 3).
//
//   musicSourceEntries(vm, section, ctx) -> entries for collectSourceCards
//   releaseSourceEntries(m)              -> the same, from a built page model
//   releaseCardId(releaseId, platform, part) -> 'src-release-<id>-<platform>-<part>'
//   catalogWindow(rows, platform)        -> { from, to } | null
//   tipSplit(full, hint, max)            -> { tip, line }
//
// Only a figure with one source has a card: a service's figure on one release
// (its gain, its total, its change against a usual week), from that service's
// `sourceFacts` (the read model's lifetimeByPlatform rows). A combined figure
// and a catalog-wide figure have no single set of facts and get no card (they
// still carry the number menu). Facts that are absent or all empty give no
// card (sourceCardFrom returns null), so no trigger is drawn.
//
// Pure module: no DOM, no fetch.

import { sourceCardId } from '../../adapters/_shared/source-card.js';
import { sentenceCap } from '../../lib.js';
import { fmtDay, fmtCount, fmtSigned, fmtCompare } from '../../lib/passport-format.js';
import { APPROX_LEAD } from '../../adapters/_shared/platform-registry.js';
import { buildReleasePageModel } from './release/page-model.js';
import { factsFor } from './catalog/report-model.js';

/** The longest a tip may be; longer words are drawn as visible text. */
export const TIP_MAX = 80;

/** releaseCardId('rel-1', 'spotify', 'gain') === 'src-release-rel-1-spotify-gain'. */
export function releaseCardId(releaseId, platform, part) {
  return sourceCardId('release', releaseId, platform, part);
}

/**
 * tipSplit(full, hint, max) -> { tip, line }. A sentence that fits stays the
 * tip. A longer one is never cut: the tip becomes the short hint and the whole
 * sentence is returned as `line`, for the caller to draw as visible text.
 */
export function tipSplit(full, hint, max = TIP_MAX) {
  const s = typeof full === 'string' ? full.trim() : '';
  if (!s) return { tip: '', line: '' };
  if (s.length <= max) return { tip: s, line: '' };
  const h = typeof hint === 'string' ? hint.trim() : '';
  return { tip: h.length <= max ? h : '', line: s };
}

/**
 * catalogWindow(rows, platform) -> { from, to } | null: the earliest first day
 * and the latest last day across the releases whose gain is in the figure, so a
 * catalog gain names the window it covers. null when no row carries dates.
 */
export function catalogWindow(rows, platform = null) {
  let from = null; let to = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.upcoming || !row.streams) continue;
    const f = factsFor(row.streams, platform);
    if (!f || f.gain == null || !f.fromDate || !f.toDate) continue;
    if (!from || f.fromDate < from) from = f.fromDate;
    if (!to || f.toDate > to) to = f.toDate;
  }
  return from && to ? { from, to } : null;
}

/** "Sep 13 to Sep 20" (or one day). */
export function windowWords(w) {
  if (!w || !w.from || !w.to) return '';
  return w.from === w.to ? fmtDay(w.from) : `${fmtDay(w.from)} to ${fmtDay(w.to)}`;
}

function _freshWords(r) {
  const bits = [];
  if (r.dataThrough) bits.push(`${r.scrapeDay ? 'read' : 'data through'} ${fmtDay(r.dataThrough)}`);
  if (r.capturedDay && r.capturedDay !== r.dataThrough) bits.push(`captured ${fmtDay(r.capturedDay)}`);
  return bits.join(', ');
}

/** The sentence on a service's gain card: how the figure was built. */
export function gainSentence(r) {
  const range = r.fromDate && r.toDate ? `, ${fmtDay(r.fromDate)} to ${fmtDay(r.toDate)}` : '';
  const rate = r.perWeek != null ? `, about ${fmtSigned(r.perWeek)} per 7 days` : '';
  const tracks = r.tracksNote ? `, ${r.tracksNote}` : '';
  const fresh = _freshWords(r);
  return `${r.name}: ${fmtSigned(r.gain)} ${r.noun || 'streams'}${r.spanLabel ? ` over ${r.spanLabel}` : ''}${range}${rate}${tracks}.`
    + (fresh ? ` ${sentenceCap(fresh)}.` : '');
}

/** The sentence on a service's total card. */
export function totalSentence(r) {
  const ap = r.rounded ? APPROX_LEAD : '';
  const fresh = _freshWords(r);
  return `${r.name}: ${ap}${fmtCount(r.lifetime)} ${r.noun || 'streams'} in total, its newest reading${r.rounded ? '; the service rounds its counts' : ''}.`
    + (fresh ? ` ${sentenceCap(fresh)}.` : '');
}

/** The sentence on a service's usual-week change card. */
export function changeSentence(lane) {
  const c = lane.change;
  return `${lane.name}: ${fmtSigned(c.abs)} ${lane.noun || 'streams'}, ${fmtCompare(c.from, c.to, { gapAfterDays: 10 })}.`;
}

/** releaseSourceEntries(m) -> collectSourceCards entries for one release page model. */
export function releaseSourceEntries(m) {
  if (!m || m.upcoming) return [];
  const out = [];
  const rows = (m.combined && Array.isArray(m.combined.rows)) ? m.combined.rows : [];
  for (const r of rows) {
    if (!r || !r.sourceFacts) continue;
    if (r.included && r.gain != null) out.push({ id: releaseCardId(m.id, r.key, 'gain'), facts: r.sourceFacts, platform: r.name, sentence: gainSentence(r) });
    if (r.lifetime != null) out.push({ id: releaseCardId(m.id, r.key, 'total'), facts: r.sourceFacts, platform: r.name, sentence: totalSentence(r) });
  }
  for (const l of Array.isArray(m.lanes) ? m.lanes : []) {
    if (!l || l.status !== 'measured' || !l.change) continue;
    const r = rows.find((x) => x.key === l.key);
    if (!r || !r.sourceFacts) continue;
    out.push({ id: releaseCardId(m.id, l.key, 'change'), facts: r.sourceFacts, platform: l.name, sentence: changeSentence(l) });
  }
  return out;
}

/** The release page model exactly as renderReleasePage builds it. */
export function releasePageModelFor(vm, ctx = {}) {
  const disco = ctx && ctx.discography ? ctx.discography : null;
  const catalogRelease = disco && Array.isArray(disco.releases) ? disco.releases.find((r) => r && String(r.id) === String(vm && vm.id)) || null : null;
  return buildReleasePageModel(vm, { report: disco ? disco.report : null, today: disco ? disco.today : null, catalogRelease, syncPlatforms: disco ? disco.syncPlatforms || [] : [] });
}

/**
 * musicSourceEntries(vm, section, ctx) -> entries for collectSourceCards.
 * 'release': each service's figures on the open release. Every other section
 * (the Releases grid, list and Streams mode, Pitching, Playlists) draws only
 * combined or catalog-wide figures, or figures inside a link card or a row
 * button where a trigger may not nest: no cards.
 */
export function musicSourceEntries(vm, section, ctx = {}) {
  if (section !== 'release' || !vm) return [];
  return releaseSourceEntries(releasePageModelFor(vm, ctx));
}
