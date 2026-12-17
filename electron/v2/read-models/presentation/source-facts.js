'use strict';

// presentation/source-facts.js — the facts behind one number, for Plan B's
// source card (1.9 Plan E, task 7, B9 main-process half).
//
// Every builder returns the same object:
//   { source, capturedAt, capturedBy, dataThrough, dataThroughBasis, precision, basis }
//   source           'imported' | 'api' | 'scrape' | 'passive' | 'manual' | null
//   capturedAt       the instant the reading was taken, or null. Never the
//                    captured_at DAY of a streaming row, never a bare day.
//   capturedBy       { peerId, label } for the Mac that read it, or null; label
//                    is the device label this Mac knows for that peer, or null.
//   dataThrough      'YYYY-MM-DD' the data runs through, or null.
//   dataThroughBasis 'reported' | 'assumed' | 'read-day' | null.
//   precision        'rounded' | 'exact'.
//   basis            'lifetime' | 'window' | null (what the figure counts over).
//                    Plan F's builders say it in words instead: a window
//                    stat's own window ("last 28 days"), comments "comments
//                    this Mac holds".
// A fact that was not recorded is null, never a guess. These objects are read
// model output only: they never enter a hash, a stored row or a sync payload.
// Run gaps are not here (Plan D reads them through Plan C).

const { readingSource } = require('./reading-source');
const { dataThroughFacts } = require('./data-through');
const { isRoundedService } = require('./platform-registry');
const { stepFor } = require('./usual');

const NO_LABEL = () => null;

function _payloadOf(row) {
  if (!row) return {};
  if (row.payload && typeof row.payload === 'object') return row.payload;
  if (typeof row.payload_json !== 'string' || !row.payload_json) return {};
  try {
    const v = JSON.parse(row.payload_json);
    return v && typeof v === 'object' ? v : {};
  } catch (_) {
    return {};
  }
}

const _str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// An ISO instant (a day with a time), else null.
function _instant(v) {
  const s = _str(v);
  return s && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && Number.isFinite(Date.parse(s)) ? s : null;
}

function _day(v) {
  const s = v == null ? '' : String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

function _capturedBy(peerId, peerLabel) {
  const id = _str(peerId);
  if (!id) return null;
  let label = null;
  try { label = _str((peerLabel || NO_LABEL)(id)); } catch (_) { label = null; }
  return { peerId: id, label };
}

// 'lifetime' for a lifetime word, 'window' for a window word; a word this
// does not know is null (not recorded), never a guess.
const LIFETIME_WORD = /^(lifetime|ltd|all|all[ _-]?time)$/i;
const WINDOW_WORD = /^(window|ytd|l\d+|\d+\s*[_ -]?(d|days?|weeks?|months?)|last[ _-]?\d+[ _-]?(days?|weeks?|months?))$/i;
function _basisWord(v) {
  const s = _str(v);
  if (!s) return null;
  if (LIFETIME_WORD.test(s)) return 'lifetime';
  return WINDOW_WORD.test(s) ? 'window' : null;
}

// payload.streamsBasis first; otherwise a recorded window (window label or
// window bounds) makes it a window figure; otherwise not recorded.
function _basis(p) {
  const stated = _basisWord(p.streamsBasis);
  if (stated) return stated;
  const label = _basisWord(p.window_label);
  if (label) return label;
  if (_str(p.windowStart) || _str(p.windowEnd) || _str(p.fromDate) || _str(p.toDate)) return 'window';
  return null;
}

/**
 * sourceFactsForReading(row, { peerLabel }) — a release_metric_points row.
 * source is readingSource (the honest word); capturedAt / capturedBy are the
 * stored readAt / readBy (null on a row written before 1.9); dataThrough and
 * its basis come from dataThroughFacts.
 */
function sourceFactsForReading(row, { peerLabel = NO_LABEL } = {}) {
  const r = row && typeof row === 'object' ? row : {};
  const p = _payloadOf(r);
  const parsed = { ...r, payload: p };
  const dt = dataThroughFacts(parsed);
  return {
    source: readingSource(parsed),
    capturedAt: _instant(dt.readAt),
    capturedBy: _capturedBy(dt.readBy, peerLabel),
    dataThrough: dt.dataThrough,
    dataThroughBasis: dt.dataThroughBasis,
    precision: isRoundedService(r.platform_key) ? 'rounded' : 'exact',
    basis: _basis(p),
  };
}

// followers_source words that name how a snapshot was read. 'exact' is not
// here: both a page scrape and the Spotify Web API write it.
const SNAPSHOT_SOURCE_WORDS = Object.freeze({ graph: 'api', manual: 'manual', rounded: 'scrape', og_likes: 'scrape' });

function _importSources() {
  // Lazy: the history-import module pulls in write-model code this
  // presentation module has no other need for.
  return require('../../import/history/preview').IMPORT_SOURCES;
}

/**
 * sourceFactsForSnapshot(row, { peerLabel, corrected, approx }) — a
 * daily_snapshots row (payload_json, followers_source, snapshot_date,
 * scraped_at, platform_key; `imported` when the caller's SQL computed it).
 * dataThrough is snapshot_date, the day the page was read: its basis is the
 * stored payload.dataThroughBasis when there is one, else 'read-day' (no
 * service states a day for a snapshot). capturedAt is scraped_at when it is an
 * instant (an import has none). `corrected` (the figure is a value a person
 * typed) makes it manual and exact, and the scrape's read instant, reading Mac
 * and data-through basis do not describe a typed value: they are null.
 * `approx` (the figure is a rounded imported one) makes it rounded.
 */
function sourceFactsForSnapshot(row, { peerLabel = NO_LABEL, corrected = false, approx = false } = {}) {
  const r = row && typeof row === 'object' ? row : {};
  const p = _payloadOf(r);
  const imported = !!r.imported || _importSources().includes(_str(p.source));
  const followersSource = _str(r.followers_source) || _str(p.followers_source);
  let source;
  if (corrected) source = 'manual';
  else if (imported) source = 'imported';
  else source = readingSource({ source: _str(p.source), payload: {} })
    || (followersSource && SNAPSHOT_SOURCE_WORDS[followersSource]) || null;
  const dataThrough = _day(r.snapshot_date);
  const storedBasis = ['reported', 'assumed', 'read-day'].includes(p.dataThroughBasis) ? p.dataThroughBasis : null;
  const read = !imported && !corrected;
  const rounded = !corrected && (approx || followersSource === 'rounded' || isRoundedService(r.platform_key));
  return {
    source,
    capturedAt: read ? (_instant(p.readAt) || _instant(r.scraped_at)) : null,
    capturedBy: read ? _capturedBy(p.readBy, peerLabel) : null,
    dataThrough,
    dataThroughBasis: dataThrough && read ? (storedBasis || 'read-day') : null,
    precision: rounded ? 'rounded' : 'exact',
    basis: _basis(p),
  };
}

/**
 * sourceFactsForPostPoint(row, { peerLabel }) — a post_metric_points row.
 * captured_at is an instant: it is capturedAt, and its day is dataThrough
 * (a live counter read that day).
 */
function sourceFactsForPostPoint(row, { peerLabel = NO_LABEL } = {}) {
  const r = row && typeof row === 'object' ? row : {};
  const p = _payloadOf(r);
  const at = _instant(r.captured_at);
  const day = _day(r.captured_at);
  return {
    source: readingSource({ source: _str(r.source) || _str(p.source), payload: {} }),
    capturedAt: at,
    capturedBy: _capturedBy(p.readBy, peerLabel),
    dataThrough: day,
    dataThroughBasis: day ? 'read-day' : null,
    precision: 'exact',
    basis: null,
  };
}

// Legacy source words an audience window may carry, read as the lane they
// name. 'extension' is written only by the capture-window import
// (electron/sync-import/index.js, "Provenance is 'extension'"), which is the
// passive lane; it is the column's legacy default (migration 007 / 009). Only
// the audience-window builder reads this map: readingSource's own words and
// what audience-read-model hands the renderer in `source` are unchanged.
const AUDIENCE_LEGACY_SOURCE_WORDS = Object.freeze({ extension: 'passive' });

/**
 * sourceFactsForAudienceWindow(row, { peerLabel }) — the audience_demographics
 * rows of one capture window ({ platform_key, captured_at, period, source }).
 * The service states no data-through day for a demographics window, so it is
 * null; capturedAt is captured_at only when it is an instant. basis is the
 * stored period (a window unless it names lifetime). A stored 'extension' is
 * read as 'passive' (AUDIENCE_LEGACY_SOURCE_WORDS); any other unknown word is
 * null.
 */
function sourceFactsForAudienceWindow(row, { peerLabel = NO_LABEL } = {}) {
  const r = row && typeof row === 'object' ? row : {};
  const p = _payloadOf(r);
  // A row read straight from a table that names its lane source_origin
  // (1.9 Plan F) carries no `source`: read that column instead.
  const stored = _str(r.source) || (r.source == null ? _str(r.source_origin) : null);
  const word = (stored && Object.prototype.hasOwnProperty.call(AUDIENCE_LEGACY_SOURCE_WORDS, stored))
    ? AUDIENCE_LEGACY_SOURCE_WORDS[stored] : stored;
  return {
    source: readingSource({ source: word, payload: p }),
    capturedAt: _instant(p.readAt) || _instant(r.captured_at),
    capturedBy: _capturedBy(p.readBy, peerLabel),
    dataThrough: null,
    dataThroughBasis: null,
    precision: isRoundedService(r.platform_key) ? 'rounded' : 'exact',
    basis: _basisWord(r.period),
  };
}

// The window a platform states, in a person's words ("last 28 days"), from
// the period label each platform spells its own way (Spotify 'last_28_days',
// Apple and Pandora 'l28', Pandora 'ytd' / 'lifetime'). A label this does not
// know is null (not recorded), never a guess.
const WINDOW_PHRASES = Object.freeze({
  lifetime: 'all time', ltd: 'all time', all: 'all time', all_time: 'all time',
  ytd: 'this year so far', last_12_months: 'last 12 months', last_365_days: 'last 12 months', l365: 'last 12 months',
  l12m: 'last 12 months',
});
function _windowPhrase(v) {
  const s = _str(v);
  if (!s) return null;
  const k = s.toLowerCase().replace(/[\s-]+/g, '_');
  if (Object.hasOwn(WINDOW_PHRASES, k)) return WINDOW_PHRASES[k];
  const m = /^(?:last_)?l?(\d{1,4})(?:_?(d|days?|weeks?|months?))?$/.exec(k);
  if (!m || !(Number(m[1]) > 0)) return null;
  const n = Number(m[1]);
  const unit = !m[2] || m[2] === 'd' || m[2].startsWith('day') ? 'day' : m[2].startsWith('week') ? 'week' : 'month';
  return `last ${n} ${unit}${n === 1 ? '' : 's'}`;
}

function _laneWord(stored) {
  const s = _str(stored);
  if (!s) return null;
  return Object.prototype.hasOwnProperty.call(AUDIENCE_LEGACY_SOURCE_WORDS, s) ? AUDIENCE_LEGACY_SOURCE_WORDS[s] : s;
}

/**
 * sourceFactsForWindowStat(row, { peerLabel }) — an account_window_stats row
 * (platform_key, captured_at day, period, from_date, to_date, source_origin).
 * The platform states the window's end day: dataThrough is to_date, basis
 * 'reported'. capturedAt is an instant only (captured_at is a bare day, so it
 * is null unless the payload holds readAt). basis is the platform's window in
 * words ("last 28 days"), not the lifetime/window word of the other builders.
 */
function sourceFactsForWindowStat(row, { peerLabel = NO_LABEL } = {}) {
  const r = row && typeof row === 'object' ? row : {};
  const p = _payloadOf(r);
  const dataThrough = _day(r.to_date);
  return {
    source: readingSource({ source: _laneWord(r.source_origin), payload: p }),
    capturedAt: _instant(p.readAt) || _instant(r.captured_at),
    capturedBy: _capturedBy(p.readBy, peerLabel),
    dataThrough,
    dataThroughBasis: dataThrough ? 'reported' : null,
    precision: 'exact',
    basis: _windowPhrase(r.period),
  };
}

/**
 * sourceFactsForComments({ newestCapturedAt }) — the comments this Mac holds
 * for one figure. Comments are read from the page (scrape) and stay on this
 * Mac, so no other Mac read them: capturedBy is null. dataThrough is the day
 * of the newest capture (read-day); with no newest capture every dated fact
 * is null, never today.
 */
function sourceFactsForComments({ newestCapturedAt = null } = {}) {
  const at = _instant(newestCapturedAt);
  const day = at ? _day(at) : null;
  return {
    source: 'scrape',
    capturedAt: at,
    capturedBy: null,
    dataThrough: day,
    dataThroughBasis: day ? 'read-day' : null,
    precision: 'exact',
    basis: 'comments this Mac holds',
  };
}

/**
 * sourceFactsForSeriesPoint(point, { platformKey, rounding }) — one point of
 * a series as weekly-brief seriesPoints builds it ({ date | day, at, value,
 * source, step?, corrected? }; `capturedAt` and `imported` are read too). An
 * imported point (source 'imported') has no read instant and no read-day
 * basis. The read instant is `at` (or `capturedAt`) when it is an instant; a
 * stream reading's bare day is not one. `source` is a lane word, else a
 * followers_source word (SNAPSHOT_SOURCE_WORDS: 'graph' is api, 'rounded' a
 * scrape; 'exact' says nothing). A corrected point is a value a person typed:
 * manual, exact, no read instant. 'rounded' when the point has a `step`, its
 * followers_source is 'rounded', the service rounds (isRoundedService), or the
 * series' `rounding` (e.g. 'sig3', 'k_display') gives this value a step.
 */
function sourceFactsForSeriesPoint(point, { platformKey = null, rounding = null } = {}) {
  const pt = point && typeof point === 'object' ? point : {};
  const corrected = pt.corrected === true;
  const imported = !corrected && (pt.imported === true || _str(pt.source) === 'imported');
  const day = _day(pt.day != null ? pt.day : pt.date);
  const stored = ['reported', 'assumed', 'read-day'].includes(pt.dataThroughBasis) ? pt.dataThroughBasis : null;
  const step = pt.step != null && Number.isFinite(Number(pt.step)) && Number(pt.step) > 0;
  const word = _str(pt.source);
  let source;
  if (corrected) source = 'manual';
  else if (imported) source = 'imported';
  else source = readingSource({ source: _laneWord(word), payload: {} }) || (word && SNAPSHOT_SOURCE_WORDS[word]) || null;
  const read = !imported && !corrected;
  const rounded = !corrected && (step || word === 'rounded' || isRoundedService(platformKey || pt.platformKey)
    || (rounding != null && stepFor(pt.value, rounding) > 0));
  // A time stored with a space and no zone ('YYYY-MM-DD HH:MM[:SS]', SQLite's
  // CURRENT_TIMESTAMP style) is a UTC instant. Read here only; _instant is shared.
  const rawAt = _str(pt.capturedAt != null ? pt.capturedAt : pt.at);
  const spaced = rawAt && /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(rawAt);
  const spacedMs = spaced ? Date.parse(`${spaced[1]}T${spaced[2]}Z`) : NaN;
  const at = Number.isFinite(spacedMs) ? new Date(spacedMs).toISOString() : _instant(rawAt);
  return {
    source,
    capturedAt: read ? at : null,
    capturedBy: null,
    dataThrough: day,
    dataThroughBasis: day && !corrected ? (stored || (imported ? null : 'read-day')) : null,
    precision: rounded ? 'rounded' : 'exact',
    basis: _basisWord(pt.basis),
  };
}

/**
 * peerLabels(db) → (peerId) => label | null
 * The device label this Mac holds for a peer (sync_peers), or for itself
 * (sync_local_identity). Read once per call of peerLabels; a missing table or
 * an empty label is null.
 */
function peerLabels(db) {
  let map = null;
  return (peerId) => {
    if (!map) {
      map = new Map();
      if (db) {
        try {
          for (const r of db.prepare('SELECT peer_id, device_label FROM sync_peers').all()) {
            if (_str(r.device_label)) map.set(String(r.peer_id), _str(r.device_label));
          }
        } catch (_) { /* no sync tables: no labels */ }
        try {
          const self = db.prepare("SELECT peer_id, device_label FROM sync_local_identity WHERE id = 'self'").get();
          if (self && _str(self.device_label) && !map.has(String(self.peer_id))) map.set(String(self.peer_id), _str(self.device_label));
        } catch (_) { /* not paired */ }
      }
    }
    return map.get(String(peerId)) || null;
  };
}

// Compare two optional strings of one format; a missing one is the lowest.
function _cmpOptional(a, b) {
  const x = _str(a);
  const y = _str(b);
  if (x === y) return 0;
  if (x == null) return -1;
  if (y == null) return 1;
  return x > y ? 1 : -1;
}

// The newest of several facts: the latest dataThrough first, then the latest
// capturedAt (a missing one is the lowest of each, so a dated reading beats an
// undated one); on a full tie the first is kept. null for an empty list.
function newestFacts(list) {
  let best = null;
  for (const f of (Array.isArray(list) ? list : [])) {
    if (!f) continue;
    if (!best) { best = f; continue; }
    const c = _cmpOptional(f.dataThrough, best.dataThrough) || _cmpOptional(f.capturedAt, best.capturedAt);
    if (c > 0) best = f;
  }
  return best;
}

module.exports = {
  sourceFactsForReading,
  sourceFactsForSnapshot,
  sourceFactsForPostPoint,
  sourceFactsForAudienceWindow,
  sourceFactsForWindowStat,
  sourceFactsForComments,
  sourceFactsForSeriesPoint,
  peerLabels,
  newestFacts,
};
