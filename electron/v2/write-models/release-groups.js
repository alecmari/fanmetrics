'use strict';

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');

// Manual release GROUPING (album/EP rollups) — 3.5 "see an album at a glance".
//
// No streaming source carries song→album membership today (release_tracks has
// zero rows from imports), so v1 grouping is MANUAL: the user picks N per-song
// releases and groups them under a synthetic parent release. The parent is a
// regular `releases` row so the existing detail/artwork/IPC surfaces work on it,
// distinguished by TWO invariants:
//
//   1. payload_json.grouping === 'manual'  (the group marker)
//   2. canonical_key = 'group:<normalized title>' — its OWN key namespace, so a
//      group titled like an existing single can never upsert-collide with the
//      real release under UNIQUE(account_id, canonical_key). Idempotency: the
//      same title re-grouped resolves to the SAME parent row.
//
// Membership lives in release_tracks (one row per member): title mirrors the
// member release's title, isrc is the member's real ISRC when its canonical_key
// carries one (else a synthetic 'local:<member_release_id>' so the
// UNIQUE(release_id, isrc) stays idempotent — see upsertReleaseTrack's docs),
// track_number is the 1-based pick order, and payload_json.member_release_id is
// the authoritative membership pointer the read model resolves.
//
// GUARDS (semantic failures return { ok:false, code } — never throw):
//   - 'too-few-members'        : fewer than 2 distinct member ids
//   - 'unknown-member'         : a member id that isn't this account's release
//   - 'member-is-group'        : nesting — a member that is itself a group
//   - 'member-already-grouped' : a member already inside ANOTHER group
//   - 'not-a-group'            : dissolve/set-members target isn't a manual group
//
// House conventions: null on no-DB / structurally-bad args; parameterized SQL
// only; multi-statement writes inside withTransaction(); callers serialize via
// withLock(LOCK_RELEASES(accountId)).

const GROUP_TYPES = new Set(['album', 'ep']);

// Parse payload_json defensively; {} on any failure.
function _parsePayload(json) {
  if (!json) return {};
  try { return JSON.parse(json) || {}; } catch (_) { return {}; }
}

function _isManualGroup(releaseRow) {
  return _parsePayload(releaseRow && releaseRow.payload_json).grouping === 'manual';
}

// The member's real ISRC when its canonical_key is ISRC-keyed; otherwise a
// synthetic stable key so re-creating the group upserts instead of duplicating.
function _memberIsrcKey(memberRow) {
  const key = String(memberRow.canonical_key || '');
  if (key.startsWith('isrc:')) return key.slice('isrc:'.length);
  return `local:${memberRow.id}`;
}

// Validate + resolve member ids for an account. Returns
// { ok:true, members:[releaseRow] } in input order (deduped), or
// { ok:false, code } on the first guard violation. `allowGroupId` excludes the
// group being edited from the "already grouped elsewhere" check.
function _resolveMembers(db, accountId, memberReleaseIds, allowGroupId) {
  const seen = new Set();
  const ids = [];
  for (const id of memberReleaseIds) {
    if (typeof id !== 'string' || !id) return { ok: false, code: 'unknown-member' };
    if (!seen.has(id)) { seen.add(id); ids.push(id); }
  }
  if (ids.length < 2) return { ok: false, code: 'too-few-members' };

  const getRelease = db.prepare(
    'SELECT id, title, canonical_key, payload_json FROM releases WHERE id = ? AND account_id = ?'
  );
  // A member is "already grouped" when ANY release_tracks row owned by one of
  // this account's releases points at it via payload member_release_id —
  // except rows owned by `allowGroupId` (editing a group keeps its own members).
  const findParent = db.prepare(`
    SELECT rt.release_id AS parent_id
      FROM release_tracks rt
      JOIN releases r ON r.id = rt.release_id
     WHERE r.account_id = ?
       AND json_extract(rt.payload_json, '$.member_release_id') = ?
     LIMIT 1
  `);

  const members = [];
  for (const id of ids) {
    const row = getRelease.get(id, accountId);
    if (!row) return { ok: false, code: 'unknown-member' };
    if (_isManualGroup(row)) return { ok: false, code: 'member-is-group' };
    const parent = findParent.get(accountId, id);
    if (parent && parent.parent_id !== allowGroupId) {
      return { ok: false, code: 'member-already-grouped' };
    }
    members.push(row);
  }
  return { ok: true, members };
}

// Wholesale-replace a group's membership rows (inside the caller's transaction).
function _writeMembership(db, groupId, members, now) {
  db.prepare('DELETE FROM release_tracks WHERE release_id = ?').run(groupId);
  const insert = db.prepare(`
    INSERT INTO release_tracks
      (id, release_id, title, isrc, track_number, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  members.forEach((m, i) => {
    insert.run(
      crypto.randomUUID(), groupId, m.title, _memberIsrcKey(m), i + 1,
      jsonStringify({ member_release_id: m.id }), now, now
    );
  });
}

/**
 * Create (or idempotently re-create) a manual release group.
 *
 * createReleaseGroup({ accountId, title, releaseType: 'album'|'ep',
 *   releaseDate?, memberReleaseIds }) →
 *   { ok:true, id, canonicalKey, memberCount } | { ok:false, code } | null
 *
 * Identity is (account_id, 'group:<normalized title>') — re-creating the same
 * title updates the parent in place and REPLACES its membership (all-or-nothing
 * inside one transaction). Members must be this account's non-group releases
 * not already inside another group.
 */
function createReleaseGroup({ accountId, title, releaseType, releaseDate = null, memberReleaseIds } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !title || !Array.isArray(memberReleaseIds)) return null;
  const type = String(releaseType || '').toLowerCase();
  if (!GROUP_TYPES.has(type)) return null;

  const normalized = normalizeReleaseTitle(title);
  if (!normalized) return null;
  const canonicalKey = `group:${normalized}`;

  const resolved = _resolveMembers(db, accountId, memberReleaseIds, null);
  // Re-creating the same group title keeps its own members legal: re-check with
  // the existing parent id excluded from the already-grouped guard.
  let existing = db.prepare(
    'SELECT id, payload_json FROM releases WHERE account_id = ? AND canonical_key = ?'
  ).get(accountId, canonicalKey);
  let members;
  if (!resolved.ok) {
    if (resolved.code === 'member-already-grouped' && existing) {
      const retry = _resolveMembers(db, accountId, memberReleaseIds, existing.id);
      if (!retry.ok) return { ok: false, code: retry.code };
      members = retry.members;
    } else {
      return { ok: false, code: resolved.code };
    }
  } else {
    members = resolved.members;
  }

  const now = nowIso();
  const groupId = existing ? existing.id : crypto.randomUUID();

  withTransaction(() => {
    // Merge the group marker over any existing payload (keeps a manually-set
    // artworkUrl across re-creates), mirroring upsertRelease's merge posture.
    const prevPayload = existing ? _parsePayload(existing.payload_json) : {};
    const payload = { ...prevPayload, grouping: 'manual' };
    db.prepare(`
      INSERT INTO releases
        (id, account_id, persona_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, canonical_key) DO UPDATE SET
        title        = excluded.title,
        release_type = excluded.release_type,
        release_date = COALESCE(excluded.release_date, releases.release_date),
        payload_json = excluded.payload_json,
        updated_at   = excluded.updated_at
    `).run(groupId, accountId, title, type, releaseDate, canonicalKey,
      jsonStringify(payload), now, now);
    _writeMembership(db, groupId, members, now);
  });

  return { ok: true, id: groupId, canonicalKey, memberCount: members.length };
}

/**
 * Replace a group's membership wholesale. Same member guards as create, except
 * membership in THIS group is allowed (that's what editing means).
 *
 * setGroupMembers({ accountId, groupId, memberReleaseIds }) →
 *   { ok:true, memberCount } | { ok:false, code } | null
 */
function setGroupMembers({ accountId, groupId, memberReleaseIds } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !groupId || !Array.isArray(memberReleaseIds)) return null;

  const group = db.prepare(
    'SELECT id, payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(groupId, accountId);
  if (!group || !_isManualGroup(group)) return { ok: false, code: 'not-a-group' };

  const resolved = _resolveMembers(db, accountId, memberReleaseIds, groupId);
  if (!resolved.ok) return { ok: false, code: resolved.code };

  const now = nowIso();
  withTransaction(() => {
    _writeMembership(db, groupId, resolved.members, now);
    db.prepare('UPDATE releases SET updated_at = ? WHERE id = ?').run(now, groupId);
  });
  return { ok: true, memberCount: resolved.members.length };
}

/**
 * Dissolve a group: delete the parent release row + its release_tracks rows.
 * Member releases (and their metric points) are UNTOUCHED — they simply return
 * to the top-level list. REFUSES to delete a release that is not a manual group
 * ({ ok:false, code:'not-a-group' }) so this can never destroy real catalog
 * data. A missing/foreign id is { ok:true, removed:false } (idempotent delete).
 *
 * dissolveGroup({ accountId, groupId }) →
 *   { ok:true, removed } | { ok:false, code:'not-a-group' } | null
 */
function dissolveGroup({ accountId, groupId } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !groupId) return null;

  const group = db.prepare(
    'SELECT id, payload_json FROM releases WHERE id = ? AND account_id = ?'
  ).get(groupId, accountId);
  if (!group) return { ok: true, removed: false };
  if (!_isManualGroup(group)) return { ok: false, code: 'not-a-group' };

  withTransaction(() => {
    db.prepare('DELETE FROM release_tracks WHERE release_id = ?').run(groupId);
    db.prepare('DELETE FROM releases WHERE id = ? AND account_id = ?').run(groupId, accountId);
  });
  return { ok: true, removed: true };
}

module.exports = {
  createReleaseGroup,
  setGroupMembers,
  dissolveGroup,
};
