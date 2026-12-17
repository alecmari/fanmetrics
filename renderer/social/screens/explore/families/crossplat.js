// screens/explore/families/crossplat.js — U-51, family A3: CROSS-PLATFORM.
//
// CONTRACT: EXPLORE-REFINED.html
//   :735-740  `mval(e, m)` — the per-metric accessor.
//   :741-748  `crossGroups(m)` — derived ONCE because "the canvas and the
//             evidence pane both need this set … two call sites deriving it
//             twice is how a surface starts reporting two numbers."
//   :749-777  `cCross()` — the wins/played denominators and their ⓘ, the
//             `TOP GROUP` chip, the per-matchup ranked bars, the empty state
//             `Not enough platforms report {m} to compare.`
//
// THE ONE DISTINCTION THIS FAMILY EXISTS TO HOLD (02-PORT-MAP.md U-51, data
// source line — "these two are different and must not merge"):
//
//   H-12  the platform DOES NOT REPORT this metric.  → the arm is OMITTED from
//         the comparison, and the omission is named as a capability of the
//         platform.  (Bluesky has no impression metric at all; an Instagram
//         still image is not view-bearing; an engagement RATE needs views.)
//   H-3   the platform reports it but NOTHING WAS CAPTURED for this post.
//         → the arm is named as an honest GAP in our record.
//
// The read model already separates them and this family must not re-merge
// them: `row.has_metric_point === false` is H-3; a null in `row.metrics[key]`
// WITH a metric point is H-12.
//
// L2 — NO SYNTHESIS. Every bar is one captured post's own latest metric point.
// No arm is drawn at zero to fill a row, no matchup is invented, and a matchup
// that cannot field two comparable arms is not drawn at all.
//
// L1 deviations recorded here: D-U51-5 (a measured zero is kept), D-U51-6 (no
// cover thumbnail — §4 D-03).

import { escapeHtml, formatCompactNumber, shortDateLabel, getPlatformMeta, platformGlyph } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { platformPaintVar } from '../../../components/platform.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { infoTip } from '../../../components/figure-kit.js';
import { registerFamilyBody } from '../view.js';
import { defaultParams } from '../families.js';
import { famPopKey, famWhy, geomPct, finiteNum } from './growth.js';
// S9 · U3 (E-2, one-answer register) — see answer-shape.js's header.
import { unanswerable, value, plural, platformName } from '../answer-shape.js';
import { renderAnswerRegister } from '../answer-register.js';

// The family body lands in the transparent investigation canvas. This wrapper
// is only for route-level unread/empty answers; matchup-local panels own their
// own surfaces and are left untouched.
// The chip value → the read model's own metric key. The chip words are the
// artifact's (`views likes comments engagement`); the keys are the read
// model's. Nothing else in this file knows either vocabulary.
const METRIC_KEY = Object.freeze({
  views: 'views', likes: 'likes', comments: 'comments', engagement: 'engagement_rate',
});
export const CROSS_METRICS = Object.freeze(Object.keys(METRIC_KEY));

// ── 1 · THE LOADER ──────────────────────────────────────────────────────────

/**
 * loadCrossplatFamilyVM(accountId, opts) → `{ unread, groups }` | null
 *
 * ONE read. `window.api.compare.load` already returns, per group row, all five
 * null-honest metric values (`row.metrics`) plus `has_metric_point` — so every
 * one of the metric chip's four variants is a PURE derivation over this single
 * payload, which is what `chipset`'s repaint-without-reload requires.
 *
 * `split: 'same-post'` is the family's whole question ("same video, every
 * platform"); the `metric` argument only steers the read model's own ledger and
 * is passed as the family's default so the call is well-formed.
 */
export async function loadCrossplatFamilyVM(accountId, { personaId = null } = {}) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const load = api && api.compare && api.compare.load;
  if (typeof load !== 'function') return { unread: true, groups: [] };
  let res = null;
  try {
    res = await load(accountId, {
      split: 'same-post', metric: 'total_engagement', personaId: personaId || null,
    });
  } catch (_) {
    return { unread: true, groups: [] };
  }
  // The IPC handler wraps the read model as { ok, data } on success and
  // { ok:false, error } on a throw; older callers see the VM directly. Both
  // shapes are accepted, and neither is guessed at.
  const vm = res && res.ok === true && res.data ? res.data : res;
  if (!vm || vm.ok === false) return { unread: true, groups: [] };
  const groups = Array.isArray(vm.groups) ? vm.groups : null;
  if (!groups) return { unread: true, groups: [] };
  return {
    unread: false,
    groups: groups.map((g) => ({
      key: g && g.groupKey != null ? String(g.groupKey) : '',
      caption: g && typeof g.displayCaption === 'string' ? g.displayCaption : '',
      confidence: g && g.confidence ? String(g.confidence) : null,
      arms: (g && Array.isArray(g.rows) ? g.rows : []).map((r) => ({
        id: r && r.id != null ? String(r.id) : null,
        platformKey: r && r.platform_key ? String(r.platform_key) : null,
        basePlatform: r && r.base_platform ? String(r.base_platform) : null,
        publishedAt: r && r.published_at ? String(r.published_at) : null,
        hasMetricPoint: !!(r && r.has_metric_point),
        metrics: (r && r.metrics) || {},
      })),
    })),
  };
}

// ── 2 · THE DERIVATION (pure) ───────────────────────────────────────────────

/** EXPLORE-REFINED.html:735 `mval` — over the read model's null-honest values. */
export function mval(arm, metric) {
  const key = METRIC_KEY[metric];
  if (!key || !arm || !arm.metrics) return null;
  return finiteNum(Number(arm.metrics[key] == null ? NaN : arm.metrics[key]));
}

/**
 * crossplatVM(raw, params) → the display model. Derived ONCE (the artifact's
 * own note at :741) so the canvas and any evidence pane can never disagree.
 *
 * ```
 * {
 *   unread, metric,
 *   groups: [{ key, caption, publishedAt, combinedViews,
 *              arms:  [{ platformKey, basePlatform, value, frac }],   // ranked
 *              missing:[{ basePlatform, reason:'nocapture'|'noreport' }] }],
 *   wins: { [basePlatform]: n },
 *   played: { [basePlatform]: n },
 *   topPlatform: string|null,
 *   thin: number,       // matchups dropped for having fewer than two arms
 *   missingSummary: [{ basePlatform, reason, count }]   // B263 — one row per
 *                        // (platform, reason) across every group SHOWN, so the
 *                        // per-row 'does not report …' sentence can be stated
 *                        // once at the panel level instead of on every row.
 * }
 * ```
 */
export function crossplatVM(raw, params) {
  const p = (params && params.crossplat) || defaultParams().crossplat;
  const metric = CROSS_METRICS.indexOf(String(p.metric)) >= 0 ? String(p.metric) : 'views';
  const out = {
    unread: !!(raw && raw.unread), metric, groups: [], wins: {}, played: {},
    topPlatform: null, thin: 0, missingSummary: [],
  };
  if (!raw || raw.unread) return out;
  const missingAgg = new Map();

  for (const g of (Array.isArray(raw.groups) ? raw.groups : [])) {
    const arms = [];
    const missing = [];
    let combinedViews = null;
    let publishedAt = null;
    for (const a of g.arms) {
      if (a.publishedAt && (publishedAt === null || a.publishedAt < publishedAt)) publishedAt = a.publishedAt;
      const v = finiteNum(Number(a.metrics && a.metrics.views == null ? NaN : a.metrics.views));
      if (v !== null) combinedViews = (combinedViews === null ? 0 : combinedViews) + v;
      const value = mval(a, metric);
      if (value === null) {
        // THE DISTINCTION. Not a merge, not a shrug: which of the two it is
        // comes straight off the row and each prints its own sentence.
        missing.push({
          basePlatform: a.basePlatform,
          reason: a.hasMetricPoint ? 'noreport' : 'nocapture',
        });
        continue;
      }
      arms.push({
        platformKey: a.platformKey, basePlatform: a.basePlatform, value, frac: 0,
      });
    }
    arms.sort((x, y) => y.value - x.value);
    if (arms.length < 2) { out.thin += 1; continue; }
    const mx = arms[0].value;
    for (const a of arms) a.frac = Math.max(3, geomPct(a.value, mx, 3)) / 100;
    out.groups.push({
      key: g.key, caption: g.caption, publishedAt, combinedViews, arms, missing,
    });
    // B263 — aggregated for groups actually SHOWN (post the thin-matchup
    // drop above), so the panel-level count matches what a reader can count
    // on screen, one (platform, reason) row rather than a per-group repeat.
    for (const m of missing) {
      const key = m.basePlatform + '|' + m.reason;
      missingAgg.set(key, (missingAgg.get(key) || 0) + 1);
    }
  }

  // "A platform only enters the matchups it was actually posted to … Bare win
  // counts would put those on one base; wins/entries does not." (:751-753)
  for (const g of out.groups) {
    for (const a of g.arms) out.played[a.basePlatform] = (out.played[a.basePlatform] || 0) + 1;
    const w = g.arms[0].basePlatform;
    out.wins[w] = (out.wins[w] || 0) + 1;
  }
  // Rank the matchups the way the artifact's own kicker claims they are ranked:
  // by combined views, with matchups that have no view figure at all last (they
  // are not "zero combined views", they are unranked on that axis).
  out.groups.sort((a, b) => {
    if (a.combinedViews === null && b.combinedViews === null) return 0;
    if (a.combinedViews === null) return 1;
    if (b.combinedViews === null) return -1;
    return b.combinedViews - a.combinedViews;
  });
  const ranked = Object.keys(out.wins).sort((a, b) => out.wins[b] - out.wins[a]);
  out.topPlatform = ranked.length ? ranked[0] : null;
  out.missingSummary = Array.from(missingAgg.entries())
    .map(([key, count]) => {
      const sep = key.indexOf('|');
      return { basePlatform: key.slice(0, sep), reason: key.slice(sep + 1), count };
    })
    .sort((a, b) => b.count - a.count || a.basePlatform.localeCompare(b.basePlatform));
  return out;
}

// ── 3 · THE RENDER (pure string) ────────────────────────────────────────────

function pname(base) {
  const meta = getPlatformMeta(base);
  return (meta && meta.name) || String(base || '');
}

function disp(value, metric) {
  return metric === 'engagement'
    ? fmtPct(value * 100)
    : (formatCompactNumber(value) ?? '—');
}

function condense(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function armBar(arm, metric) {
  return '<span class="xf-mbar">' + platformGlyph(arm.basePlatform, 15)
    + '<span class="xf-trk"><span class="xf-fill" style="width:' + (arm.frac * 100).toFixed(1) + '%;'
    + '--barc:' + escapeHtml(platformPaintVar(arm.basePlatform, 'var(--text-3)')) + '"></span></span>'
    + '<span class="xf-mv">' + escapeHtml(disp(arm.value, metric)) + '</span></span>';
}

// B263 (POLISH iter-1, P1 — §7 density: "no redundant chrome"). This used to
// print the FULL "<platforms> does not report <metric> for this post"
// sentence on every row that had one — verbatim on all 5 of 5 visible rows.
// The per-row affordance is now the ⓘ glyph alone; its accessible name still
// carries the row-specific fact (and its popover carries the fuller reason
// via the shared `noreport`/`nocapture` pop keys), so nothing readable is
// lost — the REPEAT is what moves to the single panel-level note below
// (`missingSummaryNote`), built from `crossplatVM`'s aggregated
// `missingSummary`.
function missingGlyph(missing, metric) {
  if (!missing.length) return '';
  const noreport = missing.filter((m) => m.reason === 'noreport').map((m) => m.basePlatform);
  const nocap = missing.filter((m) => m.reason === 'nocapture').map((m) => m.basePlatform);
  // U13: ONE ⓘ per row, however many reasons it carries.
  const parts = [];
  if (noreport.length) parts.push(noreport.map(pname).join(', ') + ' does not report ' + metric + ' for this post.');
  if (nocap.length) parts.push(nocap.map(pname).join(', ') + ' carries this post but nothing was captured for it.');
  const html = infoTip(parts.join(' '), { label: 'Missing platform' });
  return '<span class="xf-excl-row">' + html + '</span>';
}

// The single panel-level note the glyphs above point back to — one line per
// (platform, reason) across every matchup actually shown, with the true
// count named rather than repeated per row.
function missingSummaryNote(summary, metric) {
  if (!summary.length) return '';
  const parts = summary.map(({ basePlatform, reason, count }) => {
    const p = pname(basePlatform);
    const n = count === 1 ? '1 post' : count + ' posts';
    return reason === 'noreport'
      ? p + ' does not report ' + metric + ' for ' + n
      : p + ' carries ' + n + ' with nothing captured';
  });
  return '<p class="xf-excl">' + escapeHtml(parts.join(' · ')) + '</p>';
}

function matchRow(g, i, metric) {
  const when = [
    g.publishedAt ? shortDateLabel(g.publishedAt, false) : 'no publish date recorded',
    g.arms.length + ' platforms',
    (metric === 'views' && formatCompactNumber(g.combinedViews) != null) ? formatCompactNumber(g.combinedViews) + ' combined' : null,
  ].filter(Boolean).join(' · ');
  return '<div class="xf-match">'
    // U13: no bulk post-thumbnail channel exists, so the grey placeholder
    // plate is gone rather than repeated down every row.
    // B273 — the panel header already states "ranked by combined views", and
    // this is row 1 of that ranking: a `TOP GROUP` pill here restates a fact
    // the ordering + header already give, as a fourth chip register on the row.
    + '<span class="xf-match-id"><span class="xf-cap">'
    + escapeHtml(condense(g.caption, 90) || '(no caption)') + '</span>'
    + '<span class="xf-when">' + escapeHtml(when) + missingGlyph(g.missing, metric) + '</span></span>'
    + '<span class="xf-bars">' + g.arms.map((a) => armBar(a, metric)).join('') + '</span>'
    + '</div>';
}

/** renderCrossplatBody(vm, ctx) → HTML string. */
// ── THE ANSWER (pure — E-2's one derivation for this family) ────────────────

/**
 * crossplatAnswer(raw, params) → the answer shape (answer-shape.js).
 *
 * B263 TRAVELS WITH THE MOVE. The old derivation put the winner's wins over
 * `groups.length` (every matchup drawn) while the canvas headline put the same
 * numerator over `played` (matchups that platform actually entered) — one
 * numerator, two denominators, on two surfaces. There is one denominator now
 * and it is the honest one: a platform can only win a matchup it entered. The
 * total-matchup count keeps its own clearly-labelled clause in the subline
 * rather than doubling as a second, contradicting base.
 */
export function crossplatAnswer(raw, params) {
  const c = crossplatVM(raw, params);
  if (c.unread) {
    return unanswerable('The cross-platform grouping could not be read.',
      'No winner is named for a grouping that did not answer.');
  }
  if (!c.groups.length) {
    return unanswerable('No post was captured on two platforms that both report this metric.',
      c.thin
        ? `${c.thin} ${plural(c.thin, 'matchup', 'matchups')} exist but fewer than two platforms `
          + 'report this metric for them, so there is nothing to compare.'
        : 'A matchup needs the same post on more than one platform, and none is captured.');
  }
  const top = c.topPlatform;
  const wins = (top && c.wins[top]) || 0;
  const played = (top && c.played[top]) || 0;
  return value({
    sentence: `${platformName(top)} won the most matchups it entered, on ${c.metric}`,
    val: wins,
    unit: `of ${played} ${plural(played, 'matchup', 'matchups')} entered \u00b7 ${c.metric}`,
    prov: `Ranked at the latest capture within each matchup, over the matchups each platform `
      + 'actually entered — never over every matchup drawn, which no platform contested. '
      + `Platforms count ${c.metric} differently — compare shape, not absolutes.`
      + (c.thin
        ? ` ${c.thin} ${plural(c.thin, 'matchup was', 'matchups were')} dropped for having fewer `
          + 'than two reporting platforms.'
        : ''),
  });
}

export function renderCrossplatBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.crossplat : undefined;

  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'Same-post matchups have not been read for this screen yet.',
      'This question is answered by grouping the same video across the platforms it was posted to. Nothing is drawn until that read lands.',
    ));
  }
  const c = crossplatVM(raw, params);
  if (c.unread) {
    return routeAbsence(noData(
      'The same-post matchups could not be read.',
      'This is an unreadable record, not an empty one — no matchups are being shown rather than an empty list that would read as "nothing was cross-posted".',
    ));
  }

  const thinNote = c.thin
    ? '<p class="xf-excl">' + escapeHtml(String(c.thin))
      + (c.thin === 1 ? ' matchup is' : ' matchups are')
      + ' not drawn — fewer than two of their platforms have a comparable '
      + escapeHtml(c.metric) + ' figure, so there is nothing to compare inside the row.</p>'
    : '';

  if (!c.groups.length) {
    // The contract's verbatim empty state (:750).
    return routeAbsence(noData(
      'Not enough platforms report ' + c.metric + ' to compare.',
      'A matchup needs the same post on at least two platforms that each produced a ' + c.metric + ' figure.',
    ) + thinNote);
  }

  // B263 (POLISH iter-1, P1 — §10 "denominators named when two counts share a
  // surface"). The headline used to say "wins 49 of 56" (56 = every matchup
  // drawn) while the subline said "Instagram 49/53" (53 = matchups Instagram
  // actually appeared in) — the same numerator against two different
  // denominators, 8px apart, with nothing on the surface explaining the gap.
  // S9 · U3 moved the numerator+denominator pair INTO `crossplatAnswer` (one
  // derivation, E-2), where it stays a single honest base; the total-matchup
  // count keeps its own clearly-labelled clause below instead of doubling as a
  // second, contradicting denominator.
  const spots = Object.keys(c.played)
    .sort((a, b) => (((c.wins[b] || 0) / c.played[b]) - ((c.wins[a] || 0) / c.played[a])) || (c.played[b] - c.played[a]))
    .map((k) => escapeHtml(pname(k)) + ' ' + escapeHtml(String(c.wins[k] || 0)) + '/' + escapeHtml(String(c.played[k])))
    .join(' · ');

  // E-2 — the headline IS `crossplatAnswer`'s sentence, painted by the shared
  // register; its figure line carries `wins` over the ONE honest denominator
  // (`played`), which is where B263's repair now lives.
  return renderAnswerRegister(crossplatAnswer(raw, params), {
    meta: escapeHtml(String(c.groups.length))
      + (c.groups.length === 1 ? ' group total' : ' groups total') + ' — top spots: ' + spots
      + famWhy(famPopKey('denominator'), 'How the win counts are counted'),
  })
    + '<section class="xf-panel" aria-label="Same-video matchups">'
    + '<header class="xf-phead"><span class="xf-kicker">matchups ranked by combined views'
    + famWhy(famPopKey('bars', c.metric === 'engagement' ? '(likes + comments) ÷ views' : c.metric),
      'What the bars show')
    + '</span></header>'
    + '<div class="xf-matches" data-scroll-preserve="explore-crossplat-rows">'
    + c.groups.map((g, i) => matchRow(g, i, c.metric)).join('')
    + '</div>'
    + missingSummaryNote(c.missingSummary, c.metric)
    + thinNote
    + '</section>';
}

registerFamilyBody('crossplat', renderCrossplatBody);
