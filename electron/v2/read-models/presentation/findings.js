'use strict';

// ---------------------------------------------------------------------------
// FINDINGS PRESENTATION — the one home of "which findings may interrupt, and
// what do they say" (optimize-16 wave 0, unit 0.5, 2026-09-25).
//
// WHY THIS FILE EXISTS
// --------------------
// The notify lane handed its 3 seats out in raw roster order and only THEN did
// two private copies of a 30-day aging rule (renderer findings-adapter.js and
// electron/menubar/format.js) throw the stale winners away. On the owner's real
// data Elias Thorne's 3 seats went to Spotify crossings from Mar 2025, Apr 2025
// and May 2026; all three aged out, so Today's Alerts and the Mac notifications
// were both silent while three findings from the last 30 days sat demoted on
// "budget" and "entity-seat" (audit gap2-01). The two aging copies also used
// different clocks (gap2-v2).
//
// This module is PURE (no db, no clock, no IO, no locale). The notify lane
// (electron/v2/findings/notify-lane.js) persists `planLane()`'s decision; the
// findings read model (electron/v2/read-models/findings-read-model.js)
// recomputes the SAME plan from the SAME inputs and attaches a `presentation`
// block to every row, so the bell, Today and the Mac notifications all read one
// result instead of re-deriving it.
//
// THE RULES, IN THE ORDER THEY RUN (all BEFORE a seat is handed out)
// -------------------------------------------------------------------
//   1. suppressed rows              → never shown as news              ('log')
//   2. hollow sustained rises       → a "rise" whose week is not above its
//                                     own baseline is not a rise       ('log')
//   3. capture gaps per LANE        → a relative-staleness row whose song ×
//                                     platform has a newer capture from ANY
//                                     source inside the detector's own
//                                     threshold is a stopped SOURCE LANE (the
//                                     CSV import), not a gap in the song's
//                                     data                              ('log')
//   4. the 30-day rule              → a window that closed more than 30 days
//                                     before the artist's newest capture is
//                                     not news                         ('badge')
//                                     Capture gaps are exempt: a gap that is
//                                     still open is current by definition, and
//                                     its window end (the day it crossed the
//                                     threshold) does not creep.
//   5. platform precision           → YouTube Music (and YouTube) report
//                                     rounded counts, and the step grows with
//                                     the count: the nearest 100 from 1,000,
//                                     the nearest 1,000 from 10,000 (clone:
//                                     4,178 of 4,178 YTM rows in 1,000–9,999
//                                     are multiples of 100; 912 of 912 rows
//                                     ≥ 10,000 are multiples of 1,000). A
//                                     crossing whose reading sits within one
//                                     rounding step of the rung is held back
//                                     ONLY until a later reading confirms it:
//                                     once a reading after the crossing capture
//                                     clears the rung by a full step and none
//                                     fell back under it, it is a real crossing
//                                     (Amber Signal 1,000 on Aug 31, then 1,000,
//                                     1,000, 1,100 — confirmed by Sep 21's
//                                     1,100; a repeated 1,000 cannot establish
//                                     it). Until then, or after a fall back
//                                     under the rung, it stays 'badge', worded
//                                     "reached about … awaiting confirmation"
//                                     with the step that applies at that level.
//                                     A weekly rise smaller than one step on a
//                                     rounded series ('log') is not an event.
//   6. materiality                  → a sustained rise's lift (its week minus
//                                     its own baseline) as a share of the
//                                     artist's measured weekly streams on THAT
//                                     platform over the same window. Below the
//                                     floor it stays findable ('badge') but
//                                     never interrupts. Never totalled across
//                                     platforms; an unmeasurable denominator is
//                                     ABSENT, not zero, and does not gate.
//   7. dedupe by SUBJECT            → one seat per song / account, and one per
//                                     capture LANE for gaps (`lane:<platform>`),
//                                     so a song's platforms fold into one line.
//   8. rank by materiality          → among sustained rises in contention, the
//                                     larger share takes the earlier position
//                                     (the positions the rises already hold in
//                                     the published order; other families keep
//                                     the engine's order).
//   9. already-notified / budget    → unchanged from U5.
//
// Engine truth is untouched: `findings.tier` and the hashed record never move;
// this is presentation only. No detector changed, so the engine-lab backtest
// ledger is unaffected.
// ---------------------------------------------------------------------------

const { reportPlatformLabel } = require('../../report/platform-labels');
const { legacySourceWord } = require('./reading-source');

/** A finding whose window closed more than this many days before the clock is not news. */
const MAX_AGE_DAYS = 30;

/** At most three findings may interrupt in one decide. */
const NOTIFY_BUDGET = 3;

/** At most one notify seat per subject (song, account, or capture lane) per decide. */
const PER_SUBJECT_NOTIFY_SEATS = 1;

/**
 * Materiality floor: a rise must add at least 10% of the artist's measured
 * weekly streams on that platform to interrupt. Parts per million, BigInt.
 * Chosen against the clone (2026-09-25): Elias's live YouTube Music rises
 * (Pantomime 12/wk vs 3.8, Come Around Again 11.4 vs 5.6, September 11.7 vs 6.2)
 * add 2–6% of his ~190–350 YTM streams a week; Amber Signal's Jan Spotify rise
 * (1,241/wk vs 251) is well above it.
 */
const MATERIALITY_FLOOR_PPM = 100000n;

/**
 * Per-platform reporting precision, as BANDS: a count at or above a band's
 * `fromUnits` arrives rounded to the nearest `stepUnits`; the highest band the
 * count reaches applies. Evidence (clone, 2026-09-25, fix round):
 *   youtubemusic/api, 1,000–9,999: 4,178 of 4,178 rows are multiples of 100
 *     (Elias 176/176, Delia 4,002/4,002; ~5% of rows below 1,000 sit on a
 *     multiple of 10, i.e. below 1,000 counts are exact);
 *   youtubemusic/api, ≥ 10,000: 912 of 912 rows are multiples of 1,000 (all
 *     Delia Marsh's — The Slow Goodbye 34,000 → 35,000 on Aug 26; I Miss You
 *     holds 15,000 then 16,000);
 *   youtube/imported, 1,000–9,999: 88 of 88 multiples of 100 (no row ≥ 10,000
 *     yet; the same compact-count convention is assumed for it).
 * No band above 10,000 is claimed: nothing in the data measures one, so the
 * 1,000 step is the largest this file asserts.
 */
const PRECISION = Object.freeze({
  youtubemusic: Object.freeze([
    Object.freeze({ fromUnits: 1000n, stepUnits: 100n }),
    Object.freeze({ fromUnits: 10000n, stepUnits: 1000n }),
  ]),
  youtube: Object.freeze([
    Object.freeze({ fromUnits: 1000n, stepUnits: 100n }),
    Object.freeze({ fromUnits: 10000n, stepUnits: 1000n }),
  ]),
});

/**
 * stepAt(platform, levelUnits) → the rounding step (BigInt whole units) a
 * reading of `levelUnits` carries on `platform`, or null when that reading is
 * exact (an unrounded platform, or below the first band).
 */
function stepAt(platform, levelUnits) {
  const bands = PRECISION[foldPlatform(platform)];
  if (!bands || levelUnits === null || levelUnits === undefined) return null;
  let step = null;
  for (const b of bands) if (levelUnits >= b.fromUnits) step = b.stepUnits;
  return step;
}

const REASONS = Object.freeze({
  SUPPRESSED: 'suppressed',
  HOLLOW: 'hollow-rise',
  COVERED: 'covered-by-another-lane',
  AGED: 'aged',
  ROUNDING: 'rounding-step',
  IMMATERIAL: 'immaterial',
  BUDGET: 'budget',
  ENTITY_SEAT: 'entity-seat',
  ALREADY_NOTIFIED: 'already-notified',
  ENTITY_UNRESOLVED: 'entity-unresolved',
});

/**
 * The reasons migration 046's CHECK constraint accepts in
 * `finding_notifications.demotion_reason`. The presentation reasons above are
 * recomputed by the read model on every read, so they need no column; a
 * migration widening the CHECK is optional (see the unit report).
 */
const STORABLE_REASONS = Object.freeze([
  REASONS.BUDGET, REASONS.ENTITY_SEAT, REASONS.ALREADY_NOTIFIED, REASONS.ENTITY_UNRESOLVED,
]);

const MICROS = 1000000n;
const PPM = 1000000n;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PLATFORM_FOLD = Object.freeze({ apple: 'applemusic' });

const str = (v) => (typeof v === 'string' && v.length ? v : null);

// ── day arithmetic (parsing a supplied date; no clock is read) ──────────────

function dayNum(iso) {
  const m = ISO_DAY.exec(String(iso == null ? '' : iso).slice(0, 10));
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : null;
}

/** Whole days from `a` to `b` (b − a), or null. */
function daysBetween(a, b) {
  const x = dayNum(a);
  const y = dayNum(b);
  return x === null || y === null ? null : y - x;
}

function foldPlatform(key) {
  const k = String(key == null ? '' : key).trim().toLowerCase();
  return PLATFORM_FOLD[k] || k;
}

// ── row shape ────────────────────────────────────────────────────────────────

/**
 * flatten(row) → the flat finding shape every function here reads. Accepts a
 * write-model roster row (`address` nested) or an already-flat read-model row.
 */
function flatten(row) {
  if (!row || typeof row !== 'object') return null;
  const a = row.address && typeof row.address === 'object' ? row.address : row;
  return {
    identityFp: str(row.identityFp),
    tier: str(row.tier),
    status: str(row.status),
    detectorId: str(a.detectorId),
    entity: str(a.entity),
    platform: str(a.platform),
    metric: str(a.metric),
    direction: str(a.direction),
    qualifier: typeof a.qualifier === 'string' ? a.qualifier : null,
    window: row.window && str(row.window.start) && str(row.window.end)
      ? { start: String(row.window.start).slice(0, 10), end: String(row.window.end).slice(0, 10) }
      : null,
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
  };
}

/** One evidence term as BigInt micros, or null. Never a zero for a missing term. */
function evMicros(f, key) {
  const list = f && Array.isArray(f.evidence) ? f.evidence : [];
  for (const e of list) {
    if (e && e.k === key && typeof e.vMicros === 'string' && /^-?\d+$/.test(e.vMicros)) {
      try { return BigInt(e.vMicros); } catch (_) { return null; }
    }
  }
  return null;
}

/**
 * One COUNT term (days, weeks, samples) as a BigInt of whole units, or null.
 * The engine's `microsString()` only stringifies: keys named `…Micros` carry
 * micros, every other key (thresholdDays, observedGapDays,
 * sustainedWeeksCount, runLengthCount, cadenceDays) carries whole units — the
 * clone stores `observedGapDays: "97"` for a 97-day gap. Dividing those by a
 * million turned every gap and week count into 0 and dropped the clause.
 */
function evCount(f, key) {
  const v = evMicros(f, key);
  if (v === null) return null;
  return /Micros$/.test(key) ? v / MICROS : v;
}

function microsFromDecimal(s) {
  if (typeof s !== 'string' || !/^\d+$/.test(s)) return null;
  try { return BigInt(s); } catch (_) { return null; }
}

// ── context (built from DB rows by the lane / read model; pure here) ────────

const seriesKey = (entity, platform) => entity + '\u0000' + platform;

/**
 * buildContext(raw) → the facts the rules need, from plain rows.
 *
 * @param {object} raw
 * @param {string|null} raw.clock   the artist's newest capture day (YYYY-MM-DD)
 * @param {object[]} raw.points     {release_id, title, platform_key, day, streams, source, period}
 * @param {Map<string,string>} [raw.names]  release_id → engine entity name
 *        (the findings adapter's duplicate-title rule). Absent → the title.
 */
function buildContext(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const clock = str(r.clock) && dayNum(r.clock) !== null ? String(r.clock).slice(0, 10) : null;
  const names = r.names instanceof Map ? r.names : new Map();
  const series = new Map();
  const byPlatform = new Map();
  for (const p of Array.isArray(r.points) ? r.points : []) {
    if (!p || p.streams === null || p.streams === undefined) continue;
    const day = str(p.day) ? String(p.day).slice(0, 10) : null;
    if (!day || dayNum(day) === null) continue;
    const platform = foldPlatform(p.platform_key);
    const entity = names.get(String(p.release_id)) || String(p.title == null ? '' : p.title).normalize('NFC');
    const key = seriesKey(entity, platform);
    let s = series.get(key);
    if (!s) {
      s = {
        entity, platform, releaseId: String(p.release_id), points: [],
        newestAnyDay: null, newestAnySource: null, newestAnyPeriod: null,
      };
      series.set(key, s);
      if (!byPlatform.has(platform)) byPlatform.set(platform, []);
      byPlatform.get(platform).push(s);
    }
    if (s.newestAnyDay === null || day > s.newestAnyDay) {
      s.newestAnyDay = day;
      s.newestAnySource = str(legacySourceWord(p));
      // The BASIS of that capture: null = a cumulative reading (the engine's
      // own basis), else the rolling window it reports ('l28', 'last_28_days',
      // 'l365', …). A stopped cumulative lane "covered" by rolling-window
      // captures must say so, never "newer captures continue" as if the same
      // series carried on (fix round, 2026-09-25: Elias's Pandora passive
      // cumulative rows stopped Jun 22 while passive l365 rows run to Sep 20).
      s.newestAnyPeriod = p.period === null || p.period === undefined ? null : String(p.period);
    }
    // Only the rows the engine itself admits (no `$.period`) build the level
    // series — the same basis the detectors measured, so a rise and its
    // denominator are same-source.
    if (p.period === null || p.period === undefined) {
      let v;
      try { v = BigInt(p.streams); } catch (_) { v = null; }
      if (v !== null) s.points.push({ day, value: v, source: str(legacySourceWord(p)) });
    }
  }
  for (const s of series.values()) {
    s.points.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  }
  return { clock, series, byPlatform };
}

function lastAtOrBefore(points, day) {
  let hit = null;
  for (const p of points) {
    if (p.day <= day) hit = p;
    else break;
  }
  return hit;
}

// ── the individual rules ────────────────────────────────────────────────────

function isHollowRise(f) {
  if (!f || f.detectorId !== 'cusum-quiet-gainer') return false;
  const now = evMicros(f, 'weeklyDeltaMicros');
  const base = evMicros(f, 'baselineMedianMicros');
  return now !== null && base !== null && !(now / MICROS > base / MICROS);
}

/** Age of the finding's window end against the clock, in days, or null. */
function ageDays(f, clock) {
  if (!f || !f.window || !clock) return null;
  return daysBetween(f.window.end, clock);
}

function isAged(f, clock) {
  if (!f || f.detectorId === 'relative-staleness') return false;
  const age = ageDays(f, clock);
  return age !== null && age > MAX_AGE_DAYS;
}

/**
 * staleLane(f, ctx) → null for a non-gap row, else
 * `{ platform, lastDay, lastSource, covered, newestDay, newestSource, newestPeriod }`
 * (`newestPeriod` null = the newest capture is cumulative, else its rolling window).
 */
function staleLane(f, ctx) {
  if (!f || f.detectorId !== 'relative-staleness' || !f.platform) return null;
  const platform = foldPlatform(f.platform);
  const lastDay = f.window ? f.window.start : null;
  const out = {
    platform, lastDay, lastSource: null, covered: false, newestDay: null, newestSource: null, newestPeriod: null,
  };
  if (!ctx || !f.entity || f.entity.indexOf('account:') === 0) return out;
  const s = ctx.series.get(seriesKey(f.entity, platform));
  if (!s) return out;
  const at = lastDay ? s.points.filter((p) => p.day === lastDay) : [];
  out.lastSource = at.length ? at[at.length - 1].source : null;
  out.newestDay = s.newestAnyDay;
  out.newestSource = s.newestAnySource;
  out.newestPeriod = s.newestAnyPeriod;
  const threshold = evCount(f, 'thresholdDays');
  const thresholdDays = threshold === null ? null : Number(threshold);
  const since = ctx.clock && s.newestAnyDay ? daysBetween(s.newestAnyDay, ctx.clock) : null;
  out.covered = Boolean(
    s.newestAnyDay && lastDay && s.newestAnyDay > lastDay
    && since !== null && thresholdDays !== null && since <= thresholdDays
  );
  return out;
}

/** The series level (whole units, BigInt) at or before `day`, or null. */
function levelAt(f, ctx, day) {
  if (!ctx || !f || !f.entity || !f.platform || !day) return null;
  const s = ctx.series.get(seriesKey(f.entity, foldPlatform(f.platform)));
  if (!s) return null;
  const p = lastAtOrBefore(s.points, day);
  return p ? p.value : null;
}

function rungMicros(f) {
  const q = microsFromDecimal(f && f.qualifier);
  return q !== null ? q : evMicros(f, 'thresholdMicros');
}

/**
 * ladderRounding(f) → `{ stepUnits }` when a ladder crossing's own reading sits
 * within one reporting step of its rung on a rounded platform, else null. The
 * crossing reading alone cannot show the rung was passed.
 */
function ladderRounding(f) {
  if (!f || f.detectorId !== 'milestone-ladder') return null;
  if (!PRECISION[foldPlatform(f.platform)]) return null;
  const current = evMicros(f, 'currentValueMicros');
  const rung = rungMicros(f);
  if (current === null || rung === null) return null;
  const cur = current / MICROS;
  // The step the READING carries (25,000 on YouTube Music → the nearest
  // 1,000), not a single platform-wide step.
  const step = stepAt(f.platform, cur);
  if (step === null) return null;
  return cur - rung / MICROS < step ? { stepUnits: step } : null;
}

/**
 * confirmation(f, ctx) → for a ladder crossing held by rounding:
 *   `{ state: 'confirmed', stepUnits, day, valueUnits }` — a reading AFTER the
 *     crossing capture sits at least one full rounding step above the rung
 *     (the step THAT reading carries), and no later reading fell back under
 *     the rung. `day`/`valueUnits` name the first such reading: it is the one
 *     that establishes the rung was passed.
 *   `{ state: 'awaiting', stepUnits, day: null, valueUnits: null }` — no later
 *     reading clears the rung by a full step yet (a repeat of the rounded
 *     reading — 1,000 again, 35,000 again — cannot establish it: a rounded
 *     1,000 may be 950), or a later reading fell back under the rung (a
 *     rounding wobble or a basis change): not established, held back.
 * null for every other finding (nothing to confirm).
 *
 * The test is the same one `ladderRounding` applies to the crossing reading
 * itself (`reading − rung < step` is held), applied to the later readings.
 * Only readings on the detector's own basis (no `$.period`, the series
 * `buildContext` keeps) are read, so a rolling-window capture never confirms a
 * running-total rung. Repair round r5 (2026-09-25): before, a rounded crossing
 * was held back for good, even after the series read 1,100 past a 1,000 rung.
 * Fix round (2026-09-25): an EQUAL later reading no longer confirms, and the
 * date is the reading that does (Amber Signal: Sep 21's 1,100, not Sep 8's
 * 1,000).
 */
function confirmation(f, ctx) {
  const held = ladderRounding(f);
  if (!held) return null;
  const awaiting = { state: 'awaiting', stepUnits: held.stepUnits, day: null, valueUnits: null };
  if (!ctx || !f.entity || !f.window) return awaiting;
  const s = ctx.series.get(seriesKey(f.entity, foldPlatform(f.platform)));
  if (!s) return awaiting;
  const rungUnits = rungMicros(f) / MICROS;
  const later = s.points.filter((p) => p.day > f.window.end);
  if (!later.length || later.some((p) => p.value < rungUnits)) return awaiting;
  const clears = later.find((p) => {
    const step = stepAt(f.platform, p.value);
    return step === null ? p.value >= rungUnits : p.value - rungUnits >= step;
  });
  if (!clears) return awaiting;
  return { state: 'confirmed', stepUnits: held.stepUnits, day: clears.day, valueUnits: clears.value };
}

/**
 * rounding(f, ctx) → `{ stepUnits }` when the finding is inside one reporting
 * step of a rounded platform and nothing later establishes it, else null.
 * A ladder crossing a later reading confirms is NOT rounding (see
 * `confirmation`).
 */
function rounding(f, ctx) {
  if (!f) return null;
  if (!PRECISION[foldPlatform(f.platform)]) return null;
  if (f.detectorId === 'milestone-ladder') {
    const c = confirmation(f, ctx);
    return c && c.state === 'awaiting' ? { stepUnits: c.stepUnits } : null;
  }
  if (f.detectorId === 'cusum-quiet-gainer') {
    const wk = evMicros(f, 'weeklyDeltaMicros');
    if (wk === null || !f.window) return null;
    const level = levelAt(f, ctx, f.window.end);
    const step = stepAt(f.platform, level);
    if (step === null) return null;
    return wk < step * MICROS ? { stepUnits: step } : null;
  }
  return null;
}

/**
 * artistWeeklyMicros(ctx, platform, start, end) → the artist's measured weekly
 * streams on ONE platform over [start, end], in micros (BigInt), or null.
 *
 * Per release: (reading at/before end − reading at/before start) scaled to 7
 * days. A release without both readings, or whose counter went backwards (a
 * source/basis switch), is ABSENT from the sum, never entered as 0. Summed
 * within one platform only — never across platforms.
 */
function artistWeeklyMicros(ctx, platform, start, end) {
  if (!ctx || !platform || !start || !end) return null;
  const list = ctx.byPlatform.get(foldPlatform(platform)) || [];
  let sum = 0n;
  let any = false;
  for (const s of list) {
    const a = lastAtOrBefore(s.points, start);
    const b = lastAtOrBefore(s.points, end);
    if (!a || !b || b.day <= a.day) continue;
    const delta = b.value - a.value;
    if (delta < 0n) continue;
    const days = BigInt(daysBetween(a.day, b.day));
    if (days <= 0n) continue;
    sum += (delta * MICROS * 7n) / days;
    any = true;
  }
  return any && sum > 0n ? sum : null;
}

/**
 * riseShare(f, ctx) → `{ liftMicros, denomMicros, sharePpm }` for a streams
 * sustained rise with a measurable denominator; null otherwise (absent, not 0).
 */
function riseShare(f, ctx) {
  if (!f || f.detectorId !== 'cusum-quiet-gainer') return null;
  if (!f.metric || f.metric.indexOf('streams:') !== 0 || !f.window) return null;
  const wk = evMicros(f, 'weeklyDeltaMicros');
  const base = evMicros(f, 'baselineMedianMicros');
  if (wk === null || base === null) return null;
  const lift = wk - base;
  if (lift <= 0n) return null;
  const denom = artistWeeklyMicros(ctx, f.platform, f.window.start, f.window.end);
  if (denom === null) return null;
  return { liftMicros: lift, denomMicros: denom, sharePpm: (lift * PPM) / denom };
}

/** The dedupe subject: capture gaps fold per LANE, everything else per entity. */
function subjectOf(f) {
  if (!f) return null;
  if (f.detectorId === 'relative-staleness' && f.platform) {
    return 'lane:' + foldPlatform(f.platform) + ':' + (f.metric === 'monthly_listeners' ? 'listeners' : 'streams');
  }
  return f.entity || null;
}

/**
 * assess(f, ctx) → `{ reason, quietTier, share, round, lane, age }`.
 * `reason` null means eligible for a notify seat. `quietTier` is the tier an
 * ineligible notify row is presented at ('badge' | 'log').
 */
function assess(f, ctx) {
  const clock = ctx ? ctx.clock : null;
  const share = riseShare(f, ctx);
  const round = rounding(f, ctx);
  const confirm = confirmation(f, ctx);
  const lane = staleLane(f, ctx);
  const age = ageDays(f, clock);
  const out = { reason: null, quietTier: null, share, round, confirm, lane, age };
  if (!f) return out;
  if (f.status === 'suppressed') return Object.assign(out, { reason: REASONS.SUPPRESSED, quietTier: 'log' });
  if (isHollowRise(f)) return Object.assign(out, { reason: REASONS.HOLLOW, quietTier: 'log' });
  if (lane && lane.covered) return Object.assign(out, { reason: REASONS.COVERED, quietTier: 'log' });
  if (isAged(f, clock)) return Object.assign(out, { reason: REASONS.AGED, quietTier: 'badge' });
  if (round) {
    return Object.assign(out, {
      reason: REASONS.ROUNDING,
      quietTier: f.detectorId === 'milestone-ladder' ? 'badge' : 'log',
    });
  }
  if (share && share.sharePpm < MATERIALITY_FLOOR_PPM) {
    return Object.assign(out, { reason: REASONS.IMMATERIAL, quietTier: 'badge' });
  }
  return out;
}

// ── the lane plan ───────────────────────────────────────────────────────────

/**
 * planLane(rows, opts) → one decision per row, index-aligned with `rows`
 * (the published roster order).
 *
 * @param {object[]} rows  roster rows (write-model or read-model shape)
 * @param {object}   opts
 * @param {object}   opts.ctx            buildContext() result (may be null)
 * @param {number}   opts.generation     the generation being decided
 * @param {(fp:string)=>({entity:string|null, firstNotifiedGeneration:number|null})} [opts.priorOf]
 * @param {(fp:string)=>(string|null)} [opts.entityOf]  resolved seat entity
 * @returns {object[]} `{ identityFp, presentedTier, laneReason, demotionReason,
 *                        firstNotifiedGeneration, entity, subject, assessment }`
 */
function planLane(rows, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const ctx = o.ctx || null;
  const generation = o.generation;
  const priorOf = typeof o.priorOf === 'function' ? o.priorOf : () => null;
  const entityOf = typeof o.entityOf === 'function' ? o.entityOf : () => null;
  const list = Array.isArray(rows) ? rows : [];

  const flat = list.map(flatten);
  const assessments = flat.map((f) => assess(f, ctx));

  // Contention order: the published order, except that the sustained rises
  // still in contention are re-ranked by share among the positions they hold
  // (larger share first; an unmeasured share after every measured one; ties
  // keep published order).
  const order = list.map((_, i) => i);
  const riseSlots = [];
  for (let i = 0; i < list.length; i += 1) {
    const f = flat[i];
    if (f && f.detectorId === 'cusum-quiet-gainer' && f.tier === 'notify' && assessments[i].reason === null) {
      riseSlots.push(i);
    }
  }
  const ranked = riseSlots.slice().sort((a, b) => {
    const sa = assessments[a].share ? assessments[a].share.sharePpm : null;
    const sb = assessments[b].share ? assessments[b].share.sharePpm : null;
    if (sa !== null && sb !== null && sa !== sb) return sa > sb ? -1 : 1;
    if (sa !== null && sb === null) return -1;
    if (sa === null && sb !== null) return 1;
    return a - b;
  });
  riseSlots.forEach((slot, k) => { order[slot] = ranked[k]; });
  // Seats already granted THIS generation are honoured first. The re-rank
  // above reads the capture context, which can change between two decides of
  // one generation; without this a newly ranked row could take a seat ahead of
  // the rows that already hold one and the budget would be exceeded
  // (fix round, 2026-09-25).
  const seatedThisGen = (i) => {
    const f = flat[i];
    const p = f ? priorOf(f.identityFp) : null;
    return Boolean(p && p.firstNotifiedGeneration === generation);
  };
  const contention = order.filter(seatedThisGen).concat(order.filter((i) => !seatedThisGen(i)));

  const decisions = new Array(list.length);
  const seated = new Map();
  let granted = 0;

  for (const i of contention) {
    const f = flat[i] || {};
    const a = assessments[i];
    const fp = f.identityFp;
    const prior = priorOf(fp) || null;
    const entity = entityOf(fp) || (prior && str(prior.entity)) || null;
    const subject = subjectOf(f) || entity;
    const engineTier = ['notify', 'badge', 'log'].includes(f.tier) ? f.tier : 'log';
    let firstNotifiedGeneration = prior && Number.isInteger(prior.firstNotifiedGeneration)
      ? prior.firstNotifiedGeneration : null;
    let presentedTier;
    let laneReason = null;

    if (a.reason !== null && (engineTier === 'notify' || a.quietTier === 'log')) {
      presentedTier = engineTier === 'log' ? 'log' : a.quietTier;
      laneReason = a.reason;
    } else if (engineTier !== 'notify') {
      presentedTier = engineTier;
    } else if (firstNotifiedGeneration !== null && firstNotifiedGeneration < generation) {
      presentedTier = 'badge';
      laneReason = REASONS.ALREADY_NOTIFIED;
    } else if (firstNotifiedGeneration === generation) {
      presentedTier = 'notify';
      granted += 1;
      if (subject !== null) seated.set(subject, (seated.get(subject) || 0) + 1);
    } else if (entity === null) {
      presentedTier = 'badge';
      laneReason = REASONS.ENTITY_UNRESOLVED;
    } else if ((seated.get(subject) || 0) >= PER_SUBJECT_NOTIFY_SEATS) {
      presentedTier = 'badge';
      laneReason = REASONS.ENTITY_SEAT;
    } else if (granted >= NOTIFY_BUDGET) {
      presentedTier = 'badge';
      laneReason = REASONS.BUDGET;
    } else {
      presentedTier = 'notify';
      firstNotifiedGeneration = generation;
      granted += 1;
      seated.set(subject, (seated.get(subject) || 0) + 1);
    }

    decisions[i] = {
      identityFp: fp,
      entity,
      subject,
      engineTier,
      presentedTier,
      laneReason,
      // Only 046's CHECK-listed reasons are persisted; the rest are recomputed
      // on read. A demotion reason is stored only for notify → badge.
      demotionReason: laneReason !== null && STORABLE_REASONS.includes(laneReason)
        && engineTier === 'notify' && presentedTier === 'badge' ? laneReason : null,
      firstNotifiedGeneration,
      assessment: a,
    };
  }
  return decisions;
}

// ── sentences (the one composition the bell, Today and notifications share) ─

function groupDigits(n) {
  const neg = n < 0n;
  const s = (neg ? -n : n).toString(10);
  const out = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return neg ? '-' + out : out;
}

/** Whole-unit display of a micros BigInt (floored), or null. */
function unitsText(micros) {
  if (micros === null || micros === undefined) return null;
  return groupDigits(micros / MICROS);
}

function shortDate(iso, refYear) {
  const m = ISO_DAY.exec(String(iso == null ? '' : iso).slice(0, 10));
  if (!m) return null;
  const mon = MONS[Number(m[2]) - 1];
  if (!mon) return null;
  const out = mon + ' ' + String(Number(m[3]));
  return refYear !== null && refYear !== undefined && String(refYear) === m[1] ? out : out + ' ' + m[1];
}

function platformName(key) {
  const k = str(key);
  return k ? reportPlatformLabel(foldPlatform(k)) : null;
}

function entityName(entity) {
  const e = str(entity);
  if (!e) return null;
  if (e.indexOf('account:') === 0) {
    const p = platformName(e.slice('account:'.length));
    return p ? p + ' account' : e;
  }
  return e;
}

function metricName(metric) {
  const m = str(metric);
  if (!m) return null;
  if (m === 'monthly_listeners') return 'monthly listeners';
  if (m.indexOf('streams:') === 0) return 'streams';
  return m;
}

/**
 * basisText(period) → the plain name of a capture's basis: 'cumulative' for a
 * row with no period (a running total), 'rolling 28-day' for 'l28' /
 * 'last_28_days', and 'rolling-window' for a period this file cannot read.
 */
function basisText(period) {
  if (period === null || period === undefined || period === '') return 'cumulative';
  const m = /(\d+)/.exec(String(period));
  return m ? 'rolling ' + String(Number(m[1])) + '-day' : 'rolling-window';
}

/** A share as a plain percent: "<1%" below one, whole percent otherwise. */
function shareText(sharePpm) {
  if (sharePpm === null || sharePpm === undefined) return null;
  if (sharePpm < 10000n) return 'under 1%';
  return (sharePpm / 10000n).toString(10) + '%';
}

/**
 * compose(f, assessment, { refYear, withWindow }) → the finding's sentence.
 *
 * NON-CAUSAL and MEASURED-ONLY: what was measured, on which platform, over
 * which window. A term the detector did not emit drops its clause.
 * `withWindow:false` gives the headline a card prints beside its own date
 * stamp (the date appears once).
 */
function compose(f, assessment, opts) {
  if (!f) return '';
  const o = opts || {};
  const refYear = o.refYear === undefined ? null : o.refYear;
  const a = assessment || {};
  const who = entityName(f.entity) || 'an unnamed entity';
  const what = metricName(f.metric) || 'a metric';
  const where = platformName(f.platform);
  const on = where ? ' on ' + where : '';
  let over = '';
  if (o.withWindow !== false && f.window) {
    const s = shortDate(f.window.start, refYear) || f.window.start;
    const e = shortDate(f.window.end, refYear) || f.window.end;
    over = ' (' + (f.window.start === f.window.end ? 'on ' + s : s + ' → ' + e) + ')';
  }

  switch (f.detectorId) {
    case 'milestone-ladder': {
      const rung = unitsText(rungMicros(f));
      if (a.round) {
        // Held back until a later reading confirms it (repair round r5).
        return '“' + who + '” reached about ' + (rung || 'a ladder rung') + ' ' + what + on
          + ', which rounds to the nearest ' + groupDigits(a.round.stepUnits)
          + '; awaiting confirmation from a later reading' + over;
      }
      // "reading N" is gone: it repeated the rung ("crossed 1,000 … reading
      // 1,000") and the window already dates the crossing. A rounded crossing
      // that later readings confirmed names the first of them.
      // Fix round (2026-09-25): the reading that establishes it is named with
      // its value — "confirmed by the Sep 21 reading of 1,100".
      const confirmed = a.confirm && a.confirm.state === 'confirmed' ? shortDate(a.confirm.day, refYear) : null;
      const byValue = confirmed && a.confirm.valueUnits !== null && a.confirm.valueUnits !== undefined
        ? unitsText(BigInt(a.confirm.valueUnits) * MICROS) : null;
      return '“' + who + '” crossed ' + (rung || 'a ladder rung') + ' ' + what + on + over
        + (confirmed ? ', confirmed by the ' + confirmed + ' reading' + (byValue ? ' of ' + byValue : '') : '');
    }
    case 'cusum-quiet-gainer': {
      const weeksN = evCount(f, 'sustainedWeeksCount');
      const wk = unitsText(evMicros(f, 'weeklyDeltaMicros'));
      const base = unitsText(evMicros(f, 'baselineMedianMicros'));
      const share = a.share ? shareText(a.share.sharePpm) : null;
      return '“' + who + '” ran above its usual ' + what + on
        + (weeksN && weeksN > 0n ? ' for ' + weeksN + ' week' + (weeksN === 1n ? '' : 's') : '')
        + ((wk && base) ? ': ' + wk + ' a week against a usual ' + base : '')
        + (share && where ? ', an extra ' + share + ' of the artist’s weekly ' + where + ' streams' : '')
        + over;
    }
    case 'relative-staleness': {
      const lane = a.lane || null;
      const last = lane && lane.lastDay ? shortDate(lane.lastDay, refYear) : null;
      // An account entity already names its platform ("Apple Music account"),
      // so "on Apple Music" would say it twice.
      const subject = f.entity && f.entity.indexOf('account:') === 0 ? who : '“' + who + '”' + on;
      if (lane && lane.covered) {
        const newest = shortDate(lane.newestDay, refYear);
        // The detector reads running totals only; the captures that continue
        // are on another basis (a rolling window), and the sentence names it.
        const totals = what === 'streams' ? 'stream totals' : what + ' readings';
        return subject + ': ' + totals + ' stopped' + (last ? ' after ' + last : '')
          + '; ' + basisText(lane.newestPeriod) + ' captures continue' + (newest ? ' (through ' + newest + ')' : '');
      }
      const gapN = evCount(f, 'observedGapDays');
      return subject + ': no new ' + what + ' capture'
        + (last ? ' since ' + last : '')
        + (gapN ? ' (' + gapN + ' day' + (gapN === 1n ? '' : 's') + ')' : '');
    }
    case 'mad-rate-outlier': {
      const dir = f.direction === 'down' ? 'below' : 'above';
      const runN = evCount(f, 'runLengthCount');
      return '“' + who + '” moved ' + dir + ' its usual ' + what + ' rate' + on
        + (runN && runN > 1n ? ' on ' + runN + ' captures in a row' : '')
        + over;
    }
    default:
      return (f.detectorId || 'a detector') + ' reported ' + what + ' for “' + who + '”' + on + over;
  }
}

/**
 * presentationOf(row, decision, ctx) → the per-row block the read model
 * attaches. Every consumer (bell, Today, Mac notifications) reads this.
 */
function presentationOf(row, decision, ctx) {
  const f = flatten(row);
  const d = decision || {};
  const a = d.assessment || assess(f, ctx);
  const refYear = ctx && ctx.clock ? ctx.clock.slice(0, 4) : null;
  const lane = a.lane || null;
  return {
    tier: d.presentedTier || null,
    bell: d.presentedTier === 'notify',
    reason: d.laneReason || a.reason || null,
    subject: d.subject || subjectOf(f),
    sentence: compose(f, a, { refYear, withWindow: true }),
    headline: compose(f, a, { refYear, withWindow: false }),
    ageDays: a.age,
    recent: f && f.detectorId === 'relative-staleness'
      ? !(lane && lane.covered)
      : (a.age === null ? null : a.age <= MAX_AGE_DAYS),
    sharePpm: a.share ? a.share.sharePpm.toString(10) : null,
    shareText: a.share ? shareText(a.share.sharePpm) : null,
    material: a.share ? a.share.sharePpm >= MATERIALITY_FLOOR_PPM : null,
    rounded: a.round ? { stepUnits: Number(a.round.stepUnits) } : null,
    // A ladder crossing on a rounded series: 'awaiting' (held back, `rounded`
    // set) or 'confirmed' by a later reading a full step past the rung
    // (`day`/`valueUnits`, the first such reading).
    confirmation: a.confirm ? {
      state: a.confirm.state,
      stepUnits: Number(a.confirm.stepUnits),
      day: a.confirm.day,
      valueUnits: a.confirm.valueUnits === null || a.confirm.valueUnits === undefined ? null : Number(a.confirm.valueUnits),
    } : null,
    lane: lane ? {
      platform: lane.platform,
      lastDay: lane.lastDay,
      lastSource: lane.lastSource,
      covered: lane.covered,
      newestDay: lane.newestDay,
      newestSource: lane.newestSource,
      newestPeriod: lane.newestPeriod,
      newestBasis: basisText(lane.newestPeriod),
    } : null,
  };
}

module.exports = {
  MAX_AGE_DAYS,
  NOTIFY_BUDGET,
  PER_SUBJECT_NOTIFY_SEATS,
  MATERIALITY_FLOOR_PPM,
  PRECISION,
  stepAt,
  REASONS,
  STORABLE_REASONS,
  daysBetween,
  flatten,
  evCount,
  buildContext,
  artistWeeklyMicros,
  riseShare,
  rounding,
  confirmation,
  staleLane,
  subjectOf,
  assess,
  planLane,
  compose,
  presentationOf,
  shortDate,
  basisText,
};
