'use strict';

// perf U3 — the app's route cache holds every sidebar destination, bounded in
// total; the session cover cache answers a revisit without a media:cover
// round-trip; the settle paint no longer waits for the marker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const APP_JS = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'), 'utf8');
const page = (s) => `<div class="page">${s}</div>`;

let M;
test.before(async () => { M = await import(url('core/route-cache.js')); });

test('the app cache holds all 12 sidebar destinations for one artist', () => {
  assert.equal(M.ROUTE_CACHE_DESTINATIONS, 12);
  const cache = M.createRouteCache({ max: M.ROUTE_CACHE_DESTINATIONS, totalBytes: M.ROUTE_CACHE_TOTAL_BYTES });
  const routes = ['today', 'explore-a', 'music', 'content', 'explore-r', 'event-calendar', 'files', 'connections', 'status', 'settings', 'roster', 'journal'];
  for (const r of routes) cache.set(M.routeCacheKey({ activeArtistId: 'A', route: r }), 'A', page(r));
  assert.equal(cache.size, 12);
  for (const r of routes) assert.equal(cache.get(M.routeCacheKey({ activeArtistId: 'A', route: r }), 'A'), page(r));
});

test('total bytes bound evicts least recent first and keeps the newest', () => {
  const cache = M.createRouteCache({ max: 12, totalBytes: 1000 });
  const k = (r) => M.routeCacheKey({ activeArtistId: 'A', route: r });
  cache.set(k('a'), 'A', page('x'.repeat(400)));
  cache.set(k('b'), 'A', page('y'.repeat(400)));
  cache.set(k('c'), 'A', page('z'.repeat(400)));
  assert.equal(cache.get(k('a'), 'A'), null, 'oldest evicted past the byte bound');
  assert.ok(cache.get(k('c'), 'A'));
  assert.ok(cache.bytes <= 1000);
});

test('the never-cross-artist rule is unchanged on the app instance', () => {
  const kA = M.routeCacheKey({ activeArtistId: 'A', route: 'today' });
  M.routeCache.clear();
  M.routeCache.set(kA, 'A', page('Elias today'));
  assert.equal(M.routeCache.get(kA, 'B'), null);
  assert.equal(M.routeCache.size, 0);
  M.routeCache.clear();
});

test('session cover cache: a remembered cover is served without the IPC', () => {
  const start = APP_JS.indexOf('function ensureCovers(urls)');
  const body = APP_JS.slice(start, APP_JS.indexOf('\n}\n', start));
  const remembered = body.indexOf('const remembered = _coverSessionGet(url);');
  const ipc = body.indexOf('window.api.media.cover(url)');
  assert.ok(remembered > -1 && ipc > remembered, 'the session is consulted before the proxy');
  assert.match(body, /if \(remembered\) \{ state\.mediaCache\[url\] = remembered; continue; \}/);
  assert.match(body, /_coverSessionSet\(url, resolved \|\| 'error'\);/);
  // One screen fits: Content alone draws ~235 covers.
  const cap = Number((APP_JS.match(/const MEDIA_CACHE_CAP = (\d+);/) || [])[1]);
  assert.ok(cap >= 1000, `MEDIA_CACHE_CAP ${cap} holds more than one screen`);
  assert.match(APP_JS, /const COVER_ERROR_RETRY_MS = 10 \* 60 \* 1000;/, 'a failed fetch is retried later, not never');
});

test('the settle paint commits as soon as the load lands', () => {
  assert.match(APP_JS, /function renderAfterLiquidTravel\(\) \{\s*render\(\);\s*return Promise\.resolve\(\);\s*\}/);
});
