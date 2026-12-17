// adapters/content-calendar-adapter.js — U-33, THE CAPTURE-COVERAGE GROUND
// TRUTH behind Content ▸ Calendar's four-state day vocabulary.
//
// CONTRACT: CONTENT-CALENDAR.html `dayFacts()` (:1663-1708), `dayFlag()`
// (:1709-1714), `dayTitle()` (:1715-1726), `renderSideCal()`'s coverage block
// (:1894-1898). PORT-MAP §4 **D-04** and **D-05** decide where the data comes
// from, and they are the whole reason this file exists.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY THIS IS AN ADAPTER AND NOT A READ-MODEL CALL (D-04)
//
// `electron/v2/read-models/calendar-read-model.js` EXISTS. Its IPC channel
// `v2:calendar:load` was explicitly REMOVED when the Calendar screen was
// retired at S3-T4 — the contract and preload entries are deleted comments —
// so the read model is dead to the renderer. Re-adding an IPC channel is a
// protected-zone change (03 §7 S5): parked, not tonight. It is the TOP of the
// morning list, because the read model is already written and only the channel
// is missing.
//
// So this adapter assembles the SAME ground truth from channels that already
// exist, and invents nothing:
//
//   posts per day / platform per day  ← the universe content-adapter.js
//                                       already built from
//                                       window.api.v2.postHistory.load
//   session-ran / run-failed per day  ← window.api.activity.load(
//                                         { accountId, limit: 100 })
//                                       → runs[].startedAt / .status
//   coverage bounds                   ← window.api.v2.coverage.load
//                                       (platforms[].lastSnapshotDate)
//                                     + window.api.v2.sync.load
//                                       (platforms[].lastSyncedAt)
//   the ⊘ display cap                 ← the universe's own real denominator
//                                       (postHistory `total` vs what was asked
//                                       for) — never a literal
//
// Every one of the four coverage states is derivable this way:
//   • TRUE ZERO   a run row exists for the day and no post does
//   • ◑ RECOVERED a post exists on a day inside coverage with NO run row
//   • ◌ NOT CAPT. the day sits outside collected coverage, or below the run
//                 horizon (see D-05 below)
//   • ⊘ WITHHELD  the day precedes the oldest post the display cap kept, and
//                 the cap is genuinely holding rows back (hidden > 0)
//
// ─────────────────────────────────────────────────────────────────────────────
// THE ONE HONEST LIMIT THIS FILE SHIPS (D-05) — READ BEFORE CHANGING IT
//
// `loadActivity` clamps `limit` to 100, offers no `platformKey` filter, no
// `since`/`until`, and no per-day aggregate. So the run history this adapter
// can see is a WINDOW, not the record. Below that window we do not know
// whether a session ran.
//
// The artifact's `rec` state asserts something positive — "no capture session
// ran on this day" — and asserting it below the horizon would be a fabricated
// claim about capture provenance, which is exactly the failure L2 forbids.
// So: when the run feed came back FULL (`runs.length >= limit`, meaning older
// runs exist that we did not receive), every day older than the oldest run we
// DID receive is typed `unknown` and renders as **◌ not captured** with a
// reason that names the horizon — never `◑ recovered`, and never a zero.
//
// When the feed came back SHORT the run history is complete, the horizon does
// not bind, and `◑ recovered` is honest all the way back.
//
// ─────────────────────────────────────────────────────────────────────────────
// ADAPTER RULES (CLAUDE.md): the only async boundary for this view. Imports
// lib.js + adapters/_shared/** ONLY — never a view, never a screen, never
// app.js. Reads NO wall clock: every bound is a date the dataset itself
// carries. Views never await; the pure derivations exported below
// (`dayState`, `monthAdd`, `calendarMonths`, …) are what the view calls.
// ─────────────────────────────────────────────────────────────────────────────

import { toIsoDate } from './_shared/dataset-clock.js';

// The activity feed's own ceiling (electron/v2/read-models/activity-read-model.js
// clamps to 100). Named here because the horizon sentence quotes it.
export const RUN_FEED_LIMIT = 100;

// The five day states, in precedence order. `unknown` is this port's own — it
// is the D-05 horizon state, and it RENDERS as ◌ not captured because that is
// what it honestly is: a day the record cannot answer for.
export const CALENDAR_STATES = Object.freeze(['future', 'withheld', 'uncovered', 'unknown', 'recovered', 'covered']);

// ---------------------------------------------------------------------------
// UTC month arithmetic. Pure string maths on `YYYY-MM` / `YYYY-MM-DD`; no Date
// object is ever asked for "now".
// ---------------------------------------------------------------------------

export function monthKeyOf(iso) {
  const d = toIsoDate(iso);
  return d ? d.slice(0, 7) : null;
}

export function monthAdd(key, n) {
  const parts = String(key || '').split('-');
  const y0 = Number(parts[0]);
  const m0 = Number(parts[1]);
  if (!Number.isFinite(y0) || !Number.isFinite(m0)) return null;
  let y = y0;
  let m = m0 + Number(n || 0);
  while (m < 1) { m += 12; y -= 1; }
  while (m > 12) { m -= 12; y += 1; }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
}

export function daysInMonth(key) {
  const parts = String(key || '').split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return 0;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Monday-start lead cells (the artifact's `(getUTCDay() + 6) % 7`).
export function mondayLead(key) {
  const parts = String(key || '').split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return 0;
  return (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
}

// Is this ISO day a Monday? (The `.mon` notation tick.)
export function isMonday(iso) {
  const d = toIsoDate(iso);
  if (!d) return false;
  return new Date(`${d}T00:00:00Z`).getUTCDay() === 1;
}

export function dayKey(key, dd) {
  return `${key}-${String(dd).padStart(2, '0')}`;
}

const _min = (a, b) => (a && b ? (a < b ? a : b) : (a || b || null));
const _max = (a, b) => (a && b ? (a > b ? a : b) : (a || b || null));

// ---------------------------------------------------------------------------
// THE COVERAGE OBJECT — what the whole four-state vocabulary is computed from.
// ---------------------------------------------------------------------------

export const COVERAGE_UNREADABLE_REASON =
  'Capture-session history could not be read on this screen, so which days a session actually ran is unknown here. '
  + 'An empty cell under this state is not a zero.';

/**
 * The typed-absent coverage object. Every day it is asked about answers
 * `unknown` — the honest state — rather than a fabricated zero or a
 * fabricated "recovered".
 */
export function emptyCoverage(reason = COVERAGE_UNREADABLE_REASON) {
  return {
    ok: false,
    reason,
    capByDay: {},
    capDays: [],
    sessionDays: 0,
    oldestCap: null,
    oldestCapIsFloor: false,
    newestCap: null,
    runHorizon: null,
    runsTruncated: false,
    runsSeen: 0,
    runFeedLimit: RUN_FEED_LIMIT,
    oldestPost: null,
    newestPost: null,
    cappedBefore: null,
    hidden: null,
    total: null,
    shown: 0,
    lastSnapshotDate: null,
    lastSyncedAt: null,
    sources: { activity: false, coverage: false, sync: false },
  };
}

/**
 * THE PURE HALF of the coverage object: everything derivable from the post
 * universe alone, with no IPC and no clock.
 *
 * This exists because the async half (`loadCalendarCoverage`) is wired at a
 * seam this unit does not own — `screens/content/handlers.js`'s route loader,
 * U-30's file — and until that one line lands, `vm.coverage` is null on the
 * real data path. Without this, the view fell all the way back to
 * `emptyCoverage()`: no post bounds, therefore no month, therefore a permanent
 * "there is no month to show yet" panel over a workspace full of dated posts.
 * That is not an honest absence — the record DOES carry those bounds, right
 * there on `vm.win`. So the post half is read straight off the universe and
 * only the CAPTURE half stays typed-absent, which is exactly what is really
 * unknown. Nothing here is invented: `win.from`/`win.to`/`total`/`shown`/
 * `hidden` are the universe's own real figures over its own real denominator.
 *
 * `sources.activity` stays false, so every day inside these bounds types
 * `unknown` (◌, "capture history could not be read here") rather than
 * claiming either a session or its absence. See `dayState`.
 */
export function coverageFromUniverse(vm, reason = COVERAGE_UNREADABLE_REASON) {
  const base = emptyCoverage(reason || COVERAGE_UNREADABLE_REASON);
  if (!vm) return base;
  base.oldestPost = (vm.win && vm.win.from) ? vm.win.from : null;
  base.newestPost = (vm.win && vm.win.to) ? vm.win.to : null;
  base.total = Number.isFinite(Number(vm.total)) ? Number(vm.total) : null;
  base.shown = Number.isFinite(Number(vm.shown)) ? Number(vm.shown) : 0;
  base.hidden = (vm.hidden == null) ? null : Number(vm.hidden);
  // ⊘ only when the cap is genuinely holding rows back. With hidden = 0 the
  // record simply starts where it starts, and days before it are ◌, not ⊘.
  base.cappedBefore = (base.hidden != null && base.hidden > 0) ? base.oldestPost : null;
  return base;
}

function _dayOf(value) {
  return toIsoDate(value);
}

// runs[] -> { 'YYYY-MM-DD': { runs, failed } }, plus the horizon facts.
function _foldRuns(runs, limit) {
  const capByDay = Object.create(null);
  let oldest = null;
  let newest = null;
  let seen = 0;
  for (const row of runs) {
    const day = _dayOf(row && row.startedAt);
    if (!day) continue;
    seen += 1;
    const bucket = capByDay[day] || (capByDay[day] = { runs: 0, failed: 0 });
    bucket.runs += 1;
    if (row && row.status === 'failed') bucket.failed += 1;
    oldest = _min(oldest, day);
    newest = _max(newest, day);
  }
  const capDays = Object.keys(capByDay).sort();
  // A FULL feed means older runs exist that we were not handed. See D-05.
  const truncated = runs.length >= limit;
  return { capByDay, capDays, oldest, newest, truncated, seen };
}

/**
 * Assemble capture coverage for one artist from the three existing channels.
 * Never throws: an unreachable channel degrades to the typed-absent form with
 * whatever the other channels did return.
 *
 * @param {string} accountId
 * @param {{ universe?: object, limit?: number }} [opts]
 *   `universe` is the ONE post universe (adapters/content-adapter.js's
 *   loadContentVM output). Its `win`, `total`, `shown` and `hidden` are the
 *   post-coverage bounds and the REAL denominator behind the ⊘ display cap.
 * @returns {Promise<object>} the coverage object (see emptyCoverage above).
 */
export async function loadCalendarCoverage(accountId, opts = {}) {
  const vm = opts.universe || null;
  const limit = Math.max(1, Math.min(RUN_FEED_LIMIT, Number(opts.limit) || RUN_FEED_LIMIT));
  // Post-coverage bounds + the display cap come from the universe, which is
  // already loaded by the time this runs. They are real numbers over a real
  // denominator (content-adapter D-U30-2), never a literal.
  const base = coverageFromUniverse(vm);
  base.runFeedLimit = limit;

  if (!accountId || typeof window === 'undefined' || !window.api) return base;

  // 1 — the run feed: the ONLY ground truth for "a session ran on this day".
  let runsResp = null;
  try {
    if (window.api.activity && typeof window.api.activity.load === 'function') {
      runsResp = await window.api.activity.load({ accountId, limit });
    }
  } catch { runsResp = null; }
  if (runsResp && Array.isArray(runsResp.runs)) {
    const folded = _foldRuns(runsResp.runs, limit);
    base.capByDay = folded.capByDay;
    base.capDays = folded.capDays;
    base.sessionDays = folded.capDays.length;
    base.oldestCap = folded.oldest;
    base.newestCap = folded.newest;
    base.runHorizon = folded.oldest;
    base.runsTruncated = folded.truncated;
    base.oldestCapIsFloor = folded.truncated;
    base.runsSeen = folded.seen;
    base.sources.activity = true;
  }

  // 2 — snapshot coverage: a corroborating UPPER bound only. A snapshot is not
  // a session, so it never creates a `capByDay` entry; it can only widen how
  // far collected coverage is known to reach.
  try {
    if (window.api.v2 && window.api.v2.coverage && typeof window.api.v2.coverage.load === 'function') {
      const cov = await window.api.v2.coverage.load(accountId);
      const accounts = (cov && Array.isArray(cov.accounts)) ? cov.accounts : [];
      const mine = accounts.find((a) => a && a.accountId === accountId) || accounts[0] || null;
      const plats = (mine && Array.isArray(mine.platforms)) ? mine.platforms : [];
      let last = null;
      for (const p of plats) last = _max(last, _dayOf(p && p.lastSnapshotDate));
      base.lastSnapshotDate = last;
      base.sources.coverage = !!cov;
    }
  } catch { /* channel unreachable — the bound stays null, nothing is invented */ }

  // 3 — the import/sync ledger: the same, for platforms that arrive by import
  // rather than by scrape.
  try {
    if (window.api.v2 && window.api.v2.sync && typeof window.api.v2.sync.load === 'function') {
      const sync = await window.api.v2.sync.load(accountId);
      const plats = (sync && Array.isArray(sync.platforms)) ? sync.platforms : [];
      let last = _dayOf(sync && sync.lastSyncedAt);
      for (const p of plats) last = _max(last, _dayOf(p && p.lastSyncedAt));
      base.lastSyncedAt = last;
      base.sources.sync = !!sync;
    }
  } catch { /* same */ }

  // The upper edge of collected coverage: the newest thing the record can show
  // was collected, from whichever of the three said so last.
  base.newestCap = _max(_max(base.newestCap, base.lastSnapshotDate), base.lastSyncedAt);
  base.ok = base.sources.activity || base.sources.coverage || base.sources.sync;
  if (base.ok) base.reason = null;
  return base;
}

/**
 * THE ONE-LINE WIRING SEAM. LANDED (W1c FIX, finding 2): called from
 * screens/content/handlers.js's `loadContentChassis`, immediately after
 * `loadContentVM`. It was previously written but never imported, which left
 * `vm.coverage` null on the real data path and collapsed every non-future day
 * to `unknown` — the ◑ recovered / true-zero / session-failed vocabulary was
 * unreachable. D-U33-5 is CLOSED by that wiring.
 *
 * `loadContentVM` leaves `coverage: null` with `coverageReason` set, exactly
 * because this ground truth is U-33's to assemble (content-adapter.js D-U30-4).
 * This function fills that declared field in place, so nothing new has to be
 * threaded through state, ctx, or the ctx-key contract.
 */
export async function attachCalendarCoverage(vm, accountId, opts = {}) {
  if (!vm) return vm;
  const coverage = await loadCalendarCoverage(accountId, { ...opts, universe: vm });
  return {
    ...vm,
    coverage,
    coverageReason: coverage.ok ? null : (coverage.reason || COVERAGE_UNREADABLE_REASON),
  };
}

// ---------------------------------------------------------------------------
// THE DAY STATE — the four-state vocabulary, as a pure function.
//
// PRECEDENCE, and why each rung sits where it does:
//   1 future    beyond the newest post the record carries. Nothing has been
//               captured for it, and D-14 says a forward-looking calendar
//               cannot be built from retrospective data at all.
//   2 withheld  before the oldest post the display cap KEPT, while the cap is
//               genuinely holding rows back. The ⊘ state.
//   3 uncovered outside collected post coverage in either direction.
//   4 unknown   inside coverage but BELOW the run horizon (D-05). Renders as
//               ◌ — we do not know whether a session ran, so we do not say.
//   5 recovered inside coverage, above the horizon, and NO run row for the
//               day. The ◑ state: an empty cell here is not a zero.
//   6 covered   a session ran on this day. Only here can an empty cell be a
//               true zero.
// ---------------------------------------------------------------------------

/**
 * @param {object} cov      the coverage object
 * @param {string} date     'YYYY-MM-DD'
 * @param {number} nAll     posts recorded on this day, before the filter
 * @param {number} nShown   posts on this day the shared filter leaves in view
 */
export function dayState(cov, date, nAll = 0, nShown = 0) {
  const c = cov || emptyCoverage();
  const d = toIsoDate(date) || String(date || '');
  const all = Number.isFinite(Number(nAll)) ? Number(nAll) : 0;
  const shown = Number.isFinite(Number(nShown)) ? Number(nShown) : 0;
  const bucket = c.capByDay ? c.capByDay[d] : null;
  const runs = bucket ? bucket.runs : 0;
  const failed = bucket ? bucket.failed : 0;
  const ran = runs > 0;

  const src = c.sources || {};
  const anySource = !!(src.activity || src.coverage || src.sync);

  const isFut = !!(c.newestPost && d > c.newestPost);
  const capped = !isFut && !!(c.cappedBefore && d < c.cappedBefore);
  // "in post coverage" is the artifact's own two-sided test: oldest post →
  // newest capture. When NO capture source answered at all, there is no
  // capture edge to test against, and the honest upper edge of *post*
  // coverage is the newest post the record itself carries — the days are
  // covered by posts, it is the CAPTURE half that is unknown, and that is
  // what `unknown` below says. (With a capture source present the artifact's
  // semantics are untouched: days after `newestCap` stay ◌ uncovered.)
  const covUpper = c.newestCap || (anySource ? null : c.newestPost);
  const inCoverage = !isFut
    && !!c.oldestPost && d >= c.oldestPost
    && !!covUpper && d <= covUpper;
  const beyondHorizon = !!(c.runsTruncated && c.runHorizon && d < c.runHorizon);
  // The run feed itself was unreadable, so "no run row" carries no meaning —
  // it is the absence of the evidence, not evidence of absence. Claiming
  // `recovered` ("no capture session ran on this day") off an unread feed
  // would be exactly the fabricated provenance L2 forbids.
  const runsUnreadable = !src.activity;

  let state;
  if (isFut) state = 'future';
  else if (capped) state = 'withheld';
  else if (!inCoverage) state = 'uncovered';
  else if (!ran && (beyondHorizon || runsUnreadable)) state = 'unknown';
  else if (!ran) state = 'recovered';
  else state = 'covered';

  return {
    date: d,
    state,
    isFut,
    capped,
    // `nocov` is the CELL TREATMENT flag: the hatch. ALL THREE not-captured
    // states wear it — `withheld` included, exactly as the artifact's own
    // `nocov = !isFut && !inPostCoverage(date)` does, because a capped day is
    // by construction before the oldest post the record kept and therefore
    // outside coverage. The glyph tells the reader WHICH kind of absence it is
    // (⊘ vs ◌); the hatch tells them it is one at all. Splitting them would
    // draw a withheld day as an ordinary empty cell — the single mistake this
    // whole vocabulary exists to prevent.
    nocov: state === 'uncovered' || state === 'unknown' || state === 'withheld',
    unknown: state === 'unknown',
    rec: state === 'recovered',
    ran,
    runs,
    failed,
    sessions: ran ? 1 : 0,
    all,
    shown,
    hidden: Math.max(0, all - shown),
    // A true zero requires a run row. Nothing else may claim it.
    trueZero: ran && all === 0,
  };
}

// The month range the pager may walk: CAL_FIRST → CAL_LAST, from the dataset's
// own edges. Null when the record carries no dated anything.
export function calendarBounds(cov) {
  const c = cov || emptyCoverage();
  const first = monthKeyOf(_min(c.oldestPost, c.oldestCap));
  const last = monthKeyOf(_max(_max(c.newestPost, c.newestCap), c.oldestPost));
  if (!first || !last) return { first: null, last: null };
  return { first, last: last < first ? first : last };
}

// Every month key from first to last, inclusive. Bounded so a corrupt pair can
// never spin: 600 months is 50 years of record.
export function calendarMonths(cov) {
  const { first, last } = calendarBounds(cov);
  if (!first || !last) return [];
  const out = [];
  let k = first;
  for (let i = 0; i < 600 && k && k <= last; i += 1) {
    out.push(k);
    k = monthAdd(k, 1);
  }
  return out;
}

// The month the calendar opens on with no explicit cursor: the month of the
// dataset's own newest post, clamped into the pager's range. NEVER the wall
// clock (RUL-08).
export function defaultCalendarMonth(cov) {
  const c = cov || emptyCoverage();
  const { first, last } = calendarBounds(c);
  const wanted = monthKeyOf(c.newestPost) || monthKeyOf(c.newestCap) || last;
  if (!wanted) return null;
  if (first && wanted < first) return first;
  if (last && wanted > last) return last;
  return wanted;
}
