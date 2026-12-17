'use strict';

// Shared marker engine (_text-match.js) — MARKER-ENGINE-AND-MIGRATIONS §1.
// Proves the two-pass match semantics that Goals (#tag cadence) and Attribution
// both depend on: SQL LIKE pre-filter + JS word-boundary post-filter.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'text-match-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { scanPostsForMarker, matchesMarker, escapeRegex } = require('../electron/v2/read-models/_text-match');

const A = 'aaaaaaaa-0000-0000-0000-00000000mark';
const NOW = '2026-06-01T00:00:00Z';
let _n = 0;
let _pid = 0;

function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `tm-${++_n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  return db;
}

// Insert a post with the given caption (publishedAt optional). Returns its rowid.
function addPost(db, caption, publishedAt = NOW, platformKey = 'instagram') {
  _pid++;
  const ext = `ext-${_pid}`;
  db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(A, platformKey, platformKey, ext, `ck-${_pid}`, caption, publishedAt, NOW);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── pure helpers ───────────────────────────────────────────────────────────

test('escapeRegex leaves # untouched but escapes regex metacharacters', () => {
  assert.equal(escapeRegex('#dreamcatcher'), '#dreamcatcher');
  assert.equal(escapeRegex('a.b+c'), 'a\\.b\\+c');
});

test('matchesMarker: word-boundary + case-insensitive; # lookbehind', () => {
  assert.equal(matchesMarker('love this #dreamcatcher track', '#dreamcatcher'), true);
  assert.equal(matchesMarker('#DREAMCATCHER', '#dreamcatcher'), true, 'case-insensitive');
  assert.equal(matchesMarker('#dreamcatchers everywhere', '#dreamcatcher'), false, 'trailing word char blocks');
  assert.equal(matchesMarker('using #dream here', '#dreamcatcher'), false, 'shorter tag is not a prefix match');
  assert.equal(matchesMarker('##dreamcatcher', '#dreamcatcher'), false, 'doubled # blocked by lookbehind');
  assert.equal(matchesMarker('', '#dreamcatcher'), false, 'empty caption');
  assert.equal(matchesMarker(null, '#dreamcatcher'), false, 'null caption');
});

// ── scanPostsForMarker (exact) ───────────────────────────────────────────────

test('scan exact: #dream does NOT match #dreamcatcher (the keystone boundary case)', () => {
  const db = freshDb();
  addPost(db, 'new single out now #dreamcatcher 🎵');
  addPost(db, 'behind the scenes #dreamcatchers plural');
  addPost(db, 'totally unrelated caption');

  const hitDream = scanPostsForMarker(db, A, '#dream', { matchType: 'exact' });
  assert.equal(hitDream.length, 0, '#dream matches neither #dreamcatcher nor #dreamcatchers');

  const hits = scanPostsForMarker(db, A, '#dreamcatcher', { matchType: 'exact' });
  assert.equal(hits.length, 1, 'only the exact #dreamcatcher post matches');
  assert.equal(hits[0].caption.includes('out now'), true);
  assert.equal(hits[0].matchType, 'exact');
  assert.equal(hits[0].confidence, 1.0);
});

test('scan exact: returns window/platform fields and echoes releaseId', () => {
  const db = freshDb();
  const id = addPost(db, 'drop day #waterfall', '2026-05-20T10:00:00Z', 'tiktok');
  const hits = scanPostsForMarker(db, A, '#waterfall', { releaseId: 'rel-123', matchType: 'exact' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].postId, id);
  assert.equal(hits[0].publishedAt, '2026-05-20T10:00:00Z');
  assert.equal(hits[0].platformKey, 'tiktok');
  assert.equal(hits[0].releaseId, 'rel-123', 'releaseId echoed for the link insert');
});

test('scan exact: leading punctuation is a boundary; embedded-in-word is not a match', () => {
  const db = freshDb();
  addPost(db, 'parenthetical (#tag) counts');
  addPost(db, 'a#tag glued to a word does not');
  const hits = scanPostsForMarker(db, A, '#tag', { matchType: 'exact' });
  assert.equal(hits.length, 1, 'only the (#tag) post matches; a#tag is excluded');
  assert.ok(hits[0].caption.includes('parenthetical'));
});

test('scan exact: LIKE wildcards in the marker are escaped (matched literally)', () => {
  const db = freshDb();
  addPost(db, 'promo 50%_off today');     // literal % and _
  addPost(db, 'promo 50XYoffZ today');    // would match if % / _ were live wildcards
  const hits = scanPostsForMarker(db, A, '50%_off', { matchType: 'exact' });
  assert.equal(hits.length, 1, 'only the literal "50%_off" caption matches');
  assert.ok(hits[0].caption.includes('50%_off'));
});

test('scan exact: NULL/empty captions never crash and never match', () => {
  const db = freshDb();
  addPost(db, null);
  addPost(db, '');
  addPost(db, 'has #thetag');
  const hits = scanPostsForMarker(db, A, '#thetag', { matchType: 'exact' });
  assert.equal(hits.length, 1);
});

// ── scanPostsForMarker (fuzzy) ───────────────────────────────────────────────

test('scan fuzzy: substring match (no word boundary), confidence 0.5', () => {
  const db = freshDb();
  addPost(db, 'the song dreamcatcherish vibe');  // substring, not word-bounded
  addPost(db, 'unrelated');
  const exact = scanPostsForMarker(db, A, 'dreamcatcher', { matchType: 'exact' });
  assert.equal(exact.length, 0, 'exact rejects the non-word-bounded occurrence');
  const fuzzy = scanPostsForMarker(db, A, 'dreamcatcher', { matchType: 'fuzzy' });
  assert.equal(fuzzy.length, 1, 'fuzzy accepts the substring');
  assert.equal(fuzzy[0].matchType, 'fuzzy');
  assert.equal(fuzzy[0].confidence, 0.5);
});

// ── guards ───────────────────────────────────────────────────────────────────

test('scan: missing db / accountId / marker → [] (never throws)', () => {
  const db = freshDb();
  assert.deepEqual(scanPostsForMarker(null, A, '#x'), []);
  assert.deepEqual(scanPostsForMarker(db, null, '#x'), []);
  assert.deepEqual(scanPostsForMarker(db, A, ''), []);
  assert.deepEqual(scanPostsForMarker(db, A, null), []);
});
