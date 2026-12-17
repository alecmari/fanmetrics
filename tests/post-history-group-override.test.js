'use strict';

// loadPostHistory row fields `groupId` (the post's LIVE manual group override,
// migration 055) and `captionMissing` (caption/title/description all blank).
//
// Covers: live / undone / reassigned / solo overrides; the account_id join guard
// (an override row stamped with another account never surfaces); the
// captionMissing truth table; presence with and without withHistory; page
// equivalence (row count, order, aggregates and every other field identical to
// the same query before any override existed); and the query plan using the
// UNIQUE(post_id) autoindex rather than a scan.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'post-history-group-override-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* transitive */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const {
  CODES, assignGroup, assignSolo, undoOverrides, soloGroupId,
} = require('../electron/v2/write-models/post-group-overrides');

const A = 'bbbbbbbb-0000-0000-0000-00000000a055';
const B = 'bbbbbbbb-0000-0000-0000-00000000b055';
const NOW = new Date().toISOString();

let _n = 0;
function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `pgo-read-${++_n}.sqlite`));
  const db = getDb();
  const ins = db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)');
  ins.run(A, 'Override Artist A', NOW, NOW);
  ins.run(B, 'Override Artist B', NOW, NOW);
  return db;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

let _ext = 0;
function seedPost(db, accountId, o = {}) {
  const platformKey = o.platformKey || 'instagram';
  const basePlatform = o.basePlatform || platformKey.replace(/_\d+$/, '');
  const ext = o.ext || `ext-${++_ext}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, title, description, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '{}')
  `).run(
    accountId, platformKey, basePlatform, ext, `${platformKey}\x00${ext}`,
    o.postType || null,
    'caption' in o ? o.caption : 'Caption',
    'title' in o ? o.title : null,
    'description' in o ? o.description : null,
    o.publishedAt || NOW,
    NOW,
  );
  return Number(info.lastInsertRowid);
}

function seedMetric(db, postId, capturedAt, m = {}) {
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
  `).run(postId, capturedAt, m.likes ?? null, m.comments ?? null, m.views ?? null);
}

function daysAgoIso(d) {
  return new Date(Date.now() - d * 86400000).toISOString();
}

function rowById(out, id) {
  const row = out.posts.find((p) => p.id === id);
  assert.ok(row, `post ${id} present`);
  return row;
}

// ---------------------------------------------------------------------------
// groupId
// ---------------------------------------------------------------------------

test('groupId: live override surfaces; undone -> null; reassign changes it; solo carries solo: prefix', () => {
  const db = freshDb();
  const p1 = seedPost(db, A, { caption: 'One' });
  const p2 = seedPost(db, A, { caption: 'Two' });
  const p3 = seedPost(db, A, { caption: 'Three' });

  let out = loadPostHistory(A);
  for (const p of out.posts) assert.strictEqual(p.groupId, null, 'no override -> null');

  assignGroup(A, [p1, p2], 'mg-2026-09-14-first');
  out = loadPostHistory(A);
  assert.strictEqual(rowById(out, p1).groupId, 'mg-2026-09-14-first');
  assert.strictEqual(rowById(out, p2).groupId, 'mg-2026-09-14-first');
  assert.strictEqual(rowById(out, p3).groupId, null);

  // Reassign p2 (same row revived/updated in place).
  assignGroup(A, [p2], 'mg-2026-09-14-second');
  out = loadPostHistory(A);
  assert.strictEqual(rowById(out, p1).groupId, 'mg-2026-09-14-first');
  assert.strictEqual(rowById(out, p2).groupId, 'mg-2026-09-14-second');

  // Undo p1: row kept with undone_at set, never surfaces.
  undoOverrides(A, [p1]);
  out = loadPostHistory(A);
  assert.strictEqual(rowById(out, p1).groupId, null);
  assert.strictEqual(
    db.prepare('SELECT COUNT(*) AS n FROM post_group_overrides WHERE post_id = ? AND undone_at IS NOT NULL').get(p1).n,
    1, 'undone row still stored');

  // Re-assigning an undone row revives it.
  assignGroup(A, [p1], 'mg-2026-09-14-revived');
  assert.strictEqual(rowById(loadPostHistory(A), p1).groupId, 'mg-2026-09-14-revived');

  // Forced singleton.
  assignSolo(A, p3);
  out = loadPostHistory(A);
  assert.strictEqual(rowById(out, p3).groupId, soloGroupId(p3));
  assert.ok(rowById(out, p3).groupId.startsWith('solo:'));

  // Same keys present with withHistory:true.
  const hist = loadPostHistory(A, { withHistory: true });
  assert.strictEqual(rowById(hist, p2).groupId, 'mg-2026-09-14-second');
  assert.strictEqual(rowById(hist, p3).groupId, soloGroupId(p3));
  closeDatabase();
});

test('groupId: emitted exactly as stored (the write-model lowercases on write)', () => {
  const db = freshDb();
  const p1 = seedPost(db, A);
  const res = assignGroup(A, [p1], 'MG-Sheet-Music');
  assert.strictEqual(res.groupId, 'mg-sheet-music');
  const stored = db.prepare('SELECT group_id FROM post_group_overrides WHERE post_id = ?').get(p1).group_id;
  assert.strictEqual(rowById(loadPostHistory(A), p1).groupId, stored);
  closeDatabase();
});

test('groupId: an override row whose account_id differs from the post account never surfaces', () => {
  const db = freshDb();
  const pA = seedPost(db, A, { caption: 'Belongs to A' });
  const pB = seedPost(db, B, { caption: 'Belongs to B' });

  // The write-model refuses the cross-account write outright…
  assert.throws(() => assignGroup(B, [pA], 'mg-cross'), (e) => e.code === CODES.POST_WRONG_ACCOUNT);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM post_group_overrides').get().n, 0);

  // …so insert the mismatched rows directly to prove the read-side join guard.
  const ins = db.prepare(`
    INSERT INTO post_group_overrides
      (account_id, post_id, group_id, source, created_at, updated_at, undone_at)
    VALUES (?, ?, ?, 'manual', ?, ?, NULL)
  `);
  ins.run(B, pA, 'mg-foreign-on-a', NOW, NOW);
  ins.run(A, pB, 'mg-foreign-on-b', NOW, NOW);

  const outA = loadPostHistory(A);
  assert.strictEqual(outA.total, 1);
  assert.strictEqual(outA.posts.length, 1);
  assert.strictEqual(rowById(outA, pA).groupId, null, 'foreign-account override on A post ignored');

  const outB = loadPostHistory(B);
  assert.strictEqual(outB.total, 1);
  assert.strictEqual(outB.posts.length, 1);
  assert.strictEqual(rowById(outB, pB).groupId, null, 'foreign-account override on B post ignored');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// captionMissing
// ---------------------------------------------------------------------------

test('captionMissing: true only when caption, title and description are all NULL or whitespace-only', () => {
  const db = freshDb();
  const cases = [
    { name: 'all-null', o: { caption: null, title: null, description: null }, missing: true },
    { name: 'all-empty', o: { caption: '', title: '', description: '' }, missing: true },
    { name: 'all-whitespace', o: { caption: '   ', title: '\t', description: '\n \r\n' }, missing: true },
    { name: 'mixed-null-whitespace', o: { caption: '  ', title: null, description: '' }, missing: true },
    { name: 'caption-text', o: { caption: 'Real caption', title: null, description: null }, missing: false },
    { name: 'youtube-title-only', o: { platformKey: 'youtube', postType: 'video', caption: null, title: 'YT title', description: null }, missing: false },
    { name: 'description-only', o: { caption: null, title: null, description: 'Just a description' }, missing: false },
    { name: 'whitespace-caption-title-text', o: { caption: '  ', title: 'Title wins', description: null }, missing: false },
    { name: 'padded-caption', o: { caption: '  hi  ', title: null, description: null }, missing: false },
  ];
  const ids = new Map();
  for (const c of cases) ids.set(c.name, seedPost(db, A, c.o));

  for (const opts of [{}, { withHistory: true }]) {
    const out = loadPostHistory(A, { ...opts, limit: 500 });
    assert.strictEqual(out.posts.length, cases.length);
    for (const c of cases) {
      const row = rowById(out, ids.get(c.name));
      assert.strictEqual(typeof row.captionMissing, 'boolean', `${c.name}: boolean`);
      assert.strictEqual(row.captionMissing, c.missing, `${c.name}: captionMissing`);
    }
  }

  // Display substitution unchanged.
  const out = loadPostHistory(A, { limit: 500 });
  assert.strictEqual(rowById(out, ids.get('all-null')).caption, 'Untitled post');
  assert.strictEqual(rowById(out, ids.get('all-empty')).caption, 'Untitled post');
  assert.strictEqual(rowById(out, ids.get('youtube-title-only')).caption, 'YT title');
  assert.strictEqual(rowById(out, ids.get('description-only')).caption, 'Just a description');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Page equivalence
// ---------------------------------------------------------------------------

function withoutGroupId(out) {
  return {
    accountId: out.accountId,
    total: out.total,
    aggregates: out.aggregates,
    posts: out.posts.map((p) => {
      const { groupId, ...rest } = p;
      return rest;
    }),
  };
}

test('page equivalence: overrides change nothing but groupId (count, order, aggregates, fields)', () => {
  const db = freshDb();
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const platformKey = i % 3 === 0 ? 'tiktok' : (i % 3 === 1 ? 'instagram' : 'instagram_2');
    const id = seedPost(db, A, {
      platformKey,
      postType: 'video',
      caption: i % 4 === 0 ? null : `Caption ${i % 5}`,
      publishedAt: daysAgoIso(1 + i * 3),
    });
    seedMetric(db, id, daysAgoIso(40), { likes: i, comments: 1, views: 100 * i });
    seedMetric(db, id, daysAgoIso(0.5), { likes: 10 + i * 7, comments: 2 + i, views: 1000 + 250 * i });
    ids.push(id);
  }
  // Noise in another account, including its own overrides.
  const bPost = seedPost(db, B, { caption: 'B noise' });
  seedMetric(db, bPost, daysAgoIso(0.5), { likes: 5, views: 50 });

  const optsList = [
    {},
    { sort: 'mostLikes' },
    { sort: 'mostViews', limit: 5, offset: 3 },
    { sort: 'oldest', limit: 4 },
    { sort: 'topEngagement' },
    { platform: 'instagram' },
    { platform: ['tiktok', 'instagram_2'] },
    { rangeDays: 14 },
    { q: 'Caption 2' },
    { type: 'video', withHistory: true },
  ];

  const baseline = optsList.map((opts) => loadPostHistory(A, opts));
  for (const out of baseline) {
    for (const p of out.posts) assert.strictEqual(p.groupId, null);
  }

  // Live group of several posts, a solo, an undone override, a revived one, and
  // a foreign-account row pointing at an A post.
  assignGroup(A, [ids[0], ids[1], ids[4]], 'mg-page-eq');
  assignGroup(A, [ids[2], ids[7]], 'mg-page-eq-two');
  assignSolo(A, ids[5]);
  assignGroup(A, [ids[9]], 'mg-to-undo');
  undoOverrides(A, [ids[9]]);
  assignGroup(B, [bPost], 'mg-b-only');
  db.prepare(`
    INSERT INTO post_group_overrides (account_id, post_id, group_id, source, created_at, updated_at)
    VALUES (?, ?, 'mg-foreign', 'manual', ?, ?)
  `).run(B, ids[11], NOW, NOW);

  const expectedGroup = new Map([
    [ids[0], 'mg-page-eq'], [ids[1], 'mg-page-eq'], [ids[4], 'mg-page-eq'],
    [ids[2], 'mg-page-eq-two'], [ids[7], 'mg-page-eq-two'],
    [ids[5], soloGroupId(ids[5])],
  ]);

  optsList.forEach((opts, i) => {
    const after = loadPostHistory(A, opts);
    const label = JSON.stringify(opts);
    assert.strictEqual(after.posts.length, baseline[i].posts.length, `${label}: row count`);
    assert.deepStrictEqual(after.posts.map((p) => p.id), baseline[i].posts.map((p) => p.id), `${label}: order`);
    assert.deepStrictEqual(after.aggregates, baseline[i].aggregates, `${label}: aggregates`);
    assert.deepStrictEqual(withoutGroupId(after), withoutGroupId(baseline[i]), `${label}: all other fields`);
    for (const p of after.posts) {
      assert.strictEqual(p.groupId, expectedGroup.has(p.id) ? expectedGroup.get(p.id) : null, `${label}: groupId of ${p.id}`);
    }
  });
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Query plan
// ---------------------------------------------------------------------------

test('query plan: the override join seeks the UNIQUE(post_id) autoindex, never scans post_group_overrides', () => {
  const db = freshDb();
  for (let i = 0; i < 5; i++) {
    const id = seedPost(db, A, { caption: `Plan ${i}` });
    seedMetric(db, id, NOW, { likes: i, views: i * 10 });
    if (i % 2 === 0) assignGroup(A, [id], `mg-plan-${i}`);
  }

  const uniqueIndex = db.prepare("PRAGMA index_list('post_group_overrides')").all()
    .find((ix) => ix.origin === 'u' && ix.unique === 1);
  assert.ok(uniqueIndex, 'UNIQUE(post_id) autoindex exists');
  const cols = db.prepare(`PRAGMA index_info('${uniqueIndex.name}')`).all().map((c) => c.name);
  assert.deepStrictEqual(cols, ['post_id']);

  // Capture the page query and its bind arguments as the read model issues them.
  const orig = db.prepare;
  let captured = null;
  db.prepare = function prepareSpy(sql) {
    const stmt = orig.call(this, sql);
    if (String(sql).includes('post_group_overrides')) {
      const all = stmt.all.bind(stmt);
      stmt.all = (...args) => { captured = { sql: String(sql), args }; return all(...args); };
    }
    return stmt;
  };
  try {
    for (const opts of [{}, { sort: 'mostLikes', platform: 'instagram' }]) {
      captured = null;
      loadPostHistory(A, opts);
      assert.ok(captured, `page query captured for ${JSON.stringify(opts)}`);
      const plan = orig.call(db, `EXPLAIN QUERY PLAN ${captured.sql}`).all(...captured.args);
      const details = plan.map((r) => r.detail);
      const pgoSteps = details.filter((d) => /\bpgo\b/.test(d));
      assert.ok(pgoSteps.length >= 1, `plan mentions pgo: ${details.join(' | ')}`);
      assert.ok(
        pgoSteps.some((d) => /^SEARCH pgo USING INDEX /.test(d) && d.includes(uniqueIndex.name) && /post_id=\?/.test(d)),
        `pgo seeks ${uniqueIndex.name}: ${pgoSteps.join(' | ')}`,
      );
      assert.ok(!pgoSteps.some((d) => /^SCAN pgo\b/.test(d)), `no scan of pgo: ${pgoSteps.join(' | ')}`);
      assert.ok(!pgoSteps.some((d) => /AUTOMATIC/.test(d)), `no automatic index on pgo: ${pgoSteps.join(' | ')}`);
    }
  } finally {
    delete db.prepare;
    if (db.prepare !== orig) db.prepare = orig;
  }
  closeDatabase();
});
