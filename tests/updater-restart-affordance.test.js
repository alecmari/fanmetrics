'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.5.4 item 154-2 — "No 'restart to update' prompt".
//
// The backend for this already existed end-to-end: the `app:install-update`
// IPC channel, its preload mirror, the main-process handler, and the
// delegated 'settings-install-update' renderer action (already covered by
// tests/updater-disabled-settings-ui.test.js). NOTHING rendered the action —
// a downloaded update sat silent in `updaterStatus().state === 'downloaded'`
// with no button and no notification pointing at it. This file pins the two
// renderer-only additions that close that gap:
//
//   1. renderer/social/screens/settings/sections/workspace.js's
//      `updatesPanel` — a "Restart to update" button in the downloaded state,
//      a "Check for updates" button otherwise.
//   2. renderer/social/boot/subscriptions.js's `update.onStatus` push
//      handler — a one-shot toast the moment a push reports 'downloaded',
//      guarded so a resend of the SAME version does not toast twice.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
test.beforeEach(() => { _toasts.length = 0; });
const toastTexts = () => _toasts.map((t) => t.text);
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

async function renderWorkspace(updaterStatus) {
  const mod = await import('../renderer/social/screens/settings/sections/workspace.js');
  return mod.renderWorkspaceSection(null, { updaterStatus });
}

// ── Settings panel: downloaded state ────────────────────────────────────────

test('154-2: a downloaded update renders the restart button, naming the version', async () => {
  const html = await renderWorkspace({
    state: 'downloaded',
    mode: 'signed-auto',
    currentVersion: '1.5.3',
    latestVersion: '1.5.4',
  });

  assert.ok(html.includes('data-action="settings-install-update"'),
    'the button must wire to the already-tested settings-install-update handler');
  assert.ok(html.includes('1.5.4'), 'the pending version is named on the button/help text');
  assert.ok(!html.includes('data-action="settings-check-update"'),
    'the downloaded state offers restart, not another check');
});

test('154-2: a downloaded update with no known version still renders the button', async () => {
  const html = await renderWorkspace({ state: 'downloaded', mode: 'signed-auto' });
  assert.ok(html.includes('data-action="settings-install-update"'),
    'the affordance must not silently disappear just because latestVersion is unset');
});

// ── Settings panel: every non-downloaded state ──────────────────────────────

for (const state of ['idle', 'checking-for-update', 'downloading', 'not-available', 'error', undefined]) {
  test(`154-2: state=${state} does not render the restart button`, async () => {
    const html = await renderWorkspace({ state, mode: 'signed-auto', currentVersion: '1.5.3' });
    assert.ok(!html.includes('data-action="settings-install-update"'),
      'only the downloaded state may offer a restart');
    assert.ok(html.includes('data-action="settings-check-update"'),
      'a non-downloaded state offers a way to check instead');
  });
}

test('154-2: no updaterStatus snapshot yet renders neither button as broken markup', async () => {
  const html = await renderWorkspace(null);
  assert.ok(!html.includes('data-action="settings-install-update"'));
  assert.ok(html.includes('data-action="settings-check-update"'),
    'an unread snapshot is treated as "not downloaded", not as an unknown/blank state');
});

// ── Escaping ─────────────────────────────────────────────────────────────────

test('154-2: a hostile latestVersion is escaped, never rendered as markup', async () => {
  const hostile = '"><img src=x onerror=alert(1)>';
  const html = await renderWorkspace({ state: 'downloaded', mode: 'signed-auto', latestVersion: hostile });
  assert.ok(!html.includes('<img'), 'no raw tag reaches the output — only its escaped text form may');
  assert.ok(html.includes('&lt;img') && html.includes('&quot;&gt;'),
    'the hostile string is present only in its fully escaped form');
});

// ── No inline handlers / delegated-action house rule on the new markup ─────

test('154-2: the new rows carry no inline on* handlers', async () => {
  const html = await renderWorkspace({ state: 'downloaded', mode: 'signed-auto', latestVersion: '1.5.4' });
  assert.ok(!/\son[a-z]+\s*=/.test(html), 'no inline event-handler attributes anywhere in the section');
});

test('154-2: no Green Door branding leaks into the updates panel', async () => {
  const html = await renderWorkspace({ state: 'downloaded', mode: 'signed-auto', latestVersion: '1.5.4' });
  assert.ok(!/blue\s*key/i.test(html), 'product-level chrome must never carry the tenant brand');
});

// ── Push-side toast (boot/subscriptions.js) ─────────────────────────────────
//
// initSubscriptions() carries a module-scope `_inited` singleton guard (a
// second call is a deliberate no-op — see the file's own header comment), and
// the 154-2 toast de-dupe guard (`_lastToastedDownloadedVersion`) is
// module-scope too. Both live for the lifetime of this test FILE's module
// registry (node:test isolates by file, not by test), so every push-toast
// assertion below has to share ONE subscription set up ONCE, in the order
// the scenarios are meant to build on each other — a second `initSubscriptions`
// call anywhere in this file would silently no-op and leave `onStatusCb` null.

test('154-2: push-driven downloaded toast — fires once, is version-guarded, and only fires for "downloaded"', async () => {
  const stateMod = await import('../renderer/social/state/index.js');
  const subsMod = await import('../renderer/social/boot/subscriptions.js');
  const { state } = stateMod;
  const { initSubscriptions } = subsMod;

  let onStatusCb = null;
  const priorWindow = global.window;
  global.window = { api: { update: { onStatus: (cb) => { onStatusCb = cb; } } } };
  try {
    await initSubscriptions({ render: () => {} });
    assert.strictEqual(typeof onStatusCb, 'function', 'the handler must actually subscribe');

    // 1. A non-downloaded push never toasts.
    onStatusCb({ status: 'downloading', percent: 42 });
    onStatusCb({ status: 'checking-for-update' });
    assert.strictEqual(toastTexts().length, 0, 'only the downloaded transition toasts');

    // 2. The downloaded transition toasts once, naming the version.
    onStatusCb({ status: 'downloaded', version: '1.5.4' });
    assert.strictEqual(state.updaterStatus.state, 'downloaded');
    const toast = lastToast();
    assert.ok(toast, 'a toast must fire the moment a push reports downloaded');
    assert.strictEqual(toast.kind, 'info');
    assert.ok(toast.text.includes('1.5.4'), 'the toast names the version');
    assert.ok(/restart/i.test(toast.text), 'the toast tells the user what to do next');
    assert.strictEqual(toastTexts().length, 1);

    // 3. A resend of the identical downloaded version does not toast again.
    onStatusCb({ status: 'downloaded', version: '1.5.4' });
    assert.strictEqual(toastTexts().length, 1, 'the same downloaded version must not toast twice');

    // 4. A genuinely NEW downloaded version still gets its own toast.
    onStatusCb({ status: 'downloaded', version: '1.5.5' });
    assert.strictEqual(toastTexts().length, 2, 'a new version is not suppressed by the repeat guard');
    assert.ok(toastTexts()[1].includes('1.5.5'));
  } finally {
    global.window = priorWindow;
  }
});
