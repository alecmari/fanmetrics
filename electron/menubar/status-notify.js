'use strict';

// ---------------------------------------------------------------------------
// 1.6 B5 — the Mac notification for a red Status row.
//
// SOURCE: the `problems` of electron/v2/read-models/status-read-model.js
// (`problemsOf`): each red row carries a stable problem key and one short line.
//
// THROTTLE: a problem raises a notification the moment it is first seen red,
// then AT MOST ONCE PER DAY while it stays red: the next reminder is the next
// local morning at REMINDER_HOUR (the Status rail says "Next reminder tomorrow
// 09:00"). A problem that clears and returns the same day is not announced
// again; a key is forgotten only once its next-reminder time has passed and the
// problem is gone.
//
// ONE NOTIFICATION PER PASS: several eligible problems become one banner ("…
// and 1 more"), every eligible key marked. Clicking it opens Status.
//
// STATE: menubar `status-notified.json` beside settings.json, written with the
// house atomic-write helper ({ version: 1, keys: { <problemKey>: <lastMs> } }).
// Unreadable or absent = nothing notified yet.
//
// GATE: settings.statusNotifyEnabled, read `!== false` (default ON). When off
// nothing is posted and nothing is marked, so switching it back on announces
// what is still red.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { atomicWriteSync } = require('../atomic-write');

const FILE_NAME = 'status-notified.json';
const REMINDER_HOUR = 9;
const MAX_KEYS = 50;

function statusNotifiedPath(userDataDir) {
  return path.join(userDataDir, FILE_NAME);
}

function loadStatusNotified(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const keys = parsed && typeof parsed.keys === 'object' && parsed.keys && !Array.isArray(parsed.keys) ? parsed.keys : {};
    const out = {};
    for (const [k, v] of Object.entries(keys)) {
      if (typeof k === 'string' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch (_) {
    return {};
  }
}

function saveStatusNotified(filePath, keys, writer = atomicWriteSync) {
  const entries = Object.entries(keys).sort((a, b) => b[1] - a[1]).slice(0, MAX_KEYS);
  writer(filePath, JSON.stringify({ version: 1, keys: Object.fromEntries(entries) }, null, 0));
}

/** The next local REMINDER_HOUR strictly after the local day `lastMs` fell on. */
function nextReminderAfter(lastMs) {
  const d = new Date(lastMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, REMINDER_HOUR, 0, 0, 0).getTime();
}

/**
 * runStatusNotifyPass({ problems, storePath, nowMs, settings, post, writer })
 * → { posted: [{title, body, route}], marked: string[], gated: 'disabled'|null }
 */
function runStatusNotifyPass(ctx) {
  const out = { posted: [], marked: [], gated: null };
  const nowMs = Number.isFinite(ctx && ctx.nowMs) ? ctx.nowMs : Date.now();
  const settings = (ctx && ctx.settings) || {};
  if (settings.statusNotifyEnabled === false) { out.gated = 'disabled'; return out; }

  const problems = (Array.isArray(ctx && ctx.problems) ? ctx.problems : []).filter((p) => p && typeof p.key === 'string' && p.line);
  const keys = loadStatusNotified(ctx.storePath);
  const current = new Set(problems.map((p) => p.key));

  const eligible = problems.filter((p) => !Object.prototype.hasOwnProperty.call(keys, p.key) || nowMs >= nextReminderAfter(keys[p.key]));
  if (eligible.length) {
    const first = eligible[0];
    const more = eligible.length - 1;
    const n = {
      title: 'Fanmetrics',
      body: more > 0 ? `${first.line} · and ${more} more` : first.line,
      route: 'status',
    };
    try {
      if (typeof ctx.post === 'function') { ctx.post(n); out.posted.push(n); }
    } catch (_) { /* a failed post still marks: never retry-spam */ }
    for (const p of eligible) { keys[p.key] = nowMs; out.marked.push(p.key); }
  }

  // Forget a cleared problem once its reminder window has passed.
  let pruned = false;
  for (const k of Object.keys(keys)) {
    if (!current.has(k) && nowMs >= nextReminderAfter(keys[k])) { delete keys[k]; pruned = true; }
  }
  if (out.marked.length || pruned) saveStatusNotified(ctx.storePath, keys, ctx.writer);
  return out;
}

/**
 * nextReminderMs(problems, keys, nowMs) → the soonest future reminder among the
 * currently red problems that have been announced, or null (nothing red, or a
 * red problem not yet announced: that one posts on the next pass).
 */
function nextReminderMs(problems, keys, nowMs) {
  let best = null;
  for (const p of Array.isArray(problems) ? problems : []) {
    if (!p || !Object.prototype.hasOwnProperty.call(keys || {}, p.key)) continue;
    const at = nextReminderAfter(keys[p.key]);
    const t = at > nowMs ? at : nowMs;
    if (best === null || t < best) best = t;
  }
  return best;
}

module.exports = {
  runStatusNotifyPass,
  loadStatusNotified,
  saveStatusNotified,
  statusNotifiedPath,
  nextReminderAfter,
  nextReminderMs,
  REMINDER_HOUR,
  STATUS_NOTIFIED_FILE_NAME: FILE_NAME,
};
