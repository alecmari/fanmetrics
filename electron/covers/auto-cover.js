'use strict';

// Owner-approved automatic release cover-art chain (approval 2026-09-27,
// "approve B"). Three sources, one priority chain, stored with the cover in
// releases.payload_json:
//
//   priority:  manual (never overwritten) > capture (A) > lookup (B)
//
//   artworkUrl       - the chosen cover (renderer resolves via media:cover /
//                       sa-cover://<sha1>, same as every other release cover)
//   artworkSource    - 'manual' | 'capture' | 'lookup'
//   artworkAt        - ISO timestamp the current artworkUrl/source was set
//   artworkMatch     - { artist, title, version, type, isrc? } — what matched
//   artworkRejected  - true once a user rejects an automatic (capture/lookup)
//                       cover; sticky until a NEW capture/manual cover arrives
//   artworkSuggestion - { url, source:'lookup', match, foundAt } when a lookup
//                        found a plausible-but-not-certain candidate; applied
//                        only on explicit user action, never automatically
//   artworkLookup    - { attempts:[isoDate,...], stoppedAt? } bookkeeping for
//                        the daily-retry-for-7-days-then-stop rule
//
// THE ONLY NEW OUTBOUND REQUEST THIS MODULE MAKES is the iTunes Search API
// lookup (B) — one GET per release per attempt, ≥3s apart, writer Macs only.
// Capture harvest (A) never requests anything; it only reads artwork URLs the
// capture pipeline already brought back. electron/tos-guard.js and
// electron/capture/contract.js are untouched by this file.

const path = require('path');
const fs = require('fs');
const log = require('electron-log');
const { getDbSafe } = require('../v2/db/helpers/db-safe');
const { nowIso } = require('../v2/db/helpers/timestamps');
const { jsonStringify } = require('../v2/db/helpers/json');
const coverProtocol = require('../cover-protocol');
const { scoreCandidate } = require('./artwork-match');
const { isHandSetCover } = require('./hand-set-cover');

const ITUNES = 'https://itunes.apple.com';
const MIN_REQUEST_SPACING_MS = 3000; // "≥3 s between requests"
const RETRY_WINDOW_DAYS = 7;         // "daily retry for 7 days, then stop"
const ACCEPT_MIN_SIGNALS = 3;        // "accept only if >=3 signals match"

function parsePayload(json) {
  if (!json) return {};
  try { return JSON.parse(json) || {}; } catch (_) { return {}; }
}

function todayStr(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// fix16 w-capture (xss-a-r2-1): what may be STORED as a cover. The renderer
// interpolates artworkUrl into url('...'), so a captured or synced value
// beginning 'data:' (or carrying a quote / paren) could restyle the page. At
// write time only two shapes are accepted, matched on the whole string:
//   - an https: URL with no quote, paren, backslash, angle bracket, whitespace
//     or control character
//   - the app's own cover protocol, sa-cover://<sha1>
// Manual uploads store their data: URL through setReleaseArtwork, never here.
// ---------------------------------------------------------------------------

const MAX_ARTWORK_URL_LEN = 2048;
const SA_COVER_RE = new RegExp(`^${coverProtocol.SCHEME || 'sa-cover'}://[0-9a-f]{40}$`);
// eslint-disable-next-line no-control-regex
const UNSAFE_URL_CHARS_RE = /['"()\\<>\s\u0000-\u001f\u007f]/;

function isSafeArtworkUrl(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_ARTWORK_URL_LEN) return false;
  if (SA_COVER_RE.test(value)) return true;
  if (!/^https:\/\//i.test(value) || UNSAFE_URL_CHARS_RE.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Priority-chain write helper — the ONE place any source may set artworkUrl.
// ---------------------------------------------------------------------------

/**
 * Apply a candidate cover to a release, honoring the priority chain:
 *   manual is never overwritten by anything.
 *   capture replaces lookup (or nothing), never manual.
 *   lookup only ever fills an empty slot (never overwrites capture/manual).
 *
 * @returns {{ok:true, applied:boolean, reason?:string}|null}
 */
function applyCover({ accountId, releaseId, artworkUrl, source, match, db: dbArg } = {}) {
  const db = dbArg || getDbSafe();
  if (!db || !accountId || !releaseId || !artworkUrl || !source) return null;
  if (!['manual', 'capture', 'lookup'].includes(source)) return null;
  if (!isSafeArtworkUrl(artworkUrl)) return { ok: true, applied: false, reason: 'unsafe artwork url' };

  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;

  const payload = parsePayload(row.payload_json);
  const existingSource = payload.artworkSource || null;

  // A hand-uploaded cover is stored as a data: URL. Older uploads carry no
  // artworkSource, or the source of the cover they replaced ('capture' before
  // 1.8.3), so a data: cover is treated as manual whatever its source says: an
  // automatic write must never replace it. The rule is shared with the
  // team-sync hold (hand-set-cover.js).
  if (isHandSetCover(payload) && source !== 'manual') {
    return { ok: true, applied: false, reason: 'manual cover is never overwritten' };
  }
  if (source === 'lookup' && payload.artworkUrl) {
    return { ok: true, applied: false, reason: 'lookup only fills an empty cover slot' };
  }
  if (source === 'capture' && existingSource === 'capture' && payload.artworkUrl === artworkUrl) {
    return { ok: true, applied: false, reason: 'unchanged' };
  }

  payload.artworkUrl = String(artworkUrl);
  payload.artworkSource = source;
  payload.artworkAt = nowIso();
  if (match) payload.artworkMatch = match;
  if (source !== 'lookup') delete payload.artworkSuggestion;
  // A new capture or manual cover clears prior rejection — the rejection was
  // about the earlier automatic guess, not about art in general. A fresh
  // lookup replacing a REJECTED slot is blocked below (lookup never
  // overwrites), so this only fires for capture/manual, which is correct:
  // capture data is store-only fact, not a guess the user can veto.
  if (source !== 'lookup') delete payload.artworkRejected;

  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);

  return { ok: true, applied: true };
}

/** User rejects the current automatic cover: clears it, sticky until capture/manual arrives. */
function rejectCover({ accountId, releaseId, db: dbArg } = {}) {
  const db = dbArg || getDbSafe();
  if (!db || !accountId || !releaseId) return null;
  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;
  const payload = parsePayload(row.payload_json);
  if (payload.artworkSource === 'manual') {
    return { ok: true, applied: false, reason: 'manual cover cannot be rejected' };
  }
  delete payload.artworkUrl;
  delete payload.artworkSource;
  delete payload.artworkAt;
  delete payload.artworkMatch;
  delete payload.artworkSuggestion;
  payload.artworkRejected = true;
  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
  return { ok: true, applied: true };
}

/** Apply the currently-stored suggestion (writer-only action, explicit). */
function applySuggestedCover({ accountId, releaseId, db: dbArg } = {}) {
  const db = dbArg || getDbSafe();
  if (!db || !accountId || !releaseId) return null;
  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;
  const payload = parsePayload(row.payload_json);
  const suggestion = payload.artworkSuggestion;
  if (!suggestion || !suggestion.url) return { ok: true, applied: false, reason: 'no suggestion stored' };
  if (!isSafeArtworkUrl(suggestion.url)) return { ok: true, applied: false, reason: 'unsafe artwork url' };
  if (payload.artworkSource === 'manual') return { ok: true, applied: false, reason: 'manual cover is never overwritten' };

  payload.artworkUrl = suggestion.url;
  payload.artworkSource = 'lookup';
  payload.artworkAt = nowIso();
  if (suggestion.match) payload.artworkMatch = suggestion.match;
  delete payload.artworkSuggestion;
  delete payload.artworkRejected;
  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
  return { ok: true, applied: true };
}

// ---------------------------------------------------------------------------
// A: capture harvest — store-only, never requests anything.
// ---------------------------------------------------------------------------

/**
 * Apply an artwork URL that arrived through the ORDINARY capture pipeline
 * (Apple insight `artwork` field on a milestone card, Spotify-for-Artists
 * catalogue data, etc.) — never fetched here, only stored. Safe to call for
 * every capture; it is a no-op when there is nothing new.
 */
function applyCaptureArtwork({ accountId, releaseId, artworkUrl, match, db } = {}) {
  if (!artworkUrl) return null;
  return applyCover({ accountId, releaseId, artworkUrl, source: 'capture', match, db });
}

// ---------------------------------------------------------------------------
// B: automatic lookup — the one new outbound request this feature adds.
// ---------------------------------------------------------------------------

function hiRes(artworkUrl100) {
  return String(artworkUrl100 || '').replace(/100x100bb/, '600x600bb') || null;
}

async function itunesFetch(fetchImpl, pathAndQuery) {
  const res = await fetchImpl(`${ITUNES}${pathAndQuery}`);
  if (!res || !res.ok) throw new Error(`iTunes ${pathAndQuery} -> HTTP ${res ? res.status : 'no-response'}`);
  return res.json();
}

/**
 * Run ONE lookup attempt for a single release against the iTunes Search API
 * (US store). Returns a decision object; makes no DB writes itself — the
 * caller (runLookupForRelease) applies the result via the priority chain.
 *
 * @param {object} release - { title, artistName, releaseType, isrc? }
 * @param {function} fetchImpl - injectable fetch (tests supply a fake)
 */
async function lookupCandidate(release, fetchImpl) {
  const entity = release.releaseType === 'album' ? 'album' : 'song';
  const term = `${release.artistName || ''} ${release.title || ''}`.trim();
  const json = await itunesFetch(fetchImpl,
    `/search?term=${encodeURIComponent(term)}&country=US&entity=${entity}&limit=15`);
  const results = Array.isArray(json && json.results) ? json.results : [];

  const scored = results.map((r) => ({
    raw: r,
    score: scoreCandidate(release, {
      artistName: r.artistName,
      trackName: r.trackName,
      collectionName: r.collectionName,
      isrc: r.isrc,
    }),
  })).filter((c) => !c.score.blocked && c.score.signals >= ACCEPT_MIN_SIGNALS);

  if (scored.length === 0) return { decision: 'none' };
  if (scored.length > 1) {
    // More than one candidate clears the bar: ambiguous — store a suggestion
    // from the best-scoring one rather than guessing.
    scored.sort((a, b) => b.score.signals - a.score.signals);
    if (scored[0].score.signals === scored[1].score.signals) {
      return { decision: 'suggestion', candidate: scored[0], reason: 'multiple equally-qualified candidates' };
    }
  }

  const best = scored[0];
  const artUrl = best.raw.artworkUrl100 ? hiRes(best.raw.artworkUrl100) : null;
  if (!artUrl) return { decision: 'none' };

  const match = {
    artist: best.raw.artistName || null,
    title: best.raw.trackName || best.raw.collectionName || null,
    version: null,
    type: best.raw.collectionName && /-\s*(single|ep)\s*$/i.test(best.raw.collectionName) ? 'single' : 'album',
    isrc: best.raw.isrc || null,
  };

  return { decision: 'accept', url: artUrl, match, signals: best.score.signals };
}

// ---------------------------------------------------------------------------
// Cache the chosen image locally so it survives link expiry.
// ---------------------------------------------------------------------------

async function downloadCoverIntoCache(url, { userDataDir, fetchImpl }) {
  if (!url || !userDataDir) return false;
  const key = coverProtocol.coverKey(url);
  const cacheDir = path.join(userDataDir, coverProtocol.ORIGINAL_DIR);
  const cacheFile = path.join(cacheDir, key);
  try {
    if (fs.existsSync(cacheFile)) return true; // already cached under this url's key
  } catch (_) { /* fall through to fetch */ }

  try {
    const res = await fetchImpl(url);
    if (!res || !res.ok) return false;
    const contentType = (res.headers && typeof res.headers.get === 'function'
      && res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    if (!contentType.startsWith('image/')) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 6 * 1024 * 1024) return false;
    const dataUrl = `data:${contentType};base64,${buf.toString('base64')}`;
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, dataUrl);
    fs.renameSync(tmp, cacheFile);

    const small = coverProtocol.downscaleCoverBuffer(buf, contentType);
    if (small) coverProtocol.writeSmallCover(userDataDir, key, small);
    return true;
  } catch (err) {
    log.warn('[auto-cover] cache download failed:', err && err.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Eligibility + retry bookkeeping (release date gate, 7-day daily retry)
// ---------------------------------------------------------------------------

function isEligibleForLookup(release, now = new Date()) {
  const payload = parsePayload(release.payload_json);
  if (payload.artworkUrl) return false;            // priority chain already filled
  if (payload.artworkRejected) return false;        // sticky reject (until capture/manual arrives)
  if (!release.release_date) return false;          // "not before release date"
  if (new Date(`${release.release_date}T00:00:00Z`).getTime() > now.getTime()) return false;

  const lookup = payload.artworkLookup || {};
  if (lookup.stoppedAt) return false;
  const attempts = Array.isArray(lookup.attempts) ? lookup.attempts : [];
  if (attempts.includes(todayStr(now))) return false; // already tried today
  if (attempts.length >= RETRY_WINDOW_DAYS) return false;
  return true;
}

function recordAttempt({ accountId, releaseId, db, now = new Date(), stop = false }) {
  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return;
  const payload = parsePayload(row.payload_json);
  const lookup = payload.artworkLookup && typeof payload.artworkLookup === 'object'
    ? { ...payload.artworkLookup } : {};
  const attempts = Array.isArray(lookup.attempts) ? lookup.attempts.slice() : [];
  const today = todayStr(now);
  if (!attempts.includes(today)) attempts.push(today);
  lookup.attempts = attempts.slice(-RETRY_WINDOW_DAYS);
  if (stop || lookup.attempts.length >= RETRY_WINDOW_DAYS) lookup.stoppedAt = now.toISOString();
  payload.artworkLookup = lookup;
  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
}

/**
 * Run ONE lookup attempt for a single release and apply its result. Never
 * throws on a network/offline error — that is a silent retry-next-launch, not
 * a stop.
 */
async function runLookupForRelease({ accountId, release, db, fetchImpl, userDataDir, now = new Date() }) {
  let result;
  try {
    result = await lookupCandidate(
      { title: release.title, artistName: release.artistName, releaseType: release.release_type, isrc: release.isrc },
      fetchImpl);
  } catch (err) {
    // Offline/error: silent retry next launch — do NOT record an attempt, so
    // it doesn't burn one of the 7 retry days on a failure that isn't the
    // release's fault.
    return { ok: false, reason: 'fetch-error', error: err && err.message };
  }

  if (result.decision === 'accept' && !isSafeArtworkUrl(result.url)) {
    // An answer with no usable https cover is treated as no candidate: nothing
    // is downloaded or stored (fix16 w-capture, xss-a-r2-1).
    recordAttempt({ accountId, releaseId: release.id, db, now });
    return { ok: true, applied: false, reason: 'no-candidate' };
  }
  if (result.decision === 'accept') {
    let url = result.url;
    if (userDataDir) await downloadCoverIntoCache(url, { userDataDir, fetchImpl });
    applyCover({ accountId, releaseId: release.id, artworkUrl: url, source: 'lookup', match: result.match, db });
    recordAttempt({ accountId, releaseId: release.id, db, now, stop: true });
    return { ok: true, applied: true };
  }

  if (result.decision === 'suggestion') {
    const c = result.candidate;
    const url = c.raw.artworkUrl100 ? hiRes(c.raw.artworkUrl100) : null;
    if (url && isSafeArtworkUrl(url)) {
      const row = db.prepare('SELECT payload_json FROM releases WHERE id = ? AND account_id = ?')
        .get(release.id, accountId);
      const payload = parsePayload(row && row.payload_json);
      if (!payload.artworkUrl && payload.artworkSource !== 'manual') {
        payload.artworkSuggestion = {
          url, source: 'lookup',
          match: { artist: c.raw.artistName || null, title: c.raw.trackName || c.raw.collectionName || null, isrc: c.raw.isrc || null },
          foundAt: now.toISOString(),
        };
        db.prepare('UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?')
          .run(jsonStringify(payload), nowIso(), release.id, accountId);
      }
    }
    recordAttempt({ accountId, releaseId: release.id, db, now });
    return { ok: true, applied: false, reason: 'suggestion' };
  }

  recordAttempt({ accountId, releaseId: release.id, db, now });
  return { ok: true, applied: false, reason: 'no-candidate' };
}

// ---------------------------------------------------------------------------
// Background queue — writer Macs only, one lookup per release, >=3s spacing.
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Sweep every release missing art for this account (or all enabled accounts
 * when accountId is omitted) and run at most one lookup attempt each,
 * spaced >=3s apart. Caller is responsible for the writer-Mac gate — this
 * function does not know about device roles.
 *
 * @param {object} opts
 * @param {object} opts.db
 * @param {string} [opts.accountId]
 * @param {function} [opts.fetchImpl] - defaults to global fetch
 * @param {string} [opts.userDataDir]
 * @param {function} [opts.sleepImpl] - injectable for tests
 */
async function runAutoCoverQueue({ db: dbArg, accountId, fetchImpl, userDataDir, sleepImpl = sleep, now = () => new Date() } = {}) {
  const db = dbArg || getDbSafe();
  if (!db) return { ok: false, reason: 'no-db' };
  const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) return { ok: false, reason: 'no-fetch' };

  const rows = accountId
    ? db.prepare('SELECT id, account_id, title, release_type, release_date, payload_json FROM releases WHERE account_id = ?').all(accountId)
    : db.prepare('SELECT id, account_id, title, release_type, release_date, payload_json FROM releases').all();

  const accountNameCache = new Map();
  const nameFor = (accId) => {
    if (accountNameCache.has(accId)) return accountNameCache.get(accId);
    let name = null;
    try { name = (db.prepare('SELECT name FROM accounts WHERE id = ?').get(accId) || {}).name || null; } catch (_) { name = null; }
    accountNameCache.set(accId, name);
    return name;
  };

  let attempted = 0, applied = 0, suggested = 0;
  for (const row of rows) {
    const nowVal = now();
    if (!isEligibleForLookup(row, nowVal)) continue;
    const release = {
      id: row.id, title: row.title, release_type: row.release_type, release_date: row.release_date,
      artistName: nameFor(row.account_id), isrc: parsePayload(row.payload_json).isrc || null,
    };
    if (attempted > 0) await sleepImpl(MIN_REQUEST_SPACING_MS);
    attempted++;
    const res = await runLookupForRelease({ accountId: row.account_id, release, db, fetchImpl: fetchFn, userDataDir, now: nowVal });
    if (res.applied) applied++;
    else if (res.reason === 'suggestion') suggested++;
  }
  return { ok: true, attempted, applied, suggested };
}

module.exports = {
  isSafeArtworkUrl,
  applyCover,
  applyCaptureArtwork,
  rejectCover,
  applySuggestedCover,
  lookupCandidate,
  runLookupForRelease,
  runAutoCoverQueue,
  isEligibleForLookup,
  downloadCoverIntoCache,
  MIN_REQUEST_SPACING_MS,
  RETRY_WINDOW_DAYS,
  ACCEPT_MIN_SIGNALS,
};
