'use strict';

// Files write model (migration 067, PLAN-1.7 §4.2 / §11). 1.7 data foundation
// 2026-10-01. Records only: the intake engine (electron/files/**, phase 2)
// copies bytes to a temp file, verifies the sha256, moves it into
// userData/files/<storedPath>, and only then calls addFile. This module never
// touches the disk; the purge RETURNS the blob paths the engine may unlink.
//
// SAFETY RULES
//   * One transaction per operation; bulk actions are one transaction (one Undo).
//   * Content-addressed: the same bytes twice -> one files row, two items.
//   * Soft delete = Recently Deleted. purgeRecentlyDeleted runs only at idle and
//     only removes items deleted MORE than 30 days ago; a blob goes only when no
//     item (live or deleted) still points to it.
//   * Never deleted with an artist: artistRemovalFileGuard tells the removal
//     flow to refuse or offer "Move to ..."; moveArtistContent does the move.
//   * A file's release and event belong to its artist: attaching adopts the
//     link's artist or refuses a crossing; a move clears crossing links and
//     counts them. Writes set only the columns given, so a link left dangling
//     by an edition (reader Mac) never breaks a rename.
//
// API (args, ctx?) with ctx = { db?, now? }
//   sniffMime(buffer)                         -> mime string (magic bytes, never the name)
//   addItem({ sha256, sizeBytes, mime, originalName, storedPath, displayName, type,
//             accountId, releaseId, eventId, addedBy, guessConfidence })
//                                             -> { ok, itemId, fileCreated, storedPath, alreadyInLibrary }
//                                                (addFile is the same function)
//   updateItem({ id, displayName, type, accountId, releaseId, eventId })
//   renameItem({ id, displayName }) / retypeItem({ id, type })
//   attachItem({ id, accountId?, releaseId?, eventId? }) / detachItem({ id, from: 'artist'|'release'|'event' })
//   softDelete({ ids }) / restore({ ids })    (deleteItem / restoreItem: one id)
//   moveItems({ ids, accountId })             -> { ok, moved, linksCleared, undo }
//   undoMove({ undo })                        -> { ok, restored, events, tasks, changed, linksDropped } (undo of moveItems / moveArtistContent)
//   purgeDue({ now? })                        -> { ok, purgedItems, purgedVersions, blobs: [{ sha256, storedPath }] }  (marks, never deletes, blobs)
//   confirmUnlinked({ sha256 })               -> { ok, unlink, storedPath? }  (the engine: right before each unlink)
//                                                (purgeRecentlyDeleted({ idle }) gates purgeDue on idle)
//   addVersion({ itemId, sha256, sizeBytes, mime, originalName, storedPath, addedBy })
//                                             -> { ok, itemId, versionId, fileCreated, storedPath }
//   createCollection({ name, parentId }) / renameCollection / moveCollection / deleteCollection / restoreCollection
//   addToCollection({ collectionId, itemIds }) / removeFromCollection(...)
//   tagItem({ itemId, name }) / untagItem({ itemId, tagId }) / renameTag({ tagId, name }) / deleteTag({ tagId }) / normTag(name)
//   stageIntake(...) / updateIntakeGuess(...) / resolveIntake({ id, status, itemId })
//   markPendingNotAdded() / expireIntake()
//   recordCorrection({ signature, field, guessedValue, correctedValue }) / lookupCorrection({ signature, field })
//   recentCorrections({ signature, field, limit? = 10 }) -> [corrected_value | null], newest first
//     (guess_corrections rows may have guessed_value = corrected_value: the
//      intake engine records a kept value as a confirming vote once a
//      signature has history; see electron/files/guess.js learn())
//   artistRemovalFileGuard({ accountId })     -> { ok, blocked, items, deletedItems, versions, onReleases, events, eventsOnReleases, eventTasks, offer, reason }
//   moveArtistContent({ fromAccountId, toAccountId }) -> { ok, items, versions, events, tasks, releaseLinksCleared, undo }
//                                                (refuses toAccountId null while event-linked tasks exist: a task needs an artist)
//   integrity()                               -> { ok, problems: [{ code, id }] }  (codes incl. link-crosses-artist)
//
// 073 (alignment, 2026-10-01): addItem / updateItem / attachItem also take
// ownerScope ('artist' | 'org': the organisation owns it, no artist; setting
// it clears the guess confidence) and journalDay ('YYYY-MM-DD'); addItem takes
// facts { width, height, pages, text } (per blob, text capped at 64 KB).
//   softDelete({ ids, deletedBy? })           snapshots "was on" (show, else release) and who deleted it
//   purgeNow({ ids, confirm: 2 })             -> { ok, purged, skipped, purgedVersions, blobs }  ("Delete now…")
//   undoAddedItem({ undo })                   -> { ok, kind, removed, blobs } | { ok: false, code: 'gone' | 'changed' | 'expired' }
//        (only for an item whose intake row is 'added' and resolved within UNDO_WINDOW_MS)
//   itemSnapshot({ id })                      -> the restore-undo payload (prev) for an item as it is now
//   setMissingBlobs({ missing: [sha] })       -> { ok, added, cleared }  (the disk check's result, replaced whole)
//   recordFileFacts({ sha256, width?, height?, pages?, text? })
//
// The engine owns the bytes. The purge is two-phase (purgeDue marks,
// confirmUnlinked deletes the row just before the unlink, and a drop of the
// same bytes in between reclaims them); the engine still runs the unlinks on
// the one-per-Mac intake queue (§11.5) so no drop lands between its confirm
// and its unlink.

const { resolveDb, tx, nowOf, newId, fail, optText, reqText } = require('./_local-tx');

// 'flyer', 'logo' and 'bio' arrived with migration 090 (owner decision
// 2026-10-01), which widens 067's file_items.type CHECK to match this list.
const ITEM_TYPES = Object.freeze(['cover', 'photo', 'one_sheet', 'press', 'rider', 'doc',
  'email', 'ics', 'spreadsheet', 'other', 'flyer', 'logo', 'bio']);
const MAX_BYTES = 50 * 1024 * 1024;
const RECENTLY_DELETED_DAYS = 30;
const INTAKE_KEEP_DAYS = 7;
const DAY_MS = 86400e3;
const SHA_RE = /^[0-9a-f]{64}$/;
const CORRECTION_FIELDS = Object.freeze(['type', 'account', 'release', 'event']);
// Below this, a guessed type/owner is "Needs attention" (the read model uses it too).
const LOW_CONFIDENCE = 0.6;

// ---- magic bytes ------------------------------------------------------------
function sniffMime(buf) {
  if (!buf || typeof buf.length !== 'number' || buf.length === 0) return 'application/octet-stream';
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const starts = (sig, off = 0) => sig.every((v, i) => b[off + i] === v);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (b.length >= 12 && starts([0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = b.toString('latin1', 8, 12);
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
    return 'video/mp4'; // refused at intake (audio/video)
  }
  if (starts([0x50, 0x4b, 0x03, 0x04])) return 'application/zip'; // docx/xlsx/pptx/pages/key: the engine looks inside
  if (starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'application/x-ole-storage'; // legacy .doc/.xls
  if (starts([0x52, 0x49, 0x46, 0x46]) && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  const head = b.toString('utf8', 0, Math.min(b.length, 4096));
  if (/^\uFEFF?BEGIN:VCALENDAR/i.test(head)) return 'text/calendar';
  if (/^(Return-Path|Received|From|Message-ID|MIME-Version|Delivered-To):/im.test(head.slice(0, 1024))) return 'message/rfc822';
  // eslint-disable-next-line no-control-regex
  if (!/[\u0000-\u0008\u000E-\u001A]/.test(head)) return 'text/plain';
  return 'application/octet-stream';
}

// "Press kit" = "press-kit" = "Press_Kit"; a dot folds too ("press.kit"),
// except between digits, so "v1.0" and "v10" stay two tags.
function normTag(name) {
  return String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[\s_-]+/g, '').replace(/(?<!\d)\.|\.(?!\d)/g, '');
}

// ---- helpers -----------------------------------------------------------------
function _item(db, id) { return db.prepare('SELECT * FROM file_items WHERE id = ?').get(id) || null; }
function _refOk(db, table, id, label) {
  if (id == null) return null;
  if (typeof id !== 'string' || !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) fail(`Unknown ${label}.`);
  if (table === 'accounts' && db.prepare('SELECT archived_at FROM accounts WHERE id = ?').get(id).archived_at) {
    fail('That artist was removed.');
  }
  return id;
}
// NULL = not chosen yet ("Needs attention"); 'other' is a deliberate choice.
function _type(t) {
  if (t == null) return null;
  if (!ITEM_TYPES.includes(t)) fail('Unknown file type.');
  return t;
}
function _conf(v) {
  if (v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1) fail('Invalid guess confidence.');
  return n;
}
// The engine's exact relative path, stored as given (never trimmed or
// normalised, so the row names the bytes the engine wrote). No backslash or
// control character, and every '/' segment is a real name: not empty, not
// starting with '.', '~' or a space, not ending with '.' or a space. The 067
// CHECK enforces the same rule character for character (instr on '//', '/.',
// '/~', '/ ', './', ' /' plus the first and last character), except NUL,
// which only this gate sees. A purge hands this path to an unlink, so a '.'
// or 'aa/' row would point it at the files folder or a directory. (A bare
// segment like 'aa' passes: the engine owns the path shape.)
// eslint-disable-next-line no-control-regex
const PATH_BAD_CHARS = /[\u0000-\u001F\u007F\\]/;
function _relPath(p, label) {
  if (typeof p !== 'string' || !p || p.length > 1024) fail(`${label} is missing.`);
  if (PATH_BAD_CHARS.test(p)) fail(`${label} contains invalid characters.`);
  const segs = p.split('/');
  if (segs.some((seg) => !seg || /^[.~ ]/.test(seg) || /[. ]$/.test(seg))) {
    fail(`${label} must stay inside the app folder.`);
  }
  return p;
}
function _isRelPath(p) {
  try { _relPath(p, 'Path'); return true; } catch (_) { return false; }
}

// ---- 073 side facts (file_item_details, file_facts, file_text) ---------------
// Every helper is a no-op on a database without 073, except asking for 'org'.
const OWNER_SCOPES = Object.freeze(['artist', 'org']);
const TEXT_CAP = 65536;
function _scope(v) {
  if (v == null) return null;
  if (!OWNER_SCOPES.includes(v)) fail('Unknown owner.');
  return v;
}
function _day(v, label) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) fail(`${label} is not a date.`);
  return v;
}
function _scopeOf(db, id) {
  if (!_hasTable(db, 'file_item_details')) return 'artist';
  const r = db.prepare('SELECT owner_scope FROM file_item_details WHERE item_id = ?').get(id);
  return r ? r.owner_scope : 'artist';
}
// Upsert only the given columns of one item's details row.
function _details(db, id, now, cols) {
  if (!_hasTable(db, 'file_item_details')) {
    if (cols.owner_scope === 'org') fail('Organisation files need the latest database update.');
    return;
  }
  const keys = Object.keys(cols);
  db.prepare(`INSERT INTO file_item_details (item_id, ${keys.join(', ')}, updated_at) VALUES (?, ${keys.map(() => '?').join(', ')}, ?)
              ON CONFLICT(item_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = excluded.updated_at`)
    .run(id, ...keys.map((k) => cols[k]), now);
}
// The show (else the release) an item is on, as a label that outlives it.
function _wasOn(db, it) {
  if (!it) return {};
  if (it.event_id && _hasTable(db, 'events')) {
    const e = db.prepare('SELECT title, start_day FROM events WHERE id = ?').get(it.event_id);
    if (e && e.title) return { was_on_label: String(e.title).slice(0, 300), was_on_day: /^\d{4}-\d{2}-\d{2}$/.test(e.start_day || '') ? e.start_day : null };
  }
  if (it.release_id) {
    const r = db.prepare('SELECT title, release_date FROM releases WHERE id = ?').get(it.release_id);
    if (r && r.title) return { was_on_label: String(r.title).slice(0, 300), was_on_day: /^\d{4}-\d{2}-\d{2}/.test(r.release_date || '') ? String(r.release_date).slice(0, 10) : null };
  }
  return { was_on_label: null, was_on_day: null };
}
function _posInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 100000 ? n : null;
}
/**
 * The search fold: NFKD, combining marks dropped, lower case, and the Greek
 * final sigma read as sigma. Per code point (the final-sigma rule is the one
 * place whole-string lower casing differs), so a match found on folded text
 * always maps back to the original one character at a time.
 */
function foldText(v) {
  return typeof v === 'string' ? v.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\u03c2/g, '\u03c3') : null;
}
function _hasCol073(db, table, col) {
  return _hasTable(db, table) && db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}
function _recordFacts(db, sha, facts, now) {
  if (!facts || typeof facts !== 'object') return;
  const width = _posInt(facts.width);
  const height = _posInt(facts.height);
  const pages = _posInt(facts.pages);
  if (_hasTable(db, 'file_facts') && (width || height || pages)) {
    db.prepare(`INSERT INTO file_facts (file_sha, width, height, pages, measured_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(file_sha) DO UPDATE SET width = COALESCE(file_facts.width, excluded.width),
                  height = COALESCE(file_facts.height, excluded.height), pages = COALESCE(file_facts.pages, excluded.pages)`)
      .run(sha, width, height, pages, now);
  }
  const text = typeof facts.text === 'string' ? facts.text.replace(/\u0000/g, '').trim().slice(0, TEXT_CAP) : '';
  if (_hasTable(db, 'file_text') && text) {
    if (_hasCol073(db, 'file_text', 'folded')) {
      db.prepare('INSERT OR IGNORE INTO file_text (file_sha, text, pages, folded, extracted_at) VALUES (?, ?, ?, ?, ?)').run(sha, text, pages, foldText(text), now);
    } else {
      db.prepare('INSERT OR IGNORE INTO file_text (file_sha, text, pages, extracted_at) VALUES (?, ?, ?, ?)').run(sha, text, pages, now);
    }
  }
}

// An organisation file sits on no artist's release or event: the same intent
// (an org file on an artist's object) must not give two outcomes. Ending org
// is explicit: give the artist, or link without asking for 'org' (the link
// adopts its artist, and updateItem reports scopeEnded).
function _orgLinksOk(db, next) {
  for (const [col, table, label] of [['release_id', 'releases', 'release'], ['event_id', 'events', 'event']]) {
    if (next[col] != null && _ownerOf(db, table, next[col]) != null) {
      fail(`That ${label} belongs to an artist, so it can’t hold an organisation file. Pick the artist instead.`);
    }
  }
}

// ---- files + items -----------------------------------------------------------
// The blob row for these bytes: inserted when new, verified when known.
function _upsertBlob(db, input, now) {
  const sha = String(input.sha256 || '').toLowerCase();
  if (!SHA_RE.test(sha)) fail('Invalid file fingerprint.');
  const size = Number(input.sizeBytes);
  if (!Number.isInteger(size) || size < 0) fail('Invalid file size.');
  if (size > MAX_BYTES) fail('Files over 50 MB are not accepted.');
  const mime = reqText(input.mime, 200, 'File type');
  const originalName = reqText(input.originalName, 300, 'File name');
  const storedPath = _relPath(input.storedPath, 'Stored path');
  const existing = db.prepare('SELECT * FROM files WHERE sha256 = ?').get(sha);
  if (existing && existing.size_bytes !== size) fail('Fingerprint mismatch: the stored file has a different size.');
  // Waiting for the engine's unlink: the bytes are still there (the engine
  // unlinks only after confirmUnlinked deletes this row), so reclaim them.
  if (existing && existing.purge_pending_at) db.prepare('UPDATE files SET purge_pending_at = NULL WHERE sha256 = ?').run(sha);
  if (!existing) {
    db.prepare('INSERT INTO files (sha256, size_bytes, mime, original_name, stored_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sha, size, mime, originalName, storedPath, now);
  }
  // The canonical bytes: when the content already existed, the engine keeps
  // the old copy and discards its new one.
  return { sha, existing, originalName, storedPath: existing ? existing.stored_path : storedPath };
}

function addItem(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const displayName = optText(input.displayName, 300, 'Name');
  const type = _type(input.type);
  const conf = _conf(input.guessConfidence);
  return tx(db, () => {
    const next = {
      account_id: _refOk(db, 'accounts', input.accountId ?? null, 'artist'),
      release_id: _refOk(db, 'releases', input.releaseId ?? null, 'release'),
      event_id: _refOk(db, 'events', input.eventId ?? null, 'event'),
    };
    _reconcile(db, next, new Set(['account_id', 'release_id', 'event_id'].filter((k) => next[k] != null)));
    const { account_id: accountId, release_id: releaseId, event_id: eventId } = next;
    if (input.ownerScope === 'org') _orgLinksOk(db, next);
    const blob = _upsertBlob(db, input, now);
    const alreadyInLibrary = blob.existing
      ? db.prepare('SELECT id, display_name, account_id, deleted_at FROM file_items WHERE file_sha = ? AND version_of IS NULL ORDER BY created_at').all(blob.sha)
        .map((r) => ({ id: r.id, displayName: r.display_name, accountId: r.account_id, deleted: !!r.deleted_at }))
      : [];
    const id = newId();
    const scope = _scope(input.ownerScope);
    if (scope === 'org' && accountId != null) fail('An organisation file has no artist.');
    db.prepare(`INSERT INTO file_items (id, file_sha, display_name, type, account_id, release_id, event_id, added_by, guess_confidence, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, blob.sha, displayName || blob.originalName, type, accountId, releaseId, eventId,
        optText(input.addedBy, 120, 'Added by'), scope === 'org' ? null : conf, now, now);
    const journalDay = _day(input.journalDay, 'Journal day');
    if (scope === 'org' || journalDay) _details(db, id, now, { owner_scope: scope || 'artist', journal_day: journalDay });
    if (input.facts) _recordFacts(db, blob.sha, input.facts, now);
    return { ok: true, itemId: id, fileCreated: !blob.existing, storedPath: blob.storedPath, alreadyInLibrary };
  });
}

// A live, current (not a previous-version) item, or a plain refusal.
function _liveItem(db, id) {
  const it = _item(db, id);
  if (!it || it.version_of != null) fail('File not found.');
  return it;
}

function _exists(db, table, id) {
  return id != null && _hasTable(db, table) && !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);
}
// The artist a release / event belongs to: undefined when the row is gone (a
// dangling ref, e.g. the writer deleted it and an edition dropped it here),
// null when it has no artist.
function _ownerOf(db, table, id) {
  if (!_exists(db, table, id)) return undefined;
  return db.prepare(`SELECT account_id FROM ${table} WHERE id = ?`).get(id).account_id ?? null;
}

/**
 * One rule for a file's links: its release and event belong to its artist.
 * Attaching a no-artist file to a release (event) adopts that artist; a link
 * across artists refuses with a plain reason. `given` = the columns a person
 * set in this call (a link that was already there is not re-judged, so an
 * old crossing never blocks a rename). Mutates `next`; returns the columns it
 * changed on its own (an adopted artist).
 */
function _reconcile(db, next, given) {
  const adopted = [];
  for (const [col, table, label] of [['release_id', 'releases', 'release'], ['event_id', 'events', 'event']]) {
    if (next[col] == null || !(given.has(col) || given.has('account_id'))) continue;
    const owner = _ownerOf(db, table, next[col]);
    if (owner == null) continue;
    const mine = _exists(db, 'accounts', next.account_id) ? next.account_id : null;
    if (mine == null) {
      // A person who set "no artist" keeps it; otherwise adopt the link's artist.
      const live = given.has('account_id') ? null : db.prepare('SELECT archived_at FROM accounts WHERE id = ?').get(owner);
      if (live && !live.archived_at) { next.account_id = owner; adopted.push('account_id'); }
      continue;
    }
    if (mine !== owner) {
      fail(given.has(col)
        ? `That ${label} belongs to another artist.`
        : `This file is attached to another artist's ${label}. Detach it from the ${label} first.`);
    }
  }
  return adopted;
}

const ITEM_COLS = Object.freeze({ displayName: 'display_name', type: 'type', accountId: 'account_id', releaseId: 'release_id', eventId: 'event_id' });

/**
 * Edit what a person sets by hand. Only the columns given are written, so a
 * link that points at a row that no longer exists (an artist or release the
 * writer removed, dropped here by an edition with foreign keys off) never
 * makes a rename or retype fail. Setting type or owner clears the guess
 * confidence.
 */
function updateItem(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const prev = _liveItem(db, input.id);
    const has = (k) => Object.hasOwn(input, k);
    const next = { display_name: prev.display_name, type: prev.type, account_id: prev.account_id,
      release_id: prev.release_id, event_id: prev.event_id };
    if (has('displayName')) next.display_name = reqText(input.displayName, 300, 'Name');
    if (has('type')) next.type = _type(input.type);
    if (has('accountId')) next.account_id = _refOk(db, 'accounts', input.accountId, 'artist');
    if (has('releaseId')) next.release_id = _refOk(db, 'releases', input.releaseId, 'release');
    if (has('eventId')) next.event_id = _refOk(db, 'events', input.eventId, 'event');
    // 'org': the organisation owns it (no artist); 'artist' alone changes only the scope.
    const scope = has('ownerScope') ? _scope(input.ownerScope) || 'artist' : null;
    const prevScope = _scopeOf(db, prev.id);
    if (scope === 'org') {
      if (has('accountId') && input.accountId != null) fail('An organisation file has no artist.');
      next.account_id = null;
    }
    const given = new Set(Object.keys(ITEM_COLS).filter(has).map((k) => ITEM_COLS[k]));
    if (scope === 'org') { given.add('account_id'); _orgLinksOk(db, next); }
    for (const c of _reconcile(db, next, given)) given.add(c);
    const cols = [...given];
    const conf = (has('type') || has('accountId') || scope != null) ? null : prev.guess_confidence;
    db.prepare(`UPDATE file_items SET ${cols.map((c) => `${c} = ?, `).join('')}guess_confidence = ?, updated_at = ? WHERE id = ?`)
      .run(...cols.map((c) => next[c]), conf, now, prev.id);
    // Previous versions follow their item's owner, so a merge or a removal guard sees them together.
    if (given.has('account_id')) {
      db.prepare('UPDATE file_items SET account_id = ?, updated_at = ? WHERE version_of = ? AND account_id IS NOT ?')
        .run(next.account_id, now, prev.id, next.account_id);
    }
    // After the row write: the 073 trigger ends 'org' the moment the item gets an artist.
    if (scope != null && scope !== prevScope) _details(db, prev.id, now, { owner_scope: scope });
    if (has('journalDay')) _details(db, prev.id, now, { journal_day: _day(input.journalDay, 'Journal day') });
    const ownerScope = _scopeOf(db, prev.id);
    // An org file that a link (or an artist) just gave an artist: said, never silent.
    return { ok: true, item: _item(db, prev.id), ownerScope, scopeEnded: prevScope === 'org' && ownerScope !== 'org', undo: { id: prev.id, displayName: prev.display_name, type: prev.type,
      accountId: prev.account_id, releaseId: prev.release_id, eventId: prev.event_id, ownerScope: prevScope } };
  });
}

function renameItem({ id, displayName } = {}, ctx = {}) { return updateItem({ id, displayName }, ctx); }
function retypeItem({ id, type } = {}, ctx = {}) { return updateItem({ id, type }, ctx); }

/** Attach to an artist, release and/or event (only the keys given change). */
function attachItem({ id, accountId, releaseId, eventId, ownerScope, journalDay } = {}, ctx = {}) {
  const input = { id };
  if (ownerScope !== undefined) input.ownerScope = ownerScope;
  if (journalDay !== undefined) input.journalDay = journalDay;
  if (accountId !== undefined) input.accountId = accountId;
  if (releaseId !== undefined) input.releaseId = releaseId;
  if (eventId !== undefined) input.eventId = eventId;
  if (Object.keys(input).length === 1) fail('Pick what to attach the file to.');
  return updateItem(input, ctx);
}

const DETACH = Object.freeze({ artist: 'accountId', release: 'releaseId', event: 'eventId' });
function detachItem({ id, from } = {}, ctx = {}) {
  if (!Object.hasOwn(DETACH, from)) fail('Pick what to detach the file from.');
  return updateItem({ id, [DETACH[from]]: null }, ctx);
}

function _ids(ids, verb) {
  const list = Array.isArray(ids) ? ids : [ids];
  if (!list.length || list.length > 5000 || list.some((x) => typeof x !== 'string' || !x)) fail(`Pick the files to ${verb}.`);
  return [...new Set(list)];
}

/** Move to Recently Deleted (bulk = one transaction, one Undo). Returns the ids that changed. */
function softDelete({ ids, deletedBy } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const list = _ids(ids, 'delete');
  const by = optText(deletedBy, 120, 'Deleted by');
  return tx(db, () => {
    const stmt = db.prepare('UPDATE file_items SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND version_of IS NULL');
    const deleted = list.filter((id) => {
      const before = _item(db, id);
      if (stmt.run(now, now, id).changes !== 1) return false;
      // "Was on Liberty Hall · Oct 17" survives the show being deleted later (links are SET NULL).
      if (_hasTable(db, 'file_item_details')) _details(db, id, now, { deleted_by: by, ..._wasOn(db, before) });
      return true;
    });
    return { ok: deleted.length > 0, deleted };
  });
}

/** Undo of a delete: only while the item still exists (never after the purge). */
function restore({ ids } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const list = _ids(ids, 'restore');
  return tx(db, () => {
    const stmt = db.prepare('UPDATE file_items SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL');
    const restored = [];
    const gone = [];
    const clear = _hasTable(db, 'file_item_details')
      ? db.prepare('UPDATE file_item_details SET deleted_by = NULL, was_on_label = NULL, was_on_day = NULL, updated_at = ? WHERE item_id = ?') : null;
    for (const id of list) {
      if (stmt.run(now, id).changes === 1) { restored.push(id); if (clear) clear.run(now, id); } else if (!_item(db, id)) gone.push(id);
    }
    return { ok: restored.length > 0, restored, gone };
  });
}

function deleteItem({ id } = {}, ctx = {}) {
  const r = softDelete({ ids: [id] }, ctx);
  return { ok: r.ok };
}
function restoreItem({ id } = {}, ctx = {}) {
  const r = restore({ ids: [id] }, ctx);
  return r.ok ? { ok: true } : { ok: false, reason: r.gone.length ? 'gone' : 'not-deleted' };
}

// A link to a release / event of an artist other than `to` (a dangling link
// and a no-artist target never cross).
function _crosses(db, table, id, to) {
  if (id == null || to == null) return false;
  const owner = _ownerOf(db, table, id);
  return owner != null && owner !== to;
}

/**
 * Bulk "Move to ..." — one transaction, so one Undo step (undoMove). A link
 * to the old artist's release or event cannot follow the file to another
 * artist, so it is cleared and counted (linksCleared), never left crossing.
 */
function moveItems({ ids, accountId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const list = _ids(ids, 'move');
  return tx(db, () => {
    const to = _refOk(db, 'accounts', accountId ?? null, 'artist');
    const items = [];
    let linksCleared = 0;
    const stmt = db.prepare('UPDATE file_items SET account_id = ?, guess_confidence = NULL, updated_at = ? WHERE id = ? OR version_of = ?');
    const unlink = (col) => db.prepare(`UPDATE file_items SET ${col} = NULL WHERE id = ? OR version_of = ?`);
    for (const id of list) {
      const prev = _liveItem(db, id);
      items.push({ id, accountId: prev.account_id, releaseId: prev.release_id, eventId: prev.event_id, guessConfidence: prev.guess_confidence });
      stmt.run(to, now, id, id);
      if (_crosses(db, 'releases', prev.release_id, to)) { unlink('release_id').run(id, id); linksCleared += 1; }
      if (_crosses(db, 'events', prev.event_id, to)) { unlink('event_id').run(id, id); linksCleared += 1; }
    }
    return { ok: true, moved: items.length, linksCleared, undo: { to, items, events: [] } };
  });
}

/**
 * Undo of moveItems / moveArtistContent, one transaction. Puts each moved
 * row (with its previous versions) back on its old artist and links, but
 * only while it still sits where the move left it: a row someone moved again
 * since is skipped and counted (changed). Refuses when the old artist was
 * removed meanwhile; a release or event that no longer exists stays unlinked.
 * The payload is never trusted for a file's links: one that would cross
 * artists after the undo (another artist's release, or a forged payload) is
 * dropped and counted (linksDropped). An event may sit on another artist's
 * release (events.js allows it), so its link only has to exist. Events go
 * back first, so a file's event is judged against the event's restored artist.
 */
function undoMove({ undo } = {}, ctx = {}) {
  if (!undo || typeof undo !== 'object' || !Array.isArray(undo.items)) fail('Nothing to undo.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const to = undo.to ?? null;
  const evs = Array.isArray(undo.events) ? undo.events : [];
  return tx(db, () => {
    const tasks = Array.isArray(undo.tasks) ? undo.tasks : [];
    const back = new Set([...undo.items, ...evs, ...tasks].map((r) => r && r.accountId).filter((a) => a != null));
    for (const a of back) {
      const row = db.prepare('SELECT archived_at FROM accounts WHERE id = ?').get(a);
      if (!row || row.archived_at) fail('That artist was removed, so the move can’t be undone.');
    }
    let changed = 0;
    let linksDropped = 0;
    // The link to put back, or null when it is gone or would cross artists.
    const link = (table, id, owner) => {
      if (id == null || !_exists(db, table, id)) return null;
      if (_crosses(db, table, id, owner)) { linksDropped += 1; return null; }
      return id;
    };
    const afterOf = (r) => (Object.hasOwn(r, 'after') ? r.after : to);
    let events = 0;
    if (evs.length && _hasTable(db, 'events')) {
      const hasRel = db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'release_id');
      for (const e of evs) {
        const cur = e && db.prepare('SELECT account_id FROM events WHERE id = ?').get(e.id);
        if (!cur || (cur.account_id ?? null) !== afterOf(e)) { changed += 1; continue; }
        if (hasRel && Object.hasOwn(e, 'releaseId')) {
          db.prepare('UPDATE events SET account_id = ?, release_id = ?, updated_at = ? WHERE id = ?')
            .run(e.accountId ?? null, _exists(db, 'releases', e.releaseId) ? e.releaseId : null, now, e.id);
        } else {
          db.prepare('UPDATE events SET account_id = ?, updated_at = ? WHERE id = ?').run(e.accountId ?? null, now, e.id);
        }
        events += 1;
      }
    }
    let restored = 0;
    for (const r of undo.items) {
      const cur = r && _item(db, r.id);
      if (!cur || (cur.account_id ?? null) !== afterOf(r)) { changed += 1; continue; }
      const owner = r.accountId ?? null;
      const conf = Object.hasOwn(r, 'guessConfidence') ? _conf(r.guessConfidence) : cur.guess_confidence;
      db.prepare(`UPDATE file_items SET account_id = ?, release_id = ?, event_id = ?, updated_at = ?
                   WHERE (id = ? OR version_of = ?) AND account_id IS ?`)
        .run(owner, link('releases', r.releaseId, owner), link('events', r.eventId, owner), now, r.id, r.id, afterOf(r));
      db.prepare('UPDATE file_items SET guess_confidence = ? WHERE id = ?').run(conf, r.id);
      restored += 1;
    }
    // Tasks the move carried with their events (account and scope as they were).
    let tasksBack = 0;
    if (tasks.length && _hasTable(db, 'journal_notes')) {
      for (const t of tasks) {
        const cur = t && t.accountId != null && db.prepare('SELECT account_id FROM journal_notes WHERE id = ?').get(t.id);
        if (!cur || cur.account_id !== to) { changed += 1; continue; }
        const scoped = ['release', 'post'].includes(t.scopeType) && typeof t.scopeRef === 'string' && t.scopeRef
          && _exists(db, t.scopeType === 'release' ? 'releases' : 'posts', t.scopeRef);
        db.prepare('UPDATE journal_notes SET account_id = ?, scope_type = ?, scope_ref = ?, updated_at = ? WHERE id = ?')
          .run(t.accountId, scoped ? t.scopeType : (t.scopeType === 'date' ? 'date' : 'artist'),
            scoped || t.scopeType === 'date' ? t.scopeRef : null, now, t.id);
        tasksBack += 1;
      }
    }
    return { ok: true, restored, events, tasks: tasksBack, changed, linksDropped };
  });
}

/**
 * The one boundary for "Gone for good": an item deleted at deletedAt is
 * purged by the first purgeDue whose now is AFTER deletedAt + 30 days
 * (purgeAt itself is still kept). The read model's purgeAt / daysLeft use it.
 */
function purgeAtOf(deletedAt) {
  const t = Date.parse(deletedAt || '');
  return Number.isFinite(t) ? new Date(t + RECENTLY_DELETED_DAYS * DAY_MS).toISOString() : null;
}
function isPurgeDue(deletedAt, nowIso) {
  const at = purgeAtOf(deletedAt);
  return at != null && Date.parse(nowIso) > Date.parse(at);
}

function _purgeNow(nowArg, ctx) {
  if (nowArg == null) return nowOf(ctx);
  const t = nowArg instanceof Date ? nowArg.getTime() : (typeof nowArg === 'number' ? nowArg : Date.parse(nowArg));
  if (!Number.isFinite(t)) fail('Invalid time.');
  return new Date(t).toISOString();
}

/**
 * Permanently remove items deleted MORE than 30 days before `now`, with their
 * previous versions, collection memberships and tags. Two-phase for the
 * bytes: a blob no row points to any more is MARKED (purge_pending_at) and
 * returned; the engine calls confirmUnlinked(sha256) and unlinks only when it
 * says so. A drop of the same bytes in between reclaims the mark, so the
 * engine never unlinks bytes an item has just claimed. A blob a waiting
 * intake row names is left alone. Marked blobs from an earlier run are
 * offered again (the engine may have quit before unlinking).
 */
function purgeDue({ now: nowArg } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = _purgeNow(nowArg, ctx);
  const cutoff = new Date(Date.parse(now) - RECENTLY_DELETED_DAYS * DAY_MS).toISOString();
  return tx(db, () => {
    const doomed = db.prepare('SELECT id FROM file_items WHERE deleted_at IS NOT NULL AND deleted_at < ? AND version_of IS NULL').all(cutoff);
    // Counted before the delete: the FK cascade on version_of hides rows from changes().
    const countVersions = db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE version_of = ?');
    const del = db.prepare('DELETE FROM file_items WHERE id = ? OR version_of = ?');
    let purgedVersions = 0;
    for (const { id } of doomed) { purgedVersions += countVersions.get(id).n; del.run(id, id); }
    return { ok: true, purgedItems: doomed.length, purgedVersions, blobs: _markOrphans(db, now) };
  });
}

// Blobs no row points to (and no waiting drop names): marked purge-pending and
// returned for the engine's confirmUnlinked + unlink. Marks from an earlier
// run are offered again.
function _markOrphans(db, now) {
  const orphans = db.prepare(`SELECT f.sha256, f.stored_path, f.purge_pending_at FROM files f
                               WHERE NOT EXISTS (SELECT 1 FROM file_items i WHERE i.file_sha = f.sha256)
                                 AND NOT EXISTS (SELECT 1 FROM intake_queue q WHERE q.sha256 = f.sha256
                                                   AND q.status IN ('pending', 'not_added'))
                               ORDER BY f.sha256`).all();
  const mark = db.prepare('UPDATE files SET purge_pending_at = ? WHERE sha256 = ? AND purge_pending_at IS NULL');
  for (const f of orphans) mark.run(now, f.sha256);
  return orphans.map((f) => ({ sha256: f.sha256, storedPath: f.stored_path }));
}

/**
 * "Delete now…" on Recently Deleted: permanently removes the given items
 * (only ones already in Recently Deleted) with their previous versions, and
 * marks the blobs nothing else points to, exactly as purgeDue does. confirm
 * must be 2 (the sheet's second confirmation), so a stray call can't purge.
 */
function purgeNow({ ids, confirm } = {}, ctx = {}) {
  if (confirm !== 2) fail('Confirm twice to delete for good.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const list = _ids(ids, 'delete for good');
  return tx(db, () => {
    const countVersions = db.prepare('SELECT COUNT(*) AS n FROM file_items WHERE version_of = ?');
    const del = db.prepare('DELETE FROM file_items WHERE id = ? OR version_of = ?');
    const purged = [];
    const skipped = [];
    let purgedVersions = 0;
    for (const id of list) {
      const it = _item(db, id);
      if (!it || it.version_of != null || !it.deleted_at) { skipped.push(id); continue; }
      purgedVersions += countVersions.get(id).n;
      del.run(id, id);
      purged.push(id);
    }
    return { ok: purged.length > 0, purged, skipped, purgedVersions, blobs: purged.length ? _markOrphans(db, now) : [] };
  });
}

// Undo of an Add is offered while its toast is up; the engine's token lives
// half as long, so this is the backstop for a payload that did not come from it.
const UNDO_WINDOW_MS = 10 * 60e3;
const UNDO_EXPIRED_REASON = 'Undo is only there just after a file is added.';
const GUESS_FIELDS = 4;

/**
 * Undo of an intake Add (plan §11.5). For kind 'add': hard-removes the item it
 * created (never via Recently Deleted) and marks its blob when nothing else
 * points to it. For kind 'restore': puts the restored item back in Recently
 * Deleted with its earlier name, type, links and deletion facts. Refuses
 * ('changed') when the item was edited, tagged, filed or replaced since.
 */
function undoAddedItem({ undo } = {}, ctx = {}) {
  if (!undo || typeof undo !== 'object' || typeof undo.itemId !== 'string' || !['add', 'restore'].includes(undo.kind)) fail('Nothing to undo.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const it = _item(db, undo.itemId);
    if (!it || it.version_of != null || it.deleted_at) return { ok: false, code: 'gone', reason: 'That file is no longer there.' };
    // Only an item an intake Add just made (or brought back), and only while
    // the toast could still offer Undo: never any library item, never later.
    const q = db.prepare(`SELECT id, created_at, resolved_at FROM intake_queue WHERE item_id = ? AND status = 'added'
                           ORDER BY resolved_at DESC, rowid DESC LIMIT 1`).get(it.id);
    const resolvedMs = q && q.resolved_at ? Date.parse(q.resolved_at) : NaN;
    const expired = !q || Number.isNaN(resolvedMs) || Date.parse(now) - resolvedMs > UNDO_WINDOW_MS || Date.parse(now) < resolvedMs
      || (undo.kind === 'add' && it.created_at < q.created_at);
    if (expired) return { ok: false, code: 'expired', reason: UNDO_EXPIRED_REASON };
    const touched = it.updated_at !== undo.updatedAt
      || db.prepare('SELECT 1 FROM file_items WHERE version_of = ? LIMIT 1').get(it.id)
      || (undo.kind === 'add' && (db.prepare('SELECT 1 FROM item_tags WHERE item_id = ? LIMIT 1').get(it.id)
        || db.prepare('SELECT 1 FROM collection_items WHERE item_id = ? LIMIT 1').get(it.id)));
    if (touched) return { ok: false, code: 'changed', reason: 'That file changed after it was added, so Undo can’t take it back.' };
    // The drop sheet's row no longer says 'Added' for an item Undo took back,
    // and what that Add taught the guesser is taken back with it.
    // A restore checks its earlier deletion fits this Add: within the 30 days before it.
    const p = undo.kind === 'restore' && undo.prev && typeof undo.prev === 'object' ? undo.prev : null;
    if (undo.kind === 'restore') {
      const delMs = p && typeof p.deletedAt === 'string' ? Date.parse(p.deletedAt) : NaN;
      if (Number.isNaN(delMs) || delMs > resolvedMs || isPurgeDue(new Date(delMs).toISOString(), q.resolved_at)) fail('Nothing to undo.');
    }
    db.prepare("UPDATE intake_queue SET status = 'discarded', item_id = NULL WHERE id = ?").run(q.id);
    // At most one lesson per field, all written by this Add (same time as its row).
    const lc = undo.learned;
    if (lc && typeof lc.signature === 'string' && Number.isInteger(lc.afterId) && Number.isInteger(lc.toId) && lc.toId > lc.afterId
      && lc.toId - lc.afterId <= GUESS_FIELDS) {
      db.prepare('DELETE FROM guess_corrections WHERE signature = ? AND id > ? AND id <= ? AND created_at >= ?')
        .run(lc.signature, lc.afterId, lc.toId, q.resolved_at);
    }
    if (undo.kind === 'add') {
      db.prepare('DELETE FROM file_items WHERE id = ?').run(it.id);
      return { ok: true, kind: 'add', removed: it.id, blobs: _markOrphans(db, now).filter((b) => b.sha256 === it.file_sha) };
    }
    const link = (table, v) => (v != null && _exists(db, table, v) ? v : null);
    const acct = p.accountId != null && _exists(db, 'accounts', p.accountId) ? p.accountId : null;
    db.prepare(`UPDATE file_items SET deleted_at = ?, display_name = ?, type = ?, account_id = ?, release_id = ?, event_id = ?,
                  guess_confidence = ?, updated_at = ? WHERE id = ?`)
      .run(new Date(Date.parse(p.deletedAt)).toISOString(), reqText(p.displayName, 300, 'Name'), _type(p.type ?? null), acct,
        link('releases', p.releaseId), link('events', p.eventId), _conf(p.guessConfidence ?? null), now, it.id);
    if (_hasTable(db, 'file_item_details')) {
      // The whole details row as it was: org again only with no artist and no artist's link (C5).
      const org = _scope(p.ownerScope ?? null) === 'org' && acct == null
        && !db.prepare('SELECT 1 FROM file_items WHERE id = ? AND (release_id IS NOT NULL OR event_id IS NOT NULL)').get(it.id);
      _details(db, it.id, now, { owner_scope: org ? 'org' : 'artist', journal_day: _day(p.journalDay, 'Journal day'),
        deleted_by: optText(p.deletedBy, 120, 'Deleted by'),
        was_on_label: optText(p.wasOnLabel, 300, 'Was on'), was_on_day: _day(p.wasOnDay, 'Was on day') });
    }
    return { ok: true, kind: 'restore', removed: null, blobs: [] };
  });
}

/** The undo payload for an item as it is now (the intake engine calls it before a restore). */
function itemSnapshot({ id } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const it = _item(db, id);
  if (!it) return null;
  const d = _hasTable(db, 'file_item_details') ? db.prepare('SELECT * FROM file_item_details WHERE item_id = ?').get(id) : null;
  return { deletedAt: it.deleted_at, displayName: it.display_name, type: it.type, accountId: it.account_id, releaseId: it.release_id,
    eventId: it.event_id, guessConfidence: it.guess_confidence, updatedAt: it.updated_at,
    ownerScope: d ? d.owner_scope : 'artist', journalDay: d ? d.journal_day : null,
    deletedBy: d ? d.deleted_by : null, wasOnLabel: d ? d.was_on_label : null, wasOnDay: d ? d.was_on_day : null };
}

/**
 * The engine's disk check: `missing` is the full list of blob fingerprints
 * now missing. Rows not in it are cleared (the blob is back); new ones are
 * stamped now, existing ones keep their first-seen time.
 */
function setMissingBlobs({ missing } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (!_hasTable(db, 'files_missing')) return { ok: false, reason: 'no-table' };
  const list = [...new Set((Array.isArray(missing) ? missing : []).map((s) => String(s || '').toLowerCase()).filter((s) => SHA_RE.test(s)))];
  return tx(db, () => {
    const keep = new Set(list);
    let cleared = 0;
    for (const r of db.prepare('SELECT sha256 FROM files_missing').all()) {
      if (!keep.has(r.sha256)) { db.prepare('DELETE FROM files_missing WHERE sha256 = ?').run(r.sha256); cleared += 1; }
    }
    const ins = db.prepare('INSERT OR IGNORE INTO files_missing (sha256, seen_at) VALUES (?, ?)');
    let added = 0;
    for (const sha of list) added += ins.run(sha, now).changes;
    return { ok: true, added, cleared, missing: list.length };
  });
}

/** What intake measured about one blob (pixel size, pages, first text). First text wins; facts fill gaps. */
function recordFileFacts({ sha256, ...facts } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const sha = String(sha256 || '').toLowerCase();
  if (!SHA_RE.test(sha)) fail('Invalid file fingerprint.');
  return tx(db, () => {
    if (!db.prepare('SELECT 1 FROM files WHERE sha256 = ?').get(sha)) fail('File not found.');
    _recordFacts(db, sha, facts, nowOf(ctx));
    return { ok: true };
  });
}

/**
 * The engine, right before unlinking one blob purgeDue returned: deletes the
 * files row when it is still marked and still unreferenced, and answers
 * { unlink: true, storedPath }. { unlink: false } when the bytes were
 * reclaimed (or a waiting drop names them): keep them.
 */
function confirmUnlinked({ sha256 } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const sha = String(sha256 || '').toLowerCase();
  if (!SHA_RE.test(sha)) fail('Invalid file fingerprint.');
  return tx(db, () => {
    const f = db.prepare('SELECT stored_path, purge_pending_at FROM files WHERE sha256 = ?').get(sha);
    if (!f) return { ok: true, unlink: false, reason: 'gone' };
    if (!f.purge_pending_at) return { ok: true, unlink: false, reason: 'reclaimed' };
    const used = db.prepare('SELECT 1 FROM file_items WHERE file_sha = ? LIMIT 1').get(sha)
      || db.prepare("SELECT 1 FROM intake_queue WHERE sha256 = ? AND status IN ('pending', 'not_added') LIMIT 1").get(sha);
    if (used) {
      db.prepare('UPDATE files SET purge_pending_at = NULL WHERE sha256 = ?').run(sha);
      return { ok: true, unlink: false, reason: 'reclaimed' };
    }
    db.prepare('DELETE FROM files WHERE sha256 = ?').run(sha);
    return { ok: true, unlink: true, storedPath: f.stored_path };
  });
}

/** The idle-only entry point (§11.5: the purge never runs mid-action). */
function purgeRecentlyDeleted({ idle } = {}, ctx = {}) {
  if (idle !== true) return { ok: false, reason: 'not-idle', purgedItems: 0, blobs: [] };
  return purgeDue({}, ctx);
}

/**
 * Replace a file's bytes, keeping the old ones as a previous version. The item
 * keeps its id (tags, collections, links stay); the OLD bytes move to a new
 * version row (version_of = the item), hidden from every view.
 */
function addVersion(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const it = _liveItem(db, input.itemId);
    if (it.deleted_at) fail('Restore the file before replacing it.');
    const blob = _upsertBlob(db, input, now);
    if (blob.sha === it.file_sha) return { ok: true, itemId: it.id, versionId: null, unchanged: true, fileCreated: false, storedPath: blob.storedPath };
    const versionId = newId();
    db.prepare(`INSERT INTO file_items (id, file_sha, display_name, type, account_id, release_id, event_id, added_by, version_of, created_at, updated_at, replaced_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(versionId, it.file_sha, it.display_name, it.type, it.account_id, it.release_id, it.event_id, it.added_by, it.id, it.created_at, now, now);
    db.prepare('UPDATE file_items SET file_sha = ?, added_by = COALESCE(?, added_by), updated_at = ? WHERE id = ?')
      .run(blob.sha, optText(input.addedBy, 120, 'Added by'), now, it.id);
    return { ok: true, itemId: it.id, versionId, fileCreated: !blob.existing, storedPath: blob.storedPath };
  });
}

// ---- collections -------------------------------------------------------------
function _coll(db, id) { return db.prepare('SELECT * FROM collections WHERE id = ?').get(id) || null; }

function createCollection({ name, parentId = null, createdBy = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const n = reqText(name, 120, 'Collection name');
  return tx(db, () => {
    if (parentId != null) {
      const parent = _coll(db, parentId);
      if (!parent || parent.deleted_at) fail('Collection not found.');
      if (parent.parent_id != null) fail('Collections can be nested only once.');
    }
    const id = newId();
    db.prepare('INSERT INTO collections (id, name, parent_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, n, parentId, optText(createdBy, 120, 'Created by'), now, now);
    return { ok: true, collection: _coll(db, id) };
  });
}

/** Renaming a collection never renames or moves the files in it (§11.3). */
function renameCollection({ id, name } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const n = reqText(name, 120, 'Collection name');
  return tx(db, () => ({
    ok: db.prepare('UPDATE collections SET name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(n, nowOf(ctx), id).changes === 1,
  }));
}

/** Re-parent (parentId null = top level). Nesting stays one level deep. */
function moveCollection({ id, parentId = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const c = _coll(db, id);
    if (!c || c.deleted_at) fail('Collection not found.');
    if (parentId != null) {
      if (parentId === id) fail('A collection cannot contain itself.');
      const parent = _coll(db, parentId);
      if (!parent || parent.deleted_at) fail('Collection not found.');
      if (parent.parent_id != null) fail('Collections can be nested only once.');
      if (db.prepare('SELECT 1 FROM collections WHERE parent_id = ? AND deleted_at IS NULL LIMIT 1').get(id)) {
        fail('This collection has its own collections inside, so it cannot go inside another.');
      }
      // Its Recently Deleted children move to the top level, so restoring one
      // later can never make a second level.
      db.prepare('UPDATE collections SET parent_id = NULL WHERE parent_id = ? AND deleted_at IS NOT NULL').run(id);
    }
    db.prepare('UPDATE collections SET parent_id = ?, updated_at = ? WHERE id = ?').run(parentId, nowOf(ctx), id);
    return { ok: true, collection: _coll(db, id) };
  });
}

/** Soft delete; never touches the files in it. Its live children go with it. */
function deleteCollection({ id } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const r = db.prepare('UPDATE collections SET deleted_at = ?, updated_at = ? WHERE (id = ? OR parent_id = ?) AND deleted_at IS NULL')
      .run(now, now, id, id);
    return { ok: r.changes > 0, collections: r.changes };
  });
}

/** Undo of deleteCollection: brings back the children that went with it (same deleted_at). */
function restoreCollection({ id } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const c = _coll(db, id);
    if (!c || !c.deleted_at) return { ok: false, collections: 0 };
    if (c.parent_id != null) {
      const parent = _coll(db, c.parent_id);
      if (parent && parent.deleted_at) fail('Restore the collection it was inside first.');
      if (parent && parent.parent_id != null) fail('Collections can be nested only once.');
    }
    const r = db.prepare('UPDATE collections SET deleted_at = NULL, updated_at = ? WHERE (id = ? OR parent_id = ?) AND deleted_at = ?')
      .run(nowOf(ctx), id, id, c.deleted_at);
    return { ok: true, collections: r.changes };
  });
}

function addToCollection({ collectionId, itemIds } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (!Array.isArray(itemIds) || !itemIds.length) fail('Pick the files to add.');
  return tx(db, () => {
    const c = _coll(db, collectionId);
    if (!c || c.deleted_at) fail('Collection not found.');
    let added = 0;
    const stmt = db.prepare('INSERT OR IGNORE INTO collection_items (collection_id, item_id, added_at) VALUES (?, ?, ?)');
    for (const id of itemIds) {
      if (_liveItem(db, id).deleted_at) fail('Restore the file first.');
      added += stmt.run(collectionId, id, now).changes;
    }
    return { ok: true, added };
  });
}

function removeFromCollection({ collectionId, itemIds } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    let removed = 0;
    const stmt = db.prepare('DELETE FROM collection_items WHERE collection_id = ? AND item_id = ?');
    for (const id of itemIds || []) removed += stmt.run(collectionId, id).changes;
    return { ok: true, removed };
  });
}

// ---- tags --------------------------------------------------------------------
function tagItem({ itemId, name } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const n = reqText(name, 60, 'Tag');
  const norm = normTag(n);
  if (!norm) fail('Tag needs a letter or number.');
  return tx(db, () => {
    if (_liveItem(db, itemId).deleted_at) fail('Restore the file first.');
    db.prepare('INSERT OR IGNORE INTO tags (name, norm, created_at) VALUES (?, ?, ?)').run(n, norm, now);
    const tag = db.prepare('SELECT * FROM tags WHERE norm = ?').get(norm);
    db.prepare('INSERT OR IGNORE INTO item_tags (item_id, tag_id, added_at) VALUES (?, ?, ?)').run(itemId, tag.id, now);
    return { ok: true, tag: { id: tag.id, name: tag.name, merged: tag.name !== n } };
  });
}

function untagItem({ itemId, tagId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => ({ ok: db.prepare('DELETE FROM item_tags WHERE item_id = ? AND tag_id = ?').run(itemId, tagId).changes === 1 }));
}

/** Rename a tag everywhere. A name that normalises to another tag refuses (merge by re-tagging). */
function renameTag({ tagId, name } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const n = reqText(name, 60, 'Tag');
  const norm = normTag(n);
  if (!norm) fail('Tag needs a letter or number.');
  return tx(db, () => {
    const tag = db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId);
    if (!tag) fail('Tag not found.');
    const twin = db.prepare('SELECT name FROM tags WHERE norm = ? AND id <> ?').get(norm, tagId);
    if (twin) fail(`There is already a tag "${twin.name}".`);
    db.prepare('UPDATE tags SET name = ?, norm = ? WHERE id = ?').run(n, norm, tagId);
    return { ok: true, tag: { id: tagId, name: n } };
  });
}

/** Remove a tag from every file (the files stay). */
function deleteTag({ tagId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const untagged = db.prepare('DELETE FROM item_tags WHERE tag_id = ?').run(tagId).changes;
    const ok = db.prepare('DELETE FROM tags WHERE id = ?').run(tagId).changes === 1;
    return { ok, untagged };
  });
}

// ---- intake queue ------------------------------------------------------------
function stageIntake(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  const staged = _relPath(input.stagedPath, 'Staged path');
  const name = reqText(input.originalName, 300, 'File name');
  const sha = input.sha256 == null ? null : String(input.sha256).toLowerCase();
  if (sha != null && !SHA_RE.test(sha)) fail('Invalid file fingerprint.');
  if (input.sizeBytes != null && (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 0)) fail('Invalid file size.');
  if (input.sizeBytes > MAX_BYTES) fail('Files over 50 MB are not accepted.');
  const expires = new Date(Date.parse(now) + INTAKE_KEEP_DAYS * DAY_MS).toISOString();
  return tx(db, () => {
    const id = newId();
    db.prepare(`INSERT INTO intake_queue (id, staged_path, original_name, size_bytes, sha256, mime, guessed_type,
                  guessed_account_id, guessed_release_id, guessed_event_id, guess_confidence, drop_target_json, status, created_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
      .run(id, staged, name, Number.isInteger(input.sizeBytes) ? input.sizeBytes : null, sha,
        optText(input.mime, 200, 'File type'), _type(input.guessedType ?? null),
        _optId(input.guessedAccountId), _optId(input.guessedReleaseId), _optId(input.guessedEventId),
        _conf(input.guessConfidence),
        JSON.stringify(input.dropTarget && typeof input.dropTarget === 'object' ? input.dropTarget : {}), now, expires);
    return { ok: true, id, expiresAt: expires };
  });
}

function _optId(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || v.length > 200) fail('Invalid guess.');
  return v;
}

/** The drop sheet changed a row's guess before Add (still pending). */
function updateIntakeGuess(input = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => {
    const row = db.prepare("SELECT * FROM intake_queue WHERE id = ? AND status IN ('pending', 'not_added')").get(input.id);
    if (!row) fail('That file is no longer waiting.');
    const has = (k) => Object.hasOwn(input, k);
    // dropTarget: a later drop of the same waiting bytes (the intake engine) replaces the row's target.
    const target = has('dropTarget') && input.dropTarget && typeof input.dropTarget === 'object' ? JSON.stringify(input.dropTarget) : row.drop_target_json;
    if (target != null && target.length > 4000) fail('Invalid drop target.');
    db.prepare(`UPDATE intake_queue SET guessed_type = ?, guessed_account_id = ?, guessed_release_id = ?, guessed_event_id = ?,
                  guess_confidence = ?, drop_target_json = ? WHERE id = ?`)
      .run(has('guessedType') ? _type(input.guessedType) : row.guessed_type,
        has('guessedAccountId') ? _optId(input.guessedAccountId) : row.guessed_account_id,
        has('guessedReleaseId') ? _optId(input.guessedReleaseId) : row.guessed_release_id,
        has('guessedEventId') ? _optId(input.guessedEventId) : row.guessed_event_id,
        has('guessConfidence') ? _conf(input.guessConfidence) : row.guess_confidence, target, row.id);
    return { ok: true };
  });
}

function resolveIntake({ id, status, itemId = null } = {}, ctx = {}) {
  if (!['added', 'discarded', 'not_added'].includes(status)) fail('Unknown intake status.');
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => ({
    ok: db.prepare(`UPDATE intake_queue SET status = ?, item_id = ?, resolved_at = ?
                     WHERE id = ? AND status IN ('pending', 'not_added')`)
      .run(status, status === 'added' ? _liveItem(db, itemId).id : null, status === 'not_added' ? null : now, id).changes === 1,
  }));
}

/** At launch: a drop sheet open at quit becomes "Not added" (never silently added). */
function markPendingNotAdded(_args = {}, ctx = {}) {
  const db = resolveDb(ctx);
  return tx(db, () => ({ ok: true, changed: db.prepare("UPDATE intake_queue SET status = 'not_added' WHERE status = 'pending'").run().changes }));
}

/** Rows past their 7 days: marked discarded; returns the staged paths the engine may delete. */
function expireIntake(_args = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  return tx(db, () => {
    const rows = db.prepare("SELECT id, staged_path FROM intake_queue WHERE status IN ('pending', 'not_added') AND expires_at <= ?").all(now);
    const stmt = db.prepare("UPDATE intake_queue SET status = 'discarded', resolved_at = ? WHERE id = ?");
    for (const r of rows) stmt.run(now, r.id);
    return { ok: true, expired: rows.map((r) => ({ id: r.id, stagedPath: r.staged_path })) };
  });
}

// ---- correction learning -----------------------------------------------------
function recordCorrection({ signature, field, guessedValue = null, correctedValue = null } = {}, ctx = {}) {
  if (!CORRECTION_FIELDS.includes(field)) fail('Unknown guess field.');
  const db = resolveDb(ctx);
  const sig = reqText(signature, 200, 'Signature');
  return tx(db, () => {
    db.prepare('INSERT INTO guess_corrections (signature, field, guessed_value, corrected_value, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(sig, field, guessedValue == null ? null : String(guessedValue), correctedValue == null ? null : String(correctedValue), nowOf(ctx));
    return { ok: true };
  });
}

function lookupCorrection({ signature, field } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const r = db.prepare('SELECT corrected_value FROM guess_corrections WHERE signature = ? AND field = ? ORDER BY id DESC LIMIT 1')
    .get(String(signature || ''), String(field || ''));
  return r ? r.corrected_value : null;
}

/** The latest corrections for one signature and field, newest first (the guess weighs their agreement). */
function recentCorrections({ signature, field, limit = 10 } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const n = Math.max(1, Math.min(50, Number(limit) || 10));
  return db.prepare('SELECT corrected_value FROM guess_corrections WHERE signature = ? AND field = ? ORDER BY id DESC LIMIT ?')
    .all(String(signature || ''), String(field || ''), n).map((r) => r.corrected_value);
}

// ---- artist removal guard ----------------------------------------------------
function _hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/**
 * What removing this artist would strand. purgeAccountData (the one choke
 * point every artist removal runs through) REFUSES while `blocked`; the owner
 * first moves the content with moveArtistContent (or exports it). Counted:
 * its files (live, previous versions, Recently Deleted), its events, and any
 * other artist's file or event attached to one of its releases (the purge
 * deletes the releases, which would silently clear that link). Safe on a
 * database without 066/067.
 */
function artistRemovalFileGuard({ accountId } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  if (!accountId) fail('Artist is required.');
  const count = (sql) => db.prepare(sql).get(accountId).n;
  const hasFiles = _hasTable(db, 'file_items');
  const items = hasFiles ? count('SELECT COUNT(*) AS n FROM file_items WHERE account_id = ? AND deleted_at IS NULL AND version_of IS NULL') : 0;
  const deletedItems = hasFiles ? count('SELECT COUNT(*) AS n FROM file_items WHERE account_id = ? AND deleted_at IS NOT NULL AND version_of IS NULL') : 0;
  const versions = hasFiles ? count('SELECT COUNT(*) AS n FROM file_items WHERE account_id = ? AND version_of IS NOT NULL') : 0;
  const onReleases = hasFiles ? db.prepare(`SELECT COUNT(*) AS n FROM file_items
      WHERE version_of IS NULL AND account_id IS NOT ? AND release_id IN (SELECT id FROM releases WHERE account_id = ?)`).get(accountId, accountId).n : 0;
  const hasEvents = _hasTable(db, 'events');
  const evs = hasEvents ? count('SELECT COUNT(*) AS n FROM events WHERE account_id = ?') : 0;
  const eventsOnReleases = hasEvents && _hasCol(db, 'events', 'release_id') ? db.prepare(`SELECT COUNT(*) AS n FROM events
      WHERE account_id IS NOT ? AND release_id IN (SELECT id FROM releases WHERE account_id = ?)`).get(accountId, accountId).n : 0;
  const eventTasks = _eventTasks(db, accountId).length;
  const blocked = items + deletedItems + versions + onReleases + evs + eventsOnReleases + eventTasks > 0;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  let reason = null;
  if (blocked) {
    const parts = [];
    if (items + deletedItems) {
      parts.push(plural(items + deletedItems, 'file') + (deletedItems ? ` (${deletedItems} in Recently Deleted)` : ''));
    } else if (versions) {
      parts.push(plural(versions, 'earlier file version'));
    }
    if (onReleases) parts.push(`${plural(onReleases, 'other file')} attached to its releases`);
    if (evs) parts.push(plural(evs, 'event'));
    if (eventsOnReleases) parts.push(`${eventsOnReleases} other artist’s event${eventsOnReleases === 1 ? '' : 's'} attached to its releases`);
    if (eventTasks) parts.push(`${plural(eventTasks, 'task')} linked to events`);
    reason = `This artist still has ${parts.join(' and ')}. Move them to another artist (or to no artist) first, then remove the artist. Nothing was removed.`;
  }
  return { ok: true, accountId, blocked, items, deletedItems, versions, onReleases, events: evs, eventsOnReleases, eventTasks,
    offer: blocked ? ['move', 'export'] : [], reason };
}

function _hasCol(db, table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}

// This artist's tasks (Recently Deleted ones too) linked to an event (069):
// the account purge deletes its journal_notes, so they would go silently and
// leave their journal_task_meta behind. They move with the events instead.
function _eventTasks(db, accountId) {
  if (!_hasTable(db, 'journal_task_meta') || !_hasTable(db, 'journal_notes')) return [];
  return db.prepare(`SELECT n.id, n.account_id, n.scope_type, n.scope_ref FROM journal_notes n
                      JOIN journal_task_meta m ON m.note_id = n.id
                      WHERE n.account_id = ? AND m.event_id IS NOT NULL ORDER BY n.id`).all(accountId);
}

/**
 * "Move to ..." before removal (toAccountId null = no artist / Needs
 * attention). Its files with their previous versions and Recently Deleted
 * entries, and its events (deleted ones too), move; every file and event
 * (any artist's) attached to one of ITS releases loses that link, because the
 * releases stay with this artist and go when it is removed: cleared here,
 * counted (releaseLinksCleared) and undoable, never silently by the purge.
 * One transaction; `undo` feeds undoMove.
 */
function moveArtistContent({ fromAccountId, toAccountId = null } = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const now = nowOf(ctx);
  if (!fromAccountId) fail('Artist is required.');
  if (toAccountId === fromAccountId) fail('Pick a different artist.');
  return tx(db, () => {
    const to = _refOk(db, 'accounts', toAccountId, 'artist');
    const tasks = _eventTasks(db, fromAccountId);
    if (tasks.length && to == null) {
      fail(`${tasks.length} task${tasks.length === 1 ? ' is' : 's are'} linked to this artist’s events, and a task needs an artist. Pick an artist to move them to. Nothing was moved.`);
    }
    const rels = "SELECT id FROM releases WHERE account_id = ?";
    // Every row touched, with what it was, so undoMove can put it back.
    const touched = db.prepare(`SELECT id, account_id, release_id, event_id, version_of FROM file_items
                                 WHERE account_id = ? OR release_id IN (${rels})`).all(fromAccountId, fromAccountId);
    const other = touched.filter((r) => r.account_id !== fromAccountId);
    let releaseLinksCleared = 0;
    for (const r of touched) {
      const onMine = r.release_id != null && _ownerOf(db, 'releases', r.release_id) === fromAccountId;
      if (onMine && r.version_of == null) releaseLinksCleared += 1;
    }
    db.prepare(`UPDATE file_items SET release_id = NULL, updated_at = ? WHERE release_id IN (${rels})`).run(now, fromAccountId);
    db.prepare('UPDATE file_items SET account_id = ?, updated_at = ? WHERE account_id = ?').run(to, now, fromAccountId);
    let events = [];
    let otherEvents = [];
    if (_hasTable(db, 'events')) {
      const hasRel = _hasCol(db, 'events', 'release_id');
      const asEv = (e, after) => (hasRel ? { id: e.id, accountId: e.account_id, releaseId: e.release_id, after }
        : { id: e.id, accountId: e.account_id, after });
      events = db.prepare(`SELECT id, account_id${hasRel ? ', release_id' : ''} FROM events WHERE account_id = ?`).all(fromAccountId)
        .map((e) => asEv(e, to));
      if (hasRel) {
        // Other artists' events on this artist's releases: only the link changes.
        otherEvents = db.prepare(`SELECT id, account_id, release_id FROM events WHERE account_id IS NOT ? AND release_id IN (${rels})`)
          .all(fromAccountId, fromAccountId).map((e) => asEv(e, e.account_id ?? null));
        releaseLinksCleared += db.prepare(`UPDATE events SET release_id = NULL, updated_at = ? WHERE release_id IN (${rels})`)
          .run(now, fromAccountId).changes;
      }
      db.prepare('UPDATE events SET account_id = ?, updated_at = ? WHERE account_id = ?').run(to, now, fromAccountId);
    }
    // Event-linked tasks go with their events. A release or post scope names
    // this artist's content, which stays behind, so it becomes artist scope.
    const moveTask = db.prepare(`UPDATE journal_notes SET account_id = ?,
                                   scope_type = CASE WHEN scope_type IN ('release', 'post') THEN 'artist' ELSE scope_type END,
                                   scope_ref = CASE WHEN scope_type IN ('release', 'post') THEN NULL ELSE scope_ref END,
                                   updated_at = ? WHERE id = ? AND account_id = ?`);
    for (const t of tasks) moveTask.run(to, now, t.id, fromAccountId);
    const own = touched.filter((r) => r.account_id === fromAccountId);
    // `after` = the artist the move left the row on: `to` for this artist's
    // rows, unchanged for other artists' files that only lost a release link.
    const asUndo = (r, after) => ({ id: r.id, accountId: r.account_id, releaseId: r.release_id, eventId: r.event_id, after });
    const heads = (rows) => rows.filter((r) => r.version_of == null);
    return {
      ok: true,
      items: heads(own).length,
      versions: own.length - heads(own).length,
      events: events.length,
      tasks: tasks.length,
      releaseLinksCleared,
      undo: { to, items: [...heads(own).map((r) => asUndo(r, to)), ...heads(other).map((r) => asUndo(r, r.account_id ?? null))],
        events: [...events, ...otherEvents],
        tasks: tasks.map((t) => ({ id: t.id, accountId: t.account_id, scopeType: t.scope_type, scopeRef: t.scope_ref })) },
    };
  });
}

// ---- invariants --------------------------------------------------------------
/**
 * Everything the files tables promise, checked in one read. Returns
 * { ok, problems: [{ code, id }] } (ok = no problems). Tests run it after
 * every write; a diagnostics screen can run it too.
 */
function integrity(_args = {}, ctx = {}) {
  const db = resolveDb(ctx);
  const problems = [];
  const add = (code, rows) => { for (const r of rows) problems.push({ code, id: r.id }); };
  add('version-owner', db.prepare(`SELECT v.id FROM file_items v JOIN file_items i ON i.id = v.version_of
                                    WHERE v.account_id IS NOT i.account_id`).all());
  add('version-of-version', db.prepare(`SELECT v.id FROM file_items v JOIN file_items i ON i.id = v.version_of
                                         WHERE i.version_of IS NOT NULL`).all());
  add('blob-unreferenced', db.prepare(`SELECT f.sha256 AS id FROM files f
      WHERE f.purge_pending_at IS NULL AND NOT EXISTS (SELECT 1 FROM file_items i WHERE i.file_sha = f.sha256)
        AND NOT EXISTS (SELECT 1 FROM intake_queue q WHERE q.sha256 = f.sha256 AND q.status IN ('pending', 'not_added'))`).all());
  add('blob-pending-but-used', db.prepare(`SELECT f.sha256 AS id FROM files f
      WHERE f.purge_pending_at IS NOT NULL AND EXISTS (SELECT 1 FROM file_items i WHERE i.file_sha = f.sha256)`).all());
  add('stored-path', db.prepare('SELECT sha256 AS id, stored_path FROM files').all().filter((r) => !_isRelPath(r.stored_path)));
  add('staged-path', db.prepare('SELECT id, staged_path FROM intake_queue').all().filter((r) => !_isRelPath(r.staged_path)));
  add('collection-depth', db.prepare(`SELECT c.id FROM collections c JOIN collections p ON p.id = c.parent_id
                                       WHERE p.parent_id IS NOT NULL`).all());
  add('collection-item-orphan', db.prepare(`SELECT ci.item_id AS id FROM collection_items ci
      WHERE NOT EXISTS (SELECT 1 FROM file_items i WHERE i.id = ci.item_id)
         OR NOT EXISTS (SELECT 1 FROM collections c WHERE c.id = ci.collection_id)`).all());
  add('item-tag-orphan', db.prepare(`SELECT it.item_id AS id FROM item_tags it
      WHERE NOT EXISTS (SELECT 1 FROM file_items i WHERE i.id = it.item_id)
         OR NOT EXISTS (SELECT 1 FROM tags t WHERE t.id = it.tag_id)`).all());
  // A file's release / event belongs to its artist (a no-artist file and a
  // no-artist link never cross; a dangling link is the read model's
  // artist/release/event-missing, not this).
  for (const [col, table] of [['release_id', 'releases'], ['event_id', 'events']]) {
    if (!_hasTable(db, table)) continue;
    add('link-crosses-artist', db.prepare(`SELECT i.id FROM file_items i JOIN ${table} p ON p.id = i.${col}
        WHERE i.account_id IS NOT NULL AND p.account_id IS NOT NULL AND p.account_id <> i.account_id`).all());
  }
  // An organisation file on an artist's release or event (updateItem refuses it).
  if (_hasTable(db, 'file_item_details')) {
    for (const [col, table] of [['release_id', 'releases'], ['event_id', 'events']]) {
      if (!_hasTable(db, table)) continue;
      add('org-on-artist-link', db.prepare(`SELECT i.id FROM file_items i JOIN file_item_details d ON d.item_id = i.id AND d.owner_scope = 'org'
          JOIN ${table} p ON p.id = i.${col} WHERE p.account_id IS NOT NULL`).all());
    }
  }
  // (An event may sit on another artist's release: events.js allows it, so
  // only the removal guard and the move look at that link.)
  add('version-in-collection', db.prepare(`SELECT ci.item_id AS id FROM collection_items ci JOIN file_items i ON i.id = ci.item_id
                                            WHERE i.version_of IS NOT NULL`).all());
  return { ok: problems.length === 0, problems };
}

// ---- the reader gate (plan §4.2: readers open files, never change them) ------
// The intake engine registers its role per database (setWriteGuard), so a
// library write that skips the engine (an IPC that forgets the role check)
// is refused here too. ctx.readOnly === true refuses the same way. Only the
// engine's own disk check (setMissingBlobs: what this Mac's disk holds) and
// the reads stay open.
const _guards = new WeakMap();
const READER_REASON = 'This Mac opens files; it doesn’t add, change or remove them. Do that on the writer Mac.';
function setWriteGuard(db, isReader) {
  if (!db || typeof db !== 'object') return;
  if (typeof isReader === 'function') _guards.set(db, isReader); else _guards.delete(db);
}
function _refuseReader(ctx) {
  if (ctx && ctx.readOnly === true) return true;
  let db = null;
  try { db = resolveDb(ctx || {}); } catch (_) { return false; }
  const g = _guards.get(db);
  return !!(g && g() === true);
}
function _gated(fn) {
  return function gated(input, ctx) {
    if (_refuseReader(ctx)) { const e = new Error(READER_REASON); e.code = 'reader'; throw e; }
    return fn(input, ctx);
  };
}
const MUTATORS = {
  addItem, updateItem, renameItem, retypeItem, attachItem, detachItem,
  softDelete, restore, deleteItem, restoreItem, moveItems, undoMove, purgeDue, confirmUnlinked, purgeRecentlyDeleted, addVersion,
  purgeNow, undoAddedItem, recordFileFacts,
  createCollection, renameCollection, moveCollection, deleteCollection, restoreCollection, addToCollection, removeFromCollection,
  tagItem, untagItem, renameTag, deleteTag,
  stageIntake, updateIntakeGuess, resolveIntake, markPendingNotAdded, expireIntake,
  recordCorrection, moveArtistContent,
};
const G = Object.fromEntries(Object.entries(MUTATORS).map(([k, fn]) => [k, _gated(fn)]));

module.exports = {
  ITEM_TYPES, MAX_BYTES, RECENTLY_DELETED_DAYS, INTAKE_KEEP_DAYS, LOW_CONFIDENCE,
  sniffMime, normTag, foldText, purgeAtOf, isPurgeDue, setWriteGuard, READER_REASON,
  ...G, addFile: G.addItem,
  itemSnapshot, setMissingBlobs, OWNER_SCOPES, UNDO_WINDOW_MS, UNDO_EXPIRED_REASON,
  lookupCorrection, recentCorrections,
  artistRemovalFileGuard, integrity,
};
