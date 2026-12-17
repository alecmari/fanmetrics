'use strict';

// U9 (numbers-17, 2026-10-12): Facebook posts without a permalink got a new
// external id every sweep because the fallback id hashed a relative-date-
// resolved day. Real case (fixture-20261012, Delia Marsh): "‘Tis the season…"
// stored as posts 1674 (fb_97cc88ff299b, 2026-09-30) and 1688
// (fb_ee4654cec388, 2026-10-01). These tests pin:
//   - the stable fallback id (caption core, then media identity, then legacy)
//   - the write path's ±3-day window for strong captions (±1 for weak ones)
//   - the merge never throwing on a signature already held by another row
//   - the read-only duplicate report + dry-run plan

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-fb-stable-id-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost, upsertMetricPoint } = require('../electron/v2/write-models/posts');
const {
  stableFbFallbackId, mediaIdentity, captionCore, groupFbDuplicateRows, buildFbDedupSignature,
} = require('../electron/v2/db/helpers/fb-post-dedup');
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

// Real captions from fixture-20261012 (posts 1674/1688 and 1677).
const TIS = '‘Tis the season, following the sun. Love to you\nfrom the Heartland. ❤️ \n#kansas #autumn #monarch #gra... See more';
const ONE_OF = 'One of the things I love to do is give workshops\n& masterclasses with students of all ages and\nyesterday I had a ball with the Bethe... See more';
const COVER_A1 = 'https://scontent-dfw5-2.xx.fbcdn.net/v/t51.82787-15/831721253_18250232978657114_7800130799208683394_n.jpg?stp=c0.5000x0.3300f_dst-webp&_nc_gid=v52uxmOcX6tGVhpm20Y_dg&oh=00_AQOI&oe=6AC9BF56';
const COVER_A2 = 'https://scontent-dfw5-1.xx.fbcdn.net/v/t51.82787-15/831721253_18250232978657114_7800130799208683394_n.jpg?stp=dst-jpg&_nc_gid=ZZZ&oh=00_XYZ&oe=6AD00000';
const COVER_YT = 'https://external-dfw5-2.xx.fbcdn.net/emg1/v/t13/559965667565011369?url=https%3A%2F%2Fi.ytimg.com%2Fvi%2FQxcF65jrFLl%2Fmaxresdefault.jpg&fb_obo=1&oh=06_Q3&oe=6AC5EB81';

// ── stable fallback id ─────────────────────────────────────────────────────

test('stable id: the same long caption gets the same id whatever day it resolved to (Delia 1674 vs 1688)', () => {
  const a = stableFbFallbackId({ caption: TIS, isoDate: '2026-09-30T19:27:31.528Z' });
  const b = stableFbFallbackId({ caption: TIS, isoDate: '2026-10-01T16:00:31.390Z' });
  assert.equal(a, b);
  assert.match(a, /^fb_[0-9a-f]{12}$/);
  // and the 10-07 vs 10-12 sweeps of "One of the things…" (10-04 vs 10-03)
  assert.equal(
    stableFbFallbackId({ caption: ONE_OF, isoDate: '2026-10-04T16:00:31.387Z' }),
    stableFbFallbackId({ caption: ONE_OF, isoDate: '2026-10-03T05:00:00.000Z' }),
  );
});

test('stable id: the "See more" tail and a later truncation point do not change the id', () => {
  const full = 'One of the things I love to do is give workshops & masterclasses with students of all ages and yesterday I had a ball with the Bethel kids';
  assert.equal(stableFbFallbackId({ caption: ONE_OF }), stableFbFallbackId({ caption: full }));
  assert.equal(captionCore(TIS), captionCore(TIS.replace('... See more', '')));
});

test('stable id: different long captions get different ids', () => {
  assert.notEqual(stableFbFallbackId({ caption: TIS }), stableFbFallbackId({ caption: ONE_OF }));
});

test('stable id: short caption keys on media identity, ignoring per-request signing params', () => {
  assert.equal(mediaIdentity(COVER_A1), mediaIdentity(COVER_A2));
  assert.equal(mediaIdentity(COVER_YT), 'i.ytimg.com/vi/QxcF65jrFLl/maxresdefault.jpg');
  const a = stableFbFallbackId({ caption: 'Sat, Aug 22', cover: COVER_A1, isoDate: '2026-08-13T05:00:00.000Z' });
  const b = stableFbFallbackId({ caption: 'Sat, Aug 22', cover: COVER_A2, isoDate: '2026-08-14T05:00:00.000Z' });
  assert.equal(a, b);
  const c = stableFbFallbackId({ caption: 'Sat, Aug 22', cover: COVER_YT, isoDate: '2026-08-13T05:00:00.000Z' });
  assert.notEqual(a, c, 'different media → different post');
});

test('stable id: short caption with no media keeps the legacy (day:caption) id byte-for-byte', () => {
  const legacy = `fb_${crypto.createHash('sha1').update('2026-08-13:Sat, Aug 22').digest('hex').slice(0, 12)}`;
  assert.equal(stableFbFallbackId({ caption: 'Sat, Aug 22', isoDate: '2026-08-13T05:00:00.000Z' }), legacy);
});

test('stable id: two different posts in ONE extraction that share a caption core get distinct ids', () => {
  const seen = new Set();
  const a = _stableFbFallbackIdFor({ caption: TIS, cover: COVER_A1 }, '2026-09-30T05:00:00.000Z', seen);
  const b = _stableFbFallbackIdFor({ caption: TIS, cover: COVER_YT }, '2026-09-23T05:00:00.000Z', seen);
  assert.notEqual(a, b);
  // The first one is the plain stable id, so re-sweeps still land on it.
  assert.equal(a, stableFbFallbackId({ caption: TIS }));
});

// ── write path ─────────────────────────────────────────────────────────────

function fb(accountId, post, scrapedAt) {
  return upsertPost({ accountId, platformKey: 'facebook', basePlatform: 'facebook', post, indexedAt: scrapedAt, contextScrapedAt: scrapedAt });
}

test('write path: Delia replay — old drifting ids, new stable id: one row, original id kept, points on one row', () => {
  freshDb();
  upsertAccount({ id: 'kh', name: 'Delia Marsh' });
  const r1 = fb('kh', { id: 'fb_97cc88ff299b', caption: TIS, date: '2026-09-30T19:27:31.528Z', likes: 9 }, '2026-09-30T17:54:23.192Z');
  upsertMetricPoint({ postId: r1.id, capturedAt: '2026-09-30T17:54:23.192Z', likes: 9 });
  const r2 = fb('kh', { id: 'fb_ee4654cec388', caption: TIS, date: '2026-10-01T16:00:31.390Z', likes: 34 }, '2026-10-07T16:00:51.137Z');
  upsertMetricPoint({ postId: r2.id, capturedAt: '2026-10-07T16:00:51.137Z', likes: 34 });
  const stable = stableFbFallbackId({ caption: TIS });
  const r3 = fb('kh', { id: stable, caption: TIS, date: '2026-10-03T05:00:00.000Z', likes: 36 }, '2026-10-12T16:00:00.000Z');
  assert.equal(r2.id, r1.id);
  assert.equal(r3.id, r1.id);
  const rows = getDb().prepare("SELECT id, external_post_id FROM posts WHERE account_id='kh' AND deleted_at IS NULL").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].external_post_id, 'fb_97cc88ff299b', 'the original id stays resolvable');
  const pts = getDb().prepare('SELECT COUNT(*) AS n FROM post_metric_points WHERE post_id = ?').get(r1.id).n;
  assert.equal(pts, 2);
});

test('write path: strong caption up to 3 days apart (two fallback ids) → one row', () => {
  freshDb();
  upsertAccount({ id: 'a3', name: 'Three days' });
  const r1 = fb('a3', { id: 'fb_aaaaaaaaaaaa', caption: ONE_OF, date: '2026-10-04T16:00:31.387Z' }, '2026-10-07T16:00:00Z');
  const r2 = fb('a3', { id: 'fb_bbbbbbbbbbbb', caption: ONE_OF, date: '2026-10-01T17:00:00.000Z' }, '2026-10-12T16:00:00Z');
  assert.equal(r2.id, r1.id);
});

// U9 r3: the 3-day line is drawn on exact timestamps everywhere (id guard,
// merge scan, repair grouping). 3.46 days apart is a different post even
// though it is only 3 calendar days.
test('write path: strong caption 3.46 days apart (3 calendar days) → two rows', () => {
  freshDb();
  upsertAccount({ id: 'a4', name: 'Over three days' });
  const r1 = fb('a4', { id: 'fb_aaaaaaaaaaaa', caption: ONE_OF, date: '2026-10-04T16:00:31.387Z' }, '2026-10-07T16:00:00Z');
  const r2 = fb('a4', { id: 'fb_bbbbbbbbbbbb', caption: ONE_OF, date: '2026-10-01T05:00:00.000Z' }, '2026-10-12T16:00:00Z');
  assert.notEqual(r2.id, r1.id);
});

test('write path: weak caption (a repeated name) 2 days apart stays two rows', () => {
  freshDb();
  upsertAccount({ id: 'mc', name: 'Elias' });
  const r1 = fb('mc', { id: 'fb_111111111111', caption: 'Elias Thorne III', date: '2025-11-05T06:00:00.000Z' }, '2025-11-10T00:00:00Z');
  const r2 = fb('mc', { id: 'fb_222222222222', caption: 'Elias Thorne III', date: '2025-11-07T06:00:00.000Z' }, '2025-11-10T00:00:00Z');
  assert.notEqual(r1.id, r2.id);
});

test('write path: two REAL ids, same strong caption, 2 days apart → still two rows', () => {
  freshDb();
  upsertAccount({ id: 'rr', name: 'Real' });
  const r1 = fb('rr', { id: 'pfbidAAA', caption: TIS, date: '2026-09-30T05:00:00.000Z', url: 'https://facebook.com/x/posts/pfbidAAA' }, '2026-10-01T00:00:00Z');
  const r2 = fb('rr', { id: 'pfbidBBB', caption: TIS, date: '2026-10-02T05:00:00.000Z', url: 'https://facebook.com/x/posts/pfbidBBB' }, '2026-10-03T00:00:00Z');
  assert.notEqual(r1.id, r2.id);
});

test('write path: merging into a row whose signature is held by a soft-deleted twin does not throw', () => {
  freshDb();
  upsertAccount({ id: 'sd', name: 'Soft' });
  const db = getDb();
  const sig = buildFbDedupSignature({ accountId: 'sd', basePlatform: 'facebook', publishedAt: '2026-10-04T05:00:00.000Z', caption: TIS });
  const ins = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, deleted_at, payload_json)
              VALUES ('sd','facebook','facebook',?,?,?,?,?,?, '{}')`);
  // A: live legacy id-keyed row, 3 days earlier (reachable only by the wider window).
  const a = ins.run('fb_legacyAAAAA', 'facebook\u0000fb_legacyAAAAA', TIS, '2026-10-01T05:00:00.000Z', '2026-10-01T06:00:00Z', null).lastInsertRowid;
  // B: soft-deleted row already holding the signature the incoming post computes.
  ins.run('fb_removedBBBB', sig, TIS, '2026-10-04T05:00:00.000Z', '2026-10-04T06:00:00Z', '2026-10-05T00:00:00Z');
  let r;
  assert.doesNotThrow(() => { r = fb('sd', { id: 'fb_incomingCCC', caption: TIS, date: '2026-10-04T05:00:00.000Z' }, '2026-10-06T06:00:00Z'); });
  assert.equal(r.id, Number(a), 'merged into the live row');
  assert.equal(db.prepare('SELECT deleted_at FROM posts WHERE canonical_key = ?').get(sig).deleted_at, '2026-10-05T00:00:00Z', 'removed twin untouched');
});

// ── stored-duplicate grouping + report ─────────────────────────────────────

test('grouping: fixture-shaped Delia rows group; real⇄real and 4-day chains do not', () => {
  const acc = '5e92973e-6893-41d2-92bf-581659f7343e';
  const rows = [
    { id: 1674, account_id: acc, base_platform: 'facebook', external_post_id: 'fb_97cc88ff299b', caption: TIS, published_at: '2026-09-30T19:27:31.528Z' },
    { id: 1688, account_id: acc, base_platform: 'facebook', external_post_id: 'fb_ee4654cec388', caption: TIS, published_at: '2026-10-01T16:00:31.390Z' },
    { id: 1607, account_id: acc, base_platform: 'facebook', external_post_id: 'fb_9567a731df0b', caption: 'Have a good weekend, everybody. Love to you\nfrom the Heartland. ❤', published_at: '2026-09-04T05:00:00.000Z' },
    { id: 1689, account_id: acc, base_platform: 'facebook', external_post_id: 'fb_fbcfe22d5b6c', caption: 'Have a good weekend, everybody. Love to you\nfrom the Heartland. ❤', published_at: '2026-09-04T05:00:00.000Z' },
    { id: 1, account_id: acc, base_platform: 'facebook', external_post_id: 'pfbidX', caption: ONE_OF, published_at: '2026-10-01T05:00:00.000Z' },
    { id: 2, account_id: acc, base_platform: 'facebook', external_post_id: 'pfbidY', caption: ONE_OF, published_at: '2026-10-02T05:00:00.000Z' },
    { id: 10, account_id: 'm', base_platform: 'facebook', external_post_id: 'fb_a', caption: 'Weekly gratitude post from the whole band', published_at: '2025-11-01T06:00:00.000Z' },
    { id: 11, account_id: 'm', base_platform: 'facebook', external_post_id: 'fb_b', caption: 'Weekly gratitude post from the whole band', published_at: '2025-11-05T06:00:00.000Z' },
  ];
  const groups = groupFbDuplicateRows(rows);
  const ids = groups.map((g) => g.rows.map((r) => r.id).sort((a, b) => a - b).join(','));
  assert.deepEqual(ids.sort(), ['1607,1689', '1674,1688']);
});

test('report: read-only dry run counts groups, moves and double-counted points, and never writes', async () => {
  freshDb();
  upsertAccount({ id: 'rp', name: 'Report' });
  const db = getDb();
  const ins = db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, payload_json)
              VALUES ('rp','facebook','facebook',?,?,?,?,?, '{}')`);
  const a = ins.run('fb_97cc88ff299b', 'k1', TIS, '2026-09-30T19:27:31.528Z', '2026-09-30T17:54:23Z').lastInsertRowid;
  const b = ins.run('fb_ee4654cec388', 'k2', TIS, '2026-10-01T16:00:31.390Z', '2026-10-07T16:00:51Z').lastInsertRowid;
  for (const t of ['2026-09-30T17:54:23.151Z', '2026-10-01T16:02:07.166Z', '2026-10-07T16:00:51.137Z']) upsertMetricPoint({ postId: Number(a), capturedAt: t, likes: 30 });
  for (const t of ['2026-10-07T16:00:51.137Z', '2026-10-12T16:00:00.000Z']) upsertMetricPoint({ postId: Number(b), capturedAt: t, likes: 34 });
  const before = db.prepare('SELECT COUNT(*) AS n FROM post_metric_points').get().n;

  const { buildFbDuplicateReport } = await import('../scripts/fb-duplicate-posts-report.mjs');
  const report = buildFbDuplicateReport(db, { accountId: 'rp' });
  assert.equal(report.dryRun, true);
  assert.equal(report.groups, 1);
  assert.equal(report.excessRows, 1);
  const g = report.plan[0];
  assert.equal(g.survivor.postId, Number(a), 'more metric points → survivor');
  assert.equal(g.losers[0].postId, Number(b));
  assert.equal(g.losers[0].pointsCollidingWithSurvivor, 1, 'the 10-07 capture is on both rows (double-counted)');
  assert.equal(g.losers[0].pointsToMove, 1);
  assert.equal(g.confidence, 'high');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_metric_points').get().n, before, 'report wrote nothing');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id='rp' AND deleted_at IS NULL").get().n, 2);
});

const FIXTURE = path.join(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
test('report on the real fixture (read-only): finds the Delia "‘Tis the season" pair', { skip: !fs.existsSync(FIXTURE) }, async () => {
  const { DatabaseSync } = require('node:sqlite');
  const { pathToFileURL } = require('url');
  const db = new DatabaseSync(`${pathToFileURL(FIXTURE).href}?immutable=1`);
  try {
    const { buildFbDuplicateReport } = await import('../scripts/fb-duplicate-posts-report.mjs');
    const r = buildFbDuplicateReport(db, { accountId: '5e92973e-6893-41d2-92bf-581659f7343e' });
    const tis = r.plan.find((g) => g.captionCore.startsWith('tis the season'));
    assert.ok(tis, 'the ‘Tis the season pair is reported');
    const ids = [tis.survivor.externalPostId, ...tis.losers.map((l) => l.externalPostId)].sort();
    assert.deepEqual(ids, ['fb_97cc88ff299b', 'fb_ee4654cec388']);
  } finally {
    db.close();
  }
});
