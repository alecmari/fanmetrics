'use strict';

// PLAN-TEAM-SYNC §5.3 (unit U6): the SERVICE edition publisher. Runs on every
// role: whoever holds a capture lease shares what they captured.
//
// publishServiceCapture({ service, accountId, lease }) is the ONE entry point
// (U7 calls it after a local streaming import commits). `lease` is the U5
// capture lease manager (electron/team/capture-lease.js); everything below runs
// inside lease.runCommit, so a publish never happens outside a live lease, and
// idle/cap never end the run while it is in flight. Without a lease (or with
// SA_SERVICE_EDITIONS off) nothing is called.
//
// One publish of 'artist:<account>:<service>' (server 'artist:<artist uuid>:<service>'):
//   0. gate: the catch-up for THIS lease (service-receiver catchUp, run at
//      CAPTURE.OPEN) succeeded -> else E_SERVICE_NOT_CAUGHT_UP (review F2: if
//      the newest head could not be applied here - E_SERVICE_REF_CLASH,
//      E_SERVICE_NO_ARTIST, E_EDITION_COMPAT, E_EDITION_HEAD_MISMATCH... - the
//      capture is never shared, so N+2 can never overwrite an N+1 this Mac
//      lacks);
//   1. the server head N (edition_heads_since_v2); this Mac must hold N exactly
//      (the builder refuses E_SERVICE_NOT_CAUGHT_UP otherwise). It never catches
//      up HERE: an apply now would replace the rows just captured;
//   2. nothing new (local rows hash to the applied head) -> 'unchanged', no commit;
//   3. build seq N+1 (baseSeq N, lease id + fence, this device as sender),
//      journal it, upload <org>/<artist>/svc-<service>-<N+1>.sae (upsert off;
//      an object already holding these exact bytes is a resumed upload), sign
//      the exact bytes, service_edition_commit(base N, lease, fence);
//   4. record it here as the partition's applied head ('self' apply: refs and
//      edition_reader_state, rows untouched) and drop the journal.
// Retries are safe: a journalled entry is resumed (same bytes) only under the
// SAME lease id and fence; its exact replay is the server's replayed:true. An
// entry from another lease is dropped (no resume across leases, §3.6). A
// refusal that names the lease or the head (E_LEASE_LOST, E_LEASE_NOT_HOLDER,
// E_LEASE_ARTIST_FORBIDDEN, E_SERVICE_BASE_STALE, ...) drops the entry too and
// is surfaced with its code; it is never retried automatically.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const reg = require('./edition-tables');
const build = require('./edition-build');
const svcBuild = require('./service-edition-build');
const { applyServiceEdition } = require('./service-edition-apply');
const { signEdition } = require('./edition-signature');
const { codeOf, fetchServiceHead, serverServicePartition } = require('./service-receiver');
// U4: the shrink guard is the base publisher's (one fingerprints file, one intent store).
const { SHRINK_CODE, guardFor, takePublishAnyway, tableRows, ackTables } = require('./edition-publisher');

const BUCKET = 'editions';
// Refusals after which the journalled bytes can never land: drop them.
const FINAL_CODES = new Set([
  'E_LEASE_LOST', 'E_LEASE_NOT_HOLDER', 'E_LEASE_ARTIST_MISMATCH', 'E_LEASE_ARTIST_FORBIDDEN', 'E_LEASE_NONE', 'E_LEASE_CAP',
  'E_SERVICE_BASE_STALE', 'E_SERVICE_NOT_PERMITTED', 'E_SERVICE_OBJECT_TAKEN',
  'E_EDITION_OBJECT_REUSED', 'E_EDITION_SEQ_CONFLICT', 'E_EDITION_SEQ_STALE', 'E_EDITION_PATH_INVALID',
  'E_EDITION_PARTITION_INVALID', 'E_EDITION_TOO_LARGE', 'E_EDITION_NOT_ENTITLED', 'E_EDITION_ARTIST_UNKNOWN',
]);

function pubError(code, message, extra) {
  const err = new Error(message || code);
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

function safeName(partition) { return String(partition).replace(/[^A-Za-z0-9_-]/g, '_'); }

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * deps:
 *   relay          edition-relay interface
 *   getContext     async () => { signedIn, orgId, installId, deviceId }
 *   getSigningKey  async () => this device's signPrivPkcs8
 *   sourceDbPath   the live database file (opened read-only by the builder)
 *   getDb          () => the app's writable handle (self record)
 *   workDir        scratch + journal directory (userData/editions/service-out)
 *   receiver       the service receiver (catchUpRecord)
 *   enabled        optional () => bool (default SA_SERVICE_EDITIONS=1)
 *   clock { now }, log, buildServiceEdition + readerHead (test seams), onPublished(result)
 *   shrinkPolicy / fingerprintsPath / syncJournal / shrinkGuard   U4, as edition-publisher.js
 */
function createServicePublisher(deps = {}) {
  const relay = deps.relay;
  const clock = deps.clock || {};
  const now = typeof clock.now === 'function' ? clock.now : () => Date.now();
  const iso = () => new Date(now()).toISOString();
  const enabled = typeof deps.enabled === 'function' ? deps.enabled : () => build.serviceEditionsEnabled();
  const buildOne = typeof deps.buildServiceEdition === 'function' ? deps.buildServiceEdition : svcBuild.buildServiceEdition;
  const log = deps.log || { info() {}, warn() {}, error() {} };
  const pendingDir = path.join(deps.workDir, 'pending');
  const outDir = path.join(deps.workDir, 'build');
  const partitions = {}; // local partition -> UI status
  const inFlight = new Set();
  const guard = guardFor(deps, now);
  const shrinkWarnings = {}; // local partition -> the last shrink check that tripped (U4)

  function note(partition, patch) { partitions[partition] = { ...(partitions[partition] || {}), ...patch }; }

  // ---- journal (one entry per partition) ------------------------------------------
  const journalPath = (partition) => path.join(pendingDir, `${safeName(partition)}.json`);
  function readJournal(partition) {
    try {
      const e = JSON.parse(fs.readFileSync(journalPath(partition), 'utf8'));
      return e && e.partition === partition && fs.existsSync(e.file) ? e : null;
    } catch (_) { return null; }
  }
  function dropJournal(entry) {
    if (!entry) return;
    try { fs.rmSync(journalPath(entry.partition), { force: true }); } catch (_) { /* ignore */ }
    try { fs.rmSync(entry.file, { force: true }); } catch (_) { /* ignore */ }
  }
  function journal(result, extra) {
    fs.mkdirSync(pendingDir, { recursive: true });
    const file = path.join(pendingDir, `${safeName(result.partition)}.${result.seq}.sqlite.gz`);
    if (path.resolve(result.filePath) !== path.resolve(file)) fs.copyFileSync(result.filePath, file);
    try { if (path.resolve(result.filePath) !== path.resolve(file)) fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ }
    const m = result.manifest;
    const entry = {
      partition: result.partition, seq: result.seq, baseSeq: m.base_seq, sha256: result.sha256, sizeBytes: result.sizeBytes, file,
      contentHash: m.content_hash,
      meta: { format: m.format, writer_head: m.writer_head, built_at: m.built_at, as_of: m.as_of || {} },
      rows: tableRows(m.tables), // U4: remembered once committed
      uploaded: false,
      ...extra,
    };
    writeJsonAtomic(journalPath(entry.partition), entry);
    return entry;
  }

  // Never overwrite (upsert off). An object already there with these exact bytes
  // is an upload that landed before a crash or a lost reply.
  async function uploadOnce(objectPath, bytes, sha256) {
    try {
      await relay.storage.upload(BUCKET, objectPath, bytes, { upsert: false });
      return;
    } catch (upErr) {
      let existing = null;
      try { existing = await relay.storage.download(BUCKET, objectPath); } catch (_) { existing = null; }
      if (!Buffer.isBuffer(existing)) throw upErr;
      if (crypto.createHash('sha256').update(existing).digest('hex') === sha256) return;
      // Other bytes at an UNCOMMITTED seq: a holder whose lease died uploaded
      // and never committed (§3.6). The path is this lease's now; 0013's storage
      // rule admits only the live holder at head + 1 and keeps every committed
      // object (edition_log path) immutable, so the overwrite cannot touch
      // shared history. The caller only gets here for seq = head + 1.
      try {
        await relay.storage.upload(BUCKET, objectPath, bytes, { upsert: true });
        return;
      } catch (_) {
        throw pubError('E_SERVICE_OBJECT_TAKEN', `${objectPath} already holds other bytes`);
      }
    }
  }

  function lift(err) {
    const code = codeOf(err);
    if (code && err && err.code !== code) { err.relayCode = err.code; err.code = code; }
    return err;
  }

  async function commitEntry(entry, ctx, l) {
    const bytes = fs.readFileSync(entry.file);
    if (!entry.uploaded) {
      await uploadOnce(entry.objectPath, bytes, entry.sha256);
      entry.uploaded = true;
      writeJsonAtomic(journalPath(entry.partition), entry);
    }
    const signature = signEdition(bytes, await deps.getSigningKey());
    return relay.rpc('service_edition_commit', {
      p_org_id: ctx.orgId,
      p_install_id: ctx.installId,
      p_partition_key: entry.serverPartition,
      p_seq: entry.seq,
      p_base_seq: entry.baseSeq,
      p_object_path: entry.objectPath,
      p_sha256: entry.sha256,
      p_size_bytes: entry.sizeBytes,
      p_signature: signature,
      p_manifest_meta: entry.meta,
      p_lease_id: l.leaseId,
      p_fence: l.fence,
    });
  }

  // The commit landed: this Mac now holds that head (§1.9 self record).
  async function finalize(entry, committed, ctx, { replayed = false } = {}) {
    let selfRecord = null;
    try {
      const r = await applyServiceEdition(deps.getDb(), entry.file, {
        selfDeviceId: String(ctx.deviceId), expectedSha256: entry.sha256, now: iso(),
        ...(deps.readerHead ? { readerHead: deps.readerHead } : {}),
      });
      selfRecord = r.ok ? r.status : r.code;
      if (!r.ok) log.warn(`[service-publisher] ${entry.partition} seq ${entry.seq} shared, but not recorded here yet (${r.code}); the receiver records it on its next check`);
    } catch (e) {
      selfRecord = (e && e.code) || 'E_EDITION_APPLY';
    }
    if (guard && entry.rows) guard.remember(entry.partition, { seq: entry.seq, content_hash: entry.contentHash, tables: entry.rows });
    dropJournal(entry);
    const out = {
      ok: true, status: replayed || (committed && committed.replayed) ? 'replayed' : 'committed',
      partition: entry.partition, serverPartition: entry.serverPartition, seq: entry.seq, baseSeq: entry.baseSeq,
      sha256: entry.sha256, objectPath: entry.objectPath,
      committedAt: committed && committed.committed_at ? String(committed.committed_at) : iso(), selfRecord,
    };
    note(entry.partition, {
      state: 'shared', seq: entry.seq, sha256: entry.sha256, committedAt: out.committedAt, leaseId: entry.leaseId, fence: entry.fence,
      error: null, at: iso(),
    });
    return out;
  }

  function localHolds(db, partition, accountId, service) {
    let row = null;
    try { row = db.prepare('SELECT applied_seq, content_hash FROM edition_reader_state WHERE partition = ?').get(partition) || null; } catch (_) { row = null; }
    let hash = null;
    try { hash = svcBuild.servicePartitionHash(db, accountId, service); } catch (_) { hash = null; }
    return { row, hash };
  }

  async function underLease(l, { service, accountId }) {
    if (!l || l.service !== service) throw pubError('E_SERVICE_LEASE_MISMATCH', `the live lease is not for ${service}`);
    const ctx = await deps.getContext();
    if (!ctx || !ctx.signedIn || !ctx.orgId || !ctx.installId) throw pubError('E_IDENTITY_NO_SESSION', 'not signed in');
    if (!ctx.deviceId) throw pubError('E_SERVICE_NO_DEVICE', 'this computer\'s team device is not known yet');
    if (l.orgId && String(l.orgId) !== String(ctx.orgId)) throw pubError('E_SERVICE_LEASE_MISMATCH', 'the lease belongs to another team');
    const partition = reg.servicePartition(accountId, service);
    const serverPartition = serverServicePartition(l.artistId, service);
    const leaseKey = { leaseId: String(l.leaseId), fence: Number(l.fence) };

    // 0. catch-up gate (F2).
    const cu = deps.receiver && typeof deps.receiver.catchUpRecord === 'function' ? deps.receiver.catchUpRecord(partition) : null;
    if (!cu || cu.leaseId !== leaseKey.leaseId || cu.fence !== leaseKey.fence) {
      throw pubError('E_SERVICE_NOT_CAUGHT_UP', 'the latest team numbers were not fetched for this capture; nothing was shared');
    }
    if (!cu.ok) {
      throw pubError('E_SERVICE_NOT_CAUGHT_UP', `the latest team numbers could not be applied on this computer (${cu.code}); nothing was shared`, { cause: cu.code });
    }
    // §5.3b: a partition an owner's reorganisation still holds here (its bundle
    // is not fully available yet) is never published over.
    if (deps.receiver && typeof deps.receiver.isHeld === 'function' && await deps.receiver.isHeld(partition, serverPartition)) {
      throw pubError('E_SERVICE_BUNDLE_HELD', 'an owner’s reorganisation of this artist has not fully arrived on this computer yet; nothing was shared');
    }

    // A journal entry from another lease never resumes (§3.6).
    let pending = readJournal(partition);
    if (pending && (pending.leaseId !== leaseKey.leaseId || pending.fence !== leaseKey.fence || pending.serverPartition !== serverPartition)) {
      dropJournal(pending);
      pending = null;
    }

    // 1. the server head.
    let head;
    try { head = await fetchServiceHead(relay, ctx.orgId, serverPartition); } catch (e) { throw lift(e); }
    const headSeq = head ? Number(head.seq) : 0;

    if (pending) {
      if (head && headSeq === pending.seq && head.sha256 === pending.sha256) {
        const res = await finalize(pending, { committed_at: head.committed_at, replayed: true }, ctx, { replayed: true });
        return res;
      }
      if (pending.seq === headSeq + 1 && pending.baseSeq === headSeq) {
        try {
          const committed = await commitEntry(pending, ctx, leaseKey);
          const res = await finalize(pending, committed, ctx);
          // Anything imported after the journalled build goes out as the next seq.
          const more = await freshPublish({ ctx, l: leaseKey, service, accountId, partition, serverPartition, headSeq: pending.seq, artistId: l.artistId });
          return more && more.status !== 'unchanged' ? { ...more, previous: res } : res;
        } catch (e) {
          lift(e);
          if (FINAL_CODES.has(e.code)) dropJournal(pending);
          throw e;
        }
      }
      dropJournal(pending);
    }
    return freshPublish({ ctx, l: leaseKey, service, accountId, partition, serverPartition, headSeq, artistId: l.artistId });
  }

  async function freshPublish({ ctx, l, service, accountId, partition, serverPartition, headSeq, artistId }) {
    const db = deps.getDb();
    const { row, hash } = localHolds(db, partition, accountId, service);
    // 2. nothing new since the head this Mac holds.
    if (hash && row && Number(row.applied_seq) === headSeq && row.content_hash === hash.content_hash) {
      note(partition, { state: 'unchanged', seq: headSeq, error: null, at: iso() });
      return { ok: true, status: 'unchanged', partition, serverPartition, seq: headSeq };
    }
    if (hash && headSeq === 0 && !row && Object.values(hash.tables).every((t) => t.rows === 0)) {
      note(partition, { state: 'unchanged', seq: 0, error: null, at: iso() });
      return { ok: true, status: 'unchanged', partition, serverPartition, seq: 0 };
    }
    // The head moved past what this Mac holds after its catch-up (only another
    // lease can do that: this one was lost). Never built over (§3.6).
    if (row && Number(row.applied_seq) < headSeq) {
      throw pubError('E_SERVICE_BASE_STALE', `someone shared newer ${service} numbers (seq ${headSeq}) after this capture started; nothing was shared`, { headSeq, localHead: Number(row.applied_seq) });
    }
    // 3. build N+1 on N (the builder refuses unless this Mac holds N).
    let result;
    const buildArgs = {
      sourceDbPath: deps.sourceDbPath, accountId, service, seq: headSeq + 1, baseSeq: headSeq,
      lease: { leaseId: l.leaseId, fence: l.fence }, senderDeviceId: String(ctx.deviceId), outDir, now: iso(),
    };
    try {
      result = buildOne(buildArgs);
    } catch (e) {
      throw pubError(e.code || 'E_EDITION_BUILD', e.message, e.localHead !== undefined ? { localHead: e.localHead, headSeq } : undefined);
    }
    // U4: the shrink guard, between the build and the journal. Integrator
    // (verifier): a fault in the check itself never fails the publish; only
    // its own refusal (enforce mode) or a failed "publish anyway" rebuild stops it.
    if (guard) {
      try {
        result = guardBuilt(partition, result, buildArgs);
      } catch (e) {
        if (e && e.publishStop) throw e;
        try { log.warn(`[service-publisher] ${partition}: the shrink check could not run (${(e && e.message) || e}); shared as built`); } catch (_) { /* ignore */ }
      }
    }
    const entry = journal(result, {
      serverPartition, leaseId: l.leaseId, fence: l.fence,
      objectPath: `${ctx.orgId}/${artistId}/svc-${service}-${result.seq}.sae`,
    });
    try {
      const committed = await commitEntry(entry, ctx, l);
      return await finalize(entry, committed, ctx);
    } catch (e) {
      lift(e);
      if (FINAL_CODES.has(e.code)) dropJournal(entry);
      throw e;
    }
  }

  // A bookkeeping step of the shrink check (its record, its warning) never
  // decides whether the build is shared.
  function quiet(fn) { try { fn(); } catch (_) { /* best effort */ } }

  // U4: as edition-publisher guardBuilt. Throws SHRINK_CODE (enforce mode, no
  // publish-anyway intent); otherwise the build to publish (a rebuild with the
  // shrink_ack when the person chose "publish anyway").
  function guardBuilt(partition, result, buildArgs) {
    const anyway = takePublishAnyway(partition);
    const verdict = guard.check(partition, tableRows(result.manifest && result.manifest.tables), 'artist');
    if (!verdict || verdict.verdict !== 'shrink') { delete shrinkWarnings[partition]; return result; }
    if (anyway) {
      let acked;
      try {
        acked = buildOne({ ...buildArgs, shrinkAck: { reason: 'publish_anyway', at: anyway, tables: ackTables(verdict) } });
      } catch (e) {
        throw Object.assign(pubError(e.code || 'E_EDITION_BUILD', e.message), { publishStop: true });
      }
      try { if (path.resolve(acked.filePath) !== path.resolve(result.filePath)) fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ }
      quiet(() => guard.note(partition, acked.seq, verdict, { acked: true }));
      quiet(() => { shrinkWarnings[partition] = guard.warning(partition, acked.seq, verdict, { acked: true }); });
      return acked;
    }
    if (verdict.block) {
      try { fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ }
      quiet(() => guard.note(partition, result.seq, verdict, { blocked: true }));
      quiet(() => { shrinkWarnings[partition] = guard.warning(partition, result.seq, verdict, { blocked: true }); });
      quiet(() => note(partition, { state: 'not_shared', error: { code: SHRINK_CODE, message: 'held back by the shrink check', at: iso() }, at: iso() }));
      throw Object.assign(pubError(SHRINK_CODE, `${partition}: ${verdict.lost} rows fewer than the last share (${verdict.pct}%); not shared`, { lost: verdict.lost, pct: verdict.pct }), { publishStop: true });
    }
    quiet(() => guard.note(partition, result.seq, verdict, {}));
    quiet(() => { shrinkWarnings[partition] = guard.warning(partition, result.seq, verdict, {}); });
    try { log.warn(`[service-publisher] ${partition}: ${verdict.lost} rows fewer than the last share (${verdict.pct}%); shared anyway (warn mode)`); } catch (_) { /* ignore */ }
    return result;
  }

  /**
   * U7's entry point. -> { ok: true, status: 'committed' | 'replayed' | 'unchanged', partition,
   *   serverPartition, seq, ... } | { ok: false, code, message }
   * Codes (review F1: a caller retries transient ones, then undoes its write):
   *   E_SERVICE_EDITIONS_OFF, E_SERVICE_NO_LEASE, E_SERVICE_NOT_CAUGHT_UP, E_SERVICE_BASE_STALE,
   *   E_LEASE_LOST / E_LEASE_NONE / E_LEASE_CAP / E_LEASE_ENDING (lease manager),
   *   E_RELAY_OFFLINE / E_RELAY_PAUSED (transient: the journal is resumed by the next call
   *   under the same lease).
   */
  // `inCommit`: the caller is ALREADY inside lease.runCommit and passes the
  // commit context it was given ({ orgId, service, artistId, leaseId, fence }).
  async function publishServiceCapture({ service, accountId, lease, inCommit = false } = {}) {
    if (!enabled()) return { ok: false, code: 'E_SERVICE_EDITIONS_OFF', message: 'service editions are off' };
    if (!reg.SERVICES.includes(service) || typeof accountId !== 'string' || !accountId || accountId.includes(':')) {
      return { ok: false, code: 'E_EDITION_ARGS', message: 'service and accountId are required' };
    }
    if (inCommit && lease && typeof lease.runCommit !== 'function') {
      if (!lease.leaseId || !Number.isFinite(Number(lease.fence)) || !lease.artistId) return { ok: false, code: 'E_SERVICE_NO_LEASE', message: 'no capture lease' };
      const ctxLease = { orgId: lease.orgId, service: lease.service, artistId: lease.artistId, leaseId: lease.leaseId, fence: Number(lease.fence) };
      const ctxAccount = lease.accountId || null;
      lease = { current: () => ({ ...ctxLease, accountId: ctxAccount }), runCommit: async (fn) => {
        try { return { ok: true, value: await fn(ctxLease) }; } catch (e) { return { ok: false, code: codeOf(e) || 'E_SERVICE_PUBLISH', error: e && e.message }; }
      } };
    }
    if (!lease || typeof lease.runCommit !== 'function') return { ok: false, code: 'E_SERVICE_NO_LEASE', message: 'no capture lease' };
    const cur = typeof lease.current === 'function' ? lease.current() : null;
    if (cur && cur.accountId && cur.accountId !== accountId) return { ok: false, code: 'E_SERVICE_LEASE_MISMATCH', message: 'the live lease is for another artist' };
    const partition = reg.servicePartition(accountId, service);
    if (inFlight.has(partition)) return { ok: false, code: 'E_SERVICE_BUSY', message: 'a publish of this partition is already running' };
    inFlight.add(partition);
    note(partition, { state: 'publishing', at: iso() });
    try {
      // Review 6 F3: never while an owner bundle covering this partition runs here.
      const gate = deps.publishGate === null ? null : (deps.publishGate || require('../../team/publish-gate').defaultGate());
      const go = () => lease.runCommit((l) => underLease(l, { service, accountId }));
      const r = gate ? await gate.publish([partition], go) : await go();
      if (r && r.ok) {
        if (typeof deps.onPublished === 'function') { try { deps.onPublished(r.value); } catch (_) { /* ignore */ } }
        return r.value;
      }
      const code = (r && r.code) || 'E_SERVICE_PUBLISH';
      const message = (r && (r.error || r.message)) || code;
      note(partition, { state: 'not_shared', error: { code, message, at: iso() }, at: iso(), pending: !!readJournal(partition) });
      return { ok: false, code, message, partition };
    } finally {
      inFlight.delete(partition);
    }
  }

  /**
   * Review F1: before a caller undoes a write whose publish failed, ask the
   * server whether the journalled commit landed after all (its answer lost).
   * Read-only on the server. -> { landed: true, result } (recorded here as the
   * applied head) | { landed: false } (nothing journalled, or the head is not
   * ours) | { landed: null } (the server could not be asked).
   */
  async function checkLanded({ service, accountId } = {}) {
    if (!reg.SERVICES.includes(service) || typeof accountId !== 'string' || !accountId) return { landed: false };
    const partition = reg.servicePartition(accountId, service);
    const pending = readJournal(partition);
    if (!pending) return { landed: false };
    let ctx;
    try { ctx = await deps.getContext(); } catch (_) { ctx = null; }
    if (!ctx || !ctx.signedIn || !ctx.orgId) return { landed: null };
    let head;
    try { head = await fetchServiceHead(relay, ctx.orgId, pending.serverPartition); } catch (_) { return { landed: null }; }
    if (head && Number(head.seq) === Number(pending.seq) && head.sha256 === pending.sha256) {
      const result = await finalize(pending, { committed_at: head.committed_at, replayed: true }, ctx, { replayed: true });
      if (typeof deps.onPublished === 'function') { try { deps.onPublished(result); } catch (_) { /* ignore */ } }
      return { landed: true, result };
    }
    return { landed: false };
  }

  // For the UI (U8): local partition -> { state: 'publishing' | 'shared' | 'unchanged' |
  //   'not_shared', seq, committedAt, error { code, message, at }, pending }.
  function status() {
    return { partitions: JSON.parse(JSON.stringify(partitions)), shrinkWarnings: JSON.parse(JSON.stringify(shrinkWarnings)) };
  }

  return { publishServiceCapture, checkLanded, status };
}

module.exports = { createServicePublisher, FINAL_CODES };
