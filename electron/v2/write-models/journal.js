'use strict';

// Journal note writes (migration 056) — SQLite-native, no JSON source of truth,
// artist-scoped (account_id FK CASCADE). optimize-16 U10, 2026-09-24.
//
// A note is the owner's own plain text. Nothing here writes a figure. Every
// write is a single parameterized statement (better-sqlite3 is synchronous, so
// each one is atomic on its own); there is no uniqueness rule to race on, which
// is why — unlike 047/048 — the handlers need no per-account withLock.
//
// The boundary validators live beside the write model (rather than in
// electron/shared/validate.js) because this unit's territory is the journal
// files only; they follow validate.js's rules exactly — throw an Error whose
// message is safe to show, trim + NFC, reject control characters, hard length
// caps. The handlers call them and turn a throw into `{ error }`.
//
// Migration 058 (optimize-16 w1a 2026-09-25, unit 1.4): an entry is a NOTE or
// a TASK. A task may carry a due day and a done moment. The four journal:*
// IPC handlers spread the validated object straight into createNote /
// updateNote, so the new fields (kind, due, done, origin, legacyId) flow
// through the existing channels — no new channel was needed.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

const SCOPE_TYPES = Object.freeze(['artist', 'release', 'post', 'date']);
// Migration 058 (optimize-16 w1a 2026-09-25, unit 1.4): an entry is a note or
// a task. A task may carry a due DAY and is either open (done_at NULL) or done.
const KINDS = Object.freeze(['note', 'task']);
// Where an entry came from, when it was not typed into the Journal itself.
// 'today-tasks' = moved from the Today board's per-Mac task list
// (today.tasks.v1.<artistId>) by the Journal adapter's one-time move.
const ORIGINS = Object.freeze(['today-tasks']);
const LEGACY_ID_MAX = 200;
const BODY_MAX = 4000;
const REF_MAX = 128;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Release ids are app-minted opaque strings (uuids today); keep the shape tight
// so a ref can never carry a path, a quote or whitespace.
const RELEASE_REF_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const POST_REF_RE = /^[1-9][0-9]{0,15}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// C0 controls except \t and \n, DEL, and C1 controls. \r is normalized away
// before this runs.
// eslint-disable-next-line no-control-regex
const BODY_CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

function _fail(msg) { throw new Error(msg); }

function _isPlainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

/** validateJournalNoteId(id) → id. Ids are minted by createNote (uuid). */
function validateJournalNoteId(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) _fail('Invalid note id.');
  return id.toLowerCase();
}

/** validateJournalBody(body) → normalized body (trimmed, NFC, \n line ends). */
function validateJournalBody(body) {
  if (typeof body !== 'string') _fail('A note needs some text.');
  const text = body.replace(/\r\n?/g, '\n').normalize('NFC').trim();
  if (!text) _fail('A note needs some text.');
  if (Array.from(text).length > BODY_MAX) _fail(`A note can be at most ${BODY_MAX} characters.`);
  if (BODY_CONTROL_RE.test(text)) _fail('A note cannot contain control characters.');
  return text;
}

function _validDate(ref) {
  const m = DATE_RE.exec(ref);
  if (!m) return false;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (y < 1970 || y > 2200) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/**
 * validateJournalScope(scopeType, scopeRef) → { scopeType, scopeRef }.
 * 'artist' carries no ref (null); every other scope requires one of its shape.
 */
function validateJournalScope(scopeType, scopeRef) {
  const type = scopeType == null ? 'artist' : scopeType;
  if (typeof type !== 'string' || !SCOPE_TYPES.includes(type)) _fail('Unknown note scope.');
  if (type === 'artist') {
    if (scopeRef != null && scopeRef !== '') _fail('An artist note does not point at anything.');
    return { scopeType: 'artist', scopeRef: null };
  }
  let ref = scopeRef;
  if (type === 'post' && typeof ref === 'number' && Number.isSafeInteger(ref) && ref > 0) ref = String(ref);
  if (typeof ref !== 'string' || !ref || ref.length > REF_MAX) _fail('That note scope is missing what it points at.');
  if (type === 'release' && !RELEASE_REF_RE.test(ref)) _fail('Invalid release reference.');
  if (type === 'post' && !POST_REF_RE.test(ref)) _fail('Invalid post reference.');
  if (type === 'date' && !_validDate(ref)) _fail('A dated note needs a real calendar date (YYYY-MM-DD).');
  return { scopeType: type, scopeRef: ref };
}

/** validateJournalKind(kind) → 'note' | 'task' (absent → 'note'). */
function validateJournalKind(kind) {
  if (kind == null) return 'note';
  if (typeof kind !== 'string' || !KINDS.includes(kind)) _fail('An entry is a note or a task.');
  return kind;
}

/** validateJournalDue(due) → 'YYYY-MM-DD' | null. A due DAY, never an instant. */
function validateJournalDue(due) {
  if (due == null || due === '') return null;
  if (typeof due !== 'string' || !_validDate(due)) _fail('A due date must be a real calendar date (YYYY-MM-DD).');
  return due;
}

const CREATE_KEYS = ['body', 'scopeType', 'scopeRef', 'pinned', 'kind', 'due', 'done', 'origin', 'legacyId'];

/**
 * validateJournalCreate(payload) →
 *   { body, scopeType, scopeRef, pinned, kind, due, done, origin, legacyId }.
 * `due` and `done` belong to tasks only; `origin`/`legacyId` are the one-time
 * move's provenance (a moved task keeps the id it had in the old list so a
 * retried move can never duplicate it).
 */
function validateJournalCreate(payload) {
  if (!_isPlainObject(payload)) _fail('Invalid note.');
  for (const k of Object.keys(payload)) {
    if (!CREATE_KEYS.includes(k)) _fail(`Unknown note field “${k}”.`);
  }
  const body = validateJournalBody(payload.body);
  const scope = validateJournalScope(payload.scopeType, payload.scopeRef);
  if (payload.pinned != null && typeof payload.pinned !== 'boolean') _fail('pinned must be true or false.');
  const kind = validateJournalKind(payload.kind);
  const due = validateJournalDue(payload.due);
  if (payload.done != null && typeof payload.done !== 'boolean') _fail('done must be true or false.');
  if (kind !== 'task' && (due || payload.done === true)) _fail('Only a task has a due date or a done state.');
  let origin = null;
  let legacyId = null;
  if (payload.origin != null) {
    if (typeof payload.origin !== 'string' || !ORIGINS.includes(payload.origin)) _fail('Unknown entry origin.');
    origin = payload.origin;
  }
  if (payload.legacyId != null) {
    if (!origin) _fail('A legacy id needs its origin.');
    if (typeof payload.legacyId !== 'string' || !payload.legacyId || payload.legacyId.length > LEGACY_ID_MAX
      || BODY_CONTROL_RE.test(payload.legacyId)) _fail('Invalid legacy id.');
    legacyId = payload.legacyId;
  }
  return { body, ...scope, pinned: payload.pinned === true, kind, due, done: payload.done === true, origin, legacyId };
}

/**
 * validateJournalPatch(patch) → a patch with at least one of
 * body / pinned / scope / kind / due / done.
 * `done: true` stamps done_at now; `done: false` reopens (done_at NULL).
 * Turning a task into a note clears its due and done (the store's CHECKs
 * refuse either on a note).
 */
function validateJournalPatch(patch) {
  if (!_isPlainObject(patch)) _fail('Invalid note change.');
  const keys = Object.keys(patch);
  for (const k of keys) {
    if (!['body', 'scopeType', 'scopeRef', 'pinned', 'kind', 'due', 'done'].includes(k)) _fail(`Unknown note field “${k}”.`);
  }
  const out = {};
  if ('body' in patch) out.body = validateJournalBody(patch.body);
  if ('pinned' in patch) {
    if (typeof patch.pinned !== 'boolean') _fail('pinned must be true or false.');
    out.pinned = patch.pinned;
  }
  if ('kind' in patch) out.kind = validateJournalKind(patch.kind);
  if ('due' in patch) out.due = validateJournalDue(patch.due);
  if ('done' in patch) {
    if (typeof patch.done !== 'boolean') _fail('done must be true or false.');
    out.done = patch.done;
  }
  if (out.kind === 'note' && ((out.due != null) || out.done === true)) {
    _fail('Only a task has a due date or a done state.');
  }
  if ('scopeType' in patch || 'scopeRef' in patch) {
    if (!('scopeType' in patch)) _fail('Changing what a note points at needs its scope type too.');
    Object.assign(out, validateJournalScope(patch.scopeType, patch.scopeRef));
  }
  if (!Object.keys(out).length) _fail('Nothing to change.');
  return out;
}

/**
 * validateJournalListOpts(opts) → { scopeType?, scopeRef?, from?, to?, kind? }
 *   | the marker feed's { feed: 'markers', … } (see _validateMarkerFeedOpts).
 * `from`/`to` (inclusive ISO dates) restrict the read to DATE-scoped notes in
 * that range. Chart markers use `feed: 'markers'`, which has its own query.
 */
function validateJournalListOpts(opts) {
  if (opts == null) return {};
  if (!_isPlainObject(opts)) _fail('Invalid journal query.');
  for (const k of Object.keys(opts)) {
    if (!['scopeType', 'scopeRef', 'from', 'to', 'kind', 'feed'].includes(k)) _fail(`Unknown journal query field “${k}”.`);
  }
  if (opts.feed != null) return _validateMarkerFeedOpts(opts);
  const out = {};
  if (opts.kind != null) out.kind = validateJournalKind(opts.kind);
  if (opts.scopeType != null) {
    if (opts.scopeRef == null || opts.scopeRef === '') {
      if (typeof opts.scopeType !== 'string' || !SCOPE_TYPES.includes(opts.scopeType)) _fail('Unknown note scope.');
      out.scopeType = opts.scopeType;
    } else {
      Object.assign(out, validateJournalScope(opts.scopeType, opts.scopeRef));
    }
  } else if (opts.scopeRef != null && opts.scopeRef !== '') {
    _fail('A scope reference needs its scope type.');
  }
  if (opts.from != null || opts.to != null) {
    if (out.scopeType && out.scopeType !== 'date') _fail('A date range only applies to dated notes.');
    if (out.scopeRef) _fail('Pass either a single date or a date range, not both.');
    const from = opts.from; const to = opts.to;
    if (typeof from !== 'string' || !_validDate(from) || typeof to !== 'string' || !_validDate(to)) {
      _fail('A date range needs real calendar dates (YYYY-MM-DD).');
    }
    if (from > to) _fail('A date range must start before it ends.');
    out.scopeType = 'date';
    out.from = from;
    out.to = to;
  }
  return out;
}

/**
 * The chart-marker feed's own query (2026-09-25 optimize-16 w1ai-a):
 *   { feed: 'markers', from?, to?, scopeType?, scopeRef? } →
 *   { feed: 'markers', from?, to?, scopeType?, scopeRef? }.
 * It reads NOTES only (a task is never a marker): every DATE-scoped note
 * (inside from–to when given) plus, when the chart has its own release/post
 * scope, the notes pointing at that release/post. It has its own ordering and
 * cap in the read model, so the panel list's 500-row cap (ordered open tasks
 * first, then pinned, then newest) can never drop an older dated note from a
 * chart without saying so.
 */
function _validateMarkerFeedOpts(opts) {
  if (opts.feed !== 'markers') _fail('Unknown journal feed.');
  if (opts.kind != null && opts.kind !== 'note') _fail('Chart markers are notes, never tasks.');
  const out = { feed: 'markers' };
  if (opts.from != null || opts.to != null) {
    const from = opts.from; const to = opts.to;
    if (typeof from !== 'string' || !_validDate(from) || typeof to !== 'string' || !_validDate(to)) {
      _fail('A date range needs real calendar dates (YYYY-MM-DD).');
    }
    if (from > to) _fail('A date range must start before it ends.');
    out.from = from;
    out.to = to;
  }
  if (opts.scopeType != null || (opts.scopeRef != null && opts.scopeRef !== '')) {
    if (opts.scopeType !== 'release' && opts.scopeType !== 'post') {
      _fail('A chart scope is a release or a post.');
    }
    Object.assign(out, validateJournalScope(opts.scopeType, opts.scopeRef));
  }
  return out;
}

// ── ownership: a scope ref must belong to THIS artist ────────────────────────
// A release/post id from a different artist would pass any shape check and
// then quietly label a note with another artist's work. Checked here, in the
// write model, so every caller is covered (047's persona-ownership rule).
function _scopeOwned(db, accountId, scopeType, scopeRef) {
  if (scopeType === 'release') {
    return !!db.prepare('SELECT 1 FROM releases WHERE id = ? AND account_id = ?').get(scopeRef, accountId);
  }
  if (scopeType === 'post') {
    return !!db.prepare('SELECT 1 FROM posts WHERE id = ? AND account_id = ?').get(Number(scopeRef), accountId);
  }
  return true;
}

function _scopeError(scopeType) {
  return scopeType === 'post'
    ? 'That post does not belong to this artist, so the note was not saved.'
    : 'That release does not belong to this artist, so the note was not saved.';
}

/**
 * createNote(opts) → { ok, id } | { ok, id, existed: true, doneCarried } |
 *   { error } | null.
 *   null  — SQLite unavailable or a required field missing.
 *   error — business-rule rejection (scope belongs to another artist / no artist).
 *   existed — a repeat of an already-moved task (same origin + legacyId);
 *             doneCarried says whether its "done" reached the open Journal task.
 * Inputs are expected to have passed validateJournalCreate already.
 */
function createNote({
  accountId, body, scopeType = 'artist', scopeRef = null, pinned = false,
  kind = 'note', due = null, done = false, origin = null, legacyId = null, id, createdAt,
} = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !body) return null;
  const account = db.prepare('SELECT 1 FROM accounts WHERE id = ? AND archived_at IS NULL').get(accountId);
  if (!account) return { error: 'That artist no longer exists, so the note was not saved.' };
  if (!_scopeOwned(db, accountId, scopeType, scopeRef)) return { error: _scopeError(scopeType) };
  const isTask = kind === 'task';

  // A moved task is written at most once: the same (origin, legacyId) for the
  // same artist is answered with the row that already holds it (live or
  // deleted — a task the owner deleted after the move is never resurrected).
  // json_valid guards the lookup: json_extract THROWS on a hand-damaged
  // payload, and one damaged row must not fail every later move.
  if (origin && legacyId) {
    const prior = db.prepare(`SELECT id FROM journal_notes
        WHERE account_id = ?
          AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.origin') END = ?
          AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.legacyId') END = ?
        LIMIT 1`).get(accountId, origin, legacyId);
    if (prior) {
      // DONE CARRIES OVER, NOTHING ELSE (2026-09-25 optimize-16 w1ai-a). The
      // Today board can write its old list back after a move, so a task the
      // owner ticked there AFTER the move arrives here as a repeat with
      // done:true. That tick must reach the Journal task, or the two lists
      // disagree for good. It is applied only to a LIVE, still-OPEN task that
      // is still a task: a deleted task is never resurrected, a task already
      // done keeps its first moment, a task the owner turned into a note stays
      // a note, and an old list saying "not done" never reopens a task (the
      // Journal is the newer record once a task has moved). The moment is
      // when this move saw it done, so the basis is 'moved' ("done by").
      let doneCarried = false;
      if (isTask && done) {
        const ts = createdAt || nowIso();
        const res = db.prepare(`UPDATE journal_notes
            SET done_at = ?, updated_at = ?,
                payload_json = json_set(payload_json, '$.doneAtBasis', 'moved')
          WHERE id = ? AND account_id = ? AND deleted_at IS NULL
            AND kind = 'task' AND done_at IS NULL AND json_valid(payload_json)
            AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.reopenedAt') END) IS NULL`)
          .run(ts, ts, prior.id, accountId);
        doneCarried = res.changes === 1;
      }
      return { ok: true, id: prior.id, existed: true, doneCarried };
    }
  }

  const rowId = id || crypto.randomUUID();
  const ts = createdAt || nowIso();
  const payload = {};
  if (origin) payload.origin = origin;
  if (legacyId) payload.legacyId = legacyId;
  // A task created already done (only the one-time move does this) has no
  // recorded completion moment: done_at is the move time, and the basis says
  // so, so the view prints "done by {date}" rather than inventing a moment.
  if (isTask && done) payload.doneAtBasis = origin ? 'moved' : 'created';
  db.prepare(`INSERT INTO journal_notes
      (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, deleted_at, payload_json,
       kind, done_at, due)
      VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?,?)`)
    .run(
      rowId, accountId, scopeType, scopeType === 'artist' ? null : String(scopeRef), String(body), pinned ? 1 : 0, ts, ts,
      JSON.stringify(payload), isTask ? 'task' : 'note', isTask && done ? ts : null, isTask && due ? due : null,
    );
  return { ok: true, id: rowId };
}

// payload_json without `doneAtBasis`. json_valid guards a hand-damaged row:
// a payload that is not JSON is left exactly as it is rather than failing the
// owner's edit (the read model already treats it as {}).
const _DROP_BASIS_EXPR = "CASE WHEN json_valid(payload_json) THEN json_remove(payload_json, '$.doneAtBasis') ELSE payload_json END";
const _DROP_BASIS_SQL = `payload_json = ${_DROP_BASIS_EXPR}`;

/**
 * updateNote({ accountId, id, patch }) → { ok, updated } | { error } | null.
 * `updated` is 0 when the id names no LIVE note for this account (deleted or
 * never existed) — the handler reports that honestly.
 */
function updateNote({ accountId, id, patch, updatedAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id || !_isPlainObject(patch)) return null;
  const sets = [];
  const args = [];
  if ('body' in patch) { sets.push('body = ?'); args.push(String(patch.body)); }
  if ('pinned' in patch) { sets.push('pinned = ?'); args.push(patch.pinned ? 1 : 0); }
  const current = ('kind' in patch || 'due' in patch || 'done' in patch)
    ? db.prepare('SELECT kind FROM journal_notes WHERE id = ? AND account_id = ? AND deleted_at IS NULL').get(id, accountId)
    : null;
  if (('kind' in patch || 'due' in patch || 'done' in patch) && !current) return { ok: true, updated: 0 };
  const kind = 'kind' in patch ? patch.kind : (current ? current.kind : null);
  if ('kind' in patch) {
    sets.push('kind = ?');
    args.push(patch.kind);
    // A task turned back into a note drops what only a task can hold,
    // including the note on how its done moment was known.
    if (patch.kind === 'note') sets.push('due = NULL', 'done_at = NULL', _DROP_BASIS_SQL);
  }
  if (kind !== 'task' && (('due' in patch && patch.due != null) || patch.done === true)) {
    return { error: 'Only a task has a due date or a done state.' };
  }
  if ('due' in patch && kind === 'task') { sets.push('due = ?'); args.push(patch.due == null ? null : String(patch.due)); }
  const stamp = updatedAt || nowIso();
  if ('done' in patch && kind === 'task') {
    // Re-marking a done task done keeps its first done moment (and whatever
    // basis that moment had). Reopening clears the moment AND its basis; a
    // later tick is a moment this app recorded, so a task that was moved in
    // already done must not keep reading "done by" after the owner reopens
    // and re-ticks it (2026-09-25 optimize-16 w1a fix round). SQLite reads
    // every SET expression against the row as it was before the UPDATE, so
    // `done_at IS NULL` below is the pre-update state.
    if (patch.done) {
      sets.push('done_at = COALESCE(done_at, ?)');
      args.push(stamp);
      sets.push(`payload_json = CASE WHEN done_at IS NULL THEN ${_DROP_BASIS_EXPR} ELSE payload_json END`);
    } else {
      // Reopening stamps reopenedAt (store audit 2026-09-25): a later repeat
      // from the old Today list saying done:true must never re-close a task
      // the owner reopened here. Only a real reopen (done_at was set) stamps.
      sets.push('done_at = NULL', `payload_json = CASE
          WHEN json_valid(payload_json) AND done_at IS NOT NULL
            THEN json_set(json_remove(payload_json, '$.doneAtBasis'), '$.reopenedAt', ?)
          WHEN json_valid(payload_json) THEN json_remove(payload_json, '$.doneAtBasis')
          ELSE payload_json END`);
      args.push(stamp);
    }
  }
  if ('scopeType' in patch) {
    if (!_scopeOwned(db, accountId, patch.scopeType, patch.scopeRef)) return { error: _scopeError(patch.scopeType) };
    sets.push('scope_type = ?', 'scope_ref = ?');
    args.push(patch.scopeType, patch.scopeType === 'artist' ? null : String(patch.scopeRef));
  }
  if (!sets.length) {
    // A patch that changes nothing (e.g. {due:null} or {done:false} on a
    // note) is a no-op success on a live note, never 'Database unavailable'.
    const live = db.prepare('SELECT 1 FROM journal_notes WHERE id = ? AND account_id = ? AND deleted_at IS NULL').get(id, accountId);
    return { ok: true, updated: live ? 1 : 0, noop: true };
  }
  sets.push('updated_at = ?');
  args.push(stamp);
  const res = db.prepare(
    `UPDATE journal_notes SET ${sets.join(', ')} WHERE id = ? AND account_id = ? AND deleted_at IS NULL`
  ).run(...args, id, accountId);
  return { ok: true, updated: res.changes };
}

/**
 * deleteNote({ accountId, id }) → { ok, removed } | null.
 * SOFT delete: stamps deleted_at; every read filters it out. `removed` is 0
 * when it was already gone (idempotent).
 */
function deleteNote({ accountId, id, deletedAt } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !id) return null;
  const ts = deletedAt || nowIso();
  const res = db.prepare(
    'UPDATE journal_notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND account_id = ? AND deleted_at IS NULL'
  ).run(ts, ts, id, accountId);
  return { ok: true, removed: res.changes };
}

module.exports = {
  SCOPE_TYPES,
  KINDS,
  ORIGINS,
  BODY_MAX,
  validateJournalKind,
  validateJournalDue,
  validateJournalNoteId,
  validateJournalBody,
  validateJournalScope,
  validateJournalCreate,
  validateJournalPatch,
  validateJournalListOpts,
  createNote,
  updateNote,
  deleteNote,
};
