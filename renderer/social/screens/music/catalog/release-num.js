// screens/music/catalog/release-num.js — the number menu on one release's
// figures (1.9 Plan D Releases, Task 3; shared by the grid, the List table,
// the Streams table, the rail and Peek since Task 7).
//
//   releaseGainAttrs(id, f, ctx, title)  -> numAttrs(...) | ''
//   releaseTotalAttrs(id, f, ctx, title) -> numAttrs(...) | ''
//
// A release's figure is its combined figure, or one service's when the
// screen is scoped to it. A windowed gain names its window in its ref and its
// label (a second pin in another window is a second figure). A gap gets no
// menu. Pure module.

import { numAttrs } from '../../../components/number-menu.js';
import { factsText } from './report-model.js';
import { windowWords } from '../source-cards.js';

function _scopeKey(f) { return f && f.scope && f.scope !== 'all' ? f.scope : 'combined'; }
function _scopeWords(f) {
  if (!f || f.scope === 'all') return 'across services';
  const p = Array.isArray(f.platforms) && f.platforms[0];
  return `on ${(p && p.label) || f.scope}`;
}

export function releaseGainAttrs(id, f, ctx, title) {
  const t = factsText(f);
  if (!t || !t.gain) return '';
  const w = f.fromDate && f.toDate ? { from: f.fromDate, to: f.toDate } : null;
  const words = `${title ? `${title}: ` : ''}streams gained ${_scopeWords(f)}${t.approxGain ? ', ≈ approximate' : ''}`;
  return numAttrs({
    ref: `release:${id}:${_scopeKey(f)}:gain${w ? `:${w.from}..${w.to}` : ''}`,
    value: t.gain, label: w ? `${words}, ${windowWords(w)}` : words, asOf: f.toDate || null,
    accountId: ctx && ctx.activeArtistId, we: w ? { ...w, series: f.scope === 'all' ? 'streams' : `streams:${f.scope}` } : null,
  });
}

export function releaseTotalAttrs(id, f, ctx, title) {
  const t = factsText(f);
  if (!t || !t.lifetime) return '';
  return numAttrs({
    ref: `release:${id}:${_scopeKey(f)}:total`, value: t.lifetime,
    label: `${title ? `${title}: ` : ''}streams in total ${_scopeWords(f)}${t.approxLife ? ', ≈ approximate' : ''}`,
    asOf: f.lifeThrough ? f.lifeThrough.to : null, accountId: ctx && ctx.activeArtistId,
  });
}
