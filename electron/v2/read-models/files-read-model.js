'use strict';

// Files read model (migration 067, PLAN-1.7 §4.2 / §11.3). 1.7 data foundation
// 2026-10-01. Read-only, synchronous, parameterized SQL only. Records only:
// it never touches the disk, and stored paths are RELATIVE to userData/files/.
//
// House conventions (mirrored from journal-read-model):
//  - ctx.db (tests, engines) or `tryDb()`; a missing DB or a database without
//    067 returns a FRESH copy of the frozen empty with `generatedAt: null`
//    ("the read could not run"), a different fact from a real empty read.
//  - Names are emitted RAW; the renderer escapes at the render site.
//  - Previous versions (version_of set) never leave this module except through
//    listVersions; Recently Deleted rows only through the 'recently_deleted' view.
//
// NEEDS ATTENTION (a live item, any of):
//   'no-type'        type not chosen yet (NULL)
//   'no-artist'      no artist (account_id NULL)
//   'artist-removed' its artist was archived (a merge or removal elsewhere);
//                    never hidden, never auto-deleted (§11.2 orphans)
//   'artist-missing' / 'release-missing' / 'event-missing'
//                    the link points at a row that no longer exists (on the
//                    reader, an edition dropped an artist or release the
//                    writer removed, with foreign keys off)
//   'low-confidence' the type/owner came from a guess below LOW_CONFIDENCE
//
// SEARCH folds both sides the same way (NFKD, marks stripped, lower-cased) with
// a deterministic SQL function registered on the handle, so "ünïque", "UNIQUE"
// and "Ünïque" all find "Ünïque" (SQLite lower() only folds A-Z).
//
// API (args, ctx?) with ctx = { db?, now? }
//   listFiles({ view, accountId, releaseId, eventId, type, addedBy, month, collectionId, limit })
//     view: 'all' | 'artist' | 'release' | 'event' | 'type' | 'date' | 'recent'
//           | 'added_by' | 'needs_attention' | 'recently_deleted' | 'collection'
//     -> { ok, generatedAt, view, items: [ITEM], total, truncated }
//   facets()                       -> { ok, generatedAt, byArtist (org files: own row, org: true), byRelease, byType, byMonth, needsAttention,
//                                       needsAttentionByReason: { reason: n }, recentlyDeleted }
//   searchFiles({ q, limit })      -> { ok, generatedAt, q, items: [ITEM + matched: ['name'|'tag'|...]], total (all matches), truncated }
//   releaseFilesCard({ releaseId, limit }) / eventFilesCard({ eventId, limit })
//                                  -> { ok, generatedAt, count, byType, needsAttention, items,
//                                       slots: [{ type, count }] } (release: cover, press, one_sheet, bio;
//                                       event: rider, flyer; [] when the read could not run)
//   listCollections()              -> { ok, generatedAt, collections: [{ id, name, parentId, itemCount, children: [...] }] }
//   listTags({ prefix, limit })    -> { ok, generatedAt, tags: [{ id, name, count }] }
//   listVersions({ itemId })       -> { ok, generatedAt, versions: [{ id, sha256, sizeBytes, mime, storedPath, createdAt, replacedAt }] }
//   listIntake({ statuses })       -> { ok, generatedAt, rows: [{ ..., dropTarget, guessSources, daysLeft }] } (expired waiting rows are left out;
//                                     guessSources = { type, account, release, event } -> drop|name|text|exif|kind|learned|none, or null)
//
// 073 alignment (2026-10-01; every 073 field reads as before on a database at 072):
//   listFiles also takes { accountId, includeOrg, family: 'image'|'document'|'import', collectionId, cursor }
//     ANDed onto any view (keyset cursor on (created_at, id) for the newest-first views)
//     -> adds sizeBytesSum and nextCursor; needs_attention items carry suggestion { accountId, accountName, source } | null
//   facets({ accountId, includeOrg })  every count scoped; adds byFamily, total, org
//   searchFiles({ q, limit, accountId, includeOrg, collectionId })
//     -> adds name (= items), text: [ITEM + snippet + ranges], tags: [{ id, name, count }], deletedCount
//   journalFilesCard({ day, limit })   storage()   similarLive({ itemId }) -> { item: ITEM | null }
//   cards add byFamily. 'missing-copy' is a needs-attention reason; an org file is never 'no-artist'.
//   ITEM adds purgeAt, deletedBy, wasOn { label, day } | null, ownerScope, journalDay, family,
//   width, height, pages, hasText. recently_deleted is ordered soonest-gone first.
//
// ITEM = { id, displayName, type, accountId, accountName, releaseId, releaseTitle,
//          eventId, eventTitle, eventDay, addedBy, createdAt, updatedAt, deletedAt,
//          daysLeft, sha256, sizeBytes, mime, storedPath, guessConfidence,
//          versionCount, tags: [{ id, name }], needsAttention: [reason] }

const { tryDb } = require('../db/helpers/db-safe');
const { RECENTLY_DELETED_DAYS, INTAKE_KEEP_DAYS, LOW_CONFIDENCE, ITEM_TYPES, normTag, foldText, purgeAtOf } = require('../write-models/files');

const DAY_MS = 86400e3;
const MAX_ROWS = 500;
const RECENT_DAYS = 14;
const CARD_ROWS = 12;
const VIEWS = Object.freeze(['all', 'artist', 'release', 'event', 'type', 'date', 'recent', 'added_by',
  'needs_attention', 'recently_deleted', 'collection']);

const EMPTY_LIST = Object.freeze({ ok: false, generatedAt: null, items: Object.freeze([]), total: 0, truncated: false });
// Views that need an id to mean anything: without one they say so (never a throw).
const NEEDS_ID = Object.freeze({ release: ['releaseId', 'Pick a release.'], event: ['eventId', 'Pick an event.'],
  added_by: ['addedBy', 'Pick who added the files.'], collection: ['collectionId', 'Pick a collection.'] });
const EMPTY_CARD = Object.freeze({ ok: false, generatedAt: null, count: 0, byType: Object.freeze({}), needsAttention: 0, items: Object.freeze([]) });

function _db(ctx) {
  const db = (ctx && ctx.db) || tryDb();
  if (!db) return null;
  try {
    return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'file_items'").get() ? db : null;
  } catch (_) {
    return null;
  }
}
function _now(ctx) {
  const n = ctx && ctx.now;
  const t = n instanceof Date ? n.getTime() : (typeof n === 'string' ? Date.parse(n) : NaN);
  return new Date(Number.isNaN(t) ? Date.now() : t).toISOString();
}
function _has(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}
function _limit(v, dflt = MAX_ROWS) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_ROWS) : dflt;
}
function _likeEsc(s) { return s.replace(/[\\%_]/g, (c) => `\\${c}`); }

// One SELECT shape for every item list. Events are optional (066 may be absent
// on a partial schema); releases and accounts always exist.
function _select(db) {
  const ev = _has(db, 'events');
  const x = _has073(db);
  return `
    SELECT i.id, i.display_name, i.type, i.account_id, i.release_id, i.event_id, i.added_by,
           i.created_at, i.updated_at, i.deleted_at, i.guess_confidence,
           f.sha256, f.size_bytes, f.mime, f.stored_path,
           ${x ? `COALESCE(d.owner_scope, 'artist') AS owner_scope, d.deleted_by, d.was_on_label, d.was_on_day, d.journal_day,
           ff.width, ff.height, ff.pages, (fm.sha256 IS NOT NULL) AS missing_copy, (ft.file_sha IS NOT NULL) AS has_text,`
    : `'artist' AS owner_scope, NULL AS deleted_by, NULL AS was_on_label, NULL AS was_on_day, NULL AS journal_day,
           NULL AS width, NULL AS height, NULL AS pages, 0 AS missing_copy, 0 AS has_text,`}
           a.name AS account_name, a.archived_at AS account_archived_at, a.id AS account_found,
           r.title AS release_title, r.id AS release_found,
           ${ev ? 'e.title AS event_title, e.start_day AS event_day, e.id AS event_found' : 'NULL AS event_title, NULL AS event_day, NULL AS event_found'},
           (SELECT COUNT(*) FROM file_items v WHERE v.version_of = i.id) AS version_count
      FROM file_items i
      JOIN files f ON f.sha256 = i.file_sha
      LEFT JOIN accounts a ON a.id = i.account_id
      LEFT JOIN releases r ON r.id = i.release_id
      ${ev ? 'LEFT JOIN events e ON e.id = i.event_id' : ''}
      ${x ? `LEFT JOIN file_item_details d ON d.item_id = i.id LEFT JOIN file_facts ff ON ff.file_sha = i.file_sha
      LEFT JOIN files_missing fm ON fm.sha256 = i.file_sha LEFT JOIN file_text ft ON ft.file_sha = i.file_sha` : ''}`;
}

// 073 (owner scope, facts, text, missing blobs) is optional: a database at 072 reads as before.
function _has073(db) {
  return _has(db, 'file_item_details') && _has(db, 'file_facts') && _has(db, 'file_text') && _has(db, 'files_missing');
}
// SQL: this item is owned by the organisation (never 'no-artist').
function _orgSql(db) {
  return _has073(db) ? "EXISTS (SELECT 1 FROM file_item_details od WHERE od.item_id = i.id AND od.owner_scope = 'org')" : '0';
}

// Image / document / import, from the sniffed mime (never the name).
const IMPORT_MIMES = Object.freeze(['text/csv', 'text/tab-separated-values', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.apple.numbers']);
const FAMILIES = Object.freeze(['image', 'document', 'import']);
const _importIn = IMPORT_MIMES.map((m) => `'${m}'`).join(', ');
const FAMILY_SQL = `CASE WHEN ffm.mime GLOB 'image/*' THEN 'image' WHEN ffm.mime IN (${_importIn}) THEN 'import' ELSE 'document' END`;
function _familySql(family) {
  if (family === 'image') return "EXISTS (SELECT 1 FROM files fx WHERE fx.sha256 = i.file_sha AND fx.mime GLOB 'image/*')";
  if (family === 'import') return `EXISTS (SELECT 1 FROM files fx WHERE fx.sha256 = i.file_sha AND fx.mime IN (${_importIn}))`;
  return `EXISTS (SELECT 1 FROM files fx WHERE fx.sha256 = i.file_sha AND fx.mime NOT GLOB 'image/*' AND fx.mime NOT IN (${_importIn}))`;
}
function familyOf(mime) {
  if (typeof mime !== 'string') return 'document';
  if (mime.startsWith('image/')) return 'image';
  return IMPORT_MIMES.includes(mime) ? 'import' : 'document';
}

/**
 * The scope filters every list, count and search shares: { accountId,
 * includeOrg, family, collectionId }. accountId alone = that artist's files;
 * with includeOrg, the organisation's files too ("Elias Thorne and shared");
 * includeOrg alone = the organisation's files. Returns [sql, binds] ('1' = none).
 */
function _scopeSql(db, args = {}) {
  const parts = [];
  const binds = [];
  const org = args.includeOrg === true;
  if (typeof args.accountId === 'string' && args.accountId) {
    parts.push(org ? `(i.account_id = ? OR (i.account_id IS NULL AND ${_orgSql(db)}))` : 'i.account_id = ?');
    binds.push(args.accountId);
  } else if (org) {
    parts.push(`(i.account_id IS NULL AND ${_orgSql(db)})`);
  }
  if (FAMILIES.includes(args.family)) parts.push(_familySql(args.family));
  if (typeof args.collectionId === 'string' && args.collectionId) {
    parts.push(`i.id IN (SELECT ci.item_id FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
                          WHERE (ci.collection_id = ? OR c.parent_id = ?) AND c.deleted_at IS NULL)`);
    binds.push(args.collectionId, args.collectionId);
  }
  return [parts.length ? parts.join(' AND ') : '1', binds];
}

// The SQL twin of _attention(): a live current item that needs attention.
// Self-contained (EXISTS, no joined aliases) so every count can use it.
function _needsSql(db) {
  const ev = _has(db, 'events');
  return `(i.type IS NULL OR (i.account_id IS NULL AND NOT ${_orgSql(db)})
           OR (i.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts na WHERE na.id = i.account_id AND na.archived_at IS NULL))
           ${_has073(db) ? 'OR EXISTS (SELECT 1 FROM files_missing nm WHERE nm.sha256 = i.file_sha)' : ''}
           OR (i.release_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM releases nr WHERE nr.id = i.release_id))
           ${ev ? 'OR (i.event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events ne WHERE ne.id = i.event_id))' : ''}
           OR (i.guess_confidence IS NOT NULL AND i.guess_confidence < ${LOW_CONFIDENCE}))`;
}

function _attention(r) {
  const out = [];
  if (r.type == null) out.push('no-type');
  if (r.account_id == null) { if (r.owner_scope !== 'org') out.push('no-artist'); }
  else if (r.account_found == null) out.push('artist-missing');
  else if (r.account_archived_at) out.push('artist-removed');
  if (r.release_id != null && r.release_found == null) out.push('release-missing');
  if (r.event_id != null && r.event_found == null) out.push('event-missing');
  if (r.guess_confidence != null && r.guess_confidence < LOW_CONFIDENCE) out.push('low-confidence');
  if (r.missing_copy) out.push('missing-copy');
  return out;
}

// Days left, from the same purgeAt the purge uses (W.purgeAtOf / isPurgeDue).
function _daysLeft(deletedAt, nowIso) {
  const at = purgeAtOf(deletedAt);
  if (!at) return null;
  const left = (Date.parse(at) - Date.parse(nowIso)) / DAY_MS;
  // Clamped: a clock that moved backwards never shows more than 30 days.
  return Math.min(RECENTLY_DELETED_DAYS, Math.max(0, Math.ceil(left)));
}

function _tagsFor(db, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 400) {
    const part = ids.slice(i, i + 400);
    const rows = db.prepare(`SELECT it.item_id, t.id, t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id
                              WHERE it.item_id IN (${part.map(() => '?').join(',')}) ORDER BY t.name COLLATE NOCASE, t.id`).all(...part);
    for (const r of rows) {
      if (!out.has(r.item_id)) out.set(r.item_id, []);
      out.get(r.item_id).push({ id: r.id, name: r.name });
    }
  }
  return out;
}

function _items(db, rows, nowIso) {
  const tags = _tagsFor(db, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    type: r.type,
    accountId: r.account_id,
    accountName: r.account_name ?? null,
    releaseId: r.release_id,
    releaseTitle: r.release_title ?? null,
    eventId: r.event_id,
    eventTitle: r.event_title ?? null,
    eventDay: r.event_day ?? null,
    addedBy: r.added_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
    daysLeft: _daysLeft(r.deleted_at, nowIso),
    // The one source for "Gone for good": the purge takes items deleted MORE than 30 days ago.
    purgeAt: purgeAtOf(r.deleted_at),
    deletedBy: r.deleted_by ?? null,
    wasOn: r.deleted_at && r.was_on_label ? { label: r.was_on_label, day: r.was_on_day ?? null } : null,
    ownerScope: r.owner_scope || 'artist',
    journalDay: r.journal_day ?? null,
    family: familyOf(r.mime),
    width: r.width ?? null,
    height: r.height ?? null,
    pages: r.pages ?? null,
    hasText: !!r.has_text,
    sha256: r.sha256,
    sizeBytes: r.size_bytes,
    mime: r.mime,
    storedPath: r.stored_path,
    guessConfidence: r.guess_confidence,
    versionCount: r.version_count,
    tags: tags.get(r.id) || [],
    needsAttention: r.deleted_at ? [] : _attention(r),
  }));
}

// WHERE + binds + ORDER for one smart view. Every view but recently_deleted
// shows live current items only.
function _viewSql(db, view, args, nowIso) {
  const live = 'i.version_of IS NULL AND i.deleted_at IS NULL';
  const newest = 'ORDER BY i.created_at DESC, i.id';
  switch (view) {
    case 'all': return [live, [], newest];
    case 'artist':
      // accountId null = the files with no artist.
      return args.accountId == null
        ? [`${live} AND i.account_id IS NULL AND NOT ${_orgSql(db)}`, [], newest]
        : [args.includeOrg === true ? `${live} AND (i.account_id = ? OR (i.account_id IS NULL AND ${_orgSql(db)}))` : `${live} AND i.account_id = ?`,
          [args.accountId], newest];
    case 'release': return [`${live} AND i.release_id = ?`, [args.releaseId], newest];
    case 'event': return [`${live} AND i.event_id = ?`, [args.eventId], newest];
    case 'type':
      return args.type == null
        ? [`${live} AND i.type IS NULL`, [], newest]
        : [`${live} AND i.type = ?`, [args.type], newest];
    case 'date': {
      // month 'YYYY-MM' (the day it was added, UTC); without one, every file by date.
      if (args.month == null) return [live, [], newest];
      return [`${live} AND substr(i.created_at, 1, 7) = ?`, [String(args.month)], newest];
    }
    case 'recent': {
      const since = new Date(Date.parse(nowIso) - RECENT_DAYS * DAY_MS).toISOString();
      return [`${live} AND (i.created_at >= ? OR i.updated_at >= ?)`, [since, since], 'ORDER BY MAX(i.created_at, i.updated_at) DESC, i.id'];
    }
    case 'added_by': return [`${live} AND i.added_by = ?`, [args.addedBy], newest];
    case 'needs_attention': return [`${live} AND ${_needsSql(db)}`, [], newest];
    case 'recently_deleted':
      // Soonest gone first.
      return ['i.version_of IS NULL AND i.deleted_at IS NOT NULL', [], 'ORDER BY i.deleted_at ASC, i.id'];
    case 'collection':
      return [`${live} AND i.id IN (SELECT ci.item_id FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
                                     WHERE ci.collection_id = ? AND c.deleted_at IS NULL)`,
        [args.collectionId], 'ORDER BY i.display_name COLLATE NOCASE, i.id'];
    default: return null;
  }
}

function listFiles(args = {}, ctx = {}) {
  const view = args.view == null ? 'all' : args.view;
  if (!VIEWS.includes(view)) return { ...EMPTY_LIST, error: 'Unknown view.' };
  if (view === 'type' && args.type != null && !ITEM_TYPES.includes(args.type)) return { ...EMPTY_LIST, error: 'Unknown file type.' };
  const need = NEEDS_ID[view];
  if (need && (typeof args[need[0]] !== 'string' || !args[need[0]])) return { ...EMPTY_LIST, view, error: need[1] };
  const db = _db(ctx);
  if (!db) return { ...EMPTY_LIST, view };
  const nowIso = _now(ctx);
  const [vWhere, vBinds, order] = _viewSql(db, view, args, nowIso);
  // The view's own id is its filter: an 'artist' or 'collection' view is not filtered twice.
  const [sWhere, sBinds] = _scopeSql(db, {
    accountId: view === 'artist' ? null : args.accountId,
    includeOrg: view === 'artist' ? false : args.includeOrg,
    family: args.family,
    collectionId: view === 'collection' ? null : args.collectionId,
  });
  if (args.family != null && !FAMILIES.includes(args.family)) return { ...EMPTY_LIST, view, error: 'Unknown kind of file.' };
  const where = `${vWhere} AND ${sWhere}`;
  const binds = [...vBinds, ...sBinds];
  const limit = _limit(args.limit);
  const base = _select(db);
  const agg = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(f.size_bytes), 0) AS bytes FROM file_items i JOIN files f ON f.sha256 = i.file_sha
                           WHERE ${where}`).get(...binds);
  // Keyset paging on (created_at, id), for the views ordered newest first.
  const keyset = order === 'ORDER BY i.created_at DESC, i.id';
  let page = '';
  const pageBinds = [];
  if (args.cursor != null) {
    const m = keyset && typeof args.cursor === 'string' ? /^(\d{4}-[^|]+)\|(.+)$/.exec(args.cursor) : null;
    if (!m) return { ...EMPTY_LIST, view, error: 'That page can’t be loaded. Start from the top.' };
    page = 'AND (i.created_at < ? OR (i.created_at = ? AND i.id > ?))';
    pageBinds.push(m[1], m[1], m[2]);
  }
  const rows = db.prepare(`${base} WHERE ${where} ${page} ${order} LIMIT ?`).all(...binds, ...pageBinds, limit + 1);
  const more = rows.length > limit;
  if (more) rows.pop();
  const items = _items(db, rows, nowIso);
  if (view === 'needs_attention') _suggest(db, items);
  const last = rows[rows.length - 1];
  return { ok: true, generatedAt: nowIso, view, items, total: agg.n, sizeBytesSum: agg.bytes,
    truncated: more || (args.cursor == null && agg.n > rows.length),
    nextCursor: keyset && more && last ? `${last.created_at}|${last.id}` : null };
}

/**
 * Needs attention: when the intake guess named an artist from the file's own
 * text or name, and THAT field's confidence was >= LOW_CONFIDENCE (the
 * account's own, stored at stage; older rows fall back to the overall one),
 * the strip offers it ("Suggested · its text names Delia Marsh"). When the
 * item already has that artist from the guess, the suggestion is a confirm
 * (confirm: true). Never when a person set the artist by hand (the item's
 * guess_confidence is cleared then), and only a live artist.
 */
function _suggest(db, items) {
  const q = db.prepare(`SELECT q.guessed_account_id, q.guess_confidence, q.drop_target_json, a.name, a.archived_at
                          FROM intake_queue q LEFT JOIN accounts a ON a.id = q.guessed_account_id
                         WHERE q.item_id = ? AND q.status = 'added' ORDER BY q.resolved_at DESC, q.id LIMIT 1`);
  for (const it of items) {
    it.suggestion = null;
    if (it.ownerScope === 'org') continue;
    if (it.accountId != null && it.guessConfidence == null) continue; // set by hand
    const r = q.get(it.id);
    if (!r || !r.guessed_account_id || !r.name || r.archived_at) continue;
    let g = {};
    try { g = (JSON.parse(r.drop_target_json) || {}).__guess || {}; } catch (_) { g = {}; }
    const source = g.sources && g.sources.account;
    if (source !== 'text' && source !== 'name') continue;
    const conf = g.confidences && typeof g.confidences.account === 'number' ? g.confidences.account : r.guess_confidence;
    if (!(conf >= LOW_CONFIDENCE)) continue;
    it.suggestion = { accountId: r.guessed_account_id, accountName: r.name, source, confirm: r.guessed_account_id === it.accountId };
  }
  return items;
}

// Needs attention split by reason (one item can count under several), so the
// UI can show which fix each group needs.
function _byReason(db, live, binds = []) {
  const out = {};
  const rows = db.prepare(`${_select(db)} WHERE ${live} AND ${_needsSql(db)}`).all(...binds);
  for (const r of rows) for (const why of _attention(r)) out[why] = (out[why] || 0) + 1;
  return out;
}

/** Browse counts: by Artist · Release · Type · Date, plus the two guardrail views. */
function facets(args = {}, ctx = {}) {
  const db = _db(ctx);
  const empty = { ok: false, generatedAt: null, byArtist: [], byRelease: [], byType: [], byMonth: [], byFamily: { image: 0, document: 0, import: 0 },
    needsAttention: 0, needsAttentionByReason: {}, recentlyDeleted: 0, total: 0, org: 0 };
  if (!db) return empty;
  // Every count follows the scope ({ accountId, includeOrg }); none = the whole library.
  const [sWhere, sb] = _scopeSql(db, { accountId: args && args.accountId, includeOrg: args && args.includeOrg });
  const live = `i.version_of IS NULL AND i.deleted_at IS NULL AND ${sWhere}`;
  const byFamily = { image: 0, document: 0, import: 0 };
  for (const r of db.prepare(`SELECT ${FAMILY_SQL} AS fam, COUNT(*) AS n FROM file_items i JOIN files ffm ON ffm.sha256 = i.file_sha
                               WHERE ${live} GROUP BY 1`).all(...sb)) byFamily[r.fam] = r.n;
  const binds = sb;
  return {
    total: Object.values(byFamily).reduce((a, n) => a + n, 0),
    org: db.prepare(`SELECT COUNT(*) AS n FROM file_items i WHERE ${live} AND i.account_id IS NULL AND ${_orgSql(db)}`).get(...binds).n,
    byFamily,
    ok: true,
    generatedAt: _now(ctx),
    // missing: the artist row is gone (dropped by an edition on a reader Mac),
    // never shown as "No artist" (the needs-attention reason 'artist-missing').
    // Organisation files are their own row ({ accountId: null, org: true }),
    // never counted in the null row a rail labels "No artist".
    byArtist: db.prepare(`SELECT i.account_id AS accountId, a.name AS name, a.archived_at IS NOT NULL AS removed,
                                 (a.id IS NULL AND i.account_id IS NOT NULL) AS missing,
                                 (i.account_id IS NULL AND ${_orgSql(db)}) AS isOrg, COUNT(*) AS count
                            FROM file_items i LEFT JOIN accounts a ON a.id = i.account_id
                           WHERE ${live} GROUP BY i.account_id, isOrg ORDER BY a.name IS NULL, isOrg DESC, a.name COLLATE NOCASE`).all(...binds)
      .map((r) => ({ accountId: r.accountId, name: r.name ?? null, removed: !!r.removed, missing: !!r.missing, org: !!r.isOrg, count: r.count })),
    byRelease: db.prepare(`SELECT i.release_id AS releaseId, r.title AS title, r.account_id AS accountId, COUNT(*) AS count
                             FROM file_items i JOIN releases r ON r.id = i.release_id
                            WHERE ${live} GROUP BY i.release_id ORDER BY r.release_date DESC, r.title COLLATE NOCASE`).all(...binds)
      .map((r) => ({ ...r })),
    byType: db.prepare(`SELECT i.type AS type, COUNT(*) AS count FROM file_items i WHERE ${live} GROUP BY i.type ORDER BY i.type IS NULL, i.type`).all(...binds)
      .map((r) => ({ ...r })),
    byMonth: db.prepare(`SELECT substr(i.created_at, 1, 7) AS month, COUNT(*) AS count FROM file_items i WHERE ${live} GROUP BY 1 ORDER BY 1 DESC`).all(...binds)
      .map((r) => ({ ...r })),
    needsAttention: db.prepare(`SELECT COUNT(*) AS n FROM file_items i WHERE ${live} AND ${_needsSql(db)}`).get(...binds).n,
    needsAttentionByReason: _byReason(db, live, binds),
    recentlyDeleted: db.prepare(`SELECT COUNT(*) AS n FROM file_items i WHERE i.version_of IS NULL AND i.deleted_at IS NOT NULL AND ${sWhere}`).get(...binds).n,
  };
}

/**
 * ⌘K "files": name, tags, artist and release. Case-insensitive substring; a
 * tag also matches on its normalised form ("presskit" finds "Press kit").
 * Live current items only, best match first (name before tag before owner).
 */
// One fold for SQL, snippets and the stored file_text.folded (write model).
const fold = foldText;
const _folded = new WeakSet();
function _withFold(db) {
  if (!_folded.has(db)) {
    db.function('sa_files_fold', { deterministic: true }, fold);
    _folded.add(db);
  }
  return db;
}

// Folded text with, per folded character, the index in the original it came
// from, so a match found on the folded text maps back to original ranges.
function _foldMap(orig) {
  let folded = '';
  const at = [];
  let i = 0;
  for (const ch of orig) {
    const f = fold(ch);
    for (let k = 0; k < f.length; k += 1) at.push(i);
    folded += f;
    i += ch.length;
  }
  at.push(orig.length);
  return { folded, at };
}

const SNIPPET_SIDE = 60;
/**
 * The matched line for a text hit: a snippet of the ORIGINAL text around the
 * first match, and every match inside it as [start, end) ranges into the
 * snippet (computed on the folded text, mapped back). null when no match.
 */
function snippetFor(orig, key) {
  if (typeof orig !== 'string' || !key) return null;
  const { folded, at } = _foldMap(orig);
  const hits = [];
  for (let p = folded.indexOf(key); p !== -1 && hits.length < 50; p = folded.indexOf(key, p + key.length)) {
    hits.push([at[p], at[p + key.length - 1] + (orig.codePointAt(at[p + key.length - 1]) > 0xffff ? 2 : 1)]);
  }
  if (!hits.length) return null;
  let start = Math.max(0, hits[0][0] - SNIPPET_SIDE);
  let end = Math.min(orig.length, hits[0][1] + SNIPPET_SIDE);
  // Whole words at the edges, on one line.
  const nl = orig.lastIndexOf('\n', hits[0][0] - 1);
  if (nl >= start) start = nl + 1;
  const nl2 = orig.indexOf('\n', hits[0][1]);
  if (nl2 !== -1 && nl2 < end) end = nl2;
  if (start > 0) { const sp = orig.indexOf(' ', start); if (sp !== -1 && sp < hits[0][0]) start = sp + 1; }
  if (end < orig.length) { const sp = orig.lastIndexOf(' ', end); if (sp > hits[0][1]) end = sp; }
  const snippet = orig.slice(start, end).replace(/\s+/g, ' ');
  // Whitespace runs collapse: re-map by searching the snippet itself.
  const s2 = _foldMap(snippet);
  const ranges = [];
  for (let p = s2.folded.indexOf(key); p !== -1; p = s2.folded.indexOf(key, p + key.length)) {
    const last = s2.at[p + key.length - 1];
    ranges.push([s2.at[p], last + (snippet.codePointAt(last) > 0xffff ? 2 : 1)]);
  }
  return { snippet, ranges, clippedStart: start > 0, clippedEnd: end < orig.length };
}

/**
 * Library search with the mock's groups. Scope: { accountId, includeOrg,
 * collectionId } (none = Everywhere). Returns, besides the name results
 * (items, as before):
 *   name    the same list as items
 *   text    items whose stored first text matches (and whose name didn't), each with { snippet, ranges }
 *   tags    matching tags with their live counts in scope
 *   deletedCount  matches (name or text) sitting in Recently Deleted
 * A file with no stored text (a scanned PDF) is never a text match.
 */
function searchFiles({ q, limit, accountId, includeOrg, collectionId } = {}, ctx = {}) {
  const text = typeof q === 'string' ? q.normalize('NFC').trim() : '';
  const db = _db(ctx);
  const none = { name: [], text: [], tags: [], deletedCount: 0 };
  if (!db) return { ...EMPTY_LIST, ...none, q: text };
  const nowIso = _now(ctx);
  if (!text) return { ok: true, generatedAt: nowIso, q: text, items: [], total: 0, truncated: false, ...none };
  const [sWhere, sBinds] = _scopeSql(db, { accountId, includeOrg, collectionId });
  _withFold(db);
  const key = fold(text);
  const like = `%${_likeEsc(key)}%`;
  const norm = normTag(text);
  const normLike = norm ? `%${_likeEsc(norm)}%` : null;
  const max = _limit(limit, 50);
  const nameMatch = `(
           sa_files_fold(i.display_name) LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id
                     AND (sa_files_fold(t.name) LIKE ? ESCAPE '\\' OR (? IS NOT NULL AND t.norm LIKE ? ESCAPE '\\')))
        OR sa_files_fold(a.name) LIKE ? ESCAPE '\\'
        OR sa_files_fold(r.title) LIKE ? ESCAPE '\\')`;
  const where = `i.version_of IS NULL AND i.deleted_at IS NULL AND ${sWhere} AND ${nameMatch}`;
  const nameBinds = [like, like, normLike, normLike, like, like];
  const binds = [...sBinds, ...nameBinds];
  const total = db.prepare(`SELECT COUNT(*) AS n FROM file_items i
       LEFT JOIN accounts a ON a.id = i.account_id LEFT JOIN releases r ON r.id = i.release_id WHERE ${where}`).get(...binds).n;
  const rows = db.prepare(`${_select(db)} WHERE ${where}
     ORDER BY (sa_files_fold(i.display_name) LIKE ? ESCAPE '\\') DESC, i.updated_at DESC, i.id
     LIMIT ?`).all(...binds, like, max);
  const items = _items(db, rows, nowIso).map((it) => {
    const matched = [];
    const has = (v) => typeof v === 'string' && fold(v).includes(key);
    if (has(it.displayName)) matched.push('name');
    if (it.tags.some((t) => has(t.name) || (norm && normTag(t.name).includes(norm)))) matched.push('tag');
    if (has(it.accountName)) matched.push('artist');
    if (has(it.releaseTitle)) matched.push('release');
    return { ...it, matched };
  });
  let textHits = [];
  let deletedCount = 0;
  const x = _has073(db);
  // The folded copy written at add(); a row from before it folds on the fly.
  const textMatch = x ? "EXISTS (SELECT 1 FROM file_text t2 WHERE t2.file_sha = i.file_sha AND COALESCE(t2.folded, sa_files_fold(t2.text)) LIKE ? ESCAPE '\\')" : '0';
  if (x) {
    const tRows = db.prepare(`${_select(db)} WHERE i.version_of IS NULL AND i.deleted_at IS NULL AND ${sWhere}
                                AND ${textMatch} AND NOT COALESCE(${nameMatch}, 0)
                              ORDER BY i.updated_at DESC, i.id LIMIT ?`).all(...sBinds, like, ...nameBinds, max);
    const bySha = db.prepare('SELECT text FROM file_text WHERE file_sha = ?');
    textHits = _items(db, tRows, nowIso).map((it) => {
      // A hit SQL found is never dropped (counts and lists agree); no snippet = no highlight.
      const sn = snippetFor((bySha.get(it.sha256) || {}).text, key);
      return { ...it, matched: ['text'], snippet: sn ? sn.snippet : '', ranges: sn ? sn.ranges : [] };
    });
  }
  const delWhere = `i.version_of IS NULL AND i.deleted_at IS NOT NULL AND ${sWhere} AND (${nameMatch} OR ${textMatch})`;
  deletedCount = db.prepare(`SELECT COUNT(*) AS n FROM file_items i LEFT JOIN accounts a ON a.id = i.account_id
       LEFT JOIN releases r ON r.id = i.release_id WHERE ${delWhere}`).get(...sBinds, ...nameBinds, ...(x ? [like] : [])).n;
  const tags = db.prepare(`SELECT t.id, t.name,
         (SELECT COUNT(*) FROM item_tags it JOIN file_items i ON i.id = it.item_id
           WHERE it.tag_id = t.id AND i.deleted_at IS NULL AND i.version_of IS NULL AND ${sWhere}) AS count
       FROM tags t WHERE sa_files_fold(t.name) LIKE ? ESCAPE '\\' OR (? IS NOT NULL AND t.norm LIKE ? ESCAPE '\\')
       ORDER BY count DESC, t.name COLLATE NOCASE LIMIT 20`).all(...sBinds, like, normLike, normLike)
    .filter((t) => t.count > 0).map((t) => ({ id: t.id, name: t.name, count: t.count }));
  return { ok: true, generatedAt: nowIso, q: text, items, total, truncated: total > items.length,
    name: items, text: textHits, tags, deletedCount };
}

function _card(db, col, id, limit, ctx) {
  const nowIso = _now(ctx);
  const where = `i.version_of IS NULL AND i.deleted_at IS NULL AND i.${col} = ?`;
  const byType = {};
  for (const r of db.prepare(`SELECT COALESCE(i.type, 'unset') AS type, COUNT(*) AS n FROM file_items i WHERE ${where} GROUP BY 1`).all(id)) {
    byType[r.type] = r.n;
  }
  const count = Object.values(byType).reduce((s, n) => s + n, 0);
  // Over every item on the card, not the rows shown ("Files 7 · 5 images · 2 documents").
  const byFamily = { image: 0, document: 0, import: 0 };
  for (const r of db.prepare(`SELECT ${FAMILY_SQL} AS fam, COUNT(*) AS n FROM file_items i JOIN files ffm ON ffm.sha256 = i.file_sha
                               WHERE ${where} GROUP BY 1`).all(id)) byFamily[r.fam] = r.n;
  const needs = db.prepare(`SELECT COUNT(*) AS n FROM file_items i WHERE ${where} AND ${_needsSql(db)}`).get(id).n;
  // Covers first (the card leads with the artwork), then newest.
  const rows = db.prepare(`${_select(db)} WHERE ${where}
                            ORDER BY (i.type = 'cover') DESC, i.created_at DESC, i.id LIMIT ?`).all(id, _limit(limit, CARD_ROWS));
  return { ok: true, generatedAt: nowIso, count, byType, byFamily, needsAttention: needs, items: _items(db, rows, nowIso), truncated: count > rows.length };
}

// The types a card offers as slots ("Usually on a release", 1.7 mock README
// MI5): an open slot is a type-filtered picker, a filled one shows its count.
// A show's slots follow its drawn tasks (send the rider, post the flyer).
const RELEASE_SLOTS = Object.freeze(['cover', 'press', 'one_sheet', 'bio']);
const EVENT_SLOTS = Object.freeze(['rider', 'flyer']);
function _slots(list, byType) {
  return list.map((type) => ({ type, count: byType[type] || 0 }));
}

/** The "Files" card on a release page. slots: [{ type, count }] in RELEASE_SLOTS order. */
function releaseFilesCard({ releaseId, limit } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db || !releaseId) return { ...EMPTY_CARD, slots: [] };
  const card = _card(db, 'release_id', releaseId, limit, ctx);
  return { releaseId, ...card, slots: _slots(RELEASE_SLOTS, card.byType) };
}

/** The "Files" card on a show / event. slots: [{ type, count }] in EVENT_SLOTS order. */
function eventFilesCard({ eventId, limit } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db || !eventId) return { ...EMPTY_CARD, slots: [] };
  const card = _card(db, 'event_id', eventId, limit, ctx);
  return { eventId, ...card, slots: _slots(EVENT_SLOTS, card.byType) };
}

/** The "Files" card on a Journal day (drops on a day land here, PLAN §4.2). */
function journalFilesCard({ day, limit } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !_has073(db)) return { ...EMPTY_CARD };
  const nowIso = _now(ctx);
  const where = `i.version_of IS NULL AND i.deleted_at IS NULL
                 AND EXISTS (SELECT 1 FROM file_item_details jd WHERE jd.item_id = i.id AND jd.journal_day = ?)`;
  const count = db.prepare(`SELECT COUNT(*) AS n FROM file_items i WHERE ${where}`).get(day).n;
  const rows = db.prepare(`${_select(db)} WHERE ${where} ORDER BY i.created_at DESC, i.id LIMIT ?`).all(day, _limit(limit, CARD_ROWS));
  return { ok: true, generatedAt: nowIso, day, count, items: _items(db, rows, nowIso), truncated: count > rows.length };
}

/**
 * Disk use: { items, blobs, blobBytes, deletedBytes, versionBytes }. blobBytes
 * counts each stored blob once (versions and Recently Deleted included);
 * deletedBytes is what only Recently Deleted items hold (freed by the purge).
 * Thumbnails live outside the database: the engine adds thumbBytes.
 */
function storage(_args = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return { ok: false, generatedAt: null, items: 0, blobs: 0, blobBytes: 0, deletedBytes: 0, versionBytes: 0 };
  const b = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM files WHERE purge_pending_at IS NULL').get();
  const only = (cond) => db.prepare(`SELECT COALESCE(SUM(f.size_bytes), 0) AS bytes FROM files f
      WHERE f.purge_pending_at IS NULL AND EXISTS (SELECT 1 FROM file_items i WHERE i.file_sha = f.sha256)
        AND NOT EXISTS (SELECT 1 FROM file_items i WHERE i.file_sha = f.sha256 AND NOT (${cond}))`).get().bytes;
  return {
    ok: true,
    generatedAt: _now(ctx),
    items: db.prepare('SELECT COUNT(*) AS n FROM file_items i WHERE i.version_of IS NULL AND i.deleted_at IS NULL').get().n,
    blobs: b.n,
    blobBytes: b.bytes,
    deletedBytes: only('i.version_of IS NULL AND i.deleted_at IS NOT NULL'),
    versionBytes: only('i.version_of IS NOT NULL'),
  };
}

/**
 * "Compare with …" for a deleted (or any) item: the live item of the SAME
 * artist on the same event, else the same release, with the same type; else
 * that artist's live item of the same type whose folded name shares the most
 * words. Never across artists; null when nothing fits.
 */
function similarLive({ itemId } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db || typeof itemId !== 'string') return { ok: false, generatedAt: null, item: null };
  const nowIso = _now(ctx);
  const it = db.prepare('SELECT * FROM file_items WHERE id = ? AND version_of IS NULL').get(itemId);
  if (!it || it.type == null) return { ok: true, generatedAt: nowIso, item: null };
  // The owner to compare within: the artist, else the organisation. An
  // unfiled item (no artist, not org) has no owner, so nothing to compare.
  const org = it.account_id == null
    && _has073(db) && !!db.prepare("SELECT 1 FROM file_item_details WHERE item_id = ? AND owner_scope = 'org'").get(it.id);
  if (it.account_id == null && !org) return { ok: true, generatedAt: nowIso, item: null };
  const owner = org ? `i.account_id IS NULL AND ${_orgSql(db)}` : 'i.account_id = ?';
  const ownerBinds = org ? [] : [it.account_id];
  const live = `i.version_of IS NULL AND i.deleted_at IS NULL AND i.id <> ? AND i.type = ? AND ${owner}`;
  const pick = (extra, binds) => db.prepare(`${_select(db)} WHERE ${live} ${extra} ORDER BY i.updated_at DESC, i.id LIMIT 1`)
    .get(it.id, it.type, ...ownerBinds, ...binds);
  let row = null;
  if (it.event_id) row = pick('AND i.event_id = ?', [it.event_id]);
  if (!row && it.release_id) row = pick('AND i.release_id = ?', [it.release_id]);
  if (!row) {
    const words = (n) => new Set(fold(n).replace(/\.[a-z0-9]{1,5}$/, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1));
    const mine = words(it.display_name);
    let best = 0;
    for (const r of db.prepare(`${_select(db)} WHERE ${live} ORDER BY i.updated_at DESC, i.id LIMIT 500`).all(it.id, it.type, ...ownerBinds)) {
      const theirs = words(r.display_name);
      let n = 0;
      for (const w of mine) if (theirs.has(w)) n += 1;
      if (n > best) { best = n; row = r; }
    }
  }
  return { ok: true, generatedAt: nowIso, item: row ? _items(db, [row], nowIso)[0] : null };
}

function listCollections(_args = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return { ok: false, generatedAt: null, collections: [] };
  const rows = db.prepare(`SELECT c.id, c.name, c.parent_id, c.created_by, c.created_at,
            (SELECT COUNT(*) FROM collection_items ci JOIN file_items i ON i.id = ci.item_id
              WHERE ci.collection_id = c.id AND i.deleted_at IS NULL AND i.version_of IS NULL) AS item_count
       FROM collections c
       LEFT JOIN collections p ON p.id = c.parent_id
      WHERE c.deleted_at IS NULL AND (c.parent_id IS NULL OR p.deleted_at IS NULL)
      ORDER BY c.name COLLATE NOCASE, c.id`).all();
  const node = (r) => ({ id: r.id, name: r.name, parentId: r.parent_id, createdBy: r.created_by, createdAt: r.created_at,
    itemCount: r.item_count, empty: r.item_count === 0, children: [] });
  const top = rows.filter((r) => r.parent_id == null).map(node);
  const byId = new Map(top.map((n) => [n.id, n]));
  for (const r of rows) if (r.parent_id != null && byId.has(r.parent_id)) byId.get(r.parent_id).children.push(node(r));
  // A parent with only empty children is still empty (the clean-up hint, §11.3).
  for (const n of top) n.empty = n.itemCount === 0 && n.children.every((c) => c.empty);
  return { ok: true, generatedAt: _now(ctx), collections: top };
}

/** Type-ahead: existing tags first so spellings don't multiply (§11.3). */
function listTags({ prefix, limit } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return { ok: false, generatedAt: null, tags: [] };
  const p = typeof prefix === 'string' ? normTag(prefix) : '';
  const rows = db.prepare(`SELECT t.id, t.name,
            (SELECT COUNT(*) FROM item_tags it JOIN file_items i ON i.id = it.item_id
              WHERE it.tag_id = t.id AND i.deleted_at IS NULL AND i.version_of IS NULL) AS count
       FROM tags t ${p ? "WHERE t.norm LIKE ? ESCAPE '\\'" : ''}
      ORDER BY count DESC, t.name COLLATE NOCASE LIMIT ?`).all(...(p ? [`${_likeEsc(p)}%`] : []), _limit(limit, 50));
  return { ok: true, generatedAt: _now(ctx), tags: rows.map((r) => ({ id: r.id, name: r.name, count: r.count })) };
}

/** Previous versions of one item, newest first. */
function listVersions({ itemId } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db || !itemId) return { ok: false, generatedAt: null, versions: [] };
  const rows = db.prepare(`SELECT v.id, v.created_at, v.replaced_at, f.sha256, f.size_bytes, f.mime, f.stored_path
                             FROM file_items v JOIN files f ON f.sha256 = v.file_sha
                            WHERE v.version_of = ? ORDER BY v.replaced_at DESC, v.id`).all(itemId);
  return {
    ok: true,
    generatedAt: _now(ctx),
    versions: rows.map((r) => ({ id: r.id, sha256: r.sha256, sizeBytes: r.size_bytes, mime: r.mime, storedPath: r.stored_path,
      createdAt: r.created_at, replacedAt: r.replaced_at })),
  };
}

/** Waiting drops ('pending' / 'not_added' by default) with the days they have left. */
function listIntake({ statuses } = {}, ctx = {}) {
  const db = _db(ctx);
  if (!db) return { ok: false, generatedAt: null, rows: [] };
  const want = Array.isArray(statuses) && statuses.length ? statuses.map(String) : ['pending', 'not_added'];
  const nowIso = _now(ctx);
  // A waiting row past its 7 days is gone for the owner even before
  // expireIntake has run: never listed as waiting with 0 days left.
  const rows = db.prepare(`SELECT * FROM intake_queue WHERE status IN (${want.map(() => '?').join(',')})
                              AND (status NOT IN ('pending', 'not_added') OR expires_at > ?)
                            ORDER BY created_at, id LIMIT ?`).all(...want, nowIso, MAX_ROWS);
  return {
    ok: true,
    generatedAt: nowIso,
    rows: rows.map((r) => {
      let dropTarget = {};
      try { dropTarget = JSON.parse(r.drop_target_json) || {}; } catch (_) { dropTarget = {}; }
      // The intake engine keeps its stage-time guess under __guess; the drop target is the rest.
      let guessSources = null;
      if (dropTarget && typeof dropTarget === 'object' && dropTarget.__guess) {
        const { __guess: g, ...rest } = dropTarget;
        guessSources = g && typeof g.sources === 'object' ? g.sources : null;
        dropTarget = rest;
      }
      return {
        guessSources,
        id: r.id, stagedPath: r.staged_path, originalName: r.original_name, sizeBytes: r.size_bytes, sha256: r.sha256, mime: r.mime,
        guessedType: r.guessed_type, guessedAccountId: r.guessed_account_id, guessedReleaseId: r.guessed_release_id,
        guessedEventId: r.guessed_event_id, guessConfidence: r.guess_confidence, dropTarget, status: r.status,
        itemId: r.item_id, createdAt: r.created_at, expiresAt: r.expires_at,
        // Clamped: a row stamped by a clock that ran ahead never shows more than the 7 days a row can wait.
        daysLeft: Math.min(INTAKE_KEEP_DAYS, Math.max(0, Math.ceil((Date.parse(r.expires_at) - Date.parse(nowIso)) / DAY_MS))),
      };
    }),
  };
}

module.exports = {
  VIEWS, RECENT_DAYS, INTAKE_KEEP_DAYS,
  listFiles, facets, searchFiles, releaseFilesCard, eventFilesCard, journalFilesCard, storage, similarLive,
  RELEASE_SLOTS, EVENT_SLOTS,
  snippetFor, familyOf, FAMILIES, IMPORT_MIMES,
  listCollections, listTags, listVersions, listIntake, fold,
};
