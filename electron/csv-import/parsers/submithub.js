'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// SubmitHub CSV parser — WU-B10
// ─────────────────────────────────────────────────────────────────────────────
// Header fingerprint (verbatim from SubmitHub ACTIVITY tab → "CSV ↓"):
//   Song,Outlet,Outlet type,country,Action,timestamp,Feedback,Listen time
//
// Field mapping (Track-B §4.9 + submithub.md §8):
//   Song        → track_title       (UNIQUE key part)
//   Outlet      → curator_name      (UNIQUE key part)
//   Outlet type → pitch_type        (_normalizePitchType)
//   Action      → status            (normalizePitchStatus('submithub', …))
//   timestamp   → date_resolved     ISO-normalized ("Oct 03, 2025" OR ISO already)
//   Feedback    → feedback
//   country     → payload_json.country    (no new column — §4.9 schema decision)
//   Listen time → payload_json.listen_time (no new column — §4.9 schema decision)
//
//   date_pitched  = '' sentinel  (CSV has no send date; NOT NULL so UNIQUE key
//                                 dedups under SQLite NULL semantics — D-SubmitHub)
//   playlist_name = '' sentinel  (CSV has no placement detail — D-SubmitHub)
//   source        = 'csv'        (pinned pitch_submissions literal — §3.2)
// ─────────────────────────────────────────────────────────────────────────────

// The exact header columns that must ALL be present (case-insensitive, trimmed).
// This is the auto-detect fingerprint for the SubmitHub pitching branch.
const REQUIRED_HEADERS = new Set([
  'song',
  'outlet',
  'outlet type',
  'country',
  'action',
  'timestamp',
  'feedback',
  'listen time',
]);

/**
 * Test whether parsed CSV headers match the SubmitHub export fingerprint.
 * @param {string[]} headers  Raw header strings from parseCsvObjects.
 * @returns {boolean}
 */
function isSubmitHubCsv(headers) {
  const normalized = new Set(headers.map(h => String(h).toLowerCase().trim()));
  for (const required of REQUIRED_HEADERS) {
    if (!normalized.has(required)) return false;
  }
  return true;
}

// ── Status normalization (mirrors extension/shared/contract.js:577-603) ─────
// Inlined here so the parser has NO extension/ dependency at all; the logic
// is the same single-switch pattern. 'csv' is a standalone import, not DOM.
function normalizePitchStatus(rawStatus) {
  const s = (rawStatus || '').trim().toLowerCase();
  if (s === 'accepted' || s === 'approved') return 'accepted';
  if (s === 'declined' || s === 'rejected') return 'rejected';
  return 'pending';
}

// ── Pitch type normalization (mirrors extension/collectors/submithub.js:98-104)
function _normalizePitchType(rawType) {
  const t = (rawType || '').toLowerCase();
  if (t.includes('playlist')) return 'playlist';
  if (t.includes('blog'))     return 'blog';
  if (t.includes('radio'))    return 'radio';
  return 'other';
}

// ── Date normalization ───────────────────────────────────────────────────────
// The DOM collector stored raw strings like "Oct 03, 2025". The CSV export
// may emit ISO 8601 (e.g. "2025-10-03T14:30:00Z") or the same human-readable
// shape. Normalize to "YYYY-MM-DD" in both cases; return null for unparseable.
const MONTH_MAP = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

function _normalizeDateResolved(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // Already looks like YYYY-MM-DD (or ISO datetime starting with YYYY-MM-DD).
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return s.slice(0, 10);
  }

  // "Oct 03, 2025" → 2025-10-03
  // Also handles "October 03, 2025" or "Oct 3, 2025" (no leading zero).
  const mLong = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2})[,\s]+(\d{4})/);
  if (mLong) {
    const mon = MONTH_MAP[mLong[1].toLowerCase().slice(0, 3)];
    if (mon) {
      const day = String(mLong[2]).padStart(2, '0');
      return `${mLong[3]}-${mon}-${day}`;
    }
  }

  // "03 Oct 2025" or "3 October 2025"
  const mDMY = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/);
  if (mDMY) {
    const mon = MONTH_MAP[mDMY[2].toLowerCase().slice(0, 3)];
    if (mon) {
      const day = String(mDMY[1]).padStart(2, '0');
      return `${mDMY[3]}-${mon}-${day}`;
    }
  }

  // Fallback: try the JS Date parser and reformat.
  // Use local-time getters (not UTC) because Date constructor parses ambiguous
  // numeric strings like "3/21/2025" as local midnight, so UTC extraction would
  // return the previous calendar day on negative-UTC-offset machines.
  const d = new Date(s);
  if (!isNaN(d.getTime())) {
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dy = String(d.getDate()).padStart(2, '0');
    return `${y}-${mo}-${dy}`;
  }

  return null;
}

/**
 * Parse a SubmitHub CSV export into an array of pitch-submission objects
 * ready for upsertPitchSubmission.
 *
 * @param {Record<string, string>[]} rows  Parsed CSV rows (keyed by lowercased header).
 * @returns {{ submissions: object[], errors: string[] }}
 *   submissions — one object per valid row; malformed rows are skipped (logged in errors).
 *   errors      — one entry per skipped row (non-fatal; parsing continues).
 */
function parseSubmitHubCsv(rows) {
  const submissions = [];
  const errors = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];

    // Normalize header keys to lower-case so either casing in the parsed object works.
    const r = {};
    for (const [k, v] of Object.entries(row)) {
      r[k.toLowerCase().trim()] = v;
    }

    const trackTitle = (r['song'] || '').trim();
    const curatorName = (r['outlet'] || '').trim();

    // A row without a song title AND without a curator name is not useful; skip it.
    if (!trackTitle && !curatorName) {
      errors.push(`Row ${i + 1}: skipped — Song and Outlet both empty`);
      continue;
    }

    const rawStatus = (r['action'] || '').trim();
    const status = normalizePitchStatus(rawStatus);

    const rawType = (r['outlet type'] || '').trim();
    const pitchType = _normalizePitchType(rawType);

    const rawDate = (r['timestamp'] || '').trim();
    const dateResolved = _normalizeDateResolved(rawDate);

    const feedback = (r['feedback'] || '').trim() || null;

    // country + listen_time go into payload_json, never new columns (§4.9).
    const country = (r['country'] || '').trim() || null;
    const listenTime = (r['listen time'] || '').trim() || null;

    const payload = {};
    if (country !== null) payload.country = country;
    if (listenTime !== null) payload.listen_time = listenTime;

    submissions.push({
      platformKey: 'submithub',
      trackTitle:  trackTitle || null,
      curatorName: curatorName || null,
      curatorEmail: null,
      pitchType,
      status,
      feedback,
      dateResolved,
      // '' sentinel: CSV has no send date; NOT NULL prevents SQLite from treating
      // NULL as distinct in the UNIQUE key and duplicating on every re-import.
      datePitched:  '',
      // '' sentinel: CSV has no playlist detail; same SQLite NULL-dedup trap.
      playlistName: '',
      playlistUrl:   null,
      playlistSaves: null,
      credits:       null,
      commentLink:   null,
      source:        'csv',
      payload,
    });
  }

  return { submissions, errors };
}

module.exports = { isSubmitHubCsv, parseSubmitHubCsv, _normalizeDateResolved, normalizePitchStatus, _normalizePitchType };
