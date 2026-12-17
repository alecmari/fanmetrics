// adapters/connections-runs-adapter.js — U-62 · the run-rail data layer.
//
// THE CONTRACT (02-PORT-MAP.md "#### U-62", CONNECTIONS-REFINED.html
// `rail()` :1035 / `railFoot()` :1065 / `WIN_DAYS` :619-620).
//
// The per-run record is EXACTLY THREE FIELDS, and that is the whole contract:
//
//   | field        | type                            | used for
//   |--------------|---------------------------------|--------------------------
//   | `date`       | ISO-8601 UTC **with time**      | x position, in/out-of-window
//   |              | ('2026-08-06T16:42:57.532Z')    | split, tooltip, newest/oldest
//   | `status`     | 'success'|'failed'|'cancelled'  | the three dot treatments
//   | `errorCode`  | string | null                   | tooltip suffix + the
//   |              |                                 | distinct-code set in the foot
//
// The rail is a REUSABLE PRIMITIVE (survey a5dec7876cae1a80e.md §3(d)): a
// 30-day event-dot axis with a second, independent capture lane laid over it.
// Everything in this file is therefore stated in run/window vocabulary, not in
// Connections vocabulary — the Connections binding lives in
// `screens/connections/rail.js`, and the markup in `components/run-rail.js`.
//
// WHY THE HONESTY LIVES HERE AND NOT IN THE COMPONENT. Three of this surface's
// facts are the kind a renderer silently fabricates if the adapter does not
// state them:
//
//   1. ORDER. The artifact reads `runs[0]` as newest and `runs[len-1]` as
//      oldest and applies NO SORT ANYWHERE. That is unguarded there; here the
//      order is GUARANTEED explicitly (`sortRunsNewestFirst`) rather than
//      inherited from whatever the channel happened to return.
//   2. THE HORIZON. `loadActivity` clamps to 100 rows, offers no platform
//      filter, no date range and no per-day aggregate (§4 D-05). Past that
//      horizon the count of earlier runs is NOT KNOWN, so the "◀ N earlier"
//      badge renders in its COUNT-UNKNOWN form. It never renders as a 0 and
//      the runs it stands for are never dropped.
//   3. TWO LANES. The blue capture tick is read from a DIFFERENT source field
//      than the dots (a human capture leaves a freshness row and no run row at
//      all). They are carried separately end-to-end so a fixture where they
//      disagree renders the disagreement instead of averaging it away.
//
// NO SYNTHESIS (L2). There is no generator, no fallback series, no "typical
// cadence" fill anywhere below. Absent input yields a typed absent state that
// says what is missing, never a plausible-looking dot.

// This module imports NOTHING. It is the adapter tier: it shapes data and names
// absences, and it never touches markup, so it never needs an escaper.

// ── window arithmetic ───────────────────────────────────────────────────────

const DAY_MS = 86400000;

/** The rail window: the 30 days ENDING on the snapshot date (artifact :619). */
import { fmtDayOffset } from '../lib/passport-format.js';

export const RUN_RAIL_WIN_DAYS = 30;

/** The three contract statuses, in the artifact's own order. */
export const RUN_STATUSES = Object.freeze(['success', 'failed', 'cancelled']);

/** The week gridlines the artifact draws: 7d, 14d, 21d. Exactly three (:1041). */
export const RUN_RAIL_WEEK_MARKS = Object.freeze([1, 2, 3]);

/** The read model's hard row clamp — `loadActivity`'s `Math.min(100, …)`. */
export const RUN_HORIZON_LIMIT = 100;

/**
 * D-05 · why the earlier-runs mark carries no number. Printed as the badge's
 * title so the unknown is reachable, not merely implied by a missing digit.
 */
export const RUN_HORIZON_UNKNOWN_REASON =
  'Run history is read at a fixed hundred-row horizon with no platform filter and no date range, '
  + 'so how many runs sit before this window — and whether this connection has any — is not known. '
  + 'The mark says the history is cut off here; it does not count what is behind it.';

/** D-U60-5 · why a failed run may carry no code. */
export const RUN_ERROR_CODE_ABSENT_REASON =
  'The activity row carries an error message, not the stored error_code, so the distinct-code set '
  + 'for these failures is not available here.';

/** The artifact's own sentence for a hand-captured surface (:1067). */
export const NO_RUN_ROWS_LINE = '◇ no run rows · captured by hand';
export const NO_RUN_ROWS_REASON =
  'This surface is captured by hand. A capture leaves a freshness row, never a run row — so no run '
  + 'rows is the expected state here, not a failure.';

/**
 * A real finite number, or `null`. `Number(null)` and `Number('')` are BOTH 0
 * and both pass `Number.isFinite` — the landmine that would let an absent
 * `gapDays` be read as "the two lanes agree to the day". Absent stays absent.
 */
export function finiteNum(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** midnight-UTC ms for a YYYY-MM-DD (or a full ISO stamp). `null` in, null out. */
export function dayMs(value) {
  if (!value) return null;
  const ms = Date.parse(String(value).slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(ms) ? ms : null;
}

/** Exact ms for a full ISO stamp; falls back to midnight for a date-only value. */
export function stampMs(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  if (Number.isFinite(ms)) return ms;
  return dayMs(value);
}

/** YYYY-MM-DD for a ms instant. */
export function isoDay(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** Whole days between two dates, relative to `anchor`. `null` if either is absent. */
export function daysAgo(date, anchor) {
  const a = dayMs(anchor);
  const d = dayMs(date);
  if (a === null || d === null) return null;
  return Math.round((a - d) / DAY_MS);
}

/** The artifact's clamped percentage across the window (:621). */
export function pctOfWindow(ms, winStartMs, winEndMs) {
  if (!Number.isFinite(ms) || !Number.isFinite(winStartMs) || !Number.isFinite(winEndMs)) return null;
  if (winEndMs === winStartMs) return null;
  const raw = ((ms - winStartMs) / (winEndMs - winStartMs)) * 100;
  return Math.max(0, Math.min(100, raw));
}

// ── the three-field record ──────────────────────────────────────────────────

/**
 * normalizeRunRecord(raw) → { date, status, errorCode } | null
 *
 * `raw` may be an activity row (`startedAt`/`status`/`errorMessage`), a record
 * already in contract shape (`date`/`status`/`error_code`), or the board VM's
 * per-connection run (which carries BOTH a truncated `date` and the full
 * `startedAt`). The full stamp WINS wherever it exists, because the tooltip and
 * the in/out-of-window split are specified against ISO-with-time and a
 * date-only value silently moves a run to midnight.
 *
 * A row with no parseable instant returns `null` — it cannot be placed on an
 * axis, and placing it anywhere would be a synthesized position.
 */
export function normalizeRunRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const stamp = raw.startedAt || raw.date || raw.started_at || null;
  const ms = stampMs(stamp);
  if (ms === null) return null;
  const statusRaw = raw.status == null ? null : String(raw.status);
  const code = raw.errorCode != null ? raw.errorCode
    : (raw.error_code != null ? raw.error_code : null);
  return {
    // Re-serialized from the parsed instant so `date` is ISO-with-time even
    // when the source was date-only — one shape downstream, never two.
    date: new Date(ms).toISOString(),
    ms,
    status: statusRaw,
    errorCode: code == null || code === '' ? null : String(code),
  };
}

/**
 * Newest-first, GUARANTEED. The artifact reads runs[0]/runs[len-1] positionally
 * with no sort; this is the guarantee that makes that safe. Stable for equal
 * instants (a bulk sweep writes several rows on the same millisecond).
 */
export function sortRunsNewestFirst(records) {
  const list = Array.isArray(records) ? records.filter(Boolean) : [];
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (b.r.ms - a.r.ms) || (a.i - b.i))
    .map((x) => x.r);
}

/** The uid key the Connections board buckets runs under. */
export function runUidKey(accountId, platformKey) {
  return `${accountId}␟${platformKey}`;
}

// ── the IPC leg (the extractable primitive's own loader) ────────────────────

/**
 * loadConnectionRunsVM({ accountId, limit }) →
 *   {
 *     ok, error,
 *     limit, total,
 *     horizon: { limit, exhausted, earlierCount, earlierAbsentReason },
 *     runsByConnection: { [uid]: [record…] }   // each list newest-first
 *   }
 *
 * `window.api.activity.load` is the ONLY channel this file touches. There is no
 * platform filter and no date range on it — see the horizon note above — so the
 * whole payload is read and bucketed here.
 *
 * The namespace being absent is a real, nameable state (a renderer test harness,
 * a preload that has not booted), not a crash: it returns `ok:false` with the
 * sentence, an empty bucket map, and a horizon that does NOT claim to be
 * complete.
 */
export async function loadConnectionRunsVM(opts = {}) {
  const accountId = opts && opts.accountId ? String(opts.accountId) : null;
  const limit = Math.min(
    RUN_HORIZON_LIMIT,
    Math.max(1, Number(opts && opts.limit) || RUN_HORIZON_LIMIT)
  );
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  const channel = api && api.activity && typeof api.activity.load === 'function'
    ? api.activity.load
    : null;
  if (!channel) {
    return emptyConnectionRunsVM('The activity channel is not available in this renderer.');
  }
  let raw;
  try {
    raw = await channel({ accountId, limit });
  } catch (err) {
    return emptyConnectionRunsVM(
      `Run history did not load: ${(err && err.message) || String(err)}`
    );
  }
  const rows = (raw && Array.isArray(raw.runs)) ? raw.runs : null;
  if (!rows) {
    return emptyConnectionRunsVM('Run history did not load: the activity channel returned no run list.');
  }

  const buckets = Object.create(null);
  for (const row of rows) {
    if (!row || !row.accountId || !row.platformKey) continue;
    const rec = normalizeRunRecord(row);
    if (!rec) continue;
    const key = runUidKey(String(row.accountId), String(row.platformKey));
    if (!buckets[key]) buckets[key] = [];
    buckets[key].push(rec);
  }
  for (const key of Object.keys(buckets)) {
    buckets[key] = sortRunsNewestFirst(buckets[key]);
  }

  // Hitting the clamp is the horizon. It is a WORKSPACE-wide row count, so it
  // says the history is cut off somewhere — never which connection, and never
  // how many runs are behind it.
  const exhausted = rows.length >= limit;
  return {
    ok: true,
    error: null,
    limit,
    total: rows.length,
    horizon: {
      limit,
      exhausted,
      earlierCount: null,
      earlierAbsentReason: exhausted ? RUN_HORIZON_UNKNOWN_REASON : null,
    },
    runsByConnection: buckets,
  };
}

/** The loader's typed absent form — every key a consumer reads is present. */
export function emptyConnectionRunsVM(reason) {
  return {
    ok: false,
    error: reason || 'Run history did not load.',
    limit: RUN_HORIZON_LIMIT,
    total: 0,
    horizon: {
      limit: RUN_HORIZON_LIMIT,
      exhausted: false,
      earlierCount: null,
      earlierAbsentReason: reason || 'Run history did not load.',
    },
    runsByConnection: Object.create(null),
  };
}

// ── the rail view-model (geometry + the two lanes) ──────────────────────────

/** Dot tooltip: "<YYYY-MM-DD HH:MM>Z — <status>[ · <error_code>]" (map, verbatim). */
export function runDotTooltip(rec) {
  if (!rec) return '';
  const stamp = String(rec.date).slice(0, 16).replace('T', ' ') + 'Z';
  return stamp + ' — ' + String(rec.status == null ? 'unrecorded status' : rec.status)
    + (rec.errorCode ? ' · ' + rec.errorCode : '');
}

/**
 * buildRunRailVM(input) → the rail's whole drawn surface, as data.
 *
 * input: {
 *   runs,          // raw or normalized; re-normalized and re-sorted here
 *   winEnd,        // the snapshot date (YYYY-MM-DD). NO window without it.
 *   winDays,       // default 30
 *   captureDate,   // THE OTHER LANE — a capture date, not a run date
 *   gapDays,       // days between captureDate and winEnd, from the same lane
 *   horizon,       // { exhausted, … } from loadConnectionRunsVM / the board VM
 *   index,         // the card's ordinal, carried as --i (no delay is attached)
 * }
 *
 * Returns { drawn:false, absentReason } when no window can be computed. An axis
 * with no anchor date would imply "thirty days, nothing happened", which is a
 * claim the data does not make.
 */
export function buildRunRailVM(input = {}) {
  const winDaysIn = finiteNum(input.winDays);
  const winDays = (winDaysIn !== null && winDaysIn > 0) ? winDaysIn : RUN_RAIL_WIN_DAYS;
  const winEndMs = dayMs(input.winEnd);
  const index = finiteNum(input.index) === null ? 0 : finiteNum(input.index);
  const horizon = input.horizon || null;
  const exhausted = !!(horizon && horizon.exhausted);

  const records = sortRunsNewestFirst(
    (Array.isArray(input.runs) ? input.runs : []).map(normalizeRunRecord)
  );

  if (winEndMs === null) {
    return {
      drawn: false,
      absentReason: 'No capture date exists in this workspace, so there is no thirty-day window to '
        + 'draw runs against. ' + (records.length
          ? records.length + ' stored run' + (records.length === 1 ? '' : 's') + ' cannot be placed.'
          : 'No runs are stored for this connection either.'),
      winDays,
      index,
      runCount: records.length,
    };
  }

  const winStartMs = winEndMs - winDays * DAY_MS;

  const inWindow = records.filter((r) => r.ms >= winStartMs);
  const beforeWindow = records.filter((r) => r.ms < winStartMs);

  // Week gridlines at 7/14/21d. The artifact hardcodes `[1,2,3]` (:1041) and
  // draws NO mark at day 28 even though it falls inside the 30-day window —
  // ported as drawn (L1), not "generalised" into a fourth line the contract
  // does not have.
  const weeks = RUN_RAIL_WEEK_MARKS.map((w) => ({ week: w, pct: (w / (winDays / 7)) * 100 }));

  const dots = inWindow.map((rec, j) => ({
    j,
    ms: rec.ms,
    date: rec.date,
    status: rec.status,
    // Contract treatment only for the three named statuses. Anything else keeps
    // its own raw name (the artifact interpolates the status verbatim) and is
    // never re-labelled as one of the three.
    known: RUN_STATUSES.includes(rec.status),
    errorCode: rec.errorCode,
    pct: pctOfWindow(rec.ms, winStartMs, winEndMs),
    tooltip: runDotTooltip(rec),
  }));

  // ── the "◀ N earlier" badge. Counted, never dropped; unknown, never zero. ──
  let early = null;
  if (exhausted) {
    early = {
      count: null,
      knownCount: beforeWindow.length,
      total: records.length,
      unknown: true,
      label: '◀ earlier',
      tooltip: RUN_HORIZON_UNKNOWN_REASON
        + (beforeWindow.length
          ? ' At least ' + beforeWindow.length + ' of the '
            + records.length + ' rows read for this connection are already older than this window.'
          : ''),
    };
  } else if (beforeWindow.length > 0) {
    early = {
      count: beforeWindow.length,
      knownCount: beforeWindow.length,
      total: records.length,
      unknown: false,
      label: '◀ ' + beforeWindow.length + ' earlier',
      tooltip: beforeWindow.length + ' of the ' + records.length
        + ' stored runs are older than this ' + winDays + '-day window',
    };
  }

  // ── the capture lane. A DIFFERENT source field, on the same axis. ──
  let capture = null;
  const capMs = dayMs(input.captureDate);
  const gapDays = finiteNum(input.gapDays);
  const gapPhrase = gapDays === null ? 'an unstated number of days' : gapDays + 'd';
  if (capMs !== null && capMs >= winStartMs) {
    capture = {
      inWindow: true,
      date: input.captureDate,
      gapDays,
      pct: pctOfWindow(capMs, winStartMs, winEndMs),
      tooltip: 'last captured ' + input.captureDate + ' UTC (' + gapPhrase + ' before this snapshot)',
    };
  } else if (capMs !== null) {
    capture = {
      inWindow: false,
      date: input.captureDate,
      gapDays,
      label: '◀ capture ' + input.captureDate,
      tooltip: 'last captured ' + input.captureDate + ' UTC — ' + gapPhrase
        + ' ago, before this ' + winDays + '-day window opens',
    };
  }
  // capture === null means NO capture date is recorded. No tick is drawn and no
  // date is invented; the freshness chips already name that absence.

  return {
    drawn: true,
    absentReason: null,
    index,
    winDays,
    winStart: isoDay(winStartMs),
    winEnd: isoDay(winEndMs),
    ends: { start: isoDay(winStartMs), end: isoDay(winEndMs) },
    weeks,
    dots,
    early,
    capture,
    runCount: records.length,
    inWindowCount: inWindow.length,
    beforeWindowCount: beforeWindow.length,
    horizonExhausted: exhausted,
  };
}

// ── the rail foot (one data line, and the clause that explains it) ──────────

/**
 * buildRailFootVM(input) → the foot line, as data.
 *
 * input: { runs, winEnd, gapDays, lane, horizon }
 *
 * `kind: 'none'`  — no run rows at all. The artifact's own hand-capture line.
 * `kind: 'line'`  — count · newest + age · oldest · failures + codes · cancelled.
 *
 * The lane-disagreement clause fires when the newest RUN is more than 7 days
 * older than the newest CAPTURE — the two lanes are recorded separately and
 * disagree on purpose. It cannot fire when `gapDays` is absent, because the
 * comparison has no second operand; it renders nothing rather than a guess.
 */
export function buildRailFootVM(input = {}) {
  const runs = sortRunsNewestFirst(
    (Array.isArray(input.runs) ? input.runs : []).map(normalizeRunRecord)
  );
  const horizon = input.horizon || null;
  const exhausted = !!(horizon && horizon.exhausted);
  const lane = input.lane || null;

  if (!runs.length) {
    return {
      kind: 'none',
      line: NO_RUN_ROWS_LINE,
      tooltip: NO_RUN_ROWS_REASON
        + (exhausted
          ? ' Run history is also read at a hundred-row horizon, so older runs for this connection may exist beyond it.'
          : ''),
      total: 0,
      horizonExhausted: exhausted,
    };
  }

  const fails = runs.filter((r) => r.status === 'failed');
  const canc = runs.filter((r) => r.status === 'cancelled');
  const codes = Array.from(new Set(fails.map((r) => r.errorCode).filter((c) => c != null)));
  const codesUnknown = fails.length > 0 && codes.length === 0;

  const newest = String(runs[0].date).slice(0, 10);
  const oldest = String(runs[runs.length - 1].date).slice(0, 10);
  const newestAge = daysAgo(newest, input.winEnd);
  const gapDays = finiteNum(input.gapDays);

  const noSuccessInWindow = fails.length === runs.length;

  // The clause. Legacy-lane first (the artifact's own precedence at :1085).
  let clause = null;
  if (lane === 'artists' || lane === 'pitch') {
    clause = {
      kind: 'legacy-lane',
      days: null,
      text: 'These run rows predate the collector split — this surface is now captured by hand on '
        + 'this device, and the rows are history, not the current lane.',
    };
  } else if (newestAge !== null && gapDays !== null && (newestAge - gapDays) > 7) {
    clause = {
      kind: 'lane-disagreement',
      days: newestAge - gapDays,
      text: 'The newest run is ' + (newestAge - gapDays) + 'd older than the newest capture that '
        + 'landed — the two lanes are recorded separately and disagree on purpose.',
    };
  }

  let tooltip = runs.length + ' stored runs, newest ' + newest
    + (newestAge === null ? '' : ' (' + fmtDayOffset(-Math.round(newestAge)) + ')')
    + ', oldest ' + oldest + '.';
  if (canc.length) tooltip += ' Cancelled is neither success nor failure.';
  if (codesUnknown) tooltip += ' ' + RUN_ERROR_CODE_ABSENT_REASON;
  if (exhausted) tooltip += ' ' + RUN_HORIZON_UNKNOWN_REASON;
  if (clause) tooltip += ' ' + clause.text;

  return {
    kind: 'line',
    total: runs.length,
    newest,
    newestAge,
    oldest,
    failed: fails.length,
    codes,
    codesUnknown,
    codesAbsentReason: codesUnknown ? RUN_ERROR_CODE_ABSENT_REASON : null,
    cancelled: canc.length,
    noSuccessInWindow,
    clause,
    horizonExhausted: exhausted,
    tooltip,
  };
}
