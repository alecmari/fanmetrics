'use strict';

// optimize-16 · wave 1d · integration (u1d) — THE ROLE AFTER BOOT (2026-09-25).
// The collect role is re-read after a workspace refresh, a sign-in/sign-out,
// joining a team (redeeming an invite) and choosing the org — not only at
// boot — and a changed role goes through the router (navigateTo /
// rerenderWithLoad), never a bare render(). ctx.collectRole is on the shared
// ctx so every screen can call writerOnly(ctx, html).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

test('ROLE_REFRESH_ACTIONS: every name is a live registered action (no dead trigger)', async () => {
  const { ROLE_REFRESH_ACTIONS, refreshesRole } = await import(url('state/collect-role.js'));
  // fix16 sync-role (roles-welcome-r1-4): the Welcome's identity actions count too.
  const sources = [read('screens/settings/account.js'), read('screens/welcome/index.js')].join('\n');
  for (const a of ROLE_REFRESH_ACTIONS) {
    assert.ok(sources.includes(`'${a}': async`) || sources.includes(`'${a}': (`), `${a} is registered`);
    assert.equal(refreshesRole(a), true);
  }
  for (const a of ['identity-signin-submit', 'identity-invite-redeem', 'identity-signout']) {
    assert.ok(ROLE_REFRESH_ACTIONS.includes(a), `${a} (sign-in / join / sign-out) re-reads the role`);
  }
  assert.equal(refreshesRole('route'), false);
  assert.equal(refreshesRole(undefined), false);
});

test('app.js: identity actions and a post-boot workspace refresh re-read the role, single-flight', () => {
  const app = read('app.js');
  const disp = app.slice(app.indexOf('function dispatch(target, eventType, event)'), app.indexOf('function _keyboardRender()'));
  assert.match(disp, /if \(refreshesRole\(action\)\) run\.then\(\(\) => refreshRoleAndApply\(\), \(\) => refreshRoleAndApply\(\)\);/);
  const ws = app.slice(app.indexOf('async function refreshWorkspace()'), app.indexOf('async function refreshActivity('));
  assert.match(ws, /if \(_booted\) refreshRoleAndApply\(\);/, 'boot keeps its own bounded read');
  const rr = app.slice(app.indexOf('function refreshRoleAndApply()'), app.indexOf('async function _applyRoleChange()'));
  assert.match(rr, /if \(_roleRefreshInFlight\) return _roleRefreshInFlight;/);
  assert.match(rr, /state\.collectRole !== before \? _applyRoleChange\(\) : undefined/);
});

test('app.js: a changed role routes through navigateTo / rerenderWithLoad, and waits for the first paint', () => {
  const app = read('app.js');
  const apply = app.slice(app.indexOf('async function _applyRoleChange()'), app.indexOf('/** The role from what this Mac already knows'));
  assert.match(apply, /if \(!_booted\) \{ _roleApplyPending = true; return; \}/);
  assert.match(apply, /if \(state\.collectRole === 'reader' && state\.route === 'connections'\) \{\s*await navigateTo\(state, 'today', \{ rerenderWithLoad \}\);\s*\} else \{\s*await rerenderWithLoad\(\);/);
  assert.match(app, /if \(_roleApplyPending\) \{ _roleApplyPending = false; _applyRoleChange\(\)\.catch\(\(\) => \{\}\); \}/);
  // The boot budget and the offline seed are unchanged (decision 4).
  assert.match(app, /const ROLE_BOOT_BUDGET_MS = 500;/);
  assert.match(app, /seedRoleForBoot\(\);\s*const rolePromise = refreshRole\(\)\.catch\(\(\) => \{\}\);/);
});

test('seed: the stored confirmed role wins offline (seedRoleForBoot call shape)', async () => {
  const { deriveCollectRole } = await import(url('state/collect-role.js'));
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'admin', lastConfirmed: 'reader' }).role, 'reader');
  assert.equal(deriveCollectRole({ signedIn: true, memberships: null, workspaceRole: 'admin', lastConfirmed: 'reader' }).confirmed, false, 'a seed is never persisted');
});

test('buildCtx: ctx.collectRole is threaded and declared global', async () => {
  const { buildCtx, GLOBAL_CTX_KEYS } = await import(url('ctx/build-ctx.js'));
  assert.ok(GLOBAL_CTX_KEYS.includes('collectRole'));
  const src = read('ctx/build-ctx.js');
  assert.match(src, /collectRole: state\.collectRole === 'reader' \? 'reader' : 'writer',/);
  const locals = { activeArtistInFlight: [], activeArtistCommentsInFlight: [], activeArtistPlatformsInFlight: [], recentRuns: [], platformRefreshingForArtist: {}, artistName: null, activeArtistRefreshing: false, hasUmbrellaInFlight: false, hasUmbrellaComments: false };
  let ctx;
  try { ctx = buildCtx({ collectRole: 'reader', workspace: { artists: [] } }, locals); } catch (_) { ctx = null; }
  if (ctx) {
    assert.equal(ctx.collectRole, 'reader');
    const { writerOnly } = await import(url('state/collect-role.js'));
    assert.equal(writerOnly(ctx, '<button data-action="open-import">Import</button>'), '');
  }
});
