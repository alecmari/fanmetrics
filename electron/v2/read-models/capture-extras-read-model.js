'use strict';

// capture-extras-read-model.js — optimize-16 U22 (owner decision 2026-09-24).
//
// Read side for migration 057 (+ the Shazam column release_metric_points has
// always carried). Surfaces data the owner's manual passive captures already
// receive:
//   loadReleaseDiscovery(accountId, releaseId, { memberIds })
//       → the release page's "Discovery" block: Shazam series, radio/playlist
//         placements, Apple milestone cards, per-song windowed stats, per-song
//         lifetime totals, matching album figures.
//   loadPlatformMilestones(accountId, { limit })
//       → Apple milestone cards for the artist, newest first (Today hook).
//   loadArtistPlacements(accountId)
//       → radio stations / playlists that carried the artist or a song
//         (Music › Playlists "Editorial & algorithmic" group).
//
// House conventions: synchronous, parameterized SQL only; `tryDb()` swallows a
// missing DB; every early exit returns a FRESH copy of a frozen EMPTY; absent
// stays null (never 0); never a sum across platforms; streaming is
// ARTIST-level (no persona scoping). Windows are returned as the raw period
// token the row was captured under — the renderer adapter words them.

const { tryDb } = require('../db/helpers/db-safe');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');

const EMPTY_DISCOVERY = Object.freeze({
  available: false,
  shazam: null,                    // { latest:{value,date,sourceLabel}, series:[{date,value}] } | null
  placements: Object.freeze([]),   // [{ key, kind, name, place, platformKey, metric, value, period, windowStart, windowEnd, firstSeen, lastSeen, songTitle, releaseId }]
  milestones: Object.freeze([]),   // [{ id, date, dateText, label, text, place, platformKey, songTitle, firstSeen }]
  songStats: Object.freeze([]),    // [{ releaseId, songTitle, platformKey, period, fromDate, toDate, metric, value, previous, changePct, capturedAt, series }]
  lifetime: Object.freeze([]),     // [{ releaseId, songTitle, platformKey, value, capturedAt, sourceLabel }]
  albums: Object.freeze([]),       // [{ albumId, name, platformKey, period, metric, value, capturedAt }]
});

const EMPTY_MILESTONES = Object.freeze({ available: false, milestones: Object.freeze([]) });
const EMPTY_PLACEMENTS = Object.freeze({ available: false, placements: Object.freeze([]) });

function _fresh(empty) {
  const out = {};
  for (const k of Object.keys(empty)) out[k] = Array.isArray(empty[k]) ? [] : empty[k];
  return out;
}

function _parse(json, fallback) {
  try { const v = JSON.parse(json); return v == null ? fallback : v; } catch (_) { return fallback; }
}
function _num(v) { return v == null ? null : (Number.isFinite(Number(v)) ? Number(v) : null); }

// Strip Apple's collection suffix so the album "Paper Lanterns - Single" meets
// the song release "Paper Lanterns". Only " - Single" / " - EP" — an album
// title with any other suffix must match its release exactly.
function _albumKey(name) {
  return normalizeReleaseTitle(String(name || '').replace(/\s+-\s+(single|ep)\s*$/i, ''));
}

function _accountOk(db, accountId) {
  if (!accountId) return false;
  return !!db.prepare('SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL').get(accountId);
}

// The releases this block describes: the release itself plus (for a manual
// album/EP group) its member songs. Each carries its Apple adamIds (from the
// sync-import join) and its Spotify track id.
function _subjects(db, accountId, ids) {
  const uniq = [...new Set(ids.filter(Boolean).map(String))];
  if (!uniq.length) return [];
  const ph = uniq.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, title, payload_json FROM releases WHERE account_id = ? AND id IN (${ph})
  `).all(accountId, ...uniq);
  return rows.map((r) => {
    const p = _parse(r.payload_json, {});
    const adamIds = Array.isArray(p.adamIds) ? p.adamIds.map(String) : (p.adamId != null ? [String(p.adamId)] : []);
    return { id: r.id, title: r.title, key: normalizeReleaseTitle(r.title), adamIds };
  });
}

// Collapse per-capture placement rows to one item per (subject, kind, id, window):
// the latest capture's value, and the first/last capture that showed it. There
// is no add date in these responses — firstSeen is when the APP first saw it.
function _foldPlacements(rows, titleForSubject) {
  const byKey = new Map();
  for (const r of rows) {
    const key = [r.platform_key, r.subject_key, r.kind, r.external_id || r.name, r.period].join('|');
    let it = byKey.get(key);
    if (!it) {
      it = {
        key,
        kind: r.kind,
        name: r.name,
        platformKey: r.platform_key,
        subjectKey: r.subject_key,
        songTitle: titleForSubject(r.subject_key),
        metric: r.metric || null,
        value: _num(r.value_num),
        place: [r.city, r.region].filter(Boolean).join(', ') || null,
        countryCode: r.country_code || null,
        period: r.period,
        windowStart: r.window_start || null,
        windowEnd: r.window_end || null,
        firstSeen: r.captured_at,
        lastSeen: r.captured_at,
      };
      byKey.set(key, it);
      continue;
    }
    if (r.captured_at < it.firstSeen) it.firstSeen = r.captured_at;
    if (r.captured_at > it.lastSeen) {
      it.lastSeen = r.captured_at;
      it.value = _num(r.value_num);
      it.windowStart = r.window_start || null;
      it.windowEnd = r.window_end || null;
    }
  }
  // Newest first: the most recently seen, then the first-seen date, then the
  // larger figure, then the name (stable).
  return [...byKey.values()].sort((a, b) => (b.lastSeen.localeCompare(a.lastSeen))
    || (b.firstSeen.localeCompare(a.firstSeen))
    || ((b.value == null ? -1 : b.value) - (a.value == null ? -1 : a.value))
    || a.name.localeCompare(b.name));
}

function _milestoneVM(r, songTitle) {
  return {
    id: `${r.platform_key}:${r.insight_id}`,
    date: r.milestone_date || null,
    dateText: r.date_text || null,
    label: r.label,
    text: r.text_plain || null,
    place: r.place_name || null,
    platformKey: r.platform_key,
    dataSet: r.data_set || null,
    songTitle: songTitle || r.song_name || null,
    firstSeen: r.first_captured_at,
  };
}

function _byDateDesc(a, b) {
  // Dated cards first, newest first; an undated card (unparseable date line)
  // sorts after every dated one, by when the app first saw it.
  if (a.date && b.date) return b.date.localeCompare(a.date) || a.label.localeCompare(b.label);
  if (a.date) return -1;
  if (b.date) return 1;
  return String(b.firstSeen).localeCompare(String(a.firstSeen));
}

/**
 * loadReleaseDiscovery(accountId, releaseId, { memberIds }) → DiscoveryVM.
 */
function loadReleaseDiscovery(accountId, releaseId, { memberIds = [] } = {}) {
  const db = tryDb();
  if (!db || !releaseId || !_accountOk(db, accountId)) return _fresh(EMPTY_DISCOVERY);
  let subjects;
  try { subjects = _subjects(db, accountId, [releaseId, ...(Array.isArray(memberIds) ? memberIds : [])]); } catch (_) { return _fresh(EMPTY_DISCOVERY); }
  if (!subjects.length) return _fresh(EMPTY_DISCOVERY);

  const out = _fresh(EMPTY_DISCOVERY);
  const ids = subjects.map((s) => s.id);
  const idPh = ids.map(() => '?').join(',');
  const titleById = new Map(subjects.map((s) => [s.id, s.title]));
  const adamToTitle = new Map();
  for (const s of subjects) for (const a of s.adamIds) adamToTitle.set(a, s.title);
  const keyToTitle = new Map(subjects.filter((s) => s.key).map((s) => [s.key, s.title]));
  const adamSubjects = [...adamToTitle.keys()].map((a) => `song:${a}`);
  const titleForSubject = (sk) => {
    const m = /^song:(.+)$/.exec(String(sk || ''));
    return m ? (adamToTitle.get(m[1]) || null) : null;
  };

  try {
    // ── Shazam: the release's own cumulative series (CSV import column on
    // release_metric_points) plus any per-song capture rows. Never summed
    // across the two sources — the latest reading of each is kept apart and the
    // figure shown is the most recent one, labelled with where it came from.
    const csvRows = db.prepare(`
      SELECT captured_at, shazams, source FROM release_metric_points
       WHERE release_id = ? AND shazams IS NOT NULL
       ORDER BY captured_at ASC
    `).all(releaseId);
    const capRows = adamSubjects.length ? db.prepare(`
      SELECT captured_at, value_num, period FROM shazam_counts
       WHERE account_id = ? AND subject_key IN (${adamSubjects.map(() => '?').join(',')})
       ORDER BY captured_at ASC
    `).all(accountId, ...adamSubjects) : [];
    if (csvRows.length || capRows.length) {
      const series = csvRows.map((r) => ({ date: String(r.captured_at).slice(0, 10), value: _num(r.shazams) }))
        .filter((p) => p.value != null);
      const lastCsv = series.length ? series[series.length - 1] : null;
      const lastCsvSrc = csvRows.length ? csvRows[csvRows.length - 1].source : null;
      const lastCap = capRows.length ? capRows[capRows.length - 1] : null;
      let latest = null;
      if (lastCsv && (!lastCap || lastCsv.date >= String(lastCap.captured_at))) {
        latest = { value: lastCsv.value, date: lastCsv.date, sourceKind: lastCsvSrc === 'imported' ? 'import' : (lastCsvSrc || 'import'), period: null };
      } else if (lastCap) {
        latest = { value: _num(lastCap.value_num), date: String(lastCap.captured_at), sourceKind: 'capture', period: lastCap.period };
      }
      out.shazam = { latest, series, platformKey: 'applemusic' };
    }

    // ── Radio / playlist placements for these songs.
    if (adamSubjects.length) {
      const rows = db.prepare(`
        SELECT platform_key, subject_key, kind, external_id, name, metric, value_num, city, region,
               country_code, period, window_start, window_end, captured_at
          FROM platform_placements
         WHERE account_id = ? AND subject_key IN (${adamSubjects.map(() => '?').join(',')})
      `).all(accountId, ...adamSubjects);
      out.placements = _foldPlacements(rows, titleForSubject);
    }

    // ── Apple milestone cards about these songs (by the card's own song id,
    // else its song name against the release titles).
    const ms = db.prepare(`
      SELECT * FROM platform_milestones WHERE account_id = ? AND data_set = 'SONG'
    `).all(accountId);
    const msOut = [];
    for (const r of ms) {
      const t = (r.song_adam_id && adamToTitle.get(String(r.song_adam_id)))
        || keyToTitle.get(normalizeReleaseTitle(r.song_name || '')) || null;
      if (!t) continue;
      msOut.push(_milestoneVM(r, t));
    }
    out.milestones = msOut.sort(_byDateDesc);

    // ── Per-song windowed stats: the latest capture per (song, platform,
    // window, metric). Lifetime totals are their own list.
    const ws = db.prepare(`
      SELECT release_id, platform_key, captured_at, period, from_date, to_date, metric,
             value_num, previous_num, change_pct, series_json
        FROM release_window_stats
       WHERE account_id = ? AND release_id IN (${idPh})
       ORDER BY captured_at DESC
    `).all(accountId, ...ids);
    const seen = new Set();
    for (const r of ws) {
      const k = [r.release_id, r.platform_key, r.period, r.metric].join('|');
      if (seen.has(k)) continue;
      seen.add(k);
      if (r.period === 'lifetime') {
        if (r.metric !== 'streams') continue;
        out.lifetime.push({
          releaseId: r.release_id, songTitle: titleById.get(r.release_id) || null,
          platformKey: r.platform_key, value: _num(r.value_num), capturedAt: r.captured_at,
          sourceLabel: 'song page',
        });
        continue;
      }
      out.songStats.push({
        releaseId: r.release_id, songTitle: titleById.get(r.release_id) || null,
        platformKey: r.platform_key, period: r.period, fromDate: r.from_date || null, toDate: r.to_date || null,
        metric: r.metric, value: _num(r.value_num), previous: _num(r.previous_num),
        changePct: _num(r.change_pct), capturedAt: r.captured_at,
        series: _parse(r.series_json, []),
      });
    }

    // ── Album-grid figures whose album is this release (suffix-stripped title).
    const albumRows = db.prepare(`
      SELECT album_id, name, platform_key, period, metric, value_num, captured_at
        FROM catalog_album_stats WHERE account_id = ?
       ORDER BY captured_at DESC
    `).all(accountId);
    const relKey = normalizeReleaseTitle(titleById.get(String(releaseId)) || '');
    const seenAlbum = new Set();
    for (const a of albumRows) {
      if (!relKey || _albumKey(a.name) !== relKey) continue;
      const k = [a.album_id, a.period, a.metric].join('|');
      if (seenAlbum.has(k)) continue;
      seenAlbum.add(k);
      out.albums.push({ albumId: a.album_id, name: a.name, platformKey: a.platform_key, period: a.period,
        metric: a.metric, value: _num(a.value_num), capturedAt: a.captured_at });
    }
  } catch (_) {
    // A store predating migration 057 (or a torn read) degrades to honest empty.
    return _fresh(EMPTY_DISCOVERY);
  }

  out.available = !!(out.shazam || out.placements.length || out.milestones.length
    || out.songStats.length || out.lifetime.length || out.albums.length);
  return out;
}

/**
 * loadPlatformMilestones(accountId, { limit }) → { available, milestones } —
 * every milestone card (artist AND song), newest first.
 */
function loadPlatformMilestones(accountId, { limit = 50 } = {}) {
  const db = tryDb();
  if (!db || !_accountOk(db, accountId)) return _fresh(EMPTY_MILESTONES);
  const cap = Math.max(1, Math.min(500, Number(limit) || 50));
  let rows;
  try {
    rows = db.prepare('SELECT * FROM platform_milestones WHERE account_id = ?').all(accountId);
  } catch (_) { return _fresh(EMPTY_MILESTONES); }
  const milestones = rows.map((r) => _milestoneVM(r, null)).sort(_byDateDesc).slice(0, cap);
  return { available: milestones.length > 0, milestones };
}

/**
 * loadArtistPlacements(accountId) → { available, placements } — every radio
 * station / playlist placement the captures read, artist-wide and per song,
 * newest first. Song-scoped rows carry the song title they resolve to.
 */
function loadArtistPlacements(accountId) {
  const db = tryDb();
  if (!db || !_accountOk(db, accountId)) return _fresh(EMPTY_PLACEMENTS);
  let rows;
  let releases;
  try {
    rows = db.prepare(`
      SELECT platform_key, subject_key, kind, external_id, name, metric, value_num, city, region,
             country_code, period, window_start, window_end, captured_at
        FROM platform_placements WHERE account_id = ?
    `).all(accountId);
    if (!rows.length) return _fresh(EMPTY_PLACEMENTS);
    releases = db.prepare(`
      SELECT id, title, json_extract(payload_json, '$.adamIds') AS adam_ids
        FROM releases WHERE account_id = ? AND json_extract(payload_json, '$.adamIds') IS NOT NULL
    `).all(accountId);
  } catch (_) { return _fresh(EMPTY_PLACEMENTS); }
  const adam = new Map();
  for (const r of releases) {
    for (const a of _parse(r.adam_ids, [])) adam.set(String(a), { id: r.id, title: r.title });
  }
  const placements = _foldPlacements(rows, (sk) => {
    const m = /^song:(.+)$/.exec(String(sk || ''));
    return m && adam.get(m[1]) ? adam.get(m[1]).title : null;
  }).map((p) => {
    const m = /^song:(.+)$/.exec(String(p.subjectKey || ''));
    return { ...p, releaseId: m && adam.get(m[1]) ? adam.get(m[1]).id : null };
  });
  return { available: placements.length > 0, placements };
}

module.exports = {
  loadReleaseDiscovery,
  loadPlatformMilestones,
  loadArtistPlacements,
  EMPTY_DISCOVERY,
  EMPTY_MILESTONES,
  EMPTY_PLACEMENTS,
  _albumKey,
  _foldPlacements,
};
