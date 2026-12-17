// screens/explore/families/outliers.js — U-51, family A2: POST OUTLIERS.
//
// CONTRACT: EXPLORE-REFINED.html
//   :671-707  `cOutliers()` — the per-account lanes on a log scale, the ×-of-
//             median dot positions, the tick rail, the headline/subline, the
//             `#otip` panel and its default hint.
//   :709-722  `showDot()` / `clearDot()` — the readout behaviour.
//   Density floor (02-PORT-MAP.md U-51): "per-account lanes on a log scale
//   (× of account median), hoverable AND PINNABLE dots (data-action="dot"),
//   tip panel #otip with the default hint 'hover a dot · click to pin'."
//
// L2 — NO SYNTHESIS. Every dot is one captured post from
// `window.api.v2.postHistory.load`. The baseline each post is measured against
// is that ACCOUNT'S OWN MEDIAN over the posts we actually captured, and the
// surface says so, including the count the median was taken over. A lane with
// too thin a record to have a baseline is EXCLUDED AND STATED — never drawn at
// a median of zero, never given a borrowed baseline from another account.
//
// "Measures each account against its own median — never comparing platforms to
// each other" (the family's own subtitle, families.js). That is why the metric
// is chosen PER LANE and printed PER LANE: a lane's dots are ratios against
// that lane's own median of that same metric, and nothing on this surface
// compares one lane's number to another's.
//
// L1 deviations recorded here: D-U51-3 (hover readout is CSS, not JS).

import {
  escapeHtml, formatCompactNumber, formatFullNumber, shortDateLabel,
  basePlatform, cleanHandle, platformGlyph,
} from '../../../lib.js';
import { platformPaintVar } from '../../../components/platform.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { PLATFORMS_NO_VIEWS } from '../../../constants.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams } from '../families.js';
import { famPopKey, famWhy, finiteNum } from './growth.js';
// S9 · U3 (E-2, one-answer register) — see answer-shape.js's header.
import { unanswerable, value, plural } from '../answer-shape.js';
import { renderAnswerRegister } from '../answer-register.js';
import { selToggle } from '../ask-select.js';

// Route-level family absences need a surface because `.xcanvas` is transparent.
// The lane/panel states below remain nested in their existing raised panels.
// ── 0 · THE BASELINE FLOOR ──────────────────────────────────────────────────
//
// A median over one or two posts is not a baseline, it is a coin toss dressed
// as a statistic. The briefing read model already ruled on the same question
// for its z-scores (`MIN_ZSCORE_WINDOWS = 4`, briefing-read-model.js:85 — "when
// the series doesn't have enough windows"), so this family adopts THAT number
// rather than inventing a second, differently-argued floor.
export const MIN_BASELINE_POSTS = 4;

// ── 1 · THE LOADER ──────────────────────────────────────────────────────────

/**
 * loadOutliersFamilyVM(accountId, opts) → `{ unread, posts, total, capped }` | null
 *
 * One read. The threshold and direction chips are PURE derivations over this
 * payload (handlers.js's `chipset` repaints, it does not reload), so a chip
 * change never costs a round-trip and never renders stale numbers.
 *
 * `capped` is true when the read model had more posts than the page limit: the
 * medians below are then medians of the most recent 500 captured posts, not of
 * the account's whole history, and the surface has to say which.
 */
export async function loadOutliersFamilyVM(accountId, { personaId = null, limit = 500 } = {}) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.v2 && api.v2.postHistory && api.v2.postHistory.load;
  if (typeof load !== 'function') return { unread: true, posts: [], total: 0, capped: false };
  let raw = null;
  try {
    raw = await load(accountId, { limit, sort: 'recent', personaId: personaId || null });
  } catch (_) {
    return { unread: true, posts: [], total: 0, capped: false };
  }
  const posts = raw && Array.isArray(raw.posts) ? raw.posts : null;
  if (!posts) return { unread: true, posts: [], total: 0, capped: false };
  const total = Number.isFinite(Number(raw.total)) ? Number(raw.total) : posts.length;
  return {
    unread: false,
    total,
    capped: total > posts.length,
    posts: posts.map((p) => ({
      id: p && p.id != null ? String(p.id) : null,
      platformKey: p && p.platform ? String(p.platform) : null,
      basePlatform: p && p.basePlatform ? String(p.basePlatform) : (p && p.platform ? basePlatform(String(p.platform)) : null),
      handle: p && p.handle ? String(p.handle) : null,
      caption: p && typeof p.caption === 'string' ? p.caption : '',
      publishedAt: p && p.publishedAt ? String(p.publishedAt) : null,
      views: finiteNum(p && p.views == null ? null : Number(p.views)),
      likes: finiteNum(p && p.likes == null ? null : Number(p.likes)),
    })),
  };
}

// ── 2 · THE DERIVATION (pure) ───────────────────────────────────────────────

/** Median of a finite-number array. null for an empty array. Never NaN. */
export function median(values) {
  const v = (Array.isArray(values) ? values : []).filter((n) => Number.isFinite(n)).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * The metric a lane is measured on.
 *
 * H-12 (a capability fact, not a gap): a platform that does not report views at
 * all is measured on likes instead — its dots are still ratios against its OWN
 * median of that same metric, so nothing crosses lanes. The lane label prints
 * which metric it used, because "×3 of median" means nothing without it.
 */
function laneMetric(base) {
  return PLATFORMS_NO_VIEWS.has(String(base)) ? 'likes' : 'views';
}

/**
 * outliersVM(raw, params) → the display model.
 *
 * ```
 * {
 *   unread, capped, thr: 2|3|5, dir: 'above'|'below',
 *   lanes: [{ platformKey, basePlatform, handle, metric, median, n, dots:[…] }],
 *   dots:  [{ idx, platformKey, basePlatform, handle, caption, publishedAt,
 *             metric, value, ratio, x }],      // idx is the PIN KEY
 *   excluded: [{ platformKey, reason }],       // typed, stated on the surface
 *   scanned: number                            // posts the medians were taken over
 * }
 * ```
 *
 * `dots` is flat and index-stable because `data-action="dot"` pins by
 * `data-idx` (handlers.js) — the pin is state, so it survives a re-render, and
 * the index must therefore mean the same dot after the render it survives.
 */
export function outliersVM(raw, params) {
  const p = (params && params.outliers) || defaultParams().outliers;
  const thr = [2, 3, 5].indexOf(Number(p.thr)) >= 0 ? Number(p.thr) : 3;
  const dir = p.dir === 'below' ? 'below' : 'above';
  const above = dir === 'above';
  const out = {
    unread: !!(raw && raw.unread), capped: !!(raw && raw.capped),
    thr, dir, lanes: [], dots: [], excluded: [], scanned: 0, measured: 0,
  };
  if (!raw || raw.unread) return out;
  const posts = Array.isArray(raw.posts) ? raw.posts : [];
  out.scanned = posts.length;

  // Group by the COMPOUND platform key — instagram and instagram_2 are two
  // different accounts with two different medians and must never be folded.
  const byKey = new Map();
  for (const post of posts) {
    if (!post.platformKey) continue;
    if (!byKey.has(post.platformKey)) byKey.set(post.platformKey, []);
    byKey.get(post.platformKey).push(post);
  }

  const laneDraft = [];
  for (const [platformKey, group] of byKey.entries()) {
    const base = group[0].basePlatform || basePlatform(platformKey);
    const metric = laneMetric(base);
    const values = group.map((g) => (metric === 'likes' ? g.likes : g.views)).filter((v) => v !== null);
    if (values.length < MIN_BASELINE_POSTS) {
      out.excluded.push({
        platformKey,
        reason: 'only ' + values.length + ' captured ' + metric + ' figure'
          + (values.length === 1 ? '' : 's') + ' — fewer than the ' + MIN_BASELINE_POSTS
          + ' a median needs, so this account has no baseline to measure against',
      });
      continue;
    }
    const med = median(values);
    if (med === null || med === 0) {
      // A measured zero median IS a data state, and it is a different one from
      // "not enough posts". Dividing by it would print Infinity, so the lane is
      // stated rather than drawn (A5: the two reasons are not merged).
      out.excluded.push({
        platformKey,
        reason: 'its median ' + metric + ' figure across ' + values.length
          + ' captured posts is zero — a ratio against zero cannot be computed. '
          + 'That is a recorded zero, not a missing capture',
      });
      continue;
    }
    laneDraft.push({ platformKey, base, metric, med, group, n: values.length });
  }

  // 2026-09-27 optimize-16 w2c: accounts with a usable baseline — whether or
  // not any post crossed the line (`lanes` holds only the ones that did).
  out.measured = laneDraft.length;

  // The qualifying posts, flattened in the artifact's own sort order (most
  // extreme first) so `idx` is meaningful and stable.
  const hits = [];
  for (const lane of laneDraft) {
    for (const post of lane.group) {
      const value = lane.metric === 'likes' ? post.likes : post.views;
      if (value === null) continue;      // an absent capture is not a zero
      const ratio = value / lane.med;
      if (!Number.isFinite(ratio)) continue;
      if (above ? ratio < thr : ratio > 1 / thr) continue;
      hits.push({
        // U17 — the post's own id, carried so a ranked row can be selected
        // for Compare (whose post subjects are keyed by this same id).
        id: post.id || null,
        platformKey: lane.platformKey,
        basePlatform: lane.base,
        handle: post.handle,
        caption: post.caption,
        publishedAt: post.publishedAt,
        metric: lane.metric,
        value,
        ratio,
      });
    }
  }
  hits.sort((a, b) => (above ? b.ratio - a.ratio : a.ratio - b.ratio));
  hits.forEach((h, i) => { h.idx = i; h.x = dotX(h.ratio, above); });
  out.dots = hits;

  // Lanes are the accounts that actually produced a hit, ordered by hit count —
  // the artifact's own ordering. A lane with a real baseline and no hit is not
  // an outlier lane; it is simply an account with no outliers this pass.
  const laneMap = new Map();
  for (const h of hits) {
    if (!laneMap.has(h.platformKey)) laneMap.set(h.platformKey, []);
    laneMap.get(h.platformKey).push(h);
  }
  out.lanes = laneDraft
    .filter((l) => laneMap.has(l.platformKey))
    .map((l) => ({
      platformKey: l.platformKey,
      basePlatform: l.base,
      handle: (l.group[0] && l.group[0].handle) || null,
      metric: l.metric,
      median: l.med,
      n: l.n,
      dots: laneMap.get(l.platformKey),
    }))
    .sort((a, b) => b.dots.length - a.dots.length);
  return out;
}

/** EXPLORE-REFINED.html:684 — the log-scale x position, clamped, never NaN. */
export function dotX(ratio, above) {
  const r = finiteNum(ratio);
  if (r === null || r <= 0) return 0;
  return above
    ? Math.min(99, Math.max(0, (Math.log10(r) / 3) * 100))
    : Math.min(100, Math.max(1, (1 - (Math.log10(r) + 2) / 2) * 100));
}

/** The artifact's own ×-label rounding (:713). */
export function ratioLabel(ratio) {
  const r = finiteNum(ratio);
  if (r === null) return '—';
  return r >= 1 ? '×' + formatFullNumber(Math.round(r)) : '×' + r.toFixed(2);
}

// ── 3 · THE RENDER (pure string) ────────────────────────────────────────────

const OTIP_HINT = '<span class="xf-tip-hint">hover a dot · click to pin</span>';

function condense(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function dotButton(dot, pinned) {
  // B259 — `cleanHandle()` already returns the sigil-prefixed handle
  // ('@mrsynthman'); prepending a second '@' here doubled it on every lane
  // label while the Audience segment (which calls cleanHandle() bare)
  // rendered the identical handle correctly one row over.
  const who = dot.handle ? cleanHandle(dot.handle) : (dot.platformKey || '');
  const when = dot.publishedAt ? shortDateLabel(dot.publishedAt, false) : 'no publish date recorded';
  const cap = condense(dot.caption, 80) || '(no caption)';
  const aria = (formatCompactNumber(dot.value) ?? '—') + ' ' + dot.metric + ', '
    + ratioLabel(dot.ratio) + ' of account median · ' + cap + ' · ' + who + ' · ' + when;
  // A REAL <button>: this renderer has no generic Enter-on-role=button branch
  // for arbitrary spans, and the acceptance item is that the dots are keyboard
  // reachable. The artifact's tabindex/role span is ported onto the element
  // that already has both for free.
  return '<button type="button" class="xf-dot' + (pinned ? ' pinned' : '') + '"'
    + ' data-action="dot" data-idx="' + escapeHtml(String(dot.idx)) + '"'
    + ' aria-pressed="' + (pinned ? 'true' : 'false') + '"'
    + ' style="left:' + dot.x.toFixed(2) + '%;--dotc:' + escapeHtml(platformPaintVar(dot.basePlatform, 'var(--text-3)')) + '"'
    + ' aria-label="' + escapeHtml(aria) + '">'
    // D-U51-3: the artifact's hover readout is `showDot()` mutating #otip from a
    // mouseover listener. The renderer's delegated dispatcher carries click,
    // input and change only — there is no hover channel — so the hover readout
    // is a CSS-revealed child instead. Same information, same trigger, no new
    // event plumbing; the CLICK path stays the artifact's own pin.
    + '<span class="xf-dot-tip" aria-hidden="true">'
    + '<b>' + escapeHtml(formatCompactNumber(dot.value) ?? '—') + ' ' + escapeHtml(dot.metric) + '</b> '
    + escapeHtml(ratioLabel(dot.ratio)) + ' of median<br>' + escapeHtml(cap)
    + '</span></button>';
}

function laneRow(lane, pinIdx, above) {
  const who = lane.handle ? cleanHandle(lane.handle) : escapeHtml(lane.platformKey || '');
  return '<div class="xf-lane">'
    + '<span class="xf-who">' + platformGlyph(lane.basePlatform, 16)
    + '<span class="xf-at">' + escapeHtml(who) + '</span>'
    + '<span class="xf-medlab">median ' + escapeHtml(formatCompactNumber(lane.median) ?? '—') + ' '
    + escapeHtml(lane.metric) + ' · ' + escapeHtml(String(lane.n)) + ' posts</span></span>'
    + '<span class="xf-strip">'
    + '<span class="xf-axis" aria-hidden="true"></span>'
    // The artifact's `.med` marker (:690) — the ×1 reference the whole lane is
    // read against. Placed by dotX(1, …), NOT by the artifact's baked
    // `left:${above?0:100}%`: see D-U51-9. A reference line that does not sit
    // where a ratio of exactly 1 would sit is a mislabelled axis.
    + '<span class="xf-med" style="left:' + dotX(1, above).toFixed(2) + '%"'
    + ' title="account median ×1" aria-hidden="true"></span>'
    + lane.dots.map((d) => dotButton(d, d.idx === pinIdx)).join('')
    + '</span></div>';
}

// D-U51-9 — THE TICK RAIL IS DERIVED FROM `dotX`, NOT FROM BAKED PERCENTAGES.
// The artifact (:695) computes its two middle "below" ticks with the same
// formula as the dots but bakes the other three as literals — `×0.01` at 1%,
// `×0.1` at 25%, `×1` at 99% — and bakes the `.med` marker at 100%. Every one
// of those three contradicts the position `x()` gives the same ratio (×1 → 1%,
// ×0.1 → 50%, ×0.01 → 100%), so in the `below` direction the artifact's own
// axis labels sit on the opposite side of the rail from the dots they label.
// The `above` direction is unaffected — the five computed positions here are
// byte-equivalent to the artifact's (0 / log10(3)/3 / 100/3 / 200/3 / 99).
// Ported as drawn, this would be a labelled axis that misreports every
// underperformer's ratio, which is the one thing L2 exists to prevent. Logged
// as a contract question (CQ-U51-2) rather than silently corrected.
const TICK_RATIOS = Object.freeze({
  above: Object.freeze([[1, '×1'], [3, '×3'], [10, '×10'], [100, '×100'], [1000, '×1000']]),
  below: Object.freeze([[1, '×1'], [0.5, '×0.5'], [1 / 3, '×⅓'], [0.1, '×0.1'], [0.01, '×0.01']]),
});

function ticks(above) {
  return TICK_RATIOS[above ? 'above' : 'below']
    .map(([r, lab]) => '<span style="left:' + dotX(r, above).toFixed(1) + '%">'
      + escapeHtml(lab) + '</span>')
    .join('');
}

// ── THE ANSWER (pure — E-2's one derivation for this family) ────────────────

/**
 * outliersAnswer(raw, params) → the answer shape (answer-shape.js).
 *
 * ONE derivation, two callers: this family's canvas headline and Today's
 * Explore-pin card (through answer.js's `investigationAnswer`).
 *
 * `sel`/`pin` are canvas cursors and are deliberately NOT inputs here: which
 * dot a reader happened to have pinned must never move the finding.
 */
export function outliersAnswer(raw, params) {
  const o = outliersVM(raw, params);
  if (o.unread) {
    return unanswerable('The post history could not be read.',
      'No count is stated for a history that did not answer.');
  }
  if (!o.scanned) {
    return unanswerable('No captured post carries a metric to measure.',
      'An outlier is a post measured against its own account median, and no account here has '
      + 'captured posts to build one from.');
  }
  // 2026-09-27 optimize-16 w2c (unit 2.7): posts were read, but no account
  // had enough of them to build its own usual — "No post ran ×3 above" would
  // then be a claim about zero measured accounts. Say what is missing instead.
  if (!o.measured) {
    return unanswerable('No account has enough captured posts to measure against its own usual yet.',
      `${o.scanned} captured ${plural(o.scanned, 'post was', 'posts were')} read, but no account met the `
      + 'minimum sample a median needs'
      + (o.excluded.length ? ` (${o.excluded.length} ${plural(o.excluded.length, 'account', 'accounts')} fell short)` : '')
      + ', so no post can be called above or below its usual.');
  }
  const n = o.dots.length;
  const dir = o.dir === 'above' ? 'above' : 'below';
  return value({
    // A measured zero IS the answer to this question, and it is stated as a
    // sentence rather than printed as a bare figure with no meaning.
    sentence: n
      ? `${n} ${plural(n, 'post', 'posts')} ran \u00d7${o.thr} or more ${dir} their account baseline`
      : `No post ran \u00d7${o.thr} or more ${dir} its account baseline`,
    val: n,
    unit: `${plural(n, 'post', 'posts')} at \u00d7${o.thr} or more ${dir} baseline`,
    prov: `Measured across ${o.scanned} captured ${plural(o.scanned, 'post', 'posts')} in `
      + `${o.measured} ${plural(o.measured, 'account', 'accounts')} that met the minimum `
      + 'sample. Each account is measured against its own median; accounts are never compared to '
      + 'each other.'
      + (o.capped
        ? ' More posts exist than were read, so every median is a median of the most recent '
          + 'captured page.'
        : ''),
  });
}

/**
 * renderOutliersBody(vm, ctx) → HTML string.
 * `ctx.exploreDotPin` is the pinned dot's index (handlers.js's `dot` action).
 */
export function renderOutliersBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const pinIdx = ctx && Number.isFinite(Number(ctx.exploreDotPin)) && ctx.exploreDotPin !== null
    ? Number(ctx.exploreDotPin) : null;
  const raw = vm && vm.families ? vm.families.outliers : undefined;

  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'The post record has not been read for this screen yet.',
      'This question is answered from captured posts and each account’s own median. Nothing is drawn until that read lands.',
    ));
  }
  const o = outliersVM(raw, params);
  if (o.unread) {
    return routeAbsence(noData(
      'The post record could not be read.',
      'This is an unreadable record, not an empty one — no lanes are being shown rather than empty lanes that would read as "no outliers".',
    ));
  }

  const excluded = o.excluded.length
    ? '<p class="xf-excl">' + escapeHtml(String(o.excluded.length))
      + (o.excluded.length === 1 ? ' account is' : ' accounts are') + ' not drawn: '
      + o.excluded.map((e) => escapeHtml(e.platformKey) + ' — ' + escapeHtml(e.reason)).join('; ')
      + '.</p>'
    : '';
  const scannedNote = '<p class="xf-note">each account’s baseline is the median of its own '
    + escapeHtml(String(o.scanned)) + ' captured posts'
    + (o.capped ? ' (the most recent page of them — the account has more history than was read)' : '')
    + ' · lanes are never compared to each other</p>';

  if (!o.dots.length) {
    return routeAbsence(noData(
      'No posts ran ×' + o.thr + ' or more ' + o.dir + ' baseline.',
      'Every account with a usable baseline was measured against its own median and none of its posts crossed that line.',
    ) + scannedNote + excluded);
  }

  const top = o.dots[0];
  const above = o.dir === 'above';
  const sub = above
    ? 'Each account is measured against its own median — a ' + (formatCompactNumber(top.value) ?? '—') + '-'
      + top.metric + ' post is ' + ratioLabel(top.ratio) + ' its account’s typical result.'
    : 'These posts landed at ' + ratioLabel(top.ratio)
      + ' or less of their own account’s median — worth checking what didn’t connect.';

  const pinned = pinIdx != null ? o.dots.filter((d) => d.idx === pinIdx)[0] : null;
  const tip = pinned
    ? '<span class="xf-tip-row">' + platformGlyph(pinned.basePlatform, 18)
      + '<span class="xf-tip-cap"><b>' + escapeHtml(condense(pinned.caption, 80) || '(no caption)') + '</b> · '
      + escapeHtml(pinned.handle ? cleanHandle(pinned.handle) : (pinned.platformKey || '')) + ' · '
      + escapeHtml(pinned.publishedAt ? shortDateLabel(pinned.publishedAt, false) : 'no publish date recorded')
      + '</span>'
      + '<span class="xf-tip-val">' + escapeHtml(formatCompactNumber(pinned.value) ?? '—') + ' '
      + escapeHtml(pinned.metric)
      + '<span class="xf-tip-x' + (pinned.ratio < 1 ? ' dn' : '') + '">' + escapeHtml(ratioLabel(pinned.ratio))
      + '</span></span></span>'
    : OTIP_HINT;

  // E-2 — the headline IS `outliersAnswer`'s sentence, painted by the shared
  // register (the hand-composed variant that used to live here is gone).
  return renderAnswerRegister(outliersAnswer(raw, params), { meta: escapeHtml(sub) })
    + '<section class="xf-panel" aria-label="Post outliers by account">'
    + '<header class="xf-phead"><span class="xf-kicker">'
    + escapeHtml(above ? 'outliers' : 'underperformers') + ' by account · log scale, × of account median'
    + famWhy(famPopKey('logscale'), 'What the log scale shows')
    + '</span></header>'
    + '<div class="xf-lanes" data-scroll-preserve="explore-outlier-lanes">'
    + o.lanes.map((l) => laneRow(l, pinIdx, above)).join('')
    + '</div>'
    + '<div class="xf-laxis" aria-hidden="true"><span class="xf-ticks">' + ticks(above) + '</span></div>'
    // B270 — the bordered plate is the PINNED readout's container; the plain
    // default hint (no pin yet) renders as the same uncontained mono hint the
    // Audience map uses for the identical "hover · click to pin" instruction,
    // so one screen does not carry two containers for one affordance.
    + '<div class="xf-tip' + (pinned ? ' pinned' : '') + '" role="status">' + tip + '</div>'
    + topList(o, ctx)
    + scannedNote
    + excluded
    + '</section>';
}

/**
 * U17 (optimize-16, 2026-09-24) — the RANKED EVIDENCE, compact: the most
 * extreme posts as a list (the strip above shows the shape; this names them),
 * each with a select toggle so two to five can be sent to Compare. The order
 * is the VM's own (`o.dots`, most extreme first); nothing is re-ranked here.
 */
const TOP_LIST_N = 8;
function topList(o, ctx) {
  const rows = o.dots.slice(0, TOP_LIST_N);
  if (!rows.length) return '';
  const ask = ctx && ctx.exploreAsk ? ctx.exploreAsk : null;
  return '<ol class="xf-toplist" aria-label="' + escapeHtml('The ' + rows.length + ' most extreme posts') + '">'
    + rows.map((d) => {
      const cap = condense(d.caption, 70) || '(no caption)';
      const who = d.handle ? cleanHandle(d.handle) : (d.platformKey || '');
      const when = d.publishedAt ? shortDateLabel(d.publishedAt, false) : 'no publish date';
      return '<li class="xf-toprow">'
        + selToggle({ kind: 'posts', id: d.id, label: cap, sel: ask && ask.sel })
        + platformGlyph(d.basePlatform, 14)
        + '<span class="xf-topcap">' + escapeHtml(cap) + '</span>'
        + '<span class="xf-topmeta">' + escapeHtml(who + ' · ' + when) + '</span>'
        + '<span class="xf-topval num">' + escapeHtml((formatCompactNumber(d.value) ?? '—') + ' ' + d.metric) + '</span>'
        + '<span class="xf-topx num' + (d.ratio < 1 ? ' dn' : '') + '">' + escapeHtml(ratioLabel(d.ratio)) + '</span>'
        + '</li>';
    }).join('')
    + '</ol>';
}

registerFamilyBody('outliers', renderOutliersBody);
