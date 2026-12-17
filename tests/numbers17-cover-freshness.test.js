'use strict';

// numbers-17 — owner report 2026-10-12 "a lot of the covers also don't show".
// Signed IG/FB (oe=) and TikTok (x-expires=) cover links die 1-5 days after a
// sweep; the image path is stable across re-signs. Pins:
//   1. the pure helpers (expiry, freshest-wins, stable identity, YouTube hq);
//   2. ingest keeps the freshest cover and never lets a cover-less sweep erase one;
//   3. the post-history read model falls back to a fresher snapshot copy for
//      missing/expired covers only, never touching a live link;
//   4. the media:cover proxy reuses a same-image cache, skips doomed fetches
//      of expired links, and tries hqdefault only after maxres 404s.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'numbers17-covers-'));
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
} catch (_) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const {
  coverExpiryMs, isCoverExpired, pickFresherCover, stableCoverId, youtubeHqFallback,
} = require('../electron/v2/db/helpers/cover-freshness');
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const { _freshenCoverRows } = require('../electron/v2/read-models/post-history-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = Date.parse('2026-10-12T19:00:00Z');
const hex = (ms) => Math.floor(ms / 1000).toString(16).toUpperCase();
const DAY = 86400000;
const IG_PATH = '/v/t51.82787-15/805681438_17459694280961533_7816240438091363120_n.jpg';
const ig = (shard, expMs) => `https://scontent-dfw${shard}-1.cdninstagram.com${IG_PATH}?stp=dst-jpg_e15&oh=00_x&oe=${hex(expMs)}`;
const TT_PATH = '/tos-useast8-p-0068-tx2/owLnby~tplv-tiktokx-cropcenter-q:300:400:q70.jpeg';
const tt = (n, expMs) => `https://p${n}-common-sign.tiktokcdn-us.com${TT_PATH}?dr=8596&x-expires=${Math.floor(expMs / 1000)}&x-signature=abc`;

// ── 1. pure helpers ─────────────────────────────────────────────────────────
test('expiry is read from oe= (hex) and x-expires= (decimal); others carry none', () => {
  assert.equal(coverExpiryMs(ig(6, NOW + DAY)), Math.floor((NOW + DAY) / 1000) * 1000);
  assert.equal(coverExpiryMs(tt(19, NOW - DAY)), Math.floor((NOW - DAY) / 1000) * 1000);
  assert.equal(coverExpiryMs('https://i.ytimg.com/vi/bm4yqHabpNF/maxresdefault.jpg'), null);
  assert.equal(coverExpiryMs('not a url'), null);
  assert.equal(isCoverExpired(ig(6, NOW - 1000), NOW), true);
  assert.equal(isCoverExpired(ig(6, NOW + DAY), NOW), false);
  assert.equal(isCoverExpired('https://i.ytimg.com/vi/x123456/hqdefault.jpg', NOW), false, 'no expiry = never "expired"');
});

test('pickFresherCover: later expiry wins, a missing incoming never erases', () => {
  const old = ig(5, NOW - 3 * DAY);
  const fresh = ig(6, NOW + 4 * DAY);
  assert.equal(pickFresherCover(fresh, old), fresh);
  assert.equal(pickFresherCover(old, fresh), fresh, 're-ingesting an old file cannot roll back a fresh link');
  assert.equal(pickFresherCover(null, old), old, 'a cover-less sweep keeps the stored cover');
  assert.equal(pickFresherCover('', null), null);
  assert.equal(pickFresherCover('https://a.example/x.jpg', 'https://a.example/y.jpg'), 'https://a.example/x.jpg', 'no expiries: newest sweep wins as before');
});

test('stableCoverId ignores host shard and signature for signed CDNs only', () => {
  assert.equal(stableCoverId(ig(5, NOW)), stableCoverId(ig(6, NOW + 9 * DAY)));
  assert.equal(stableCoverId(tt(16, NOW)), stableCoverId(tt(19, NOW + DAY)));
  assert.notEqual(stableCoverId(ig(5, NOW)), stableCoverId(tt(16, NOW)));
  assert.equal(stableCoverId('https://i.ytimg.com/vi/bm4yqHabpNF/maxresdefault.jpg'), null);
  assert.equal(stableCoverId('https://evil.example/fbcdn.net/x.jpg'), null);
});

test('youtubeHqFallback maps maxresdefault to hqdefault and nothing else', () => {
  assert.equal(youtubeHqFallback('https://i.ytimg.com/vi/bm4yqHabpNF/maxresdefault.jpg'),
    'https://i.ytimg.com/vi/bm4yqHabpNF/hqdefault.jpg');
  assert.equal(youtubeHqFallback('https://i.ytimg.com/vi/bm4yqHabpNF/hqdefault.jpg'), null);
  assert.equal(youtubeHqFallback('https://example.com/vi/bm4yqHabpNF/maxresdefault.jpg'), null);
});

// ── 2. ingest ───────────────────────────────────────────────────────────────
function freshDb(name) {
  closeDatabase();
  return bootstrap(path.join(TEST_BASE, `${name}.sqlite`));
}
const storedCover = (acc, pk, id) => {
  const row = getDb().prepare('SELECT payload_json FROM posts WHERE account_id = ? AND platform_key = ? AND external_post_id = ?').get(acc, pk, id);
  return row ? JSON.parse(row.payload_json).cover : undefined;
};

test('ingest: newest sweep refreshes the cover; a cover-less or older sweep cannot erase or roll it back', () => {
  freshDb('ingest');
  upsertAccount({ id: 'n17-a', name: 'Artist' });
  const base = { id: 'NCQIrbYqTR0', caption: 'singing on the voice', date: '2026-09-15T12:00:00Z', likes: 1 };
  const w1 = ig(5, NOW - 2 * DAY);
  const w2 = ig(6, NOW + 4 * DAY);
  upsertPost({ accountId: 'n17-a', platformKey: 'instagram', basePlatform: 'instagram', post: { ...base, cover: w1 } });
  assert.equal(storedCover('n17-a', 'instagram', base.id), w1);
  upsertPost({ accountId: 'n17-a', platformKey: 'instagram', basePlatform: 'instagram', post: { ...base, cover: w2 } });
  assert.equal(storedCover('n17-a', 'instagram', base.id), w2, 'fresher sweep wins');
  upsertPost({ accountId: 'n17-a', platformKey: 'instagram', basePlatform: 'instagram', post: { ...base } });
  assert.equal(storedCover('n17-a', 'instagram', base.id), w2, 'a sweep without a cover keeps it');
  upsertPost({ accountId: 'n17-a', platformKey: 'instagram', basePlatform: 'instagram', post: { ...base, cover: w1 } });
  assert.equal(storedCover('n17-a', 'instagram', base.id), w2, 'an older file cannot roll it back');
  upsertPost({ accountId: 'n17-a', platformKey: 'tiktok', basePlatform: 'tiktok', post: { id: '7688', caption: 'take on me', date: '2026-09-22T00:00:00Z', thumbnail_url: tt(19, NOW + DAY) } });
  assert.equal(storedCover('n17-a', 'tiktok', '7688'), tt(19, NOW + DAY), 'stored under the one key read models read');
});

// ── 3. read-side fallback ───────────────────────────────────────────────────
test('read model: missing/expired covers take the freshest snapshot copy; live ones are untouched', () => {
  freshDb('read');
  upsertAccount({ id: 'n17-b', name: 'Artist' });
  const db = getDb();
  const ins = db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, payload_json)
                          VALUES ('n17-b', 'instagram', 'instagram', ?, ?, ?)`);
  ins.run('2026-10-05', '2026-10-05T19:00:00Z', JSON.stringify({ recent_posts: [{ id: 'A', cover: ig(5, NOW - 2 * DAY) }, { id: 'C', cover: ig(5, NOW + 1 * DAY) }] }));
  ins.run('2026-10-12', '2026-10-12T17:00:00Z', JSON.stringify({ recent_posts: [{ id: 'A', cover: ig(6, NOW + 5 * DAY) }, { id: 'B', cover: ig(6, NOW + 5 * DAY) }, { id: 'C', cover: ig(6, NOW + 9 * DAY) }] }));
  ins.run('2026-10-11', '2026-10-11T17:00:00Z', 'not json');
  const liveYt = 'https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg';
  const rows = [
    { platform_key: 'instagram', external_post_id: 'A', cover_url: ig(5, NOW - 6 * DAY) }, // expired -> refreshed
    { platform_key: 'instagram', external_post_id: 'B', cover_url: null },                 // missing -> filled
    { platform_key: 'instagram', external_post_id: 'C', cover_url: ig(5, NOW + 1 * DAY) },  // live -> untouched
    { platform_key: 'instagram', external_post_id: 'Z', cover_url: ig(5, NOW - 6 * DAY) }, // no fresher copy -> as stored
    { platform_key: 'youtube_2', external_post_id: 'Y', cover_url: liveYt },
  ];
  const stored = rows.map((r) => r.cover_url);
  _freshenCoverRows(db, 'n17-b', rows, NOW);
  assert.equal(rows[0].cover_url, ig(6, NOW + 5 * DAY));
  assert.equal(rows[1].cover_url, ig(6, NOW + 5 * DAY));
  assert.equal(rows[2].cover_url, stored[2], 'a live link is never swapped (no extra fetch)');
  assert.equal(rows[3].cover_url, stored[3], 'no link is invented');
  assert.equal(rows[4].cover_url, liveYt);
});

// ── 4. media:cover proxy (source shape; the handler needs a live Electron) ──
test('media:cover: alias reuse, then expired skip, both before any fetch; hq only after a 404', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const start = src.indexOf('ipcMain.handle(CHANNELS.MEDIA.COVER');
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf('COMMENTS.LOAD_PLATFORM', start));
  const iAlias = body.indexOf('_coverFromAlias(url, key)');
  const iExpired = body.indexOf('coverFreshness.isCoverExpired(url)');
  const iFetch = body.indexOf('await guardedCoverFetch(url');
  const iHq = body.indexOf('coverFreshness.youtubeHqFallback(url)');
  assert.ok(iAlias > 0 && iExpired > iAlias && iFetch > iExpired, 'disk alias, then expired skip, then the one fetch');
  assert.match(body, /res\.status === 404 \? coverFreshness\.youtubeHqFallback\(url\) : null/, 'hq is tried only after maxres 404');
  assert.ok(iHq > iFetch);
  assert.match(src, /fs\.linkSync\(from, to\)/, 'aliases are hard links (no duplicated bytes)');
});
