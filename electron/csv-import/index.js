'use strict';

// CSV import orchestrator (3.5 rewrite S4).
//
// buildPreview(accountId, filePath, opts):
//   Reads + parses filePath, auto-detects service/format, diffs against
//   existing DB state, stages a token for later commit. Returns:
//   { ok: true, detected: {service, format}, preview: {newReleases, newPoints,
//     newSnapshots, noops, errors, alreadyImported, totalRows, dateRange?},
//     token: string|null }
//   If the file was already imported (by hash), all rows land in noops,
//   token is null (commit would be a no-op).
//
// commitImport(accountId, token, opts):
//   Applies a staged token. Called from ipc-handlers inside withLock(LOCK_RELEASES).
//   Returns { ok: true, imported: number, skipped: number, errors: [] }.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { parseCsvObjects } = require('./csv-parse');
const { detectFromHeaders, refineSpotifySongsFormat } = require('./detect');
const { parseAudienceTimeline, parseSongs: parseSpotifySongs } = require('./parsers/spotify');
const { parseSongs: parseAppleSongs } = require('./parsers/apple');
const { parseSongs: parseYoutubeSongs } = require('./parsers/youtube');
const { parseSongs: parseAmazonSongs } = require('./parsers/amazon');
const { parseArtistMetrics: parsePandoraArtistMetrics, parseYear: parsePandoraYear } = require('./parsers/pandora');
const { isSubmitHubCsv, parseSubmitHubCsv } = require('./parsers/submithub');

const {
  upsertRelease,
  upsertReleaseMetricPoint,
  insertStreamImport,
  findStreamImportByHash,
  buildReleaseKey,
  isReleaseTombstoned,
} = require('../v2/write-models/releases');
const { upsertDailySnapshot } = require('../v2/write-models/snapshots');
const { upsertPitchSubmission } = require('../v2/write-models/pitches');
const { findPitchingImportByHash, insertPitchingImport } = require('../store/pitching-ledger-store');
const { getDbSafe } = require('../v2/db/helpers/db-safe');
const { withTransaction } = require('../v2/db');
const { toDateKey } = require('../v2/db/helpers/timestamps');
const { recordConnectionCapture } = require('../v2/write-models/connection-freshness');

// Record a connection-freshness heartbeat for a committed CSV import. Mirrors
// sync-import's _recordCommitFreshness: rowCount is the imported+updated count
// the outcome is derived from (an 'empty' beat always carries rowCount 0 — do
// NOT fall back to `skipped`). Never-throws via recordConnectionCapture itself.
function _recordImportFreshness({ accountId, platformKey, sourceTier, imported, updated, skipped, errors }) {
  if (!platformKey) return;
  const rowCount = Number(imported || 0) + Number(updated || 0);
  const captureOutcome = errors && errors.length && rowCount === 0
    ? 'error'
    : (rowCount > 0 ? 'ok' : 'empty');
  recordConnectionCapture({
    accountId,
    platformKey,
    sourceTier,
    sourceOrigin: 'imported',
    captureOutcome,
    rowCount,
  });
}

// ---- Token store (in-process, per-session) ---------------------------------
// Maps token → staged import payload. Tokens expire after 1 hour.
const PENDING = new Map();
const TOKEN_TTL_MS = 60 * 60 * 1000;

function storeToken(payload) {
  const token = crypto.randomUUID();
  PENDING.set(token, { ...payload, expiresAt: Date.now() + TOKEN_TTL_MS });
  return token;
}

function resolveToken(token) {
  if (!token) return null;
  const entry = PENDING.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    PENDING.delete(token);
    return null;
  }
  return entry;
}

// ---- Helpers ---------------------------------------------------------------

function nowIso() {
  return new Date().toISOString();
}

function todayDate(now = new Date()) {
  // LOCAL date key (matches the scraper's daily_snapshots.snapshot_date, built by
  // toDateKey). The old toISOString().slice(0,10) produced a UTC date, so a
  // negative-UTC-offset evening import landed on TOMORROW's date — double-counting
  // / failing to dedup against the same-evening scraped snapshot, and skewing
  // weekly deltas by a day.
  return toDateKey(now);
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// ---- IMP-9: encoding-honest file read --------------------------------------
// CSVs used to be decoded unconditionally as UTF-8. A Windows-1252 export
// (Excel's default "CSV" save, and several DAW/analytics tools) carries high
// bytes (curly quotes, en/em dashes, accented letters) that are NOT valid
// UTF-8 byte sequences. A permissive UTF-8 decode silently substitutes the
// Unicode replacement character (U+FFFD) for each one instead of erroring, so
// a title containing e.g. Windows-1252 0xE9 ("e" with an acute accent) decodes
// to a garbled replacement-character string instead of the real letter — a
// DIFFERENT normalized release key than the correct title, so re-importing
// the same catalog creates a duplicate release with no error anywhere.
//
// TextDecoder('utf-8', {fatal:true}) throws on the first invalid byte instead
// of substituting, so it doubles as a reliable "is this really UTF-8" check.
// On failure we fall back to Windows-1252: identical to Latin-1 (a direct
// byte-to-code-point mapping) except for the 0x80-0x9F range, which Windows
// remaps to typographic characters — exactly what an Excel export carries.
// No external dependency: the table below is the entire divergence from
// Latin-1 (Node's built-in 'latin1' decode already handles every other byte).
const WIN1252_HIGH = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…',
  0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8A: 'Š',
  0x8B: '‹', 0x8C: 'Œ', 0x8E: 'Ž', 0x91: '‘', 0x92: '’',
  0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—',
  0x98: '˜', 0x99: '™', 0x9A: 'š', 0x9B: '›', 0x9C: 'œ',
  0x9E: 'ž', 0x9F: 'Ÿ',
};
function _decodeWindows1252(buf) {
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    out += (WIN1252_HIGH[b] !== undefined) ? WIN1252_HIGH[b] : String.fromCharCode(b);
  }
  return out;
}
function readCsvText(filePath) {
  let buf = fs.readFileSync(filePath);
  // A UTF-8 BOM unambiguously marks the encoding — strip it BEFORE either
  // decode attempt. Otherwise, if a later byte forces the CP1252 fallback,
  // the three raw BOM bytes (EF BB BF) get individually mis-decoded as three
  // garbage Latin-1 characters glued onto the first header cell instead of
  // being recognised as the BOM they are.
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    buf = buf.subarray(3);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (_) {
    return _decodeWindows1252(buf);
  }
}

// ---- Amazon / Pandora-Year filename date parsing ---------------------------
// captured_at is the "as of when uploaded" date. For Amazon Top Songs and the
// Pandora Year export, that date is encoded in the FILENAME, not in any row, so
// we parse it deterministically. Falls back to today when absent so an import
// never crashes on an unexpected name.

const MONTH_ABBR = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

// Amazon `…Top_Songs_MMDDYYYY_MMDDYYYY.csv` → { start, end, spanDays } using the
// WINDOW-END (second date) as the as-of date. Returns null if no date pair found.
function parseAmazonWindow(filePath) {
  const name = path.basename(String(filePath || ''));
  const m = name.match(/(\d{2})(\d{2})(\d{4})_(\d{2})(\d{2})(\d{4})/);
  if (!m) return null;
  const start = `${m[3]}-${m[1]}-${m[2]}`; // YYYY-MM-DD
  const end = `${m[6]}-${m[4]}-${m[5]}`;
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const spanDays = (isNaN(startMs) || isNaN(endMs)) ? null
    : Math.round((endMs - startMs) / (24 * 60 * 60 * 1000));
  return { start, end, spanDays };
}

// A "short window" (a DELTA file, e.g. ~7 days) vs a cumulative all-time export.
// Threshold: a window spanning 31 days or fewer is treated as a delta to be
// reconciled onto the latest cumulative point; anything wider (or unknown) is
// stored as the cumulative value directly.
const AMAZON_DELTA_MAX_DAYS = 31;
function isAmazonShortWindow(window) {
  return !!(window && window.spanDays != null && window.spanDays <= AMAZON_DELTA_MAX_DAYS);
}

// Pandora Year `… Jun 01, 2026.csv` → YYYY-MM-DD (the export date). Null if absent.
function parsePandoraYearDate(filePath) {
  const name = path.basename(String(filePath || ''));
  const m = name.match(/\b([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (!m) return null;
  const mon = MONTH_ABBR[m[1].toLowerCase()];
  if (!mon) return null;
  return `${m[3]}-${mon}-${String(m[2]).padStart(2, '0')}`;
}

// Precise per-release preview counts for a per-release-points import (Spotify
// songs / Apple / YouTube). Shared by all three branches so the count rule lives
// once. Returns:
//   newReleases   — distinct release keys not already in the DB.
//   newPoints     — metric points that will be INSERTED (no existing row for that
//                   release + platform + day).
//   updatedPoints — metric points that will OVERWRITE an existing same-day row
//                   (replace mode; a corrected re-import).
// The old `metricPoints.length - COUNT(existing today)` formula conflated the
// new-vs-existing release cohorts and could report 0 new points while the commit
// inserted some; this resolves each point to its release and checks per point.
function previewReleaseImport(db, accountId, releases, metricPoints, platformKey, capturedDate) {
  const existingKeys = new Map(); // canonical_key -> release id
  if (db && releases.length) {
    const rows = db.prepare(
      'SELECT id, canonical_key FROM releases WHERE account_id = ?'
    ).all(accountId);
    for (const r of rows) existingKeys.set(r.canonical_key, r.id);
  }

  // New releases = distinct keys not already present (parser already de-dupes,
  // so the seen-set is belt-and-suspenders).
  const seen = new Set();
  let newReleases = 0;
  for (const r of releases) {
    const key = buildReleaseKey({ title: r.title });
    if (existingKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    newReleases++;
  }

  // Which existing releases already have a point for this platform + day?
  const existingPointReleaseIds = new Set();
  const existingIds = Array.from(existingKeys.values());
  if (db && existingIds.length) {
    const placeholders = existingIds.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT DISTINCT release_id FROM release_metric_points
        WHERE release_id IN (${placeholders}) AND platform_key = ? AND captured_at = ?`
    ).all(...existingIds, platformKey, capturedDate);
    for (const row of rows) existingPointReleaseIds.add(row.release_id);
  }

  let newPoints = 0;
  let updatedPoints = 0;
  for (const mp of metricPoints) {
    const id = existingKeys.get(buildReleaseKey({ title: mp.releaseTitle }));
    if (id && existingPointReleaseIds.has(id)) updatedPoints++;
    else newPoints++;
  }

  return { newReleases, newPoints, updatedPoints };
}

// Amazon short-window reconciliation. A short-window Top Songs file carries the
// DELTA streams earned in that window, not a cumulative total. To keep the
// time-series cumulative (so all-time and weekly uploads mix cleanly and weekly
// deltas come purely from differencing), we turn each delta into a cumulative
// point at the window-end date: cumulative = (latest prior cumulative Amazon
// point for that release, strictly BEFORE the window-end) + delta. A release with
// no prior Amazon point reconciles to the delta itself (first-ever import = the
// window's streams). Mutates metricPoints[].streams in place. No-op without a DB.
// @param {string[]} [warnings]  Optional sink for IMP-8 out-of-order warnings.
function reconcileAmazonDelta(db, accountId, metricPoints, capturedDate, warnings) {
  if (!db) return;
  // Map release canonical_key → release id (existing releases only).
  const keyToId = new Map();
  const rows = db.prepare('SELECT id, canonical_key FROM releases WHERE account_id = ?').all(accountId);
  for (const r of rows) keyToId.set(r.canonical_key, r.id);

  for (const mp of metricPoints) {
    const delta = mp.streams;
    if (delta == null) continue;
    const id = keyToId.get(buildReleaseKey({ title: mp.releaseTitle }));
    let prior = 0;
    if (id) {
      // IMP-8: a point on or after THIS window's end already existing means
      // this delta file is arriving OUT OF ORDER — a later cumulative was
      // already committed before this earlier window's delta showed up.
      // Blindly adding the delta onto the latest strictly-earlier point would
      // produce a plausible-looking number for THIS point while leaving that
      // later, already-committed point silently STALE (it never re-adds this
      // delta — the exact "never re-reconciles the later points it
      // invalidates" bug). Refuse the silent guess instead: this point's
      // streams is left unwritten and the reason is reported, rather than
      // inventing a cumulative number that disagrees with a later point in
      // its own series.
      const laterRow = db.prepare(
        `SELECT captured_at FROM release_metric_points
          WHERE release_id = ? AND platform_key = 'amazon' AND captured_at >= ?
          ORDER BY captured_at ASC LIMIT 1`
      ).get(id, capturedDate);
      if (laterRow) {
        if (warnings) {
          warnings.push(
            `"${mp.releaseTitle}" (amazon): a later point already exists on ${laterRow.captured_at}, on or ` +
            `after this window's end (${capturedDate}) — reconciling this delta would leave that later ` +
            'cumulative stale. Streams was not written for this window; import Amazon files in window ' +
            'order (oldest window first) to keep the cumulative series correct.'
          );
        }
        mp.streams = null;
        continue;
      }
      const row = db.prepare(
        `SELECT streams FROM release_metric_points
          WHERE release_id = ? AND platform_key = 'amazon' AND captured_at < ?
          ORDER BY captured_at DESC LIMIT 1`
      ).get(id, capturedDate);
      if (row && row.streams != null) prior = row.streams;
    }
    mp.streams = prior + delta;
  }
}

// ---- Preview ---------------------------------------------------------------

/**
 * Build a preview diff for the CSV at filePath (no DB writes).
 * @param {string} accountId
 * @param {string} filePath
 * @param {object} [opts]  { service?: string, format?: string }
 * @returns {{ ok: true, detected: object, preview: object, token: string|null }}
 */
function buildPreview(accountId, filePath, opts) {
  // 1. Read + hash. IMP-9: readCsvText detects and corrects a Windows-1252
  // export instead of silently mangling it via a permissive UTF-8 decode.
  let fileContent;
  try {
    fileContent = readCsvText(filePath);
  } catch (err) {
    return { ok: false, error: `Cannot read file: ${err.message}` };
  }
  let hash = crypto.createHash('sha256').update(fileContent).digest('hex');

  // 2. Parse CSV up front. We need the headers to classify the file (SubmitHub
  // pitching vs. streaming) BEFORE consulting any hash ledger — the two paths
  // use DIFFERENT ledgers (pitching-ledger vs. stream_imports), so the
  // file-type fingerprint must decide which ledger the hash check applies to.
  // IMP-6: rowErrors names every row whose cell count didn't match the header
  // (a comma-shifted / malformed row) — folded into each branch's `errors`
  // below so it is reported instead of silently accepted.
  const { headers, rows, rowErrors: csvRowErrors } = parseCsvObjects(fileContent);
  if (!headers.length) {
    return {
      ok: true,
      detected: { service: null, format: null },
      preview: {
        newReleases: 0, newPoints: 0, newSnapshots: 0, noops: 0,
        errors: ['File is empty or has no headers'], alreadyImported: false, totalRows: 0,
      },
      token: null,
    };
  }

  // 2b. SubmitHub pitching CSV — detected via its own header fingerprint BEFORE
  // the streaming hash check. Uses a separate pitching-ledger for file_hash
  // backstop (NOT stream_imports) and commits via upsertPitchSubmission (NOT
  // the streaming commitImport). Returns early so the streaming hash check and
  // branches below are never reached for a pitching file — a SubmitHub file
  // whose hash happens to collide with a stream_imports row must NOT be
  // misclassified as an already-imported streaming file.
  if (isSubmitHubCsv(headers)) {
    const alreadyImported = findPitchingImportByHash({ accountId, fileHash: hash });
    if (alreadyImported) {
      return {
        ok: true,
        detected: { service: 'submithub', format: 'pitching' },
        preview: {
          newRows: 0, noops: rows.length, errors: [],
          alreadyImported: true, totalRows: rows.length,
        },
        token: null,
      };
    }

    const { submissions, errors: parseErrors } = parseSubmitHubCsv(rows);
    const token = storeToken({
      accountId,
      fileHash: hash,
      service: 'submithub',
      format: 'pitching',
      data: { submissions },
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'submithub', format: 'pitching' },
      preview: {
        newRows: submissions.length, noops: 0,
        errors: parseErrors, alreadyImported: false,
        totalRows: rows.length,
      },
      token,
    };
  }

  // 2c. IMP-20: Amazon short-window disambiguation, BEFORE the hash-based
  // idempotency check below. A short-window Amazon export carries the DELTA
  // streams earned in that window, not a cumulative total — two DIFFERENT
  // weeks can legitimately have byte-identical content (the same song earned
  // the same number of streams both weeks), and content-hash dedup cannot
  // tell that apart from a genuine re-upload of the SAME file. The stream_imports
  // ledger also carries a hard UNIQUE(account_id, file_hash) constraint, so this
  // has to be solved at the hash itself: fold the filename's window-end date
  // into the hash for a detected short-window Amazon file specifically. Every
  // other format's hash (and every existing ledger row) is untouched.
  {
    const preDetected = detectFromHeaders(headers);
    const preService = (opts && opts.service) || preDetected.service;
    if (preService === 'amazon') {
      const window = parseAmazonWindow(filePath);
      if (isAmazonShortWindow(window)) {
        hash = crypto.createHash('sha256')
          .update(`${fileContent}|amazon-window:${window.end}`).digest('hex');
      }
    }
  }

  // 3. Streaming idempotency check (file_hash short-circuit). Only reached for
  // NON-SubmitHub files — the SubmitHub branch above has already returned for
  // pitching files, so a SubmitHub hash that happens to collide with a
  // stream_imports row can never short-circuit here as an already-imported
  // streaming file.
  const existingImport = findStreamImportByHash({ accountId, fileHash: hash });
  if (existingImport) {
    const detected = detectFromHeaders(headers);
    return {
      ok: true,
      detected,
      preview: {
        newReleases: 0, newPoints: 0, newSnapshots: 0,
        noops: rows.length, errors: [], alreadyImported: true,
        totalRows: rows.length,
      },
      token: null,
    };
  }

  // 4. Detect service + format. A caller-supplied service/format (the user
  // explicitly picking "Apple Music" in the modal) OVERRIDES auto-detection,
  // and `detected` reflects that effective choice so the UI labels it correctly.
  const autoDetected = detectFromHeaders(headers);
  const service = (opts && opts.service) || autoDetected.service;
  const formatBase = (opts && opts.format) || autoDetected.format;
  const detected = { service: service || null, format: formatBase || null };

  if (!service) {
    return {
      ok: true,
      detected,
      preview: {
        newReleases: 0, newPoints: 0, newSnapshots: 0, noops: 0,
        errors: ['Could not detect CSV service. Supported: Spotify, Apple Music, Amazon Music, Pandora, YouTube Music.'],
        alreadyImported: false, totalRows: rows.length,
      },
      token: null,
    };
  }

  // Spotify, Apple, YouTube, Amazon, and Pandora are implemented. Any other
  // detected service is still a stub.
  const SUPPORTED = new Set(['spotify', 'apple', 'youtube', 'amazon', 'pandora']);
  if (!SUPPORTED.has(service)) {
    return {
      ok: true,
      detected,
      preview: {
        newReleases: 0, newPoints: 0, newSnapshots: 0, noops: 0,
        errors: [`${capitalize(service)} import is not yet supported.`],
        alreadyImported: false, totalRows: rows.length,
      },
      token: null,
    };
  }

  // 5-apple. Apple Music catalog ("songs") export. Returns early so the
  // Spotify-format branches below are only reached for service === 'spotify'.
  if (service === 'apple') {
    const capturedDate = todayDate();
    const { releases, metricPoints, errors } = parseAppleSongs(rows, capturedDate);
    if (csvRowErrors.length) errors.push(...csvRowErrors);

    const db = getDbSafe();
    const { newReleases, newPoints, updatedPoints } =
      previewReleaseImport(db, accountId, releases, metricPoints, 'applemusic', capturedDate);

    const token = storeToken({
      accountId, fileHash: hash,
      service: 'apple', format: 'songs',
      data: { releases, metricPoints },
      capturedAt: capturedDate,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'apple', format: 'songs' },
      preview: {
        newReleases, newPoints, newSnapshots: 0,
        updatedPoints, noops: 0, errors, alreadyImported: false,
        totalRows: rows.length,
      },
      token,
    };
  }

  // 5-youtube. YouTube Studio "Table data.csv" (per-video) export. Mirrors the
  // Apple branch: parse → diff against release_metric_points on platform_key
  // 'youtube' at today's date → stage a token. Returns early so the Spotify
  // branches below are only reached for service === 'spotify'.
  if (service === 'youtube') {
    const capturedDate = todayDate();
    const { releases, metricPoints, errors } = parseYoutubeSongs(rows, capturedDate);
    if (csvRowErrors.length) errors.push(...csvRowErrors);

    const db = getDbSafe();
    const { newReleases, newPoints, updatedPoints } =
      previewReleaseImport(db, accountId, releases, metricPoints, 'youtube', capturedDate);

    const token = storeToken({
      accountId, fileHash: hash,
      service: 'youtube', format: 'songs',
      data: { releases, metricPoints },
      capturedAt: capturedDate,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'youtube', format: 'songs' },
      preview: {
        newReleases, newPoints, newSnapshots: 0,
        updatedPoints, noops: 0, errors, alreadyImported: false,
        totalRows: rows.length,
      },
      token,
    };
  }

  // 5-amazon. Amazon Music "Top Songs" export → release_metric_points on
  // platform_key 'amazon'. captured_at = the filename window-END date (as-of
  // model), falling back to today. A SHORT window (≤31 days) is a DELTA.
  //
  // RECONCILIATION TIMING: the delta→cumulative reconciliation runs at COMMIT
  // time (inside withTransaction, under LOCK_RELEASES), NOT here at preview time.
  // This is deliberate: if the user previews file A and file B before committing
  // either, a preview-time reconcile reads the same prior cumulative for both and
  // bakes a stale value into B's staged token. Commit-time reconcile reads the
  // latest committed point (including A's freshly written one) and computes the
  // correct cumulative. See commitImport, needsAmazonReconcile branch.
  //
  // For the PREVIEW DISPLAY we still compute the reconciled estimate so the user
  // sees a meaningful number in the modal. We reconcile a COPY of metricPoints so
  // the raw (unreconciled) values remain in the staged token.
  if (service === 'amazon') {
    const window = parseAmazonWindow(filePath);
    const capturedDate = (window && window.end) || todayDate();
    const shortWindow = isAmazonShortWindow(window);

    const { releases, metricPoints, errors } = parseAmazonSongs(rows, capturedDate);
    if (csvRowErrors.length) errors.push(...csvRowErrors);
    // IMP-7: whether Streams is a cumulative total or a delta is decided
    // SOLELY from the filename's date-window pair — there is no signal in the
    // file content either way. On any rename (e.g. a browser's automatic
    // "Top_Songs_MMDDYYYY_MMDDYYYY (1).csv" collision suffix) the filename
    // stops matching and this used to fall back to "cumulative, dated today"
    // with NOTHING telling the user that guess was made. The conservative
    // fallback is unchanged (treat it as the wide/cumulative case, since that
    // is safer than guessing "delta") — what changes is that the guess is now
    // disclosed instead of silent.
    if (!window) {
      errors.push(
        `Could not read a date window from the filename "${path.basename(filePath)}" ` +
        '(expected Amazon\'s Top_Songs_MMDDYYYY_MMDDYYYY.csv pattern). Streams was treated as a ' +
        'CUMULATIVE lifetime total dated today — if this file is actually a short window ' +
        '(for example a renamed duplicate download), re-download it with its original filename ' +
        'and re-import so the window can be read correctly.'
      );
    }

    const db = getDbSafe();

    // Build a shallow copy of metricPoints for the preview display so that
    // reconcileAmazonDelta's in-place mutation of .streams does not touch the
    // raw delta values we want to store in the staged token.
    let displayPoints = metricPoints;
    if (shortWindow) {
      displayPoints = metricPoints.map(mp => ({ ...mp }));
      reconcileAmazonDelta(db, accountId, displayPoints, capturedDate, errors);
    }

    const { newReleases, newPoints, updatedPoints } =
      previewReleaseImport(db, accountId, releases, displayPoints, 'amazon', capturedDate);

    // Stage RAW (unreconciled) metricPoints plus the needsAmazonReconcile flag.
    // commitImport will re-reconcile inside the transaction using the latest
    // committed Amazon points — correctly seeing any earlier-committed files.
    const token = storeToken({
      accountId, fileHash: hash,
      service: 'amazon', format: shortWindow ? 'songs-window' : 'songs',
      data: { releases, metricPoints },
      needsAmazonReconcile: shortWindow ? capturedDate : false,
      capturedAt: capturedDate,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'amazon', format: detected.format || 'songs' },
      preview: {
        newReleases, newPoints, newSnapshots: 0,
        updatedPoints, noops: 0, errors, alreadyImported: false,
        totalRows: rows.length,
      },
      token,
    };
  }

  // 5-pandora-year. Pandora Year per-track cumulative → release_metric_points on
  // platform_key 'pandora'. captured_at = the filename export date, fallback today.
  if (service === 'pandora' && formatBase === 'year') {
    const capturedDate = parsePandoraYearDate(filePath) || todayDate();
    const { releases, metricPoints, errors } = parsePandoraYear(rows, capturedDate);
    if (csvRowErrors.length) errors.push(...csvRowErrors);

    const db = getDbSafe();
    const { newReleases, newPoints, updatedPoints } =
      previewReleaseImport(db, accountId, releases, metricPoints, 'pandora', capturedDate);

    const token = storeToken({
      accountId, fileHash: hash,
      service: 'pandora', format: 'year',
      data: { releases, metricPoints },
      capturedAt: capturedDate,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'pandora', format: 'year' },
      preview: {
        newReleases, newPoints, newSnapshots: 0,
        updatedPoints, noops: 0, errors, alreadyImported: false,
        totalRows: rows.length,
      },
      token,
    };
  }

  // 5-pandora-artist-metrics. Pandora artist-level DAILY timeline → daily_snapshots
  // on platform_key 'pandora'. Mirrors the Spotify audience-timeline branch: parse
  // → diff against existing daily_snapshots dates → stage a token. The parser has
  // already trimmed the fabricated trailing all-zero block. captured_at (scraped_at)
  // = import instant; snapshot_date = the row's own calendar date.
  if (service === 'pandora' && formatBase === 'artist-metrics') {
    const capturedAt = nowIso();
    const { snapshots, errors } = parsePandoraArtistMetrics(rows, capturedAt);
    if (csvRowErrors.length) errors.push(...csvRowErrors);

    const db = getDbSafe();
    const existingDates = new Set();
    if (db && snapshots.length) {
      const dates = snapshots.map(s => s.snapshotDate);
      const placeholders = dates.map(() => '?').join(',');
      const existing = db.prepare(
        `SELECT snapshot_date FROM daily_snapshots
         WHERE account_id = ? AND platform_key = 'pandora'
         AND snapshot_date IN (${placeholders})`
      ).all(accountId, ...dates);
      for (const row of existing) existingDates.add(row.snapshot_date);
    }

    const newSnapshotsCount = snapshots.filter(s => !existingDates.has(s.snapshotDate)).length;
    const noopsCount = snapshots.filter(s => existingDates.has(s.snapshotDate)).length;

    const snapshotDates = snapshots.map(s => s.snapshotDate).sort();
    const dateRange = snapshotDates.length ? {
      from: snapshotDates[0],
      to: snapshotDates[snapshotDates.length - 1],
    } : null;

    const token = storeToken({
      accountId, fileHash: hash,
      service: 'pandora', format: 'artist-metrics',
      data: { snapshots },
      capturedAt,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'pandora', format: 'artist-metrics' },
      preview: {
        newReleases: 0, newPoints: 0, newSnapshots: newSnapshotsCount,
        noops: noopsCount, errors, alreadyImported: false,
        totalRows: rows.length, dateRange,
      },
      token,
    };
  }

  // 5a. Spotify audience-timeline
  if (formatBase === 'audience-timeline') {
    const capturedAt = nowIso();
    const { snapshots, errors } = parseAudienceTimeline(rows, capturedAt);
    if (csvRowErrors.length) errors.push(...csvRowErrors);

    const db = getDbSafe();
    const existingDates = new Set();
    if (db && snapshots.length) {
      const dates = snapshots.map(s => s.snapshotDate);
      const placeholders = dates.map(() => '?').join(',');
      const existing = db.prepare(
        `SELECT snapshot_date FROM daily_snapshots
         WHERE account_id = ? AND platform_key = 'spotify'
         AND snapshot_date IN (${placeholders})`
      ).all(accountId, ...dates);
      for (const row of existing) existingDates.add(row.snapshot_date);
    }

    const newSnapshotsCount = snapshots.filter(s => !existingDates.has(s.snapshotDate)).length;
    const noopsCount = snapshots.filter(s => existingDates.has(s.snapshotDate)).length;

    // Use min/max rather than first/last row so unsorted CSVs still report the correct range.
    const snapshotDates = snapshots.map(s => s.snapshotDate).sort();
    const dateRange = snapshotDates.length ? {
      from: snapshotDates[0],
      to: snapshotDates[snapshotDates.length - 1],
    } : null;

    const token = storeToken({
      accountId, fileHash: hash,
      service: 'spotify', format: 'audience-timeline',
      data: { snapshots },
      capturedAt,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'spotify', format: 'audience-timeline' },
      preview: {
        newReleases: 0, newPoints: 0, newSnapshots: newSnapshotsCount,
        noops: noopsCount, errors, alreadyImported: false,
        totalRows: rows.length, dateRange,
      },
      token,
    };
  }

  // 5b. Spotify songs (all-time or 28-day)
  if (formatBase === 'songs') {
    const capturedDate = todayDate();
    const format = refineSpotifySongsFormat(rows);
    const { releases, metricPoints, errors } = parseSpotifySongs(rows, capturedDate, format);
    if (csvRowErrors.length) errors.push(...csvRowErrors);

    const db = getDbSafe();
    const { newReleases, newPoints, updatedPoints } =
      previewReleaseImport(db, accountId, releases, metricPoints, 'spotify', capturedDate);

    const token = storeToken({
      accountId, fileHash: hash,
      service: 'spotify', format,
      data: { releases, metricPoints },
      capturedAt: capturedDate,
      filePath: path.basename(filePath),
    });

    return {
      ok: true,
      detected: { service: 'spotify', format },
      preview: {
        newReleases, newPoints, newSnapshots: 0,
        updatedPoints, noops: 0, errors, alreadyImported: false,
        totalRows: rows.length,
      },
      token,
    };
  }

  // Unrecognized Spotify format
  return {
    ok: true,
    detected,
    preview: {
      newReleases: 0, newPoints: 0, newSnapshots: 0, noops: 0,
      errors: [`Unrecognized Spotify file format.`],
      alreadyImported: false, totalRows: rows.length,
    },
    token: null,
  };
}

// ---- Commit ----------------------------------------------------------------

/**
 * Commit a staged import. Called from ipc-handlers inside withLock(LOCK_RELEASES(accountId)).
 * @param {string} accountId
 * @param {string|null} token
 * @param {object} [_opts]
 * @returns {{ ok: boolean, imported: number, skipped: number, errors: string[] }}
 */
function commitImport(accountId, token, _opts) {
  if (!token) {
    return { ok: true, imported: 0, skipped: 0, errors: [] };
  }

  const staged = resolveToken(token);
  if (!staged) {
    return {
      ok: false, imported: 0, skipped: 0,
      errors: ['Import token expired or not found. Please re-select the file to import.'],
    };
  }

  if (staged.accountId !== accountId) {
    return { ok: false, imported: 0, skipped: 0, errors: ['Token account mismatch'] };
  }

  const { service, format, data, capturedAt, filePath, fileHash: hash } = staged;
  PENDING.delete(token);

  // ── SubmitHub pitching import — dedicated commit path ──────────────────────
  // Does NOT use stream_imports; uses the pitching-ledger for file_hash dedup.
  // Calls upsertPitchSubmission with '' sentinels for playlist_name/date_pitched
  // so the composite UNIQUE key is NOT-NULL and dedups correctly under SQLite
  // NULL semantics (D-SubmitHub — Track-B §4.9).
  if (service === 'submithub') {
    // File-hash backstop (re-check inside commit in case the user previewed twice
    // and both tokens were committed in quick succession).
    if (hash && findPitchingImportByHash({ accountId, fileHash: hash })) {
      return { ok: true, imported: 0, skipped: 0, errors: [], alreadyImported: true };
    }

    const db = getDbSafe();
    if (!db) return { ok: false, imported: 0, skipped: 0, errors: ['Database not available'] };

    let imported = 0;
    let skipped  = 0;
    const errors = [];

    try {
      withTransaction(() => {
        for (const sub of (data.submissions || [])) {
          const result = upsertPitchSubmission({
            accountId,
            platformKey:   sub.platformKey,
            trackTitle:    sub.trackTitle,
            curatorName:   sub.curatorName,
            curatorEmail:  sub.curatorEmail,
            pitchType:     sub.pitchType,
            status:        sub.status,
            feedback:      sub.feedback,
            dateResolved:  sub.dateResolved,
            datePitched:   sub.datePitched,   // '' sentinel (NOT NULL)
            playlistName:  sub.playlistName,  // '' sentinel (NOT NULL)
            playlistUrl:   sub.playlistUrl,
            playlistSaves: sub.playlistSaves,
            credits:       sub.credits,
            commentLink:   sub.commentLink,
            source:        sub.source,        // 'csv'
            payload:       sub.payload,
          });
          // Count only genuinely new rows. upsertPitchSubmission returns
          // { ok: true, inserted: true } for a new INSERT and
          // { ok: true, inserted: false } for an ON CONFLICT DO UPDATE
          // (in-place update of an existing row). Previously result.ok was
          // treated as "imported", causing re-exports to report imported=N
          // even when N existing rows were updated and 0 new rows were added.
          if (result && result.ok) {
            if (result.inserted) imported++;
            else skipped++;
          } else {
            skipped++;
          }
        }
      });
    } catch (err) {
      errors.push(`Transaction failed: ${err.message}`);
      return { ok: false, imported, skipped, errors };
    }

    // Record in pitching ledger so an identical re-import is a no-op.
    if (hash) {
      insertPitchingImport({ accountId, fileHash: hash, rowCount: imported + skipped });
    }

    // Connection-freshness heartbeat (post-commit, once per branch). SubmitHub is
    // a pitching-tier import. The already-imported early return above does NOT
    // reach here, so a no-op re-import records no heartbeat.
    _recordImportFreshness({
      accountId, platformKey: 'submithub', sourceTier: 'pitching',
      imported, updated: 0, skipped, errors,
    });

    return { ok: true, imported, skipped, errors };
  }
  // ── End SubmitHub pitching commit path ─────────────────────────────────────

  const db = getDbSafe();
  if (!db) return { ok: false, imported: 0, skipped: 0, errors: ['Database not available'] };

  // Ledger idempotency: if this EXACT file content was already committed for
  // this account (e.g. the user previewed it twice in one session, each yielding
  // a distinct token), skip the whole commit so we don't append a duplicate
  // stream_imports row. The metric/snapshot DATA is already collision-proof
  // (insert-only points + select-then-skip snapshots), so this only protects the
  // provenance ledger from duplicate batch rows.
  //
  // Edge case — a byte-identical file uploaded again on a LATER day (a
  // "zero-activity window"): this skips that day's import too. That is safe, not
  // a data-loss bug: identical bytes mean identical cumulative totals, so the
  // skipped day's point would have carried the SAME values, and weekly
  // differencing against the most recent recorded point yields the same (zero)
  // delta either way. Any REAL change between exports produces different bytes →
  // a different hash → a normal import. (If a future export ever embeds a
  // volatile field — a generated-at timestamp — that would defeat this hash and
  // is the only case that would warrant switching to a per-(service,date) key.)
  if (hash) {
    const prior = findStreamImportByHash({ accountId, fileHash: hash });
    if (prior) {
      return { ok: true, imported: 0, skipped: 0, errors: [], alreadyImported: true };
    }
  }

  let imported = 0;
  let updated = 0;   // existing same-day per-release points overwritten (replace mode)
  let skipped = 0;
  let tombstoneSkipped = 0; // releases (+ their metric points) skipped: title deleted via Health data-fix
  const errors = [];

  try {
    withTransaction(() => {
      const isSnapshotImport =
        (service === 'spotify' && format === 'audience-timeline') ||
        (service === 'pandora' && format === 'artist-metrics');
      if (isSnapshotImport) {
        // SOURCE-OF-TRUTH NOTE (dual-owner table): daily_snapshots is normally a
        // DOWNSTREAM MIRROR of the JSON snapshot store (scraper writes JSON first
        // under LOCK_SNAPSHOT, then mirrors into SQLite). Imported audience-timeline
        // rows for import-only dates have NO JSON backing — daily_snapshots is the
        // sole owner for those rows. This is intentional: imported Spotify timeline
        // history (monthly_listeners/followers over time) feeds the dashboard/trends
        // read models, and there is no JSON ingest path for CSV imports. Each row
        // carries source:'imported' in payload_json and the stream_imports ledger
        // records the batch, so the rows are attributable and reconstructible. DO NOT
        // add a "rebuild SQLite purely from the JSON stores" recovery step that would
        // treat daily_snapshots as JSON-derived-only — it would silently drop these
        // import-only rows. Rebuild must also replay stream_imports / preserve
        // source:'imported' rows.
        for (const snap of (data.snapshots || [])) {
          // Insert-or-skip: never overwrite a real scraped snapshot with imported data.
          // daily_snapshots.UNIQUE(account_id, platform_key, snapshot_date) exists; rather
          // than using upsertDailySnapshot (which DO UPDATEs), check first and skip if
          // a row already exists. This preserves higher-fidelity scraped rows and keeps
          // the imported/skipped counts honest relative to the preview.
          const existing = db.prepare(
            'SELECT id FROM daily_snapshots WHERE account_id=? AND platform_key=? AND snapshot_date=?'
          ).get(accountId, snap.platformKey, snap.snapshotDate);

          if (existing) {
            skipped++;
            continue;
          }

          const result = upsertDailySnapshot({
            accountId,
            platformKey: snap.platformKey,
            basePlatform: snap.basePlatform,
            snapshotDate: snap.snapshotDate,
            scrapedAt: snap.scrapedAt,
            snapshot: snap.snapshot,
          });
          if (result && result.ok) imported++;
          else skipped++;
        }
      } else if (service === 'spotify' || service === 'apple' || service === 'youtube' ||
                 service === 'amazon' || (service === 'pandora' && format === 'year')) {
        // Per-release metric points: Spotify songs (all-time / 28-day), Apple
        // Music catalog, YouTube per-video table, Amazon Top Songs, or Pandora
        // Year. Metric points carry their own platformKey and metric fields, so a
        // single loop covers them all.
        //
        // Amazon short-window deltas: reconcileAmazonDelta is called HERE, inside
        // withTransaction, so it reads the latest committed Amazon points including
        // any earlier files committed in the same session. The staged token holds
        // the raw delta value; this call mutates data.metricPoints[].streams to the
        // correct cumulative before the upsert loop below. Wide/all-time Amazon
        // files (needsAmazonReconcile === false) pass through unchanged.
        if (staged.needsAmazonReconcile) {
          reconcileAmazonDelta(db, accountId, data.metricPoints, staged.needsAmazonReconcile, errors);
        }

        const releaseIdMap = new Map(); // title → id
        // IMP-21: two DIFFERENT titles in this same batch that resolve to the
        // SAME release id (a titleAliases absorption, or two spellings that
        // normalize to one canonical key) both target the same
        // (release_id, platform_key, captured_at) point. Tracked below so the
        // second one silently overwriting the first in replace mode (last
        // wins) is at least REPORTED instead of vanishing with no trace.
        const seenPointKeys = new Map(); // `${releaseId}|${platformKey}|${capturedAt}` → claiming title

        // title → platformKey, derived from the metric points themselves (each
        // carries its own platformKey — 'applemusic', 'youtube', 'amazon',
        // 'pandora', or 'spotify' — matching how upsertReleaseMetricPoint is
        // keyed below). Used to consult the SAME tombstone key sync-import
        // checks (electron/sync-import/index.js), so a title the user deleted
        // via the Health data-fix flow does not get resurrected by a CSV
        // re-import the way it's already guarded for the extension/sync path.
        const titlePlatformKey = new Map();
        for (const mp of (data.metricPoints || [])) {
          if (mp.releaseTitle && !titlePlatformKey.has(mp.releaseTitle)) {
            titlePlatformKey.set(mp.releaseTitle, mp.platformKey);
          }
        }

        // Resurrection guard (DEEP-013 mirror of sync-import): skip BOTH the
        // release row and its metric points for a tombstoned title so nothing
        // from this release lands in the DB.
        const tombstonedTitles = new Set();

        for (const rel of (data.releases || [])) {
          if (isReleaseTombstoned({ accountId, title: rel.title, platformKey: titlePlatformKey.get(rel.title) || null })) {
            tombstonedTitles.add(rel.title);
            tombstoneSkipped++;
            continue;
          }
          const result = upsertRelease({
            accountId,
            title: rel.title,
            releaseDate: rel.releaseDate || null,
            releaseType: rel.releaseType || null,
          });
          if (result && result.ok) {
            releaseIdMap.set(rel.title, result.id);
          } else {
            errors.push(`Failed to upsert release "${rel.title}"`);
          }
        }

        for (const mp of (data.metricPoints || [])) {
          if (tombstonedTitles.has(mp.releaseTitle)) {
            skipped++;
            continue;
          }
          const releaseId = releaseIdMap.get(mp.releaseTitle);
          if (!releaseId) {
            errors.push(`No release id for "${mp.releaseTitle}"`);
            skipped++;
            continue;
          }

          // MUS-1 (CRIT) / MUS-14 — windowed-vs-cumulative guard. Apple and
          // YouTube per-song exports carry NO signal (no header, no filename
          // convention) that says whether a "Plays"/"Views" figure is the
          // lifetime cumulative total or a date-ranged (windowed) export —
          // Apple's own export UI just remembers whatever range the user last
          // picked. Writing a windowed figure into the cumulative `streams`
          // column corrupts the whole series from that point on (measured:
          // 24,000+ fabricated cumulative-stream loss across 9 releases from
          // one date-ranged Apple import). Since the file itself cannot say
          // which kind of export it is, this checks the one thing that CAN be
          // verified against data already on file: a genuine cumulative
          // series is monotonically non-decreasing. A same-day re-import
          // (mode:'replace' above) is a deliberate correction and is NOT
          // guarded here — only a decrease against a STRICTLY EARLIER point
          // is treated as a windowed-export contradiction. Amazon is excluded:
          // its own delta reconciliation above already enforces this by
          // construction for the short-window path, and the wide/all-time
          // path is covered separately (IMP-7's disclosed-fallback fix).
          if (mp.streams != null && mp.platformKey !== 'amazon') {
            const priorPoint = db.prepare(
              `SELECT streams, captured_at FROM release_metric_points
                WHERE release_id = ? AND platform_key = ? AND captured_at < ? AND streams IS NOT NULL
                ORDER BY captured_at DESC LIMIT 1`
            ).get(releaseId, mp.platformKey, mp.capturedAt || capturedAt);
            if (priorPoint && mp.streams < priorPoint.streams) {
              errors.push(
                `"${mp.releaseTitle}" (${mp.platformKey}): incoming streams ${mp.streams} is lower than the ` +
                `prior cumulative total ${priorPoint.streams} recorded on ${priorPoint.captured_at} — this ` +
                'looks like a windowed (date-ranged) export mistaken for a lifetime one. Streams was not ' +
                'written for this point; re-export the widest available date range to update the cumulative total.'
              );
              mp.streams = null;
            }
          }

          // IMP-21: has another title in THIS batch already claimed the same
          // (release, platform, day) point? Two spellings that both resolve to
          // one release (a titleAliases absorption) would otherwise silently
          // overwrite each other below with no trace of the collision.
          const pointKey = `${releaseId}|${mp.platformKey}|${mp.capturedAt || capturedAt}`;
          const claimedBy = seenPointKeys.get(pointKey);
          if (claimedBy && claimedBy !== mp.releaseTitle) {
            errors.push(
              `"${claimedBy}" and "${mp.releaseTitle}" both resolved to the same release for ${mp.platformKey} ` +
              `on ${mp.capturedAt || capturedAt} — only "${mp.releaseTitle}"'s figures were kept; ` +
              `"${claimedBy}"'s were overwritten.`
            );
          }
          seenPointKeys.set(pointKey, mp.releaseTitle);

          // Was there already a point for this (release, platform, day)? In
          // replace mode that row gets OVERWRITTEN (a corrected same-day
          // re-import), so it counts as an update, not a no-op.
          const before = db.prepare(
            'SELECT id FROM release_metric_points WHERE release_id=? AND platform_key=? AND captured_at=?'
          ).get(releaseId, mp.platformKey, mp.capturedAt || capturedAt);

          upsertReleaseMetricPoint({
            releaseId,
            platformKey: mp.platformKey,
            capturedAt: mp.capturedAt || capturedAt,
            streams: mp.streams,
            saves: mp.saves,
            listeners: mp.listeners,
            playlistAdds: mp.playlistAdds,
            shazams: mp.shazams,
            purchases: mp.purchases,
            source: mp.source || 'imported',
            payload: mp.payload || null,
            // A user re-importing a corrected file the same day overwrites that
            // day's figures instead of being silently ignored. Still one point
            // per (release, platform, day) → weekly differencing stays correct.
            mode: 'replace',
          });

          if (before) updated++;
          else imported++;
        }
      }

      // Ledger row — records this import for idempotency
      insertStreamImport({
        accountId,
        service,
        sourceFile: filePath || null,
        fileHash: hash,
        rowCount: imported + updated + skipped,
        errorCount: errors.length,
        payload: { format },
        createdAt: new Date().toISOString(),
      });
    });
  } catch (err) {
    errors.push(`Transaction failed: ${err.message}`);
    return { ok: false, imported, updated, skipped, tombstoneSkipped, errors };
  }

  // Connection-freshness heartbeat (post-commit). Streaming-tier import. The
  // already-imported early return (findStreamImportByHash) above does NOT reach
  // here, so a no-op re-import records no heartbeat. platformKey is carried on
  // the staged rows (metric points or snapshots); skip the beat if absent.
  const streamingPlatformKey =
    (Array.isArray(data.metricPoints) && data.metricPoints[0] && data.metricPoints[0].platformKey) ||
    (Array.isArray(data.snapshots) && data.snapshots[0] && data.snapshots[0].platformKey) ||
    null;
  _recordImportFreshness({
    accountId, platformKey: streamingPlatformKey, sourceTier: 'streaming',
    imported, updated, skipped, errors,
  });

  return { ok: true, imported, updated, skipped, tombstoneSkipped, errors };
}

/**
 * PLAN-TEAM-SYNC: the service a staged token would write (spotify / apple /
 * amazon / pandora / youtube / submithub …), without consuming it, so the
 * commit can take that service's team lock first. null = unknown/expired.
 */
function tokenService(token) {
  const e = resolveToken(token);
  return e && typeof e.service === 'string' ? e.service : null;
}

module.exports = { buildPreview, commitImport, tokenService, __test: { todayDate } };
