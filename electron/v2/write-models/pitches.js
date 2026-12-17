'use strict';

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { jsonStringify } = require('../db/helpers/json');
const { sanitizeBindParams } = require('./bind-sanitizer');
const { newPitchUid } = require('../db/repairs/pitch-uid');

// Migration 091: pitch_submissions.pitch_uid exists (cached per handle; a test
// DB built from older schema files has no column and inserts without it).
const _uidColumn = new WeakMap();
function _hasPitchUid(db) {
  if (!_uidColumn.has(db)) {
    let has = false;
    try { has = db.prepare('PRAGMA table_info(pitch_submissions)').all().some((c) => c.name === 'pitch_uid'); } catch (_) { /* no table */ }
    _uidColumn.set(db, has);
  }
  return _uidColumn.get(db);
}

// ── PL-4: date normalization at the write boundary ──────────────────────────
// Curator/pitch dates arrive as ISO strings, absolute calendar dates with an
// explicit year ('Sep 22, 2025'), or unanchored relative phrases ('a year
// ago', '4 months ago', 'yesterday'). Honesty-first (mirrors HARD-020's rule
// in electron/capture/shapers/submithub.js's _normalizeResolvedDate, which
// only covers the DOM-capture lane): an absolute date normalizes to
// YYYY-MM-DD; a relative phrase has no trustworthy anchor and normalizes to
// null rather than being stored as a guessed date or a mangled raw string.
// Duplicated here (not imported) because this write-model is the single
// choke point every pitching caller (DOM capture, CSV import, manual entry)
// passes through, and PL-4's own finding is that THIS boundary — not any one
// upstream shaper — must not depend on the caller having already normalized.
const _PITCH_DATE_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})/;
// W8: month-name table for the absolute-date fallback below — same table
// shape as csv-import/parsers/pandora.js's MONTHS (matched against the
// first 3 letters of the token, so both abbreviated and full month names
// resolve through the same entry, e.g. "Sep" and "September" both hit .sep).
const _PITCH_DATE_MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};
function _normalizePitchDate(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const iso = s.match(_PITCH_DATE_ISO_RE);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  // A real absolute date always carries an explicit 4-digit year; relative
  // SubmitHub/Groover/DailyPlaylists strings never do. Reject outright rather
  // than fabricate a date from "a year ago"/"4 months ago"/"yesterday" etc.
  if (!/\b\d{4}\b/.test(s) || /\bago\b|yesterday|today|tomorrow|just now|moments?/i.test(s)) {
    return null;
  }
  // W8: reconstruct the date from PARSED CALENDAR COMPONENTS via Date.UTC —
  // never via Date.parse + getUTC* accessors. Date.parse('Sep 22, 2025')
  // interprets a date-only, offset-less string in the HOST's LOCAL timezone
  // (producing 2025-09-22T00:00:00 local), and reading that back with
  // getUTCFullYear/getUTCMonth/getUTCDate silently shifts the calendar day
  // one day early for any host west of UTC (e.g. 2025-09-21 in US Central).
  // Because date_pitched/date_resolved are part of the pitch_submissions
  // UNIQUE key, that shift meant the SAME CSV imported on two machines in
  // different timezones minted two different keys — i.e. duplicate rows.
  // Fixed the same way csv-import/parsers/pandora.js's parsePandoraDate now
  // reconstructs its date: a regex over the month-name table pulls out the
  // calendar components deterministically, then Date.UTC (pure arithmetic —
  // it never touches the host clock or reinterprets a string) builds the
  // instant and getUTC* reads the SAME components straight back off it, so
  // the result is identical on every host timezone. Accepts "Mon D[, ]YYYY"
  // and "D Mon YYYY" (month abbreviated or spelled out); a bare numeric
  // slash/dash date (e.g. "9/22/2025") is not one of the shapes this write
  // boundary's own header comment documents accepting and is intentionally
  // not parsed here — every known upstream caller that emits numeric dates
  // (e.g. dailyplaylists.js's _normalizeDate) already normalizes to ISO
  // before calling into this write model.
  const m = s.match(/\b([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/)
    || s.match(/\b(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})\b/);
  if (!m) return null;
  let monTok, dayTok, yearTok;
  if (/^[A-Za-z]/.test(m[1])) {
    [, monTok, dayTok, yearTok] = m;
  } else {
    [, dayTok, monTok, yearTok] = m;
  }
  const mo = _PITCH_DATE_MONTHS[monTok.toLowerCase()];
  if (!mo) return null;
  const day = Number(dayTok);
  const year = Number(yearTok);
  if (!Number.isFinite(year) || year < 1970 || year > 2999) return null;
  if (!Number.isFinite(day) || day < 1 || day > 31) return null;
  const utc = new Date(Date.UTC(year, Number(mo) - 1, day));
  // Reject calendar rollover (e.g. "Feb 30, 2025") rather than silently
  // normalizing to a different, unrequested date.
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== Number(mo) - 1 || utc.getUTCDate() !== day) {
    return null;
  }
  return `${yearTok}-${mo}-${String(day).padStart(2, '0')}`;
}

// pitch_submissions is SQLite-native (additive, artist-level). Rows are upserted
// via the UNIQUE(account_id, platform_key, curator_name, playlist_name,
// track_title, date_pitched) key so a pending pitch can later resolve to
// accepted/rejected without creating a duplicate row. status, feedback, and
// date_resolved are always updated on conflict.

/**
 * Upsert a pitch submission for an account. Returns { ok: true } or null when
 * SQLite is unavailable or a required argument is missing.
 *
 * @param {object} opts
 * @param {string}  opts.accountId      - UUID of the owning account (required)
 * @param {string}  opts.platformKey    - Platform identifier, e.g. 'spotify' (required)
 * @param {string}  opts.status         - Current pitch status, e.g. 'pending' (required)
 * @param {string} [opts.releaseId]     - FK to releases.id (nullable)
 * @param {string} [opts.pitchType]     - Type label for the pitch
 * @param {number} [opts.credits]       - Credits consumed (default 0)
 * @param {string} [opts.curatorName]   - Curator name (UNIQUE key component)
 * @param {string} [opts.curatorEmail]
 * @param {string} [opts.playlistName]  - Playlist name (UNIQUE key component)
 * @param {string} [opts.playlistUrl]
 * @param {number} [opts.playlistSaves]
 * @param {string} [opts.trackTitle]    - Track title (UNIQUE key component)
 * @param {string} [opts.datePitched]   - ISO date string (UNIQUE key component)
 * @param {string} [opts.dateResolved]
 * @param {string} [opts.feedback]
 * @param {string} [opts.commentLink]
 * @param {string} [opts.source]        - Data source (default 'extension')
 * @param {object} [opts.payload]       - Extra data stored as JSON
 */
function upsertPitchSubmission(rawOpts = {}) {
  // D5 prevention (2026-09-27 optimize-16 held-writes): opt-in, read before the
  // bind sanitizer (which would coerce a boolean) and never bound.
  const { foldTwins: _foldTwins = false, ...bindOpts } = (rawOpts && typeof rawOpts === 'object') ? rawOpts : {};
  const foldTwins = _foldTwins === true;
  const {
    accountId,
    releaseId = null,
    platformKey,
    pitchType = null,
    credits = 0,
    curatorName = null,
    curatorEmail = null,
    playlistName = null,
    playlistUrl = null,
    playlistSaves = null,
    trackTitle = null,
    datePitched = null,
    dateResolved = null,
    status,
    feedback = null,
    commentLink = null,
    source = 'extension',
    payload = {},
  } = sanitizeBindParams(bindOpts, 'upsertPitchSubmission');
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !status) return null;

  // Through-line B (forward-resolution): when a caller doesn't already know the
  // release, resolve release_id from track_title → releases.title on this
  // account, using the SAME cover/feat-aware normalization as migration 025
  // (lower-case, strip from the first " ("), preferring a release that carries
  // metric points over a 0-stream husk. Keeps newly-captured pitches linked so
  // the Trends cross-reference engine never re-starves. Falls back to NULL.
  let resolvedReleaseId = releaseId;
  if (resolvedReleaseId == null && trackTitle != null && String(trackTitle).trim() !== '') {
    try {
      const row = db.prepare(`
        SELECT r.id
          FROM releases r
         WHERE r.account_id = ?
           AND TRIM(CASE WHEN instr(LOWER(r.title), ' (') > 0
                         THEN substr(LOWER(r.title), 1, instr(LOWER(r.title), ' (') - 1)
                         ELSE LOWER(r.title) END)
             = TRIM(CASE WHEN instr(LOWER(?), ' (') > 0
                         THEN substr(LOWER(?), 1, instr(LOWER(?), ' (') - 1)
                         ELSE LOWER(?) END)
         ORDER BY (SELECT COUNT(*) FROM release_metric_points p WHERE p.release_id = r.id) DESC,
                  r.created_at ASC, r.id ASC
         LIMIT 1
      `).get(accountId, trackTitle, trackTitle, trackTitle, trackTitle);
      if (row && row.id) resolvedReleaseId = row.id;
    } catch (_) { /* releases table absent / query issue — leave release_id null */ }
  }

  // PL-4: normalize datePitched/dateResolved BEFORE they feed the UNIQUE key
  // or get bound — see _normalizePitchDate above.
  const normDatePitched  = _normalizePitchDate(datePitched);
  const normDateResolved = _normalizePitchDate(dateResolved);

  // ── UNIQUE-key sentinel normalization (NULL↔'' dedup fix) ──────────────────
  // curator_name, playlist_name, track_title, and date_pitched are all part of
  // UNIQUE(account_id, platform_key, curator_name, playlist_name, track_title,
  // date_pitched). SQLite treats NULL as DISTINCT in UNIQUE keys, so a
  // DOM-collected pending pitch (which arrives with any of these null) and its
  // CSV counterpart (which pins them to the '' sentinel — see
  // csv-import/parsers/submithub.js) would otherwise produce TWO rows for the
  // same real-world pitch instead of dedup'ing — and, before this fix, a second
  // DOM capture with curator_name/track_title still null minted ANOTHER new
  // row every single time (PL-2: SQLite never treats two NULLs as a UNIQUE
  // conflict), so "re-capture to heal" instead duplicated. Canonicalize all
  // four key components to '' so NULL and '' collapse to one key. The
  // playlisting read-model treats '' as NULL for display + NULLS-LAST order,
  // so this is invisible to the renderer.
  const keyCuratorName  = curatorName  == null ? '' : curatorName;
  const keyPlaylistName = playlistName == null ? '' : playlistName;
  const keyTrackTitle   = trackTitle   == null ? '' : trackTitle;
  const keyDatePitched  = normDatePitched == null ? '' : normDatePitched;

  // ── PL-2 self-heal (W6 hardened) ────────────────────────────────────────
  // A row written by pre-fix code stored curator_name/track_title as raw NULL
  // instead of the '' sentinel. If this exact capture would have collided with
  // one of those pre-fix rows (same account/platform/playlist/date, NULL on
  // whichever of curator_name/track_title this capture also lacks), migrate
  // that ONE row onto the new '' key before the upsert below, so the
  // following ON CONFLICT updates it in place instead of minting a fresh
  // duplicate — the same "re-capture heals, doesn't worsen" pattern as ST-14's
  // self-heal in write-models/comments.js.
  //
  // GUARDED (W6): `UPDATE OR IGNORE` rather than a bare UPDATE. The '' sentinel
  // key can ALREADY be occupied — by a CSV import that wrote the '' row
  // directly (see csv-import/parsers/submithub.js), or by an EARLIER capture
  // against the same historical duplicate cluster that already healed onto
  // it. That second case is real, not hypothetical, and the LIMIT 1 below
  // does NOT prevent it: LIMIT 1 bounds a single CALL, not the sequence of
  // calls across a cluster of N pre-fix duplicates. With a 3-row cluster,
  // capture 1 heals row A onto the '' key; capture 2 then selects a
  // DIFFERENT stale row B (curator_name/track_title are still raw NULL on B —
  // only A was touched) and would try to move B onto the same '' key A now
  // holds. A bare UPDATE there throws SQLITE_CONSTRAINT, and because
  // upsertPitchSubmission runs inside sync-import's commit transaction with
  // no per-row try/catch, that throw would abort the ENTIRE import, not just
  // this one pitch. `OR IGNORE` makes that UPDATE a silent no-op instead: B
  // is left exactly as it was (an untouched orphan, same shape as the
  // pre-fix data), and the ON CONFLICT upsert below still lands on exactly
  // one row (A, at the sentinel key) regardless. This never throws, across
  // any number of sequential captures against the same cluster.
  //
  // Scoped to LIMIT 1 per call: if more than one pre-fix duplicate already
  // exists under the same NULL key (a historical cluster, e.g. an
  // accepted+rejected pair), only ONE row total ever ends up healed onto the
  // sentinel key — the rest remain untouched orphans, never merged and never
  // colliding. Full historical cluster cleanup is a repair-class migration
  // and is deliberately out of scope here (see REP-3 deferral).
  if (curatorName == null || trackTitle == null) {
    // Select the table's own `id INTEGER PRIMARY KEY` rather than `rowid` —
    // rowid IS that column (SQLite alias), and node:sqlite returns the result
    // under the declared column name, not the literal "rowid" alias, so
    // `SELECT rowid` here would come back shaped { id: ... } and stale.rowid
    // would be undefined.
    const stale = db.prepare(
      `SELECT id FROM pitch_submissions
        WHERE account_id = ? AND platform_key = ?
          AND playlist_name = ? AND date_pitched = ?
          AND curator_name IS ? AND track_title IS ?
        LIMIT 1`
    ).get(accountId, platformKey, keyPlaylistName, keyDatePitched, curatorName, trackTitle);
    if (stale) {
      db.prepare(
        `UPDATE OR IGNORE pitch_submissions SET curator_name = ?, track_title = ? WHERE id = ?`
      ).run(keyCuratorName, keyTrackTitle, stale.id);
    }
  }

  // Detect insert vs in-place update so callers can count only truly new rows.
  // node:sqlite's ON CONFLICT DO UPDATE always returns changes=1 and keeps
  // the pre-existing lastInsertRowid, making it indistinguishable at the run()
  // level. A lightweight existence check before the upsert is the reliable way
  // to know whether the row is being created or updated. We also capture the
  // prior status so the caller (sync-import) can detect accept/reject transitions.
  const existing = db.prepare(
    `SELECT rowid, status FROM pitch_submissions
      WHERE account_id = ? AND platform_key = ? AND curator_name = ?
        AND playlist_name = ? AND track_title = ? AND date_pitched = ?
      LIMIT 1`
  ).get(accountId, platformKey, keyCuratorName, keyPlaylistName, keyTrackTitle, keyDatePitched);

  // ── D5 prevention: fold a re-capture into its stored twin ─────────────────
  // Only when the caller opts in (the capture import) and the exact UNIQUE key
  // missed. Same identity as read time and the 060 merge (_pitch-dedupe.js):
  // a Daily Playlists curator with/without its tier line, a SubmitHub slug vs
  // its title, and the owner-approved SubmitHub no-song rule. The stored row is
  // UPDATED instead of a twin being inserted.
  if (!existing && foldTwins) {
    const incomingRow = {
      account_id: accountId, platform_key: platformKey,
      curator_name: keyCuratorName, playlist_name: keyPlaylistName,
      track_title: keyTrackTitle, date_pitched: keyDatePitched,
      date_resolved: normDateResolved, status, feedback,
      release_id: resolvedReleaseId, payload_json: jsonStringify(payload),
    };
    const target = findPitchTwinTarget(db, incomingRow);
    if (target) {
      return _foldIntoTwin(db, target, {
        releaseId: resolvedReleaseId, pitchType, credits, curatorEmail, playlistUrl,
        playlistSaves, trackTitle: keyTrackTitle, dateResolved: normDateResolved,
        status, feedback, commentLink, source, payload,
      });
    }
  }

  // Migration 091: a NEW pitch gets its global uid from this (the creating)
  // Mac. The DO UPDATE path never touches it, so an existing pitch keeps its uid.
  const withUid = _hasPitchUid(db);
  db.prepare(`
    INSERT INTO pitch_submissions
      (account_id, release_id, platform_key, pitch_type, credits, curator_name,
       curator_email, playlist_name, playlist_url, playlist_saves, track_title,
       date_pitched, date_resolved, status, feedback, comment_link, source, payload_json${withUid ? ', pitch_uid' : ''})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${withUid ? ', ?' : ''})
    ON CONFLICT(account_id, platform_key, curator_name, playlist_name, track_title, date_pitched)
    DO UPDATE SET
      -- Preserve an already-resolved link when a re-import arrives unresolved
      -- (excluded.release_id NULL) so a later capture can't wipe the linkage.
      release_id     = COALESCE(excluded.release_id, pitch_submissions.release_id),
      pitch_type     = excluded.pitch_type,
      credits        = excluded.credits,
      curator_email  = excluded.curator_email,
      playlist_url   = excluded.playlist_url,
      playlist_saves = excluded.playlist_saves,
      date_resolved  = excluded.date_resolved,
      status         = excluded.status,
      feedback       = excluded.feedback,
      comment_link   = excluded.comment_link,
      source         = excluded.source,
      payload_json   = excluded.payload_json
  `).run(
    accountId, resolvedReleaseId, platformKey, pitchType, credits, keyCuratorName,
    curatorEmail, keyPlaylistName, playlistUrl, playlistSaves, keyTrackTitle,
    keyDatePitched, normDateResolved, status, feedback, commentLink, source,
    jsonStringify(payload), ...(withUid ? [newPitchUid()] : [])
  );

  const previousStatus = existing ? existing.status : null;
  return { ok: true, inserted: !existing, previousStatus };
}

// ── D5 prevention helpers (2026-09-27 optimize-16 held-writes) ─────────────
const { dedupePitchRows, STATUS_RANK } = require('../read-models/_pitch-dedupe');
const INCOMING_ID = '\u0000incoming';

function _rankOf(status) {
  return STATUS_RANK[String(status == null ? '' : status).trim().toLowerCase()] || 0;
}

/**
 * findPitchTwinTarget(db, incomingRow) → stored pitch_submissions row | null
 * incomingRow: the row as it WOULD be stored (snake_case columns, '' sentinels).
 * Runs the read-time identity over the account/platform's stored rows plus the
 * incoming one; when the incoming row lands in a group with stored rows, the
 * target is the stored member that best represents the pitch: a song-named
 * row before a no-song one, then the higher status, then the latest id.
 */
function findPitchTwinTarget(db, incomingRow) {
  if (!db || !incomingRow || !incomingRow.account_id || !incomingRow.platform_key) return null;
  const stored = db.prepare(
    'SELECT * FROM pitch_submissions WHERE account_id = ? AND platform_key = ?'
  ).all(incomingRow.account_id, incomingRow.platform_key);
  if (!stored.length) return null;
  const { rows } = dedupePitchRows([...stored, { ...incomingRow, id: INCOMING_ID }]);
  const group = rows.find((r) => Array.isArray(r.twinIds) && r.twinIds.includes(INCOMING_ID));
  if (!group || group.twinIds.length < 2) return null;
  const byId = new Map(stored.map((r) => [r.id, r]));
  const members = group.twinIds.filter((id) => id !== INCOMING_ID).map((id) => byId.get(id)).filter(Boolean);
  if (!members.length) return null;
  const named = (r) => (r.track_title != null && String(r.track_title).trim() !== '' ? 1 : 0);
  members.sort((a, b) => (named(b) - named(a)) || (_rankOf(b.status) - _rankOf(a.status)) || (Number(b.id) - Number(a.id)));
  return members[0];
}

function _parsePayload(text) {
  if (text == null || text === '') return {};
  try { const p = JSON.parse(text); return p && typeof p === 'object' && !Array.isArray(p) ? p : {}; } catch (_) { return {}; }
}

// Merge a re-capture into its stored twin. Key columns (curator, playlist,
// pitch day) stay as stored; the status never moves DOWN the
// accepted > rejected > pending ladder (a lagging capture path must not undo a
// decision); every other field takes the incoming value when it has one, else
// keeps the stored one (a re-capture never blanks a known value). When the
// stored twin has no song and the capture names it, the song is adopted
// (unless that exact key is already taken).
function _foldIntoTwin(db, target, inc) {
  const keepStored = _rankOf(target.status) > _rankOf(inc.status);
  const appliedStatus = keepStored ? target.status : inc.status;
  const pick = (incoming, storedVal) => (incoming == null || incoming === '' ? storedVal : incoming);
  const payload = Object.assign({}, _parsePayload(target.payload_json));
  for (const [k, v] of Object.entries(inc.payload || {})) if (v != null) payload[k] = v;

  let trackTitle = target.track_title;
  const storedSongless = target.track_title == null || String(target.track_title).trim() === '';
  if (storedSongless && inc.trackTitle) {
    const taken = db.prepare(
      `SELECT 1 FROM pitch_submissions WHERE account_id = ? AND platform_key = ? AND curator_name IS ?
          AND playlist_name IS ? AND track_title = ? AND date_pitched IS ? AND id <> ? LIMIT 1`
    ).get(target.account_id, target.platform_key, target.curator_name, target.playlist_name,
      inc.trackTitle, target.date_pitched, target.id);
    if (!taken) trackTitle = inc.trackTitle;
  }

  db.prepare(`
    UPDATE pitch_submissions SET
      release_id = ?, pitch_type = ?, credits = ?, curator_email = ?, playlist_url = ?,
      playlist_saves = ?, track_title = ?, date_resolved = ?, status = ?, feedback = ?,
      comment_link = ?, source = ?, payload_json = ?
    WHERE id = ?
  `).run(
    target.release_id != null ? target.release_id : inc.releaseId,
    pick(inc.pitchType, target.pitch_type),
    inc.credits == null ? target.credits : inc.credits,
    pick(inc.curatorEmail, target.curator_email),
    pick(inc.playlistUrl, target.playlist_url),
    inc.playlistSaves == null ? target.playlist_saves : inc.playlistSaves,
    trackTitle,
    keepStored ? target.date_resolved : pick(inc.dateResolved, target.date_resolved),
    appliedStatus,
    keepStored ? target.feedback : pick(inc.feedback, target.feedback),
    pick(inc.commentLink, target.comment_link),
    pick(inc.source, target.source),
    jsonStringify(payload),
    target.id,
  );
  return { ok: true, inserted: false, previousStatus: target.status, appliedStatus, folded: true, targetId: target.id };
}

/**
 * Upsert a pitching headline-KPI snapshot (Groover band-dashboard stats).
 *
 * Persists the four account-level lifetime counters shown at the top-left of the
 * Groover band dashboard — Responses received (feedbacks), Shares (shared),
 * Promises to share (share_promise), Asks to know more (contacted) — plus an
 * optional Grooviz credit balance. Previously these rode payload._bandStats and
 * were dropped on import (GAP-1); this is the groover/pitching write path that
 * lands them in pitch_band_stats (migration 019).
 *
 * Keyed (account_id, platform_key, captured_at): one row per import day,
 * latest-wins on re-import (idempotent — a re-collect of the same day's capture
 * updates the counters rather than inserting a duplicate). Returns { ok: true }
 * or null when SQLite is unavailable or a required argument is missing.
 *
 * @param {object} opts
 * @param {string}  opts.accountId          - UUID of the owning account (required)
 * @param {string}  opts.platformKey        - Platform identifier, e.g. 'groover' (required)
 * @param {string}  opts.capturedAt         - ISO date string, the data-through date (required)
 * @param {number} [opts.feedbacks]         - Responses received (lifetime)
 * @param {number} [opts.shared]            - Shares / playlist adds (lifetime)
 * @param {number} [opts.sharePromise]      - Promises to share (lifetime)
 * @param {number} [opts.contacted]         - Asks to know more (lifetime)
 * @param {number} [opts.groovizBalance]    - Grooviz credit balance (nullable — see GAP-6)
 * @param {string} [opts.source]            - Data source (default 'extension')
 * @param {object} [opts.payload]           - Extra data stored as JSON (e.g. the
 *                                            scroll-completeness signal responseFeed)
 */
function upsertPitchBandStats(rawOpts = {}) {
  const {
    accountId,
    platformKey,
    capturedAt,
    feedbacks = null,
    shared = null,
    sharePromise = null,
    contacted = null,
    groovizBalance = null,
    source = 'extension',
    payload = {},
  } = sanitizeBindParams(rawOpts, 'upsertPitchBandStats');
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !capturedAt) return null;

  const intOrNull = (v) => (v == null || Number.isNaN(Number(v)) ? null : Math.trunc(Number(v)));

  db.prepare(`
    INSERT INTO pitch_band_stats
      (account_id, platform_key, captured_at, feedbacks, shared, share_promise,
       contacted, grooviz_balance, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, captured_at)
    DO UPDATE SET
      feedbacks       = excluded.feedbacks,
      shared          = excluded.shared,
      share_promise   = excluded.share_promise,
      contacted       = excluded.contacted,
      grooviz_balance = excluded.grooviz_balance,
      source          = excluded.source,
      payload_json    = excluded.payload_json
  `).run(
    accountId, platformKey, capturedAt,
    intOrNull(feedbacks), intOrNull(shared), intOrNull(sharePromise),
    intOrNull(contacted), intOrNull(groovizBalance), source,
    jsonStringify(payload)
  );

  return { ok: true };
}

/**
 * Record a pitch status event (accepted/rejected transition or new-already-resolved row).
 * Called by the sync-import pitching path; never called directly from the renderer.
 *
 * @param {object} opts
 * @param {string}  opts.accountId
 * @param {string}  opts.platformKey
 * @param {string} [opts.trackTitle]
 * @param {string} [opts.playlistName]
 * @param {string} [opts.curatorName]
 * @param {string|null} opts.oldStatus   - null for brand-new-already-resolved rows
 * @param {string}  opts.newStatus       - 'accepted' or 'rejected'
 * @param {object} [opts.payload]        - extra display fields (feedback, playlistUrl, etc.)
 * @returns {{ ok: true, id: string } | null}
 */
function recordPitchStatusEvent({
  accountId,
  platformKey,
  trackTitle = null,
  playlistName = null,
  curatorName = null,
  oldStatus = null,
  newStatus,
  payload = {},
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !newStatus) return null;

  const id = crypto.randomUUID();
  const occurredAt = new Date().toISOString();

  // ST-20: migration 031's idx_pitch_status_events_logical_unique is an
  // 8-column UNIQUE EXPRESSION index (account_id, platform_key,
  // COALESCE(track_title,''), COALESCE(playlist_name,''),
  // COALESCE(curator_name,''), COALESCE(old_status,''), new_status,
  // occurred_at) with no ON CONFLICT handling on this INSERT — two logically
  // identical status-flip events landing in the same millisecond (occurred_at
  // has millisecond resolution; a tight synchronous sync-import loop can hit
  // this) throw SQLITE_CONSTRAINT here, and because this INSERT runs inside
  // the caller's withTransaction() (sync-import's whole commit), an uncaught
  // throw rolls back EVERY write in that commit — releases, snapshots, and
  // pitch_submissions upserts alike, not just this one event. A UNIQUE
  // violation on this exact index means the event is a genuine duplicate of
  // one already recorded, so treating it as a benign no-op is correct, not a
  // swallowed real error — any OTHER constraint failure still throws.
  try {
    db.prepare(`
      INSERT INTO pitch_status_events
        (id, account_id, platform_key, track_title, playlist_name, curator_name,
         old_status, new_status, occurred_at, seen, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(id, accountId, platformKey, trackTitle, playlistName, curatorName,
      oldStatus, newStatus, occurredAt, jsonStringify(payload));
  } catch (err) {
    if (err && /UNIQUE constraint failed/i.test(err.message || '')) {
      return { ok: true, id: null, deduped: true };
    }
    throw err;
  }

  return { ok: true, id };
}

/**
 * Count how many pitch_submissions rows already exist for (accountId, platformKey).
 * Used by sync-import to determine whether a new-already-resolved row is historical
 * (first-ever-sync for this platform) or genuinely new (curator responded since last sync).
 *
 * @param {object} opts
 * @param {string} opts.accountId
 * @param {string} opts.platformKey
 * @returns {number}
 */
function countExistingPitches({ accountId, platformKey } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !platformKey) return 0;
  const row = db.prepare(
    'SELECT COUNT(*) AS n FROM pitch_submissions WHERE account_id = ? AND platform_key = ?'
  ).get(accountId, platformKey);
  return row ? row.n : 0;
}

// ── Helper: fill date_resolved on the matched pitch_submissions row ──────────
//
// Date-precedence rule (honesty):
//   1. payload.dateResolved (platform-provided resolved date) — exact, wins.
//   2. event.occurred_at (when the flip was detected by the sync) — approximate.
//   NEVER the acknowledge-click timestamp — that is a UI action, not a data event.
//
// Idempotent: the WHERE date_resolved IS NULL guard ensures we never overwrite
// an existing non-NULL date_resolved. If the event payload carries no dateResolved
// the occurred_at is used. If both are absent (shouldn't happen) we skip.
//
// The match key mirrors the pitch_submissions UNIQUE constraint:
//   (account_id, platform_key, curator_name, playlist_name, track_title, date_pitched)
// We match on the first 5 columns only — date_pitched is NOT available in the event;
// curator_name and playlist_name use NULL-safe IS ? comparisons since they are nullable.
// This may match 0 or N rows (e.g. the same curator+track pitched on multiple dates).
// Filling date_resolved on all of them is correct: if a curator accepted one pitch
// for a track, the others for that track from the same curator are logically resolved.
function _fillDateResolved(db, event) {
  let resolvedDate;
  try {
    const payload = JSON.parse(event.payload_json || '{}');
    resolvedDate = (payload && typeof payload.dateResolved === 'string' && payload.dateResolved)
      ? payload.dateResolved
      : null;
  } catch (_) {}
  if (!resolvedDate) {
    resolvedDate = event.occurred_at || null;
  }
  if (!resolvedDate) return; // Nothing to fill.

  // PL-4: the same write-boundary date normalization upsertPitchSubmission
  // applies — payload.dateResolved can carry the same raw platform strings
  // ('Sep 22, 2025', 'a year ago') a direct capture would.
  const normResolvedDate = _normalizePitchDate(resolvedDate);
  if (!normResolvedDate) return; // Unparseable/relative — honest skip, never a guess.

  // PL-2: pitch_submissions.curator_name/playlist_name/track_title are now
  // stored as the '' sentinel (never raw NULL) by upsertPitchSubmission.
  // event.curator_name/track_title/playlist_name come straight from
  // pitch_status_events (populated with whatever raw value the capture had,
  // still nullable), so the match key must apply the SAME '' coalescing or a
  // NULL-valued event field would look for curator_name IS NULL and silently
  // miss the now-'' row it should be filling.
  const keyCuratorName  = event.curator_name  == null ? '' : event.curator_name;
  const keyPlaylistName = event.playlist_name == null ? '' : event.playlist_name;
  const keyTrackTitle   = event.track_title   == null ? '' : event.track_title;

  db.prepare(`
    UPDATE pitch_submissions
       SET date_resolved = ?
     WHERE account_id   = ?
       AND platform_key = ?
       AND curator_name = ?
       AND playlist_name = ?
       AND track_title  = ?
       AND date_resolved IS NULL
  `).run(normResolvedDate, event.account_id, event.platform_key,
    keyCuratorName, keyPlaylistName, keyTrackTitle);
}

/**
 * Acknowledge specific pitch_status_events by id (migration 017).
 * First acknowledgement timestamp wins; idempotent — re-acking an already-acked
 * event is a no-op (the WHERE acknowledged_at IS NULL guard skips it).
 *
 * Also fills date_resolved on the matching pitch_submissions row (if NULL) using
 * the event's payload.dateResolved (platform-provided date, preferred) or
 * occurred_at (detection time). NEVER uses the acknowledge-click timestamp.
 * Idempotent: never overwrites an existing non-NULL date_resolved.
 *
 * @param {{ ids: string[] }} opts
 * @returns {{ ok: true, changed: number } | { ok: false } | null}
 */
function acknowledgePitchEvents({ ids } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id) : [];
  if (!list.length) return { ok: true, changed: 0 };
  const ts = new Date().toISOString();
  const placeholders = list.map(() => '?').join(', ');
  try {
    // node:sqlite uses BEGIN/COMMIT/ROLLBACK via db.exec() (not better-sqlite3's
    // db.transaction() API). Run ack + date_resolved fill atomically.
    db.exec('BEGIN');
    let changed = 0;
    try {
      // Fetch unacknowledged events first (needed for date_resolved fill).
      const events = db.prepare(`
        SELECT id, account_id, platform_key, track_title, playlist_name,
               curator_name, occurred_at, payload_json
          FROM pitch_status_events
         WHERE id IN (${placeholders})
           AND acknowledged_at IS NULL
      `).all(...list);

      // Also set seen=1 so the bell badge clears when all callouts are dismissed.
      const result = db.prepare(`
        UPDATE pitch_status_events
           SET acknowledged_at = ?,
               seen = 1
         WHERE id IN (${placeholders})
           AND acknowledged_at IS NULL
      `).run(ts, ...list);
      changed = result.changes || 0;

      // Fill date_resolved on matching pitch_submissions rows.
      for (const ev of events) {
        _fillDateResolved(db, ev);
      }
      db.exec('COMMIT');
    } catch (innerErr) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw innerErr;
    }
    return { ok: true, changed };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Acknowledge ALL unacknowledged pitch_status_events for an account.
 * Useful for "Dismiss all" on the callout strip.
 * Idempotent — calling a second time returns changed=0.
 *
 * Also fills date_resolved on all matching pitch_submissions rows (if NULL) using
 * the event's payload.dateResolved or occurred_at. NEVER uses the ack timestamp.
 * Idempotent: never overwrites an existing non-NULL date_resolved.
 *
 * @param {{ accountId: string }} opts
 * @returns {{ ok: true, changed: number } | { ok: false } | null}
 */
function acknowledgeAllPitchEvents({ accountId } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId) return { ok: false };
  const ts = new Date().toISOString();
  try {
    // node:sqlite uses BEGIN/COMMIT/ROLLBACK via db.exec() (not better-sqlite3's
    // db.transaction() API). Run ack + date_resolved fill atomically.
    db.exec('BEGIN');
    let changed = 0;
    try {
      // Fetch unacknowledged events first (needed for date_resolved fill).
      const events = db.prepare(`
        SELECT id, account_id, platform_key, track_title, playlist_name,
               curator_name, occurred_at, payload_json
          FROM pitch_status_events
         WHERE account_id = ?
           AND acknowledged_at IS NULL
      `).all(accountId);

      // Also set seen=1 so the bell badge clears when all callouts are dismissed.
      const result = db.prepare(`
        UPDATE pitch_status_events
           SET acknowledged_at = ?,
               seen = 1
         WHERE account_id = ?
           AND acknowledged_at IS NULL
      `).run(ts, accountId);
      changed = result.changes || 0;

      // Fill date_resolved on matching pitch_submissions rows.
      for (const ev of events) {
        _fillDateResolved(db, ev);
      }
      db.exec('COMMIT');
    } catch (innerErr) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw innerErr;
    }
    return { ok: true, changed };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Update the status (and optionally dateResolved + feedback) of an existing
 * pitch submission for the owning account.
 *
 * Guards:
 *   - accountId + pitchId must resolve to an existing row owned by accountId.
 *   - status must be one of 'pending', 'accepted', 'rejected'.
 *   - dateResolved is set automatically to today (ISO YYYY-MM-DD) when status
 *     transitions to accepted/rejected and no dateResolved is supplied.
 *   - Setting status back to 'pending' clears dateResolved unless caller
 *     supplies one explicitly (passing null clears it; omitting = keep existing).
 *
 * @param {{ accountId: string, pitchId: number|string, status: string,
 *            dateResolved?: string|null, feedback?: string }} opts
 * @returns {{ ok: true } | { ok: false, code: string } | null}
 */
function updatePitchStatus({ accountId, pitchId, status, dateResolved, feedback } = {}) {
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db' };
  if (!accountId || !pitchId || !status) return { ok: false, code: 'invalid-args' };

  const VALID_STATUSES = new Set(['pending', 'accepted', 'rejected']);
  if (!VALID_STATUSES.has(status.toLowerCase())) return { ok: false, code: 'invalid-status' };

  const id = typeof pitchId === 'string' ? parseInt(pitchId, 10) : pitchId;
  if (!Number.isFinite(id)) return { ok: false, code: 'invalid-args' };

  const row = db.prepare(
    'SELECT id, account_id, status, date_resolved FROM pitch_submissions WHERE id = ?'
  ).get(id);
  if (!row) return { ok: false, code: 'not-found' };
  if (row.account_id !== accountId) return { ok: false, code: 'wrong-account' };

  const normalizedStatus = status.toLowerCase();

  // Derive dateResolved: explicit undefined = auto-fill rule; null = clear;
  // string = use as-is.
  let resolvedDate;
  if (dateResolved === undefined) {
    // Auto-fill: set today for resolutions; clear for back-to-pending.
    if (normalizedStatus !== 'pending') {
      resolvedDate = row.date_resolved || new Date().toISOString().slice(0, 10);
    } else {
      resolvedDate = null;
    }
  } else {
    resolvedDate = dateResolved; // null (clear) or a date string
  }

  // Build the SET clause dynamically: always update status + date_resolved.
  // feedback is only updated if the caller supplied it (not undefined).
  if (feedback !== undefined) {
    db.prepare(
      'UPDATE pitch_submissions SET status = ?, date_resolved = ?, feedback = ? WHERE id = ? AND account_id = ?'
    ).run(normalizedStatus, resolvedDate || null, feedback || null, id, accountId);
  } else {
    db.prepare(
      'UPDATE pitch_submissions SET status = ?, date_resolved = ? WHERE id = ? AND account_id = ?'
    ).run(normalizedStatus, resolvedDate || null, id, accountId);
  }

  return { ok: true };
}

/**
 * Add a new manually-logged pitch submission for an account.
 *
 * Validates required fields (accountId, platformKey, trackTitle, datePitched)
 * and delegates to upsertPitchSubmission with source='manual'.
 *
 * @param {{ accountId: string, platformKey: string, trackTitle?: string,
 *            playlistName?: string, curatorName?: string, datePitched?: string,
 *            status?: string, credits?: number, notes?: string }} opts
 * @returns {{ ok: true, inserted: boolean } | { ok: false, code: string } | null}
 */
function addPitchSubmission({
  accountId,
  platformKey,
  trackTitle = null,
  playlistName = null,
  curatorName = null,
  datePitched = null,
  status = 'pending',
  credits = null,
  notes = null,
} = {}) {
  if (!accountId || !platformKey) return { ok: false, code: 'invalid-args' };

  const VALID_STATUSES = new Set(['pending', 'accepted', 'rejected']);
  const normalizedStatus = (status || 'pending').toLowerCase();
  if (!VALID_STATUSES.has(normalizedStatus)) return { ok: false, code: 'invalid-status' };

  const result = upsertPitchSubmission({
    accountId,
    platformKey,
    trackTitle,
    playlistName,
    curatorName,
    datePitched,
    status: normalizedStatus,
    credits: credits != null ? Number(credits) : 0,
    feedback: notes || null,
    source: 'manual',
  });

  if (!result) return { ok: false, code: 'db-error' };
  return { ok: true, inserted: result.inserted };
}

// ── SubmitHub per-song / per-artist stat stores (migration 021) ──────────────
//
// These are the per-SONG and per-ARTIST analog of the per-(curator,track) pitch
// ledger. They hold aggregates that have no place on a pitch_submissions row:
// the Spotify Popularity Score (Results tab), per-song credits/refunds/approval
// rate/genres (Campaigns tab), the song-list counts, and the My Artists roll-ups.
// Only the SubmitHub sync-import path writes them today (platformKey='submithub').
//
// LATEST-WINS, NEVER-CLOBBER-WITH-NULL: a re-capture UPDATEs in place, and each
// numeric column uses COALESCE(excluded.col, col) so a partial capture (the user
// only opened one tab) fills just that tab's columns and leaves the rest intact
// rather than nulling out facts from an earlier, fuller capture.

/**
 * Upsert one per-song SubmitHub stat row. Keyed by (accountId, platformKey, slug).
 * Returns { ok:true, inserted } or null when SQLite is unavailable / a required
 * argument is missing.
 *
 * @param {object} opts
 * @param {string}  opts.accountId   (required)
 * @param {string}  opts.platformKey (required, e.g. 'submithub')
 * @param {string}  opts.slug        (required, the SubmitHub song slug)
 * @param {string} [opts.trackTitle]
 * @param {string} [opts.artistName]
 * @param {number} [opts.popularityScore]
 * @param {number} [opts.popularityThreshold]
 * @param {number} [opts.totalCredits]
 * @param {number} [opts.refundedCredits]
 * @param {number} [opts.approvedCount]
 * @param {number} [opts.approvalPct]
 * @param {number} [opts.recipients]
 * @param {number} [opts.responses]
 * @param {number} [opts.shared]
 * @param {string[]} [opts.genres]
 * @param {string} [opts.capturedAt]
 * @param {string} [opts.source]      (default 'passive')
 * @param {object} [opts.payload]
 */
function upsertPitchSongStats({
  accountId,
  platformKey,
  slug,
  trackTitle = null,
  artistName = null,
  popularityScore = null,
  popularityThreshold = null,
  totalCredits = null,
  refundedCredits = null,
  approvedCount = null,
  approvalPct = null,
  recipients = null,
  responses = null,
  shared = null,
  genres = null,
  capturedAt = null,
  source = 'passive',
  payload = {},
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !slug) return null;

  const genresJson = jsonStringify(Array.isArray(genres) ? genres : []);
  const existing = db.prepare(
    'SELECT id FROM pitch_song_stats WHERE account_id = ? AND platform_key = ? AND slug = ? LIMIT 1'
  ).get(accountId, platformKey, slug);

  db.prepare(`
    INSERT INTO pitch_song_stats
      (account_id, platform_key, slug, track_title, artist_name, popularity_score,
       popularity_threshold, total_credits, refunded_credits, approved_count,
       approval_pct, recipients, responses, shared, genres_json, captured_at,
       source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, slug) DO UPDATE SET
      track_title          = COALESCE(excluded.track_title, track_title),
      artist_name          = COALESCE(excluded.artist_name, artist_name),
      popularity_score     = COALESCE(excluded.popularity_score, popularity_score),
      popularity_threshold = COALESCE(excluded.popularity_threshold, popularity_threshold),
      total_credits        = COALESCE(excluded.total_credits, total_credits),
      refunded_credits     = COALESCE(excluded.refunded_credits, refunded_credits),
      approved_count       = COALESCE(excluded.approved_count, approved_count),
      approval_pct         = COALESCE(excluded.approval_pct, approval_pct),
      recipients           = COALESCE(excluded.recipients, recipients),
      responses            = COALESCE(excluded.responses, responses),
      shared               = COALESCE(excluded.shared, shared),
      genres_json          = CASE WHEN excluded.genres_json = '[]' THEN genres_json ELSE excluded.genres_json END,
      captured_at          = COALESCE(excluded.captured_at, captured_at),
      source               = excluded.source,
      payload_json         = excluded.payload_json
  `).run(
    accountId, platformKey, slug, trackTitle, artistName, popularityScore,
    popularityThreshold, totalCredits, refundedCredits, approvedCount,
    approvalPct, recipients, responses, shared, genresJson, capturedAt,
    source, jsonStringify(payload)
  );

  return { ok: true, inserted: !existing };
}

/**
 * Upsert one per-artist SubmitHub roll-up. Keyed by (accountId, platformKey,
 * artistName). Same latest-wins / never-clobber-with-null rules as song stats.
 *
 * @param {object} opts
 * @param {string}  opts.accountId   (required)
 * @param {string}  opts.platformKey (required)
 * @param {string}  opts.artistName  (required)
 * @param {number} [opts.songs]
 * @param {number} [opts.approved]
 * @param {number} [opts.approvalPct]
 * @param {number} [opts.spentPremium]
 * @param {number} [opts.spentStandard]
 * @param {string} [opts.capturedAt]
 * @param {string} [opts.source]
 * @param {object} [opts.payload]
 */
function upsertPitchArtistStats({
  accountId,
  platformKey,
  artistName,
  songs = null,
  approved = null,
  approvalPct = null,
  spentPremium = null,
  spentStandard = null,
  capturedAt = null,
  source = 'passive',
  payload = {},
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !artistName) return null;

  const existing = db.prepare(
    'SELECT id FROM pitch_artist_stats WHERE account_id = ? AND platform_key = ? AND artist_name = ? LIMIT 1'
  ).get(accountId, platformKey, artistName);

  db.prepare(`
    INSERT INTO pitch_artist_stats
      (account_id, platform_key, artist_name, songs_count, approved_count,
       approval_pct, spent_premium, spent_standard, captured_at, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, artist_name) DO UPDATE SET
      songs_count    = COALESCE(excluded.songs_count, songs_count),
      approved_count = COALESCE(excluded.approved_count, approved_count),
      approval_pct   = COALESCE(excluded.approval_pct, approval_pct),
      spent_premium  = COALESCE(excluded.spent_premium, spent_premium),
      spent_standard = COALESCE(excluded.spent_standard, spent_standard),
      captured_at    = COALESCE(excluded.captured_at, captured_at),
      source         = excluded.source,
      payload_json   = excluded.payload_json
  `).run(
    accountId, platformKey, artistName, songs, approved, approvalPct,
    spentPremium, spentStandard, capturedAt, source, jsonStringify(payload)
  );

  return { ok: true, inserted: !existing };
}

/** Read all per-song stats for an account/platform (test + future read-model hook). */
function getPitchSongStats({ accountId, platformKey = 'submithub' } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return [];
  return db.prepare(
    'SELECT * FROM pitch_song_stats WHERE account_id = ? AND platform_key = ? ORDER BY slug ASC'
  ).all(accountId, platformKey);
}

/** Read all per-artist roll-ups for an account/platform. */
function getPitchArtistStats({ accountId, platformKey = 'submithub' } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return [];
  return db.prepare(
    'SELECT * FROM pitch_artist_stats WHERE account_id = ? AND platform_key = ? ORDER BY artist_name ASC'
  ).all(accountId, platformKey);
}

module.exports = {
  upsertPitchSubmission,
  upsertPitchBandStats,
  recordPitchStatusEvent,
  countExistingPitches,
  acknowledgePitchEvents,
  acknowledgeAllPitchEvents,
  updatePitchStatus,
  addPitchSubmission,
  upsertPitchSongStats,
  upsertPitchArtistStats,
  getPitchSongStats,
  getPitchArtistStats,
  findPitchTwinTarget,
  // Exported test-only (same convention as csv-import/parsers/pandora.js's
  // parsePandoraDate): W8's TZ-independence fix needs to be exercised in
  // isolation, in a child process under different TZ env vars, without going
  // through the full upsertPitchSubmission + SQLite path.
  _normalizePitchDate,
};
