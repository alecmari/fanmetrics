'use strict';

const crypto = require('crypto');
const log = require('electron-log');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');
const { sanitizeBindParams } = require('./bind-sanitizer');
const { stampReading, STAMP_KEYS } = require('../read-models/presentation/data-through');

// Releases / discography are SQLite-native (no JSON source of truth). All
// functions early-return null when SQLite never bootstrapped, use parameterized
// queries (the SQL-injection guard), and follow the house upsert vs insert-only
// split:
//   - releases / release_tracks : mutable rows -> ON CONFLICT DO UPDATE
//   - release_metric_points     : immutable time-series -> ON CONFLICT DO NOTHING
// Callers serialize via withLock(LOCK_RELEASES(accountId)). The CSV importer
// (downstream) wraps the multi-statement create+points sequence in
// withTransaction() for all-or-nothing replication.

/**
 * Build a stable release canonical key. NOT buildCanonicalKey() — that helper is
 * post-scoped (platformKey + NUL + postId). Releases need a cross-platform
 * identity: prefer UPC, then ISRC, then a normalized title. Returned key is used
 * inside UNIQUE(account_id, canonical_key) so two artists can each own a release
 * with the same normalized title without colliding.
 */
function buildReleaseKey({ upc, isrc, title } = {}) {
  if (upc) return `upc:${String(upc).trim()}`;
  if (isrc) return `isrc:${String(isrc).trim()}`;
  // Title fallback shares ONE normalizer with the read-model caption matcher and
  // the CSV parsers' in-file de-dup (db/helpers/release-title) so the key a
  // release is stored under always equals the key a scraped caption resolves to.
  return `title:${normalizeReleaseTitle(title)}`;
}

/**
 * Upsert a release for an account. STREAMING IS ARTIST-LEVEL: account_id is
 * required; persona_id is optional/nullable (future-use, never required by the
 * read model). Identity is (account_id, canonical_key) — re-importing the same
 * release updates it in place. created_at is preserved across upserts.
 *
 * Re-import is non-destructive: payload is MERGED over the existing row's
 * payload_json (so a sparse import — e.g. {} from a CSV — preserves keys like the
 * manually-uploaded artworkUrl), and null incoming persona_id/release_type/
 * release_date COALESCE to the stored value rather than clobbering it (Apple CSVs
 * always emit a null release_date and must not erase a Spotify-provided one).
 * Callers serialize via withLock(LOCK_RELEASES(accountId)), so the read-then-write
 * merge is safe. Returns { ok, id } or null.
 */
function upsertRelease({ id, accountId, personaId = null, title, releaseType = null,
  releaseDate = null, canonicalKey, upc = null, isrc = null, payload = {}, createdAt, updatedAt }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !title) return null;

  const key = canonicalKey || buildReleaseKey({ upc, isrc, title });
  const now = nowIso();
  const created = createdAt || now;
  const updated = updatedAt || now;

  // Existing row (by the ON CONFLICT target) drives both id reuse and the
  // non-destructive merge below.
  let existing = db.prepare(
    'SELECT id, persona_id, release_type, release_date, canonical_key, title, payload_json FROM releases WHERE account_id = ? AND canonical_key = ?'
  ).get(accountId, key);

  // Title-alias resolution: platforms can list the SAME recording under variant
  // titles (YouTube Music drops Spotify's " - Live" suffix, remaster tags, …).
  // A release whose payload_json.titleAliases array contains the incoming
  // NORMALIZED title absorbs the import instead of spawning a duplicate row.
  // The stored row keeps its own canonical_key and display title — the alias is
  // by definition the non-canonical spelling. Only title-keyed lookups consult
  // aliases (UPC/ISRC keys are already globally stable identities).
  let aliasHit = false;
  if (!existing && key.startsWith('title:')) {
    const norm = key.slice('title:'.length);
    existing = db.prepare(`
      SELECT id, persona_id, release_type, release_date, canonical_key, title, payload_json
        FROM releases r
       WHERE r.account_id = ?
         AND EXISTS (
           SELECT 1 FROM json_each(json_extract(r.payload_json, '$.titleAliases'))
            WHERE json_each.value = ?
         )
       LIMIT 1
    `).get(accountId, norm) || null;
    aliasHit = !!existing;
  }

  const releaseId = id || (existing ? existing.id : crypto.randomUUID());

  // Merge incoming payload over the stored one so per-key updates win but
  // untouched keys (artworkUrl, imported extras) survive a re-import.
  let mergedPayload = payload || {};
  if (existing && existing.payload_json) {
    let prev = {};
    try { prev = JSON.parse(existing.payload_json) || {}; } catch (_) {
      log.warn('[releases] corrupted payload_json for release ' + id + ', resetting');
      prev = {};
    }
    mergedPayload = { ...prev, ...(payload || {}) };
  }

  // COALESCE-style: a null incoming value never clobbers a known stored one.
  const finalPersonaId  = personaId  != null ? personaId  : (existing ? existing.persona_id  : null);
  const finalReleaseType = releaseType != null ? releaseType : (existing ? existing.release_type : null);
  const finalReleaseDate = releaseDate != null ? releaseDate : (existing ? existing.release_date : null);

  // An alias hit upserts onto the EXISTING row: its canonical_key and display
  // title stay authoritative (the incoming spelling is the known variant).
  const finalKey   = aliasHit ? existing.canonical_key : key;
  const finalTitle = aliasHit ? existing.title : title;

  db.prepare(`
    INSERT INTO releases
      (id, account_id, persona_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, canonical_key) DO UPDATE SET
      persona_id   = excluded.persona_id,
      title        = excluded.title,
      release_type = excluded.release_type,
      release_date = excluded.release_date,
      payload_json = excluded.payload_json,
      updated_at   = excluded.updated_at
  `).run(releaseId, accountId, finalPersonaId, finalTitle, finalReleaseType, finalReleaseDate, finalKey,
    jsonStringify(mergedPayload), created, updated);

  return { ok: true, id: releaseId, canonicalKey: finalKey };
}

/**
 * INSERT-ONLY metric point for a release on a platform at a capture instant.
 *
 * Default mode 'ignore' → ON CONFLICT(release_id, platform_key, captured_at)
 * DO NOTHING: the time-series stays immutable so weekly deltas computed via
 * snapshot differencing never double-count, and the ingest mirror's replication
 * is a safe no-op. capturedAt MUST be stable (not nowIso()) for the dedup to hold.
 *
 * Opt-in mode 'replace' (CSV importer + passive sync-import) → ON CONFLICT DO
 * UPDATE: a user re-importing a CORRECTED file the same day (captured_at = today
 * for songs imports) overwrites that day's figures instead of silently keeping
 * the stale ones. Each metric column is COALESCE(excluded.X, X) so an incoming
 * NULL/partial capture (e.g. a windowed "Last 28 days" view that carries no
 * lifetime total) can NEVER erase a stored non-null value — it only refreshes the
 * columns it actually carries. This stays differencing-safe because there is
 * still exactly ONE point per (release, platform, day) — only its value is
 * refreshed. Other callers (the ingest mirror) keep the immutable default.
 *
 * 1.9 (N2): payload_json is stamped by presentation/data-through.js
 * stampReading (dataThrough, dataThroughBasis, readAt, readBy). `now`
 * (optional) is the read instant; tests inject it.
 */
function upsertReleaseMetricPoint({ releaseId, platformKey, capturedAt, streams = null,
  saves = null, playlistAdds = null, listeners = null, shazams = null, purchases = null,
  source = null, payload = null, mode = 'ignore', now = null }) {
  const db = getDbSafe();
  if (!db || !releaseId || !platformKey || !capturedAt) return null;
  // 1.9 Plan E task 6 (N2): every reading carries the day its data runs
  // through, when it was read and by which Mac, in payload_json (no new
  // column: the sync hashes include column names).
  let stamped = stampReading({ platformKey, capturedAt, source, payload, now, readBy: _localPeerId(db) });
  if (mode === 'replace') {
    // A re-write that changes no figure column keeps the four stamp keys
    // exactly as stored, absent included: release_metric_points rows are
    // inside the hash that decides the "Use the team's data" hold, so a row
    // must not change unless a figure did.
    const stored = db.prepare(
      `SELECT streams, saves, playlist_adds, listeners, shazams, purchases, payload_json
         FROM release_metric_points WHERE release_id = ? AND platform_key = ? AND captured_at = ?`
    ).get(releaseId, platformKey, capturedAt);
    if (stored && !_figuresChange(stored, { streams, saves, playlistAdds, listeners, shazams, purchases })) {
      let prev = {};
      try { prev = JSON.parse(stored.payload_json || '{}') || {}; } catch (_) { prev = {}; }
      const kept = { ...(payload && typeof payload === 'object' ? payload : {}) };
      for (const k of STAMP_KEYS) {
        delete kept[k];
        if (Object.prototype.hasOwnProperty.call(prev, k)) kept[k] = prev[k];
      }
      stamped = kept;
    }
  }
  const conflict = mode === 'replace'
    ? `ON CONFLICT(release_id, platform_key, captured_at) DO UPDATE SET
         streams      = COALESCE(excluded.streams, streams),
         saves        = COALESCE(excluded.saves, saves),
         playlist_adds = COALESCE(excluded.playlist_adds, playlist_adds),
         listeners    = COALESCE(excluded.listeners, listeners),
         shazams      = COALESCE(excluded.shazams, shazams),
         purchases    = COALESCE(excluded.purchases, purchases),
         source       = excluded.source,
         payload_json = excluded.payload_json`
    : 'ON CONFLICT(release_id, platform_key, captured_at) DO NOTHING';
  // account_id is denormalized from the parent release (migration 038 F5b) — derived
  // here so post-038 inserts never regrow the NULL population the backfill cleared.
  const parent = db.prepare('SELECT account_id FROM releases WHERE id = ?').get(releaseId);
  const accountId = parent ? parent.account_id : null;
  db.prepare(`
    INSERT INTO release_metric_points
      (release_id, account_id, platform_key, captured_at, streams, saves, playlist_adds, listeners, shazams, purchases, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ${conflict}
  `).run(releaseId, accountId, platformKey, capturedAt, streams, saves, playlistAdds, listeners,
    shazams, purchases, source, jsonStringify(stamped));
  return { ok: true };
}

// True when an incoming reading would change a stored figure column. Mirrors
// the replace-mode COALESCE: a null incoming value keeps the stored one.
function _figuresChange(stored, incoming) {
  const pairs = [
    ['streams', incoming.streams], ['saves', incoming.saves], ['playlist_adds', incoming.playlistAdds],
    ['listeners', incoming.listeners], ['shazams', incoming.shazams], ['purchases', incoming.purchases],
  ];
  for (const [col, v] of pairs) {
    if (v == null) continue;
    const was = stored[col];
    if (was == null || Number(was) !== Number(v)) return true;
  }
  return false;
}

// This Mac's peer_id (sync_local_identity), looked up once per process per
// database. null (never invented) before pairing; a miss is not remembered so
// a Mac paired mid-session stamps from then on.
const _peerIdByDb = new WeakMap();
function _localPeerId(db) {
  if (_peerIdByDb.has(db)) return _peerIdByDb.get(db);
  let peerId = null;
  try {
    const row = db.prepare("SELECT peer_id FROM sync_local_identity WHERE id = 'self'").get();
    peerId = row && typeof row.peer_id === 'string' && row.peer_id ? row.peer_id : null;
  } catch (_) { /* table may be absent */ }
  if (peerId) _peerIdByDb.set(db, peerId);
  return peerId;
}

/**
 * Set (or clear) a release's cover artwork. Merges artworkUrl into the existing
 * payload_json so other payload keys (e.g. imported extra metrics) survive, and
 * bumps updated_at. Pass artworkUrl = null to remove the cover. Account-scoped so
 * a release can only be re-covered by its owning account. Returns { ok } or null.
 */
function setReleaseArtwork({ accountId, releaseId, artworkUrl }) {
  const db = getDbSafe();
  if (!db || !accountId || !releaseId) return null;
  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;

  let payload = {};
  try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch (_) { payload = {}; }
  if (artworkUrl == null) {
    delete payload.artworkUrl;
    delete payload.artworkSource;
  } else {
    payload.artworkUrl = String(artworkUrl);
    // An upload is the user's own cover: mark it manual so automatic capture /
    // lookup covers can never overwrite it (and hold hash v2 stays stable).
    payload.artworkSource = 'manual';
  }

  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
  return { ok: true };
}

/**
 * Shallow-merge top-level keys into a release's payload_json (read-modify-write),
 * preserving every other key and bumping updated_at. Account-scoped. Used by the
 * keyless enrichment channels (release:odesli-enrich → { odesli }, release:mb-enrich
 * → { musicbrainz }). Returns { ok } or null when the release/DB is missing.
 *
 * @param {object} opts
 * @param {string} opts.accountId
 * @param {string} opts.releaseId
 * @param {object} opts.patch     - top-level keys to merge into payload_json
 */
function mergeReleasePayload({ accountId, releaseId, patch } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !releaseId || !patch || typeof patch !== 'object') return null;
  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;

  let payload = {};
  try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch (_) { payload = {}; }
  Object.assign(payload, patch);

  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
  return { ok: true };
}

/**
 * Record additional normalized-title aliases on a release (payload_json
 * .titleAliases). Idempotent set-union merge — re-adding a known alias is a
 * no-op, existing aliases and other payload keys survive. Aliases are consumed
 * by upsertRelease's title-alias resolution so variant platform spellings land
 * on this release instead of minting a duplicate. Returns { ok, aliases } or
 * null (no DB / unknown release / unusable input).
 */
function addReleaseTitleAliases({ accountId, releaseId, aliases } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !releaseId || !Array.isArray(aliases)) return null;
  const clean = aliases.map((a) => normalizeReleaseTitle(a)).filter(Boolean);
  if (!clean.length) return null;

  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;

  let payload = {};
  try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch (_) { payload = {}; }
  const merged = Array.from(new Set([
    ...(Array.isArray(payload.titleAliases) ? payload.titleAliases : []),
    ...clean,
  ]));
  payload.titleAliases = merged;

  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
  return { ok: true, aliases: merged };
}

/**
 * Set-union one or more Apple adamIds onto a release's payload_json.adamIds. This
 * is the join key for per-song geo (release_geo): the per-song kpi target is a
 * numeric adamId while releases are title-keyed, so we store the adamId(s) on the
 * release once to enable an EXACT numeric join later (never lossy title matching).
 * A single release can carry multiple adamIds (variant spellings the titleAliases
 * mechanism collapses). Mirrors addReleaseTitleAliases (Set-union, non-destructive).
 */
function addReleaseAdamIds({ accountId, releaseId, adamIds } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !releaseId || !Array.isArray(adamIds)) return null;
  const clean = adamIds.map((a) => (a != null ? String(a) : '')).filter(Boolean);
  if (!clean.length) return null;

  const row = db.prepare(
    'SELECT payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(releaseId, accountId);
  if (!row) return null;

  let payload = {};
  try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch (_) { payload = {}; }
  const merged = Array.from(new Set([
    ...(Array.isArray(payload.adamIds) ? payload.adamIds.map(String) : []),
    ...clean,
  ]));
  payload.adamIds = merged;

  db.prepare(
    'UPDATE releases SET payload_json = ?, updated_at = ? WHERE id = ? AND account_id = ?'
  ).run(jsonStringify(payload), nowIso(), releaseId, accountId);
  return { ok: true, adamIds: merged };
}

/**
 * Upsert a single PER-RELEASE (per-song) geo row — the release-scoped analog of
 * upsertAudienceGeo. Identity is
 *   (account_id, release_id, platform_key, captured_at, period, scope, code, name).
 * Latest-wins: re-ingesting the same window updates listeners/active_listeners in
 * place. `period` is part of the key (NOT in the DO UPDATE SET).
 *
 * platformKey MUST be the release-table spelling ('applemusic' for Apple) — the
 * caller (sync-import) passes metricPlatformKey, not the raw 'apple'.
 *
 * `code` participates in the UNIQUE key, but SQLite treats NULLs as DISTINCT, so a
 * NULL-code row (every city, and any country lacking an ISO code) would never hit
 * ON CONFLICT and would DUPLICATE on a same-window re-capture. Normalize a missing
 * code to '' so the unique key engages — identical to upsertAudienceGeo.
 */
function upsertReleaseGeo({ accountId, releaseId, platformKey, capturedAt, period = null,
  scope, code = null, name, region = null, listeners = null, activeListeners = null,
  activePct = null, source = 'extension', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !releaseId || !platformKey || !capturedAt || !scope || !name) return null;

  const codeKey = code == null ? '' : code;

  db.prepare(`
    INSERT INTO release_geo
      (account_id, release_id, platform_key, captured_at, period, scope, code, name, region,
       listeners, active_listeners, active_pct, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, release_id, platform_key, captured_at, period, scope, code, name) DO UPDATE SET
      region           = excluded.region,
      listeners        = excluded.listeners,
      active_listeners = excluded.active_listeners,
      active_pct       = excluded.active_pct,
      source           = excluded.source,
      payload_json     = excluded.payload_json
  `).run(accountId, releaseId, platformKey, capturedAt, period, scope, codeKey, name, region,
    listeners, activeListeners, activePct, source, jsonStringify(payload));

  return { ok: true };
}

/**
 * Upsert a single PER-RELEASE source-breakdown row (Pandora). Identity is
 *   (account_id, release_id, platform_key, captured_at, period, kind, ref).
 * `ref` is the within-(release,period) discriminator the caller computes
 * ('cat:<CATEGORY>' for a donut slice, 'src:<pandoraId>|<sourceType>' for a named
 * source) — `name` alone is NOT unique (the same artist station shows up as
 * My Artist Station, All Tracks and Top Tracks). Latest-wins on the numeric
 * columns; `period` is part of the key (NOT in the DO UPDATE SET) so a 28-day
 * browse never overwrites the lifetime slice at the same captured_at.
 *
 * platformKey is the release-table spelling ('pandora' — no apple-style split).
 */
function upsertReleaseSource({ accountId, releaseId, platformKey, capturedAt, period,
  kind, ref, name, category = null, sourceType = null, pct = null, streams = null,
  thumbs = null, listeners = null, pandoraId = null, source = 'extension', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !releaseId || !platformKey || !capturedAt || !period || !kind || !ref || !name) return null;

  db.prepare(`
    INSERT INTO release_sources
      (account_id, release_id, platform_key, captured_at, period, kind, ref, name,
       category, source_type, pct, streams, thumbs, listeners, pandora_id, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, release_id, platform_key, captured_at, period, kind, ref) DO UPDATE SET
      name         = excluded.name,
      category     = excluded.category,
      source_type  = excluded.source_type,
      pct          = excluded.pct,
      streams      = excluded.streams,
      thumbs       = excluded.thumbs,
      listeners    = excluded.listeners,
      pandora_id   = excluded.pandora_id,
      source       = excluded.source,
      payload_json = excluded.payload_json
  `).run(accountId, releaseId, platformKey, capturedAt, period, kind, ref, name,
    category, sourceType, pct, streams, thumbs, listeners, pandoraId, source, jsonStringify(payload));

  return { ok: true };
}

/**
 * Upsert a track on a release. Identity is (release_id, isrc). ISRC is the
 * globally-stable per-recording id; tracks without an ISRC still insert but the
 * NULL-distinct UNIQUE means re-importing an ISRC-less track may create a new
 * row — callers should pass a synthetic key in isrc (e.g. `local:<n>`) when no
 * real ISRC exists to keep re-import idempotent. created_at preserved on upsert.
 */
function upsertReleaseTrack({ id, releaseId, title, isrc = null, trackNumber = null,
  payload = {}, createdAt, updatedAt }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!releaseId || !title) return null;

  const now = nowIso();
  const created = createdAt || now;
  const updated = updatedAt || now;

  let trackId = id || null;
  if (!trackId && isrc) {
    const existing = db.prepare(
      'SELECT id FROM release_tracks WHERE release_id = ? AND isrc = ?'
    ).get(releaseId, isrc);
    trackId = existing ? existing.id : null;
  }
  if (!trackId) trackId = crypto.randomUUID();

  db.prepare(`
    INSERT INTO release_tracks
      (id, release_id, title, isrc, track_number, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(release_id, isrc) DO UPDATE SET
      title        = excluded.title,
      track_number = excluded.track_number,
      payload_json = excluded.payload_json,
      updated_at   = excluded.updated_at
  `).run(trackId, releaseId, title, isrc, trackNumber, jsonStringify(payload), created, updated);

  return { ok: true, id: trackId };
}

/**
 * Insert a CSV-import batch ledger row (append-only). fileHash lets the importer
 * detect an already-imported file and skip re-processing; combined with the
 * INSERT-ONLY release_metric_points UNIQUE, re-importing the same file is a
 * no-op. Returns { ok, id }.
 *
 * DB-AUDIT F2 / migration 038: idx_stream_imports_account_hash is now a partial
 * UNIQUE index on (account_id, file_hash) WHERE file_hash IS NOT NULL. The
 * existing findStreamImportByHash-then-insertStreamImport flow in the callers
 * (releases-mirror.js, sync-import/index.js, csv-import/index.js) is a
 * check-then-act race: two concurrent imports of the same file can both pass
 * the pre-check before either inserts. ON CONFLICT DO NOTHING on the same key
 * makes the INSERT itself race-safe — the loser's insert becomes a no-op
 * instead of a UNIQUE-constraint throw. When that happens (or fileHash is
 * omitted, which never conflicts), we look up and return the WINNING row's id
 * so callers that rely on the `{ ok, id }` return shape (releases-mirror.js
 * `imp && imp.id`; analytics-client.js `imp && imp.ok`) keep working
 * identically whether this call inserted or lost the race. Callers must keep
 * their findStreamImportByHash pre-check for its PREVIEW/short-circuit
 * semantics (e.g. "already imported" UI copy) — this change only hardens the
 * underlying write against the race, it does not remove the pre-check.
 *
 * @param {string|null} [opts.sourceOrigin] - Provenance origin tag (migration 009):
 *                                            'imported'|'api'|'passive'.
 *                                            Default undefined/null → column stays NULL
 *                                            (backward-compatible; legacy rows stay NULL,
 *                                            read as 'imported' by the application layer).
 *                                            Every existing call site is unchanged.
 */
function insertStreamImport(rawOpts = {}) {
  const { id, accountId, service, sourceFile = null, fileHash = null,
    rowCount = 0, errorCount = 0, sourceOrigin = null, payload = {}, createdAt,
  } = sanitizeBindParams(rawOpts, 'insertStreamImport');
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !service) return null;
  const importId = id || crypto.randomUUID();
  const created = createdAt || nowIso();
  const result = db.prepare(`
    INSERT INTO stream_imports
      (id, account_id, service, source_file, file_hash, row_count, error_count, source_origin, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, file_hash) WHERE file_hash IS NOT NULL DO NOTHING
  `).run(importId, accountId, service, sourceFile, fileHash, rowCount, errorCount,
    sourceOrigin, jsonStringify(payload), created);

  if (result.changes > 0) return { ok: true, id: importId };

  // Lost the race (or a defensive re-run): another insert already committed a
  // ledger row for this (account_id, file_hash). Return the existing winner's
  // id so the return contract never goes null on a conflict.
  if (fileHash) {
    const existing = db.prepare(
      'SELECT id FROM stream_imports WHERE account_id = ? AND file_hash = ? ORDER BY created_at DESC LIMIT 1'
    ).get(accountId, fileHash);
    if (existing) return { ok: true, id: existing.id };
  }
  // No fileHash (never conflicts) but changes === 0 should not happen; fall
  // back defensively rather than returning null.
  return { ok: true, id: importId };
}

/**
 * Lookup helper for the importer's idempotency check: has a file with this hash
 * already been imported for this account? Returns the batch row or null.
 */
function findStreamImportByHash({ accountId, fileHash }) {
  const db = getDbSafe();
  if (!db || !accountId || !fileHash) return null;
  return db.prepare(
    'SELECT * FROM stream_imports WHERE account_id = ? AND file_hash = ? ORDER BY created_at DESC LIMIT 1'
  ).get(accountId, fileHash) || null;
}

// ── Release tombstones ──────────────────────────────────────────────────────
// The release-level analog of accounts-store.isTombstoned. deleteReleases (the
// Health-screen "fix bad data" path) records a tombstone for every release it
// removes; the extension/collector ingest path (electron/sync-import) consults
// isReleaseTombstoned() before (re)creating a release, so a deliberately-deleted
// mis-attributed title cannot be resurrected by the next dashboard sync. See
// migration 014_release_tombstones.sql for the schema + key rationale.

/**
 * Record that a release (identified by its NORMALIZED title) was deleted for an
 * account on a given platform, so the ingest path will skip re-creating it.
 *
 * platformKey is the canonical metric platform key the release carried data on
 * ('applemusic', 'pandora', …), or '*' to block the title on EVERY platform
 * (used when the release had no platform-specific provenance). Idempotent:
 * ON CONFLICT(account_id, normalized_title, platform_key) DO NOTHING, so
 * re-tombstoning is a safe no-op. Returns { ok, id, inserted, normalizedTitle,
 * platformKey } or null when SQLite is unavailable / inputs are unusable.
 */
function tombstoneRelease({ accountId, title, platformKey = '*', canonicalKey = null,
  deletedAt = null, payload = {} } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !title) return null;
  const norm = normalizeReleaseTitle(title);
  if (!norm) return null; // a title that normalizes to '' is unusable as a key
  const pk = platformKey || '*';
  const id = crypto.randomUUID();
  const when = deletedAt || nowIso();
  const info = db.prepare(`
    INSERT INTO deleted_releases
      (id, account_id, normalized_title, platform_key, original_title, canonical_key, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, normalized_title, platform_key) DO NOTHING
  `).run(id, accountId, norm, pk, String(title), canonicalKey, when, jsonStringify(payload || {}));
  return { ok: true, id, inserted: (info.changes || 0) > 0, normalizedTitle: norm, platformKey: pk };
}

/**
 * Has a release with this title been tombstoned for this account on this
 * platform? Matches the exact platform key OR a '*' (all-platforms) tombstone.
 * Pass the canonical metric platform key ('applemusic' for Apple, 'pandora', …)
 * so the check agrees with what tombstoneRelease recorded from the release's
 * release_metric_points rows. Never throws; returns false on any uncertainty.
 */
function isReleaseTombstoned({ accountId, title, platformKey = null } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !title) return false;
  const norm = normalizeReleaseTitle(title);
  if (!norm) return false;
  const row = db.prepare(`
    SELECT 1 FROM deleted_releases
    WHERE account_id = ? AND normalized_title = ?
      AND (platform_key = ? OR platform_key = '*')
    LIMIT 1
  `).get(accountId, norm, platformKey || '*');
  return !!row;
}

/**
 * List the tombstones for an account (newest-first). Read-only helper for tests
 * and any future "deleted releases" surface. Returns [] when SQLite is absent.
 */
function listReleaseTombstones({ accountId } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return [];
  return db.prepare(
    'SELECT * FROM deleted_releases WHERE account_id = ? ORDER BY deleted_at DESC'
  ).all(accountId);
}

/**
 * Upsert a single PER-RELEASE insight row (migration 018 release_insights) — the
 * release-scoped analog of upsertAudienceSource, generic across the three Spotify
 * per-release surfaces (playlist placements, source-of-streams, release
 * engagement). Identity is
 *   (account_id, release_id, platform_key, captured_at, period, kind, label).
 * Latest-wins: re-ingesting the same window updates value/rank/payload in place,
 * so a same-day re-capture is an update — never a duplicate (S4A idempotency).
 *
 * platformKey MUST be the release-table spelling. Spotify is NOT remapped by
 * sync-import (only apple→applemusic), so the caller passes 'spotify'.
 *
 * BOTH `label` AND `period` participate in the UNIQUE key; SQLite treats NULLs as
 * DISTINCT, so a NULL in either would never hit ON CONFLICT and would DUPLICATE on
 * re-capture. Normalize a missing label/period to '' so the unique key engages —
 * identical to upsertAudienceGeo's code='' trick. (In practice every row carries a
 * non-null period and label; this is belt-and-suspenders so a future caller using
 * the documented period=null default can never silently duplicate.)
 *
 * @returns {{ ok: true }|null}
 */
function upsertReleaseInsight({ accountId, releaseId, platformKey, capturedAt, period = null,
  kind, label, valueNum = null, valuePct = null, rank = null, source = 'extension', payload = {} } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !releaseId || !platformKey || !capturedAt || !kind) return null;

  const labelKey  = label  == null ? '' : String(label);
  const periodKey = period == null ? '' : String(period);

  db.prepare(`
    INSERT INTO release_insights
      (account_id, release_id, platform_key, captured_at, period, kind, label, value_num, value_pct, rank, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, release_id, platform_key, captured_at, period, kind, label) DO UPDATE SET
      value_num    = excluded.value_num,
      value_pct    = excluded.value_pct,
      rank         = excluded.rank,
      source       = excluded.source,
      payload_json = excluded.payload_json
  `).run(accountId, releaseId, platformKey, capturedAt, periodKey, kind, labelKey,
    valueNum, valuePct, rank, source, jsonStringify(payload));

  return { ok: true };
}

module.exports = {
  buildReleaseKey,
  upsertRelease,
  upsertReleaseMetricPoint,
  setReleaseArtwork,
  mergeReleasePayload,
  addReleaseTitleAliases,
  addReleaseAdamIds,
  upsertReleaseGeo,
  upsertReleaseInsight,
  upsertReleaseSource,
  upsertReleaseTrack,
  insertStreamImport,
  findStreamImportByHash,
  tombstoneRelease,
  isReleaseTombstoned,
  listReleaseTombstones,
};
