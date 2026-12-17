'use strict';

// artist-merge.js — 1.6 B5 Tools (2) merge duplicate artists and (3) move one
// platform account to another artist. Same LAW as data-tools.js:
//   (a) DB guard → { ok:false, code:'no-db' }.
//   (b) validation + the whole plan (and every refusal) BEFORE the backup.
//   (c) backupDatabase('pre-fix') first; a failed backup aborts.
//   (d) the change AND its data_change_log rows in ONE transaction.
//   (e) plain JSON back.
//
// ONE planner (_buildPlan) produces both the preview counts and the executed
// change, so the numbers the owner confirms are the numbers that move. A
// `planKey` (hash of the plan's counts) lets the executor refuse when the data
// changed between the preview and the click.
//
// What moves: every row whose `account_id` column names the artist (the same
// account_id columns the edition partition rules read — edition-tables.js).
// Rows keep their own ids; only account_id (and, for a move into an occupied
// slot, platform_key / posts.canonical_key) change, so every child row that
// hangs off a post or release follows its parent for free.
//
// Nothing is deleted silently: a row is only dropped when it collides with a
// row the target already has AND every stored column is identical (a proven
// duplicate) — the full row is journalled and Undo re-inserts it. Any other
// collision refuses the whole tool with a plain message.
//
// Undo: the journal holds, per (table, column), every row key with its old
// value; Undo checks the rows still carry the new value (refuses otherwise),
// re-inserts dropped duplicates and reverts the columns, then restores the
// artist's accounts.json entry.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
const { backupDatabase } = require('../db/backup');
const { nowIso } = require('../db/helpers/timestamps');
const log = require('electron-log');

const BACKUP_TAG = 'pre-fix';
const MERGE_PREFIX = 'tool_merge:';
const MOVE_PREFIX = 'tool_move:';
const UNDO_SUFFIX = '_undo';
const CHUNK = 400;

// Infrastructure / derived tables that carry an account_id but must not be
// rewritten: sync relay bookkeeping (tombstones must outlive their rows),
// derived findings (recomputed for the target), migration quarantine, and the
// edition receiver's own facts.
const MERGE_SKIP = new Set([
  'accounts', 'subject_tombstones', 'observations', 'findings', 'finding_notifications',
  'findings_publications', 'journal_notes_orphans_058', 'edition_collection_facts',
  'data_change_log', 'data_repairs',
]);
// For MOVE ACCOUNT: tables whose platform_key names the streaming service of an
// ARTIST-level object (releases, pitches, catalog) — not the platform account.
// They stay with the artist.
const MOVE_ARTIST_LEVEL = new Set([
  'releases', 'release_metric_points', 'release_geo', 'release_window_stats', 'release_sources',
  'release_insights', 'release_tracks', 'release_windows', 'deleted_releases', 'stream_imports',
  'pitch_submissions', 'pitch_status_events', 'pitch_song_stats', 'pitch_artist_stats',
  'pitch_band_stats', 'pitch_twin_merge_log', 'amazon_album_pitches', 'playlist_follower_snapshots',
  'catalog_album_stats', 'shazam_counts',
]);
// Columns ignored when proving two rows identical: sync bookkeeping and the
// capture/store times. Two captures of the same account on the same day with
// the same values are the same reading even when taken minutes apart.
// ONLY these: payload_json carries metrics on several tables (Apple plays,
// Spotify super listeners, Twitch live), and deleted_at / acknowledged_at are
// state, so every other column is compared.
// indexed_at is the store time of a post (when it was first indexed here).
const IDENTITY_IGNORE = new Set(['sync_synced_at', 'sync_updated_at', 'origin_peer_id', 'scraped_at', 'created_at', 'updated_at', 'indexed_at']);
function _isCaptureMetaCol(c) { return IDENTITY_IGNORE.has(c); }
// Columns that name the day of a reading (for the plain conflict message).
const DAY_COLS = ['snapshot_date', 'date', 'day', 'metric_date', 'captured_at', 'week_start'];
// Captures of an outside object (a post, a comment): two copies are the same
// object when these identity columns match. Everything else on the row
// (caption, counts, payload, capture time, deleted flag) is the state of one
// capture, refreshed on every re-capture, so the TARGET's copy is kept and
// the source's is journalled and dropped (Undo restores it).
const TWIN_IDENTITY = {
  posts: ['base_platform', 'external_post_id', 'post_type', 'url', 'published_at'],
  comments: ['base_platform', 'external_comment_id', 'external_post_id', 'author_name', 'text', 'posted_at'],
};
// References to a post / release held in TEXT (no foreign key), by table:
// { col, parent, when } — `when` ([column, value]) narrows the rows whose `col`
// names a row of `parent` (journal_notes.scope_ref names a post or a release
// by scope_type). `col` holds the parent's key as text.
// A row that moves or folds must carry these along, or the page that reads
// them says the post / release is gone. Add a table here when it references a
// post or release by text.
const REF_COLS = {
  journal_notes: [
    { col: 'scope_ref', parent: 'posts', when: ['scope_type', 'post'] },
    { col: 'scope_ref', parent: 'releases', when: ['scope_type', 'release'] },
  ],
  release_windows: [{ col: 'release_ref', parent: 'releases', when: null }],
};

// 1.7 per-Mac content (066 events, 067 files) that carries an account_id. A
// MERGE moves it with every other account_id table (the loop below finds it by
// its column); a MOVE ACCOUNT leaves it with the artist (no platform_key or
// post_id). Event-linked tasks (069 journal_task_meta) hang off journal_notes
// (account_id) and events by id, so they follow their rows unchanged. For the
// "new data since" check these tables only count rows under a moved release
// or event (or, for file_items, a new version of a moved file, or a moved
// file linked to the target's own release or event): a file or event added
// to the target later stays with the target on Undo, which is exact, so it
// must not block Undo.
const LOCAL_CONTENT = new Set(['file_items', 'events']);

function _isSkipped(t) { return MERGE_SKIP.has(t) || t.startsWith('sync_') || t.startsWith('edition_'); }

// ── schema introspection ─────────────────────────────────────────────────────

function _schema(db) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const tables = new Map();
  const referenced = new Set();
  for (const name of names) {
    const info = db.prepare(`PRAGMA table_info("${name}")`).all();
    const cols = info.map((c) => c.name);
    const pk = info.filter((c) => c.pk > 0);
    // Journal rows by their primary key; rowid only when there is none (or a
    // legacy TEXT key holds NULLs). Undo re-verifies every key before it writes,
    // so a rowid renumbered by a VACUUM refuses instead of touching wrong rows.
    let keyCol = pk.length === 1 ? pk[0].name : 'rowid';
    if (keyCol !== 'rowid' && !/INT/i.test(pk[0].type || '')
      && db.prepare(`SELECT 1 FROM "${name}" WHERE "${keyCol}" IS NULL LIMIT 1`).get()) keyCol = 'rowid';
    const uniques = [];
    const exprUniques = []; // expression / partial unique indexes: { exprs, where }
    for (const ix of db.prepare(`PRAGMA index_list("${name}")`).all()) {
      if (!ix.unique) continue;
      const ic = db.prepare(`PRAGMA index_info("${ix.name}")`).all().map((c) => c.name);
      if (ic.length && ic.every(Boolean) && !ix.partial) { uniques.push(ic); continue; }
      const sqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(ix.name);
      const parsed = sqlRow && sqlRow.sql ? _parseIndexSql(sqlRow.sql) : null;
      if (parsed) exprUniques.push(parsed);
    }
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${name}")`).all()) referenced.add(fk.table);
    tables.set(name, { name, cols: new Set(cols), colList: cols, keyCol, uniques, exprUniques });
  }
  return { tables, referenced };
}

// "CREATE UNIQUE INDEX x ON t (a, COALESCE(b, ''), c) WHERE k = 'v'" →
// { exprs: ['a', "COALESCE(b, '')", 'c'], where: "k = 'v'" } (null when unparsable).
function _parseIndexSql(sql) {
  const on = /\bON\s+"?[A-Za-z0-9_]+"?\s*\(/i.exec(sql);
  if (!on) return null;
  const exprs = [];
  let depth = 1; let cur = ''; let quote = null; let i = on.index + on[0].length;
  for (; i < sql.length && depth > 0; i++) {
    const ch = sql[i];
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')' && --depth === 0) break;
    if (ch === ',' && depth === 1) { exprs.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (depth !== 0) return null;
  exprs.push(cur);
  const clean = exprs.map((e) => e.replace(/--[^\n]*/g, '').trim().replace(/\s+(ASC|DESC)$/i, '').trim()).filter(Boolean);
  const rest = sql.slice(i + 1).replace(/--[^\n]*/g, '').trim();
  const w = /^WHERE\s+([\s\S]+)$/i.exec(rest);
  return clean.length ? { exprs: clean, where: w ? w[1].trim().replace(/;$/, '') : null } : null;
}

function _chunks(arr) {
  const out = [];
  for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
  return out;
}
const _ph = (n) => new Array(n).fill('?').join(',');

// ── handles / slots ──────────────────────────────────────────────────────────

function _norm(v) {
  if (v == null) return '';
  return String(v).trim().toLowerCase().replace(/^@/, '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
}
// Identity strings of one account_platforms row (any match = same account).
function _handles(row) {
  if (!row) return [];
  return [row.username, row.external_id, row.page_id, row.profile_url].map(_norm).filter(Boolean);
}
function _sameHandle(a, b) {
  const hb = new Set(_handles(b));
  return _handles(a).some((h) => hb.has(h));
}
function _handleLabel(row) {
  return row ? (row.username ? `@${String(row.username).replace(/^@/, '')}` : (row.profile_url || row.external_id || row.page_id || row.platform_key)) : '';
}
function _freeSlot(platformKey, takenKeys) {
  const base = String(platformKey).replace(/_\d+$/, '');
  if (!takenKeys.has(base)) return base;
  for (let n = 2; n < 100; n++) if (!takenKeys.has(`${base}_${n}`)) return `${base}_${n}`;
  return null;
}

// ── the planner ──────────────────────────────────────────────────────────────

function _refuse(code, error, extra) { return { ok: false, code, error, ...(extra || {}) }; }

/**
 * _buildPlan(db, { kind:'merge'|'move', fromId, toId, platformKey? })
 * → { ok:true, plan } | { ok:false, code, error }. Read-only.
 */
// The merge sheet's two choices for "different readings for the same day".
// The refusal hands both labels to the renderer, so the sentence and the
// sheet can never name different buttons.
const LEAVE_BOTH_LABEL = 'Leave both as they are';
function keepTargetLabelFor(toName) { return `Keep ${toName}’s readings for those days`; }

function _buildPlan(db, { kind, fromId, toId, platformKey = null, keepTarget = false }) {
  if (!fromId || !toId) return _refuse('invalid', 'Pick two artists');
  if (fromId === toId) return _refuse('invalid', 'Pick two different artists');
  const acc = (id) => db.prepare('SELECT id, name, archived_at FROM accounts WHERE id = ?').get(id);
  const from = acc(fromId);
  const to = acc(toId);
  if (!from || !to) return _refuse('not-found', 'Unknown artist');
  if (from.archived_at || to.archived_at) return _refuse('not-found', 'That artist was removed');

  const { tables, referenced } = _schema(db);
  const T = (n) => tables.get(n);
  const has = (n, c) => !!(T(n) && T(n).cols.has(c));
  // Text references (REF_COLS) of table `name` to rows of `parent`.
  const refsOf = (name, parent) => (REF_COLS[name] || []).filter((r) => r.parent === parent && has(name, r.col) && (!r.when || has(name, r.when[0])));
  const refWhen = (r, p) => (r.when ? `${p}"${r.when[0]}" = '${r.when[1]}' AND ` : '');
  const plan = {
    kind, fromId, toId, fromName: from.name, toName: to.name,
    platformKey, newPlatformKey: null, platformMoves: [],
    changes: [], drops: [], counts: {}, dropped: {}, unlinked: 0, warnings: [],
  };
  const refusals = [];
  const conflicts = []; // same (account, platform, day) with different readings
  const dropKeys = new Map(); // table -> Set(key)
  // Why a row drops, for the sheet's lines: the keep choice set it aside, or
  // it was an identical copy of the target's (account joins, folded posts and
  // removed release links are neither: they are counted apart).
  const asideKeys = new Map(); // table -> Set(key)
  const sameKeys = new Map(); // table -> Set(key)
  const tag = (m, table, key) => { if (!m.has(table)) m.set(table, new Set()); m.get(table).add(key); };
  const addDrop = (table, key) => {
    if (!dropKeys.has(table)) dropKeys.set(table, new Set());
    dropKeys.get(table).add(key);
  };
  const keysWhere = (table, where, binds) => {
    const k = T(table).keyCol;
    return db.prepare(`SELECT ${k} AS k FROM "${table}" WHERE ${where}`).all(...binds).map((r) => r.k);
  };
  // `column` may name several columns ("account_id,platform_key") changed in
  // ONE statement (a move into another slot must never pass through a key
  // that collides); `value` is then an array. Rows: [key, old] or [key, [olds]].
  const pushChange = (table, column, value, keys) => {
    if (!keys.length) return;
    const k = T(table).keyCol;
    const cols = column.split(',');
    const vals = cols.length > 1 ? value : [value];
    const rows = [];
    for (const part of _chunks(keys)) {
      const sel = cols.map((c, i) => `"${c}" AS v${i}`).join(', ');
      for (const r of db.prepare(`SELECT ${k} AS k, ${sel} FROM "${table}" WHERE ${k} IN (${_ph(part.length)})`).all(...part)) {
        const olds = cols.map((_, i) => r[`v${i}`]);
        if (olds.some((o, i) => o !== vals[i])) rows.push([r.k, cols.length > 1 ? olds : olds[0]]);
      }
    }
    if (rows.length) plan.changes.push({ table, keyCol: k, column, value, rows });
  };

  // Platform accounts of both artists.
  const plats = (id) => (T('account_platforms')
    ? db.prepare('SELECT * FROM account_platforms WHERE account_id = ? ORDER BY platform_key').all(id) : []);
  const fromPlats = plats(fromId);
  const toPlats = plats(toId);
  const toByKey = new Map(toPlats.map((p) => [p.platform_key, p]));
  const toKeys = new Set(toPlats.map((p) => p.platform_key));
  let rename = null; // { from: K, to: newK } — move into a different slot
  const mergeRenames = new Map(); // MERGE: from slot key -> the target's slot holding the same account

  if (kind === 'move') {
    const src = fromPlats.find((p) => p.platform_key === platformKey);
    if (!src) return _refuse('not-found', `${from.name} has no ${platformKey} account`);
    const dup = toPlats.find((p) => p.base_platform === src.base_platform && _sameHandle(p, src));
    if (dup) return _refuse('already-has', `${to.name} already has this account (${_handleLabel(dup)})`);
    const newKey = toKeys.has(platformKey) ? _freeSlot(platformKey, toKeys) : platformKey;
    if (!newKey) return _refuse('no-slot', `${to.name} has no free slot for another ${src.base_platform} account`);
    plan.newPlatformKey = newKey;
    if (newKey !== platformKey) rename = { from: platformKey, to: newKey };
    plan.platformMoves.push({ from: platformKey, to: newKey, handle: _handleLabel(src) });
  } else {
    for (const p of fromPlats) {
      const q = toByKey.get(p.platform_key);
      if (!(q && _sameHandle(p, q))) {
        // The same account under ANOTHER slot key of the target (instagram vs
        // instagram_2): fold onto the target's slot, never capture it twice.
        const twin = toPlats.find((t) => t.base_platform === p.base_platform && _sameHandle(p, t));
        if (twin) {
          addDrop('account_platforms', p.id);
          mergeRenames.set(p.platform_key, twin.platform_key);
          plan.platformMoves.push({ from: p.platform_key, to: twin.platform_key, handle: _handleLabel(p), shared: true });
          continue;
        }
      }
      if (!q) { plan.platformMoves.push({ from: p.platform_key, to: p.platform_key, handle: _handleLabel(p) }); continue; }
      if (!_sameHandle(p, q)) {
        refusals.push({ table: 'account_platforms', n: 1, why: `both have a ${p.platform_key} account with different handles (${_handleLabel(p)} vs ${_handleLabel(q)}). Move one of them to the other artist first, then merge.` });
        continue;
      }
      // Same account captured under both artists: the target's slot stays.
      addDrop('account_platforms', p.id);
      plan.platformMoves.push({ from: p.platform_key, to: p.platform_key, handle: _handleLabel(p), shared: true });
    }
  }

  // Personas (merge only): a same-named persona folds into the target's; a
  // second primary is demoted. Move: the moved account joins the target's
  // primary persona (or none).
  const personaMap = new Map();
  if (T('personas')) {
    const toPersonas = db.prepare('SELECT id, name, is_primary FROM personas WHERE account_id = ?').all(toId);
    if (kind === 'merge') {
      const toByName = new Map(toPersonas.map((p) => [String(p.name).trim().toLowerCase(), p]));
      const toHasPrimary = toPersonas.some((p) => p.is_primary);
      const demote = [];
      for (const p of db.prepare('SELECT id, name, is_primary FROM personas WHERE account_id = ?').all(fromId)) {
        const twin = toByName.get(String(p.name).trim().toLowerCase());
        if (twin) { personaMap.set(p.id, twin.id); addDrop('personas', p.id); } else if (p.is_primary && toHasPrimary) demote.push(p.id);
      }
      pushChange('personas', 'is_primary', 0, demote);
    } else {
      const primary = toPersonas.find((p) => p.is_primary) || null;
      const src = fromPlats.find((p) => p.platform_key === platformKey);
      if (src && src.persona_id && T('account_platforms')) pushChange('account_platforms', 'persona_id', primary ? primary.id : null, [src.id]);
    }
    if (personaMap.size) {
      for (const [name, t] of tables) {
        if (name === 'personas' || !t.cols.has('persona_id')) continue;
        for (const [oldId, newId] of personaMap) {
          pushChange(name, 'persona_id', newId, keysWhere(name, 'persona_id = ?', [oldId]));
        }
      }
    }
  }

  // The row sets that move: { name, where, binds, aWhere, subs }. `subs` names
  // the columns (besides account_id) the step rewrites, with their new value
  // (a move into another slot: platform_key; goals: platform).
  let steps = [];
  const slotTable = (name, t) => t.cols.has('platform_key') && !MOVE_ARTIST_LEVEL.has(name);
  // The column that names a platform slot: platform_key, or goals.platform.
  const slotColOf = (name, t) => (slotTable(name, t) ? 'platform_key' : (name === 'goals' && t.cols.has('platform') ? 'platform' : null));
  if (kind === 'merge') {
    const renamed = [...mergeRenames.keys()];
    for (const [name, t] of tables) {
      if (_isSkipped(name) || !t.cols.has('account_id')) continue;
      const sc = renamed.length ? slotColOf(name, t) : null;
      if (!sc) {
        steps.push({ name, where: 'account_id = ?', binds: [fromId], aWhere: 'a.account_id = ?', subs: {} });
        continue;
      }
      const notIn = (p) => `(${p}"${sc}" IS NULL OR ${p}"${sc}" NOT IN (${_ph(renamed.length)}))`;
      steps.push({ name, where: `account_id = ? AND ${notIn('')}`, binds: [fromId, ...renamed], aWhere: `a.account_id = ? AND ${notIn('a.')}`, subs: {} });
      for (const [k, k2] of mergeRenames) {
        steps.push({ name, where: `account_id = ? AND "${sc}" = ?`, binds: [fromId, k], aWhere: `a.account_id = ? AND a."${sc}" = ?`, subs: { [sc]: k2 }, renameFrom: k });
      }
    }
  } else {
    const postScope = 'SELECT id FROM posts WHERE account_id = ? AND platform_key = ?';
    const slotSubs = rename ? { platform_key: rename.to } : {};
    for (const [name, t] of tables) {
      if (_isSkipped(name) || MOVE_ARTIST_LEVEL.has(name) || !t.cols.has('account_id')) continue;
      if (name === 'post_release_links') continue; // handled below
      if (t.cols.has('platform_key')) steps.push({ name, where: 'account_id = ? AND platform_key = ?', binds: [fromId, platformKey], aWhere: 'a.account_id = ? AND a.platform_key = ?', subs: slotSubs, renameFrom: rename ? rename.from : null });
      else if (t.cols.has('post_id') && T('posts')) steps.push({ name, where: `account_id = ? AND post_id IN (${postScope})`, binds: [fromId, fromId, platformKey], aWhere: `a.account_id = ? AND a.post_id IN (${postScope})`, subs: {} });
      else if (refsOf(name, 'posts').length && T('posts')) {
        // Rows naming a moved post by text (notes on it) follow it, else the
        // post page calls it removed. Releases stay with the artist.
        for (const r of refsOf(name, 'posts')) {
          const sc = (p) => `${refWhen(r, p)}${p}"${r.col}" IN (SELECT CAST(id AS TEXT) FROM posts WHERE account_id = ? AND platform_key = ?)`;
          steps.push({ name, where: `account_id = ? AND ${sc('')}`, binds: [fromId, fromId, platformKey], aWhere: `a.account_id = ? AND ${sc('a.')}`, subs: {} });
        }
      } else if (name === 'goals' && t.cols.has('platform')) {
        // A goal scoped to the moved account's slot tracks that account.
        steps.push({ name, where: 'account_id = ? AND platform = ?', binds: [fromId, platformKey], aWhere: 'a.account_id = ? AND a.platform = ?', subs: rename ? { platform: rename.to } : {} });
      }
    }
    // A moved post's links to the OLD artist's releases cannot follow it
    // (releases stay with the artist): journalled and removed; Undo restores.
    if (T('post_release_links') && T('posts')) {
      for (const k of keysWhere('post_release_links', `post_id IN (${postScope})`, [fromId, platformKey])) addDrop('post_release_links', k);
      plan.unlinked = dropKeys.has('post_release_links') ? dropKeys.get('post_release_links').size : 0;
    }
  }

  // Rows of `st` that would collide with a row the target already has, on
  // every UNIQUE index that names a column the step sets (account_id, or the
  // re-pointed parent column of a folded twin): plain column indexes by a
  // self-join, expression / partial ones by evaluating the index's own
  // expressions on the rows as they WOULD be after the change.
  const setvOf = (st) => (st.noAcct ? { ...st.subs } : { account_id: toId, ...st.subs });
  const gateOf = (st) => (c) => (!st.noAcct && c === 'account_id') || (!!st.fkCol && c === st.fkCol);
  const pairsFor = (st) => {
    const t = T(st.name);
    const setv = setvOf(st);
    const inSet = (c) => Object.hasOwn(setv, c);
    const gate = gateOf(st);
    const pairs = [];
    for (const u of t.uniques) {
      if (!u.some(gate)) continue;
      const conds = u.map((c) => (inSet(c) ? `b."${c}" = ?` : `b."${c}" = a."${c}"`));
      const condBinds = u.filter(inSet).map((c) => setv[c]);
      pairs.push(...db.prepare(`SELECT a.${t.keyCol} AS ak, b.${t.keyCol} AS bk FROM "${st.name}" a JOIN "${st.name}" b ON ${conds.join(' AND ')} WHERE ${st.aWhere}`)
        .all(...condBinds, ...st.binds));
    }
    for (const u of t.exprUniques || []) {
      const anchor = u.exprs.find(gate);
      if (!anchor) continue;
      const sel = t.colList.map((c) => (inSet(c) ? `? AS "${c}"` : `a."${c}"`)).join(', ');
      const selBinds = t.colList.filter(inSet).map((c) => setv[c]);
      const ex = u.exprs.map((e, i) => `(${e}) AS e${i}`).join(', ');
      const w = u.where ? ` WHERE (${u.where})` : '';
      const src = `SELECT __k, ${ex} FROM (SELECT a.${t.keyCol} AS __k, ${sel} FROM "${st.name}" a WHERE ${st.aWhere})${w}`;
      const tgt = `SELECT ${t.keyCol} AS __k, ${ex} FROM "${st.name}" WHERE "${anchor}" = ?${u.where ? ` AND (${u.where})` : ''}`;
      const on = u.exprs.map((_, i) => `s.e${i} = g.e${i}`).join(' AND ');
      pairs.push(...db.prepare(`SELECT s.__k AS ak, g.__k AS bk FROM (${src}) s JOIN (${tgt}) g ON ${on}`).all(...selBinds, ...st.binds, setv[anchor]));
    }
    return pairs;
  };
  // Two rows are the same when every stored value matches, apart from the
  // columns the change rewrites and the capture / store times.
  const sameRows = (st, ra, rb) => {
    const t = T(st.name);
    const ident = TWIN_IDENTITY[st.name] && TWIN_IDENTITY[st.name].filter((c) => t.cols.has(c));
    if (ident && ident.length) return !!(ra && rb) && ident.every((c) => ra[c] === rb[c]);
    const ignore = new Set([t.keyCol, 'id', 'account_id', ...Object.keys(st.subs), ...(st.subs.platform_key ? ['canonical_key'] : [])]);
    return !!(ra && rb) && t.colList.every((c) => ignore.has(c) || _isCaptureMetaCol(c) || ra[c] === rb[c]);
  };
  const rowOf = (name, k) => db.prepare(`SELECT * FROM "${name}" WHERE ${T(name).keyCol} = ?`).get(k);

  // MERGE: the same post / release saved under both artists (the same account
  // captured twice) folds onto the target's row: every row hanging off the
  // source's copy is re-pointed to the target's, the source's copy is
  // journalled and dropped, and Undo puts it all back.
  if (kind === 'merge') {
    const folds = new Map(); // parent table -> Map(source key -> target key)
    for (const st of steps) {
      if (!referenced.has(st.name) || st.name === 'personas') continue;
      const pre = dropKeys.get(st.name) || new Set();
      for (const { ak, bk } of pairsFor(st)) {
        if (pre.has(ak) || (folds.get(st.name) && folds.get(st.name).has(ak))) continue;
        if (!sameRows(st, rowOf(st.name, ak), rowOf(st.name, bk))) continue;
        if (!folds.has(st.name)) folds.set(st.name, new Map());
        folds.get(st.name).set(ak, bk);
        addDrop(st.name, ak);
      }
    }
    for (const [parent, map] of folds) {
      const aks = [...map.keys()];
      for (const [cname, ct] of tables) {
        if (cname === parent || _isSkipped(cname)) continue;
        const fkCols = new Set();
        for (const fk of db.prepare(`PRAGMA foreign_key_list("${cname}")`).all()) if (fk.table === parent && fk.from) fkCols.add(fk.from);
        for (const [col, p] of Object.entries(PARENT_COLS)) if (p === parent && ct.cols.has(col)) fkCols.add(col);
        for (const fk of fkCols) {
          if (ct.cols.has('account_id')) {
            const out = [];
            for (const st of steps) {
              if (st.name !== cname) { out.push(st); continue; }
              out.push({ ...st, where: `${st.where} AND ("${fk}" IS NULL OR "${fk}" NOT IN (${_ph(aks.length)}))`,
                aWhere: `${st.aWhere} AND (a."${fk}" IS NULL OR a."${fk}" NOT IN (${_ph(aks.length)}))`, binds: [...st.binds, ...aks] });
              for (const [ak, bk] of map) {
                out.push({ ...st, where: `${st.where} AND "${fk}" = ?`, aWhere: `${st.aWhere} AND a."${fk}" = ?`, binds: [...st.binds, ak], subs: { ...st.subs, [fk]: bk }, fkCol: fk });
              }
            }
            steps = out;
          }
          // Rows not filed under the source artist (no account_id column, or
          // another / no artist) still hang off the source's copy: re-pointed.
          const notMine = ct.cols.has('account_id') ? ' AND (account_id IS NULL OR account_id <> ?)' : '';
          for (const [ak, bk] of map) {
            steps.push({ name: cname, where: `"${fk}" = ?${notMine}`, binds: notMine ? [ak, fromId] : [ak],
              aWhere: `a."${fk}" = ?${notMine.replace(/account_id/g, 'a.account_id')}`, subs: { [fk]: bk }, noAcct: true, fkCol: fk });
          }
        }
      }
      // Rows naming the source's copy by text (REF_COLS: notes on the post or
      // release, a release's window) follow it to the target's copy.
      const refKeys = aks.map(String);
      for (const [cname] of tables) {
        if (_isSkipped(cname)) continue;
        for (const r of refsOf(cname, parent)) {
          const ref = (p) => `${refWhen(r, p)}${p}"${r.col}"`;
          const out = [];
          for (const st of steps) {
            if (st.name !== cname) { out.push(st); continue; }
            out.push({ ...st, where: `${st.where} AND NOT COALESCE(${ref('')} IN (${_ph(refKeys.length)}), 0)`,
              aWhere: `${st.aWhere} AND NOT COALESCE(${ref('a.')} IN (${_ph(refKeys.length)}), 0)`, binds: [...st.binds, ...refKeys] });
            for (const [ak, bk] of map) {
              out.push({ ...st, where: `${st.where} AND ${ref('')} = ?`, aWhere: `${st.aWhere} AND ${ref('a.')} = ?`,
                binds: [...st.binds, String(ak)], subs: { ...st.subs, [r.col]: String(bk) }, fkCol: r.col });
            }
          }
          steps = out;
        }
      }
    }
  }
  // Corrections last: a reading set aside for "keep <B>'s readings" takes the
  // source's correction of that same cell with it (planned below).
  steps.sort((x, y) => (x.name === 'corrections') - (y.name === 'corrections'));

  const corrDropForReading = (ra) => {
    // The source's active value corrections of a daily reading that is set
    // aside: they would otherwise land on the target's kept reading.
    const day = ra.snapshot_date;
    if (!T('corrections') || !day || !has('corrections', 'subject_date')) return;
    for (const k of keysWhere('corrections', "account_id = ? AND kind = 'value' AND reverted_at IS NULL AND COALESCE(platform_key, '') = ? AND subject_date = ?",
      [fromId, ra.platform_key || '', String(day).slice(0, 10)])) { addDrop('corrections', k); tag(asideKeys, 'corrections', k); }
  };

  for (const st of steps) {
    const { name, where, binds, subs } = st;
    const t = T(name);
    if (!dropKeys.has(name)) dropKeys.set(name, new Set());
    const already = dropKeys.get(name);
    const subCols = Object.keys(subs);
    const pairs = pairsFor(st);
    let bad = 0;
    let dayBad = 0;
    const seen = new Set();
    for (const { ak, bk } of pairs) {
      if (already.has(ak) || seen.has(ak)) continue;
      seen.add(ak);
      const ra = rowOf(name, ak);
      const rb = rowOf(name, bk);
      // Only the metric / value columns decide; capture-time columns never do.
      const same = sameRows(st, ra, rb);
      // Two live windows for one release (its twin folded): never set aside
      // silently, whatever the owner chose for readings.
      if (!same && name === 'release_windows' && ra) {
        refusals.push({ table: name, n: 1, why: `both artists have a release window for "${ra.release_title || 'the same release'}"; clear one of them first` });
        continue;
      }
      // Proven duplicate, or the owner chose "keep <B>'s readings for those
      // days": the TARGET's row stays, the source row is journalled + dropped
      // (Undo re-inserts it). Rows other rows hang off (posts) never drop.
      if ((same || keepTarget) && !referenced.has(name)) {
        addDrop(name, ak);
        tag(same ? sameKeys : asideKeys, name, ak);
        if (!same && name === 'daily_snapshots' && ra) corrDropForReading(ra);
        continue;
      }
      bad += 1;
      const dayCol = ra && !referenced.has(name) && !TWIN_IDENTITY[name] ? DAY_COLS.find((c) => t.cols.has(c) && ra[c] != null) : null;
      if (dayCol) {
        dayBad += 1;
        conflicts.push({ table: name, platformKey: ra.platform_key || null, date: String(ra[dayCol]).slice(0, 10) });
      } else if (name === 'corrections' && ra) {
        const what = `${ra.platform_key || 'all platforms'} ${String(ra.metric || '').replace(/_/g, ' ')} on ${ra.subject_date || 'the same day'}`;
        refusals.push({
          table: name, n: 1, keepable: true, what,
          correction: { platformKey: ra.platform_key || null, metric: ra.metric || null, day: ra.subject_date ? String(ra.subject_date).slice(0, 10) : null },
          why: `both artists have a correction for ${what}; revert one of them first`,
        });
      }
    }
    if (dayBad) refusals.push({ table: name, n: dayBad, conflict: true, why: `${dayBad} ${name.replace(/_/g, ' ')} row(s) exist under both artists with different values` });
    const other = name === 'corrections' ? 0 : bad - dayBad; // corrections: one plain line each, above
    if (other > 0) {
      refusals.push({ table: name, n: other, why: name === 'comments'
        ? `${other} comment(s) were captured under both artists with different text, author or time, so there's no telling which copy to keep`
        : referenced.has(name)
        ? `${other} ${name.replace(/_/g, ' ')} row(s) are saved under both artists with the same key but different details, so there's no telling which copy to keep (identical copies are folded together). Merging those isn't supported yet`
        : `${other} ${name.replace(/_/g, ' ')} row(s) are saved under both artists with different details` });
    }
    const keys = keysWhere(name, where, binds).filter((k) => !already.has(k));
    if (st.noAcct) pushChange(name, subCols.join(','), subCols.length > 1 ? subCols.map((c) => subs[c]) : subs[subCols[0]], keys);
    else if (subCols.length) pushChange(name, ['account_id', ...subCols].join(','), [toId, ...subCols.map((c) => subs[c])], keys);
    else pushChange(name, 'account_id', toId, keys);
    plan.counts[name] = (plan.counts[name] || 0) + keys.length;
    // The preview counts files the way the owner sees them: previous versions apart.
    if (name === 'file_items' && t.cols.has('version_of')) {
      let heads = 0;
      for (const part of _chunks(keys)) {
        heads += db.prepare(`SELECT COUNT(*) AS n FROM file_items WHERE version_of IS NULL AND ${t.keyCol} IN (${_ph(part.length)})`).get(...part).n;
      }
      plan.fileHeads = (plan.fileHeads || 0) + heads;
    }
    if (subs.platform_key && st.renameFrom && name === 'posts' && keys.length) {
      // posts.canonical_key embeds the platform key ("<key>\0<external id>").
      const prefix = `${st.renameFrom}\u0000`;
      const rows = [];
      for (const part of _chunks(keys)) {
        for (const r of db.prepare(`SELECT id AS k, canonical_key AS v FROM posts WHERE id IN (${_ph(part.length)})`).all(...part)) {
          if (typeof r.v === 'string' && r.v.startsWith(prefix)) rows.push([r.k, r.v, `${subs.platform_key}\u0000${r.v.slice(prefix.length)}`]);
        }
      }
      if (rows.length) plan.changes.push({ table: 'posts', keyCol: 'id', column: 'canonical_key', value: null, perRow: true, rows });
    }
  }

  if (refusals.length) {
    const verb = kind === 'merge' ? 'merge' : 'move';
    const handleRefusals = refusals.filter((r) => r.table === 'account_platforms' && /handles/.test(r.why));
    // Only readings of a day can be settled by "keep <B>'s readings"; any other
    // refusal is named as itself.
    if (!handleRefusals.length && conflicts.length && refusals.every((r) => r.conflict || r.keepable)) {
      const keepables = refusals.filter((r) => r.keepable);
      // Readings that truly differ on the same (platform, day): name them.
      const byPlat = new Map();
      for (const c of conflicts) {
        const k = c.platformKey || c.table.replace(/_/g, ' ');
        if (!byPlat.has(k)) byPlat.set(k, new Set());
        if (c.date) byPlat.get(k).add(c.date);
      }
      const parts = [...byPlat].map(([k, days]) => {
        const d = [...days].sort();
        const shown = d.slice(0, 6).join(', ') + (d.length > 6 ? ` and ${d.length - 6} more` : '');
        return d.length ? `${k} on ${shown}` : k;
      });
      // Only a merge takes keepTarget (a move has no such choice).
      const canKeepTarget = kind === 'merge' && conflicts.every((c) => !c.fixed);
      // The sentence quotes the two choices by the exact labels the merge
      // sheet shows (it renders keepTargetLabel / leaveBothLabel from here).
      const keepLabel = keepTargetLabelFor(to.name);
      // Colliding corrections: the keep choice sets the source's aside too
      // (on their own days, which may not be "those days"), so the sentence
      // names them as part of the choice, never as "revert one first".
      const also = !keepables.length ? ''
        : canKeepTarget ? ` Both also have a correction for ${keepables.map((r) => r.what).join('; ')}.`
        : ` Also, ${keepables.map((r) => r.why).join('; ')}.`;
      const setAside = keepables.length ? `${from.name}’s readings and ${keepables.length === 1 ? 'that correction' : 'those corrections'}` : `${from.name}’s`;
      return _refuse('collision',
        `Can't ${verb}: ${from.name} and ${to.name} have different readings for the same day — ${parts.join('; ')}.`
        + also
        + (canKeepTarget ? ` Choose "${keepLabel}" to keep ${to.name}’s numbers and set ${setAside} aside (Undo brings them back), or "${LEAVE_BOTH_LABEL}" and nothing changes.` : ' Nothing was changed.'),
        {
          refusals, conflicts, canKeepTarget,
          keepTargetLabel: canKeepTarget ? keepLabel : null,
          leaveBothLabel: canKeepTarget ? LEAVE_BOTH_LABEL : null,
          // The corrections the keep choice would set aside, for the sheet.
          keepTargetCorrections: canKeepTarget ? keepables.map((r) => r.correction) : [],
        });
    }
    return _refuse('collision', `Can't ${verb}: ${refusals.map((r) => r.why).join('; ')}. Nothing was changed.`, { refusals });
  }
  // Rows other rows hang off are dropped LAST (their children were re-pointed
  // or dropped first, so no ON DELETE CASCADE removes an unjournalled row);
  // Undo re-inserts in the reverse order, parents first.
  const dropOrder = [...dropKeys].sort((x, y) => referenced.has(x[0]) - referenced.has(y[0]));
  for (const [table, set] of dropOrder) {
    if (!set.size) continue;
    plan.drops.push({ table, keyCol: T(table).keyCol, keys: [...set] });
    plan.dropped[table] = set.size;
  }
  // Set aside wins over identical when a row is both (an identical correction
  // on a reading day the keep choice sets aside).
  const tally = (m, pick) => [...m].reduce((n, [t, set]) => n + (pick(t) ? [...set].filter((k) => m === asideKeys || !(asideKeys.get(t) || new Set()).has(k)).length : 0), 0);
  plan.folding = {
    readingsSetAside: tally(asideKeys, (t) => t !== 'corrections'),
    correctionsSetAside: tally(asideKeys, (t) => t === 'corrections'),
    identicalReadings: tally(sameKeys, (t) => t !== 'corrections' && t !== 'comments'),
    identicalComments: tally(sameKeys, (t) => t === 'comments'),
    identicalCorrections: tally(sameKeys, (t) => t === 'corrections'),
  };
  plan.planKey = crypto.createHash('sha256').update(JSON.stringify([plan.counts, plan.dropped, plan.platformMoves])).digest('hex').slice(0, 16);
  return { ok: true, plan };
}

function _summary(plan) {
  const c = plan.counts;
  const n = (k) => c[k] || 0;
  return {
    posts: n('posts'),
    dailyReadings: n('daily_snapshots'),
    postReadings: n('post_metric_points'),
    comments: n('comments'),
    releases: n('releases'),
    pitches: n('pitch_submissions') + n('amazon_album_pitches'),
    files: plan.fileHeads ?? n('file_items'),
    fileVersions: n('file_items') - (plan.fileHeads ?? n('file_items')),
    events: n('events'),
    platforms: plan.platformMoves.length,
    duplicatesDropped: Object.values(plan.dropped).reduce((s, v) => s + v, 0) - (plan.unlinked || 0),
    releaseLinksRemoved: plan.unlinked || 0,
    ...(plan.folding || {}),
    totalRows: Object.values(c).reduce((s, v) => s + v, 0),
  };
}

function _previewOut(plan) {
  return {
    ok: true,
    kind: plan.kind,
    from: { id: plan.fromId, name: plan.fromName },
    to: { id: plan.toId, name: plan.toName },
    platformKey: plan.platformKey,
    newPlatformKey: plan.newPlatformKey,
    platformMoves: plan.platformMoves,
    tables: { ...plan.counts },
    dropped: { ...plan.dropped },
    summary: _summary(plan),
    planKey: plan.planKey,
  };
}

// ── execution + journal ──────────────────────────────────────────────────────

const _colsOf = (ch) => ch.column.split(',');
const _valsOf = (ch) => (_colsOf(ch).length > 1 ? ch.value : [ch.value]);
const _oldsOf = (ch, r) => (_colsOf(ch).length > 1 ? r[1] : [r[1]]);
const _setSql = (ch) => _colsOf(ch).map((c) => `"${c}" = ?`).join(', ');

function _log(tx, change, table, rowId, column, oldValue, newValue, at) {
  tx.prepare(`INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(change, table, String(rowId), column,
    oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue), at);
}

function _applyPlan(tx, plan, change, at, extraMeta) {
  // 1) column changes (persona re-points first, as planned), journalled.
  plan.changes.forEach((ch, i) => {
    if (ch.perRow) {
      const st = tx.prepare(`UPDATE "${ch.table}" SET "${ch.column}" = ? WHERE ${ch.keyCol} = ?`);
      for (const [k, , nv] of ch.rows) st.run(nv, k);
    } else {
      for (const part of _chunks(ch.rows.map((r) => r[0]))) {
        tx.prepare(`UPDATE "${ch.table}" SET ${_setSql(ch)} WHERE ${ch.keyCol} IN (${_ph(part.length)})`).run(..._valsOf(ch), ...part);
      }
    }
    _log(tx, change, ch.table, `@c${i}`, ch.column, JSON.stringify(ch.rows),
      JSON.stringify({ keyCol: ch.keyCol, value: ch.value, perRow: !!ch.perRow }), at);
  });
  // 2) proven duplicates: full row journalled, then removed.
  for (const d of plan.drops) {
    for (const k of d.keys) {
      const row = tx.prepare(`SELECT * FROM "${d.table}" WHERE ${d.keyCol} = ?`).get(k);
      if (!row) continue;
      _log(tx, change, d.table, k, '*', JSON.stringify(row), null, at);
      tx.prepare(`DELETE FROM "${d.table}" WHERE ${d.keyCol} = ?`).run(k);
    }
  }
  _log(tx, change, 'tool', '@meta', 'plan', null, JSON.stringify({
    kind: plan.kind, fromId: plan.fromId, toId: plan.toId, fromName: plan.fromName, toName: plan.toName,
    platformKey: plan.platformKey, newPlatformKey: plan.newPlatformKey, platformMoves: plan.platformMoves,
    counts: plan.counts, dropped: plan.dropped, summary: _summary(plan), at, ...(extraMeta || {}),
  }), at);
}

async function _backup() {
  const bk = await backupDatabase(BACKUP_TAG);
  return bk && bk.ok ? bk : null;
}

function _guard(db) {
  if (!db) return _refuse('no-db', 'The database is not ready');
  const ready = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'data_change_log'").get();
  return ready ? null : _refuse('no-table', 'change log missing');
}

/** previewMergeArtists({ fromId, toId, keepTarget? }) — READ-ONLY. */
function previewMergeArtists({ fromId, toId, keepTarget = false } = {}) {
  const db = getDbSafe();
  const g = _guard(db); if (g) return g;
  const r = _buildPlan(db, { kind: 'merge', fromId, toId, keepTarget: keepTarget === true });
  return r.ok ? _previewOut(r.plan) : r;
}

/** previewMoveAccount({ fromId, toId, platformKey }) — READ-ONLY. */
function previewMoveAccount({ fromId, toId, platformKey } = {}) {
  const db = getDbSafe();
  const g = _guard(db); if (g) return g;
  if (!platformKey) return _refuse('invalid', 'Pick an account to move');
  const r = _buildPlan(db, { kind: 'move', fromId, toId, platformKey });
  return r.ok ? _previewOut(r.plan) : r;
}

function _accountsStore() { return require('../../store/accounts-store'); }

// ── crash safety: the intent marker ──────────────────────────────────────────
// <userData>/artist-tool-intent.json names the change being executed. Written
// atomically BEFORE the DB commit, removed once accounts.json matches.
const INTENT_FILE = 'artist-tool-intent.json';
const PENDING_MESSAGE = 'An earlier merge, move or undo is still being finished. Restart Fanmetrics and try again. Nothing was changed.';
// Why the last recovery left the marker pending (plain words), for the refusal.
let _lastPending = null;
function _pendingMessage(db) {
  const p = _lastPending;
  if (!p || !p.message) return PENDING_MESSAGE;
  const base = String(p.change || '').replace(/_undo$/, '');
  let label = null;
  try { label = base ? _backupLabel(db, base, null) : null; } catch (_) { label = null; }
  return `An earlier merge, move or undo couldn't be finished: ${p.message}. Nothing was changed.`
    + (label ? ` To go back to before it, restore ${label} on the Status page (Backups).` : '')
    + ' Once that is sorted, restart Fanmetrics and try again.';
}
function _intentPath() {
  const { accountsPath } = require('../../store/shared/paths');
  // PLAN-TEAM-SYNC §5.3b: inside bundle-run's working copy, its own marker.
  return require('../../team/tool-sandbox').file(path.join(path.dirname(accountsPath), INTENT_FILE));
}
function _writeIntent(obj) {
  const { atomicWriteSync } = require('../../atomic-write');
  atomicWriteSync(_intentPath(), JSON.stringify(obj));
}
function _readIntent() {
  try {
    const p = _intentPath();
    if (!fs.existsSync(p)) return null;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(p).mtimeMs; } catch (_) { mtimeMs = 0; }
    let o = null;
    try { o = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { o = null; }
    // Unreadable marker: recovery looks for the change it named in the journal.
    return o && typeof o.change === 'string' ? o : { change: '', unreadable: true, mtimeMs };
  } catch (_) {
    return { change: '', unreadable: true, mtimeMs: 0 };
  }
}
function _clearIntent() {
  try { fs.rmSync(_intentPath(), { force: true }); } catch (err) { log.warn('[artist-tools] could not clear intent marker:', err && err.message); }
}

// ── "new data since the tool ran" ────────────────────────────────────────────
// Per table, a fingerprint { n, mx } of the rows that sit in the scope the
// tool moved INTO: row count plus the newest capture time. Recorded right
// after the change commits; Undo recomputes it and refuses when anything new
// arrived (more rows) or a moved row was re-captured (newer capture time).
// Scope per table:
//   · platform accounts' rows: the target's rows on the moved platform keys;
//   · rows hanging off a moved parent (post_id / release_id / pitch ids, or a
//     declared foreign key): the target's rows under the moved parents;
//   · MERGE only — any other table the merge moved rows of (releases, pitches,
//     catalog …): every row of the target in that table.
const PARENT_COLS = {
  post_id: 'posts', release_id: 'releases', pitch_submission_id: 'pitch_submissions',
  submission_id: 'pitch_submissions', pitch_id: 'pitch_submissions',
};
// Capture times only: updated_at moves on a plain roster mirror, not on new data.
const CAPTURE_COLS = ['scraped_at', 'captured_at'];

function _scopeCounts(db, toId, platformMoves, changes, kind = 'move') {
  const keys = [...new Set((platformMoves || []).filter((p) => !p.shared).map((p) => p.to))];
  const moved = new Map(); // table -> [keys whose account_id the tool rewrote]
  for (const ch of changes || []) {
    if (ch.perRow || _colsOf(ch)[0] !== 'account_id') continue;
    if (!moved.has(ch.table)) moved.set(ch.table, []);
    for (const r of ch.rows) moved.get(ch.table).push(r[0]);
  }
  const { tables } = _schema(db);
  const out = {};
  const fp = (t, where, binds) => {
    const cap = CAPTURE_COLS.find((c) => t.cols.has(c));
    const r = db.prepare(`SELECT COUNT(*) AS n${cap ? `, MAX("${cap}") AS mx` : ''} FROM "${t.name}" WHERE account_id = ?${where}`).get(toId, ...binds);
    return { n: r.n, mx: cap ? r.mx : null };
  };
  const add = (a, b) => ({ n: a.n + b.n, mx: [a.mx, b.mx].filter((x) => x != null).sort().pop() ?? null });
  for (const [name, t] of tables) {
    if (_isSkipped(name) || !t.cols.has('account_id')) continue;
    // Rows hanging off a moved parent FIRST: on a merge with a shared platform
    // slot the moved posts sit on a key the target already had, so a new child
    // (comment, metric point) is only visible through its parent.
    const links = [];
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${name}")`).all()) if (fk.from && fk.table) links.push([fk.from, fk.table]);
    for (const [col, parent] of Object.entries(PARENT_COLS)) if (t.cols.has(col)) links.push([col, parent]);
    if (LOCAL_CONTENT.has(name)) {
      let acc = { n: 0, mx: null };
      // Row identity, not just a count: a detach in one place and a new link
      // in another leave the count unchanged, so Undo compares which rows sit
      // in the scope (each "<link column>:<row key>").
      const ids = new Set();
      const movedOwn = new Set(moved.get(name) || []);
      const seen = new Set();
      for (const [col, parent] of links) {
        if (seen.has(`${col}|${parent}`)) continue;
        seen.add(`${col}|${parent}`);
        // version_of is the one self-link that counts: a new version of a
        // moved file stays on the target on Undo, splitting it from its file.
        if ((parent === name && col !== 'version_of') || !t.cols.has(col) || !(moved.get(parent) || []).length) continue;
        for (const part of _chunks(moved.get(parent))) {
          const where = ` AND "${col}" IN (${_ph(part.length)})`;
          acc = add(acc, fp(t, where, part));
          for (const r of db.prepare(`SELECT ${t.keyCol} AS k, "${col}" AS p FROM "${name}" WHERE account_id = ?${where}`).all(toId, ...part)) {
            // A moved row re-pointed at another moved row goes back to the
            // source artist together with it on Undo, which is exact.
            if (movedOwn.has(r.k)) continue;
            ids.add(`${col}:${r.k}:${r.p}`);
          }
        }
      }
      out[name] = { ...acc, ids: [...ids].sort() };
      // A moved file / event linked after the merge to one of the target's
      // OWN releases / events would cross artists once Undo puts it back. Its
      // own key, so a detach elsewhere in the table can never cancel it out.
      const cross = _crossLinks(db, tables, name, toId, moved);
      if (cross.length || name === 'file_items' || name === 'events') out[`${name}:cross`] = { n: cross.length, mx: null, ids: cross };
      continue;
    }
    const link = links.find(([col, parent]) => parent !== name && t.cols.has(col) && (moved.get(parent) || []).length);
    if (link) {
      const [col, parent] = link;
      let acc = { n: 0, mx: null };
      for (const part of _chunks(moved.get(parent))) acc = add(acc, fp(t, ` AND "${col}" IN (${_ph(part.length)})`, part));
      out[name] = acc;
      continue;
    }
    if (t.cols.has('platform_key') && !MOVE_ARTIST_LEVEL.has(name)) {
      if (keys.length) out[name] = fp(t, ` AND platform_key IN (${_ph(keys.length)})`, keys);
      continue;
    }
    if (kind === 'merge' && (moved.get(name) || []).length) out[name] = fp(t, '', []);
  }
  // Event-linked tasks (069 journal_task_meta) carry no account_id: a task and
  // its show belong to one artist only while both sit on the target, so a
  // link between a moved one and one the target owned before would cross
  // artists once Undo puts the moved one back.
  const taskCross = _taskCrossLinks(db, tables, toId, moved);
  if (taskCross.length) out['journal_task_meta:cross'] = { n: taskCross.length, mx: null, ids: taskCross };
  // event_links (066) carry no account_id either: a file or task linked to a
  // show crosses artists the same way.
  const linkCross = _eventLinkCrossLinks(db, tables, toId, moved);
  if (linkCross.length) out['event_links:cross'] = { n: linkCross.length, mx: null, ids: linkCross };
  // Text references (REF_COLS: notes / tasks on a post or release, release
  // windows) cross the same way, and a re-point leaves every count unchanged,
  // so they are compared by row identity too.
  for (const name of Object.keys(REF_COLS)) {
    const refCross = _refCrossLinks(db, tables, name, toId, moved);
    if (refCross.length) out[`${name}:ref`] = { n: refCross.length, mx: null, ids: refCross };
  }
  return out;
}

// Rows of `name` on the target whose text reference (REF_COLS) names a post /
// release on the target where exactly one side was moved by the tool (a moved
// note on the target's own release, or the target's own note on a moved
// one), as sorted "<column>:<row key>:<parent key>" identities. Undo would
// leave them pointing at the other artist's post / release. A twin fold
// re-points moved rows at the target's copy; those are in the baseline and
// Undo reverts them from the journal.
function _refCrossLinks(db, tables, name, toId, moved) {
  const t = tables.get(name);
  if (!t || !t.cols.has('account_id')) return [];
  const mine = new Set((moved.get(name) || []).map(String));
  const out = [];
  for (const r of REF_COLS[name]) {
    const p = tables.get(r.parent);
    if (!p || !p.cols.has('account_id') || !t.cols.has(r.col) || (r.when && !t.cols.has(r.when[0]))) continue;
    const parents = new Set((moved.get(r.parent) || []).map(String));
    if (!mine.size && !parents.size) continue;
    const when = r.when ? ` AND i."${r.when[0]}" = ?` : '';
    const rows = db.prepare(`SELECT i.${t.keyCol} AS k, i."${r.col}" AS ref FROM "${name}" i JOIN "${r.parent}" p ON p.${p.keyCol} = i."${r.col}"
                              WHERE i.account_id = ? AND p.account_id = ?${when}`).all(toId, toId, ...(r.when ? [r.when[1]] : []));
    for (const x of rows) if (mine.has(String(x.k)) !== parents.has(String(x.ref))) out.push(`${r.col}:${x.k}:${x.ref}`);
  }
  return out.sort();
}

// Moved rows of a local-content table (file_items, events) linked to a
// release / event the target owned before the tool ran (owned by the target
// now, and not one the tool moved), as sorted "<column>:<row key>:<parent
// key>" identities.
function _crossLinks(db, tables, name, toId, moved) {
  const t = tables.get(name);
  const ids = moved.get(name) || [];
  const out = [];
  if (!t || !ids.length) return out;
  for (const [col, parent] of [['release_id', 'releases'], ['event_id', 'events']]) {
    const p = tables.get(parent);
    if (parent === name || !p || !t.cols.has(col) || !p.cols.has('account_id')) continue;
    const mine = new Set(moved.get(parent) || []);
    for (const part of _chunks(ids)) {
      const rows = db.prepare(`SELECT p.${p.keyCol} AS k, i.${t.keyCol} AS f FROM "${name}" i JOIN "${parent}" p ON p.id = i."${col}"
                                WHERE i.account_id = ? AND p.account_id = ? AND i.${t.keyCol} IN (${_ph(part.length)})`).all(toId, toId, ...part);
      for (const r of rows) if (!mine.has(r.k)) out.push(`${col}:${r.f}:${r.k}`);
    }
  }
  // Self-links (an event dupe-merged into another, a file made a version of
  // another): in either direction, one side moved and the other the
  // target's own crosses artists on Undo.
  const self = SELF_LINKS[name];
  if (self && t.cols.has(self)) {
    const mine = new Set(ids);
    const rows = db.prepare(`SELECT i.${t.keyCol} AS f, p.${t.keyCol} AS k FROM "${name}" i JOIN "${name}" p ON p.id = i."${self}"
                              WHERE i.account_id = ? AND p.account_id = ?`).all(toId, toId);
    for (const r of rows) if (mine.has(r.f) !== mine.has(r.k)) out.push(`${self}:${r.f}:${r.k}`);
  }
  return out.sort();
}
const SELF_LINKS = { events: 'merged_into', file_items: 'version_of' };

// event_links (066: event -> file / task) where exactly one side was moved by
// the tool and both sit on the target now, as sorted
// "<target type>:<event key>:<target key>" identities. Contacts carry no
// artist, so they never cross.
function _eventLinkCrossLinks(db, tables, toId, moved) {
  const l = tables.get('event_links');
  const e = tables.get('events');
  if (!l || !e || !e.cols.has('account_id') || !l.cols.has('event_id') || !l.cols.has('target_id')) return [];
  const events = new Set(moved.get('events') || []);
  const out = [];
  for (const [type, table] of [['file', 'file_items'], ['task', 'journal_notes']]) {
    const t = tables.get(table);
    if (!t || !t.cols.has('account_id')) continue;
    const targets = new Set(moved.get(table) || []);
    if (!events.size && !targets.size) continue;
    const rows = db.prepare(`SELECT e.${e.keyCol} AS ek, x.${t.keyCol} AS xk FROM event_links l
                               JOIN events e ON e.id = l.event_id
                               JOIN "${table}" x ON x.id = l.target_id
                              WHERE l.target_type = ? AND e.account_id = ? AND x.account_id = ?`).all(type, toId, toId);
    for (const r of rows) if (events.has(r.ek) !== targets.has(r.xk)) out.push(`${type}:${r.ek}:${r.xk}`);
  }
  return out.sort();
}

// journal_task_meta links (task note -> event) where exactly one side was
// moved by the tool and both sit on the target now, as sorted
// "event_id:<note key>:<event key>" identities.
function _taskCrossLinks(db, tables, toId, moved) {
  const tm = tables.get('journal_task_meta');
  const n = tables.get('journal_notes');
  const e = tables.get('events');
  if (!tm || !n || !e || !tm.cols.has('event_id') || !tm.cols.has('note_id') || !n.cols.has('account_id') || !e.cols.has('account_id')) return [];
  const notes = new Set(moved.get('journal_notes') || []);
  const events = new Set(moved.get('events') || []);
  if (!notes.size && !events.size) return [];
  const out = [];
  const rows = db.prepare(`SELECT n.${n.keyCol} AS nk, e.${e.keyCol} AS ek FROM journal_task_meta m
                             JOIN journal_notes n ON n.id = m.note_id
                             JOIN events e ON e.id = m.event_id
                            WHERE n.account_id = ? AND e.account_id = ?`).all(toId, toId);
  for (const r of rows) if (notes.has(r.nk) !== events.has(r.ek)) out.push(`event_id:${r.nk}:${r.ek}`);
  return out.sort();
}

// Tables whose scope gained or re-captured rows since the tool ran ([] = none).
function _newDataSince(db, change, j) {
  const m = j.meta || {};
  const now = _scopeCounts(db, m.toId, m.platformMoves, j.changes, m.kind);
  const row = db.prepare("SELECT new_value FROM data_change_log WHERE change = ? AND table_name = 'tool' AND row_id = '@scope'").get(change);
  let base = null;
  try { base = row ? JSON.parse(row.new_value) : null; } catch (_) { base = null; }
  if (!base) {
    // Older journal without a recorded scope: the journalled moves are the baseline.
    base = {};
    for (const ch of j.changes) {
      if (ch.perRow || _colsOf(ch)[0] !== 'account_id') continue;
      base[ch.table] = (base[ch.table] || 0) + ch.rows.length;
    }
  }
  const norm = (v) => (v && typeof v === 'object' ? v : { n: Number(v) || 0, mx: null });
  return [...new Set(Object.keys(now).filter((t) => {
    const a = norm(base[t]);
    const b = now[t];
    // A row (or link) in the scope now that was not there when the tool ran
    // is new, whatever happened to the count elsewhere.
    // With identities on both sides they decide alone (the count also holds
    // rows that leave with the source on Undo, so it would refuse exact ones).
    if (Array.isArray(a.ids) && Array.isArray(b.ids)) {
      const had = new Set(a.ids);
      if (b.ids.some((id) => !had.has(id))) return true;
      return b.mx != null && a.mx != null && String(b.mx) > String(a.mx);
    }
    return b.n > a.n || (b.mx != null && a.mx != null && String(b.mx) > String(a.mx));
  }).map((t) => t.split(':')[0]))];
}

// "the backup from 30 Sep 2026 at 20:03", or null when it is gone.
function _backupLabel(db, change, meta) {
  const row = db.prepare("SELECT new_value FROM data_change_log WHERE change = ? AND table_name = 'tool' AND row_id = '@backup'").get(change);
  const p = (row && row.new_value) || (meta && meta.backupPath) || null;
  if (!p || !fs.existsSync(p)) return null;
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\d{2}-/.exec(path.basename(p));
  if (!m) return `the backup ${path.basename(p)}`;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `the backup from ${Number(m[3])} ${MON[Number(m[2]) - 1]} ${m[1]} at ${m[4]}:${m[5]}`;
}

function _changedSinceMessage(db, change, j, why) {
  const what = j.meta && j.meta.kind === 'move' ? 'move' : 'merge';
  const label = _backupLabel(db, change, j.meta);
  const lead = why === 'new-data' ? `New data arrived since the ${what}.` : `Some of these rows changed after the ${what}, so Undo would not be exact.`;
  return label
    ? `${lead} Restore ${label} instead, or keep the ${what}.`
    : `${lead} The backup taken before the ${what} is no longer on this Mac, so there is nothing to restore — keep the ${what}.`;
}

// accounts.json transform for the executed plan. Returns the new data.
function _rewriteAccounts(data, plan) {
  const accounts = Array.isArray(data.accounts) ? data.accounts : [];
  const A = accounts.find((a) => a && a.id === plan.fromId);
  const B = accounts.find((a) => a && a.id === plan.toId);
  if (!A || !B) return null;
  B.platforms = B.platforms && typeof B.platforms === 'object' ? B.platforms : {};
  const ap = A.platforms && typeof A.platforms === 'object' ? A.platforms : {};
  if (plan.kind === 'merge') {
    // A slot whose account the target already holds under another key stays out.
    const shared = new Set((plan.platformMoves || []).filter((p) => p.shared).map((p) => p.from));
    for (const [k, v] of Object.entries(ap)) if (!shared.has(k) && !Object.hasOwn(B.platforms, k)) B.platforms[k] = v;
    data.accounts = accounts.filter((a) => a.id !== plan.fromId);
  } else {
    if (Object.hasOwn(ap, plan.platformKey)) {
      // Never overwrite a slot the target already holds with something else.
      if (Object.hasOwn(B.platforms, plan.newPlatformKey)
        && JSON.stringify(B.platforms[plan.newPlatformKey]) !== JSON.stringify(ap[plan.platformKey])) return null;
      B.platforms[plan.newPlatformKey] = ap[plan.platformKey];
    }
    delete ap[plan.platformKey];
  }
  return data;
}

async function _execute(kind, input) {
  const db = getDbSafe();
  const g = _guard(db); if (g) return g;
  const i = input || {};
  const planArgs = { kind, fromId: i.fromId, toId: i.toId, platformKey: i.platformKey || null, keepTarget: kind === 'merge' && i.keepTarget === true };
  const first = _buildPlan(db, planArgs);
  if (!first.ok) return first;
  // PLAN-TEAM-SYNC §5.3b: the live re-run of a change the team already has
  // applies it to the data as it is now (the owner confirmed the change; rows
  // written since go with it), so the preview's counts are not re-checked.
  if (i.planKey && !require('../../team/tool-sandbox').replaying() && i.planKey !== first.plan.planKey) {
    return _refuse('stale-preview', 'The data changed since the preview — review the new numbers and confirm again');
  }
  const store = _accountsStore();
  const pre = store.loadAccounts();
  if (!(pre.accounts || []).some((a) => a && a.id === i.fromId) || !(pre.accounts || []).some((a) => a && a.id === i.toId)) {
    return _refuse('not-found', 'Both artists must be on this Mac’s roster');
  }

  const bk = await _backup();
  if (!bk) return _refuse('backup-failed', 'Could not back up the database — nothing changed');

  // PLAN-TEAM-SYNC §5.3b: bundle-run pins the token, so the run on its working
  // copy and the run on the live database name the same change.
  const token = require('../../team/tool-sandbox').pinnedToken() || crypto.randomBytes(9).toString('hex');
  const change = (kind === 'merge' ? MERGE_PREFIX : MOVE_PREFIX) + token;
  return store.withAccountsWrite(async ({ read, write }) => {
    // An earlier change the recovery could not finish: never overwrite its marker.
    if (_readIntent()) return _refuse('pending', _pendingMessage(db));
    // Re-plan under the accounts lock (same code path, same counts).
    const again = _buildPlan(db, planArgs);
    if (!again.ok) return again;
    if (again.plan.planKey !== first.plan.planKey) return _refuse('stale-preview', 'The data changed while preparing — nothing changed');
    const plan = again.plan;
    const before = read();
    const beforeA = (before.accounts || []).find((a) => a.id === plan.fromId);
    const beforeB = (before.accounts || []).find((a) => a.id === plan.toId);
    const accountsBefore = {
      fromIndex: before.accounts.findIndex((a) => a.id === plan.fromId),
      from: beforeA, toPlatformKeys: Object.keys((beforeB && beforeB.platforms) || {}),
      fromPlatformKeys: Object.keys((beforeA && beforeA.platforms) || {}),
    };
    const at = nowIso();
    // Crash safety: the intent marker is on disk BEFORE the DB commits, so a
    // crash between the commit and the accounts.json write is finished (or
    // cleared) by recoverArtistToolIntentAtBoot() on the next start.
    _writeIntent({ change, at });
    try {
      withTransaction((tx) => {
        _applyPlan(tx, plan, change, at, { backupPath: bk.path });
        _log(tx, change, 'tool', '@backup', 'backup', null, bk.path, at);
        _log(tx, change, 'accounts.json', '@entry', '*', JSON.stringify(accountsBefore), null, at);
        _log(tx, change, 'tool', '@scope', 'counts', null, JSON.stringify(_scopeCounts(tx, plan.toId, plan.platformMoves, plan.changes, plan.kind)), at);
      });
    } catch (err) {
      _clearIntent(); // rolled back: nothing to finish
      if (/constraint/i.test(String(err && err.message))) {
        log.warn(`[artist-tools] ${kind} refused by a database constraint:`, err.message);
        return _refuse('collision', `Can't ${kind}: some of ${plan.fromName}'s saved rows clash with ${plan.toName}'s. Nothing was changed.`);
      }
      throw err;
    }
    const next = _rewriteAccounts(JSON.parse(JSON.stringify(before)), plan);
    let wrote;
    try {
      wrote = !!next && write(next);
    } catch (err) {
      // Unknown whether accounts.json landed: the marker stays and the boot
      // recovery (or the retry below) finishes it from the journal.
      log.error('[artist-tools] accounts.json write threw after the DB commit:', err && err.message);
      return { pending: true, token, plan, bk };
    }
    if (!wrote) {
      // accounts.json refused the write: put SQLite back exactly.
      _undoSql(db, change, plan, nowIso());
      _clearIntent();
      return _refuse('accounts-write-failed', 'Could not update the artist list — nothing changed');
    }
    const done = { ok: true, undoToken: token, kind, ...(_previewOut(plan)), backupPath: bk.path };
    if (kind === 'merge') {
      try {
        await store.markMergedInto(plan.fromId, plan.toId);
      } catch (err) {
        // The merge happened (SQLite + roster). The marker stays, so the next
        // accounts write (or the next start) tombstones the old id.
        log.warn('[artist-tools] tombstone write failed after the merge; recovery will finish it:', err && err.message);
        return { ...done, tombstonePending: true };
      }
    }
    _clearIntent();
    return done;
  }).then(async (res) => {
    if (!res || !res.pending) return res;
    // One immediate retry, outside the accounts lock.
    let rec = null;
    try { rec = await recoverArtistToolIntent(); } catch (_) { rec = null; }
    if (rec && rec.ok && (rec.outcome === 'rolled-forward' || rec.outcome === 'already-applied')) {
      return { ok: true, undoToken: res.token, kind, ...(_previewOut(res.plan)), backupPath: res.bk.path, recovered: true };
    }
    return _refuse('accounts-write-pending', 'The artist list could not be saved. Fanmetrics will finish this change the next time it starts.');
  });
}

/** mergeArtists({ fromId, toId, planKey? }) — merge A (fromId) INTO B (toId). */
function mergeArtists(input) { return _execute('merge', input); }

/** moveAccount({ fromId, toId, platformKey, planKey? }). */
function moveAccount(input) { return _execute('move', input); }

function _readJournal(db, change) {
  const rows = db.prepare('SELECT table_name, row_id, column_name, old_value, new_value FROM data_change_log WHERE change = ? ORDER BY id').all(change);
  const meta = rows.find((r) => r.table_name === 'tool' && r.row_id === '@meta');
  if (!meta) return null;
  const parsed = { meta: JSON.parse(meta.new_value), changes: [], drops: [], accounts: null };
  for (const r of rows) {
    if (r.table_name === 'tool') continue;
    if (r.table_name === 'accounts.json') { parsed.accounts = JSON.parse(r.old_value); continue; }
    if (r.row_id.startsWith('@c')) {
      const nv = JSON.parse(r.new_value);
      parsed.changes.push({ table: r.table_name, column: r.column_name, keyCol: nv.keyCol, value: nv.value, perRow: nv.perRow, rows: JSON.parse(r.old_value) });
    } else if (r.column_name === '*') {
      parsed.drops.push({ table: r.table_name, key: r.row_id, row: JSON.parse(r.old_value) });
    }
  }
  return parsed;
}

// Reverse the SQLite side of a journalled change (inside one transaction).
function _undoSql(db, change, _plan, at) {
  const j = _readJournal(db, change);
  if (!j) return false;
  withTransaction((tx) => {
    // Reverse journal order: a dropped parent (post, release) is back before
    // the rows that hang off it.
    for (const d of j.drops.slice().reverse()) {
      const cols = Object.keys(d.row);
      tx.prepare(`INSERT INTO "${d.table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${_ph(cols.length)})`).run(...cols.map((c) => d.row[c]));
    }
    for (const ch of j.changes.slice().reverse()) {
      const st = tx.prepare(`UPDATE "${ch.table}" SET ${_setSql(ch)} WHERE ${ch.keyCol} = ?`);
      for (const r of ch.rows) st.run(..._oldsOf(ch, r), r[0]);
    }
    _log(tx, change + UNDO_SUFFIX, 'tool', '@meta', 'undo', null, at, at);
  });
  return true;
}

// The rows must still carry what the tool wrote; otherwise Undo refuses.
function _verifyUndoable(db, j) {
  for (const ch of j.changes) {
    for (const part of _chunks(ch.rows)) {
      const keys = part.map((r) => r[0]);
      const cols = _colsOf(ch);
      const sel = cols.map((c, i) => `"${c}" AS v${i}`).join(', ');
      const got = new Map(db.prepare(`SELECT ${ch.keyCol} AS k, ${sel} FROM "${ch.table}" WHERE ${ch.keyCol} IN (${_ph(keys.length)})`).all(...keys)
        .map((r) => [r.k, cols.map((_, i) => r[`v${i}`])]));
      for (const r of part) {
        const want = ch.perRow ? [r[2]] : _valsOf(ch);
        const have = got.get(r[0]);
        if (!have || have.some((v, i) => v !== want[i])) return false;
      }
    }
  }
  return true;
}

// Put back what _undoSql reverted (same journal), in one transaction, and drop
// the undo's log rows: used when the roster refuses the undo's write.
function _redoSql(db, change) {
  const j = _readJournal(db, change);
  if (!j) return false;
  withTransaction((tx) => {
    for (const ch of j.changes) {
      if (ch.perRow) {
        const st = tx.prepare(`UPDATE "${ch.table}" SET "${ch.column}" = ? WHERE ${ch.keyCol} = ?`);
        for (const r of ch.rows) st.run(r[2], r[0]);
      } else {
        for (const part of _chunks(ch.rows.map((r) => r[0]))) {
          tx.prepare(`UPDATE "${ch.table}" SET ${_setSql(ch)} WHERE ${ch.keyCol} IN (${_ph(part.length)})`).run(..._valsOf(ch), ...part);
        }
      }
    }
    for (const d of j.drops) {
      // The re-inserted row: matched on every journalled column (a rowid-keyed
      // row came back under a new rowid).
      const cols = Object.keys(d.row);
      tx.prepare(`DELETE FROM "${d.table}" WHERE rowid IN (SELECT rowid FROM "${d.table}" WHERE ${cols.map((c) => `"${c}" IS ?`).join(' AND ')} LIMIT 1)`)
        .run(...cols.map((c) => d.row[c]));
    }
    tx.prepare('DELETE FROM data_change_log WHERE change = ?').run(change + UNDO_SUFFIX);
  });
  return true;
}

// Platform keys a merge ADDED to the target's roster entry (only those leave on Undo).
function _mergeAddedKeys(m, acc) {
  const had = new Set((acc && acc.toPlatformKeys) || []);
  return (m.platformMoves || []).filter((p) => !p.shared && !had.has(p.to)).map((p) => p.to);
}

// accounts.json transform for an Undo. Returns the new data, or null when an
// artist it needs is not on the roster.
function _undoAccounts(data, j) {
  const m = j.meta;
  const acc = j.accounts || {};
  const accounts = Array.isArray(data.accounts) ? data.accounts : null;
  if (!accounts) return null;
  const B = accounts.find((a) => a && a.id === m.toId);
  if (!B) return null;
  if (m.kind === 'merge') {
    if (B.platforms) for (const k of _mergeAddedKeys(m, acc)) delete B.platforms[k];
    if (acc.from && !accounts.some((a) => a && a.id === m.fromId)) {
      const idx = Math.max(0, Math.min(Number(acc.fromIndex) || 0, accounts.length));
      accounts.splice(idx, 0, acc.from);
    }
    return data;
  }
  const A = accounts.find((a) => a && a.id === m.fromId);
  if (!A) return null;
  if (B.platforms) delete B.platforms[m.newPlatformKey];
  if (acc.from && acc.from.platforms) {
    const cur = A.platforms || {};
    const rebuilt = {};
    for (const k of acc.fromPlatformKeys || []) {
      if (k === m.platformKey) rebuilt[k] = acc.from.platforms[k];
      else if (Object.hasOwn(cur, k)) rebuilt[k] = cur[k];
    }
    for (const [k, v] of Object.entries(cur)) if (!Object.hasOwn(rebuilt, k)) rebuilt[k] = v;
    A.platforms = rebuilt;
  }
  return data;
}

// Does accounts.json already show the Undo?
function _undoReflected(data, j) {
  const m = j.meta;
  const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
  const A = accounts.find((a) => a && a.id === m.fromId);
  const B = accounts.find((a) => a && a.id === m.toId);
  if (m.kind === 'merge') {
    return !!A && !(B && B.platforms && _mergeAddedKeys(m, j.accounts).some((k) => Object.hasOwn(B.platforms, k)));
  }
  return !!(A && A.platforms && Object.hasOwn(A.platforms, m.platformKey))
    && !(B && B.platforms && Object.hasOwn(B.platforms, m.newPlatformKey));
}

function _isUndone(db, change) {
  return !!db.prepare('SELECT 1 FROM data_change_log WHERE change = ? LIMIT 1').get(change + UNDO_SUFFIX);
}

function _toolLabel(m) {
  return m.kind === 'merge'
    ? `Merging ${m.fromName || 'an artist'} into ${m.toName || 'another artist'}`
    : `Moving ${m.platformKey || 'an account'} from ${m.fromName || 'an artist'} to ${m.toName || 'another artist'}`;
}

// Every merge / move in the journal, oldest first: [{ id, change, at, m }].
function _toolMetas(db) {
  const out = [];
  for (const r of db.prepare(`SELECT id, change, new_value, changed_at FROM data_change_log
    WHERE table_name = 'tool' AND row_id = '@meta' AND column_name = 'plan'
      AND (change LIKE 'tool_merge:%' OR change LIKE 'tool_move:%') ORDER BY id`).all()) {
    let m = null;
    try { m = JSON.parse(r.new_value); } catch (_) { m = null; }
    if (m) out.push({ id: r.id, change: r.change, at: r.changed_at, m });
  }
  return out;
}
// The changes that were undone (their <change>_undo row is in the journal).
function _undoneSet(db) {
  return new Set(db.prepare(`SELECT DISTINCT change FROM data_change_log
    WHERE table_name = 'tool' AND row_id = '@meta' AND column_name = 'undo'`).all()
    .map((r) => r.change).filter((c) => c.endsWith(UNDO_SUFFIX)).map((c) => c.slice(0, -UNDO_SUFFIX.length)));
}
// Does a later change sit on top of this one? Any change involving a merged
// artist does; two moves only when they share a slot (artist + platform key),
// since a move touches nothing but that slot's rows and roster entry.
function _overlaps(a, b) {
  const ids = new Set([a.fromId, a.toId]);
  if (!(ids.has(b.fromId) || ids.has(b.toId))) return false;
  if (a.kind !== 'move' || b.kind !== 'move') return true;
  const slots = (m) => [`${m.fromId}\u0000${m.platformKey}`, `${m.toId}\u0000${m.newPlatformKey}`];
  const mine = new Set(slots(a));
  return slots(b).some((x) => mine.has(x));
}

// The newest LATER merge / move that overlaps this one and is not undone.
// Undo goes newest-first: an older change cannot be reversed exactly while a
// newer one still sits on top of it. `ctx` ({ metas, undone }) lets History
// compute it for every row from one read of the journal.
function _newerChange(db, change, m, ctx) {
  const c = ctx || { metas: _toolMetas(db), undone: _undoneSet(db) };
  const me = c.metas.find((x) => x.change === change);
  if (!me) return null;
  for (let i = c.metas.length - 1; i >= 0; i--) {
    const x = c.metas[i];
    if (x.id <= me.id) break;
    if (!c.undone.has(x.change) && _overlaps(m, x.m)) return x.m;
  }
  return null;
}

// An artist this Undo needs is gone (removed from the roster or archived).
function _artistGone(db, data, id) {
  // data null = the roster could not be read (History): SQLite alone decides.
  const onRoster = !data || (Array.isArray(data.accounts) && data.accounts.some((a) => a && a.id === id));
  const row = db.prepare('SELECT archived_at FROM accounts WHERE id = ?').get(id);
  return !onRoster || !row || !!row.archived_at;
}

// Rows filed under the source artist since the tool ran, in the scope Undo
// moves back into (a late import still naming a merged-away id, a new capture
// of the source's platform): Undo would collide with them.
function _strayRows(db, m) {
  const { tables } = _schema(db);
  const out = [];
  for (const [name, t] of tables) {
    if (_isSkipped(name) || !t.cols.has('account_id')) continue;
    let r;
    if (m.kind === 'merge') r = db.prepare(`SELECT 1 FROM "${name}" WHERE account_id = ? LIMIT 1`).get(m.fromId);
    else if (t.cols.has('platform_key') && !MOVE_ARTIST_LEVEL.has(name)) {
      r = db.prepare(`SELECT 1 FROM "${name}" WHERE account_id = ? AND platform_key = ? LIMIT 1`).get(m.fromId, m.platformKey);
    }
    if (r) out.push(name);
  }
  return out;
}

// Why this change cannot be undone now (a refusal), or null. `data` = accounts.json.
function _undoBlock(db, change, j, data, ctx) {
  const m = j.meta;
  const what = m.kind === 'move' ? 'move' : 'merge';
  const newer = _newerChange(db, change, m, ctx);
  if (newer) {
    return _refuse('newer-change', `${_toolLabel(newer)} came after this ${what}. Undo that first, then this one.`,
      { blockedReason: 'newer' });
  }
  const label = _backupLabel(db, change, m);
  const restore = label ? `Restore ${label} to bring it back.` : 'The backup taken before it is no longer on this Mac.';
  if (_artistGone(db, data, m.toId)) {
    return _refuse('target-removed', `${m.toName || 'The artist'} was removed after this ${what}, so it can't be undone here. ${restore}`,
      { blockedReason: 'removed' });
  }
  if (m.kind === 'move' && _artistGone(db, data, m.fromId)) {
    return _refuse('source-removed', `${m.fromName || 'The artist'} was removed after this move, so it can't be undone here. ${restore}`,
      { blockedReason: 'removed' });
  }
  return null;
}

// Every check Undo makes before it touches anything (run again under the lock).
function _undoPrecheck(db, change, j, data) {
  const block = _undoBlock(db, change, j, data);
  if (block) return block;
  if (!_verifyUndoable(db, j)) return _refuse('changed-since', _changedSinceMessage(db, change, j, 'rows-changed'));
  const grew = [...new Set([..._newDataSince(db, change, j), ..._strayRows(db, j.meta)])];
  if (grew.length) return _refuse('changed-since', _changedSinceMessage(db, change, j, 'new-data'), { newDataIn: grew });
  return null;
}

function _changeForToken(db, token) {
  if (!/^[a-f0-9]{8,64}$/.test(token)) return null;
  return [MERGE_PREFIX + token, MOVE_PREFIX + token]
    .find((c) => db.prepare("SELECT 1 FROM data_change_log WHERE change = ? AND table_name = 'tool' LIMIT 1").get(c)) || null;
}

/**
 * undoTargets(undoToken) → { fromId, toId, kind } | null — READ-ONLY. The two
 * artists an Undo touches, so the IPC handler can quiesce both before it runs.
 */
function undoTargets(undoToken) {
  const db = getDbSafe();
  if (_guard(db)) return null;
  const change = _changeForToken(db, String(undoToken || ''));
  if (!change) return null;
  const row = db.prepare("SELECT new_value FROM data_change_log WHERE change = ? AND table_name = 'tool' AND row_id = '@meta'").get(change);
  let m = null;
  try { m = row ? JSON.parse(row.new_value) : null; } catch (_) { m = null; }
  return m ? { fromId: m.fromId, toId: m.toId, kind: m.kind } : null;
}

/**
 * undoArtistTool({ undoToken }) → { ok:true, kind } | { ok:false, code, error }.
 * Reverts a merge or a move: re-inserts journalled duplicates, reverts every
 * moved column, restores the accounts.json entries and lifts the merge mark.
 * Newest first: refuses while a later merge/move of either artist stands, when
 * an artist it needs was removed, or when anything changed since. Crash-safe
 * like the tool itself: its own intent marker (<change>_undo) is on disk
 * before the SQLite revert commits, and recovery finishes the roster.
 */
async function undoArtistTool({ undoToken } = {}) {
  const db = getDbSafe();
  const g = _guard(db); if (g) return g;
  const token = String(undoToken || '');
  if (!/^[a-f0-9]{8,64}$/.test(token)) return _refuse('invalid', 'Invalid undo token');
  const change = _changeForToken(db, token);
  if (!change) return _refuse('not-found', 'Nothing to undo');
  const j = _readJournal(db, change);
  if (!j) return _refuse('corrupt', 'The saved change could not be read');
  const m = j.meta;
  const store = _accountsStore();

  if (_isUndone(db, change)) {
    // Finish an undo an older build left half-done (SQLite reverted, roster not).
    // Only a REALLY half-done undo: for a merge the merge's own tombstone
    // (fromId → toId) is still there (a finished undo lifted it, and a later
    // removal never writes it; the source's SQLite row is archived either way,
    // so it cannot tell) and the target is here; for a move both artists are. Anything else (the owner removed the artist
    // after undoing, a repeated click on an old toast) changes nothing.
    return store.withAccountsWrite(async ({ read, write }) => {
      const data = read();
      if (_readIntent() || _newerChange(db, change, m)) return { ok: true, alreadyUndone: true };
      const tomb = store.loadTombstones();
      const stillMerged = m.kind === 'merge' && !!(tomb && tomb.mergedInto) && tomb.mergedInto[m.fromId] === m.toId;
      const live = m.kind === 'merge'
        ? stillMerged && !_artistGone(db, data, m.toId)
        : !_artistGone(db, data, m.fromId) && !_artistGone(db, data, m.toId);
      if (!live) return { ok: true, alreadyUndone: true };
      if (!_undoReflected(data, j)) {
        const next = _undoAccounts(JSON.parse(JSON.stringify(data)), j);
        if (!next || !write(next)) return { ok: true, alreadyUndone: true };
      }
      if (stillMerged) await store.clearMergedInto(m.fromId);
      return { ok: true, alreadyUndone: true, finished: true };
    });
  }

  const pre = _undoPrecheck(db, change, j, store.loadAccounts());
  if (pre) return pre;

  const bk = await _backup();
  if (!bk) return _refuse('backup-failed', 'Could not back up the database — nothing changed');

  return store.withAccountsWrite(async ({ read, write }) => {
    if (_readIntent()) return _refuse('pending', _pendingMessage(db));
    if (_isUndone(db, change)) return { ok: true, alreadyUndone: true };
    const data = read();
    // Again under the lock: a capture or another change may have landed during the backup.
    const again = _undoPrecheck(db, change, j, data);
    if (again) return again;
    const next = _undoAccounts(JSON.parse(JSON.stringify(data)), j);
    if (!next) return _refuse('not-found', 'Both artists must be on this Mac’s roster');
    const at = nowIso();
    _writeIntent({ change: change + UNDO_SUFFIX, at });
    try {
      _undoSql(db, change, null, at);
    } catch (err) {
      _clearIntent(); // rolled back: nothing to finish
      log.warn('[artist-tools] undo refused by the database:', err && err.message);
      return _refuse('changed-since', _changedSinceMessage(db, change, j, 'rows-changed'));
    }
    let wrote;
    try {
      wrote = write(next);
    } catch (err) {
      log.error('[artist-tools] accounts.json write threw after the undo committed:', err && err.message);
      return { pending: true };
    }
    if (!wrote) {
      _redoSql(db, change);
      _clearIntent();
      return _refuse('accounts-write-failed', 'Could not update the artist list — nothing changed');
    }
    const done = { ok: true, kind: m.kind, fromId: m.fromId, toId: m.toId, backupPath: bk.path };
    if (m.kind === 'merge') {
      try {
        await store.clearMergedInto(m.fromId);
      } catch (err) {
        log.warn('[artist-tools] could not lift the merge tombstone; recovery will finish it:', err && err.message);
        return { ...done, tombstonePending: true };
      }
    }
    _clearIntent();
    return done;
  }).then(async (res) => {
    if (!res || !res.pending) return res;
    let rec = null;
    try { rec = await recoverArtistToolIntent(); } catch (_) { rec = null; }
    if (rec && rec.ok && (rec.outcome === 'rolled-forward' || rec.outcome === 'already-applied')) {
      return { ok: true, kind: m.kind, fromId: m.fromId, toId: m.toId, backupPath: bk.path, recovered: true };
    }
    return _refuse('accounts-write-pending', 'The artist list could not be saved. Fanmetrics will finish this undo the next time it starts.');
  });
}

// ── recovery ─────────────────────────────────────────────────────────────────

// Does accounts.json already show the change?
function _accountsReflect(data, m) {
  const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
  const A = accounts.find((a) => a && a.id === m.fromId);
  const B = accounts.find((a) => a && a.id === m.toId);
  if (m.kind === 'merge') return !A;
  return !!(B && B.platforms && Object.hasOwn(B.platforms, m.newPlatformKey)
    && !(A && A.platforms && Object.hasOwn(A.platforms, m.platformKey)));
}

// The change an UNREADABLE marker named: the newest merge / move / undo
// journalled at or after the marker was written. null when there is none.
function _changeForUnreadableMarker(db, marker) {
  const since = marker.mtimeMs ? new Date(marker.mtimeMs - 5000).toISOString() : null;
  if (!since) return null;
  const r = db.prepare(`SELECT change FROM data_change_log
    WHERE table_name = 'tool' AND row_id = '@meta' AND changed_at >= ?
      AND (change LIKE 'tool_merge:%' OR change LIKE 'tool_move:%') ORDER BY id DESC LIMIT 1`).get(since);
  return r ? r.change : null;
}

// Leave the marker for the next start: the roster cannot be trusted right now.
const PENDING_WORDS = {
  blocked: 'the artist list file was found damaged and is waiting for you to confirm what to do with it',
  empty: 'the artist list is empty',
  missing: 'neither artist is on the artist list any more',
  mismatch: 'the artist list no longer matches that change',
};
function _recoverPending(change, why, key) {
  log.warn(`[artist-tools] intent marker for ${change || '(unreadable)'} left pending: ${why}`);
  const message = PENDING_WORDS[key] || null;
  _lastPending = { change, why, message };
  return { ok: false, code: 'pending', change, why, message };
}

function _recoverCore(db, marker, { read, write, markMerged, clearMerged }) {
  let change = String(marker.change || '');
  if (!change && marker.unreadable) change = _changeForUnreadableMarker(db, marker) || '';
  const isUndo = change.endsWith(UNDO_SUFFIX);
  const base = isUndo ? change.slice(0, -UNDO_SUFFIX.length) : change;
  const at = nowIso();
  const has = (c) => !!db.prepare('SELECT 1 FROM data_change_log WHERE change = ? LIMIT 1').get(c);
  const committed = /^tool_(merge|move):[a-f0-9]{8,64}$/.test(base)
    && !!db.prepare("SELECT 1 FROM data_change_log WHERE change = ? AND table_name = 'tool' AND row_id = '@meta'").get(base);
  let outcome;
  let meta = null;
  if (!committed) outcome = 'cleared-not-committed';
  else if (isUndo && !has(change)) outcome = 'cleared-not-committed'; // the undo rolled back
  else if (!isUndo && has(change + UNDO_SUFFIX)) outcome = 'cleared-undone';
  else {
    const j = _readJournal(db, base);
    meta = j && j.meta;
    if (!meta) outcome = 'cleared-unreadable';
    else {
      // Never act on a roster that cannot be trusted (blocked, emptied, or
      // missing both artists): keep the marker for the next start.
      const { accountsPath } = require('../../store/shared/paths');
      const { isBlocked } = require('../../store/shared/migration');
      if (isBlocked(accountsPath)) return _recoverPending(change, 'accounts.json is blocked', 'blocked');
      const data = read();
      const list = Array.isArray(data && data.accounts) ? data.accounts : [];
      if (!list.length) return _recoverPending(change, 'the roster is empty', 'empty');
      if (!list.some((a) => a && (a.id === meta.fromId || a.id === meta.toId))) return _recoverPending(change, 'neither artist is on the roster', 'missing');
      if (isUndo ? _undoReflected(data, j) : _accountsReflect(data, meta)) outcome = 'already-applied';
      else {
        const next = isUndo ? _undoAccounts(JSON.parse(JSON.stringify(data)), j) : _rewriteAccounts(JSON.parse(JSON.stringify(data)), meta);
        if (!next) return _recoverPending(change, 'the roster does not match the change', 'mismatch');
        if (!write(next)) return { ok: false, code: 'accounts-write-failed', change };
        outcome = 'rolled-forward';
      }
    }
    if (meta && meta.kind === 'merge' && (outcome === 'rolled-forward' || outcome === 'already-applied')) {
      if (isUndo) { if (clearMerged) clearMerged(meta.fromId); } else markMerged(meta.fromId, meta.toId);
    }
  }
  try {
    db.prepare(`INSERT OR IGNORE INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at)
                VALUES (?, 'accounts.json', '@recover', 'outcome', ?, ?, ?)`).run(`tool_recover:${crypto.randomBytes(6).toString('hex')}`, change || null, outcome, at);
  } catch (err) {
    log.warn('[artist-tools] could not log the recovery:', err && err.message);
  }
  _clearIntent();
  _lastPending = null;
  log.warn(`[artist-tools] intent marker for ${change || '(unreadable)'}: ${outcome}`);
  return { ok: true, outcome, change, accountIds: meta ? [meta.fromId, meta.toId] : [] };
}

/**
 * recoverArtistToolIntentAtBoot() — SYNCHRONOUS; main.js calls it right after
 * the DB opens, before any capture or the scheduler. When a merge/move left
 * its intent marker behind (a crash between the DB commit and the
 * accounts.json write) it rolls accounts.json forward when the DB committed,
 * or just clears the marker when it did not. Logged in data_change_log.
 */
function recoverArtistToolIntentAtBoot() {
  const marker = _readIntent();
  if (!marker) return { ok: true, outcome: 'none' };
  const db = getDbSafe();
  const g = _guard(db); if (g) return g;
  const store = _accountsStore();
  return _recoverCore(db, marker, {
    read: () => store.loadAccounts(),
    write: (data) => store._writeAccountsAtBootSync(data),
    markMerged: (fromId, toId) => store._markMergedIntoSync(fromId, toId),
    clearMerged: (fromId) => store._clearMergedIntoSync(fromId),
  });
}

/**
 * _recoverIntentWith({ read, write, markMerged }) — the accounts-store hook:
 * called by EVERY accounts.json write path while it holds LOCK_ACCOUNTS and
 * before it reads the file. null when no intent is pending.
 */
function _recoverIntentWith(io) {
  const marker = _readIntent();
  if (!marker) return null;
  const db = getDbSafe();
  const g = _guard(db); if (g) return null; // DB not open: leave it for boot
  return _recoverCore(db, marker, io);
}

/** Same recovery, in-process: any accounts write path runs it first. */
async function recoverArtistToolIntent() {
  if (!_readIntent()) return { ok: true, outcome: 'none' };
  const store = _accountsStore();
  store._takeLastIntentRecovery();
  await store.withAccountsWrite(async () => null);
  const r = store._takeLastIntentRecovery();
  if (r) return r;
  return _readIntent() ? { ok: false, code: 'pending' } : { ok: true, outcome: 'none' };
}

/**
 * listArtistToolHistory({ accountId }) — READ-ONLY: merges and moves that
 * touched this artist (as source or target), newest first, with undo state.
 */
function listArtistToolHistory({ accountId } = {}) {
  const db = getDbSafe();
  const g = _guard(db); if (g) return { ...g, rows: [] };
  const id = String(accountId || '');
  // One read of the journal for every row (no per-row scan of later changes).
  const ctx = { metas: _toolMetas(db), undone: _undoneSet(db) };
  const rows = [];
  let roster = null;
  try { roster = _accountsStore().loadAccounts(); } catch (_) { roster = null; }
  for (const { change, at, m } of ctx.metas.slice(-200).reverse()) {
    if (m.fromId !== id && m.toId !== id) continue;
    const r = { change, changed_at: at };
    const token = r.change.slice(r.change.indexOf(':') + 1);
    const undone = ctx.undone.has(r.change);
    // Not undoable now (a newer change on top, or an artist removed): the
    // History row says why instead of offering a button that would refuse.
    const block = undone ? null : _undoBlock(db, r.change, { meta: m }, roster, ctx);
    rows.push({
      undoToken: token, kind: m.kind, fromId: m.fromId, toId: m.toId, fromName: m.fromName, toName: m.toName,
      platformKey: m.platformKey || null, newPlatformKey: m.newPlatformKey || null,
      summary: m.summary || null, at: r.changed_at, undone,
      undoable: !undone && !block, blockedReason: block ? block.blockedReason : null, blockedMessage: block ? block.error : null,
    });
  }
  return { ok: true, rows };
}

module.exports = {
  BACKUP_TAG,
  previewMergeArtists,
  previewMoveAccount,
  mergeArtists,
  moveAccount,
  undoArtistTool,
  undoTargets,
  listArtistToolHistory,
  recoverArtistToolIntentAtBoot,
  recoverArtistToolIntent,
  _recoverIntentWith,
  INTENT_FILE,
  _buildPlan,
  LEAVE_BOTH_LABEL,
  keepTargetLabelFor,
};
