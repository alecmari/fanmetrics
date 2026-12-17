'use strict';

// optimize-16 U23 — core/route-cache.js: instant screen switching. Cache
// keying, LRU eviction, strict artist isolation, placeholder refusal, and the
// navigation timing that shows the time-to-content win (fake clock).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

let createRouteCache; let routeCacheKey; let isPlaceholderHtml; let createNavTimer;
const ROUTE_CACHE_MAX = 4;

before(async () => {
  const M = await import('file://' + path.join(__dirname, '..', 'renderer', 'social', 'core', 'route-cache.js'));
  ({ createRouteCache, routeCacheKey, isPlaceholderHtml, createNavTimer } = M);
  assert.equal(M.ROUTE_CACHE_MAX, ROUTE_CACHE_MAX, 'the brief sizes the LRU at ~4 screens');
});

const ROOT = path.resolve(__dirname, '..');
const SKELETON = '<div class="sk-route" role="status" aria-label="Loading"><div class="sk-block"></div></div>';
const page = (s) => `<div class="page">${s}</div>`;

test('isPlaceholderHtml: the shared route skeleton and empty strings only', () => {
  assert.equal(isPlaceholderHtml(SKELETON), true);
  assert.equal(isPlaceholderHtml(''), true);
  assert.equal(isPlaceholderHtml(null), true);
  assert.equal(isPlaceholderHtml(page('Catalog')), false);
  assert.equal(isPlaceholderHtml('<div class="sk-routes-x">'), false);
});

test('routeCacheKey: artist first; section, detail id, persona and view discriminate', () => {
  const base = { activeArtistId: 'A', route: 'music', musicSection: 'catalog' };
  const k = routeCacheKey(base);
  assert.equal(JSON.parse(k)[0], 'A');
  assert.notEqual(routeCacheKey({ ...base, activeArtistId: 'B' }), k);
  assert.notEqual(routeCacheKey({ ...base, musicSection: 'pitching' }), k);
  const r1 = routeCacheKey({ ...base, musicSection: 'release', currentReleaseId: 'r1' });
  const r2 = routeCacheKey({ ...base, musicSection: 'release', currentReleaseId: 'r2' });
  assert.notEqual(r1, r2, 'two releases never share a remembered page');
  const c = { activeArtistId: 'A', route: 'content', contentSection: 'library' };
  assert.notEqual(routeCacheKey({ ...c, contentView: 'table' }), routeCacheKey({ ...c, contentView: 'posts' }));
  assert.notEqual(routeCacheKey({ ...c, selectedPersonaId: 'p1' }), routeCacheKey(c));
  assert.notEqual(
    routeCacheKey({ ...c, contentSection: 'post', contentPostId: 1 }),
    routeCacheKey({ ...c, contentSection: 'post', contentPostId: 2 }),
  );
  assert.equal(routeCacheKey({ route: 'music' }), null, 'no artist → no caching');
  assert.equal(routeCacheKey({ activeArtistId: 'A' }), null);
});

test('set refuses skeletons; get returns the settled page', () => {
  const cache = createRouteCache();
  const key = routeCacheKey({ activeArtistId: 'A', route: 'today' });
  assert.equal(cache.set(key, 'A', SKELETON), false);
  assert.equal(cache.get(key, 'A'), null);
  assert.equal(cache.set(key, 'A', page('today')), true);
  assert.equal(cache.get(key, 'A'), page('today'));
});

test(`LRU: holds ${ROUTE_CACHE_MAX}; the least recently used is evicted, get refreshes recency`, () => {
  const cache = createRouteCache({ max: 4 });
  const key = (r) => routeCacheKey({ activeArtistId: 'A', route: r });
  for (const r of ['today', 'music', 'content', 'explore']) cache.set(key(r), 'A', page(r));
  assert.equal(cache.size, 4);
  cache.get(key('today'), 'A'); // today becomes most recent
  cache.set(key('settings'), 'A', page('settings'));
  assert.equal(cache.size, 4);
  assert.equal(cache.get(key('music'), 'A'), null, 'music was least recent → evicted');
  assert.equal(cache.get(key('today'), 'A'), page('today'));
  assert.equal(cache.get(key('settings'), 'A'), page('settings'));
});

test('artist isolation: another artist never reads a page, and switching drops everything', () => {
  const cache = createRouteCache();
  const kA = routeCacheKey({ activeArtistId: 'A', route: 'music', musicSection: 'catalog' });
  cache.set(kA, 'A', page('Elias catalog'));
  // Even presented with A's exact key, B gets nothing — and the cache empties.
  assert.equal(cache.get(kA, 'B'), null);
  assert.equal(cache.size, 0);
  assert.equal(cache.artist, 'B');
  // Back on A: the old page is gone for good (never resurrected across a switch).
  assert.equal(cache.get(kA, 'A'), null);
  // A set under B cannot be read under A.
  const kB = routeCacheKey({ activeArtistId: 'B', route: 'today' });
  cache.set(kB, 'B', page('Delia today'));
  assert.equal(cache.get(kB, 'A'), null);
  assert.equal(cache.get(kB, null), null, 'no artist → nothing');
});

test('oversized pages are not remembered', () => {
  const cache = createRouteCache();
  const k = routeCacheKey({ activeArtistId: 'A', route: 'today' });
  assert.equal(cache.set(k, 'A', `<div>${'x'.repeat(1_600_000)}</div>`), false);
});

test('nav timing (fake clock): time-to-content before vs after the cache', () => {
  let t = 0;
  const marks = [];
  const perf = { mark: (n) => marks.push(n), measure: (n) => marks.push(n) };
  const timer = createNavTimer({ now: () => t, perf });

  // BEFORE: return to Music — first frame is the skeleton, content arrives
  // when the IPC load resolves (~140ms against the cloned real DB profile).
  timer.start('music');
  t = 16; timer.paint({ meaningful: false });
  t = 140; const before = timer.paint({ meaningful: true });
  assert.equal(before.ttfp, 16);
  assert.equal(before.ttc, 140);
  assert.equal(before.cached, false);

  // AFTER: the remembered page paints in the activation frame.
  t = 1000; timer.start('music');
  t = 1016; const after = timer.paint({ meaningful: true, cached: true });
  assert.equal(after.ttfp, 16);
  assert.equal(after.ttc, 16);
  assert.equal(after.cached, true);
  assert.ok(after.ttc < before.ttc);
  assert.ok(marks.includes('sa:nav:ttfp') && marks.includes('sa:nav:ttc'));
  assert.equal(timer.active, false);
});

test('app.js wiring: stale paint is non-interactive and the markup never carries the stale flag', () => {
  const src = readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8');
  assert.match(src, /routeCache\.get\(_routeKey, state\.activeArtistId\)/);
  assert.match(src, /routeCache\.set\(_routeKey, state\.activeArtistId, _freshBodyHtml\)/);
  assert.match(src, /isPlaceholderHtml\(_freshBodyHtml\)/);
  assert.match(src, /setAttribute\('data-stale', ''\)/);
  // The route host markup template itself never includes data-stale.
  const hostTpl = /<div id="sa-route" class="\$\{routeHostClass\}" data-nav="\$\{navFlag\}">/;
  assert.match(src, hostTpl);
  // The wrapper folds commits into a pending transition instead of racing it.
  assert.match(src, /if \(transitionUpdatePending\(\) && !_vtInCommit\) return;/);
  const css = readFileSync(path.join(ROOT, 'renderer/social/styles/25-view-transitions.css'), 'utf8');
  assert.match(css, /#sa-route\[data-stale\]\s*\{\s*pointer-events:\s*none;/);
});
