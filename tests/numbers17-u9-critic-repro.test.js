'use strict';

// U9 revision 1 (numbers-17, 2026-10-12): permanent tests for the critic's
// findings on the stable Facebook fallback id.
//   HIGH   — a time-free id let two DIFFERENT posts with the same caption share
//            one external_post_id; ON CONFLICT then overwrote the older row.
//   MEDIUM — stored duplicates stayed double-counted (no repair path).
//   LOW    — aliasIds were wiped by the next merge / upsert.
//   LOW    — the 2–3 day trade-off for strong recurring captions was unpinned.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-critic-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const { stableFbFallbackId, isRealFbId, DUP_WINDOW_DAYS } = require('../electron/v2/db/helpers/fb-post-dedup');
const { _stableFbFallbackIdFor } = require('../src/scrapers/facebook');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  return bootstrap(path.join(TEST_BASE, `t-${_n}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// One sweep = one extraction (its own seen-set) → upsert, like the scraper.
function sweep(accountId, raw, isoDate, scrapedAt) {
  const id = _stableFbFallbackIdFor({ caption: raw.caption, cover: raw.cover }, isoDate, new Set());
  return upsertPost({
    accountId, platformKey: 'facebook', basePlatform: 'facebook',
    post: { id, caption: raw.caption, cover: raw.cover, date: isoDate, likes: raw.likes },
    indexedAt: scrapedAt, contextScrapedAt: scrapedAt,
  });
}
const live = (acc) => getDb().prepare(
  'SELECT id, external_post_id, published_at, payload_json FROM posts WHERE account_id = ? AND deleted_at IS NULL ORDER BY id',
).all(acc);

const VENMO = 'Watch for free or support via Venmo @delia-marsh-12 — every bit helps us keep the livestream going';
const COVER_1 = 'https://scontent-dfw5-2.xx.fbcdn.net/v/t39.30808-6/110840228_1530_n.jpg?oh=00_A&oe=6AC9';
const COVER_2 = 'https://scontent-dfw5-2.xx.fbcdn.net/v/t39.30808-6/225836938_1676_n.jpg?oh=00_B&oe=6AD0';

// ── HIGH: critic repro, made permanent ─────────────────────────────────────

for (const [label, a, b] of [
  ["'Elias Thorne III' (weak caption, no cover)", { caption: 'Elias Thorne III' }, { caption: 'Elias Thorne III' }],
  ["'Tomorrow at 7 PM' with different flyers", { caption: 'Tomorrow at 7 PM', cover: COVER_1 }, { caption: 'Tomorrow at 7 PM', cover: COVER_2 }],
  ['a 70+ character recurring caption', { caption: VENMO }, { caption: VENMO }],
]) {
  test(`critic repro: ${label}, posted a week apart in separate sweeps → 2 rows, older row untouched`, () => {
    freshDb();
    upsertAccount({ id: 'c', name: 'Critic' });
    const r1 = sweep('c', { ...a, likes: 50 }, '2025-11-05T06:00:00.000Z', '2025-11-06T00:00:00Z');
    upsertMetricPoint({ postId: r1.id, capturedAt: '2025-11-06T00:00:00Z', likes: 50 });
    const r2 = sweep('c', { ...b, likes: 3 }, '2025-11-12T06:00:00.000Z', '2025-11-13T00:00:00Z');
    upsertMetricPoint({ postId: r2.id, capturedAt: '2025-11-13T00:00:00Z', likes: 3 });
    const rows = live('c');
    assert.equal(rows.length, 2, JSON.stringify(rows.map(({ payload_json, ...r }) => r)));
    assert.notEqual(r1.id, r2.id);
    const older = rows.find((r) => r.id === r1.id);
    assert.equal(older.published_at, '2025-11-05T06:00:00.000Z', 'the older post keeps its date');
    const pts = getDb().prepare('SELECT likes FROM post_metric_points WHERE post_id = ?').all(r1.id).map((p) => p.likes);
    assert.deepEqual(pts, [50], 'the older post keeps only its own points');
  });
}

test('id guard: re-sweeps of the NEWER recurring post (day drifting) keep landing on its own salted row', () => {
  freshDb();
  upsertAccount({ id: 'g', name: 'Guard' });
  const old = sweep('g', { caption: VENMO }, '2025-12-18T06:00:00.000Z', '2025-12-19T00:00:00Z');
  const n1 = sweep('g', { caption: VENMO }, '2025-12-22T06:00:00.000Z', '2025-12-23T00:00:00Z');
  const n2 = sweep('g', { caption: VENMO }, '2025-12-23T06:00:00.000Z', '2025-12-26T00:00:00Z');
  const n3 = sweep('g', { caption: VENMO }, '2025-12-21T06:00:00.000Z', '2025-12-30T00:00:00Z');
  assert.notEqual(n1.id, old.id);
  assert.equal(n2.id, n1.id);
  assert.equal(n3.id, n1.id);
  const rows = live('g');
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.id === old.id).external_post_id, stableFbFallbackId({ caption: VENMO }));
  assert.equal(JSON.parse(rows.find((r) => r.id === n1.id).payload_json).fallbackIdBase, stableFbFallbackId({ caption: VENMO }));
});

test('id guard: the same post re-swept within the window still updates its row (no salting)', () => {
  freshDb();
  upsertAccount({ id: 'w', name: 'Within' });
  const r1 = sweep('w', { caption: VENMO }, '2025-12-18T06:00:00.000Z', '2025-12-19T00:00:00Z');
  const r2 = sweep('w', { caption: VENMO }, '2025-12-20T06:00:00.000Z', '2025-12-22T00:00:00Z');
  assert.equal(r2.id, r1.id);
  assert.equal(live('w').length, 1);
});

// ── LOW: pinned trade-off for strong recurring captions ────────────────────

test('trade-off (pinned): a strong recurring caption 2 days apart, both synthetic, merges into one row', () => {
  // ±DUP_WINDOW_DAYS drift tolerance cannot tell "same post, date drifted" from
  // "same text re-posted 2 days later". Fixture rows 731/733 are 4 days apart
  // and stay distinct; a 2–3 day re-post would be folded. Accepted: the drift
  // case is far more common on real sweeps (25 stored pairs on the fixture).
  freshDb();
  upsertAccount({ id: 't', name: 'Trade' });
  const r1 = sweep('t', { caption: VENMO }, '2025-12-18T06:00:00.000Z', '2025-12-19T00:00:00Z');
  const r2 = sweep('t', { caption: VENMO }, '2025-12-20T06:00:00.000Z', '2025-12-20T12:00:00Z');
  assert.equal(r2.id, r1.id);
  assert.equal(DUP_WINDOW_DAYS, 3);
});

test('trade-off (pinned): the fixture 731/733 shape — 4 days apart — stays two rows', () => {
  freshDb();
  upsertAccount({ id: 't4', name: 'Four' });
  const r1 = sweep('t4', { caption: VENMO }, '2025-12-18T06:00:00.000Z', '2025-12-19T00:00:00Z');
  const r2 = sweep('t4', { caption: VENMO }, '2025-12-22T06:00:00.000Z', '2025-12-23T00:00:00Z');
  assert.notEqual(r2.id, r1.id);
  assert.equal(live('t4').length, 2);
});

// ── LOW: aliasIds survive merges and id-keyed upserts ─────────────────────

test('aliasIds survive the id-keyed ON CONFLICT upsert and a content merge', () => {
  freshDb();
  upsertAccount({ id: 'al', name: 'Alias' });
  const db = getDb();
  const r1 = sweep('al', { caption: VENMO }, '2025-12-18T06:00:00.000Z', '2025-12-19T00:00:00Z');
  db.prepare("UPDATE posts SET payload_json = json_set(payload_json, '$.aliasIds', json('[\"fb_oldA\",\"fb_oldB\"]')) WHERE id = ?").run(r1.id);
  // same id → ON CONFLICT path
  sweep('al', { caption: VENMO, likes: 7 }, '2025-12-18T06:00:00.000Z', '2025-12-20T00:00:00Z');
  let p = JSON.parse(db.prepare('SELECT payload_json FROM posts WHERE id = ?').get(r1.id).payload_json);
  assert.deepEqual(p.aliasIds, ['fb_oldA', 'fb_oldB']);
  assert.equal(p.likes, 7, 'the rest of the payload is still refreshed');
  // different id, same content → merge path (real id upgrades; old synthetic id joins aliases)
  upsertPost({
    accountId: 'al', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'pfbidREAL1', caption: VENMO, date: '2025-12-19T06:00:00.000Z', url: 'https://www.facebook.com/x/posts/pfbidREAL1' },
    indexedAt: '2025-12-21T00:00:00Z', contextScrapedAt: '2025-12-21T00:00:00Z',
  });
  const row = db.prepare('SELECT external_post_id, payload_json FROM posts WHERE id = ?').get(r1.id);
  p = JSON.parse(row.payload_json);
  assert.equal(row.external_post_id, 'pfbidREAL1');
  assert.deepEqual(p.aliasIds, ['fb_oldA', 'fb_oldB', stableFbFallbackId({ caption: VENMO })]);
});

// ── MEDIUM: owner-gated repair (--apply), idempotent, ingest-consistent ────

const TIS = '‘Tis the season, following the sun. Love to you\nfrom the Heartland. ❤️ \n#kansas #autumn #monarch #gra... See more';

function seedDeliaPair() {
  const db = getDb();
  upsertAccount({ id: 'kh', name: 'Delia Marsh' });
  const ins = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, payload_json)
              VALUES ('kh','facebook','facebook',?,?,?,?,?, '{}')`);
  const a = Number(ins.run('fb_97cc88ff299b', 'facebook\u0000fb_97cc88ff299b', TIS, '2026-09-30T19:27:31.528Z', '2026-09-30T17:54:23Z').lastInsertRowid);
  const b = Number(ins.run('fb_ee4654cec388', 'facebook\u0000fb_ee4654cec388', TIS, '2026-10-01T16:00:31.390Z', '2026-10-07T16:00:51Z').lastInsertRowid);
  for (const t of ['2026-09-30T17:54:23.151Z', '2026-10-01T16:02:07.166Z', '2026-10-07T16:00:51.137Z']) upsertMetricPoint({ postId: a, capturedAt: t, likes: 30 });
  for (const t of ['2026-10-07T16:00:51.137Z', '2026-10-12T16:00:00.000Z']) upsertMetricPoint({ postId: b, capturedAt: t, likes: 34 });
  db.prepare(`INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id, text, captured_at)
              VALUES ('kh','facebook','facebook',?, 'c1', 'fb_ee4654cec388', 'lovely', '2026-10-12T16:00:00Z')`).run(b);
  return { a, b };
}

test('repair --apply: moves points and children, soft-deletes the loser, logs, records aliasIds', async () => {
  freshDb();
  const { a, b } = seedDeliaPair();
  const db = getDb();
  const { buildFbDuplicateReport, applyFbDuplicateRepair } = await import('../scripts/fb-duplicate-posts-report.mjs');
  const rep = buildFbDuplicateReport(db, { accountId: 'kh' });
  assert.equal(rep.groups, 1);
  const res = applyFbDuplicateRepair(db, rep, { now: '2026-10-12T20:00:00.000Z' });
  assert.deepEqual(res, { groupsApplied: 1, groupsSkipped: 0, postsSoftDeleted: 1, pointsMoved: 1, pointsLeftOnLoser: 1, childRowsMoved: 1 });
  assert.equal(db.prepare('SELECT deleted_at FROM posts WHERE id = ?').get(b).deleted_at, '2026-10-12T20:00:00.000Z');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?').get(a).n, 4, '3 own + 1 moved; the double-counted one stays behind');
  assert.equal(db.prepare('SELECT post_id FROM comments WHERE external_comment_id = ?').get('c1').post_id, a);
  assert.deepEqual(JSON.parse(db.prepare('SELECT payload_json FROM posts WHERE id = ?').get(a).payload_json).aliasIds, ['fb_ee4654cec388']);
  const logged = db.prepare("SELECT table_name, column_name FROM data_change_log WHERE change = 'u9_fb_duplicate_posts' ORDER BY table_name, column_name").all();
  assert.deepEqual(logged.map((r) => `${r.table_name}.${r.column_name}`).sort(),
    ['comments.post_id', 'post_metric_points.post_id', 'posts.deleted_at', 'posts.payload_json.aliasIds']);
});

test('repair --apply is idempotent: a second run finds nothing and changes nothing', async () => {
  freshDb();
  seedDeliaPair();
  const db = getDb();
  const { buildFbDuplicateReport, applyFbDuplicateRepair } = await import('../scripts/fb-duplicate-posts-report.mjs');
  applyFbDuplicateRepair(db, buildFbDuplicateReport(db, { accountId: 'kh' }));
  const snap = () => JSON.stringify([
    db.prepare('SELECT * FROM posts ORDER BY id').all(),
    db.prepare('SELECT id, post_id FROM post_metric_points ORDER BY id').all(),
    db.prepare('SELECT COUNT(*) AS n FROM data_change_log').get(),
  ]);
  const before = snap();
  const rep2 = buildFbDuplicateReport(db, { accountId: 'kh' });
  assert.equal(rep2.groups, 0);
  const res2 = applyFbDuplicateRepair(db, rep2);
  assert.equal(res2.groupsApplied, 0);
  assert.equal(snap(), before);
});

test('repair survivor = the row ingest merges into: later sweeps (new stable id, or the loser id) never revive the loser', async () => {
  freshDb();
  const { a, b } = seedDeliaPair();
  const db = getDb();
  const { buildFbDuplicateReport, applyFbDuplicateRepair } = await import('../scripts/fb-duplicate-posts-report.mjs');
  applyFbDuplicateRepair(db, buildFbDuplicateReport(db, { accountId: 'kh' }));
  // (1) the post re-swept with the NEW stable id
  const r1 = sweep('kh', { caption: TIS }, '2026-10-02T05:00:00.000Z', '2026-10-13T16:00:00Z');
  assert.equal(r1.id, a);
  // (2) a stale sweep that still carries the LOSER's id
  const r2 = upsertPost({
    accountId: 'kh', platformKey: 'facebook', basePlatform: 'facebook',
    post: { id: 'fb_ee4654cec388', caption: TIS, date: '2026-10-01T16:00:31.390Z' },
    indexedAt: '2026-10-14T16:00:00Z', contextScrapedAt: '2026-10-14T16:00:00Z',
  });
  assert.equal(r2.id, a, 'routed to the survivor through aliasIds');
  upsertMetricPoint({ postId: r2.id, capturedAt: '2026-10-14T16:00:00Z', likes: 40 });
  assert.ok(db.prepare('SELECT deleted_at FROM posts WHERE id = ?').get(b).deleted_at, 'loser stays deleted');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = 'kh' AND deleted_at IS NULL").get().n, 1);
  assert.ok(JSON.parse(db.prepare('SELECT payload_json FROM posts WHERE id = ?').get(a).payload_json).aliasIds.includes('fb_ee4654cec388'));
});

test('repair refuses without a matching backup', async () => {
  freshDb();
  seedDeliaPair();
  const db = getDb();
  const { assertBackupMatches } = await import('../scripts/fb-duplicate-posts-report.mjs');
  assert.throws(() => assertBackupMatches(db, path.join(TEST_BASE, 'nope.sqlite')), /does not exist/);
  const bak = path.join(TEST_BASE, `bak-${_n}.sqlite`);
  db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  assert.doesNotThrow(() => assertBackupMatches(db, bak));
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, indexed_at, payload_json)
              VALUES ('kh','facebook','facebook','fb_new',?,'2026-10-12T00:00:00Z','{}')`).run('facebook\u0000fb_new');
  assert.throws(() => assertBackupMatches(db, bak), /does not match/);
});

// ── Fixture replay: no stored row may combine posts > 3 days apart ─────────

const FIXTURE = path.join(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
test('fixture replay (read-only source): stable ids + id guard never fold posts more than 3 days apart into one row', { skip: !fs.existsSync(FIXTURE) }, () => {
  const { DatabaseSync } = require('node:sqlite');
  const { pathToFileURL } = require('url');
  const src = new DatabaseSync(`${pathToFileURL(FIXTURE).href}?immutable=1`);
  let rows;
  try {
    rows = src.prepare(`SELECT id, account_id, external_post_id, caption, published_at, indexed_at, payload_json
                          FROM posts WHERE base_platform = 'facebook' AND deleted_at IS NULL AND published_at IS NOT NULL
                         ORDER BY indexed_at, id`).all();
  } finally {
    src.close();
  }
  freshDb();
  const accounts = [...new Set(rows.map((r) => r.account_id))];
  for (const acc of accounts) upsertAccount({ id: acc, name: acc });
  const landed = new Map(); // stored row id → [published_at of each source row]
  for (const r of rows) {
    let cover = '';
    try { const p = JSON.parse(r.payload_json); cover = p.cover || p.cover_url || p.thumbnail_url || ''; } catch (_) {}
    const id = isRealFbId(r.external_post_id) || String(r.external_post_id).startsWith('wb')
      ? r.external_post_id
      : _stableFbFallbackIdFor({ caption: r.caption, cover }, r.published_at, new Set());
    const res = upsertPost({
      accountId: r.account_id, platformKey: 'facebook', basePlatform: 'facebook',
      post: { id, caption: r.caption, cover, date: r.published_at },
      indexedAt: r.indexed_at, contextScrapedAt: r.indexed_at,
    });
    if (!landed.has(res.id)) landed.set(res.id, []);
    landed.get(res.id).push(Date.parse(r.published_at));
  }
  const wide = [...landed.values()].filter((ts) => (Math.max(...ts) - Math.min(...ts)) > DUP_WINDOW_DAYS * 86_400_000);
  assert.equal(wide.length, 0, `${wide.length} stored rows combine posts more than ${DUP_WINDOW_DAYS} days apart`);
  assert.ok(landed.size < rows.length, 'the replay still collapses stored duplicates');
  // U9 r3: no live row's stored date drifted more than 3 days from any source
  // post it holds (a merge never drags a post's date across the window).
  const getPub = getDb().prepare('SELECT published_at FROM posts WHERE id = ?');
  const moved = [];
  for (const [rowId, ts] of landed) {
    const t = Date.parse(getPub.get(rowId).published_at);
    if (ts.some((s) => Math.abs(s - t) > DUP_WINDOW_DAYS * 86_400_000)) moved.push(rowId);
  }
  assert.equal(moved.length, 0, `${moved.length} rows' published_at moved more than ${DUP_WINDOW_DAYS} days`);
});
