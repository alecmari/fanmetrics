'use strict';

// SECTION: This period · What changed — the Today door, serialized.
//
// E-9: this is the SAME read Today's briefing renders (loadBriefing) plus the
// same surge read its surge rail renders (loadSurge). Nothing here re-derives a
// mover, a z-score or a growth percentage; if the figure printed in the report
// disagrees with Today, the read model is wrong, not this file.
//
// B-1/B-2 are the print renderer's laws (a page never ends on a red number;
// down-moves carry equal weight), and this serializer is what makes them
// possible: movers ship in the read model's own order with their direction
// intact, so the renderer can honor B-2 without re-sorting and can honor B-1 by
// placement. Dropping down-movers here to make the report read well would be the
// exact dishonesty B-2 exists to forbid, so they are never filtered.
//
// DATASET CLOCK, NEVER WALL CLOCK: asOf is the newest capture date the
// briefing's series hold (`briefing.dataThrough`), and the mover window ends on
// the artist's newest capture (`ctx.captureClock`), and the section's stale
// flags come from the briefing's honesty block — not from Date.now().
// 2026-09-25 optimize-16 w0-4: this used to be `briefing.generatedAt`, the
// instant the read ran, in UTC — which put "captures through 2026-09-25" on a
// report whose newest capture was 2026-09-21.

const { okSection, emptySection, block } = require('../section');
const { makeHonesty, scopeLine, source, limit, windowDays, windowLimit } = require('../honesty');
const { reportPlatformLabel } = require('../platform-labels');

const MAX_SURGES = 6;

// Owner language for the briefing's four mover metrics. E-7's ban on
// engineering vocabulary is a SURFACE ban, and a report is a surface: printing
// "streamsTotal moved the most" would put a field name in someone's PDF. An
// unmapped key falls back to a generic sentence rather than leaking the slug.
// w0-4 headline contract: what each like-for-like mover's figure counts.
// Streams is a flow compared with the period before, so its unit says so.
//
// 2026-09-25 optimize-16 w0i (r4 verifier): every briefing mover is summed
// across platforms (`platform: null`), so its figure is an ORIENTATION TOTAL
// and the unit says so on the cover — "streams, change vs the period before"
// never said it added Spotify, Apple Music and YouTube Music together (and
// the services' captures end on different days). The same holds for the
// followers level, which adds accounts together.
const MOVER_UNITS = Object.freeze({
  followers: 'followers, all accounts added together (orientation only)',
  streamsTotal: 'streams, all services added together (orientation only), change vs the period before',
});

// What each orientation total adds up, for honesty.orientationTotals (the
// colophon and the print renderer label it from here).
const MOVER_ORIENTATION = Object.freeze({
  followers: 'Followers across accounts',
  streamsTotal: 'Streams across services',
});
const ORIENTATION_WHY = 'Adds figures captured on different days from different services — orientation only, never a total.';

const MOVER_LABELS = Object.freeze({
  followers: 'Followers',
  engagement: 'Engagement',
  postViews: 'Post views',
  streamsTotal: 'Streams',
});

// 2026-09-24 optimize-16 (U24) — THE COVER FIGURE MUST BE A MEASURED MOVEMENT.
// The briefing's `engagement` and `postViews` movers are not movements: each is
// the LIFETIME likes+comments (or views) of the posts PUBLISHED inside a window,
// summed across every platform, then compared with the posts published in the
// window before (trends-hub `_postFlows` contract: "a consumer must never
// difference this series"). Elias Thorne's 90-day cover printed "−1,566,907 ·
// Engagement moved the most" — the spring's posts simply had more lifetime
// likes than the summer's, totalled across platforms (law A27). Those two
// measures are left out of this section entirely (per-post figures live in the
// post sections), and the headline figure is taken only from a mover whose
// change is like-for-like: a real `delta`, not a partly-captured prior period
// ('thin'), not a total whose accounts changed ('cohort-change'), not 'missing'.
const POST_COHORT_METRICS = new Set(['engagement', 'postViews']);
const NOT_LIKE_FOR_LIKE = new Set(['thin', 'cohort-change', 'missing']);

function isMeasuredMove(m) {
  return !!m && m.delta != null && Number.isFinite(Number(m.delta))
    && !NOT_LIKE_FOR_LIKE.has(m.deltaPctReason);
}

/** The last YYYY-MM-DD in a mover's own series, or null. */
function _lastSeriesDay(m) {
  const series = (m && Array.isArray(m.series)) ? m.series : [];
  let best = null;
  for (const p of series) {
    const d = p && p.date ? String(p.date).slice(0, 10) : null;
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && (!best || d > best)) best = d;
  }
  return best;
}

/**
 * _leadSources(lead, through) → [{ label, through }] for the cover: each
 * contributing service and its own newest point (briefing `serviceThrough`),
 * else one line for the whole total ("All services" / "All accounts").
 */
function _leadSources(lead, through) {
  const per = Array.isArray(lead && lead.serviceThrough) ? lead.serviceThrough : [];
  const rows = per
    .filter((s) => s && s.platform && typeof s.through === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.through))
    .map((s) => ({ label: reportPlatformLabel(s.platform), through: s.through }));
  if (rows.length) {
    // One line per service label (two handles on one service keep the newer).
    const byLabel = new Map();
    for (const r of rows) {
      const prev = byLabel.get(r.label);
      if (!prev || r.through > prev.through) byLabel.set(r.label, r);
    }
    return [...byLabel.values()].sort((a, b) => a.label.localeCompare(b.label));
  }
  const whole = lead && lead.metricKey === 'followers' ? 'All accounts' : 'All services';
  return [{ label: whole, through: _lastSeriesDay(lead) || through }];
}

function serializeWhatChanged(entry, ctx) {
  const { loadBriefing } = require('../../read-models/briefing-read-model');
  const { loadSurge } = require('../../read-models/surge-read-model');

  // THE PERIOD REACHES ONE HALF OF THIS SECTION AND NOT THE OTHER, AND IT SAYS
  // SO. `loadBriefing` windows its movers on `windowDays` (its own default is
  // 7), so the report's period genuinely narrows "what moved". `loadSurge` has
  // no window at all — a surge is measured against each subject's own recent
  // baseline — so the period cannot narrow it and the honesty payload declares
  // that rather than letting the two halves read as one windowed claim.
  const days = windowDays(ctx);
  const bOpts = days ? { windowDays: days } : {};
  if (ctx.captureClock) bOpts.asOfDate = ctx.captureClock;
  const briefing = loadBriefing(ctx.accountId, bOpts) || {};
  const through = briefing.dataThrough ? String(briefing.dataThrough).slice(0, 10) : null;
  const surge = loadSurge(ctx.accountId, { personaId: ctx.personaId || undefined }) || {};

  const allMovers = Array.isArray(briefing.movers) ? briefing.movers : [];
  const movers = allMovers.filter((m) => m && !POST_COHORT_METRICS.has(m.metricKey));
  const droppedPostTotals = allMovers.length !== movers.length;
  const surges = Array.isArray(surge.items) ? surge.items : [];
  const signals = briefing.signals && typeof briefing.signals === 'object' ? briefing.signals : {};
  const bHonesty = briefing.honesty && typeof briefing.honesty === 'object' ? briefing.honesty : {};

  const scope = scopeLine(ctx);
  // The briefing's stale entries are { platform, daysStale } — daysStale null
  // means "no capture at all", which is a different (worse) fact than "N days
  // behind" and is worded as such rather than collapsed into a number.
  const stale = (Array.isArray(bHonesty.stalePlatforms) ? bHonesty.stalePlatforms : []).map((p) => ({
    what: (p && p.platform) || 'a connection',
    why: (p && Number.isFinite(p.daysStale))
      ? `No capture for ${p.daysStale} days, so its movement inside this window is unknown rather than flat.`
      : 'No capture at all, so its movement is unknown rather than flat.',
  }));

  const honesty = {
    asOf: through,
    scope,
    sources: [source('Captures on this device', 'capture', through)],
    stale,
    limits: [
      limit('movers', movers.length, null, 'The briefing ranks the strongest moves; the rest are unchanged or below its confidence gate.'),
    ],
    orientationTotals: [],
    methods: [
      ...(droppedPostTotals
        ? ['Post engagement and views are not listed here: they are per-post figures, and adding them up across platforms or comparing one period’s posts with another’s would not measure a change.']
        : []),
      'Movement is measured between captures, not between calendar days — a platform with no capture in the window shows as a gap, never as zero.',
      days
        ? `What moved is measured over the report’s period of ${days} days.`
        : 'What moved is measured over the briefing’s own recent window, because this report covers all captures rather than a set period.',
    ],
  };
  const surgeNote = windowLimit(ctx,
    'The surges below are measured against each subject’s own recent baseline, so the report’s period does not narrow them.');
  if (surgeNote && surges.length) honesty.limits.push(surgeNote);

  if (!briefing.generatedAt) {
    return emptySection(entry, ctx,
      'No captures were readable for this artist, so nothing can be said about what changed.',
      { ...honesty, asOf: null });
  }
  if (!movers.length && !surges.length) {
    return emptySection(entry, ctx,
      'Nothing moved enough to report in this window. The captures ran; they simply show a steady period.',
      honesty);
  }

  const blocks = [];
  if (movers.length) {
    blocks.push(block({
      kind: 'mover-list',
      title: 'What moved',
      caption: 'Ranked by size of move. Down-moves are listed with the same weight as up-moves.',
      provenance: through ? `From captures through ${through}.` : 'From this artist’s captures.',
      data: movers,
    }));
  }
  if (surges.length) {
    const shown = surges.slice(0, MAX_SURGES);
    honesty.limits.push(limit('surges', shown.length, surges.length,
      'The strongest surges are printed; the rest are in the app.'));
    blocks.push(block({
      kind: 'surge-list',
      title: 'Surging now',
      caption: 'Each surge is measured against that post or release’s own baseline, never against another account.',
      provenance: 'Same read as Today’s surge rail.',
      data: shown,
    }));
  }
  if (Array.isArray(signals.milestonesCrossed) && signals.milestonesCrossed.length) {
    blocks.push(block({
      kind: 'signal-list',
      title: 'Crossed this period',
      caption: 'A crossed milestone is a fact with a date.',
      provenance: 'From the artist’s own milestone records.',
      data: signals.milestonesCrossed,
    }));
  }

  // A mover is ARTIST-LEVEL and keyed by METRIC, not by platform (the briefing
  // read model sets `platform: null` deliberately), so the headline names the
  // metric that moved — naming a platform here would attribute an artist-level
  // move to one connection.
  //
  // U24: the figure comes only from a like-for-like mover (see isMeasuredMove).
  // When the top-ranked mover is not like-for-like, the sentence says which
  // measure LED among the comparable ones instead of crowning it outright; when
  // none is comparable, no figure is printed at all (absent, never a guess).
  const lead = movers.find(isMeasuredMove) || null;
  const leadLabel = lead ? MOVER_LABELS[lead.metricKey] : null;
  let headline;
  if (lead) {
    const isTop = lead === movers[0];
    const d = Number(lead.delta);
    // Streams is a FLOW (streams gained per period): its figure is how many
    // more or fewer were gained than in the period before — never "streams
    // lost". The sentence says which, so a negative reads as what it is.
    const flowTail = lead.metricKey === 'streamsTotal'
      ? (d < 0 ? ': fewer were gained than in the period before.'
        : (d > 0 ? ': more were gained than in the period before.' : ': the same number as the period before.'))
      : ' this period.';
    const measuredDays = days || (Number.isInteger(briefing.windowDays) ? briefing.windowDays : 7);
    // w0i: the sentence names the total as added up across services/accounts.
    const subject = leadLabel
      ? (lead.metricKey === 'streamsTotal' ? `${leadLabel}, all services added together,`
        : (lead.metricKey === 'followers' ? `${leadLabel}, all accounts added together,` : leadLabel))
      : null;
    headline = {
      sentence: subject
        ? (isTop
          ? `${subject} moved the most${flowTail}`
          : `${subject} moved the most of the measures that compare like for like${flowTail}`)
        : 'One measure moved further than the others this period.',
      figure: d,
      unit: MOVER_UNITS[lead.metricKey] || null,
      basis: 'period',
      window: { days: measuredDays, start: briefing.windowStart || null, end: briefing.asOfDate || null },
      // r4 fix round (2026-09-25 optimize-16 w0r): how far THIS measure's
      // data runs, stated explicitly so the cover never borrows the surge
      // rail's services. w0i: ONE ENTRY PER SERVICE — the summed series' own
      // last date is the newest service's, which let the cover print Delia's
      // 30-day streams change with no note while Spotify's captures ended
      // Sep 20 and Apple Music's Sep 19 (only YouTube Music ran to Sep 24).
      // Without a per-service breakdown the line is labelled as the total's,
      // never as if "Streams" were a service.
      sources: _leadSources(lead, through),
      // 2026-09-25 optimize-16 w2b2 (u28 fix round): an orientation total adds
      // services (or accounts) together, so it never stands on the cover —
      // the same document's deck prints "Figures from different platforms are
      // never added together." compose.js _coverVerdict refuses it by this flag.
      orientation: !!MOVER_ORIENTATION[lead.metricKey],
    };
    if (MOVER_ORIENTATION[lead.metricKey]) {
      honesty.orientationTotals.push({ label: MOVER_ORIENTATION[lead.metricKey], why: ORIENTATION_WHY });
    }
  } else if (movers.length) {
    headline = {
      sentence: 'No measure has a like-for-like change to lead with this period; the note beside each says why.',
      figure: null,
    };
  } else {
    headline = { sentence: 'Activity surged without a leading mover this period.', figure: null };
  }

  // Movers contribute no entity id (they are artist-level metric rollups), so
  // the bridge substrate here comes only from the surge items, which name a real
  // release or post.
  const entities = {
    platformKeys: surges.map((s) => s && s.platform).filter(Boolean),
    releaseIds: surges.filter((s) => s && s.kind === 'release').map((s) => s.id).filter(Boolean),
    postIds: surges.filter((s) => s && s.kind === 'post').map((s) => s.id).filter(Boolean),
  };

  return okSection(entry, ctx, { headline, blocks, entities, honesty: makeHonesty(honesty) });
}

// ── SECTION: This period · Coming up ─────────────────────────────────────────
//
// 2026-09-25 optimize-16 w2b2 (u28, DESIGN-1.6 §5.7: "a new period.coming-up
// section"; the Present deck's "Coming up" slide — for Elias Thorne this
// includes "Blue Skies · Nov 13"). Dated facts AFTER the artist's newest
// capture (ctx.captureClock), never after the wall clock: a report dated
// Sep 21 lists what is still ahead of Sep 21.
//
//   release  a release whose stored release_date is after the clock
//   window   a release window still open, or not yet started (release_windows,
//            not cleared)
//   goal     an active goal with a deadline after the clock
//   task     an open journal task with a due day after the clock
//
// Nothing is forecast and nothing is counted: every row is a stored date and
// a stored title. Deleted releases (deleted_releases tombstones) and cleared
// windows never appear. At most COMING_UP_CAP rows print; the rest are
// counted in the honesty limits, never dropped silently.

const COMING_UP_CAP = 8;
const COMING_UP_HORIZON_DAYS = 365;

function _isoDay(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}

function _addDays(day, n) {
  const t = Date.parse(day + 'T12:00:00Z');
  if (!Number.isFinite(t)) return null;
  return new Date(t + n * 86400000).toISOString().slice(0, 10);
}

function _normTitle(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * loadComingUp(db, accountId, clockDay) → { items, total }.
 * items: [{ kind, day, endDay, title, id }] sorted by day then kind then title.
 * Pure SELECTs on the handle given.
 */
// Row kinds (not block kinds): named here so a block-kind census that reads
// `kind: '…'` literals in this directory never mistakes a row for a block.
const ITEM = Object.freeze({ release: 'release', window: 'window', goal: 'goal', task: 'task' });

function loadComingUp(db, accountId, clockDay) {
  const out = [];
  if (!db || !accountId || !clockDay) return { items: [], total: 0 };
  const horizon = _addDays(clockDay, COMING_UP_HORIZON_DAYS);
  const safe = (fn) => { try { return fn(); } catch (_) { return []; } };

  const tomb = new Set(safe(() => db.prepare(
    'SELECT normalized_title AS t FROM deleted_releases WHERE account_id = ?',
  ).all(accountId)).map((r) => r.t));
  for (const r of safe(() => db.prepare(`
      SELECT id, title, release_type, release_date FROM releases
       WHERE account_id = ? AND release_date IS NOT NULL
         AND substr(release_date, 1, 10) > ? AND substr(release_date, 1, 10) <= ?`,
  ).all(accountId, clockDay, horizon))) {
    if (tomb.has(_normTitle(r.title))) continue;
    out.push({ kind: ITEM.release, day: _isoDay(r.release_date), endDay: null, title: String(r.title || ''), id: String(r.id), releaseType: r.release_type || null });
  }
  for (const w of safe(() => db.prepare(`
      SELECT id, release_ref, release_title, start_day, end_day FROM release_windows
       WHERE account_id = ? AND cleared_at IS NULL AND end_day > ? AND start_day <= ?`,
  ).all(accountId, clockDay, horizon))) {
    const upcoming = w.start_day > clockDay;
    out.push({
      kind: ITEM.window, day: upcoming ? w.start_day : w.end_day, endDay: w.end_day, startDay: w.start_day,
      state: upcoming ? 'starts' : 'ends',
      title: String(w.release_title || ''), id: String(w.id), releaseRef: String(w.release_ref || ''),
    });
  }
  for (const g of safe(() => db.prepare(`
      SELECT id, title, window_anchor FROM goals
       WHERE account_id = ? AND status = 'active' AND window_unit = 'deadline'
         AND window_anchor > ? AND window_anchor <= ?`,
  ).all(accountId, clockDay, horizon))) {
    out.push({ kind: ITEM.goal, day: _isoDay(g.window_anchor), endDay: null, title: String(g.title || ''), id: String(g.id) });
  }
  for (const t of safe(() => db.prepare(`
      SELECT id, body, due FROM journal_notes
       WHERE account_id = ? AND kind = 'task' AND done_at IS NULL AND deleted_at IS NULL
         AND due IS NOT NULL AND due > ? AND due <= ?`,
  ).all(accountId, clockDay, horizon))) {
    const first = String(t.body || '').split(/\r?\n/)[0].trim();
    out.push({ kind: ITEM.task, day: t.due, endDay: null, title: first.length > 80 ? first.slice(0, 79) + '…' : first, id: String(t.id) });
  }
  const order = { release: 0, window: 1, goal: 2, task: 3 };
  out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)
    || (order[a.kind] - order[b.kind]) || a.title.localeCompare(b.title));
  return { items: out.filter((x) => x.day), total: out.length };
}

const COMING_UP_KIND_WORDS = Object.freeze({
  release: 'Release', window: 'Release window', goal: 'Goal deadline', task: 'Task due',
});

function serializeComingUp(entry, ctx) {
  const { tryDb } = require('../../db/helpers/db-safe');
  const { wDay } = require('../../read-models/presentation/usual-words');
  const clockDay = _isoDay(ctx && ctx.captureClock);
  const scope = scopeLine(ctx);
  const baseHonesty = {
    asOf: clockDay,
    scope,
    sources: [source('Releases, release windows, goals and tasks saved in this app', 'owner', null)],
    stale: [],
    limits: [],
    orientationTotals: [],
    methods: [
      'Listed by the date saved with each one, counted from the artist’s newest capture'
        + (clockDay ? ` (${wDay(clockDay)})` : '') + ', not from today.',
    ],
  };
  if (!clockDay) {
    return emptySection(entry, ctx,
      'This artist has no captures yet, so there is no date to count forward from.', baseHonesty);
  }
  const { items, total } = loadComingUp(tryDb(), ctx.accountId, clockDay);
  const refYear = Number(clockDay.slice(0, 4));
  const rows = items.slice(0, COMING_UP_CAP).map((it) => {
    const day = wDay(it.day, refYear);
    let dayText = day;
    if (it.kind === 'window') {
      dayText = it.state === 'starts'
        ? `${wDay(it.startDay, refYear)}\u2009\u2013\u2009${wDay(it.endDay, refYear)}`
        : `ends ${wDay(it.endDay, refYear)}`;
    }
    const title = it.title || (it.kind === 'window' ? 'A release' : 'Untitled');
    return {
      kind: it.kind,
      kindWord: COMING_UP_KIND_WORDS[it.kind] || '',
      day: it.day,
      dayText,
      title,
      // The one line the deck and the document print: "Blue Skies · Nov 13".
      line: `${title} · ${dayText}`,
      id: it.id,
    };
  });
  if (total > rows.length) {
    baseHonesty.limits.push(limit('dated items', rows.length, total,
      'The nearest dates are listed; the rest are in Music and the Journal.'));
  }
  if (!rows.length) {
    return emptySection(entry, ctx,
      `Nothing saved in this app is dated after ${wDay(clockDay, refYear)}: no announced release, open release window, goal deadline or task due.`,
      baseHonesty);
  }
  const first = rows[0];
  return okSection(entry, ctx, {
    headline: {
      sentence: rows.length === 1
        ? `Next: ${first.line}.`
        : `Next: ${first.line}, then ${rows.length - 1} more dated ${rows.length - 1 === 1 ? 'item' : 'items'}.`,
      figure: null,
    },
    blocks: [block({
      kind: 'dated-list',
      title: 'Coming up',
      caption: `Dated after the newest capture (${wDay(clockDay, refYear)}).`,
      provenance: 'From releases, release windows, goals and tasks saved in this app.',
      data: rows,
    })],
    entities: { releaseIds: items.filter((i) => i.kind === 'release').map((i) => i.id) },
    honesty: makeHonesty(baseHonesty),
  });
}

module.exports = { serializeWhatChanged, serializeComingUp, loadComingUp, COMING_UP_CAP };

