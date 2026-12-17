'use strict';

// Journal read model (migration 056) — optimize-16 U10, 2026-09-24.
//
// Returns the owner's own notes for ONE artist. It reads no capture and
// computes no figure. House conventions (mirrored from
// saved-investigations-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY, with
//    `generatedAt: null` meaning "the read could not run" — a different fact
//    from a real empty read, which carries a real `generatedAt`.
//  - Synchronous, parameterized SQL only.
//
// ORDER: pinned first, then newest first, then id (stable across equal stamps).
// Soft-deleted rows (deleted_at set) never leave this module.
//
// THE DERIVED FIELDS: `scopeLabel` and `scopeMissing`. A release/post scope is
// resolved against THIS account's releases/posts; when it no longer resolves
// (the release was removed, the post pruned) the note keeps its ref and reports
// `scopeMissing: true` rather than silently reading as an artist-wide note.
// Labels are emitted RAW — the renderer escapes at the render site.
//
// MIGRATION 058 (optimize-16 w1a 2026-09-25, unit 1.4): every row also carries
// `kind` ('note' | 'task'), `due` (a calendar day or null), `doneAt` (an
// instant or null) and `doneAtBasis` ('marked' — the owner ticked it here;
// 'moved' — it arrived already done from the old Today list, so doneAt is the
// move time, a "by" date, not the moment it was done). `origin`/`legacyId`
// name a moved task's source. ORDER now puts OPEN TASKS first (due day
// ascending, undated last), then everything else pinned-first, newest-first —
// so the 500-row cap can never push an open task out of the panel.
//
// CHART MARKERS (2026-09-25 optimize-16 w1ai-a) do not read through that list:
// `journal:list` with `{ feed: 'markers' }` routes to loadJournalMarkerNotes,
// which has its own date ordering and its own reported cap.

const { tryDb } = require('../db/helpers/db-safe');

const MAX_ROWS = 500;
// The chart-marker feed's own cap (loadJournalMarkerNotes). Generous: markers
// are dated notes only, and a cut is reported, never silent.
const MARKER_MAX_ROWS = 2000;

const EMPTY = Object.freeze({
  notes: Object.freeze([]),
  truncated: false,
  generatedAt: null,
});

const LABEL_MAX = 60;

// Platform names as the product writes them (a post label reads
// "Instagram · …", never the storage key "instagram · …").
const PLATFORM_NAMES = Object.freeze({
  instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook',
  twitch: 'Twitch', twitter: 'X', x: 'X', threads: 'Threads', soundcloud: 'SoundCloud',
  spotify: 'Spotify', snapchat: 'Snapchat',
});

function _clip(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const chars = Array.from(s);
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : s;
}

function _payload(json) {
  try {
    const p = JSON.parse(json || '{}');
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch (_) {
    return {};
  }
}

function _rowToVm(r) {
  const payload = _payload(r.payload_json);
  const kind = r.kind === 'task' ? 'task' : 'note';
  let scopeLabel = '';
  let scopeMissing = false;
  if (r.scope_type === 'release') {
    scopeMissing = r.release_title == null;
    scopeLabel = scopeMissing ? 'A removed release' : _clip(r.release_title);
  } else if (r.scope_type === 'post') {
    scopeMissing = r.post_found == null;
    if (scopeMissing) {
      scopeLabel = 'A removed post';
    } else {
      const text = _clip(r.post_title || r.post_caption);
      const platform = PLATFORM_NAMES[String(r.post_platform || '').toLowerCase()] || r.post_platform || 'Post';
      scopeLabel = text ? `${platform} post · ${text}` : `${platform} post`;
    }
  } else if (r.scope_type === 'date') {
    scopeLabel = r.scope_ref;
  }
  return {
    id: r.id,
    accountId: r.account_id,
    scopeType: r.scope_type,
    scopeRef: r.scope_ref == null ? null : String(r.scope_ref),
    scopeLabel,
    scopeMissing,
    body: r.body,
    pinned: r.pinned === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    kind,
    due: kind === 'task' && r.due ? String(r.due) : null,
    doneAt: kind === 'task' && r.done_at ? String(r.done_at) : null,
    doneAtBasis: kind === 'task' && r.done_at ? (payload.doneAtBasis === 'moved' ? 'moved' : 'marked') : null,
    origin: typeof payload.origin === 'string' ? payload.origin : null,
    legacyId: typeof payload.legacyId === 'string' ? payload.legacyId : null,
  };
}

const SELECT = `
  SELECT n.id, n.account_id, n.scope_type, n.scope_ref, n.body, n.pinned,
         n.created_at, n.updated_at, n.kind, n.due, n.done_at, n.payload_json,
         r.title          AS release_title,
         p.id             AS post_found,
         p.title          AS post_title,
         p.caption        AS post_caption,
         p.base_platform  AS post_platform
    FROM journal_notes n
    LEFT JOIN releases r
      ON n.scope_type = 'release' AND r.id = n.scope_ref AND r.account_id = n.account_id
    LEFT JOIN posts p
      ON n.scope_type = 'post' AND p.id = CAST(n.scope_ref AS INTEGER) AND p.account_id = n.account_id
`;

/**
 * loadJournalNotes(accountId, opts?) → { notes, truncated, generatedAt }
 *
 * opts (already validated by validateJournalListOpts):
 *   scopeType  — only notes of this scope
 *   scopeRef   — only notes pointing at this ref (requires scopeType)
 *   from / to  — inclusive ISO dates; DATE-scoped notes in that range
 *   kind       — 'note' | 'task' (058)
 */
function loadJournalNotes(accountId, opts = {}) {
  const o = opts || {};
  if (o.feed === 'markers') return loadJournalMarkerNotes(accountId, o);
  const db = tryDb();
  if (!db) return { ...EMPTY };
  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };

  const where = ['n.account_id = ?', 'n.deleted_at IS NULL'];
  const args = [accountId];
  if (o.scopeType) { where.push('n.scope_type = ?'); args.push(o.scopeType); }
  if (o.scopeRef) { where.push('n.scope_ref = ?'); args.push(String(o.scopeRef)); }
  if (o.from && o.to) { where.push('n.scope_ref >= ? AND n.scope_ref <= ?'); args.push(o.from, o.to); }
  if (o.kind) { where.push('n.kind = ?'); args.push(o.kind); }

  const rows = db.prepare(`${SELECT}
     WHERE ${where.join(' AND ')}
     ORDER BY (n.kind = 'task' AND n.done_at IS NULL) DESC,
              CASE WHEN n.kind = 'task' AND n.done_at IS NULL THEN COALESCE(n.due, '9999-12-31') END ASC,
              n.pinned DESC, n.created_at DESC, n.id ASC
     LIMIT ?`).all(...args, MAX_ROWS + 1);

  const truncated = rows.length > MAX_ROWS;
  return {
    notes: (truncated ? rows.slice(0, MAX_ROWS) : rows).map(_rowToVm),
    truncated,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * loadJournalMarkerNotes(accountId, { from?, to?, scopeType?, scopeRef? }) →
 *   { notes, truncated, generatedAt }   (the list's shape; frozen EMPTY on no DB)
 *
 * The chart-marker feed's OWN query (2026-09-25 optimize-16 w1ai-a). It used to
 * read through loadJournalNotes, whose 500-row cap is ordered for the panel
 * (open tasks first, then pinned, then newest), so on a long history an older
 * dated note could fall off a chart with no sign the list was cut. Here:
 *   · NOTES only — a task is never a marker;
 *   · every live DATE-scoped note, inside from–to when given;
 *   · plus, for a release/post chart, the live notes pointing at that
 *     release/post (their marker is the day they were written; the renderer
 *     turns created_at into a Central day, so the range here is widened by a
 *     day each side and the renderer applies the exact bound);
 *   · ordered by the marker's own date, NEWEST first, with its own cap
 *     (MARKER_MAX_ROWS) — a cut keeps the most recent markers and says so
 *     through `truncated`.
 * opts are expected to have passed validateJournalListOpts({ feed:'markers' }).
 */
function loadJournalMarkerNotes(accountId, opts = {}) {
  const db = tryDb();
  if (!db) return { ...EMPTY };
  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return { ...EMPTY };
  const o = opts || {};
  const ranged = !!(o.from && o.to);

  const dated = ["n.scope_type = 'date'"];
  const args = [accountId];
  if (ranged) { dated.push('n.scope_ref >= ? AND n.scope_ref <= ?'); args.push(o.from, o.to); }
  let which = `(${dated.join(' AND ')})`;
  if ((o.scopeType === 'release' || o.scopeType === 'post') && o.scopeRef) {
    const scoped = ['n.scope_type = ?', 'n.scope_ref = ?'];
    args.push(o.scopeType, String(o.scopeRef));
    if (ranged) {
      scoped.push("substr(n.created_at, 1, 10) >= date(?, '-1 day') AND substr(n.created_at, 1, 10) <= date(?, '+1 day')");
      args.push(o.from, o.to);
    }
    which = `(${which} OR (${scoped.join(' AND ')}))`;
  }

  const rows = db.prepare(`${SELECT}
     WHERE n.account_id = ? AND n.deleted_at IS NULL AND n.kind = 'note' AND ${which}
     ORDER BY CASE WHEN n.scope_type = 'date' THEN n.scope_ref ELSE substr(n.created_at, 1, 10) END DESC,
              n.created_at DESC, n.id ASC
     LIMIT ?`).all(...args, MARKER_MAX_ROWS + 1);

  const truncated = rows.length > MARKER_MAX_ROWS;
  return {
    notes: (truncated ? rows.slice(0, MARKER_MAX_ROWS) : rows).map(_rowToVm),
    truncated,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * loadJournalNote(accountId, id) → the one LIVE note, or null. Used by the
 * write handlers to return the row actually in the store.
 */
function loadJournalNote(accountId, id) {
  const db = tryDb();
  if (!db) return null;
  const row = db.prepare(`${SELECT}
     WHERE n.account_id = ? AND n.id = ? AND n.deleted_at IS NULL`).get(accountId, id);
  return row ? _rowToVm(row) : null;
}

module.exports = {
  loadJournalNotes, loadJournalMarkerNotes, loadJournalNote, EMPTY, MAX_ROWS, MARKER_MAX_ROWS,
};
