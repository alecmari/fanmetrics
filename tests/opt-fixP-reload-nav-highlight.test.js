// tests/opt-fixP-reload-nav-highlight.test.js — optimize-16 Fix P (2026-09-24)
//
// Live bug: on a manager profile, reloading while on Today opened Roster and lit
// "Roster" in the sidebar. The stale source was the boot landing guard in
// app.js: restoreState() falls back to 'today' when nothing is saved, so the
// guard read `state.route === 'today'` as "no route yet" — and clobbered the
// user's own saved Today with MODE_CONFIGS.manager.landingRoute ('roster').
// (The sidebar was never out of sync with the body; the ROUTE was wrong.)
//
// Fix: restoreState() records whether `sa_route` supplied the route
// (routeWasRestored()), and the guard only redirects when it did not.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const STATE_SRC = path.join(ROOT, 'renderer', 'social', 'state', 'index.js');
const APP_SRC = path.join(ROOT, 'renderer', 'social', 'app.js');

function makeStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

async function loadState(storage) {
  globalThis.localStorage = storage;
  if (!globalThis.window) globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) };
  if (!globalThis.matchMedia) globalThis.matchMedia = globalThis.window.matchMedia;
  return import(`${'file://' + STATE_SRC}?t=${Math.random()}`);
}

// The guard's decision, exactly as app.js makes it (pinned to the source below).
function landingGuard(mod, modeId, landingRoute) {
  if (modeId !== 'artist' && mod.state.route === 'today' && landingRoute && !mod.routeWasRestored()) {
    mod.state.route = landingRoute;
  }
  return mod.state.route;
}

test('Fix P · a SAVED Today survives a manager-profile reload', async () => {
  const mod = await loadState(makeStorage({ sa_route: 'today' }));
  mod.restoreState({ rehome: () => null });
  assert.equal(mod.routeWasRestored(), true, 'sa_route supplied the route');
  assert.equal(landingGuard(mod, 'manager', 'roster'), 'today',
    'the reload stays on Today, so the sidebar lights Today');
});

test('Fix P · with nothing saved, the manager landing route still applies', async () => {
  const mod = await loadState(makeStorage({}));
  mod.restoreState({ rehome: () => null });
  assert.equal(mod.routeWasRestored(), false, 'the default Today is not a user choice');
  assert.equal(landingGuard(mod, 'manager', 'roster'), 'roster');
});

test('Fix P · a dev-only saved route does not count as restored', async () => {
  const src = fs.readFileSync(STATE_SRC, 'utf8');
  const devOnly = /DEV_ONLY_ROUTES\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(src);
  const first = (devOnly[1].match(/'([^']+)'/) || [])[1];
  const mod = await loadState(makeStorage({ sa_route: first }));
  mod.restoreState({ rehome: () => null });
  assert.equal(mod.state.route, 'today');
  assert.equal(mod.routeWasRestored(), false);
});

test('Fix P · app.js guard consults routeWasRestored() before redirecting', () => {
  const app = fs.readFileSync(APP_SRC, 'utf8');
  const guard = /if \(!_booted && state\.profile\.modeId !== 'artist' && state\.route === 'today'\) \{[\s\S]{0,600}?markRouteRedirect\(cfg\.landingRoute\);/.exec(app);
  assert.ok(guard, 'the boot guard block is where it was');
  assert.match(guard[0], /cfg\.landingRoute && !routeWasRestored\(\)/,
    'the landing route only replaces a DEFAULT Today, never a saved one');
  assert.match(app, /import \{[^}]*routeWasRestored[^}]*\} from '\.\/state\/index\.js'/);
});
