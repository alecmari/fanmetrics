'use strict';

// PLAN-TEAM-SYNC §5.3 (unit U6): the SERVICE edition receiver.
//
// Runs on EVERY Mac in every role, the owner's (evidence writer) included
// (finding 2: today the writer never receives). checkNow() asks
// edition_heads_since_v2(org, cursor) what changed and keeps kind = 'service'
// heads ('artist:<server artist uuid>:<service>'). For each one:
//   1. (review F2) NO current-status check: the server judged the sender's
//      authority at COMMIT time and recorded its device id + public key on the
//      head. A head committed while its sender was authorised stays valid after
//      the sender is revoked or demoted -- re-judging it would strand every Mac
//      that had not applied it yet and block every capture's catch-up;
//   2. download editions/<object_path>; sha256 = head.sha256 -> else E_EDITION_HASH;
//   3. ed25519 signature against THAT head's RECORDED sender_public_key -> else
//      E_EDITION_SIGNATURE (never the designated writer's key, never the
//      device's current key);
//   4. the signed manifest: kind 'service', partition/service/seq/lease/fence and
//      sender device equal the head row -> else E_EDITION_HEAD_MISMATCH; its
//      artist (a local account id) maps to the head's server artist on this Mac
//      (resolveAccountId) -> else E_EDITION_HEAD_MISMATCH, or E_SERVICE_NO_ARTIST
//      while the artist's base edition has not arrived (waits, retried);
//   5. service-edition-apply.applyServiceEdition (one transaction). A head this
//      device sent is recorded ('self'), its rows untouched.
// Refusals are typed, recorded per partition, change nothing, and the cursor
// stops before the first refused head so it is offered again.
//
// catchUp({ service, accountId, artistId, lease }) is the §2 catch-up gate a
// capture runs before it opens (CAPTURE.OPEN, U7): the partition's CURRENT head
// is fetched and, unless this Mac already holds exactly it (applied seq AND the
// local rows' content hash), force-applied (stale local rows are dropped). The
// outcome is remembered per partition with the lease it ran for; the service
// publisher refuses to publish under a lease whose catch-up did not succeed
// (review F2: N+2 must never be built over a Mac that still holds N).
//
// PLAN-TEAM-SYNC §5.3b (migrations 0013/0014, bundle commits): an owner tool
// moves every partition it touched in ONE server transaction and tags each head
// with change_id + change_partitions (the partitions this caller may see). A
// receiver never applies such a head alone. Every cycle groups the CURRENT heads
// into closures (a tagged head + the current heads of all its change_partitions,
// transitively); a closure with any member this Mac does not hold yet is applied
// by bundle-apply in ONE local transaction (base editions first, then the
// services, refs re-ensured, one FK check) or not at all. A member with no head,
// or an object that cannot be downloaded yet, holds the whole closure
// (E_SERVICE_BUNDLE_INCOMPLETE, retried next cycle); held partitions are never
// published over (isHeld) and their catch-up is refused. Base heads of a
// pending closure are claimed from the base receiver (bundleClaims) and applied
// here through deps.baseBundle; unrelated heads keep flowing one by one. There
// is no base-generation wait and no per-head ordering dependence.
// Equal seq, different rows: a partition whose applied seq equals the head but
// whose local rows no longer hash to it is re-applied (forced) when
// deps.localWriteActive(partition) === false (no leased write, and no owner
// reorganisation bundle holds it), instead of being reported 'unchanged' forever.
//
// Local only apart from the injected relay. No timers unless start() is called.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const reg = require('./edition-tables');
const build = require('./edition-build');
const { verifyEdition } = require('./edition-signature');
const { applyServiceEdition } = require('./service-edition-apply');
const svcBuild = require('./service-edition-build');
const { applyBundle } = require('./bundle-apply');

const POLL_MS = 30 * 60 * 1000;
const BUCKET = 'editions';
const SERVICE_HEAD_RE = /^artist:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(spotify|apple|amazon|pandora|pitches)$/;
const BASE_HEAD_RE = /^artist:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const WAITING_CODES = new Set(['E_SERVICE_NO_ARTIST', 'E_EDITION_BUSY', 'E_SERVICE_PENDING_LOCAL', 'E_SERVICE_BUNDLE_INCOMPLETE', 'E_EDITION_COLLISION']);
const WAITING_KIND = Object.freeze({ E_SERVICE_NO_ARTIST: 'artist', E_SERVICE_BUNDLE_INCOMPLETE: 'bundle' });
// Release 18 safety net (see edition-receiver SKIP_CODES): the same head
// (seq + sha256) refused with one of these is not downloaded again until a
// newer head arrives or clearSkip() runs.
const SKIP_CODES = new Set(['E_EDITION_VERIFY', 'E_EDITION_SHRINK']);

function svcError(code, message, extra) {
  const err = new Error(message || code);
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

// edition-relay lifts only E_EDITION_/E_IDENTITY_/E_DEVICE_ tokens; a 0012/0013
// refusal (E_LEASE_*, E_SERVICE_*) arrives as E_RELAY_HTTP with the token in the
// message. The most specific token wins.
function codeOf(err) {
  if (!err) return null;
  const code = typeof err.code === 'string' ? err.code : null;
  if (code && /^E_(LEASE|SERVICE)_/.test(code)) return code;
  const m = /\b(E_(?:LEASE|SERVICE|EDITION|IDENTITY|DEVICE)_[A-Z_]+)\b/.exec(String(err.message || ''));
  if (m && (!code || code === 'E_RELAY_HTTP' || code === 'E_RELAY_UNREADABLE')) return m[1];
  return code || (m ? m[1] : null);
}

// A server that does not have the RPC at all (PostgREST 404 / PGRST202).
function isMissingRpc(err) {
  if (!err) return false;
  if (Number(err.status) === 404) return true;
  return /PGRST202|could not find the function|no such rpc/i.test(String(err.message || ''));
}

function serverServicePartition(artistId, service) { return `artist:${artistId}:${service}`; }
function parseServerPartition(pk) {
  const m = SERVICE_HEAD_RE.exec(String(pk || ''));
  return m ? { artistId: m[1], service: m[2] } : null;
}
function isServiceHead(h) {
  if (!h || typeof h.partition_key !== 'string') return false;
  if (h.kind !== undefined && h.kind !== 'service') return false;
  return !!parseServerPartition(h.partition_key);
}

// The signed manifest of a downloaded (sha-checked) service edition.
function peekManifest(bytes) {
  let raw;
  try { raw = zlib.gunzipSync(bytes); } catch (e) { throw svcError('E_EDITION_FORMAT', `edition is not gzip: ${e.message}`); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-svc-peek-'));
  let db = null;
  try {
    const file = path.join(dir, 'e.sqlite');
    fs.writeFileSync(file, raw);
    db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare(`SELECT json FROM ${build.MANIFEST_TABLE}`).get();
    const m = JSON.parse(row && row.json);
    if (!m || typeof m !== 'object') throw new Error('empty manifest');
    return m;
  } catch (e) {
    if (e && e.code && /^E_/.test(e.code)) throw e;
    throw svcError('E_EDITION_FORMAT', `edition manifest unreadable: ${e && e.message}`);
  } finally {
    if (db) { try { db.close(); } catch (_) { /* ignore */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function loadState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && typeof s === 'object' && s.partitions && typeof s.partitions === 'object') return s;
  } catch (_) { /* fresh */ }
  return { orgId: null, cursor: null, lastCheckAt: null, lastError: null, partitions: {}, catchUps: {} };
}

function saveState(file, state) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

/** The current head of one server partition from edition_heads_since_v2, or null. */
async function fetchServiceHead(relay, orgId, serverPartition) {
  const rows = await relay.rpc('edition_heads_since_v2', { p_org_id: orgId, p_since: null });
  return (Array.isArray(rows) ? rows : []).find((h) => h && h.partition_key === serverPartition) || null;
}

/**
 * deps:
 *   relay             edition-relay interface
 *   getContext        async () => { signedIn, orgId, installId, deviceId } (signed out -> skipped)
 *   getDb             () => the app's writable node:sqlite handle
 *   statePath         JSON status file (userData/editions/service-reader-state.json)
 *   resolveAccountId  async (artistId, accountIdHint, ctx) => the local account id this
 *                     Mac maps the server artist to, or null when it does not know it yet
 *   resolveArtistId   optional async (accountId, ctx) => server artist uuid (catchUp without artistId)
 *   enabled           optional () => bool (default: SA_SERVICE_EDITIONS=1)
 *   baseBundle        optional { prepare(head, ctx) -> base apply options (throws typed),
 *                       applied(head) -> bool, record(head, result, ctx) } : the base
 *                     receiver's side of a bundle (§5.3b). Absent: a closure with a base
 *                     head that is not this device's own is held.
 *   localWriteActive  optional (localPartition) => true while a leased write or an owner
 *                     reorganisation bundle holds the partition (default true)
 *   onApplied         optional (results) => void after any partition applied
 *   clock             { now, setInterval, clearInterval }; pollMs; readerHead (test seam); log
 */
function createServiceReceiver(deps = {}) {
  const relay = deps.relay;
  const clock = deps.clock || {};
  const now = typeof clock.now === 'function' ? clock.now : () => Date.now();
  const setI = clock.setInterval || globalThis.setInterval;
  const clearI = clock.clearInterval || globalThis.clearInterval;
  const pollMs = Number.isFinite(deps.pollMs) ? deps.pollMs : POLL_MS;
  const enabled = typeof deps.enabled === 'function' ? deps.enabled : () => build.serviceEditionsEnabled();
  const iso = () => new Date(now()).toISOString();
  let state = loadState(deps.statePath);
  if (!state.catchUps || typeof state.catchUps !== 'object') state.catchUps = {};
  let timer = null;
  let queue = Promise.resolve();
  let busy = 0;
  let pendingCheck = null;
  const leaseSeen = {};

  function record(pk, patch) { state.partitions[pk] = { ...(state.partitions[pk] || {}), ...patch }; }
  // Release 18 safety net seams (all optional):
  //   deps.journal(entry)                     sync-journal record
  //   deps.isDeclined(serverKey, seq, sha256) a head the user set aside
  //   deps.beforeApply({ heads })             once per cycle before the first download
  //   deps.applyOptions                       extra applyServiceEdition options
  //                                           (guard, verify); never overrides the head's own
  const journal = (entry) => { if (typeof deps.journal === 'function') { try { deps.journal(entry); } catch (_) { /* never fails a check */ } } };
  const declined = (pk, seq, sha) => { try { return typeof deps.isDeclined === 'function' && deps.isDeclined(pk, seq, sha) === true; } catch (_) { return false; } };
  const skipFor = (p, seq, sha) => !!(p && p.skipHead && p.skipHead.seq === seq && p.skipHead.sha256 === sha);
  // 1.8.3 review D3: already tried and refused at this seq + sha (see edition-receiver).
  const attemptedFor = (p, seq, sha) => !!(p && p.lastError && p.lastError.seq === seq && sha && p.lastError.sha256 === sha);

  // One thing at a time: a cycle and a catch-up never interleave their applies.
  function serial(fn) {
    busy += 1;
    const run = queue.then(fn, fn);
    queue = run.then(() => undefined, () => undefined).finally(() => { busy -= 1; });
    return run;
  }

  async function context() {
    let ctx = null;
    try { ctx = await deps.getContext(); } catch (_) { ctx = null; }
    if (!ctx || !ctx.signedIn || !ctx.orgId) return null;
    // The status belongs to ONE org: a switch starts over (the rows themselves
    // leave with the org edition / base receiver, never from here).
    if (state.orgId && String(state.orgId) !== String(ctx.orgId)) {
      state = { orgId: String(ctx.orgId), cursor: null, lastCheckAt: null, lastError: null, partitions: {}, catchUps: {} };
    }
    state.orgId = String(ctx.orgId);
    return ctx;
  }

  function writeActive(partition) {
    if (typeof deps.localWriteActive !== 'function') return true;
    try { return deps.localWriteActive(partition) !== false; } catch (_) { return true; }
  }
  function localHashOf(accountId, service) {
    try { return svcBuild.servicePartitionHash(deps.getDb(), accountId, service).content_hash; } catch (_) { return null; }
  }

  function readerRow(partition) {
    try { return deps.getDb().prepare('SELECT applied_seq, content_hash FROM edition_reader_state WHERE partition = ?').get(partition) || null; } catch (_) { return null; }
  }

  // Download, verify and apply one service head. Throws a typed error on refusal.
  async function processHead(head, ctx, { force = false, catchUp = false } = {}) {
    const pk = head.partition_key;
    const sp = parseServerPartition(pk);
    if (!sp) throw svcError('E_EDITION_PARTITION_INVALID', `${pk} is not a service partition`);
    const seq = Number(head.seq);
    const prev = state.partitions[pk] || null;
    let drifted = false;
    if (!force && prev && prev.appliedSeq === seq && prev.sha256 === head.sha256 && prev.partition) {
      const row = readerRow(prev.partition);
      if (row && Number(row.applied_seq) === seq) {
        // Equal seq: unchanged unless this Mac's rows drifted from the head
        // with nothing local holding them (then re-applied below, forced).
        const hash = !writeActive(prev.partition) && prev.accountId ? localHashOf(prev.accountId, sp.service) : null;
        if (!(hash && row.content_hash && hash !== row.content_hash)) {
          record(pk, { lastCheckAt: iso(), lastError: null, waiting: null });
          return { partition: pk, localPartition: prev.partition, status: 'unchanged', seq };
        }
        drifted = true;
      }
    }
    if (skipFor(prev, seq, head.sha256)) {
      throw svcError(prev.skipHead.code, `${pk} update ${seq} was set aside (${prev.skipHead.code}); waiting for a newer one`, { skipped: true });
    }
    if (declined(pk, seq, head.sha256)) {
      journal({ kind: 'declined', code: 'E_EDITION_DECLINED', partition: (prev && prev.partition) || pk, seq, detail: { serverKey: pk } });
      throw svcError('E_EDITION_DECLINED', `${pk} update ${seq} was set aside on this Mac`);
    }
    const bytes = await downloadVerified(head, head.sender_public_key);
    const { m, mp, self, selfDemoted } = await checkServiceEdition(head, ctx, bytes, { catchUp });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-svc-recv-'));
    try {
      const file = path.join(dir, 'edition.sqlite.gz');
      fs.writeFileSync(file, bytes);
      const r = await applyServiceEdition(deps.getDb(), file, {
        ...serviceApplyOptions(head, ctx, m, { self, force: force || selfDemoted || drifted }),
      });
      if (!r.ok) {
        if (SKIP_CODES.has(r.code)) {
          record(pk, { skipHead: { seq, sha256: head.sha256, code: r.code, partition: m.partition, at: iso(), message: r.message || null, ...(r.verify ? { verify: r.verify } : {}), ...(r.shrink ? { shrink: r.shrink } : {}) } });
          if (r.code === 'E_EDITION_VERIFY') {
            const v = r.verify || {};
            journal({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: m.partition, seq, message: r.message, detail: { serverKey: pk, check: v.check || null, table: v.table || null, mode: v.mode || 'enforce' } });
          }
        }
        throw svcError(r.code || 'E_EDITION_APPLY', r.message || 'edition refused');
      }
      for (const w of (r.verify && Array.isArray(r.verify.warnings) ? r.verify.warnings : []).slice(0, 5)) {
        journal({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: m.partition, seq, message: w.message, detail: { serverKey: pk, check: w.check || null, table: w.table || null, mode: 'warn' } });
      }
      recordService(head, m, mp, sp, r, prev);
      return { partition: pk, localPartition: m.partition, status: r.status, seq, accountId: mp.accountId, service: sp.service };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Download one head's object and check its bytes: sha256, then the ed25519
  // signature against `publicKey` (the head's RECORDED key). Throws typed; a
  // missing object is E_RELAY_NOT_FOUND (the relay's own code).
  async function downloadVerified(head, publicKey) {
    const bytes = await relay.storage.download(BUCKET, head.object_path);
    if (!Buffer.isBuffer(bytes)) throw svcError('E_EDITION_FILE', 'edition download returned no bytes');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== head.sha256) throw svcError('E_EDITION_HASH', 'edition bytes do not match the published hash');
    if (!publicKey || !verifyEdition(bytes, head.signature, publicKey)) {
      throw svcError('E_EDITION_SIGNATURE', 'edition is not signed by the device that committed it');
    }
    return bytes;
  }

  // The signed manifest of a verified service edition against its head row and
  // this Mac's artist mapping. artistMap (bundle): server artist -> local account
  // learnt from the bundle's own base editions. -> { m, mp, sp, self, selfDemoted }
  async function checkServiceEdition(head, ctx, bytes, { catchUp = false, artistMap = null } = {}) {
    const pk = head.partition_key;
    const sp = parseServerPartition(pk);
    const seq = Number(head.seq);
    const m = peekManifest(bytes);
    const mp = reg.parseServicePartition(m.partition);
    if (m.kind !== 'service' || m.format !== svcBuild.SERVICE_FORMAT || !mp) throw svcError('E_EDITION_FORMAT', 'not a service edition');
    const mismatch = (why) => svcError('E_EDITION_HEAD_MISMATCH', `the edition does not match its head row (${why})`);
    if (mp.service !== sp.service || m.service !== sp.service) throw mismatch('service');
    if (m.seq !== seq) throw mismatch('seq');
    if ((m.lease_id || null) !== (head.lease_id || null) || (m.fence == null ? null : Number(m.fence)) !== (head.fence == null ? null : Number(head.fence))) throw mismatch('lease');
    if (!m.sender_device_id || String(m.sender_device_id) !== String(head.writer_device_id)) throw mismatch('sender');
    let mapped = artistMap && artistMap.has(sp.artistId) ? artistMap.get(sp.artistId) : null;
    if (!mapped) { try { mapped = await deps.resolveAccountId(sp.artistId, mp.accountId, ctx); } catch (_) { mapped = null; } }
    if (!mapped) throw svcError('E_SERVICE_NO_ARTIST', 'this artist has not arrived on this computer yet; the numbers apply after the next team update');
    if (mapped !== mp.accountId) throw mismatch('artist');
    // §5.3b: an owner reorganisation on this Mac still holds this partition
    // (team/bundle-journal: its bundle is being shared or confirmed). Applying
    // a head now would replace the change: hold it (offered again next check)
    // until the bundle is settled.
    if (!catchUp && typeof deps.isPendingLocal === 'function' && deps.isPendingLocal(m.partition)) {
      throw svcError('E_SERVICE_PENDING_LOCAL', 'a change made on this computer has not reached the team yet; the team\u2019s newer numbers wait until it does');
    }
    // Review N2: a head this device sent is only recorded ('self', rows
    // untouched) when this Mac's rows ARE that head. A commit whose answer was
    // lost and whose write was then undone here leaves this Mac's applied seq
    // below the head (no row at all for a first share): that head is applied
    // like anyone else's (forced), so the sender converges to the server head.
    //   At an EQUAL applied seq a differing local hash is not treated the same:
    // it is indistinguishable from a leased write in progress on this Mac (its
    // rows changed, its share not committed yet), which a forced apply would
    // silently replace. The rollback never moves edition_reader_state, so the
    // lost-reply case is always the lower-seq one. The hash still decides
    // when the seq has been reached: optional deps.localWriteActive(partition)
    // === false lets an equal-seq mismatch be applied too.
    let self = !catchUp && ctx.deviceId && String(head.writer_device_id) === String(ctx.deviceId);
    let selfDemoted = false;
    if (self) {
      const row = readerRow(m.partition);
      if (!row || Number(row.applied_seq) < seq) {
        selfDemoted = true;
      } else if (Number(row.applied_seq) === seq && typeof deps.localWriteActive === 'function' && deps.localWriteActive(m.partition) === false) {
        let localHash = null;
        try { localHash = svcBuild.servicePartitionHash(deps.getDb(), mp.accountId, sp.service).content_hash; } catch (_) { localHash = null; }
        if (localHash && localHash !== m.content_hash) selfDemoted = true;
      }
      if (selfDemoted) self = false;
    }
    return { m, mp, sp, self, selfDemoted };
  }

  function serviceApplyOptions(head, ctx, m, { self = false, force = false } = {}) {
    const extra = deps.applyOptions && typeof deps.applyOptions === 'object' ? deps.applyOptions : {};
    const guard = typeof extra.guard === 'function'
      ? (db, manifest, present, info) => extra.guard(db, manifest, present, { ...(info || {}), head: { partition_key: head.partition_key, seq: Number(head.seq), sha256: head.sha256 } })
      : undefined;
    return {
      ...extra,
      ...(guard ? { guard } : {}),
      expectedSha256: head.sha256,
      expectedHead: { seq: Number(head.seq), lease_id: head.lease_id || null, fence: head.fence, sender_device_id: head.writer_device_id },
      orgId: String(ctx.orgId), // 1.9 task 7 fix round 3: parked records of another org are never settled here
      ...(self ? { selfDeviceId: String(ctx.deviceId) } : {}),
      ...(force ? { force: true } : {}),
      ...(deps.readerHead ? { readerHead: deps.readerHead } : {}),
      now: iso(),
    };
  }

  function recordService(head, m, mp, sp, r, prev) {
    const at = iso();
    record(head.partition_key, {
      partition: m.partition, accountId: mp.accountId, service: sp.service, artistId: sp.artistId,
      appliedSeq: Number(head.seq), sha256: head.sha256, status: r.status,
      senderDeviceId: head.writer_device_id ? String(head.writer_device_id) : null,
      capturedAt: m.built_at || null, committedAt: head.committed_at || null,
      leaseId: head.lease_id || null, fence: head.fence == null ? null : Number(head.fence),
      changeId: head.change_id || null,
      appliedAt: r.status === 'applied' || r.status === 'self' || !prev || !prev.appliedAt ? at : prev.appliedAt,
      lastCheckAt: at, lastError: null, waiting: null, stuck: undefined, skipHead: null,
    });
  }

  function noteRefusal(head, e, at) {
    const code = codeOf(e) || 'E_EDITION_APPLY';
    const sp = parseServerPartition(head.partition_key);
    record(head.partition_key, {
      ...(sp ? { artistId: sp.artistId, service: sp.service } : {}),
      lastCheckAt: at,
      lastError: { code, message: e && e.message, seq: Number(head.seq), sha256: head.sha256 || null, at, ...(head.writer_device_id ? { byDeviceId: String(head.writer_device_id) } : {}) },
      // r10: a collision wait with no update on the server to end it is not a wait.
      waiting: e && e.stuck ? null : (WAITING_KIND[code] || (WAITING_CODES.has(code) ? 'retry' : null)),
      ...(e && e.stuck ? { stuck: true } : { stuck: undefined }),
    });
    return code;
  }

  // ---- §5.3b bundles ------------------------------------------------------------
  const isBaseHead = (h) => !!(h && typeof h.partition_key === 'string' && BASE_HEAD_RE.test(h.partition_key) && (h.kind === undefined || h.kind === 'base'));
  const isMine = (h, ctx) => !!(ctx && ctx.deviceId && h && h.writer_device_id && String(h.writer_device_id) === String(ctx.deviceId));
  let heldServer = new Set(); // server partitions held by a closure that could not apply

  /** Closures of the CURRENT heads: [{ members: [pk], heads: Map pk->head, missing: [pk] }]. */
  function closureGroups(allHeads) {
    const byPk = new Map();
    for (const h of allHeads) if (h && typeof h.partition_key === 'string') byPk.set(h.partition_key, h);
    const parent = new Map();
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
    const union = (a, b) => { add(a); add(b); const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb); };
    for (const h of byPk.values()) {
      if (!h.change_id) continue;
      add(h.partition_key);
      const parts = Array.isArray(h.change_partitions) ? h.change_partitions : [];
      for (const p of parts) if (typeof p === 'string' && p !== 'org') union(h.partition_key, p);
    }
    const groups = new Map();
    for (const x of parent.keys()) {
      const r = find(x);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(x);
    }
    return [...groups.values()].map((members) => {
      members.sort();
      const heads = new Map();
      const missing = [];
      for (const pk of members) { if (byPk.has(pk)) heads.set(pk, byPk.get(pk)); else missing.push(pk); }
      return { members, heads, missing };
    });
  }

  function serviceApplied(h) {
    const p = state.partitions[h.partition_key];
    return !!(p && p.appliedSeq === Number(h.seq) && p.sha256 === h.sha256);
  }
  function baseApplied(h, ctx) {
    if (isMine(h, ctx)) return true; // the writer never applies its own base edition
    if (!deps.baseBundle || typeof deps.baseBundle.applied !== 'function') return false;
    try { return !!deps.baseBundle.applied(h); } catch (_) { return false; }
  }
  function groupPending(g, ctx) {
    if (g.missing.length) return true;
    for (const h of g.heads.values()) {
      if (isServiceHead(h) ? !serviceApplied(h) : isBaseHead(h) ? !baseApplied(h, ctx) : false) return true;
    }
    return false;
  }

  // r11: an artist the server no longer shows this user (a restriction added
  // after it arrived). The server's decision is authoritative: this receiver
  // forgets its service partitions (so they apply from scratch if the
  // restriction lifts) and the base receiver removes the artist's rows
  // (deps.baseBundle.hide), so a stale invisible copy never blocks an owner's
  // reorganisation into an artist the user can see. Only from a non-empty
  // answer (an emptied server is E_SERVICE_SERVER_RESET's business).
  async function forgetHidden(current) {
    const list = Array.isArray(current) ? current : [];
    if (!list.some((h) => h && typeof h.partition_key === 'string')) return []; // an empty answer (a rebuilt server) never empties this Mac
    const visible = new Set(list.filter((h) => h && h.partition_key !== 'org' && h.artist_id).map((h) => String(h.artist_id)));
    const gone = new Set();
    for (const [pk, p] of Object.entries(state.partitions)) {
      const sp = parseServerPartition(pk);
      if (!sp || visible.has(sp.artistId)) continue;
      gone.add(sp.artistId);
      if (p && p.partition && state.catchUps) delete state.catchUps[p.partition];
      delete state.partitions[pk];
      heldServer.delete(pk);
    }
    if (Array.isArray(state.visibleArtists)) state.visibleArtists = state.visibleArtists.filter((a) => visible.has(String(a)));
    let hidden = [];
    if (deps.baseBundle && typeof deps.baseBundle.hide === 'function') {
      try { hidden = (await deps.baseBundle.hide(list)) || []; } catch (_) { hidden = []; }
    }
    if (gone.size) { try { saveState(deps.statePath, state); } catch (_) { /* status only */ } }
    return hidden;
  }

  async function fullHeads(ctx) {
    const rows = await relay.rpc('edition_heads_since_v2', { p_org_id: ctx.orgId, p_since: null });
    return Array.isArray(rows) ? rows : [];
  }

  // An artist's display name for a local partition ('artist:<account id>'), from
  // this Mac's own accounts table; never the id.
  function artistNameOf(localPartition, fallback = 'another artist') {
    const acc = build.partitionAccountId(localPartition);
    if (!acc) return fallback;
    try {
      const r = deps.getDb().prepare('SELECT name FROM main.accounts WHERE id = ?').get(acc);
      const n = r && typeof r.name === 'string' ? r.name.trim() : '';
      return n ? n.slice(0, 80) : fallback;
    } catch (_) { return fallback; }
  }

  // r10: a bundle refused E_EDITION_COLLISION "waiting for" another artist's
  // next update only waits when that update provably exists: a base head of
  // that artist, outside this closure, that this Mac has not applied yet (the
  // base receiver applies it, which releases the rows). Peers inside the
  // closure never wait on each other (bundle-apply claims between them). A wait
  // with no such head would last forever: it is reported as stuck instead, in
  // words that say what happened and what to do, and never as 'retry'.
  async function provenCollision(r, g, allHeads, ctx) {
    const c = r && r.collision;
    const waitingFor = c && Number(c.localRows) === 0 && Array.isArray(c.waitingFor) ? c.waitingFor.filter((p) => typeof p === 'string') : [];
    if (!waitingFor.length) return null;
    const pendingLocal = new Set();
    const grow = new Set();
    for (const h of Array.isArray(allHeads) ? allHeads : []) {
      if (!isBaseHead(h) || g.members.includes(h.partition_key) || baseApplied(h, ctx)) continue;
      const artist = BASE_HEAD_RE.exec(h.partition_key)[1];
      for (const p of waitingFor) {
        let acc = null;
        try { acc = await deps.resolveAccountId(artist, build.partitionAccountId(p), ctx); } catch (_) { acc = null; }
        if (acc && build.artistPartition(acc) === p) { pendingLocal.add(p); grow.add(h.partition_key); }
      }
    }
    const unproven = waitingFor.filter((p) => !pendingLocal.has(p));
    // The awaited heads are applied WITH this closure (applyGroupGrowing): a
    // lone head that itself waits on a member of this closure would otherwise
    // wait on it in turn, forever.
    if (!unproven.length) return { stuck: false, waitingFor, grow: [...grow].sort() };
    // r11: in words, with artist NAMES (never ids), and a real control.
    const holders = unproven.map((p) => artistNameOf(p));
    const into = typeof c.partition === 'string' ? artistNameOf(c.partition, null) : null;
    const rows = Number(c.rows) || 0;
    const list = holders.length > 1 ? `${holders.slice(0, -1).join(', ')} and ${holders[holders.length - 1]}` : holders[0];
    return {
      stuck: true,
      waitingFor: unproven,
      artists: holders,
      message: `An owner\u2019s reorganisation${into ? ` of ${into}` : ''} can\u2019t finish on this computer: ${rows === 1 ? '1 row it moves still sits' : `${rows} rows it moves still sit`} in this computer\u2019s copy of ${list}, and the team server has no newer update for ${holders.length > 1 ? 'those artists' : list} yet. Nothing on this computer was changed. Ask the owner to press Publish now in Settings \u2192 Team \u2192 Editions on their Mac; it finishes here on its own after that.`,
    };
  }

  // Release 18 safety net (integrator): a closure refused by a SKIP_CODES check
  // (post-apply verify, shrink) is set aside exactly like a single head
  // (skipHead): it is not downloaded and applied again every check, only once
  // one of its heads changes (a newer bundle or head arrives) or clearSkip()
  // names one of its partitions. state.bundleSkips: [{ heads: { pk: { seq,
  // sha256 } }, partitions: [local], code, partition, at, message, verify? }].
  const headsKey = (list) => Object.fromEntries(list.map((h) => [h.partition_key, { seq: Number(h.seq), sha256: h.sha256 }]));
  function bundleSkipFor(todo) {
    const skips = Array.isArray(state.bundleSkips) ? state.bundleSkips : [];
    if (!skips.length) return null;
    const want = headsKey(todo);
    const pks = Object.keys(want);
    const same = (e) => {
      const have = e && e.heads && typeof e.heads === 'object' ? e.heads : {};
      const keys = Object.keys(have);
      return keys.length === pks.length && pks.every((pk) => have[pk] && have[pk].seq === want[pk].seq && have[pk].sha256 === want[pk].sha256);
    };
    const hit = skips.find(same) || null;
    // An entry that shares a partition with this closure but no longer matches
    // its heads is stale: a newer head arrived, the closure is tried again.
    const kept = skips.filter((e) => e === hit || !Object.keys((e && e.heads) || {}).some((pk) => Object.prototype.hasOwnProperty.call(want, pk)));
    if (kept.length !== skips.length) { state.bundleSkips = kept; try { saveState(deps.statePath, state); } catch (_) { /* status only */ } }
    return hit;
  }
  function noteBundleSkip(todo, items, r) {
    const parts = new Set();
    for (const it of items) {
      try { const m = peekManifest(it.bytes); if (m && typeof m.partition === 'string') parts.add(m.partition); } catch (_) { /* unreadable: server key only */ }
    }
    const entry = { heads: headsKey(todo), partitions: [...parts].sort(), code: r.code, partition: r.partition || null, at: iso(), message: r.message || null, ...(r.verify ? { verify: r.verify } : {}) };
    state.bundleSkips = [...(Array.isArray(state.bundleSkips) ? state.bundleSkips : []).filter((e) => e && JSON.stringify(e.heads) !== JSON.stringify(entry.heads)), entry].slice(-20);
    try { saveState(deps.statePath, state); } catch (_) { /* status only */ }
  }
  function journalBundle(r, todo, members) {
    const seqOf = (key) => { const h = todo.find((x) => x.partition_key === key); return h ? Number(h.seq) : null; };
    if (!r.ok) {
      if (r.code !== 'E_EDITION_VERIFY') return;
      const v = r.verify || {};
      journal({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: r.partition || null, seq: seqOf(r.key), message: r.message, detail: { serverKey: r.key || null, bundle: true, check: v.check || null, table: v.table || null, mode: v.mode || 'enforce' } });
      return;
    }
    for (const w of (Array.isArray(r.verifyWarnings) ? r.verifyWarnings : []).slice(0, 10)) {
      journal({ kind: 'verify', code: 'E_EDITION_VERIFY', partition: w.partition || null, seq: seqOf(w.key), message: w.message, detail: { serverKey: w.key || null, bundle: true, check: w.check, table: w.table, mode: 'warn' } });
    }
    const c = r.conservation;
    if (c && c.verdict === 'shrink') {
      journal({ kind: 'shrink', code: 'E_EDITION_SHRINK', partition: null, seq: null, message: `an owner's reorganisation left ${c.lost} row(s) fewer across its artists on this Mac (${c.pct}%)`,
        detail: { bundle: true, lost: c.lost, pct: c.pct, mode: 'warn', trips: (c.trips || []).join(','), partitions: members.length } });
    }
  }

  // Apply one closure in one local transaction. -> { ok, status: 'applied'|'unchanged', results }
  // | { ok: false, code, message, stuck? }. Never throws.
  async function applyGroup(g, ctx, allHeads = null) {
    if (g.missing.length) {
      return { ok: false, code: 'E_SERVICE_BUNDLE_INCOMPLETE', message: 'part of an owner’s reorganisation has not reached the team server for this computer yet; it applies together when it has' };
    }
    const todo = [...g.heads.values()].filter((h) => (isServiceHead(h) ? !serviceApplied(h) : isBaseHead(h) ? !baseApplied(h, ctx) : false));
    if (!todo.length) return { ok: true, status: 'unchanged', results: [] };
    const skipped = bundleSkipFor(todo);
    if (skipped) {
      return { ok: false, code: skipped.code, message: `an owner’s reorganisation update was set aside (${skipped.code}); waiting for a newer one`, partition: skipped.partition || null, skipped: true };
    }
    const items = [];
    const artistMap = new Map();
    const svcChecks = new Map();
    try {
      // Bases first (their manifests name the local account of each server artist).
      for (const h of todo.filter(isBaseHead).sort((a, b) => a.partition_key.localeCompare(b.partition_key))) {
        if (!deps.baseBundle || typeof deps.baseBundle.prepare !== 'function') {
          throw svcError('E_SERVICE_BUNDLE_BASE', 'this computer cannot apply the artist part of an owner’s reorganisation right now');
        }
        const opts = await deps.baseBundle.prepare(h, ctx);
        const bytes = await downloadVerified(h, h.writer_public_key);
        const m = peekManifest(bytes);
        const acc = typeof m.partition === 'string' ? build.partitionAccountId(m.partition) : null;
        const artist = BASE_HEAD_RE.exec(h.partition_key)[1];
        if (acc) artistMap.set(artist, acc);
        items.push({ key: h.partition_key, kind: 'base', bytes, expectedSha256: h.sha256, opts, head: h });
      }
      for (const h of todo.filter(isServiceHead).sort((a, b) => a.partition_key.localeCompare(b.partition_key))) {
        const bytes = await downloadVerified(h, h.sender_public_key);
        const chk = await checkServiceEdition(h, ctx, bytes, { artistMap });
        svcChecks.set(h.partition_key, chk);
        items.push({ key: h.partition_key, kind: 'service', bytes, expectedSha256: h.sha256, opts: serviceApplyOptions(h, ctx, chk.m, { self: chk.self, force: chk.selfDemoted }), head: h });
      }
    } catch (e) {
      const code = codeOf(e) || 'E_EDITION_APPLY';
      if (code === 'E_RELAY_NOT_FOUND') return { ok: false, code: 'E_SERVICE_BUNDLE_INCOMPLETE', message: 'part of an owner’s reorganisation is not downloadable yet; it applies together when it is' };
      return { ok: false, code, message: e && e.message };
    }
    let r;
    try { r = await applyBundle(deps.getDb(), items, { now: iso(), ...(deps.applyOptions && deps.applyOptions.shrinkPolicy ? { shrinkPolicy: deps.applyOptions.shrinkPolicy } : {}) }); } catch (e) { r = { ok: false, code: codeOf(e) || 'E_EDITION_APPLY', message: e && e.message }; }
    try { journalBundle(r, todo, g.members); } catch (_) { /* never fails a check */ }
    if (!r.ok) {
      if (SKIP_CODES.has(r.code)) noteBundleSkip(todo, items, r);
      const out = { ok: false, code: r.code || 'E_EDITION_APPLY', message: r.message, partition: r.key || null };
      if (r.code === 'E_EDITION_COLLISION') {
        let proof = null;
        try { proof = await provenCollision(r, g, allHeads, ctx); } catch (_) { proof = null; }
        if (proof) {
          out.collision = { ...(r.collision || {}), waitingFor: proof.waitingFor, stuck: proof.stuck };
          if (proof.stuck) { out.stuck = true; out.message = proof.message; }
          if (Array.isArray(proof.grow) && proof.grow.length) out.grow = proof.grow;
        }
      }
      return out;
    }
    const results = [];
    const baseOuts = [];
    for (const it of items) {
      const res = r.results[it.key];
      if (it.kind === 'service') {
        const chk = svcChecks.get(it.key);
        recordService(it.head, chk.m, chk.mp, chk.sp, res, state.partitions[it.key] || null);
        results.push({ partition: it.key, localPartition: chk.m.partition, status: res.status, seq: Number(it.head.seq), accountId: chk.mp.accountId, service: chk.sp.service, changeId: it.head.change_id || null });
      } else {
        if (deps.baseBundle && typeof deps.baseBundle.record === 'function') {
          try { const o = await deps.baseBundle.record(it.head, res, ctx); if (o) baseOuts.push(o); } catch (_) { /* status only */ }
        }
        results.push({ partition: it.key, localPartition: res.partition, status: res.status, seq: Number(it.head.seq), kind: 'base', changeId: it.head.change_id || null });
      }
    }
    if (baseOuts.length && deps.baseBundle && typeof deps.baseBundle.finish === 'function') {
      try { deps.baseBundle.finish(baseOuts); } catch (_) { /* status only */ }
    }
    return { ok: true, status: 'applied', results };
  }

  // r10: a closure refused because rows still sit in another artist's copy
  // whose newer head is on the server (outside the closure) takes that head,
  // and its own closure, in and is applied again as ONE transaction: the
  // latest heads of every partition sharing the clashing rows land together.
  // Bounded (the server's partitions are finite; at most 4 rounds).
  async function applyGroupGrowing(g, ctx, allHeads) {
    let group = g;
    let out = null;
    for (let round = 0; round < 4; round += 1) {
      out = await applyGroup(group, ctx, allHeads);
      if (out.ok || !Array.isArray(out.grow) || !out.grow.length) return { out, group };
      const byPk = new Map((allHeads || []).filter((h) => h && typeof h.partition_key === 'string').map((h) => [h.partition_key, h]));
      const groups = closureGroups(allHeads || []);
      const members = new Set(group.members);
      for (const pk of out.grow) {
        members.add(pk);
        const gg = groups.find((x) => x.members.includes(pk));
        if (gg) for (const m of gg.members) members.add(m);
      }
      if (members.size === group.members.length) return { out, group };
      const sorted = [...members].sort();
      const heads = new Map();
      const missing = [];
      for (const pk of sorted) { if (byPk.has(pk)) heads.set(pk, byPk.get(pk)); else missing.push(pk); }
      group = { members: sorted, heads, missing };
    }
    return { out, group };
  }

  // r11: a STUCK closure (no update exists yet that would release it) is said
  // on every service partition of its artists this Mac holds, not only on the
  // closure's own service heads: a reorganisation that moved only base rows
  // still stops this Mac's captures of those artists. byBundle marks the
  // record so it clears when the closure applies (or is no longer pending).
  function artistsOf(group) {
    const ids = new Set();
    for (const pk of group.members) {
      const b = BASE_HEAD_RE.exec(pk);
      if (b) ids.add(b[1]);
      const sp = parseServerPartition(pk);
      if (sp) ids.add(sp.artistId);
    }
    return ids;
  }
  function noteGroupStuck(group, out, at) {
    if (!out || out.stuck !== true) return;
    const ids = artistsOf(group);
    for (const [pk, p] of Object.entries(state.partitions)) {
      const sp = parseServerPartition(pk);
      if (!sp || !ids.has(sp.artistId) || group.heads.has(pk)) continue;
      record(pk, { lastCheckAt: at, lastError: { code: out.code, message: out.message, at, byBundle: true }, waiting: null, stuck: true });
    }
  }
  function clearGroupStuck(group) {
    const ids = artistsOf(group);
    for (const [pk, p] of Object.entries(state.partitions)) {
      const sp = parseServerPartition(pk);
      if (!sp || !ids.has(sp.artistId) || !p || !p.lastError || p.lastError.byBundle !== true) continue;
      record(pk, { lastError: null, waiting: null, stuck: undefined });
    }
  }

  // Every pending closure of `allHeads`: applied, or held. -> { inGroup: Map pk -> outcome, results }
  async function settleGroups(allHeads, ctx, at) {
    const inGroup = new Map();
    const results = [];
    const held = new Set();
    for (const g of closureGroups(allHeads)) {
      let out = { ok: true, status: 'unchanged', results: [] };
      let grown = g;
      if (groupPending(g, ctx)) ({ out, group: grown } = await applyGroupGrowing(g, ctx, allHeads));
      for (const pk of grown.members) inGroup.set(pk, out);
      if (out.ok) { clearGroupStuck(grown); results.push(...out.results); continue; }
      for (const pk of grown.members) held.add(pk);
      for (const h of grown.heads.values()) {
        if (isServiceHead(h)) noteRefusal(h, { code: out.code, message: out.message, stuck: out.stuck }, at);
      }
      noteGroupStuck(grown, out, at);
      results.push({ partitions: grown.members.slice(), status: 'refused', code: out.code, message: out.message, bundle: true, ...(out.stuck ? { stuck: true } : {}) });
    }
    heldServer = held;
    return { inGroup, results };
  }

  /**
   * For the base receiver (§5.3b): the server partitions whose current head
   * belongs to a closure this Mac has not applied yet (never applied alone
   * there). null when this receiver is off (the base receiver applies as before).
   */
  async function bundleClaims() {
    if (!enabled()) return null;
    const ctx = await context();
    if (!ctx) return null;
    let heads;
    try {
      heads = await fullHeads(ctx);
    } catch (e) {
      // A server without the format-2 feed (pre-0013) has no bundles at all.
      if (isMissingRpc(e)) return null;
      throw e;
    }
    const out = new Set();
    for (const g of closureGroups(heads)) {
      if (groupPending(g, ctx)) for (const pk of g.members) out.add(pk);
    }
    return out;
  }

  /** True while an incomplete closure holds this partition (the publisher never shares over it). */
  async function isHeld(localPartition, serverPartition = null) {
    if (serverPartition && heldServer.has(serverPartition)) return true;
    for (const [pk, p] of Object.entries(state.partitions)) {
      if (p && p.partition === localPartition && heldServer.has(pk)) return true;
    }
    if (serverPartition) {
      const sp = parseServerPartition(serverPartition);
      if (sp && heldServer.has(`artist:${sp.artistId}`)) return true;
    }
    return false;
  }

  async function cycle() {
    if (!enabled()) return { status: 'skipped', reason: 'service_editions_off' };
    const ctx = await context();
    if (!ctx) return { status: 'skipped', reason: 'signed_out' };
    const checkedAt = iso();
    let heads;
    try {
      heads = await relay.rpc('edition_heads_since_v2', { p_org_id: ctx.orgId, p_since: state.cursor });
    } catch (e) {
      state.lastCheckAt = checkedAt;
      state.lastError = { code: codeOf(e) || 'E_EDITION_CHECK', message: e && e.message, at: checkedAt };
      saveState(deps.statePath, state);
      return { status: 'error', code: state.lastError.code };
    }
    const all = (Array.isArray(heads) ? heads : []).slice()
      .sort((a, b) => String(a.committed_at).localeCompare(String(b.committed_at)) || String(a.partition_key).localeCompare(String(b.partition_key)));
    // §5.3b: closures need every CURRENT head. Review 6 F2: read every cycle,
    // so an artist that became visible (a restriction lifted) is noticed: its
    // closures settle from `current`, and its current service heads are
    // offered now, outside the cursor run.
    let current = all;
    if (state.cursor != null) {
      try {
        current = await fullHeads(ctx);
      } catch (e) {
        state.lastCheckAt = checkedAt;
        state.lastError = { code: codeOf(e) || 'E_EDITION_CHECK', message: e && e.message, at: checkedAt };
        saveState(deps.statePath, state);
        return { status: 'error', code: state.lastError.code };
      }
    }
    const artistOfHead = (h) => (h && h.partition_key !== 'org' && h.artist_id ? String(h.artist_id) : null);
    const visibleNow = new Set(current.map(artistOfHead).filter(Boolean));
    let fresh = [];
    if (state.cursor != null) {
      const seen = new Set(Array.isArray(state.visibleArtists) ? state.visibleArtists : []);
      const inAll = new Set(all.map((h) => h.partition_key));
      fresh = current.filter((h) => artistOfHead(h) && !seen.has(artistOfHead(h)) && !inAll.has(h.partition_key));
    }
    await forgetHidden(current);
    if (typeof deps.beforeApply === 'function') {
      const seen = new Set();
      const pending = [...all, ...fresh].filter((h) => {
        if (!isServiceHead(h) || seen.has(h.partition_key)) return false;
        seen.add(h.partition_key);
        const p = state.partitions[h.partition_key] || null;
        const seq = Number(h.seq);
        if (p && p.appliedSeq === seq && p.sha256 === h.sha256) return false;
        return !skipFor(p, seq, h.sha256) && !declined(h.partition_key, seq, h.sha256) && !attemptedFor(p, seq, h.sha256);
      });
      if (pending.length) {
        try { await deps.beforeApply({ heads: pending.map((h) => ({ partition_key: h.partition_key, seq: Number(h.seq), sha256: h.sha256 })) }); } catch (_) { /* never stops the cycle */ }
      }
    }
    const results = [];
    const failed = new Set();
    const settled = await settleGroups(current, ctx, checkedAt);
    results.push(...settled.results);
    const notYet = new Set();
    for (const head of fresh) {
      const grouped = settled.inGroup.get(head.partition_key);
      if (grouped) { if (!grouped.ok) notYet.add(artistOfHead(head)); continue; }
      if (!isServiceHead(head)) continue;
      try {
        results.push(await processHead(head, ctx));
      } catch (e) {
        notYet.add(artistOfHead(head));
        results.push({ partition: head.partition_key, status: 'refused', code: noteRefusal(head, e, checkedAt) });
      }
    }
    for (const head of all) {
      const grouped = settled.inGroup.get(head.partition_key);
      if (grouped) { if (!grouped.ok) failed.add(head); continue; } // its closure decided
      if (!isServiceHead(head)) continue; // org / base heads are the base receiver's
      try {
        results.push(await processHead(head, ctx));
      } catch (e) {
        failed.add(head);
        results.push({ partition: head.partition_key, status: 'refused', code: noteRefusal(head, e, checkedAt) });
      }
    }
    // The cursor advances through the contiguous run of handled heads (commit
    // order) and stops before the first refused one, so it is offered again.
    for (const head of all) if (failed.has(head) && artistOfHead(head)) notYet.add(artistOfHead(head));
    state.visibleArtists = [...visibleNow].filter((a) => !notYet.has(a)).sort();
    for (const head of all) {
      if (failed.has(head)) break;
      if (head.committed_at) state.cursor = String(head.committed_at);
    }
    state.lastCheckAt = checkedAt;
    const refused = results.filter((r) => r.status === 'refused');
    state.lastError = refused.length ? { code: refused[0].code, at: checkedAt } : null;
    saveState(deps.statePath, state);
    const applied = results.filter((r) => r.status === 'applied');
    if (applied.length && typeof deps.onApplied === 'function') {
      try { deps.onApplied(applied); } catch (_) { /* a UI refresh never fails a check */ }
    }
    return { status: refused.length ? 'partial' : 'ok', results };
  }

  function checkNow() {
    if (pendingCheck) return pendingCheck;
    pendingCheck = serial(cycle).finally(() => { pendingCheck = null; });
    return pendingCheck;
  }

  /**
   * The catch-up gate (§2). -> { ok: true, status: 'no_head' | 'current' | 'applied', seq, partition }
   *                         | { ok: false, code, message, partition }
   * `lease` ({ leaseId, fence }) is remembered with the outcome for the publisher.
   */
  // keepOwnNewer (sync-wire fix round 2, the main computer's seed run only):
  // when the head is THIS device's own seq N, this Mac holds N, and the local
  // rows changed since (captures made unleased before the team cutover), the
  // catch-up succeeds WITHOUT applying the head over them; the run then shares
  // the newer rows as N+1. Any other head is caught up as usual.
  function catchUp({ service, accountId, artistId = null, lease = null, keepOwnNewer = false } = {}) {
    return serial(async () => {
      const partition = reg.SERVICES.includes(service) && typeof accountId === 'string' && accountId ? reg.servicePartition(accountId, service) : null;
      const done = (out) => {
        if (partition) {
          state.catchUps[partition] = {
            ok: !!out.ok, code: out.ok ? null : out.code, seq: out.seq == null ? null : out.seq, at: iso(),
            leaseId: lease && lease.leaseId ? String(lease.leaseId) : null,
            fence: lease && Number.isFinite(Number(lease.fence)) ? Number(lease.fence) : null,
          };
          try { saveState(deps.statePath, state); } catch (_) { /* status only */ }
        }
        return { partition, ...out };
      };
      if (!enabled()) return done({ ok: false, code: 'E_SERVICE_EDITIONS_OFF', message: 'service editions are off' });
      if (!partition) return done({ ok: false, code: 'E_EDITION_ARGS', message: 'service and accountId are required' });
      const ctx = await context();
      if (!ctx) return done({ ok: false, code: 'E_IDENTITY_NO_SESSION', message: 'not signed in' });
      let mapped = null;
      if (typeof deps.resolveArtistId === 'function') { try { mapped = await deps.resolveArtistId(accountId, ctx); } catch (_) { mapped = null; } }
      // The lease's artist must be this account's server artist when this Mac knows it.
      if (artistId && mapped && String(mapped) !== String(artistId)) {
        return done({ ok: false, code: 'E_SERVICE_LEASE_MISMATCH', message: 'the capture lock is for another artist' });
      }
      const aid = artistId || mapped;
      if (!aid) return done({ ok: false, code: 'E_SERVICE_NO_ARTIST', message: 'this artist is not shared with the team yet' });
      const pk = serverServicePartition(aid, service);
      let current;
      try { current = await fullHeads(ctx); } catch (e) {
        return done({ ok: false, code: codeOf(e) || 'E_EDITION_CHECK', message: e && e.message });
      }
      // r11: artists this user can no longer see leave first (never claimants).
      await forgetHidden(current);
      const head = current.find((h) => h && h.partition_key === pk) || null;
      const at = iso();
      // §5.3b + r11: a head of an owner's reorganisation -- of this service
      // partition OR of the artist's base partition -- arrives with its whole
      // closure, or the capture does not start. Checked BEFORE the capture
      // opens, so a capture whose share would be refused (E_SERVICE_BUNDLE_HELD)
      // never starts, even when the partition itself has no head yet.
      const basePk = `artist:${aid}`;
      let groupApplied = false;
      for (const group of closureGroups(current).filter((g) => g.members.includes(pk) || g.members.includes(basePk))) {
        if (!groupPending(group, ctx)) { for (const m of group.members) heldServer.delete(m); clearGroupStuck(group); continue; }
        const { out, group: grown } = await applyGroupGrowing(group, ctx, current);
        if (!out.ok) {
          for (const h of grown.heads.values()) if (isServiceHead(h)) noteRefusal(h, { code: out.code, message: out.message, stuck: out.stuck }, at);
          noteGroupStuck(grown, out, at);
          for (const m of grown.members) heldServer.add(m);
          saveState(deps.statePath, state);
          return done({
            ok: false, code: out.code === 'E_SERVICE_BUNDLE_INCOMPLETE' ? 'E_SERVICE_BUNDLE_HELD' : out.code, message: out.message,
            seq: head ? Number(head.seq) : 0, ...(out.stuck ? { stuck: true } : {}), ...(out.collision ? { collision: out.collision } : {}),
          });
        }
        for (const m of grown.members) heldServer.delete(m);
        clearGroupStuck(grown);
        saveState(deps.statePath, state);
        if (out.results.length && typeof deps.onApplied === 'function') { try { deps.onApplied(out.results.filter((r) => r.status === 'applied')); } catch (_) { /* ignore */ } }
        if (out.results.some((r) => r.partition === pk && r.status === 'applied')) groupApplied = true;
      }
      // Every current closure touching this partition or its artist is applied
      // now: a hold an earlier cycle left on them is over, so the publisher's
      // isHeld agrees with this answer.
      heldServer.delete(pk);
      heldServer.delete(basePk);
      if (!head) {
        // The server has no head, but this Mac applied (or shared) a seq of this
        // partition: the server was rebuilt or emptied. Building seq 1 over a
        // local seq N is refused by the builder, and silently forgetting seq N
        // is a data decision, so the capture does not start; the owner runs
        // resetForEmptyServer({ confirm: true }) once (it checks the server is
        // empty and clears only this Mac's service bookkeeping, never rows).
        const local = readerRow(partition);
        if (local && Number(local.applied_seq) > 0) {
          state.serverReset = { at: iso(), partition, localSeq: Number(local.applied_seq) };
          return done({
            ok: false, code: 'E_SERVICE_SERVER_RESET', seq: 0, localSeq: Number(local.applied_seq),
            message: 'the team server has no shared numbers for this artist and service, but this computer had some; the owner must reset team streaming sync first',
          });
        }
        return done({ ok: true, status: 'no_head', seq: 0 });
      }
      const seq = Number(head.seq);
      const rowNow = readerRow(partition);
      let localHash = null;
      try { localHash = svcBuild.servicePartitionHash(deps.getDb(), accountId, service).content_hash; } catch (_) { localHash = null; }
      if (rowNow && Number(rowNow.applied_seq) === seq && localHash && rowNow.content_hash === localHash) {
        return done({ ok: true, status: groupApplied ? 'applied' : 'current', seq });
      }
      if (keepOwnNewer === true && !groupApplied && rowNow && Number(rowNow.applied_seq) === seq
        && ctx.deviceId && head.writer_device_id != null && String(head.writer_device_id) === String(ctx.deviceId)) {
        return done({ ok: true, status: 'own_newer', seq });
      }
      try {
        const r = await processHead(head, ctx, { force: true, catchUp: true });
        saveState(deps.statePath, state);
        if (r.status === 'applied' && typeof deps.onApplied === 'function') { try { deps.onApplied([r]); } catch (_) { /* ignore */ } }
        return done({ ok: true, status: r.status, seq });
      } catch (e) {
        const code = noteRefusal(head, e, at);
        return done({ ok: false, code, message: e && e.message, seq });
      }
    });
  }

  /**
   * Owner-initiated recovery for a freshly rebuilt (empty) team server. NEVER
   * automatic, never deletes data rows:
   *   1. refused unless `confirm === true` (E_SERVICE_RESET_UNCONFIRMED);
   *   2. the server is asked for EVERY head of the org (edition_heads_since_v2,
   *      since null); any service head at all refuses (E_SERVICE_SERVER_NOT_EMPTY),
   *      as does a failed read (its code) - only a server that answered "empty" counts;
   *   3. this Mac's service bookkeeping is cleared in one transaction: the
   *      edition_reader_state rows of service partitions ('artist:<id>:<service>';
   *      base 'artist:<id>' / org rows untouched), and this receiver's cursor,
   *      per-partition status and catch-up records.
   * The local streaming rows stay exactly as they are, so the next lease holder
   * publishes them as seq 1 on the new server.
   * -> { ok: true, cleared: [{ partition, appliedSeq }] } | { ok: false, code, message }
   */
  function resetForEmptyServer({ confirm = false } = {}) {
    return serial(async () => {
      if (confirm !== true) return { ok: false, code: 'E_SERVICE_RESET_UNCONFIRMED', message: 'the reset must be confirmed by the owner' };
      if (!enabled()) return { ok: false, code: 'E_SERVICE_EDITIONS_OFF', message: 'service editions are off' };
      const ctx = await context();
      if (!ctx) return { ok: false, code: 'E_IDENTITY_NO_SESSION', message: 'not signed in' };
      let heads;
      try {
        heads = await relay.rpc('edition_heads_since_v2', { p_org_id: ctx.orgId, p_since: null });
      } catch (e) {
        return { ok: false, code: codeOf(e) || 'E_EDITION_CHECK', message: e && e.message };
      }
      if (!Array.isArray(heads)) return { ok: false, code: 'E_EDITION_CHECK', message: 'the team server did not list its editions' };
      const live = heads.filter(isServiceHead);
      if (live.length) {
        return { ok: false, code: 'E_SERVICE_SERVER_NOT_EMPTY', message: `the team server already holds ${live.length} shared streaming partition(s); nothing was reset`, heads: live.length };
      }
      const db = deps.getDb();
      const rows = db.prepare('SELECT partition, applied_seq FROM edition_reader_state').all()
        .filter((r) => r && reg.parseServicePartition(r.partition));
      db.exec('BEGIN IMMEDIATE');
      try {
        const del = db.prepare('DELETE FROM edition_reader_state WHERE partition = ?');
        for (const r of rows) del.run(r.partition);
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
        return { ok: false, code: 'E_SERVICE_RESET_FAILED', message: e && e.message };
      }
      state = { orgId: String(ctx.orgId), cursor: null, lastCheckAt: null, lastError: null, partitions: {}, catchUps: {} };
      saveState(deps.statePath, state);
      return { ok: true, cleared: rows.map((r) => ({ partition: r.partition, appliedSeq: Number(r.applied_seq) })) };
    });
  }

  /** The remembered catch-up of one local service partition, or null. */
  function catchUpRecord(partition) {
    const r = state.catchUps && state.catchUps[partition];
    return r ? { ...r } : null;
  }

  /**
   * capture-lease status() hook: a run that ended since the last look (it may
   * have committed) triggers a check now instead of at the next 30-min tick.
   */
  function noteLeaseStatus(st) {
    const services = st && st.services && typeof st.services === 'object' ? st.services : {};
    let fresh = false;
    for (const s of reg.SERVICES) {
      const ended = services[s] && services[s].lastRun ? services[s].lastRun.endedAt : null;
      if (ended == null) continue;
      if (leaseSeen[s] !== undefined && leaseSeen[s] !== ended) fresh = true;
      leaseSeen[s] = ended;
    }
    if (fresh) { checkNow().catch(() => {}); return true; }
    return false;
  }

  function start() {
    if (timer) return;
    checkNow().catch(() => {});
    timer = setI(() => { checkNow().catch(() => {}); }, pollMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) { clearI(timer); timer = null; }
  }

  // For the UI (U8): one entry per server partition, plus byPartition keyed by
  // the local partition ('artist:<account id>:<service>'): last applied seq,
  // sender device, capturedAt (the sender's build time), committedAt, appliedAt,
  // lastError { code, message, seq, at }, waiting ('artist' | 'retry' | null).
  function status() {
    const out = JSON.parse(JSON.stringify(state));
    out.byPartition = {};
    for (const [pk, p] of Object.entries(out.partitions || {})) if (p && p.partition) out.byPartition[p.partition] = { serverPartition: pk, ...p };
    out.busy = busy > 0;
    return out;
  }

  /** Safety net: forget the set-aside head of a server key or local partition (see edition-receiver). */
  function clearSkip(partition) {
    let n = 0;
    if (Array.isArray(state.bundleSkips) && state.bundleSkips.length) {
      const kept = state.bundleSkips.filter((e) => !(e && (Object.prototype.hasOwnProperty.call(e.heads || {}, partition) || (Array.isArray(e.partitions) && e.partitions.includes(partition)) || e.partition === partition)));
      n += state.bundleSkips.length - kept.length;
      state.bundleSkips = kept;
    }
    for (const [pk, p] of Object.entries(state.partitions)) {
      if (!p || !p.skipHead) continue;
      if (pk !== partition && p.partition !== partition && p.skipHead.partition !== partition) continue;
      state.partitions[pk] = { ...p, skipHead: null };
      n += 1;
    }
    if (n) {
      state.cursor = null;
      try { saveState(deps.statePath, state); } catch (_) { /* status only */ }
    }
    return n;
  }

  return { start, stop, checkNow, catchUp, catchUpRecord, noteLeaseStatus, resetForEmptyServer, status, isBusy: () => busy > 0, bundleClaims, isHeld, clearSkip };
}

module.exports = { POLL_MS, createServiceReceiver, fetchServiceHead, peekManifest, codeOf, serverServicePartition, parseServerPartition, isServiceHead };
