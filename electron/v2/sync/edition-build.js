'use strict';

// PLAN-SYNC-1.7 U3: the edition builder (local only: no network, no IPC).
//
// For one partition ('org' or 'artist:<account id>') it copies the classified
// rows of the travelling tables (edition-tables.js) into a fresh temp SQLite file,
// writes a manifest into it, gzips it, and returns
//   { partition, seq, filePath, sha256, sizeBytes, manifest }
// or null when the partition's canonical content hash equals the last build
// recorded in edition_writer_state (064).
//
// Safety rules (asserted, not just intended):
//   - The source (live) DB is only ever ATTACHed with `mode=ro`; the builder's own
//     connection is the temp edition file. Nothing here can write the live DB.
//     Recording a build (recordBuiltEdition) is a separate call the publisher
//     makes with the app's writable handle, and it touches edition_writer_state only.
//   - Only TRAVEL_ARTIST / TRAVEL_ORG tables are copied. A LOCAL_ONLY or
//     unclassified table in the finished file throws E_EDITION_LOCAL_TABLE.
//   - A gzipped edition over 45 MB is refused (E_EDITION_TOO_LARGE).
//
// Owner decision 2026-09-30: NO encryption (private storage + RLS). The
// publisher unit adds the ed25519 signature later. File = gzip(SQLite).

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const reg = require('./edition-tables');
const sfh = require('./service-hash');
const { isHandSetCover } = require('../../covers/hand-set-cover');

// What a default build publishes. PLAN-TEAM-SYNC U4: format 2 (base editions
// carry no service-owned rows; service tables travel without their integer
// surrogate) is built with opts.format = 2, or (buildFormat) once the team
// cutover is recorded, or with both SA_* flags '1' in the environment. Before
// the cutover every build is byte-identical to before.
const EDITION_FORMAT = 1;
const EDITION_FORMAT_SERVICE = 2;
// Release 18 fix round 3: three separate answers (electron/v2/sync/team-flags.js).
//   serviceEditionsEnabled()  RECEIVE: format-2 org/base editions are readable
//     and the service receiver/publisher machinery exists on this install. On
//     for every install with no environment (team sync itself gates the edition
//     service); the environment pair (review F3, both or neither) overrides it.
//   buildFormat()  what this Mac BUILDS: an explicit opts.format, else
//     team-flags.baseEditionFormat(): 1 until the persisted team cutover
//     (teamCutoverDone), 2 from then on, never back. It never follows the
//     per-Mac "Streaming captures on this Mac" switch.
// Both at call time, never at import.
function serviceEditionsEnabled(env = process.env) {
  return require('./team-flags').serviceReceiveEnabled(env) === true;
}
function buildFormat(opts) {
  if (opts && (opts.format === 1 || opts.format === 2)) return opts.format;
  return require('./team-flags').baseEditionFormat() === EDITION_FORMAT_SERVICE ? EDITION_FORMAT_SERVICE : EDITION_FORMAT;
}
const MAX_EDITION_BYTES = 45 * 1024 * 1024;
const MANIFEST_TABLE = '_edition_manifest';
// Artist editions also carry the writer's collection status (capture-status
// parity): one projected JSON document, never the scrape_runs table itself.
const COLLECTION_TABLE = '_edition_collection';
const ORG_PARTITION = 'org';

// Display-affecting settings that travel in the org sidecar. Every key MUST also
// be on workspace-transfer's TRANSFERABLE_SETTINGS_KEYS (asserted at build time),
// so this can only ever be a subset of what a workspace export already carries.
// Scheduler, theme and AI preferences are the reader's own and do not travel.
const EDITION_SETTINGS_KEYS = Object.freeze([
  'scrapingPreferExact',
  'scrapingFlagRounded',
  'roundedConfirmed',
  'facebookManualFollowers',
  'organizationMode',
  'workspaceName',
  'workspaceTimezone',
]);
const EDITION_SETTING_TYPES = Object.freeze({ organizationMode: 'boolean', workspaceName: 'string', workspaceTimezone: 'string' });

function editionError(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

function artistPartition(accountId) { return `artist:${accountId}`; }
function partitionAccountId(partition) {
  const m = /^artist:(.+)$/.exec(String(partition));
  return m ? m[1] : null;
}
// A base artist partition ('artist:<id>', never 'artist:<id>:<service>').
function isBasePartition(partition) {
  return /^artist:[^:]+$/.test(String(partition));
}

// Format 2, base partition: a service table copies (and hashes) only its base
// rows (svc IS NULL), without the integer surrogate, in natural-key order.
function baseRowsWhere(table, schema) {
  return `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(table).svcSql, schema)}) WHERE account_id = ? AND svc IS NULL)`;
}
function v2Split(format, partition, table) {
  return format === EDITION_FORMAT_SERVICE && partition !== ORG_PARTITION && reg.isServiceTable(table);
}

// SQLite URI for a read-only ATTACH. Paths here contain spaces.
function readOnlyUri(filePath) {
  const abs = path.resolve(filePath);
  return 'file:' + encodeURI(abs).replace(/\?/g, '%3F').replace(/#/g, '%23') + '?mode=ro';
}

function sqlString(s) { return `'${String(s).replace(/'/g, "''")}'`; }

// Partition-rule SQL names tables unqualified (`FROM posts t`, `JOIN releases p`).
// Qualify them with a schema so the rule reads the intended database even when a
// same-named table exists in main.
function qualifyRule(sql, schema) {
  let n = 0;
  const out = sql.replace(/\b(FROM|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*)\s+(t|p)\b/g, (_m, kw, table, alias) => {
    n += 1;
    return `${kw} ${schema}.${table} ${alias}`;
  });
  if (!n) throw editionError('E_EDITION_RULE', `cannot qualify partition rule: ${sql}`);
  return out;
}

function tableExists(db, schema, table) {
  return !!db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

function schemaHead(db, schema = 'main') {
  const row = db.prepare(`SELECT name FROM ${schema}.schema_migrations ORDER BY name DESC LIMIT 1`).get();
  return row ? row.name : null;
}

function tablesFor(partition) {
  return partition === ORG_PARTITION ? reg.TRAVEL_ORG : reg.TRAVEL_ARTIST;
}

// ---- canonical hash -------------------------------------------------------
// Rows ordered by primary key (rowid when there is none), values as JSON arrays,
// BLOBs as {"$b64": ...}. One sha256 per table; the content hash covers the
// partition, every table hash and the sidecars. It deliberately excludes seq,
// built_at and writer_head so unchanged data never produces a new edition.
function canonicalValue(v) {
  if (v instanceof Uint8Array) return { $b64: Buffer.from(v).toString('base64') };
  if (typeof v === 'bigint') return { $int: v.toString() };
  return v;
}

function orderClause(db, schema, table) {
  const pk = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all()
    .filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => `"${c.name}"`);
  return pk.length ? pk.join(', ') : 'rowid';
}

function hashTable(db, schema, table) {
  const h = crypto.createHash('sha256');
  const cols = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map((c) => c.name);
  h.update(JSON.stringify(cols) + '\n');
  let rows = 0;
  const stmt = db.prepare(`SELECT * FROM ${schema}.${table} ORDER BY ${orderClause(db, schema, table)}`);
  for (const row of stmt.iterate()) {
    rows += 1;
    h.update(JSON.stringify(Object.values(row).map(canonicalValue)) + '\n');
  }
  return { rows, sha256_canonical: h.digest('hex') };
}

// fix16 w-sync critic C1: the demotion hold compares "hold hashes": the same
// canonical rows with the columns a reader writes itself
// (edition-tables READER_WRITTEN_COLUMNS) hashed as NULL, and without the
// collection-status document (built from this Mac's local-only run log, never at
// risk). One pass over the rows yields both hashes. Never part of a manifest.
function hashRows(db, schema, table, where = '', params = []) {
  const cols = db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map((c) => c.name);
  const masked = new Set(Object.hasOwn(reg.READER_WRITTEN_COLUMNS, table) ? reg.READER_WRITTEN_COLUMNS[table] : []);
  const maskAt = cols.map((c) => masked.has(c));
  const h = crypto.createHash('sha256');
  const hh = crypto.createHash('sha256');
  h.update(JSON.stringify(cols) + '\n');
  hh.update(JSON.stringify(cols) + '\n');
  let rows = 0;
  const stmt = db.prepare(`SELECT * FROM ${schema}.${table} ${where} ORDER BY ${orderClause(db, schema, table)}`);
  for (const row of stmt.iterate(...params)) {
    rows += 1;
    const vals = Object.values(row).map(canonicalValue);
    h.update(JSON.stringify(vals) + '\n');
    hh.update(JSON.stringify(vals.map((v, i) => (maskAt[i] ? null : v))) + '\n');
  }
  return { table: { rows, sha256_canonical: h.digest('hex') }, hold: { rows, sha256_hold: hh.digest('hex') } };
}

// `version` 1 (untagged), 2 (tagged HOLD_V2_PREFIX) or 3 (tagged
// HOLD_V3_PREFIX); from 2 the version is in the hashed header too.
function holdHash(partition, holdTables, format = EDITION_FORMAT, version = 1) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ format, partition, hold: version >= 2 ? version : 1 }));
  for (const name of Object.keys(holdTables).sort()) h.update(`\n${name}:${holdTables[name].sha256_hold}:${holdTables[name].rows}`);
  return version >= 2 ? holdTag(version) + h.digest('hex') : h.digest('hex');
}

// ---- 1.8.3: hold hash v2 (format-2 base partitions only) ---------------------
// The recurring "Use the team's data" hold on a Mac that publishes SERVICE
// partitions but only receives the base: its streaming captures write the BASE
// `releases` table (write-models/releases.js upsertRelease rewrites title,
// release_type, release_date, payload_json and updated_at on every capture and
// inserts new releases; addReleaseAdamIds merges payload.adamIds), and a
// received service edition's release refs union titleAliases / adamIds into it
// (service-edition-apply ensureRef). None of that ever comes back from the base
// writer (ensureRef never rewrites an existing release), so the v1 hold hash of
// that Mac's rows differed from every base edition it applied: a demotion hold
// after every writer sweep.
//
// v2 differs from v1 in the `releases` table only:
//   - rows that only SERVICE-owned rows of this artist point at are left out:
//     a service capture created them, and a base apply cannot lose them (it
//     re-ensures every release a service row points at, snapshotServiceRefs /
//     ensureDangling);
//   - the columns a service capture rewrites (CAPTURE_RELEASE_COLUMNS) are hashed
//     as NULL and the capture-maintained payload keys (CAPTURE_PAYLOAD_KEYS) are
//     dropped from payload_json (the rest of the payload is hashed with sorted keys).
// Everything else (every other table, a release's id, persona, canonical key,
// created_at, a hand-set cover and other payload keys, a release only base rows point at
// or none) is hashed exactly as v1, so a genuine local change is still held.
// The v2 hash is tagged (HOLD_V2_PREFIX); format 1 and the org partition keep v1.
// Stored baselines made before 1.8.3 are v1: holdMatches() compares those with
// the local rows' v1 hash, so the upgrade itself never raises a hold.
//
// 1.9 hold v3 (gap 3b): a release left out above is not invisible any more:
// its HAND-SET cover (handSetCover below: artworkUrl and artworkSource) is
// hashed, one line per such release (hashReleasesHold), so a cover set,
// replaced or removed by hand on a release only streaming rows point at is held
// instead of being replaced by the next team update. Nothing else of such a
// release is hashed: its presence, title and the other capture columns change
// with every streaming capture (that recurring hold is what v2 removed).
// Fix round 1 (verifier V1): a v3 hash carries its own local tag
// (HOLD_V3_PREFIX), so a stored baseline says which version made it. On the
// wire it keeps the v2 tag (wireHold, the manifest fingerprint): a 1.8.3 peer
// reads any tagged fingerprint table by table (edition-apply holdV2Mismatch,
// `releases` left out), which does not depend on the version, and the
// cross-check strips either tag. The version is in the hashed headers
// (holdHash, hashReleasesHold), so a v2 and a v3 hash of the same rows differ.
// A stored v2 baseline is compared with nothing at check time any more:
// start-up (edition-sync-service upgradeV1Baselines) re-stores it as the
// rows' v3 hash when it still equals their hash by the version-2 rule, and
// otherwise RETIRES it (HOLD_RETIRED_PREFIX + the old value): a retired
// baseline matches no rows, is never upgraded, and is replaced in the normal
// way by the next baseline stored.
const HOLD_VERSION = 3;
const HOLD_V2_PREFIX = 'h2:';
const HOLD_V3_PREFIX = 'h3:';
const HOLD_RETIRED_PREFIX = 'retired:';
function holdTag(version) { return version >= 3 ? HOLD_V3_PREFIX : HOLD_V2_PREFIX; }
// The hold hash as it travels (the manifest fingerprint): the v3 tag becomes
// the v2 tag, so every peer reads it as before. Anything else is unchanged.
function wireHold(hold) {
  return typeof hold === 'string' && hold.startsWith(HOLD_V3_PREFIX) ? HOLD_V2_PREFIX + hold.slice(HOLD_V3_PREFIX.length) : hold;
}
// Is `v` a tagged hold hash of an earlier version than this Mac hashes with
// (a baseline the start-up upgrade re-stores or retires)?
function isOlderTaggedHold(v) {
  return typeof v === 'string' && v.startsWith(HOLD_V2_PREFIX) && currentHoldVersion() >= 3;
}
// Test-only seam: hash as the previous version did (a Mac one version behind,
// tests/r19-a-hold-mixed-version). null (the default) is HOLD_VERSION.
let holdVersionForTests = null;
function _setHoldVersionForTests(v) { holdVersionForTests = v === HOLD_VERSION - 1 ? v : null; }
function currentHoldVersion() { return holdVersionForTests || HOLD_VERSION; }
const CAPTURE_RELEASE_COLUMNS = Object.freeze(['title', 'release_type', 'release_date', 'updated_at']);
const CAPTURE_PAYLOAD_KEYS = Object.freeze(['source', 'isrc', 'spotifyTrackId', 'adamIds', 'titleAliases']);

function holdV2Applies(format, partition) {
  return format === EDITION_FORMAT_SERVICE && partition !== ORG_PARTITION && isBasePartition(partition);
}

function hasReleaseIdColumn(db, schema, table) {
  return db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().some((c) => c.name === 'release_id');
}

// Ids of this artist's releases that service-owned rows point at and no base
// row does (read from `schema`, the database whose rows are hashed).
// Known and accepted (verifier D3, 1.8.5): a release that NO row points at on
// this Mac (a base copy arrives without the writer's service rows) is hashed;
// the first capture here that points a service row at it moves it into this
// set, which changes the hold hash once: one "Use the team's data" hold, after
// which the new baseline holds. Leaving every unreferenced release out would
// remove that hold but also stop protecting a release made by hand here with
// no numbers yet (a base apply would drop it), so it stays.
// Real data (fixture, 5 releases): 3 had no base rows, so the first capture
// after the cutover raised that one hold.
function serviceOnlyReleaseIds(db, schema, accountId) {
  const svc = new Set();
  const base = new Set();
  for (const t of reg.TRAVEL_ARTIST) {
    if (t === 'releases' || !tableExists(db, schema, t) || !hasReleaseIdColumn(db, schema, t)) continue;
    const rule = qualifyRule(reg.partitionRule(t).svcSql, schema);
    const sql = `SELECT DISTINCT x.release_id AS id, (q.svc IS NOT NULL) AS s FROM ${schema}.${t} x JOIN (${rule}) q ON q.row_id = x.rowid WHERE q.account_id = ? AND x.release_id IS NOT NULL`;
    for (const r of db.prepare(sql).iterate(accountId)) (Number(r.s) ? svc : base).add(String(r.id));
  }
  for (const id of base) svc.delete(id);
  return svc;
}

// 1.8.5 (verifier D2): an AUTOMATIC cover (covers/auto-cover.js) is left out
// of the v2 hold too. A capture on the Manager (capture-extras ->
// applyCaptureArtwork) writes artworkUrl/artworkSource/artworkAt/artworkMatch
// into the base release payload and deletes artworkSuggestion/artworkRejected;
// the writer never gets those back, so every writer sweep was held again. The
// capture replaces a lookup cover or an older cover with no source as well, so
// those keys are dropped whenever the cover is not HAND-SET (the cover chain's
// 'manual' source, or a data: URL: Desktop's own upload, setReleaseArtwork,
// stores the image as a data: URL and leaves artworkSource untouched). A cover
// set, replaced or removed by hand is still held. Not held: removing an
// automatic cover by hand, or rejecting it (the team's next edition restores it).
// 1.9 hold v3 (fix round 1, verifier V3): "hand-set" is exactly what the
// automatic chain refuses to overwrite (covers/hand-set-cover.js, shared with
// auto-cover applyCover): source 'manual', or a data: URL whatever its source
// says (an upload before 1.8.3 kept the source it replaced). The version-2 rule
// keeps 1.8.3's own test (handSetCoverV2), so a baseline stored by 1.8.3 is
// still recomputed byte for byte (hold_hash_v2, the start-up upgrade).
const AUTO_COVER_KEYS = Object.freeze(['artworkUrl', 'artworkSource', 'artworkAt', 'artworkMatch', 'artworkSuggestion', 'artworkRejected']);
const handSetCover = isHandSetCover;
function handSetCoverV2(p) {
  return p.artworkSource === 'manual' || (typeof p.artworkUrl === 'string' && /^data:/i.test(p.artworkUrl));
}

function holdPayload(json, version) {
  let p;
  try { p = JSON.parse(json); } catch (_) { return json; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return json;
  const dropCover = !(version >= 3 ? handSetCover(p) : handSetCoverV2(p));
  const out = {};
  for (const k of Object.keys(p).sort()) {
    if (CAPTURE_PAYLOAD_KEYS.includes(k) || (dropCover && AUTO_COVER_KEYS.includes(k))) continue;
    out[k] = p[k];
  }
  return JSON.stringify(out);
}

// v3: the hand-set cover of a release left out of the hold, or null.
function handSetFields(row) {
  let p;
  try { p = JSON.parse(row.payload_json); } catch (_) { return null; }
  if (!p || typeof p !== 'object' || Array.isArray(p) || !handSetCover(p)) return null;
  return { handSet: String(row.id), artworkUrl: p.artworkUrl === undefined ? null : p.artworkUrl, artworkSource: p.artworkSource === undefined ? null : p.artworkSource };
}

// The v2+ hold entry of `releases` ({ rows, sha256_hold }). `skip`: release ids
// left out (v3: apart from their hand-set cover, an object line that never
// equals a row's array line). `rows` counts the rows hashed in full.
function hashReleasesHold(db, schema, where, params, skip, version = currentHoldVersion()) {
  const cols = db.prepare(`PRAGMA ${schema}.table_info(releases)`).all().map((c) => c.name);
  const masked = new Set([...(Object.hasOwn(reg.READER_WRITTEN_COLUMNS, 'releases') ? reg.READER_WRITTEN_COLUMNS.releases : []), ...CAPTURE_RELEASE_COLUMNS]);
  const hh = crypto.createHash('sha256');
  hh.update(JSON.stringify({ cols, hold: version }) + '\n');
  let rows = 0;
  const stmt = db.prepare(`SELECT * FROM ${schema}.releases ${where} ORDER BY ${orderClause(db, schema, 'releases')}`);
  for (const row of stmt.iterate(...params)) {
    if (skip.has(String(row.id))) {
      const hand = version >= 3 ? handSetFields(row) : null;
      if (hand) hh.update(JSON.stringify(hand) + '\n');
      continue;
    }
    rows += 1;
    hh.update(JSON.stringify(cols.map((c) => {
      if (masked.has(c)) return null;
      if (c === 'payload_json' && typeof row[c] === 'string') return holdPayload(row[c], version);
      return canonicalValue(row[c]);
    })) + '\n');
  }
  return { rows, sha256_hold: hh.digest('hex') };
}

// Does a stored hold baseline (a string) match the local rows? `h` is a
// partitionContentHash result (or { hold_hash, hold_hash_v1 }). A tagged
// baseline matches only the rows' current hash exactly: an older version's
// tagged baseline is never compared by its own rule here (fix round 1,
// verifier V1: the start-up upgrade re-stores or retires it), and a retired
// one matches nothing. A v1 baseline (untagged, made before 1.8.3 or in
// format 1) is compared with the rows' v1 hash, which sees every column.
function holdMatches(h, stored) {
  if (!h || typeof stored !== 'string' || !stored) return false;
  if (stored === h.hold_hash) return true;
  if (stored.startsWith(HOLD_V2_PREFIX) || stored.startsWith(HOLD_V3_PREFIX) || stored.startsWith(HOLD_RETIRED_PREFIX)) return false;
  return typeof h.hold_hash_v1 === 'string' && stored === h.hold_hash_v1;
}

// ---- U3 (release 18 safety net): the manifest fingerprint ----------------
// An optional, SIGNED manifest field (it travels inside the edition file) that
// is deliberately NOT part of content_hash: an older reader ignores it and the
// content hash of the same rows is unchanged. Never copied into the server's
// manifest_meta (an allow-list in the publishers).
//   { v: 1, hold_hash, tables: { <table>: { rows, sha256_hold } }, app_version }
const FINGERPRINT_VERSION = 1;
let appVersionMemo;
function appVersion() {
  if (appVersionMemo === undefined) {
    try { appVersionMemo = String(require('../../../package.json').version || '') || null; } catch (_) { appVersionMemo = null; }
  }
  return appVersionMemo;
}
// U4: `shrinkAck` (the writer chose "publish anyway" past a shrink check) rides
// in the fingerprint as { reason: 'publish_anyway', at, tables: { t: { before, after } } }.
function cleanShrinkAck(ack) {
  if (!ack || typeof ack !== 'object') return null;
  const tables = {};
  for (const [t, v] of Object.entries(ack.tables && typeof ack.tables === 'object' ? ack.tables : {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(t) || !v || typeof v !== 'object') continue;
    tables[t] = { before: Math.max(0, Math.floor(Number(v.before) || 0)), after: Math.max(0, Math.floor(Number(v.after) || 0)) };
  }
  const at = typeof ack.at === 'string' && !Number.isNaN(Date.parse(ack.at)) ? new Date(ack.at).toISOString() : null;
  return { reason: 'publish_anyway', at, tables };
}
function manifestFingerprint(hold, holdTables, version, shrinkAck) {
  const tables = {};
  for (const name of Object.keys(holdTables || {}).sort()) tables[name] = { rows: holdTables[name].rows, sha256_hold: holdTables[name].sha256_hold };
  const ack = cleanShrinkAck(shrinkAck);
  return { v: FINGERPRINT_VERSION, hold_hash: wireHold(hold), tables, app_version: typeof version === 'string' && version ? version : appVersion(), ...(ack ? { shrink_ack: ack } : {}) };
}

function contentHash(partition, tables, sidecars, format = EDITION_FORMAT) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ format, partition }));
  for (const name of Object.keys(tables).sort()) h.update(`\n${name}:${tables[name].sha256_canonical}:${tables[name].rows}`);
  h.update('\n' + JSON.stringify(sidecars || null));
  return h.digest('hex');
}

// ---- sidecars ---------------------------------------------------------------
function buildRosterSidecar(accountsData, artistIds) {
  // Same platform allowlist as the setup-profile export (enabled/username/url/pageId).
  const { _sanitizePlatforms } = require('../../setup-profile');
  const want = new Set(artistIds);
  const list = Array.isArray(accountsData && accountsData.accounts) ? accountsData.accounts : [];
  return {
    accounts: list
      .filter((a) => a && typeof a.id === 'string' && want.has(a.id))
      .map((a) => ({ id: a.id, name: String(a.name || '').trim() || 'Untitled artist', platforms: _sanitizePlatforms(a.platforms) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

function buildSettingsSidecar(settings) {
  const wt = require('../../workspace-transfer');
  for (const k of EDITION_SETTINGS_KEYS) {
    if (!wt.TRANSFERABLE_SETTINGS_KEYS.includes(k)) throw editionError('E_EDITION_SETTINGS', `${k} is not a transferable setting`);
  }
  const clean = wt._stripSecretKeys(wt._sanitizeSettings(settings || {}));
  const out = {};
  for (const k of EDITION_SETTINGS_KEYS) {
    if (!Object.hasOwn(clean, k)) continue;
    // fix16 mop-up (edition-write-r2-6): the identity keys have one plain
    // type; any other shape is not something this Mac set through the app.
    if (Object.hasOwn(EDITION_SETTING_TYPES, k) && typeof clean[k] !== EDITION_SETTING_TYPES[k]) continue;
    out[k] = clean[k];
  }
  return out;
}

// apply2 (critic c2-M1): the artists this writer MERGED away, as
// { <merged-away id>: <team artist it went into> }. A reader may move its own
// rows onto a twin post only for these (edition-apply foldTwin): an artist that
// was only archived or removed folds into nobody. Read from the writer's own
// merge journal (artist-merge.js: a 'tool_merge:<token>' @meta plan row, undone
// when its '<change>_undo' @meta undo row exists), following a chain of merges
// to the artist still on the team. Only ids off the team that end on it are
// listed; null when there are none (so an org edition without a merge hashes
// exactly as before).
const MERGE_UNDO_SUFFIX = '_undo';
function teamMerges(db, schema, teamIds) {
  if (!tableExists(db, schema, 'data_change_log')) return null;
  const team = new Set(teamIds);
  const undone = new Set(db.prepare(`SELECT DISTINCT change FROM ${schema}.data_change_log
    WHERE table_name = 'tool' AND row_id = '@meta' AND column_name = 'undo'`).all()
    .map((r) => String(r.change)).filter((c) => c.endsWith(MERGE_UNDO_SUFFIX)).map((c) => c.slice(0, -MERGE_UNDO_SUFFIX.length)));
  const into = new Map();
  for (const r of db.prepare(`SELECT change, new_value FROM ${schema}.data_change_log
    WHERE table_name = 'tool' AND row_id = '@meta' AND column_name = 'plan' AND change LIKE 'tool_merge:%' ORDER BY id`).all()) {
    if (undone.has(String(r.change))) continue;
    let m = null;
    try { m = JSON.parse(r.new_value); } catch (_) { m = null; }
    if (!m || m.kind !== 'merge' || typeof m.fromId !== 'string' || typeof m.toId !== 'string' || !m.fromId || !m.toId || m.fromId === m.toId) continue;
    into.set(m.fromId, m.toId);
  }
  const out = {};
  for (const from of [...into.keys()].sort()) {
    if (team.has(from)) continue;
    let cur = into.get(from);
    for (let i = 0; i < 16 && !team.has(cur) && into.has(cur); i++) cur = into.get(cur);
    if (team.has(cur)) out[from] = cur;
  }
  return Object.keys(out).length ? out : null;
}

// The org edition's sidecars. `merges` rides inside the sidecars (signed, and in
// the content hash) and only when there is one, so a reader on an older build
// verifies the edition unchanged and simply ignores it.
function orgSidecars(db, schema, opts, artists) {
  const ids = artists.map(partitionAccountId);
  const merges = teamMerges(db, schema, ids);
  return {
    roster: buildRosterSidecar(opts.accounts, ids),
    settings: buildSettingsSidecar(opts.settings),
    ...(merges ? { merges } : {}),
  };
}

// ---- as_of ------------------------------------------------------------------
function computeAsOf(db, schema, tables) {
  const asOf = {};
  for (const t of tables) {
    const cols = new Set(db.prepare(`PRAGMA ${schema}.table_info(${t})`).all().map((c) => c.name));
    if (!cols.has('platform_key')) continue;
    const col = cols.has('captured_at') ? 'captured_at' : (cols.has('scraped_at') ? 'scraped_at' : null);
    if (!col) continue;
    const rows = db.prepare(`SELECT platform_key AS k, MAX(${col}) AS v FROM ${schema}.${t} WHERE platform_key IS NOT NULL AND ${col} IS NOT NULL GROUP BY platform_key`).all();
    for (const r of rows) {
      const v = String(r.v);
      if (!asOf[r.k] || v > asOf[r.k]) asOf[r.k] = v;
    }
  }
  return Object.fromEntries(Object.keys(asOf).sort().map((k) => [k, asOf[k]]));
}

// ---- reading the source (read only) -----------------------------------------
function withSource(sourceDbPath, fn) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`ATTACH DATABASE ${sqlString(readOnlyUri(sourceDbPath))} AS src`);
    return fn(db);
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
}

// The writer's collection facts for one artist (read-only connection).
function collectionDoc(sourceDbPath, accountId) {
  const cs = require('../read-models/presentation/collection/collector-status');
  const db = new DatabaseSync(sourceDbPath, { readOnly: true });
  try { return cs.collectionFactsForEdition(db, accountId); } finally { try { db.close(); } catch (_) { /* ignore */ } }
}

// Artist partitions the writer publishes: every non-archived artist row.
function listArtistPartitions(sourceDbPath) {
  return withSource(sourceDbPath, (db) => db.prepare(
    'SELECT id FROM src.accounts WHERE archived_at IS NULL ORDER BY id'
  ).all().map((r) => artistPartition(r.id)));
}

// Content-hash extras of an artist edition. Cover sha256s are deliberately NOT
// part of it (they follow the writer's local small-cover cache, which pruning or
// a late download changes without the data changing): they ride in the manifest,
// which is signed as part of the edition file, so readers still verify cover
// bytes against a signed hash. The second argument is accepted and ignored so
// old call sites keep working. A covers-only change is carried by the next data
// edition; it never forces one.
function artistExtras(collectionSha) {
  return collectionSha ? { collection: collectionSha } : null;
}

// { <sha1 cover key>: { sha256, ext } } for covers the writer holds, read from
// the edition's own releases rows (main schema of the build db).
function manifestCovers(db, accountId, coverDir, now) {
  const coverProtocol = require('../../cover-protocol');
  const out = {};
  let rows = [];
  try { rows = db.prepare('SELECT payload_json FROM main.releases WHERE account_id = ? ORDER BY id').all(accountId); } catch (_) { rows = []; }
  const keys = new Set();
  for (const r of rows) {
    try { const p = JSON.parse(r.payload_json || 'null'); if (p && typeof p.artworkUrl === 'string' && p.artworkUrl) keys.add(coverProtocol.coverKey(p.artworkUrl)); } catch (_) { /* skip */ }
  }
  for (const key of [...keys].sort()) {
    const file = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), coverDir);
    if (!file) continue;
    let bytes;
    try { bytes = fs.readFileSync(file.file); } catch (_) { continue; }
    out[key] = { sha256: crypto.createHash('sha256').update(bytes).digest('hex'), ext: file.contentType === 'image/png' ? 'png' : 'jpg' };
  }
  // Recent post thumbnails the writer already holds (windowed + budgeted).
  const sel = require('./edition-covers').selectPostThumbs({ db, accountId, userDataDir: coverDir, now, q: 'main.', exclude: keys });
  for (const e of sel.entries) out[e.key] = { sha256: e.sha256, ext: e.ext };
  return Object.keys(out).length ? out : null;
}

// The writer's breaking schema files (migration-compat), signed into every
// manifest (fix16 sync-apply C7): a reader that does not know the writer's newest
// files trusts only this list to tell whether a gap is breaking.
function breakingMigrations() {
  const compat = require('./migration-compat');
  return compat.FILES.filter((f) => compat.MIGRATIONS[f].kind === 'breaking');
}

function lastBuilt(db, schema, partition) {
  if (!tableExists(db, schema, 'edition_writer_state')) return null;
  return db.prepare(`SELECT * FROM ${schema}.edition_writer_state WHERE partition = ?`).get(partition) || null;
}

/**
 * Build one partition's edition.
 *   sourceDbPath  the writer's database (opened read-only)
 *   partition     'org' | 'artist:<account id>'
 *   outDir        where the .sqlite.gz lands (created if missing)
 *   accounts      accounts.json object (org partition roster sidecar)
 *   settings      settings object (org partition settings sidecar)
 *   now           ISO clock for built_at (default: now)
 *   writerHead    test seam: override the schema head written to the manifest
 *   maxBytes      size ceiling (default 45 MB)
 *   force         build even when unchanged
 *   minSeq        floor for the new seq (the server head's seq + 1 after a Restore)
 *   coverDir      the writer's userData: cover sha256s go into the signed manifest
 *   breakingMigrations  test seam: the writer's breaking files (default: migration-compat;
 *                 null = an older build that signed no list)
 */
function buildEdition(opts) {
  const { sourceDbPath, partition, outDir } = opts || {};
  if (!sourceDbPath || !fs.existsSync(sourceDbPath)) throw editionError('E_EDITION_SOURCE', 'source database not found');
  if (!outDir) throw editionError('E_EDITION_ARGS', 'outDir is required');
  const isOrg = partition === ORG_PARTITION;
  const accountId = isOrg ? null : partitionAccountId(partition);
  if (!isOrg && !accountId) throw editionError('E_EDITION_ARGS', `bad partition ${partition}`);
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : MAX_EDITION_BYTES;
  if (!isOrg && !isBasePartition(partition)) throw editionError('E_EDITION_ARGS', `bad partition ${partition} (service partitions build with service-edition-build)`);
  const format = buildFormat(opts);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-edition-'));
  const tmpDb = path.join(tmpDir, 'edition.sqlite');
  let db = null;
  try {
    db = new DatabaseSync(tmpDb);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('PRAGMA journal_mode = OFF');
    db.exec('PRAGMA synchronous = OFF');
    db.exec(`ATTACH DATABASE ${sqlString(readOnlyUri(sourceDbPath))} AS src`);

    const writerHead = opts.writerHead || schemaHead(db, 'src');
    if (!writerHead) throw editionError('E_EDITION_SOURCE', 'source database has no schema head');

    const travelling = tablesFor(partition).filter((t) => tableExists(db, 'src', t));
    db.exec('BEGIN');
    for (const t of travelling) {
      if (reg.classify(t) === 'LOCAL_ONLY' || !reg.classify(t)) throw editionError('E_EDITION_LOCAL_TABLE', `${t} may not travel`);
      const ddl = db.prepare("SELECT sql FROM src.sqlite_master WHERE type = 'table' AND name = ?").get(t).sql;
      db.exec(ddl); // unqualified CREATE lands in main (the edition file)
      if (isOrg) {
        db.exec(`INSERT INTO main.${t} SELECT * FROM src.${t}`);
      } else if (v2Split(format, partition, t)) {
        const { cols } = sfh.sfColumns(db, 'src', t);
        const list = cols.map((c) => `"${c}"`).join(', ');
        db.prepare(`INSERT INTO main.${t} (${list}) SELECT ${list} FROM src.${t} ${baseRowsWhere(t, 'src')} ORDER BY ${sfh.copyOrderSql(db, 'src', t)}`).run(accountId);
      } else {
        const rule = qualifyRule(reg.partitionRule(t).sql, 'src');
        db.prepare(`INSERT INTO main.${t} SELECT * FROM src.${t} WHERE rowid IN (SELECT row_id FROM (${rule}) WHERE account_id = ?)`).run(accountId);
      }
    }
    db.exec('COMMIT');

    const tables = {};
    const holdTables = {};
    for (const t of travelling) {
      if (v2Split(format, partition, t)) {
        const r = sfh.hashServiceRows(db, 'main', t);
        tables[t] = r;
        holdTables[t] = { rows: r.rows, sha256_hold: r.sha256_canonical };
      } else { const r = hashRows(db, 'main', t); tables[t] = r.table; holdTables[t] = r.hold; }
    }
    // 1.8.3 hold v2: the service references are read from the SOURCE (a
    // format-2 base edition carries no service rows).
    const holdVersion = currentHoldVersion();
    const holdV2 = holdV2Applies(format, partition) ? { ...holdTables } : null;
    if (holdV2 && holdV2.releases) holdV2.releases = hashReleasesHold(db, 'main', '', [], serviceOnlyReleaseIds(db, 'src', accountId), holdVersion);

    let sidecars = null;
    let artists = null;
    if (isOrg) {
      artists = db.prepare('SELECT id FROM src.accounts WHERE archived_at IS NULL ORDER BY id').all().map((r) => artistPartition(r.id));
      sidecars = orgSidecars(db, 'src', opts, artists);
    }
    let collection = null;
    if (!isOrg) {
      const doc = collectionDoc(sourceDbPath, accountId);
      if (doc) {
        const json = JSON.stringify(doc);
        collection = { sha256: crypto.createHash('sha256').update(json).digest('hex'), bytes: Buffer.byteLength(json) };
        db.exec(`CREATE TABLE main.${COLLECTION_TABLE} (json TEXT NOT NULL)`);
        db.prepare(`INSERT INTO main.${COLLECTION_TABLE} (json) VALUES (?)`).run(json);
      }
    }
    // R3: the sha256 of every cover file this artist's rows reference, as held
    // by the writer (opts.coverDir = its userData). It rides in the SIGNED
    // manifest and the content hash, so a reader can verify cover bytes that
    // arrive from Storage (which any org admin may write).
    const coverHashes = (!isOrg && opts.coverDir) ? manifestCovers(db, accountId, opts.coverDir, opts.now) : null;
    const hash = contentHash(partition, tables, isOrg ? { artists, sidecars } : artistExtras(collection && collection.sha256), format);
    const last = lastBuilt(db, 'src', partition) || (opts.lastState && opts.lastState[partition]) || null;
    if (!opts.force && last && last.content_hash === hash) return null;
    // D2: the local writer state can be rolled back by a Restore; the caller
    // passes the server head's seq + 1 as a floor so a new edition never reuses
    // a committed seq (and never overwrites its object).
    const localNext = (last && Number(last.seq) > 0 ? Number(last.seq) : 0) + 1;
    const seq = Math.max(localNext, Number.isInteger(opts.minSeq) && opts.minSeq > 0 ? opts.minSeq : 1);

    const hold = holdV2 ? holdHash(partition, holdV2, format, holdVersion) : holdHash(partition, holdTables, format);
    const manifest = {
      format,
      ...(format === EDITION_FORMAT_SERVICE ? { kind: isOrg ? 'org' : 'base' } : {}),
      partition,
      seq,
      writer_head: writerHead,
      built_at: opts.now || new Date().toISOString(),
      as_of: computeAsOf(db, 'main', travelling),
      tables,
      content_hash: hash,
      // opts.breakingMigrations: test seam (an array, or null for a pre-C7 build without the list).
      ...(opts.breakingMigrations === null ? {} : { breaking_migrations: Array.isArray(opts.breakingMigrations) ? opts.breakingMigrations.map(String) : breakingMigrations() }),
      ...(collection ? { collection } : {}),
      ...(coverHashes ? { covers: coverHashes } : {}),
      ...(isOrg ? { artists, sidecars } : {}),
      // U3: signed (inside the edition file), never part of content_hash.
      fingerprint: manifestFingerprint(hold, holdV2 || holdTables, opts.appVersion, opts.shrinkAck),
    };
    db.exec(`CREATE TABLE main.${MANIFEST_TABLE} (json TEXT NOT NULL)`);
    db.prepare(`INSERT INTO main.${MANIFEST_TABLE} (json) VALUES (?)`).run(JSON.stringify(manifest));

    // Assert: nothing but travelling tables of this scope + the manifest.
    const allowed = new Set([...tablesFor(partition), MANIFEST_TABLE, ...(isOrg ? [] : [COLLECTION_TABLE])]);
    for (const { name } of db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table'").all()) {
      if (!allowed.has(name)) throw editionError('E_EDITION_LOCAL_TABLE', `${name} is not allowed in a ${isOrg ? 'org' : 'artist'} edition`);
    }
    db.exec('DETACH DATABASE src');
    db.close();
    db = null;

    const gz = zlib.gzipSync(fs.readFileSync(tmpDb), { level: 9 });
    if (gz.length > maxBytes) {
      throw editionError('E_EDITION_TOO_LARGE', `edition ${partition} is ${gz.length} bytes, over the ${maxBytes}-byte limit`, { sizeBytes: gz.length });
    }
    fs.mkdirSync(outDir, { recursive: true });
    const filePath = path.join(outDir, `${partition.replace(/[^A-Za-z0-9_-]/g, '_')}.${seq}.sqlite.gz`);
    fs.writeFileSync(filePath, gz);
    return {
      partition,
      seq,
      filePath,
      sha256: crypto.createHash('sha256').update(gz).digest('hex'),
      sizeBytes: gz.length,
      manifest,
      // C1: not in the manifest. 1.8.3: v2 (tagged) for a format-2 base
      // partition; holdHashV1 is the pre-1.8.3 hash of the same rows (holdMatches).
      holdHash: hold,
      holdHashV1: holdHash(partition, holdTables, format),
    };
  } finally {
    if (db) { try { db.exec('ROLLBACK'); } catch (_) { /* none open */ } try { db.close(); } catch (_) { /* ignore */ } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * fix16 sync-role C5: the partition's canonical content hash WITHOUT building an
 * edition file (no temp file, no gzip): the same table hashes and the same
 * content_hash buildEdition would write into the manifest, read straight from
 * the source through a read-only ATTACH. A test pins the parity with buildEdition.
 * Also hold_hash (critic C1, see hashRows): what the demotion hold compares.
 * opts.db (+ opts.schema, default 'main'): hash through an open connection
 * instead (the apply's own transaction, to read the rows it is about to commit);
 * the collection document is then read only when sourceDbPath is given.
 *   { partition, content_hash, hold_hash, tables, collection (sha256 or null) }
 */
function partitionContentHash(opts) {
  const { sourceDbPath, partition } = opts || {};
  const viaDb = !!(opts && opts.db);
  if (!viaDb && (!sourceDbPath || !fs.existsSync(sourceDbPath))) throw editionError('E_EDITION_SOURCE', 'source database not found');
  const isOrg = partition === ORG_PARTITION;
  const accountId = isOrg ? null : partitionAccountId(partition);
  if (!isOrg && !accountId) throw editionError('E_EDITION_ARGS', `bad partition ${partition}`);
  const format = buildFormat(opts);
  const run = viaDb ? (fn) => fn(opts.db, opts.schema || 'main') : (fn) => withSource(sourceDbPath, (db) => fn(db, 'src'));
  const holdTables = {};
  // 1.8.3 hold v2 (see hashReleasesHold): only `releases` differs from v1.
  // 1.9: holdV2 is the current version's entry; prevReleases the same rows by
  // the version-2 rule (hold_hash_v2), hashed only when opts.holdV2 asks for it
  // (the start-up upgrade of a baseline stored by 1.8.3), never on a check.
  const holdVersion = currentHoldVersion();
  let skipReleases = null;
  const holdV2 = {};
  let prevReleases = null;
  const tables = run((db, schema) => {
    const out = {};
    if (holdV2Applies(format, partition)) skipReleases = serviceOnlyReleaseIds(db, schema, accountId);
    for (const t of tablesFor(partition).filter((x) => tableExists(db, schema, x))) {
      if (v2Split(format, partition, t)) {
        const r = sfh.hashServiceRows(db, schema, t, baseRowsWhere(t, schema), [accountId]);
        out[t] = r;
        holdTables[t] = { rows: r.rows, sha256_hold: r.sha256_canonical };
        continue;
      }
      const where = isOrg ? '' : `WHERE rowid IN (SELECT row_id FROM (${qualifyRule(reg.partitionRule(t).sql, schema)}) WHERE account_id = ?)`;
      const r = hashRows(db, schema, t, where, isOrg ? [] : [accountId]);
      out[t] = r.table;
      holdTables[t] = r.hold;
      if (skipReleases && t === 'releases') {
        holdV2.releases = hashReleasesHold(db, schema, where, [accountId], skipReleases, holdVersion);
        if (holdVersion > 2 && opts.holdV2) prevReleases = hashReleasesHold(db, schema, where, [accountId], skipReleases, 2);
      }
    }
    return out;
  });
  let extras;
  let collection = null;
  if (isOrg) {
    extras = run((db, schema) => {
      const artists = db.prepare(`SELECT id FROM ${schema}.accounts WHERE archived_at IS NULL ORDER BY id`).all().map((r) => artistPartition(r.id));
      return { artists, sidecars: orgSidecars(db, schema, opts, artists) };
    });
  } else {
    const doc = sourceDbPath && fs.existsSync(sourceDbPath) ? collectionDoc(sourceDbPath, accountId) : null;
    collection = doc ? crypto.createHash('sha256').update(JSON.stringify(doc)).digest('hex') : null;
    extras = artistExtras(collection);
  }
  const holdV1 = holdHash(partition, holdTables, format);
  const hold = skipReleases ? holdHash(partition, { ...holdTables, ...holdV2 }, format, holdVersion) : holdV1;
  const holdPrev = skipReleases && prevReleases ? holdHash(partition, { ...holdTables, ...holdV2, releases: prevReleases }, format, 2) : null;
  // hold_tables: the per-table hold entries behind hold_hash (the post-apply
  // verify compares them one by one with the manifest fingerprint's tables).
  return { partition, format, content_hash: contentHash(partition, tables, extras, format), hold_hash: hold, hold_hash_v1: holdV1, hold_hash_v2: holdPrev, hold_tables: skipReleases ? { ...holdTables, ...holdV2 } : holdTables, tables, collection };
}

// The writer's last recorded build per partition (read-only):
// partition -> { seq, file_sha256 }. The publisher compares it with the server
// head to find partitions whose server copy is not this build (a Restore rolled
// the local state back, or another device signed the head).
function readWriterState(sourceDbPath) {
  return withSource(sourceDbPath, (db) => {
    const out = new Map();
    if (!tableExists(db, 'src', 'edition_writer_state')) return out;
    for (const r of db.prepare('SELECT partition, seq, file_sha256 FROM src.edition_writer_state').all()) {
      out.set(r.partition, { seq: Number(r.seq) || 0, file_sha256: r.file_sha256 || null });
    }
    return out;
  });
}

// Build every artist partition plus the org partition. Unchanged ones are skipped.
function buildAllEditions(opts) {
  const partitions = [...listArtistPartitions(opts.sourceDbPath), ORG_PARTITION];
  const built = [];
  const unchanged = [];
  for (const partition of partitions) {
    const r = buildEdition({ ...opts, partition });
    if (r) built.push(r); else unchanged.push(partition);
  }
  return { built, unchanged };
}

// Record a build in edition_writer_state (the publisher calls this after upload,
// with the app's writable handle). Writes this one table only.
function recordBuiltEdition(db, result) {
  db.prepare(`INSERT INTO edition_writer_state (partition, seq, content_hash, file_sha256, size_bytes, writer_head, built_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(partition) DO UPDATE SET seq = excluded.seq, content_hash = excluded.content_hash,
                file_sha256 = excluded.file_sha256, size_bytes = excluded.size_bytes,
                writer_head = excluded.writer_head, built_at = excluded.built_at`)
    .run(result.partition, result.seq, result.manifest.content_hash, result.sha256, result.sizeBytes,
      result.manifest.writer_head, result.manifest.built_at);
}

module.exports = {
  EDITION_FORMAT,
  EDITION_FORMAT_SERVICE,
  serviceEditionsEnabled,
  buildFormat,
  isBasePartition,
  MAX_EDITION_BYTES,
  MANIFEST_TABLE,
  COLLECTION_TABLE,
  ORG_PARTITION,
  EDITION_SETTINGS_KEYS,
  artistPartition,
  partitionAccountId,
  buildEdition,
  buildAllEditions,
  partitionContentHash,
  breakingMigrations,
  listArtistPartitions,
  readWriterState,
  recordBuiltEdition,
  holdMatches,
  manifestFingerprint,
  appVersion,
  FINGERPRINT_VERSION,
  HOLD_VERSION,
  HOLD_V2_PREFIX,
  HOLD_V3_PREFIX,
  HOLD_RETIRED_PREFIX,
  wireHold,
  isOlderTaggedHold,
  CAPTURE_RELEASE_COLUMNS,
  CAPTURE_PAYLOAD_KEYS,
  AUTO_COVER_KEYS,
  _setHoldVersionForTests,
  // shared with edition-apply.js
  _internal: { editionError, readOnlyUri, sqlString, qualifyRule, tableExists, schemaHead, tablesFor, hashTable, contentHash, artistExtras, buildRosterSidecar, buildSettingsSidecar, computeAsOf, baseRowsWhere, v2Split, holdV2Applies, serviceOnlyReleaseIds, handSetCover },
};
