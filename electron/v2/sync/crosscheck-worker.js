'use strict';

// electron/v2/sync/crosscheck-worker.js — release 18 sync safety net, lane H2:
// the per-partition counts and hashes of the daily cross-check, computed OFF
// the main thread on the worker's own READ-ONLY connection (the pattern of
// backup-service checkFileInWorker). Hashing a large partition takes seconds;
// the app's own connection and event loop are never touched.
//
// workerData: { dbPath, role:'writer'|'reader', format:1|2, fingerprintsPath, holdBaselinesPath }
// posts ONE message:
//   { ok:true, threadId, rows:[{ localPartition, role, seq, content_hash, hold_at_apply,
//                                hold_now, counts, fileSha256 }], skipped:[{ localPartition, code }] }
//   | { ok:false, code }
//
// Writer rows: edition_writer_state (seq, content_hash, file_sha256) and the
// counts of the copy it published (published-fingerprints.json, same seq).
// Reader rows: edition_reader_state (applied_seq, content_hash), the hold hash
// stored at apply (as_of_json.__hold, else hold-baselines.json) and the counts
// and hold hash recomputed NOW. Only rows counts / hashes ever leave here.

const fs = require('fs');
const { parentPort, workerData, threadId } = require('worker_threads');

const HEX64 = /^[0-9a-f]{64}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,62}$/;
const BASE_RE = /^(?:org|artist:[^:]+)$/;

function readJson(file) {
  if (!file) return null;
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (_) { return null; }
}
// A sha256 hex for the server, or null ('h2:' / 'h3:' hold tags and 'moved:'
// markers stripped; a retired baseline, 'retired:...', is null).
function hex(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/^(?:moved:)+/, '').replace(/^h[23]:/, '');
  return HEX64.test(s) ? s : null;
}
// {table: rows} with only positive integer counts (a zero row table and an
// absent one compare equal on both sides), at most 64 tables.
function cleanCounts(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const k of Object.keys(obj).sort()) {
    if (!TABLE_RE.test(k)) continue;
    const v = obj[k];
    const n = Number(v && typeof v === 'object' ? v.rows : v);
    if (Number.isFinite(n) && n > 0) out[k] = Math.floor(n);
    if (Object.keys(out).length >= 64) break;
  }
  return out;
}
function tableExists(db, name) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name); } catch (_) { return false; }
}

function run(data) {
  const { DatabaseSync } = require('node:sqlite');
  const build = require('./edition-build');
  const fp = require('./sync-fingerprint');
  if (!data || typeof data.dbPath !== 'string' || !fs.existsSync(data.dbPath)) return { ok: false, code: 'E_XCHECK_NO_DB' };
  const role = data.role === 'writer' ? 'writer' : 'reader';
  const format = data.format === 1 || data.format === 2 ? data.format : 1;
  const db = new DatabaseSync(data.dbPath, { readOnly: true });
  const rows = [];
  const skipped = [];
  try {
    try { db.exec('PRAGMA query_only = 1'); } catch (_) { /* read-only already */ }
    if (role === 'writer') {
      if (!tableExists(db, 'edition_writer_state')) return { ok: true, threadId, rows, skipped };
      const published = readJson(data.fingerprintsPath) || {};
      for (const r of db.prepare('SELECT partition, seq, content_hash, file_sha256 FROM edition_writer_state ORDER BY partition').all()) {
        const p = String(r.partition);
        if (!BASE_RE.test(p)) continue;
        const pub = published[p];
        if (!pub || Number(pub.seq) !== Number(r.seq) || !pub.tables) { skipped.push({ localPartition: p, code: 'E_XCHECK_NO_FINGERPRINT' }); continue; }
        rows.push({
          localPartition: p, role: 'writer', seq: Number(r.seq), content_hash: hex(r.content_hash),
          hold_at_apply: null, hold_now: null, counts: cleanCounts(pub.tables), fileSha256: hex(r.file_sha256),
        });
      }
      return { ok: true, threadId, rows, skipped };
    }
    if (!tableExists(db, 'edition_reader_state')) return { ok: true, threadId, rows, skipped };
    const baselines = readJson(data.holdBaselinesPath) || {};
    for (const r of db.prepare('SELECT partition, applied_seq, content_hash, as_of_json FROM edition_reader_state ORDER BY partition').all()) {
      const p = String(r.partition);
      if (!BASE_RE.test(p)) continue; // the parked host and service partitions are not cross-checked here
      let asOf = {};
      try { asOf = JSON.parse(r.as_of_json || '{}') || {}; } catch (_) { asOf = {}; }
      const stored = typeof asOf.__hold === 'string' && asOf.__hold ? asOf.__hold
        : (baselines[p] && typeof baselines[p].received === 'string' ? baselines[p].received : null);
      const pFormat = asOf.__format === 1 || asOf.__format === 2 ? asOf.__format : format;
      let h;
      let counts;
      try {
        h = build.partitionContentHash({ db, schema: 'main', partition: p, format: pFormat });
        counts = fp.partitionCounts(db, 'main', p, pFormat);
      } catch (e) {
        skipped.push({ localPartition: p, code: (e && typeof e.code === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(e.code)) ? e.code : 'E_XCHECK_HASH' });
        continue;
      }
      // Version-aware (hold v1 / v2): an unchanged partition reports the stored hash as is.
      const unchanged = stored ? build.holdMatches(h, stored) : false;
      const holdAt = hex(stored);
      rows.push({
        localPartition: p, role: 'reader', seq: Number(r.applied_seq), content_hash: hex(r.content_hash),
        // No stored baseline: "changed here since apply" is unknown, so neither hash is claimed.
        hold_at_apply: holdAt, hold_now: holdAt ? (unchanged ? holdAt : hex(h.hold_hash)) : null, counts: cleanCounts(counts), fileSha256: null,
      });
    }
    return { ok: true, threadId, rows, skipped };
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
}

// In the worker, the org partition's content hash would load the app's
// settings / roster stores (Electron-only) for its sidecars. The cross-check
// never uses the worker's recomputed content hash (the reader reports the
// hash of the edition it APPLIED, from edition_reader_state), only the hold
// hash and the counts, which read the database alone. So those two
// sidecar-only modules answer as empty stand-ins here, and Electron itself is
// never loaded in the worker.
function isolateFromElectron() {
  const Module = require('module');
  const EDITION_SETTINGS_KEYS = () => { try { return require('./edition-build').EDITION_SETTINGS_KEYS || []; } catch (_) { return []; } };
  const stand = {
    'setup-profile': () => ({ _sanitizePlatforms: () => ({}) }),
    'workspace-transfer': () => ({ TRANSFERABLE_SETTINGS_KEYS: [...EDITION_SETTINGS_KEYS()], _stripSecretKeys: (x) => x, _sanitizeSettings: () => ({}) }),
    electron: () => ({ app: { getPath: () => { throw new Error('no Electron in the cross-check worker'); } } }),
  };
  const orig = Module._load;
  Module._load = function load(request, parent, isMain) {
    const base = String(request).replace(/\.js$/, '').split(/[\\/]/).pop();
    if (Object.prototype.hasOwnProperty.call(stand, base) && (base === 'electron' ? request === 'electron' : /^\.\.?[\\/]/.test(request))) return stand[base]();
    return orig.call(this, request, parent, isMain);
  };
}

if (parentPort) {
  isolateFromElectron();
  let out;
  try { out = run(workerData); } catch (e) { out = { ok: false, code: 'E_XCHECK_WORKER', threadId }; }
  parentPort.postMessage(out);
}

module.exports = { run, cleanCounts, hex };
