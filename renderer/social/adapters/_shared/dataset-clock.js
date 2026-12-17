// adapters/_shared/dataset-clock.js — THE ONE DATASET CLOCK, AND IT IS UTC.
//
// Unit U-08 (overnight renderer port, W0-A). Register RUL-2026-0817-08:
//
//   "There is one dataset clock, and it is UTC. Dataset time is a single
//    system-wide clock; local time zones are a presentation concern only and
//    never a storage or computation basis."
//
// Every bucketing / period / DST / expiry decision in the renderer keys to a
// DATASET EVENT-DATE, never to a wall clock. TODAY-REFINED.html states the same
// rule for the surface it specifies:
//
//   "There is no wall-clock read anywhere in this file and there must not be
//    one. Every window, every 'silent for N days', every axis end computes from
//    DATASET_DATE — the date this capture set was generated for — and every
//    statement derived from it is stamped 'as of 2026-08-13'. A page that
//    quietly re-dates itself overnight would be claiming freshness it does not
//    have."
//
// THIS MODULE CONTAINS NO WALL-CLOCK READ. There is no `Date.now()`, no
// zero-argument `new Date()`, and no `performance.now()` anywhere below, and
// there must never be one. `Date.parse` / `new Date(ms)` are PARSING and
// FORMATTING of a supplied value, which is a different thing from asking the
// machine what time it is.
//
// ─────────────────────────────────────────────────────────────────────────────
// THE ONE DEVIATION FROM THE ARTIFACT, RECORDED (L1) — D-U08-1.
//
// The contract artifact hardcodes `const DATASET_DATE = TODAY_MAX.today` — the
// literal string '2026-08-13' — because it is a static demo file with its
// dataset baked in. A hardcoded date in shipped renderer code is precisely the
// L2 violation the campaign preamble names as the worst outcome of the night:
// it survives review, it ships, and it lies about freshness the moment the real
// capture set moves. 02-PORT-MAP.md §U-41 already rules this class of artifact
// defect out by name ("The port derives staleness from real per-platform
// last-capture dates ... and derives 'today' from the U-08 dataset clock ...
// this is a correctness fix the honesty laws require (H-1/H-3), not a
// redesign").
//
// So the CONTRACT'S EXPORT NAMES SURVIVE VERBATIM — `DATASET_DATE` and `AS_OF`
// are still what a downstream module imports — but their values are ESM LIVE
// BINDINGS seeded from real captured data by an adapter, and they are `null` /
// `'local · not a capture'` until something real seeds them. Nothing on this
// clock is ever invented.
//
// Reading them: `import { DATASET_DATE }` gives a live binding that tracks
// re-seeding, but only while it is read through the binding itself. Anything
// that destructures, copies into an object, or captures it in a closure
// argument freezes the value it saw. `datasetDate()` / `asOf()` are the safe
// read path and are what new code should call.
// ─────────────────────────────────────────────────────────────────────────────
//
// Renderer law: vanilla JS/ESM, no DOM, no fetch, no Node access. This module
// imports NOTHING — it is the bottom of the _shared DAG, so `provenance.js` and
// `format.js` may both depend on it.

/** One UTC day, in milliseconds. */
export const DAY_MS = 86400000;

/**
 * The stamp a surface prints when it has NO capture provenance at all.
 *
 * From the contract's own stamp builder:
 *   stampTxt = ... || (stRaw ? 'as of ' + stRaw : 'local · not a capture')
 *
 * A locally-derived surface (a task list, a preference, a note) must not borrow
 * the dataset's "as of" claim — that would assert a capture that never happened
 * for it. Lowercase at the source; `.wstamp` uppercases it in CSS.
 */
export const NOT_A_CAPTURE = 'local · not a capture';

/**
 * The lowercase prefix. The SOURCE string is always lowercase — the all-caps
 * stamp a viewer sees is `text-transform: uppercase` on `.wstamp`/`.mono`, and
 * no literal 'AS OF' is ever produced by this renderer.
 */
export const AS_OF_PREFIX = 'as of ';

/** Matches a bare calendar date. The dataset date is a DAY, never an instant. */
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// ── the clock's state ───────────────────────────────────────────────────────
//
// 2026-09-25 optimize-16 w0-2-freshness, repair round r2-freshness
// (today-health-signals-disagree, data-truth-freshness-dates-disagree).
// THE CLOCK IS KEYED BY ARTIST.
//
// Every reader of this clock (the Today widgets' "as of" stamps, silent-day
// counts, chart window ends, countdowns, the Music release/catalog dates, the
// display year) is on a page about ONE artist. With one workspace-wide date,
// Elias Thorne's pages printed Delia Marsh's newest capture (2026-09-24 on the
// clone DB) though his own newest is 2026-09-21. So the clock holds three
// separate things, and no read path ever answers with another artist's date:
//
//   _byArtist      accountId -> that artist's newest capture date. Fed by
//                  `observeCaptureDateForArtist` (Today's coverage seed,
//                  `primeDatasetClock`) and by `observeCaptureDate(iso, id)`.
//   _workspaceDate the newest capture this INSTALL holds, across every artist.
//                  For tenant facts only (Today's load advisory, "this
//                  workspace holds no capture"); read via
//                  `workspaceDatasetDate()`, never by an artist read path.
//   _pageDate      the legacy unkeyed date: what `observeCaptureDate(iso)`
//                  (no artist named) feeds. Only the page payload loaders
//                  (music rail, content library) call that, each with the
//                  active artist's own payload. Cross-artist seeders (Today's
//                  coverage seed, the Connections board) no longer feed it,
//                  so it can no longer carry another artist's date in from a
//                  workspace-wide read.
//                  FIX ROUND (2026-09-25 r2-freshness): the page date is
//                  THE MOST RECENT PAGE PAYLOAD'S OWN DATE, not a running
//                  maximum. An unkeyed observation cannot say whose payload it
//                  is, so a monotonic page date carried the newest artist's
//                  date onto every later artist's page (verifier repro: Music
//                  as Delia, then Music as Elias, read Delia's 2026-09-24; the
//                  same through Explore compare's per-artist content loads).
//                  Each unkeyed loader observes once per load with its whole
//                  payload's newest, so REPLACING is exact for that payload
//                  and can never answer with a date from someone else's. A
//                  payload that carries no date clears it: "no capture known
//                  for this page", never the previous page's date.
//                  Monotonic convergence lives in the KEYED map, where the
//                  artist is known.
//
// READS ARE KEYED. Every read path takes an optional `accountId`:
// `datasetDate(id)`, `asOf(id)`, `hasDatasetDate(id)`, `datasetYear(id)`,
// `daysSinceDataset(iso, id)`, `windowStart(win, id)`,
// `clipSeries(series, win, getDate, id)`. Given an id they answer with THAT
// artist's own date or null, whatever the scope. With no id they answer for
// the SCOPED artist (again its own date or null), and only when nothing is
// scoped do they fall back to `_pageDate`.
//
// THE SCOPE follows the active artist and has an owner:
//   'shell' — the app shell names the active artist
//             (`scopeDatasetClockToArtist(id)` / `primeDatasetClock(id)` on
//             boot and on every artist switch). Page loaders never override it.
//   'page'  — a page loader that knows its artist names it: Today's
//             `loadTodayBoardVM`, or a payload loader calling
//             `claimDatasetClockForPage(accountId)` as it starts (w0i: no
//             longer `observeCaptureDate(iso, accountId)`). A later unkeyed
//             `observeCaptureDate(iso)` (a loader that did not name its artist)
//             RELEASES a page-owned scope, so a scope Today set for Elias can
//             never follow the user onto Delia's Music page.
//
// INTEGRATION ROUND (2026-09-25 optimize-16 w0i) — NO LATE OBSERVATION CAN
// MOVE THE SCOPE. The r2 verifier reproduced two in-flight races: an artist's
// Connections board (Today's Collectors widget) or Music rail read that was
// still running when the user switched artists landed AFTER the new artist's
// load and re-scoped the clock back to the old artist, because a keyed
// observation also took the page scope. Now:
//   · the app shell BINDS the scope to its live active artist
//     (`bindDatasetClockScope(() => state.activeArtistId)`, once at boot).
//     While bound, every unkeyed read answers for whichever artist is active
//     at the moment of the read, by construction — no switch path has to
//     remember to re-scope, and nothing a loader observes can change it;
//   · a keyed observation (`observeCaptureDate(iso, id)`) only RECORDS that
//     artist's date. It never touches the scope;
//   · a page loader claims the scope when it STARTS
//     (`claimDatasetClockForPage(id)` → a ticket), so the most recently
//     STARTED load owns it, never the most recently finished one; a scope
//     request carrying an older ticket is ignored.
const _byArtist = new Map();  // accountId -> 'YYYY-MM-DD'
let _workspaceDate = null;
let _pageDate = null;
let _scopeArtist = null;      // accountId the unkeyed reads answer for, or null
let _scopeOwner = null;       // 'shell' | 'page' | null
let _scopeProvider = null;    // () => accountId|null — the app shell's live active artist (w0i)
let _pageTicket = 0;          // the newest page-load claim (w0i)

function _artistKey(accountId) {
  return (typeof accountId === 'string' && accountId) ? accountId : null;
}

/** The bound shell's active artist, or null (unbound, no active artist, or a throwing provider). */
function _boundArtist() {
  if (_scopeProvider === null) return null;
  let id = null;
  try { id = _scopeProvider(); } catch (_) { id = null; }
  return _artistKey(id);
}

/** The artist the unkeyed reads answer for: the bound active artist, else the scope. */
function _scopedArtist() {
  const bound = _boundArtist();
  return bound !== null ? bound : _scopeArtist;
}

/** The date a read answers with: the named artist's, the scoped artist's, or the page date. */
function _dateFor(accountId) {
  const id = _artistKey(accountId);
  if (id !== null) return _byArtist.get(id) || null;
  const scoped = _scopedArtist();
  if (scoped !== null) return _byArtist.get(scoped) || null;
  return _pageDate;
}

/**
 * THE DATASET DATE — the day this capture set was generated for.
 *
 * `null` until an adapter seeds it from real data. It answers for the scoped
 * artist (see the state note above); an ESM live binding cannot take an
 * argument, so a caller that knows its artist should call `datasetDate(id)`.
 *
 * ESM live binding — see the header note on the safe read path.
 */
export let DATASET_DATE = null;

/**
 * THE STAMP. `'as of 2026-08-13'` when the clock is seeded; `NOT_A_CAPTURE`
 * when it is not — never `'as of null'`, and never a guess.
 *
 * ESM live binding — see the header note on the safe read path.
 */
export let AS_OF = NOT_A_CAPTURE;

function _republish() {
  const d = _dateFor(null);
  DATASET_DATE = d;
  AS_OF = d ? AS_OF_PREFIX + d : NOT_A_CAPTURE;
}

/**
 * toIsoDate(value) → 'YYYY-MM-DD' | null
 *
 * Accepts a bare calendar date or a full ISO instant and TRUNCATES TO THE UTC
 * DAY. Anything else — a Date object, a locale string, a number, nullish — is
 * `null`, never a coerced guess. This is the only door into the clock, so a
 * malformed date can never become a dataset date.
 */
export function toIsoDate(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  const head = s.length > 10 && s[10] === 'T' ? s.slice(0, 10) : s;
  const m = ISO_DATE_RE.exec(head);
  if (!m) return null;
  // Reject 2026-02-31 and friends: a round-trip through UTC proves the day
  // exists rather than merely matching the shape.
  const ms = Date.parse(head + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === head ? head : null;
}

/** True when `value` is a well-formed UTC calendar date. */
export function isIsoDate(value) {
  return toIsoDate(value) !== null;
}

/**
 * dnum(iso) → UTC milliseconds at the START OF THE UTC DAY, or `null`.
 *
 * The contract's own `dnum` is `Date.parse(String(s) + 'T00:00:00Z')`. This is
 * that, hardened two ways: a full ISO instant is truncated to its UTC day (so a
 * capture timestamp and a capture date bucket identically, which is what makes
 * DST a non-event), and an unparseable input returns `null` rather than `NaN`.
 * NaN propagates silently into arithmetic and prints as a number; `null` does
 * not, and every caller below refuses on it.
 */
export function dnum(iso) {
  const d = toIsoDate(iso);
  return d === null ? null : Date.parse(d + 'T00:00:00Z');
}

/** isoOf(ms) → 'YYYY-MM-DD' | null. The inverse of `dnum`, UTC throughout. */
export function isoOf(ms) {
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * daysBetween(a, b) → whole UTC days from `a` to `b`, or `null`.
 *
 * Signed: later `b` is positive. `null` (not `NaN`, not `0`) when either end is
 * absent or malformed — "I cannot measure this interval" is a different answer
 * from "this interval is zero days", and H-2 forbids printing the second when
 * the first is true.
 */
export function daysBetween(a, b) {
  const x = dnum(a);
  const y = dnum(b);
  if (x === null || y === null) return null;
  return Math.round((y - x) / DAY_MS);
}

/** addDays(iso, n) → 'YYYY-MM-DD' | null. UTC day arithmetic, DST-immune. */
export function addDays(iso, n) {
  const ms = dnum(iso);
  if (ms === null || !Number.isFinite(n)) return null;
  return isoOf(ms + Math.trunc(n) * DAY_MS);
}

// ── seeding ─────────────────────────────────────────────────────────────────

function _raiseWorkspace(d) {
  if (d !== null && (_workspaceDate === null || d > _workspaceDate)) _workspaceDate = d;
}

function _releasePageScope() {
  if (_scopeOwner === 'page') {
    _scopeArtist = null;
    _scopeOwner = null;
  }
}

/**
 * setDatasetDate(iso) → the resolved date, or `null`.
 *
 * The explicit seed of the unkeyed page date. A malformed or absent value
 * CLEARS nothing and sets nothing — it returns `null` and the clock keeps
 * whatever it honestly had. Pass `null` deliberately via `resetDatasetClock()`
 * instead. Like an unkeyed `observeCaptureDate`, it releases a page-owned
 * artist scope (2026-09-25 r2-freshness).
 */
export function setDatasetDate(iso) {
  const d = toIsoDate(iso);
  if (d === null) return null;
  _pageDate = d;
  _raiseWorkspace(d);
  _releasePageScope();
  _republish();
  return _pageDate;
}

/**
 * observeCaptureDate(iso, accountId?) → the date the unkeyed reads now answer
 * with (or, given `accountId`, that artist's date), or `null`.
 *
 * WITH `accountId` it is the MONOTONIC seed, and the one most adapters want.
 * The dataset date is the newest date the capture set actually holds; an
 * adapter usually learns capture dates one platform, one workspace, one payload
 * at a time and cannot know it has seen the newest. Calling this on each one
 * converges on that artist's true maximum regardless of arrival order, and can
 * never walk that artist's clock backwards mid-session (which would silently
 * re-date every window on screen).
 *
 * 2026-09-25 r2-freshness — keyed by artist:
 *   · WITH `accountId` (a page loader naming whose payload this is): raises
 *     that artist's own date and the workspace date. It does NOT scope the
 *     unkeyed reads (w0i: a late in-flight load used to re-scope them to the
 *     previous artist) — a loader calls `claimDatasetClockForPage(id)` when it
 *     starts, and the app shell's bound active artist beats both.
 *   · WITHOUT it (legacy): SETS the page date to this payload's own newest
 *     (fix round 2026-09-25: replaced, not raised — see the state note; a
 *     payload with no date clears it), raises the workspace date, and
 *     releases a page-owned scope. Call it ONCE per payload with the payload's
 *     newest (`newestDate(...)`). A caller that holds dates from MORE than
 *     one artist must not call this — use `observeCaptureDateForArtist` per
 *     artist and `observeWorkspaceCaptureDate` for the install-wide newest.
 *
 * A capture set that genuinely shrinks — the owner deleted data — is a
 * `resetDatasetClock()` + re-seed, not a lower observation.
 */
export function observeCaptureDate(iso, accountId) {
  const id = _artistKey(accountId);
  const d = toIsoDate(iso);
  if (id !== null) {
    if (d !== null) {
      const prev = _byArtist.get(id) || null;
      if (prev === null || d > prev) _byArtist.set(id, d);
      _raiseWorkspace(d);
    }
    // w0i: a keyed observation RECORDS; it never moves the scope. A load
    // that finishes late (the user already switched) can therefore never
    // re-date the page on screen. Loaders claim the scope when they start.
    _republish();
    return _byArtist.get(id) || null;
  }
  // Unkeyed: this payload's own date REPLACES the page date (fix round
  // 2026-09-25 r2-freshness). Absent/malformed → null, never the date the
  // previous page (possibly another artist's) left behind.
  _pageDate = d;
  _raiseWorkspace(d);
  _releasePageScope();
  _republish();
  return _dateFor(null);
}

/**
 * observeWorkspaceCaptureDate(iso) → the workspace-wide date, or `null`.
 *
 * For a reader that sees EVERY artist's captures at once (Today's coverage
 * seed, the Connections board). Raises only the install-wide date that tenant
 * facts read; it never feeds a date an artist page reads, and never touches
 * the scope. Monotonic; malformed input observes nothing.
 */
export function observeWorkspaceCaptureDate(iso) {
  _raiseWorkspace(toIsoDate(iso));
  return _workspaceDate;
}

/**
 * newestDate(values) → the newest well-formed date in the list, or `null`.
 *
 * Pure — it seeds nothing. The reducer an adapter uses to collapse a payload's
 * many capture dates into the one it will then observe. Malformed and absent
 * entries are SKIPPED, never treated as an epoch-zero minimum.
 */
export function newestDate(values) {
  if (!Array.isArray(values)) return null;
  let best = null;
  for (const v of values) {
    const d = toIsoDate(v);
    if (d !== null && (best === null || d > best)) best = d;
  }
  return best;
}

/**
 * resetDatasetClock() — back to unseeded: every per-artist date, the
 * workspace date, the page date and the artist scope. For a workspace teardown
 * or a probe.
 */
export function resetDatasetClock() {
  _byArtist.clear();
  _workspaceDate = null;
  _pageDate = null;
  _scopeArtist = null;
  _scopeOwner = null;
  _scopeProvider = null;
  _republish();
}

// ── per-artist seeding and scope ────────────────────────────────────────────

/**
 * observeCaptureDateForArtist(accountId, iso) → that artist's date, or null.
 *
 * Monotonic for that one artist; a malformed/absent `iso` or `accountId`
 * observes nothing. Raises the workspace date too (the install holds this
 * capture) but never the page date, and never moves the scope — so a reader
 * that walks every artist (Today's coverage seed) can call it once per artist.
 */
export function observeCaptureDateForArtist(accountId, iso) {
  const id = _artistKey(accountId);
  if (id === null) return null;
  const d = toIsoDate(iso);
  const prev = _byArtist.get(id) || null;
  if (d !== null && (prev === null || d > prev)) {
    _byArtist.set(id, d);
    _raiseWorkspace(d);
    if (_scopedArtist() === id) _republish();
  }
  return _byArtist.get(id) || null;
}

/**
 * datasetDateForArtist(accountId) → 'YYYY-MM-DD' | null, whatever the scope.
 *
 * The same as `datasetDate(accountId)`. null when `accountId` is absent/
 * malformed or nothing was observed for that artist. There is no fallback to
 * the workspace or page date, here or in any keyed read.
 */
export function datasetDateForArtist(accountId) {
  const id = _artistKey(accountId);
  return id === null ? null : (_byArtist.get(id) || null);
}

/**
 * scopeDatasetClockToArtist(accountId, { owner }) → the date every unkeyed
 * read now returns.
 *
 * Scopes the unkeyed reads to one artist (the page's active artist).
 * `owner` is 'shell' (the default — the app shell naming the active artist on
 * boot and on every switch) or 'page' (a page loader that knows its artist,
 * e.g. Today). A page loader never overrides a shell-owned scope for a
 * DIFFERENT artist; naming the same artist keeps the shell as owner. `null`
 * (or any non-string) clears the scope, and the reads fall back to the page
 * date. Scoping an artist with no observed capture reads null — "no capture
 * yet", never another artist's date.
 */
export function scopeDatasetClockToArtist(accountId, { owner = 'shell', ticket } = {}) {
  const id = _artistKey(accountId);
  const who = owner === 'page' ? 'page' : 'shell';
  // w0i: a page request carrying a ticket older than the newest page claim
  // comes from a load that has since been superseded — ignored.
  if (who === 'page' && ticket !== undefined && ticket !== _pageTicket) return _dateFor(null);
  if (who === 'page' && _scopeOwner === 'shell' && _scopeArtist !== null) {
    if (_scopeArtist !== id) return _dateFor(null);
  } else {
    _scopeArtist = id;
    _scopeOwner = id === null ? null : who;
  }
  _republish();
  return _dateFor(null);
}

/**
 * claimDatasetClockForPage(accountId) → a ticket.
 *
 * 2026-09-25 optimize-16 w0i. A page loader calls this SYNCHRONOUSLY when it
 * STARTS (before its first await), naming the artist it loads. The newest
 * claim owns the page scope, so a load that started earlier and finishes
 * later can never take it back; a loader that resolves its artist only after
 * an await passes the ticket to `scopeDatasetClockToArtist(id, { owner:
 * 'page', ticket })`, which is ignored once a newer claim exists. A
 * shell-owned scope for another artist, and a bound shell, still win. `null`
 * takes a ticket without naming an artist.
 */
export function claimDatasetClockForPage(accountId) {
  const ticket = ++_pageTicket;
  const id = _artistKey(accountId);
  if (id !== null) scopeDatasetClockToArtist(id, { owner: 'page', ticket });
  return ticket;
}

/**
 * bindDatasetClockScope(provider) — bind the unkeyed reads to the app shell's
 * LIVE active artist. `provider()` is called on every unkeyed read and returns
 * the active accountId (or null for none). While it names an artist, every
 * unkeyed read answers with THAT artist's own date or null — never another
 * artist's, whatever any loader observed, claimed or finished late. With no
 * active artist the reads fall back to the page scope / page date, as before.
 * `null` unbinds. The app shell binds once at boot (2026-09-25 optimize-16
 * w0i); the unbound behaviour (page claims, shell scope) is what tests and
 * probes without a shell see.
 */
export function bindDatasetClockScope(provider) {
  _scopeProvider = typeof provider === 'function' ? provider : null;
  _republish();
}

/** datasetClockScope() → the accountId the unkeyed reads answer for, or null. */
export function datasetClockScope() {
  return _scopedArtist();
}

/** datasetClockScopeOwner() → 'shell' | 'page' | null ('shell' while a bound shell names an artist). */
export function datasetClockScopeOwner() {
  return _boundArtist() !== null ? 'shell' : _scopeOwner;
}

/**
 * workspaceDatasetDate() → the WORKSPACE-WIDE date, whatever the scope.
 *
 * For tenant facts that describe this install rather than one artist (Today's
 * load advisory, "this workspace holds no capture"). Never for an artist page.
 */
export function workspaceDatasetDate() {
  return _workspaceDate;
}

/** resetDatasetClockForArtist(accountId?) — clears one artist's date, or all. */
export function resetDatasetClockForArtist(accountId) {
  const id = _artistKey(accountId);
  if (id !== null) _byArtist.delete(id);
  else _byArtist.clear();
  _republish();
}

// ── reading ─────────────────────────────────────────────────────────────────
// Every read takes an optional `accountId` (2026-09-25 r2-freshness): given
// one, it answers with that artist's own date or null; without one, for the
// scoped artist, or the page date when nothing is scoped.

/** datasetDate(accountId?) → 'YYYY-MM-DD' | null. The safe read path. */
export function datasetDate(accountId) {
  return _dateFor(accountId);
}

/** hasDatasetDate(accountId?) → boolean. The guard every window computation owes. */
export function hasDatasetDate(accountId) {
  return _dateFor(accountId) !== null;
}

/** asOf(accountId?) → `'as of <iso>'` when seeded, `NOT_A_CAPTURE` when not. */
export function asOf(accountId) {
  const d = _dateFor(accountId);
  return d ? AS_OF_PREFIX + d : NOT_A_CAPTURE;
}

/**
 * datasetYear(accountId?) → 'YYYY' | null.
 *
 * The display date register prints a year only when it is NOT the dataset's own
 * year, because "Aug 4" for a 2025 capture is a false claim about which August.
 * `format.js` reads this; nothing else needs it.
 */
export function datasetYear(accountId) {
  const d = _dateFor(accountId);
  return d === null ? null : d.slice(0, 4);
}

/**
 * stampText(iso) → the per-surface stamp.
 *
 * `'as of <iso>'` for a surface that carries a capture date of its own;
 * `NOT_A_CAPTURE` for one that does not. A surface passes ITS OWN newest
 * capture date here — NOT the dataset date — because the dataset date is when
 * the set was generated, and claiming it for a card whose newest capture is
 * three weeks older would overstate that card's freshness.
 */
export function stampText(iso) {
  const d = toIsoDate(iso);
  return d === null ? NOT_A_CAPTURE : AS_OF_PREFIX + d;
}

/**
 * daysSinceDataset(iso, accountId?) → whole UTC days from `iso` to the dataset date.
 *
 * `null` when the clock is unseeded or `iso` is absent — which is what makes
 * "silent for N days" refuse to print rather than count from a wall clock.
 */
export function daysSinceDataset(iso, accountId) {
  return daysBetween(iso, _dateFor(accountId));
}

// ── windows ─────────────────────────────────────────────────────────────────

/** The window id that means "impose no lower bound". */
export const WINDOW_ALL = 'all';

/**
 * windowStart(win) → { ms, ok, reason }
 *
 * `win` is `WINDOW_ALL` or a day count. The contract's own one-liner is
 *   `win === 'all' ? null : dnum(DATASET_DATE) - Number(win) * DAY_MS`
 * and the arithmetic here is exactly that.
 *
 * RECORDED DEVIATION (L1) — D-U08-2: the RETURN SHAPE is typed instead of a
 * bare `number | null`. In the artifact a bare `null` can only mean "all", so
 * `clipSeries` reads it as "no lower bound" and shows everything. In the port
 * the clock can legitimately be unseeded, and then a bare `null` would mean
 * "all" and "this window is not computable" at the same time — a 30-day window
 * that silently renders every point ever captured under a "30 days" label is a
 * fabricated claim about the window, which is what H-3 forbids. So:
 *
 *   { ok: true,  ms: null,   reason: 'all' }              — no bound, honestly
 *   { ok: true,  ms: <utc>,  reason: null }               — a real bound
 *   { ok: false, ms: null,   reason: 'no-dataset-date' }  — refuse
 *   { ok: false, ms: null,   reason: 'bad-window' }       — refuse
 */
export function windowStart(win, accountId) {
  if (win === WINDOW_ALL) return { ms: null, ok: true, reason: 'all' };
  const days = Number(win);
  if (!Number.isFinite(days) || days <= 0) {
    return { ms: null, ok: false, reason: 'bad-window' };
  }
  const end = dnum(_dateFor(accountId));
  if (end === null) return { ms: null, ok: false, reason: 'no-dataset-date' };
  return { ms: end - days * DAY_MS, ok: true, reason: null };
}

/**
 * clipSeries(series, win, getDate) → { points, ok, reason }
 *
 * The one window-clipper. U-13's chart primitives and every screen adapter read
 * THROUGH this rather than filtering a series themselves, so a window can never
 * mean one thing on a card and another on the chart it opens.
 *
 * Clipping is BY DATE against the dataset date, never by point count — a 90-day
 * window that happens to contain one capture contains one capture, and saying
 * so is the whole point. Points whose date will not parse are DROPPED and the
 * caller is told how many, because silently keeping them would put an unplaced
 * point on a dated axis.
 *
 * `getDate` defaults to the artifact's `[date, value]` tuple shape.
 */
export function clipSeries(series, win, getDate = (p) => (Array.isArray(p) ? p[0] : p && p.date), accountId = undefined) {
  const all = Array.isArray(series) ? series : [];
  const bound = windowStart(win, accountId);
  if (!bound.ok) return { points: [], ok: false, reason: bound.reason, dropped: 0 };
  let dropped = 0;
  const points = [];
  for (const p of all) {
    const ms = dnum(getDate(p));
    if (ms === null) { dropped += 1; continue; }
    if (bound.ms === null || ms >= bound.ms) points.push(p);
  }
  return { points, ok: true, reason: bound.reason, dropped };
}

// Seed the live bindings once at module evaluation so they are never
// `undefined` for an importer that reads them before anything seeds the clock.
_republish();

