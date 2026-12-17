'use strict';

// 1.7 M4 — the first-run Welcome: frames, escaping, virgin-profile gating
// (both ways), the dev-build login-item note, IPC wiring pins.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let V; let A; let H; let P;
test.before(async () => {
  V = await import(url('screens/welcome/view.js'));
  A = await import(url('adapters/welcome-adapter.js'));
  P = await import(url('adapters/welcome-sync-progress.js'));
  H = await import(url('screens/welcome/index.js'));
});

const HOSTILE = '<img src=x onerror=alert(1)>"\'&';

function flowAt(step, over = {}) {
  return { ...A.newWelcomeFlow(), step, ...over };
}

function assertClean(html, label) {
  assert.ok(html.length > 200, `${label}: rendered`);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${label}: no inline handler attribute`);
  assert.doesNotMatch(html, /<img src=x/, `${label}: hostile markup is escaped`);
  assert.doesNotMatch(html, /<form/i, `${label}: no <form> (implicit submission would navigate the shell)`);
}

test('every frame renders, carries its anchor and has no inline handlers', () => {
  const ws = { artists: [] };
  for (const step of A.WELCOME_STEPS) {
    const html = V.renderWelcome(flowAt(step, { memberships: [{ orgId: 'o1', orgName: 'Org', role: 'viewer' }], orgId: 'o1', orgName: 'Org' }), ws);
    assertClean(html, step);
    assert.match(html, new RegExp(`data-welcome="${step}"`));
    assert.match(html, /id="wel-anchor"/);
  }
});

test('hostile strings are escaped in every place a user value reaches', () => {
  const memberships = [{ orgId: 'o"><b>1', orgName: HOSTILE, role: HOSTILE }];
  const f = flowAt('org', { email: HOSTILE, memberships, notice: { kind: 'error', text: HOSTILE, code: HOSTILE }, orgName: HOSTILE, orgId: 'x' });
  for (const step of ['org', 'signin', 'done', 'sync', 'keep']) {
    const html = V.renderWelcome({ ...f, step }, { artists: [{ name: HOSTILE }] });
    assert.doesNotMatch(html, /<img src=x/, step);
    assert.doesNotMatch(html, /<b>1/, `${step}: attribute break-out`);
  }
  assert.match(V.renderWelcome(f, { artists: [] }), /&lt;img src=x/);
});

test('choose: three native radios, Join your team pre-selected and Recommended, Skip always present', () => {
  const html = V.renderWelcome(A.newWelcomeFlow(), { artists: [] });
  assert.equal((html.match(/type="radio"/g) || []).length, 3);
  assert.match(html, /data-path="team"[^>]*checked/);
  assert.match(html, /Recommended/);
  assert.match(html, /Start fresh/);
  assert.match(html, /Restore a backup/);
  assert.match(html, /data-action="welcome-skip"/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*<button/, 'no button nested in a button');
});

test('every step with a way forward also keeps a Skip (or finishes)', () => {
  for (const step of ['choose', 'signin', 'org', 'restore']) {
    assert.match(V.renderWelcome(flowAt(step), { artists: [] }), /data-action="welcome-skip"/, step);
  }
});

test('sync frame: honest waiting state, four arriving kinds, three that stay local, no invented progress', () => {
  const html = V.renderWelcome(flowAt('sync'), { artists: [] });
  assert.match(html, /Waiting for the first data from the owner’s Mac/);
  for (const k of P.ARRIVES) assert.ok(html.includes(k.label.split(':')[0]), k.label);
  assert.match(html, /Spotify, Apple, Amazon, Pandora/);
  assert.match(html, /Pitches and playlists/);
  assert.match(html, /Stays on each Mac/);
  for (const k of P.STAYS_LOCAL) assert.ok(html.includes(k.label), k.label);
  assert.doesNotMatch(html, /For Artists/, 'the outdated For Artists line is gone');
  assert.doesNotMatch(html, />\s*\d+%\s*</, 'no percentage text while nothing has been received');
  assert.doesNotMatch(html, /of ≈/, 'no invented totals');
});

test('sync hook answers waiting today, and a real answer is rendered when it lands', async () => {
  const p = await P.loadWelcomeSyncProgress({ orgId: 'o' });
  assert.equal(p.state, 'waiting');
  const html = V.renderWelcome(flowAt('sync', { sync: { state: 'receiving', senderLabel: 'Kim’s Mac', kinds: [{ id: 'social', label: 'Social numbers', icon: 'bar-chart', received: 50, expected: 100 }] } }), { artists: [] });
  assert.match(html, /Receiving from Kim’s Mac/);
  assert.match(html, /50 of 100/);
  assert.match(html, /width:50%/);
});

test('keep frame: both switches ON by default; dev build disables Open at login with a note', () => {
  const on = V.renderWelcome(flowAt('keep'), { artists: [] });
  assert.equal((on.match(/role="switch" aria-checked="true"/g) || []).length, 2);
  assert.match(on, /Keep this Mac awake while Fanmetrics is open/);
  assert.match(on, /Open at login/);
  const dev = V.renderWelcome(flowAt('keep', { keep: { loginItem: false, keepAwake: true, loginSupported: false, loginReason: 'dev-build' } }), { artists: [] });
  assert.match(dev, /aria-label="Open at login"[^>]*disabled aria-disabled="true"/);
  assert.match(dev, /development build/);
});

test('restore frame reuses the Settings import action through welcome-restore-pick', () => {
  const html = V.renderWelcome(flowAt('restore'), { artists: [] });
  assert.match(html, /data-action="welcome-restore-pick"/);
  assert.match(html, /confirm/i);
  assert.match(read('renderer/social/screens/welcome/index.js'), /_dispatchAction\('settings-import-workspace'\)/);
});

test('join reuses the existing cloud channels and invents no team IPC', () => {
  const src = read('renderer/social/screens/welcome/index.js');
  assert.match(src, /adapters\/identity-adapter\.js/);
  assert.match(src, /data\/team\/cloud-adapter\.js/);
  assert.match(src, /apiAcceptInvitation/);
  assert.match(src, /apiEstablish\(\{ orgId/);
  assert.doesNotMatch(src, /window\.api/, 'the screen talks only through adapters');
});

test('use-org refuses an org id the cloud did not list', async () => {
  const flow = flowAt('org', { memberships: [{ orgId: 'real', orgName: 'Real', role: 'viewer' }] });
  const ctx = { welcomeFlow: flow, _render() {} };
  await H.actions['welcome-use-org']({ dataset: { orgId: 'forged' } }, ctx, 'click');
  assert.equal(flow.step, 'org');
  assert.equal(flow.orgId, null);
});

test('start fresh hands over to the classic onboarding flow', () => {
  const flow = { ...A.newWelcomeFlow(), path: 'fresh' };
  const ctx = { welcomeFlow: flow, _render() {} };
  H.actions['welcome-next']({}, ctx, 'click');
  assert.equal(ctx.welcomeFlow, null);
  assert.equal(ctx.welcomeHandover, true);
  assert.equal(ctx.onboardingStep, 1);
});

test('the onboarding route renders the Welcome only while welcomeFlow is set', async () => {
  const screens = await import(url('core/screens.js'));
  await import(url('screens/onboarding/index.js'));
  const def = screens.getScreen('onboarding');
  const ctx = { workspace: { artists: [], name: 'W', user: null }, profile: {} };
  const welcome = def.render({ welcomeFlow: A.newWelcomeFlow(), loading: false, onboardingStep: 1 }, ctx);
  assert.match(welcome, /data-welcome="choose"/);
  const classic = def.render({ welcomeFlow: null, loading: false, onboardingStep: 1 }, ctx);
  assert.match(classic, /data-onb="flow"/);
  assert.doesNotMatch(classic, /data-welcome=/);
});

// ── THE GATE: the owner's profile must never see the Welcome ────────────────

test('gate: a profile WITH accounts/artists skips the Welcome', () => {
  const identity = { established: false, legacySessionPresent: false };
  const settings = {};
  const withArtist = { artists: [{ id: 'a1', enabledPlatforms: ['instagram'] }] };
  assert.equal(A.shouldShowWelcome({ workspace: withArtist, identity, settings }), false);
});

test('gate: a virgin profile shows it', () => {
  assert.equal(A.shouldShowWelcome({
    workspace: { artists: [] }, identity: { established: false, legacySessionPresent: false }, settings: {},
  }), true);
});

test('gate: enrolled in a team, finished/skipped once, or any unreadable input → no Welcome', () => {
  const ok = { workspace: { artists: [] }, identity: { established: false }, settings: {} };
  assert.equal(A.shouldShowWelcome({ ...ok, identity: { established: true } }), false);
  assert.equal(A.shouldShowWelcome({ ...ok, identity: { legacySessionPresent: true } }), false);
  assert.equal(A.shouldShowWelcome({ ...ok, settings: { welcomeDone: true } }), false);
  assert.equal(A.shouldShowWelcome({ ...ok, workspace: null }), false);
  assert.equal(A.shouldShowWelcome({ ...ok, workspace: {} }), false);
  assert.equal(A.shouldShowWelcome({ ...ok, identity: null }), false);
  assert.equal(A.shouldShowWelcome({ ...ok, settings: null }), false);
  assert.equal(A.shouldShowWelcome({}), false);
});

test('gate: loadWelcomeGate makes NO IPC call for a profile that has artists, and fails closed on errors', async () => {
  let asked = 0;
  globalThis.window = { api: { settings: { load: async () => { asked += 1; return {}; } } } };
  try {
    assert.equal(await A.loadWelcomeGate({ artists: [{ id: 'a' }] }), false);
    assert.equal(asked, 0, 'the owner’s profile is decided before any read');
    globalThis.window = { api: { settings: { load: async () => { throw new Error('boom'); } } } };
    assert.equal(await A.loadWelcomeGate({ artists: [] }), false);
    globalThis.window = { api: { settings: { load: async () => ({ welcomeDone: true }) } } };
    assert.equal(await A.loadWelcomeGate({ artists: [] }), false);
    delete globalThis.window;
    assert.equal(await A.loadWelcomeGate({ artists: [] }), false);
  } finally { delete globalThis.window; }
});

test('boot: the gate is consulted once, after the workspace load, and an explicit dev switch wins', () => {
  const src = read('renderer/social/app.js');
  const i = src.indexOf('loadWelcomeGate(state.workspace)');
  assert.ok(i > src.indexOf('await refreshWorkspace();'), 'runs after the workspace has loaded');
  assert.match(src.slice(i - 400, i), /!bootDevScreen/);
  assert.match(src, /state\.route = 'onboarding';/);
  assert.match(read('renderer/social/state/index.js'), /DEV_ONLY_ROUTES = new Set\(\['login', 'onboarding', 'kit'\]\)/, 'the route stays dev-only: never persisted or restored');
});

// ── IPC ─────────────────────────────────────────────────────────────────────

test('IPC: login-item and keep-awake channels are in contract, preload and handlers; settings keys allowlisted', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  const want = {
    LOGIN_ITEM_GET: 'app:login-item:get', LOGIN_ITEM_SET: 'app:login-item:set',
    KEEP_AWAKE_GET: 'app:keep-awake:get', KEEP_AWAKE_SET: 'app:keep-awake:set',
  };
  const preload = read('electron/preload.js');
  const handlers = read('electron/ipc-handlers.js');
  for (const [k, v] of Object.entries(want)) {
    assert.equal(CHANNELS.APP[k], v);
    assert.ok(preload.includes(`'${v}'`), `preload mirrors ${v}`);
    assert.match(handlers, new RegExp(`CHANNELS\\.APP\\.${k}`), `handler for ${k}`);
  }
  for (const m of ['loginItemGet', 'loginItemSet', 'keepAwakeGet', 'keepAwakeSet']) assert.match(preload, new RegExp(`${m}:`));
  const { ALLOWED_SETTINGS_KEYS } = require('../electron/shared/validate');
  for (const k of ['welcomeDone', 'openAtLogin', 'keepAwake']) assert.ok(ALLOWED_SETTINGS_KEYS.has(k), k);
});

test('styles: the partial exists, uses tokens only and no all-caps or sub-12px type', () => {
  const css = read('renderer/social/styles/20-welcome.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(css, /rgba?\(/, 'no raw rgb');
  assert.doesNotMatch(css, /text-transform\s*:\s*uppercase/);
  assert.doesNotMatch(css, /--fs-(meta|stamp|kicker)/);
  for (const m of css.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12, `font-size ${m[1]}px`);
  assert.match(read('renderer/social/styles.css'), /\.wel-wrap/, 'the bundle carries the partial');
});
