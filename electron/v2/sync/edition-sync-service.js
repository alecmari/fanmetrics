'use strict';

// PLAN-SYNC-1.7: the edition sync SERVICE facade (U6 + U7b + U8 + U10 heartbeat).
//
// createEditionSyncService(deps) -> { start, stop, status, publishNow, checkNow,
//   notifyDataChanged, role }
//
//   role()   'writer'  signed in AND the SERVER says this device is the org's evidence writer
//            'reader'  signed in AND the SERVER says it is not
//            'off'     not signed in / no org / no install id / standing UNKNOWN
//   ROLE SOURCE (sync verifier D1, 2026-09-30): the server's own answer, never a
//   local guess. public.device_touch (supabase/platform-migrations/0008 §10,
//   SYNC-17) returns `evidence_writer` = (devices.evidence_writer_at IS NOT NULL)
//   and `device_id` for THIS install's live device row; it is the call the
//   heartbeat already makes, so the answer costs no extra request. The team
//   controller's `evidenceWriter` is NOT used: it is only filled on the legacy
//   sync failure path and reads false on a writer that never probed.
//   Unknown standing (no answer yet, refused, signed out) is 'off': neither
//   publish nor receive. It is never defaulted to 'reader'.
//   start()  one heartbeat first (the launch beat), then every 6 h; the role is
//            re-derived on every beat AND on every 30-min tick (which retries
//            the beat only while the standing is unknown), and the components
//            are swapped when it changes: entering 'writer' stops the receiver
//            and arms the publisher; entering 'reader' stops the publisher and
//            starts the receiver; 'off' stops both.
//   notifyDataChanged()  call after a sweep, an import or an edit commits
//            (writer only; the publisher debounces 2 min quiet / 30 min spacing).
//   publishNow() / checkNow()  the "Publish now" / "Check now" buttons.
//   status() { role, publisher, receiver, heartbeat, writerLabel, deviceLabels }
//            for the U9 panel. `deviceLabels` maps devices.id -> device_label and
//            `writerLabel` is the label of the device that signed the newest
//            applied edition (null until the roster has been read; needs the
//            optional `listDevices` dep, else both stay empty/null).
//
// Nothing in this file opens a socket: `relay` is injected (edition-relay.js
// makeEditionRelay in the app, tests/helpers/fake-edition-relay.js in tests).
//
// ---------------------------------------------------------------------------
// WIRING (for the orchestrator; main.js + IPC are NOT edited by this unit)
// ---------------------------------------------------------------------------
//   // electron/main.js, after the DB bootstrap and the team controller exist:
//   const { createEditionSyncService } = require('./v2/sync/edition-sync-service');
//   const { makeEditionRelay } = require('./v2/sync/edition-relay');
//   const { describeRelayConfig } = require('./team/relay-config');
//   const { resolveSyncWiring } = require('./v2/sync/sync-identity');
//   const editionSync = createEditionSyncService({
//     relay: makeEditionRelay({
//       config: describeRelayConfig(),
//       getAccessToken: async () => (await cloudSession.getSession()).access_token, // user JWT
//     }),
//     // orgId/installId from resolveSyncWiring (as controller._resolveIdentityRpcArgs does).
//     // isWriter is NOT taken from here: the service reads it from device_touch.
//     getIdentity: async () => {
//       const w = resolveSyncWiring({ settings, session, identity }) || {};
//       return { signedIn: !!w.orgId && !!w.installId, orgId: w.orgId, installId: w.installId };
//     },
//     getSigningKey: async () => readDeviceIdentity(deviceKeyStore).signPrivPkcs8,
//     sourceDbPath: dbPath,                          // electron/v2/db path of the live DB
//     getDb: () => require('./v2/db').getDb(),       // writable app handle
//     userDataDir: app.getPath('userData'),
//     getAccounts: () => accountsStore.loadAccountsSync(),
//     getSettings: () => settingsStore.loadSettingsSync(),
//     onApplied: () => broadcast('data:changed'),    // refresh screens after an apply
//     log,
//   });
//   editionSync.start();
//   app.on('before-quit', () => editionSync.stop());
//   // after each sweep / import / edit commit (next to ambientSync.notifyCapture()):
//   editionSync.notifyDataChanged();
//   // IPC (later unit): edition:status -> editionSync.status(),
//   //   edition:publishNow -> editionSync.publishNow(), edition:checkNow -> editionSync.checkNow()
//
// OBSERVATION DRAIN (owner decision 2026-09-30: switched off for editions orgs).
// The old observation push/pull is kept in code; electron/team/ambient-sync.js
// asks observationDrainEnabled(settings) before each automatic sync. Setting
// `editionSync: true` turns editions on and the ambient drain off unless
// `observationDrain: true` is also set.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createEditionPublisher } = require('./edition-publisher');
const { createEditionReceiver } = require('./edition-receiver');
const { createEditionHeartbeat } = require('./edition-heartbeat');
const build = require('./edition-build');
const reg = require('./edition-tables');

// fix16 sync-role: two small JSON sidecars next to reader-state.json.
//   demotion.json   { checked: <fingerprint of edition_writer_state>, hold: null | {...} }
//                   A Mac that published editions and is now a reader must not
//                   apply the new writer's editions over rows it never
//                   published (edition-apply deletes an artist's rows before it
//                   inserts the edition's). The check runs once per writer-state
//                   fingerprint; unpublished rows put the receiver on HOLD, with a
//                   backup copy of the database, until releaseDemotionHold().
//   reader-org.json { orgId }  the org the received partitions belong to. A
//                   different org wipes them and the cursor before anything is
//                   received (no mixed-org data, no stale cursor).
//   published-collection.json { <partition>: [{ content_hash, collection }] }
//                   the collection-status sha of the last few editions this Mac
//                   built as writer, so the demotion check can tell "only the local run
//                   log moved" from "rows changed" (critic C1, revision 3).
//   local-edits.json { at, received, fingerprints }  written by the Tools reader
//                   guard when an owner tool runs over received rows while sharing
//                   is off or the Mac is signed out (merge-move-r2-7). `received`
//                   is the snapshot of received rowids taken before the first
//                   edit; `fingerprints` identifies each of those rows.
//                   The next time this Mac is a reader and the local rows differ
//                   from the team's, the receiver is HELD (kind 'rejoin', with a
//                   backup) until the user chooses the team's data
//                   (releaseDemotionHold); only then are the re-receivable
//                   partitions cleared and re-applied in full. A spell as WRITER
//                   drops the marker only once a publish cycle succeeds in full.
//                   An org switch over the marker, or over partitions this Mac
//                   published, is HELD too (kind 'org_switch').
const DEMOTION_FILE = 'demotion.json';
const READER_ORG_FILE = 'reader-org.json';
const PUBLISHED_COLLECTION_FILE = 'published-collection.json';
// fix16 w-sync critic C1: { partition: { received: hold hash, at } } for the
// artists this Mac published, recorded after each apply that commits.
const HOLD_BASELINES_FILE = 'hold-baselines.json';
// critic C2: the reset backups that hold rows a reset cleared; never pruned.
const RESET_BACKUPS_FILE = 'reset-backups.json';
const LOCAL_EDITS_FILE = 'local-edits.json';
// Release 18 sync-wire fix round 2: { at } written the first time this Mac, as
// the main computer, built a FORMAT-2 base edition or recorded the team
// cutover. It lives in the editions work folder, not in settings, so a
// settings reset that loses teamStreamingCutoverAt leaves it: the proof that
// teammates may already hold format-2 bases (cutoverLost) and that the main
// computer's writes must keep their lease (writerUnleased).
const CUTOVER_SEEN_FILE = 'cutover-seen.json';
// Sync-wire fix round 3 (low): { at } written when the team server, asked by
// this Mac as the main computer, showed no sign of a cutover (no service head
// from another device, no lease held by a teammate). "No record here" is not
// proof on a fresh profile or a new main computer, so the main computer writes
// unleased only after the server was asked once on this Mac (this file), and
// the file lets an offline boot keep writing unleased. Removed when this Mac
// is told it is a reader, or when the server shows the team cut over.
const PRECUTOVER_CONFIRMED_FILE = 'precutover-confirmed.json';
const FACTS_TABLE = 'edition_collection_facts';
// Release 18 safety net U4 (the reader's shrink check), next to demotion.json:
//   shrink-blocks.json    { <partition>: entry }  enforce mode: the team's copy
//                         was refused, this Mac's data kept (skipped until a
//                         newer copy, acceptShrink or keepCurrent)
//   shrink-warnings.json  { <partition>: entry }  warn mode (the default): the
//                         copy applied; the record stays until dismissed
//   shrink-accepted.json  { <partition>: { content_hash, seq, sha256, at } }
//                         the user accepted exactly that copy
//   entry = { partition, serverKey, seq, sha256, content_hash, before, after,
//             lost, pct, trips, tables, at, kind, mode }
const SHRINK_BLOCKS_FILE = 'shrink-blocks.json';
const SHRINK_WARNINGS_FILE = 'shrink-warnings.json';
const SHRINK_ACCEPTED_FILE = 'shrink-accepted.json';

function readJsonFile(file) {
  try { const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); return o && typeof o === 'object' ? o : null; } catch (_) { return null; }
}
function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
function stoppedError() {
  const err = new Error('edition sync was stopped');
  err.code = 'E_EDITION_STOPPED';
  return err;
}

/** Observation drain gate (owner 2026-09-30): OFF for v1 regardless of editionSync; opt-in only. */
function observationDrainEnabled(settings) {
  return !!settings && typeof settings === 'object' && settings.observationDrain === true;
}

/** Unknown standing (isWriter not a boolean) is 'off', never 'reader' (D1b). */
function roleOf(identity) {
  if (!identity || !identity.signedIn || !identity.orgId || !identity.installId) return 'off';
  if (identity.isWriter === true) return 'writer';
  if (identity.isWriter === false) return 'reader';
  return 'off';
}

/**
 * Called by the backup restore flow after the database file was swapped (R2).
 * The reader's JSON status is a cache of edition_reader_state; after a restore
 * it may claim seqs the restored DB never applied, so it is removed and the
 * receiver re-derives everything from the DB. Never throws.
 */
function resetAfterRestore(userDataDir) {
  if (!userDataDir) return false;
  try {
    fs.rmSync(path.join(userDataDir, 'editions', 'reader-state.json'), { force: true });
    return true;
  } catch (_) { return false; }
}

// sync-role2 (critic open item, medium): which rows were RECEIVED, taken before
// the first owner tool runs over them. A merge or move keeps each row's id and
// only rewrites account_id, so a received row moved into an artist the team
// does not publish (a local-only artist) is found again by its rowid on re-join
// and given back to its partition; without that, the team's edition for the
// source artist collides with it and is refused forever. Per received account,
// per travelling artist table: sorted [lo, hi] rowid runs.
//
// sync-role2 rev 2 (critic C3): a rowid alone does not identify a row. A tool
// that deletes a received row frees its rowid, and SQLite may give it to a row
// of the user's own artist later. So every snapshot row also carries an
// identity fingerprint: its natural key (edition-tables) without the partition
// column, which a merge or move never changes. A row is reclaimed only when its
// rowid AND its fingerprint still match; anything else is left where it is.
// Stored as one string per account and table: FP_LEN hex chars per row, in the
// order of the runs.
const FP_LEN = 8;
// FU-ROLE (sync-role2, medium): fingerprint version 2. The move tool renames a
// row's platform slot when the target's slot is taken (platform_key, goals
// .platform, posts.canonical_key), and a merge re-points child rows at the
// target's twin (post_id, release_id, ... and the text refs). Version 1 hashed
// platform_key, so a moved row never matched its snapshot again and the
// received artist's edition collided with it forever. Version 2 leaves out
// every column an owner tool may rewrite; the rowid still has to match too.
// Markers written before (no `fpv`) are read with version 1.
const FP_VERSION = 2;
const TOOL_REWRITTEN_COLUMNS = new Set([
  'platform_key', 'platform', 'canonical_key',
  'post_id', 'release_id', 'pitch_submission_id', 'submission_id', 'pitch_id',
  'scope_ref', 'release_ref',
]);
const identityCache = new WeakMap();
// Fix round 3 (re-review, verifier 3): the data locations whose stored 'h2:'
// hold baselines this PROCESS has already judged by the version-2 rule (see
// upgradeV1Baselines). Module state, not service state: the app's sync host
// builds a new service object in the same process (sign-out and in, sharing
// off and on, a relay change), and that object must only retire. Keyed per
// data location (work directory + database file, or the work directory alone
// with no database path: dataLocationKey), since one process can run
// more than one service (the tests run a writer and a reader).
const V2_JUDGED_LOCATIONS = new Set();
// Plan A fix wave C1/C2: the key of one data location. With a database path it
// is the work folder AND the database file (not the work folder alone: the
// bundle-run sandbox shares a work folder with a different database), each as
// the file system sees it, so a symlinked or differently-cased spelling of the
// same folder is one location. realpathSync.native also settles letter case on
// macOS (the JS realpathSync only follows symlinks); a path that does not exist
// keeps its path.resolve spelling (another spelling then counts as another
// location). Plan E: with no database path (the database was closed when the
// service was built) the key is the work folder alone ('<work folder>\n').
// The first pass for one work folder runs once, whichever of its keys ran it
// (firstPassDone): a database-less service and a service with the database
// path in the same work folder count each other's pass as done, so a later one
// only retires and never judges late. Judging late is the danger: the version-2
// rule cannot see a streaming-only cover set by hand after the update, so a
// late pass (after a failed write at the other key, say) could fold that edit
// into the new baseline. The accepted cost, on the safe side: after a failed
// write at one key, or with a sandbox database sharing the work folder with a
// database-less service, the update alone can be held once (as the base
// already does after a failed write).
function canonicalPath(p) {
  try { return fs.realpathSync.native(p); } catch (_) { /* fall through */ }
  try { return fs.realpathSync(p); } catch (_) { /* fall through */ }
  return path.resolve(p);
}
function dataLocationKey(workDir, sourceDbPath) {
  if (!sourceDbPath) return `${canonicalPath(workDir)}\n`;
  return `${canonicalPath(workDir)}\n${canonicalPath(sourceDbPath)}`;
}
// Is the first pass done for this location: its own key, or the other key of
// the same work folder (`bare`, the database-less key '<work folder>\n')?
// For a key with a database path the other key is `bare`; for `bare` it is any
// marked key of that work folder.
function firstPassDone(key, bare) {
  if (V2_JUDGED_LOCATIONS.has(key)) return true;
  if (key !== bare) return V2_JUDGED_LOCATIONS.has(bare);
  for (const k of V2_JUDGED_LOCATIONS) if (k.startsWith(bare)) return true;
  return false;
}
function identityColumns(db, table, version = FP_VERSION) {
  let perDb = identityCache.get(db);
  if (!perDb) { perDb = new Map(); identityCache.set(db, perDb); }
  const cacheKey = `${version}:${table}`;
  if (perDb.has(cacheKey)) return perDb.get(cacheKey);
  const rule = reg.partitionRule(table) || {};
  const info = db.prepare(`PRAGMA table_info(${table})`).all();
  const names = info.map((c) => c.name);
  const drop = new Set([rule.column]);
  if (version >= 2) {
    for (const c of TOOL_REWRITTEN_COLUMNS) drop.add(c);
    try { for (const fk of db.prepare(`PRAGMA foreign_key_list(${table})`).all()) if (fk.from) drop.add(fk.from); } catch (_) { /* none */ }
  }
  let cols = (reg.naturalKey(table) || []).filter((c) => !drop.has(c) && names.includes(c));
  if (!cols.length && version < 2) cols = (reg.naturalKey(table) || []).filter((c) => names.includes(c));
  // A key that is only the INTEGER PRIMARY KEY is the rowid itself: it cannot
  // tell a reused rowid apart, so the whole row (partition column aside) is used.
  const pk = info.filter((c) => c.pk > 0);
  const rowidAlias = pk.length === 1 && /^INTEGER$/i.test(String(pk[0].type || '').trim());
  if (!cols.length || (rowidAlias && cols.length === 1 && cols[0] === pk[0].name)) {
    cols = version < 2 ? names.filter((c) => c !== rule.column)
      : names.filter((c) => !drop.has(c) && !(rowidAlias && c === pk[0].name));
  }
  perDb.set(cacheKey, cols);
  return cols;
}
function rowFingerprint(row, cols) {
  const v = cols.map((c) => {
    const x = row[`k_${c}`];
    return x instanceof Uint8Array ? Buffer.from(x).toString('base64') : (typeof x === 'bigint' ? String(x) : x);
  });
  return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, FP_LEN);
}
// (row_id, account_id, identity columns) for the rows of a travelling table
// that match `where` (written over q.row_id / q.account_id).
function identityRows(db, table, where, params, version = FP_VERSION) {
  const cols = identityColumns(db, table, version);
  const sel = cols.map((c) => `x."${c}" AS "k_${c}"`).join(', ');
  const rows = db.prepare(`SELECT q.row_id AS row_id, q.account_id AS account_id${sel ? `, ${sel}` : ''} FROM (${reg.partitionRule(table).sql}) q JOIN ${table} x ON x.rowid = q.row_id WHERE ${where} ORDER BY q.account_id, q.row_id`).all(...params);
  return { rows, cols };
}
function snapshotReceived(db) {
  const accts = db.prepare("SELECT partition FROM edition_reader_state WHERE partition LIKE 'artist:%'").all()
    .map((r) => build.partitionAccountId(r.partition)).filter(Boolean);
  const out = {};
  const fps = {};
  if (!accts.length) return { received: out, fingerprints: fps };
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const ph = accts.map(() => '?').join(', ');
  for (const t of reg.TRAVEL_ARTIST) {
    if (!has(t)) continue;
    const { rows, cols } = identityRows(db, t, `q.account_id IN (${ph})`, accts);
    for (const r of rows) {
      const id = Number(r.row_id);
      const runs = ((out[r.account_id] = out[r.account_id] || {})[t] = out[r.account_id][t] || []);
      const last = runs[runs.length - 1];
      if (last && id === last[1] + 1) last[1] = id; else runs.push([id, id]);
      const f = (fps[r.account_id] = fps[r.account_id] || {});
      f[t] = (f[t] || '') + rowFingerprint(r, cols);
    }
  }
  return { received: out, fingerprints: fps };
}

/**
 * Called by the Tools reader guard (ipc-handlers) when an owner tool is allowed
 * on a Mac that holds received editions (sharing off, or signed out). Never throws.
 * opts: { at, db }. The FIRST call of a spell writes the marker with a snapshot
 * of the received rows (from `db`); later calls keep it, so the snapshot always
 * predates every local edit. With a db whose snapshot fails, nothing is written
 * and false is returned (the guard then refuses the tool: fail closed).
 * A string second argument is the legacy `at`.
 */
function markLocalEditsOverReceived(userDataDir, opts = {}) {
  if (!userDataDir) return false;
  const o = typeof opts === 'string' ? { at: opts } : (opts || {});
  const file = path.join(userDataDir, 'editions', LOCAL_EDITS_FILE);
  try {
    if (fs.existsSync(file)) return true;
    let snap = { received: null, fingerprints: null };
    if (o.db) snap = snapshotReceived(o.db);
    writeJsonFile(file, { at: o.at || new Date().toISOString(), fpv: FP_VERSION, received: snap.received, fingerprints: snap.fingerprints });
    return true;
  } catch (_) { return false; }
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- release 18 safety net U4: the reader's shrink check ------------------------
// createShrinkGuard(opts) -> { guard, accept, keep, blocks, warnings }
//   opts.workDir      the editions work folder (the three JSON files above)
//   opts.demotionPath demotion.json (released.holdHashes: the user's choice)
//   opts.journal      (entry) => void
//   opts.policy       shrink-policy overrides, an object or a function
//   opts.now          () => ms
//   opts.resetActive  () => boolean: a "Replace this Mac's data" run is on
//   opts.clearSkip    (serverKeyOrPartition) => void: the receivers forget a set-aside head
//   opts.logWarn      (message) => void
// guard(db, manifest, present, info) is edition-apply / service-edition-apply
// opts.guard: it runs before BEGIN on the apply's connection (committed rows)
// and never puts the reader on hold. `before` is counted in the manifest's
// format scope (sync-fingerprint partitionCounts), so a format-1 -> 2 cutover
// (service rows leave the base partition) is never a shrink. Skipped for a
// bundle (rows move between partitions), a reset, an accepted copy, the
// user's released hold hashes, and a partition with no local rows.
//   -> null | { block: false, warning } | { block: true, code, message, shrink }
function createShrinkGuard(opts = {}) {
  const blocksPath = path.join(opts.workDir, SHRINK_BLOCKS_FILE);
  const warningsPath = path.join(opts.workDir, SHRINK_WARNINGS_FILE);
  const acceptedPath = path.join(opts.workDir, SHRINK_ACCEPTED_FILE);
  const journal = (e) => { try { if (typeof opts.journal === 'function') opts.journal(e); } catch (_) { /* ignore */ } };
  const warn = (m) => { try { if (typeof opts.logWarn === 'function') opts.logWarn(m); } catch (_) { /* ignore */ } };
  const iso = () => new Date(typeof opts.now === 'function' ? opts.now() : Date.now()).toISOString();
  const clearSkip = (k) => { try { if (typeof opts.clearSkip === 'function' && typeof k === 'string' && k) opts.clearSkip(k); } catch (_) { /* ignore */ } };
  function policy() {
    let p = null;
    try { p = typeof opts.policy === 'function' ? opts.policy() : opts.policy; } catch (_) { p = null; }
    return require('./shrink-policy').resolvePolicy(p);
  }
  function editJson(file, fn) {
    const doc = readJsonFile(file) || {};
    const before = JSON.stringify(doc);
    fn(doc);
    if (JSON.stringify(doc) !== before) writeJsonFile(file, doc);
    return doc;
  }
  // Committed row counts of a service partition ('artist:<id>:<service>').
  function serviceCounts(db, partition) {
    const sp = reg.parseServicePartition(partition);
    const out = {};
    if (!sp) return out;
    for (const t of reg.serviceTablesFor(sp.service)) {
      if (!build._internal.tableExists(db, 'main', t)) continue;
      const rule = build._internal.qualifyRule(reg.partitionRule(t).svcSql, 'main');
      out[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM (${rule}) WHERE account_id = ? AND svc = ?`).get(sp.accountId, sp.service).n) || 0;
    }
    return out;
  }
  // Org: the rows each applied artist holds now, and after an org edition that
  // keeps (or drops) it.
  function orgArtistCounts(db, manifest) {
    const keep = new Set(Array.isArray(manifest.artists) ? manifest.artists : []);
    const before = {};
    const after = {};
    try {
      for (const r of db.prepare("SELECT partition, row_count FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all()) {
        const id = build.partitionAccountId(r.partition);
        const n = Number(r.row_count) || 0;
        if (!id || n <= 0) continue;
        before[id] = n;
        after[id] = keep.has(r.partition) ? n : 0;
      }
    } catch (_) { /* no reader rows: no artist rule */ }
    return { before, after };
  }
  // The user chose the team's data for exactly these rows (perArtistHold's rule).
  function releasedFor(db, partition) {
    const rel = opts.demotionPath ? (readJsonFile(opts.demotionPath) || {}).released : null;
    const want = rel && rel.holdHashes ? rel.holdHashes[partition] : null;
    if (typeof want !== 'string' || !want) return false;
    for (const format of [build.EDITION_FORMAT, build.EDITION_FORMAT_SERVICE]) {
      // 1.8.3: version-aware (a v1 baseline released before the upgrade still matches).
      try { if (build.holdMatches(build.partitionContentHash({ db, schema: 'main', partition, format }), want)) return true; } catch (_) { /* next */ }
    }
    return false;
  }
  function guard(db, manifest, present, info = {}) {
    if (!manifest || typeof manifest.partition !== 'string') return null;
    if (info.bundle || info.reset || (typeof opts.resetActive === 'function' && opts.resetActive())) return null;
    const partition = manifest.partition;
    const isOrg = partition === build.ORG_PARTITION;
    const isService = !!reg.parseServicePartition(partition);
    const clearBlock = () => { try { editJson(blocksPath, (d) => { delete d[partition]; }); } catch (_) { /* status only */ } };
    const accepted = (readJsonFile(acceptedPath) || {})[partition];
    if (accepted && accepted.content_hash && accepted.content_hash === manifest.content_hash) { clearBlock(); return null; }
    const fp = require('./sync-fingerprint');
    let before;
    try {
      before = isService
        ? serviceCounts(db, partition)
        : fp.partitionCounts(db, 'main', partition, manifest.format === build.EDITION_FORMAT_SERVICE ? build.EDITION_FORMAT_SERVICE : build.EDITION_FORMAT);
    } catch (_) { return null; }
    if (isOrg) for (const t of reg.READER_KEEPS_TABLES) delete before[t];
    // 1.8.3 review D6: releases only this Mac's SERVICE rows point at (a
    // streaming capture here made them) are not the base edition's to keep: a
    // writer that has not received that capture yet leaves them out, and the
    // apply re-ensures them. Left out of the count, as hold v2 leaves them out
    // of the hold hash. A fault here keeps the full count (never fails a check).
    if (!isOrg && !isService && Number(before.releases) > 0) {
      try {
        if (build._internal.holdV2Applies(manifest.format, partition)) {
          const only = build._internal.serviceOnlyReleaseIds(db, 'main', build.partitionAccountId(partition));
          if (only.size) before.releases = Math.max(0, Number(before.releases) - only.size);
        }
      } catch (_) { /* keep the full count */ }
    }
    if (fp.totalRows(before) === 0) { clearBlock(); return null; }
    if (!isOrg && !isService && releasedFor(db, partition)) { clearBlock(); return null; }
    const after = {};
    for (const t of Object.keys(before)) after[t] = manifest.tables && manifest.tables[t] ? Number(manifest.tables[t].rows) || 0 : 0;
    const b = { ...before };
    const a = { ...after };
    if (isOrg) { const o = orgArtistCounts(db, manifest); b.artists = o.before; a.artists = o.after; }
    const v = require('./shrink-policy').evaluateShrink({ before: b, after: a, kind: isOrg ? 'org' : 'artist', policy: policy() });
    if (v.verdict !== 'shrink') { clearBlock(); return null; }
    const head = info.head || {};
    const entry = {
      partition, serverKey: head.partition_key || null, seq: manifest.seq, sha256: head.sha256 || null, content_hash: manifest.content_hash || null,
      before: v.tables.reduce((s, t) => s + t.before, 0), after: v.tables.reduce((s, t) => s + t.after, 0), lost: v.lost, pct: v.pct,
      trips: v.trips, tables: v.tables.filter((t) => t.lost > 0).sort((x, y) => y.lost - x.lost).slice(0, 8).map((t) => ({ table: t.table, before: t.before, after: t.after, lost: t.lost })),
      ...(v.artistsLost ? { artistsLost: v.artistsLost } : {}),
      at: iso(), kind: isOrg ? 'org' : (isService ? 'service' : 'artist'), mode: v.mode,
    };
    journal({ kind: 'shrink', code: 'E_EDITION_SHRINK', partition, seq: manifest.seq, detail: { serverKey: entry.serverKey, before: entry.before, after: entry.after, lost: entry.lost, pct: entry.pct, kind: entry.kind, mode: entry.mode } });
    warn(`[edition-sync] ${partition} update ${manifest.seq} is much smaller than this Mac's copy (${entry.before} -> ${entry.after} rows, ${entry.trips.join(', ')}); ${v.block ? 'not applied' : 'applied (warn mode)'}`);
    if (!v.block) {
      try { editJson(warningsPath, (d) => { d[partition] = entry; }); } catch (_) { /* the journal holds it */ }
      clearBlock();
      return { block: false, warning: entry };
    }
    try { editJson(blocksPath, (d) => { d[partition] = entry; }); } catch (_) { /* the journal holds it */ }
    return { block: true, code: 'E_EDITION_SHRINK', message: `the team's copy of ${partition} would remove ${entry.lost} row(s) (${entry.pct}%) from this Mac; it was not applied`, shrink: entry };
  }
  /** The user accepts the smaller copy of `partition`: it applies on the next check. */
  function accept(partition) {
    if (typeof partition !== 'string' || !partition) return { ok: false, error: 'E_BAD_PARTITION' };
    const entry = (readJsonFile(blocksPath) || {})[partition] || (readJsonFile(warningsPath) || {})[partition];
    if (!entry) return { ok: false, error: 'E_NOT_FOUND', partition };
    try {
      editJson(acceptedPath, (d) => { d[partition] = { content_hash: entry.content_hash || null, seq: entry.seq, sha256: entry.sha256 || null, at: iso() }; });
      editJson(blocksPath, (d) => { delete d[partition]; });
      editJson(warningsPath, (d) => { delete d[partition]; });
    } catch (_) { return { ok: false, error: 'E_WRITE', partition }; }
    clearSkip(partition);
    clearSkip(entry.serverKey);
    journal({ kind: 'shrink', code: null, partition, seq: entry.seq, detail: { action: 'accept', mode: entry.mode } });
    return { ok: true, error: null, partition, seq: entry.seq };
  }
  /** The user keeps this Mac's data: a block stays set aside until a newer copy; a warning is dismissed. */
  function keep(partition) {
    if (typeof partition !== 'string' || !partition) return { ok: false, error: 'E_BAD_PARTITION' };
    const blocks = readJsonFile(blocksPath) || {};
    const warnings = readJsonFile(warningsPath) || {};
    const entry = blocks[partition] || warnings[partition];
    if (!entry) return { ok: false, error: 'E_NOT_FOUND', partition };
    try {
      if (blocks[partition]) editJson(blocksPath, (d) => { d[partition] = { ...d[partition], kept: iso() }; });
      if (warnings[partition]) editJson(warningsPath, (d) => { delete d[partition]; });
    } catch (_) { return { ok: false, error: 'E_WRITE', partition }; }
    journal({ kind: 'shrink', code: null, partition, seq: entry.seq, detail: { action: 'keep', mode: entry.mode } });
    return { ok: true, error: null, partition };
  }
  const listOf = (file) => Object.values(readJsonFile(file) || {}).filter((e) => e && typeof e === 'object').sort((x, y) => String(x.partition).localeCompare(String(y.partition)));
  return { guard, accept, keep, blocks: () => listOf(blocksPath), warnings: () => listOf(warningsPath) };
}

function createEditionSyncService(deps = {}) {
  if (!deps.relay) throw new TypeError('createEditionSyncService: relay is required');
  if (typeof deps.getIdentity !== 'function') throw new TypeError('createEditionSyncService: getIdentity is required');
  const workDir = deps.workDir || path.join(deps.userDataDir || '.', 'editions');
  let lastIdentity = null;
  // The server's last answer for ONE (org, install): { key, evidenceWriter, deviceId }.
  let standing = null;
  let probing = null;

  async function readIdentity() {
    let id = null;
    try { id = await deps.getIdentity(); } catch (_) { id = null; }
    if (!id || !id.signedIn || !id.orgId || !id.installId) return null;
    return { orgId: id.orgId, installId: id.installId };
  }
  const keyOf = (id) => `${id.orgId}|${id.installId}`;

  // Heartbeat answers are the role source. ok -> the standing; a refusal or a
  // sign-out -> unknown; offline / paused / other errors keep the last answer
  // (nothing can be published or received while the relay is unreachable anyway).
  function absorb(st) {
    if (!st) return;
    if (st.state === 'ok' && typeof st.evidenceWriter === 'boolean' && st.orgId && st.installId) {
      standing = { key: `${st.orgId}|${st.installId}`, evidenceWriter: st.evidenceWriter, deviceId: st.deviceId || null };
    } else if (st.state === 'ok' || st.state === 'not_member' || st.state === 'signed_out') {
      standing = null;
    }
  }

  function probe() {
    if (!probing) probing = heartbeat.beat().catch(() => null).finally(() => { probing = null; });
    return probing;
  }

  /** { signedIn, orgId, installId, isWriter (server, or null), deviceId, role }. */
  async function getContext({ probe: mayProbe = true } = {}) {
    const id = await readIdentity();
    if (!id) { lastIdentity = { signedIn: false, role: 'off' }; return lastIdentity; }
    let s = standing && standing.key === keyOf(id) ? standing : null;
    if (!s && mayProbe) {
      await probe();
      s = standing && standing.key === keyOf(id) ? standing : null;
    }
    const ctx = { signedIn: true, orgId: id.orgId, installId: id.installId, isWriter: s ? s.evidenceWriter : null, deviceId: s ? s.deviceId : null };
    ctx.role = roleOf(ctx);
    lastIdentity = ctx;
    return ctx;
  }

  // C1 (revision 3): remember the collection-status sha each built artist
  // edition carried, keyed by its content hash (the publisher's journal keeps
  // only a cut-down manifest, so it is taken at build time). The demotion check
  // looks up the entry whose content hash edition_writer_state committed. Best
  // effort: a missing entry only makes that check compare the full hash (fail closed).
  const publishedCollectionPath = path.join(workDir, PUBLISHED_COLLECTION_FILE);
  const cutoverSeenPath = path.join(workDir, CUTOVER_SEEN_FILE);
  let cutoverSeenMemo = false;
  function noteCutoverSeen() {
    if (cutoverSeenMemo) return;
    if (readJsonFile(cutoverSeenPath)) { cutoverSeenMemo = true; return; }
    writeJsonFile(cutoverSeenPath, { at: new Date().toISOString() });
    cutoverSeenMemo = true;
  }
  function cutoverSeenBefore() {
    if (cutoverSeenMemo) return true;
    if (readJsonFile(cutoverSeenPath)) cutoverSeenMemo = true;
    return cutoverSeenMemo;
  }
  const precutoverPath = path.join(workDir, PRECUTOVER_CONFIRMED_FILE);
  let precutoverMemo = null; // null = not read yet
  function precutoverConfirmed() {
    if (precutoverMemo === null) precutoverMemo = !!readJsonFile(precutoverPath);
    return precutoverMemo;
  }
  function setPrecutoverConfirmed(on) {
    if (on) {
      if (precutoverConfirmed()) return;
      try { writeJsonFile(precutoverPath, { at: new Date().toISOString() }); } catch (_) { /* this session still knows */ }
      precutoverMemo = true;
    } else {
      precutoverMemo = false;
      try { fs.rmSync(precutoverPath, { force: true }); } catch (_) { /* best effort */ }
    }
  }
  const BUILT_KEPT = 4;
  const baseBuild = typeof deps.buildEdition === 'function' ? deps.buildEdition : build.buildEdition;
  function buildAndRemember(opts) {
    const r = baseBuild(opts);
    // Fix round 2: a format-2 base edition exists only after this Mac saw its
    // cutover record (team-flags.baseEditionFormat); remember that apart from settings.
    try { if (r && r.manifest && r.manifest.format === build.EDITION_FORMAT_SERVICE && r.partition !== build.ORG_PARTITION) noteCutoverSeen(); } catch (_) { /* best effort */ }
    try {
      const m = r && r.manifest;
      if (m && m.content_hash && r.partition && r.partition !== build.ORG_PARTITION) {
        const doc = readJsonFile(publishedCollectionPath) || {};
        const list = (Array.isArray(doc[r.partition]) ? doc[r.partition] : []).filter((e) => e && e.content_hash !== m.content_hash);
        // hold: the hold hash of exactly this build (critic C1), compared by perArtistHold.
        list.push({ content_hash: m.content_hash, collection: (m.collection && m.collection.sha256) || null, hold: r.holdHash || null });
        doc[r.partition] = list.slice(-BUILT_KEPT);
        writeJsonFile(publishedCollectionPath, doc);
      }
    } catch (_) { /* best effort */ }
    return r;
  }

  const publisher = createEditionPublisher({
    relay: deps.relay,
    // Release 18 safety net: a debounced publish (scheduled before the pause,
    // or by a role change) sees a signed-out context while sharing is paused.
    getContext: (opts) => (pauseFor('publish') ? Promise.resolve({ signedIn: false, role: 'off' }) : getContext(opts)),
    getSigningKey: deps.getSigningKey,
    sourceDbPath: deps.sourceDbPath,
    recordBuilt: typeof deps.recordBuilt === 'function' ? deps.recordBuilt : (r) => build.recordBuiltEdition(deps.getDb(), r),
    buildEdition: buildAndRemember,
    workDir: path.join(workDir, 'out'),
    getAccounts: deps.getAccounts,
    getSettings: deps.getSettings,
    getWriterDb: deps.getDb,
    userDataDir: deps.userDataDir,
    // PLAN-TEAM-SYNC §5.3b: partitions an owner reorganisation holds travel in its bundle.
    ...(typeof deps.isBaseHeld === 'function' ? { isHeld: deps.isBaseHeld } : {}),
    clock: deps.clock,
    quietMs: deps.quietMs,
    minIntervalMs: deps.minIntervalMs,
    onPublished: (r) => {
      void afterPublish(r);
      if (typeof deps.onPublished === 'function') deps.onPublished(r);
    },
    log: deps.log,
  });

  // fix16 sync-role (edition-read-r2-1): the publisher asks device_touch before
  // every upload. A 'not_writer' answer while the cached standing still says
  // writer means the designation moved: re-ask now and swap the components,
  // instead of acting as writer until the next 6 h beat.
  async function afterPublish(r) {
    // sync-role2 rev 2 (critic C1): a cycle with every partition committed or
    // unchanged (no failure, no refusal) means every active artist on this Mac
    // is now the team's data, as this Mac published it: the local-edits marker
    // has nothing left to protect. Archived artists are not published; their
    // received rows a merge moved now travel inside the target artist.
    if (r && r.status === 'ok' && active === 'writer') dropLocalEditsMarker();
    if (!r || r.status !== 'skipped' || r.reason !== 'not_writer') return;
    if (!standing || standing.evidenceWriter !== true) return;
    try { await refreshRole(); } catch (_) { /* best effort */ }
  }

  const readerStatePath = deps.readerStatePath || path.join(workDir, 'reader-state.json');
  const demotionPath = path.join(workDir, DEMOTION_FILE);
  const readerOrgPath = path.join(workDir, READER_ORG_FILE);
  const logWarn = (msg) => { try { if (deps.log) deps.log.warn(msg); } catch (_) { /* ignore */ } };
  let stopped = false;

  // ---- demotion guard (edition-read-r2-1) ------------------------------------
  function writerStateFingerprint() {
    let rows = null;
    try {
      const db = deps.getDb();
      rows = db ? db.prepare('SELECT partition, seq, content_hash FROM edition_writer_state ORDER BY partition').all() : null;
    } catch (_) { rows = null; }
    if (!rows || !rows.length) return null;
    return crypto.createHash('sha256')
      .update(JSON.stringify(rows.map((r) => [r.partition, Number(r.seq), r.content_hash]))).digest('hex');
  }

  // Partitions whose local rows differ BOTH from the last edition this Mac
  // published (edition_writer_state) AND from the last edition it applied as a
  // reader (edition_reader_state). Rows that came from the team are not "never
  // published": a former writer that already received the new writer's
  // editions is never held (critic C1: an upgrade from a pre-fix 1.6, a lost
  // demotion.json, or a database restored from the writer's copy).
  //
  // An artist's content hash also folds in the collection-status document,
  // which is built from THIS Mac's local-only run log (scrape_runs,
  // health_events, raw_scrape_results) and its own peer id. That log is never
  // deleted by an apply, so it is never at risk, and it can never equal the
  // document another Mac sent. So the travelling tables are compared, not the
  // log: the rebuilt tables are re-hashed with the collection sha the stored
  // edition carried (received: the edition_collection_facts document the apply
  // stored verbatim; published: published-collection.json). The comparison
  // stays exact for the tables. null = cannot tell.
  function stateOf(table) {
    const out = new Map();
    try {
      const db = deps.getDb();
      for (const r of db.prepare(`SELECT * FROM ${table}`).all()) out.set(r.partition, r);
    } catch (_) { /* table missing: nothing known */ }
    return out;
  }
  function receivedCollectionSha(accountId) {
    try {
      const row = deps.getDb().prepare(`SELECT facts_json FROM ${FACTS_TABLE} WHERE account_id = ?`).get(accountId);
      return row && typeof row.facts_json === 'string' ? sha256(row.facts_json) : null;
    } catch (_) { return undefined; } // unknown
  }
  // 'none' (no stored edition) | 'same' | 'collection' (only the local run log
  // differs) | 'tables' (rows differ) | 'differs' (cannot tell which part).
  function compareTo(partition, manifest, stored, collectionSha) {
    if (!stored || !stored.content_hash) return 'none';
    if (manifest.content_hash === stored.content_hash) return 'same';
    if (partition === build.ORG_PARTITION || collectionSha === undefined) return 'differs';
    // In the manifest's own format (the format is part of the hash).
    const h = build._internal.contentHash(partition, manifest.tables, build._internal.artistExtras(collectionSha), manifest.format);
    return h === stored.content_hash ? 'collection' : 'tables';
  }
  const SAFE = new Set(['same', 'collection']);
  // PLAN-TEAM-SYNC open item 3 (false hold after SA_SERVICE_EDITIONS flips):
  // a stored baseline (this Mac's publish, the edition it applied, a received
  // or released hold hash) was hashed in the format current WHEN it was made,
  // and the format is part of every content and hold hash. Hashing the local
  // rows only in the environment's format made every baseline from before the
  // flip look changed, so the first edition after it was held on every reader
  // that held a copy. The local rows are therefore hashed in both formats
  // (the second lazily, only when the first does not settle it). A
  // cross-format match is impossible by construction, so a real local change
  // still differs in both and is still held.
  const FORMATS = [build.EDITION_FORMAT, build.EDITION_FORMAT_SERVICE];
  function localHashes(hashOpts) {
    const first = build.partitionContentHash(hashOpts);
    const cache = new Map([[first.format, first]]);
    const at = (format) => {
      if (!cache.has(format)) {
        let v = null;
        try { v = build.partitionContentHash({ ...hashOpts, format }); } catch (_) { v = null; }
        cache.set(format, v);
      }
      return cache.get(format);
    };
    // The env's format first, then the other.
    const all = () => [first, ...FORMATS.filter((f) => f !== first.format).map(at)].filter(Boolean);
    return { first, all };
  }
  // The safest of the per-format verdicts ('same' | 'collection' first).
  function bestCompare(partition, list, stored, collectionSha) {
    let out = null;
    for (const m of list) {
      const v = compareTo(partition, m, stored, collectionSha);
      if (SAFE.has(v)) return v;
      if (out === null) out = v;
    }
    return out === null ? 'unreadable' : out;
  }
  // critic C1: the local rows equal, apart from the columns a reader writes
  // itself (callout dismissals), the last build this Mac published or the last
  // edition it applied. Baselines recorded before this fix have no hold hash:
  // the callers then compare the full hash, as before (fail closed).
  const holdBaselinesPath = path.join(workDir, HOLD_BASELINES_FILE);
  // `h`: the local rows' partitionContentHash result ({ hold_hash, hold_hash_v1 }).
  // 1.8.3: every baseline is compared version-aware (build.holdMatches), so a
  // v1 baseline stored before the upgrade still matches the same rows.
  function holdSafe(partition, h, built, received) {
    if (!h || !h.hold_hash) return false;
    if (built && build.holdMatches(h, built.hold)) return true;
    // FU-APPLY (critic C1): an earlier apply of this same check already moved
    // rows out of this partition (claimMovedRows) and committed; its baseline is
    // written once the check ends (flushReceived). An apply that rolled back
    // left the rows as they were, so they cannot equal its noted hash.
    if (build.holdMatches(h, pendingReceived.get(partition))) return true;
    // FU-APPLY rev 2 (critic N2): the hold hash an apply (or a claim that moved
    // rows out of this partition) stored in edition_reader_state, in the SAME
    // transaction as the rows. A quit after that commit but before the check
    // ends (the JSON baseline below unwritten) leaves no false hold.
    if (build.holdMatches(h, committedHold(received))) return true;
    const base = (readJsonFile(holdBaselinesPath) || {})[partition];
    return !!(base && build.holdMatches(h, base.received));
  }
  // The '__hold' key edition-apply keeps in as_of_json (asOfWithBuilt / storeHold).
  function committedHold(row) {
    if (!row || typeof row.as_of_json !== 'string') return null;
    try {
      const v = JSON.parse(row.as_of_json);
      return v && typeof v === 'object' && typeof v.__hold === 'string' && v.__hold ? v.__hold : null;
    } catch (_) { return null; }
  }
  // edition-apply opts.receivedHold: the received baseline of one partition,
  // which proves a copy applied before the hold hash was stored exact (critic N1).
  function receivedHold(partition) {
    const base = (readJsonFile(holdBaselinesPath) || {})[partition];
    return base && typeof base.received === 'string' ? base.received : null;
  }
  // 1.8.5 (verifier D1): a baseline stored before 1.8.3 is v1 (untagged) and
  // holdMatches compares it with the local rows' v1 hash, which the next
  // streaming capture changes: a capture AFTER the upgrade but before the first
  // new apply still raised one hold. So every stored v1 baseline of a format-2
  // base partition that still equals the local rows' v1 hash is re-stored as
  // their v2 hash (the same rows, so nothing is released that was not already),
  // at start and wherever the check reads one. A capture made before the
  // upgrade cannot be told apart from a local change: that one is held once.
  // Stores: edition_reader_state.__hold (format-2 copies), hold-baselines.json,
  // published-collection.json (hold) and demotion.json (released.holdHashes).
  // 1.9 (hold v3, fix round 1 verifier V1): a version-3 baseline carries its
  // own tag ('h3:'), so a version-2 one ('h2:', stored by 1.8.3) is known by
  // its value, and the check (build.holdMatches) never compares it by the
  // version-2 rule, which cannot see a cover set by hand on a release only
  // streaming rows point at. Every 'h2:' value ends either re-stored as the
  // rows' version-3 hash or RETIRED ('retired:' + the old value: it matches no
  // rows, is never upgraded, and is replaced by the next baseline stored).
  // Fix round 2 (re-review, verifier 2): the version-2 rule is applied to a
  // stored 'h2:' value at most once, in the FIRST PASS of this process for
  // this data location (the first call with the database open, at the first
  // start; fix round 3: whichever service object makes it, V2_JUDGED_LOCATIONS):
  //   - the database copy of a partition decides, in one savepoint: equal to
  //     the rows by the version-2 rule -> their version-3 hash; anything else,
  //     an unreadable hash or a failed savepoint included -> retired;
  //   - a JSON copy of a partition that has a database copy follows it: the
  //     same old value takes the database copy's new version-3 value; any
  //     other 'h2:' value (a different one, or one whose database copy was
  //     retired, failed, or was no longer 'h2:') is retired without hashing;
  //   - a partition with JSON copies only is decided by the same rule
  //     (unreadable -> retired).
  // After the first pass, every 'h2:' value met (a JSON or database write that
  // failed earlier in this process) is retired without being hashed, by this
  // service object or any later one the host builds in the same process; each
  // later call retries the write. Until a write succeeds the value stays 'h2:'
  // on disk, which already matches nothing (holdMatches): it is retired in
  // effect for the rest of the process. Accepted residual: if every write of a
  // retirement fails for the whole process AND the app is relaunched, the new
  // process's first pass judges that value again.
  // The first pass is tied to the hold version (a test seam can switch it
  // inside one process, standing in for an app update): it runs once the
  // version tags 'h2:' as older. A version-3 baseline is never hashed or
  // touched here.
  const v1Tried = new Set(); // `${partition}\n${stored}` already found not to match (this run)
  const isV1 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  const isRetired = (v) => typeof v === 'string' && v.startsWith(build.HOLD_RETIRED_PREFIX);
  const retire = (v) => build.HOLD_RETIRED_PREFIX + v;
  // This service's data location, for V2_JUDGED_LOCATIONS, and the
  // database-less key of the same work folder (firstPassDone).
  const v2Location = dataLocationKey(workDir, deps.sourceDbPath);
  const v2Bare = dataLocationKey(workDir, null);
  let retirePending = false; // a retirement (or its decision) could not be written yet
  // The write retry for a retirement that failed: the next check, whatever the
  // reader's state (a held reader skips the usual upgrade), and stop. Never
  // judges anything: after the first pass an 'h2:' value is only retired.
  function retryRetire() {
    if (!retirePending) return;
    try { upgradeV1Baselines(null); } catch (_) { /* the next check retries */ }
  }
  function upgradeV1Baselines(db, only = null) {
    let n = 0;
    let failed = false;
    if (!db) { try { db = deps.getDb(); } catch (_) { return n; } }
    if (!db) return n;
    const olderTagged = (v) => build.isOlderTaggedHold(v);
    // The first pass runs once per work folder in this process, whichever of
    // its keys runs it (firstPassDone); after it an older 'h2:' value is only
    // retired. A database-less service (keyed by the work folder alone) judges
    // at its first check with the database open, like any other. It is marked
    // only here, after getDb: a service started while the database is closed
    // has judged nothing yet.
    const firstPass = !firstPassDone(v2Location, v2Bare) && olderTagged(build.HOLD_V2_PREFIX);
    if (firstPass) { V2_JUDGED_LOCATIONS.add(v2Location); only = null; } // the first pass sees every partition
    // Only where a v2 hash can apply: this Mac builds format 2, or it applied a
    // format-2 copy of the partition (a reader never writes the cutover record).
    // A format-1 Mac hashes nothing here.
    let allFmt2 = false;
    try { allFmt2 = require('./team-flags').baseEditionFormat(deps.env || process.env) === build.EDITION_FORMAT_SERVICE; } catch (_) { allFmt2 = false; }
    const rows = [];
    try { rows.push(...db.prepare("SELECT partition, as_of_json FROM main.edition_reader_state WHERE partition LIKE 'artist:%' AND partition NOT LIKE 'artist:%:%'").all()); } catch (_) { /* no reader state */ }
    const fmt2Parts = new Set();
    const asOfs = new Map();
    for (const r of rows) {
      let asOf;
      try { asOf = JSON.parse(r.as_of_json || '{}'); } catch (_) { continue; }
      if (!asOf || typeof asOf !== 'object' || asOf.__format !== build.EDITION_FORMAT_SERVICE) continue;
      fmt2Parts.add(r.partition);
      asOfs.set(r.partition, asOf);
    }
    const want = (p) => typeof p === 'string' && p !== build.ORG_PARTITION && !reg.parseServicePartition(p) && !!build.partitionAccountId(p)
      && (allFmt2 || fmt2Parts.has(p)) && (!only || only.has(p));
    const memo = new Map();
    const hashOf = (partition, withV2) => {
      const key = `${partition}\n${withV2 ? 2 : 1}`;
      if (!memo.has(key)) {
        let h = null;
        try { h = build.partitionContentHash({ db, schema: 'main', partition, format: build.EDITION_FORMAT_SERVICE, holdV2: withV2 }); } catch (_) { h = null; }
        const tagged = h && typeof h.hold_hash === 'string' && (h.hold_hash.startsWith(build.HOLD_V2_PREFIX) || h.hold_hash.startsWith(build.HOLD_V3_PREFIX));
        memo.set(key, tagged && isV1(h.hold_hash_v1) ? h : null);
      }
      return memo.get(key);
    };
    // The version-2 rule, once (first pass only): the rows' version-3 hash, or retired.
    const judgeV2 = (partition, stored) => {
      const h = want(partition) ? hashOf(partition, true) : null;
      return h && typeof h.hold_hash_v2 === 'string' && stored === h.hold_hash_v2 ? h.hold_hash : retire(stored);
    };
    // A v1 (untagged) baseline: re-stored as the current hash while it equals the rows' v1 hash.
    const v1For = (partition, stored) => {
      if (!want(partition) || !isV1(stored) || v1Tried.has(`${partition}\n${stored}`)) return null;
      const h = hashOf(partition, false);
      if (h && stored === h.hold_hash_v1) return h.hold_hash;
      v1Tried.add(`${partition}\n${stored}`);
      return null;
    };
    // The database copy (inside its savepoint): the value to store instead, or null.
    const dbFor = (partition, stored) => {
      if (olderTagged(stored)) return firstPass ? judgeV2(partition, stored) : retire(stored);
      return v1For(partition, stored);
    };
    // What the first pass decided for each database copy that was 'h2:' (a
    // failure counts as retired): partition -> { from, to }.
    const decided = new Map();
    // A JSON copy: follows the database copy; judged by itself only with no database copy.
    const jsonFor = (partition, stored) => {
      if (!olderTagged(stored)) return v1For(partition, stored);
      if (!firstPass) return retire(stored);
      if (asOfs.has(partition)) {
        const d = decided.get(partition);
        return d && d.from === stored && !isRetired(d.to) ? d.to : retire(stored);
      }
      return judgeV2(partition, stored);
    };
    // One savepoint per partition: the baseline is re-read, compared with the
    // rows (hashed inside it) and written together, or not at all.
    for (const partition of asOfs.keys()) {
      const seen = asOfs.get(partition).__hold;
      let open = false;
      try {
        db.exec('SAVEPOINT sa_hold_upgrade');
        open = true;
        const row = db.prepare('SELECT as_of_json FROM main.edition_reader_state WHERE partition = ?').get(partition);
        const asOf = row ? JSON.parse(row.as_of_json || '{}') : null;
        const stored = asOf && typeof asOf === 'object' && asOf.__format === build.EDITION_FORMAT_SERVICE ? asOf.__hold : null;
        const next = stored ? dbFor(partition, stored) : null;
        if (next) {
          db.prepare('UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify({ ...asOf, __hold: next }), partition);
          n += 1;
        }
        db.exec('RELEASE sa_hold_upgrade');
        open = false;
        if (firstPass && olderTagged(stored)) decided.set(partition, { from: stored, to: next });
      } catch (_) {
        // A failure while deciding retires the value: in effect at once (an
        // 'h2:' value matches nothing), written by the next call that succeeds.
        if (firstPass && olderTagged(seen)) decided.set(partition, { from: seen, to: retire(seen) });
        if (olderTagged(seen)) failed = true;
      } finally {
        if (open) { try { db.exec('ROLLBACK TO sa_hold_upgrade'); db.exec('RELEASE sa_hold_upgrade'); } catch (_) { /* ignore */ } }
      }
    }
    try {
      const doc = readJsonFile(holdBaselinesPath);
      let dirty = false;
      for (const [k, v] of Object.entries(doc || {})) {
        const next = v && jsonFor(k, v.received);
        if (next) { doc[k] = { ...v, received: next }; dirty = true; n += 1; }
      }
      if (dirty) writeJsonFile(holdBaselinesPath, doc);
    } catch (_) { failed = true; /* the next call retries the write (an 'h2:' copy matches nothing meanwhile) */ }
    try {
      const doc = readJsonFile(publishedCollectionPath);
      let dirty = false;
      for (const [k, list] of Object.entries(doc || {})) {
        if (!Array.isArray(list)) continue;
        doc[k] = list.map((e) => {
          const next = e && jsonFor(k, e.hold);
          if (!next) return e;
          dirty = true; n += 1;
          return { ...e, hold: next };
        });
      }
      if (dirty) writeJsonFile(publishedCollectionPath, doc);
    } catch (_) { failed = true; /* as above */ }
    try {
      const doc = readJsonFile(demotionPath);
      const rel = doc && doc.released;
      if (rel && rel.holdHashes && typeof rel.holdHashes === 'object') {
        const hashes = { ...rel.holdHashes };
        let dirty = false;
        for (const [k, v] of Object.entries(hashes)) {
          const next = jsonFor(k, v);
          if (next) { hashes[k] = next; dirty = true; n += 1; }
        }
        if (dirty) writeDemotion({ released: { ...rel, holdHashes: hashes } });
      }
    } catch (_) { failed = true; /* as above */ }
    retirePending = failed;
    return n;
  }
  let lastDiff = {};
  // `only` (a Set) checks exactly those partitions instead (the re-join check),
  // archived artists included: a merge archives its source artist.
  function unpublishedPartitions(only = null) {
    lastDiff = {};
    if (!deps.sourceDbPath) return null;
    try { upgradeV1Baselines(null, only); } catch (_) { /* D1: the v1 compare still runs */ }
    let parts;
    if (only) parts = [...only].sort();
    else {
      try { parts = [...build.listArtistPartitions(deps.sourceDbPath), build.ORG_PARTITION]; } catch (_) { return null; }
    }
    const published = stateOf('edition_writer_state');
    const received = stateOf('edition_reader_state');
    const pubColl = readJsonFile(publishedCollectionPath) || {};
    const changed = [];
    for (const partition of parts) {
      // FU-ROLE: the check now also runs after a spell as writer on a Mac that
      // never published. A partition neither published nor received here is a
      // local-only artist no edition replaces (an edition that ever names it is
      // checked at commit time, perArtistHold); the org partition is compared
      // only with this Mac's own publish (a reader's build of it differs by its
      // local roster, and no capture or owner tool writes its tables).
      if (!published.has(partition) && (partition === build.ORG_PARTITION || !received.has(partition))) continue;
      try {
        // C5: hash only (no edition file, no gzip); the same content hash a build writes.
        const lh = localHashes({
          sourceDbPath: deps.sourceDbPath, partition,
          accounts: typeof deps.getAccounts === 'function' ? deps.getAccounts() : null,
          settings: typeof deps.getSettings === 'function' ? deps.getSettings() : null,
        });
        const manifest = lh.first;
        if (!manifest || !manifest.content_hash) { changed.push(partition); lastDiff[partition] = { published: 'unreadable', received: 'unreadable' }; continue; }
        const pub = published.get(partition);
        const built = pub && Array.isArray(pubColl[partition]) ? pubColl[partition].find((e) => e && e.content_hash === pub.content_hash) : null;
        // critic C1: only reader-written columns differ (in either format, item 3).
        if (holdSafe(partition, manifest, built, received.get(partition))) continue;
        const locals = lh.all();
        if (locals.some((m) => m !== manifest && holdSafe(partition, m, built, received.get(partition)))) continue;
        const pc = built ? built.collection : undefined;
        const vsPublished = bestCompare(partition, locals, pub, pc);
        const acct = build.partitionAccountId(partition);
        const vsReceived = bestCompare(partition, locals, received.get(partition), acct ? receivedCollectionSha(acct) : undefined);
        if (!SAFE.has(vsPublished) && !SAFE.has(vsReceived)) {
          changed.push(partition);
          lastDiff[partition] = { published: vsPublished, received: vsReceived };
        }
      } catch (_) { changed.push(partition); lastDiff[partition] = { published: 'unreadable', received: 'unreadable' }; } // fail closed
    }
    return changed;
  }

  const DEMOTION_BACKUPS_KEPT = Number.isInteger(deps.demotionBackupsKept) && deps.demotionBackupsKept > 0 ? deps.demotionBackupsKept : 3;
  // The backup of the current hold and of the most recently released one are
  // never pruned, so a run of later holds cannot push out the copy that holds
  // real unpublished rows.
  function protectedBackups() {
    const doc = readJsonFile(demotionPath) || {};
    const keep = new Set();
    for (const h of [doc.hold, heldInMemory, doc.released]) for (const b of backupsOf(h)) keep.add(path.basename(b));
    return keep;
  }
  // critic C2: every reset backup that holds rows the reset cleared is kept for
  // good, outside the keep-N budget (the user's explicit choice; deleting one
  // loses the only copy of those rows).
  const resetBackupsPath = path.join(workDir, RESET_BACKUPS_FILE);
  function resetBackupNames() {
    const doc = readJsonFile(resetBackupsPath);
    return new Set((doc && Array.isArray(doc.backups) ? doc.backups : []).filter((r) => r && r.backupPath).map((r) => path.basename(r.backupPath)));
  }
  function forgetResetBackup(backupPath) {
    try {
      const doc = readJsonFile(resetBackupsPath) || {};
      const list = Array.isArray(doc.backups) ? doc.backups.filter((r) => r && r.backupPath && r.backupPath !== backupPath) : [];
      writeJsonFile(resetBackupsPath, { backups: list });
    } catch (_) { /* stays kept: the safe side */ }
  }
  function rememberResetBackup(entry) {
    const doc = readJsonFile(resetBackupsPath) || {};
    const list = Array.isArray(doc.backups) ? doc.backups.filter((r) => r && r.backupPath && fs.existsSync(r.backupPath)) : [];
    list.push(entry);
    writeJsonFile(resetBackupsPath, { backups: list });
  }
  // critic C2: oldest first by the ISO stamp after the prefix (not the whole
  // name, which would sort every before-org-switch file before any before-reader one).
  const backupStamp = (f) => { const m = /^before-(?:reader|rejoin|org-switch)-(\d{4}-\d\d-\d\dT[\d-]+Z)/.exec(f); return m ? m[1] : ''; };
  function pruneDemotionBackups(dir, justMade) {
    try {
      const keep = protectedBackups();
      if (justMade) keep.add(justMade);
      const resets = resetBackupNames();
      const files = fs.readdirSync(dir).filter((f) => /^before-(reader|rejoin|org-switch)-.*\.sqlite$/.test(f) && !resets.has(f))
        .sort((a, b) => (backupStamp(a) < backupStamp(b) ? -1 : backupStamp(a) > backupStamp(b) ? 1 : (a < b ? -1 : a > b ? 1 : 0)));
      const prunable = files.filter((f) => !keep.has(f));
      for (const f of prunable.slice(0, Math.max(0, files.length - DEMOTION_BACKUPS_KEPT))) fs.rmSync(path.join(dir, f), { force: true });
    } catch (_) { /* best effort */ }
  }

  // The file name says what the backup is for: the held artists (sanitised,
  // shortened) after the timestamp.
  function backupLabel(partitions) {
    const ids = (partitions || []).map((p) => build.partitionAccountId(p) || String(p)).map((x) => x.replace(/[^A-Za-z0-9_-]+/g, '_'));
    if (!ids.length) return '';
    let label = '';
    let used = 0;
    for (const id of ids) {
      const next = label ? `${label}+${id}` : id;
      if (next.length > 60) break;
      label = next; used += 1;
    }
    if (!label) { label = ids[0].slice(0, 60); used = 1; }
    return `-${label}${used < ids.length ? `+${ids.length - used}-more` : ''}`;
  }

  // srcDb: the connection to copy from (default the app handle). Inside an open
  // apply transaction VACUUM cannot run on that handle, so the per-artist check
  // passes a read-only connection, which also copies the state BEFORE the apply.
  function backupBeforeReader(partitions, prefix = 'before-reader', srcDb = null) {
    const dir = path.join(workDir, 'demotion-backups');
    const file = path.join(dir, `${prefix}-${new Date(nowMs()).toISOString().replace(/[:.]/g, '-')}${backupLabel(partitions)}.sqlite`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      (srcDb || deps.getDb()).exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      pruneDemotionBackups(dir, path.basename(file));
      return { backupPath: file, backupError: null };
    } catch (e) {
      return { backupPath: null, backupError: (e && (e.code || e.message)) || 'E_BACKUP' };
    }
  }

  // FU-ROLE (sync-role2 critic, high): a WRITER SPELL. The check below used to
  // run only when edition_writer_state moved, so captures and edits made in a
  // spell that never published (debounced, offline, failing uploads) left the
  // fingerprint as it was (or null on a Mac that never published) and the next
  // apply as a reader deleted them with no hold and no backup. Becoming writer
  // now records { at } in demotion.json (and in memory, should the write fail);
  // the next time this Mac is a reader the full check runs whatever the
  // fingerprint says, and the record stays (checkedAt) so the commit-time check
  // (perArtistHold) keeps looking at artists this Mac never published.
  let spellInMemory = null;
  function demotionDoc() {
    const doc = readJsonFile(demotionPath) || {};
    // Only this service writes the record, so this run's copy is never older.
    if (spellInMemory) doc.spell = spellInMemory;
    return doc;
  }
  // Every demotion.json write keeps the fields it does not name (spell, released).
  function writeDemotion(fields) {
    const doc = demotionDoc();
    const next = { ...doc, ...fields };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    writeJsonFile(demotionPath, next);
  }
  function openWriterSpell() {
    spellInMemory = { at: new Date(nowMs()).toISOString() };
    try { writeDemotion({ spell: spellInMemory }); } catch (_) { /* kept in memory for this run */ }
  }

  /** true while this Mac holds rows it published as writer and never published since. */
  function demotionHeld() {
    if (heldInMemory) return true; // C4: a failed demotion.json write never re-runs the check or the backup
    const doc = demotionDoc();
    if (doc.hold) return true;
    const spellDue = !!(doc.spell && !doc.spell.checkedAt);
    const fp = writerStateFingerprint();
    if (!spellDue && (!fp || doc.checked === fp)) return false;
    const changed = unpublishedPartitions();
    const spell = doc.spell ? { ...doc.spell, checkedAt: doc.spell.checkedAt || new Date(nowMs()).toISOString() } : undefined;
    if (spell) spellInMemory = spell;
    if (changed && !changed.length) { writeDemotion({ checked: fp, hold: null, spell }); return false; }
    const hashes = changed ? hashesOf(releaseScope('demotion', changed)) : {}; // critic C1 (rev 1): what the backup holds
    const hold = { fingerprint: fp, partitions: changed || [], unknown: changed === null, at: new Date(nowMs()).toISOString(), diff: { ...lastDiff }, ...backupBeforeReader(changed) };
    hold.backups = hold.backupPath ? [hold.backupPath] : [];
    hold.backupHashes = hold.backupPath ? hashes : {};
    try { writeDemotion({ checked: doc.checked || null, hold, spell }); } catch (_) { /* still held in this run */ }
    heldInMemory = hold;
    logWarn(`[edition-sync] this Mac is now a reader but has captures it never published (${hold.partitions.join(', ') || 'unknown'}); the team's editions are on hold. Backup: ${hold.backupPath || hold.backupError}`);
    // Diagnosable false holds: what differed, per held partition, against the
    // last published and the last received edition (none / tables / differs).
    for (const p of hold.partitions) {
      const d = hold.diff[p];
      if (d) logWarn(`[edition-sync] demotion check ${p}: vs published ${d.published}, vs received ${d.received}`);
    }
    return true;
  }
  let heldInMemory = null;
  function currentHold() {
    const doc = readJsonFile(demotionPath);
    return (doc && doc.hold) || heldInMemory || null;
  }
  const backupsOf = (h) => (h ? [...new Set([h.backupPath, ...(Array.isArray(h.backups) ? h.backups : [])].filter((x) => typeof x === 'string' && x))] : []);
  // `given`: the hold as the release saw it (with a fresh backup a failed
  // demotion.json write may not hold).
  function clearHold(markChecked, hashes = null, given = null) {
    const doc = demotionDoc();
    const hold = given || doc.hold || heldInMemory;
    heldInMemory = null;
    const checked = markChecked && hold ? hold.fingerprint : (doc.checked || null);
    // A released hold's backups stay protected from the prune (see protectedBackups).
    // `hashes`: the local hold hash of each artist partition the user was shown
    // (or that the choice emptied) at the moment the user chose the team's data;
    // the commit-time check (perArtistHold) honours that choice for exactly those rows.
    // Released copies hold the rows the user let go: they are never pruned, so
    // earlier releases' copies are carried along (while their files exist).
    const held = backupsOf(hold);
    const earlier = backupsOf(doc.released).filter((b) => { try { return fs.existsSync(b); } catch (_) { return true; } });
    let released = held.length ? { backupPath: held[0], backups: [...new Set([...held, ...earlier])], at: new Date(nowMs()).toISOString(), partitions: hold.partitions || [] } : (doc.released || null);
    if (hashes) released = { ...(released || { backupPath: null, at: new Date(nowMs()).toISOString(), partitions: [] }), holdHashes: hashes };
    try { writeDemotion({ checked, hold: null, released: released || undefined }); } catch (_) { /* ignore */ }
  }

  // ---- reader org binding (roles-welcome-r2-5, edition-read-r2-3) -------------
  // Remove every partition received for another org: its artist rows, its org
  // rows, its reader-state rows and the cursor file.
  // opts (the re-join reset, sync-role2):
  //   keep     partitions left in place (their rows and their reader-state row):
  //            the ones this Mac published after it last applied them.
  //   reclaim  planReclaim()'s answer: received rows a local merge/move took
  //            into another artist. Each is deleted with its wiped partition
  //            (the team sends it again), or, for a KEPT partition, given back
  //            to it (its account column restored), so a later edition of that
  //            artist never collides with it.
  const runsOk = (r) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]);
  function wipeReceivedPartitions({ keep = null, reclaim = null } = {}) {
    const db = deps.getDb();
    if (!db) return;
    let rows = [];
    try { rows = db.prepare('SELECT partition FROM edition_reader_state').all().map((r) => r.partition); } catch (_) { rows = []; }
    // r12: the reserved parked-records row stays unless everything goes (org switch).
    if (keep) rows = rows.filter((p) => !keep.has(p) && p !== require('./edition-apply').PARK_HOST);
    const plan = reclaim || { deletes: [], restores: [] };
    if (!rows.length && !plan.deletes.length && !plan.restores.length) return;
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const fkWasOn = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) === 1;
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        const { deleteArtistRows } = require('./edition-apply');
        for (const r of plan.restores) {
          db.prepare(`UPDATE OR IGNORE ${r.table} SET "${r.column}" = ? WHERE rowid = ? AND "${r.column}" IS NOT NULL`).run(r.accountId, r.rowid);
        }
        for (const r of plan.deletes) db.prepare(`DELETE FROM ${r.table} WHERE rowid = ?`).run(r.rowid);
        for (const p of rows) {
          const acct = build.partitionAccountId(p);
          if (acct) {
            deleteArtistRows(db, acct);
            if (has(FACTS_TABLE)) db.prepare(`DELETE FROM ${FACTS_TABLE} WHERE account_id = ?`).run(acct);
          } else if (p === build.ORG_PARTITION) {
            for (const t of reg.TRAVEL_ORG) if (has(t)) db.prepare(`DELETE FROM ${t}`).run();
          }
        }
        if (keep) {
          const del = db.prepare('DELETE FROM edition_reader_state WHERE partition = ?');
          for (const p of rows) del.run(p);
        } else db.exec('DELETE FROM edition_reader_state');
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch (_) { /* none open */ } throw e; }
    } finally {
      if (fkWasOn) db.exec('PRAGMA foreign_keys = ON');
    }
  }

  // Accounts whose partition this Mac published (as writer) at or after `at`:
  // what they hold now IS the team's data, so the reclaim never takes rows out
  // of them (critic C1/C4, rev 2).
  function publishedSince(at) {
    const out = new Set();
    if (!at) return out;
    for (const [p, w] of stateOf('edition_writer_state')) {
      const acct = build.partitionAccountId(p);
      if (acct && String(w.built_at || '') >= String(at)) out.add(acct);
    }
    return out;
  }

  // Which snapshot rows a local merge/move took into another artist, and what
  // the reset does with each (critic C3, rev 2). A row is reclaimed only when
  // its rowid AND its identity fingerprint still match the snapshot: a rowid a
  // local-only row reused is never touched. Read-only; planned before any row
  // changes. { deletes, restores, touched: Set(accounts holding moved rows) }.
  function planReclaim(marker, keep) {
    const plan = { deletes: [], restores: [], touched: new Set() };
    const snap = marker && marker.received && typeof marker.received === 'object' ? marker.received : null;
    const fps = marker && marker.fingerprints && typeof marker.fingerprints === 'object' ? marker.fingerprints : null;
    if (!snap || !fps) return plan; // a snapshot without identities is never acted on
    const db = deps.getDb();
    if (!db) return plan;
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const guarded = publishedSince(marker.at);
    const fpv = marker.fpv === FP_VERSION ? FP_VERSION : 1;
    for (const acct of Object.keys(snap)) {
      const kept = !!(keep && keep.has(build.artistPartition(acct)));
      for (const [t, runs] of Object.entries(snap[acct] || {})) {
        if (!reg.TRAVEL_ARTIST.includes(t) || !Array.isArray(runs) || !has(t)) continue;
        const fp = fps[acct] && typeof fps[acct][t] === 'string' ? fps[acct][t] : '';
        const col = (reg.partitionRule(t) || {}).column;
        let i = 0;
        for (const r of runs) {
          if (!runsOk(r) || r[1] < r[0]) continue;
          const { rows, cols } = identityRows(db, t, 'q.row_id BETWEEN ? AND ?', [r[0], r[1]], fpv);
          const now = new Map(rows.map((x) => [Number(x.row_id), x]));
          for (let id = r[0]; id <= r[1]; id += 1, i += 1) {
            const row = now.get(id);
            if (!row || row.account_id === acct || guarded.has(row.account_id)) continue;
            const want = fp.slice(i * FP_LEN, (i + 1) * FP_LEN);
            if (want.length !== FP_LEN || rowFingerprint(row, cols) !== want) continue;
            if (kept) {
              if (!col || col === 'id') continue; // child rows follow their parent
              plan.restores.push({ table: t, column: col, rowid: id, accountId: acct });
            } else plan.deletes.push({ table: t, rowid: id });
            if (row.account_id) plan.touched.add(row.account_id);
          }
        }
      }
    }
    return plan;
  }

  // ---- re-join after local edits (merge-move-r2-7, sync-role2) ----------------
  // An owner tool ran over received rows while this Mac was released (sharing
  // off or signed out); the guard left local-edits.json. Before the first
  // receive as a reader again:
  //   * nothing received, or nothing the team would replace differs from what
  //     was received (a preview, an undone tool): the marker is dropped, no reset;
  //   * otherwise the receiver is HELD (kind 'rejoin') with a backup, and the
  //     local edits are only replaced once the user chooses the team's data
  //     (releaseDemotionHold). Local edits cannot be re-received, so they are
  //     never deleted without a backup AND that choice.
  // The reset clears only partitions the team can send again: a partition this
  // Mac published after it last applied one (a spell as writer) may have this
  // Mac's own edition as its head, which the receiver refuses (E_EDITION_SELF_HEAD),
  // so it is kept as it is. A marker that exists but cannot be read still
  // counts (fail closed).
  // The marker outlives a spell as writer until a publish cycle succeeds in full
  // (afterPublish): only then is every active artist on this Mac the team's
  // data. A spell that ends before that keeps the record (critic C1, rev 2).
  const localEditsPath = path.join(workDir, LOCAL_EDITS_FILE);
  function localEditsMarker() {
    let exists = false;
    try { exists = fs.existsSync(localEditsPath); } catch (_) { exists = true; }
    if (!exists) return null;
    return readJsonFile(localEditsPath) || { unreadable: true };
  }
  function dropLocalEditsMarker() {
    try { fs.rmSync(localEditsPath, { force: true }); } catch (_) { /* retried next time */ }
  }

  // { wipe: Set, keep: Set } over the received partitions (edition_reader_state).
  function rejoinPlan() {
    const received = stateOf('edition_reader_state');
    const published = stateOf('edition_writer_state');
    const wipe = new Set();
    const keep = new Set();
    for (const [p, r] of received) {
      if (p === require('./edition-apply').PARK_HOST) continue; // r12: holds parked records, never a received partition
      const w = published.get(p);
      if (w && String(w.built_at || '') >= String(r.applied_at || '')) keep.add(p);
      else wipe.add(p);
    }
    return { wipe, keep };
  }

  // What local edits put at stake: { marker, wipe, keep, changed, plan }.
  // changed: received artists whose rows differ from both the last edition this
  // Mac published and the last it applied (null = cannot tell). The org
  // partition is left out: owner tools never edit its tables, and a reader's
  // own build of it differs by its local roster.
  function localEdits() {
    const marker = localEditsMarker();
    const { wipe, keep } = rejoinPlan();
    let changed = [];
    let plan = { deletes: [], restores: [], touched: new Set() };
    if (marker && (wipe.size || keep.size)) {
      const artists = new Set([...wipe, ...keep].filter((p) => p !== build.ORG_PARTITION));
      changed = artists.size ? unpublishedPartitions(artists) : [];
      plan = planReclaim(marker, keep);
    }
    return { marker, wipe, keep, changed, plan };
  }

  // FU-ROLE (w-sync, medium): holds ACCUMULATE. A second per-artist hold in the
  // same cycle used to replace the first, so the user was shown one artist and
  // the release let the other's unpublished rows go too. A new hold now joins
  // the waiting one: partitions, kept and moved are unions, each hold's backup
  // is listed (all protected from the prune), and the stronger kind wins
  // (org_switch over rejoin over demotion).
  const KIND_RANK = { demotion: 0, rejoin: 1, org_switch: 2 };
  const union = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])].sort();
  function putOnHold(kind, partitions, extra, prefix, srcDb = null) {
    const doc = demotionDoc();
    const prev = doc.hold || heldInMemory || null;
    // critic C1 (rev 1): the hold hashes this backup holds, taken just before it.
    const hashes = extra.unknown ? {} : hashesOf(releaseScope(kind, partitions, extra));
    let hold = {
      kind, fingerprint: doc.checked || null, partitions, at: new Date(nowMs()).toISOString(), diff: { ...lastDiff },
      ...extra, ...backupBeforeReader([...partitions, ...(extra.kept || [])], prefix, srcDb),
    };
    hold.backups = hold.backupPath ? [hold.backupPath] : [];
    hold.backupHashes = hold.backupPath ? hashes : {};
    if (prev) {
      const prevKind = prev.kind || 'demotion';
      const strong = (KIND_RANK[prevKind] || 0) >= (KIND_RANK[kind] || 0) ? prev : hold;
      hold = {
        ...hold, ...strong,
        kind: strong.kind || prevKind,
        partitions: union(prev.partitions, hold.partitions),
        kept: union(prev.kept, hold.kept),
        moved: union(prev.moved, hold.moved),
        unknown: !!(prev.unknown || hold.unknown),
        diff: { ...(prev.diff || {}), ...(hold.diff || {}) },
        at: prev.at || hold.at,
        backupPath: prev.backupPath || hold.backupPath || null,
        backupError: prev.backupPath || hold.backupPath ? null : (hold.backupError || prev.backupError || null),
        backups: [...new Set([...backupsOf(prev), ...backupsOf(hold)])],
        // Per artist, the hash at its newest backup (a newer copy holds it as it was then).
        backupHashes: { ...(prev.backupHashes || {}), ...(hold.backupHashes || {}) },
      };
    }
    try { writeDemotion({ checked: doc.checked || null, hold }); } catch (_) { /* still held in this run */ }
    heldInMemory = hold;
    return hold;
  }
  const asPartitions = (accts) => [...accts].sort().map((a) => build.artistPartition(a));

  // FU-ROLE rev 1 (critic C1): the artist partitions whose rows a release of
  // this hold can let go of: the held ones (and kept / moved), and for a
  // re-join or org-switch hold, which clear the received data, every received
  // one (also for a demotion hold while a local-edits marker waits: the same
  // release then runs the re-join reset, resetAfterLocalEdits).
  function releaseScope(kind, partitions, extra = {}) {
    const s = new Set([...(partitions || []), ...(Array.isArray(extra.kept) ? extra.kept : []), ...(Array.isArray(extra.moved) ? extra.moved : [])]);
    if ((kind || 'demotion') !== 'demotion' || localEditsMarker()) for (const p of stateOf('edition_reader_state').keys()) s.add(p);
    return [...s].filter((p) => build.partitionAccountId(p)).sort();
  }
  // { partition: local hold hash } (committed state); an unreadable one is left out.
  function hashesOf(partitions) {
    const out = {};
    if (!deps.sourceDbPath) return out;
    for (const p of partitions || []) {
      if (!build.partitionAccountId(p)) continue;
      try {
        const h = build.partitionContentHash({ sourceDbPath: deps.sourceDbPath, partition: p }).hold_hash;
        if (typeof h === 'string' && h) out[p] = h;
      } catch (_) { /* unreadable: left out */ }
    }
    return out;
  }

  // 'none' (no marker or nothing to do) | 'held'.
  function checkRejoin() {
    const { marker, wipe, keep, changed, plan } = localEdits();
    if (!marker) return 'none';
    if (!wipe.size && !keep.size) { dropLocalEditsMarker(); return 'none'; }
    // C4 (rev 2): the hold says what the team's data REPLACES (the wiped
    // partitions) apart from what stays as this Mac published it (kept).
    const replaced = changed ? changed.filter((p) => wipe.has(p)) : [];
    const kept = changed ? changed.filter((p) => keep.has(p)) : [];
    const moved = plan.deletes.length || plan.restores.length;
    if (changed && !replaced.length && !moved && !marker.unreadable) { dropLocalEditsMarker(); return 'none'; }
    const hold = putOnHold('rejoin', changed ? replaced : [], {
      unknown: changed === null || !!marker.unreadable, kept, moved: asPartitions(plan.touched),
    }, 'before-rejoin');
    logWarn(`[edition-sync] owner tools changed the team's data on this Mac while sharing was off (${hold.partitions.join(', ') || 'unknown'}); the team's editions are on hold until you choose. Backup: ${hold.backupPath || hold.backupError}`);
    return 'held';
  }

  function ensureBackup(hold, partitions, prefix) {
    let backupPath = hold && hold.backupPath && fs.existsSync(hold.backupPath) ? hold.backupPath : null;
    if (!backupPath) backupPath = backupBeforeReader(partitions, prefix).backupPath;
    if (!backupPath) { const e = new Error('no backup could be made before replacing the local data'); e.code = 'E_BACKUP'; throw e; }
    return backupPath;
  }

  // The user chose the team's data: clear the re-receivable partitions (and the
  // received rows a tool moved elsewhere), the applied state and the cursor.
  // Needs a backup: the hold's, or a new one; none -> throws, nothing deleted.
  function resetAfterLocalEdits(hold) {
    const { marker, wipe, keep, plan } = localEdits();
    if (!marker) return false;
    const touch = wipe.size > 0 || plan.deletes.length > 0 || plan.restores.length > 0;
    if (touch) {
      const backupPath = ensureBackup(hold, [...wipe], 'before-rejoin');
      wipeReceivedPartitions({ keep, reclaim: plan });
      try { fs.rmSync(readerStatePath, { force: true }); } catch (_) { /* ignore */ }
      try { if (deps.log) deps.log.info(`[edition-sync] the team's editions replace the local edits (${[...wipe].join(', ')}); kept as published here: ${[...keep].join(', ') || 'none'}. Backup: ${backupPath}`); } catch (_) { /* ignore */ }
    }
    dropLocalEditsMarker();
    return touch;
  }

  // ---- org switch (roles-welcome-r2-5, critic C2 rev 2) ------------------------
  // Joining another org removes the previous org's received data, but never
  // without a backup, and never what cannot be received again (local edits
  // recorded by the marker, partitions this Mac published after it last
  // applied them) without the user's choice: those put the receiver on HOLD
  // (kind 'org_switch') until releaseDemotionHold().
  const boundOrg = () => (readJsonFile(readerOrgPath) || {}).orgId || null;
  function switchOrg(orgId) {
    wipeReceivedPartitions();
    // 1.9 task 7 (a belt: the wipe above already removes every reader-state row).
    { const db = deps.getDb(); if (db) require('./edition-apply').clearParkedFor(db, orgId); }
    try { fs.rmSync(readerStatePath, { force: true }); } catch (_) { /* ignore */ }
    writeJsonFile(readerOrgPath, { orgId });
    dropLocalEditsMarker(); // it described the previous org's rows, which are gone
    try { if (deps.log) deps.log.info('[edition-sync] org changed: the previous org\'s received data was removed'); } catch (_) { /* ignore */ }
  }

  /** false (same org) | true (switched: a new receiver is needed) | 'held' | null (blocked). */
  function bindReaderOrg(orgId) {
    const bound = boundOrg();
    if (bound === orgId) return false;
    if (bound === null) { // first bind (or a 1.6 reader from before the binding): adopt
      try { writeJsonFile(readerOrgPath, { orgId }); } catch (_) { /* retried next time */ }
      return false;
    }
    const { marker, wipe, keep, changed } = localEdits();
    let edits = marker ? (changed === null || marker.unreadable ? null : changed) : [];
    // FU-ROLE rev 1 (critic C2): a capture with no owner tool (no marker) into
    // a received artist, made while signed out or as a reader, cannot be
    // received again either: every artist the switch would clear is compared
    // with the last edition published or applied here (and its baseline).
    if (!marker) {
      const artists = new Set([...wipe].filter((p) => p !== build.ORG_PARTITION));
      edits = artists.size ? unpublishedPartitions(artists) : [];
    }
    const own = [...keep];
    if (own.length || edits === null || edits.length) {
      const hold = putOnHold('org_switch', [...new Set([...(edits || []), ...own])].sort(), {
        unknown: edits === null, fromOrg: bound, toOrg: orgId,
      }, 'before-org-switch');
      logWarn(`[edition-sync] joining another org would remove data the previous org cannot send again (${hold.partitions.join(', ') || 'unknown'}); on hold until you choose. Backup: ${hold.backupPath || hold.backupError}`);
      return 'held';
    }
    if (wipe.size) {
      const bk = backupBeforeReader([...wipe], 'before-org-switch');
      if (!bk.backupPath) { logWarn(`[edition-sync] the previous org's data was kept: no backup could be made (${bk.backupError})`); return null; }
    }
    try { switchOrg(orgId); } catch (e) { logWarn(`[edition-sync] could not clear the previous org's data: ${e && e.message}`); return null; }
    return true;
  }

  /** 'ok' | 'held' | 'rebound' | 'blocked' — run before the receiver may apply anything. */
  function prepareReader(orgId) {
    // Back in the bound org while an org-switch hold waits: nothing was removed.
    const h = currentHold();
    if (h && h.kind === 'org_switch' && boundOrg() === orgId) clearHold(false);
    if (demotionHeld()) return 'held';
    let b;
    try { b = bindReaderOrg(orgId); } catch (e) { logWarn(`[edition-sync] could not check the org switch: ${e && e.message}`); return 'blocked'; }
    if (b === null) return 'blocked';
    if (b === 'held') return 'held';
    let rejoin = 'none';
    try { rejoin = checkRejoin(); } catch (e) { logWarn(`[edition-sync] could not check local edits: ${e && e.message}`); return 'blocked'; }
    if (rejoin === 'held') return 'held';
    if (b === true) { receiver.stop(); receiver = makeReceiver(); return 'rebound'; }
    return 'ok';
  }

  // The receiver's view of the context: nothing once the service was stopped,
  // and nothing while the reader is held or bound to another org.
  async function receiverContext() {
    const off = { signedIn: false, role: 'off' };
    if (stopped) return off;
    if (pauseFor('receive')) return off; // release 18 safety net: receiving paused
    const ctx = await getContext();
    if (stopped) return off;
    if (ctx.role !== 'reader') return ctx;
    const p = prepareReader(ctx.orgId);
    retryRetire(); // fix round 2: a retirement whose write failed is retried at every check
    if (p === 'rebound') { if (active === 'reader' && started) receiver.start(); return off; }
    // D1: a stored v1 (or 1.8.3 v2) baseline is re-stored as the current hold hash before this check reads it
    // (a v2 one that no longer matches by the v2 rule is retired).
    if (p === 'ok') { try { upgradeV1Baselines(null); } catch (_) { /* the v1 compare still runs */ } }
    return p === 'ok' ? ctx : off;
  }

  // ---- per-artist demotion hold at commit time (sync-role C5) ------------------
  // demotionHeld() runs once per writer-state fingerprint, before the receiver
  // starts. Rows can still change after that check (a sweep that was already
  // running when the writer role moved). So every artist edition this Mac once
  // PUBLISHED (FU-ROLE: or received) is checked again inside its apply transaction, just before COMMIT
  // (edition-apply opts.onBeforeCommit): the local rows, as committed before
  // this apply (read-only connection), against the last edition this Mac
  // published and the last it applied. Rows in neither roll back THIS artist's
  // apply only (E_EDITION_HELD; the other artists of the cycle still apply),
  // with a backup, and put the reader on hold until releaseDemotionHold().
  // FU-ROLE: every artist with local rows is checked, published here or not.
  // The org partition is left out, as in localEdits(): owner tools and captures
  // never write its tables, and a reader's own build of it differs by its roster.
  function committedState(ro, partition, accountId) {
    let received = null;
    let facts;
    try { received = ro.prepare('SELECT * FROM edition_reader_state WHERE partition = ?').get(partition) || null; } catch (_) { received = null; }
    try {
      const row = ro.prepare(`SELECT facts_json FROM ${FACTS_TABLE} WHERE account_id = ?`).get(accountId);
      facts = row && typeof row.facts_json === 'string' ? sha256(row.facts_json) : null;
    } catch (_) { facts = undefined; }
    return { received, facts };
  }
  // critic C1: the hold hash of the rows an apply is about to commit, read on
  // the apply's own connection; recorded as the received baseline once the
  // apply commits (onApplied). Only for artists this Mac published.
  // FU-ROLE: recorded for EVERY artist apply (not only artists this Mac
  // published), so local rows added later to an artist this Mac only received
  // (a writer spell that never published, a capture while signed out) are seen.
  const pendingReceived = new Map();
  // `known`: the hold hash the apply itself computed for the rows it commits
  // (edition-apply passes it to the commit hook), so it is not hashed twice.
  function noteReceived(db, partition, known) {
    if (typeof known === 'string' && known) { pendingReceived.set(partition, known); return; }
    try {
      pendingReceived.set(partition, build.partitionContentHash({ db, schema: 'main', partition }).hold_hash);
    } catch (_) { pendingReceived.delete(partition); } // unknown: the next check compares the full hash
  }
  // FU-APPLY (critic C1): an apply that took moved rows from other artists'
  // team copies (claimMovedRows) changed those partitions too; their received
  // baselines follow, so the old owner's next edition is not read as this
  // Mac's own unpublished change (a false demotion hold).
  function noteMoved(info) {
    const moved = info && info.movedHolds && typeof info.movedHolds === 'object' ? info.movedHolds : {};
    for (const [partition, hold] of Object.entries(moved)) {
      if (typeof hold === 'string' && hold) pendingReceived.set(partition, hold);
      else pendingReceived.delete(partition);
    }
  }
  function flushReceived(applied) {
    const keys = [];
    for (const a of (Array.isArray(applied) ? applied : [])) {
      if (!a || a.status !== 'applied') continue;
      if (pendingReceived.has(a.localPartition)) keys.push(a.localPartition);
      for (const p of Object.keys(a.movedRows && typeof a.movedRows === 'object' ? a.movedRows : {})) if (pendingReceived.has(p)) keys.push(p);
    }
    if (!keys.length) { pendingReceived.clear(); return; }
    try {
      const doc = readJsonFile(holdBaselinesPath) || {};
      for (const k of keys) doc[k] = { received: pendingReceived.get(k), at: new Date(nowMs()).toISOString() };
      writeJsonFile(holdBaselinesPath, doc);
    } catch (_) { /* best effort: a missing baseline only means a full-hash compare */ }
    pendingReceived.clear();
  }

  // 1.9 gap 4b: a streaming (service) edition changes the base partition's hold
  // hash without any base apply: a release its rows point at for the first time
  // leaves the hold (edition-build serviceOnlyReleaseIds), and its refs can add
  // a release or a cover. The baseline the last base apply stored still hashed
  // the old state, so the first capture after it was held once. So, INSIDE the
  // service apply's transaction (service-edition-apply opts.onBeforeCommit;
  // a bundle's one transaction), the base partition's committed baseline
  // (edition_reader_state.__hold, which holdSafe reads) is re-stored as the
  // hash of the rows this apply commits, and only when:
  //   - the base copy was applied in format 2 and has a stored baseline;
  //   - no earlier apply in this transaction changed that baseline (a bundle's
  //     base apply or a claim stores its own);
  //   - the rows as committed BEFORE this apply (a read-only connection: the
  //     apply holds the write lock, so nothing else committed since it began)
  //     still hash exactly to the baseline (the current version's hash; a
  //     version-2 or retired baseline never qualifies). A local change waiting
  //     there is never baked in.
  // hold-baselines.json is left as it was (holdSafe accepts either). Any failure
  // leaves the baseline as it was and never fails the apply.
  function restoreHoldAfterService(db, manifest) {
    const sp = manifest && reg.parseServicePartition(manifest.partition);
    if (!sp || !deps.sourceDbPath) return;
    const partition = build.artistPartition(sp.accountId);
    let ro = null;
    try {
      const row = db.prepare('SELECT as_of_json FROM main.edition_reader_state WHERE partition = ?').get(partition);
      const stored = committedHold(row);
      if (!stored) return;
      const asOf = JSON.parse(row.as_of_json);
      if (asOf.__format !== build.EDITION_FORMAT_SERVICE) return;
      const { DatabaseSync } = require('node:sqlite');
      ro = new DatabaseSync(deps.sourceDbPath, { readOnly: true });
      if (committedHold(ro.prepare('SELECT as_of_json FROM edition_reader_state WHERE partition = ?').get(partition)) !== stored) return;
      const before = build.partitionContentHash({ db: ro, schema: 'main', partition, format: build.EDITION_FORMAT_SERVICE });
      // Exactly the current version's hash (fix round 1, verifier V2): never a
      // match by another rule (an older version's rule cannot see a hand-set
      // cover on a streaming-only release and would take it into the new
      // baseline); a retired baseline equals no hash, so it is never re-stored.
      if (!before || before.hold_hash !== stored) return;
      const after = build.partitionContentHash({ db, schema: 'main', partition, format: build.EDITION_FORMAT_SERVICE });
      if (!after || typeof after.hold_hash !== 'string' || !after.hold_hash || after.hold_hash === stored) return;
      db.prepare('UPDATE main.edition_reader_state SET as_of_json = ? WHERE partition = ?').run(JSON.stringify({ ...asOf, __hold: after.hold_hash }), partition);
    } catch (_) { /* the baseline stays as it was (at worst one hold, as before) */ } finally {
      if (ro) { try { ro.close(); } catch (_) { /* ignore */ } }
    }
  }

  function perArtistHold(db, manifest, info) {
    const known = info && info.hold;
    const partition = manifest && manifest.partition;
    const accountId = build.partitionAccountId(partition);
    if (!accountId || !deps.sourceDbPath) return;
    let pub = null;
    try { pub = db.prepare('SELECT * FROM edition_writer_state WHERE partition = ?').get(partition) || null; } catch (_) { pub = null; }
    // FU-ROLE (sync-role2 critic, high): an artist this Mac never published is
    // checked too (local rows changed since the last apply: a capture while
    // signed out, a spell as writer). FU-ROLE rev 1 (critic C3): with no
    // received baseline as well, a reader from before the baselines (an
    // upgrade), or an artist whose received data an org switch cleared and a
    // capture then recreated, the local rows are compared with the last edition
    // applied, and with none they are held (fail closed). An artist with no
    // local rows (every first receive on a plain reader) costs one hash.
    const { DatabaseSync } = require('node:sqlite');
    let ro = null;
    try {
      ro = new DatabaseSync(deps.sourceDbPath, { readOnly: true });
      let lh = null;
      try { lh = localHashes({ sourceDbPath: deps.sourceDbPath, partition }); } catch (_) { lh = null; }
      const local = lh ? lh.first : null;
      let vsPublished = 'unreadable';
      let vsReceived = 'unreadable';
      if (local) {
        const rel = (readJsonFile(demotionPath) || {}).released;
        const pubColl = readJsonFile(publishedCollectionPath) || {};
        const built = pub && Array.isArray(pubColl[partition]) ? pubColl[partition].find((e) => e && e.content_hash === pub.content_hash) : null;
        // Nothing local in this artist: the apply replaces nothing.
        if (local.tables && Object.values(local.tables).every((t) => !t || Number(t.rows) === 0)) { noteReceived(db, partition, known); return; }
        // Item 3: every comparison below holds in either edition format.
        const locals = lh.all();
        // The user already chose the team's data for these rows (hold hashes,
        // so a later callout dismissal does not undo that choice).
        if (rel && rel.holdHashes && locals.some((m) => build.holdMatches(m, rel.holdHashes[partition]))) { noteReceived(db, partition, known); return; }
        // critic C1: equal to the last publish or the last apply, apart from the
        // columns a reader writes itself.
        const { received, facts } = committedState(ro, partition, accountId);
        if (locals.some((m) => holdSafe(partition, m, built, received))) { noteReceived(db, partition, known); return; }
        vsPublished = bestCompare(partition, locals, pub, built ? built.collection : undefined);
        vsReceived = bestCompare(partition, locals, received, facts);
        if (SAFE.has(vsPublished) || SAFE.has(vsReceived)) { noteReceived(db, partition, known); return; }
      }
      lastDiff = { [partition]: { published: vsPublished, received: vsReceived } };
      const hold = putOnHold('demotion', [partition], { unknown: !local }, 'before-reader', ro);
      logWarn(`[edition-sync] ${partition} holds captures this Mac never published; the team's edition for it was not applied and the reader is on hold. Backup: ${hold.backupPath || hold.backupError}`);
    } finally {
      if (ro) { try { ro.close(); } catch (_) { /* ignore */ } }
    }
    const e = new Error(`${partition} holds captures this Mac never published`);
    e.code = 'E_EDITION_HELD';
    throw e;
  }

  // edition-read-r1-3 + critic C4: set while resetPartitionFromTeam runs. The
  // backup is taken inside the apply, before COMMIT, from a read-only
  // connection (the state BEFORE the reset), and is named after the local
  // artist the signed manifest names. No backup -> the reset rolls back.
  let resetRun = null;
  // FU-ROLE (w-sync, medium): does the reset drop rows only this Mac had?
  // Every row of the artist's travelling tables before the reset (read-only
  // connection: the committed state) is looked for, whole, among the rows the
  // apply is about to commit. Any row missing (an unpublished capture, a local
  // edit, a reader-written value) means the backup holds the only copy.
  // Unreadable -> true (fail closed: the backup is kept).
  function artistRowSet(conn, accountId) {
    const out = new Set();
    for (const t of reg.TRAVEL_ARTIST) {
      if (!conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue;
      const rows = conn.prepare(`SELECT x.* FROM (${reg.partitionRule(t).sql}) q JOIN ${t} x ON x.rowid = q.row_id WHERE q.account_id = ?`).all(accountId);
      for (const r of rows) {
        const v = Object.values(r).map((x) => (x instanceof Uint8Array ? Buffer.from(x).toString('base64') : (typeof x === 'bigint' ? String(x) : x)));
        out.add(`${t}\u0000${JSON.stringify(v)}`);
      }
    }
    return out;
  }
  function resetDropsUniqueRows(ro, db, accountId) {
    try {
      if (!accountId) return true;
      const before = artistRowSet(ro, accountId);
      if (!before.size) return false;
      const after = artistRowSet(db, accountId);
      for (const k of before) if (!after.has(k)) return true;
      return false;
    } catch (_) { return true; }
  }
  function resetBackup(db, manifest, info) {
    if (!resetRun.backupPath) {
      const { DatabaseSync } = require('node:sqlite');
      let ro = null;
      let bk;
      let unique = true;
      try {
        if (!deps.sourceDbPath) throw Object.assign(new Error('no database path'), { code: 'E_BACKUP' });
        ro = new DatabaseSync(deps.sourceDbPath, { readOnly: true });
        bk = backupBeforeReader([manifest.partition], 'before-rejoin', ro);
        // FU-ROLE rev 2 (critic L3): rows clearCollisions deletes from OTHER
        // artists are in no edition of this one either: kept as unique rows.
        const clearing = info && info.collisions && Object.values(info.collisions).some((n) => Number(n) > 0);
        if (bk.backupPath) unique = clearing || resetDropsUniqueRows(ro, db, build.partitionAccountId(manifest.partition));
      } catch (e) {
        bk = { backupPath: null, backupError: (e && e.code) || 'E_BACKUP' };
      } finally {
        if (ro) { try { ro.close(); } catch (_) { /* ignore */ } }
      }
      if (!bk.backupPath) {
        const e = new Error(`no backup could be taken before replacing ${manifest.partition}: ${bk.backupError}`);
        e.code = 'E_BACKUP';
        throw e;
      }
      resetRun.backupPath = bk.backupPath;
      resetRun.localPartition = manifest.partition;
      resetRun.uniqueRows = unique;
      // Recorded BEFORE the commit: a copy that holds the only copy of a row is
      // never prunable, not even for a moment. No record -> the reset rolls back.
      if (unique) {
        try {
          rememberResetBackup({ backupPath: bk.backupPath, partition: manifest.partition, at: new Date(nowMs()).toISOString(), uniqueRows: true });
          resetRun.recorded = true;
        } catch (err) {
          const e = new Error(`the reset backup ${bk.backupPath} could not be recorded as kept: ${err && err.message}`);
          e.code = 'E_BACKUP';
          throw e;
        }
      }
    }
    // The user chose the team's rows (backup kept): no per-artist hold.
    noteReceived(db, manifest.partition, info && info.hold);
  }

  // ---- release 18 safety net ----------------------------------------------------
  // Seams the snapshot and flags lanes plug into (all optional, inert by default):
  //   deps.pauseGate()                      null, or { code?, reason?, publish?, receive? }:
  //                                         publish:false / receive:false leave that
  //                                         direction running (review D4); a gate
  //                                         without them pauses both
  //   deps.beforeApply({ heads })           once per receive cycle before the first
  //                                         download of a new head (a snapshot)
  //   deps.isDeclined(serverKey, seq, sha)  a head the user set aside
  //   deps.shrinkPolicy                     shrink-policy overrides (object or
  //                                         function), e.g. { mode: 'enforce' }
  //   deps.verify                           edition-apply verify modes
  //   deps.journal                          { record(entry) } (default: the
  //                                         sync journal in the work folder)
  const journalSink = deps.journal && typeof deps.journal.record === 'function'
    ? deps.journal
    : (() => { try { return require('./sync-journal').createSyncJournal({ dir: workDir }); } catch (_) { return null; } })();
  function journal(entry) { try { if (journalSink) journalSink.record(entry); } catch (_) { /* never fails sharing */ } }
  function pauseGate() {
    try { return typeof deps.pauseGate === 'function' ? (deps.pauseGate() || null) : null; } catch (_) { return null; }
  }
  // 1.8.3 review D4: the gate for ONE direction ('publish' | 'receive'). A gate
  // that names directions pauses only those; one that names none (older
  // wiring) pauses both.
  function pauseFor(direction) {
    const g = pauseGate();
    if (!g) return null;
    return g[direction] === false ? null : g;
  }
  const beforeApply = typeof deps.beforeApply === 'function' ? deps.beforeApply : async () => {};
  const isDeclined = (serverKey, seq, sha256) => {
    try { return typeof deps.isDeclined === 'function' && deps.isDeclined(serverKey, seq, sha256) === true; } catch (_) { return false; }
  };
  const shrink = createShrinkGuard({
    workDir,
    demotionPath,
    journal,
    policy: deps.shrinkPolicy,
    now: () => nowMs(),
    resetActive: () => !!resetRun,
    logWarn,
    clearSkip: (k) => {
      try { receiver.clearSkip(k); } catch (_) { /* ignore */ }
      try { if (serviceReceiver) serviceReceiver.clearSkip(k); } catch (_) { /* ignore */ }
    },
  });
  const shrinkGuard = shrink.guard;
  // The user takes the team's smaller copy: a check runs right after, so it
  // applies now instead of at the next poll (best effort, never throws).
  const acceptShrink = (partition) => {
    const r = shrink.accept(partition);
    if (r && r.ok && !stopped && lastIdentity) {
      Promise.resolve().then(() => checkNow()).catch(() => { /* the next poll retries */ });
    }
    return r;
  };
  const keepCurrent = (partition) => shrink.keep(partition);
  // Safety net (APPLY_DECLINED): both receivers forget a set-aside head of a
  // server key or local partition. -> number forgotten.
  function clearSkip(k) {
    let n = 0;
    try { n += Number(receiver.clearSkip(k)) || 0; } catch (_) { /* ignore */ }
    try { if (serviceReceiver) n += Number(serviceReceiver.clearSkip(k)) || 0; } catch (_) { /* ignore */ }
    return n;
  }
  // Heads set aside after a failed post-apply verify (U3), base and service.
  function verifyFailures() {
    const out = [];
    const take = (parts, kind) => {
      for (const [serverKey, p] of Object.entries(parts || {})) {
        const sk = p && p.skipHead;
        if (!sk || sk.code !== 'E_EDITION_VERIFY') continue;
        out.push({ serverKey, kind, partition: sk.partition || p.localPartition || p.partition || null, seq: sk.seq, sha256: sk.sha256, at: sk.at || null,
          message: sk.message || null, check: (sk.verify && sk.verify.check) || null, table: (sk.verify && sk.verify.table) || null });
      }
    };
    try { take(receiver.status().partitions, 'base'); } catch (_) { /* ignore */ }
    try { if (serviceReceiver) take(serviceReceiver.status().partitions, 'service'); } catch (_) { /* ignore */ }
    // An owner reorganisation (bundle) set aside as a whole (service-receiver bundleSkips).
    try {
      const skips = serviceReceiver ? serviceReceiver.status().bundleSkips : null;
      for (const e of Array.isArray(skips) ? skips : []) {
        if (!e || e.code !== 'E_EDITION_VERIFY') continue;
        out.push({ serverKey: Object.keys(e.heads || {}).sort().join(','), kind: 'bundle', partition: e.partition || null, partitions: Array.isArray(e.partitions) ? e.partitions.slice() : [], seq: null, sha256: null, at: e.at || null,
          message: e.message || null, check: (e.verify && e.verify.check) || null, table: (e.verify && e.verify.table) || null });
      }
    } catch (_) { /* ignore */ }
    return out;
  }

  const baseApply = deps.applyOptions || {};
  const receiverApplyOptions = {
    ...baseApply,
    ...(deps.verify ? { verify: deps.verify } : {}),
    guard: typeof baseApply.guard === 'function' ? baseApply.guard : shrinkGuard,
    receivedHold,
    onBeforeCommit: (db, manifest, info) => {
      // FU-APPLY rev 2: only the partition the user chose to reset skips the
      // per-artist hold; the heads a reset retries right after it are checked as usual.
      if (resetRun && (!resetRun.localPartition || resetRun.localPartition === manifest.partition)) resetBackup(db, manifest, info);
      else perArtistHold(db, manifest, info);
      noteMoved(info);
      if (typeof baseApply.onBeforeCommit === 'function') baseApply.onBeforeCommit(db, manifest, info);
    },
  };

  const makeReceiver = () => createEditionReceiver({
    relay: deps.relay,
    getContext: receiverContext,
    // A stopped service applies nothing more (a sign-out during a download).
    getDb: () => { if (stopped) throw stoppedError(); return deps.getDb(); },
    statePath: readerStatePath,
    userDataDir: deps.userDataDir,
    applyOptions: receiverApplyOptions,
    journal,
    isDeclined,
    beforeApply,
    // PLAN-TEAM-SYNC §5.3b: base heads of an owner's reorganisation that this
    // Mac has not applied yet are applied by the service receiver, together
    // with the rest of their bundle, never alone here.
    bundleClaims: () => (serviceReceiver ? serviceReceiver.bundleClaims() : Promise.resolve(null)),
    onApplied: (applied) => {
      flushReceived(applied);
      // Release 18 sync-wire: a format-2 base edition opens the capture gate.
      try { captureGate.recheck(); } catch (_) { /* never fails an apply */ }
      // U6: an artist's base edition may be what a waiting service edition needed.
      if (serviceReceiver) serviceReceiver.checkNow().catch(() => {});
      // The labels are read BEFORE the screens are told, so a fresh apply and the
      // writer's name arrive together. A failed read never blocks the refresh.
      const tell = () => { if (typeof deps.onApplied === 'function') { try { deps.onApplied(applied); } catch (_) { /* ignore */ } } };
      if (typeof deps.listDevices === 'function') refreshLabels(true).then(tell, tell);
      else tell();
    },
    clock: deps.clock,
    pollMs: deps.pollMs,
    log: deps.log,
  });
  let receiver = makeReceiver();
  const heartbeat = createEditionHeartbeat({
    relay: deps.relay,
    getContext: async () => {
      const id = await readIdentity();
      return id ? { signedIn: true, ...id } : { signedIn: false };
    },
    clock: deps.clock,
    intervalMs: deps.heartbeatMs,
    onStatus: (st) => {
      absorb(st);
      if (typeof deps.onHeartbeat === 'function') { try { deps.onHeartbeat(st); } catch (_) { /* ignore */ } }
      // Re-derive on every beat; never probes from here (the beat just ran).
      if (started) void reconcileRoles({ probe: false }).then(() => (serviceOn && started ? refreshCutoverEvidence() : null)).catch(() => {});
    },
  });

  // ---- PLAN-TEAM-SYNC U6: service editions (RECEIVE side) -----------------------
  // Release 18 fix round 3: created on EVERY install while this service runs
  // (team sync on), whatever the per-Mac "Streaming captures on this Mac"
  // switch says (build.serviceEditionsEnabled; only the environment pair can
  // turn it off for dev and tests). The switch decides CAPTURING only: a lease
  // manager is connected (team-capture-wiring) only with it on, and nothing is
  // published here except under a lease. The service receiver runs in EVERY role,
  // the writer's included (finding 2), and is not swapped with the role.
  const serviceOn = build.serviceEditionsEnabled(deps.env || process.env);
  const artistIds = new Map(); // `${orgId}|${accountId}` -> server artist uuid (writer: edition_artist_ensure)
  function localAccount(accountId) {
    try {
      const db = deps.getDb();
      if (db && db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) return true;
    } catch (_) { /* fall through */ }
    return false;
  }
  function accountName(accountId) {
    let list = [];
    try { const a = typeof deps.getAccounts === 'function' ? deps.getAccounts() : null; list = a && Array.isArray(a.accounts) ? a.accounts : []; } catch (_) { list = []; }
    const a = list.find((x) => x && x.id === accountId);
    let name = a && typeof a.name === 'string' ? a.name.trim() : '';
    if (!name) { try { const r = deps.getDb().prepare('SELECT name FROM accounts WHERE id = ?').get(accountId); name = r && r.name ? String(r.name).trim() : ''; } catch (_) { name = ''; } }
    return (name || 'Artist').slice(0, 200);
  }
  // The server artist of a local account. Writer: edition_artist_ensure (the
  // base publisher's own mapping, local_ref = account id). Reader: the artist
  // its base edition arrived under. null = not known (yet).
  async function resolveArtistId(accountId, ctx) {
    if (!ctx || !ctx.orgId || typeof accountId !== 'string' || !accountId) return null;
    const key = `${ctx.orgId}|${accountId}`;
    if (artistIds.has(key)) return artistIds.get(key);
    if (ctx.isWriter === true) {
      if (!localAccount(accountId)) return null;
      const r = await deps.relay.rpc('edition_artist_ensure', {
        p_org_id: ctx.orgId, p_install_id: ctx.installId, p_local_ref: accountId, p_display_name: accountName(accountId),
      });
      if (!r || typeof r.artist_id !== 'string') return null;
      artistIds.set(key, r.artist_id);
      return r.artist_id;
    }
    const parts = (receiver.status().partitions) || {};
    const want = build.artistPartition(accountId);
    for (const p of Object.values(parts)) {
      if (p && !p.retired && p.localPartition === want && p.artistId) return String(p.artistId);
    }
    return null;
  }
  async function resolveAccountId(artistId, hint, ctx) {
    const mapped = await resolveArtistId(hint, ctx);
    if (!mapped) return null;
    return mapped === artistId ? hint : `mismatch:${mapped}`;
  }
  async function serviceContext() {
    if (stopped || !started) return { signedIn: false, role: 'off' };
    if (pauseFor('receive')) return { signedIn: false, role: 'off' }; // release 18 safety net: receiving paused
    const ctx = await getContext();
    if (stopped || ctx.role === 'off') return { signedIn: false, role: 'off' };
    // A held reader applies nothing (its local rows wait for the user's choice).
    if (ctx.role === 'reader' && currentHold()) return { signedIn: false, role: 'off' };
    return ctx;
  }
  let serviceReceiver = null;
  let servicePublisher = null;
  if (serviceOn) {
    const { createServiceReceiver } = require('./service-receiver');
    const { createServicePublisher } = require('./service-publisher');
    serviceReceiver = createServiceReceiver({
      relay: deps.relay,
      getContext: serviceContext,
      getDb: () => { if (stopped) throw stoppedError(); return deps.getDb(); },
      statePath: deps.serviceReaderStatePath || path.join(workDir, 'service-reader-state.json'),
      resolveAccountId,
      resolveArtistId,
      enabled: () => true,
      // Release 18 safety net: the shrink check, verify modes, journal, declines.
      // 1.9 gap 4b: the base baseline follows the service rows (restoreHoldAfterService).
      applyOptions: { guard: shrinkGuard, onBeforeCommit: restoreHoldAfterService, ...(deps.verify ? { verify: deps.verify } : {}) },
      journal,
      isDeclined,
      beforeApply,
      ...(typeof deps.isPendingLocal === 'function' ? { isPendingLocal: deps.isPendingLocal } : {}),
      // PLAN-TEAM-SYNC §5.3b: the base side of a bundle goes through this Mac's
      // base receiver (its apply options, holds and status), inside the
      // bundle's one transaction. Only a reader applies base editions.
      baseBundle: {
        prepare: async (head) => {
          const rctx = await receiverContext();
          if (!rctx || !rctx.signedIn || rctx.role !== 'reader') {
            const e = new Error('this computer is not receiving the team\'s artist updates right now');
            e.code = 'E_EDITION_BUSY';
            throw e;
          }
          return receiver.prepareBundleBase(head, rctx);
        },
        applied: (head) => receiver.bundleBaseApplied(head),
        record: async (head, result) => {
          const rctx = await receiverContext();
          return receiver.recordBundleBase(head, result, rctx);
        },
        // r11: an artist the server stopped showing this user leaves this Mac
        // (only a reader holds received artist copies).
        hide: async (heads) => {
          const rctx = await receiverContext();
          if (!rctx || !rctx.signedIn || rctx.role !== 'reader') return [];
          return receiver.hideArtists(heads);
        },
        // Once per bundle, after every base head was recorded.
        finish: (outs) => { try { flushReceived(outs); } catch (_) { /* best effort */ } try { captureGate.recheck(); } catch (_) { /* ignore */ } },
      },
      // Fix round 2: before the team cutover the main computer's own rows are
      // the team's truth (it writes unleased, every teammate's gate is shut):
      // a seed copy it published is never re-applied over rows it collected
      // since. The seed run shares them (service-seed 'changed').
      ...(typeof deps.localWriteActive === 'function'
        ? { localWriteActive: (partition) => (writerUnleased() ? true : deps.localWriteActive(partition)) }
        : {}),
      onApplied: (applied) => { if (typeof deps.onApplied === 'function') { try { deps.onApplied(applied); } catch (_) { /* ignore */ } } },
      clock: deps.clock,
      pollMs: deps.pollMs,
      log: deps.log,
    });
    servicePublisher = createServicePublisher({
      relay: deps.relay,
      // Review D4: a publish pause stops streaming-capture publishes too (its
      // catch-up runs through the service receiver, which only a receive pause stops).
      getContext: (opts) => (pauseFor('publish') ? Promise.resolve({ signedIn: false, role: 'off' }) : getContext(opts)),
      getSigningKey: deps.getSigningKey,
      sourceDbPath: deps.sourceDbPath,
      getDb: deps.getDb,
      workDir: path.join(workDir, 'service-out'),
      receiver: serviceReceiver,
      enabled: () => true,
      clock: deps.clock,
      log: deps.log,
    });
  }
  // PLAN-TEAM-SYNC §5.3b: the owner's bundle (team/bundle-run drives it).
  const bundlePublisher = serviceOn ? require('./bundle-publish').createBundlePublisher({
    relay: deps.relay,
    getContext: (opts) => (pauseFor('publish') ? Promise.resolve({ signedIn: false, role: 'off' }) : getContext(opts)),
    getSigningKey: deps.getSigningKey,
    sourceDbPath: deps.sourceDbPath,
    getDb: deps.getDb,
    workDir: path.join(workDir, 'bundle-out'),
    buildBase: buildAndRemember,
    baseOpts: () => ({
      accounts: typeof deps.getAccounts === 'function' ? deps.getAccounts() : null,
      settings: typeof deps.getSettings === 'function' ? deps.getSettings() : null,
      ...(deps.userDataDir ? { coverDir: deps.userDataDir } : {}),
    }),
    quiesce: () => publisher.whenIdle(),
    now: deps.clock && typeof deps.clock.now === 'function' ? deps.clock.now : undefined,
  }) : null;
  // Release 18 sync-wire: the pre-cutover capture gate (capture-gate.js). No
  // capture lease is taken on this Mac (except the main computer's seed
  // leases) until this Mac has seen the team cut over: its own cutover record
  // (deps.cutoverDone, default team-flags.teamCutoverInEffect) or a format-2
  // base edition it applied from the writer. The lease manager asks it
  // (team-capture-wiring passes captureGate as the manager's gate).
  const cutoverDoneNow = typeof deps.cutoverDone === 'function'
    ? deps.cutoverDone
    : () => require('./team-flags').teamCutoverInEffect(deps.env || process.env);
  const captureGate = require('./capture-gate').createCaptureGate({
    getDb: () => deps.getDb(),
    getContext: () => getContext({ probe: false }),
    cutoverDone: cutoverDoneNow,
    writerLabel: () => { const id = newestWriterDeviceId(); return (id && deviceLabels[id]) || null; },
  });
  // Sync-wire fix round 1: the main computer LOST its cutover record
  // (settings reset, a fresh profile, a writer handoff). It builds format-1
  // base editions again and every reader holding shared streaming history
  // refuses them (edition-receiver formatDowngrade). Evidence (any one): this
  // Mac is the server-confirmed writer, has no cutover record, and
  //   - holds a service partition a teammate published (only possible after
  //     the team cut over: the capture gate holds every lease before it); or
  //   - (fix round 2) once built a format-2 base edition or recorded the
  //     cutover here (cutover-seen.json, kept apart from settings): readers
  //     may hold format-2 bases even though no teammate has published yet.
  // A seed re-run records the cutover again (everything is already shared,
  // nothing is sent twice). Never throws.
  let serverSawCutover = false;
  function teamCutOverBefore() {
    try {
      if (serverSawCutover) return true;
      if (cutoverSeenBefore()) return true;
      if (!lastIdentity || !lastIdentity.deviceId) return false;
      const db = deps.getDb();
      const rows = db ? db.prepare("SELECT as_of_json FROM main.edition_reader_state WHERE partition GLOB 'artist:*:*'").all() : [];
      const self = String(lastIdentity.deviceId);
      return rows.some((r) => {
        let a = null;
        try { a = JSON.parse((r && r.as_of_json) || '{}'); } catch (_) { a = null; }
        return !!(a && typeof a.__sender === 'string' && a.__sender && a.__sender !== self);
      });
    } catch (_) { return false; }
  }
  function cutoverLost() {
    try {
      if (!lastIdentity || lastIdentity.role !== 'writer') return false;
      if (cutoverDoneNow() === true) { try { noteCutoverSeen(); } catch (_) { /* best effort */ } return false; }
      return teamCutOverBefore();
    } catch (_) { return false; }
  }
  // Sync-wire fix round 2 (finding: the main computer's Spotify sweep skipped
  // every day before the cutover). Before the team cuts over, the main
  // computer's own streaming and pitch writes run UNLEASED, exactly as with
  // "Streaming captures on this Mac" off: its format-1 base editions carry
  // those rows to every Mac, no service edition is published (so the half-
  // state the capture gate closes cannot form), and nothing else can hold a
  // lease at the same time (every teammate's gate is shut). True only while
  // this Mac is the server-confirmed writer, its gate is shut, and nothing
  // says the team cut over before (cutoverLost's evidence: then teammates
  // may hold leases, and the writer keeps the lock and its refusal words).
  // team-capture.teamLockApplies asks it (team-capture-wiring). Never throws.
  //
  // Fix round 3 (low): with no server answer yet (before the first probe, or a
  // cold boot while the team server is unreachable) the last server-confirmed
  // role (edition-last-role.json) counts: before the cutover the format-1 bases
  // carry the rows, and a skipped daily snapshot cannot be taken later.
  // Fix round 3 (low): "no record of a cutover here" counts only once the team
  // server was asked on this Mac (precutover-confirmed.json, refreshCutoverEvidence):
  // a fresh profile or a new main computer keeps the lock until then.
  function writerUnleased() {
    try {
      if (stopped || !started) return false;
      if (!writerStanding()) return false;
      if (captureGate.isOpen()) return false;
      if (teamCutOverBefore()) return false;
      return precutoverConfirmed();
    } catch (_) { return false; }
  }
  function rememberedRole() {
    if (typeof deps.rememberedRole === 'function') { try { return deps.rememberedRole(); } catch (_) { return null; } }
    if (!deps.userDataDir) return null;
    try { return require('../../shared/edition-confirmed-role').readConfirmedRole(deps.userDataDir); } catch (_) { return null; }
  }
  function writerStanding() {
    if (lastIdentity && lastIdentity.role === 'writer') return true;
    // No server answer yet: none asked, or signed in with an unknown standing.
    const noAnswer = !lastIdentity || (lastIdentity.signedIn === true && typeof lastIdentity.isWriter !== 'boolean');
    return noAnswer && rememberedRole() === 'writer';
  }
  // Fix round 3 (low): ask the team server whether the team cut over before
  // (a writer handoff, or a fresh profile on the main computer): a service head
  // a device other than this one committed, or a live non-seed lease a teammate
  // holds. Either is possible only after the cutover (every gate is shut before
  // it). Evidence -> cutover-seen.json (the writer keeps its lock, and
  // cutoverLost tells it to record the switch again). None -> precutover-confirmed.json.
  // An unanswered check changes nothing. Never throws.
  const EVIDENCE_EVERY_MS = Number.isFinite(deps.cutoverEvidenceMs) ? deps.cutoverEvidenceMs : 10 * 60 * 1000;
  let evidenceAt = 0;
  let evidenceRunning = null;
  function refreshCutoverEvidence({ force = false } = {}) {
    if (evidenceRunning) return evidenceRunning;
    if (!force && evidenceAt && nowMs() - evidenceAt < EVIDENCE_EVERY_MS) return Promise.resolve(null);
    evidenceRunning = (async () => {
      try {
        const ctx = lastIdentity;
        if (!ctx || ctx.signedIn !== true || !ctx.orgId) return null;
        if (ctx.role === 'reader') { setPrecutoverConfirmed(false); return null; }
        if (ctx.role !== 'writer' || !ctx.deviceId) return null;
        if (cutoverSeenBefore()) return true;
        let heads = null;
        try { heads = await deps.relay.rpc('edition_heads_since_v2', { p_org_id: ctx.orgId, p_since: null }); } catch (_) { return null; }
        if (!Array.isArray(heads)) return null;
        let leases = [];
        try { const l = await deps.relay.rpc('capture_leases_status', { p_org_id: ctx.orgId }); leases = Array.isArray(l) ? l : []; } catch (_) { return null; }
        const self = String(ctx.deviceId);
        const otherHead = heads.some((h) => h && h.kind === 'service' && h.writer_device_id && String(h.writer_device_id) !== self);
        const teammateLease = leases.some((l) => l && l.held === true && l.holder_is_me === false && l.kind !== 'seed');
        evidenceAt = nowMs();
        if (otherHead || teammateLease) {
          try { noteCutoverSeen(); } catch (_) { /* this session: below */ }
          serverSawCutover = true;
          setPrecutoverConfirmed(false);
          try { if (deps.log) deps.log.warn('[edition-sync] the team server shows the team switched to shared streaming history before: this Mac keeps the capture lock'); } catch (_) { /* ignore */ }
          return true;
        }
        setPrecutoverConfirmed(true);
        return false;
      } catch (_) { return null; }
    })().finally(() => { evidenceRunning = null; });
    return evidenceRunning;
  }
  const markCutover = typeof deps.markCutover === 'function'
    ? deps.markCutover
    : (opts) => require('./team-flags').markTeamCutoverDone(opts);
  // After a seed run: the cutover is recorded ONLY when the run succeeded with
  // zero failed partitions and nothing left untried (a re-run that finds
  // everything already shared counts; markTeamCutoverDone is idempotent).
  // -> { done, already?, at?, reason?, code? }
  //
  // Fix round 3 (medium): an unleased write that started before the cutover
  // and lands after it would be lost (no format-2 base carries it, no service
  // edition is published, the receiver puts the seed copy back over it). So
  // the cutover holds new unleased writes (they wait, then take the lease),
  // waits for the counted ones to finish, and plans again when any ran since
  // the run started; only then is the switch recorded.
  const CUTOVER_DRAIN_MS = Number.isFinite(deps.cutoverDrainMs) ? deps.cutoverDrainMs : 2 * 60 * 1000;
  function writeTracker() {
    const tc = deps.teamCapture;
    if (tc && typeof tc.holdUnleasedWrites === 'function') return tc;
    try { return require('../../capture/team-capture'); } catch (_) { return null; }
  }
  async function cutoverAfterSeed(r, serialBefore = null) {
    if (!r || r.ok !== true) return { done: false, reason: 'refused' };
    const failed = Array.isArray(r.failed) ? r.failed.length : 0;
    if (failed > 0 || r.stopped === true || r.unverified === true) return { done: false, reason: 'incomplete' };
    const tw = writeTracker();
    const release = tw && typeof tw.holdUnleasedWrites === 'function' ? tw.holdUnleasedWrites() : null;
    try {
      if (tw && typeof tw.whenUnleasedWritesDrain === 'function') {
        const drained = await tw.whenUnleasedWritesDrain(CUTOVER_DRAIN_MS);
        if (!drained) return { done: false, reason: 'write_active' };
      }
      if (tw && typeof tw.unleasedWriteSerial === 'function' && serialBefore !== null && tw.unleasedWriteSerial() !== serialBefore) {
        let p = null;
        try { p = await serviceSeed().plan(); } catch (_) { p = null; }
        if (!p || p.ok !== true) return { done: false, reason: 'unverified' };
        if ((Number(p.missing) || 0) + (Number(p.changed) || 0) > 0) return { done: false, reason: 'changed' };
      }
      return await recordCutover();
    } finally {
      if (release) release();
    }
  }
  async function recordCutover() {
    let m;
    try { m = await markCutover({}); } catch (e) { m = { ok: false, code: (e && e.code) || 'E_CUTOVER_SAVE' }; }
    if (!m || m.ok !== true) return { done: false, reason: 'not_saved', code: (m && m.code) || 'E_CUTOVER_SAVE' };
    try { noteCutoverSeen(); } catch (_) { /* best effort: the next format-2 build writes it */ }
    captureGate.recheck();
    // The next base build is format 2 (team-flags.baseEditionFormat): ask the
    // publisher for it now, so teammates' Macs receive it and can capture.
    if (m.already !== true) { try { notifyDataChanged(); } catch (_) { /* the next change publishes it */ } }
    try { if (deps.log) deps.log.info(`[edition-sync] team cutover ${m.already ? 'already recorded' : 'recorded'}`); } catch (_) { /* ignore */ }
    return { done: true, already: m.already === true, at: m.at || null };
  }
  // The API U7 (capture host) and U8 (UI) use; null with the flag off.
  const serviceEditions = serviceOn ? Object.freeze({
    /** §5.3b: build / commit / status of an owner tool's bundle (team/bundle-run). */
    bundle: bundlePublisher,
    /** CAPTURE.OPEN, after lease.acquire: { service, accountId, artistId?, lease: { leaseId, fence } }. */
    catchUp: (args) => serviceReceiver.catchUp(args),
    /** After a local streaming import commits: { service, accountId, lease: <capture lease manager> }. */
    publishServiceCapture: (args) => servicePublisher.publishServiceCapture(args),
    /** The server artist uuid for a local account (lease.acquire needs it), or null. */
    resolveArtistId: async (accountId) => resolveArtistId(accountId, await getContext()),
    /**
     * U7's capture-host seams (team-capture servicePublisher / catchUp):
     *   publishNow(partition, leaseCtx)  call ONLY inside lease.runCommit, with its commit
     *     context (or pass the manager itself); -> the publishServiceCapture result.
     *   catchUpPartition(partition, lease)  throws { code } when the catch-up is refused.
     */
    publishNow: (partition, lease) => {
      const sp = reg.parseServicePartition(partition);
      if (!sp) return Promise.resolve({ ok: false, code: 'E_EDITION_ARGS', error: `bad service partition ${partition}` });
      return servicePublisher.publishServiceCapture({
        service: sp.service, accountId: sp.accountId, lease, inCommit: !!lease && typeof lease.runCommit !== 'function',
      }).then((r) => (r && r.ok === false ? { ...r, error: r.message || r.code } : r));
    },
    /** Review F1: did the journalled commit of `partition` land after all? -> { landed, result? } */
    publishLanded: (partition) => {
      const sp = reg.parseServicePartition(partition);
      if (!sp) return Promise.resolve({ landed: false });
      return servicePublisher.checkLanded({ service: sp.service, accountId: sp.accountId });
    },
    // opts (review N1): { artistId } the partition's server artist (a lease
    // names no artist, so a multi-partition owner tool passes it per partition).
    catchUpPartition: async (partition, lease, opts = {}) => {
      const sp = reg.parseServicePartition(partition);
      const o = opts && typeof opts === 'object' ? opts : {};
      const r = await serviceReceiver.catchUp({
        service: sp && sp.service, accountId: sp && sp.accountId,
        artistId: o.artistId || (lease && lease.artistId) || null, lease,
        // Fix round 2: only the seed run's update of its own changed copy.
        ...(o.keepOwnNewer === true ? { keepOwnNewer: true } : {}),
      });
      if (!r.ok) { const e = new Error(r.message || r.code); e.code = r.code; if (r.stuck) e.stuck = true; throw e; }
      return r;
    },
    checkNow: () => serviceReceiver.checkNow(),
    /**
     * Owner-initiated, explicit: after moving to a freshly rebuilt (empty) team
     * server, clear this Mac's service bookkeeping so the next holder publishes
     * seq 1 from the local rows (service-receiver resetForEmptyServer). Every
     * Mac that held a seq runs it once (the human confirm is the gate; the
     * server must answer "empty"). Refused while a share is running. Never
     * called automatically.
     */
    resetForEmptyServer: async ({ confirm = false } = {}) => {
      const pubs = (servicePublisher.status() || {}).partitions || {};
      if (Object.values(pubs).some((p) => p && p.state === 'publishing')) {
        return { ok: false, code: 'E_SYNC_BUSY', message: 'a capture is being shared right now; try again when it finishes' };
      }
      return serviceReceiver.resetForEmptyServer({ confirm });
    },
    /** Feed capture-lease status() here; a newly ended run triggers a check. */
    noteLeaseStatus: (st) => serviceReceiver.noteLeaseStatus(st),
    /**
     * PLAN-TEAM-SYNC U9: publish this Mac's history as seq 1 of every service
     * partition the team server has no head for (owner's Mac, explicit, once).
     *   seedPlan()             the dry run (never publishes)
     *   seedRun({ onProgress }) publishes the missing ones under seed leases
     *   seedProgress()         { state, done, total, current, result }
     */
    // Fix round 2: the plan says whether the team already cut over, so the
    // panel asks before the run that would switch it (irreversible).
    seedPlan: async () => {
      const p = await serviceSeed().plan();
      if (!p || p.ok !== true) return p;
      let done = false;
      try { done = cutoverDoneNow() === true; } catch (_) { done = false; }
      return { ...p, cutoverDone: done };
    },
    // Release 18 sync-wire: a run that published (or found) every partition
    // with zero failures records the team cutover; the answer carries
    // `cutover` ({ done, already?, reason? }) for the words.
    // Fix round 3: refused while an unleased sweep, write or capture window
    // of this Mac is still running (it could land after the cutover).
    seedRun: async (opts) => {
      const tw = writeTracker();
      if (tw && typeof tw.unleasedWritesInFlight === 'function' && tw.unleasedWritesInFlight() > 0) {
        const { refusalWords } = require('./service-seed');
        return { ok: false, code: 'E_SEED_WRITE_ACTIVE', message: refusalWords('E_SEED_WRITE_ACTIVE'), cutover: { done: false, reason: 'refused' } };
      }
      const serialBefore = tw && typeof tw.unleasedWriteSerial === 'function' ? tw.unleasedWriteSerial() : null;
      const r = await serviceSeed().run(opts);
      return { ...(r || { ok: false, code: 'E_SEED_FAILED' }), cutover: await cutoverAfterSeed(r, serialBefore) };
    },
    seedProgress: () => serviceSeed().progress(),
    /**
     * Release 18 sync-wire: the lease manager's gate.
     *   captureGate({ service, kind }) -> null | { code: 'E_LEASE_PRE_CUTOVER', self, by }
     *   captureGateOpen()  true once this Mac has seen the team cut over
     *   onCaptureGateOpen(cb)  told once when it opens (a format-2 base applied)
     */
    captureGate: (args) => captureGate.check(args),
    captureGateOpen: () => captureGate.isOpen(),
    /** Fix round 2: true while the main computer's writes run unleased (pre-cutover). */
    writerUnleased: () => writerUnleased(),
    onCaptureGateOpen: (cb) => captureGate.onOpen(cb),
    status: () => ({ receiver: serviceReceiver.status(), publisher: servicePublisher.status(), cutoverLost: cutoverLost() }),
  }) : null;
  let seedInstance = null;
  function serviceSeed() {
    if (seedInstance) return seedInstance;
    const tc = deps.teamCapture || require('../../capture/team-capture');
    seedInstance = require('./service-seed').createServiceSeed({
      relay: deps.relay,
      // The server-confirmed writer answer (device_touch), never a local guess.
      getContext: async () => (stopped || !started ? { signedIn: false } : getContext()),
      getDb: deps.getDb,
      flagsOn: () => serviceOn && tc.teamCaptureFlags(deps.env || process.env).enabled === true,
      lease: () => { const cfg = tc.teamConfig(); return cfg ? cfg.lease : null; },
      catchUp: (partition, lease, opts) => serviceEditions.catchUpPartition(partition, lease, opts),
      publishNow: (partition, ctx) => serviceEditions.publishNow(partition, ctx),
      landed: (partition) => serviceEditions.publishLanded(partition),
      resolveArtistId: async (accountId) => resolveArtistId(accountId, await getContext()),
      ...(Number.isFinite(deps.seedPublishRetryMs) ? { publishRetryMs: deps.seedPublishRetryMs } : {}),
      log: deps.log,
    });
    return seedInstance;
  }

  let started = false;
  let active = 'off'; // which component set is running
  let tickTimer = null;
  let reconciling = Promise.resolve('off');
  const clockSetI = (deps.clock && deps.clock.setInterval) || globalThis.setInterval;
  const clockClearI = (deps.clock && deps.clock.clearInterval) || globalThis.clearInterval;
  const tickMs = Number.isFinite(deps.pollMs) ? deps.pollMs : 30 * 60 * 1000;

  // Swap the running components to match the server's current answer (D1c).
  async function _reconcileRoles(opts) {
    const r = started ? (await getContext(opts)).role : 'off';
    if (!started || r === active) return active;
    if (active === 'reader') receiver.stop();
    if (active === 'writer') publisher.stop();
    active = r;
    if (r === 'writer') {
      // The local-edits marker stays until a publish cycle succeeds in full
      // (afterPublish): a spell that ends before its first publish must not
      // erase the only record of the local edits (critic C1, rev 2).
      clearHold(false);
      // FU-ROLE: recorded before anything can be captured as writer.
      openWriterSpell();
      publisher.resume(); publisher.notifyChange();
    }
    else if (r === 'reader') {
      const ctx = lastIdentity || {};
      if (prepareReader(ctx.orgId) !== 'held') receiver.start();
      void refreshLabels(false);
    }
    try { if (deps.log) deps.log.info(`[edition-sync] role now ${r}`); } catch (_) { /* ignore */ }
    return active;
  }
  function reconcileRoles(opts) {
    reconciling = reconciling.then(() => _reconcileRoles(opts), () => _reconcileRoles(opts));
    return reconciling;
  }

  // Writer/device display names for the reader surfaces. Best-effort and cached:
  // a failed roster read leaves the previous labels (or none) in place.
  const LABEL_TTL_MS = 10 * 60 * 1000;
  let deviceLabels = {};
  let labelsAt = 0;
  let labelsInFlight = null;
  const nowMs = () => (deps.clock && typeof deps.clock.now === 'function' ? deps.clock.now() : Date.now());

  function refreshLabels(force) {
    if (typeof deps.listDevices !== 'function') return Promise.resolve(false);
    if (labelsInFlight) return labelsInFlight;
    if (!force && labelsAt && nowMs() - labelsAt < LABEL_TTL_MS) return Promise.resolve(false);
    labelsInFlight = (async () => {
      try {
        const rows = await deps.listDevices();
        const next = {};
        for (const d of Array.isArray(rows) ? rows : []) {
          const id = d && (d.deviceRowId || d.id);
          const label = d && (d.deviceLabel || d.device_label);
          if (typeof id === 'string' && typeof label === 'string' && label.trim()) next[id] = label.trim();
        }
        deviceLabels = next;
        labelsAt = nowMs();
        return true;
      } catch (_) {
        return false;
      } finally {
        labelsInFlight = null;
      }
    })();
    return labelsInFlight;
  }

  function newestWriterDeviceId() {
    let best = null;
    let bestAt = '';
    const parts = receiver.status().partitions || {};
    for (const pk of Object.keys(parts)) {
      const p = parts[pk];
      if (!p || !p.writerDeviceId) continue;
      const at = String(p.appliedAt || '');
      if (best === null || at > bestAt) { best = p.writerDeviceId; bestAt = at; }
    }
    return best;
  }

  async function role() { return (await getContext()).role; }

  /** Ask the server again now and swap components (after a writer change). */
  async function refreshRole() {
    await probe();
    return reconcileRoles({ probe: false });
  }

  /**
   * The user chose the team's data over the local rows (backup kept): a
   * demotion hold (unpublished captures) or a re-join hold (owner tools run
   * while sharing was off). The same choice covers local edits recorded by the
   * Tools guard, so one answer is asked for, never two.
   */
  // { partition: local hold hash } for every artist partition this Mac published
  // (critic C1: hold hashes, so dismissing a callout later keeps the choice).
  // FU-ROLE (w-sync, medium): `only` (a Set) limits it to the partitions the
  // user was shown and the ones the choice emptied; a hold that could not tell
  // which artists (unknown) covers every published and received artist. Any
  // other artist with unpublished rows is checked again when its edition comes,
  // and held on its own, so a release never lets go of rows never shown.
  function publishedArtistHashes(only = null) {
    const parts = only ? [...only] : [...new Set([...stateOf('edition_writer_state').keys(), ...stateOf('edition_reader_state').keys()])];
    return hashesOf(parts);
  }

  // FU-ROLE rev 1 (critic C1, L1): a release lets go of rows only when a kept
  // copy holds them. The hold's backups were taken when it was put on hold;
  // rows captured into its artists since then (a sweep while held, a capture
  // while signed out) are in none of them. So the hold hash of every artist the
  // release can let go of is compared with the hash recorded when the newest
  // backup of it was taken; any difference, a hash that cannot be read, an
  // 'unknown' hold, or no backup file left -> a fresh copy first, listed with
  // the hold's backups (never pruned). No fresh copy -> E_BACKUP, nothing released.
  const holdPrefix = (kind) => ({ rejoin: 'before-rejoin', org_switch: 'before-org-switch' }[kind] || 'before-reader');
  // Every artist partition published or received here (what an 'unknown' hold covers).
  const everyArtist = () => [...new Set([...stateOf('edition_writer_state').keys(), ...stateOf('edition_reader_state').keys()])]
    .filter((p) => build.partitionAccountId(p)).sort();
  function freshReleaseBackup(hold) {
    const scope = hold.unknown ? null : releaseScope(hold.kind, hold.partitions, hold);
    const files = backupsOf(hold).filter((b) => { try { return fs.existsSync(b); } catch (_) { return false; } });
    const recorded = hold.backupHashes && typeof hold.backupHashes === 'object' ? hold.backupHashes : {};
    let stale = !files.length || !scope;
    if (!stale) {
      const now = hashesOf(scope);
      stale = scope.some((p) => !now[p] || recorded[p] !== now[p]);
    }
    if (!stale) return hold;
    const prefix = holdPrefix(hold.kind);
    // FU-ROLE rev 2 (critic L1): taken just before the copy, for an unknown hold
    // too, so the release records what the kept copy holds (see releaseDemotionHold).
    const hashes = hashesOf(scope || everyArtist());
    const bk = backupBeforeReader(scope || hold.partitions || [], prefix);
    if (!bk.backupPath) { const e = new Error(`no backup could be made before letting go of the local rows (${bk.backupError})`); e.code = 'E_BACKUP'; throw e; }
    const next = {
      ...hold, backupPath: hold.backupPath || bk.backupPath, backupError: null,
      backups: [...new Set([...backupsOf(hold), bk.backupPath])], backupHashes: { ...recorded, ...hashes },
    };
    // Recorded before anything is let go, so the copy is protected from the prune.
    try { if ((readJsonFile(demotionPath) || {}).hold) writeDemotion({ hold: next }); } catch (_) { /* clearHold is handed it */ }
    if (heldInMemory) heldInMemory = next;
    return next;
  }

  // FU-ROLE rev 2 (critic M1): a release of a re-join or org-switch hold (or of
  // a demotion hold while a local-edits marker waits) clears every received
  // artist, not only the ones the hold names. An artist outside the hold whose
  // local rows now differ from the last edition published or received here (a
  // capture while the hold waited, an owner tool run since) was never shown to
  // the user, so before anything goes it joins the hold (with its own kept
  // backup) and the release is refused (E_HOLD_CHANGED): the user is shown it
  // and chooses again. Cannot tell -> every such artist joins (fail closed).
  // -> the partitions added ([] = none).
  function unshownChanges(hold) {
    if (hold.unknown) return []; // the user was told it could not be said which artists
    let wipes;
    if (hold.kind === 'org_switch') {
      const target = (lastIdentity && lastIdentity.orgId) || hold.toOrg || null;
      wipes = !!(target && boundOrg() !== target);
    } else wipes = !!localEditsMarker();
    if (!wipes) return [];
    const named = new Set([...(hold.partitions || []), ...(hold.kept || []), ...(hold.moved || [])]);
    const extra = releaseScope(hold.kind, hold.partitions, hold).filter((p) => !named.has(p));
    if (!extra.length) return [];
    const changed = unpublishedPartitions(new Set(extra));
    const add = changed === null ? extra : changed.filter((p) => extra.includes(p));
    if (add.length) putOnHold(hold.kind || 'demotion', add, {}, holdPrefix(hold.kind));
    return add;
  }

  function releaseDemotionHold() {
    let hold = currentHold();
    if (!hold) return { ok: true, released: false, error: null, backupPath: null };
    if (receiver.isBusy()) return { ok: false, released: false, error: 'E_EDITION_BUSY', reason: 'E_EDITION_BUSY', backupPath: hold.backupPath || null };
    let added = [];
    try { added = unshownChanges(hold); } catch (e) { added = null; logWarn(`[edition-sync] the hold was kept: ${e && e.message}`); }
    if (added === null || added.length) {
      if (added) logWarn(`[edition-sync] the hold was kept: ${added.join(', ')} changed since it was shown; they are on the hold now`);
      const now = currentHold() || hold;
      // Could not check (fail closed): nothing was added, so the UI must not say so.
      const code = added ? 'E_HOLD_CHANGED' : 'E_HOLD_CHECK';
      return { ok: false, released: false, error: code, reason: code, added: added || [], backupPath: now.backupPath || null };
    }
    try { hold = freshReleaseBackup(hold); } catch (e) {
      logWarn(`[edition-sync] the hold was kept: ${e && e.message}`);
      return { ok: false, released: false, error: 'E_BACKUP', reason: 'E_BACKUP', backupPath: hold.backupPath || null };
    }
    const receivedBefore = new Set(stateOf('edition_reader_state').keys());
    let reset = false;
    try {
      if (hold.kind === 'org_switch') {
        // The user chose to join the other org: the previous org's received
        // data goes (backup kept), then the new org's editions are received.
        const target = (lastIdentity && lastIdentity.orgId) || hold.toOrg || null;
        if (target && boundOrg() !== target) {
          ensureBackup(hold, hold.partitions || [], 'before-org-switch');
          switchOrg(target);
          reset = true;
        }
      } else reset = resetAfterLocalEdits(hold);
    } catch (e) {
      logWarn(`[edition-sync] the local edits were kept: ${e && e.message}`);
      const code = (e && e.code) || 'E_REJOIN_RESET';
      return { ok: false, released: false, error: code, reason: code, backupPath: hold.backupPath || null };
    }
    // The user chose the team's data for the artists shown (all of them for an
    // unknown hold) and the ones the choice emptied. FU-ROLE rev 2 (critic L1):
    // a shown artist that was not emptied is recorded with the hash its kept
    // copy holds (freshReleaseBackup), not read again, so a row written between
    // the copy and now differs, and the next apply checks that artist again.
    // An emptied artist is recorded as it is now (empty).
    const after = new Set(stateOf('edition_reader_state').keys());
    const wiped = [...receivedBefore].filter((p) => !after.has(p));
    const shown = hold.unknown ? null : new Set([...(hold.partitions || []), ...wiped]);
    const now = publishedArtistHashes(shown);
    const kept = hold.backupHashes && typeof hold.backupHashes === 'object' ? hold.backupHashes : {};
    const chosen = {};
    for (const p of shown ? [...shown] : [...new Set([...Object.keys(now), ...Object.keys(kept)])]) {
      if (!build.partitionAccountId(p)) continue;
      if (wiped.includes(p)) { if (now[p]) chosen[p] = now[p]; } else if (kept[p]) chosen[p] = kept[p];
    }
    clearHold(true, chosen, hold);
    if (reset) { receiver.stop(); receiver = makeReceiver(); }
    if (started && active === 'reader' && lastIdentity && prepareReader(lastIdentity.orgId) !== 'held') receiver.start();
    return { ok: true, released: true, error: null, backupPath: hold.backupPath || null };
  }

  /**
   * edition-read-r1-3: the reader chose "Replace this Mac's data with the
   * team's" for one partition (after E_EDITION_COLLISION). `partition` is the
   * server key from status().receiver.partitions or a local partition. The
   * partition's current head is downloaded again and applied with the local
   * rows that clash removed (edition-apply clearCollisions). Inside that apply,
   * before COMMIT, a full copy of the database as it was is taken (resetBackup;
   * none -> the apply rolls back and nothing changes). A copy that holds rows
   * the reset cleared is kept for good (critic C2).
   * Refuses while a receive runs, while a hold waits, or when not a reader.
   * -> { ok, error, backupPath, partition, status }
   */
  async function resetPartitionFromTeam(partition) {
    const no = (error, backupPath = null) => ({ ok: false, error, backupPath });
    if (typeof partition !== 'string' || !/^(org|artist:.+)$/.test(partition)) return no('E_BAD_PARTITION');
    if (!started || active !== 'reader') return no('E_NOT_READER');
    if (currentHold()) return no('E_EDITION_HELD');
    if (receiver.isBusy() || resetRun) return no('E_EDITION_BUSY');
    const run = { backupPath: null, localPartition: null, uniqueRows: false, recorded: false };
    resetRun = run;
    let r;
    try { r = await receiver.resetPartition(partition); } finally { resetRun = null; }
    const ok = !!(r && r.ok);
    // A rolled-back apply leaves its copy behind: it is an ordinary backup then
    // (the pre-commit record is dropped again; failing that, it stays kept).
    if (!ok && run.recorded) forgetResetBackup(run.backupPath);
    if (ok && run.backupPath) {
      const cleared = r.clearedCollisions && Object.values(r.clearedCollisions).some((n) => Number(n) > 0);
      if (cleared && !run.recorded) {
        try {
          rememberResetBackup({ backupPath: run.backupPath, partition: run.localPartition, at: new Date(nowMs()).toISOString(), cleared: r.clearedCollisions });
        } catch (e) { logWarn(`[edition-sync] could not record the reset backup ${run.backupPath}: ${e && e.message}`); }
      }
      try { if (deps.log) deps.log.info(`[edition-sync] ${partition}: this Mac's clashing rows were replaced by the team's. Backup: ${run.backupPath}`); } catch (_) { /* ignore */ }
    }
    return { ok, error: ok ? null : ((r && r.error) || 'E_EDITION_APPLY'), backupPath: run.backupPath, partition: (r && r.partition) || partition, status: (r && r.status) || null };
  }

  async function start() {
    if (started) return;
    started = true;
    stopped = false;
    // D1 (1.8.5): before anything can capture, a pre-1.8.3 (v1) baseline that
    // still equals this Mac's rows is re-stored as their current hold hash;
    // 1.9: so is a 1.8.3 (v2) baseline that still equals them by the v2 rule;
    // one that does not is retired (it matches nothing from then on).
    try { upgradeV1Baselines(null); } catch (_) { /* the v1 compare still runs */ }
    await probe(); // the launch beat: the role is known (or 'off') before anything runs
    heartbeat.start({ immediate: false });
    await reconcileRoles({ probe: false });
    // Fix round 3 (low): asked before this Mac's first unleased write.
    if (serviceOn) { try { await refreshCutoverEvidence({ force: true }); } catch (_) { /* unanswered: unchanged */ } }
    if (serviceReceiver) serviceReceiver.start(); // U6: every role, never swapped
    // Every poll interval: re-derive the role (retrying the beat only while unknown).
    tickTimer = clockSetI(() => { void reconcileRoles({ probe: true }).catch(() => {}); }, tickMs);
    if (tickTimer && typeof tickTimer.unref === 'function') tickTimer.unref();
  }

  // Returns a promise that settles once an in-flight receive has wound down
  // (edition-read-r2-3): the stopped flag makes it apply and save nothing more.
  function stop() {
    retryRetire(); // fix round 2: a last try before the app quits
    started = false;
    stopped = true;
    active = 'off';
    if (tickTimer) { clockClearI(tickTimer); tickTimer = null; }
    publisher.stop();
    receiver.stop();
    if (serviceReceiver) serviceReceiver.stop();
    heartbeat.stop();
    // checkNow() joins a cycle in flight; with nothing in flight the new cycle
    // sees a signed-out context and returns at once without touching state.
    return receiver.checkNow().then(() => undefined, () => undefined);
  }

  async function publishNow() {
    const paused = pauseFor('publish');
    if (paused) return { status: 'skipped', reason: 'paused', code: paused.code || 'E_SYNC_PAUSED', paused };
    const r = await publisher.publishNow();
    await afterPublish(r);
    return r;
  }

  async function checkNow() {
    const r = await role();
    if (r !== 'reader') {
      const reason = r === 'writer' ? 'is_writer' : (lastIdentity && lastIdentity.signedIn ? 'role_unknown' : 'signed_out');
      return { status: 'skipped', reason };
    }
    const p = prepareReader(lastIdentity.orgId);
    retryRetire(); // fix round 2: also while held (the receiver's own check does not run then)
    if (p === 'held') {
      const h = currentHold();
      const reason = { rejoin: 'local_edits_over_team_data', org_switch: 'org_switch_over_local_data' }[h && h.kind] || 'unpublished_local_changes';
      return { status: 'skipped', reason };
    }
    if (p === 'blocked') return { status: 'skipped', reason: 'org_switch_failed' };
    if (p === 'rebound' && started && active === 'reader') receiver.start();
    return receiver.checkNow();
  }

  function notifyDataChanged() {
    if (!lastIdentity || lastIdentity.role !== 'writer') return; // only a server-confirmed writer publishes
    if (pauseFor('publish')) return; // release 18 safety net: publishing paused
    publisher.notifyChange();
  }

  function status() {
    return {
      role: lastIdentity && lastIdentity.role ? lastIdentity.role : 'off',
      publisher: publisher.status(),
      receiver: receiver.status(),
      heartbeat: heartbeat.status(),
      writerLabel: (() => { const id = newestWriterDeviceId(); return (id && deviceLabels[id]) || null; })(),
      ...(serviceEditions ? { serviceEditions: serviceEditions.status() } : {}),
      deviceLabels: { ...deviceLabels },
      // Release 18 safety net: the shrink check's records and the heads set
      // aside after a failed post-apply verify.
      shrinkBlocks: shrink.blocks(),
      shrinkWarnings: shrink.warnings(),
      verifyFailures: verifyFailures(),
      demotionHold: (() => {
        const h = currentHold();
        if (!h) return null;
        const kind = h.kind === 'rejoin' || h.kind === 'org_switch' ? h.kind : 'demotion';
        return {
          kind, partitions: h.partitions || [], kept: h.kept || [], moved: h.moved || [], unknown: !!h.unknown, at: h.at || null,
          backupPath: h.backupPath || null, backups: backupsOf(h), backupError: h.backupError || null, diff: h.diff || null,
          ...(kind === 'org_switch' ? { fromOrg: h.fromOrg || null, toOrg: h.toOrg || null } : {}),
        };
      })(),
    };
  }

  const api = { start, stop, status, publishNow, checkNow, notifyDataChanged, role, refreshRole, releaseDemotionHold, resetPartitionFromTeam, acceptShrink, keepCurrent, clearSkip };
  if (serviceEditions) api.serviceEditions = serviceEditions;
  return api;
}

// Test seams (Plan A fix wave C3): the data location key, and a copy of the
// locations this process has marked as judged.
const _judgedLocationsForTests = () => new Set(V2_JUDGED_LOCATIONS);

module.exports = { createEditionSyncService, observationDrainEnabled, roleOf, resetAfterRestore, markLocalEditsOverReceived, createShrinkGuard, _dataLocationKey: dataLocationKey, _judgedLocationsForTests };
