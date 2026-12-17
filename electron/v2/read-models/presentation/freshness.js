'use strict';

// electron/v2/read-models/presentation/freshness.js — THE ONE FRESHNESS
// DEFINITION (2026-09-25 optimize-16, wave 0 truth layer, unit w0-2-freshness).
//
// AUDIT-PLAN.md §2.A: "Freshness: per artist and per lane. It takes the
// newest write from any source (scrape, passive, API or import). It adds a
// per-kind 'last arrived' date for hand captures."
//
// ONE DEFINITION, TWO RUNTIMES. Everything between the mirror markers below is
// mirrored byte-for-byte into renderer/social/adapters/_shared/freshness.js
// (the renderer cannot `require` a main-process module).
// tests/opt-w0-2-freshness-parity.test.js fails when one side changes alone —
// edit BOTH or neither. The renderer's Connections board and the Today
// Collectors widget (both built by connections-adapter.js) answer through the
// mirror, so every freshness date and grade the app prints comes from these
// functions.
//
// WHY (today-collectors-ignore-api-lane, connections-false-overdue-freshness-
// wins). `connection_freshness` for YouTube Music / SoundCloud / Twitch on the
// clone DB sits at 2026-08-18 (Elias Thorne) and 2026-08-19 (Delia Marsh) — the
// desktop scrape heartbeat — while `daily_snapshots`, written by the API
// collection runs, holds rows through 2026-09-21 / 2026-09-24. A surface that
// reads only the heartbeat called that "36-38 days overdue" for data that had
// landed days earlier. The newest write from ANY source is the freshness date.
//
// And the per-kind half: on the clone DB, Apple Music for Artists reads
// current at the platform level (passive capture 2026-09-21, audience_geo
// 2026-09-19), but its age/gender demographics last arrived 2026-08-04 for
// Elias Thorne and 2026-07-18 for Delia Marsh. `kindFreshness` / `staleKinds`
// name that instead of letting "Current" hide it.
//
// Honesty laws:
//   - absent is never coerced to 0 or to an epoch date — a source with no date
//     is skipped, never "infinitely old".
//   - dates come from capture data, never the wall clock — every age takes its
//     reference date (`now`) as an explicit, capture-derived parameter; this
//     file contains no `Date.now()` and no zero-argument `new Date()`.
//   - never fabricate — `null` whenever nothing carries a real date.

// ── mirror of electron/v2/read-models/presentation/freshness.js ─────────────
// (begin mirror — keep identical)
const FRESHNESS_DAY_MS = 86400000;

/**
 * freshIsoDate(value) → 'YYYY-MM-DD' | null
 *
 * A bare calendar date or a full ISO instant, truncated to the UTC day.
 * Anything else is null, never a coerced guess (rejects 2026-02-31 too).
 */
function freshIsoDate(value) {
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
function freshAgeDays(dateIso, nowIso) {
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
function newestWrite(sources) {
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
function laneFreshness({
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
function kindFreshness(rows, { now = null } = {}) {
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
function audienceKindRows(platformVm) {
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
function audienceGeoKindRows(platformVm) {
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
function audienceLoadKindRows(response, platformKey) {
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
function staleKinds(kinds, { cadenceDays = null } = {}) {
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
function regradeAgainstCadence({ gapDays, cadence } = {}) {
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

module.exports = {
  toIsoDate: freshIsoDate,
  freshIsoDate,
  freshAgeDays,
  newestWrite,
  laneFreshness,
  kindFreshness,
  audienceKindRows,
  audienceGeoKindRows,
  audienceLoadKindRows,
  staleKinds,
  regradeAgainstCadence,
};
