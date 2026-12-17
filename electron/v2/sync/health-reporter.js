'use strict';

// electron/v2/sync/health-reporter.js — release 18 sync safety net, lane H1:
// this Mac's sharing health, posted to the team (public.device_health and
// public.client_errors, supabase/platform-migrations/0015_sync_safety.sql).
//
// Owner ruling (2026-10-27): a device may post per-table row counts, hashes and
// error CODES. Never a metric value, never free text. The report carries only
// the allow-listed keys of device_health_report:
//   app_version, role, last_publish_ok_at, last_receive_ok_at,
//   error_counts {E_CODE: n} (sync-journal, last 24 h, <= 64 codes),
//   shrink_blocks, shrink_warnings, verify_failures (service.status() now),
//   hold_kind (the reader hold's kind or null), flags_seen_at
// and client_errors_report carries { code, partition_key?, count, seq? } only
// (journal codes newer than the last post, aggregated, <= 50 entries).
//
// When:
//   onHeartbeat(st)  every ok device_touch beat (launch + 6 h): report + errors
//   checkEvents()    every 5 minutes: when shrink / verify counters rose or the
//                    hold changed, a report at most every 30 minutes
// E_HEALTH_THROTTLED (the server's 10 minute window) backs off. Nothing is
// posted while signed out or with the standing 'off'. Never throws.

const fs = require('fs');
const path = require('path');

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT_MIN_MS = 30 * 60 * 1000;
const EVENT_CHECK_MS = 5 * 60 * 1000;
const THROTTLE_BACKOFF_MS = 10 * 60 * 1000;
const ERROR_BACKOFF_MS = 30 * 60 * 1000;
const MAX_ERROR_CODES = 64;
const MAX_ERROR_ENTRIES = 50;
const CODE_RE = /^E_[A-Z0-9_]{1,60}$/;
const SERVER_KEY_RE = /^(org|artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:(spotify|apple|amazon|pandora|pitches))?)$/;
const APP_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const HOLD_RE = /^[a-z][a-z0-9_]{0,39}$/;
const STATE_FILE = 'health-reporter.json';
const REPORT_KEYS = Object.freeze(['app_version', 'role', 'last_publish_ok_at', 'last_receive_ok_at', 'error_counts',
  'shrink_blocks', 'shrink_warnings', 'verify_failures', 'hold_kind', 'flags_seen_at']);

function _iso(v) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
function _codeOf(e) {
  const c = e && typeof e.code === 'string' ? e.code : '';
  return CODE_RE.test(c) ? c : 'E_HEALTH_POST';
}

/** The counters a report carries, from service.status(). Pure. */
function countersOf(st) {
  const s = st && typeof st === 'object' ? st : {};
  const list = (v) => (Array.isArray(v) ? v.filter((e) => e && typeof e === 'object') : []);
  const pubWarn = s.publisher && s.publisher.shrinkWarnings && typeof s.publisher.shrinkWarnings === 'object' ? Object.keys(s.publisher.shrinkWarnings).length : 0;
  const hold = s.demotionHold && typeof s.demotionHold.kind === 'string' && HOLD_RE.test(s.demotionHold.kind) ? s.demotionHold.kind : null;
  return {
    shrink_blocks: list(s.shrinkBlocks).filter((e) => !e.kept).length,
    shrink_warnings: list(s.shrinkWarnings).length + pubWarn,
    verify_failures: list(s.verifyFailures).length,
    hold_kind: hold,
  };
}

/** {E_CODE: n} of the journal entries within 24 h of `nowMs`, at most 64 codes (most frequent first). Pure. */
function errorCountsOf(entries, nowMs) {
  const counts = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.code !== 'string' || !CODE_RE.test(e.code)) continue;
    const t = Date.parse(e.at);
    if (!Number.isFinite(t) || t > nowMs || nowMs - t > DAY_MS) continue;
    counts.set(e.code, (counts.get(e.code) || 0) + 1);
  }
  const out = {};
  [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_ERROR_CODES)
    .forEach(([k, n]) => { out[k] = Math.min(n, 1000000000); });
  return out;
}

/** local partition -> server key, from the receivers' and the publisher's status. Pure. */
function partitionKeysOf(st) {
  const map = new Map([['org', 'org']]);
  const s = st && typeof st === 'object' ? st : {};
  const rp = s.receiver && s.receiver.partitions && typeof s.receiver.partitions === 'object' ? s.receiver.partitions : {};
  for (const [k, p] of Object.entries(rp)) if (p && typeof p.localPartition === 'string' && SERVER_KEY_RE.test(k)) map.set(p.localPartition, k);
  const sp = s.serviceEditions && s.serviceEditions.receiver && s.serviceEditions.receiver.partitions;
  for (const [k, p] of Object.entries(sp && typeof sp === 'object' ? sp : {})) if (p && typeof p.partition === 'string' && SERVER_KEY_RE.test(k)) map.set(p.partition, k);
  const pp = s.publisher && s.publisher.partitions && typeof s.publisher.partitions === 'object' ? s.publisher.partitions : {};
  for (const [lp, p] of Object.entries(pp)) if (p && typeof p.serverPartition === 'string' && SERVER_KEY_RE.test(p.serverPartition)) map.set(lp, p.serverPartition);
  return map;
}

/**
 * The client_errors_report entries for the journal codes newer than `sinceIso`.
 * → { entries:[{ code, partition_key?, count, seq? }] (<= 50), newest } Pure.
 */
function errorEntriesOf(journalEntries, sinceIso, keys) {
  const since = sinceIso ? Date.parse(sinceIso) : -Infinity;
  const agg = new Map();
  let newest = null;
  for (const e of Array.isArray(journalEntries) ? journalEntries : []) {
    if (!e || typeof e.code !== 'string' || !CODE_RE.test(e.code)) continue;
    const t = Date.parse(e.at);
    if (!Number.isFinite(t) || !(t > since)) continue;
    if (!newest || t > Date.parse(newest)) newest = new Date(t).toISOString();
    const local = typeof e.partition === 'string' ? e.partition : null;
    const pk = local ? ((keys && keys.get(local)) || (SERVER_KEY_RE.test(local) ? local : null)) : null;
    const k = `${e.code}\u0000${pk || ''}`;
    const cur = agg.get(k) || { code: e.code, partition_key: pk, count: 0, seq: null };
    cur.count = Math.min(cur.count + 1, 1000000);
    if (Number.isSafeInteger(e.seq) && e.seq >= 0) cur.seq = cur.seq === null ? e.seq : Math.max(cur.seq, e.seq);
    agg.set(k, cur);
  }
  const entries = [...agg.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)).slice(0, MAX_ERROR_ENTRIES)
    .map((x) => ({ code: x.code, ...(x.partition_key ? { partition_key: x.partition_key } : {}), count: x.count, ...(x.seq !== null ? { seq: x.seq } : {}) }));
  return { entries, newest };
}

/**
 * @param {{ relay?:{rpc:Function}, getIdentity?:Function, service?:{status:Function},
 *           journal?:{tail:Function}, userDataDir?:string, appVersion?:string, now?:Function,
 *           flagsSeenAt?:Function, timers?:object, eventCheckMs?:number, log?:object }} [opts]
 */
function createHealthReporter(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const setI = (o.timers && o.timers.setInterval) || globalThis.setInterval;
  const clearI = (o.timers && o.timers.clearInterval) || globalThis.clearInterval;
  const statePath = o.userDataDir ? path.join(o.userDataDir, 'editions', STATE_FILE) : null;
  const appVersion = typeof o.appVersion === 'string' && APP_VERSION_RE.test(o.appVersion) ? o.appVersion : null;
  let state = { lastPostAt: null, lastEventPostAt: null, last: null, backoffUntil: 0, backoffKind: null, errorsSince: null, errorsBackoffUntil: 0 };
  try { if (statePath) state = { ...state, ...JSON.parse(fs.readFileSync(statePath, 'utf8')) }; } catch (_) { /* fresh */ }
  let timer = null;
  let chain = Promise.resolve();
  const posts = []; // what was sent (tests and the debug snapshot)

  function save() {
    if (!statePath) return;
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      const tmp = `${statePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
      fs.renameSync(tmp, statePath);
    } catch (_) { /* in memory still */ }
  }
  function status() {
    try { return o.service && typeof o.service.status === 'function' ? (o.service.status() || {}) : {}; } catch (_) { return {}; }
  }
  function journalTail() {
    try { return o.journal && typeof o.journal.tail === 'function' ? (o.journal.tail(1000) || []) : []; } catch (_) { return []; }
  }
  async function identity() {
    try {
      const id = typeof o.getIdentity === 'function' ? await o.getIdentity() : null;
      return id && id.signedIn && id.orgId && id.installId ? id : null;
    } catch (_) { return null; }
  }
  const roleOf = (st) => (st.role === 'writer' || st.role === 'reader' ? st.role : null);

  /** The report for this moment (allow-listed keys only). Pure over status + journal. */
  function buildReport(st = status(), entries = journalTail()) {
    const t = now();
    const c = countersOf(st);
    const pubs = st.publisher && st.publisher.partitions && typeof st.publisher.partitions === 'object' ? Object.values(st.publisher.partitions) : [];
    const lastPub = pubs.map((p) => _iso(p && p.committedAt)).filter(Boolean).sort().pop() || null;
    const rec = st.receiver && typeof st.receiver === 'object' ? st.receiver : null;
    const lastRecv = rec && !rec.lastError ? _iso(rec.lastCheckAt) : null;
    let seen = null;
    try { seen = typeof o.flagsSeenAt === 'function' ? _iso(o.flagsSeenAt()) : null; } catch (_) { seen = null; }
    const report = {
      app_version: appVersion,
      role: roleOf(st) || 'none',
      last_publish_ok_at: lastPub,
      last_receive_ok_at: lastRecv,
      error_counts: errorCountsOf(entries, t),
      shrink_blocks: c.shrink_blocks,
      shrink_warnings: c.shrink_warnings,
      verify_failures: c.verify_failures,
      hold_kind: c.hold_kind,
      flags_seen_at: seen,
    };
    for (const k of Object.keys(report)) if (!REPORT_KEYS.includes(k)) delete report[k];
    return report;
  }

  async function postReport(reason) {
    const t = now();
    // The server's 10 minute window still takes a report that carries a new
    // event, so an event post skips a throttle backoff (never an error backoff).
    const throttleOnly = state.backoffKind === 'throttle' && reason === 'event';
    if (t < (Number(state.backoffUntil) || 0) && !throttleOnly) return { ok: false, skipped: 'backoff' };
    if (!o.relay || typeof o.relay.rpc !== 'function') return { ok: false, skipped: 'no_relay' };
    const id = await identity();
    if (!id) return { ok: false, skipped: 'signed_out' };
    const st = status();
    if (!roleOf(st)) return { ok: false, skipped: 'off' };
    const report = buildReport(st);
    try {
      const r = await o.relay.rpc('device_health_report', { p_org_id: id.orgId, p_install_id: id.installId, p_report: report });
      state.lastPostAt = new Date(t).toISOString();
      if (reason === 'event') state.lastEventPostAt = state.lastPostAt;
      state.last = { shrink_blocks: report.shrink_blocks, shrink_warnings: report.shrink_warnings, verify_failures: report.verify_failures, hold_kind: report.hold_kind };
      state.backoffUntil = 0;
      state.backoffKind = null;
      save();
      posts.push({ kind: 'health', reason, at: state.lastPostAt });
      return { ok: true, event: !!(r && r.event) };
    } catch (e) {
      const code = _codeOf(e);
      state.backoffUntil = t + (code === 'E_HEALTH_THROTTLED' ? THROTTLE_BACKOFF_MS : ERROR_BACKOFF_MS);
      state.backoffKind = code === 'E_HEALTH_THROTTLED' ? 'throttle' : 'error';
      save();
      return { ok: false, code };
    }
  }

  async function postErrors() {
    const t = now();
    if (t < (Number(state.errorsBackoffUntil) || 0)) return { ok: false, skipped: 'backoff' };
    if (!o.relay || typeof o.relay.rpc !== 'function') return { ok: false, skipped: 'no_relay' };
    const id = await identity();
    if (!id) return { ok: false, skipped: 'signed_out' };
    const st = status();
    if (!roleOf(st)) return { ok: false, skipped: 'off' };
    // First run: only the last 24 h (an old journal is not news).
    const since = state.errorsSince || new Date(t - DAY_MS).toISOString();
    const { entries, newest } = errorEntriesOf(journalTail(), since, partitionKeysOf(st));
    if (!entries.length) return { ok: true, sent: 0 };
    try {
      await o.relay.rpc('client_errors_report', { p_org_id: id.orgId, p_install_id: id.installId, p_errors: entries });
      state.errorsSince = newest;
      state.errorsBackoffUntil = 0;
      save();
      posts.push({ kind: 'errors', count: entries.length, at: new Date(t).toISOString() });
      return { ok: true, sent: entries.length };
    } catch (e) {
      const code = _codeOf(e);
      state.errorsBackoffUntil = t + (code === 'E_HEALTH_THROTTLED' ? THROTTLE_BACKOFF_MS : ERROR_BACKOFF_MS);
      save();
      return { ok: false, code };
    }
  }

  // One post at a time (a beat and an event check never race each other).
  function serialize(fn) {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run.catch(() => ({ ok: false, code: 'E_HEALTH_INTERNAL' }));
  }

  /** The heartbeat answered (state 'ok'): report + new error codes. */
  function onHeartbeat(hb) {
    if (!hb || hb.state !== 'ok') return Promise.resolve({ ok: false, skipped: 'beat' });
    return serialize(async () => {
      const report = await postReport('heartbeat');
      const errors = await postErrors();
      return { ok: true, report, errors };
    });
  }

  /** Counters rose or the hold changed since the last post: report (at most every 30 min). */
  function checkEvents() {
    return serialize(async () => {
      const c = countersOf(status());
      const l = state.last || { shrink_blocks: 0, shrink_warnings: 0, verify_failures: 0, hold_kind: null };
      const rose = c.shrink_blocks > l.shrink_blocks || c.shrink_warnings > l.shrink_warnings || c.verify_failures > l.verify_failures || c.hold_kind !== l.hold_kind;
      if (!rose) return { ok: true, skipped: 'no_event' };
      const lastEv = state.lastEventPostAt ? Date.parse(state.lastEventPostAt) : -Infinity;
      if (now() - lastEv < EVENT_MIN_MS) return { ok: true, skipped: 'recent' };
      const report = await postReport('event');
      const errors = report.ok ? await postErrors() : null;
      return { ok: !!report.ok, report, errors };
    });
  }

  function start() {
    if (timer) return;
    const every = Number.isFinite(o.eventCheckMs) && o.eventCheckMs > 0 ? o.eventCheckMs : EVENT_CHECK_MS;
    timer = setI(() => { checkEvents().catch(() => {}); }, every);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function stop() { if (timer) { try { clearI(timer); } catch (_) { /* ignore */ } timer = null; } }

  return { buildReport, onHeartbeat, checkEvents, postReport, postErrors, start, stop, posts: () => posts.slice(), state: () => ({ ...state }) };
}

module.exports = {
  createHealthReporter, countersOf, errorCountsOf, errorEntriesOf, partitionKeysOf,
  REPORT_KEYS, EVENT_MIN_MS, EVENT_CHECK_MS, THROTTLE_BACKOFF_MS, STATE_FILE,
};
