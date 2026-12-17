'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { withTransaction } = require('../db/index');

// post-group-overrides.js — creative grouping overrides write-model (migration 055).
//
// SQLite-native (no JSON source of truth), LOCAL-ONLY (never publishable: the
// sync outbox permit list is exactly ['observations']). Scope is artist
// (account_id). Callers serialize via withLock(LOCK_POST_GROUPS(accountId))
// from electron/shared/locks.js, exactly as Attribution callers hold
// LOCK_ATTRIBUTION around post-release-links.js. Every function here is
// synchronous and opens its own withTransaction(), so it must NOT be called
// from inside another open transaction (withTransaction does not nest).
//
// Identity: overrides key on posts.id (UNIQUE(post_id), FK ON DELETE CASCADE).
// posts.id survives re-ingest — upsertPost UPSERTs on the external-id triple and
// the Facebook id-flip merge updates the surviving row in place — see the 055
// header for the evidence, the full list of paths that delete posts rows
// (accounts.js purges + scripts/cleanup-fb-junk-posts.mjs), and two latent risks:
// a posts-table rebuild migration cascade-deletes every override unless it saves
// and restores this table, and purgeAccountData removes overrides permanently
// (no JSON copy — only a DB backup or workspace export restores them). Any new
// out-of-app delete of posts must turn foreign_keys ON and delete the override
// row explicitly, as the cleanup script does.
//
// Contract:
//   - assignGroup / assignSolo validate EVERY post (exists, belongs to accountId,
//     not soft-deleted) before writing, inside one transaction. Any failure
//     throws a PostGroupOverrideError with a stable .code and writes nothing.
//   - One row per post. An identical re-application is a no-op write (the
//     DO UPDATE is guarded by a "something actually differs" WHERE, so
//     changes = 0 and updated_at is untouched). An undone row is revived in
//     place; created_at is always preserved.
//   - undoOverrides is non-destructive: it sets undone_at and never deletes.
//
// Return convention matches the house: null when SQLite is unavailable.

const GROUP_ID_MAX_LENGTH = 120;
const GROUP_ID_PATTERN = /^[a-z0-9:_-]+$/;
const SOLO_PREFIX = 'solo:';
const REASON_MAX_LENGTH = 500;
const SOURCES = Object.freeze(['manual', 'suggestion-accepted']);

const CODES = Object.freeze({
  INVALID_ACCOUNT: 'E_POST_GROUP_INVALID_ACCOUNT',
  INVALID_POST_IDS: 'E_POST_GROUP_INVALID_POST_IDS',
  INVALID_GROUP_ID: 'E_POST_GROUP_INVALID_GROUP_ID',
  RESERVED_GROUP_ID: 'E_POST_GROUP_RESERVED_GROUP_ID',
  INVALID_OPTIONS: 'E_POST_GROUP_INVALID_OPTIONS',
  POST_NOT_FOUND: 'E_POST_GROUP_POST_NOT_FOUND',
  POST_WRONG_ACCOUNT: 'E_POST_GROUP_POST_WRONG_ACCOUNT',
  POST_DELETED: 'E_POST_GROUP_POST_DELETED',
  // reviveOverrides (1.9 D Content Task 8): refusals returned, never thrown.
  RESTORE_STALE: 'E_POST_GROUP_RESTORE_STALE',
  RESTORE_WRONG_ACCOUNT: 'E_POST_GROUP_RESTORE_WRONG_ACCOUNT',
  RESTORE_MISMATCH: 'E_POST_GROUP_RESTORE_MISMATCH',
});

// What a refused restore says (plain words; the grouping stays as it is).
const RESTORE_REFUSAL = Object.freeze({
  [CODES.RESTORE_STALE]: 'These uploads changed after they were ungrouped, so the grouping was not put back.',
  [CODES.RESTORE_WRONG_ACCOUNT]: 'These uploads belong to another artist, so the grouping was not put back.',
  [CODES.RESTORE_MISMATCH]: 'These uploads were not ungrouped together, so the grouping was not put back.',
});

class PostGroupOverrideError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'PostGroupOverrideError';
    this.code = code;
    this.details = details;
  }
}

function _fail(code, message, details) {
  throw new PostGroupOverrideError(code, message, details);
}

function _checkAccount(accountId) {
  if (typeof accountId !== 'string' || accountId.length === 0) {
    _fail(CODES.INVALID_ACCOUNT, 'accountId must be a non-empty string');
  }
}

// Positive integers only (posts.id), de-duplicated, order preserved.
function _normalizePostIds(postIds) {
  if (!Array.isArray(postIds) || postIds.length === 0) {
    _fail(CODES.INVALID_POST_IDS, 'postIds must be a non-empty array of posts.id integers');
  }
  const out = [];
  const seen = new Set();
  for (const id of postIds) {
    if (!Number.isInteger(id) || id <= 0) {
      _fail(CODES.INVALID_POST_IDS, `postIds contains a non-integer or non-positive id: ${String(id)}`, { postId: id });
    }
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

/**
 * Normalize + validate a group id: lowercased, non-empty, [a-z0-9:_-], at most
 * 120 characters. The 'solo:' prefix is reserved for assignSolo.
 */
function normalizeGroupId(groupId, { allowSolo = false } = {}) {
  if (typeof groupId !== 'string') {
    _fail(CODES.INVALID_GROUP_ID, 'groupId must be a string');
  }
  const g = groupId.toLowerCase();
  if (g.length === 0) _fail(CODES.INVALID_GROUP_ID, 'groupId must be non-empty');
  if (g.length > GROUP_ID_MAX_LENGTH) {
    _fail(CODES.INVALID_GROUP_ID, `groupId must be at most ${GROUP_ID_MAX_LENGTH} characters`);
  }
  if (!GROUP_ID_PATTERN.test(g)) {
    _fail(CODES.INVALID_GROUP_ID, 'groupId may only contain a-z, 0-9, ":", "_" and "-"');
  }
  if (!allowSolo && g.startsWith(SOLO_PREFIX)) {
    _fail(CODES.RESERVED_GROUP_ID, `the "${SOLO_PREFIX}" prefix is reserved for assignSolo`);
  }
  return g;
}

function _normalizeOptions(opts) {
  const o = opts == null ? {} : opts;
  if (typeof o !== 'object') _fail(CODES.INVALID_OPTIONS, 'options must be an object');
  const source = o.source === undefined ? 'manual' : o.source;
  if (!SOURCES.includes(source)) {
    _fail(CODES.INVALID_OPTIONS, `source must be one of [${SOURCES.join(', ')}]`);
  }
  let reason = o.reason === undefined ? null : o.reason;
  if (reason !== null) {
    if (typeof reason !== 'string') _fail(CODES.INVALID_OPTIONS, 'reason must be a string or null');
    if (reason.length > REASON_MAX_LENGTH) {
      _fail(CODES.INVALID_OPTIONS, `reason must be at most ${REASON_MAX_LENGTH} characters`);
    }
  }
  const rulesVersion = o.rulesVersion === undefined ? null : o.rulesVersion;
  if (rulesVersion !== null && (!Number.isInteger(rulesVersion) || rulesVersion < 0)) {
    _fail(CODES.INVALID_OPTIONS, 'rulesVersion must be a non-negative integer or null');
  }
  return { source, reason, rulesVersion };
}

// Must run inside the caller's transaction. Throws before any write.
function _assertPostsWritable(db, accountId, ids) {
  const probe = db.prepare('SELECT id, account_id, deleted_at FROM posts WHERE id = ?');
  const notFound = [];
  const wrongAccount = [];
  const deleted = [];
  for (const id of ids) {
    const row = probe.get(id);
    if (!row) notFound.push(id);
    else if (row.account_id !== accountId) wrongAccount.push(id);
    else if (row.deleted_at != null) deleted.push(id);
  }
  if (notFound.length) {
    _fail(CODES.POST_NOT_FOUND, `posts not found: ${notFound.join(', ')}`, { postIds: notFound });
  }
  if (wrongAccount.length) {
    _fail(CODES.POST_WRONG_ACCOUNT, `posts do not belong to this account: ${wrongAccount.join(', ')}`,
      { postIds: wrongAccount });
  }
  if (deleted.length) {
    _fail(CODES.POST_DELETED, `posts are deleted: ${deleted.join(', ')}`, { postIds: deleted });
  }
}

// Shared by assignGroup and assignSolo. `groupFor(id)` yields each post's group.
function _writeOverrides(db, accountId, ids, groupFor, options) {
  return withTransaction(() => {
    _assertPostsWritable(db, accountId, ids);
    const ts = nowIso();
    const upsert = db.prepare(`
      INSERT INTO post_group_overrides
        (account_id, post_id, group_id, source, reason, rules_version, created_at, updated_at, undone_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(post_id) DO UPDATE SET
        account_id    = excluded.account_id,
        group_id      = excluded.group_id,
        source        = excluded.source,
        reason        = excluded.reason,
        rules_version = excluded.rules_version,
        updated_at    = excluded.updated_at,
        undone_at     = NULL
      WHERE post_group_overrides.undone_at IS NOT NULL
         OR post_group_overrides.account_id    IS NOT excluded.account_id
         OR post_group_overrides.group_id      IS NOT excluded.group_id
         OR post_group_overrides.source        IS NOT excluded.source
         OR post_group_overrides.reason        IS NOT excluded.reason
         OR post_group_overrides.rules_version IS NOT excluded.rules_version
    `);
    let written = 0;
    for (const id of ids) {
      const res = upsert.run(accountId, id, groupFor(id), options.source, options.reason,
        options.rulesVersion, ts, ts);
      written += Number(res.changes) || 0;
    }
    return { written, unchanged: ids.length - written };
  });
}

/**
 * assignGroup(accountId, postIds, groupId, { reason, source='manual', rulesVersion })
 *   → { ok, groupId, postIds, written, unchanged } | null (SQLite unavailable).
 * Pins every post in postIds to groupId, all-or-nothing. Throws
 * PostGroupOverrideError (stable .code) on any invalid argument or post.
 */
function assignGroup(accountId, postIds, groupId, opts = {}) {
  _checkAccount(accountId);
  const ids = _normalizePostIds(postIds);
  const g = normalizeGroupId(groupId, { allowSolo: false });
  const options = _normalizeOptions(opts);
  const db = getDbSafe();
  if (!db) return null;
  const { written, unchanged } = _writeOverrides(db, accountId, ids, () => g, options);
  return { ok: true, groupId: g, postIds: ids, written, unchanged };
}

/** The forced-singleton group id for a post: 'solo:<posts.id>'. */
function soloGroupId(postId) {
  return `${SOLO_PREFIX}${postId}`;
}

/**
 * assignSolo(accountId, postId, { reason, source='manual', rulesVersion })
 *   → { ok, groupId, postIds, written, unchanged } | null.
 * Forces one post into its own group ('solo:<posts.id>').
 */
function assignSolo(accountId, postId, opts = {}) {
  _checkAccount(accountId);
  const ids = _normalizePostIds([postId]);
  const options = _normalizeOptions(opts);
  const db = getDbSafe();
  if (!db) return null;
  const g = soloGroupId(ids[0]);
  const { written, unchanged } = _writeOverrides(db, accountId, ids, () => g, options);
  return { ok: true, groupId: g, postIds: ids, written, unchanged };
}

/**
 * undoOverrides(accountId, postIds) → { ok, undone, undoneAt } | null.
 * Sets undone_at on each LIVE override of this account; never deletes. Ids with
 * no live row (never overridden, already undone, or another account's) count 0,
 * so the call is idempotent and can never touch another tenant. `undoneAt` is
 * the stamp it wrote (undone_at = updated_at = undoneAt on every row it set
 * aside), or null when it set none aside; reviveOverrides takes it back.
 */
function undoOverrides(accountId, postIds) {
  _checkAccount(accountId);
  const ids = _normalizePostIds(postIds);
  const db = getDbSafe();
  if (!db) return null;
  const { undone, ts } = withTransaction(() => {
    const at = nowIso();
    const stmt = db.prepare(`
      UPDATE post_group_overrides SET undone_at = ?, updated_at = ?
      WHERE account_id = ? AND post_id = ? AND undone_at IS NULL
    `);
    let n = 0;
    for (const id of ids) n += Number(stmt.run(at, at, accountId, id).changes) || 0;
    return { undone: n, ts: at };
  });
  return { ok: true, undone, undoneAt: undone > 0 ? ts : null };
}

// An undone_at stamp as nowIso() writes it: a UTC instant, nothing else.
const STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function _normalizeStamp(undoneAt) {
  if (typeof undoneAt !== 'string' || !STAMP_PATTERN.test(undoneAt) || !Number.isFinite(Date.parse(undoneAt))) {
    _fail(CODES.INVALID_OPTIONS, 'undoneAt must be the time the ungroup returned');
  }
  return undoneAt;
}

function _restoreRefusal(code) {
  return { ok: false, restored: 0, code, error: RESTORE_REFUSAL[code] };
}

/**
 * reviveOverrides(accountId, postIds, undoneAt)
 *   → { ok: true, restored } | { ok: false, restored: 0, code, error } | null.
 * 1.9 D Content Task 8 (post-groups:restore): puts back EXACTLY the override
 * rows one undoOverrides call set aside, so an ungroup can be undone. Every
 * named post must have a row of this artist with undone_at = undoneAt and
 * updated_at = undoneAt (nothing written to it since); all of them one group,
 * not a 'solo:' row; the named posts are every row that group set aside at that
 * stamp; and no row of this artist is live in that group again. Then, in one
 * transaction, undone_at goes back to NULL and updated_at is bumped. source,
 * reason, rules_version, group_id and created_at are never written. Anything
 * else is refused with plain words and nothing is written (returned, not
 * thrown, so the screen can say it). Bad arguments throw PostGroupOverrideError.
 */
function reviveOverrides(accountId, postIds, undoneAt) {
  _checkAccount(accountId);
  const ids = _normalizePostIds(postIds);
  const stamp = _normalizeStamp(undoneAt);
  const db = getDbSafe();
  if (!db) return null;
  return withTransaction(() => {
    const rowOf = db.prepare(`
      SELECT account_id, group_id, undone_at, updated_at FROM post_group_overrides WHERE post_id = ?
    `);
    const postAccount = db.prepare('SELECT account_id FROM posts WHERE id = ?');
    const rows = [];
    for (const id of ids) {
      const row = rowOf.get(id);
      const owner = row ? row.account_id : (postAccount.get(id) || {}).account_id;
      if (owner != null && owner !== accountId) return _restoreRefusal(CODES.RESTORE_WRONG_ACCOUNT);
      rows.push(row || null);
    }
    if (rows.some((r) => !r || r.undone_at !== stamp || r.updated_at !== stamp)) {
      return _restoreRefusal(CODES.RESTORE_STALE);
    }
    const groupId = rows[0].group_id;
    if (rows.some((r) => r.group_id !== groupId) || String(groupId).startsWith(SOLO_PREFIX)) {
      return _restoreRefusal(CODES.RESTORE_MISMATCH);
    }
    const setAside = db.prepare(`
      SELECT COUNT(*) AS n FROM post_group_overrides
      WHERE account_id = ? AND group_id = ? AND undone_at = ?
    `).get(accountId, groupId, stamp).n;
    if (Number(setAside) !== ids.length) return _restoreRefusal(CODES.RESTORE_MISMATCH);
    const liveAgain = db.prepare(`
      SELECT COUNT(*) AS n FROM post_group_overrides
      WHERE account_id = ? AND group_id = ? AND undone_at IS NULL
    `).get(accountId, groupId).n;
    if (Number(liveAgain) > 0) return _restoreRefusal(CODES.RESTORE_STALE);
    const ts = nowIso();
    const stmt = db.prepare(`
      UPDATE post_group_overrides SET undone_at = NULL, updated_at = ?
      WHERE account_id = ? AND post_id = ? AND group_id = ? AND undone_at = ? AND updated_at = ?
    `);
    let n = 0;
    for (const id of ids) n += Number(stmt.run(ts, accountId, id, groupId, stamp, stamp).changes) || 0;
    if (n !== ids.length) throw new Error('post-groups restore: rows moved during the write'); // rolls back
    return { ok: true, restored: n };
  });
}

/**
 * listLiveOverrides(accountId)
 *   → [{ postId, groupId, source, reason, rulesVersion, updatedAt }] | null.
 * Live rows only (undone_at IS NULL), ordered by group then post. Rows whose post
 * is currently soft-deleted are INCLUDED — they are still live corrections and
 * re-apply if the post is revived; hiding deleted posts is the read model's job.
 */
function listLiveOverrides(accountId) {
  _checkAccount(accountId);
  const db = getDbSafe();
  if (!db) return null;
  return db.prepare(`
    SELECT post_id, group_id, source, reason, rules_version, updated_at
    FROM post_group_overrides
    WHERE account_id = ? AND undone_at IS NULL
    ORDER BY group_id, post_id
  `).all(accountId).map((r) => ({
    postId: r.post_id,
    groupId: r.group_id,
    source: r.source,
    reason: r.reason,
    rulesVersion: r.rules_version,
    updatedAt: r.updated_at,
  }));
}

// ── IPC payload validators (optimize-16 w0-7) ────────────────────────────────
//
// The post-groups:* channels (electron/ipc-contract.js POST_GROUPS) validate the
// renderer's payload SHAPE here, next to the rules they feed, exactly as
// journal.js does for journal:*. Each returns a clean copy or throws a
// PostGroupOverrideError with a stable .code; the write functions above then
// re-check everything that needs the database (post exists, belongs to the
// artist, not deleted). Unknown keys are dropped, never forwarded.
//
// A group is at most 50 placements: one creative on every connected account
// with room to spare, and a hard bound on the transaction size.
const MAX_GROUP_POSTS = 50;

function _plainObject(payload, what) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    _fail(CODES.INVALID_OPTIONS, `${what} must be an object`);
  }
  return payload;
}

function _boundedPostIds(postIds, min) {
  const ids = _normalizePostIds(postIds);
  if (ids.length > MAX_GROUP_POSTS) {
    _fail(CODES.INVALID_POST_IDS, `at most ${MAX_GROUP_POSTS} posts can be grouped at once`);
  }
  if (ids.length < min) {
    _fail(CODES.INVALID_POST_IDS, `a group needs at least ${min} different posts`);
  }
  return ids;
}

/**
 * validateCreateGroupPayload({ postIds, groupId?, source?, reason?, rulesVersion? })
 *   → { postIds, groupId: string|null, options: { source, reason, rulesVersion } }
 * postIds: 2..50 distinct positive integers. groupId: optional; when absent the
 * handler mints one from the member set (creativeGroupId). 'solo:' is refused
 * here — a split goes through post-groups:split.
 */
function validateCreateGroupPayload(payload) {
  const p = _plainObject(payload, 'post-groups:create payload');
  const postIds = _boundedPostIds(p.postIds, 2);
  const groupId = p.groupId === undefined || p.groupId === null
    ? null
    : normalizeGroupId(p.groupId, { allowSolo: false });
  const options = _normalizeOptions({ source: p.source, reason: p.reason, rulesVersion: p.rulesVersion });
  return { postIds, groupId, options };
}

/**
 * validateSplitPayload({ postId, reason? }) → { postId, options }
 * One post per call: the post is forced to stand on its own ('solo:<id>').
 */
function validateSplitPayload(payload) {
  const p = _plainObject(payload, 'post-groups:split payload');
  const [postId] = _normalizePostIds([p.postId]);
  const options = _normalizeOptions({ reason: p.reason });
  return { postId, options };
}

/**
 * validateUndoPayload({ postIds }) → { postIds }
 * 1..50 posts whose live override is set aside (undone_at); they return to
 * automatic grouping. Never deletes.
 */
function validateUndoPayload(payload) {
  const p = _plainObject(payload, 'post-groups:undo payload');
  return { postIds: _boundedPostIds(p.postIds, 1) };
}

/**
 * validateRestorePayload({ postIds, undoneAt }) → { postIds, undoneAt }
 * 1..50 posts and the stamp their ungroup returned (1.9 D Content Task 8).
 */
function validateRestorePayload(payload) {
  const p = _plainObject(payload, 'post-groups:restore payload');
  return { postIds: _boundedPostIds(p.postIds, 1), undoneAt: _normalizeStamp(p.undoneAt) };
}

module.exports = {
  CODES,
  MAX_GROUP_POSTS,
  validateCreateGroupPayload,
  validateSplitPayload,
  validateUndoPayload,
  validateRestorePayload,
  SOURCES,
  GROUP_ID_MAX_LENGTH,
  SOLO_PREFIX,
  PostGroupOverrideError,
  normalizeGroupId,
  soloGroupId,
  assignGroup,
  assignSolo,
  undoOverrides,
  reviveOverrides,
  listLiveOverrides,
};
