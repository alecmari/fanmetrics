// screens/explore/compare/derive.js — S9 · U5, THE COMPARE SEGMENT'S PURE
// DERIVATIONS.
//
// No DOM, no `window.api`, no wall clock, no module state. Every function here
// takes the payload loaders.js fetched plus the UI slice and returns data. The
// render half is ./view.js; the answer sentences are built here (the family
// pattern §U3 established: a subject OWNS its derivation, so there is exactly
// one place a sentence is composed and nothing to disagree with).
//
// ═════════════════════════════════════════════════════════════════════════════
// THE FOUR LAWS THIS FILE IS WRITTEN AROUND
// ═════════════════════════════════════════════════════════════════════════════
//
// I-4 · NEVER A BLENDED AXIS. This module returns one PANEL per subject, each
//   with its OWN `yMin`/`yMax`. There is no code path that puts two subjects'
//   series into one series array, and `comparePanels()` is the only producer of
//   panels — so "two subjects share an axis" is structurally impossible rather
//   than merely avoided. (The `s9-u5` test pins it.)
//
// G-6 · FIVE IS THE BUDGET. `MAX_SUBJECTS = 5`. A sixth tap does NOT swap the
//   oldest out (§2.6a rules that out explicitly: "No — explains '5 is the
//   budget'"); `toggleSubject` returns the list unchanged and the picker says
//   why.
//
// H-12 / the audit rule, verbatim · A MISSING SHARE COUNT IS NEVER INFERRED AS
//   ZERO. A platform that does not measure a metric contributes NO panel — it
//   contributes a REFUSED panel carrying the reason, which is a different thing
//   from a zero and a different thing from a blank. `saves` is TikTok-only,
//   always (§8, "Cross-platform saves … TikTok-only presentation, always").
//
// "NEVER A FABRICATED DENOMINATOR" · indexed-100 needs a REAL capture inside
//   day 0..7 of the subject's own anchor; per-follower needs a REAL follower
//   count for that post's own account. Neither is ever synthesized, and a
//   subject that lacks one renders a refusal band instead of a curve.

import { finiteNum } from '../../../lib/typed-null.js';
import { basePlatform, formatFullNumber } from '../../../lib.js';
import { dspRaw } from '../../../adapters/_shared/format.js';
import { unanswerable, value, plural } from '../answer-shape.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

/** The three subject kinds (§2.6 a/b/c). Platforms and personas are OUT (§2.6d). */
export const COMPARE_MODES = Object.freeze(['posts', 'releases', 'hashtags']);
export const COMPARE_MODE_LABEL = Object.freeze({
  posts: 'Posts', releases: 'Releases', hashtags: 'Hashtags',
});

/** G-6. Hashtags are a PAIR by construction — the compare read builds exactly
 *  cohortA and cohortB — so they carry their own, smaller cap. */
export const MAX_SUBJECTS = 5;
export const MAX_HASHTAGS = 2;

/** A subject's day-0 band: a capture at or before day 7 is a real launch
 *  reading. Beyond it, the first capture describes a release/post already in
 *  flight and cannot serve as an index base (§2.6b, §8). */
export const DAY0_BAND = 7;

/**
 * THE DENSITY THRESHOLD (owner ruling 10.6c.1, 2026-08-27).
 *
 * A line panel needs a SHAPE. With one or two aligned captures per subject the
 * small-multiples canvas draws three near-empty cards with a "day 0 / day 1"
 * axis stub apiece — the owner's own screenshot — which is a presentation
 * failure, not a data failure: the numbers ARE comparable, just not as
 * trajectories. Below this many aligned capture points on EVERY selected
 * subject the canvas renders the RANKED-VALUE form instead (horizontal ranked
 * bars, one shared scale per metric — the sanctioned ranked idiom, so I-4
 * still holds: no two subjects share a CONTINUOUS axis and nothing is blended).
 *
 * FOUR, and the count is of REAL ALIGNED CAPTURE POINTS — never post age,
 * never a date range. Three points can already carry a direction and a turn;
 * two cannot be anything but a straight line between two facts. The switch is
 * automatic in BOTH directions: the moment one subject reaches four, every
 * panel goes back to being a line panel, because the reader who now has a
 * shape must be shown it.
 */
export const DENSITY_MIN_POINTS = 4;

/**
 * The post metric chips (§2.6, "Post metrics (audit round): shares and saves
 * join the chip").
 *
 * `kind` records WHAT THE READ SHIPS, and it is a fact about this build, not a
 * preference:
 *   'series' — the cohort-trajectories read carries this metric at every
 *              capture, day-0 aligned, so the panel is a real curve.
 *   'point'  — reserved for a metric the read ships only as a LATEST measured
 *              value with no capture-by-capture series. No POST_METRICS entry
 *              uses it today (shares/saves were 'point' until the S9 micro-
 *              unit that added them to `cohortTrajectories`' per-point series
 *              — commit 16c3ff63 — promoted both to 'series'), but the
 *              `postPanels`/`renderPanel` code paths for it stay live should a
 *              future metric ship latest-only.
 *
 * `measuredOn: null` means "every platform that reports it" (derived from the
 * data). A real array is a CAPABILITY allow-list — see MEASURED_ON below.
 * shares/saves keep their allow-list even now that they are series: the read
 * model NULLS every point for a non-measuring platform (HARD-004, reused from
 * post-detail-read-model.js's PLATFORMS_NO_SHARES/SAVES), so the allow-list
 * here is a defense-in-depth capability fact, not a workaround for a missing
 * gate — and it is what lets `unmeasuredReason` print "does not record X"
 * BEFORE the series-extraction path ever runs, rather than falling through to
 * the generic "fewer than two captures" refusal for a platform that will never
 * have any.
 */
export const POST_METRICS = Object.freeze([
  Object.freeze({ key: 'views', label: 'views', kind: 'series', measuredOn: null }),
  Object.freeze({ key: 'likes', label: 'likes', kind: 'series', measuredOn: null }),
  Object.freeze({ key: 'comments', label: 'comments', kind: 'series', measuredOn: null }),
  Object.freeze({ key: 'engagementRate', label: 'engagement rate', kind: 'series', measuredOn: null }),
  Object.freeze({ key: 'shares', label: 'shares', kind: 'series', measuredOn: Object.freeze(['facebook', 'tiktok']) }),
  Object.freeze({ key: 'saves', label: 'saves', kind: 'series', measuredOn: Object.freeze(['tiktok']) }),
]);

/**
 * The capability allow-lists, and why they are allow-lists rather than the
 * backend's deny-lists.
 *
 * post-detail-read-model.js gates shares/saves with DENY-lists (HARD-004/005/
 * 009: instagram, youtube, youtubemusic, facebook, soundcloud). A deny-list
 * says "these definitely don't"; it does NOT say the rest definitely do, and a
 * platform absent from both columns would silently render as measured-and-null
 * — indistinguishable from a real capture gap. The 2026-08-26 audit states the
 * positive fact instead: shares exist on FACEBOOK and TIKTOK (2,585 + 3,130
 * positive points), saves ONLY on TikTok (3,211; §8 rules TikTok-only
 * presentation, always). Naming the platforms that DO measure is the stricter
 * reading and the one that can print a true reason for everything else.
 */
// HARD-019 cross-reference: the deny-lists this inverts now live in ONE place,
// electron/v2/read-models/_metric-capability.js (PLATFORMS_NO_SHARES /
// PLATFORMS_NO_SAVES), projected into renderer/social/constants.js by
// scripts/gen-renderer-constants.mjs. These allow-lists agree with them today
// (shares: facebook + tiktok; saves: tiktok). If that file's sets ever change,
// this is the surface to re-derive — it is the last hand-written capability list
// in the renderer, kept as an allow-list on purpose for the reason above.
const MEASURED_ON = Object.freeze({
  shares: Object.freeze(['facebook', 'tiktok']),
  saves: Object.freeze(['tiktok']),
});

/** Release comparison speaks one metric: streams. */
export const RELEASE_METRIC_LABEL = 'streams';

/** §2.6b's alignment chips. */
export const RELEASE_ALIGNMENTS = Object.freeze(['30', '90', 'calendar']);
export const RELEASE_ALIGN_LABEL = Object.freeze({
  30: 'first 30 days from release',
  90: 'first 90 days from release',
  calendar: 'the calendar window',
});
export const POST_ALIGNMENTS = Object.freeze(['day0', 'time']);
export const POST_ALIGN_LABEL = Object.freeze({
  day0: 'aligned at each post’s own day 0',
  time: 'on absolute time',
});

/**
 * §2.6b's normalization chips, owner-ruled IN. `perFollower` is offered for
 * POSTS ONLY — "no follower denominator exists for a release", so the chip is
 * ABSENT there rather than present-and-disabled (a disabled chip claims the
 * capability exists and is merely unavailable; for releases it does not exist).
 */
export const NORMALIZATIONS = Object.freeze(['absolute', 'indexed', 'perFollower']);
export const NORM_LABEL = Object.freeze({
  absolute: 'absolute',
  indexed: 'indexed to 100',
  perFollower: 'per 1,000 followers',
});

// ── 1 · THE UI SLICE ────────────────────────────────────────────────────────

/** The boot shape of `state.exploreCmp`. Every field has a default that is a
 *  real, answerable setup — Compare's first paint is never a shrug. */
export function defaultCompareState() {
  return {
    mode: 'posts',
    subjects: { posts: [], releases: [], hashtags: [] },
    metric: { posts: 'views', releases: 'streams', hashtags: 'total_engagement' },
    align: { posts: 'day0', releases: '30' },
    norm: 'absolute',
    pickerOpen: false,
    query: '',
    // 10.6a/E-1: the subject mode is a WORD IN THE SENTENCE now, not a row of
    // pills. This is the open/closed flag of the word's own option popover —
    // the same shape `exploreMenuOpen`/`exploreChipParam` carry for the
    // Investigations question bar.
    modePop: false,
    // 10.6c.6(b): the release-picker rows of manual album/EP groups the reader
    // has expanded to reach their member songs. Ids, never row objects — the
    // universe is re-read on every paint and a stored row would go stale.
    expanded: [],
  };
}

/** Idempotent repair of a partially-seeded / stored slice. Never discards a
 *  selection the reader already made. */
export function ensureCompareState(cmp) {
  const d = defaultCompareState();
  const c = (cmp && typeof cmp === 'object') ? cmp : d;
  const subjects = (c.subjects && typeof c.subjects === 'object') ? c.subjects : d.subjects;
  const metric = (c.metric && typeof c.metric === 'object') ? c.metric : d.metric;
  const align = (c.align && typeof c.align === 'object') ? c.align : d.align;
  const mode = COMPARE_MODES.indexOf(c.mode) >= 0 ? c.mode : d.mode;
  // Per-follower does not EXIST for releases (§2.6b) — a release has no
  // follower denominator to divide by. A slice that carries it into the
  // releases mode (the reader picked it on posts, then switched) resolves to
  // `absolute` here rather than leaving the chip row with no active chip and
  // the panels quietly ignoring the selection.
  const norm0 = NORMALIZATIONS.indexOf(c.norm) >= 0 ? c.norm : 'absolute';
  return {
    mode,
    subjects: {
      posts: Array.isArray(subjects.posts) ? subjects.posts.slice(0, MAX_SUBJECTS) : [],
      releases: Array.isArray(subjects.releases) ? subjects.releases.slice(0, MAX_SUBJECTS) : [],
      hashtags: Array.isArray(subjects.hashtags) ? subjects.hashtags.slice(0, MAX_HASHTAGS) : [],
    },
    metric: {
      posts: POST_METRICS.some((m) => m.key === metric.posts) ? metric.posts : d.metric.posts,
      releases: 'streams',
      hashtags: typeof metric.hashtags === 'string' && metric.hashtags ? metric.hashtags : d.metric.hashtags,
    },
    align: {
      posts: POST_ALIGNMENTS.indexOf(align.posts) >= 0 ? align.posts : d.align.posts,
      releases: RELEASE_ALIGNMENTS.indexOf(String(align.releases)) >= 0 ? String(align.releases) : d.align.releases,
    },
    norm: (mode === 'releases' && norm0 === 'perFollower') ? 'absolute' : norm0,
    pickerOpen: c.pickerOpen === true,
    query: typeof c.query === 'string' ? c.query : '',
    modePop: c.modePop === true,
    expanded: Array.isArray(c.expanded) ? c.expanded.map(String) : [],
  };
}

/**
 * THE COMPARE SENTENCE (E-1, owner ruling 10.6a item 1).
 *
 * The mode row is gone: what to compare is part of the QUESTION, not chrome
 * beside it. `compareSentence` returns the parts the view renders as
 * "Comparing {word} · {budget}" — the word is the one editable chip, the
 * budget clause is read-only prose stating the real cap for that mode.
 * Returning parts rather than a string keeps the chip's markup in the view
 * (where every other chip is emitted) and the WORDING here, where the rest of
 * this segment's sentences already live.
 */
export function compareSentence(cmp) {
  const c = ensureCompareState(cmp);
  return {
    lead: 'Comparing',
    word: COMPARE_MODE_LABEL[c.mode].toLowerCase(),
    mode: c.mode,
    budget: c.mode === 'hashtags'
      ? 'two cohorts is the comparison'
      : 'pick up to ' + MAX_SUBJECTS,
    options: COMPARE_MODES.map((m) => ({
      v: m, label: COMPARE_MODE_LABEL[m].toLowerCase(), active: m === c.mode,
    })),
  };
}

/** The cap for the mode in view. */
export function subjectCap(mode) {
  return mode === 'hashtags' ? MAX_HASHTAGS : MAX_SUBJECTS;
}

/**
 * toggleSubject(list, id, cap) → the NEW list (immutable-style, never a splice
 * in place). Selecting an already-selected subject REMOVES it; selecting past
 * the cap returns the list UNCHANGED — §2.6a: no silent swap-the-oldest, the
 * budget is explained instead.
 */
export function toggleSubject(list, id, cap) {
  const cur = Array.isArray(list) ? list : [];
  const key = String(id);
  const at = cur.findIndex((x) => String(x) === key);
  if (at >= 0) return cur.filter((_, i) => i !== at);
  if (cur.length >= cap) return cur;
  return cur.concat([id]);
}

// ── 2 · THE PICKER (posts) ──────────────────────────────────────────────────

/**
 * Caption search, and the ONE reason it is a plain case-insensitive substring
 * match rather than `_text-match.js`'s marker engine: that engine's word-
 * boundary regex exists to decide whether a RELEASE TITLE was mentioned in a
 * caption (an attribution question, where a false positive links two records).
 * A picker's search box is a narrowing aid over rows the reader is looking at,
 * and the Content Library's own search — the store this picker re-projects —
 * is a `LIKE '%q%'` over caption/title/description
 * (post-history-read-model.js's `qClause`). Matching that is what keeps the
 * two surfaces agreeing about which posts a query names; inventing a stricter
 * rule here would make Compare's picker show fewer posts than the Library did
 * for the identical string.
 */
export function captionMatch(caption, query) {
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return true;
  return String(caption == null ? '' : caption).toLowerCase().indexOf(q) >= 0;
}

/**
 * comparePickerRows(universe, cmp, visible) →
 *   `[{ id, postId, caption, cover, platformKey, basePlatform, handle, date,
 *      views, likes, comments, shares, saves, hasMetrics, selected }]`
 *
 * `visible` is the SHARED FILTER STORE's own projection — the caller hands in
 * `visiblePosts(state.contentFilters, universe)` from screens/content/
 * filters.js, so persona · platform · account · window are asked ONCE, above
 * the answer, and Compare re-projects the same selections rather than owning a
 * second set of them (§1.5 / §2.6a). This function adds only the caption search
 * and the recency sort on top.
 */
export function comparePickerRows(universe, cmp, visible) {
  const c = ensureCompareState(cmp);
  const rows = Array.isArray(visible)
    ? visible
    : ((universe && Array.isArray(universe.posts)) ? universe.posts : []);
  const chosen = new Set(c.subjects.posts.map(String));
  const out = rows
    .filter((p) => p && p.postId != null)
    .filter((p) => captionMatch(p.caption, c.query))
    .map((p) => ({
      id: String(p.postId),
      postId: p.postId,
      caption: p.caption || '',
      cover: p.cover || null,
      platformKey: p.pk || '',
      basePlatform: p.bp || basePlatform(p.pk || ''),
      platformLabel: p.platformLabel || null,
      handle: p.handle || null,
      date: p.d || null,
      views: finiteNum(p.views),
      likes: finiteNum(p.likes),
      comments: finiteNum(p.comments),
      shares: finiteNum(p.shares),
      saves: finiteNum(p.saves),
      hasMetrics: !!p.hasMetrics,
      selected: chosen.has(String(p.postId)),
    }));
  // Recency default (§2.6a). An undated post cannot be placed on a recency
  // axis, so it sorts last rather than being dropped — the picker still offers
  // it, and its row prints no date instead of a guessed one.
  out.sort((a, b) => {
    if (a.date && b.date) return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    if (a.date) return -1;
    if (b.date) return 1;
    return 0;
  });
  return out;
}

/**
 * attachFollowers(rows, payload) → rows, each carrying the follower count and
 * provenance of ITS OWN platform account.
 *
 * AB2-7: this join used to live inline in the view. Reconciling a row's
 * `platformKey` against the payload's `followers.byPlatformKey` map is data
 * shaping — the per-follower normalization's denominator comes from here — and
 * the views in this screen are pure string functions. A key with no entry
 * carries `null`, never 0: an unmeasured follower count is not a follower count
 * of zero, and `_normalize`'s perFollower branch refuses on null by design.
 */
export function attachFollowers(rows, payload) {
  const by = (payload && payload.followers && payload.followers.byPlatformKey) || {};
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const f = r && r.platformKey != null ? by[r.platformKey] : null;
    return {
      ...r,
      followers: f && f.followers != null ? f.followers : null,
      followersSource: f && f.source != null ? f.source : null,
    };
  });
}

function _releaseRowSort(a, b) {
  if (a.releaseDate && b.releaseDate) {
    return a.releaseDate < b.releaseDate ? 1 : a.releaseDate > b.releaseDate ? -1 : 0;
  }
  if (a.releaseDate) return -1;
  if (b.releaseDate) return 1;
  return 0;
}

function _releaseRow(r, chosen, expanded, groupId) {
  const members = (r.isGroup === true && Array.isArray(r.members))
    ? r.members.map((m) => _releaseRow(m, chosen, expanded, String(r.id)))
    : [];
  return {
    id: String(r.id),
    releaseId: r.id,
    title: r.title || 'Untitled release',
    artworkUrl: r.artworkUrl || null,
    releaseDate: r.releaseDate || null,
    // 10.6c.6(a): the read model states, per row, when a group parent's date
    // was INHERITED from a member rather than recorded on the group itself
    // (`{ date, fromTitle }`). It is never silent and never fabricated: a
    // group whose members all lack a date carries null here and keeps the
    // honest day-0 refusal in its panel.
    releaseDateInherited: (r.releaseDateInherited && r.releaseDateInherited.date)
      ? { date: r.releaseDateInherited.date, fromTitle: r.releaseDateInherited.fromTitle || null }
      : null,
    meta: r.meta || '',
    total: r.total == null ? '—' : String(r.total),
    selected: chosen.has(String(r.id)),
    isGroup: r.isGroup === true,
    memberCount: Number.isFinite(Number(r.memberCount)) ? Number(r.memberCount) : members.length,
    members,
    // A member row is a SUBJECT IN ITS OWN RIGHT once expanded (10.6c.6(c)):
    // it counts individually against the 5-subject cap, and a group pick
    // counts as one. `groupId` is carried only so the row can say which album
    // it came from — nothing in the selection algebra reads it.
    groupId: groupId || null,
    expanded: r.isGroup === true && expanded.has(String(r.id)),
  };
}

/**
 * The release picker's rows — the same idiom, album art instead of thumbnails.
 *
 * 10.6c.6(b): a manual album/EP group is no longer an ATOMIC row. It renders
 * with a disclosure: pick the GROUP (its cumulative, member-summed series) or
 * expand it and pick a MEMBER SONG as its own subject. Members ride on the
 * parent row rather than being flattened into the list, so the reader always
 * sees which album a song came out of.
 *
 * The caption search matches a group when its own title matches OR any member
 * title does — searching for a song that lives inside an album must not hide
 * the only row that can reach it.
 */
export function compareReleaseRows(universe, cmp) {
  const c = ensureCompareState(cmp);
  const rows = (universe && Array.isArray(universe.releases)) ? universe.releases : [];
  const chosen = new Set(c.subjects.releases.map(String));
  const expanded = new Set(c.expanded.map(String));
  const out = rows
    .filter((r) => r && r.id != null)
    .filter((r) => captionMatch(r.title, c.query)
      || (Array.isArray(r.members) && r.members.some((m) => m && captionMatch(m.title, c.query))))
    .map((r) => _releaseRow(r, chosen, expanded, null));
  out.sort(_releaseRowSort);
  for (const r of out) if (r.members.length) r.members.sort(_releaseRowSort);
  return out;
}

/**
 * releaseRowIndex(rows) → `Map<id, row>` over the top-level rows AND every
 * member row underneath them.
 *
 * The selection is a flat list of ids (a group id and a member id are the same
 * kind of thing to `toggleSubject`), so resolving a selection back to a row has
 * to look inside groups. This is the one place that walk lives.
 */
export function releaseRowIndex(rows) {
  const by = new Map();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    by.set(r.id, r);
    for (const m of (r.members || [])) by.set(m.id, m);
  }
  return by;
}

// ── 3 · METRIC CHIPS AND THEIR REASONS ──────────────────────────────────────

/** Does `base` measure `metricKey` at all? `null` allow-list = every platform
 *  that reports it (the read model already nulls what a platform cannot see). */
export function platformMeasures(metricKey, base) {
  const allow = MEASURED_ON[metricKey];
  if (!allow) return true;
  return allow.indexOf(String(base || '')) >= 0;
}

/** The sentence a refused panel prints. Never merged with "no capture yet" —
 *  A5's rule against collapsing two typed reasons into one applies here. */
export function unmeasuredReason(metricKey, base, platformLabel) {
  const who = platformLabel || String(base || 'this platform');
  if (metricKey === 'saves') {
    return `${who} does not record saves. TikTok is the only platform in this workspace that does, `
      + 'so a saves comparison is a TikTok-only comparison — never a cross-platform one.';
  }
  return `${who} does not record ${metricKey === 'shares' ? 'shares' : metricKey}. `
    + 'No panel is drawn for it, and no zero is inferred from the silence.';
}

/**
 * postMetricChips(cmp, selectedRows) →
 *   `[{ key, label, kind, active, disabled, reason }]`
 *
 * A metric chip DISABLES only when NOT ONE selected subject's platform measures
 * it — at that point the chip could not produce a single panel and saying so is
 * the honest control. With a mixed selection the chip stays live and the
 * non-measuring subjects' panels carry the reason individually, which is where
 * the fact belongs (it is a fact about that platform, not about the metric).
 *
 * With NOTHING selected every chip is live: the reader is choosing what to
 * compare on before choosing what to compare, and pre-disabling on an empty
 * selection would be a claim about subjects that do not exist yet.
 */
export function postMetricChips(cmp, selectedRows) {
  const c = ensureCompareState(cmp);
  const rows = Array.isArray(selectedRows) ? selectedRows : [];
  return POST_METRICS.map((m) => {
    const bases = rows.map((r) => r.basePlatform).filter(Boolean);
    const anyMeasures = !bases.length || bases.some((b) => platformMeasures(m.key, b));
    const allow = MEASURED_ON[m.key];
    return {
      key: m.key,
      label: m.label,
      kind: m.kind,
      active: c.metric.posts === m.key,
      disabled: !anyMeasures,
      // COPY (live-qa send-back, owner audit 2026-08-27): "only TikTok do" —
      // the verb was hardcoded plural regardless of how many platforms
      // `allow` names. Agrees with the subject now: one platform is "does",
      // two or more are "do".
      reason: anyMeasures ? null
        : `No platform among the selected posts records ${m.label}`
          + (allow ? ` — only ${allow.join(' and ')} ${allow.length === 1 ? 'does' : 'do'}.` : '.'),
    };
  });
}

/**
 * normalizationChips(mode, cmp, subjects) → the chips for the mode in view.
 * `perFollower` is simply ABSENT for releases (§2.6b), not disabled.
 */
export function normalizationChips(mode, cmp, subjects) {
  const c = ensureCompareState(cmp);
  const list = mode === 'releases' ? ['absolute', 'indexed'] : NORMALIZATIONS;
  const rows = Array.isArray(subjects) ? subjects : [];
  return list.map((key) => {
    let disabled = false;
    let reason = null;
    if (key === 'perFollower' && rows.length) {
      const any = rows.some((s) => s.followers != null);
      if (!any) {
        disabled = true;
        reason = 'No follower count has been captured for the accounts these posts belong to, '
          + 'so there is no real denominator to divide by.';
      }
    }
    return { key, label: NORM_LABEL[key], active: c.norm === key, disabled, reason };
  });
}

// ── 4 · PANELS — one per subject, one axis each (I-4) ────────────────────────

function _dayIndex(anchorIso, captureIso) {
  if (!anchorIso || !captureIso) return null;
  const a = Date.parse(String(anchorIso).slice(0, 10) + 'T00:00:00Z');
  const b = Date.parse(String(captureIso).slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Apply the normalization to one subject's `[{ x, v }]` points.
 * Returns `{ points, refused, reason, unit }`.
 *
 * indexed-100 divides by the FIRST measured value inside day 0..DAY0_BAND. A
 * subject with no capture in that band is REFUSED — indexing to a day-40 value
 * and calling it 100 would state that the subject's launch is the moment
 * collection happened to begin, which is a claim about the world, not about the
 * data.
 */
function _normalize(points, norm, subject) {
  const pts = Array.isArray(points) ? points : [];
  if (!pts.length) return { points: [], refused: false, reason: null, unit: '' };
  if (norm === 'indexed') {
    // AB2-12: the anchor is the EARLIEST eligible capture BY DAY, not the
    // first one that happens to sit earliest in the array. `find` made the
    // index depend on the caller's sort order, so the same subject could
    // index to two different 100s. Both the anchor and the "earliest capture
    // here is day N" line below are computed by minimum x over the points.
    let base = null;
    let earliestX = null;
    for (const p of pts) {
      if (p.x == null || !Number.isFinite(Number(p.x))) continue;
      if (earliestX === null || p.x < earliestX) earliestX = p.x;
      if (p.x < 0 || p.x > DAY0_BAND) continue;
      if (finiteNum(p.v) === null || !(p.v > 0)) continue;
      if (!base || p.x < base.x) base = p;
    }
    if (!base) {
      return {
        points: [],
        refused: true,
        unit: '',
        reason: 'No capture exists inside the first ' + DAY0_BAND + ' days of this subject, so there is '
          + 'no real day-0 reading to index against. The earliest capture here is day '
          + (earliestX == null ? '—' : String(earliestX))
          + ' — indexing to it would call a value from the middle of the story the beginning of it.',
      };
    }
    return {
      // S9 live-QA M2 defect 5 — INDEX POINTS ARE WHOLE NUMBERS.
      // The raw ratio printed straight through the register and the axis
      // ("540.889" in the hero, "207.277" on a tick) — three fabricated digits
      // of precision the underlying capture does not carry. An index is stated
      // in points against a base of 100, so it is rounded here, once, at the
      // point the value becomes an index. Every downstream reader (hero
      // figure, axis ticks, tooltips, chart table) then prints the same whole
      // number rather than each formatting it differently.
      points: pts.map((p) => ({
        x: p.x,
        v: finiteNum(p.v) === null ? null : Math.round((p.v / base.v) * 100),
      })),
      refused: false, reason: null, unit: 'indexed to 100',
    };
  }
  if (norm === 'perFollower') {
    const f = subject && finiteNum(subject.followers);
    if (f === null || f <= 0) {
      return {
        points: [],
        refused: true,
        unit: '',
        reason: 'No follower count has been captured for this account, so there is no denominator. '
          + 'A per-follower figure is only ever divided by a number that was measured.',
      };
    }
    return {
      points: pts.map((p) => ({ x: p.x, v: finiteNum(p.v) === null ? null : (p.v / f) * 1000 })),
      refused: false, reason: null, unit: 'per 1,000 followers',
    };
  }
  return { points: pts, refused: false, reason: null, unit: '' };
}

/**
 * The delta a panel states in its own header (10.6c.2): first measured value
 * to last, over the days between them. It is a SUBTRACTION of two points that
 * are both on the panel, never an extrapolation, and the percent is omitted
 * when the base is 0 — a rise from nothing has no percentage, and printing one
 * would be a division by zero dressed as a finding.
 */
function _delta(points, { platformKey = null, name = null } = {}) {
  const pts = (Array.isArray(points) ? points : [])
    .filter((p) => p && finiteNum(p.v) !== null && Number.isFinite(Number(p.x)))
    .slice()
    .sort((a, b) => a.x - b.x);
  if (pts.length < 2) return null;
  const from = pts[0];
  const to = pts[pts.length - 1];
  const abs = to.v - from.v;
  return {
    platformKey,
    name,
    fromX: from.x,
    toX: to.x,
    from: from.v,
    to: to.v,
    abs,
    pct: from.v > 0 ? (abs / from.v) * 100 : null,
  };
}

/** The aligned-capture facts every panel carries, whatever its kind — the
 *  density switch and the per-subject comparability line both read them. */
function _span(points) {
  const xs = (Array.isArray(points) ? points : [])
    .map((p) => Number(p.x))
    .filter((x) => Number.isFinite(x));
  if (!xs.length) return { alignedPoints: 0, alignedSpan: null };
  return { alignedPoints: xs.length, alignedSpan: [Math.min(...xs), Math.max(...xs)] };
}

function _bounds(points) {
  const vals = points.map((p) => finiteNum(p.v)).filter((v) => v !== null);
  if (!vals.length) return { yMin: 0, yMax: 1 };
  const max = Math.max(...vals);
  const min = Math.min(...vals);
  // Own axis per panel (I-4). A flat series still gets a readable band rather
  // than a zero-height plot.
  if (max === min) return { yMin: 0, yMax: max > 0 ? max * 1.2 : 1 };
  return { yMin: Math.min(0, min), yMax: max * 1.05 };
}

/**
 * postPanels(payload, cmp, selectedRows) → `[panel]` where a panel is
 * ```
 * { id, kind: 'series'|'point'|'refused', title, subtitle, platformKey,
 *   basePlatform, cover, unit,
 *   points: [{ x, v }],       // x = dayOffset (day0 align) or capture index
 *   xMax, yMin, yMax,
 *   pointValue, pointCapturedAt,   // kind:'point' only
 *   reason }                        // kind:'refused' only
 * ```
 * ONE panel per subject. There is no shared-axis branch.
 */
export function postPanels(payload, cmp, selectedRows) {
  const c = ensureCompareState(cmp);
  const metric = POST_METRICS.find((m) => m.key === c.metric.posts) || POST_METRICS[0];
  const byPostId = (payload && payload.postSeries && payload.postSeries.byPostId) || {};
  const rows = Array.isArray(selectedRows) ? selectedRows : [];
  return rows.map((row) => {
    const head = {
      id: row.id,
      title: row.caption || 'Untitled post',
      subtitle: row.date || null,
      platformKey: row.platformKey,
      basePlatform: row.basePlatform,
      cover: row.cover,
      // 10.6c.2: a panel is a card ABOUT THE POST, so its header carries the
      // post's own identity — handle beside the platform mark, art on the
      // plate — not just a title and a date.
      handle: row.handle || null,
      alignedPoints: 0,
      alignedSpan: null,
      deltas: [],
    };
    if (!platformMeasures(metric.key, row.basePlatform)) {
      return { ...head, kind: 'refused', reason: unmeasuredReason(metric.key, row.basePlatform, row.platformLabel) };
    }
    if (metric.kind === 'point') {
      const v = finiteNum(row[metric.key]);
      if (v === null) {
        return {
          ...head,
          kind: 'refused',
          reason: `No ${metric.label} figure was captured for this post. The platform records `
            + `${metric.label}, so this is a gap in the record — not a ${metric.label} count of zero.`,
        };
      }
      return { ...head, kind: 'point', pointValue: v, unit: metric.label, pointCapturedAt: row.date };
    }
    const entry = byPostId[String(row.postId)];
    const series = entry && Array.isArray(entry.series) ? entry.series : null;
    if (!series) {
      return {
        ...head,
        kind: 'refused',
        reason: 'No day-aligned capture series exists for this post. It sits in a publish-window '
          + 'cohort the read model holds back (fewer than 3 posts), or it has no recorded publish '
          + 'date to align against — either way there is no shape to draw and none is invented.',
      };
    }
    const raw = series
      .filter((pt) => pt && Number.isFinite(Number(pt.dayOffset)))
      .map((pt) => ({ x: Number(pt.dayOffset), v: finiteNum(pt[metric.key]), at: pt.capturedAt || null }))
      .filter((pt) => pt.v !== null);
    // The aligned-capture facts are carried on EVERY branch from here down,
    // refusals included: "this post has two captures, both at day 0" is the
    // sentence the comparability rail prints and the density switch reads, and
    // it is true whether or not a line could be drawn from them.
    const spanned = { ...head, ..._span(raw) };
    if (raw.length < 2) {
      return {
        ...spanned,
        kind: 'refused',
        reason: `Fewer than two ${metric.label} captures exist for this post, so there is a point but `
          + 'no trajectory. A single capture is not drawn as a flat line across two guessed ends.',
      };
    }
    const norm = _normalize(raw, c.norm, row);
    if (norm.refused) return { ...spanned, kind: 'refused', reason: norm.reason };
    const b = _bounds(norm.points);
    const d = _delta(norm.points);
    return {
      ...spanned,
      kind: 'series',
      unit: norm.unit || metric.label,
      points: norm.points,
      xMax: Math.max(1, ...norm.points.map((p) => p.x)),
      yMin: b.yMin,
      yMax: b.yMax,
      deltas: d ? [d] : [],
    };
  });
}

/**
 * releasePanels(payload, cmp, selectedRows) → `[panel]`, same contract.
 *
 * A release's series is the release-detail read's own per-platform chart. The
 * ONE arithmetic this file does is the day index: `captureDate − releaseDate`,
 * per point, in whole UTC days. That is a calendar subtraction over two dates
 * the read already ships — never an aggregation, and never a cross-platform sum
 * (H-10: each platform stays its own line inside the release's own panel, which
 * is exactly how Music › Release detail already draws it).
 */
export function releasePanels(payload, cmp, selectedRows) {
  const c = ensureCompareState(cmp);
  const details = (payload && payload.releaseDetails) || {};
  const align = c.align.releases;
  const dayLimit = align === 'calendar' ? null : Number(align);
  const rows = Array.isArray(selectedRows) ? selectedRows : [];
  return rows.map((row) => {
    // 10.6c.6(b): a GROUP subject is the album's cumulative series, aligned at
    // an anchor its members did not all share, so the basis is STATED on the
    // panel rather than left for the reader to assume. A member song picked out
    // of an expanded group says which album it came from, for the same reason.
    const inherited = row.releaseDateInherited || null;
    const alignBasis = row.isGroup
      ? 'Cumulative across ' + row.memberCount + ' '
        + plural(row.memberCount, 'song', 'songs')
        + ' — member streams summed at each capture instant, never re-aggregated across them. '
        + (inherited
          ? 'Its members released on different days; day 0 is ' + dspRaw(inherited.date)
            + ', inherited from “' + (inherited.fromTitle || 'the earliest member') + '”, the earliest '
            + 'member release. The group row itself carries no release date of its own.'
          : 'Day 0 is the album\'s own recorded release date; its members released on different days, '
            + 'so each member\'s own launch sits somewhere inside this curve.')
      : (row.groupId
        ? 'Picked out of an album group and compared on its own, at its own release date.'
        : null);
    const head = {
      id: row.id,
      title: row.title,
      // Defect 9: the release date reached the panel head raw
      // ("1995-08-01T00:00:00Z"). It goes through the house date formatter,
      // which passes an unparseable value straight through rather than
      // guessing at one.
      subtitle: row.releaseDate ? dspRaw(row.releaseDate) : null,
      cover: row.artworkUrl,
      basePlatform: null,
      platformKey: null,
      handle: null,
      isGroup: row.isGroup === true,
      memberCount: row.memberCount || 0,
      releaseDateInherited: inherited,
      alignBasis,
      alignedPoints: 0,
      alignedSpan: null,
      deltas: [],
    };
    const detail = details[String(row.releaseId)];
    if (!detail || !detail.chart || !Array.isArray(detail.chart.series) || !detail.chart.series.length) {
      return {
        ...head,
        kind: 'refused',
        reason: 'No stream capture series has been read for this release yet. Nothing is drawn in '
          + 'its place — an empty panel is not a flat release.',
      };
    }
    const anchor = detail.releaseDate || row.releaseDate || null;
    const dates = Array.isArray(detail.chart.dates) ? detail.chart.dates : [];
    if (dayLimit != null && !anchor) {
      return {
        ...head,
        kind: 'refused',
        reason: 'This release has no recorded release date, so its captures cannot be aligned at day 0. '
          + 'Switch the alignment chip to the calendar window to compare it on absolute time.',
      };
    }
    // One LANE per platform inside this release's own panel. Lanes share this
    // panel's axis with each other — they are the same release measured by
    // different services, which is the presentation Music › Release detail
    // already ships (E-9). They never share an axis with ANOTHER SUBJECT.
    const lanes = [];
    const alignedXs = new Set();
    for (const s of detail.chart.series) {
      const pts = [];
      for (let i = 0; i < s.points.length; i += 1) {
        const v = finiteNum(s.points[i]);
        if (v === null) continue;
        const x = dayLimit == null ? i : _dayIndex(anchor, dates[i]);
        if (x == null) continue;
        if (dayLimit != null && (x < 0 || x > dayLimit)) continue;
        pts.push({ x, v });
        alignedXs.add(x);
      }
      if (pts.length >= 2) lanes.push({ platformKey: s.platformKey, name: s.name, hue: s.hue, points: pts });
    }
    // A release's aligned-capture count is the number of DISTINCT aligned days
    // it carries across its platforms — not the sum of its lanes' points, which
    // would count one capture instant once per service and make a two-capture
    // release look dense enough to draw.
    const alignedList = Array.from(alignedXs).map((x) => ({ x }));
    head.alignedPoints = alignedList.length;
    head.alignedSpan = alignedList.length
      ? [Math.min(...alignedXs), Math.max(...alignedXs)] : null;
    if (!lanes.length) {
      return {
        ...head,
        kind: 'refused',
        reason: dayLimit != null
          ? `No platform has two or more captures inside the first ${dayLimit} days of this release. `
            + 'Collection began after that window, so the shape of its launch was never recorded.'
          : 'No platform has two or more captures for this release, so there is no trajectory to draw.',
      };
    }
    if (c.norm === 'indexed') {
      const normed = [];
      for (const lane of lanes) {
        const n = _normalize(lane.points, 'indexed', row);
        if (n.refused) continue;
        normed.push({ ...lane, points: n.points });
      }
      if (!normed.length) {
        return {
          ...head,
          kind: 'refused',
          reason: `No capture exists inside the first ${DAY0_BAND} days of this release, so there is no `
            + 'real day-0 reading to index against. Its early window predates collection; a baseline '
            + 'is not manufactured from the first number that happens to exist.',
        };
      }
      lanes.length = 0;
      lanes.push(...normed);
    }
    const all = lanes.flatMap((l) => l.points);
    const b = _bounds(all);
    return {
      ...head,
      kind: 'series',
      unit: c.norm === 'indexed' ? 'indexed to 100' : RELEASE_METRIC_LABEL,
      lanes,
      points: all,
      xMax: Math.max(1, ...all.map((p) => p.x)),
      yMin: b.yMin,
      yMax: b.yMax,
      // ONE DELTA PER LANE (H-10). A release panel holds one line per service
      // and those are never summed, so its header states each service's own
      // day-0-to-latest change rather than a single blended figure.
      deltas: lanes
        .map((l) => _delta(l.points, { platformKey: l.platformKey, name: l.name }))
        .filter(Boolean),
    };
  });
}

// ── 4b · THE RANKED-VALUE FORM (owner ruling 10.6c.1) ───────────────────────
//
// The honest presentation for data that has values but no shape. Every row is
// one subject's ONE measured figure on ONE metric, drawn against the largest
// figure in its own group — so a group is a single shared scale, which is the
// sanctioned ranked idiom and not a blended axis: nothing is summed, nothing is
// averaged, and no two different metrics ever share a bar length.
//
// FOR RELEASES THERE IS ONE GROUP PER PLATFORM, always. Summing a release's
// Spotify and Apple streams into one bar is the cross-service total H-10
// forbids, and it would be the easiest thing in the world to do here.

/** True when NOT ONE selected subject carries enough aligned captures to draw
 *  a line (10.6c.1). Empty selection → false: there is no form to choose. */
export function rankedFormApplies(panels) {
  const list = Array.isArray(panels) ? panels : [];
  if (!list.length) return false;
  return list.every((p) => Number(p && p.alignedPoints ? p.alignedPoints : 0) < DENSITY_MIN_POINTS);
}

function _lastMeasured(points) {
  let best = null;
  for (const p of (Array.isArray(points) ? points : [])) {
    if (p == null || finiteNum(p.v) === null || !Number.isFinite(Number(p.x))) continue;
    if (best === null || p.x >= best.x) best = p;
  }
  return best;
}

function _rankedDisplay(v, decimals) {
  if (v == null) return '—';
  return decimals > 0 ? Number(v).toFixed(decimals) : formatFullNumber(Math.round(v));
}

function _finishGroup(group) {
  const rows = group.rows.slice().sort((a, b) => b.value - a.value);
  const max = rows.length ? Math.max(...rows.map((r) => r.value)) : 0;
  return {
    ...group,
    max,
    rows: rows.map((r) => ({
      ...r,
      valueDisplay: _rankedDisplay(r.value, group.decimals),
      // Geometry from the real numbers: a bar is a share of the largest
      // measured figure in its own group, and a group whose largest figure is
      // 0 draws no bar at all rather than five full-width ones.
      frac: max > 0 ? Math.max(0, Math.min(1, r.value / max)) : 0,
    })),
  };
}

/**
 * rankedGroups(payload, cmp, selectedRows) →
 *   `{ groups: [{ key, label, platformKey, unit, decimals, max, rows }],
 *      refused: [{ id, title, reason, … }], note }`
 *
 * `note` is the one sentence the form owes the reader when a chip it cannot
 * honour is selected — indexing to 100 describes the SHAPE of a trajectory, and
 * a subject with one or two captures has none, so the values are stated as
 * measured and the reason is printed instead of the chip silently doing
 * nothing.
 */
export function rankedGroups(payload, cmp, selectedRows) {
  const c = ensureCompareState(cmp);
  const rows = Array.isArray(selectedRows) ? selectedRows : [];
  const indexedNote = c.norm === 'indexed'
    ? 'Indexing to 100 states the SHAPE of a trajectory against its own day 0. These subjects '
      + 'carry too few aligned captures to have a shape, so the figures below are stated as '
      + 'measured rather than indexed against themselves.'
    : null;

  if (c.mode === 'releases') {
    const details = (payload && payload.releaseDetails) || {};
    const byPlatform = new Map();
    const refused = [];
    for (const row of rows) {
      const detail = details[String(row.releaseId)];
      const series = detail && detail.chart && Array.isArray(detail.chart.series)
        ? detail.chart.series : null;
      const dates = (detail && detail.chart && Array.isArray(detail.chart.dates)) ? detail.chart.dates : [];
      if (!series || !series.length) {
        refused.push({
          id: row.id, title: row.title, caption: null, handle: null,
          platformKey: null, cover: row.artworkUrl || null,
          reason: 'No stream capture has been read for this release yet, so it carries no figure to '
            + 'rank. Nothing is drawn in its place.',
        });
        continue;
      }
      let any = false;
      for (const s of series) {
        let last = null;
        for (let i = 0; i < s.points.length; i += 1) {
          const v = finiteNum(s.points[i]);
          if (v === null) continue;
          last = { v, at: dates[i] || null };
        }
        if (!last) continue;
        any = true;
        const key = String(s.platformKey || 'unknown');
        if (!byPlatform.has(key)) {
          byPlatform.set(key, {
            key,
            platformKey: s.platformKey || null,
            label: (s.name || key) + ' · ' + RELEASE_METRIC_LABEL,
            unit: RELEASE_METRIC_LABEL,
            decimals: 0,
            rows: [],
          });
        }
        byPlatform.get(key).rows.push({
          id: row.id + '::' + key,
          subjectId: row.id,
          title: row.title,
          caption: row.isGroup
            ? row.memberCount + ' ' + plural(row.memberCount, 'song', 'songs') + ', cumulative'
            : (row.meta || null),
          handle: null,
          platformKey: s.platformKey || null,
          cover: row.artworkUrl || null,
          value: last.v,
          capturedAt: last.at,
        });
      }
      if (!any) {
        refused.push({
          id: row.id, title: row.title, caption: null, handle: null,
          platformKey: null, cover: row.artworkUrl || null,
          reason: 'Every stream capture read for this release is empty, so there is no measured '
            + 'figure to rank — that is a gap in the record, not a stream count of zero.',
        });
      }
    }
    return {
      groups: Array.from(byPlatform.values()).map(_finishGroup),
      refused,
      note: indexedNote,
    };
  }

  const metric = POST_METRICS.find((m) => m.key === c.metric.posts) || POST_METRICS[0];
  const byPostId = (payload && payload.postSeries && payload.postSeries.byPostId) || {};
  const perFollower = c.norm === 'perFollower';
  const group = {
    key: metric.key,
    platformKey: null,
    label: metric.label,
    unit: perFollower ? metric.label + ' per 1,000 followers' : metric.label,
    decimals: perFollower ? 1 : 0,
    rows: [],
  };
  const refused = [];
  for (const row of rows) {
    const head = {
      id: row.id,
      title: row.caption || 'Untitled post',
      caption: row.caption || null,
      handle: row.handle || null,
      platformKey: row.platformKey || null,
      cover: row.cover || null,
    };
    if (!platformMeasures(metric.key, row.basePlatform)) {
      refused.push({ ...head, reason: unmeasuredReason(metric.key, row.basePlatform, row.platformLabel) });
      continue;
    }
    const entry = byPostId[String(row.postId)];
    const series = entry && Array.isArray(entry.series) ? entry.series : null;
    const pts = series
      ? series
        .filter((pt) => pt && Number.isFinite(Number(pt.dayOffset)))
        .map((pt) => ({ x: Number(pt.dayOffset), v: finiteNum(pt[metric.key]), at: pt.capturedAt || null }))
        .filter((pt) => pt.v !== null)
      : [];
    const last = _lastMeasured(pts);
    // No day-aligned series: the picker row's own latest figure is still a
    // REAL measured value and is ranked as one — but it carries no capture
    // date, and the row says so rather than borrowing the publish date.
    const fallback = last === null ? finiteNum(row[metric.key]) : null;
    const rawValue = last !== null ? last.v : fallback;
    if (rawValue === null) {
      refused.push({
        ...head,
        reason: `No ${metric.label} figure has been captured for this post. The platform records `
          + `${metric.label}, so this is a gap in the record — not a ${metric.label} count of zero.`,
      });
      continue;
    }
    if (perFollower) {
      const f = finiteNum(row.followers);
      if (f === null || f <= 0) {
        refused.push({
          ...head,
          reason: 'No follower count has been captured for this account, so there is no denominator. '
            + 'A per-follower figure is only ever divided by a number that was measured.',
        });
        continue;
      }
      group.rows.push({
        ...head, value: (rawValue / f) * 1000, capturedAt: last ? last.at : null,
      });
      continue;
    }
    group.rows.push({ ...head, value: rawValue, capturedAt: last ? last.at : null });
  }
  return {
    groups: group.rows.length ? [_finishGroup(group)] : [],
    refused,
    note: indexedNote,
  };
}

// ── 5 · HASHTAG COHORTS ─────────────────────────────────────────────────────

/**
 * hashtagPanels(page) → `[{ id, title, kind, perPlatform, postCount,
 *   withMetrics, thin, reason }]`.
 *
 * One panel per cohort, per-platform medians INSIDE it with their own N —
 * never pooled into a single cohort figure (`combinePlatforms` is deliberately
 * not offered: a median-of-medians across platforms is the blended figure I-4
 * exists to stop). A cohort the read model floored out (<5 posts scoped) never
 * reaches the menu at all; a cohort that reaches it but carries no measurable
 * post is refused with its own sentence.
 */
export const HASHTAG_MIN_POSTS = 5;
export const HASHTAG_THIN_POSTS = 8;

/**
 * tagLabel(tag) → the tag with EXACTLY ONE leading '#'.
 *
 * S9 live-QA M2 defect 7: the read model's `_extractTags` keeps the '#' it
 * matched (compare-read-model.js — "leading '#' kept"), and both the picker
 * chip and the panel title prepended another, printing "##piano". Normalizing
 * once here means neither call site has to know what the read model shipped.
 */
export function tagLabel(tag) {
  const s = String(tag == null ? '' : tag).trim();
  return '#' + s.replace(/^#+/, '');
}

export function hashtagPanels(page) {
  const cohorts = [page && page.cohortA, page && page.cohortB].filter(Boolean);
  return cohorts.map((co) => {
    const per = Array.isArray(co.perPlatform) ? co.perPlatform.filter((p) => !p.noData) : [];
    const head = {
      id: String(co.tag),
      title: tagLabel(co.tag),
      postCount: Number(co.postCount || 0),
      withMetrics: Number(co.withMetrics || 0),
      thin: !!co.thin,
    };
    if (head.postCount < HASHTAG_MIN_POSTS) {
      return {
        ...head,
        kind: 'refused',
        perPlatform: [],
        reason: `Too few posts to compare honestly: ${head.postCount} `
          + `${plural(head.postCount, 'post carries', 'posts carry')} this hashtag, below the `
          + `${HASHTAG_MIN_POSTS}-post floor the read model applies before a cohort is offered at all.`,
      };
    }
    if (!per.length) {
      return {
        ...head,
        kind: 'refused',
        perPlatform: [],
        reason: 'No post in this cohort carries a capture for the selected metric, so there is no '
          + 'median to state. That is a gap in the record, not a median of zero.',
      };
    }
    return { ...head, kind: 'cohort', perPlatform: per, reason: null };
  });
}

// ── 6 · THE ANSWER REGISTER (E-2) ───────────────────────────────────────────
//
// A comparison that has ONE defensible sentence prints it. A comparison that
// does not STATES WHAT IT SHOWS and invents no winner — the brief's own wording,
// and the reason `_noWinner()` is a `value`-less `unanswerable` rather than a
// hedged sentence with a name in it.

function _noWinner(sentence, why) { return unanswerable(sentence, why); }

/** The last day index present in EVERY series panel — the only x at which two
 *  subjects can be compared without extrapolating one of them. */
function _commonHorizon(panels) {
  const series = panels.filter((p) => p.kind === 'series');
  if (series.length < 2) return null;
  const maxes = series.map((p) => Math.max(...p.points.map((q) => q.x)));
  const h = Math.min(...maxes);
  return Number.isFinite(h) ? h : null;
}

function _valueAt(panel, x) {
  let best = null;
  for (const p of panel.points) {
    if (p.x <= x && (best === null || p.x > best.x)) best = p;
  }
  return best;
}

export function compareAnswer(payload, cmp, ctxRows) {
  const c = ensureCompareState(cmp);
  const rows = Array.isArray(ctxRows) ? ctxRows : [];
  if (payload && payload.unread) {
    return unanswerable('This comparison could not be read.',
      'The reads behind it did not land. Nothing below is a reading — an unreadable comparison and '
      + 'an empty one are different facts and this screen will not print one as the other.');
  }
  if (c.mode === 'hashtags') return hashtagAnswer(payload, c);
  const cap = subjectCap(c.mode);
  if (rows.length === 0) {
    return _noWinner(
      `Pick up to ${cap} ${c.mode === 'posts' ? 'posts' : 'releases'} to compare.`,
      'Nothing is selected yet, so there is nothing to answer. The picker re-uses the persona, '
      + 'platform and window already set above — it does not ask them again.');
  }
  if (rows.length === 1) {
    return _noWinner('One subject selected — a comparison needs two.',
      'A single panel is a reading, not a comparison. Add another subject and the sentence above '
      + 'will name which one leads, and at which day.');
  }
  const panels = c.mode === 'posts'
    ? postPanels(payload, c, rows)
    : releasePanels(payload, c, rows);
  // 10.6c.1 — the canvas below is the RANKED form, so the sentence above it is
  // read the same way. Naming "only 0 of 3 posts have a drawable trajectory"
  // over a canvas that is ranking three real figures would describe a screen
  // that is not on screen.
  if (rankedFormApplies(panels)) return rankedAnswer(rankedGroups(payload, c, rows), c);
  return c.mode === 'posts' ? postAnswer(panels, c) : releaseAnswer(panels, c);
}

/**
 * The sentence over a RANKED canvas. A leader is named only where one subject
 * is largest on EVERY scale in view — for releases that means every service the
 * captures cover, because a release that leads on Spotify and trails on Apple
 * has no single winner and inventing one would be the cross-service blend H-10
 * forbids.
 */
export function rankedAnswer(ranked, cmp) {
  const c = ensureCompareState(cmp);
  const groups = (ranked && Array.isArray(ranked.groups)) ? ranked.groups : [];
  const refusedCount = (ranked && Array.isArray(ranked.refused)) ? ranked.refused.length : 0;
  const measured = groups.reduce((n, g) => n + g.rows.length, 0);
  const usable = groups.filter((g) => g.rows.length >= 2);
  const noun = c.mode === 'releases' ? 'release' : 'post';
  if (!usable.length) {
    return _noWinner(
      measured === 1
        ? `Only one ${noun} carries a measured figure — a comparison needs two.`
        : `No two ${plural(2, noun, noun + 's')} carry a measured figure on the same scale.`,
      refusedCount
        ? 'The rows below say, one by one, why the others carry none. A platform that does not '
          + 'record a metric and a figure that was never captured are different facts and are '
          + 'printed as different sentences.'
        : 'These subjects carry too few aligned captures to draw trajectories, and too few measured '
          + 'figures to rank.');
  }
  if (usable.length > 1) {
    const tops = usable.map((g) => g.rows[0]);
    const ids = new Set(tops.map((r) => r.subjectId || r.id));
    if (ids.size > 1) {
      return _noWinner(
        `No ${noun} leads on every service these captures cover.`,
        `The lead changes hands across ${usable.length} ${plural(usable.length, 'service', 'services')}. `
        + 'Each service is ranked on its own scale below; pooling them into one figure would be the '
        + 'cross-service total this app does not compute.');
    }
  }
  const lead = usable[0];
  const top = lead.rows[0];
  return value({
    sentence: `“${_short(top.title)}” leads on ${lead.label}`,
    val: top.value,
    unit: `${lead.unit} · latest measured figure across `
      + `${lead.rows.length} ${plural(lead.rows.length, noun, noun + 's')}`
      + (usable.length > 1 ? `, and on every one of the ${usable.length} services covered` : ''),
    asOf: top.capturedAt || null,
    prov: 'These subjects carry fewer than ' + DENSITY_MIN_POINTS + ' aligned captures each, so there '
      + 'is no trajectory to compare and none is drawn. Each figure below is the latest measured '
      + 'value with its own capture date, ranked against the largest figure on the same scale — '
      + 'never summed, never averaged, and never pooled across services.',
  });
}

export function postAnswer(panels, cmp) {
  const c = ensureCompareState(cmp);
  const metric = POST_METRICS.find((m) => m.key === c.metric.posts) || POST_METRICS[0];
  const refused = panels.filter((p) => p.kind === 'refused');
  const points = panels.filter((p) => p.kind === 'point');
  const series = panels.filter((p) => p.kind === 'series');

  if (metric.kind === 'point') {
    const measured = points.filter((p) => finiteNum(p.pointValue) !== null);
    if (measured.length < 2) {
      return _noWinner(
        `Only ${measured.length} of ${panels.length} ${plural(panels.length, 'post', 'posts')} `
        + `${plural(measured.length, 'carries', 'carry')} a measured ${metric.label} figure.`,
        `A ${metric.label} comparison needs two measured figures. The panels below say, one by one, `
        + `why the others have none — a platform that does not record ${metric.label} and a post `
        + 'whose count was never captured are different reasons and are printed as different reasons.');
    }
    const best = measured.reduce((a, b) => (b.pointValue > a.pointValue ? b : a), measured[0]);
    return value({
      sentence: `“${_short(best.title)}” leads on ${metric.label}`,
      val: best.pointValue,
      unit: `${metric.label} · latest measured figure across `
        + `${measured.length} ${plural(measured.length, 'post', 'posts')}`,
      asOf: best.pointCapturedAt || null,
      prov: `Each figure is the latest ${metric.label} capture recorded for that post. `
        + `${metric.key === 'saves' ? 'Saves are recorded by TikTok only, so this is a TikTok-only comparison. ' : ''}`
        + 'No missing count is read as zero, and no panel is drawn for a platform that does not '
        + `record ${metric.label}.`,
    });
  }

  if (series.length < 2) {
    return _noWinner(
      `Only ${series.length} of ${panels.length} ${plural(panels.length, 'post', 'posts')} `
      + `${plural(series.length, 'has', 'have')} a drawable ${metric.label} trajectory.`,
      refused.length
        ? 'Each panel below states its own reason. Nothing is drawn to stand in for a series that '
          + 'does not exist.'
        : 'A comparison needs two curves to compare.');
  }
  const horizon = _commonHorizon(series);
  if (horizon == null) {
    return _noWinner('These posts share no common day to compare at.',
      'Their capture windows do not overlap, so any winner would be read at a different age for '
      + 'each post. The panels below show each real trajectory on its own axis.');
  }
  const at = series
    .map((p) => ({ p, hit: _valueAt(p, horizon) }))
    .filter((e) => e.hit && finiteNum(e.hit.v) !== null);
  if (at.length < 2) {
    return _noWinner('No two posts carry a capture at the same day yet.',
      'Each panel below is real; there is simply no shared moment at which to name a leader.');
  }
  const best = at.reduce((a, b) => (b.hit.v > a.hit.v ? b : a), at[0]);
  const unitWord = best.p.unit || metric.label;
  return value({
    sentence: `“${_short(best.p.title)}” leads on ${metric.label} at day ${horizon}`,
    val: best.hit.v,
    unit: `${unitWord} · at day ${horizon}, the latest day every compared post has a capture for`,
    asOf: null,
    prov: `Each post is aligned at its own publish day by the cohort-trajectories read; the leader `
      + `is read at day ${horizon}, the last day EVERY compared post carries a capture — never at a `
      + 'day one post reached and another did not. Each panel keeps its own axis; no two subjects '
      + 'are ever drawn on one.',
  });
}

export function releaseAnswer(panels, cmp) {
  const c = ensureCompareState(cmp);
  const series = panels.filter((p) => p.kind === 'series');
  if (series.length < 2) {
    return _noWinner(
      `Only ${series.length} of ${panels.length} ${plural(panels.length, 'release', 'releases')} `
      + `${plural(series.length, 'has', 'have')} a drawable series under this alignment.`,
      'Each panel below states its own reason — most often that collection began after the window '
      + 'being asked about, which is a fact about the record, not about the release.');
  }
  const horizon = _commonHorizon(series);
  if (horizon == null) {
    return _noWinner('These releases share no common day to compare at.',
      'Their capture windows do not overlap under this alignment.');
  }
  const at = series
    .map((p) => ({ p, hit: _valueAt(p, horizon) }))
    .filter((e) => e.hit && finiteNum(e.hit.v) !== null);
  if (at.length < 2) {
    return _noWinner('No two releases carry a capture at the same day under this alignment.',
      'Each panel below is real; there is no shared day at which to name a leader.');
  }
  const best = at.reduce((a, b) => (b.hit.v > a.hit.v ? b : a), at[0]);
  const indexed = c.norm === 'indexed';
  return value({
    sentence: indexed
      ? `“${_short(best.p.title)}” climbed highest by day ${horizon}, indexed to its own day 0`
      : `“${_short(best.p.title)}” leads on streams at day ${horizon}`,
    val: best.hit.v,
    unit: indexed
      ? `indexed to 100 · at day ${horizon}`
      : `streams · at day ${horizon}, the latest day every compared release has a capture`,
    asOf: null,
    prov: 'Each release is aligned at its own release date and keeps its own axis; per-platform '
      + 'lines stay separate inside a release panel and are never summed across services. '
      + (indexed
        ? `Indexing uses each release's own first capture inside day 0–${DAY0_BAND}; a release with `
          + 'no such capture is refused rather than given a manufactured baseline.'
        : 'Streams are artist-level: no persona scope is applied to this comparison.'),
  });
}

export function hashtagAnswer(payload, _cmp) {
  const page = payload && payload.hashtags && payload.hashtags.page;
  if (!page) {
    return _noWinner('Pick two hashtag cohorts to compare.',
      'The cohort menu lists every hashtag carried by at least ' + HASHTAG_MIN_POSTS
      + ' posts in the current scope — the floor the read model applies before a cohort can be '
      + 'compared at all.');
  }
  const panels = hashtagPanels(page);
  const usable = panels.filter((p) => p.kind === 'cohort');
  if (usable.length < 2) {
    return _noWinner(
      usable.length === 1
        ? 'Only one cohort has a comparable median.'
        : 'Neither cohort has a comparable median.',
      'Each panel below states its own reason. A cohort below the floor, or with no capture for the '
      + 'selected metric, is named as such rather than shown as a low score.');
  }
  if (page.disjoint) {
    return _noWinner('These cohorts share no platform.',
      'One ran where the other did not, so there is no platform on which their medians are '
      + 'measuring the same thing. Both panels are shown; no cross-platform winner is stated.');
  }
  const [a, b] = usable;
  const bBy = new Map(b.perPlatform.map((p) => [p.key, p]));
  const shared = a.perPlatform.filter((p) => bBy.has(p.key) && p.median != null && bBy.get(p.key).median != null);
  if (!shared.length) {
    return _noWinner('No platform carries a median for both cohorts.',
      'The per-platform figures below are real; there is no platform on which the two can be '
      + 'compared side by side.');
  }
  const aWins = shared.filter((p) => p.median > bBy.get(p.key).median).length;
  const bWins = shared.filter((p) => bBy.get(p.key).median > p.median).length;
  if (aWins !== shared.length && bWins !== shared.length) {
    return _noWinner('Neither cohort leads on every platform they share.',
      `Across ${shared.length} shared ${plural(shared.length, 'platform', 'platforms')} the lead `
      + 'changes hands. The per-platform medians below say who leads where; pooling them into one '
      + 'number would be the cross-platform average this app does not compute.');
  }
  const winner = aWins === shared.length ? a : b;
  const gap = shared[0];
  return value({
    sentence: `${winner.title} leads on every platform these cohorts share`,
    val: winner === a ? gap.median : bBy.get(gap.key).median,
    unit: `${page.metricLabel || 'median'} · median on ${gap.label || gap.key}, `
      + `${shared.length} shared ${plural(shared.length, 'platform', 'platforms')}`,
    asOf: page.generatedAt || null,
    prov: 'Cohort medians are computed per platform and never pooled across them. Cohort size and '
      + 'the number of posts carrying a capture are printed on each panel; the overlap between the '
      + 'two cohorts is stated in the comparability block.',
  });
}

function _short(s) {
  const t = String(s == null ? '' : s).trim();
  return t.length > 48 ? t.slice(0, 48) + '…' : (t || 'Untitled');
}

// ── 7 · COMPARABILITY (the resurrected accuracy ledger) ─────────────────────

/**
 * comparabilityFacts(payload, cmp, panels) →
 *   `{ ledger: [{ k, v }] | null, subjects: [{ label, coverage }], notes: [] }`
 *
 * TWO halves, and they answer different questions:
 *   · the LEDGER half is the compare read's own partition receipt — how the
 *     whole social-post universe was accounted for. It is the evidence that
 *     nothing was silently dropped from the pool these subjects came out of.
 *     It is read for posts and hashtags ONLY; a receipt about social posts
 *     says nothing about two releases, so releases print no ledger rather than
 *     an irrelevant one.
 *   · the PER-SUBJECT half is capture coverage for the subjects actually on
 *     screen — how many captures back each panel, and over what span. This is
 *     the half §2.6 asks for by name ("per-subject capture coverage … right
 *     where comparison happens").
 */
export function comparabilityFacts(payload, cmp, panels) {
  const c = ensureCompareState(cmp);
  const out = { ledger: null, subjects: [], notes: [] };
  const led = payload && payload.ledger && payload.ledger.ledger;
  if (led && c.mode !== 'releases') {
    out.ledger = [
      { k: 'Social posts captured', v: led.totalSocial },
      { k: 'Grouped into cross-post events', v: led.crossPostEvents },
      { k: 'Posts inside those events', v: led.postsInEvents },
      { k: 'High-confidence groups', v: led.highConf },
      { k: 'Needing review', v: led.reviewCount },
      { k: 'No cross-platform match', v: led.noCrossMatch },
      { k: 'Carrying no metric capture', v: led.noMetricsCount },
    ];
  }
  for (const p of (Array.isArray(panels) ? panels : [])) {
    if (p.kind === 'series') {
      const xs = (p.lanes ? p.lanes.flatMap((l) => l.points) : p.points).map((q) => q.x);
      out.subjects.push({
        label: p.title,
        coverage: `${xs.length} ${plural(xs.length, 'capture', 'captures')}, day `
          + `${Math.min(...xs)}–${Math.max(...xs)}`,
      });
    } else if (p.kind === 'point') {
      out.subjects.push({ label: p.title, coverage: 'one measured figure, no series in this read' });
    } else if (p.kind === 'cohort') {
      out.subjects.push({
        label: p.title,
        coverage: `${p.postCount} ${plural(p.postCount, 'post', 'posts')}, `
          + `${p.withMetrics} with a capture`,
      });
    } else if (Number(p.alignedPoints || 0) > 0 && p.alignedSpan) {
      // 10.6c.5 — THE PER-SUBJECT LINE STAYS, AND IT STAYS SPECIFIC. "2
      // captures, day 0–0" is the decision-useful half of the receipt: it is
      // WHY the canvas is ranking values instead of drawing lines, and a
      // subject whose panel could not draw still has a real capture record to
      // state. "Not comparable" alone threw that fact away.
      out.subjects.push({
        label: p.title,
        coverage: `${p.alignedPoints} ${plural(p.alignedPoints, 'capture', 'captures')}, day `
          + `${p.alignedSpan[0]}–${p.alignedSpan[1]}`,
      });
    } else {
      out.subjects.push({ label: p.title, coverage: 'not comparable — see the panel' });
    }
    if (p.alignBasis) out.notes.push(p.title + ' — ' + p.alignBasis);
  }
  if (c.mode === 'hashtags') {
    const page = payload && payload.hashtags && payload.hashtags.page;
    if (page && page.overlapCount != null) {
      // S9 live-QA M2 defect 8 — ZERO OVERLAP IS THE OPPOSITE CONCLUSION.
      // The one sentence appended "…so the two cohorts are not disjoint" to
      // whatever count it was given, which at 0 read "0 posts carry both
      // hashtags, so the two cohorts are not disjoint" — a measured zero
      // stated as its own negation. A measured 0 means the cohorts ARE
      // disjoint, and that is a fact worth printing, so the copy branches on
      // the count rather than assuming one.
      out.notes.push(page.overlapCount === 0
        ? 'No post carries both hashtags, so the two cohorts are disjoint — no post is counted '
          + 'in both medians.'
        : `${page.overlapCount} ${plural(page.overlapCount, 'post carries', 'posts carry')} `
          + 'both hashtags, so the two cohorts are not disjoint — a post can raise both medians.');
    }
    if (page && page.overlapCount == null) {
      out.notes.push('The overlap between these cohorts was not reported by the read, so it is '
        + 'stated as unknown rather than as zero.');
    }
  }
  if (c.mode === 'releases') {
    out.notes.push('Streams are artist-level. No persona scope is applied to a release comparison, '
      + 'whatever persona is selected above.');
  }
  return out;
}
