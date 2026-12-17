// adapters/explore-audience-adapter.js — U-53: the two reads behind Explore's
// EVIDENCE RAIL and its AUDIENCE segment.
//
// Contract: EXPLORE-REFINED.html `renderRight()` :1329-1373 (the rail) and the
// Audience segment :1425-1830 (`audSeries` :1499, `audPersonas` :1539,
// `audFollowersPanel` :1614, `audGenderPanel` :1659, `audGeoPanel` :1724).
//
// WHY BOTH LIVE IN ONE ADAPTER. U-53's writable set (02-PORT-MAP.md, U-53 R:)
// names exactly one adapter file. The rail and the Audience segment are the two
// halves of the same question — "what was actually captured, and when" — and
// they read from the same provenance channels, so a second file would only
// duplicate the date/staleness vocabulary. The two loaders are independent
// exports; nothing in one is reachable from the other.
//
// HOUSE RULES OBSERVED
//   · adapters are the ONLY async boundary; views never await.
//   · this file imports lib.js only (adapter→adapter is precedented — see
//     trends-adapter.js — but nothing here needs it).
//   · `unread` (we could not read) and an EMPTY result (we read, there is
//     nothing) are DIFFERENT ANSWERS and are never collapsed into one field.
//     A5: two typed reasons never merge into one sentence.
//   · null is never coerced to 0. A platform with no capture carries `null`,
//     and the view renders its typed absence — never a fabricated zero.
//   · NO personaId is passed to any streaming read. Streaming is ARTIST-LEVEL
//     (CLAUDE.md); the persona layer in the Audience segment is a filter over
//     the follower ACCOUNTS, applied in the view from the persona map below,
//     not a scoping argument to a read model.

import { shapeLongTrends, scopeLongTrends } from './_shared/long-trends.js';
import { basePlatform, platformAccountLabel } from '../lib.js';
// 2026-09-24 optimize-16 (U5 item 38) — country rows print a NAME, never a bare
// ISO code. Amazon/Spotify store 'US' as both code and name; this is the one
// renderer-side identity table (adapter→adapter is precedented, see header).
import { iso2Of, displayName } from './country-codes.js';
// 2026-09-24 optimize-16 (U24) — like-for-like follower differencing. The
// summary tiles and the 90-day chips measure change only between readings of
// the SAME followers_source (Today's rule, U4). Elias Thorne's Facebook page read
// `unknown` → `og_likes` (page likes) → `exact` (followers) inside one window;
// last-minus-first across those printed "+15,352 · +3114%", a change of
// instrument, not audience. Pure module; no DOM.
import { sameSourceSpan } from '../screens/today/source-span.js';
// 2026-09-25 optimize-16 w0bi: the ONE source-family rule (audience-change.js
// and usual.js): untagged and 'exact' are one instrument.
import { sourceFamily } from './_shared/audience-change.js';
// 2026-09-24 optimize-16 (Map J) — the SAME fold `resolve-city.js` keys its
// gazetteer with, reused here only to MATCH a city row's own name+region
// against itself, never to resolve a coordinate (that stays geo-map.js's job).
import { foldName } from '../data/resolve-city.js';
// w2a1i (2026-09-25, 1.5 G-FB): the owner's hidden spans (e.g. Facebook's
// copied history) are left out of the follower CHARTS and said in the footer.
import { loadHiddenSpans, dropHiddenSpans, hiddenSpanNote } from './accounts-adapter.js';

// ── Shared plumbing ─────────────────────────────────────────────────────────

const DAY_MS = 86400000;

/** The bucket a follower account with no recorded persona falls into.
 *  EXPLORE-REFINED.html:1479 — the leading space keeps it out of any real
 *  persona name's collation, exactly as the artifact's own sentinel does. */
export const NOPERSONA = ' none';

/** How stale a capture has to be before the rail paints its date amber.
 *  The artifact hard-codes an amber flag on the platforms its demo data had
 *  gone stale on (`P('amazon','Jun 1',1)` :1336). A baked flag is a claim
 *  about which captures exist, so the port DERIVES it at the same 14-day
 *  boundary U-52's geo family already uses for "older capture regime"
 *  (families/geo.js `staleChip`). One threshold, two surfaces. */
export const EVIDENCE_STALE_DAYS = 14;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function dayIndex(iso) {
  if (!iso) return null;
  const t = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / DAY_MS) : null;
}

function api() {
  return (typeof window !== 'undefined' && window.api) ? window.api : null;
}

// ── 1 · THE EVIDENCE RAIL'S SOURCES BLOCK ───────────────────────────────────

/**
 * loadExploreEvidenceVM(accountId) → the rail's "Evidence · sources" rows.
 *
 * ```
 * {
 *   unread: boolean,        // neither channel answered — NOT "no platforms"
 *   platforms: [{
 *     platformKey, basePlatform, label, username,
 *     capturedAt: string|null,   // last day this platform has ANY data for
 *     gapDays:   number|null,    // days since that capture
 *     stale:     boolean,        // gapDays > EVIDENCE_STALE_DAYS → amber
 *     sourceOrigin: string|null, // audience_sources' own origin, where it has one
 *   }],
 * }
 * ```
 *
 * TWO channels, both named by the map's U-53 data-source line:
 *   · `window.api.v2.coverage.load(accountId)` is the SPINE — it is the only
 *     read that answers "when did this platform last produce anything" for
 *     every enabled connection, which is what a sources row claims.
 *   · `window.api.v2.sources.load(accountId, {includeWindows:true})` adds the
 *     capture ORIGIN, and only for the streaming platforms that have an
 *     `audience_sources` window. It is deliberately NOT used as the date
 *     spine: audience_sources is the stream-source MIX table, so its dates
 *     describe that one breakdown, not the platform's capture history.
 *
 * A platform missing from the sources payload gets `sourceOrigin: null` and the
 * view says nothing about its origin — it never prints a default like
 * "extension" that the store did not record.
 */
export async function loadExploreEvidenceVM(accountId) {
  if (!accountId) return null;
  const a = api();
  const covLoad = a && a.v2 && a.v2.coverage && a.v2.coverage.load;
  const srcLoad = a && a.v2 && a.v2.sources && a.v2.sources.load;
  if (typeof covLoad !== 'function') return { unread: true, platforms: [] };

  let cov = null;
  try {
    cov = await covLoad(accountId, null);
  } catch (_) {
    return { unread: true, platforms: [] };
  }
  if (!cov || !Array.isArray(cov.accounts)) return { unread: true, platforms: [] };

  const acc = cov.accounts.filter((x) => x && x.accountId === accountId)[0]
    || (cov.accounts.length === 1 ? cov.accounts[0] : null);
  const rows = acc && Array.isArray(acc.platforms) ? acc.platforms : [];

  // The origin leg degrades on its own: a rejection there must not cost the
  // rail its dates.
  let origins = {};
  if (typeof srcLoad === 'function') {
    try {
      const src = await srcLoad(accountId, { includeWindows: true, windowLimit: 1 });
      const plats = src && Array.isArray(src.platforms) ? src.platforms : [];
      for (const p of plats) {
        if (p && p.platformKey) origins[p.platformKey] = p.sourceOrigin || null;
      }
    } catch (_) {
      origins = {};
    }
  }

  const nowIso = cov.generatedAt || null;
  const nowIdx = dayIndex(nowIso);

  return {
    unread: false,
    platforms: rows.map((p) => {
      const key = p && p.platformKey ? String(p.platformKey) : null;
      const base = p && p.basePlatform ? String(p.basePlatform) : basePlatform(key || '');
      const capturedAt = p && p.lastSnapshotDate ? String(p.lastSnapshotDate) : null;
      const capIdx = dayIndex(capturedAt);
      // currentGapDays is the read model's own figure; it is preferred over a
      // re-derivation so the rail and the Data screen can never disagree.
      let gapDays = p && p.currentGapDays != null ? num(p.currentGapDays) : null;
      if (gapDays == null && capIdx != null && nowIdx != null) gapDays = nowIdx - capIdx;
      return {
        platformKey: key,
        basePlatform: base,
        label: platformAccountLabel({
          platformKey: key,
          basePlatform: base,
          label: p && p.label ? p.label : null,
          username: p && p.username ? p.username : null,
        }),
        username: p && p.username ? String(p.username) : null,
        capturedAt,
        gapDays,
        // NEVER stale-by-default: with no capture at all there is no gap to
        // measure, and an amber "stale" badge would assert a decay that was
        // never observed. That row renders its own no-capture state instead.
        stale: gapDays != null && gapDays > EVIDENCE_STALE_DAYS,
        sourceOrigin: key && Object.prototype.hasOwnProperty.call(origins, key)
          ? origins[key] : null,
      };
    }).filter((p) => p.platformKey),
  };
}

// ── 2 · THE AUDIENCE SEGMENT ────────────────────────────────────────────────

/**
 * Per-account follower series, from `window.api.data.history`.
 *
 * The artifact reads `AUD.followers[artist][platform_key].series_monthly` — a
 * baked per-account series with `latest`, `delta_90d`, `persona` and
 * `followers_source_latest` on it. This build's equivalent is the trends read
 * model's per-platform `followerSeries` / `listenerSeries` (compound keys kept
 * DISTINCT — `instagram` and `instagram_2` are two accounts, never folded).
 *
 * `delta_90d` has no stored equivalent, so it is DERIVED from the captured
 * points: latest value minus the newest captured value at or before
 * (latest − 90d). When no such capture exists the field is `null` and the
 * legend renders the artifact's own `NO 90D BASELINE` chip — never a zero, and
 * never a delta measured against a shorter window wearing the 90-day label.
 */
function delta90(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  // U24: only readings sharing the latest reading's source can be a baseline.
  // When the source changed and no like-for-like reading reaches back 90 days,
  // the chip says WHY there is no change (never the plain "not enough history").
  const span = sameSourceSpan(points);
  points = span.pts;
  const noBase = span.changed ? { change: null, pctChange: null, fromDate: null, sourceChanged: true } : null;
  if (points.length < 2) return noBase;
  const last = points[points.length - 1];
  const lastIdx = dayIndex(last.date);
  if (lastIdx == null) return null;
  const cutoff = lastIdx - 90;
  let base = null;
  for (const p of points) {
    const i = dayIndex(p.date);
    if (i == null || i > cutoff) continue;
    base = p;
  }
  if (!base) return noBase;
  const from = num(base.value);
  const to = num(last.value);
  if (from == null || to == null) return null;
  const change = to - from;
  return {
    change,
    // A 0 baseline has no percentage — an infinite one is not a reading.
    pctChange: from > 0 ? Math.round((change / from) * 1000) / 10 : null,
    fromDate: base.date || null,
    ...(span.changed ? { sourceChanged: true } : {}),
  };
}

/**
 * `withSource` (S9 U6-A) — when true, each point also carries `source`, the
 * per-point `followers_source` tier the trends read model started emitting on
 * `followerSeries.points[]` (commit eca22e2d: `'graph'|'exact'|'manual'|
 * 'rounded'|null`, raw column passthrough, NOT ranked/defaulted). Only the
 * FOLLOWER bucket carries a tier at all — `primary` points have no
 * `followers_source` concept, so callers for that series simply omit
 * `withSource` and get the pre-existing `{date, value}` shape untouched.
 * `listenerSeries` points carry `source: 'imported'` only for a file's reading
 * (FU-IMPORT rev 2), so the listener row reads them `withSource` as well.
 * `null` stays `null` here too: an untyped capture is the honest "unknown",
 * never coerced into a tier that was never actually recorded.
 */
/**
 * 2026-09-24 optimize-16 (U5 item 34a) — the change across the WHOLE read
 * window (first in-window capture → latest), for the summary strip's tiles.
 * Same null rules as `delta90`: fewer than two points is no change, a zero
 * first reading has no percentage.
 */
function windowChange(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  // U24: the baseline is the FIRST reading that shares the latest reading's
  // source. `sourceChanged` tells the view to say so ("since <date> (source
  // changed)"); with no second like-for-like reading the change is unavailable
  // (`change: null`) and the view states that reason instead of a number.
  const span = sameSourceSpan(points);
  if (!span.ok) {
    if (!span.changed) return null;
    const lastRaw = points[points.length - 1];
    return {
      change: null, pctChange: null, fromDate: null,
      toDate: (span.to && span.to.date) || lastRaw.date || null,
      sourceChanged: true,
    };
  }
  const first = span.from;
  const last = span.to;
  const from = num(first.value);
  const to = num(last.value);
  if (from == null || to == null) return null;
  const change = to - from;
  return {
    change,
    pctChange: from > 0 ? Math.round((change / from) * 1000) / 10 : null,
    fromDate: first.date || null,
    toDate: last.date || null,
    ...(span.changed ? { sourceChanged: true } : {}),
  };
}

function seriesPoints(s, { withSource = false } = {}) {
  if (!s || !Array.isArray(s.points)) return [];
  return s.points
    .map((p) => ({
      date: p && p.date ? String(p.date) : null,
      value: num(p && p.value),
      ...(withSource ? { source: p && typeof p.source === 'string' ? p.source : null } : {}),
    }))
    .filter((p) => p.date && p.value != null);
}

function tableDateLabel(iso) {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return '—';
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}

function audienceTableRowName(series) {
  if (series.kind !== 'listeners') return series.who || series.label || series.platformKey || '';
  const platform = String(series.basePlatform || series.platformKey || '').toLowerCase();
  // Listener rows are artist-level gauges, not followers. Spotify is the only
  // producer in this surface today; keep the platform in the label so a mixed
  // table cannot be read as though its gauge were another account's follows.
  return platform === 'spotify'
    ? 'Spotify monthly listeners'
    : `${series.label || series.platformKey || 'Platform'} monthly listeners`;
}

/**
 * 2026-09-24 optimize-16 (audR) — THE SAME-SOURCE RULE, ON THE GROWTH CHART.
 *
 * `sameSourceSpan` (screens/today/source-span.js) never subtracts two readings
 * taken from different sources; the Summary obeys it. The indexed chart used to
 * divide every reading by the FIRST one, so a count-source switch (YouTube's
 * rounded "3,000" → the exact 13,900; Facebook page likes → followers) drew as
 * a 400% rise the Summary refuses to state.
 *
 * `chainedIndex(points)` → one entry per point `{ date, value, source, idx,
 * brk }` plus `switches: [{ date, from, to, before, after }]`:
 *   · within a same-source run, `idx` moves with the value (ratio to the run's
 *     first reading);
 *   · at a switch the run CARRIES THE LEVEL of the previous point — the new
 *     run starts at the index the old one ended on, so the switch adds no rise
 *     and no fall (chain-linking; nothing is compared across sources);
 *   · `brk: true` on the first point of a run whose first reading DIFFERS from
 *     the reading before it — the view breaks the line there and marks it. A
 *     switch between identical readings is value-neutral and drawn through.
 * Source semantics match `sameSourceSpan` exactly — the source FAMILY rule
 * (2026-09-25 w0bi, `sourceFamily`): an untagged reading (no key, null, '') and
 * 'exact' are one live-capture family and never switch (stamping began is not
 * a source change); every other recorded tag ('og_likes', 'unknown', …) is its
 * own family. `source` on each point stays the raw recorded tag. A run whose first reading is 0 has no ratio, so its
 * points get `idx: null` (not drawn) and the next run carries the last level.
 * Pure: no DOM, no await.
 */
function srcOf(p) {
  if (!p || !Object.prototype.hasOwnProperty.call(p, 'source')) return undefined;
  return typeof p.source === 'string' && p.source ? p.source : null;
}

export function chainedIndex(points) {
  const pts = (Array.isArray(points) ? points : [])
    .filter((p) => p && p.date && p.value != null && Number.isFinite(Number(p.value)));
  const out = [];
  const switches = [];
  let level = 100;
  let runBase = null;
  let runLevel = 100;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i];
    const v = Number(p.value);
    const prev = i ? pts[i - 1] : null;
    const switched = !!prev && sourceFamily(prev) !== sourceFamily(p);
    let brk = false;
    if (!prev || switched) {
      if (switched && Number(prev.value) !== v) {
        brk = true;
        switches.push({
          date: p.date, from: srcOf(prev), to: srcOf(p), before: Number(prev.value), after: v,
        });
      }
      runBase = v;
      runLevel = level;
    }
    const idx = runBase > 0 ? runLevel * (v / runBase) : null;
    if (idx != null) level = idx;
    out.push({
      date: p.date, value: v, source: srcOf(p) === undefined ? undefined : srcOf(p), idx, brk,
    });
  }
  return { points: out, switches };
}

/**
 * Shape the accessible follower-history table before it reaches the view.
 *
 * The chart and table intentionally have different coverage semantics: a line
 * joins adjacent captures, while a table cell is a reading only when that
 * account has a capture on the column's exact date. The adapter owns the
 * union of dates, stable ordering, per-series lookup, and explicit null cells;
 * chart-table then renders null as "Not captured" instead of inventing zero or
 * carrying the previous value forward.
 */
export function buildAudienceChartTableVM(series) {
  const withPts = (Array.isArray(series) ? series : [])
    .filter((s) => s && Array.isArray(s.series) && s.series.length > 1);
  if (!withPts.length) return null;

  const dates = [...new Set(withPts.flatMap((s) => s.series.map((p) => p && p.date).filter(Boolean)))].sort();
  if (!dates.length) return null;

  const rows = withPts.map((s) => {
    const byDate = new Map(s.series.map((p) => [p.date, p.value]));
    return {
      name: audienceTableRowName(s),
      points: dates.map((date) => (byDate.has(date) ? byDate.get(date) : null)),
    };
  });
  const kinds = new Set(withPts.map((s) => s.kind));
  const listenerCaption = withPts
    .filter((s) => s.kind === 'listeners')
    .every((s) => String(s.basePlatform || s.platformKey || '').toLowerCase() === 'spotify')
    ? 'Spotify monthly listeners'
    : 'monthly listener gauges';
  const caption = kinds.has('followers') && kinds.has('listeners')
    ? `Captured followers and ${listenerCaption} by capture date`
    : kinds.has('listeners')
      ? `Captured ${listenerCaption} by capture date`
      : 'Captured follower counts per account, by capture date';

  return {
    series: rows,
    xLabels: dates.map(tableDateLabel),
    rowHead: 'Capture date',
    caption,
  };
}

/**
 * The artifact's `who` rule (:1508-1511), ported: only a handle-SHAPED username
 * is printed as an @handle. Spotify stores the artist name and YouTube Music
 * stores a channel URL in that column, and printing either as "@…" would be a
 * fabricated handle.
 */
function whoLabel(username, label) {
  const u = username ? String(username) : '';
  if (u && !/[\s/:?=]/.test(u)) return `@${u}`;
  return label || null;
}

async function loadFollowerAccounts(accountId) {
  const a = api();
  const hist = a && a.data && a.data.history;
  if (typeof hist !== 'function') return { unread: true, accounts: [] };
  let vm = null;
  try {
    // 365 days: the artifact's chart is a multi-month history. No personaId —
    // the persona filter is applied over the RESULT (see mapPersonas), because
    // scoping the read would drop the accounts a persona chip has to be able
    // to switch back to.
    vm = await hist(accountId, { rangeDays: 365 });
  } catch (_) {
    return { unread: true, accounts: [] };
  }
  const plats = vm && Array.isArray(vm.platforms) ? vm.platforms : null;
  if (!plats) return { unread: true, accounts: [] };

  const out = [];
  for (const p of plats) {
    const key = p && p.platformKey ? String(p.platformKey) : null;
    if (!key) continue;
    const base = p.basePlatform ? String(p.basePlatform) : basePlatform(key);
    const label = platformAccountLabel({
      platformKey: key, basePlatform: base, label: p.label, username: p.username,
    });
    const follow = seriesPoints(p.followerSeries, { withSource: true });
    // The artifact's own floor: a single point is not a series, and one point
    // drawn as a line would imply a trajectory that was never captured.
    if (follow.length >= 2) {
      out.push({
        platformKey: key,
        basePlatform: base,
        label,
        username: p.username ? String(p.username) : null,
        who: whoLabel(p.username, label),
        kind: 'followers',
        series: follow,
        latest: follow[follow.length - 1],
        delta90: delta90(follow),
        windowChange: windowChange(follow),
      });
    }
    // FU-IMPORT rev 2 (H1): listener points keep their source too. The read model
    // tags only a file's reading ('imported'; a captured gauge stays null), so the
    // row's change never measures a captured reading against an imported one.
    const listen = seriesPoints(p.listenerSeries, { withSource: true });
    if (listen.length >= 2) {
      // Monthly listeners is a rolling 28-day GAUGE on the artist profile, not
      // a follower count. It rides as its own row and the view says so — it is
      // never summed into the follows total. (:1516-1522)
      out.push({
        platformKey: key,
        basePlatform: base,
        label,
        username: null,
        who: 'monthly listeners',
        kind: 'listeners',
        series: listen,
        latest: listen[listen.length - 1],
        delta90: delta90(listen),
        windowChange: windowChange(listen),
      });
    }
  }
  out.sort((x, y) => (y.latest ? y.latest.value : 0) - (x.latest ? x.latest.value : 0));
  return { unread: false, accounts: out };
}

/**
 * personas → `{ byPlatformKey: { [key]: personaName }, names: [] }` | null.
 *
 * `null` = the persona list could not be read, which the view states as its own
 * absence. An EMPTY workspace (no personas defined) returns an empty map, and
 * every account then falls into the NOPERSONA bucket — reachable, counted, and
 * never silently dropped from the chart (U-53 acceptance (b)).
 */
async function loadPersonaMap(accountId) {
  const a = api();
  const list = a && a.v2 && a.v2.personas && a.v2.personas.list;
  if (typeof list !== 'function') return null;
  let raw = null;
  try {
    raw = await list(accountId);
  } catch (_) {
    return null;
  }
  const rows = raw && Array.isArray(raw.personas) ? raw.personas : null;
  if (!rows) return null;
  const byPlatformKey = {};
  const names = [];
  for (const p of rows) {
    const name = p && p.name ? String(p.name) : null;
    if (!name) continue;
    if (names.indexOf(name) < 0) names.push(name);
    for (const pl of (p && Array.isArray(p.platforms) ? p.platforms : [])) {
      if (pl && pl.platformKey) byPlatformKey[String(pl.platformKey)] = name;
    }
  }
  return { byPlatformKey, names };
}

/** Rows for ONE named demographics dimension of a platform's latest window. */
function dimensionOf(platform, dimension, aliases) {
  const dims = platform && Array.isArray(platform.dimensions) ? platform.dimensions : [];
  const names = [dimension].concat(aliases || []);
  const matches = dims.filter((d) => d && names.indexOf(d.dimension) >= 0);
  // 2026-09-24 optimize-16 — when one capture carries the same dimension under
  // two analytics windows (post-052), prefer the 28-day one, the same order
  // the pooled read model uses; otherwise the first, as before.
  const g = matches.filter((d) => /28/.test(String(d.period || '')))[0] || matches[0] || null;
  if (!g || !Array.isArray(g.buckets)) return null;
  const rows = g.buckets.map((b) => ({
    label: b && b.bucket != null ? String(b.bucket) : '',
    // pct null = the platform SUPPRESSED this bucket. Never coerced to 0 —
    // "suppressed" and "0%" are different facts (A5).
    pct: b && b.pct == null ? null : num(b.pct),
    listeners: b && b.listeners == null ? null : num(b.listeners),
  })).filter((r) => r.label);
  if (!rows.length) return null;
  return { period: g.period != null ? String(g.period) : null, rows };
}

function genderOf(platform) { return dimensionOf(platform, 'gender'); }

// 2026-09-24 optimize-16 (Small L item 1) — canonical youngest→oldest age
// order. dimensionOf() carries rows straight from the read model's `ORDER BY
// dimension ASC, bucket ASC` (electron/v2/read-models/audience-read-model.js
// coverage query), a plain string sort under which '<18' sorts AFTER '18-24'
// etc. ('<' > '1' in string order). This is the renderer's own defensive
// numeric sort so age always reads youngest→oldest regardless of upstream
// order. Robust to '-', en dash '–', em dash '—' (only the leading digit run
// is read, not the separator) and to 'under 18' phrasing; 'unknown' / 'not
// specified' buckets sort last. Rows are only reordered, never added/removed.
const _AGE_UNKNOWN_RANK = 1e6;
const _AGE_FALLBACK_RANK = 1e5;
function _ageSortKey(rawLabel) {
  const s = String(rawLabel || '').trim().toLowerCase();
  if (!s) return _AGE_FALLBACK_RANK;
  if (/unknown|not specified|not-specified|n\/a/.test(s)) return _AGE_UNKNOWN_RANK;
  if (/^(under|<)\s*\d+/.test(s)) return -1; // "<18" / "under 18" sorts first
  const m = s.match(/\d+/);
  return m ? Number(m[0]) : _AGE_FALLBACK_RANK;
}
export function sortAgeRows(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.slice().sort((a, b) => {
    const al = a && a.label;
    const bl = b && b.label;
    const ak = _ageSortKey(al);
    const bk = _ageSortKey(bl);
    return ak !== bk ? ak - bk : String(al || '').localeCompare(String(bl || ''));
  });
}
function ageOf(platform) {
  const d = dimensionOf(platform, 'age');
  return d ? { ...d, rows: sortAgeRows(d.rows) } : d;
}
/**
 * 2026-09-24 optimize-16 (U5 item 37) — the two dimensions the view used to
 * drop. `segments` (Amazon's fan tiers — a share plus a listener count per
 * tier) and `audienceChange` (Spotify's 28-day listener movement). Per
 * platform, never pooled here. audienceChange is COUNT-ONLY by the read
 * model's design: its pct is forced to null so no share can be drawn from it.
 */
function segmentsOf(platform) { return dimensionOf(platform, 'segments', ['audience_segments']); }
function audienceChangeOf(platform) {
  const d = dimensionOf(platform, 'audienceChange', ['audience_change']);
  if (!d) return null;
  const rows = d.rows.map((r) => ({ label: r.label, pct: null, listeners: r.listeners }))
    .filter((r) => r.listeners != null);
  return rows.length ? { period: d.period, rows } : null;
}

/**
 * 2026-09-24 optimize-16 (U5 item 38 / brief) — the unit each platform's geo
 * `listeners` column actually holds, read from the capture shapers that write
 * it: Spotify and Amazon report listeners by place, Apple writes PLAYS into
 * the column (electron/capture/shapers/apple.js "Apple gives PLAYS here"), and
 * Pandora's ZIP3 rows are the Streams metric (shapers/pandora.js). An unknown
 * platform keeps the neutral word 'value' rather than a guessed unit.
 */
const GEO_UNIT = Object.freeze({
  spotify: 'listeners',
  amazon: 'listeners',
  amazonmusic: 'listeners',
  apple: 'plays',
  applemusic: 'plays',
  pandora: 'streams',
});

export function geoUnitWord(platformKey) {
  const base = basePlatform(String(platformKey || '')).toLowerCase();
  return GEO_UNIT[base] || 'value';
}

/** The capability table's base key (applemusic→apple, youtubemusic→youtube). */
function capabilityBase(platformKey) {
  const b = basePlatform(String(platformKey || '')).toLowerCase();
  if (b === 'applemusic') return 'apple';
  if (b === 'youtubemusic') return 'youtube';
  if (b === 'amazonmusic') return 'amazon';
  return b;
}

/** A country row's display name + canonical code. ZIP3 rows pass through. */
function countryIdentity(code, name) {
  if (/^ZIP3-/i.test(String(name || '')) || /^ZIP3-/i.test(String(code || ''))) {
    return { code, name };
  }
  const iso = iso2Of({ code, name });
  if (!iso) return { code, name };
  return { code: iso, name: displayName(iso, name || iso) };
}

function geoScope(platform, scope) {
  const scopes = platform && Array.isArray(platform.scopes) ? platform.scopes : [];
  const s = scopes.filter((x) => x && x.scope === scope)[0] || null;
  if (!s) return { period: null, rows: [] };
  return { period: s.period != null ? String(s.period) : null, rows: geoRowsOf(s, scope) };
}

/**
 * mergeCityDuplicates(rows) — Map J, 2026-09-24 optimize-16.
 *
 * Two dated Spotify captures (2026-06-08, 06-09; clone-DB ground truth) hold a
 * city row with `code=''` — the scraper had not started writing the captured
 * country yet — and from 06-09 on, the SAME city ALSO got a second row with
 * its real ISO-2 code once that started. Within one frame (one window/period/
 * scope entry — the granularity `geoRowsOf` is called at) that is the same
 * place captured twice in one write, not two places: leaving both means the
 * ranked list prints the city twice and the map places ONE pin (from the
 * coded row, which resolves) beside a phantom "not on map" entry for its own
 * uncoded twin — the coded row already answers the question honestly.
 *
 * Match key: folded name + folded region (the region string is identical on
 * both rows in the real data — same capture, same write). An uncoded row with
 * a coded twin in THIS frame is dropped; the coded row's own value is kept,
 * NEVER summed (summing would double-count listeners the scraper only ever
 * captured once). Two coded rows for the same place is not a case this data
 * exhibits, but is handled the same honest way: no summing, last one kept.
 */
function mergeCityDuplicates(rows) {
  const byKey = new Map();
  const order = [];
  for (const r of rows) {
    const key = `${foldName(r.name)}|${foldName(r.region)}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, r); order.push(key); continue; }
    const prevCoded = !!prev.code;
    const rCoded = !!r.code;
    if (rCoded && !prevCoded) byKey.set(key, r); // the coded twin always wins
    // else: prev already coded, or neither is — keep prev (first write, no sum)
  }
  return order.map((k) => byKey.get(k));
}

/** One scope entry's rows, shaped for the list and the map, largest first. */
function geoRowsOf(s, scope) {
  const rows = (Array.isArray(s && s.entries) ? s.entries : []).map((e) => {
    const rawCode = e && e.code != null ? String(e.code) : null;
    const rawName = e && e.name != null ? String(e.name) : '';
    const id = scope === 'country' ? countryIdentity(rawCode, rawName) : { code: rawCode, name: rawName };
    // A city row's `code` is the COUNTRY it was captured under; carry that
    // country's display name so the list never prints a bare "US" beside a
    // city (U5 item 38).
    const cityIso = scope === 'city' && rawCode ? iso2Of({ code: rawCode }) : null;
    return {
      code: id.code,
      name: id.name,
      countryName: cityIso ? displayName(cityIso, rawCode) : null,
      region: e && e.region != null ? String(e.region) : null,
      // 2026-09-24 optimize-16 (Map I) — a NULL listeners cell stays null and
      // the row is dropped below; `num(null)` alone returned 0, which turned
      // "not reported" into a reported zero (absent ≠ 0).
      value: e && e.listeners != null ? num(e.listeners) : null,
      activePct: e && e.activePct == null ? null : num(e.activePct),
    };
  }).filter((r) => r.value != null);
  const deduped = scope === 'city' ? mergeCityDuplicates(rows) : rows;
  return deduped.sort((x, y) => y.value - x.value);
}

// ── 2a · 2026-09-24 optimize-16 (Map I) — THE MAP'S TIME SCRUBBER ───────────
//
// The dated snapshots the scrubber steps through. Every rule the scrubber
// promises is enforced HERE, once:
//   · a STOP is a real capture date (a `windows[]` entry from the read model).
//     No day between two captures is ever made up.
//   · ONE window per scope, per platform: the period the latest map already
//     shows. A capture of the same scope under another window (Pandora's
//     28-day rows before its 365-day ones, Amazon's 7-day rows beside its
//     28-day ones) is not a stop — two windows are never mixed on one frame.
//   · a scope with no rows in that window on a date is `null` ("not captured
//     on this date"), never an empty list that would draw as zero.
//   · a date where neither scope was captured in its window is not a stop.
// Oldest first, so the scrubber reads left to right in time.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD…' → 'Sep 20 2026'. Anything unparseable is printed as given. */
export function geoStopDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  const mo = MONTHS[Number(m[2]) - 1];
  return mo ? `${mo} ${Number(m[3])} ${m[1]}` : String(iso);
}

/** A stored period token → the length of the window it covers, in words. */
export function geoWindowWords(period) {
  const p = String(period == null ? '' : period).trim().toLowerCase();
  const m = /^(?:l|last_?)(\d+)(?:_?days?)?$/.exec(p);
  if (m) return `${Number(m[1])} days`;
  if (/^(?:lifetime|ltd|all_?time)$/.test(p)) return 'all time';
  if (p === 'ytd') return 'year to date';
  return null;
}

/**
 * The words before the date: "28 days ending", "all time as of", or — for a
 * window the store never named — "captured", which claims nothing about it.
 * Two scopes on different windows are both named rather than one hiding the
 * other.
 */
export function geoWindowLead(countryPeriod, cityPeriod, has) {
  const wc = has.country ? geoWindowWords(countryPeriod) : null;
  const wt = has.city ? geoWindowWords(cityPeriod) : null;
  const one = (w) => (!w ? 'captured' : (/days$/.test(w) ? `${w} ending` : `${w} as of`));
  if (has.country && has.city && wc !== wt) {
    return `countries ${wc || 'window not stated'} · cities ${wt || 'window not stated'}, as of`;
  }
  return one(has.country ? wc : wt);
}

const periodKey = (p) => (p == null ? '' : String(p));

function scopeRowsIn(win, scope, period) {
  const scopes = win && Array.isArray(win.scopes) ? win.scopes : [];
  const s = scopes.filter((x) => x && x.scope === scope && periodKey(x.period) === periodKey(period))[0];
  if (!s) return null;
  const rows = geoRowsOf(s, scope);
  return rows.length ? rows : null;
}

/**
 * fillUncodedCityCountries(stops) — 2026-09-25 optimize-16.
 *
 * The first Spotify capture (2026-06-08) stored every city with `code=''`, so
 * ambiguous names (Sydney, Perth, Dublin, Santiago) could not be placed. The
 * SAME account's later captures name the country for the same city + region
 * (Sydney · NSW → AU). An uncoded row takes that country only when every coded
 * sighting of that name + region across this platform's captures agrees on ONE
 * country; otherwise it stays uncoded and honestly "not on map". Nothing is
 * guessed from outside the account's own data, and values are never touched.
 */
function fillUncodedCityCountries(stops) {
  const seen = new Map();
  for (const st of stops) {
    for (const r of st.cities || []) {
      if (!r.code) continue;
      const k = `${foldName(r.name)}|${foldName(r.region)}`;
      if (!seen.has(k)) seen.set(k, new Set());
      seen.get(k).add(String(r.code).toUpperCase());
    }
  }
  for (const st of stops) {
    if (!st.cities) continue;
    st.cities = st.cities.map((r) => {
      if (r.code || !r.region) return r;
      const codes = seen.get(`${foldName(r.name)}|${foldName(r.region)}`);
      if (!codes || codes.size !== 1) return r;
      const code = [...codes][0];
      const iso = iso2Of({ code });
      return { ...r, code, countryName: iso ? displayName(iso, code) : r.countryName, countryFrom: 'later-capture' };
    });
  }
}

/**
 * buildGeoTimeline(platform) →
 * ```
 * { key, hasCountry, hasCity, countryPeriod, cityPeriod,
 *   stops: [{ capturedAt, date, lead, countries: Row[]|null, cities: Row[]|null }] }
 * ```
 * `key` names the series (platform + windows) so a remembered scrub position
 * can never be applied to a different series.
 */
export function buildGeoTimeline(platform) {
  const pk = platform && platform.platformKey ? String(platform.platformKey) : '';
  const scopes = platform && Array.isArray(platform.scopes) ? platform.scopes : [];
  const hasScope = (scope) => scopes.some((x) => x && x.scope === scope);
  const want = {
    country: hasScope('country') ? geoScope(platform, 'country').period : undefined,
    city: hasScope('city') ? geoScope(platform, 'city').period : undefined,
  };
  const windows = platform && Array.isArray(platform.windows) ? platform.windows : [];
  const seen = new Set();
  const stops = [];
  for (const w of windows) {
    const at = w && w.capturedAt ? String(w.capturedAt) : null;
    if (!at || seen.has(at)) continue;
    seen.add(at);
    const countries = want.country !== undefined ? scopeRowsIn(w, 'country', want.country) : null;
    const cities = want.city !== undefined ? scopeRowsIn(w, 'city', want.city) : null;
    if (!countries && !cities) continue;
    stops.push({
      capturedAt: at,
      date: geoStopDate(at),
      lead: geoWindowLead(want.country, want.city, { country: !!countries, city: !!cities }),
      countries,
      cities,
    });
  }
  stops.sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0));
  fillUncodedCityCountries(stops);
  return {
    key: [pk, periodKey(want.country), periodKey(want.city)].join('|'),
    hasCountry: want.country !== undefined,
    hasCity: want.city !== undefined,
    countryPeriod: want.country === undefined ? null : want.country,
    cityPeriod: want.city === undefined ? null : want.city,
    stops,
  };
}

// ── 2b · S9 §3A.4 — GEO MOVEMENT (a MODE of the Where instrument) ───────────
//
// The audit's rules bind verbatim and are enforced HERE, once, so no view can
// bend them:
//   · a delta compares the SAME platform + SAME scope + SAME place only. Two
//     places are the same place when their row key matches (ISO for a country,
//     the city's own name AND region for a city) — never by rank, never by
//     position.
//   · the capture gap between the two dates is carried on the result so the
//     view can print it. A movement figure with no gap stated is a figure
//     pretending two captures were adjacent in time.
//   · a place present in only ONE of the two windows has NO delta. It is
//     returned in `unpaired` with which side it was missing from — never a
//     delta against an implied zero (H-3: absent is not 0).
//
// `windows[]` arrives newest-first from the read model (ORDER BY captured_at
// DESC), so [0] is the latest capture and [1] its predecessor.

/**
 * The row identity two captures are matched on.
 *
 * AB2-8: a CITY is keyed by name AND region. A bare city name pairs Portland
 * (Oregon) with Portland (Maine) and prints the difference between two
 * different places as one place's movement — the exact "same place only" rule
 * this file enforces, broken by the key it enforces it with. `region` is
 * dropped from the key only when the row does not carry one, which keys the row
 * the old way rather than inventing a region for it.
 *
 * This is deliberately NOT the view's `geoRowKey`. That key is the map↔list
 * LINK key and must stay byte-identical to the one the geo-map derives (city
 * name only, because that is how the map keys its dots). Two keys, two jobs:
 * one links a row to a dot, this one decides whether two captures describe the
 * same place.
 */
export function geoMovementKey(row, scope) {
  if (!row) return '';
  if (scope === 'city') {
    return [row.name, row.region]
      .filter(Boolean)
      .map((s) => String(s).trim().toLowerCase())
      .join('|');
  }
  return String(row.code || row.name || '').trim().toLowerCase();
}

/**
 * buildGeoMovement(platform, scope) →
 * ```
 * { available, reason, fromDate, toDate, gapDays,
 *   rows:     [{ code, name, region, value, prior, delta, activePct }],  // paired only
 *   unpaired: [{ code, name, value, side: 'new'|'gone' }] }
 * ```
 * `available:false` carries the typed `reason` the section prints; it never
 * degrades into an empty list that would read as "nothing moved".
 */
export function buildGeoMovement(platform, scope) {
  const windows = platform && Array.isArray(platform.windows) ? platform.windows : [];
  if (windows.length < 2) {
    return {
      available: false,
      reason: windows.length === 1
        ? 'Only one capture is stored for this platform — there is nothing earlier to compare it against.'
        : 'No capture windows are stored for this platform.',
      fromDate: null, toDate: null, gapDays: null, rows: [], unpaired: [],
    };
  }
  const latest = windows[0];
  const prior = windows[1];
  const nowRows = geoScope(latest, scope).rows;
  const wasRows = geoScope(prior, scope).rows;
  const toDate = latest.capturedAt ? String(latest.capturedAt) : null;
  const fromDate = prior.capturedAt ? String(prior.capturedAt) : null;
  const ti = dayIndex(toDate);
  const fi = dayIndex(fromDate);
  const gapDays = ti != null && fi != null ? ti - fi : null;

  if (!nowRows.length && !wasRows.length) {
    return {
      available: false,
      reason: `Neither capture carried any ${scope} rows.`,
      fromDate, toDate, gapDays, rows: [], unpaired: [],
    };
  }

  const wasBy = new Map();
  for (const r of wasRows) {
    const k = geoMovementKey(r, scope);
    if (k && !wasBy.has(k)) wasBy.set(k, r);
  }
  const seen = new Set();
  const rows = [];
  const unpaired = [];
  for (const r of nowRows) {
    const k = geoMovementKey(r, scope);
    seen.add(k);
    const was = k ? wasBy.get(k) : null;
    if (!was || was.value == null || r.value == null) {
      unpaired.push({ code: r.code, name: r.name, value: r.value, side: 'new' });
      continue;
    }
    rows.push({
      code: r.code,
      name: r.name,
      region: r.region,
      countryName: r.countryName || null,
      activePct: r.activePct,
      value: r.value,
      prior: was.value,
      delta: r.value - was.value,
    });
  }
  for (const r of wasRows) {
    const k = geoMovementKey(r, scope);
    if (!seen.has(k)) unpaired.push({ code: r.code, name: r.name, value: r.value, side: 'gone' });
  }
  rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  if (!rows.length) {
    return {
      available: false,
      reason: `No ${scope} appears in both captures, so no movement can be measured.`,
      fromDate, toDate, gapDays, rows: [], unpaired,
    };
  }
  return { available: true, reason: null, fromDate, toDate, gapDays, rows, unpaired };
}

// ── 2c · S9 §3A.2/.3/.5/.6 — THE FOUR SINGLE-PURPOSE LEGS ───────────────────
//
// Each is its own read, each degrades on its own, and NONE of them is merged
// with another here (E-9: one read, many doors — the pooling belongs to the
// read model, not to this file).

/** Spotify super listeners (B4). Single-platform by construction. */
async function loadSuperListeners(accountId) {
  const a = api();
  const load = a && a.v2 && a.v2.spotifySuperListeners && a.v2.spotifySuperListeners.load;
  if (typeof load !== 'function') return { unread: true };
  try {
    const vm = await load(accountId, { rangeDays: 365 });
    if (!vm || typeof vm !== 'object') return { unread: true };
    return {
      unread: !vm.generatedAt,
      connected: vm.connected !== false,
      points: (Array.isArray(vm.points) ? vm.points : [])
        .map((p) => ({ date: p && p.date ? String(p.date) : null, value: num(p && p.value) }))
        .filter((p) => p.date && p.value != null),
      gaps: Array.isArray(vm.gaps) ? vm.gaps.length : 0,
      // 2026-09-24 optimize-16 (audR) — the read model's `latest` is a point
      // `{ date, value, source }`, not a number; `num()` of the object was
      // always null, so the view silently fell back to the last drawn point.
      // A bare number (older payloads) still reads.
      latest: vm.latest != null
        ? num(typeof vm.latest === 'object' ? vm.latest.value : vm.latest)
        : null,
      coverage: vm.coverage || null,
    };
  } catch (_) {
    return { unread: true };
  }
}

/** Twitch presence (B2). Current state + raw dated points; never a trend. */
async function loadTwitch(accountId) {
  const a = api();
  const load = a && a.v2 && a.v2.twitchPresence && a.v2.twitchPresence.load;
  if (typeof load !== 'function') return { unread: true };
  try {
    const vm = await load(accountId, null);
    if (!vm || typeof vm !== 'object') return { unread: true };
    return {
      unread: !vm.generatedAt,
      connected: vm.connected !== false,
      current: vm.current || null,
      viewerPoints: (Array.isArray(vm.viewerPoints) ? vm.viewerPoints : []).map((p) => ({
        capturedAt: p && p.capturedAt ? String(p.capturedAt) : null,
        // An offline capture is viewers:null (absence), never 0.
        viewers: p && p.viewers == null ? null : num(p.viewers),
        isLive: p ? !!p.isLive : false,
      })).filter((p) => p.capturedAt),
      liveDays: (Array.isArray(vm.liveDays) ? vm.liveDays : []).map((d) => ({
        date: d && d.date ? String(d.date) : null,
        isLive: d ? !!d.isLive : false,
      })).filter((d) => d.date),
      basis: vm.basis || null,
    };
  } catch (_) {
    return { unread: true };
  }
}

/**
 * Acquisition source mix over time (`loadSources` + CC-7 windows).
 *
 * SHARE OF MEASURED MIX ONLY. `audience_sources.percentage` is a share of the
 * platform's own measured breakdown; there is no compatible listener TOTAL
 * stored beside it, so nothing here may be turned into a volume. The adapter
 * therefore returns percentages and their window-over-window change, and the
 * view labels them as shares — the audit rule, carried verbatim.
 */
async function loadSourceMix(accountId) {
  const a = api();
  const load = a && a.v2 && a.v2.sources && a.v2.sources.load;
  if (typeof load !== 'function') return { unread: true, platforms: [] };
  let vm = null;
  try {
    vm = await load(accountId, { includeWindows: true, windowLimit: 26 });
  } catch (_) {
    return { unread: true, platforms: [] };
  }
  const plats = vm && Array.isArray(vm.platforms) ? vm.platforms : null;
  if (!plats) return { unread: true, platforms: [] };
  return {
    unread: false,
    platforms: plats.map((p) => {
      // Oldest-first: a mix read left-to-right is a mix read forward in time.
      const windows = (Array.isArray(p.windows) ? p.windows : [])
        .map((w) => ({
          capturedAt: w && w.capturedAt ? String(w.capturedAt) : null,
          sourceOrigin: w && w.sourceOrigin ? String(w.sourceOrigin) : null,
          segments: (Array.isArray(w.segments) ? w.segments : [])
            .map((s) => ({ source: s && s.source ? String(s.source) : '', pct: num(s && s.pct) }))
            .filter((s) => s.source && s.pct != null),
        }))
        .filter((w) => w.capturedAt && w.segments.length)
        .sort((x, y) => (x.capturedAt < y.capturedAt ? -1 : x.capturedAt > y.capturedAt ? 1 : 0));
      const last = windows.length ? windows[windows.length - 1] : null;
      const prev = windows.length > 1 ? windows[windows.length - 2] : null;
      const prevBy = new Map(prev ? prev.segments.map((s) => [s.source, s.pct]) : []);
      const change = last ? last.segments.map((s) => ({
        source: s.source,
        pct: s.pct,
        // null = this source had no measured share in the prior window. NOT a
        // fall from zero: the source simply was not in that breakdown.
        deltaPts: prevBy.has(s.source) ? Math.round((s.pct - prevBy.get(s.source)) * 10) / 10 : null,
      })) : [];
      // AB2-13: THE OTHER UNPAIRED SIDE. `change` only walks the LATEST
      // window's segments, so a source measured in the prior window and absent
      // from the latest vanished from the section entirely — the reader saw a
      // key that silently lost a row. Geo movement already returns both
      // unpaired sides ('new' and 'gone'); this is the same fact for a source
      // mix. It is NOT a fall to 0%: absent from a breakdown is not a measured
      // zero share, so only the prior share is carried.
      const lastBy = new Set(last ? last.segments.map((s) => s.source) : []);
      const gone = last && prev
        ? prev.segments.filter((s) => !lastBy.has(s.source))
          .map((s) => ({ source: s.source, priorPct: s.pct }))
        : [];
      return {
        platformKey: p && p.platformKey ? String(p.platformKey) : null,
        sourceOrigin: p && p.sourceOrigin ? String(p.sourceOrigin) : null,
        windows,
        change,
        gone,
        fromDate: prev ? prev.capturedAt : null,
        toDate: last ? last.capturedAt : null,
      };
    }).filter((p) => p.platformKey && p.windows.length),
  };
}

/**
 * Comment intelligence (`v2.commentsIntel.load`).
 *
 * `{ depth: true }` (S9 U6-B, commit eca22e2d) is opted into here so the
 * response carries `depthByPlatform` — the per-platform, week-bucketed
 * liked/replied share the read model computes server-side. It is genuinely
 * opt-in on the read model (the base shape is byte-identical without the
 * flag), so this adapter always asks for it: the What-they-say section always
 * wants both halves of this one read, never a second round trip.
 */
async function loadComments(accountId) {
  const a = api();
  const load = a && a.v2 && a.v2.commentsIntel && a.v2.commentsIntel.load;
  if (typeof load !== 'function') return { unread: true };
  let vm = null;
  try {
    vm = await load(accountId, { windowDays: 365, depth: true });
  } catch (_) {
    return { unread: true };
  }
  if (!vm || typeof vm !== 'object') return { unread: true };
  return {
    unread: false,
    // Per-platform, NEVER pooled — each entry keeps its own dateBasis and its
    // own weeks, mirroring replyStats' "coverage varies by platform" honesty
    // at week granularity. A platform absent here simply has no depth-over-
    // time to state (it is not synthesized from `volume`/`topComments`).
    depthByPlatform: (Array.isArray(vm.depthByPlatform) ? vm.depthByPlatform : []).map((p) => ({
      platform: p && p.platform ? String(p.platform) : null,
      // Honest default: an unrecognized/missing basis is treated as the
      // stricter 'captured-fallback' rather than silently claiming 'posted'.
      dateBasis: p && p.dateBasis === 'posted' ? 'posted' : 'captured-fallback',
      weeks: (Array.isArray(p && p.weeks) ? p.weeks : []).map((w) => ({
        weekStart: w && w.weekStart ? String(w.weekStart) : null,
        comments: num(w && w.comments),
        withLikes: num(w && w.withLikes),
        // AB2-3: the share's own denominator travels with it. `likedShare` is
        // `withLikes / likesMeasured` — comments whose like count was never
        // captured are NOT in the denominator, and a week where nothing was
        // measured carries a null share rather than a fabricated 0%.
        likesMeasured: num(w && w.likesMeasured),
        likedShare: typeof (w && w.likedShare) === 'number' ? w.likedShare : null,
        withReplies: num(w && w.withReplies),
        repliesMeasured: num(w && w.repliesMeasured),
        repliedShare: typeof (w && w.repliedShare) === 'number' ? w.repliedShare : null,
      })).filter((w) => w.weekStart),
    })).filter((p) => p.platform),
    volume: (Array.isArray(vm.volume) ? vm.volume : [])
      .map((v) => ({ date: v && v.date ? String(v.date) : null, count: num(v && v.count) }))
      .filter((v) => v.date && v.count != null),
    topComments: (Array.isArray(vm.topComments) ? vm.topComments : []).map((c) => ({
      id: c && c.id != null ? String(c.id) : null,
      platform: c && c.platform ? String(c.platform) : null,
      author: c && c.author ? String(c.author) : null,
      text: c && c.text ? String(c.text) : '',
      likes: c && c.likes == null ? null : num(c.likes),
      replies: c && c.replies == null ? null : num(c.replies),
      postedAt: c && c.postedAt ? String(c.postedAt) : null,
    })),
    repeatCommenters: (Array.isArray(vm.repeatCommenters) ? vm.repeatCommenters : []).map((r) => ({
      author: r && r.author ? String(r.author) : '',
      count: num(r && r.count),
      platforms: Array.isArray(r && r.platforms) ? r.platforms.map(String) : [],
      lastSeen: r && r.lastSeen ? String(r.lastSeen) : null,
    })).filter((r) => r.author),
    replyStats: vm.replyStats && typeof vm.replyStats === 'object'
      ? {
        withReplies: num(vm.replyStats.withReplies),
        totalWithReplyData: num(vm.replyStats.totalWithReplyData),
        note: vm.replyStats.note ? String(vm.replyStats.note) : null,
      }
      : null,
    totals: vm.totals && typeof vm.totals === 'object'
      ? { comments: num(vm.totals.comments), postsWithComments: num(vm.totals.postsWithComments) }
      : null,
    // w2a1 (u26) — "Questions from fans" and "Regulars", by the read model's
    // stated rules (comment-intel-read-model.js). null = the read model did
    // not answer them (an older main process): the view says so.
    questions: normalizeQuestions(vm.questions),
    regulars: normalizeRegulars(vm.regulars),
  };
}

/** A number, or null for a missing cell — `Number(null)` is 0, and a missing
 *  reading is never 0 (absent ≠ zero). */
function nnum(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  return num(v);
}

function normalizeUndated(list) {
  return (Array.isArray(list) ? list : [])
    .map((u) => ({
      platformKey: u && u.platformKey ? String(u.platformKey) : null,
      comments: nnum(u && u.comments),
      dated: nnum(u && u.dated) || 0,
    }))
    .filter((u) => u.platformKey);
}

function normalizeQuestions(q) {
  if (!q || typeof q !== 'object') return null;
  return {
    days: nnum(q.days),
    from: q.from ? String(q.from) : null,
    to: q.to ? String(q.to) : null,
    scanned: nnum(q.scanned),
    matched: nnum(q.matched),
    rows: (Array.isArray(q.rows) ? q.rows : []).map((r) => ({
      id: r && r.id != null ? String(r.id) : null,
      platformKey: r && r.platformKey ? String(r.platformKey) : null,
      author: r && r.author ? String(r.author) : null,
      text: r && r.text ? String(r.text) : '',
      // null = likes never measured: ranked last by the read model, never 0.
      likes: r && r.likes == null ? null : nnum(r.likes),
      postedAt: r && r.postedAt ? String(r.postedAt) : null,
      postId: r && r.postId != null ? String(r.postId) : null,
      postCaption: r && r.postCaption ? String(r.postCaption) : null,
      postType: r && r.postType ? String(r.postType) : null,
    })).filter((r) => r.platformKey && r.text),
    undatedPlatforms: normalizeUndated(q.undatedPlatforms),
  };
}

function normalizeRegulars(g) {
  if (!g || typeof g !== 'object') return null;
  return {
    days: nnum(g.days),
    minPosts: nnum(g.minPosts),
    from: g.from ? String(g.from) : null,
    to: g.to ? String(g.to) : null,
    people: nnum(g.people),
    more: nnum(g.more) || 0,
    rows: (Array.isArray(g.rows) ? g.rows : []).map((r) => ({
      author: r && r.author ? String(r.author) : '',
      posts: nnum(r && r.posts),
      comments: nnum(r && r.comments),
      platforms: Array.isArray(r && r.platforms) ? r.platforms.map(String) : [],
      lastSeen: r && r.lastSeen ? String(r.lastSeen) : null,
    })).filter((r) => r.author && r.posts != null),
    undatedPlatforms: normalizeUndated(g.undatedPlatforms),
  };
}

/**
 * normalizeReadings(raw) → the readings leg (audience-read-model.js
 * loadAudienceReadings) with every number checked and every null kept.
 * `{ unread: true }` when the leg did not arrive.
 */
export function normalizeReadings(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.series)) return { unread: true };
  const pts = (list) => (Array.isArray(list) ? list : []).map((p) => ({
    date: p && p.date ? String(p.date).slice(0, 10) : null,
    at: p && p.at ? String(p.at) : null,
    followers: nnum(p && p.followers),
    source: p && typeof p.source === 'string' && p.source ? p.source : null,
    displayed: nnum(p && p.displayed),
    monthlyListeners: nnum(p && p.monthlyListeners),
    listeners: nnum(p && p.listeners),
    window: p && typeof p.window === 'string' && p.window ? p.window : null,
    origin: p && typeof p.origin === 'string' && p.origin ? p.origin : null,
    // D18: the cell's followers column carries an active value correction.
    ...(p && typeof p.correctedMetrics === 'string' && p.correctedMetrics.split(',').includes('followers') ? { corrected: true } : {}),
  })).filter((p) => p.date);
  return {
    unread: false,
    anchor: raw.anchor ? String(raw.anchor).slice(0, 10) : null,
    accounts: (Array.isArray(raw.accounts) ? raw.accounts : []).map((a) => ({
      platformKey: a && a.platformKey ? String(a.platformKey) : null,
      basePlatform: a && a.basePlatform ? String(a.basePlatform) : null,
      username: a && a.username ? String(a.username) : null,
      persona: a && a.persona ? String(a.persona) : null,
      personaPrimary: a ? a.personaPrimary === true : false,
      enabled: !(a && a.enabled === false),
    })).filter((a) => a.platformKey),
    series: raw.series.map((s) => ({
      platformKey: s && s.platformKey ? String(s.platformKey) : null,
      basePlatform: s && s.basePlatform ? String(s.basePlatform) : null,
      points: pts(s && s.points),
    })).filter((s) => s.platformKey),
    posts: (Array.isArray(raw.posts) ? raw.posts : []).map((p) => ({
      id: p && p.id != null ? String(p.id) : null,
      platformKey: p && p.platformKey ? String(p.platformKey) : null,
      publishedAt: p && p.publishedAt ? String(p.publishedAt) : null,
      type: p && p.type ? String(p.type) : null,
      caption: p && p.caption ? String(p.caption) : null,
      figure: p && p.figure && nnum(p.figure.n) != null
        ? { n: nnum(p.figure.n), noun: p.figure.noun ? String(p.figure.noun) : null, asOf: p.figure.asOf ? String(p.figure.asOf) : null }
        : null,
      // The same remote-CDN cover every other post surface carries (Content
      // grid's sa-cover scheme) — must cross the media:cover proxy, never a
      // raw hotlink (CSP blocks it). data: URLs render inline.
      cover: p && p.cover && typeof p.cover === 'string' ? String(p.cover) : null,
    })).filter((p) => p.id && p.platformKey && p.publishedAt),
    zip: (Array.isArray(raw.zip) ? raw.zip : []).map((z) => ({
      platformKey: z && z.platformKey ? String(z.platformKey) : null,
      period: z && z.period ? String(z.period) : null,
      capturedAt: z && z.capturedAt ? String(z.capturedAt).slice(0, 10) : null,
      captures: nnum(z && z.captures),
      areas: (Array.isArray(z && z.areas) ? z.areas : [])
        .map((a) => ({ zip: a && a.zip ? String(a.zip) : null, value: nnum(a && a.value) }))
        .filter((a) => a.zip && a.value != null),
    })).filter((z) => z.platformKey && z.capturedAt),
    songs: (Array.isArray(raw.songs) ? raw.songs : []).map((g) => ({
      releaseId: g && g.releaseId ? String(g.releaseId) : null,
      title: g && g.title ? String(g.title) : null,
      platformKey: g && g.platformKey ? String(g.platformKey) : null,
      period: g && g.period ? String(g.period) : null,
      captures: (Array.isArray(g && g.captures) ? g.captures : [])
        .map((c) => ({ capturedAt: c && c.capturedAt ? String(c.capturedAt).slice(0, 10) : null, countries: nnum(c && c.countries) }))
        .filter((c) => c.capturedAt),
      latest: g && g.latest ? { capturedAt: String(g.latest.capturedAt || '').slice(0, 10), countries: nnum(g.latest.countries) } : null,
      shown: g && g.shown ? {
        capturedAt: String(g.shown.capturedAt || '').slice(0, 10),
        rows: (Array.isArray(g.shown.rows) ? g.shown.rows : []).map((r) => {
          const id = countryIdentity(r && r.code != null ? String(r.code) : null, r && r.name != null ? String(r.name) : '');
          return { code: id.code, name: id.name, value: nnum(r && r.value) };
        }).filter((r) => r.value != null),
      } : null,
    })).filter((g) => g.releaseId && g.platformKey && g.shown && g.shown.rows.length),
  };
}

/**
 * Latest follower PROVENANCE TIER per platform, from the dashboard read model.
 *
 * H-1's glyph needs a tier per figure. This leg supplies the LATEST-capture
 * tier the orientation door and the legend badge each account's row with. The
 * PER-DAY tier (one mark per point on the Growth line) is now a SEPARATE,
 * SEPARATELY-live leg: `data:history`'s `followerSeries.points[]` gained a
 * `source` field per point (S9 micro-unit, commit eca22e2d) and
 * `loadFollowerAccounts` above reads it straight through via
 * `seriesPoints(p.followerSeries, { withSource: true })`. The two legs stay
 * independent on purpose — a broken dashboard read must not blank the Growth
 * line's per-point marks, and a broken history read must not blank the
 * orientation door's latest-tier pills.
 */
async function loadFollowerTiers(accountId) {
  const a = api();
  const load = a && a.v2 && a.v2.dashboard && a.v2.dashboard.load;
  if (typeof load !== 'function') return { unread: true, byPlatformKey: {} };
  let vm = null;
  try {
    // release-18 insights: the only dashboard read that asks for (and pays
    // for) the long trends — every other caller leaves them unread.
    vm = await load(accountId, { longTrends: true });
  } catch (_) {
    return { unread: true, byPlatformKey: {} };
  }
  const cards = vm && Array.isArray(vm.platformCards) ? vm.platformCards : null;
  if (!cards) return { unread: true, byPlatformKey: {} };
  const byPlatformKey = {};
  for (const c of cards) {
    // S9 live-QA M2 defect 2 — READ THE FIELD THE READ MODEL ACTUALLY EMITS.
    // `dashboard.load()`'s cards name the compound key `platform` (see
    // electron/v2/read-models/dashboard-read-model.js — `platform:
    // pRow.platform_key`, `basePlatform: pRow.base_platform`); there is no
    // `platformKey` on a card. Keying off `platformKey` therefore skipped
    // EVERY card, so this whole leg returned an empty map and the census read
    // "tier not recorded" for all 26 accounts while the store held 309 exact /
    // 136 og_likes / 20 rounded rows. `platformKey` is kept as a fallback so a
    // future rename of the read-model field cannot silently blank this again.
    const key = (c && (c.platform || c.platformKey)) || null;
    if (!key) continue;
    byPlatformKey[String(key)] = {
      // null = legacy row with no recorded provenance. Never defaulted to a
      // tier name: "we did not record it" is not "it was rounded".
      source: c.followersSource ? String(c.followersSource) : null,
      graphError: !!c.followersGraphError,
      capturedAt: c.scrapedAt ? String(c.scrapedAt).slice(0, 10) : null,
    };
  }
  // release-18 insights: the same dashboard read carries the additive long
  // trends (90-day vs 365-day averages); passed through verbatim, null = unread.
  const longTrends = vm && vm.longTrends && typeof vm.longTrends === 'object' ? vm.longTrends : null;
  return { unread: false, byPlatformKey, longTrends };
}

/**
 * loadExploreAudienceVM(accountId) → the Audience segment's whole payload.
 *
 * ```
 * {
 *   unread: boolean,          // the demographics/geo channel is absent or threw
 *   historyUnread: boolean,   // the follower-series read failed on its own
 *   accounts: [{ platformKey, basePlatform, label, username, who, kind,
 *                series, latest, delta90, windowChange, persona }],
 *   personaMap: { byPlatformKey, names } | null,   // null = unread
 *   demographics: [{ platformKey, capturedAt, source, gender, age,
 *                    segments, audienceChange }],   // audienceChange: counts only, pct null
 *   geo:          [{ platformKey, capturedAt, source, countries, cities,
 *                    movement: { country: MovementVM, city: MovementVM },
 *                    windowCount, unitWord, countryPartial, cityPartial,
 *                    timeline: GeoTimelineVM (buildGeoTimeline — Map I) }],
 *   capability:   [{ platformKey, demographics, geoCountry, geoCity,
 *                    geoCountryPartial, geoCityPartial }],
 *   geoSources:   { countries: string[], cities: string[] } | null,
 *   // S9 U6 legs — each independent, each with its own `unread`:
 *   superListeners: { unread, connected, points, gaps, latest, coverage },
 *   twitch:         { unread, connected, current, viewerPoints, liveDays, basis },
 *   sourceMix:      { unread, platforms: [{ platformKey, windows, change, fromDate, toDate }] },
 *   comments:       { unread, volume, topComments, repeatCommenters, replyStats, totals,
 *                      depthByPlatform: [{ platform, dateBasis, weeks: [{ weekStart, comments,
 *                        withLikes, likesMeasured, likedShare, withReplies, repliesMeasured,
 *                        repliedShare }] }] },   // *Share null = never measured, not 0%
 *   tiers:          { unread, byPlatformKey: { [key]: { source, graphError, capturedAt } } },
 * }
 * ```
 *
 * ── TWO S9 §3A ASKS THAT WERE BACKEND GAPS, NOW LIVE ────────────────────────
 * Both were recorded as typed-absence contracts in earlier S9 units and have
 * since shipped (S9 micro-unit, commit eca22e2d) — this adapter now reads
 * both rather than stating their absence:
 *
 *  1. PER-DAY follower provenance tier (§3A.2's tier marks). `follow.source`
 *     per point, read via `loadFollowerAccounts`'s `withSource: true` above.
 *  2. COMMENT DEPTH OVER TIME (§3A.5's weekly liked/replied share).
 *     `comments.depthByPlatform`, read via `loadComments`'s `{ depth: true }`
 *     above — per-platform, NEVER pooled across services, week-bucketed
 *     server-side (this adapter does no bucketing of its own).
 *
 * Independent legs, each degrading alone (the same posture audience-adapter
 * .js's own `loadAudienceVM` takes): a broken follower read must not blank
 * the gender panel, and a rejected pooled call must not blank the follower
 * chart.
 *
 * The `capability` map is what makes the gender panel honest in BOTH
 * directions: H-12 (a platform that does not provide gender is OMITTED from
 * the reported rows and listed under "not available" with its own reason) and
 * H-3 (a platform that DOES provide it but has no capture renders the gap).
 */
let _audReadsInFlight = 0;
/**
 * True while an audience read is in flight. The Audience page shows its
 * loading skeleton rather than the "has not been read" notice for that time
 * (owner, 2026-10-12: the notice flashed on every first visit).
 */
export function audienceReadInFlight() {
  return _audReadsInFlight > 0;
}

export async function loadExploreAudienceVM(accountId) {
  if (!accountId) return null;
  _audReadsInFlight += 1;
  try {
    return await _loadExploreAudienceVM(accountId);
  } finally {
    _audReadsInFlight -= 1;
  }
}

async function _loadExploreAudienceVM(accountId) {
  const a = api();
  const audLoad = a && a.v2 && a.v2.audience && a.v2.audience.load;

  const [hist, personaMap, audRes, superListeners, twitch, sourceMix, comments, tiers, hiddenSpans] = await Promise.all([
    loadFollowerAccounts(accountId),
    loadPersonaMap(accountId),
    (typeof audLoad === 'function'
      // S9 U6 · includeWindows is what makes the Where instrument's MOVEMENT
      // mode a real read rather than a renderer invention: the same read, the
      // same places, one more capture window to difference against.
      // Map I (2026-09-24 optimize-16): windowLimit 52 (~a year of weekly
      // captures) so the map's time scrubber reaches back past the read
      // model's default 26 windows. Same read, same channel.
      // 2026-09-25 optimize-16 w2a1 (u26): `readings: true` adds the raw
      // readings leg (audience-read-model.js loadAudienceReadings) on
      // `pooled.readings` — Rule W, usual, jumps and the Listeners tiles are
      // judged from it with the renderer twins (adapters/_shared/**).
      ? audLoad(accountId, {
        pooled: true, includeWindows: true, windowLimit: 52, readings: true,
      }).catch(() => null)
      : Promise.resolve(null)),
    loadSuperListeners(accountId),
    loadTwitch(accountId),
    loadSourceMix(accountId),
    loadComments(accountId),
    loadFollowerTiers(accountId),
    loadHiddenSpans(accountId).catch(() => []),
  ]);

  const byKey = (personaMap && personaMap.byPlatformKey) || {};
  const accounts = hist.accounts.map((acc) => ({
    ...acc,
    // A record with NO persona gets the explicit bucket, never `null` silently
    // filtered out of every chip (U-53 acceptance (b)).
    persona: Object.prototype.hasOwnProperty.call(byKey, acc.platformKey)
      ? byKey[acc.platformKey] : NOPERSONA,
  }));

  const legs = {
    superListeners, twitch, sourceMix, comments, tiers,
    hiddenSpans: Array.isArray(hiddenSpans) ? hiddenSpans : [],
    // w2a1 (u26) — the raw readings leg; `unread` when the audience read (or
    // its opt-in leg) did not land. Never an empty list standing in for it.
    readings: normalizeReadings(audRes && audRes.pooled ? audRes.pooled.readings : null),
  };

  if (!audRes || typeof audRes !== 'object') {
    return {
      unread: typeof audLoad === 'function',
      historyUnread: !!hist.unread,
      accounts,
      personaMap,
      demographics: [],
      geo: [],
      capability: [],
      geoSources: null,
      ...legs,
    };
  }

  const demoPlats = audRes.demographics && Array.isArray(audRes.demographics.platforms)
    ? audRes.demographics.platforms : [];
  const geoPlats = audRes.geo && Array.isArray(audRes.geo.platforms)
    ? audRes.geo.platforms : [];
  const capRows = audRes.pooled && audRes.pooled.capability
    && Array.isArray(audRes.pooled.capability.platforms)
    ? audRes.pooled.capability.platforms : [];
  const capability = capRows.map((c) => ({
    platformKey: c && c.platformKey ? String(c.platformKey) : null,
    demographics: c && c.demographics ? String(c.demographics) : null,
    geoCountry: c && c.geoCountry ? String(c.geoCountry) : null,
    geoCity: c && c.geoCity ? String(c.geoCity) : null,
    // 2026-09-24 optimize-16 (U5 item 39) — partial coverage (Pandora's US-only
    // ZIP3 prefixes, Amazon's partial cities) was stripped here; carried now so
    // the Where section can state it per platform.
    geoCountryPartial: !!(c && c.geoCountryPartial),
    geoCityPartial: !!(c && c.geoCityPartial),
  })).filter((c) => c.platformKey);
  const capByBase = new Map(capability.map((c) => [capabilityBase(c.platformKey), c]));
  const pooledGeo = audRes.pooled && audRes.pooled.geo ? audRes.pooled.geo : null;

  return {
    unread: false,
    historyUnread: !!hist.unread,
    accounts,
    personaMap,
    demographics: demoPlats.map((p) => ({
      platformKey: p && p.platformKey ? String(p.platformKey) : null,
      capturedAt: p && p.capturedAt ? String(p.capturedAt) : null,
      source: p && p.source ? String(p.source) : null,
      gender: genderOf(p),
      age: ageOf(p),
      segments: segmentsOf(p),
      audienceChange: audienceChangeOf(p),
      // w2a1 (u26) — the stored capture windows, oldest first, each read with
      // the SAME dimension readers as the latest window (Who over time).
      windows: (Array.isArray(p && p.windows) ? p.windows : [])
        .map((w) => ({
          capturedAt: w && w.capturedAt ? String(w.capturedAt) : null,
          gender: genderOf(w),
          age: ageOf(w),
          audienceChange: audienceChangeOf(w),
          segments: segmentsOf(w),
        }))
        .filter((w) => w.capturedAt)
        .sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0)),
    })).filter((p) => p.platformKey),
    geo: geoPlats.map((p) => ({
      platformKey: p && p.platformKey ? String(p.platformKey) : null,
      capturedAt: p && p.capturedAt ? String(p.capturedAt) : null,
      source: p && p.source ? String(p.source) : null,
      countries: geoScope(p, 'country'),
      cities: geoScope(p, 'city'),
      // CC-7 windows, newest-first, carried RAW so the movement builder is the
      // only place two captures are ever differenced.
      movement: {
        country: buildGeoMovement(p, 'country'),
        city: buildGeoMovement(p, 'city'),
      },
      windowCount: Array.isArray(p && p.windows) ? p.windows.length : 0,
      // Map I — the dated snapshots the map's time scrubber steps through.
      timeline: buildGeoTimeline(p),
      unitWord: geoUnitWord(p && p.platformKey),
      countryPartial: !!((capByBase.get(capabilityBase(p && p.platformKey)) || {}).geoCountryPartial),
      cityPartial: !!((capByBase.get(capabilityBase(p && p.platformKey)) || {}).geoCityPartial),
    })).filter((p) => p.platformKey),
    capability,
    // Which platforms fed the pooled country / city lists (read-model bases).
    // null = the pooled geo leg did not land, which is not "no sources".
    geoSources: pooledGeo
      ? {
        countries: Array.isArray(pooledGeo.countrySources) ? pooledGeo.countrySources.map(String) : [],
        cities: Array.isArray(pooledGeo.citySources) ? pooledGeo.citySources.map(String) : [],
      }
      : null,
    ...legs,
  };
}

// ════════════════════════════════════════════════════════════════════════════
// 2026-09-25 optimize-16 w2a1 (u26) — THE 1.6 AUDIENCE PAGE MODEL
// (DESIGN-1.6 §5.5; the truth layer is adapters/_shared/**, never re-derived)
// ════════════════════════════════════════════════════════════════════════════
//
// buildAudiencePage(aud, { persona, windowDays, now }) → one model for the
// seven sections the view draws, in the page's order:
//   growing   Rule W per account (usual.js via passport.js compareFor), the
//             one `usual`, jump cards (jumpModel + K23 timing), group rows
//             with the LABELLED orientation total for followers + subscribers
//             of one name (never across names, never for streaming);
//   listeners windowed readings only (a stored window_label), the Pandora
//             data check, stale tiles for gauges whose last capture is old;
//   overTime  one typed kernel series per account (components/chart-kernel.js
//             draws it), grouped like Growing?;
//   who       one service's capture windows (age shares, listener movement,
//             gender) and the stale second service as a warning;
//   say       the read model's questions and regulars, with the platforms
//             left out named.
// PURE: no DOM, no fetch, no clock (`now` comes from the caller). Every number
// is a stored reading or a primitive's output; nothing here is typed in.

import {
  buildPassport, compareKind, markUntaggedRounded, hasNumber, compareFor,
} from './_shared/passport.js';
import { jumpModel } from './_shared/passport.js';
import { audienceChange } from './_shared/audience-change.js';
import { stepFor } from './_shared/usual.js';
import { fmtCount, fmtWindow, APPROX, THIN } from '../lib/passport-format.js';

const APPROX_MARK = APPROX + THIN;

/** Bases whose follower count belongs to the whole artist (streaming). */
export const AUD_STREAM_BASES = Object.freeze(['spotify', 'youtubemusic', 'amazon', 'amazonmusic', 'soundcloud', 'deezer', 'applemusic', 'apple', 'pandora']);
/** Handles printed with "@" (the weekly brief's rule, AT_HANDLES). */
const AUD_AT_HANDLES = new Set(['instagram', 'tiktok', 'twitch', 'youtube']);
/** Display rounding each platform is known to use (weekly brief AUDIENCE_ROUNDING). */
export const AUD_ROUNDING = Object.freeze({ youtube: 'sig3', youtubemusic: 'k_display' });
/** A source a count used to be read from, in its own noun (kernel `sourceNouns`). */
// 'unknown' is the legacy store's "source not recorded": its readings are the
// same measure from an older reader, so the chart names that stretch only as
// "earlier" (the panel footer says what it means, with its date).
export const AUD_SOURCE_NOUNS = Object.freeze({ og_likes: 'page likes', unknown: 'earlier' });
/** The Window menu (§5.5): days, or null for All. 90 days is the default. */
export const AUD_WINDOWS = Object.freeze([
  Object.freeze({ id: '7', days: 7, label: '7 days' }),
  Object.freeze({ id: '28', days: 28, label: '28 days' }),
  Object.freeze({ id: '90', days: 90, label: '90 days' }),
  Object.freeze({ id: '365', days: 365, label: '12 months' }),
  Object.freeze({ id: 'all', days: null, label: 'All' }),
]);
export const AUD_DEFAULT_WINDOW = '90';
/** Collector cadence used to grade "Getting old" / "Stale" (weekly captures). */
const AUD_EXPECTED_DAYS = 7;
/** A gauge whose newest reading is this much older than the artist's newest
 *  capture is a STALE tile (muted, "last captured …"). */
const AUD_STALE_TILE_DAYS = 30;
/** Readings further apart than this are a gap (§4.9, the kernel's rule). */
const AUD_GAP_DAYS = 10;

function audBase(key) {
  const b = String(key || '').toLowerCase().replace(/_\d+$/, '');
  return b === 'applemusic' ? 'applemusic' : b;
}

function audDay(iso) {
  const t = Date.parse(`${String(iso || '').slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / DAY_MS) : null;
}

function audIso(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function audAddDays(iso, n) {
  const d = audDay(iso);
  return d == null ? null : audIso(d + n);
}

function audHandle(username, base) {
  const raw = username == null ? '' : String(username).trim();
  if (!raw || /[/:?=\s]/.test(raw)) return null;
  return AUD_AT_HANDLES.has(base) ? `@${raw.replace(/^@+/, '')}` : raw.replace(/^@+/, '');
}

/** The Window menu entry for an id (unknown → the default). */
export function audWindowOf(id) {
  return AUD_WINDOWS.find((w) => w.id === String(id)) || AUD_WINDOWS.find((w) => w.id === AUD_DEFAULT_WINDOW);
}

/**
 * audWindowRange(anchor, windowId, earliest) → { from, to, days, label, id }.
 * `All` starts at the earliest reading on record (never a made-up start).
 */
export function audWindowRange(anchor, windowId, earliest = null) {
  const w = audWindowOf(windowId);
  if (!anchor) return { from: null, to: null, days: w.days, label: w.label, id: w.id };
  const from = w.days == null ? (earliest || anchor) : audAddDays(anchor, -w.days);
  return { from, to: anchor, days: w.days, label: w.label, id: w.id };
}

function readingPoints(series, streaming = false) {
  return (series && Array.isArray(series.points) ? series.points : [])
    // A streaming service's follower count of 0 or less is a failed read
    // (trends-read-model.js _followerValue), never a real 0.
    .filter((p) => p.followers != null && (!streaming || p.followers > 0))
    .map((p) => ({ date: p.date, at: p.at, value: p.followers, source: p.source, ...(p.corrected ? { corrected: true } : {}) }));
}

/** Readings of ONE account's follower series marked with their rounding. */
function markedPoints(points, rounding) {
  const marked = markUntaggedRounded(points, points);
  return marked.map((q) => {
    const known = stepFor(q.value, rounding);
    const rounded = q.source === 'rounded' || (Number(q.step) > 0) || known > 0;
    return { ...q, step: Math.max(Number(q.step) || 0, known || 0), rounded };
  });
}

/**
 * The account rows of the page: one per enabled account that is either a
 * social account (a persona's) or a streaming service with a follower count.
 */
function audienceAccounts(aud) {
  const r = aud && aud.readings;
  if (!r || r.unread) return [];
  const seriesBy = new Map((r.series || []).map((s) => [s.platformKey, s]));
  const out = [];
  for (const a of r.accounts || []) {
    if (!a.enabled) continue;
    const base = audBase(a.basePlatform || a.platformKey);
    const streaming = AUD_STREAM_BASES.indexOf(base) >= 0;
    const s = seriesBy.get(a.platformKey) || null;
    const pts = readingPoints(s, streaming);
    // A streaming service without a follower count lives in Listeners only.
    if (streaming && !pts.length) continue;
    // A social account with no follower reading at all is still a row: it
    // says it has no history (absent ≠ 0), it is never dropped silently.
    out.push({
      platformKey: a.platformKey,
      base,
      streaming,
      persona: streaming ? null : (a.persona || null),
      handle: audHandle(a.username, base),
      measure: base === 'youtube' || base === 'youtubemusic' ? 'subscribers' : 'followers',
      rounding: AUD_ROUNDING[base] || null,
      points: pts,
    });
  }
  // A streaming service captured from its for-Artists dashboard has readings
  // but no connected-account row (Amazon Music): it is still the artist's
  // service, so its follower count is a row in the streaming group.
  const listed = new Set(out.map((a) => a.platformKey));
  for (const s of r.series || []) {
    if (listed.has(s.platformKey)) continue;
    const base = audBase(s.basePlatform || s.platformKey);
    if (AUD_STREAM_BASES.indexOf(base) < 0) continue;
    const pts = readingPoints(s, true);
    if (!pts.length) continue;
    out.push({
      platformKey: s.platformKey, base, streaming: true, persona: null, handle: null,
      measure: base === 'youtubemusic' ? 'subscribers' : 'followers',
      rounding: AUD_ROUNDING[base] || null, points: pts,
    });
  }
  return out;
}

function audPostsFor(aud, platformKey) {
  const r = aud && aud.readings;
  if (!r || r.unread) return [];
  return (r.posts || []).filter((p) => p.platformKey === platformKey).map((p) => ({
    id: p.id, publishedAt: p.publishedAt, type: p.type, caption: p.caption, figure: p.figure, cover: p.cover,
  }));
}

/** The name groups of the page: personas (by size) then streaming. */
function audGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.streaming ? ' streaming' : (row.persona ? `p:${row.persona}` : ' none');
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        kind: row.streaming ? 'streaming' : (row.persona ? 'persona' : 'unnamed'),
        name: row.streaming ? 'Streaming services' : (row.persona || 'No name set'),
        rows: [],
      });
    }
    groups.get(key).rows.push(row);
  }
  const size = (g) => g.rows.reduce((n, x) => n + (hasNumber(x.passport) ? x.passport.value.n : 0), 0);
  const list = Array.from(groups.values());
  for (const g of list) {
    g.rows.sort((x, y) => (hasNumber(y.passport) ? y.passport.value.n : -1) - (hasNumber(x.passport) ? x.passport.value.n : -1));
  }
  const rank = (g) => (g.kind === 'persona' ? 0 : g.kind === 'unnamed' ? 1 : 2);
  return list.sort((a, b) => (rank(a) - rank(b)) || (size(b) - size(a)) || (a.name < b.name ? -1 : 1));
}

/**
 * The LABELLED orientation total (§1.1, §5.5) for ONE name's accounts:
 * followers + subscribers only, every member named, the ones with no reading
 * named as left out. Always carries "≈": the same person on two platforms is
 * counted twice, so it is an orientation, not a headcount.
 */
function orientationTotal(group) {
  if (group.kind !== 'persona' || group.rows.length < 2) return null;
  const members = [];
  const leftOut = [];
  let n = 0;
  const nouns = [];
  for (const row of group.rows) {
    const p = row.passport;
    const label = [row.handle || row.platformName, row.platformName].filter(Boolean);
    if (!hasNumber(p)) { leftOut.push({ platformKey: row.platformKey, label: label[0] || row.platformKey }); continue; }
    n += p.value.n;
    const noun = p.metric && p.metric.noun ? p.metric.noun : row.measure;
    if (nouns.indexOf(noun) < 0) nouns.push(noun);
    members.push({
      platformKey: row.platformKey, handle: row.handle, platformName: row.platformName,
      n: p.value.n, noun, asOf: p.asOf ? p.asOf.dataDate : null, rounded: !!(p.exact && p.exact.mark === 'rounded'),
    });
  }
  if (members.length < 2) return null;
  return { n, nouns, members, leftOut, words: nouns.join(' + ') };
}

function modeInterval(rows) {
  const counts = new Map();
  for (const row of rows) {
    const c = row.passport && row.passport.compare;
    if (!c || !c.sameSource || !c.from || !c.to) continue;
    const k = `${c.from.date}>${c.to.date}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = null;
  for (const [k, n] of counts) if (!best || n > best.n || (n === best.n && k > best.k)) best = { k, n };
  if (!best) return null;
  const [from, to] = best.k.split('>');
  return { from, to, days: audDay(to) - audDay(from), rows: best.n };
}

/**
 * The change over the Window (§5.5 "90 days" column): same source only
 * (audienceChange, first same-source reading inside the window). ≈ when either
 * end is a rounded reading.
 */
function windowChange90(row, range) {
  const days = range.days == null ? null : range.days;
  const ch = audienceChange(row.points, {
    measure: row.measure, windowDays: days, endDate: range.to, platformKey: row.platformKey,
  });
  if (!ch) return null;
  const endRounded = (q, qs) => !!q && (q.source === 'rounded'
    || stepFor(q.value, row.rounding) > 0
    || qs.some((m) => m.date === q.date && m.rounded));
  const marked = markedPoints(row.points, row.rounding);
  return {
    ok: !!ch.ok,
    reason: ch.reason || null,
    change: ch.ok ? ch.change : null,
    from: ch.from ? { date: ch.from.date, n: ch.from.value } : null,
    to: ch.to ? { date: ch.to.date, n: ch.to.value } : null,
    sourceChanged: !!ch.sourceChanged,
    rounded: !!ch.ok && (endRounded(ch.from, marked) || endRounded(ch.to, marked)),
  };
}

/** Kernel series input for one account (chart-kernel defineSeries). */
function kernelSeriesFor(row, range, noun) {
  const marked = markedPoints(row.points, row.rounding);
  const pts = marked
    .filter((q) => (!range.from || q.date >= range.from) && (!range.to || q.date <= range.to))
    .map((q) => ({
      t: q.date,
      v: q.value,
      // The source FAMILY, never the raw tag (DESIGN-1.6 §10, fix round
      // 2026-09-25 optimize-16 w2a1): a collector that starts stamping
      // 'exact' on readings it used to leave untagged has not changed what it
      // counts, so untagged and 'exact' are one lane ('captured') and the
      // kernel draws no ↻ break at the seam. Every other recorded tag
      // ('og_likes', 'unknown', …) stays its own family, exactly as the
      // Growing? comparison (adapters/_shared/audience-change.js) rules it.
      source: sourceFamily(q),
      exact: q.rounded ? 'rounded' : null,
      step: q.step > 0 ? q.step : null,
      capturedAt: q.at || null,
    }));
  return {
    id: row.platformKey,
    label: row.handle || row.platformName,
    noun,
    platform: row.platformKey,
    metricKind: 'level',
    expectedDays: AUD_EXPECTED_DAYS,
    step: row.rounding ? null : null,
    sourceNouns: AUD_SOURCE_NOUNS,
    points: pts,
  };
}

// The weekly strip behind "Within the usual range" (owner-approved round 4,
// 2026-09-27): the same Rule W comparison, run at each of the last 12 week
// ends. A week counts as read only when a reading lands on its end or up to
// 3 days before it; an unread week is a GAP (never 0, never "usual").
const AUD_STRIP_WEEKS = 12;
const AUD_STRIP_SLACK_DAYS = 3;

/**
 * weeklyStrip(points, { anchor, rounding, platform, kind }) → [{ end, read,
 *   delta, unusual (true|false|null), rounded, sameSource }] oldest first.
 * Every delta is the Rule W change ending on that week's reading; a week whose
 * comparison crosses a change of measure is read but has no delta.
 */
export function weeklyStrip(points, { anchor, rounding = null, platform = null, kind = 'audience' } = {}) {
  const out = [];
  if (!anchor || !Array.isArray(points) || !points.length) return out;
  for (let i = AUD_STRIP_WEEKS - 1; i >= 0; i -= 1) {
    const end = audAddDays(anchor, -7 * i);
    const upTo = points.filter((p) => p.date <= end);
    const last = upTo.length ? upTo[upTo.length - 1] : null;
    const read = !!last && audDay(end) - audDay(last.date) <= AUD_STRIP_SLACK_DAYS;
    let c = null;
    if (read && upTo.length > 1) {
      try { c = compareFor(upTo, { kind, rounding, platform, endDate: end }); } catch (_) { c = null; }
    }
    const ok = !!(c && c.sameSource && c.to && String(c.to.date).slice(0, 10) === String(last.date).slice(0, 10) && c.delta != null);
    out.push({
      end,
      read,
      delta: ok ? c.delta : null,
      unusual: ok && c.unusual != null ? c.unusual === true : null,
      rounded: !!(ok && c.rounded),
      sameSource: ok,
    });
  }
  return out;
}

/**
 * buildGrowing(aud, { persona, windowId, now }) → the Growing? model.
 *   { state: 'ok'|'unread'|'empty', anchor, interval, counts, unusual[],
 *     groups: [{ key, kind, name, count, orientation, rows: [row] }],
 *     jumps: [jumpModel], range }
 *   row: { platformKey, base, handle, platformName, measure, passport,
 *          kind (deltaChip state), jump, ownInterval, window: windowChange90,
 *          spark: kernel series input, switchText }
 */
export function buildGrowing(aud, { persona = 'all', windowId = AUD_DEFAULT_WINDOW, now = null } = {}) {
  const r = aud && aud.readings;
  if (!r || r.unread) return { state: 'unread', groups: [], jumps: [] };
  const anchor = r.anchor;
  const all = audienceAccounts(aud);
  if (!anchor || !all.length) return { state: 'empty', anchor, groups: [], jumps: [] };
  const earliest = all.reduce((m, a) => (a.points.length && (!m || a.points[0].date < m) ? a.points[0].date : m), null);
  const range = audWindowRange(anchor, windowId, earliest);
  const rows = [];
  for (const acc of all) {
    if (persona !== 'all' && !acc.streaming && (acc.persona || NOPERSONA) !== persona) continue;
    const upTo = acc.points.filter((p) => p.date <= anchor);
    const newest = upTo.length ? upTo[upTo.length - 1] : null;
    const platformName = platformAccountLabel({ platformKey: acc.base, basePlatform: acc.base });
    const passport = buildPassport({
      kind: acc.measure,
      platform: acc.platformKey,
      platformKey: acc.platformKey,
      handle: acc.handle,
      persona: acc.persona,
      scope: 'account',
      value: newest ? newest.value : null,
      absentReason: newest ? null : 'not_captured_yet',
      source: newest ? newest.source : null,
      corrected: !!(newest && newest.corrected),
      dataDate: newest ? newest.date : null,
      capturedAt: newest ? newest.at : null,
      now,
      expectedDays: AUD_EXPECTED_DAYS,
      rounding: acc.rounding,
      points: upTo.length ? upTo : null,
      compareOpts: { endDate: anchor, rounding: acc.rounding },
    });
    const c = passport.compare;
    const kind = compareKind(passport);
    const noun = passport.metric && passport.metric.noun ? passport.metric.noun : acc.measure;
    const row = {
      platformKey: acc.platformKey,
      base: acc.base,
      streaming: acc.streaming,
      persona: acc.persona,
      handle: acc.handle,
      platformName,
      measure: acc.measure,
      noun,
      passport,
      kind,
      jump: !!(c && c.jump === true),
      window: upTo.length ? windowChange90({ ...acc, points: upTo }, range) : null,
      spark: upTo.length ? kernelSeriesFor(acc, range, noun) : null,
      switchText: null,
      points: acc.points,
      rounding: acc.rounding,
    };
    if (kind === 'not_comparable' && c && c.otherBase) {
      row.switchText = { noun: c.otherBase.noun || 'another measure', n: c.otherBase.n, date: c.otherBase.date, to: noun };
    }
    rows.push(row);
  }
  const interval = modeInterval(rows);
  for (const row of rows) {
    const c = row.passport.compare;
    row.ownInterval = !!(c && c.sameSource && c.from && c.to && interval
      && (c.from.date !== interval.from || c.to.date !== interval.to));
  }
  const groups = audGroups(rows).map((g) => ({
    ...g,
    count: g.rows.length,
    orientation: orientationTotal(g),
  }));
  const counts = { up: 0, down: 0, flat: 0, notComparable: 0, tooNew: 0, total: rows.length };
  for (const row of rows) {
    if (row.kind === 'up') counts.up += 1;
    else if (row.kind === 'down') counts.down += 1;
    else if (row.kind === 'same' || row.kind === 'unmeasurable') counts.flat += 1;
    else if (row.kind === 'not_comparable') counts.notComparable += 1;
    else counts.tooNew += 1;
  }
  const jumps = [];
  for (const row of rows) {
    if (!row.jump) continue;
    const m = jumpModel({
      passport: row.passport,
      points: row.points.filter((p) => p.date <= anchor),
      posts: audPostsFor(aud, row.platformKey),
      compareOpts: { endDate: anchor, rounding: row.rounding },
      platform: row.platformKey,
    });
    if (m) jumps.push({ ...m, platformKey: row.platformKey });
  }
  const unusual = rows.filter((row) => row.passport.compare && row.passport.compare.unusual === true && row.kind !== 'not_comparable')
    .map((row) => ({ platformKey: row.platformKey, handle: row.handle, platformName: row.platformName, delta: row.passport.compare.delta, rounded: !!row.passport.compare.rounded, jump: row.jump }));
  const notComparableNames = rows.filter((row) => row.kind === 'not_comparable').map((row) => row.platformName);
  // Round 4 (owner-approved 2026-09-27): the page leads with the jumps, then
  // every other account with ANY unusual week in the strip, then "Within the
  // usual range" — only accounts where EVERY judged week was usual (at least
  // one judged, none unusual). What fits neither is named, never dropped.
  const unusualRows = [];
  const calmRows = [];
  const leftOutRows = [];
  for (const row of rows) {
    row.weeks = weeklyStrip(row.points.filter((p) => p.date <= anchor), {
      anchor, rounding: row.rounding, platform: row.platformKey,
    });
    const judged = row.weeks.filter((w) => w.unusual != null);
    const anyUnusual = judged.some((w) => w.unusual === true)
      || !!(row.passport.compare && row.passport.compare.unusual === true);
    row.unusualWeeks = row.weeks.filter((w) => w.unusual === true).length;
    row.unreadWeeks = row.weeks.filter((w) => !w.read).length;
    if (row.jump) continue;
    if (row.kind === 'not_comparable') leftOutRows.push({ row, why: 'basis' });
    else if (anyUnusual) unusualRows.push(row);
    else if (judged.length) calmRows.push(row);
    else leftOutRows.push({ row, why: row.passport.compare ? 'unjudged' : 'unread' });
  }
  return {
    state: 'ok', anchor, range, interval, counts, unusual, notComparableNames, groups, jumps, rows,
    unusualRows, calmRows, leftOutRows,
  };
}

// ── Listeners (§5.5 item 2) ─────────────────────────────────────────────────

const LISTENER_NAMES = Object.freeze({
  spotify: 'Spotify monthly listeners',
  amazon: 'Amazon Music listeners',
  amazonmusic: 'Amazon Music listeners',
  pandora: 'Pandora listeners',
  applemusic: 'Apple Music listeners',
  apple: 'Apple Music listeners',
  soundcloud: 'SoundCloud listeners',
  youtubemusic: 'YouTube Music listeners',
  deezer: 'Deezer listeners',
});

/** Stored window labels → { days, label } (only a stored label may say N days, §10). */
export function listenerWindow(label) {
  const s = String(label || '').trim().toLowerCase();
  const m = /^(?:l|last_?)(\d+)(?:_?days?)?$/.exec(s);
  if (!m) return null;
  const days = Number(m[1]);
  return days > 0 ? { days, label: `Last ${days} days`, token: label } : null;
}

function listenerReadings(series) {
  return (series && Array.isArray(series.points) ? series.points : [])
    .map((p) => ({
      date: p.date,
      at: p.at,
      value: p.monthlyListeners != null ? p.monthlyListeners : p.listeners,
      window: p.window,
      origin: p.origin,
    }))
    // A stored 0 or less is a failed read, never a real gauge (usual.js
    // prepareReadings drops it the same way for rolling series).
    .filter((p) => p.value != null && p.value > 0);
}

/**
 * The Pandora data check (§5.5). This app's Pandora reader takes the listener
 * figure from Pandora's 28-day view (capture/shapers/pandora.js
 * `monthlyListeners: l28Listeners.total`) while the stored window label on
 * the same row reads the capture's other window ('l365') — so the window a
 * Pandora listener reading carries may be wrong, and the tile says so instead
 * of comparing it. The same capture's ZIP-area plays are named beside it
 * (plays, never listeners: the ZIP3 rows are the Streams metric).
 */
function pandoraCheck(aud, reading) {
  if (!reading || !/^l(?:ast_?)?365/.test(String(reading.window || '').toLowerCase())) return null;
  const r = aud && aud.readings;
  const z = r && Array.isArray(r.zip)
    ? r.zip.find((x) => audBase(x.platformKey) === 'pandora' && x.capturedAt === reading.date) : null;
  return {
    reading: reading.value,
    date: reading.date,
    storedWindow: reading.window,
    zipPlays: z ? z.areas.reduce((n, a) => n + a.value, 0) : null,
    zipAreas: z ? z.areas.length : null,
  };
}

/**
 * buildListeners(aud, { now }) → { state, anchor, tiles: [tile] }
 *   tile: { platformKey, name, stale, passport, window, points (windowed),
 *           leftOut: { n, from, lo, hi } | null, check (Pandora) | null,
 *           spark, lastCaptured, origin }
 */
export function buildListeners(aud, { now = null } = {}) {
  const r = aud && aud.readings;
  if (!r || r.unread) return { state: 'unread', tiles: [] };
  const anchor = r.anchor;
  const tiles = [];
  for (const s of r.series || []) {
    const base = audBase(s.basePlatform || s.platformKey);
    if (!LISTENER_NAMES[base]) continue;
    const all = listenerReadings(s);
    if (!all.length) continue;
    const windowed = all.filter((p) => listenerWindow(p.window));
    const newestAny = all[all.length - 1];
    const staleDays = anchor ? audDay(anchor) - audDay(newestAny.date) : null;
    if (!windowed.length) {
      // No recorded window: shown only as a muted STALE tile when it has not
      // been captured for a while (a spreadsheet-era gauge); a current reading
      // without a window is never drawn as a windowed figure.
      if (staleDays == null || staleDays < AUD_STALE_TILE_DAYS) continue;
      const passport = buildPassport({
        kind: 'monthly_listeners', platform: s.platformKey, platformKey: s.platformKey,
        value: newestAny.value, dataDate: newestAny.date, capturedAt: newestAny.at, now,
        expectedDays: AUD_EXPECTED_DAYS, lane: newestAny.origin === 'workbook-backfill' ? 'import' : null,
        method: newestAny.origin === 'workbook-backfill' ? 'spreadsheet' : null,
      });
      tiles.push({
        platformKey: s.platformKey, base, name: LISTENER_NAMES[base], stale: true, passport,
        lastCaptured: newestAny.date, origin: newestAny.origin, window: null, points: [], spark: null,
        leftOut: null, check: null,
      });
      continue;
    }
    const newest = windowed[windowed.length - 1];
    const win = listenerWindow(newest.window);
    // One window per tile: readings under another stored window are never on
    // the same line (a window change is a break, §4.9).
    const same = windowed.filter((p) => p.window === newest.window);
    const check = base === 'pandora' ? pandoraCheck(aud, newest) : null;
    const kind = win.days === 7 ? 'listeners_7d' : win.days === 365 ? 'listeners_365d'
      : win.days === 28 ? (base === 'spotify' ? 'monthly_listeners_28d' : 'listeners_28d') : 'monthly_listeners';
    const passport = buildPassport({
      // A reading whose stored window is in doubt (the Pandora check) claims
      // no window at all: "Window not recorded" rather than a wrong one.
      kind: check ? 'monthly_listeners' : kind,
      windowLabel: check ? null : newest.window,
      platform: s.platformKey,
      platformKey: s.platformKey,
      value: newest.value,
      dataDate: newest.date,
      capturedAt: newest.at,
      now,
      expectedDays: AUD_EXPECTED_DAYS,
      // A reading the data check disputes carries no comparison line (§5.5).
      points: check ? null : same.map((p) => ({ date: p.date, at: p.at, value: p.value, window: p.window })),
      compareOpts: { kind: 'rolling', endDate: anchor },
    });
    const firstWindowed = same[0].date;
    const before = all.filter((p) => p.date < firstWindowed && !listenerWindow(p.window));
    const sparkFrom = audAddDays(newest.date, -84);
    const recentLeft = before.filter((p) => p.date >= sparkFrom);
    // Readings far outside the windowed range (under half its low, over twice
    // its high) are named: they are a different window, not a trend.
    const wLo = Math.min(...same.map((p) => p.value));
    const wHi = Math.max(...same.map((p) => p.value));
    const odd = recentLeft.filter((p) => p.value < wLo / 2 || p.value > wHi * 2);
    const leftOut = before.length ? {
      n: before.length,
      from: firstWindowed,
      recent: recentLeft.length,
      lo: recentLeft.length ? Math.min(...recentLeft.map((p) => p.value)) : null,
      hi: recentLeft.length ? Math.max(...recentLeft.map((p) => p.value)) : null,
      odd: odd.length ? { n: odd.length, lo: Math.min(...odd.map((p) => p.value)), hi: Math.max(...odd.map((p) => p.value)) } : null,
    } : null;
    tiles.push({
      platformKey: s.platformKey,
      base,
      name: LISTENER_NAMES[base],
      stale: false,
      passport,
      window: win,
      points: same,
      leftOut,
      check,
      lastCaptured: newest.date,
      origin: newest.origin,
      spark: {
        id: `ml-${s.platformKey}`,
        label: LISTENER_NAMES[base],
        noun: 'listeners',
        platform: s.platformKey,
        metricKind: win.days === 28 ? 'rolling:28d' : (win.days === 7 ? 'rolling:7d' : (win.days === 365 ? 'rolling:365d' : 'rolling')),
        points: same.map((p) => ({ t: p.date, v: p.value, window: p.window, capturedAt: p.at })),
      },
      sparkWindow: { from: sparkFrom, to: newest.date },
    });
  }
  const order = ['spotify', 'amazon', 'amazonmusic', 'pandora', 'youtubemusic', 'deezer', 'applemusic', 'apple', 'soundcloud'];
  tiles.sort((a, b) => (Number(a.stale) - Number(b.stale)) || (order.indexOf(a.base) - order.indexOf(b.base)));
  return { state: tiles.length ? 'ok' : 'empty', anchor, tiles };
}

// ── Followers over time (§5.5 item 3) ───────────────────────────────────────

/**
 * buildOverTime(growing) → { state, range, groups: [{ key, kind, name, panels }] }
 *   panel: { platformKey, handle, platformName, noun, passport, window,
 *            series (kernel input over the Window), switched, hollow, gaps }
 * Built from the SAME rows as Growing? (one account list, one grouping).
 */
export function buildOverTime(growing, { hiddenSpans = [] } = {}) {
  if (!growing || growing.state !== 'ok') return { state: growing ? growing.state : 'unread', groups: [] };
  const range = growing.range;
  // w2a1i (2026-09-25, 1.5 G-FB): points inside an owner's hidden span for
  // that exact account are left out of the chart (display only; the stored
  // readings are untouched) and the panel footer says so.
  const hid = (row) => dropHiddenSpans(row.spark.points, hiddenSpans, row.platformKey);
  const groups = growing.groups.map((g) => ({
    key: g.key,
    kind: g.kind,
    name: g.name,
    count: g.count,
    panels: g.rows.filter((row) => row.spark && hid(row).points.length).map((row) => {
      const kept = hid(row);
      const pts = kept.points;
      const series = kept.dropped ? { ...row.spark, points: pts } : row.spark;
      const hollow = pts.filter((p) => p.exact === 'rounded').length;
      const sources = new Set(pts.map((p) => p.source));
      const gaps = [];
      for (let i = 1; i < pts.length; i += 1) {
        const d = audDay(pts[i].t) - audDay(pts[i - 1].t);
        if (d > AUD_GAP_DAYS) gaps.push({ from: pts[i - 1].t, to: pts[i].t, days: d });
      }
      return {
        platformKey: row.platformKey,
        handle: row.handle,
        platformName: row.platformName,
        noun: row.noun,
        passport: row.passport,
        window: row.window,
        series,
        readings: pts.length,
        hiddenDropped: kept.dropped,
        hiddenNote: kept.dropped ? hiddenSpanNote(hiddenSpans, row.platformKey, (a, b) => fmtWindow(a, b)) : '',
        hollow,
        allRounded: hollow > 0 && hollow === pts.length,
        switched: sources.size > 1 && pts.some((p) => AUD_SOURCE_NOUNS[p.source]),
        // The noun of the stretch before a source switch ("page likes"), for
        // the panel footer; the kernel draws that stretch muted.
        switchNoun: (() => {
          const first = pts.find((p) => AUD_SOURCE_NOUNS[p.source]);
          return sources.size > 1 && first ? AUD_SOURCE_NOUNS[first.source] : null;
        })(),
        switchSource: (() => {
          const first = pts.find((p) => AUD_SOURCE_NOUNS[p.source]);
          return sources.size > 1 && first ? first.source : null;
        })(),
        // The first reading of the current source after the last other-source
        // reading: where the kernel's ↻ break sits.
        switchDate: (() => {
          let at = null;
          for (let i = 1; i < pts.length; i += 1) {
            if (AUD_SOURCE_NOUNS[pts[i - 1].source] && !AUD_SOURCE_NOUNS[pts[i].source]) at = pts[i].t;
          }
          return at;
        })(),
        gaps,
      };
    }),
  })).filter((g) => g.panels.length).map((g) => ({ ...g, table: overTimeTable(g) }));
  return { state: groups.length ? 'ok' : 'empty', range, groups };
}

/**
 * overTimeTable(group) → the group's "View as table" (§7: every chart has
 * one): one column per account, one row per capture date, newest first. A
 * cell is a reading only when that account has one on that date; otherwise it
 * is absent ("—"), never a zero and never the previous value carried forward.
 * A reading the platform rounded carries "≈".
 */
export function overTimeTable(group) {
  const panels = (group && group.panels) || [];
  const dates = Array.from(new Set(panels.flatMap((p) => p.series.points.map((q) => q.t)))).sort().reverse();
  const by = panels.map((p) => new Map(p.series.points.map((q) => [q.t, q])));
  return {
    caption: `${group.name}: readings by capture date`,
    columns: panels.map((p) => p.handle || p.platformName),
    rows: dates.map((d) => ({
      date: d,
      cells: by.map((m) => {
        const q = m.get(d);
        return q ? { text: `${q.exact === 'rounded' ? APPROX_MARK : ''}${fmtCount(q.v)}`, absent: false } : { text: '—', absent: true };
      }),
    })),
  };
}

// ── Who (§5.5 item 4) ───────────────────────────────────────────────────────

const AGE_LINE_COUNT = 3;
const CATEGORY_SLOTS = 6;

/** The kernel's category colour slot for a name (chart-kernel.js seriesPaint). */
function categorySlot(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % CATEGORY_SLOTS;
}

/**
 * distinctCategories(labels) → one category name per label whose kernel
 * colour slot no other label in the same chart uses: the label itself when
 * its slot is free, else the label with the fewest trailing marks that lands
 * on a free slot. A stable function of the label set (never of order within
 * a capture), so one bracket keeps its colour across renders.
 */
export function distinctCategories(labels) {
  const used = new Set();
  const out = {};
  for (const label of labels.slice().sort()) {
    let name = String(label);
    for (let k = 0; k < 24 && used.has(categorySlot(name)); k += 1) name = `${label}${'·'.repeat(k + 1)}`;
    used.add(categorySlot(name));
    out[label] = name;
  }
  return out;
}

/**
 * buildWho(aud, { anchor, range }) → the Who model for the ONE service with
 * the most capture windows (Spotify for both artists today): age-share lines
 * for the three largest brackets, listener movement lines, the latest gender
 * split with each part's range across the windows, the gaps between captures,
 * and every OTHER service's split as a stale warning when it is older than
 * 14 days behind the lead service.
 */
export function buildWho(aud, { range = null } = {}) {
  if (!aud || aud.unread) return { state: 'unread' };
  const demos = (aud.demographics || []).filter((p) => Array.isArray(p.windows) && p.windows.length);
  const withSplit = demos.filter((p) => p.windows.some((w) => (w.age && w.age.rows.length) || (w.gender && w.gender.rows.length)));
  if (!withSplit.length) return { state: 'empty', segments: segmentsList(aud) };
  const lead = withSplit.slice().sort((a, b) => (b.windows.length - a.windows.length)
    || (String(b.capturedAt) < String(a.capturedAt) ? -1 : 1))[0];
  const inRange = (w) => !range || !range.from || String(w.capturedAt).slice(0, 10) >= range.from;
  const wins = lead.windows.filter(inRange);
  const use = wins.length ? wins : lead.windows.slice(-1);
  const latest = use[use.length - 1];
  // Age: the three largest brackets at the latest capture.
  const ageLatest = latest.age ? latest.age.rows.filter((x) => x.pct != null).slice().sort((a, b) => b.pct - a.pct) : [];
  const ageKeys = ageLatest.slice(0, AGE_LINE_COUNT).map((x) => x.label);
  // One service, several lines: each line is coloured by its own name
  // (a kernel category), never by the service's single hue.
  const ageCats = distinctCategories(ageKeys);
  const ageSeries = ageKeys.map((label) => ({
    id: `age-${label}`,
    label,
    noun: 'percent of listeners',
    category: ageCats[label],
    metricKind: 'ratio',
    points: use.map((w) => {
      const row = w.age ? w.age.rows.find((x) => x.label === label) : null;
      return { t: String(w.capturedAt).slice(0, 10), v: row && row.pct != null ? row.pct : null };
    }).filter((p) => p.v != null),
  }));
  const ageFirst = ageKeys.map((label) => {
    const w = use.find((x) => x.age && x.age.rows.some((r) => r.label === label && r.pct != null));
    const row = w ? w.age.rows.find((r) => r.label === label) : null;
    return row ? { label, pct: row.pct, date: String(w.capturedAt).slice(0, 10) } : null;
  });
  const moveLatest = latest.audienceChange ? latest.audienceChange.rows : [];
  const moveCats = distinctCategories(moveLatest.map((m) => m.label));
  const moveSeries = moveLatest.map((m) => m.label).map((label) => ({
    id: `move-${label}`,
    // The kernel names a line "{label} {noun}": 'New listeners' keeps its own
    // noun ("New listeners"), 'Reactivated' and 'New active' take
    // "listeners" — never "New listeners people" (fix round 2026-09-25).
    label: String(label).replace(/\s+listeners$/i, ''),
    spotifyLabel: label,
    noun: 'listeners',
    category: moveCats[label],
    metricKind: 'rolling:28d',
    points: use.map((w) => {
      const row = w.audienceChange ? w.audienceChange.rows.find((x) => x.label === label) : null;
      return { t: String(w.capturedAt).slice(0, 10), v: row ? row.listeners : null, window: w.audienceChange ? w.audienceChange.period : null };
    }).filter((p) => p.v != null),
  })).filter((sr) => sr.points.length);
  const genderRows = latest.gender ? latest.gender.rows : [];
  const gender = genderRows.map((g) => {
    const vals = use.map((w) => (w.gender ? w.gender.rows.find((x) => x.label === g.label) : null))
      .filter((x) => x && x.pct != null).map((x) => x.pct);
    return {
      label: g.label,
      pct: g.pct,
      lo: vals.length > 1 ? Math.min(...vals) : null,
      hi: vals.length > 1 ? Math.max(...vals) : null,
    };
  });
  const gaps = [];
  for (let i = 1; i < use.length; i += 1) {
    const a = String(use[i - 1].capturedAt).slice(0, 10);
    const b = String(use[i].capturedAt).slice(0, 10);
    if (audDay(b) - audDay(a) > AUD_GAP_DAYS) gaps.push({ from: a, to: b, days: audDay(b) - audDay(a) });
  }
  const leadDay = String(latest.capturedAt).slice(0, 10);
  const stale = withSplit.filter((p) => p !== lead).map((p) => {
    const last = p.windows[p.windows.length - 1];
    const day = String(last.capturedAt).slice(0, 10);
    const lag = audDay(leadDay) - audDay(day);
    return lag > 14 ? { platformKey: p.platformKey, lastCaptured: day, lagDays: lag, capturesSince: lead.windows.filter((w) => String(w.capturedAt).slice(0, 10) > day).length } : null;
  }).filter(Boolean);
  const period = (latest.gender && latest.gender.period) || (latest.age && latest.age.period) || null;
  return {
    state: 'ok',
    platformKey: lead.platformKey,
    period,
    windowDays: listenerWindow(period) ? listenerWindow(period).days : null,
    captures: use.length,
    from: String(use[0].capturedAt).slice(0, 10),
    to: leadDay,
    ageSeries,
    ageLatest: ageLatest.slice(0, AGE_LINE_COUNT).map((x) => ({ label: x.label, pct: x.pct })),
    ageFirst,
    moveSeries,
    gender,
    gaps,
    stale,
    segments: segmentsList(aud),
  };
}

function segmentsList(aud) {
  return (aud.demographics || []).filter((p) => p.segments && p.segments.rows.length).map((p) => ({
    platformKey: p.platformKey,
    capturedAt: p.capturedAt,
    period: p.segments.period,
    rows: p.segments.rows.map((x) => ({ label: x.label, listeners: x.listeners, pct: x.pct })),
  }));
}

/**
 * geoBarScale(rows) → the value every bar in a ranked list is scaled to (§5.5
 * "bars scaled to the largest non-leading value"): the second-largest value,
 * so a dominant leader does not flatten the rest; the leader's own bar is
 * capped at full width and labelled as capped by the view. With fewer than
 * two rows, the one value.
 */
export function geoBarScale(rows) {
  const vals = (Array.isArray(rows) ? rows : []).map((r) => (r ? Number(r.value) : NaN)).filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => b - a);
  if (!vals.length) return { scale: 1, capped: false };
  if (vals.length < 2) return { scale: vals[0], capped: false };
  return { scale: vals[1], capped: vals[0] > vals[1] };
}

/**
 * longTrendsFor(aud, persona) → the dashboard's long trends for this persona.
 * The read is artist-wide (one load, the persona chips filter in the view), so
 * the persona is applied here with the same map and the same NOPERSONA bucket
 * buildGrowing uses; streaming stays (artist-level), and the posts row is
 * rebuilt from the persona's own accounts (adapters/_shared/long-trends.js).
 */
export function longTrendsFor(aud, persona = 'all') {
  const raw = aud && aud.tiers ? aud.tiers.longTrends : null;
  if (!raw || persona == null || persona === 'all') return raw || null;
  const byKey = (aud && aud.personaMap && aud.personaMap.byPlatformKey) || {};
  return scopeLongTrends(raw, {
    persona,
    personaOf: (pk) => (Object.prototype.hasOwnProperty.call(byKey, pk) ? byKey[pk] : null),
    noPersona: NOPERSONA,
  });
}

/**
 * buildAudiencePage(aud, opts) → { anchor, persona, windowId, range, scope,
 * growing, listeners, overTime, who } — the sections that need a derived model
 * (Where, How they arrive and What they say read the VM legs directly).
 */
export function buildAudiencePage(aud, { persona = 'all', windowId = AUD_DEFAULT_WINDOW, now = null } = {}) {
  const growing = buildGrowing(aud, { persona, windowId, now });
  const listeners = buildListeners(aud, { now });
  const overTime = buildOverTime(growing, { hiddenSpans: aud && Array.isArray(aud.hiddenSpans) ? aud.hiddenSpans : [] });
  const who = buildWho(aud, { range: growing.range || null });
  return {
    // release-18 insights — additive: the calm 90-day vs 365-day trend rows,
    // narrowed to the selected persona exactly like the panels above them.
    longTrends: shapeLongTrends(longTrendsFor(aud, persona)),
    anchor: growing.anchor || (aud && aud.readings && aud.readings.anchor) || null,
    persona,
    windowId: audWindowOf(windowId).id,
    range: growing.range || null,
    growing,
    listeners,
    overTime,
    who,
  };
}
