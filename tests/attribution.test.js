'use strict';

// Attribution v1 — write-model (link/undo/relink/scanAndLinkExactMatches) +
// read-model (getLinkedPostsForRelease/getPromoOverlay/getAttributionReadout/
// getPromoPillsForPosts). Proves the UNIQUE(post_id, release_id) idempotency
// contract, the "never resurrect an undone link" rule, the exact word-boundary
// scan reusing the shared engine, and the D12 gate (>=3 linked posts AND >=4
// release_metric_points) on both sides (below/above).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'attribution-'));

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
const { upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const {
  linkPostToRelease, undoLink, relinkAfterUndo, scanAndLinkExactMatches,
} = require('../electron/v2/write-models/post-release-links');
const {
  getLinkedPostsForRelease, getPromoOverlay, getAttributionReadout, getPromoPillsForPosts,
  GATE_MIN_POSTS, GATE_MIN_CAPTURES, CLUSTER_THRESHOLD,
} = require('../electron/v2/read-models/attribution-read-model');

const A = 'aaaaaaaa-0000-0000-0000-0000000attr1';
const R = 'rrrrrrrr-0000-0000-0000-0000000attr1';
const NOW = '2026-06-01T00:00:00Z';
let _n = 0;
let _pid = 0;

function freshDb(releaseDate = '2026-03-01') {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `attr-${++_n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single',?,?, '{}', ?, ?)`).run(R, A, 'Dreamcatcher', releaseDate, `title:${R}`, NOW, NOW);
  return db;
}

function addPost(db, { caption = 'hi', publishedAt = NOW, platformKey = 'instagram' } = {}) {
  _pid++;
  db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(A, platformKey, platformKey, `ext-${_pid}`, `ck-${_pid}`, caption, publishedAt, NOW);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

function addCaptures(n, releaseId = R, platform = 'spotify') {
  for (let i = 0; i < n; i++) {
    upsertReleaseMetricPoint({
      releaseId, platformKey: platform,
      capturedAt: `2026-03-0${(i % 9) + 1}T00:00:00Z`,
      streams: 1000 + i * 100,
    });
  }
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ── write-model: linkPostToRelease upsert idempotency ───────────────────────

test('linkPostToRelease: fresh insert then idempotent re-link (UNIQUE upsert, no dup row)', () => {
  const db = freshDb();
  const p = addPost(db);
  const r1 = linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  assert.equal(r1.ok, true);
  assert.ok(r1.id > 0);
  const r2 = linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  assert.equal(r2.id, r1.id, 'same row reused, not a new one');
  const count = db.prepare('SELECT COUNT(*) c FROM post_release_links WHERE post_id=? AND release_id=?').get(p, R).c;
  assert.equal(count, 1, 'UNIQUE(post_id, release_id) enforced — one row');
});

test('linkPostToRelease: a post can link to multiple releases', () => {
  const db = freshDb();
  const R2 = 'rrrrrrrr-0000-0000-0000-0000000attr2';
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single','2026-04-01',?, '{}', ?, ?)`).run(R2, A, 'Second Song', `title:${R2}`, NOW, NOW);
  const p = addPost(db);
  linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  linkPostToRelease({ accountId: A, postId: p, releaseId: R2, matchType: 'manual' });
  const count = db.prepare('SELECT COUNT(*) c FROM post_release_links WHERE post_id=?').get(p).c;
  assert.equal(count, 2, 'one post, two release links');
});

test('linkPostToRelease: missing required fields → null', () => {
  freshDb();
  assert.equal(linkPostToRelease({ accountId: A, releaseId: R }), null, 'missing postId');
  assert.equal(linkPostToRelease({ postId: 1, releaseId: R }), null, 'missing accountId');
  assert.equal(linkPostToRelease({ accountId: A, postId: 1 }), null, 'missing releaseId');
});

// ── undo / relink ────────────────────────────────────────────────────────────

test('undoLink is non-destructive (soft-delete) + idempotent; relinkAfterUndo clears it', () => {
  const db = freshDb();
  const p = addPost(db);
  const link = linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'exact', marker: '#dreamcatcher' });

  let undo = undoLink({ accountId: A, id: link.id });
  assert.equal(undo.undone, 1);
  let row = db.prepare('SELECT undone_at FROM post_release_links WHERE id=?').get(link.id);
  assert.ok(row.undone_at, 'row still exists, just soft-deleted');

  // Idempotent — undoing an already-undone row is a no-op (0 changes).
  undo = undoLink({ accountId: A, id: link.id });
  assert.equal(undo.undone, 0);

  // Relink clears undone_at explicitly.
  const relink = relinkAfterUndo({ accountId: A, id: link.id });
  assert.equal(relink.relinked, 1);
  row = db.prepare('SELECT undone_at FROM post_release_links WHERE id=?').get(link.id);
  assert.equal(row.undone_at, null);
});

test('undoLink scoped by account_id — a cross-tenant id cannot be undone', () => {
  const db = freshDb();
  const p = addPost(db);
  const link = linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  const other = undoLink({ accountId: 'other-account', id: link.id });
  assert.equal(other.undone, 0, 'wrong account cannot undo this link');
  const row = db.prepare('SELECT undone_at FROM post_release_links WHERE id=?').get(link.id);
  assert.equal(row.undone_at, null, 'link is still live');
});

// ── scanAndLinkExactMatches ──────────────────────────────────────────────────

test('scanAndLinkExactMatches: word-boundary — #dream does not match #dreamcatcher', () => {
  const db = freshDb();
  addPost(db, { caption: 'new single out #dreamcatcher' });
  addPost(db, { caption: 'plural #dreamcatchers' });
  addPost(db, { caption: 'unrelated' });

  const short = scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '#dream' });
  assert.equal(short.linked, 0, '#dream matches neither #dreamcatcher nor #dreamcatchers');

  const exact = scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '#dreamcatcher' });
  assert.equal(exact.linked, 1, 'only the exact marker post links');
  const links = getLinkedPostsForRelease(A, R);
  assert.equal(links.length, 1);
  assert.equal(links[0].matchType, 'exact');
  assert.equal(links[0].confidence, 1.0);
  assert.equal(links[0].marker, '#dreamcatcher');
});

test('scanAndLinkExactMatches: idempotent re-scan (no duplicate links)', () => {
  const db = freshDb();
  addPost(db, { caption: '#dreamcatcher drop' });
  scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '#dreamcatcher' });
  const second = scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '#dreamcatcher' });
  assert.equal(second.linked, 1, 're-scan reports the match again (upsert, not an error)');
  const count = db.prepare('SELECT COUNT(*) c FROM post_release_links').get().c;
  assert.equal(count, 1, 'still exactly one row — no duplicate');
});

test('scanAndLinkExactMatches: never resurrects a user-undone link (§2.2)', () => {
  const db = freshDb();
  const p = addPost(db, { caption: '#dreamcatcher release day' });
  scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '#dreamcatcher' });
  const link = getLinkedPostsForRelease(A, R)[0];
  undoLink({ accountId: A, id: link.id });

  // Re-scan must NOT bring it back.
  const rescan = scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '#dreamcatcher' });
  assert.equal(rescan.linked, 0, 'the undone post is skipped, not silently re-linked');
  const live = getLinkedPostsForRelease(A, R);
  assert.equal(live.length, 0, 'still no live links after re-scan');
  const row = db.prepare('SELECT undone_at FROM post_release_links WHERE post_id=?').get(p);
  assert.ok(row.undone_at, 'the row stays undone');
});

test('scanAndLinkExactMatches: missing marker/releaseId → null (write-model contract)', () => {
  freshDb();
  assert.equal(scanAndLinkExactMatches({ accountId: A, releaseId: R, marker: '' }), null);
  assert.equal(scanAndLinkExactMatches({ accountId: A, releaseId: R }), null);
  assert.equal(scanAndLinkExactMatches({ accountId: A, marker: '#x' }), null);
});

// ── read-model: getLinkedPostsForRelease ─────────────────────────────────────

test('getLinkedPostsForRelease: only LIVE links, newest-linked first; honest empty for unknown release', () => {
  const db = freshDb();
  const p1 = addPost(db, { caption: 'a' });
  const p2 = addPost(db, { caption: 'b' });
  const l1 = linkPostToRelease({ accountId: A, postId: p1, releaseId: R, matchType: 'manual', linkedAt: '2026-06-01T00:00:00Z' });
  linkPostToRelease({ accountId: A, postId: p2, releaseId: R, matchType: 'manual', linkedAt: '2026-06-02T00:00:00Z' });
  undoLink({ accountId: A, id: l1.id });

  const links = getLinkedPostsForRelease(A, R);
  assert.equal(links.length, 1, 'undone link excluded');
  assert.equal(links[0].postId, p2);

  assert.deepEqual(getLinkedPostsForRelease(A, 'unknown-release'), []);
  assert.deepEqual(getLinkedPostsForRelease(null, R), []);
});

// ── read-model: getPromoOverlay ──────────────────────────────────────────────

test('getPromoOverlay: places dots by xFrac within the window; drops out-of-window/null-date posts', () => {
  const db = freshDb();
  const p1 = addPost(db, { publishedAt: '2026-03-01T00:00:00Z' }); // windowStart
  const p2 = addPost(db, { publishedAt: '2026-03-16T00:00:00Z' }); // mid
  const outOfWindow = addPost(db, { publishedAt: '2026-04-15T00:00:00Z' });
  const noDate = addPost(db, { publishedAt: null });
  for (const id of [p1, p2, outOfWindow, noDate]) {
    linkPostToRelease({ accountId: A, postId: id, releaseId: R, matchType: 'manual' });
  }
  const overlay = getPromoOverlay(A, R, { windowStart: '2026-03-01', windowEnd: '2026-03-31' });
  assert.equal(overlay.length, 2, 'out-of-window and undated posts are dropped');
  assert.ok(overlay[0].xFrac >= 0 && overlay[0].xFrac <= 1);
  assert.equal(overlay[0].label, '●');
  assert.ok(overlay.every((o) => o.xFrac >= 0 && o.xFrac <= 1));
});

test('getPromoOverlay: clusters into count-badge dots above CLUSTER_THRESHOLD in-window posts', () => {
  const db = freshDb();
  // All in the same ISO week so they collapse into one clustered dot.
  const dates = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08'];
  assert.ok(dates.length > CLUSTER_THRESHOLD, 'fixture exceeds the cluster threshold');
  for (const d of dates) {
    const id = addPost(db, { publishedAt: `${d}T00:00:00Z` });
    linkPostToRelease({ accountId: A, postId: id, releaseId: R, matchType: 'manual' });
  }
  const overlay = getPromoOverlay(A, R, { windowStart: '2026-03-01', windowEnd: '2026-03-31' });
  assert.equal(overlay.length, 1, 'same-week posts collapse into one clustered dot');
  assert.equal(overlay[0].label, `●${dates.length}`);
  assert.equal(overlay[0].count, dates.length);
});

test('getPromoOverlay: honest empty with no window or no linked posts', () => {
  const db = freshDb();
  assert.deepEqual(getPromoOverlay(A, R, {}), []);
  const p = addPost(db, { publishedAt: '2026-03-10T00:00:00Z' });
  linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  assert.deepEqual(getPromoOverlay(A, 'unknown-release', { windowStart: '2026-03-01', windowEnd: '2026-03-31' }), []);
});

// ── read-model: getAttributionReadout (D12 gate) ────────────────────────────

test('D12 gate: below 3 linked posts → gatePassed false even with plenty of captures', () => {
  const db = freshDb();
  addCaptures(GATE_MIN_CAPTURES + 4);
  const p1 = addPost(db);
  const p2 = addPost(db);
  linkPostToRelease({ accountId: A, postId: p1, releaseId: R, matchType: 'manual' });
  linkPostToRelease({ accountId: A, postId: p2, releaseId: R, matchType: 'manual' });
  const readout = getAttributionReadout(A, R);
  assert.equal(readout.postCount, 2);
  assert.ok(readout.captureCount >= GATE_MIN_CAPTURES);
  assert.equal(readout.gatePassed, false, 'only 2 linked posts — below the 3-post floor');
  assert.equal(readout.pctDelta, null, 'no lift number below the gate');
});

test('D12 gate: below 4 captures → gatePassed false even with plenty of linked posts', () => {
  const db = freshDb();
  addCaptures(2); // below GATE_MIN_CAPTURES
  for (let i = 0; i < GATE_MIN_POSTS + 2; i++) {
    const p = addPost(db);
    linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  }
  const readout = getAttributionReadout(A, R);
  assert.ok(readout.postCount >= GATE_MIN_POSTS);
  assert.equal(readout.captureCount, 2);
  assert.equal(readout.gatePassed, false, 'only 2 release_metric_points — below the 4-capture floor');
});

test('D12 gate: >=3 posts AND >=4 captures → gatePassed true, readout carries a pctDelta', () => {
  const db = freshDb();
  // Two in-window captures with a real delta (first=1000, ..., last increases).
  addCaptures(GATE_MIN_CAPTURES + 2);
  for (let i = 0; i < GATE_MIN_POSTS + 1; i++) {
    const p = addPost(db, { publishedAt: `2026-03-0${i + 1}T00:00:00Z` });
    linkPostToRelease({ accountId: A, postId: p, releaseId: R, matchType: 'manual' });
  }
  const readout = getAttributionReadout(A, R);
  assert.equal(readout.gatePassed, true);
  assert.ok(readout.postCount >= GATE_MIN_POSTS);
  assert.ok(readout.captureCount >= GATE_MIN_CAPTURES);
  assert.notEqual(readout.pctDelta, null, 'gate passed + real lift data → a percentage is reported');
  assert.ok(readout.pre30 > 0 && readout.post30 >= readout.pre30, 'streams never fabricated as decreasing here');
});

test('D12 gate: undone links do not count toward the post-count gate', () => {
  const db = freshDb();
  addCaptures(GATE_MIN_CAPTURES + 2);
  const ids = [];
  for (let i = 0; i < GATE_MIN_POSTS; i++) ids.push(addPost(db));
  const links = ids.map((id) => linkPostToRelease({ accountId: A, postId: id, releaseId: R, matchType: 'manual' }));
  undoLink({ accountId: A, id: links[0].id }); // drop below the floor
  const readout = getAttributionReadout(A, R);
  assert.equal(readout.postCount, GATE_MIN_POSTS - 1);
  assert.equal(readout.gatePassed, false);
});

test('getAttributionReadout: honest empty shape for a missing account/release', () => {
  freshDb();
  const r = getAttributionReadout(null, R);
  assert.equal(r.gatePassed, false);
  assert.equal(r.postCount, 0);
  assert.equal(r.pctDelta, null);
});

// ── read-model: getPromoPillsForPosts ────────────────────────────────────────

test('getPromoPillsForPosts: batch map keyed by postId with release title + matchType', () => {
  const db = freshDb();
  const p1 = addPost(db);
  const p2 = addPost(db); // unlinked
  linkPostToRelease({ accountId: A, postId: p1, releaseId: R, matchType: 'exact', marker: '#dreamcatcher' });

  const pills = getPromoPillsForPosts(A, [p1, p2]);
  assert.equal(pills.size, 1, 'only the linked post has a pill');
  assert.equal(pills.get(p1).releaseTitle, 'Dreamcatcher');
  assert.equal(pills.get(p1).matchType, 'exact');
  assert.equal(pills.has(p2), false);
});

test('getPromoPillsForPosts: empty Map for empty/invalid input', () => {
  freshDb();
  assert.equal(getPromoPillsForPosts(A, []).size, 0);
  assert.equal(getPromoPillsForPosts(null, [1, 2]).size, 0);
  assert.equal(getPromoPillsForPosts(A, null).size, 0);
});
