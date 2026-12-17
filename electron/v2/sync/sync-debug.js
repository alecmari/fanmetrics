'use strict';

// electron/v2/sync/sync-debug.js — release 18 sync safety net, lane D: one
// read-only picture of what sharing is doing on THIS Mac, for the Team sheet's
// "Details" view (SYNC.DEBUG_SNAPSHOT) and the diagnostics bundle
// (sync-detail.json).
//
//   debugSnapshot(deps) → {
//     ok:true, at, role, heartbeat, appVersion,
//     leases:{ mine, team },
//     partitions:[{ partition, kind:'org'|'base'|'service',
//                   published:{ seq, contentHash, at, serverSeq, lastError }|null,
//                   received:{ seq, appliedAt, lastError }|null }],
//     pending:{ publisher, servicePublisher, bundleJournal },
//     holds, shrinkWarnings, verifyFailures, declined, preApply, flags,
//     errors:[{ at, kind, code, partition, seq, detail, words }] (newest last, ≤ 50),
//     journal (the same list, the contract's name), unavailable:[source names] }
//
// Every source is optional and read inside its own try/catch: a missing or
// failing source leaves its field null (and names it in `unavailable`), never
// a throw. Nothing here writes, publishes or touches the network.
//
// What never appears: keys, tokens, e-mail addresses, install / device / org /
// lease / user ids, device or person labels, cookies. Only partition keys
// ('org' | 'artist:<id>' | 'artist:<id>:<service>') identify anything. Every
// object below is built from a whitelist, and the finished snapshot is passed
// through diagnostics-export's redactText and an identity-key drop as a last
// defence.
//
// deps (all optional; each a function):
//   status()        edition sync host status() (role, publisher, receiver,
//                   heartbeat, serviceEditions, demotionHold)
//   db()            the app's sqlite handle (edition_writer_state /
//                   edition_reader_state are only SELECTed)
//   appVersion()    the app version string
//   leaseStatus()   the capture lease manager's status() ({ services, mine, fetchedAt, error })
//   bundleJournal() the owner-tool bundle journal document (or null)
//   journalTail(n)  the sync journal's newest n records, oldest first
//   holds() shrinkWarnings() verifyFailures() declined() preApply() flags()
//                   later safety-net lanes may supply these; otherwise they
//                   are derived from the status and the journal.
//   now()

const JOURNAL_TAIL = 50;
const LIST_CAP = 20;
const PARTITION_CAP = 500;
const HASH_CHARS = 16;

const PARTITION_RE = /^(?:org|artist:[A-Za-z0-9_.-]{1,80}(?::[a-z0-9_-]{1,32})?)$/;
const CODE_RE = /^E_[A-Z0-9_]{1,60}$/;
const SERVICE_RE = /^[a-z0-9_-]{1,32}$/;
// Keys that name a person, a device or an install: dropped wherever they appear.
const IDENTITY_KEY_RE = /label|device_?id|install_?id|writer_?install|org_?id|lease_?id|account_?id|artist_?id|user_?id|hostname|e-?mail|^owner|display_?name|^user$|^device$|^artist$|object_?path|server_?partition|token|secret|cookie|passw|session|^key$|private/i;

function wordsFor(code, mode) {
  try { return require('./sync-words').wordsFor(code, mode ? { mode } : undefined); } catch (_) { return null; }
}

function redactText(s) {
  try { return require('../../diagnostics-export').redactText(s); } catch (_) { return ''; }
}

const isPartition = (p) => typeof p === 'string' && PARTITION_RE.test(p);
const str = (v) => (typeof v === 'string' && v ? v : null);
const num = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d{1,15}$/.test(v)) return Number(v);
  return null;
};
const iso = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) { try { return new Date(v).toISOString(); } catch (_) { return null; } }
  return typeof v === 'string' && v.length <= 40 ? v : null;
};
const shortHash = (h) => (typeof h === 'string' && /^[A-Za-z0-9+/=_-]{8,}$/.test(h) ? h.slice(0, HASH_CHARS) : null);

/** 'org' | 'base' | 'service' for a partition key. */
function kindOf(partition) {
  if (partition === 'org') return 'org';
  return /^artist:[^:]+:[^:]+$/.test(partition) ? 'service' : 'base';
}

/** A code (or an error-ish object) → { code, words, at } | null. */
function errorOf(e, at = null) {
  if (!e) return null;
  const code = typeof e === 'string' ? e : (e && typeof e.code === 'string' ? e.code : null);
  if (!code || !CODE_RE.test(code)) return code ? { code: null, words: wordsFor(null), at: iso(at) } : null;
  return { code, words: wordsFor(code), at: iso(e && typeof e === 'object' ? (e.at || at) : at) };
}

/** One journal record → the plain-words entry. */
function journalEntry(r) {
  if (!r || typeof r !== 'object') return null;
  const code = typeof r.code === 'string' && CODE_RE.test(r.code) ? r.code : null;
  const detail = r.detail && typeof r.detail === 'object' && !Array.isArray(r.detail) ? r.detail : null;
  return {
    at: iso(r.at),
    kind: typeof r.kind === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(r.kind) ? r.kind : 'note',
    code,
    partition: isPartition(r.partition) ? r.partition : null,
    seq: Number.isSafeInteger(r.seq) && r.seq >= 0 ? r.seq : null,
    detail,
    // D5: a check in warn mode let the update (or the share) through; say so.
    words: code ? wordsFor(code, detail && typeof detail.mode === 'string' ? detail.mode : null) : null,
  };
}

/** Deep last-defence pass: identity keys dropped, every string redacted. */
function sanitize(v, depth = 0) {
  if (v === null || v === undefined) return v === undefined ? undefined : null;
  if (typeof v === 'string') return redactText(v);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'object' || depth > 10) return undefined;
  if (Array.isArray(v)) return v.map((x) => sanitize(x, depth + 1)).filter((x) => x !== undefined);
  const out = {};
  for (const k of Object.keys(v)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (IDENTITY_KEY_RE.test(k)) continue;
    const w = sanitize(v[k], depth + 1);
    if (w !== undefined) out[k] = w;
  }
  return out;
}

// ── default sources (lazy; each may fail) ───────────────────────────────────

function defaultSources() {
  return {
    status: () => {
      const h = require('./safety-wiring').current();
      return h && h.service && typeof h.service.status === 'function' ? h.service.status() : null;
    },
    db: () => require('../db/helpers/db-safe').tryDb(),
    appVersion: () => { const { app } = require('electron'); return app && typeof app.getVersion === 'function' ? app.getVersion() : null; },
    leaseStatus: () => {
      const m = require('../../ipc/team-capture-handlers')._registry.manager;
      return m && typeof m.status === 'function' ? m.status() : null;
    },
    bundleJournal: () => require('../../team/bundle-journal').defaultJournal().read(),
    journalTail: (n) => require('./sync-journal').tail(n),
    now: () => Date.now(),
  };
}

// ── pieces ──────────────────────────────────────────────────────────────────

function heartbeatOf(hb) {
  if (!hb || typeof hb !== 'object') return null;
  return { state: str(hb.state), at: iso(hb.at), lastOkAt: iso(hb.lastOkAt), code: typeof hb.code === 'string' && CODE_RE.test(hb.code) ? hb.code : null, beats: num(hb.beats) };
}

function leasesOf(ls) {
  if (!ls || typeof ls !== 'object') return { mine: null, team: null };
  const m = ls.mine && typeof ls.mine === 'object' ? ls.mine : null;
  const mine = m ? {
    service: SERVICE_RE.test(String(m.service || '')) ? m.service : null,
    state: str(m.state),
    startedAt: iso(m.startedAt),
    hardCapAt: iso(m.hardCapAt),
    lastOkBeatAt: iso(m.lastOkBeatAt),
    committing: m.committing === true,
    headSeq: num(m.headSeq),
  } : null;
  let team = null;
  if (ls.services && typeof ls.services === 'object') {
    team = { fetchedAt: iso(ls.fetchedAt), error: errorOf(ls.error), services: {} };
    for (const [svc, row] of Object.entries(ls.services)) {
      if (!SERVICE_RE.test(svc)) continue;
      const h = row && row.holder && typeof row.holder === 'object' ? row.holder : null;
      const l = row && row.lastRun && typeof row.lastRun === 'object' ? row.lastRun : null;
      team.services[svc] = {
        held: !!h,
        isMe: h ? h.isMe === true : false,
        kind: h && (h.kind === 'capture' || h.kind === 'seed' || h.kind === 'reorganise') ? h.kind : null,
        startedAt: h ? iso(h.startedAt) : null,
        lastBeatAt: h ? iso(h.lastBeatAt) : null,
        lastRunEndedAt: l ? iso(l.endedAt) : null,
      };
    }
  }
  return { mine, team };
}

function readStateRows(db, table, cols) {
  if (!db || typeof db.prepare !== 'function') return null;
  try {
    return db.prepare(`SELECT ${cols} FROM ${table}`).all();
  } catch (_) { return null; }
}

/** Local partition → receiver entry (base receiver and service receiver). */
function receiverByLocal(recv) {
  const out = new Map();
  const parts = recv && recv.partitions && typeof recv.partitions === 'object' ? recv.partitions : {};
  for (const p of Object.values(parts)) {
    if (!p || typeof p !== 'object') continue;
    const local = p.localPartition || p.partition;
    if (isPartition(local)) out.set(local, p);
  }
  return out;
}

function partitionsOf({ status, writerRows, readerRows }) {
  const pub = status && status.publisher && status.publisher.partitions && typeof status.publisher.partitions === 'object' ? status.publisher.partitions : {};
  const se = status && status.serviceEditions && typeof status.serviceEditions === 'object' ? status.serviceEditions : null;
  const svcPub = se && se.publisher && se.publisher.partitions && typeof se.publisher.partitions === 'object' ? se.publisher.partitions : {};
  const recv = receiverByLocal(status && status.receiver);
  for (const [k, v] of receiverByLocal(se && se.receiver)) recv.set(k, v);
  const writer = new Map((writerRows || []).filter((r) => r && isPartition(r.partition)).map((r) => [r.partition, r]));
  const reader = new Map((readerRows || []).filter((r) => r && isPartition(r.partition)).map((r) => [r.partition, r]));

  const keys = new Set([...writer.keys(), ...reader.keys(), ...recv.keys(),
    ...Object.keys(pub).filter(isPartition), ...Object.keys(svcPub).filter(isPartition)]);
  const sorted = [...keys].sort((a, b) => (a === 'org' ? -1 : b === 'org' ? 1 : a < b ? -1 : a > b ? 1 : 0)).slice(0, PARTITION_CAP);
  return sorted.map((partition) => {
    const w = writer.get(partition) || null;
    const p = pub[partition] || svcPub[partition] || null;
    const r = reader.get(partition) || null;
    const rv = recv.get(partition) || null;
    const published = (w || p) ? {
      seq: w ? num(w.seq) : (p ? num(p.seq) : null),
      contentHash: w ? shortHash(w.content_hash) : null,
      at: w ? iso(w.built_at) : (p ? iso(p.committedAt || p.at) : null),
      serverSeq: p ? num(p.seq) : null,
      state: p ? str(p.state) : null,
      lastError: p ? errorOf(p.error, p.at) : null,
    } : null;
    const received = (r || rv) ? {
      seq: r ? num(r.applied_seq) : (rv ? num(rv.appliedSeq) : null),
      appliedAt: r ? iso(r.applied_at) : (rv ? iso(rv.appliedAt) : null),
      contentHash: r ? shortHash(r.content_hash) : null,
      lastError: rv ? errorOf(rv.lastError) : null,
    } : null;
    return { partition, kind: kindOf(partition), published, received };
  });
}

function pendingOf(status, journalDoc, journalErr) {
  const pubStatus = status && status.publisher && typeof status.publisher === 'object' ? status.publisher : null;
  const publisher = pubStatus ? {
    state: str(pubStatus.state),
    nextRetryAt: iso(pubStatus.nextRetryAt),
    lastPublishAt: iso(pubStatus.lastPublishAt),
    lastError: errorOf(pubStatus.lastError),
    entries: (Array.isArray(pubStatus.pending) ? pubStatus.pending : [])
      .filter((e) => e && isPartition(e.partition))
      .slice(0, 100)
      .map((e) => ({ partition: e.partition, seq: num(e.seq), uploaded: e.uploaded === true })),
  } : null;
  const se = status && status.serviceEditions && typeof status.serviceEditions === 'object' ? status.serviceEditions : null;
  const sp = se && se.publisher && se.publisher.partitions && typeof se.publisher.partitions === 'object' ? se.publisher.partitions : null;
  const servicePublisher = sp ? Object.entries(sp)
    .filter(([k, v]) => isPartition(k) && v && v.state !== 'shared' && v.state !== 'unchanged')
    .slice(0, 100)
    .map(([partition, v]) => ({ partition, state: str(v.state), seq: num(v.seq), lastError: errorOf(v.error, v.at) })) : null;
  let bundleJournal = null;
  if (journalErr) bundleJournal = { readable: false, code: CODE_RE.test(String(journalErr.code || '')) ? journalErr.code : 'E_BUNDLE_JOURNAL_CORRUPT' };
  else if (journalDoc && typeof journalDoc === 'object') {
    bundleJournal = {
      readable: true,
      phase: str(journalDoc.phase),
      tool: typeof journalDoc.tool === 'string' && /^[a-z][a-z0-9_-]{0,40}$/i.test(journalDoc.tool) ? journalDoc.tool : null,
      held: (Array.isArray(journalDoc.held) ? journalDoc.held : []).filter(isPartition).slice(0, 100),
      createdAt: iso(journalDoc.createdAt),
      updatedAt: iso(journalDoc.updatedAt),
    };
  }
  return { publisher, servicePublisher, bundleJournal };
}

function holdsOf(status, bundle) {
  const out = [];
  const h = status && status.demotionHold && typeof status.demotionHold === 'object' ? status.demotionHold : null;
  if (h) {
    const parts = (Array.isArray(h.partitions) ? h.partitions : []).filter(isPartition);
    out.push({ kind: ['demotion', 'rejoin', 'org_switch'].includes(h.kind) ? h.kind : 'demotion', partitions: parts.slice(0, 100), at: iso(h.at), backupError: h.backupError ? true : false });
  }
  if (bundle && bundle.readable && bundle.held.length) out.push({ kind: 'bundle', partitions: bundle.held, at: bundle.updatedAt });
  if (bundle && bundle.readable === false) out.push({ kind: 'bundle', partitions: [], at: null, unreadable: true });
  return out;
}

const pickJournal = (entries, test) => entries.filter(test).slice(-LIST_CAP);

// ── the snapshot ────────────────────────────────────────────────────────────

/** See the header. Never throws. */
function debugSnapshot(deps = {}) {
  const src = { ...defaultSources(), ...(deps && typeof deps === 'object' ? deps : {}) };
  const unavailable = [];
  const read = (name, ...args) => {
    if (typeof src[name] !== 'function') { unavailable.push(name); return null; }
    try {
      const v = src[name](...args);
      if (v === null || v === undefined) { unavailable.push(name); return null; }
      return v;
    } catch (_) { unavailable.push(name); return null; }
  };

  let at;
  try { at = new Date(typeof src.now === 'function' ? src.now() : Date.now()).toISOString(); } catch (_) { at = new Date().toISOString(); }
  const status = read('status');
  const db = read('db');
  const writerRows = db ? readStateRows(db, 'edition_writer_state', 'partition, seq, content_hash, built_at') : null;
  const readerRows = db ? readStateRows(db, 'edition_reader_state', 'partition, applied_seq, applied_at, content_hash') : null;
  if (db && !writerRows) unavailable.push('edition_writer_state');
  if (db && !readerRows) unavailable.push('edition_reader_state');

  let journalDoc = null; let journalErr = null;
  if (typeof src.bundleJournal === 'function') {
    try { journalDoc = src.bundleJournal(); } catch (err) { journalErr = err || { code: null }; }
  }
  const rawTail = read('journalTail', JOURNAL_TAIL);
  const entries = (Array.isArray(rawTail) ? rawTail : []).slice(-JOURNAL_TAIL).map(journalEntry).filter(Boolean);

  const pending = pendingOf(status, journalDoc, journalErr);
  const optional = (name, fallback) => {
    if (typeof src[name] !== 'function') return fallback();
    try { const v = src[name](); return v === undefined ? fallback() : v; } catch (_) { unavailable.push(name); return null; }
  };
  const byCode = (...codes) => (e) => codes.includes(e.code);

  const out = {
    ok: true,
    at,
    role: status && typeof status.role === 'string' && /^[a-z_]{1,20}$/.test(status.role) ? status.role : (status ? 'off' : null),
    heartbeat: status ? heartbeatOf(status.heartbeat) : null,
    appVersion: (() => { const v = read('appVersion'); return typeof v === 'string' && v.length <= 40 ? v : null; })(),
    leases: leasesOf(read('leaseStatus')),
    partitions: (status || writerRows || readerRows) ? partitionsOf({ status, writerRows, readerRows }) : null,
    pending,
    holds: optional('holds', () => (status || pending.bundleJournal ? holdsOf(status, pending.bundleJournal) : null)),
    shrinkWarnings: optional('shrinkWarnings', () => (rawTail ? pickJournal(entries, (e) => e.code === 'E_EDITION_SHRINK' || e.code === 'E_EDITION_SHRINK_LOCAL' || e.kind === 'shrink') : null)),
    verifyFailures: optional('verifyFailures', () => (rawTail ? pickJournal(entries, byCode('E_EDITION_VERIFY')) : null)),
    declined: optional('declined', () => (rawTail ? pickJournal(entries, (e) => e.code === 'E_EDITION_DECLINED' || e.kind === 'declined') : null)),
    preApply: optional('preApply', () => (rawTail ? pickJournal(entries, (e) => e.kind === 'pre-apply' || e.kind === 'pre_apply' || e.kind === 'snapshot' || e.code === 'E_SNAPSHOT_SKIPPED') : null)),
    flags: optional('flags', () => null),
    errors: rawTail ? entries : null,
    journal: rawTail ? entries : null,
  };
  out.unavailable = [...new Set(unavailable)].sort();
  return sanitize(out);
}

/** The journal's newest n records (default 200) in plain words, for sync-errors.json. */
function journalWords(tailFn, n = 200) {
  let raw = null;
  try { raw = (typeof tailFn === 'function' ? tailFn : (k) => require('./sync-journal').tail(k))(n); } catch (_) { raw = null; }
  if (!Array.isArray(raw)) return null;
  return sanitize(raw.slice(-n).map(journalEntry).filter(Boolean));
}

module.exports = { debugSnapshot, journalWords, journalEntry, kindOf, sanitize, JOURNAL_TAIL, IDENTITY_KEY_RE };
