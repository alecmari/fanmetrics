'use strict';

// SECTION: Pitching · Results & spend.
//
// E-9: loadPitchRoi is the Pitching screen's own read.
//
// TWO HONESTY RULES THIS SECTION EXISTS TO CARRY INTO PRINT:
//  1 · NULL CREDITS STAY NULL. Free pitching platforms cost nothing, and "no
//      credit system" is not "zero credits spent". Printing 0 would let a reader
//      add it into a spend column and conclude the campaign was cheaper than it
//      was. The read model returns null; this file passes null through.
//  2 · COST-PER-ACCEPTANCE ONLY WITH A REAL DENOMINATOR. Zero acceptances is not
//      an infinite cost and not a zero cost — it is a ratio that does not exist
//      yet. The read model returns null for it and the honesty payload says why,
//      so the print renderer has a reason to show instead of a number.

const { okSection, emptySection, block } = require('../section');
const { makeHonesty, scopeLine, source, limit, windowLimit, windowDays } = require('../honesty');
const { parsePitchDate } = require('../../read-models/_pitch-date');

// 2026-09-25 optimize-16 w0i (r4 verifier): a pitch date is a calendar DAY
// only when it is one. Pitch rows and events can carry display text ("Sep 25,
// 2025", "4 months ago"); compared as strings, "Sep 25, 20…" beats every
// "2026-…" date, which made Elias's all-captures lifecycle anchor on a
// non-date and read no events at all. Every date this file compares or prints
// goes through here: parsed to 'YYYY-MM-DD', or null (never guessed).
function _day(value) {
  return parsePitchDate(value);
}

/** The newest parseable day in a list of raw values, or null. */
function _newestDay(values) {
  let best = null;
  for (const v of values) {
    const d = _day(v);
    if (d && (!best || d > best)) best = d;
  }
  return best;
}

/**
 * _newestDecisionDay(accountId) → the newest accepted/declined pitch's own
 * resolution day, from the Pitching screen's read (loadPlaylisting), or null.
 * The Results & spend figure is a rate over DECIDED pitches, so its as-of is
 * the day of the newest decision it counts — a real date when one exists.
 */
function _newestDecisionDay(accountId) {
  try {
    const { loadPlaylisting } = require('../../read-models/playlisting-read-model');
    const vm = loadPlaylisting(accountId) || {};
    const subs = Array.isArray(vm.submissions) ? vm.submissions : [];
    return _newestDay(subs
      .filter((s) => s && /^(accepted|rejected)$/i.test(String(s.status || '')))
      .map((s) => s.dateResolved));
  } catch (_) {
    return null;
  }
}

function serializeResultsSpend(entry, ctx) {
  const { loadPitchRoi } = require('../../read-models/pitch-roi-read-model');
  const vm = loadPitchRoi(ctx.accountId, {}) || {};

  const funnel = vm.funnel && typeof vm.funnel === 'object' ? vm.funnel : {};
  const costs = vm.costs && typeof vm.costs === 'object' ? vm.costs : {};
  const curators = Array.isArray(vm.curators) ? vm.curators : [];
  const bySong = Array.isArray(vm.bySong) ? vm.bySong : [];
  // DEPTH FIX (report R3, item 2): `loadPitchRoi` already returns
  // `funnel.perPlatform` and `aging` on every call — verified at source
  // (pitch-roi-read-model.js) — but this section only ever printed the
  // overall funnel/costs/curators. Read here so they can be surfaced below
  // rather than silently discarded.
  const perPlatform = Array.isArray(funnel.perPlatform) ? funnel.perPlatform : [];
  const aging = Array.isArray(vm.aging) ? vm.aging : [];
  const submitted = Number.isFinite(funnel.submitted) ? funnel.submitted : 0;

  const honesty = {
    // w0-4: no build stamp and no requested window end as a data date.
    // w0i (r4 verifier): the day of the newest decided pitch the rate counts
    // (its own resolution date), or null when no decision carries a date.
    asOf: _newestDecisionDay(ctx.accountId),
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Pitch submissions recorded on this device', 'manual', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Credits are blank for platforms that have no credit system. A blank is not a zero.',
      'Cost per acceptance is printed only when there is at least one acceptance to divide by.',
    ],
  };

  // NOT WINDOW-CAPABLE, DECLARED. `loadPitchRoi` takes no date range — its
  // funnel and spend are every submission this device has recorded for the
  // artist. Without this line a reader who set a 90-day period would read a
  // whole campaign's spend as ninety days of spend, which is the kind of
  // arithmetic an exported PDF is never one refresh from correcting.
  // D5 (2026-09-25 optimize-16 w2pre): the counts are one row per real pitch —
  // Daily Playlists re-capture twins are folded at read time. Say so, with the
  // exact number, so a reader comparing against an older export sees why.
  const dd = vm.pitchDedupe && typeof vm.pitchDedupe === 'object' ? vm.pitchDedupe : null;
  if (dd && Number.isFinite(dd.twinsFolded) && dd.twinsFolded > 0) {
    honesty.methods.push(
      `${dd.twinsFolded} duplicate ${dd.twinsFolded === 1 ? 'row' : 'rows'} from re-captures counted once (${dd.rawRows} stored rows, ${dd.uniqueRows} pitches).`);
  }

  const noWindow = windowLimit(ctx,
    'Pitching counts and spend cover every submission recorded for this artist, so the report’s period does not narrow them.');
  if (noWindow) honesty.limits.push(noWindow);

  if (!submitted) {
    return emptySection(entry, ctx,
      'No pitching activity has been recorded for this artist.',
      honesty);
  }

  if (costs.costPerAcceptance == null) {
    honesty.limits.push(limit('cost per acceptance', null, null,
      'Nothing has been accepted yet, so there is no denominator to divide spend by.'));
  }
  if (Number.isFinite(funnel.pending) && funnel.pending > 0) {
    honesty.stale.push({
      what: 'Pending pitches',
      why: `${funnel.pending} submissions have no outcome yet, so the acceptance rate can still move.`,
    });
  }

  const blocks = [
    block({
      kind: 'funnel',
      title: 'Submissions and outcomes',
      caption: 'Counts of what was sent and what came back. Pending is its own outcome, not a rejection.',
      provenance: 'Same read as the Pitching screen.',
      data: funnel,
    }),
    block({
      kind: 'spend',
      title: 'Spend',
      caption: 'Blank credits mean the platform has no credit system.',
      provenance: 'Same read as the Pitching screen.',
      data: costs,
    }),
  ];
  if (curators.length) {
    blocks.push(block({
      kind: 'table',
      title: 'Curators',
      caption: 'Who was pitched and how they responded.',
      provenance: 'Same read as the Pitching screen.',
      data: curators,
    }));
  }
  if (perPlatform.length) {
    blocks.push(block({
      kind: 'pitch-platform-funnel',
      title: 'Funnel by platform',
      caption: 'The same submitted/accepted/declined/waiting counts above, broken out per platform.',
      provenance: 'Same read as the Pitching screen.',
      data: perPlatform,
    }));
  }
  if (aging.length) {
    blocks.push(block({
      kind: 'pitch-aging',
      title: 'Pending pitches, oldest first',
      caption: 'Pitches with no outcome yet, ranked by how long they have been waiting.',
      provenance: 'Same read as the Pitching screen.',
      data: aging,
    }));
  }
  if (bySong.length) {
    blocks.push(block({
      kind: 'pitch-by-song',
      title: 'By song',
      caption: 'Per-song campaign stats, where a platform publishes them.',
      provenance: 'Same read as the Pitching screen.',
      data: bySong,
    }));
  }

  if (aging.length) {
    honesty.methods.push('Aging is measured from the date pitched to today; a pitch with no recorded date sorts last rather than claiming to be the oldest.');
  }
  if (bySong.length) {
    honesty.methods.push('Per-song campaign stats are published by whichever platform captured them — today that is SubmitHub only, so a song pitched elsewhere has no row here.');
  }

  return okSection(entry, ctx, {
    headline: {
      // 2026-09-25 optimize-16 w0r (r4-report fix round): the rate is
      // accepted ÷ DECIDED pitches (accepted + declined; pitch-roi-read-model
      // `_funnel`), so the sentence names that base. It used to say "120 of
      // 462 pitches were accepted" (26.0%) directly under 27.1 (= 120 / 442
      // decided, 20 still waiting) — the cover contradicting itself.
      sentence: _resultsSentence(funnel, submitted),
      figure: funnel.acceptRatePct == null ? null : funnel.acceptRatePct,
      // w0-4: every submission ever recorded — not windowed (see noWindow).
      unit: 'percent of decided pitches accepted',
      basis: 'lifetime',
    },
    blocks,
    // Pitching rows name a TRACK by title and slug, not a release id, so this
    // section contributes no release subject — only the platforms it was pitched
    // on. A bridge asserted from a title match would be exactly the coincidental
    // string match §2.5b forbids.
    entities: {
      platformKeys: Array.from(new Set([
        ...bySong.map((s) => s && s.platformKey).filter(Boolean),
        ...perPlatform.map((p) => p && p.platformKey).filter(Boolean),
        ...aging.map((a) => a && a.platform).filter(Boolean),
      ])),
    },
    honesty: makeHonesty(honesty),
  });
}

// SECTION: Pitching · Funnel over time.
//
// Sourced from `loadTimeline`'s `lanes.pitching` (timeline-read-model.js) — an
// EVENT list, not a bucketed series. No read model buckets pitching events by
// week (E-9 forbids inventing a new collector for one section), so this
// serializer Monday-buckets the lane itself — the SAME convention comment-
// intel-read-model.js's `_mondayOf` already uses for its own week bucketing.
//
// `loadTimeline` takes an explicit [startIso, endIso] pair rather than
// anchoring its own span the way loadTrends/loadDiscography do. Pitch dates
// are real calendar dates a curator or this artist chose, not lagged capture
// instants, so — unlike a snapshot series — anchoring "no period chosen" on
// TODAY is honest here: it means the last N calendar days up to today, which
// is what a reader who set "last 90 days" on a report generated today expects.
// "All captures" (report window days === 0) widens the start to a fixed
// distant epoch rather than querying MIN(date) first — cheaper, and
// behaviorally identical to "no lower bound" for any real artist's history.
const _EPOCH_START_ISO = '1970-01-01T00:00:00.000Z';

// W4: a sentinel far enough out that a discovery query bounded [EPOCH, this]
// returns the pitching lane's ENTIRE history — used only to find the lane's
// own max event date when the composer supplies no explicit window end.
// loadTimeline requires both bounds (timeline-read-model.js's own contract),
// so there is no "unbounded" call; this sentinel is the honest substitute.
const _FAR_FUTURE_ISO = '9999-12-31T23:59:59.999Z';

// Mirrors comment-intel-read-model.js's `_mondayOf` (same UTC-calendar-date,
// Monday-start convention) — kept local/minimal here for the same reason that
// file keeps its own copy rather than a shared import: only weekStart is
// needed, and a tiny date helper is cheaper to duplicate than to couple two
// read-model-adjacent files together for one function.
function _mondayOf(dateStr) {
  // w0i: parsed first, so a display-text day ("Sep 25, 2025") is bucketed by
  // its real date instead of dropped, and a non-date is skipped.
  const day = _day(dateStr);
  if (!day) return null;
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const isoDow = dow === 0 ? 7 : dow; // 1..7, Mon..Sun
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() - (isoDow - 1));
  return monday.toISOString().slice(0, 10);
}

/**
 * _resultsSentence(funnel, submitted) → the Results & spend headline sentence.
 * Names the decided-pitch base the accept rate is computed over, and how many
 * pitches are still waiting, so the sentence and the percent always agree.
 */
function _resultsSentence(funnel, submitted) {
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const accepted = n(funnel && funnel.accepted);
  const decided = accepted + n(funnel && funnel.rejected);
  const pending = n(funnel && funnel.pending);
  const fmt = (v) => Number(v).toLocaleString('en-US');
  const waiting = pending > 0
    ? ` ${fmt(pending)} ${pending === 1 ? 'is' : 'are'} still waiting.`
    : '';
  if (accepted > 0 && decided > 0) {
    return `${fmt(accepted)} of ${fmt(decided)} decided pitch${decided === 1 ? ' was' : 'es were'} accepted.${waiting}`;
  }
  if (decided > 0) {
    return `None of ${fmt(decided)} decided pitch${decided === 1 ? '' : 'es'} ${decided === 1 ? 'was' : 'were'} accepted.${waiting}`;
  }
  return `${fmt(submitted)} pitch${submitted === 1 ? ' was' : 'es were'} submitted; none has an outcome yet.`;
}

function serializeLifecycle(entry, ctx) {
  const { loadTimeline } = require('../../read-models/timeline-read-model');
  const { isoDateNDaysBefore } = require('../../read-models/_date-utils');

  const days = windowDays(ctx);

  // W4 fix: the wall clock is never this section's anchor. With an explicit
  // window end from the composer, use it. With none, run one discovery read
  // of the FULL (unbounded, via the far-future sentinel) pitching lane so the
  // anchor becomes the lane's OWN max event date — the same dataset-clock
  // rule compose.js's `_coverPeriod` comment states for the cover: "never the
  // wall clock and never a date this engine fabricated."
  let endIso;
  if (ctx.window && ctx.window.end) {
    endIso = `${String(ctx.window.end).slice(0, 10)}T23:59:59.999Z`;
  } else if (ctx.captureClock && days > 0) {
    // w0-4: the report's period ends on the artist's newest capture, the same
    // day the cover names — so this lane counts the same span as every other.
    endIso = `${String(ctx.captureClock).slice(0, 10)}T23:59:59.999Z`;
  } else {
    const discovery = loadTimeline(ctx.accountId, { startIso: _EPOCH_START_ISO, endIso: _FAR_FUTURE_ISO }) || {};
    const discovered = (discovery.lanes && Array.isArray(discovery.lanes.pitching)) ? discovery.lanes.pitching : [];
    // w0i: parsed days only — a display-text date never wins a string max.
    const maxDate = _newestDay(discovered.map((e) => e && e.date));
    // No events anywhere: fall through with a null-dated bound the empty
    // state below reports honestly — never the wall clock as a stand-in.
    endIso = maxDate ? `${maxDate}T23:59:59.999Z` : null;
  }

  // W5 fix: `isoDateNDaysBefore(endDate, days)` paired with an inclusive
  // end-of-day endIso spans `days + 1` calendar days (both ends inclusive).
  // `days - 1` back from the end date makes the actual printed span match
  // the honesty text below verbatim ("the report's period of N days") —
  // chosen over restating the text so pitching's stated period means exactly
  // what comment-intel's identical phrasing implies for its own window.
  const startIso = (endIso && days > 0)
    ? `${isoDateNDaysBefore(endIso.slice(0, 10), Math.max(0, days - 1))}T00:00:00.000Z`
    : _EPOCH_START_ISO;

  const timeline = endIso ? (loadTimeline(ctx.accountId, { startIso, endIso }) || {}) : {};
  const events = (timeline.lanes && Array.isArray(timeline.lanes.pitching)) ? timeline.lanes.pitching : [];

  const honesty = {
    // w0-4: the newest pitch event's own date, or nothing. w0i: the newest
    // PARSEABLE day among the events (the last event need not be the newest,
    // and a display-text date is not a day).
    asOf: _newestDay(events.map((e) => e && e.date)),
    // ARTIST-LEVEL, matching Results & spend above — pitches are submitted per
    // track/artist, never per persona, and loadTimeline takes no personaId.
    scope: scopeLine(ctx, { artistLevel: true }),
    sources: [source('Pitch submissions and status events recorded on this device', 'manual', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Weeks start on Monday, UTC calendar date.',
      'Events are counted, not pitches: an acceptance notice that cannot be matched to its pitch counts on its own, and a pitch with no date is not counted, so these totals can differ from Results & spend.',
      '"Other movement" is a stage change with no accept or reject yet — a status update, not an outcome.',
      days
        ? `Events are counted over the report’s period of ${days} days.`
        : 'Events are counted over this artist’s full recorded pitching history.',
    ],
  };

  if (!events.length) {
    return emptySection(entry, ctx,
      'No pitching activity fell in this window, so there is no funnel to report.',
      honesty);
  }

  const byWeek = new Map();
  const platformKeys = [];
  for (const e of events) {
    if (e && e.platform) platformKeys.push(e.platform);
    const weekStart = _mondayOf(e && e.date);
    if (!weekStart) continue;
    if (!byWeek.has(weekStart)) byWeek.set(weekStart, { weekStart, submitted: 0, accepted: 0, rejected: 0, other: 0 });
    const w = byWeek.get(weekStart);
    if (e.kind === 'submitted') w.submitted += 1;
    else if (e.kind === 'accepted') w.accepted += 1;
    else if (e.kind === 'rejected') w.rejected += 1;
    else w.other += 1;
  }
  const weeks = Array.from(byWeek.values()).sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1));

  if (!weeks.length) {
    return emptySection(entry, ctx,
      'No pitching activity fell in this window, so there is no funnel to report.',
      honesty);
  }

  const totals = weeks.reduce((acc, w) => ({
    submitted: acc.submitted + w.submitted,
    accepted: acc.accepted + w.accepted,
  }), { submitted: 0, accepted: 0 });

  return okSection(entry, ctx, {
    headline: {
      // N2 fix: `totals` only sums `submitted`/`accepted`, not the full
      // funnel (rejected/other are never added in) — the sentence must say
      // "submitted" rather than claim every funnel event "moved through".
      // r4 fix round (2026-09-25 optimize-16 w0r): the figure is ACCEPTANCES,
      // so the sentence leads with them ("15 pitches were accepted and 30
      // submitted …") instead of printing "30 pitches were submitted" under a
      // bare 15.
      // w0i (2026-09-25, r4 verifier follow-through): these are DATED EVENTS
      // (the Timeline's Pitching lane), not pitches. With the date-compare
      // bug fixed, Elias's all-captures cover gained "129" beside Results &
      // spend's "120 of 442 decided pitches" — an unmatched acceptance notice
      // counts on its own and an undated pitch not at all — so the sentence
      // and unit say what is counted instead of "pitches were accepted".
      sentence: `${totals.accepted} acceptance${totals.accepted === 1 ? '' : 's'} and ${totals.submitted} submission${totals.submitted === 1 ? '' : 's'} were recorded across ${weeks.length} week${weeks.length === 1 ? '' : 's'}, counted by dated event.`,
      // N1 fix: totals.accepted is always a defined, real count (reduce seeds
      // it at 0) — `|| null` would collapse a genuine 0 accepted into typed
      // absence, the exact bug class N1 names elsewhere in this file.
      figure: totals.accepted == null ? null : totals.accepted,
      unit: 'acceptances recorded',
      basis: days > 0 ? 'period' : 'lifetime',
      window: days > 0 && endIso
        ? { days, start: startIso.slice(0, 10), end: endIso.slice(0, 10) }
        : null,
    },
    blocks: [block({
      kind: 'pitch-lifecycle',
      title: 'Funnel over time',
      caption: 'Submitted, accepted, declined and other movement, bucketed by the Monday of each week.',
      provenance: 'Same events as the Timeline’s Pitching lane.',
      data: { weeks },
    })],
    // Pitching rows name a track/curator, never a release id (matches Results
    // & spend's own entities note above) — only the platforms pitched on
    // contribute a bridge subject.
    entities: { platformKeys: Array.from(new Set(platformKeys)) },
    honesty: makeHonesty(honesty),
  });
}

module.exports = { serializeResultsSpend, serializeLifecycle };
