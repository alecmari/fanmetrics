'use strict';

// electron/v2/sync/shrink-policy.js — release 18 sync safety net: is a new copy
// of a partition suspiciously smaller than the last one? Pure; no I/O.
//
//   evaluateShrink({ before, after, kind, policy })
//     before, after  row counts per table: { [table]: number } (missing = 0).
//                    For kind 'org' they may also carry
//                    { artists: { [accountId]: rowCount } } — the rows each
//                    artist had in the two copies.
//     kind           'artist' (default) | 'org'
//     policy         overrides merged over DEFAULT_POLICY
//   → { verdict:'ok'|'shrink', mode:'warn'|'enforce', block:boolean,
//       lost, pct, tables:[{ table, before, after, lost, pct, trips:[rule] }],
//       trips:[rule], artistsLost? }
//     lost/pct cover the guarded tables together (pct is a percentage, one
//     decimal). `block` is true only for a shrink under mode 'enforce'; under
//     the default 'warn' the caller records it and carries on.
//
// Trip rules (any one trips the verdict):
//   total     all guarded tables together drop ≥ totalPct AND ≥ totalRows rows
//   series    one time-series table drops ≥ seriesPct AND ≥ seriesRows rows
//   table     one guarded table drops ≥ tablePct AND ≥ tableRows rows
//   emptied   the whole partition goes to 0 rows from ≥ emptiedFrom rows
//   artists   (org) more than half of the artists that had rows have none now

const MODES = Object.freeze(['warn', 'enforce']);
const DEFAULT_MODE = 'warn';

// Evidence tables: the history a person cannot collect again. Names checked
// against electron/v2/sync/edition-tables.js TRAVEL_ARTIST.
const GUARDED_TABLES = Object.freeze([
  'posts',
  'post_metric_points',
  'daily_snapshots',
  'releases',
  'release_metric_points',
  'release_window_stats',
  'stream_imports',
  'audience_age_gender',
  'audience_demographics',
  'audience_geo',
  'audience_sources',
  'pitch_submissions',
  'playlist_follower_snapshots',
]);
// Prefix families also count as guarded (a table added later is covered).
const GUARDED_PATTERNS = Object.freeze([/^audience_[a-z0-9_]+$/, /^release_[a-z0-9_]+_stats$/]);

// Time series: one row per day / per reading, so a drop means lost history.
const TIME_SERIES_TABLES = Object.freeze([
  'post_metric_points',
  'daily_snapshots',
  'release_metric_points',
  'playlist_follower_snapshots',
]);

const DEFAULT_POLICY = Object.freeze({
  mode: DEFAULT_MODE,
  guarded: GUARDED_TABLES,
  guardedPatterns: GUARDED_PATTERNS,
  timeSeries: TIME_SERIES_TABLES,
  totalPct: 10, totalRows: 50,
  seriesPct: 5, seriesRows: 20,
  tablePct: 25, tableRows: 20,
  emptiedFrom: 10,
  artistsShare: 0.5,
});

function _n(v) {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
}
function _pct(lost, before) { return before > 0 ? Math.round((lost / before) * 1000) / 10 : 0; }
function _counts(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'artists') continue;
    out[k] = _n(v);
  }
  return out;
}

/** The effective policy: defaults with the caller's overrides; an unknown mode falls back to 'warn'. */
function resolvePolicy(policy) {
  const p = { ...DEFAULT_POLICY, ...(policy && typeof policy === 'object' ? policy : {}) };
  if (!MODES.includes(p.mode)) p.mode = DEFAULT_MODE;
  return p;
}

function isGuarded(table, policy) {
  const p = policy || DEFAULT_POLICY;
  return (p.guarded || []).includes(table) || (p.guardedPatterns || []).some((re) => re.test(table));
}

function evaluateShrink({ before, after, kind = 'artist', policy } = {}) {
  const p = resolvePolicy(policy);
  const b = _counts(before);
  const a = _counts(after);
  const names = [...new Set([...Object.keys(b), ...Object.keys(a)])].sort();
  const trips = new Set();
  const tables = [];
  let guardedBefore = 0;
  let guardedAfter = 0;
  let allBefore = 0;
  let allAfter = 0;

  for (const t of names) {
    const tb = b[t] || 0;
    const ta = a[t] || 0;
    allBefore += tb;
    allAfter += ta;
    if (!isGuarded(t, p)) continue;
    guardedBefore += tb;
    guardedAfter += ta;
    const lost = Math.max(0, tb - ta);
    const pct = _pct(lost, tb);
    const tTrips = [];
    if (lost > 0) {
      if ((p.timeSeries || []).includes(t) && pct >= p.seriesPct && lost >= p.seriesRows) tTrips.push('series');
      if (pct >= p.tablePct && lost >= p.tableRows) tTrips.push('table');
    }
    for (const r of tTrips) trips.add(r);
    tables.push({ table: t, before: tb, after: ta, lost, pct, trips: tTrips });
  }

  const lost = Math.max(0, guardedBefore - guardedAfter);
  const pct = _pct(lost, guardedBefore);
  if (lost > 0 && pct >= p.totalPct && lost >= p.totalRows) trips.add('total');
  if (allAfter === 0 && allBefore >= p.emptiedFrom) trips.add('emptied');

  const out = { verdict: 'ok', mode: p.mode, block: false, lost, pct, tables, trips: [] };

  if (kind === 'org') {
    const ba = before && before.artists && typeof before.artists === 'object' ? before.artists : {};
    const aa = after && after.artists && typeof after.artists === 'object' ? after.artists : {};
    const had = Object.keys(ba).filter((id) => _n(ba[id]) > 0);
    const gone = had.filter((id) => _n(aa[id]) === 0);
    out.artistsLost = { had: had.length, gone: gone.length };
    if (had.length > 0 && gone.length > had.length * p.artistsShare) trips.add('artists');
  }

  out.trips = [...trips].sort();
  if (out.trips.length) {
    out.verdict = 'shrink';
    out.block = p.mode === 'enforce';
  }
  return out;
}

module.exports = {
  evaluateShrink,
  resolvePolicy,
  isGuarded,
  MODES,
  DEFAULT_MODE,
  DEFAULT_POLICY,
  GUARDED_TABLES,
  TIME_SERIES_TABLES,
};
