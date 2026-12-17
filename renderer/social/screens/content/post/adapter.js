// screens/content/post/adapter.js — composes the conditional Post pill's
// view-model.
//
// S6-C5 (THE SWAP, docs/v5-redesign/S6-CONTENT-DECISIONS.md): relocated
// verbatim from the former screens/post-detail/adapter.js (git mv, history
// preserved) — the standalone Post-detail route is retired; this is now
// reachable ONLY as Content's conditional Post pill (screens/content/
// index.js). Zero logic changes beyond the relative-import depth and this
// header.
//
// Per-screen adapter for the 3.5 rewire (decision D3: post detail is a NEW
// full-screen page at #/posts/:id replacing the slide-in drawer). It calls the
// NEW per-post read model via
// window.api.v2.postDetail.load(accountId, postId, { commentSort? })
// and shapes the result into the mockup's `postDetail` shape (see
// docs/redesign-reference/3.5-wireframe/data/mock.js → the `postDetail` export).
//
// The read model returns:
//   { post: { id, platform, basePlatform, externalPostId, caption, postType,
//             publishedAt, url,
//             latest: { likes, comments, views, shares, saves, engagementRate, capturedAt } },
//     chart: { xLabels:[captured_at…], series:[{ key:'views'|'likes', points:[…] }], hasData },
//     comments: [{ author, text, likedCount, publishedAt }] }
//   comments already arrive pre-sorted by opts.commentSort (CMT-02: sorted IN
//   SQL, before the read model's 200-row cap) — this adapter only shapes them.
//
// Honest-data posture (mirrors dashboard/release-detail): the chart only draws
// with chart.hasData (≥ 2 captures); a single capture yields an honest "needs a
// second capture" empty state rather than a faked flat line. Metric tiles render
// "—" for any metric the read model didn't capture (null), never a fabricated 0.
import { getPlatformMeta, formatFullNumber, formatCompactNumber, formatPostNumber, formatDateLabel, formatRelativeTime, shortDateLabel, axisDateLabels } from '../../../lib.js';
import { niceAxis } from '../../../components/charts.js';

// Short-form video (reel/clip/short/shorts) all read as "Reel" so the detail
// header pill agrees with the Posts "Reels" chip, which buckets all short-form
// content (IG Reels, TikTok, YouTube Shorts). 'video' stays long-form only.
const POST_TYPE_LABELS = {
  reel: 'Reel',
  clip: 'Reel',
  clips: 'Reel',
  short: 'Reel',
  shorts: 'Reel',
  video: 'Video',
  post: 'Post',
  image: 'Photo',
  photo: 'Photo',
  story: 'Story',
};

// P6-D: Spotify/YouTube Music streaming-catalog rows (old Apify-era catalog
// tracks; post_type NULL, streams stored as 'views') are excluded from every
// LIST read model (post-history, calendar/timeline lanes — see
// STREAMING_CATALOG_BASE_PLATFORMS in electron/v2/read-models/*). The
// per-post detail read model (post-detail-read-model.js) does NOT apply that
// exclusion, so a catalog row is still reachable here via a direct-by-id load
// (a deep link/promo pill/legacy URL). Render-layer only, mirrors the
// library/adapter.js twin: label these honestly as "Track", not the generic
// "Post" fallback a streaming platform would otherwise fall into.
const CATALOG_BASE_PLATFORMS = new Set(['spotify', 'youtubemusic']);

// Title-case a raw post_type token for the header pill ("reel" → "Reel"). When
// the read model has no post_type, use a base-aware fallback that mirrors the
// Posts row badge: TikTok is all short-form → "Reel"; YouTube defaults to
// long-form "Video"; a streaming-catalog base → "Track"; everything else →
// generic "Post".
function postTypeLabel(postType, basePlatform) {
  const base = String(basePlatform || '').toLowerCase();
  if (!postType) {
    if (base === 'tiktok') return 'Reel';
    if (base === 'youtube') return 'Video';
    if (CATALOG_BASE_PLATFORMS.has(base)) return 'Track';
    return 'Post';
  }
  const key = String(postType).trim().toLowerCase();
  if (POST_TYPE_LABELS[key]) return POST_TYPE_LABELS[key];
  return String(postType).trim().replace(/\b\w/g, (m) => m.toUpperCase());
}

// Engagement-rate value. The read model (post-detail-read-model.js) always
// derives engagement_rate as a PERCENTAGE (likes+comments)*100/views — the same
// scale the posts-list adapter's engagementLabel() renders directly. PDET-02:
// this used to guard `v <= 1 ? v * 100 : v`, which silently multiplied genuine
// sub-1% rates (e.g. 0.3%) by 100 into a fabricated 30%. The read model never
// emits a 0–1 fraction, so no guard is needed — render the percentage as-is.
// Returns null when uncaptured/non-finite so §2 can drop the tile.
function engagementValue(rate) {
  if (rate == null || !Number.isFinite(Number(rate))) return null;
  const pct = Number(rate);
  return `${pct.toFixed(1)}%`;
}

// §2 (DESIGN-V2) hide-unavailable — the metric tray shows ONLY the metrics that
// were actually captured. A `null` metric (not exposed by the platform, e.g.
// Facebook has no per-post view/share count) DROPS its tile entirely rather than
// showing a bare "—". A real `0` is a value and KEEPS its tile (0 views is honest
// data, not a gap). Engagement is included only when computable. Order follows
// the mockup (Views, Likes, Comments, Shares, Saves, Engagement). The result can
// be a short list (Facebook → Likes/Comments only) — the view renders whatever
// tiles survive.
//
// G1 (PHASE5-FIXLIST.md v2 LANE G): each tile now also carries a stable `key`
// (lowercase, e.g. 'views'/'likes'/'engagement') — the view uses this as the
// Lens seriesName/data-cl for that tile's own Lens-open target. It is NOT a
// provenance classification itself (post_metric_points has no per-metric
// source column — see post-extras.js's header comment #1 for the schema
// finding); it is only a stable per-tile identity so the Lens's step/anchor
// mechanics have something to key on, exactly like catalog-cards.js's
// `_provGlyphTarget` keys its one-datum Lens target off `release:${r.id}`.
// THE HERO FIGURE MUST FIT ITS OWN TILE (QA fix, PX-edge-2).
//
// `.mt-value` is a 21px mono tabular numeral inside a `.metric-row` tile. Six
// tiles share one row, nothing clips or wraps them, and the number is the ONE
// thing this dossier exists to state — so an over-long comma form was painted
// straight through the card border and cut mid-digit ("9,999,999,9" with the
// partial glyph bleeding past the rounded rect). Unreadable, and reachable well
// below hostile data: a 100M-view YouTube post is already 11 characters.
//
// Same posture as the library table's `fitNumber` (library/view.js): state the
// widest form that FITS, hand the exact figure to `title`. Digits are never
// invented and never truncated — the full value is one hover away. The budget
// is in characters, sized to the narrowest tile the responsive grid produces
// (20-post-detail.css: `minmax(148px, 1fr)` → ~116px of usable inner width at
// ~12.6px per mono digit).
const MT_BUDGET = 9;
function fitMetric(raw) {
  const full = formatFullNumber(raw);
  if (String(full).length <= MT_BUDGET) return { value: full, exact: null };
  return { value: formatCompactNumber(Number(raw)), exact: full };
}
// Test hook — the fit rule is a pixel contract with 20-post-detail.css's
// `minmax(148px, 1fr)`, so it is pinned directly rather than inferred from a
// rendered VM. Not used by the app.
export { fitMetric as _fitMetricForTest };
// 1.9 D Content Task 15: the chart shaping, for the gap test (r19-d-content-post-gap).
export { buildChart as _buildChartForTest };

function buildMetrics(latest) {
  const l = latest || {};
  const out = [];
  const push = (key, label, raw) => {
    if (raw == null) return; // uncaptured → drop the tile (never a fabricated "—")
    const fitted = fitMetric(raw);
    out.push({ key, label, value: fitted.value, exact: fitted.exact });
  };
  push('views', 'Views', l.views);
  push('likes', 'Likes', l.likes);
  push('comments', 'Comments', l.comments);
  push('shares', 'Shares', l.shares);
  push('saves', 'Saves', l.saves);
  // THE TILES MUST ADD UP (QA fix, PX-indie-2).
  //
  // `engagement_rate` is a STORED column on post_metric_points, written by
  // whatever captured the row; the post LIST computes its own rate from
  // likes/comments/views. When the two disagree the same post reads 4.4% in
  // the library table and 0.1% one click deeper — and nothing on either screen
  // explains which is which. That is worse than either number alone.
  //
  // This tray is the one place all three inputs are already on screen beside
  // the rate, so it derives from THEM: whatever else is true, a reader can add
  // up what the card shows. Identical arithmetic to the list's, so the two
  // surfaces can no longer diverge. The stored value is still the fallback for
  // the case the derivation cannot cover (a platform that withholds views —
  // HARD-008 — where the capture may still have supplied a rate from its own
  // denominator).
  const derived = (l.views != null && Number(l.views) > 0 && l.likes != null)
    ? Math.round(((Number(l.likes) + (Number(l.comments) || 0)) * 100 / Number(l.views)) * 100) / 100
    : null;
  const eng = engagementValue(derived != null ? derived : l.engagementRate);
  if (eng != null) out.push({ key: 'engagement', label: 'Engagement', value: eng, exact: null });
  return out;
}

// ── THE TRACE geometry (GROUND-TRUTH-DIGEST §2.12) ──────────────────────────
//
// FIX-WAVE (c): this chart used to hand the view TWO independent y-domains
// (viewsMax/likesMax) for ONE plot — a literal dual-axis chart, which the
// digest bans outright ("Banned: … every dual-axis chart", no carve-out). The
// axes survive, but they now belong to TWO STACKED LANES that share one
// x-geometry (the digest-sanctioned alternative; see renderPerformance in
// ./view.js) — `likesMax`/`likesTicks` are the Likes LANE's own left axis, and
// nothing here may ever be passed to lineChart()'s `right:` option again.
//
// Three more Trace obligations are satisfied by deriving everything below from
// the REAL captured_at stamps the read model already returns:
//   • xFracs — the digest bans "equal-width points for unequal elapsed time";
//     a post captured on day 0, day 1 and day 12 must not read as three evenly
//     spaced captures. One frac per real stamp fixes the plot AND lets the
//     Capture Cadence Rail sit on exactly the same x as the points it explains.
//   • captures — the rail's own hard rule is that ticks are NEVER synthesized
//     from series length or dot density. Every tick here is one real
//     captured_at; when the stamps don't parse we fall back to index positions
//     (the same honesty level the plot itself has) rather than inventing times.
//   • movement — the 4-part statement's parts (exact value, signed absolute
//     change, signed %, interval) must all come from REAL endpoints. A window
//     with no parseable duration yields an interval without an elapsed count,
//     never a fabricated one; chart-trace.js refuses the whole clause rather
//     than printing half a statement.

// Parse every captured_at to ms, preserving position. A null entry means that
// stamp is unusable — one null disqualifies the whole time axis (a partially
// real x-geometry is worse than an honestly uniform one).
function _captureStamps(rawX) {
  return rawX.map((v) => {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  });
}

// Capture labels for the axis-adjacent surfaces (rail tooltips, Lens Date row,
// movement interval endpoints). Day granularity matches the x-axis labels; a
// window shorter than two days gets the UTC time appended so two captures on
// the same day are distinguishable instead of both reading "May 8".
const SHORT_WINDOW_MS = 48 * 60 * 60 * 1000;
function _captureLabel(raw, withTime) {
  // 2026-09-25 optimize-16 w0bi: the appended time is UTC, so the day beside
  // it is the UTC day too (one clock per label); a day-only label stays on the
  // Central day like every other day label.
  const day = withTime ? shortDateLabel(raw, false, { tz: 'UTC' }) : shortDateLabel(raw);
  if (!withTime) return day;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return day;
  const time = new Date(t).toLocaleTimeString('en-US', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
  });
  return `${day}, ${time}`;
}

// The 4-part Movement statement's raw facts for ONE metric lane. Returns null
// when there are not two real endpoints to compare — the view then renders the
// lane without a movement line rather than a half-statement.
function _movementFacts(points, labels, stamps, unit) {
  if (!Array.isArray(points) || points.length < 2) return null;
  // The first and last REAL readings (Task 15: a null is a gap, never a 0).
  const real = (i) => points[i] != null && Number.isFinite(Number(points[i]));
  let firstIdx = 0;
  while (firstIdx < points.length && !real(firstIdx)) firstIdx += 1;
  let lastIdx = points.length - 1;
  while (lastIdx > firstIdx && !real(lastIdx)) lastIdx -= 1;
  if (firstIdx >= lastIdx) return null;
  const first = Number(points[firstIdx]);
  const last = Number(points[lastIdx]);
  const fromLabel = labels[firstIdx] || '';
  const toLabel = labels[lastIdx] || '';
  if (!fromLabel || !toLabel) return null;
  const spanMs = (stamps && stamps[firstIdx] != null && stamps[lastIdx] != null)
    ? stamps[lastIdx] - stamps[firstIdx]
    : null;
  const elapsedDays = spanMs != null && spanMs > 0 ? spanMs / 86400000 : null;
  let interval;
  if (elapsedDays == null) {
    // No parseable duration: state the two REAL endpoints and stop. Never
    // guess an elapsed count from the number of captures.
    interval = `${fromLabel} → ${toLabel}`;
  } else if (elapsedDays >= 1) {
    const d = Math.round(elapsedDays);
    interval = `${fromLabel} → ${toLabel}, ${d} elapsed ${d === 1 ? 'day' : 'days'}`;
  } else {
    const h = Math.max(1, Math.round(elapsedDays * 24));
    interval = `${fromLabel} → ${toLabel}, ${h} elapsed ${h === 1 ? 'hour' : 'hours'}`;
  }
  return {
    value: last,
    previous: first,
    change: last - first,
    unit,
    interval,
    elapsedDays,
    capturesActual: points.filter((v) => v != null).length,
  };
}

// One chart point: null (not read) stays null; anything else is a number.
function _point(v) {
  return v == null ? null : Number(v);
}

// Shape the chart for the view. The read model already gates hasData on ≥ 2
// captures and emits the views + likes series. We thin the x-axis to ~7 labels
// (a long capture history shouldn't crowd), compute one nice axis PER LANE
// (views lane, likes lane — never two scales on one plot), and derive the Trace
// geometry documented above. Returns { hasData:false } honestly when there isn't
// a second capture yet, but includes `singleCapture` when exactly one metric
// point exists so the view can show a dated dot instead of a blank.
function buildChart(chart, latest = null) {
  if (!chart) return { hasData: false };
  // Single-capture: < 2 points but at least one captured_at. Surface the
  // views + likes from `latest` (passed from loadPostDetailVM) so the view
  // can show a dated snapshot dot instead of a "needs a second capture" empty
  // state (item 8c). The read model returns series: [] when hasData is false,
  // so we rely on `latest` for the actual metric values.
  if (!chart.hasData || !Array.isArray(chart.series)) {
    const xl = Array.isArray(chart.xLabels) ? chart.xLabels : [];
    if (!xl.length) return { hasData: false };
    const capturedAt = xl[xl.length - 1] || null;
    const views = latest && latest.views != null ? Number(latest.views) : null;
    const likes = latest && latest.likes != null ? Number(latest.likes) : null;
    return {
      hasData: false,
      singleCapture: {
        capturedAt,
        capturedLabel: capturedAt ? shortDateLabel(capturedAt) : null,
        viewsLabel: views != null && Number.isFinite(views) ? views.toLocaleString('en-US') : null,
        likesLabel: likes != null && Number.isFinite(likes) ? likes.toLocaleString('en-US') : null,
      },
    };
  }
  const views = chart.series.find((s) => s.key === 'views');
  const likes = chart.series.find((s) => s.key === 'likes');
  // 1.9 D Content Task 15: a reading the capture did not get is null from the
  // read model (Task 14) and stays null here, a gap. `Number(null)` is 0, so
  // the old `.map(Number)` drew a failed views read at zero.
  const viewsPts = (views && Array.isArray(views.points)) ? views.points.map(_point) : [];
  const likesPts = (likes && Array.isArray(likes.points)) ? likes.points.map(_point) : [];

  // PDET-05: an all-zero views series (e.g. Instagram posts the scraper never
  // saw impression data for) used to force viewsPts.length < 2 → chart-empty,
  // discarding a REAL likes trend that has ≥ 2 distinct captures. views=[0,0] has
  // length 2 (it passes the old length check) but niceAxis(0) → yMax:0, so the
  // primary axis rendered as a flat empty-looking line even though hasData was
  // true — the net effect was the same as chart-empty for the user. Guard on
  // BOTH: too few views points, OR a views series whose max is <= 0 (no real
  // variance to plot on the primary axis) — and only bail entirely if likes has
  // no usable series either.
  const viewsHasSignal = viewsPts.length >= 2 && viewsPts.some((v) => Number.isFinite(v) && v > 0);
  const likesNonZeroCount = likesPts.filter((v) => Number.isFinite(v) && v > 0).length;
  const likesHasSignal = likesPts.length >= 2 && likesNonZeroCount >= 2;

  if (!viewsHasSignal && !likesHasSignal) return { hasData: false };

  const rawX = Array.isArray(chart.xLabels) ? chart.xLabels : [];

  // Real time geometry. `timed` demands EVERY stamp parse and a positive span —
  // anything less falls back to index positions rather than a half-real axis.
  const stamps = _captureStamps(rawX);
  const timed = stamps.length >= 2
    && stamps.every((t) => t != null)
    && stamps[stamps.length - 1] > stamps[0];
  const windowStartMs = timed ? stamps[0] : null;
  const windowEndMs = timed ? stamps[stamps.length - 1] : null;
  const span = timed ? windowEndMs - windowStartMs : 0;
  const xFracs = timed ? stamps.map((t) => (t - windowStartMs) / span) : null;
  const fracAt = (i) => (xFracs ? xFracs[i] : (rawX.length <= 1 ? 0 : i / (rawX.length - 1)));

  const withTime = timed && span <= SHORT_WINDOW_MS;
  const captureLabels = rawX.map((r) => _captureLabel(r, withTime));
  // One tick per REAL capture — never synthesized (chart-trace.js's hard rule).
  // `state` is 'observed' for every one of them: a row in post_metric_points IS
  // an observation. This read model has no notion of an expected-but-missed
  // poll, so no 'missed'/'pending' tick is ever fabricated here.
  const captures = rawX.map((r, i) => ({
    frac: fracAt(i),
    label: captureLabels[i],
    state: 'observed',
  }));

  const labelCount = Math.min(7, rawX.length);
  const tickRaw = [];
  const xLabelFracs = [];
  for (let i = 0; i < labelCount; i += 1) {
    const idx = Math.round((i / Math.max(1, labelCount - 1)) * (rawX.length - 1));
    tickRaw.push(rawX[idx]);
    xLabelFracs.push(fracAt(idx));
  }
  // 2026-09-25 optimize-16 w0bi: the year only at a year boundary (lib.js
  // axisDateLabels), never on every tick.
  const xLabels = axisDateLabels(tickRaw, false);

  // `xFracs` is the canonical per-capture position array. The view attaches it
  // to a series ONLY when it is positionally parallel to that series' own
  // points (see _perfLane in ./view.js) — a mismatched length would silently
  // plot a point at another capture's time.

  if (!viewsHasSignal) {
    // Views axis is flat/empty (all-zero or too sparse) but likes has a real
    // trend: fall back to a likes-only chart, promoting likes to the primary
    // (left) axis so it actually renders instead of silently vanishing behind
    // a dead views axis. `viewsSuppressed` lets the view know there is no
    // meaningful views series to legend/plot.
    const likesAxis = niceAxis(likesPts.length ? Math.max(...likesPts) : 0, 3);
    return {
      hasData: true,
      viewsSuppressed: true,
      xLabels,
      xLabelFracs,
      xFracs,
      captures,
      captureLabels,
      windowStartMs,
      windowEndMs,
      series: [
        { key: 'likes', points: likesPts },
      ],
      viewsMax: likesAxis.yMax,
      viewsTicks: likesAxis.yTicks,
      likesMax: null,
      likesTicks: null,
      movement: {
        views: null,
        likes: _movementFacts(likesPts, captureLabels, timed ? stamps : null, 'likes'),
      },
    };
  }

  const viewsAxis = niceAxis(Math.max(...viewsPts), 3);
  // The Likes LANE's own left axis (3 ticks, matching the Views lane) — NOT a
  // right-hand scale on the Views plot. See this section's header comment.
  const likesAxis = niceAxis(likesPts.length ? Math.max(...likesPts) : 0, 3);

  return {
    hasData: true,
    xLabels,
    xLabelFracs,
    xFracs,
    captures,
    captureLabels,
    windowStartMs,
    windowEndMs,
    series: [
      { key: 'views', points: viewsPts },
      { key: 'likes', points: likesPts },
    ],
    viewsMax: viewsAxis.yMax,
    viewsTicks: viewsAxis.yTicks,
    likesMax: likesAxis.yMax,
    likesTicks: likesAxis.yTicks,
    movement: {
      views: _movementFacts(viewsPts, captureLabels, timed ? stamps : null, 'views'),
      likes: _movementFacts(likesPts, captureLabels, timed ? stamps : null, 'likes'),
    },
  };
}

// Imported CSV release metrics group for the detail page. The post-detail read
// model enriches ONLY Spotify posts; releaseStreams is null when no imported
// release matched (the common case). We gate on that so the detail page omits the
// whole section unless real imported data exists — never a faked "—" group. All
// shaping (null handling, number/date formatting) lives here; the view renders
// strings 1:1. Optional metrics (saves, playlist adds) stay null when uncaptured
// so the view can drop their tiles rather than show fabricated zeros.
function buildImported(post) {
  const base = String(post.basePlatform || post.platform || '').toLowerCase();
  if (base !== 'spotify') return null;
  if (post.releaseStreams == null) return null;
  return {
    streamsLabel: formatFullNumber(post.releaseStreams),
    savesLabel: post.releaseSaves == null ? null : formatFullNumber(post.releaseSaves),
    playlistAddsLabel: post.releasePlaylistAdds == null ? null : formatFullNumber(post.releasePlaylistAdds),
    capturedLabel: post.releaseCapturedAt ? `Imported ${formatDateLabel(post.releaseCapturedAt)}` : 'Imported',
  };
}

// Comments list. CMT-02: the sort is now applied IN SQL (post-detail-read-
// model.js loadPostDetail, via opts.commentSort) BEFORE the LIMIT 200, so
// `comments` already arrives in the requested order across the FULL captured
// set — not just the 200 newest. This function only SHAPES the rows (labels,
// null handling); it must not re-sort, since re-sorting a client-side 'top'
// over an already-200-capped 'newest' slice was exactly the bug (a high-liked
// comment older than the 200 newest never had a chance to be in the slice at
// all). Each row is { author, text, likedCount, ageLabel }.
function buildComments(comments) {
  const rows = (Array.isArray(comments) ? comments : []).slice();
  return rows.map((c) => ({
    author: c.author || 'unknown',
    text: c.text || '',
    likedCount: c.likedCount == null ? null : Number(c.likedCount),
    likedLabel: c.likedCount == null ? null : formatPostNumber(c.likedCount),
    ageLabel: c.publishedAt ? formatRelativeTime(c.publishedAt, '') : '',
  }));
}

function normalizePostId(postId) {
  const id = typeof postId === 'number' ? postId : Number(String(postId).trim());
  return Number.isInteger(id) && id > 0 ? id : null;
}

// P4-3: single-post metrics-only refresh. Thin wrapper around
// window.api.v2.postDetail.refresh(accountId, postId) — the ONE async
// boundary for the refresh affordance on the Post pill header. Returns a
// small, view-ready outcome shape:
//   { ok: true }                         — metrics refreshed, caller should reload the VM
//   { ok: true, skipped: true, hint }    — honest soft-skip (e.g. Facebook); not a failure
//   { ok: false, error }                 — genuine failure (network, unsupported platform, etc.)
// Never throws — the handler always gets a shape it can branch on.
export async function refreshPostMetrics(accountId, postId) {
  const numericPostId = normalizePostId(postId);
  if (!accountId || numericPostId == null || !window.api?.v2?.postDetail?.refresh) {
    return { ok: false, error: 'Refresh is unavailable right now.' };
  }
  try {
    const res = await window.api.v2.postDetail.refresh(accountId, numericPostId);
    if (!res || res.error) {
      return { ok: false, error: (res && res.error) || 'Refresh failed.' };
    }
    if (res.skipped) {
      return { ok: true, skipped: true, hint: res.hint || null };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Refresh failed.' };
  }
}

// Attribution v1 (§5.1): fetch this post's promo pill (release title + match
// type) via the same batch endpoint the Posts list uses, with a one-element
// array. Returns null on any error/unavailable API/unlinked post — the view
// then simply omits the pill and shows the "Tag to release" affordance instead.
async function _fetchPromoPill(accountId, postId) {
  if (!accountId || !postId || !window.api?.v2?.attribution?.promoPills) return null;
  try {
    const res = await window.api.v2.attribution.promoPills(accountId, [postId]);
    const pills = (res && res.pills) || null;
    if (!pills) return null;
    return pills[postId] || pills[String(postId)] || null;
  } catch (_) {
    return null;
  }
}

// Map a hook-strength value from the creative payload to a human chip label.
// Only emits a label for strings that have actual meaning (not 'unknown'/null).
const HOOK_STRENGTH_LABELS = { strong: 'Hook: Strong', moderate: 'Hook: Moderate', weak: 'Hook: Weak' };
const ENERGY_LABELS = { high: 'Energy: High', medium: 'Energy: Medium', low: 'Energy: Low' };

// Build compact insight chips from the creative analysis payload's `hero` block.
// Returns an array of { icon, label } — only includes chips for fields that
// actually have a meaningful value (honest-data posture, no fabrication). An
// absent or thin hero block → empty array → the view renders the "no creative
// signals" empty card.
function buildInsightChips(analysis) {
  if (!analysis) return [];
  const payload = analysis.payload || {};
  const hero = (payload.hero && typeof payload.hero === 'object' && !Array.isArray(payload.hero))
    ? payload.hero
    : {};
  const chips = [];

  // Hook strength chip (icon: zap). Map string values; ignore 'unknown'/null.
  const hookKey = String(hero.hookStrength || '').trim().toLowerCase();
  if (HOOK_STRENGTH_LABELS[hookKey]) {
    chips.push({ icon: 'zap', label: HOOK_STRENGTH_LABELS[hookKey] });
  }

  // Energy chip (icon: bar-chart). Map string values; ignore 'unknown'/null.
  const energyKey = String(hero.energy || '').trim().toLowerCase();
  if (ENERGY_LABELS[energyKey]) {
    chips.push({ icon: 'bar-chart', label: ENERGY_LABELS[energyKey] });
  }

  // CTA chip (icon: send). Only when explicitly detected (boolean true).
  if (hero.ctaPresent === true) {
    chips.push({ icon: 'send', label: 'CTA detected' });
  }

  // Suggested tags: pull the first format tag as a compact content-type chip.
  const fmtTags = payload.suggestedTags && Array.isArray(payload.suggestedTags.formatTags)
    ? payload.suggestedTags.formatTags.filter((t) => t && String(t).trim())
    : [];
  if (fmtTags.length) {
    const tag = String(fmtTags[0]).trim();
    if (tag && !['unknown', 'n/a', 'none'].includes(tag.toLowerCase())) {
      chips.push({ icon: 'film', label: tag });
    }
  }

  return chips;
}

// Fetch creative state for a post via the existing IPC channel. Returns null
// when the channel is unavailable, the post has no analysis, or the call fails.
// Mirrors the app.js loadCreativeStateForPost pattern.
async function _fetchCreativeState(postId) {
  if (!postId || !window.api?.creative?.getForPost) return null;
  try {
    const res = await window.api.creative.getForPost(postId);
    return res || null;
  } catch (_) {
    return null;
  }
}

/**
 * loadPostDetailVM(accountId, postId, opts) → the Post detail page VM, or null
 * when there's no account/post or the read returns an empty/missing post (the
 * view shows an honest empty state).
 *
 * opts:
 *   sort         ∈ {top, newest} — comment sort order
 *   creativeState — pre-fetched creative state ({ analysis, activeJob, lastJob,
 *                   visualAsset }); when omitted the adapter calls the existing
 *                   creative:post:get IPC channel to fetch it. Pass null to
 *                   explicitly skip (e.g. tests that don't want the side-effect).
 *
 * Persona-scope note: post detail is keyed by (accountId, postId) — the post is
 * already account-scoped by the read model. No personaId threads here.
 */
export async function loadPostDetailVM(accountId, postId, { sort = 'top', creativeState } = {}) {
  if (!accountId || postId == null) return null;
  const numericPostId = normalizePostId(postId);
  if (numericPostId == null) return null;
  // CMT-02: thread the comment sort through to the read model so 'top' ranks
  // the FULL captured comment set (SQL, before the 200-row cap) rather than
  // being re-sorted client-side over an already-200-newest slice.
  const commentSort = sort === 'newest' ? 'newest' : 'top';
  const res = await window.api.v2.postDetail.load(accountId, numericPostId, { commentSort });
  if (!res || res.error || !res.post) return null;

  const post = res.post;
  const meta = getPlatformMeta(post.platform || 'instagram');
  const latest = post.latest || {};

  // Resolve creative state: caller may pre-fetch and pass it in (e.g. the route
  // loader avoids a double-call), or omit it and let us fetch. `undefined` means
  // "fetch now"; `null` means "skip" (tests, platforms with no creative support).
  let creative = creativeState;
  if (creative === undefined) {
    creative = await _fetchCreativeState(numericPostId);
  }

  // Attribution v1 (§5.1): the promo pill for this post, or null when unlinked.
  const promo = await _fetchPromoPill(accountId, numericPostId);

  return {
    id: post.id,
    platform: post.platform || 'instagram',
    basePlatform: post.basePlatform || (post.platform || 'instagram'),
    platformName: meta.name,
    typeLabel: postTypeLabel(post.postType, post.basePlatform || post.platform),
    coverUrl: post.coverUrl || null,
    // Metric provenance ('graph' | 'api' | null) — post-extras.js renders the
    // source note off this; comment-intel's reaction ladder reads `reactions`.
    engagementSource: post.engagementSource || null,
    reactions: post.reactions || null,
    caption: post.caption || 'Untitled post',
    publishedAt: post.publishedAt || null,
    publishedLabel: post.publishedAt ? formatDateLabel(post.publishedAt) : null,
    url: post.url || null,
    metrics: buildMetrics(latest),
    // Imported CSV release metrics (Spotify only, null when no match) — the view
    // renders a small distinct stat group + "Imported {date}" caption when present.
    imported: buildImported(post),
    chart: buildChart(res.chart, latest),
    comments: buildComments(res.comments),
    // HARD-032: report the TRUE total comment count (the read model caps the
    // returned `comments` array at 200 rows to avoid DOM storms, exposing the
    // real distinct total separately as `totalCommentsCaptured`). Reporting
    // `res.comments.length` would understate any post with > 200 comments.
    // Fall back to the array length only if the read model didn't supply a total.
    commentCount: res.totalCommentsCaptured != null
      ? res.totalCommentsCaptured
      : (Array.isArray(res.comments) ? res.comments.length : 0),
    // The number of comment rows actually rendered (post-200-cap). When this is
    // < commentCount the view frames the list as a "Top N of M" sample.
    commentsShown: Array.isArray(res.comments) ? res.comments.length : 0,
    // Echo the active sort so the view's dropdown highlights it without needing
    // the orchestrator to thread postDetailSort through buildCtx (it still
    // SHOULD, for parity with dashRangeDays — see integrationNeeds — but the
    // page renders correctly either way).
    sort: sort === 'newest' ? 'newest' : 'top',
    // Creative insights chips (Q16): chips ONLY from real captured fields. Empty
    // array when no analysis exists (or the analysis has no hero block). The view
    // renders an honest "no creative signals" card — never fabricated data.
    insights: buildInsightChips(creative?.analysis ?? null),
    // Full creative state for the "View full analysis" section. Null when
    // creative analysis hasn't run yet for this post.
    creativeState: creative || null,
    // Attribution v1 (§5.1): { releaseId, releaseTitle, matchType } or null. The
    // view renders a solid/outlined promo pill when present, and always renders
    // the "Tag to release" affordance (independent of whether a pill exists —
    // manual tagging is available regardless per the spec).
    promo,
  };
}
