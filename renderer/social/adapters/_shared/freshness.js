// adapters/_shared/freshness.js — the renderer twin of THE ONE FRESHNESS
// DEFINITION (2026-09-25 optimize-16, unit w0-2-freshness), plus its
// formatting.
//
// The definition lives in electron/v2/read-models/presentation/freshness.js
// (main process). The region between the mirror markers below is a
// byte-for-byte mirror of it (only `export` differs), because the renderer
// cannot `require` a main-process module. tests/opt-w0-2-freshness-parity.test.js
// fails when one side changes alone — edit BOTH or neither.
//
// On top of the mirror this file adds renderer-only helpers, all pure:
//   · newestCaptureDate({ freshnessDate, snapshotDate }) — the Connections
//     board's two lanes (connection_freshness heartbeat, coverage-lane
//     daily_snapshots date) put through `newestWrite`, heartbeat listed first;
//   · kindLabel / formatStaleKindsNote — the words a card prints for a kind
//     whose own last arrival lags the platform ("Age and gender last arrived
//     Aug 4").
//
// Renderer law: vanilla ESM, pure, no DOM, no fetch, no Node, no clock.
import { dspRaw } from './format.js';
import { fmtDay } from '../../lib/passport-format.js';

// ── mirror of electron/v2/read-models/presentation/freshness.js ─────────────
// (begin mirror — keep identical)
const FRESHNESS_DAY_MS = 86400000;

/**
 * freshIsoDate(value) → 'YYYY-MM-DD' | null
 *
 * A bare calendar date or a full ISO instant, truncated to the UTC day.
 * Anything else is null, never a coerced guess (rejects 2026-02-31 too).
 */
export function freshIsoDate(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  const head = s.length > 10 && s[10] === 'T' ? s.slice(0, 10) : s;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(head)) return null;
  const ms = Date.parse(head + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === head ? head : null;
}

/** Whole UTC days from `dateIso` to `nowIso`, or null when either is absent. */
export function freshAgeDays(dateIso, nowIso) {
  const d = freshIsoDate(dateIso);
  const n = freshIsoDate(nowIso);
  if (d === null || n === null) return null;
  return Math.round((Date.parse(n + 'T00:00:00Z') - Date.parse(d + 'T00:00:00Z')) / FRESHNESS_DAY_MS);
}

/**
 * newestWrite(sources) → { date, source } | null
 *
 * `sources` — every place this data could have landed, as
 * `[{ source, date }]`. A source with no date, or a malformed one, is SKIPPED.
 * `null` when nothing in the list carries a real date. A tie keeps the
 * FIRST-LISTED source, so callers list the more specific record first (a named
 * capture heartbeat before a rolled-up daily snapshot).
 */
export function newestWrite(sources) {
  const list = Array.isArray(sources) ? sources : [];
  let best = null;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const d = freshIsoDate(entry.date);
    if (d === null) continue;
    if (best === null || d > best.date) {
      best = { date: d, source: (typeof entry.source === 'string' && entry.source) || null };
    }
  }
  return best;
}

/**
 * laneFreshness({ accountId, lane, sources, now }) → the one per-artist,
 * per-lane freshness record: { accountId, lane, date, source, ageDays }.
 *
 * `now` is the reference date the age is measured against, supplied by the
 * caller from capture data. `ageDays` is null whenever `date` or `now` is
 * unavailable — "cannot measure" is not "0 days old".
 */
export function laneFreshness({
  accountId = null, lane = null, sources = [], now = null,
} = {}) {
  const winner = newestWrite(sources);
  return {
    accountId: (typeof accountId === 'string' && accountId) || null,
    lane: (typeof lane === 'string' && lane) || null,
    date: winner ? winner.date : null,
    source: winner ? winner.source : null,
    ageDays: winner ? freshAgeDays(winner.date, now) : null,
  };
}

/**
 * kindFreshness(rows, { now }) → { [kind]: { date, ageDays } }
 *
 * The per-kind "last arrived" half. `rows` — every dated observation of any
 * kind, as `[{ kind, date }]` (one per audience window × dimension, say). A
 * kind that is not a non-empty string, or a date that will not parse, is
 * skipped — never folded into another kind.
 */
export function kindFreshness(rows, { now = null } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const byKind = new Map();
  for (const r of list) {
    if (!r || typeof r.kind !== 'string' || !r.kind) continue;
    const d = freshIsoDate(r.date);
    if (d === null) continue;
    const prev = byKind.get(r.kind);
    if (prev === undefined || d > prev) byKind.set(r.kind, d);
  }
  const out = {};
  for (const kind of Array.from(byKind.keys()).sort()) {
    const date = byKind.get(kind);
    out[kind] = { date, ageDays: freshAgeDays(date, now) };
  }
  return out;
}

/**
 * audienceKindRows(platformVm) → [{ kind, date }]
 *
 * Reads ONE platform entry of the existing audience read model
 * (`v2.audience.load` → `platforms[]`: `{ capturedAt, dimensions[],
 * windows?[] }`) into the rows `kindFreshness` takes: every dimension present
 * in a captured window is one arrival of that kind on that window's date. The
 * latest window always counts; the opt-in `windows[]` series adds earlier ones,
 * so a kind missing from the latest window still gets its own last date.
 */
export function audienceKindRows(platformVm) {
  const out = [];
  if (!platformVm || typeof platformVm !== 'object') return out;
  const windows = [{ capturedAt: platformVm.capturedAt, dimensions: platformVm.dimensions }];
  if (Array.isArray(platformVm.windows)) for (const w of platformVm.windows) windows.push(w);
  for (const w of windows) {
    if (!w || typeof w !== 'object') continue;
    const dims = Array.isArray(w.dimensions) ? w.dimensions : [];
    for (const dim of dims) {
      const kind = dim && typeof dim.dimension === 'string' ? dim.dimension : null;
      if (kind) out.push({ kind, date: w.capturedAt });
    }
  }
  return out;
}

/**
 * audienceGeoKindRows(geoPlatformVm) → [{ kind, date }]
 *
 * Reads ONE platform entry of the geo half of the audience read model
 * (`geo.platforms[]`: `{ capturedAt, scopes[], windows?[] }`). Each scope
 * ('country', 'city', 'region') is a kind. The top-level `scopes` merge each
 * scope's OWN latest window under the platform's newest `capturedAt`, so they
 * carry no per-scope date; only the dated `windows[]` series is read here. A
 * scope older than every returned window stays absent, never borrowing the
 * platform's newer date.
 */
export function audienceGeoKindRows(platformVm) {
  const out = [];
  if (!platformVm || typeof platformVm !== 'object' || !Array.isArray(platformVm.windows)) return out;
  for (const w of platformVm.windows) {
    if (!w || typeof w !== 'object') continue;
    const scopes = Array.isArray(w.scopes) ? w.scopes : [];
    for (const s of scopes) {
      const kind = s && typeof s.scope === 'string' ? s.scope : null;
      const hasEntries = !!(s && Array.isArray(s.entries) && s.entries.length);
      if (kind && hasEntries) out.push({ kind, date: w.capturedAt });
    }
  }
  return out;
}

/**
 * audienceLoadKindRows(response, platformKey) → [{ kind, date }] | null
 *
 * Reads the REAL `v2.audience.load` response for one platform. The IPC
 * handler (electron/ipc-handlers.js, V2.AUDIENCE_LOAD) answers
 * `{ demographics: { available, platforms[] }, geo: { available, platforms[] } }`;
 * there is no top-level `platforms`. Demographic dimensions and geo scopes
 * are both kinds. null when neither half has an entry for this platform (or
 * the response is not that shape), so "not read" never reads as "no kinds".
 */
export function audienceLoadKindRows(response, platformKey) {
  if (!response || typeof response !== 'object') return null;
  const key = String(platformKey == null ? '' : platformKey);
  const pick = (half) => {
    if (!half || typeof half !== 'object' || !Array.isArray(half.platforms)) return null;
    return half.platforms.filter((p) => p && String(p.platformKey) === key)[0] || null;
  };
  const demo = pick(response.demographics);
  const geo = pick(response.geo);
  if (!demo && !geo) return null;
  return audienceKindRows(demo).concat(audienceGeoKindRows(geo));
}

/**
 * staleKinds(kinds, { cadenceDays }) → [{ kind, date, ageDays }]
 *
 * The kinds whose own last arrival is older than the lane's stated cadence —
 * the ones a platform-level "Current" would otherwise hide. A kind whose age
 * cannot be measured is never claimed stale; no cadence → nothing is claimed.
 */
export function staleKinds(kinds, { cadenceDays = null } = {}) {
  if (typeof cadenceDays !== 'number' || !Number.isFinite(cadenceDays)) return [];
  const out = [];
  for (const kind of Object.keys(kinds || {}).sort()) {
    const k = kinds[kind];
    if (!k || typeof k.ageDays !== 'number' || !Number.isFinite(k.ageDays)) continue;
    if (k.ageDays > cadenceDays) out.push({ kind, date: k.date, ageDays: k.ageDays });
  }
  return out;
}

/**
 * regradeAgainstCadence({ gapDays, cadence }) → 'ok' | 'warn' | 'error' | null
 *
 * Grades an age against a stated cadence (`{ days, dueSoonDays }`). Used when
 * the newest write is newer than the heartbeat a stored grade was computed
 * from, so the state word and the printed age cannot disagree. null when there
 * is nothing to grade with — never a guessed state.
 */
export function regradeAgainstCadence({ gapDays, cadence } = {}) {
  if (!cadence || typeof cadence.days !== 'number' || !Number.isFinite(cadence.days)) return null;
  if (typeof gapDays !== 'number' || !Number.isFinite(gapDays)) return null;
  const dueSoon = typeof cadence.dueSoonDays === 'number' && Number.isFinite(cadence.dueSoonDays)
    ? cadence.dueSoonDays
    : cadence.days;
  if (gapDays > cadence.days) return 'error';
  if (gapDays > dueSoon) return 'warn';
  return 'ok';
}
// (end mirror)

/**
 * newestCaptureDate({ freshnessDate, snapshotDate }) → { date, source } | null
 *
 * The Connections board's capture date: the newest write across the
 * connection_freshness heartbeat and the coverage lane's `lastSnapshotDate`
 * (which already folds daily_snapshots + stream_imports +
 * release_metric_points, i.e. API-collected and imported data the heartbeat
 * never hears about). A tie keeps the heartbeat (listed first). `source` names
 * which record answered: 'connection_freshness' | 'daily_snapshots'.
 */
export function newestCaptureDate({ freshnessDate, snapshotDate } = {}) {
  return newestWrite([
    { source: 'connection_freshness', date: freshnessDate },
    { source: 'daily_snapshots', date: snapshotDate },
  ]);
}

const KIND_WORDS = Object.freeze({
  age: 'age',
  gender: 'gender',
  country: 'country',
  city: 'city',
  region: 'region',
  audienceChange: 'audience change',
  segments: 'listener segments',
});

/** kindLabel(kind) → the plain word for an audience dimension id. */
export function kindLabel(kind) {
  const k = String(kind == null ? '' : kind);
  return Object.prototype.hasOwnProperty.call(KIND_WORDS, k) ? KIND_WORDS[k] : k;
}

function _day(iso, currentYear) {
  if (typeof currentYear === 'string' && /^\d{4}$/.test(currentYear)) {
    const out = fmtDay(iso, { basis: 'literal', currentYear, absent: null });
    if (out !== null) return out;
  }
  return dspRaw(iso);
}

function _joinWords(words) {
  if (words.length <= 1) return words.join('');
  return words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}

/**
 * formatStaleKindsNote(stale, { currentYear }) → one sentence, or null.
 *
 * `stale` is `staleKinds(...)` output. Kinds that last arrived on the same day
 * share one clause: "Age and gender last arrived Aug 4." Different days get
 * one clause each, newest first. null when nothing is stale (never an empty
 * sentence). `currentYear` ('YYYY', r2-freshness) is the year of the date the
 * ages were measured to — the board passes its own anchor's year — so the
 * year prints only when it differs; without it the dataset clock decides.
 */
export function formatStaleKindsNote(stale, { currentYear = null } = {}) {
  const list = Array.isArray(stale) ? stale.filter((s) => s && s.kind && freshIsoDate(s.date)) : [];
  if (!list.length) return null;
  const byDate = new Map();
  for (const s of list) {
    const d = freshIsoDate(s.date);
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(kindLabel(s.kind));
  }
  const clauses = Array.from(byDate.keys()).sort().reverse()
    .map((d) => _joinWords(byDate.get(d)) + ' last arrived ' + _day(d, currentYear));
  const sentence = clauses.join('; ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1) + '.';
}
