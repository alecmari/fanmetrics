'use strict';

// PLAN-SYNC-1.7 U1: every table of a fresh DB is in exactly one edition class.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const reg = require('../electron/v2/sync/edition-tables');

const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)');
  for (const f of fs.readdirSync(SCHEMA_DIR).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec('BEGIN');
    try { db.exec(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8')); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw new Error(`${f}: ${e.message}`); }
  }
  return db;
}

const db = freshDb();
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
const colsOf = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));

test('every table is classified exactly once', () => {
  const lists = [reg.TRAVEL_ARTIST, reg.TRAVEL_ORG, reg.LOCAL_ONLY];
  for (const t of tables) {
    const hits = lists.filter((l) => l.includes(t)).length;
    assert.equal(hits, 1, `${t} is in ${hits} classes`);
    assert.ok(reg.classify(t), `${t} unclassified`);
  }
});

test('no class names an unknown table and lists have no duplicates', () => {
  const known = new Set(tables);
  const all = [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG, ...reg.LOCAL_ONLY];
  assert.equal(new Set(all).size, all.length, 'a table appears twice');
  for (const t of all) {
    if (Object.hasOwn(reg.PLANNED_TABLES, t) && !known.has(t)) continue; // classified ahead of its migration
    assert.ok(known.has(t), `${t} is not a table in a fresh DB`);
  }
  // A planned table is LOCAL_ONLY and never travels.
  for (const t of Object.keys(reg.PLANNED_TABLES)) assert.equal(reg.classify(t), 'LOCAL_ONLY', t);
});

test('journal, goals and tasks stay local in v1', () => {
  for (const t of ['journal_notes', 'goals']) assert.equal(reg.classify(t), 'LOCAL_ONLY');
});

test('natural keys name real columns', () => {
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG]) {
    const cols = colsOf(t);
    const key = reg.naturalKey(t);
    assert.ok(key && key.length, `${t} has no natural key`);
    for (const c of key) assert.ok(cols.has(c), `${t}.${c} missing`);
  }
});

test('every travelling partition rule runs on a fresh DB', () => {
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG]) {
    const rule = reg.partitionRule(t);
    assert.ok(rule && rule.sql, `${t} has no partition rule`);
    assert.doesNotThrow(() => db.prepare(rule.sql).all(), t);
  }
  assert.equal(reg.partitionRule('goals'), null);
  assert.equal(reg.partitionRule('nope'), null);
});

test('partition rules assign rows to an account', () => {
  db.exec("INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES ('o1','O','o','2026-01-01','2026-01-01')");
  db.exec("INSERT INTO accounts (id, organization_id, name, created_at, updated_at) VALUES ('a1','o1','A','2026-01-01','2026-01-01')");
  assert.deepEqual(db.prepare(reg.partitionRule('accounts').sql).all().map((r) => r.account_id), ['a1']);
  assert.deepEqual(db.prepare(reg.partitionRule('organizations').sql).all().map((r) => r.org_id), ['o1']);
});

// ---- PLAN-TEAM-SYNC U1: service split of the registry ------------------------

const { qualifyRule } = require('../electron/v2/sync/edition-build')._internal;

// The plan's §1.3 list, verbatim: SERVICE_TABLES must equal it exactly.
const PLAN_SERVICE_TABLES = {
  release_metric_points: 'platform_key', audience_geo: 'platform_key',
  audience_demographics: 'platform_key', audience_age_gender: 'platform_key',
  audience_sources: 'platform_key', release_geo: 'platform_key',
  account_window_stats: 'platform_key', catalog_album_stats: 'platform_key',
  platform_milestones: 'platform_key', platform_placements: 'platform_key',
  shazam_counts: 'platform_key', release_window_stats: 'platform_key',
  release_sources: 'platform_key', release_insights: 'platform_key',
  connection_freshness: 'platform_key', stream_imports: 'service',
  daily_snapshots: 'platform_key',
};

test('U1: SERVICE_TABLES is exactly the plan list, every one a travelling artist table with a real column', () => {
  assert.deepEqual({ ...reg.SERVICE_TABLES }, Object.fromEntries(Object.entries(PLAN_SERVICE_TABLES).sort()));
  for (const [t, col] of Object.entries(reg.SERVICE_TABLES)) {
    assert.equal(reg.classify(t), 'TRAVEL_ARTIST', t);
    assert.ok(colsOf(t).has(col), `${t}.${col} missing`);
    assert.equal(reg.isServiceTable(t), true, t);
  }
  for (const t of [...reg.TRAVEL_ORG, ...reg.LOCAL_ONLY, 'releases', 'release_tracks', 'posts']) {
    assert.equal(reg.isServiceTable(t), false, t);
  }
  // U4 default decision: amazon_album_pitches (no platform column) is wholly Amazon's.
  // Owner ruling 2026-10-19: every curator-pitch table is wholly the 'pitches'
  // service's (one per-artist partition under one lease); the owner's repair
  // ledger pitch_twin_merge_log stays base.
  assert.deepEqual({ ...reg.SERVICE_FIXED_TABLES }, {
    amazon_album_pitches: 'amazon',
    pitch_artist_stats: 'pitches', pitch_band_stats: 'pitches', pitch_song_stats: 'pitches',
    pitch_status_events: 'pitches', pitch_submissions: 'pitches', playlist_follower_snapshots: 'pitches',
  });
  assert.equal(reg.isServiceTable('amazon_album_pitches'), true);
  assert.equal(reg.isServiceTable('pitch_twin_merge_log'), false);
  assert.equal(reg.serviceOf('pitch_submissions', { platform_key: 'whatever-manual' }), 'pitches');
  assert.deepEqual(reg.parseServicePartition('artist:a1:pitches'), { accountId: 'a1', service: 'pitches' });
});

test('U1: services are the four streaming portals plus pitches (no platform key), no key in two services', () => {
  assert.deepEqual([...reg.SERVICES], ['spotify', 'apple', 'amazon', 'pandora', 'pitches']);
  assert.deepEqual([...reg.SERVICE_PLATFORM_KEYS.pitches], [], 'no platform column routes a row to pitches');
  const seen = new Map();
  for (const [svc, keys] of Object.entries(reg.SERVICE_PLATFORM_KEYS)) {
    if (svc === 'pitches') continue;
    assert.ok(keys.includes(svc === 'apple' ? 'apple' : svc), `${svc} carries its own key`);
    for (const k of keys) {
      assert.ok(!seen.has(k), `${k} is in ${seen.get(k)} and ${svc}`);
      seen.set(k, svc);
    }
  }
  assert.ok(reg.SERVICE_PLATFORM_KEYS.apple.includes('applemusic'), 'the metric remap key is apple-owned');
  // Pitch, social and video platforms never map to a service.
  for (const k of ['groover', 'submithub', 'dailyplaylists', 'instagram', 'tiktok', 'youtube', 'youtubemusic', 'soundcloud', 'facebook', 'spotify_2', 'Spotify', '']) {
    assert.equal(reg.serviceOf('audience_geo', { platform_key: k }), null, k);
  }
});

test('U1: rule.sql is unchanged (two columns); svcSql adds svc and qualifies', () => {
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG]) {
    const rule = reg.partitionRule(t);
    const cols = Object.keys(db.prepare(rule.sql).columns().reduce((a, c) => ({ ...a, [c.name]: 1 }), {}));
    assert.deepEqual(cols, ['row_id', reg.classify(t) === 'TRAVEL_ORG' ? 'org_id' : 'account_id'], `${t} sql`);
    assert.equal(reg.partitionRuleSvcSql(t), rule.svcSql);
    const svcCols = db.prepare(rule.svcSql).columns().map((c) => c.name);
    assert.deepEqual(svcCols, [...cols, 'svc'], `${t} svcSql`);
    assert.doesNotThrow(() => db.prepare(qualifyRule(rule.svcSql, 'main')).all(), `${t} qualified svcSql`);
    if (!reg.isServiceTable(t)) assert.match(rule.svcSql, /, NULL AS svc FROM /, `${t} is never split`);
  }
  assert.equal(reg.partitionRuleSvcSql('goals'), null);
});

// One row per (service table x platform key), plus base keys. SQL svc must equal
// serviceOf in JS for every row, and base (svc IS NULL) and the four services
// split each table's rows with no overlap and no gap.
test('U1: every rule runs on a populated fixture; SQL svc == serviceOf; base and service sets are disjoint and complete', () => {
  const fx = freshDb();
  fx.exec('PRAGMA foreign_keys = OFF');
  const keys = [...Object.values(reg.SERVICE_PLATFORM_KEYS).flat(), 'instagram', 'groover', 'youtube', 'spotify_2'];
  for (const t of [...reg.TRAVEL_ARTIST, ...reg.TRAVEL_ORG]) {
    const info = fx.prepare(`PRAGMA table_info(${t})`).all();
    const platformCol = reg.SERVICE_TABLES[t] || null;
    const variants = platformCol ? keys : ['x'];
    variants.forEach((k, i) => {
      const cols = [];
      const vals = [];
      for (const c of info) {
        if (c.pk && /INT/i.test(c.type) && info.filter((x) => x.pk).length === 1) continue; // rowid alias
        cols.push(c.name);
        if (c.name === platformCol) vals.push(k);
        else if (c.name === 'account_id' || c.name === 'from_account_id') vals.push('a1');
        else if (c.name === 'org_id' || c.name === 'organization_id') vals.push('o1');
        else if (c.name === 'source_origin') vals.push('passive');
        else if (/INT|REAL|NUM/i.test(c.type)) vals.push(i + 1);
        else vals.push(`${t}-${c.name}-${i}`);
      }
      try {
        fx.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals);
      } catch (_) { /* a CHECK this generic filler cannot satisfy: the table still runs its rule */ }
    });
    const rule = reg.partitionRule(t);
    const rows = fx.prepare(rule.svcSql).all();
    const plain = fx.prepare(rule.sql).all();
    assert.equal(rows.length, plain.length, `${t}: svcSql and sql see the same rows`);
    if (!platformCol) { for (const r of rows) assert.equal(r.svc, reg.SERVICE_FIXED_TABLES[t] || null, t); continue; }
    const base = new Set();
    const bySvc = new Map(reg.SERVICES.map((s) => [s, new Set()]));
    for (const r of rows) {
      const row = fx.prepare(`SELECT * FROM ${t} WHERE rowid = ?`).get(r.row_id);
      assert.equal(r.svc, reg.serviceOf(t, row), `${t} row ${r.row_id} (${row[platformCol]})`);
      (r.svc ? bySvc.get(r.svc) : base).add(r.row_id);
    }
    const all = [base, ...bySvc.values()];
    const total = all.reduce((n, s) => n + s.size, 0);
    assert.equal(total, rows.length, `${t}: every row is in exactly one set`);
    assert.equal(new Set(all.flatMap((s) => [...s])).size, rows.length, `${t}: no row in two sets`);
    assert.equal(rows.length, keys.length, `${t}: the fixture landed one row per key`);
    {
      assert.equal(base.size, 4, `${t}: the four non-service keys stay in base`);
      for (const s of reg.SERVICES) assert.equal(bySvc.get(s).size, reg.SERVICE_PLATFORM_KEYS[s].length, `${t} ${s}`);
    }
  }
  fx.close();
});

// §1.5: service tables are built and applied without their INTEGER surrogate.
// No table, travelling or local, may hold a foreign key to that surrogate, and
// the natural key must not include it (so hashing in natural-key order is the
// same on every Mac).
test('U1: FK census: nothing references a service table by its integer surrogate id', () => {
  const offenders = [];
  for (const t of tables) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${t})`).all()) {
      if (!reg.isServiceTable(fk.table)) continue;
      const target = db.prepare(`PRAGMA table_info(${fk.table})`).all();
      const to = fk.to || (target.find((c) => c.pk) || {}).name;
      const col = target.find((c) => c.name === to);
      if (col && col.pk && /INT/i.test(col.type)) offenders.push(`${t}.${fk.from} -> ${fk.table}.${to}`);
    }
  }
  assert.deepEqual(offenders, []);
  for (const t of [...Object.keys(reg.SERVICE_TABLES), ...Object.keys(reg.SERVICE_FIXED_TABLES)]) {
    const info = db.prepare(`PRAGMA table_info(${t})`).all();
    const intPk = info.filter((c) => c.pk && /INT/i.test(c.type)).map((c) => c.name);
    for (const c of reg.naturalKey(t)) assert.ok(!intPk.includes(c), `${t} natural key carries its surrogate ${c}`);
  }
});

test('U1: format-2 split is not switched on: EDITION_FORMAT stays 1', () => {
  assert.equal(require('../electron/v2/sync/edition-build').EDITION_FORMAT, 1);
});

// §1.5: service tables hash in natural-key order with the surrogate left out,
// so the natural key must be a total UNIQUE key. stream_imports is the one
// exception: its unique (account_id, file_hash) is partial (a partial commit
// stores file_hash NULL, migration 038), but its id is TEXT and travels as-is,
// so U4 orders it by id.
test('U1: every service table natural key is enforced UNIQUE (stream_imports: partial, TEXT id)', () => {
  for (const t of [...Object.keys(reg.SERVICE_TABLES), ...Object.keys(reg.SERVICE_FIXED_TABLES)]) {
    const key = reg.naturalKey(t).slice().sort().join(',');
    const uniq = db.prepare(`PRAGMA index_list(${t})`).all().filter((i) => i.unique)
      .map((i) => ({ partial: !!i.partial, cols: db.prepare(`PRAGMA index_info("${i.name}")`).all().map((c) => c.name).sort().join(',') }));
    if (t === 'pitch_status_events') {
      // Owner ruling 2026-10-19 (pitches are a service): like stream_imports, its
      // id is a TEXT primary key that travels as-is (no surrogate is stripped),
      // so the row order is total without a UNIQUE natural key.
      const id = db.prepare('PRAGMA table_info(pitch_status_events)').all().find((c) => c.name === 'id');
      assert.ok(id && id.pk && /TEXT/i.test(id.type), 'pitch_status_events.id is a TEXT primary key');
      continue;
    }
    const hit = uniq.find((i) => i.cols === key);
    assert.ok(hit, `${t}: no UNIQUE index on (${key})`);
    if (t === 'stream_imports') {
      assert.equal(hit.partial, true);
      const id = db.prepare('PRAGMA table_info(stream_imports)').all().find((c) => c.name === 'id');
      assert.ok(id && id.pk && /TEXT/i.test(id.type), 'stream_imports.id is a TEXT primary key');
    } else {
      assert.equal(hit.partial, false, `${t}: natural key index is partial`);
    }
  }
});
