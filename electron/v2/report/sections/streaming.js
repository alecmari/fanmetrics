'use strict';

// SECTIONS: Streaming · Totals & trends · Catalog momentum · Release detail ·
// Milestones.
//
// ALL FOUR ARE ARTIST-LEVEL. Streaming is never persona-scoped (CLAUDE.md), so
// every scope line here is built with `artistLevel: true` — the document says
// "artist total" even when the composer is filtered to a persona, because
// printing a persona scope over an artist-level figure would claim a filter that
// was never applied. Only Totals & trends carries a persona-scoped half (the
// follower series from account_platforms), and it passes ctx.personaId through
// to the trends read model exactly as the Trends screen does.
//
// numbers-17 (owner ruling 2026-10-12, supersedes the old H-10 "never sum
// streams across services" law for streaming): the headline is ONE combined
// figure -- "this is how many streams we got" -- with the per-service
// breakdown always printed beside it. A GAIN is each service's latest lifetime
// reading minus its own reading ~7 days earlier, over THAT service's own
// dates, then added; a LIFETIME is each service's latest cumulative reading,
// added. The combined line says which services it covers ("4 of 5 services"),
// the span range ("over 7-9 days"; never "this week" unless every span is 7),
// and "N of M tracks" when a track has no reading. Spotify's own 7-day figure
// is a labelled cross-check only and is never part of a sum or a rank.
//
// E-9: loadTrends / loadDiscography / loadReleaseDetail / loadReleaseGeo /
// loadMilestones are the same entry points the Trends, Music, Release-detail and
// Timeline screens call. This file adds no query and no arithmetic.

const { okSection, emptySection, unavailableSection, block } = require('../section');
const { reportConnectionLabel } = require('../platform-labels');
const { streamServiceLabel } = require('../provenance');
const {
  foldStreamingPlatform, streamingPlatformLabel, combinedLine, lifetimeLine,
} = require('../../read-models/presentation/platform-registry');
const {
  makeHonesty, scopeLine, source, limit, windowDays, windowLimit, periodWindow, captureDay,
} = require('../honesty');

const TOP_RELEASES = 8;
const MAX_RELEASE_DETAILS = 12;

// What the combined streams figure adds, stated once for the colophon. Not the
// old "never a total" (owner ruling 2026-10-12): it IS the headline, and this
// says exactly what it is made of.
const COMBINED_GAIN_WHY = 'Adds each service’s streams gained over that service’s own dates (the spans can differ by a day or two); the per-service breakdown, with each span and data-through date, is printed beside it.';
const COMBINED_LIFETIME_WHY = 'Adds each service’s latest cumulative streams, each read on its own date; every service is listed with its data-through date.';

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// ── combined streams (owner ruling 2026-10-12) ──────────────────────────────

const EXCLUDED_WORDS = Object.freeze({
  'not-read-recently': 'no reading inside its window',
  'unconfirmed-drop': 'its count dropped and is unconfirmed',
  'basis-changed': 'its count changed basis',
  'prior-too-old': 'its earlier reading is too old to compare',
  'rounded-counts': 'it rounds its counts, so a weekly change is not measurable',
  'first-reading': 'first reading, nothing to compare with yet',
  'too-recent': 'its earlier reading is too recent to compare',
  restated: 'its count was restated, so it cannot be compared',
  'no-reading': 'no reading',
});

/** One breakdown row, trimmed to what a document prints. */
function _serviceRow(b) {
  return {
    platform: foldStreamingPlatform(b.platform),
    label: streamServiceLabel(b.platform),
    gain: isNum(b.gain) ? b.gain : null,
    perWeek: isNum(b.perWeek) ? b.perWeek : null,
    spanDays: isNum(b.spanDays) ? b.spanDays : null,
    // Tracks on one service can span different lengths (7 and 9 days): the
    // range is always carried, spanDays only when they agree.
    spanMinDays: isNum(b.spanMinDays) ? b.spanMinDays : null,
    spanMaxDays: isNum(b.spanMaxDays) ? b.spanMaxDays : null,
    fromDate: b.fromDate || null,
    toDate: b.toDate || null,
    dataThrough: b.dataThrough || null,
    lifetime: isNum(b.lifetime) ? b.lifetime : null,
    tracks: b.tracks || null,
    included: !!b.included,
    excludedReason: b.excludedReason || null,
    excludedWhy: b.excludedReason ? (EXCLUDED_WORDS[b.excludedReason] || 'no comparable reading') : null,
  };
}

/**
 * combinedOf(weekly) -> the block payload for a weeklyStreamsChange result
 * (release.weekly / catalog weekly), or null when it carries no combined
 * fields. gain/gainLine are null (never 0) when no service has a prior reading.
 */
function combinedOf(weekly) {
  const c = weekly && weekly.combined;
  if (!c || typeof c !== 'object') return null;
  const lt = c.lifetime || weekly.lifetimeTotal || null;
  const own = (weekly.perPlatform || []).find((x) => x && x.spotifyOwn7d);
  return {
    gain: isNum(c.gain) ? c.gain : null,
    gainLine: combinedLine(c),
    perWeek: isNum(c.perWeek) ? c.perWeek : null,
    spanRange: c.spanRange || null,
    everySpanIsWindow: !!c.everySpanIsWindow,
    coverage: c.coverage || null,
    tracks: c.tracks || null,
    lifetime: lt && isNum(lt.value) ? lt.value : null,
    lifetimeLine: lifetimeLine(lt),
    dataThroughRange: c.dataThroughRange || null,
    services: (Array.isArray(c.breakdown) ? c.breakdown : []).map(_serviceRow),
    // Spotify's own 7-day figure: a cross-check, never added, never ranked on.
    // Trimmed to what a printed document needs: no per-track owner ids.
    spotifyOwn7d: own ? {
      value: own.spotifyOwn7d.value,
      day: own.spotifyOwn7d.day || null,
      fromDay: own.spotifyOwn7d.fromDay || null,
      label: own.spotifyOwn7d.label || 'Spotify\u2019s own 7-day figure',
    } : null,
  };
}

/** Combined gain a release is ranked on: the explicit combined field only. */
function combinedGainOf(r) {
  const g = r && r.weekly && r.weekly.combined ? r.weekly.combined.gain : null;
  return isNum(g) ? g : null;
}

/**
 * The release-detail combined lifetime from the read model's explicit fields
 * (detail.combinedLifetime / detail.total.combinedLifetime + lifetimeByPlatform).
 * Fallback for a detail without them: table rows that hold a real reading,
 * each stamped with its own dataThrough (null when the row does not say).
 */
function _releaseCombinedLifetime(detail) {
  const lt = detail.combinedLifetime || (detail.total && detail.total.combinedLifetime) || null;
  if (lt && isNum(lt.value)) {
    const by = new Map();
    for (const x of (Array.isArray(detail.lifetimeByPlatform) ? detail.lifetimeByPlatform : [])) {
      if (!x || !isNum(x.lifetime)) continue;
      const key = foldStreamingPlatform(x.platform);
      if (key && (!by.has(key) || x.lifetime > by.get(key).lifetime)) {
        by.set(key, { platform: key, label: streamServiceLabel(key), lifetime: x.lifetime, dataThrough: x.dataThrough || null });
      }
    }
    return {
      lifetime: lt.value, lifetimeLine: lifetimeLine(lt), coverage: lt.coverage || null,
      dataThroughTo: lt.dataThroughTo || null,
      services: [...by.values()].sort((a, b) => b.lifetime - a.lifetime),
    };
  }
  const by = new Map();
  for (const row of (Array.isArray(detail.table) ? detail.table : [])) {
    if (!row || !isNum(row.total) || row.total <= 0) continue;
    const key = foldStreamingPlatform(row.platformKey);
    if (key && (!by.has(key) || row.total > by.get(key).lifetime)) {
      by.set(key, { platform: key, label: streamServiceLabel(key), lifetime: row.total, dataThrough: row.dataThrough || null });
    }
  }
  const svc = [...by.values()].sort((a, b) => b.lifetime - a.lifetime);
  if (!svc.length) return null;
  const dts = svc.map((x) => x.dataThrough).filter(Boolean).sort();
  const total = {
    value: svc.reduce((sum, x) => sum + x.lifetime, 0), services: svc.length,
    coverage: { n: svc.length, of: svc.length },
    dataThroughFrom: dts[0] || null, dataThroughTo: dts[dts.length - 1] || null,
    dataThroughByPlatform: svc.filter((x) => x.dataThrough).map((x) => ({ platform: x.platform, label: x.label, dataThrough: x.dataThrough, lifetimeFrom: x.dataThrough })),
    tracks: null,
  };
  return { lifetime: total.value, lifetimeLine: lifetimeLine(total), coverage: total.coverage, dataThroughTo: total.dataThroughTo, services: svc };
}

// ── Streaming · Totals & trends ─────────────────────────────────────────────
function serializeTotalsTrends(entry, ctx) {
  const { loadTrends } = require('../../read-models/trends-read-model');
  const { loadStreamsByService } = require('../../read-models/discography-read-model');

  // THE PERIOD IS LOAD-BEARING HERE, AND IT WAS THE DEFECT. `loadTrends`
  // defaults `rangeDays` to 90 when it is not given one (trends-read-model.js:
  // 229), so before the composer had a period control this section silently
  // drew ninety days under a cover that said "all captures". The report's own
  // period is now passed through: a chosen span windows the follower series,
  // and "all captures" passes 0, which the read model reads as ALL HISTORY —
  // so the document's default and its cover finally describe the same thing.
  const days = windowDays(ctx);
  const trends = loadTrends(ctx.accountId, {
    personaId: ctx.personaId || undefined,
    rangeDays: days,
  }) || {};
  // The catalog's own stream points take no window (`loadStreamsByService`
  // ignores its opts), so the streams half is all-time whatever the period is.
  const streams = loadStreamsByService(ctx.accountId) || {};

  const trendPlatforms = Array.isArray(trends.platforms) ? trends.platforms : [];
  const streamPlatforms = Array.isArray(streams.platforms) ? streams.platforms : [];

  // w0-4: asOf is the newest capture date either half actually drew.
  const streamsThrough = captureDay(streamPlatforms.map((p) => {
    const pts = Array.isArray(p && p.points) ? p.points : [];
    return pts.length ? pts[pts.length - 1].date : null;
  }));
  const honesty = {
    asOf: captureDay(trends.rangeEnd, streamsThrough),
    // The follower half honors the persona filter; the streams half cannot.
    scope: scopeLine(ctx, { artistLevel: !ctx.personaId }),
    sources: [
      source('Connection captures', 'capture', trends.rangeEnd || null),
      source('Catalog stream points', 'import', streamsThrough),
    ],
    stale: [],
    limits: [],
    orientationTotals: [{ label: 'Combined streams across services', why: COMBINED_LIFETIME_WHY }],
    methods: [
      'Each service is drawn as its own line. No line blends two services.',
      'The combined streams figure adds each service’s latest cumulative reading; every service is listed with the date its reading runs to.',
      'A gap in a line is a period with no capture — it is drawn as a gap, never bridged.',
      days
        ? `Follower series are drawn over the report’s period of ${days} days, counted back from this artist’s latest capture.`
        : 'Follower series are drawn over every capture this artist has.',
    ],
  };
  const streamsNote = windowLimit(ctx,
    'Streams by service are the catalog’s running totals, which have no period of their own — the report’s period narrows the follower series above them, not these.');
  // Declared only when the un-windowed half is actually on the page: a caveat
  // about a block that was never drawn is noise, not honesty.
  if (streamsNote && streamPlatforms.length) honesty.limits.push(streamsNote);

  if (!trendPlatforms.length && !streamPlatforms.length) {
    return emptySection(entry, ctx,
      'No streaming or follower captures cover this artist yet, so there is no trend to draw.',
      honesty);
  }
  if (Number.isFinite(trends.snapshotCount) && trends.snapshotCount === 1) {
    honesty.limits.push(limit('capture days', 1, 1,
      'One capture day cannot show a trend, so the lines below are points, not movement.'));
  }

  const blocks = [];
  if (streamPlatforms.length) {
    blocks.push(block({
      kind: 'multi-line-chart',
      title: 'Streams by service',
      caption: 'One line per service, on its own scale. Services are never blended.',
      provenance: 'From the catalog’s own metric points.',
      data: { platforms: streamPlatforms },
    }));
  }
  if (trendPlatforms.length) {
    blocks.push(block({
      kind: 'multi-line-chart',
      title: 'Followers by connection',
      caption: 'Each connection’s own series. Rounded captures are marked at their source tier.',
      provenance: trends.rangeStart && trends.rangeEnd
        ? `Captures ${trends.rangeStart} to ${trends.rangeEnd}.`
        : 'From connection captures.',
      data: { platforms: trendPlatforms, rangeStart: trends.rangeStart || null, rangeEnd: trends.rangeEnd || null },
    }));
  }

  // 2026-09-25 optimize-16 w0-4 (ask-reports-cover-lifetime-figure): this
  // headline printed "Spotify carries the largest series this period · 303,422"
  // under a "last 90 days" cover. 303,422 is Spotify's ALL-TIME catalog streams
  // (the streams half above has no period). The figure is kept — it is a real
  // number — but it now says what it is: basis 'lifetime', unit 'streams', the
  // service named, and a sentence that does not claim the period. The cover
  // refuses it (compose.js). A follower lead is a LATEST reading, not a change.
  // Owner ruling 2026-10-12: the headline is the COMBINED cumulative total
  // ("this is how many streams we got") with the per-service breakdown in its
  // own block. apple and applemusic are one service; youtube and youtubemusic
  // are two. A service counted twice under two keys keeps its newer reading.
  const byService = new Map();
  const allKeys = new Set();
  const rawKeys = new Set(streamPlatforms.map((p) => String((p && (p.platformKey || p.basePlatform)) || '').toLowerCase()));
  for (const p of streamPlatforms) {
    const k0 = p && foldStreamingPlatform(p.platformKey || p.basePlatform);
    if (k0) allKeys.add(k0);
    if (!p || !isNum(p.currentValue)) continue;
    const key = foldStreamingPlatform(p.platformKey || p.basePlatform);
    if (!key) continue;
    const pts = Array.isArray(p.points) ? p.points : [];
    const through = captureDay(pts.length ? pts[pts.length - 1].date : null);
    const cur = byService.get(key);
    if (!cur || (through || '') > (cur.dataThrough || '')
      || ((through || '') === (cur.dataThrough || '') && p.currentValue > cur.lifetime)) {
      byService.set(key, { platform: key, label: (key === 'youtube' && rawKeys.has('youtubemusic')) ? 'YouTube' : streamServiceLabel(key), lifetime: p.currentValue, dataThrough: through });
    }
  }
  const lifeServices = [...byService.values()].sort((a, b) => b.lifetime - a.lifetime || (a.platform < b.platform ? -1 : 1));
  const lifetimeTotal = lifeServices.length ? {
    value: lifeServices.reduce((sum, x) => sum + x.lifetime, 0),
    services: lifeServices.length,
    platforms: lifeServices.map((x) => x.platform),
    dataThroughFrom: lifeServices.map((x) => x.dataThrough).filter(Boolean).sort()[0] || null,
    dataThroughTo: lifeServices.map((x) => x.dataThrough).filter(Boolean).sort().pop() || null,
    coverage: { n: lifeServices.length, of: Math.max(allKeys.size, lifeServices.length) },
    dataThroughByPlatform: lifeServices.filter((x) => x.dataThrough)
      .map((x) => ({ platform: x.platform, label: x.label, dataThrough: x.dataThrough, lifetimeFrom: x.dataThrough }))
      .sort((a, b) => (a.dataThrough < b.dataThrough ? 1 : a.dataThrough > b.dataThrough ? -1 : 0)),
    tracks: null,
  } : null;
  if (lifetimeTotal) {
    blocks.splice(0, 0, block({
      kind: 'streams-combined',
      title: 'Total streams, all services',
      caption: 'The combined cumulative total, with each service’s own figure and the date its reading runs to.',
      provenance: 'From the catalog’s own metric points.',
      data: {
        mode: 'lifetime',
        gain: null,
        lifetime: lifetimeTotal.value,
        lifetimeLine: lifetimeLine(lifetimeTotal),
        coverage: lifetimeTotal.coverage,
        services: lifeServices.map((x) => ({
          platform: x.platform, label: x.label, lifetime: x.lifetime, dataThrough: x.dataThrough,
          gain: null, included: true, excludedReason: null,
        })).concat([...allKeys].filter((k) => !byService.has(k)).map((k) => ({
          platform: k, label: streamServiceLabel(k), lifetime: null, dataThrough: null,
          gain: null, included: false, excludedReason: 'no-reading', excludedWhy: 'no lifetime reading',
        }))),
      },
    }));
  }
  const streamLead = streamPlatforms[0] || null;
  const trendLead = streamLead ? null : (trendPlatforms[0] || null);
  let headline;
  if (lifetimeTotal) {
    headline = {
      sentence: `${lifetimeLine(lifetimeTotal)}. It is a running total, not this period’s streams.`,
      figure: lifetimeTotal.value,
      unit: 'streams',
      basis: 'lifetime',
      platform: lifeServices.length === 1 ? lifeServices[0].platform : null,
      sources: lifeServices.filter((x) => x.dataThrough).map((x) => ({ platformKey: x.platform, through: x.dataThrough })),
    };
  } else if (trendLead && trendLead.currentValue != null) {
    const name = trendLead.label || reportConnectionLabel(trendLead.platformKey);
    const hasFollowers = Array.isArray(trendLead.followerSeries) && trendLead.followerSeries.length;
    const hasListeners = Array.isArray(trendLead.listenerSeries) && trendLead.listenerSeries.length;
    const unit = hasFollowers ? 'followers' : (hasListeners ? 'listeners' : null);
    headline = {
      sentence: `${name} has the largest audience at its latest capture.`,
      figure: unit ? trendLead.currentValue : null,
      unit,
      basis: 'latest',
      window: { end: trendLead.lastDataDate || trends.rangeEnd || null },
      platform: trendLead.platformKey || null,
    };
  } else {
    headline = { sentence: 'Streaming and follower series are drawn per service.', figure: null };
  }

  return okSection(entry, ctx, {
    headline,
    blocks,
    entities: {
      platformKeys: [...streamPlatforms, ...trendPlatforms]
        .map((p) => p && (p.platformKey || p.basePlatform)).filter(Boolean),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── Streaming · Catalog momentum ────────────────────────────────────────────
function serializeCatalogMomentum(entry, ctx) {
  const { loadDiscography } = require('../../read-models/discography-read-model');

  // THREE SOURCES FOR THE DELTA SPAN, IN ONE ORDER. A per-section param wins
  // (the analyst asked this section for that span explicitly); otherwise the
  // REPORT'S OWN PERIOD is the span, which is the whole point of the control —
  // a 90-day report should measure catalog movement over 90 days, not over the
  // seven the old default assumed while the cover said something else; and with
  // no period at all the historical 7-day default stands.
  const span = Number.isInteger(ctx.params && ctx.params.windowDays)
    ? ctx.params.windowDays
    : (windowDays(ctx) || 7);
  // w0-4: the span ends on the artist's newest capture, never on today.
  const disco = loadDiscography(ctx.accountId, {
    windowDays: span,
    asOfDate: (ctx.window && ctx.window.end) || ctx.captureClock || undefined,
  }) || {};

  // Every release row carries its combined fields explicitly (combinedGain,
  // combinedLine, combined) so a surface never has to dig through `weekly`.
  const releases = (Array.isArray(disco.releases) ? disco.releases : []).map((r) => {
    const combined = combinedOf(r && r.weekly);
    return r ? { ...r, combinedGain: combinedGainOf(r), combinedLine: combined ? combined.gainLine : null, lifetimeLine: combined ? combined.lifetimeLine : null, combined } : r;
  });
  const sourceMix = Array.isArray(disco.sourceMix) ? disco.sourceMix : [];

  // w0-4: the newest capture date behind any printed release — not the
  // requested window end, which may be a day no service was captured.
  const catalogThrough = captureDay(releases.flatMap((r) => (Array.isArray(r && r.platformTotals)
    ? r.platformTotals.map((t) => t && t.capturedAt) : [])));
  const honesty = {
    asOf: catalogThrough,
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Catalog stream points', 'import', catalogThrough)],
    stale: [],
    limits: [],
    orientationTotals: [{ label: 'Streams gained across services', why: COMBINED_GAIN_WHY }],
    methods: [
      `Change is measured over ${span === 0 ? 'all captures' : `${span} days`}, between capture points — not between calendar dates.`,
      'Streams gained is one combined figure: each service’s latest cumulative reading minus its own reading about a week earlier, over that service’s own dates, added. The per-service breakdown, with each span and data-through date, is printed beside it.',
      'A service with no earlier reading to compare is left out of the combined figure and named; it is never counted as zero. Spotify’s own 7-day figure is shown as a cross-check only and is never added or ranked on.',
      'A release with no capture in the window prints a dash. A dash is a missing capture; it is never a zero.',
      'Per-platform splits carry each capture’s provenance — imported, API, manual, or a passive capture.',
    ],
  };

  if (!releases.length) {
    return emptySection(entry, ctx,
      'No releases carry stream captures for this artist yet, so there is no catalog momentum to report.',
      honesty);
  }

  // ITEM 1 FIX (Codex cold-audit, HIGH): "Top by movement" must actually be
  // ranked by movement. `weekAbs` — the ABSOLUTE weekly gain — is the right
  // ranking key, never `weekDelta` (the percent): a young release's percent
  // is nulled by `_guardYoungPct` (discography-read-model.js) precisely
  // because a young baseline makes a percent misleading, but its absolute
  // movement is untouched and stays a real, comparable figure. A release
  // with NO measurable movement at all (`weekAbs === null` — no valid prior
  // anchor, e.g. a future-dated or just-added release) ranks AFTER every
  // release that has one, and can never win the leader slot — the old code
  // sorted by release-date order (no sort at all) and then substituted the
  // first row's LIFETIME TOTAL as a stand-in figure whenever its percent was
  // null, which crowned an unrelated chronologically-first (or future-dated)
  // release with a number that was never a measurement of movement.
  const ranked = releases.slice().sort((a, b) => {
    const aM = a ? a.combinedGain : null;
    const bM = b ? b.combinedGain : null;
    if (aM == null && bM == null) return 0;
    if (aM == null) return 1;
    if (bM == null) return -1;
    return bM - aM;
  });
  const anyMeasurable = isNum(ranked[0] && ranked[0].combinedGain);
  if (!anyMeasurable) {
    honesty.limits.push(limit('releases with measurable movement', 0, releases.length,
      'No release in this catalog has a valid prior capture to measure a weekly change against, so nothing here is ranked by movement.'));
  }

  // The print blocks read a release's movement as `weekAbs`; the read model no
  // longer emits it, so it carries the COMBINED gain (explicit field, never
  // Spotify's own 7-day figure) and the chart and table draw real numbers.
  const withMove = (r) => ({ ...r, weekAbs: isNum(r && r.combinedGain) ? r.combinedGain : null });
  const top = ranked.slice(0, TOP_RELEASES).map(withMove);
  honesty.limits.push(limit('releases', top.length, releases.length,
    'The strongest movers are charted; the full catalog is tabled beneath.'));

  // The owner's headline pair: the catalog's combined "how many streams we
  // got" (gain + cumulative) with the per-service breakdown, then the same
  // for the leading release. Built only from the read model's combined fields.
  const catalogWeekly = Array.isArray(disco.summary) && disco.summary[0] ? disco.summary[0].weekly || null : null;
  const catalogCombined = combinedOf(catalogWeekly);
  const blocks = [];
  if (catalogCombined) {
    blocks.push(block({
      kind: 'streams-combined',
      title: 'Streams gained, combined and by service',
      caption: 'One combined figure: each service’s gain over its own dates, added. The breakdown by service, with each span and the date its reading runs to, is beside it.',
      provenance: 'Same read as the catalog rail in Music.',
      data: { mode: 'gain', scope: 'catalog', ...catalogCombined },
    }));
  }
  blocks.push(
    block({
      kind: 'ranked-bars',
      title: `Top ${top.length} by movement`,
      caption: 'Ranked by streams gained across services, each over its own dates. Each bar is one release; its per-service breakdown is in the next block.',
      provenance: 'Same read as the catalog rail in Music.',
      data: top,
    }),
    block({
      kind: 'table',
      title: 'Full catalog',
      caption: 'Every release with a capture, with its cumulative streams and its combined gain. A dash means no comparable capture, not a zero.',
      provenance: 'Same read as the catalog rail in Music.',
      data: releases.map(withMove),
    }),
  );

  // DEPTH FIX (report R3, item 3): the two blocks above roll each release up
  // to one row and drop the per-platform split + provenance the read model
  // already returns on every release (`platformTotals`/`trackingStarted` —
  // discography-read-model.js). Surfaced here rather than silently dropped;
  // capped to the releases actually printed above (`releases`, not just the
  // charted top movers) so the split table stays in step with the full catalog.
  const releasesWithSplits = releases.filter((r) => r && Array.isArray(r.platformTotals) && r.platformTotals.length);
  if (releasesWithSplits.length) {
    blocks.push(block({
      kind: 'catalog-platform-splits',
      title: 'Per-platform splits',
      caption: 'Each release’s own cumulative total on each service, and how that figure was captured. The combined figures above are the sum of these, each over its own dates.',
      provenance: 'Same read as the catalog rail in Music.',
      data: {
        weekly: catalogWeekly,
        combined: catalogCombined,
        releases: releasesWithSplits.map((r) => ({
          id: r.id, title: r.title, platformTotals: r.platformTotals, trackingStarted: r.trackingStarted,
          combinedGain: r.combinedGain, combinedLine: r.combinedLine, lifetimeLine: r.lifetimeLine,
        })),
      },
    }));
  }

  // The ranked-then-sliced `top` array always puts every measurable release
  // ahead of every unmeasurable one, so `top[0]` is the true leader whenever
  // ANY release anywhere in the catalog has measurable movement — never a
  // release chosen only because it happened to sort first chronologically.
  // w0-4 headline contract: the figure is ONE release's streams gained over
  // the span, across its own services (the release total Music shows) — not
  // the catalog's. The sentence says so, and the window is the span measured.
  const spanWindow = span > 0 ? periodWindow(ctx, span) : null;
  const lead = anyMeasurable ? top[0] : null;
  const headline = lead
    ? {
      // "<title> gained the most streams of any release: +3,210 streams across
      // 4 of 5 services, over 7-9 days." The line is the registry's wording,
      // so the span range and the services covered are always stated.
      sentence: `${lead.title || 'One release'} gained the most streams of any release: ${lead.combinedLine}.`,
      figure: lead.combinedGain,
      unit: 'streams gained',
      // With no span this is the gain since the first capture, not an
      // all-time figure -- 'count', never 'lifetime'.
      // A combined gain whose services ran over different spans (7-9 days)
      // is not "the last N days": only a uniform window earns 'period'.
      basis: (spanWindow && lead.combined && lead.combined.everySpanIsWindow) ? 'period' : 'count',
      window: spanWindow,
      // The leader's own per-service capture dates (DESIGN §5.7: source dates
      // that differ are stated per figure).
      sources: Array.isArray(lead.platformTotals) ? lead.platformTotals : [],
      // The owner's 2026-10-12 ruling makes the combined figure THE headline;
      // it is no longer an orientation total, because its breakdown (streams-
      // combined block) and span range always travel with it.
    }
    : {
      // No substituted figure -- a lifetime total is not a measurement of
      // movement, and printing one here would be exactly the defect this
      // fix closes.
      sentence: 'No release has a measurable change over this window, so no leader can be named.',
      figure: null,
    };
  if (lead && lead.combined) {
    blocks.splice(catalogCombined ? 1 : 0, 0, block({
      kind: 'streams-combined',
      title: `${lead.title || 'Leading release'} · streams gained, combined and by service`,
      caption: 'The leading release’s combined gain with its per-service breakdown.',
      provenance: 'Same read as the catalog rail in Music.',
      data: { mode: 'gain', scope: 'release', releaseId: lead.id || null, title: lead.title || null, ...lead.combined },
    }));
  }

  return okSection(entry, ctx, {
    headline,
    blocks,
    entities: {
      releaseIds: releases.map((r) => r && r.id).filter(Boolean),
      platformKeys: sourceMix.map((s) => s && s.platformKey).filter(Boolean),
    },
    honesty: makeHonesty(honesty),
  });
}

// ── Streaming · Release detail (multi-pick: one sub-section per release) ─────
function serializeReleaseDetail(entry, ctx) {
  const { loadReleaseDetail } = require('../../read-models/discography-read-model');
  const { loadReleaseGeo } = require('../../read-models/audience-read-model');

  const picked = Array.isArray(ctx.params && ctx.params.releaseIds)
    ? ctx.params.releaseIds.filter((id) => typeof id === 'string' && id) : [];

  const honesty = {
    // w0-4: filled from the printed releases' own capture dates below.
    asOf: null,
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Catalog stream points', 'import', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Per-service figures are printed side by side; the release’s combined total is their sum, each service at its own latest reading.',
      'Geography is per-song and comes from Apple Music captures only; a release without those captures prints no map rather than an empty one.',
    ],
  };
  // NOT WINDOW-CAPABLE, DECLARED. `loadReleaseDetail`/`loadReleaseGeo` take a
  // release id and nothing else: a release's per-service splits are its running
  // totals and its geography is a single capture. A reader who set a 90-day
  // period would otherwise read these as ninety days of anything.
  const noWindow = windowLimit(ctx,
    'A release’s per-service figures are its running totals and its geography is one capture, so the report’s period does not narrow this section.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!picked.length) {
    return emptySection(entry, ctx,
      'No release was chosen for this section, so there is no detail to print.',
      honesty);
  }

  const capped = picked.slice(0, MAX_RELEASE_DETAILS);
  if (capped.length < picked.length) {
    honesty.limits.push(limit('releases', capped.length, picked.length,
      'A report prints a bounded number of release details; the rest are available in the app.'));
  }

  const blocks = [];
  const releaseIds = [];
  const placeIds = [];
  const platformKeys = [];
  const missing = [];

  for (const releaseId of capped) {
    const detail = loadReleaseDetail(ctx.accountId, releaseId);
    if (!detail || !detail.id) { missing.push(releaseId); continue; }
    releaseIds.push(detail.id);
    for (const row of (Array.isArray(detail.table) ? detail.table : [])) {
      if (row && row.platformKey) platformKeys.push(row.platformKey);
    }
    // w0-4: the release's own newest capture instant (its chart's x axis).
    const detailThrough = captureDay((detail.chart && Array.isArray(detail.chart.xLabels)) ? detail.chart.xLabels : []);
    if (detailThrough && (!honesty.asOf || detailThrough > honesty.asOf)) honesty.asOf = detailThrough;

    // Combined cumulative total beside the per-service rows (owner ruling
    // 2026-10-12). The read model's own combinedLifetime and per-platform
    // readings (each with ITS OWN data-through) are used as given; they are
    // only re-derived when an older read model did not carry them, and then a
    // row with no reading (total 0 / null) is left out, never counted as 0.
    const combinedLifetime = _releaseCombinedLifetime(detail);

    blocks.push(block({
      kind: 'release-detail',
      title: detail.title || 'Release',
      caption: 'Per-service splits, printed side by side, with their combined total.',
      provenance: detail.releaseDate ? `Released ${detail.releaseDate}.` : 'Release date not captured.',
      data: combinedLifetime ? { ...detail, combinedLifetime } : detail,
    }));

    const geo = loadReleaseGeo(ctx.accountId, releaseId) || {};
    if (geo.available) {
      // The release-geo VM nests places two levels down: platform → scope →
      // entries. Names are the shared key (there is no place id in the store),
      // which is why the bridge line never PRINTS a place name — it only proves
      // the same place appears twice.
      const geoPlatforms = Array.isArray(geo.platforms) ? geo.platforms : [];
      for (const p of geoPlatforms) {
        for (const scope of (Array.isArray(p && p.scopes) ? p.scopes : [])) {
          for (const place of (Array.isArray(scope && scope.entries) ? scope.entries : [])) {
            if (place && place.name) placeIds.push(place.name);
          }
        }
      }
      blocks.push(block({
        kind: 'geo-table',
        title: `${detail.title || 'Release'} · where it is played`,
        caption: 'A single capture of per-song geography. No movement is shown because one capture cannot show movement.',
        provenance: 'Apple Music · per-song capture.',
        data: geo,
      }));
    } else {
      blocks.push(block({
        kind: 'note',
        title: `${detail.title || 'Release'} · where it is played`,
        caption: '',
        provenance: 'Apple Music · per-song capture.',
        data: { why: 'No per-song geography has been captured for this release yet.' },
      }));
    }
  }

  if (!blocks.length) {
    return emptySection(entry, ctx,
      'The chosen releases are no longer in this artist’s catalog, so there is no detail to print.',
      honesty);
  }
  if (missing.length) {
    honesty.limits.push(limit('chosen releases', releaseIds.length, capped.length,
      'Some chosen releases are no longer in this artist’s catalog and were left out rather than invented.'));
  }

  return okSection(entry, ctx, {
    headline: {
      sentence: releaseIds.length === 1
        ? 'One release is detailed below, service by service.'
        : `${releaseIds.length} releases are detailed below, service by service.`,
      figure: null,
    },
    blocks,
    entities: { releaseIds, placeIds, platformKeys },
    honesty: makeHonesty(honesty),
  });
}

// ── Streaming · Milestones ──────────────────────────────────────────────────
function serializeMilestones(entry, ctx) {
  const { loadMilestones } = require('../../read-models/milestones-read-model');
  const vm = loadMilestones(ctx.accountId) || {};
  const milestones = Array.isArray(vm.milestones) ? vm.milestones : [];

  // w0-4: the newest milestone's own date, never the read's build stamp.
  const milestonesThrough = captureDay(milestones.map((m) => m && (m.date || m.crossedAt || m.achievedAt)));
  const honesty = {
    asOf: milestonesThrough,
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Artist milestone records', 'manual', milestonesThrough)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'A crossed milestone is a fact with the date it was crossed. Anything described as "next" is a projection from current movement and is marked as one.',
    ],
  };
  // NOT WINDOW-CAPABLE, DECLARED. `loadMilestones` takes an account and returns
  // the artist's whole timeline; a milestone is a dated fact, not a measurement
  // over a span.
  const noWindow = windowLimit(ctx,
    'Milestones are this artist’s whole timeline of dated facts, so the report’s period does not narrow them.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!vm.generatedAt) {
    return unavailableSection(entry, ctx,
      'This artist’s records could not be read, so no milestones can be printed.',
      honesty);
  }
  if (!milestones.length) {
    return emptySection(entry, ctx,
      'No milestones have been recorded for this artist yet.',
      honesty);
  }

  return okSection(entry, ctx, {
    headline: {
      sentence: milestones.length === 1 ? 'One milestone sits on this artist’s timeline.' : `${milestones.length} milestones sit on this artist’s timeline.`,
      figure: milestones.length,
      unit: 'milestones',
      basis: 'count',
    },
    blocks: [block({
      kind: 'timeline',
      title: 'Milestones',
      caption: 'Dated facts, in order.',
      provenance: 'Same read as the Timeline screen.',
      data: milestones,
    })],
    entities: {},
    honesty: makeHonesty(honesty),
  });
}

// ── Streaming · Release source mix (multi-pick: one sub-block per release) ───
//
// E-9: `loadReleaseSourceWindows` is release-detail's own "Source Breakdown"
// history — currently Pandora-only (the read model's own header). Every DATED
// window it returns is printed as one point per category on a per-category
// line, oldest first — no new differencing invented here, unlike audience.
// source-mix-shift's latest-vs-prior pair: a release's source windows are
// FEW ENOUGH (dated Pandora captures, not a weekly cadence) that the honest
// shape is the whole series, not a two-point diff.
const MAX_SOURCE_MIX_RELEASES = 6;

// Identity lookup, not a metric read (mirrors compose.js's own `_identity`
// note): a release TITLE is a column, not a derivation, so a direct read for
// the block's own title is not an E-9 second door onto the metric data.
function _releaseTitle(accountId, releaseId) {
  const { tryDb } = require('../../db/helpers/db-safe');
  const db = tryDb();
  if (!db) return null;
  try {
    const row = db.prepare('SELECT title FROM releases WHERE id = ? AND account_id = ?').get(releaseId, accountId);
    return (row && row.title) || null;
  } catch (_) { return null; }
}

function serializeReleaseSourceMix(entry, ctx) {
  const { loadReleaseSourceWindowsForReleases } = require('../../read-models/discography-read-model');

  const picked = Array.isArray(ctx.params && ctx.params.releaseIds)
    ? ctx.params.releaseIds.filter((id) => typeof id === 'string' && id) : [];

  const honesty = {
    asOf: null, // w0-4: set from the printed windows' own capture dates below
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Pandora source-mix captures', 'capture', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Categories are shares of a release’s own measured breakdown, never a listener volume — there is no compatible total stored beside them.',
      'Every dated capture window is printed, oldest first. A release with a single capture gets a one-point line, not a fabricated trend.',
    ],
  };
  // NOT WINDOW-CAPABLE, DECLARED. A release's source-mix windows are its own
  // dated captures, whatever the report's period — matching Release detail's
  // own declaration above.
  const noWindow = windowLimit(ctx,
    'A release’s source-mix windows are its own dated captures, so the report’s period does not narrow this section.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!picked.length) {
    return emptySection(entry, ctx,
      'No release was chosen for this section, so there is no source mix to print.',
      honesty);
  }

  const capped = picked.slice(0, MAX_SOURCE_MIX_RELEASES);
  if (capped.length < picked.length) {
    honesty.limits.push(limit('releases', capped.length, picked.length,
      'A report prints a bounded number of release source breakdowns; the rest are available in the app.'));
  }

  const blocks = [];
  const releaseIds = [];
  let latestAsOf = null;
  const noCapture = [];
  const windowsByRelease = loadReleaseSourceWindowsForReleases(ctx.accountId, capped);

  for (const releaseId of capped) {
    const vm = windowsByRelease[releaseId] || {};
    if (!vm.available || !Array.isArray(vm.windows) || !vm.windows.length) {
      noCapture.push(releaseId);
      continue;
    }
    releaseIds.push(releaseId);
    // Oldest first for the line — the read model returns newest-first.
    const windows = vm.windows.slice().reverse();
    for (const w of windows) if (w.capturedAt && (!latestAsOf || w.capturedAt > latestAsOf)) latestAsOf = w.capturedAt;
    const latest = windows[windows.length - 1];
    const title = _releaseTitle(ctx.accountId, releaseId) || 'Release';
    blocks.push(block({
      kind: 'release-source-mix',
      title: `${title} · source mix`,
      caption: 'Each category’s share of the release’s own measured source breakdown, across every dated capture.',
      provenance: 'Pandora · per-release source breakdown.',
      data: { releaseId, windows, topSources: (latest && latest.topSources) || [] },
    }));
  }
  honesty.asOf = latestAsOf;

  if (!blocks.length) {
    return emptySection(entry, ctx,
      'None of the chosen releases has a captured source breakdown, so there is nothing to print.',
      honesty);
  }
  if (noCapture.length) {
    honesty.limits.push(limit('releases with a source breakdown', releaseIds.length, capped.length,
      'Some chosen releases have no captured source breakdown and were left out rather than invented.'));
  }

  return okSection(entry, ctx, {
    headline: {
      sentence: releaseIds.length === 1
        ? 'One release’s source mix is detailed below, across every dated capture.'
        : `${releaseIds.length} releases’ source mix are detailed below, across every dated capture.`,
      figure: null,
    },
    blocks,
    entities: { releaseIds },
    honesty: makeHonesty(honesty),
  });
}

module.exports = {
  serializeTotalsTrends,
  serializeCatalogMomentum,
  serializeReleaseDetail,
  serializeMilestones,
  serializeReleaseSourceMix,
};
