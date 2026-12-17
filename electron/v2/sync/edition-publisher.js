'use strict';

// PLAN-SYNC-1.7 U6: the edition PUBLISHER (writer Mac only).
//
// notifyChange() after a sweep / import / edit arms a debounce: publish after
// `quietMs` (2 min) without another change, and never sooner than `minIntervalMs`
// (30 min) after the previous publish. publishNow() runs one cycle immediately.
// Cycles are serialised (one in flight, one trailing).
//
// One cycle:
//   0. gate: signed in AND this install is the org's designated evidence writer
//      (getContext().isWriter; otherwise no relay call at all), confirmed by the
//      server's own answer (device_touch evidence_writer) before anything is
//      built or uploaded.
//   1. resume: every entry left in <workDir>/pending (a previous cycle died after
//      building) is finished first, with its ORIGINAL bytes and seq;
//   2. build each partition (edition-build.buildEdition; unchanged -> null).
//      An edition over 45 MB is refused for that partition only;
//   3. per built partition: journal it to pending/, ensure the server artist
//      (edition_artist_ensure, local_ref = local account id), upload the gzipped
//      file to editions/<org>/<org|artist uuid>/<seq>.sae (upsert OFF: a committed
//      object is never overwritten; a seq at or below the server head, e.g. after
//      a Restore rolled edition_writer_state back, is dropped and rebuilt above
//      the head, D2), sign the exact bytes
//      with this device's ed25519 key, edition_commit (a replay of the same seq +
//      sha is the server's idempotent no-op), then recordBuiltEdition and drop
//      the journal entry;
//      Covers for that artist are uploaded BEFORE its edition_commit (only
//      missing ones), so a reader that sees the new head finds them; stale
//      post thumbnails are removed only after the commit;
//   2b. an UNCHANGED partition whose server head is not this build (a Restore
//      rolled the local state back; another device signed the head, so
//      readers refuse it as E_EDITION_WRITER_INACTIVE) is rebuilt
//      with force above the head and re-signed by this device. A head another
//      device signed ABOVE this build with other bytes is newer data this Mac
//      never received: it is left alone and refused as E_EDITION_HEAD_NEWER;
//   4. edition_prune -> Storage delete of the returned paths;
//   5. covers that failed in an earlier cycle are tried again.
//
// A cycle that leaves work undone (a failed partition, a pending journal entry,
// owed covers, or a thrown error) re-arms itself with capped exponential
// backoff (retryBaseMs doubling up to retryMaxMs), so a relay blip right after
// a sweep does not leave readers a day behind. Build-time refusals (an edition
// over 45 MB) wait for the next data change instead.
//
// The journal is what makes an interrupted upload resumable: a rebuilt edition
// would carry a new built_at, hence new bytes and a new sha, and could collide
// with a commit that did land (E_EDITION_SEQ_CONFLICT). Resuming the journalled
// bytes turns that case into the server's replayed:true no-op instead.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const build = require('./edition-build');
const { signEdition, privateKeyOf, publicKeyOf } = require('./edition-signature');
const covers = require('./edition-covers');
const shrinkPolicy = require('./shrink-policy');

const QUIET_MS = 2 * 60 * 1000;
const MIN_INTERVAL_MS = 30 * 60 * 1000;
const RETRY_FLOOR_MS = 60 * 1000;
const BUCKET = 'editions';
const PRUNE_BUCKETS = new Set([BUCKET, 'covers']);

function pubError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function safeName(partition) { return String(partition).replace(/[^A-Za-z0-9_-]/g, '_'); }

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

// ---- release 18 safety net U4: the writer's shrink guard --------------------
// Before a partition is journalled for upload, its row counts (manifest.tables)
// are compared with the counts of the last copy THIS Mac published, kept in
// <userData>/editions/published-fingerprints.json
//   { <partition>: { seq, content_hash, tables: { <table>: rows }, at } }
// (written after each successful commit; outside the database, so a Restore
// that rolls the database back never rolls the record back with it).
// shrink-policy.evaluateShrink decides. Mode 'warn' (the default, owner
// ruling): the partition is published anyway, a journal entry records the
// shrink and status().shrinkWarnings shows it. Mode 'enforce' (the policy is
// injectable; later from org flags): the partition is refused with
// SHRINK_CODE unless a one-shot "publish anyway" intent was set for it
// (setPublishAnyway), which publishes it with fingerprint.shrink_ack
// { reason: 'publish_anyway', at, tables } in the signed manifest.
// The same guard runs in service-publisher.js; bundle-publish.js checks row
// conservation across the whole bundle instead (rows move between artists).
// Writer side: this Mac is about to share less (sync-words). The reader's refusal
// (the team's update would remove data here) is E_EDITION_SHRINK.
const SHRINK_CODE = 'E_EDITION_SHRINK_LOCAL';
const FINGERPRINTS_FILE = 'published-fingerprints.json';
const SHRINK_KIND = 'shrink';
// partition (or 'bundle:<change id>') -> ISO time the person chose "publish anyway".
const publishAnywayIntents = new Map();

/** One-shot: the next publish of `partition` goes out even if the shrink check would refuse it. */
function setPublishAnyway(partition) {
  if (typeof partition !== 'string' || !partition || partition.length > 160) return false;
  publishAnywayIntents.set(partition, new Date().toISOString());
  return true;
}
function takePublishAnyway(partition) {
  if (!publishAnywayIntents.has(partition)) return null;
  const at = publishAnywayIntents.get(partition);
  publishAnywayIntents.delete(partition);
  return at;
}
function hasPublishAnyway(partition) { return publishAnywayIntents.has(partition); }

/** { table: rows } from a manifest's tables ({ table: { rows, ... } }). */
function tableRows(tables) {
  const out = {};
  for (const [t, v] of Object.entries(tables && typeof tables === 'object' ? tables : {})) {
    const n = Number(v && typeof v === 'object' ? v.rows : v);
    out[t] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return out;
}

/** shrink_ack.tables: the tables that lost rows, { table: { before, after } }. */
function ackTables(verdict) {
  const out = {};
  for (const t of (verdict && verdict.tables) || []) if (t.lost > 0) out[t.table] = { before: t.before, after: t.after };
  return out;
}

/**
 * opts: { editionsDir | fingerprintsPath, policy (object | () => object), journal ({ record }), now }
 * -> { check(partition, afterRows, kind) -> verdict | null (no earlier copy recorded),
 *      checkSum(partitions, afterByPartition) -> conservation verdict | null,
 *      remember(partition, { seq, content_hash, tables }), note(...), warning(...), policy(), file }
 */
function createShrinkGuard(opts = {}) {
  const file = opts.fingerprintsPath || (opts.editionsDir ? path.join(opts.editionsDir, FINGERPRINTS_FILE) : null);
  if (!file) return null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const iso = () => new Date(now()).toISOString();
  let journal = opts.journal || null;
  function journalOf() {
    if (journal) return journal;
    try { journal = require('./sync-journal').createSyncJournal({ dir: path.dirname(file) }); } catch (_) { journal = { record() { return { ok: false }; } }; }
    return journal;
  }
  function policy() {
    let p = null;
    try { p = typeof opts.policy === 'function' ? opts.policy() : opts.policy; } catch (_) { p = null; }
    return shrinkPolicy.resolvePolicy(p && typeof p === 'object' ? p : null);
  }
  function read() {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (_) { return {}; }
  }
  function before(partition) {
    const e = read()[partition];
    return e && e.tables && typeof e.tables === 'object' ? e : null;
  }
  function check(partition, afterRows, kind = 'artist') {
    const prev = before(partition);
    if (!prev) return null;
    return shrinkPolicy.evaluateShrink({ before: prev.tables, after: afterRows, kind, policy: policy() });
  }
  // Conservation (bundles): every table's rows summed over the partitions. A
  // partition with no recorded copy adds its rows to `after` only.
  function checkSum(partitions, afterByPartition) {
    const b = {};
    const a = {};
    let any = false;
    for (const p of partitions) {
      const prev = before(p);
      if (prev) any = true;
      for (const [t, n] of Object.entries(prev ? prev.tables : {})) b[t] = (b[t] || 0) + (Number(n) || 0);
      for (const [t, n] of Object.entries(afterByPartition[p] || {})) a[t] = (a[t] || 0) + (Number(n) || 0);
    }
    if (!any) return null;
    return { ...shrinkPolicy.evaluateShrink({ before: b, after: a, kind: 'artist', policy: policy() }), before: b, after: a };
  }
  function remember(partition, { seq, content_hash: contentHash, tables }) {
    try {
      const doc = read();
      doc[partition] = { seq: Number(seq) || 0, content_hash: contentHash || null, tables: tableRows(tables), at: iso() };
      writeJsonAtomic(file, doc);
      return true;
    } catch (_) { return false; } // best effort: a missing record only skips the next check
  }
  function note(partition, seq, verdict, extra = {}) {
    try {
      journalOf().record({
        kind: SHRINK_KIND, code: SHRINK_CODE, partition: String(partition).startsWith('bundle:') ? null : partition,
        seq: Number.isInteger(seq) ? seq : null,
        detail: {
          lost: verdict.lost, pct: verdict.pct, mode: verdict.mode, blocked: !!extra.blocked, acked: !!extra.acked,
          trips: (verdict.trips || []).join(','), ...(extra.bundle ? { bundle: String(extra.bundle) } : {}),
        },
        message: `${partition}: ${verdict.lost} rows fewer than the last share (${verdict.pct}%)`,
      });
    } catch (_) { /* never breaks a publish */ }
  }
  // One status line for a shrink verdict.
  function warning(partition, seq, verdict, extra = {}) {
    return {
      code: SHRINK_CODE, partition, seq: Number.isInteger(seq) ? seq : null, mode: verdict.mode,
      blocked: !!extra.blocked, acked: !!extra.acked, lost: verdict.lost, pct: verdict.pct, trips: [...(verdict.trips || [])],
      tables: (verdict.tables || []).filter((t) => t.lost > 0).map((t) => ({ table: t.table, before: t.before, after: t.after })),
      at: iso(),
    };
  }
  return { check, checkSum, remember, note, warning, policy, file };
}

// The guard of a publisher whose workDir is <userData>/editions/<sub> (all three).
function guardFor(deps, now) {
  if (deps.shrinkGuard === null) return null;
  if (deps.shrinkGuard) return deps.shrinkGuard;
  const editionsDir = deps.workDir ? path.dirname(deps.workDir) : null;
  return createShrinkGuard({ editionsDir, fingerprintsPath: deps.fingerprintsPath, policy: deps.shrinkPolicy, journal: deps.syncJournal, now });
}

/**
 * deps:
 *   relay            edition-relay interface (rpc + storage)
 *   getContext       async () => { signedIn, orgId, installId, isWriter }
 *   getSigningKey    async () => signPrivPkcs8 (base64 PKCS#8) of THIS device
 *   sourceDbPath     the writer database file (read-only for the builder)
 *   recordBuilt      (result) => void: recordBuiltEdition on the app's writable handle
 *   publishGate      optional team/publish-gate (default: the process gate; null: none)
 *   isHeld           optional (partition) => true while an owner reorganisation on this
 *                    Mac holds it (§5.3b): skipped, it travels in the bundle
 *   workDir          scratch + journal directory (userData/editions-out)
 *   getAccounts / getSettings   sidecar sources (accounts.json / settings)
 *   getWriterDb      optional () => db, for cover references (default: none -> covers skipped)
 *   userDataDir      optional, for covers
 *   clock            { now, setTimeout, clearTimeout } (fake-timer seam)
 *   onPublished      optional (result) => void, called after a background (debounced) publish settles
 *   retryBaseMs / retryMaxMs  backoff after a cycle that left work undone
 *                    (default: max(quietMs, 1 min) doubling up to max(minIntervalMs, base))
 *   quietMs / minIntervalMs / maxBytes / log / buildEdition + listPartitions + readWriterState (test seams)
 *   shrinkPolicy     optional policy object or () => policy (shrink-policy; default mode 'warn')
 *   fingerprintsPath optional (default <workDir>/../published-fingerprints.json)
 *   syncJournal      optional { record } (default: sync-journal beside the fingerprints file)
 *   shrinkGuard      optional guard (createShrinkGuard), or null for none (test seam)
 */
function createEditionPublisher(deps = {}) {
  const relay = deps.relay;
  const clock = deps.clock || {};
  const now = typeof clock.now === 'function' ? clock.now : () => Date.now();
  const setT = clock.setTimeout || globalThis.setTimeout;
  const clearT = clock.clearTimeout || globalThis.clearTimeout;
  const quietMs = Number.isFinite(deps.quietMs) ? deps.quietMs : QUIET_MS;
  const minIntervalMs = Number.isFinite(deps.minIntervalMs) ? deps.minIntervalMs : MIN_INTERVAL_MS;
  const retryBaseMs = Number.isFinite(deps.retryBaseMs) && deps.retryBaseMs > 0 ? deps.retryBaseMs : Math.max(quietMs, RETRY_FLOOR_MS);
  const retryMaxMs = Number.isFinite(deps.retryMaxMs) && deps.retryMaxMs > 0 ? Math.max(deps.retryMaxMs, retryBaseMs) : Math.max(minIntervalMs, retryBaseMs);
  const buildOne = typeof deps.buildEdition === 'function' ? deps.buildEdition : build.buildEdition;
  const log = deps.log || { info() {}, warn() {}, error() {} };
  const pendingDir = path.join(deps.workDir, 'pending');
  const outDir = path.join(deps.workDir, 'build');
  const guard = guardFor(deps, now);

  let timer = null;
  let lastChangeAt = null;
  let lastPublishAt = null;
  let inFlight = null;
  let trailing = false;
  let stopped = false;
  let retryTimer = null;
  let retryAttempt = 0;
  // partition -> scopeId whose covers did not make it up; retried each cycle.
  const coversOwed = new Map();
  // `${orgId}|${partition}` -> server scope id (edition_artist_ensure is stable).
  const scopeCache = new Map();
  const status = {
    state: 'idle', // idle | scheduled | publishing | skipped | error
    lastPublishAt: null,
    lastResult: null,
    lastError: null,
    nextRetryAt: null,
    partitions: {}, // partition -> { seq, sha256, sizeBytes, committedAt, objectPath, error }
    shrinkWarnings: {}, // partition -> the last shrink check that tripped (U4), until a clean publish
  };

  // ---- debounce -------------------------------------------------------------
  function schedule() {
    if (stopped) return;
    if (timer) { clearT(timer); timer = null; }
    clearRetry(); // the debounced cycle does the retry's work
    const t = now();
    const quietAt = (lastChangeAt || t) + quietMs;
    const spacedAt = lastPublishAt == null ? 0 : lastPublishAt + minIntervalMs;
    const delay = Math.max(0, Math.max(quietAt, spacedAt) - t);
    status.state = 'scheduled';
    timer = setT(() => {
      timer = null;
      // Background (debounced) publish: tell the host when it settles so the
      // window's freshness strip re-reads. A throwing callback never breaks it.
      publishNow().then((r) => {
        if (typeof deps.onPublished === 'function') { try { deps.onPublished(r); } catch (_) { /* ignore */ } }
      }).catch(() => {});
    }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function notifyChange() {
    lastChangeAt = now();
    schedule();
  }

  // Retry after a cycle that left work undone. A debounce timer already armed
  // (a data change) wins; the next cycle re-arms or resets the backoff.
  function clearRetry() {
    if (retryTimer) { clearT(retryTimer); retryTimer = null; }
    status.nextRetryAt = null;
  }
  function armRetry() {
    clearRetry();
    if (stopped || timer) return;
    const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.min(retryAttempt, 20)));
    retryAttempt += 1;
    status.nextRetryAt = new Date(now() + delay).toISOString();
    retryTimer = setT(() => {
      retryTimer = null;
      status.nextRetryAt = null;
      if (stopped) return;
      publishNow().then((r) => {
        if (typeof deps.onPublished === 'function') { try { deps.onPublished(r); } catch (_) { /* ignore */ } }
      }).catch(() => {});
    }, delay);
    if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  // ---- journal ----------------------------------------------------------------
  function journalPath(partition) { return path.join(pendingDir, `${safeName(partition)}.json`); }

  function journal(result) {
    fs.mkdirSync(pendingDir, { recursive: true });
    const file = path.join(pendingDir, `${safeName(result.partition)}.${result.seq}.sqlite.gz`);
    if (path.resolve(result.filePath) !== path.resolve(file)) fs.copyFileSync(result.filePath, file);
    const entry = {
      partition: result.partition,
      seq: result.seq,
      sha256: result.sha256,
      sizeBytes: result.sizeBytes,
      file,
      manifest: {
        format: result.manifest.format,
        writer_head: result.manifest.writer_head,
        built_at: result.manifest.built_at,
        as_of: result.manifest.as_of || {},
        content_hash: result.manifest.content_hash,
      },
      rows: tableRows(result.manifest.tables), // U4: remembered once committed
      scopeId: null,
      uploaded: false,
    };
    writeJsonAtomic(journalPath(entry.partition), entry);
    return entry;
  }

  function pendingEntries() {
    let names = [];
    try { names = fs.readdirSync(pendingDir).filter((n) => n.endsWith('.json')); } catch (_) { return []; }
    const out = [];
    for (const n of names.sort()) {
      try {
        const e = JSON.parse(fs.readFileSync(path.join(pendingDir, n), 'utf8'));
        if (e && e.partition && fs.existsSync(e.file)) out.push(e);
      } catch (_) { /* a torn journal entry is rebuilt from data instead */ }
    }
    return out;
  }

  function dropJournal(entry) {
    try { fs.rmSync(journalPath(entry.partition), { force: true }); } catch (_) { /* ignore */ }
    try { fs.rmSync(entry.file, { force: true }); } catch (_) { /* ignore */ }
  }

  // ---- one partition --------------------------------------------------------------
  function artistName(accountId) {
    let accounts = null;
    try { accounts = typeof deps.getAccounts === 'function' ? deps.getAccounts() : null; } catch (_) { accounts = null; }
    const list = accounts && Array.isArray(accounts.accounts) ? accounts.accounts : [];
    const a = list.find((x) => x && x.id === accountId);
    const name = a && typeof a.name === 'string' ? a.name.trim() : '';
    return (name || 'Artist').slice(0, 200);
  }

  // Server heads for this org, fetched at most once per cycle (lazily: only
  // when something is to be published). partition_key -> { seq, sha256 }.
  let headsCache = null;
  async function serverHeads(ctx, { fresh = false } = {}) {
    if (headsCache && !fresh) return headsCache;
    const rows = await relay.rpc('edition_heads_since', { p_org_id: ctx.orgId, p_since: null });
    const map = new Map();
    for (const h of Array.isArray(rows) ? rows : []) {
      if (h && typeof h.partition_key === 'string') {
        map.set(h.partition_key, {
          seq: Number(h.seq) || 0, sha256: h.sha256 || null,
          writerActive: h.writer_active, writerPublicKey: h.writer_public_key,
        });
      }
    }
    headsCache = map;
    return map;
  }
  const SEQ_CODES = new Set(['E_EDITION_SEQ_STALE', 'E_EDITION_SEQ_CONFLICT']);

  // Upload without ever overwriting (D2). If the object already exists, it is
  // accepted only when it holds these exact bytes (an interrupted earlier upload
  // of this same entry); any other bytes mean the seq is taken.
  async function uploadOnce(objectPath, bytes, sha256, seq) {
    try {
      await relay.storage.upload(BUCKET, objectPath, bytes, { upsert: false });
      return;
    } catch (upErr) {
      let existing = null;
      try { existing = await relay.storage.download(BUCKET, objectPath); } catch (_) { existing = null; }
      if (!Buffer.isBuffer(existing)) throw upErr;
      if (require('crypto').createHash('sha256').update(existing).digest('hex') === sha256) return;
      const e = pubError('E_EDITION_SEQ_CONFLICT', `object for seq ${seq} already holds other bytes`);
      e.headSeq = seq;
      throw e;
    }
  }

  // The server scope of a partition: the org id, or the server artist uuid
  // (edition_artist_ensure, local_ref = local account id; cached per org).
  async function ensureScope(partition, ctx) {
    if (partition === build.ORG_PARTITION) return ctx.orgId;
    const key = `${ctx.orgId}|${partition}`;
    if (scopeCache.has(key)) return scopeCache.get(key);
    const accountId = build.partitionAccountId(partition);
    const r = await relay.rpc('edition_artist_ensure', {
      p_org_id: ctx.orgId, p_install_id: ctx.installId, p_local_ref: accountId, p_display_name: artistName(accountId),
    });
    if (!r || typeof r.artist_id !== 'string') throw pubError('E_EDITION_ARTIST_UNKNOWN', 'server did not return an artist id');
    scopeCache.set(key, r.artist_id);
    return r.artist_id;
  }

  // This device's public key (DER spki), for comparing with a head's signer.
  let ownKeyDer = null;
  async function ownPublicKeyDer() {
    if (!ownKeyDer) ownKeyDer = crypto.createPublicKey(privateKeyOf(await deps.getSigningKey())).export({ type: 'spki', format: 'der' });
    return ownKeyDer;
  }

  // An unchanged partition whose server head readers would not get from this
  // build: no head, other bytes (a Restore rolled edition_writer_state back
  // while the server kept the newer edition), or a head whose signer is not
  // the live writer or not this device's key (the writer moved here).
  // -> { minSeq, scopeId } to rebuild above the head, or null when current.
  async function serverCopyStale(partition, ctx, local) {
    const scopeId = await ensureScope(partition, ctx);
    const serverPartition = partition === build.ORG_PARTITION ? 'org' : `artist:${scopeId}`;
    const head = (await serverHeads(ctx)).get(serverPartition) || null;
    if (!head) return { minSeq: (local.seq || 0) + 1, scopeId };
    let stale = head.sha256 !== local.file_sha256 || head.writerActive === false;
    if (!stale && head.writerPublicKey !== undefined) {
      let theirs = null;
      try { theirs = publicKeyOf(head.writerPublicKey).export({ type: 'spki', format: 'der' }); } catch (_) { theirs = null; }
      stale = !theirs || !theirs.equals(await ownPublicKeyDer());
    }
    // fix16 integ (sync-pub r2-4 x sync-role): a head ANOTHER device signed
    // above this build, with other bytes, is a newer edition this Mac never
    // received (the previous writer published after this Mac last built).
    // Re-signing this build above it would revert that edition for every
    // reader, so the partition is left as the server has it.
    if (stale && head.sha256 !== local.file_sha256 && head.seq > (local.seq || 0) && head.writerPublicKey !== undefined) {
      let theirs = null;
      try { theirs = publicKeyOf(head.writerPublicKey).export({ type: 'spki', format: 'der' }); } catch (_) { theirs = null; }
      if (theirs && !theirs.equals(await ownPublicKeyDer())) return { behind: true, headSeq: head.seq, scopeId };
    }
    return stale ? { minSeq: Math.max(head.seq, local.seq || 0) + 1, scopeId } : null;
  }

  function coversEnabled() { return typeof deps.getWriterDb === 'function' && !!deps.userDataDir; }
  function coverArgs(ctx, partition, scopeId) {
    return { relay, db: deps.getWriterDb(), userDataDir: deps.userDataDir, orgId: ctx.orgId, scopeId, accountId: build.partitionAccountId(partition) };
  }

  async function publishEntry(entry, ctx) {
    const isOrg = entry.partition === build.ORG_PARTITION;
    if (!entry.scopeId) {
      entry.scopeId = await ensureScope(entry.partition, ctx);
      writeJsonAtomic(journalPath(entry.partition), entry);
    }
    const serverPartition = isOrg ? 'org' : `artist:${entry.scopeId}`;
    // Server path rule (0010/0011): <org>/org/<seq>.sae for the org partition,
    // <org>/<artist uuid>/<seq>.sae for an artist partition.
    const objectPath = `${ctx.orgId}/${isOrg ? 'org' : entry.scopeId}/${entry.seq}.sae`;
    const bytes = fs.readFileSync(entry.file);
    if (bytes.length > build.MAX_EDITION_BYTES) throw pubError('E_EDITION_TOO_LARGE', `edition ${entry.partition} is over 45 MB`);
    // D2: a seq at or below the server head (a Restore rolled the local writer
    // state back) is never uploaded; the same seq + same sha is a replay.
    const head = (await serverHeads(ctx)).get(serverPartition) || null;
    if (head && entry.seq <= head.seq && !(entry.seq === head.seq && entry.sha256 === head.sha256)) {
      const e = pubError('E_EDITION_SEQ_STALE', `seq ${entry.seq} is not above the server head ${head.seq}`);
      e.headSeq = head.seq;
      throw e;
    }
    if (!entry.uploaded) {
      await uploadOnce(objectPath, bytes, entry.sha256, entry.seq);
      entry.uploaded = true;
      writeJsonAtomic(journalPath(entry.partition), entry);
    }
    // Covers go up before the commit, so a reader that sees this head finds
    // them. A cover failure never holds the data back: the commit proceeds and
    // the covers are owed (retried next cycle).
    let coverResult = null;
    let coversError = null;
    if (!isOrg && coversEnabled()) {
      try { coverResult = await covers.publishCovers({ ...coverArgs(ctx, entry.partition, entry.scopeId), prune: false }); } catch (e) { coversError = e; }
    }
    const signature = signEdition(bytes, await deps.getSigningKey());
    const committed = await relay.rpc('edition_commit', {
      p_org_id: ctx.orgId,
      p_install_id: ctx.installId,
      p_partition_key: serverPartition,
      p_seq: entry.seq,
      p_object_path: objectPath,
      p_sha256: entry.sha256,
      p_size_bytes: entry.sizeBytes,
      p_signature: signature,
      p_manifest_meta: { format: entry.manifest.format, writer_head: entry.manifest.writer_head, built_at: entry.manifest.built_at, as_of: entry.manifest.as_of },
    });
    // This cycle's view of the server now includes the head just committed.
    if (headsCache) headsCache.set(serverPartition, { seq: entry.seq, sha256: entry.sha256, writerActive: true, writerPublicKey: undefined });
    deps.recordBuilt({ partition: entry.partition, seq: entry.seq, sha256: entry.sha256, sizeBytes: entry.sizeBytes, manifest: entry.manifest });
    if (guard && entry.rows) guard.remember(entry.partition, { seq: entry.seq, content_hash: entry.manifest.content_hash, tables: entry.rows });
    dropJournal(entry);
    if (coverResult) {
      const stalePaths = coverResult.prunePaths || [];
      delete coverResult.prunePaths;
      if (stalePaths.length) {
        try { await relay.storage.remove(covers.BUCKET, stalePaths); } catch (e) { coversError = coversError || e; }
      }
    }
    status.partitions[entry.partition] = {
      seq: entry.seq, sha256: entry.sha256, sizeBytes: entry.sizeBytes, objectPath, serverPartition,
      committedAt: committed && committed.committed_at ? String(committed.committed_at) : new Date(now()).toISOString(),
      replayed: !!(committed && committed.replayed), error: null,
    };
    return { partition: entry.partition, scopeId: entry.scopeId, serverPartition, objectPath, covers: coverResult, coversError };
  }

  // U4: check one built partition against the last copy this Mac published.
  // -> { result } (publish it: the same build, or a rebuild that carries the
  // shrink_ack) | { refused } (enforce mode, no publish-anyway intent).
  function guardBuilt(partition, result, rebuild) {
    // Integrator (verifier): a fault in the check itself never fails the
    // publish (the build is shared as built); only its refusal stops it.
    const quiet = (fn) => { try { fn(); } catch (_) { /* best effort */ } };
    let anyway = null;
    let verdict = null;
    try {
      anyway = takePublishAnyway(partition);
      verdict = guard.check(partition, tableRows(result.manifest && result.manifest.tables), partition === build.ORG_PARTITION ? 'org' : 'artist');
    } catch (e) {
      try { log.warn(`[editions] ${partition}: the shrink check could not run (${(e && e.message) || e}); shared as built`); } catch (_) { /* ignore */ }
      return { result };
    }
    if (!verdict || verdict.verdict !== 'shrink') { delete status.shrinkWarnings[partition]; return { result }; }
    if (anyway) {
      const shrinkAck = { reason: 'publish_anyway', at: anyway, tables: ackTables(verdict) };
      const acked = rebuild({ force: true, minSeq: result.seq, shrinkAck });
      try { if (acked && path.resolve(acked.filePath) !== path.resolve(result.filePath)) fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ }
      const seq = acked ? acked.seq : result.seq;
      quiet(() => guard.note(partition, seq, verdict, { acked: true }));
      quiet(() => { status.shrinkWarnings[partition] = guard.warning(partition, seq, verdict, { acked: true }); });
      return { result: acked || result };
    }
    if (verdict.block) {
      try { fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ }
      quiet(() => guard.note(partition, result.seq, verdict, { blocked: true }));
      quiet(() => { status.shrinkWarnings[partition] = guard.warning(partition, result.seq, verdict, { blocked: true }); });
      status.partitions[partition] = { ...(status.partitions[partition] || {}), error: SHRINK_CODE };
      return { refused: { partition, code: SHRINK_CODE, message: `${verdict.lost} rows fewer than the last share (${verdict.pct}%); not shared`, lost: verdict.lost, pct: verdict.pct } };
    }
    quiet(() => guard.note(partition, result.seq, verdict, {}));
    quiet(() => { status.shrinkWarnings[partition] = guard.warning(partition, result.seq, verdict, {}); });
    try { log.warn(`[editions] ${partition}: ${verdict.lost} rows fewer than the last share (${verdict.pct}%); shared anyway (warn mode)`); } catch (_) { /* ignore */ }
    return { result };
  }

  // ---- one cycle --------------------------------------------------------------------
  async function cycle() {
    const ctx = await deps.getContext();
    if (!ctx || !ctx.signedIn || !ctx.orgId || !ctx.installId) return { status: 'skipped', reason: 'signed_out' };
    if (ctx.isWriter !== true) return { status: 'skipped', reason: 'not_writer' };
    // Server truth before any upload: device_touch returns this device's current
    // standing (0008 SYNC-17). A designation that moved away stops us here.
    const standing = await relay.rpc('device_touch', { p_org_id: ctx.orgId, p_install_id: ctx.installId });
    if (!standing || standing.evidence_writer !== true) return { status: 'skipped', reason: 'not_writer' };

    const committed = [];
    const failed = [];
    const refused = [];
    const unchanged = [];
    headsCache = null;
    const buildOpts = (partition, extra) => ({
      sourceDbPath: deps.sourceDbPath, partition, outDir,
      accounts: typeof deps.getAccounts === 'function' ? deps.getAccounts() : null,
      settings: typeof deps.getSettings === 'function' ? deps.getSettings() : null,
      ...(deps.userDataDir ? { coverDir: deps.userDataDir } : {}),
      ...(Number.isFinite(deps.maxBytes) ? { maxBytes: deps.maxBytes } : {}),
      ...(extra || {}),
    });
    const fail = (partition, e) => {
      failed.push({ partition, code: e.code || 'E_EDITION_PUBLISH', message: e.message });
      status.partitions[partition] = { ...(status.partitions[partition] || {}), error: e.code || 'E_EDITION_PUBLISH' };
    };
    // D2: a seq the server already holds (stale or conflicting) drops that
    // journal entry and rebuilds ONCE above the server head, instead of
    // retrying the same doomed entry forever.
    const rebuildAbove = async (entry, err) => {
      dropJournal(entry);
      let headSeq = Number(err.headSeq) || 0;
      try {
        const serverPartition = entry.partition === build.ORG_PARTITION ? 'org' : (entry.scopeId ? `artist:${entry.scopeId}` : null);
        const h = serverPartition ? (await serverHeads(ctx, { fresh: true })).get(serverPartition) : null;
        if (h) headSeq = Math.max(headSeq, h.seq);
      } catch (_) { /* fall back to what the error said */ }
      const result = buildOne(buildOpts(entry.partition, { force: true, minSeq: Math.max(headSeq, entry.seq) + 1 }));
      if (!result) return null;
      let next;
      try { next = journal(result); } finally { try { fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ } }
      if (entry.scopeId) { next.scopeId = entry.scopeId; writeJsonAtomic(journalPath(next.partition), next); }
      return publishEntry(next, ctx);
    };
    const run = async (entry) => {
      try {
        committed.push(await publishEntry(entry, ctx));
      } catch (e) {
        if (!SEQ_CODES.has(e.code)) { fail(entry.partition, e); return; }
        try {
          const r = await rebuildAbove(entry, e);
          if (r) committed.push(r);
        } catch (e2) {
          fail(entry.partition, e2);
        }
      }
    };

    // PLAN-TEAM-SYNC §5.3b: a partition an owner reorganisation on this Mac
    // still holds (its bundle is being shared, or its outcome is being
    // confirmed) is never published on its own: it travels in the bundle.
    const held = (partition) => { try { return typeof deps.isHeld === 'function' && deps.isHeld(partition) === true; } catch (_) { return true; } };
    const heldNow = [];
    const resumed = pendingEntries();
    for (const entry of resumed) {
      if (held(entry.partition)) { heldNow.push(entry.partition); continue; }
      await run(entry);
    }
    const stillPending = new Set(pendingEntries().map((e) => e.partition));

    const partitions = typeof deps.listPartitions === 'function'
      ? deps.listPartitions()
      : [...build.listArtistPartitions(deps.sourceDbPath), build.ORG_PARTITION];
    // The local build record, to check unchanged partitions against the
    // server head (null: unreadable, so that check is skipped this cycle).
    let writerState = null;
    try {
      writerState = typeof deps.readWriterState === 'function' ? deps.readWriterState() : build.readWriterState(deps.sourceDbPath);
    } catch (_) { writerState = null; }
    const resigned = [];
    for (const partition of partitions) {
      if (stillPending.has(partition)) continue; // retried next cycle with its journalled bytes
      if (held(partition)) { if (!heldNow.includes(partition)) heldNow.push(partition); continue; }
      let result;
      let scopeId = null;
      let forced = null; // the extra build options of a forced (re-sign) build
      try {
        result = buildOne(buildOpts(partition));
      } catch (e) {
        refused.push({ partition, code: e.code || 'E_EDITION_BUILD', message: e.message });
        status.partitions[partition] = { ...(status.partitions[partition] || {}), error: e.code || 'E_EDITION_BUILD' };
        continue;
      }
      if (!result) {
        const local = writerState && writerState.get(partition);
        if (!local) { unchanged.push(partition); continue; }
        try {
          const stale = await serverCopyStale(partition, ctx, local);
          if (!stale) { unchanged.push(partition); continue; }
          if (stale.behind) {
            refused.push({ partition, code: 'E_EDITION_HEAD_NEWER', message: `the server holds a newer edition (seq ${stale.headSeq}) signed by another device` });
            status.partitions[partition] = { ...(status.partitions[partition] || {}), error: 'E_EDITION_HEAD_NEWER' };
            continue;
          }
          forced = { force: true, minSeq: stale.minSeq };
          result = buildOne(buildOpts(partition, forced));
          scopeId = stale.scopeId;
        } catch (e) { fail(partition, e); continue; }
        if (!result) { unchanged.push(partition); continue; }
        resigned.push(partition);
      }
      // U4: the shrink guard, between the build and the journal.
      if (guard) {
        let g;
        try { g = guardBuilt(partition, result, (more) => buildOne(buildOpts(partition, { ...(forced || {}), ...more }))); } catch (e) { g = { error: e }; }
        if (g.refused) { refused.push(g.refused); continue; }
        if (g.error) { try { fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ } fail(partition, g.error); continue; }
        result = g.result;
      }
      // A journal write that fails (a full disk) fails this partition only.
      let entry;
      try { entry = journal(result); } catch (e) { fail(partition, e); continue; } finally { try { fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ } }
      if (scopeId) { entry.scopeId = scopeId; writeJsonAtomic(journalPath(entry.partition), entry); }
      await run(entry);
    }

    let pruned = [];
    if (committed.length) {
      try {
        const rows = await relay.rpc('edition_prune', { p_org_id: ctx.orgId, p_install_id: ctx.installId });
        // 0011: rows name their bucket -- old editions, plus editions and covers
        // left under an artist that no longer exists on the server.
        const byBucket = new Map();
        for (const r of Array.isArray(rows) ? rows : []) {
          if (!r || typeof r.object_path !== 'string' || !PRUNE_BUCKETS.has(r.bucket)) continue;
          if (!byBucket.has(r.bucket)) byBucket.set(r.bucket, []);
          byBucket.get(r.bucket).push(r.object_path);
        }
        for (const [bucket, paths] of byBucket) {
          await relay.storage.remove(bucket, paths);
          if (bucket === BUCKET) pruned = paths;
        }
      } catch (e) {
        failed.push({ partition: null, code: e.code || 'E_EDITION_PRUNE', message: e.message });
      }
    }

    const coverResults = [];
    const noteCovers = (partition, scopeId, result, err) => {
      if (err) {
        coversOwed.set(partition, scopeId);
        failed.push({ partition, code: err.code || 'E_EDITION_COVERS', message: err.message });
        return;
      }
      coversOwed.delete(partition);
      if (!result) return;
      coverResults.push({ partition, ...result });
      const pt = result.postThumbs;
      if (pt && (pt.skipped || pt.pruned)) { try { log.info(`[editions] post thumbs ${partition}: ${pt.count} carried (${(pt.bytes / 1048576).toFixed(1)} MB), ${pt.skipped} skipped (${pt.skippedBudget} over budget), ${pt.pruned} pruned`); } catch (_) { /* ignore */ } }
    };
    if (coversEnabled()) {
      const done = new Set();
      for (const c of committed) {
        if (c.partition === build.ORG_PARTITION) continue;
        done.add(c.partition);
        noteCovers(c.partition, c.scopeId, c.covers, c.coversError);
      }
      // Covers that failed in an earlier cycle, for a head already committed.
      for (const [partition, scopeId] of [...coversOwed]) {
        if (done.has(partition)) continue;
        let result = null;
        let err = null;
        try { result = await covers.publishCovers(coverArgs(ctx, partition, scopeId)); } catch (e) { err = e; }
        noteCovers(partition, scopeId, result, err);
      }
    }

    return {
      status: failed.length || refused.length || heldNow.length ? 'partial' : 'ok',
      committed: committed.map((c) => c.partition), resumed: resumed.map((e) => e.partition),
      resigned, unchanged, failed, refused, pruned, covers: coverResults, held: heldNow,
    };
  }

  // Work a later cycle can finish without a data change: a publish failure,
  // a journal entry still pending, covers still owed, or (review 6 F1) a
  // partition an owner reorganisation held: once its bundle resolves, the
  // rows written for that artist meanwhile (a social capture) still go out.
  function unfinished(r) {
    return !!((r.failed && r.failed.length) || pendingEntries().length || coversOwed.size || (r.held && r.held.length));
  }

  // Review 6 F3: a cycle runs through the local publish gate (team/publish-gate):
  // it waits while an owner bundle runs here, and a bundle waits for it.
  const gate = deps.publishGate === null ? null : (deps.publishGate || require('../../team/publish-gate').defaultGate());
  let parked = false;
  async function gatedCycle() {
    if (!gate) return cycle();
    parked = true;
    try { return await gate.publish(null, () => { parked = false; return cycle(); }); } finally { parked = false; }
  }

  async function runCycle() {
    status.state = 'publishing';
    clearRetry();
    try {
      const r = await gatedCycle();
      status.lastResult = r;
      if (r.status === 'skipped') {
        retryAttempt = 0;
        status.state = 'skipped';
      } else {
        if (unfinished(r)) armRetry(); else retryAttempt = 0;
        lastPublishAt = now();
        status.lastPublishAt = new Date(lastPublishAt).toISOString();
        const first = (r.failed || [])[0] || (r.refused || [])[0] || null;
        status.lastError = first ? { code: first.code, message: first.message, at: status.lastPublishAt } : null;
        status.state = first ? 'error' : 'idle';
        if (first) { try { log.warn(`[editions] publish: ${first.code} (${first.partition || 'prune'})`); } catch (_) { /* ignore */ } }
      }
      return r;
    } catch (e) {
      status.state = 'error';
      status.lastError = { code: e.code || 'E_EDITION_PUBLISH', message: e.message, at: new Date(now()).toISOString() };
      armRetry();
      return { status: 'error', code: status.lastError.code, message: e.message };
    }
  }

  // Resolves once no publish cycle is running (§5.3b: an owner tool waits for
  // a cycle that started before its partitions were held).
  // A cycle parked at the gate is idle: it cannot start before the bundle that
  // asks has finished (and waiting for it would deadlock that bundle).
  function whenIdle() {
    return inFlight && !parked ? inFlight.then(() => undefined, () => undefined) : Promise.resolve();
  }

  function publishNow() {
    if (inFlight) { trailing = true; return inFlight; }
    inFlight = (async () => {
      try {
        let r = await runCycle();
        while (trailing && !stopped) { trailing = false; r = await runCycle(); }
        return r;
      } finally { inFlight = null; }
    })();
    return inFlight;
  }

  function stop() {
    stopped = true;
    if (timer) { clearT(timer); timer = null; }
    clearRetry();
  }

  // Re-arm after stop() (the service swaps components when the role changes).
  function resume() { stopped = false; }

  function getStatus() {
    return JSON.parse(JSON.stringify({ ...status, pending: pendingEntries().map((e) => ({ partition: e.partition, seq: e.seq, uploaded: !!e.uploaded })) }));
  }

  return { notifyChange, publishNow, whenIdle, stop, resume, status: getStatus, setPublishAnyway };
}

module.exports = {
  QUIET_MS, MIN_INTERVAL_MS, createEditionPublisher,
  // U4: shared with service-publisher.js and bundle-publish.js; setPublishAnyway for the IPC lane.
  SHRINK_CODE, FINGERPRINTS_FILE, setPublishAnyway, takePublishAnyway, hasPublishAnyway, createShrinkGuard, guardFor, tableRows, ackTables,
};
