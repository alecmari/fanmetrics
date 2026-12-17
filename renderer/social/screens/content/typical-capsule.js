// screens/content/typical-capsule.js — release-18 insights (2026-10-26).
//
// THE TYPICAL-RANGE CAPSULE (Weather's ten-day bars): a short track, the
// account's own 25th–75th percentile of views for posts like this one as the
// capsule, its median as a tick, and THIS post as the dot. The tooltip says
// what the range is made of. Drawn only when the read model's `typicalRange`
// exists (5+ settled posts on the same platform and category in 12 weeks) and
// the post has a views figure; otherwise '' — never a guessed range.
//
// No colour judgement: the capsule and the dot are the same quiet ink whether
// the post sits above or below; position is the whole message. Pure: model in,
// HTML out, every string escaped.

import { escapeHtml } from '../../lib.js';
import { capsuleModel, capsuleTooltip, categoryOf } from '../../adapters/_shared/typical-range.js';

const e = escapeHtml;

/**
 * typicalCapsuleHTML(post, { size }) → the capsule, or ''.
 *   post  an upload ({ views, bp, type, typicalRange })
 *   size  'row' (a table cell) | 'detail' (the post rail / page, with words)
 */
export function typicalCapsuleHTML(post, { size = 'row' } = {}) {
  if (!post || !post.typicalRange) return '';
  const m = capsuleModel(post.typicalRange, post.views);
  if (!m) return '';
  const tip = capsuleTooltip(post.typicalRange, {
    views: post.views, basePlatform: post.bp || null, category: categoryOf(post.type, post.bp),
  });
  const track = `<span class="ins-cap__track" aria-hidden="true">`
    + `<span class="ins-cap__range" style="left:${m.lo}%;width:${m.width}%"></span>`
    + `<span class="ins-cap__med" style="left:${m.median}%"></span>`
    + `<span class="ins-cap__dot${m.clamped ? ' ins-cap__dot--past' : ''}" style="left:${m.dot}%"></span>`
    + '</span>';
  const verdict = (m.position === 'above' ? 'Above its typical range'
    : m.position === 'below' ? 'Below its typical range' : 'Inside its typical range')
    + (m.young ? ' · still collecting views' : '');
  // Detail: the words always show. Row (fix round 2): a table row is the
  // keyboard stop (a stop per capsule would double the table's tab order), so
  // the same words appear beside the capsule while its ROW has keyboard focus
  // (styles/26-r18-insights.css) — the explanation is never hover-only. The
  // full sentence stays the accessible name; these words are aria-hidden.
  const words = size === 'detail'
    ? `<span class="ins-cap__w">${e(verdict)}</span>`
    : `<span class="ins-cap__w ins-cap__w--focus" aria-hidden="true">${e(verdict)}</span>`;
  // Only the detail capsule is a focus stop: a table row is already one, and a
  // stop per row would double the table's tab order.
  const focus = size === 'detail' ? ' tabindex="0"' : '';
  // A post under a week old is still collecting views: its dot is drawn faded
  // (never the same ink as a settled post below its range).
  const young = m.young ? ' ins-cap--young' : '';
  return `<span class="ins-cap ins-cap--${e(size)}${young}" data-pos="${e(m.position)}" role="img"${focus}`
    + ` title="${e(tip)}" aria-label="${e(tip)}">${track}${words}</span>`;
}
