'use strict';

// 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum); fixtures carry their one service lane (weekly.perPlatform / services), as the read model supplies it.

// F-3 (PORT POLISH campaign) — Explore's growth family release covers.
//
// Before this fix, screens/explore/families/growth.js's row artwork plate
// (`.xf-art`) was ALWAYS the empty fallback: `normalizeRelease()` dropped the
// read model's own `artworkUrl` field on the floor, so no row could ever
// resolve a cover, and app.js's `_currentRouteCoverUrls()` had no 'explore'
// branch, so growth-family covers were never even sent through the
// media:cover proxy to be warmed in the first place. This file pins both
// halves of the fix:
//   1. families/growth.js: artworkUrl survives the loader → derivation →
//      render pipeline, and the render is honest — a real cover only when
//      resolveArtworkUrl() actually resolves one (mirrors the Music catalog
//      rail's `_art()` pattern, rail.js), never a fabricated tile, and never
//      an unsafe-scheme src (defense-in-depth XSS gate).
//   2. app.js: `_currentRouteCoverUrls()`'s new 'explore' branch is verified
//      by source inspection (app.js is a DOM-dependent monolith with no
//      exported render internals — see tests/profile-app-wiring.test.js and
//      tests/campaign-app-wiring.test.js for this repo's established idiom
//      for pinning app.js internals).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

async function loadGrowth() {
  return import('file://' + path.resolve(ROOT, 'renderer', 'social', 'screens', 'explore', 'families', 'growth.js'));
}

const GROWTH_PARAMS = { growth: { win: '90', rank: 'gained' } };

function rawRelease(overrides) {
  return {
    id: 'r1',
    title: 'Test Release',
    releaseType: 'single',
    releaseDate: '2026-01-01',
    total: 1000,
    weekAbs: 400,
    weekAnchorDate: '2025-12-01',
    spark: [1, 2, 3],
    artworkUrl: 'https://cdn.example/cover.jpg',
    weekly: { perPlatform: [{ platform: 'spotify', abs: 400, current: 1000, prior: 600 }] },
    ...overrides,
  };
}

// ── 1 · loader → normalizeRelease carries artworkUrl through ────────────────

test('growth.js: loadGrowthFamilyVM threads the read model\'s artworkUrl onto each normalized release', async () => {
  const { loadGrowthFamilyVM, GROWTH_WINDOWS } = await loadGrowth();
  const calls = [];
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async (accountId, opts) => {
            calls.push(opts);
            return { releases: [rawRelease()] };
          },
        },
      },
    },
  };
  try {
    const vm = await loadGrowthFamilyVM('acct-1');
    assert.equal(vm.unread, false);
    assert.equal(calls.length, GROWTH_WINDOWS.length, 'fetches all four windows');
    for (const win of GROWTH_WINDOWS) {
      assert.equal(vm.byWindow[win].length, 1);
      assert.equal(vm.byWindow[win][0].artworkUrl, 'https://cdn.example/cover.jpg');
    }
  } finally {
    delete globalThis.window;
  }
});

test('growth.js: loadGrowthFamilyVM normalizes a missing/blank artworkUrl to null, never an empty string or fabricated URL', async () => {
  const { loadGrowthFamilyVM } = await loadGrowth();
  globalThis.window = {
    api: { v2: { discography: { load: async () => ({ releases: [rawRelease({ artworkUrl: null }), rawRelease({ id: 'r2', artworkUrl: '' })] }) } } },
  };
  try {
    const vm = await loadGrowthFamilyVM('acct-1');
    for (const r of vm.byWindow['90']) assert.equal(r.artworkUrl, null);
  } finally {
    delete globalThis.window;
  }
});

// ── 2 · derivation → growthVM rows carry artworkUrl ──────────────────────────

test('growth.js: growthVM threads artworkUrl from the normalized release onto its ranked row', async () => {
  const { growthVM } = await loadGrowth();
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r1', title: 'Grew', type: 'single', date: '2026-01-01',
        lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [1, 2, 3],
        isGroup: false, artworkUrl: 'https://cdn.example/cover.jpg',
      }],
    },
  };
  const vm = growthVM(raw, GROWTH_PARAMS);
  assert.equal(vm.rows.length, 1);
  assert.equal(vm.rows[0].artworkUrl, 'https://cdn.example/cover.jpg');
});

// ── 3 · render → honest cover / honest absence, never a fabricated tile ─────

test('growth.js: renderGrowthBody renders a real <img class="xf-art"> once the media cache has resolved the cover', async () => {
  const { growthVM, renderGrowthBody } = await loadGrowth();
  const raw = {
    unread: false,
    byWindow: {
      90: [{
        id: 'r1', title: 'Grew Loud', type: 'single', date: '2026-01-01',
        lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [1, 2, 3],
        isGroup: false, artworkUrl: 'https://cdn.example/cover.jpg',
      }],
    },
  };
  const vm = { families: { growth: raw } };
  const ctx = {
    exploreParams: GROWTH_PARAMS,
    mediaCache: { 'https://cdn.example/cover.jpg': 'data:image/jpeg;base64,AAAA' },
  };
  const html = renderGrowthBody(vm, ctx);
  assert.match(html, /<img class="xf-art" src="data:image\/jpeg;base64,AAAA" alt="" loading="lazy">/);
  // growthVM itself must have carried the field this render depended on.
  assert.equal(growthVM(raw, GROWTH_PARAMS).rows[0].artworkUrl, 'https://cdn.example/cover.jpg');
});

test('growth.js: renderGrowthBody renders the empty typed-absent plate — never a fabricated tile — when the cover has not (yet) resolved', async () => {
  const { renderGrowthBody } = await loadGrowth();
  const rawRow = {
    id: 'r1', title: 'Not Warmed Yet', type: 'single', date: '2026-01-01',
    lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [1, 2, 3],
    isGroup: false, artworkUrl: 'https://cdn.example/cover.jpg',
  };
  const vm = { families: { growth: { unread: false, byWindow: { 90: [rawRow] } } } };

  // pending: media:cover fetch in flight
  let html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: { 'https://cdn.example/cover.jpg': 'pending' } });
  assert.doesNotMatch(html, /<img class="xf-art"/);
  /* FR-P3 amendment (POLISH iteration 1, lane L11 · B266). The old pin required
     the fallback to be literally `<span class="xf-art" aria-hidden="true">
     </span>` — an EMPTY element, which is exactly the undesigned absence
     DESIGN-STANDARD §7 ("empty states are designed and honest — never a blank
     field") and §10 (typed absence with the reason visible) forbid, and which
     measured live as a plain white/dark square with nothing on it. The
     replacement is strictly STRONGER: it still forbids an <img>, and it now
     also requires the plate to (a) carry the `xf-art--<state>` class naming
     WHICH of the three states it is, and (b) carry an accessible reason — so
     never-stored, in-flight and terminal can no longer render as each other,
     which the old pin actively required them to do. */
  assert.match(html, /class="xf-art xf-art--loading"[^>]*aria-busy="true"/);

  // error: the proxy fetch failed — TERMINAL, and never worded as loading.
  html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: { 'https://cdn.example/cover.jpg': 'error' } });
  assert.doesNotMatch(html, /<img class="xf-art"/);
  assert.match(html, /class="xf-art xf-art--failed"[^>]*aria-label="[^"]{10,}"/);
  assert.doesNotMatch(html, /xf-art--failed[^>]*loading/i);

  // not warmed at all: no ctx.mediaCache key for this URL — IN FLIGHT.
  html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: {} });
  assert.doesNotMatch(html, /<img class="xf-art"/);
  assert.match(html, /class="xf-art xf-art--loading"[^>]*aria-busy="true"/);

  // no ctx.mediaCache object at all
  html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS });
  assert.doesNotMatch(html, /<img class="xf-art"/);
  assert.match(html, /class="xf-art xf-art--loading"/);

  // and the three states are never the same markup.
  assert.notEqual(
    renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: { 'https://cdn.example/cover.jpg': 'error' } }),
    renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: {} }),
    'terminal and in-flight covers never render as each other',
  );
});

test('growth.js: renderGrowthBody renders the empty plate when the release genuinely has no artworkUrl on record', async () => {
  const { renderGrowthBody } = await loadGrowth();
  const rawRow = {
    id: 'r1', title: 'No Art On Record', type: 'single', date: '2026-01-01',
    lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [1, 2, 3],
    isGroup: false, artworkUrl: null,
  };
  const vm = { families: { growth: { unread: false, byWindow: { 90: [rawRow] } } } };
  const html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: {} });
  assert.doesNotMatch(html, /<img class="xf-art"/);
  // FR-P3 amendment (L11 · B266) — the never-stored plate is TYPED and states
  // its own reason, instead of being an empty element indistinguishable from
  // a still-loading one.
  assert.match(html, /class="xf-art xf-art--none"[^>]*aria-label="No cover image is stored for this release\."/);
  assert.doesNotMatch(html, /xf-art--loading/);
});

test('growth.js: renderGrowthBody renders a manual-upload data: URL cover inline, with no media-cache lookup required', async () => {
  const { renderGrowthBody } = await loadGrowth();
  const rawRow = {
    id: 'r1', title: 'Manual Upload', type: 'single', date: '2026-01-01',
    lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [1, 2, 3],
    isGroup: false, artworkUrl: 'data:image/png;base64,BBBB',
  };
  const vm = { families: { growth: { unread: false, byWindow: { 90: [rawRow] } } } };
  const html = renderGrowthBody(vm, { exploreParams: GROWTH_PARAMS, mediaCache: {} });
  assert.match(html, /<img class="xf-art" src="data:image\/png;base64,BBBB" alt="" loading="lazy">/);
});

test('growth.js: renderGrowthBody never lets an unsafe-scheme resolved value reach the <img> src (defense in depth)', async () => {
  const { renderGrowthBody } = await loadGrowth();
  const rawRow = {
    id: 'r1', title: 'Hostile Cache Value', type: 'single', date: '2026-01-01',
    lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], anchorDate: '2025-12-01', spark: [1, 2, 3],
    isGroup: false, artworkUrl: 'https://cdn.example/cover.jpg',
  };
  const vm = { families: { growth: { unread: false, byWindow: { 90: [rawRow] } } } };
  // A mediaCache value that is not a data:/file:/http(s) URL must never reach
  // an <img src>, even though resolveArtworkUrl() itself only refuses
  // 'pending'/'error' sentinels — the scheme gate in growth.js's own art()
  // is the second, independent check (same two-layer shape as rail.js).
  const html = renderGrowthBody(vm, {
    exploreParams: GROWTH_PARAMS,
    mediaCache: { 'https://cdn.example/cover.jpg': 'javascript:alert(1)' },
  });
  assert.doesNotMatch(html, /<img class="xf-art"/);
  // FR-P3 amendment (L11 · B266) — the scheme gate still refuses the hostile
  // value; the refusal now renders as a typed plate rather than a blank box.
  assert.match(html, /class="xf-art xf-art--(loading|failed|none)"/);
  assert.doesNotMatch(html, /javascript:/);
});

// ── 4 · app.js: the 'explore' cover-warming branch (source inspection) ──────
//
// app.js is a large, DOM-dependent monolith with no exported render/ctx
// internals (see tests/profile-app-wiring.test.js / campaign-app-wiring.test.js
// for this repo's established source-grep idiom for pinning its internals).

const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');

test('app.js: _currentRouteCoverUrls() has an explore branch that reads state.explore.families.growth', () => {
  assert.match(
    APP_JS,
    /state\.route === 'explore' && state\.explore && state\.explore\.families/,
    'the explore branch is gated on state.route/state.explore/state.explore.families',
  );
  assert.match(
    APP_JS,
    /const\s+growth\s*=\s*state\.explore\.families\.growth;/,
    'reads the growth family payload specifically',
  );
});

test('app.js: the explore branch iterates every growth window\'s releases and warms r.artworkUrl', () => {
  const idx = APP_JS.indexOf("state.route === 'explore'");
  assert.notEqual(idx, -1, 'explore branch present');
  const slice = APP_JS.slice(idx, idx + 1800);
  assert.match(slice, /growth\.byWindow/, 'iterates the loader\'s byWindow map, not just the currently-selected window');
  assert.match(slice, /r\.artworkUrl/, 'reads artworkUrl off each release');
});

test('app.js: the explore branch never sends a data: URL to the media:cover proxy (matches the Music Catalog branch\'s own guard)', () => {
  const idx = APP_JS.indexOf("state.route === 'explore'");
  assert.notEqual(idx, -1);
  const slice = APP_JS.slice(idx, idx + 1800);
  assert.match(slice, /!r\.artworkUrl\.startsWith\('data:'\)/);
});
