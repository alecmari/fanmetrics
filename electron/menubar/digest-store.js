'use strict';

// ---------------------------------------------------------------------------
// 1.7 U11a — the Friday digests AS SENT (owner: past digests are frozen).
// One small JSON file beside settings.json:
//
//   { "version": 1,
//     "digests": [ { digestId, sentAt, sentDay, vm }, … ],   // oldest first
//     "seen":    { "<digestId>": { "<lineIndex>": "<iso>" } } }
//
// A digest is stored once, at send time, and never recomputed: ‹ › and the
// past-Fridays strip show what was actually sent, whatever the data says now.
// Seen marks are local UI state kept beside it (never inside the frozen VM).
// Written with the house atomic-write helper (tmp + fsync + rename), mode
// 0600, like notified-store.js. A missing file is an empty store. An
// unreadable one reads as empty too, but is never overwritten: the next write
// first moves it aside to friday-digests.json.corrupt-<ts> (critic F8), so
// sent digests are never destroyed. Bounded: the newest KEEP (52) digests.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWriteSync } = require('../atomic-write');

const FILE_NAME = 'friday-digests.json';
const KEEP = 52;
const ID_RE = /^dg-\d{8}-[0-9a-f]{6}$/;

function digestStorePath(userDataDir) {
  return path.join(userDataDir, FILE_NAME);
}

function _empty() { return { version: 1, digests: [], seen: {} }; }

function _corrupt() { const e = _empty(); Object.defineProperty(e, 'corrupt', { value: true }); return e; }

function loadStore(filePath) {
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (e) {
    // Only a file that is not there is empty. One that exists but cannot be
    // read (EACCES, EISDIR, …) is treated like a corrupt one: the next save
    // moves it aside first (or throws), never writes over frozen digests.
    return e && e.code === 'ENOENT' ? _empty() : _corrupt();
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.digests)) return _corrupt();
    const digests = parsed.digests.filter((d) => d && typeof d.digestId === 'string' && ID_RE.test(d.digestId)
      && typeof d.sentAt === 'string' && d.vm && typeof d.vm === 'object');
    const seen = parsed.seen && typeof parsed.seen === 'object' && !Array.isArray(parsed.seen) ? parsed.seen : {};
    return { version: 1, digests, seen };
  } catch (_) {
    return _corrupt();
  }
}

/** Move a corrupt store aside before the first write over it. Returns the new path or null. */
function _quarantine(filePath, nowMs = Date.now()) {
  const dest = `${filePath}.corrupt-${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.renameSync(filePath, dest);
    console.warn(`[digest-store] unreadable ${path.basename(filePath)} moved aside to ${path.basename(dest)}`);
    return dest;
  } catch (e) {
    console.warn('[digest-store] could not move the unreadable store aside:', e && e.message);
    return null;
  }
}

function _save(filePath, store, writer = atomicWriteSync) {
  const digests = store.digests.slice(-KEEP);
  const keep = new Set(digests.map((d) => d.digestId));
  const seen = {};
  for (const [id, marks] of Object.entries(store.seen || {})) if (keep.has(id)) seen[id] = marks;
  writer(filePath, JSON.stringify({ version: 1, digests, seen }), { mode: 0o600 });
  return digests.length;
}

/** The local calendar day of an instant ('YYYY-MM-DD'), the timer's "same day". */
function localDay(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * saveDigest(filePath, vm, { nowMs, writer }) → the stored record.
 * The VM is deep-copied through JSON at this moment: later changes to the
 * data (or to the caller's object) can never reach a sent digest.
 */
function saveDigest(filePath, vm, { nowMs = Date.now(), writer } = {}) {
  const store = loadStore(filePath);
  if (store.corrupt && !_quarantine(filePath, nowMs)) throw new Error('digest store unreadable and could not be moved aside');
  const sentAt = new Date(nowMs).toISOString();
  const sentDay = localDay(nowMs);
  const digestId = `dg-${sentDay.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
  const rec = { digestId, sentAt, sentDay, vm: JSON.parse(JSON.stringify(vm || {})) };
  store.digests.push(rec);
  _save(filePath, store, writer);
  return JSON.parse(JSON.stringify(rec));
}

/** sentOn(filePath, day) → true when a digest was already sent on that local day. */
function sentOn(filePath, day) {
  return loadStore(filePath).digests.some((d) => d.sentDay === day);
}

/**
 * loadDigest(filePath, digestId?) → DigestVM (the frozen VM + digestId,
 * sentAt, per-line seenAt, prevId, nextId) | { ok:false, code } .
 * No id: the latest.
 */
function loadDigest(filePath, digestId) {
  const store = loadStore(filePath);
  if (!store.digests.length) return { ok: false, code: 'E_NONE', error: 'No Friday digest has been sent yet.' };
  let i = store.digests.length - 1;
  if (digestId != null) {
    i = store.digests.findIndex((d) => d.digestId === digestId);
    if (i < 0) return { ok: false, code: 'E_NOT_FOUND', error: 'That digest is no longer kept.' };
  }
  const rec = store.digests[i];
  const vm = JSON.parse(JSON.stringify(rec.vm));
  const marks = store.seen[rec.digestId] || {};
  const lines = (Array.isArray(vm.lines) ? vm.lines : []).map((l, idx) => ({ ...l, seenAt: typeof marks[idx] === 'string' ? marks[idx] : null }));
  return {
    ...vm,
    ok: true,
    digestId: rec.digestId,
    sentAt: rec.sentAt,
    lines,
    prevId: i > 0 ? store.digests[i - 1].digestId : null,
    nextId: i < store.digests.length - 1 ? store.digests[i + 1].digestId : null,
  };
}

/**
 * listDigests(filePath) → [{ digestId, sentAt, quiet, count, windowLabel,
 * lines:[{ kind, section, artistName, text, notifyText }] }] newest first.
 * `lines` is each digest's lines as sent (the ≥3000 px rail lists every past
 * Friday's lines side by side without a load per week); frozen like the VM.
 */
function listDigests(filePath) {
  return loadStore(filePath).digests.slice().reverse().map((d) => ({
    digestId: d.digestId,
    sentAt: d.sentAt,
    quiet: !!(d.vm && d.vm.quiet),
    count: d.vm && Number.isInteger(d.vm.total) ? d.vm.total : (d.vm && Array.isArray(d.vm.lines) ? d.vm.lines.length : 0),
    windowLabel: (d.vm && typeof d.vm.windowLabel === 'string') ? d.vm.windowLabel : null,
    lines: (d.vm && Array.isArray(d.vm.lines) ? d.vm.lines : []).slice(0, 5).map((l) => ({
      kind: l && l.kind ? l.kind : null,
      section: l && l.section ? l.section : null,
      artistName: l && l.artistName ? l.artistName : null,
      text: l && typeof l.text === 'string' ? l.text : null,
      notifyText: l && typeof l.notifyText === 'string' ? l.notifyText : null,
    })),
  }));
}

/** markSeen(filePath, digestId, lineIndex, { nowMs, writer }) → { ok } | { ok:false, code }. */
function markSeen(filePath, digestId, lineIndex, { nowMs = Date.now(), writer } = {}) {
  const store = loadStore(filePath);
  const rec = store.digests.find((d) => d.digestId === digestId);
  if (!rec) return { ok: false, code: 'E_NOT_FOUND', error: 'That digest is no longer kept.' };
  const n = Array.isArray(rec.vm.lines) ? rec.vm.lines.length : 0;
  if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= n) return { ok: false, code: 'E_INVALID', error: 'No such line.' };
  const marks = store.seen[digestId] || (store.seen[digestId] = {});
  if (!marks[lineIndex]) {
    marks[lineIndex] = new Date(nowMs).toISOString();
    _save(filePath, store, writer);
  }
  return { ok: true };
}

module.exports = {
  digestStorePath, loadStore, saveDigest, sentOn, loadDigest, listDigests, markSeen, localDay,
  DIGEST_FILE_NAME: FILE_NAME, DIGEST_KEEP: KEEP, DIGEST_ID_RE: ID_RE,
};
