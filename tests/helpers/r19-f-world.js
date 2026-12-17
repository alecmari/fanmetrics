'use strict';

// The test world for 1.9 Plan F's read models: a fresh migrated database in a
// temp folder (built the way tests/fixtures/v17-ipc-calendar-harness.js builds
// freshDb) and small writers for the rows the models read. Never opens or
// looks for the owner's database.
//
//   const w = world({ now });
//   w.account('acc-mel', 'Elias Thorne');
//   w.post({ account_id: 'acc-mel', platform_key: 'instagram', external_post_id: 'p1' });
//   w.geo({ account_id: 'acc-mel', platform_key: 'spotify', scope: 'city', name: 'Denver', code: 'US', listeners: 900 });
//   w.comment({ account_id: 'acc-mel', post_id, text: 'come to Denver' });
//   w.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-11-20' });
//   w.outcome({ account_id: 'acc-mel', platform_key: 'instagram', external_post_id: 'p1', reported_count: 30, read_count: 12 });
//   w.close();
//
// post / geo / comment / outcome take table columns (snake_case) and fill sensible
// defaults; each makes its account first when it does not exist yet. show goes
// through createEvent so an event is stored the way the app stores it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../../electron/v2/db/migrate');
const { applyPragmas } = require('../../electron/v2/db/pragmas');
const { createEvent } = require('../../electron/v2/write-models/events');

const DEFAULT_NOW = '2026-11-15T15:00:00.000Z';

function world({ now = DEFAULT_NOW } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-f-world-'));
  const db = new DatabaseSync(path.join(dir, 'world.sqlite'));
  applyPragmas(db);
  runMigrations(db);
  const nowIso = new Date(now).toISOString();
  const today = nowIso.slice(0, 10);
  let n = 0;
  const colsOf = new Map();

  function _cols(table) {
    if (!colsOf.has(table)) colsOf.set(table, db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all());
    return colsOf.get(table);
  }

  // Fixed values for the NOT NULL columns a test leaves out.
  function _fill(table, row) {
    const out = { ...row };
    for (const c of _cols(table)) {
      if (Object.hasOwn(out, c.name) || !c.notnull || c.dflt_value != null || c.pk) continue;
      if (c.name === 'created_at' || c.name === 'updated_at' || c.name === 'indexed_at') out[c.name] = nowIso;
      else if (c.name === 'base_platform') out[c.name] = String(out.platform_key || 'instagram').split(/[_:]/)[0];
      else if (c.name === 'canonical_key') { n += 1; out[c.name] = `${out.platform_key || 'instagram'}\u0000${out.external_post_id || `k${n}`}`; }
    }
    return out;
  }

  function ins(table, row = {}) {
    const r = _fill(table, row);
    const keys = Object.keys(r);
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
    const res = db.prepare(sql).run(...keys.map((k) => (typeof r[k] === 'boolean' ? (r[k] ? 1 : 0) : r[k])));
    return Number(res.lastInsertRowid);
  }

  function account(id, name = id) {
    const had = db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(id);
    if (had) db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(name, id);
    else ins('accounts', { id, name });
    return id;
  }

  function _ensure(accountId) {
    if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(accountId)) account(accountId);
  }

  function post(row = {}) {
    n += 1;
    const r = { account_id: 'acc-mel', platform_key: 'instagram', external_post_id: `post-${n}`, published_at: nowIso, ...row };
    _ensure(r.account_id);
    return ins('posts', r);
  }

  function geo(row = {}) {
    const r = { account_id: 'acc-mel', platform_key: 'spotify', captured_at: today, scope: 'city', period: 'last_28_days', ...row };
    _ensure(r.account_id);
    return ins('audience_geo', r);
  }

  function comment(row = {}) {
    n += 1;
    const r = { account_id: 'acc-mel', platform_key: 'instagram', external_comment_id: `c-${n}`, captured_at: nowIso, ...row };
    _ensure(r.account_id);
    return ins('comments', r);
  }

  // One comment_capture_outcomes row (how many comments a post reported and
  // how many one read came back with).
  function outcome(row = {}) {
    n += 1;
    const r = { account_id: 'acc-mel', platform_key: 'instagram', external_post_id: `post-${n}`, captured_at: nowIso, source: 'comments_mirror', ...row };
    _ensure(r.account_id);
    return ins('comment_capture_outcomes', r);
  }

  // A show on one day (all-day unless localStart is given). Extra createEvent
  // fields pass through.
  function show({ accountId = 'acc-mel', title = 'Show', city = null, venue = null, day = today, ...rest } = {}) {
    _ensure(accountId);
    const input = rest.localStart != null || rest.startsAt != null
      ? { accountId, type: 'show', title, city, venue, ...rest }
      : { accountId, type: 'show', title, city, venue, allDay: true, startDay: day, ...rest };
    return createEvent(input, { db, now: nowIso }).event;
  }

  function close() {
    try { db.close(); } catch (_) { /* already closed */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }

  return { db, dir, now: nowIso, ins, account, post, geo, comment, outcome, show, close };
}

module.exports = { world, DEFAULT_NOW };
