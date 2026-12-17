// tests/route-persistence-latch.test.js — B2b
//
// `sa_route` means "the screen the user was on when they quit". Two things
// write state.route and only one of them is the user:
//
//   THE BOOT GUARD  app.js's fresh-boot landing guard (mode → landing route)
//                   assigns state.route directly and calls markRouteRedirect().
//                   Its choice must NOT be persisted — A293's ruling, still
//                   in force. A campaign-mode boot that recorded 'music' on
//                   the user's behalf pinned the app there permanently.
//   THE USER        every click, palette entry, keyboard shortcut and history
//                   step goes through router/index.js's navigateTo(), which
//                   now calls clearRouteRedirect() before doing anything else.
//
// The defect this file pins: the latch used to be released only by persistState
// noticing that state.route had become something OTHER than the guard's route.
// When the guard's landing route IS the route the user then picks — a manager
// profile lands on Roster, the user clicks Roster — the values are equal, the
// equality test still holds, and sa_route was never written again for the rest
// of the session. The smoke harness caught it as
// "navigateTo(roster): .roster-page=true, sa_route=today".
//
// These tests exercise the REAL module, not a transcription of it.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const STATE_SRC = path.join(ROOT, 'renderer', 'social', 'state', 'index.js');
const ROUTER_SRC = path.join(ROOT, 'renderer', 'social', 'router', 'index.js');

/** A localStorage good enough for persistState, with the writes observable. */
function makeStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

async function loadState(storage) {
  globalThis.localStorage = storage;
  if (!globalThis.window) globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }) };
  if (!globalThis.matchMedia) globalThis.matchMedia = globalThis.window.matchMedia;
  // Cache-bust so each test gets a fresh module-level `_redirectRoute`.
  return import(`${'file://' + STATE_SRC}?t=${Math.random()}`);
}

test('B2b · the BOOT REDIRECT is still not persisted (A293 ruling, unchanged)', async () => {
  const storage = makeStorage({ sa_route: 'today' });
  const mod = await loadState(storage);

  // The guard imposes a landing route the user never asked for.
  mod.state.route = 'roster';
  mod.markRouteRedirect('roster');
  assert.equal(mod.pendingRouteRedirect(), 'roster', 'the latch is armed');

  mod.persistState();
  assert.equal(storage.getItem('sa_route'), 'today',
    "the user's own last route survives a machine-made landing choice");
});

test('B2b · EXPLICIT navigation to the guard\'s own route persists (the defect)', async () => {
  const storage = makeStorage({ sa_route: 'today' });
  const mod = await loadState(storage);

  mod.state.route = 'roster';
  mod.markRouteRedirect('roster');
  mod.persistState();
  assert.equal(storage.getItem('sa_route'), 'today', 'still latched after the boot redirect');

  // The user clicks Roster. state.route does not CHANGE — it is already
  // 'roster' — which is precisely why an equality test could never see this.
  // navigateTo releases the latch on the event instead.
  mod.clearRouteRedirect();
  mod.persistState();

  assert.equal(mod.pendingRouteRedirect(), null, 'the latch is released by the navigation');
  assert.equal(storage.getItem('sa_route'), 'roster',
    'an explicit navigation persists even when it lands on the route the guard chose');
});

test('B2b · explicit navigation AWAY from the guard route still persists (unchanged)', async () => {
  const storage = makeStorage({ sa_route: 'today' });
  const mod = await loadState(storage);

  mod.state.route = 'music';
  mod.markRouteRedirect('music');
  mod.persistState();
  assert.equal(storage.getItem('sa_route'), 'today');

  mod.clearRouteRedirect();
  mod.state.route = 'explore';
  mod.persistState();
  assert.equal(storage.getItem('sa_route'), 'explore');
});

test('B2b · navigateTo() is wired to the release, and the boot guard is NOT', () => {
  const router = fs.readFileSync(ROUTER_SRC, 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');

  const nav = /export async function navigateTo\(state, route, opts = \{\}\) \{[\s\S]*?\n\}/.exec(router);
  assert.ok(nav, 'navigateTo exists');
  assert.match(nav[0], /clearRouteRedirect\(\)/,
    'navigateTo — the single seam every real navigation passes through — releases the latch');
  assert.match(router, /import \{[^}]*clearRouteRedirect[^}]*\} from '\.\.\/state\/index\.js'/,
    'and it imports it from the state module rather than reimplementing the flag');

  // The by-design half: the landing guard must keep assigning state.route
  // directly, because routing it through navigateTo would release the very
  // latch it is arming.
  assert.match(app, /markRouteRedirect\(cfg\.landingRoute\)/,
    'the boot guard still arms the latch');
  const guard = /if \(!_booted && state\.profile\.modeId !== 'artist'[\s\S]{0,600}?markRouteRedirect\(cfg\.landingRoute\);/.exec(app);
  assert.ok(guard, 'the boot guard block is where it was');
  assert.equal(/navigateTo\(/.test(guard[0]), false,
    'the boot guard does NOT go through navigateTo — that is what keeps its choice unpersisted');
});

test('B2b · persistState still refuses dev-only routes', async () => {
  const storage = makeStorage({ sa_route: 'today' });
  const mod = await loadState(storage);
  const src = fs.readFileSync(STATE_SRC, 'utf8');
  const devOnly = /DEV_ONLY_ROUTES\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(devOnly, 'DEV_ONLY_ROUTES exists');
  const first = (devOnly[1].match(/'([^']+)'/) || [])[1];
  assert.ok(first, 'it names at least one dev-only route');

  mod.state.route = first;
  mod.persistState();
  assert.equal(storage.getItem('sa_route'), 'today',
    `a dev-only route ('${first}') is never written to sa_route`);
});
