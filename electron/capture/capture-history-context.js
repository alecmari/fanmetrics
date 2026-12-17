'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// capture-history-context.js — the capture window's walkthrough context,
// READ-ONLY (DESIGN-1.6 §5.8 "Capture walkthrough"; optimize-16 w2a1i,
// 2026-09-25).
//
// The capture panel (renderer/social/capture-panel/panel.js) already renders
// three things when its status carries them:
//   · status.lastSkipped   = { roles: [...], day: 'YYYY-MM-DD' }
//                            "Last time you skipped: Gender, Age (Sep 21)"
//   · status.requiredByAge = [role, …]
//                            G-APPLE: the step is "needed, older than 14 days"
//                            (a display tier; it never gates Finish & import);
//                            1.9 C Task 10: a slow part once 28 days old
//   · status.nextCapture   = { gesture, artist, reason }
//                            the "Next capture" card after an import
// Until now nothing produced them. This module derives them from STORED
// capture history only, through the same read models Connections uses
// (presentation/collection/collector-status.js and capture-queue.js), so the
// capture window and Connections say the same thing.
//
// It adds NO request, poll, step or page: every call here is a SELECT over
// rows the app already keeps (stream_imports, scrape_runs and the metric
// tables). It never touches the capture run, the checklist, canImport or what
// the capture reads. Any failure returns nulls (the panel then draws nothing).
//
// 1.9 C Task 10: it also returns `slowParts` = { role: lastGoodDaysAgo|null }
// for each slow part (checklist-spec `everyDays`), which the capture host
// hands to CaptureRun.setSlowPartHistory(). An unknown age is null, which
// leaves the part asked for, as on 1.8.3. slowPartsAsOf() gives the same for
// a held run as of its own start (R88).
// ─────────────────────────────────────────────────────────────────────────────

function _base(platform) {
  return String(platform || '').toLowerCase().replace(/_\d+$/, '');
}

/**
 * lastSkippedFrom(status, accountId, platform) → { roles, day } | null
 * `status` is loadCollectorStatus()'s output; the connection is the artist's
 * team (hand-capture) connection for this platform.
 */
function lastSkippedFrom(status, accountId, platform) {
  const artists = status && Array.isArray(status.artists) ? status.artists : [];
  const a = artists.find((x) => x && x.accountId === accountId);
  if (!a) return null;
  const base = _base(platform);
  const conn = (a.connections || []).find((c) => c && c.lane === 'team'
    && (c.platformKey === platform || _base(c.platformKey) === base || c.base === base));
  const cap = conn && conn.lastCapture;
  if (!cap || !cap.day || !Array.isArray(cap.skipped) || !cap.skipped.length) return null;
  return { roles: cap.skipped.map(String), day: String(cap.day) };
}

/**
 * requiredByAgeFrom(queue, accountId, platform) → [role, …] | null
 * The roles that bring the kinds a 'required_missing' queue item raises for
 * this artist and platform (G-APPLE: Apple gender and age once older than 14
 * days; 1.9 C Task 10: Spotify locations / top-cities, Pandora zip3, once 28).
 */
function requiredByAgeFrom(queue, accountId, platform) {
  const items = queue && Array.isArray(queue.items) ? queue.items : [];
  const base = _base(platform);
  const out = [];
  for (const it of items) {
    if (!it || it.tier !== 'required_missing') continue;
    if (!it.step || _base(it.step.platform) !== base) continue;
    if (!(it.artists || []).some((s) => s && s.accountId === accountId)) continue;
    for (const k of Array.isArray(it.kinds) ? it.kinds : []) {
      const role = _roleOfKind(base, String(k));
      if (!out.includes(role)) out.push(role);
    }
  }
  return out.length ? out : null;
}

function _serviceKinds() {
  const cs = require('../v2/read-models/presentation/collection/collector-status');
  return (cs.CONSTANTS && cs.CONSTANTS.SERVICE_KINDS) || {};
}

// The capture role that brings a kind (collector-status SERVICE_KINDS), so the
// panel can mark the step: Spotify country -> locations. A kind with no role
// (or Apple age / gender, whose role has the kind's name) stays as it is.
function _roleOfKind(base, kind) {
  let spec = null;
  try { spec = _serviceKinds()[base] || null; } catch (_) { spec = null; }
  const role = spec && spec.kinds && Object.prototype.hasOwnProperty.call(spec.kinds, kind) ? spec.kinds[kind] : null;
  return role ? String(role) : kind;
}

/**
 * slowPartsAsOf({ accountId, platform, asOf, db }) → { role: lastGoodDaysAgo|null }
 * 1.9 C Task 10 (R88): how old each slow part's newest stored reading was on
 * `asOf` (the window's open time, or a held run's start), in the window's
 * whole-day measure (collector-status slowKindAgesAsOf), counting only
 * readings captured at or before `asOf`. A slow part that brings more than
 * one kind takes its oldest; one whose age cannot be measured is null (asked
 * for). {} for a site with no slow part. Never throws.
 */
function slowPartsAsOf({ accountId, platform, asOf, db = null } = {}) {
  const out = {};
  try {
    const base = _base(platform);
    const slow = require('../internal-tier/observer/part-feeds').slowParts(base);
    if (!slow.length) return out;
    for (const item of slow) out[item.role] = null;
    const cs = require('../v2/read-models/presentation/collection/collector-status');
    const ages = cs.slowKindAgesAsOf({ db: db || undefined, accountId, service: base, asOf });
    const spec = _serviceKinds()[base] || null;
    for (const item of slow) {
      const kinds = spec && spec.kinds ? Object.keys(spec.kinds).filter((k) => spec.kinds[k] === item.role) : [];
      let age = kinds.length ? 0 : null;
      for (const k of kinds) {
        const a = ages[k];
        if (typeof a !== 'number' || !Number.isFinite(a)) { age = null; break; }
        age = Math.max(age, a);
      }
      out[item.role] = age;
    }
    return out;
  } catch (_) {
    for (const k of Object.keys(out)) out[k] = null;
    return out;
  }
}

/**
 * nextCaptureFrom(queue, accountId) → { gesture, artist, reason } | null
 * The highest-ranked queue item that names this artist (the queue is already
 * ordered: closing windows, required, overdue, pitching).
 */
function _withoutSlowParts(lastSkipped, platform) {
  if (!lastSkipped) return lastSkipped;
  let slow = [];
  try { slow = require('../internal-tier/observer/part-feeds').slowParts(_base(platform)).map((i) => i.role); } catch (_) { slow = []; }
  const roles = lastSkipped.roles.filter((r) => !slow.includes(r));
  return roles.length ? { ...lastSkipped, roles } : null;
}

function nextCaptureFrom(queue, accountId) {
  const items = queue && Array.isArray(queue.items) ? queue.items : [];
  for (const it of items) {
    if (!it || !it.gesture) continue;
    const sub = (it.artists || []).find((s) => s && s.accountId === accountId);
    if (!sub) continue;
    return { gesture: String(it.gesture), artist: sub.name ? String(sub.name) : null, reason: it.reason ? String(it.reason) : null };
  }
  return null;
}

function _nowIso() { return new Date().toISOString(); }

function _queue(accountId, now, db) {
  const { loadCaptureQueue } = require('../v2/read-models/presentation/collection/capture-queue');
  return loadCaptureQueue({ db: db || undefined, now, accountId });
}

/**
 * historyContext({ accountId, platform }) → { lastSkipped, requiredByAge }
 * Read once when a capture window opens.
 */
function historyContext({ accountId, platform, now = null, db = null } = {}) {
  const out = { lastSkipped: null, requiredByAge: null, slowParts: {} };
  if (!accountId || !platform) return out;
  const at = now || _nowIso();
  try {
    const { loadCollectorStatus } = require('../v2/read-models/presentation/collection/collector-status');
    out.lastSkipped = lastSkippedFrom(loadCollectorStatus({ db: db || undefined, now: at, accountId }), accountId, platform);
  } catch (_) { out.lastSkipped = null; }
  out.slowParts = slowPartsAsOf({ accountId, platform, asOf: at, db });
  // R89 (M-1): a slow part left out of a run was not due then (Save asks for
  // a due one), so it is never named as skipped.
  out.lastSkipped = _withoutSlowParts(out.lastSkipped, platform);
  try {
    out.requiredByAge = requiredByAgeFrom(_queue(accountId, at, db), accountId, platform);
  } catch (_) { out.requiredByAge = null; }
  return out;
}

/** nextCaptureFor({ accountId }) → the "Next capture" card's facts, read after an import. */
function nextCaptureFor({ accountId, now = null, db = null } = {}) {
  if (!accountId) return null;
  try { return nextCaptureFrom(_queue(accountId, now || _nowIso(), db), accountId); } catch (_) { return null; }
}

module.exports = {
  historyContext,
  nextCaptureFor,
  lastSkippedFrom,
  requiredByAgeFrom,
  slowPartsAsOf,
  nextCaptureFrom,
};
