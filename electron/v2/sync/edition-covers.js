'use strict';

// PLAN-SYNC-1.7 U8: cover files travel beside the editions (owner decision
// 2026-09-30: private bucket + RLS, no encryption, no HMAC names).
//
// Only the SMALL variant travels (userData/cover-cache-small/<sha1>.jpg|.png,
// written by electron/cover-protocol.js). The object name is the same sha1 the
// app already uses (cover-protocol.coverKey(url)), under
//   covers/<org uuid>/<server artist uuid>/<sha1>.<jpg|png>
// The reader materialises missing ones into its own cover-cache-small, so
// sa-cover://<sha1> resolves unchanged: cover-protocol.js needs no change.
//
// Covers referenced by travelling rows: releases.payload_json.artworkUrl (the
// artwork the discography, release detail and brief paint). A cover is uploaded
// only when the bucket does not already hold it, and downloaded only when this
// Mac does not already hold it. Nothing here fetches a remote CDN URL.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const coverProtocol = require('../../cover-protocol');

const BUCKET = 'covers';
const MAX_COVER_BYTES = 2 * 1024 * 1024; // 0010 bucket cap
// Post thumbnails (PLAN-SYNC-1.7 §7, second half): only posts published or
// captured inside this window, only ones the writer already holds in
// cover-cache-small, newest first, within a hard per-artist byte budget.
// Release covers are never counted against the budget and never pruned.
const POST_THUMB_WINDOW_DAYS = 120;
const POST_THUMB_BUDGET_BYTES = 150 * 1024 * 1024;
// <sha1>-<sha256 prefix>.<ext>: the name carries the content hash, so changed
// bytes get a new object and a stale one can never satisfy a signed hash.
const OBJECT_RE = /^([0-9a-f]{40}-[0-9a-f]{16})\.(jpg|png)$/;
function objectBase(key, sha256) { return `${key}-${String(sha256).slice(0, 16)}`; }
function fileSha256(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch (_) { return null; }
}

function coverPrefix(orgId, scopeId) { return `${orgId}/${scopeId}`; }

/** sha1 keys of every cover a travelling row of this artist references. */
function referencedCoverKeys(db, accountId) {
  const keys = new Set();
  let rows = [];
  try { rows = db.prepare('SELECT payload_json FROM releases WHERE account_id = ? ORDER BY id').all(accountId); } catch (_) { rows = []; }
  for (const r of rows) {
    let url = null;
    try { const p = JSON.parse(r.payload_json || 'null'); url = p && typeof p.artworkUrl === 'string' && p.artworkUrl ? p.artworkUrl : null; } catch (_) { url = null; }
    if (url) keys.add(coverProtocol.coverKey(url));
  }
  return [...keys].sort();
}

function parseJson(text) { try { return JSON.parse(text || 'null'); } catch (_) { return null; } }

/**
 * Post thumbnails this artist's edition carries: { entries, skipped }.
 * entries: [{ key, sha256, ext, bytes, file }] newest first; skipped: [{ key, reason }]
 * (reason: 'no-local' | 'oversize' | 'budget'). `q` is the table qualifier
 * ('' on the writer db, 'main.' on an edition build db). No fetching: a post
 * whose thumbnail is not already in cover-cache-small is simply skipped.
 */
function selectPostThumbs({ db, accountId, userDataDir, now, q = '', windowDays = POST_THUMB_WINDOW_DAYS, budgetBytes = POST_THUMB_BUDGET_BYTES, exclude }) {
  const cutoff = new Date((now ? Date.parse(now) : Date.now()) - windowDays * 86400000).toISOString();
  let rows = [];
  try {
    rows = db.prepare(`SELECT published_at, indexed_at, json_extract(payload_json, '$.cover') AS cover FROM ${q}posts WHERE account_id = ? AND deleted_at IS NULL`).all(accountId);
  } catch (_) { rows = []; }
  const newest = new Map(); // key -> newest stamp inside the window
  for (const r of rows) {
    if (typeof r.cover !== 'string' || !/^https?:\/\//.test(r.cover)) continue;
    const stamp = [r.published_at, r.indexed_at].filter((x) => typeof x === 'string' && x).sort().pop() || '';
    if (!stamp || stamp < cutoff) continue;
    const key = coverProtocol.coverKey(r.cover);
    if (exclude && exclude.has(key)) continue;
    if (!newest.has(key) || stamp > newest.get(key)) newest.set(key, stamp);
  }
  const ordered = [...newest.entries()].sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : (a[0] < b[0] ? -1 : 1))).map((e) => e[0]);
  const entries = [];
  const skipped = [];
  let total = 0;
  for (const key of ordered) {
    const file = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), userDataDir);
    if (!file) { skipped.push({ key, reason: 'no-local' }); continue; }
    let bytes;
    try { bytes = fs.readFileSync(file.file); } catch (_) { skipped.push({ key, reason: 'no-local' }); continue; }
    if (bytes.length > MAX_COVER_BYTES) { skipped.push({ key, reason: 'oversize' }); continue; }
    if (total + bytes.length > budgetBytes) { skipped.push({ key, reason: 'budget' }); continue; }
    total += bytes.length;
    entries.push({ key, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), ext: file.contentType === 'image/png' ? 'png' : 'jpg', bytes: bytes.length, file: file.file });
  }
  return { entries, skipped, totalBytes: total };
}

async function remoteNames(relay, orgId, scopeId) {
  const list = await relay.storage.list(BUCKET, coverPrefix(orgId, scopeId));
  const out = new Map();
  for (const { name } of list || []) {
    const m = OBJECT_RE.exec(String(name).split('/').pop());
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

/**
 * Writer: upload the small variant of every referenced cover the bucket lacks.
 * → { uploaded: [sha1], present: n, noLocal: [sha1], postThumbs, prunePaths? }
 * (prunePaths only with prune:false: the stale thumbnails, not yet removed).
 */
async function publishCovers({ relay, db, userDataDir, orgId, scopeId, accountId, now, budgetBytes, windowDays, prune = true }) {
  const want = referencedCoverKeys(db, accountId);
  const wantSet = new Set(want);
  const have = await remoteNames(relay, orgId, scopeId);
  const uploaded = [];
  const noLocal = [];
  let present = 0;
  const putOne = async (key, bytes, ext) => {
    const base = objectBase(key, crypto.createHash('sha256').update(bytes).digest('hex'));
    if (have.has(base)) { present += 1; return base; } // same bytes already uploaded
    await relay.storage.upload(BUCKET, `${coverPrefix(orgId, scopeId)}/${base}.${ext}`, bytes, { upsert: true });
    have.set(base, ext);
    uploaded.push(key);
    return base;
  };
  for (const key of want) {
    const file = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), userDataDir);
    if (!file) { noLocal.push(key); continue; }
    const bytes = fs.readFileSync(file.file);
    if (bytes.length > MAX_COVER_BYTES) { noLocal.push(key); continue; }
    await putOne(key, bytes, file.contentType === 'image/png' ? 'png' : 'jpg');
  }
  // Post thumbnails: window + budget; then prune what fell out of the window.
  const sel = selectPostThumbs({ db, accountId, userDataDir, now, exclude: wantSet, budgetBytes, windowDays });
  const keepBases = new Set();
  for (const e of sel.entries) keepBases.add(await putOne(e.key, fs.readFileSync(e.file), e.ext));
  const pruned = [];
  for (const [base, ext] of have) {
    const sha1 = base.slice(0, 40);
    if (wantSet.has(sha1) || keepBases.has(base)) continue; // release covers are never deleted
    // A release cover's older hashed name stays untouched too (same sha1 key).
    pruned.push(`${coverPrefix(orgId, scopeId)}/${base}.${ext}`);
  }
  // prune:false (the publisher uploads before edition_commit) hands the paths
  // back instead: a reader still on the previous head may need them until the
  // new head is committed, so the caller removes them only after the commit.
  if (pruned.length && prune) await relay.storage.remove(BUCKET, pruned);
  return {
    uploaded, present, noLocal,
    ...(prune ? {} : { prunePaths: pruned }),
    postThumbs: { count: sel.entries.length, bytes: sel.totalBytes, skipped: sel.skipped.length, skippedBudget: sel.skipped.filter((x) => x.reason === 'budget').length, pruned: pruned.length },
  };
}

/**
 * Reader: download every referenced cover this Mac lacks into
 * cover-cache-small/<sha1>.<ext> (tmp + rename).
 * `expected` is the SIGNED edition manifest's cover map { sha1: { sha256, ext } }
 * (R3): bytes are written only when their sha256 matches it. Storage is not
 * trusted (any org admin may write the bucket). A cover the manifest does not
 * list is `unverified`; bytes that do not match are `mismatched`; neither is written.
 * → { downloaded: [sha1], missingRemote: [sha1], unverified: [sha1], mismatched: [sha1] }
 */
async function receiveCovers({ relay, db, userDataDir, orgId, scopeId, accountId, expected }) {
  const signed = expected && typeof expected === 'object' ? expected : {};
  // Needed: missing locally, or held locally with bytes that differ from the
  // signed hash (the writer changed the cover after an earlier edition).
  const releaseKeys = referencedCoverKeys(db, accountId);
  // Release covers the rows reference, plus every post thumbnail the signed
  // manifest lists (only those can be verified; the rest are never asked for).
  const want = [...new Set([...releaseKeys, ...Object.keys(signed)])].sort().filter((key) => {
    const local = coverProtocol.resolveCoverFile(coverProtocol.coverUrlFor(key), userDataDir);
    if (!local) return true;
    const sig = signed[key];
    return !!(sig && typeof sig.sha256 === 'string' && fileSha256(local.file) !== sig.sha256);
  });
  const unverified = want.filter((key) => releaseKeys.includes(key) && (!signed[key] || typeof signed[key].sha256 !== 'string'));
  const toFetch = want.filter((key) => signed[key] && typeof signed[key].sha256 === 'string');
  if (!toFetch.length) return { downloaded: [], missingRemote: [], unverified, mismatched: [] };
  const have = await remoteNames(relay, orgId, scopeId);
  const downloaded = [];
  const missingRemote = [];
  const mismatched = [];
  const dir = path.join(userDataDir, coverProtocol.SMALL_DIR);
  for (const key of toFetch) {
    const base = objectBase(key, signed[key].sha256);
    const ext = have.get(base);
    if (!ext) { missingRemote.push(key); continue; }
    const bytes = await relay.storage.download(BUCKET, `${coverPrefix(orgId, scopeId)}/${base}.${ext}`);
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_COVER_BYTES) { missingRemote.push(key); continue; }
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== signed[key].sha256) { mismatched.push(key); continue; }
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${key}.${ext}`);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, target);
    downloaded.push(key);
  }
  return { downloaded, missingRemote, unverified, mismatched };
}

module.exports = { BUCKET, MAX_COVER_BYTES, POST_THUMB_WINDOW_DAYS, POST_THUMB_BUDGET_BYTES, selectPostThumbs, coverPrefix, referencedCoverKeys, publishCovers, receiveCovers };
