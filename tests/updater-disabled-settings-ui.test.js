'use strict';

// Stage 1.1 — the UI half of the updates-disabled switch.
//
// The defect this file pins: `triggerUpdateCheck` used to return a bare
// resolved promise when updates were switched off, and the settings screen
// turned that into a green "Update check complete." toast. The app was telling
// the user a check had run when nothing had been checked — the same class of
// dishonesty as reporting a refusal as a success. The install path had the
// mirror problem: the main process refused with a typed UPDATES_DISABLED code
// and the renderer discarded it for "Could not install the update. Please try
// again later." — advice that is false, since trying again later changes
// nothing while the switch is on.
//
// These tests drive the REAL delegated handlers (the same `actions` map the
// central dispatcher consults) against a stubbed window.api, and observe the
// toast through core/toast.js's __SA_TOAST_SPY__ seam — the pattern
// tests/connections-tiktok-field-scope.test.js established.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const L = require('../electron/updater-logic');

const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
test.beforeEach(() => { _toasts.length = 0; });
const toastTexts = () => _toasts.map((t) => t.text);
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

// The exact payload electron/main.js's triggerUpdateCheck resolves to when the
// switch is on, built from updater-logic so a change to the code or the message
// cannot leave this fixture describing a shape that no longer ships.
function disabledCheckResult() {
  const s = L.updatesDisabledStatus({ [L.DISABLE_UPDATES_ENV]: '1' });
  return { ok: false, skipped: true, checked: false, code: s.code, state: s.state, message: s.message, via: s.via };
}

function disabledInstallResult() {
  const s = L.updatesDisabledStatus({ [L.DISABLE_UPDATES_ENV]: '1' });
  return { ok: false, mode: 'signed-auto', code: s.code, error: s.message };
}

function makeCtx() {
  return { updaterStatus: null, settingsSection: 'workspace', _render: () => {} };
}

function withWindowApi(app, fn) {
  const priorWindow = global.window;
  global.window = { api: { app } };
  return Promise.resolve()
    .then(fn)
    .finally(() => { global.window = priorWindow; });
}

async function settingsActions() {
  const mod = await import('../renderer/social/screens/settings/handlers.js');
  return mod.actions;
}

// ── check-update ────────────────────────────────────────────────────────────

test('check-update: a disabled result never claims a check happened', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();
  const snapshot = { updatesDisabled: true, state: 'disabled', mode: 'signed-auto', currentVersion: '3.6.1' };

  await withWindowApi({
    checkUpdate: async () => disabledCheckResult(),
    updaterStatus: async () => snapshot,
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  const texts = toastTexts();
  assert.ok(!texts.includes('Update check complete.'),
    'the UI must not report a completed check when the switch stopped it — this is the defect');

  const final = lastToast();
  assert.strictEqual(final.text, L.UPDATES_DISABLED_MESSAGE,
    'it says updates are off, in the main process\'s own words');
  assert.strictEqual(final.kind, 'info',
    'a switched-off updater is a STATE, not an error the user can retry away');
  assert.ok(!/try again/i.test(final.text), 'and it does not advise a retry that changes nothing');

  assert.deepStrictEqual(ctx.updaterStatus, snapshot,
    'the persistent Software updates card is refreshed from the snapshot, whose own state reads "disabled"');
});

test('check-update: the honest branch keys off the CODE, not the prose', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    checkUpdate: async () => ({ ...disabledCheckResult(), message: 'Updates are off on this machine (internal build).' }),
    updaterStatus: async () => ({ updatesDisabled: true }),
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  assert.strictEqual(lastToast().text, 'Updates are off on this machine (internal build).',
    're-wording the message must not silently drop the UI back to the generic branch');
});

test('check-update: a real completed check still reports success', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    checkUpdate: async () => ({ ok: true, skipped: false, checked: true, code: null, state: 'checked', version: '3.7.0' }),
    updaterStatus: async () => ({ updatesDisabled: false, state: 'not-available' }),
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  assert.strictEqual(lastToast().text, 'Update check complete.',
    'the control arm: an actual check still gets its success toast');
  assert.strictEqual(lastToast().kind, 'success');
});

test('check-update: a failed check is an error, never the disabled message', async () => {
  // ROUND 2. This test carried its current name while asserting only that the
  // toast was not the DISABLED message — which "Update check complete." also
  // satisfies. It was green while the handler rendered a green success toast for
  // a check that had failed. It now asserts what its name claims.
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    checkUpdate: async () => ({ ok: false, skipped: false, checked: true, code: 'UPDATE_CHECK_FAILED', state: 'error', message: 'ENOTFOUND github.com' }),
    updaterStatus: async () => ({ updatesDisabled: false, state: 'error' }),
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  const final = lastToast();
  assert.strictEqual(final.kind, 'error',
    'a check that ran and failed is an ERROR — this is the assertion the label always promised');
  assert.ok(!toastTexts().includes('Update check complete.'),
    'the app must not report a completed check for one that failed');
  assert.notStrictEqual(final.text, L.UPDATES_DISABLED_MESSAGE,
    'a real failure must never be dressed up as "updates are off"');
  assert.ok(final.text.includes('ENOTFOUND github.com'),
    'the real reason survives to the user, in the main process\'s own words');
});

test('check-update: a failure with no message still says it failed', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    checkUpdate: async () => ({ ok: false, skipped: false, checked: true, code: 'UPDATE_CHECK_FAILED', state: 'error' }),
    updaterStatus: async () => ({ updatesDisabled: false, state: 'error' }),
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  assert.strictEqual(lastToast().kind, 'error');
  assert.strictEqual(lastToast().text, 'Could not check for updates right now.',
    'a typed failure with no prose still gets a failure toast, never the success one');
});

test('check-update: the disabled result is not swept into the failure branch', async () => {
  // The disabled payload is ALSO ok:false. The order of the two branches is what
  // keeps "updates are off" an info state rather than an error the user could
  // retry away, so it is pinned rather than left to reading order.
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    checkUpdate: async () => disabledCheckResult(),
    updaterStatus: async () => ({ updatesDisabled: true }),
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  assert.strictEqual(lastToast().kind, 'info', 'a switched-off updater is a state, not a failure');
  assert.strictEqual(lastToast().text, L.UPDATES_DISABLED_MESSAGE);
});

test('check-update: a build with no feed says so instead of claiming a check', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    checkUpdate: async () => ({
      ok: true, skipped: false, checked: false, code: 'NO_AUTOMATIC_CHECK', state: 'idle',
      message: 'This build has no automatic update feed, so nothing was checked.',
    }),
    updaterStatus: async () => ({ updatesDisabled: false }),
  }, () => actions['settings-check-update'](null, ctx, 'click'));

  assert.strictEqual(lastToast().text, 'This build has no automatic update feed, so nothing was checked.');
  assert.ok(!toastTexts().includes('Update check complete.'));
});

// ── install-update ──────────────────────────────────────────────────────────

test('install-update: the typed UPDATES_DISABLED code finally has a consumer', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    installUpdate: async () => disabledInstallResult(),
  }, () => actions['settings-install-update'](null, ctx, 'click'));

  const final = lastToast();
  assert.strictEqual(final.text, L.UPDATES_DISABLED_MESSAGE,
    'main.js refuses with a typed code and a message; the renderer must show it');
  assert.strictEqual(final.kind, 'info');
  assert.ok(!/try again later/i.test(final.text),
    '"try again later" is false advice while the switch is on');
});

test('install-update: an ordinary refusal keeps the generic retry copy', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    installUpdate: async () => ({ ok: false, mode: 'signed-auto', code: 'SHA512_MISMATCH', error: 'hash mismatch' }),
  }, () => actions['settings-install-update'](null, ctx, 'click'));

  assert.strictEqual(lastToast().text, 'Couldn’t install the update. Choose Check for updates to download it again, then restart.',
    'the control arm: non-disabled refusals are unchanged');
  assert.strictEqual(lastToast().kind, 'error');
});

test('install-update: a successful install still shows nothing (the app is quitting)', async () => {
  const actions = await settingsActions();
  const ctx = makeCtx();

  await withWindowApi({
    installUpdate: async () => ({ ok: true, mode: 'signed-auto' }),
  }, () => actions['settings-install-update'](null, ctx, 'click'));

  assert.deepStrictEqual(_toasts, [], 'unchanged behaviour on the success path');
});

// ── house rules ─────────────────────────────────────────────────────────────

test('the settings handlers stay inside the delegated data-action pattern', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'social', 'screens', 'settings', 'handlers.js'),
    'utf8',
  );
  const start = src.indexOf("'settings-install-update'");
  const end = src.indexOf("'settings-export-setup'");
  assert.ok(start > -1 && end > start);
  const region = src.slice(start, end);
  assert.ok(!/\son[a-z]+\s*=/.test(region), 'no inline event-handler attributes');
  assert.ok(!region.includes('innerHTML'), 'no HTML built from a main-process string');
  assert.ok(!region.includes('addEventListener'), 'no second event channel beside the delegated dispatch');
  assert.ok(src.includes("const UPDATES_DISABLED_CODE = 'UPDATES_DISABLED';"),
    'the renderer matches the same stable code the main process emits');
});

test('the toast surface writes text, never markup', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'social', 'core', 'toast.js'),
    'utf8',
  );
  // 1.9 Task 13: the toast's face is the kit toast (components/kit/toast.js),
  // which escapes the text; core/markup-nodes.js builds the nodes with
  // createElement / textContent only, and a face that cannot be built falls
  // back to textContent (was: `body.textContent = String(text…)`).
  assert.ok(src.includes('text: words,') && src.includes('nodesFromMarkup(markup, document)')
    && src.includes('content.textContent = words;'),
    'toast text is escaped by the kit and built without markup — a main-process message cannot carry markup into the DOM');
  const kitSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'components', 'kit', 'toast.js'), 'utf8');
  assert.ok(kitSrc.includes('<span class="kit-toast__text">${escapeHtml('), 'the kit escapes the toast text');
  assert.ok(!/\.innerHTML\s*=/.test(src), 'toast.js assigns innerHTML nowhere');
});
