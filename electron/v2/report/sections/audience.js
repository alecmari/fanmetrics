'use strict';

// SECTION: Audience — five toggles in one section (Orientation · Growth · Who ·
// Where · What they say).
//
// E-9 IS DOING REAL WORK HERE. `loadPooled` is the read that merges demographics,
// geography and discovery into the pooled view the Audience screen renders. The
// report calls it and prints what it returns; it never re-merges the underlying
// per-platform reads, because a second merge is a second derivation and two
// merges of the same inputs are exactly how the old app got two different
// audience numbers on two screens.
//
// POOLED-FROM PROVENANCE. A pooled figure is assembled from the platforms that
// actually reported it, which is rarely all of them. That list is honesty, not
// metadata: without it a reader takes "38% aged 25-34" for the whole audience
// when it describes the two platforms that publish age at all. It ships in
// honesty.sources and as a limit.
//
// NULL BUCKETS STAY GAPS. A demographic bucket with no capture is absent, not
// zero, and the read model already encodes that; nothing here fills it in.

const { okSection, emptySection, block } = require('../section');
const {
  makeHonesty, scopeLine, source, limit, windowLimit, windowDays, periodWindow, captureDay, throughFor,
} = require('../honesty');
const { reportPlatformLabel, reportConnectionLabel } = require('../platform-labels');

const TOGGLES = Object.freeze(['orientation', 'growth', 'who', 'where', 'say']);

// ── Owner-language platform labels ───────────────────────────────────────────
//
// Each domain in this codebase keeps its own small label dict rather than
// sharing one across domains (playlisting-read-model.js's own PLATFORM_LABELS
// is the precedent, despite health-read-model.js already having a similar
// one for a different platform set) — a label map is presentation for ONE
// caller's platform vocabulary, not a shared derivation E-9 would forbid.

// 2026-09-24 optimize-16 (item 53): both label helpers now read the one
// report-wide table (../platform-labels) — the old social dict lacked
// youtubemusic and its capitalise fallback printed "Youtubemusic".
/** Streaming CAPABILITY-table platforms (spotify/apple/amazon/pandora/youtube). */
function _streamPlatformLabel(key) {
  return reportPlatformLabel(key);
}

/** Social (comment-bearing) platforms. */
function _socialPlatformLabel(key) {
  return reportPlatformLabel(key);
}

function _pickToggles(params) {
  const raw = params && Array.isArray(params.toggles) ? params.toggles : null;
  if (!raw || !raw.length) return TOGGLES.slice();
  const picked = TOGGLES.filter((t) => raw.indexOf(t) >= 0);
  return picked.length ? picked : TOGGLES.slice();
}

function serializeAudience(entry, ctx) {
  const { loadPooled } = require('../../read-models/audience-read-model');
  const { loadCommentIntel } = require('../../read-models/comment-intel-read-model');

  const toggles = _pickToggles(ctx.params);
  const pooled = loadPooled(ctx.accountId) || {};
  const wantsSay = toggles.indexOf('say') >= 0;
  // w0-4 fix round: the comment list's trailing window ends on the artist's
  // newest capture, not on the wall clock (the loader defaults to now()).
  const sayOpts = {};
  if (captureDay(ctx.captureClock)) sayOpts.now = `${captureDay(ctx.captureClock)}T23:59:59.999Z`;
  const intel = wantsSay ? (loadCommentIntel(ctx.accountId, sayOpts) || {}) : null;

  const capability = pooled.capability && typeof pooled.capability === 'object' ? pooled.capability : {};
  const pooledFrom = Array.isArray(capability.platforms) ? capability.platforms : [];

  // w0-4: the newest capture among the connections pooled, never a requested
  // window end or the wall clock.
  const pooledKeys = pooledFrom.map((p) => (typeof p === 'string' ? p : (p && p.platformKey))).filter(Boolean);
  const honesty = {
    asOf: captureDay(pooledFrom.map((p) => p && typeof p === 'object' && p.capturedAt)) || throughFor(ctx, pooledKeys),
    scope: scopeLine(ctx),
    sources: pooledFrom.length
      ? pooledFrom.map((p) => source(
        // optimize-16 item 53: a bare key prints as its connection name, not `instagram_2`.
        typeof p === 'string' ? reportConnectionLabel(p)
          : (p && (p.label || (p.platformKey && reportConnectionLabel(p.platformKey)))) || 'a connection',
        (p && p.tier) || 'capture', (p && p.capturedAt) || null))
      : [source('Connection captures', 'capture', null)],
    stale: [],
    limits: [],
    orientationTotals: [{
      label: 'Combined audience across connections',
      why: 'A person followed on two connections is counted on both — a combined figure orients, it never counts people.',
    }],
    methods: [
      'Demographic shares are pooled only from the connections that actually report them; the rest are not assumed to match.',
      'A bucket with no capture is left blank. A blank is a gap, never a zero.',
    ],
  };

  // NOT WINDOW-CAPABLE, DECLARED. `loadPooled` ignores its opts entirely: a
  // pooled audience is the LATEST capture each connection published, not a
  // measurement across a span. A period cannot narrow a snapshot, and a section
  // that quietly accepted one would imply a movement it never measured.
  const noWindow = windowLimit(ctx,
    'The audience below is each connection’s most recent capture, not a measurement across a span, so the report’s period does not narrow it.');
  if (noWindow) honesty.limits.push(noWindow);

  const blocks = [];

  // Gated on the pooled read actually having something. A connection list with
  // no reported audience is a capability map, not an orientation — printing it
  // would be a section that looks composed and says nothing.
  const hasOrientation = !!(pooled.available || pooled.discovery);
  if (hasOrientation && (toggles.indexOf('orientation') >= 0 || toggles.indexOf('growth') >= 0)) {
    blocks.push(block({
      kind: 'audience-orientation',
      title: 'Orientation',
      caption: 'Reach across connections, labelled as orientation. It is not a count of people.',
      provenance: pooledFrom.length ? `Pooled from ${pooledFrom.length} connection(s).` : 'From connection captures.',
      data: { discovery: pooled.discovery || null, capability },
    }));
  }
  if (toggles.indexOf('who') >= 0 && pooled.demographics) {
    blocks.push(block({
      kind: 'demographics',
      title: 'Who',
      caption: 'Age and gender shares from the connections that publish them.',
      provenance: 'Pooled demographic captures.',
      data: pooled.demographics,
    }));
  }
  if (toggles.indexOf('where') >= 0 && pooled.geo) {
    blocks.push(block({
      kind: 'geo-map',
      title: 'Where',
      caption: 'Places that reported audience. Places with no capture are absent, not empty.',
      provenance: 'Pooled geography captures.',
      data: pooled.geo,
    }));
  }
  if (wantsSay && intel && Array.isArray(intel.topComments) && intel.topComments.length) {
    blocks.push(block({
      kind: 'comment-list',
      title: 'What they say',
      caption: 'Comments as captured, unedited.',
      provenance: 'Same read as the comment view.',
      data: intel,
    }));
  }

  if (!blocks.length) {
    return emptySection(entry, ctx,
      'No connection has reported audience detail for this scope yet, so there is nothing to describe.',
      honesty);
  }

  if (pooledFrom.length) {
    honesty.limits.push(limit('connections pooled', pooledFrom.length, null,
      'Only connections that publish audience detail are pooled; the others are not assumed to match.'));
  }
  if (toggles.length < TOGGLES.length) {
    honesty.limits.push(limit('audience views', toggles.length, TOGGLES.length,
      'This report prints the audience views that were chosen for it.'));
  }

  // The pooled geo read returns countries and cities separately; both are
  // places for bridge purposes (a city named here and in a release's geography
  // is a genuinely shared subject).
  const places = pooled.geo
    ? [...(Array.isArray(pooled.geo.countries) ? pooled.geo.countries : []),
      ...(Array.isArray(pooled.geo.cities) ? pooled.geo.cities : [])]
    : [];

  return okSection(entry, ctx, {
    headline: {
      sentence: pooledFrom.length > 1
        ? `The audience below is pooled from the ${pooledFrom.length} connections that report it.`
        : (pooledFrom.length === 1
          ? 'The audience below comes from the one connection that reports it.'
          : 'The audience below is pooled from the connections that report it.'),
      figure: pooledFrom.length || null,
      unit: 'connections',
      basis: 'count',
    },
    blocks,
    entities: {
      platformKeys: pooledFrom.map((p) => (typeof p === 'string' ? p : (p && p.platformKey))).filter(Boolean),
      placeIds: places.map((p) => p && p.name).filter(Boolean),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── Where listeners moved (audience.geo-movement) ───────────────────────────
//
// Server-side reproduction of explore-audience-adapter.js's buildGeoMovement()
// (renderer/social/adapters/explore-audience-adapter.js:493-562) — the ONLY
// place this window[0]-vs-window[1] differencing already happens in the tree.
// Same rules, ported verbatim (the block's own backend-gap note in
// renderer/social/screens/explore/report/blocks.js asks for exactly this):
//   · a delta compares the SAME platform + SAME scope + SAME place only, keyed
//     by ISO code (country) or name+region (city — the adapter's AB2-8 fix for
//     "Portland, Oregon" vs "Portland, Maine");
//   · a place present in only ONE of the two windows carries NO delta — it is
//     reported in `unpaired` with which side it was missing from, never a
//     delta against an implied zero;
//   · fewer than two stored capture windows for a platform is `available:
//     false` with a typed `reason`, never an empty list that reads as
//     "nothing moved".
//
// STREAMING IS ARTIST-LEVEL (CLAUDE.md). `loadAudienceGeo` covers only the
// streaming CAPABILITY-table platforms (spotify/apple/amazon/pandora/youtube
// — audience-read-model.js's own CAPABILITY map) and takes no personaId, so
// this section prints the artist scope line even under a persona filter,
// matching every section in streaming.js.

const _GEO_SCOPES = Object.freeze([
  { scope: 'country', label: 'Country' },
  { scope: 'city', label: 'City' },
]);

function _num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

// A window's `scopes[]` is keyed by scope|period (audience-read-model.js's
// buildGeoScopes) — a single window CAN carry more than one period for the
// same scope (Amazon has landed both `last_7_days` and `last_28_days` rows
// on the same capture in the wild). Returns every scope-entry for `scope`,
// never just the first, so a caller can select — or match — by period rather
// than accidentally grabbing whichever period happened to sort first.
function _windowScopeEntries(windowObj, scope) {
  const scopes = windowObj && Array.isArray(windowObj.scopes) ? windowObj.scopes : [];
  return scopes.filter((x) => x && x.scope === scope);
}

function _rowsFromScopeEntry(scopeEntry) {
  const entries = scopeEntry && Array.isArray(scopeEntry.entries) ? scopeEntry.entries : [];
  return entries.map((e) => ({
    code: e && e.code != null ? String(e.code) : null,
    name: e && e.name != null ? String(e.name) : '',
    region: e && e.region != null ? String(e.region) : null,
    value: _num(e && e.listeners),
    activePct: e && e.activePct == null ? null : _num(e.activePct),
  })).filter((r) => r.value != null).sort((a, b) => b.value - a.value);
}

/** Same identity rule buildGeoMovement's `geoMovementKey` enforces: a city is
 *  keyed by name AND region so two same-named cities never pair. */
function _geoMovementKey(row, scope) {
  if (!row) return '';
  if (scope === 'city') {
    return [row.name, row.region].filter(Boolean).map((s) => String(s).trim().toLowerCase()).join('|');
  }
  return String(row.code || row.name || '').trim().toLowerCase();
}

// W7: whole-day gap between the two compared capture instants — the SAME
// arithmetic the adapter's `dayIndex`-based `gapDays` performs
// (explore-audience-adapter.js's buildGeoMovement), reproduced here rather
// than imported since that file is renderer-only. Kept local/minimal for the
// same reason this file's other small ported helpers stay local.
function _geoGapDays(fromDate, toDate) {
  if (!fromDate || !toDate) return null;
  const fi = Date.parse(`${String(fromDate).slice(0, 10)}T00:00:00Z`);
  const ti = Date.parse(`${String(toDate).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(fi) || !Number.isFinite(ti)) return null;
  return Math.round((ti - fi) / 86400000);
}

function _buildGeoMovement(platform, scope) {
  const windows = platform && Array.isArray(platform.windows) ? platform.windows : [];
  if (windows.length < 2) {
    return {
      available: false,
      reason: windows.length === 1
        ? 'Only one capture is stored for this platform — there is nothing earlier to compare it against.'
        : 'No capture windows are stored for this platform.',
      period: null, fromDate: null, toDate: null, gapDays: null, movers: [], unpaired: [],
    };
  }
  // Newest-first (loadAudienceGeo's own windows ordering: `ORDER BY
  // captured_at DESC`), matching the adapter's own [0]=latest, [1]=prior read.
  const latest = windows[0];
  const toDate = latest.capturedAt ? String(latest.capturedAt) : null;
  const latestEntries = _windowScopeEntries(latest, scope);
  // A window can carry more than one reporting period for the same scope
  // (Amazon has landed both `last_7_days` and `last_28_days` rows on one
  // capture) — pick the period with the most listener rows, deterministically,
  // rather than the first one `.find` happened to hit; this never merges two
  // periods' entries into one figure.
  const latestScope = latestEntries.length
    ? latestEntries.slice().sort((a, b) =>
      ((b.entries && b.entries.length) || 0) - ((a.entries && a.entries.length) || 0))[0]
    : null;
  const period = latestScope ? (latestScope.period || null) : null;
  const nowRows = latestScope ? _rowsFromScopeEntry(latestScope) : [];

  // ITEM 3.4 FIX: the prior capture must report the SAME period as the
  // latest — a 7-day snapshot and a 28-day snapshot describe different
  // metrics, and pairing them produced invalid deltas (Amazon's 50/28-day vs
  // 53/7-day never should have paired). Walk backward through the stored
  // windows for the nearest one that reports this exact period for this
  // scope; a window in between that lacks it is skipped, not treated as the
  // prior. No match at all is an honest absence, never a mismatched pair.
  let priorScope = null;
  let priorWindow = null;
  if (latestScope) {
    for (let i = 1; i < windows.length; i++) {
      const candidate = windows[i];
      const match = _windowScopeEntries(candidate, scope).find((e) => (e.period || null) === period);
      if (match) { priorScope = match; priorWindow = candidate; break; }
    }
    if (!priorScope) {
      return {
        available: false,
        reason: period
          ? `No earlier capture reports the same reporting window (${period}) for this scope, so no movement can be measured.`
          : 'No earlier capture reports a comparable window for this scope, so no movement can be measured.',
        period, fromDate: null, toDate, gapDays: null, movers: [],
        unpaired: nowRows.map((r) => ({ code: r.code, name: r.name, value: r.value, side: 'new' })),
      };
    }
  } else {
    // No scope data on the latest capture at all — the pre-existing "this
    // scope has nothing to report" case, unrelated to the period-pairing
    // fix. Mirrors the pre-fix posture of simply looking at windows[1].
    const prior = windows[1];
    const priorEntries = _windowScopeEntries(prior, scope);
    priorScope = priorEntries.length ? priorEntries[0] : null;
    priorWindow = prior;
  }

  const fromDate = (priorWindow && priorWindow.capturedAt) ? String(priorWindow.capturedAt) : null;
  // W7: carried per-platform (the adapter treats this as load-bearing, not
  // cosmetic — its own on-screen `gapPhrase` prints it beside every movement
  // date range) so the report can state how far apart the two compared
  // captures actually were, not just their dates.
  const gapDays = _geoGapDays(fromDate, toDate);
  const wasRows = priorScope ? _rowsFromScopeEntry(priorScope) : [];

  if (!nowRows.length && !wasRows.length) {
    return { available: false, reason: `Neither capture carried any ${scope} rows.`, period, fromDate, toDate, gapDays, movers: [], unpaired: [] };
  }

  const wasBy = new Map();
  for (const r of wasRows) {
    const k = _geoMovementKey(r, scope);
    if (k && !wasBy.has(k)) wasBy.set(k, r);
  }
  const seen = new Set();
  const movers = [];
  const unpaired = [];
  for (const r of nowRows) {
    const k = _geoMovementKey(r, scope);
    seen.add(k);
    const was = k ? wasBy.get(k) : null;
    if (!was || was.value == null || r.value == null) {
      unpaired.push({ code: r.code, name: r.name, value: r.value, side: 'new' });
      continue;
    }
    movers.push({
      code: r.code, name: r.name, region: r.region, activePct: r.activePct,
      value: r.value, prior: was.value, delta: r.value - was.value,
    });
  }
  for (const r of wasRows) {
    const k = _geoMovementKey(r, scope);
    if (!seen.has(k)) unpaired.push({ code: r.code, name: r.name, value: r.value, side: 'gone' });
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  if (!movers.length) {
    return { available: false, reason: `No ${scope} appears in both captures, so no movement can be measured.`, period, fromDate, toDate, gapDays, movers: [], unpaired };
  }
  return { available: true, reason: null, period, fromDate, toDate, gapDays, movers, unpaired };
}

function serializeGeoMovement(entry, ctx) {
  const { loadAudienceGeo } = require('../../read-models/audience-read-model');
  const geoVM = loadAudienceGeo(ctx.accountId, { includeWindows: true }) || {};
  const platforms = Array.isArray(geoVM.platforms) ? geoVM.platforms : [];

  const honesty = {
    asOf: platforms.reduce((max, p) => (p && p.capturedAt && (!max || p.capturedAt > max) ? p.capturedAt : max), null),
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: platforms.length
      ? platforms.map((p) => source(_streamPlatformLabel(p.platformKey), 'capture', p.capturedAt || null))
      : [source('Streaming audience captures', 'capture', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'A place is compared only against its own prior capture — the same country, or the same named city — never a rank position.',
      'A place captured in only one of the two windows has no change figure; it is listed as new or gone rather than measured against zero.',
      'Movement only pairs two captures that report the same window (e.g. both 7-day, or both 28-day) — a platform that switched reporting windows between captures shows no movement rather than a delta across two different metrics.',
    ],
  };
  // NOT NARROWED BY THE REPORT PERIOD, DECLARED. Movement always compares a
  // platform's two most recent stored captures, whatever the chosen period —
  // the same posture streaming.js's totals-trends and milestones sections take
  // for their own un-windowable halves.
  const noWindow = windowLimit(ctx,
    'Movement always compares this platform’s two most recent captures, so the report’s period does not change which two are compared.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!platforms.length) {
    return emptySection(entry, ctx,
      'No streaming service has reported audience geography for this artist yet, so no movement can be shown.',
      honesty);
  }

  const scopes = [];
  const placeIds = [];
  const platformKeys = [];
  let anyAvailable = false;
  for (const scopeSpec of _GEO_SCOPES) {
    const scopePlatforms = platforms.map((p) => {
      const movement = _buildGeoMovement(p, scopeSpec.scope);
      if (movement.available) anyAvailable = true;
      platformKeys.push(p.platformKey);
      for (const m of movement.movers) if (m && m.name) placeIds.push(m.name);
      for (const u of movement.unpaired) if (u && u.name) placeIds.push(u.name);
      return { platformKey: p.platformKey, label: _streamPlatformLabel(p.platformKey), ...movement };
    });
    scopes.push({ scope: scopeSpec.scope, label: scopeSpec.label, platforms: scopePlatforms });
  }

  if (!anyAvailable) {
    return emptySection(entry, ctx,
      'Every streaming service has only one stored capture so far, so no movement can be measured yet.',
      honesty);
  }

  const blocks = [block({
    kind: 'geo-movement',
    title: 'Where listeners moved',
    caption: 'Ranked by the largest change in listeners between the two most recent captures.',
    provenance: 'Same captures as the Audience geography view.',
    data: { scopes },
  })];

  const topMover = scopes
    .flatMap((s) => s.platforms.flatMap((p) => (p.available ? p.movers : [])))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0] || null;

  return okSection(entry, ctx, {
    headline: topMover
      ? {
        sentence: `${topMover.name} moved the most between the two most recent captures.`,
        figure: topMover.delta,
        // w0-4: a change between two captures — not the report's period.
        unit: 'listeners, change between the two latest captures',
        basis: 'latest',
        window: { end: captureDay(honesty.asOf) },
      }
      : { sentence: 'Listener geography moved between the two most recent captures.', figure: null },
    blocks,
    entities: {
      placeIds: Array.from(new Set(placeIds)),
      platformKeys: Array.from(new Set(platformKeys)),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── Conversation depth (audience.conversation-depth) ────────────────────────
//
// Two blocks over the SAME `loadCommentIntel(accountId, { depth: true })`
// read the "What they say" toggle above already uses — comment-depth draws
// its per-platform, per-week liked/replied share; comment-list draws the
// account's top comments, unedited.
//
// `loadCommentIntel` takes no personaId (comments are read account-wide), so
// the scope line is forced to artist level (`artistLevel: true`) even under a
// persona filter — printing a persona scope over an unnarrowed read would be
// the document claiming a filter it never applied. A methods line says so
// explicitly (W1 fix).
//
// ALL_CAPTURES_DAYS: unlike loadTrends/loadDiscography/loadSpotifySuperListeners,
// `loadCommentIntel` has no native "0 = all history" mode — its own default is
// a 90-day trailing window. A ~100-year trailing window reads as "the whole
// history" for any real dataset without inventing a new read-model behavior
// (E-9 forbids a second derivation, not a generous bound).
const ALL_CAPTURES_DAYS = 36500;

/**
 * _commentIntelWindow(ctx, days) → { loaderDays, nowIso, window } — how to ask
 * `loadCommentIntel` for exactly the window a headline states.
 *
 * 2026-09-25 optimize-16 w0-4 fix round. The loader's window is
 * [day(now) - windowDays, now]: windowDays + 1 calendar days. The headline's
 * window (honesty.periodWindow) is `days` calendar days ending on a capture
 * date. So `now` is that end day's last millisecond and windowDays is days - 1.
 * The loader cannot express a one-day window (windowDays must be >= 1), so a
 * 1-day report reads two days and the headline says so — its stated window is
 * the one actually counted, never the requested one.
 */
function _commentIntelWindow(ctx, days) {
  if (!(days > 0)) {
    const end = captureDay(ctx && ctx.captureClock);
    return {
      loaderDays: ALL_CAPTURES_DAYS,
      nowIso: end ? `${end}T23:59:59.999Z` : null,
      window: null,
    };
  }
  const base = periodWindow(ctx, days);
  if (!base || !base.end) {
    // No capture clock and no explicit end: nothing to anchor on. The span is
    // stated without dates and the loader keeps its own default anchor.
    return { loaderDays: Math.max(1, days - 1), nowIso: null, window: base };
  }
  const endMs = Date.parse(`${base.end}T00:00:00Z`);
  const startMs = base.start ? Date.parse(`${base.start}T00:00:00Z`) : NaN;
  let loaderDays = Number.isFinite(startMs) ? Math.round((endMs - startMs) / 86400000) : days - 1;
  if (!(loaderDays >= 1)) loaderDays = 1;
  const start = new Date(endMs - loaderDays * 86400000).toISOString().slice(0, 10);
  return {
    loaderDays,
    nowIso: `${base.end}T23:59:59.999Z`,
    window: { days: loaderDays + 1, start, end: base.end },
  };
}

/** The methods line naming the window the comments were actually counted over. */
function _commentWindowMethod(days, win) {
  if (!(days > 0)) return 'Comments are counted over this artist’s full captured history.';
  if (win && win.start && win.end) {
    return `Comments are counted from ${win.start} to ${win.end} (${win.days} days, both ends included).`;
  }
  return `Comments are counted over the report’s period of ${(win && win.days) || days} days.`;
}

function serializeConversationDepth(entry, ctx) {
  const { loadCommentIntel } = require('../../read-models/comment-intel-read-model');
  const days = windowDays(ctx);
  // w0-4 fix round (2026-09-25 optimize-16): the count is read over the SAME
  // window the headline states. `loadCommentIntel` anchors on `opts.now` (the
  // wall clock when absent) and starts `windowDays` whole days before it, so a
  // 7-day request with no `now` counted Sep 18–25 wall-clock while the headline
  // said Sep 15–21 (Elias: 272 printed vs 419 in the stated window). `now` is the
  // end of the headline window's last day (a capture date); `windowDays` is the
  // headline's inclusive span minus one, which makes the loader's start the
  // headline's start.
  const commentRead = _commentIntelWindow(ctx, days);
  const intelOpts = { depth: true, windowDays: commentRead.loaderDays };
  if (commentRead.nowIso) intelOpts.now = commentRead.nowIso;
  const intel = loadCommentIntel(ctx.accountId, intelOpts) || {};
  const depthByPlatform = Array.isArray(intel.depthByPlatform) ? intel.depthByPlatform : [];
  const topComments = Array.isArray(intel.topComments) ? intel.topComments : [];
  const totalComments = (intel.totals && Number.isFinite(intel.totals.comments)) ? intel.totals.comments : 0;
  // DEPTH FIX (report R3, item 1): `loadCommentIntel` already carries
  // `repeatCommenters` — [{ author, count, platforms, lastSeen }], up to 10,
  // min 2 comments — on EVERY call (it is not gated behind `opts.depth` the
  // way `depthByPlatform` is; see comment-intel-read-model.js's own doc
  // comment). This section is the account's one conversation-depth surface, so
  // a repeat commenter is a depth fact and prints here rather than nowhere.
  const repeatCommenters = Array.isArray(intel.repeatCommenters) ? intel.repeatCommenters : [];

  const honesty = {
    // w0-4: set below from the services the comments came from; never a
    // requested window end.
    asOf: null,
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Captured comments', 'capture', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Comments are read account-wide; a persona filter does not narrow them.',
      'Liked/replied share is measured only over comments where that field was actually captured — a connection that never captures like counts contributes no share, not a 0%.',
      'Weeks with no comments are simply absent, never a fabricated zero week.',
      'A repeat commenter is someone who left 2 or more comments inside this window; the list is capped at the 10 most frequent.',
      _commentWindowMethod(days, commentRead.window),
    ],
  };

  if (!depthByPlatform.length && !topComments.length && !repeatCommenters.length) {
    return emptySection(entry, ctx,
      'No comments were captured for this artist in this window, so there is no conversation to describe.',
      honesty);
  }

  const blocks = [];
  if (depthByPlatform.length) {
    blocks.push(block({
      kind: 'comment-depth',
      title: 'Comment depth, by week',
      caption: 'Comment volume and engagement share per connection, week by week.',
      provenance: 'Same read as the Audience "What they say" view.',
      data: { platforms: depthByPlatform.map((p) => ({ ...p, label: _socialPlatformLabel(p.platform) })) },
    }));
  }
  if (topComments.length) {
    honesty.limits.push(limit('comments quoted', Math.min(topComments.length, 20), totalComments || topComments.length,
      'The highest-liked comments are quoted; the rest stay in the app.'));
    blocks.push(block({
      kind: 'comment-list',
      title: 'What they say',
      caption: 'Comments as captured, unedited.',
      provenance: 'Same read as the Audience "What they say" view.',
      data: { topComments },
    }));
  }
  if (repeatCommenters.length) {
    blocks.push(block({
      kind: 'repeat-commenters',
      title: 'Commenters who keep showing up',
      caption: 'Commenters who left 2 or more comments across this artist’s posts, ranked by how often.',
      provenance: 'Same read as the Audience "What they say" view.',
      data: { repeatCommenters },
    }));
  }

  const repeatPlatformKeys = repeatCommenters.flatMap((c) => (Array.isArray(c && c.platforms) ? c.platforms : []));
  honesty.asOf = throughFor(ctx, [...depthByPlatform.map((p) => p && p.platform), ...repeatPlatformKeys]);

  return okSection(entry, ctx, {
    headline: {
      // 2026-09-25 optimize-16 w0r (r4-report fix round): the number is
      // formatted the way the figure prints ("14,714", never "14714"), and a
      // count of one reads "1 comment was captured".
      sentence: totalComments
        ? `${totalComments.toLocaleString('en-US')} comment${totalComments === 1 ? ' was' : 's were'} captured ${days > 0 ? 'in this window' : 'across this artist’s captured history'}.`
        : 'Comments were captured in this window.',
      // N1 fix: totalComments is a measured integer (0 when the totals field
      // is absent from the read) — `|| null` would collapse a real 0 into
      // typed absence.
      figure: totalComments == null ? null : totalComments,
      // 2026-09-25 optimize-16 w0r (r4-report fix round): this counts the
      // comments THE APP CAPTURED, not the comments the artist's posts have
      // (Elias, all captures: 14,714 captured vs 106,007 reported by the
      // platforms on the same posts). So the unit says "comments captured",
      // and with no period the basis is 'count' — NOT 'lifetime': labelling a
      // captured count "all-time" is what put it on the all-captures cover.
      unit: 'comments captured',
      basis: days > 0 ? 'period' : 'count',
      window: days > 0 ? commentRead.window : null,
    },
    blocks,
    entities: {
      platformKeys: Array.from(new Set([
        ...depthByPlatform.map((p) => p.platform).filter(Boolean),
        ...repeatPlatformKeys,
      ])),
      postIds: topComments.map((c) => c && c.postId).filter((v) => v != null),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── How discovery shifted (audience.source-mix-shift) ───────────────────────
//
// Server-side reproduction of explore-audience-adapter.js's loadSourceMix()
// (renderer/social/adapters/explore-audience-adapter.js:631-690): a platform's
// discovery-source breakdown, latest window vs. the one before it. SHARE OF
// MEASURED MIX ONLY — `audience_sources.percentage` has no listener total
// stored beside it, so nothing here becomes a volume, matching the adapter's
// own audit rule verbatim. Streaming (loadSources is the same CAPABILITY-
// table streaming platforms as geo-movement above) is artist-level.
function serializeSourceMixShift(entry, ctx) {
  const { loadSources } = require('../../read-models/sources-read-model');
  const vm = loadSources(ctx.accountId, { includeWindows: true }) || {};
  const rawPlatforms = Array.isArray(vm.platforms) ? vm.platforms : [];

  const honesty = {
    asOf: null,
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: rawPlatforms.length
      ? rawPlatforms.map((p) => source(_streamPlatformLabel(p.platformKey), 'capture', null))
      : [source('Streaming discovery captures', 'capture', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Shares are each platform’s own measured breakdown, never a listener volume — there is no compatible total stored beside them.',
      'A source with no change figure was not present in the prior window’s breakdown at all — it is not a rise from a measured 0%.',
    ],
  };
  const noWindow = windowLimit(ctx,
    'This shift always compares this platform’s two most recent captures, so the report’s period does not change which two are compared.');
  if (noWindow) honesty.limits.push(noWindow);

  const platforms = [];
  const platformKeys = [];
  let latestAsOf = null;
  for (const p of rawPlatforms) {
    const windows = (Array.isArray(p.windows) ? p.windows : [])
      .filter((w) => w && w.capturedAt && Array.isArray(w.segments) && w.segments.length)
      .slice()
      .sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0));
    if (!windows.length) continue;
    const last = windows[windows.length - 1];
    const prev = windows.length > 1 ? windows[windows.length - 2] : null;
    if (last.capturedAt && (!latestAsOf || last.capturedAt > latestAsOf)) latestAsOf = last.capturedAt;
    // Only one window stored for this platform — nothing to diff yet, honestly
    // omitted rather than diffed against nothing.
    if (!prev) continue;
    const prevBy = new Map(prev.segments.map((s) => [s.source, s.pct]));
    const change = last.segments.map((s) => ({
      source: s.source,
      pct: s.pct,
      // null = not in the PRIOR window's breakdown at all — not a rise from 0%.
      deltaPts: prevBy.has(s.source) ? Math.round((s.pct - prevBy.get(s.source)) * 10) / 10 : null,
    }));
    const lastBy = new Set(last.segments.map((s) => s.source));
    const gone = prev.segments.filter((s) => !lastBy.has(s.source)).map((s) => ({ source: s.source, priorPct: s.pct }));
    platformKeys.push(p.platformKey);
    platforms.push({
      platformKey: p.platformKey,
      label: _streamPlatformLabel(p.platformKey),
      fromDate: prev.capturedAt,
      toDate: last.capturedAt,
      change,
      gone,
    });
  }
  honesty.asOf = captureDay(latestAsOf);

  if (!platforms.length) {
    return emptySection(entry, ctx,
      rawPlatforms.length
        ? 'Every streaming service has only one stored discovery capture so far, so no shift can be shown yet.'
        : 'No streaming service has reported a discovery breakdown for this artist yet.',
      honesty);
  }

  const blocks = [block({
    kind: 'source-mix-shift',
    title: 'How discovery shifted',
    caption: 'Each source’s share of a platform’s own measured breakdown, and how it moved since the prior capture.',
    provenance: 'Same captures as the Audience discovery view.',
    data: { platforms },
  })];

  const biggestMove = platforms
    .flatMap((p) => p.change.filter((c) => c.deltaPts != null).map((c) => ({ ...c, platformLabel: p.label })))
    .sort((a, b) => Math.abs(b.deltaPts) - Math.abs(a.deltaPts))[0] || null;

  return okSection(entry, ctx, {
    headline: biggestMove
      ? {
        sentence: `${biggestMove.source} moved the most on ${biggestMove.platformLabel} since the prior capture.`,
        figure: biggestMove.deltaPts,
        unit: 'percentage points of the source mix',
        basis: 'latest',
        window: { end: captureDay(latestAsOf) },
      }
      : { sentence: 'Discovery sources shifted since the prior capture.', figure: null },
    blocks,
    entities: { platformKeys: Array.from(new Set(platformKeys)) },
    honesty: makeHonesty(honesty),
  });
}

// ── Spotify super listeners (audience.super-listeners) ──────────────────────
//
// SINGLE-PLATFORM BY CONSTRUCTION (spotify-super-listeners-read-model.js's own
// header) — no pooling, no comparison to another service. STREAMING IS
// ARTIST-LEVEL, so this prints the artist scope line under a persona filter,
// matching every other streaming-sourced section in this file and in
// streaming.js.
//
// TIER COMPOSITION IS NOT AVAILABLE. Spotify reports only the COUNT of super
// listeners; no current capture exposes which tier(s) make them up. Stated
// plainly in `methods` rather than left implied by an absent column.
function serializeSuperListeners(entry, ctx) {
  const { loadSpotifySuperListeners } = require('../../read-models/spotify-super-listeners-read-model');
  const days = windowDays(ctx);
  // 0 ("all captures") maps straight through: loadSpotifySuperListeners's own
  // rangeDays already treats 0/omitted as "the whole history" (unlike
  // loadCommentIntel above), so no ALL_CAPTURES_DAYS substitution is needed.
  //
  // ITEM 3.5 FIX: the report's OWN dates, never the wall clock. With a real
  // [window.start, window.end] pair, pass them straight through as explicit
  // bounds (startDate/asOfDate now supersede rangeDays in the read model) —
  // the same posture content.js's top-posts section takes. rangeDays only
  // stands in when the composer supplied no explicit dates at all.
  const opts = {};
  if (ctx.window && ctx.window.start) opts.startDate = ctx.window.start;
  if (ctx.window && ctx.window.end) opts.asOfDate = ctx.window.end;
  if (!opts.startDate && days > 0) opts.rangeDays = days;
  const vm = loadSpotifySuperListeners(ctx.accountId, opts) || {};
  const points = Array.isArray(vm.points) ? vm.points : [];

  const honesty = {
    asOf: (vm.latest && vm.latest.date) || null,
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Spotify for Artists · super listeners', 'capture', (vm.latest && vm.latest.date) || null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Spotify reports only the total count of super listeners — it does not expose which tier(s) make them up, so no tier breakdown is printed because none is captured.',
      'A day with no observation is a gap, drawn as a break in the line, never a zero.',
    ],
  };

  if (!vm.generatedAt) {
    return emptySection(entry, ctx,
      'This artist’s records could not be read, so no super-listener figure can be printed.',
      honesty);
  }
  if (!vm.connected || !points.length) {
    return emptySection(entry, ctx,
      'No Spotify connection has reported a super-listener count for this artist yet.',
      honesty);
  }

  const first = points[0];
  const last = points[points.length - 1];

  const blocks = [
    block({
      kind: 'multi-line-chart',
      title: 'Super listeners over time',
      caption: 'One line, one connection. Gaps are periods with no capture.',
      provenance: 'Spotify for Artists · super listeners.',
      data: { platforms: [{ label: 'Spotify super listeners', points }] },
    }),
    block({
      kind: 'aggregate-strip',
      title: 'Across this period',
      caption: 'The first and most recent captured value in the period printed above.',
      provenance: 'Spotify for Artists · super listeners.',
      // W2 fix: keys are first-in-period/latest, not a change comparison
      // across periods — and `changePct` is dropped entirely. The aggregate
      // strip's generic renderer prints an open key set as bare numbers via
      // `_humanKey`/`num()`, unlabeled as a percent; a real percentage value
      // rendered that way reads as a raw count, so it never belongs here.
      data: { firstInPeriod: first.value, latest: last.value },
    }),
  ];

  return okSection(entry, ctx, {
    headline: {
      sentence: `Spotify reports ${last.value} super listeners as of its latest capture.`,
      figure: last.value,
      unit: 'super listeners',
      basis: 'latest',
      window: { end: captureDay(last.date) },
      platform: 'spotify',
    },
    blocks,
    entities: { platformKeys: ['spotify'] },
    honesty: makeHonesty(honesty),
  });
}

module.exports = {
  serializeAudience,
  TOGGLES,
  serializeGeoMovement,
  serializeConversationDepth,
  serializeSourceMixShift,
  serializeSuperListeners,
};
