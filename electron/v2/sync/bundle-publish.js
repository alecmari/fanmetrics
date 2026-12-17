'use strict';

// PLAN-TEAM-SYNC §5.3b item 2: the server side of an owner tool's BUNDLE, as
// the owner's Mac sends it. team/bundle-run decides WHEN (leases, catch-up,
// snapshot, the tool, the journal); this module does the edition work:
//
//   build({ changeId, accounts: [{ accountId, artistId }], services, leases, prevSeqs, source })
//     every affected edition, built from `source` ({ dbPath, db, accounts }: the
//     owner tool's private working copy, team/bundle-run) or else the live
//     database: one BASE edition
//     per artist ('artist:<uuid>', seq above both its head and any seq tried
//     before, so an uncommitted object is never reused with other bytes) and
//     one SERVICE edition per (artist x service) whose rows differ from the
//     head this Mac holds ('artist:<uuid>:<service>', seq = head + 1, with the
//     reorganise lease id + fence). Every object is uploaded (never committed
//     here) and signed. -> { heads: [head row for bundle_commit], built: [...] }
//   commit({ changeId, tool, label, heads }) -> ONE bundle_commit
//     { ok: true, replayed } | { ok: false, code, message, unknown }
//   status(changeId) -> bundle_commit_status { ok: true, state: 'committed' | 'cancelled' | 'missing', heads? }
//     ('missing' is not final: a request still on the wire may land later)
//   cancel(changeId) -> bundle_cancel { ok: true, state: 'committed' | 'cancelled', heads? }
//     the only final answer (review 5 F1): 'cancelled' means no bundle_commit
//     of this change id can ever land, so the owner's Mac may undo it.
//   heads() -> Map(partition_key -> current head)   (the CAS check of a retry)
//   recordLanded(built) -> this Mac records what it built as the applied heads
//     (base: recordBuiltEdition, so its next ordinary edition goes above;
//     service: the 'self' apply, rows untouched), so its own receiver treats
//     the bundle as its own and never applies it over local rows.
//   discard(changeId) -> drop the local build files.
//   hashes(built, source?) -> what each built partition holds now (live by default)
//   applyCommitted(built) -> the committed service editions into the live
//     database through the receiver path (bundle-apply), one transaction.
//
// `unknown` is true when the outcome could not be learned (no answer, a paused
// project, a 5xx): the call may or may not have landed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const build = require('./edition-build');
const svcBuild = require('./service-edition-build');
const { applyServiceEdition } = require('./service-edition-apply');
const { signEdition } = require('./edition-signature');
// U4: the shrink guard is the base publisher's (one fingerprints file, one intent store).
const { SHRINK_CODE, guardFor, takePublishAnyway, tableRows, ackTables } = require('./edition-publisher');

const BUCKET = 'editions';
const TOKEN_RE = /\b(E_(?:BUNDLE|LEASE|SERVICE|EDITION|IDENTITY|DEVICE)_[A-Z_]+)\b/;
const TRANSPORT = new Set(['E_RELAY_OFFLINE', 'E_RELAY_PAUSED', 'E_RELAY_UNREADABLE', 'E_RELAY_TIMEOUT']);

function codeOf(err) {
  if (!err) return null;
  const code = typeof err.code === 'string' ? err.code : null;
  const m = TOKEN_RE.exec(String(err.message || ''));
  if (m && (!code || code === 'E_RELAY_HTTP' || code === 'E_RELAY_UNREADABLE')) return m[1];
  return code || (m ? m[1] : null);
}

/** A failed relay call -> { ok: false, code, message, unknown }. */
function failure(err) {
  const code = codeOf(err) || 'E_RELAY_OFFLINE';
  const status = Number(err && err.status);
  const unknown = TRANSPORT.has(code) || (code === 'E_RELAY_HTTP' && (!Number.isFinite(status) || status >= 500));
  return { ok: false, code, message: (err && err.message) || code, unknown };
}

function bundleError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

/**
 * deps:
 *   relay, getContext (async () => { signedIn, orgId, installId, deviceId }),
 *   getSigningKey, sourceDbPath, getDb, workDir,
 *   buildBase   optional (opts) => buildEdition result (the sync service's own builder)
 *   baseOpts    optional () => extra base build options (accounts, settings, coverDir)
 *   quiesce     optional async () => resolves when no ordinary base publish is running
 *   now         optional () => ms
 *   shrinkPolicy / fingerprintsPath / syncJournal / shrinkGuard   U4, as edition-publisher.js
 */
function createBundlePublisher(deps = {}) {
  const relay = deps.relay;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const iso = () => new Date(now()).toISOString();
  const buildBase = typeof deps.buildBase === 'function' ? deps.buildBase : build.buildEdition;
  const guard = guardFor(deps, now);
  let lastShrink = null; // U4: the last bundle shrink check that tripped (status)

  // U4: an owner tool moves rows BETWEEN artists, so a bundle is checked for
  // conservation: every table's rows summed over all of its partitions (base
  // and service) against the copies this Mac last published. Read before
  // anything is built. -> { ack } (publish; ack = the shrink_ack or null)
  // or throws SHRINK_CODE (enforce mode, no publish-anyway intent for
  // 'bundle:<change id>' or one of its base partitions).
  function conservation(changeId, db, accounts, services) {
    if (!guard) return { ack: null };
    const fp = require('./sync-fingerprint');
    const reg = require('./edition-tables');
    const after = {};
    for (const { accountId } of accounts) {
      const p = build.artistPartition(accountId);
      after[p] = fp.partitionCounts(db, 'main', p);
      for (const service of services) {
        const sp = reg.servicePartition(accountId, service);
        after[sp] = tableRows(svcBuild.servicePartitionHash(db, accountId, service).tables);
      }
    }
    const parts = Object.keys(after);
    const intents = [`bundle:${changeId}`, ...accounts.map((a) => build.artistPartition(a.accountId))];
    const verdict = guard.checkSum(parts, after);
    if (!verdict || verdict.verdict !== 'shrink') {
      lastShrink = null;
      return { ack: null };
    }
    const anyway = intents.map((k) => takePublishAnyway(k)).find(Boolean) || null;
    const label = `bundle:${changeId}`;
    // Its record and warning are bookkeeping: they never decide the publish.
    const quiet = (fn) => { try { fn(); } catch (_) { /* best effort */ } };
    if (anyway) {
      quiet(() => guard.note(label, null, verdict, { acked: true, bundle: changeId }));
      quiet(() => { lastShrink = { ...guard.warning(label, null, verdict, { acked: true }), partitions: parts }; });
      return { ack: { reason: 'publish_anyway', at: anyway, tables: ackTables(verdict) } };
    }
    if (verdict.block) {
      quiet(() => guard.note(label, null, verdict, { blocked: true, bundle: changeId }));
      quiet(() => { lastShrink = { ...guard.warning(label, null, verdict, { blocked: true }), partitions: parts }; });
      const e = bundleError(SHRINK_CODE, `the change would leave ${verdict.lost} rows fewer across its artists than the last share (${verdict.pct}%); nothing was shared`);
      e.lost = verdict.lost;
      e.pct = verdict.pct;
      e.publishStop = true;
      throw e;
    }
    quiet(() => guard.note(label, null, verdict, { bundle: changeId }));
    quiet(() => { lastShrink = { ...guard.warning(label, null, verdict, {}), partitions: parts }; });
    return { ack: null, warning: lastShrink };
  }

  // After recordLanded: what each partition now holds is the last published copy.
  function rememberBuilt(built) {
    if (!guard) return;
    for (const b of built || []) if (b && b.rows) guard.remember(b.partition, { seq: b.seq, content_hash: b.kind === 'base' ? (b.manifest && b.manifest.content_hash) : b.contentHash, tables: b.rows });
  }

  async function context() {
    const c = typeof deps.getContext === 'function' ? await deps.getContext() : null;
    if (!c || !c.signedIn || !c.orgId || !c.installId) throw bundleError('E_RELAY_OFFLINE', 'not signed in to the team');
    return c;
  }

  async function heads() {
    try {
      const c = await context();
      const rows = await relay.rpc('edition_heads_since_v2', { p_org_id: c.orgId, p_since: null });
      const map = new Map();
      for (const h of Array.isArray(rows) ? rows : []) if (h && typeof h.partition_key === 'string') map.set(h.partition_key, h);
      return { ok: true, heads: map };
    } catch (err) { return failure(err); }
  }

  // Never overwrite a committed object. Same bytes: an earlier upload of this
  // very edition. Other bytes at an uncommitted path: `retake` decides.
  async function upload(objectPath, bytes, sha256, { overwrite = false } = {}) {
    try {
      await relay.storage.upload(BUCKET, objectPath, bytes, { upsert: false });
      return true;
    } catch (upErr) {
      let existing = null;
      try { existing = await relay.storage.download(BUCKET, objectPath); } catch (_) { existing = null; }
      if (!Buffer.isBuffer(existing)) throw upErr;
      if (crypto.createHash('sha256').update(existing).digest('hex') === sha256) return true;
      if (!overwrite) return false;
      // A service path at head + 1 that an earlier, never-committed attempt
      // used: 0013's storage rule admits only the live lease holder there.
      await relay.storage.upload(BUCKET, objectPath, bytes, { upsert: true });
      return true;
    }
  }

  function keep(dir, result) {
    fs.mkdirSync(dir, { recursive: true });
    // The sha is in the name: a rebuild after an unknown commit never overwrites
    // the file of an earlier attempt that may still land (review 5 F1).
    const tag = typeof result.sha256 === 'string' ? `.${result.sha256.slice(0, 16)}` : '';
    const file = path.join(dir, `${String(result.partition).replace(/[^A-Za-z0-9_-]/g, '_')}.${result.seq}${tag}.sae`);
    if (path.resolve(result.filePath) !== path.resolve(file)) {
      fs.copyFileSync(result.filePath, file);
      try { fs.rmSync(result.filePath, { force: true }); } catch (_) { /* ignore */ }
    }
    return file;
  }

  function serviceUnchanged(db, accountId, service, headSeq) {
    const partition = require('./edition-tables').servicePartition(accountId, service);
    let row = null;
    try { row = db.prepare('SELECT applied_seq, content_hash FROM edition_reader_state WHERE partition = ?').get(partition) || null; } catch (_) { row = null; }
    const hash = svcBuild.servicePartitionHash(db, accountId, service);
    if (row && Number(row.applied_seq) === headSeq && row.content_hash === hash.content_hash) return true;
    if (!row && headSeq === 0 && Object.values(hash.tables).every((t) => t.rows === 0)) return true;
    return false;
  }

  /**
   * Build + upload every affected edition. Throws a typed error (nothing
   * committed; uploaded objects are uncommitted and harmless).
   */
  async function buildBundle({ changeId, accounts = [], services = [], leases = {}, prevSeqs = {}, source = null } = {}) {
    if (typeof deps.quiesce === 'function') { try { await deps.quiesce(); } catch (_) { /* the hold still keeps it out */ } }
    const c = await context();
    if (!c.deviceId) throw bundleError('E_SERVICE_NO_DEVICE', 'this computer’s team device is not known yet');
    const hs = await heads();
    if (!hs.ok) throw bundleError(hs.code, hs.message);
    const key = await deps.getSigningKey();
    const src = source && typeof source === 'object' ? source : {};
    const db = src.db || deps.getDb();
    const sourceDbPath = src.dbPath || deps.sourceDbPath;
    const dir = path.join(deps.workDir, String(changeId));
    const out = { heads: [], built: [] };
    const extra = { ...(typeof deps.baseOpts === 'function' ? (deps.baseOpts() || {}) : {}), ...(src.accounts ? { accounts: src.accounts } : {}) };
    // U4: conservation across the whole bundle, before anything is built.
    // Integrator (verifier): a fault in the check itself never fails the
    // publish; only its own refusal (enforce mode) stops it.
    let shrink = { ack: null };
    try {
      shrink = conservation(changeId, db, accounts, services) || { ack: null };
    } catch (e) {
      if (e && e.publishStop) throw e;
      try { if (deps.log && typeof deps.log.warn === 'function') deps.log.warn(`[bundle-publish] ${changeId}: the shrink check could not run (${(e && e.message) || e}); shared as built`); } catch (_) { /* ignore */ }
    }
    if (shrink.ack) extra.shrinkAck = shrink.ack;
    if (shrink.warning) out.shrink = shrink.warning;
    for (const { accountId, artistId } of accounts) {
      // 1. the artist's base edition.
      const pk = `artist:${artistId}`;
      const cur = hs.heads.get(pk);
      const headSeq = cur ? Number(cur.seq) : 0;
      let floor = Math.max(headSeq, Number(prevSeqs[pk]) || 0) + 1;
      let placed = null;
      for (let tries = 0; tries < 4 && !placed; tries += 1) {
        const r = buildBase({
          ...extra, sourceDbPath, partition: build.artistPartition(accountId),
          outDir: path.join(dir, 'tmp'), force: true, minSeq: floor,
        });
        const file = keep(dir, r);
        const bytes = fs.readFileSync(file);
        const objectPath = `${c.orgId}/${artistId}/${r.seq}.sae`;
        if (await upload(objectPath, bytes, r.sha256)) {
          placed = { r, file, bytes, objectPath };
        } else {
          try { fs.rmSync(file, { force: true }); } catch (_) { /* ignore */ }
          floor = r.seq + 1;
        }
      }
      if (!placed) throw bundleError('E_EDITION_SEQ_CONFLICT', `${pk}: no free edition number`);
      const { r, file, bytes, objectPath } = placed;
      const meta = { format: r.manifest.format, writer_head: r.manifest.writer_head, built_at: r.manifest.built_at, as_of: r.manifest.as_of || {} };
      out.heads.push({
        partition_key: pk, seq: r.seq, base_seq: headSeq, object_path: objectPath, sha256: r.sha256,
        size_bytes: r.sizeBytes, signature: signEdition(bytes, key), manifest_meta: meta,
      });
      out.built.push({
        kind: 'base', partition: r.partition, serverPartition: pk, seq: r.seq, sha256: r.sha256, sizeBytes: r.sizeBytes, file,
        manifest: { ...meta, content_hash: r.manifest.content_hash }, rows: tableRows(r.manifest.tables),
      });
      // 2. each service partition whose rows differ from the head this Mac holds.
      for (const service of services) {
        const l = leases[service];
        if (!l || !l.leaseId) throw bundleError('E_LEASE_NONE', `no ${service} lease`);
        const spk = `artist:${artistId}:${service}`;
        const sh = hs.heads.get(spk);
        const sSeq = sh ? Number(sh.seq) : 0;
        if (serviceUnchanged(db, accountId, service, sSeq)) continue;
        const sr = svcBuild.buildServiceEdition({
          sourceDbPath, accountId, service, seq: sSeq + 1, baseSeq: sSeq,
          lease: { leaseId: String(l.leaseId), fence: Number(l.fence) }, senderDeviceId: String(c.deviceId),
          outDir: path.join(dir, 'tmp'), now: iso(), ...(shrink.ack ? { shrinkAck: shrink.ack } : {}),
        });
        const sfile = keep(dir, sr);
        const sbytes = fs.readFileSync(sfile);
        const sPath = `${c.orgId}/${artistId}/svc-${service}-${sr.seq}.sae`;
        await upload(sPath, sbytes, sr.sha256, { overwrite: true });
        out.heads.push({
          partition_key: spk, seq: sr.seq, base_seq: sSeq, object_path: sPath, sha256: sr.sha256, size_bytes: sr.sizeBytes,
          signature: signEdition(sbytes, key),
          manifest_meta: { format: sr.manifest.format, writer_head: sr.manifest.writer_head, built_at: sr.manifest.built_at },
          lease_id: String(l.leaseId), fence: Number(l.fence),
        });
        out.built.push({
          kind: 'service', partition: sr.partition, serverPartition: spk, seq: sr.seq, sha256: sr.sha256, sizeBytes: sr.sizeBytes, file: sfile,
          contentHash: svcBuild.servicePartitionHash(db, accountId, service).content_hash, rows: tableRows(sr.manifest.tables),
        });
      }
    }
    try { fs.rmSync(path.join(dir, 'tmp'), { recursive: true, force: true }); } catch (_) { /* ignore */ }
    return out;
  }

  async function commit({ changeId, tool, label, heads: list }) {
    try {
      const c = await context();
      const v = await relay.rpc('bundle_commit', {
        p_org_id: c.orgId, p_install_id: c.installId, p_change_id: changeId,
        p_tool: tool, p_label: String(label || '').slice(0, 160), p_heads: list,
      });
      return { ok: true, replayed: !!(v && v.replayed === true), committedAt: v && v.committed_at ? String(v.committed_at) : null };
    } catch (err) { return failure(err); }
  }

  function answer(v, states) {
    const state = v && states.includes(v.state) ? v.state : null;
    if (!state) return { ok: false, code: 'E_RELAY_UNREADABLE', message: 'unreadable answer', unknown: true };
    return { ok: true, state, heads: Array.isArray(v.heads) ? v.heads : null };
  }

  async function status(changeId) {
    try {
      const c = await context();
      const v = await relay.rpc('bundle_commit_status', { p_org_id: c.orgId, p_install_id: c.installId, p_change_id: changeId });
      return answer(v, ['committed', 'cancelled', 'missing']);
    } catch (err) { return failure(err); }
  }

  async function cancel(changeId) {
    try {
      const c = await context();
      const v = await relay.rpc('bundle_cancel', { p_org_id: c.orgId, p_install_id: c.installId, p_change_id: changeId });
      return answer(v, ['committed', 'cancelled']);
    } catch (err) { return failure(err); }
  }

  /** Record what this Mac built as the heads it holds. -> { ok, errors: [] } (never throws). */
  async function recordLanded(built = []) {
    const errors = [];
    let c = null;
    try { c = await context(); } catch (_) { c = null; }
    const db = deps.getDb();
    for (const b of built) {
      try {
        if (b.kind === 'base') {
          build.recordBuiltEdition(db, { partition: b.partition, seq: b.seq, sha256: b.sha256, sizeBytes: b.sizeBytes, manifest: b.manifest });
        } else {
          const r = await applyServiceEdition(db, b.file, { selfDeviceId: String((c && c.deviceId) || ''), expectedSha256: b.sha256, now: iso() });
          if (!r.ok) errors.push({ partition: b.partition, code: r.code });
        }
      } catch (e) {
        errors.push({ partition: b.partition, code: (e && e.code) || 'E_EDITION_APPLY' });
      }
    }
    try { rememberBuilt(built); } catch (_) { /* best effort */ }
    return { ok: errors.length === 0, errors };
  }

  /**
   * Server first (§5.3b): the content hash each `built` partition has NOW in
   * the live database (or `source`), to compare with what was committed (a
   * base build's manifest content_hash, a service build's contentHash).
   * -> [{ partition, kind, want, have }] (have null when it cannot be read).
   */
  function hashes(built = [], source = null) {
    const src = source && typeof source === 'object' ? source : {};
    const db = src.db || deps.getDb();
    const sourceDbPath = src.dbPath || deps.sourceDbPath;
    const extra = { ...(typeof deps.baseOpts === 'function' ? (deps.baseOpts() || {}) : {}), ...(src.accounts ? { accounts: src.accounts } : {}) };
    const reg = require('./edition-tables');
    return (built || []).map((b) => {
      let have = null;
      try {
        if (b.kind === 'base') have = build.partitionContentHash({ ...extra, sourceDbPath, partition: b.partition }).content_hash;
        else {
          const sp = reg.parseServicePartition(b.partition);
          have = sp ? svcBuild.servicePartitionHash(db, sp.accountId, sp.service).content_hash : null;
        }
      } catch (_) { have = null; }
      const want = b.kind === 'base' ? (b.manifest && b.manifest.content_hash) || null : b.contentHash || null;
      return { partition: b.partition, kind: b.kind, want, have };
    });
  }

  /**
   * Server first (§5.3b): put the committed SERVICE editions of `built` into
   * the live database through the receiver path (bundle-apply: one
   * transaction, or nothing). -> { ok, code?, message? }
   */
  async function applyCommitted(built = []) {
    const { applyBundle } = require('./bundle-apply');
    const items = [];
    for (const b of built || []) {
      if (b.kind !== 'service') continue;
      let bytes;
      try { bytes = fs.readFileSync(b.file); } catch (e) { return { ok: false, code: 'E_EDITION_FILE', message: e.message }; }
      items.push({ key: b.partition, kind: 'service', bytes, expectedSha256: b.sha256, opts: { now: iso() } });
    }
    if (!items.length) return { ok: true };
    try {
      const r = await applyBundle(deps.getDb(), items, { now: iso() });
      return r && r.ok ? { ok: true } : { ok: false, code: (r && r.code) || 'E_EDITION_APPLY', message: r && r.message };
    } catch (e) { return { ok: false, code: (e && e.code) || 'E_EDITION_APPLY', message: e && e.message }; }
  }

  function discard(changeId) {
    try { fs.rmSync(path.join(deps.workDir, String(changeId)), { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  // U4: the last bundle shrink check that tripped (null after a clean one).
  function shrinkStatus() { return lastShrink ? JSON.parse(JSON.stringify(lastShrink)) : null; }

  return Object.freeze({ build: buildBundle, commit, status, cancel, heads, recordLanded, discard, hashes, applyCommitted, shrinkStatus });
}

module.exports = { createBundlePublisher, codeOf, failure };
