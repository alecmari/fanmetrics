'use strict';

// electron/v2/sync/crosscheck.js — release 18 sync safety net, lane H2: the
// daily row-count cross-check between this Mac and the rest of the team.
//
// Once per LOCAL day (maybeDaily, from the heartbeat tick) and on demand
// (SYNC.CROSSCHECK { force:true }):
//   1. crosscheck-worker.js computes this Mac's per-partition rows in a worker
//      thread on its own read-only connection: { role, seq, content_hash,
//      hold_at_apply, hold_now, counts } (counts and hashes only, never a value);
//   2. the local partitions are named by their server keys (a writer matches
//      edition_writer_state.file_sha256 against edition_heads_since; a reader
//      takes the receiver's own serverKey -> localPartition map);
//   3. sync_counts_report posts them (E_XCHECK_THROTTLED: the server already has
//      today's report; the cross-check is still read);
//   4. sync_crosscheck answers one verdict per partition, cached to
//      <userData>/editions/crosscheck.json for SYNC.CROSSCHECK.
// Signed out, or standing 'off': nothing is computed or posted.
// Never throws; every failure is a typed { ok:false, code }.

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'crosscheck.json';
const WORKER_TIMEOUT_MS = 120 * 1000;
const MAX_ROWS = 600;
const SERVER_KEY_RE = /^(org|artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:(spotify|apple|amazon|pandora|pitches))?)$/;
const VERDICTS = Object.freeze(['match', 'behind', 'count_drift', 'hash_drift', 'local_change', 'missing']);

function localDay(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Run crosscheck-worker.js in a worker thread. → the worker's message, or { ok:false, code }. */
function runCrosscheckWorker(workerData, { timeoutMs = WORKER_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let w;
    let settled = false;
    let timer = null;
    const done = (v) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(v);
    };
    try {
      const { Worker } = require('worker_threads');
      w = new Worker(path.join(__dirname, 'crosscheck-worker.js'), { workerData });
    } catch (_) { done({ ok: false, code: 'E_XCHECK_WORKER' }); return; }
    timer = setTimeout(() => { try { w.terminate(); } catch (_) { /* ignore */ } done({ ok: false, code: 'E_XCHECK_TIMEOUT' }); }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    w.once('message', (m) => done(m && typeof m === 'object' ? m : { ok: false, code: 'E_XCHECK_WORKER' }));
    w.once('error', () => done({ ok: false, code: 'E_XCHECK_WORKER' }));
    w.once('exit', () => done({ ok: false, code: 'E_XCHECK_WORKER' }));
  });
}

function _codeOf(e, fallback) {
  const c = e && typeof e.code === 'string' ? e.code : '';
  return /^E_[A-Z0-9_]{1,60}$/.test(c) ? c : fallback;
}
function _sum(counts) {
  return Object.values(counts && typeof counts === 'object' ? counts : {}).reduce((a, v) => a + (Number(v) || 0), 0);
}
function _fingerprint(counts, partition) {
  try { return require('./sync-fingerprint').fingerprintOf(counts || {}, partition); } catch (_) { return null; }
}

/**
 * @param {{ relay?:{rpc:Function}, getIdentity?:Function, service?:{status:Function},
 *           userDataDir?:string, dbPath?:string|Function, getFormat?:Function,
 *           runWorker?:Function, now?:Function, log?:object }} [opts]
 */
function createCrosscheck(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const editionsDir = o.userDataDir ? path.join(o.userDataDir, 'editions') : null;
  const file = editionsDir ? path.join(editionsDir, FILE_NAME) : null;
  const runWorker = typeof o.runWorker === 'function' ? o.runWorker : runCrosscheckWorker;
  const warn = (m) => { try { if (o.log && typeof o.log.warn === 'function') o.log.warn(m); } catch (_) { /* no log */ } };
  let inflight = null;

  function readCache() {
    if (!file) return null;
    try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (_) { return null; }
  }
  function writeCache(v) {
    if (!file) return;
    try {
      fs.mkdirSync(editionsDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (_) { /* the next run writes it */ }
  }
  function status() {
    try { return o.service && typeof o.service.status === 'function' ? (o.service.status() || {}) : {}; } catch (_) { return {}; }
  }
  function dbPath() {
    try { return typeof o.dbPath === 'function' ? o.dbPath() : (o.dbPath || require('../db').getDatabasePath()); } catch (_) { return null; }
  }
  function format() {
    try { return typeof o.getFormat === 'function' ? o.getFormat() : require('./edition-build').buildFormat({}); } catch (_) { return 1; }
  }

  // local partition -> server key
  async function keyMap(role, rows, st, id) {
    const map = new Map([['org', 'org']]);
    if (role === 'reader') {
      const parts = st.receiver && st.receiver.partitions && typeof st.receiver.partitions === 'object' ? st.receiver.partitions : {};
      for (const [serverKey, p] of Object.entries(parts)) {
        if (!p || typeof p.localPartition !== 'string' || p.retired || p.hidden) continue;
        if (!map.has(p.localPartition) || p.appliedSeq != null) map.set(p.localPartition, serverKey);
      }
      return map;
    }
    // Writer: the server head whose sha256 is the file this Mac built at that seq.
    const want = rows.filter((r) => r.localPartition !== 'org');
    if (want.length) {
      let heads = [];
      try { heads = await o.relay.rpc('edition_heads_since', { p_org_id: id.orgId, p_since: null }); } catch (_) { heads = []; }
      const bySha = new Map();
      for (const h of Array.isArray(heads) ? heads : []) if (h && typeof h.sha256 === 'string' && typeof h.partition_key === 'string') bySha.set(h.sha256, h.partition_key);
      const pub = st.publisher && st.publisher.partitions && typeof st.publisher.partitions === 'object' ? st.publisher.partitions : {};
      for (const r of want) {
        const k = (r.fileSha256 && bySha.get(r.fileSha256)) || (pub[r.localPartition] && pub[r.localPartition].serverPartition) || null;
        if (k) map.set(r.localPartition, k);
      }
    }
    return map;
  }

  function shape(answer, localByKey, posted, extra) {
    const partitions = [];
    for (const r of Array.isArray(answer) ? answer : []) {
      if (!r || typeof r.partition_key !== 'string') continue;
      const verdict = VERDICTS.includes(r.verdict) ? r.verdict : 'missing';
      const w = r.writer && typeof r.writer === 'object' ? r.writer : null;
      const mine = localByKey.get(r.partition_key) || null;
      const readers = (Array.isArray(r.readers) ? r.readers : []).filter((x) => x && typeof x === 'object').map((x) => ({
        deviceLabel: typeof x.device_label === 'string' ? x.device_label.slice(0, 80) : null,
        seq: Number.isInteger(x.seq) ? x.seq : null,
        verdict: VERDICTS.includes(x.verdict) ? x.verdict : 'missing',
        rows: x.counts ? _sum(x.counts) : null,
        fingerprint: x.counts ? _fingerprint(x.counts, r.partition_key) : null,
      }));
      partitions.push({
        partition: mine ? mine.localPartition : r.partition_key,
        serverKey: r.partition_key,
        verdict,
        agree: verdict === 'match',
        writer: w ? { deviceLabel: typeof w.device_label === 'string' ? w.device_label.slice(0, 80) : null, role: w.role || null, seq: Number.isInteger(w.seq) ? w.seq : null, headSeq: Number.isInteger(w.head_seq) ? w.head_seq : null, rows: _sum(w.counts), fingerprint: _fingerprint(w.counts, r.partition_key) } : null,
        readers,
        local: mine ? { role: mine.role, seq: mine.seq, rows: _sum(mine.counts), fingerprint: _fingerprint(mine.counts, r.partition_key) } : null,
        team: w ? { rows: _sum(w.counts), fingerprint: _fingerprint(w.counts, r.partition_key) } : null,
      });
    }
    const worst = ['count_drift', 'hash_drift', 'missing', 'behind', 'local_change', 'match'].find((v) => partitions.some((p) => p.verdict === v)) || null;
    return { ok: true, at: new Date(now()).toISOString(), day: localDay(now()), verdict: worst, posted, partitions, ...extra };
  }

  async function runNow({ force = false } = {}) {
    let id = null;
    try { id = typeof o.getIdentity === 'function' ? await o.getIdentity() : null; } catch (_) { id = null; }
    if (!id || !id.signedIn || !id.orgId || !id.installId) return { ok: false, code: 'E_IDENTITY_NO_SESSION', message: 'This Mac is not signed in to a team.' };
    if (!o.relay || typeof o.relay.rpc !== 'function') return { ok: false, code: 'E_NOT_READY', message: 'Sharing is not running on this Mac right now.' };
    const st = status();
    const role = st.role === 'writer' || st.role === 'reader' ? st.role : null;
    if (!role) return { ok: false, code: 'E_XCHECK_NO_ROLE', message: 'Sharing is off on this Mac, so there is nothing to compare.' };
    const db = dbPath();
    if (!db) return { ok: false, code: 'E_XCHECK_NO_DB', message: 'The database could not be found.' };
    const work = await runWorker({
      dbPath: db, role, format: format(),
      fingerprintsPath: editionsDir ? path.join(editionsDir, 'published-fingerprints.json') : null,
      holdBaselinesPath: editionsDir ? path.join(editionsDir, 'hold-baselines.json') : null,
    });
    if (!work || work.ok !== true || !Array.isArray(work.rows)) return { ok: false, code: (work && typeof work.code === 'string' && work.code) || 'E_XCHECK_WORKER', message: 'This Mac’s numbers could not be counted. Try again later.' };
    const map = await keyMap(role, work.rows, st, id);
    const localByKey = new Map();
    const pRows = [];
    for (const r of work.rows) {
      const key = map.get(r.localPartition);
      if (!key || !SERVER_KEY_RE.test(key) || localByKey.has(key)) continue;
      if (pRows.length >= MAX_ROWS) break;
      localByKey.set(key, r);
      pRows.push({ partition_key: key, role: r.role, seq: r.seq, content_hash: r.content_hash || null, hold_at_apply: r.hold_at_apply || null, hold_now: r.hold_now || null, counts: r.counts || {} });
    }
    let posted;
    try {
      const ans = await o.relay.rpc('sync_counts_report', { p_org_id: id.orgId, p_install_id: id.installId, p_rows: pRows, p_force: force === true });
      posted = { ok: true, rows: pRows.length, at: ans && typeof ans.computed_at === 'string' ? ans.computed_at : null };
    } catch (e) {
      posted = { ok: false, rows: pRows.length, code: _codeOf(e, 'E_XCHECK_POST') };
      if (posted.code !== 'E_XCHECK_THROTTLED') warn(`[crosscheck] this Mac's counts were not sent (${posted.code})`);
    }
    let answer;
    try {
      answer = await o.relay.rpc('sync_crosscheck', { p_org_id: id.orgId });
    } catch (e) {
      const out = { ok: false, code: _codeOf(e, 'E_XCHECK_READ'), message: 'The team comparison could not be read. Try again later.', posted };
      return out;
    }
    const result = shape(answer, localByKey, posted, {
      role,
      unmatched: work.rows.filter((r) => !map.get(r.localPartition)).length,
      skipped: (Array.isArray(work.skipped) ? work.skipped : []).length,
      worker: { threadId: Number.isInteger(work.threadId) ? work.threadId : null },
    });
    writeCache(result);
    return result;
  }

  function run(opts2) {
    if (inflight) return inflight;
    inflight = runNow(opts2).catch(() => ({ ok: false, code: 'E_XCHECK_INTERNAL', message: 'The team comparison could not run.' }))
      .finally(() => { inflight = null; });
    return inflight;
  }

  /** The heartbeat tick: run once per local day. → the run's promise, or null. */
  function maybeDaily() {
    const c = readCache();
    if (c && c.day === localDay(now())) return null;
    return run({ force: false });
  }

  function cached() {
    const c = readCache();
    if (c && c.ok === true) return { ...c, cached: true };
    return { ok: false, code: 'E_XCHECK_NOT_RUN', message: 'The team comparison has not run yet today.' };
  }

  /** SYNC.CROSSCHECK: the cached answer; { force:true } runs it now. */
  async function handle(payload) {
    if (payload && payload.force === true) return run({ force: true });
    return cached();
  }

  return { run, maybeDaily, cached, handle, file };
}

module.exports = { createCrosscheck, runCrosscheckWorker, localDay, FILE_NAME, VERDICTS };
