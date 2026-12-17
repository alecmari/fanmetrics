'use strict';

// 1.5.2 review-fix wave, Unit F — the "What's new" changelog popup.
//
// Pins the four things the owner asked for and the three the house rules
// require:
//   1. the shown / not-shown matrix (lastSeenVersion unset, equal, older,
//      multi-version gap, downgrade, and a gap with no notes in it)
//   2. dismiss persists lastSeenVersion through settings:patch
//   3. every rendered note is escaped (hostile string round-trip)
//   4. zero inline on*= handlers in the rendered HTML — dismissal is a
//      delegated data-action, like every other overlay
//   5. the bundled config/changelog.json exists, parses, and actually ships
//      (package.json build.files must carry config/**/*)
//   6. lastSeenVersion is a validated, string-only settings key
//   7. app.js mounts the overlay and gives it an Escape exit

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ADAPTER = 'file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'whats-new-adapter.js');
const OVERLAY = 'file://' + path.join(ROOT, 'renderer', 'social', 'overlays', 'whats-new.js');

const ENTRIES = [
  { version: '1.5.2', date: '2026-08-29', notes: ['Smaller and faster.', 'Backups tidy themselves up.'] },
  { version: '1.5.1', date: '2026-08-01', notes: ['Fixed the calendar.'] },
  { version: '1.5.0', date: '2026-07-01', notes: ['New reports.'] },
];

// ---------------------------------------------------------------------------
// 1. The shown / not-shown matrix (pure decision — no IPC involved).
// ---------------------------------------------------------------------------

test('decide: lastSeenVersion UNSET seeds silently and shows nothing (fresh install)', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  for (const lastSeenVersion of [null, undefined, '', '   ']) {
    const d = decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion, entries: ENTRIES });
    assert.equal(d.show, false, `unset (${JSON.stringify(lastSeenVersion)}) must not show`);
    assert.equal(d.seed, true, 'unset must seed');
    assert.equal(d.vm, null);
  }
});

// ── THE ONE-TIME BRIDGE (owner ruling 2026-08-29) ──────────────────────────
// lastSeenVersion ships for the first time in 1.5.2, so coworkers on 1.5.0 have
// no key on the very update whose notes they are meant to read. An unset key on
// a profile that already holds data is read as PRE_TRACKING_BASELINE_VERSION.

test('bridge: UNSET + existing data shows the (1.5.0, current] window', async () => {
  const { decideWhatsNew, PRE_TRACKING_BASELINE_VERSION } = await import(ADAPTER);
  assert.equal(PRE_TRACKING_BASELINE_VERSION, '1.5.0',
    'the fallback baseline is the last release that shipped without the key');
  const d = decideWhatsNew({
    currentVersion: '1.5.2', lastSeenVersion: null, entries: ENTRIES, hasExistingData: true,
  });
  assert.equal(d.show, true, 'an established 1.5.0 profile must see the 1.5.2 notes');
  assert.equal(d.seed, false, 'it is shown, not silently seeded — dismissal writes the key');
  assert.equal(d.vm.version, '1.5.2');
  assert.deepEqual(d.vm.entries.map((e) => e.version), ['1.5.2', '1.5.1'],
    'the window opens AFTER 1.5.0, so the 1.5.0 entry itself is excluded');
});

test('bridge: a machine jumping 1.5.0 → 1.5.3 still sees both 1.5.2 and 1.5.3', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const entries = [{ version: '1.5.3', date: '2026-09-15', notes: ['Later still.'] }, ...ENTRIES];
  const d = decideWhatsNew({
    currentVersion: '1.5.3', lastSeenVersion: null, entries, hasExistingData: true,
  });
  assert.deepEqual(d.vm.entries.map((e) => e.version), ['1.5.3', '1.5.2', '1.5.1']);
});

test('bridge: UNSET + empty profile is still a silent seed (fresh install)', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  for (const hasExistingData of [false, undefined, null, 'yes', 1]) {
    const d = decideWhatsNew({
      currentVersion: '1.5.2', lastSeenVersion: null, entries: ENTRIES, hasExistingData,
    });
    assert.equal(d.show, false, `hasExistingData=${JSON.stringify(hasExistingData)} must not show`);
    assert.equal(d.seed, true);
  }
});

test('bridge: it is self-retiring — a PRESENT key ignores hasExistingData entirely', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  // Equal key → quiet, data or not.
  for (const hasExistingData of [true, false]) {
    assert.deepEqual(
      decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion: '1.5.2', entries: ENTRIES, hasExistingData }),
      { show: false, seed: false, vm: null },
    );
  }
  // Older key → the key's own window, NOT the 1.5.0 baseline.
  const d = decideWhatsNew({
    currentVersion: '1.5.2', lastSeenVersion: '1.5.1', entries: ENTRIES, hasExistingData: true,
  });
  assert.deepEqual(d.vm.entries.map((e) => e.version), ['1.5.2'],
    'a present key is authoritative — the baseline must not widen its window');
});

test('bridge: app.js reads the signal from the already-loaded workspace roster', async () => {
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  assert.ok(
    /const _hasExistingData = !!\(state\.workspace[\s\S]{0,200}artists\.length > 0\);/.test(app),
    'the signal is the workspace artist roster refreshWorkspace() already loaded',
  );
  assert.ok(/hasExistingData: _hasExistingData,/.test(app), 'and it is threaded into the decision');
  // No new channel was invented for this.
  assert.ok(
    !/window\.api\.[\w.]*\b(hasData|profileHasData)\b/.test(app),
    'no bespoke has-data IPC channel',
  );
});

test('decide: lastSeenVersion EQUAL to current shows nothing and writes nothing', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const d = decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion: '1.5.2', entries: ENTRIES });
  assert.deepEqual(d, { show: false, seed: false, vm: null });
});

test('decide: an OLDER lastSeenVersion shows only the entries in (lastSeen, current]', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const d = decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion: '1.5.1', entries: ENTRIES });
  assert.equal(d.show, true);
  assert.equal(d.seed, false);
  assert.equal(d.vm.version, '1.5.2');
  assert.deepEqual(d.vm.entries.map((e) => e.version), ['1.5.2']);
});

test('decide: a MULTI-VERSION gap lists every version in the window, newest first', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const d = decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion: '1.4.9', entries: ENTRIES });
  assert.equal(d.show, true);
  assert.deepEqual(d.vm.entries.map((e) => e.version), ['1.5.2', '1.5.1', '1.5.0']);
});

test('decide: a version NEWER than current is never shown (unreleased notes stay unseen)', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const withFuture = [{ version: '1.6.0', date: null, notes: ['Not shipped yet.'] }, ...ENTRIES];
  const d = decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion: '1.5.1', entries: withFuture });
  assert.deepEqual(d.vm.entries.map((e) => e.version), ['1.5.2']);
});

test('decide: a DOWNGRADE re-seeds and shows nothing', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const d = decideWhatsNew({ currentVersion: '1.5.0', lastSeenVersion: '1.5.2', entries: ENTRIES });
  assert.equal(d.show, false);
  assert.equal(d.seed, true);
});

test('decide: an update with NO notes in the window seeds and shows nothing (never an empty modal)', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const d = decideWhatsNew({ currentVersion: '1.5.2', lastSeenVersion: '1.5.1', entries: [] });
  assert.equal(d.show, false);
  assert.equal(d.seed, true);
  // Same when the entry exists but carries no readable notes.
  const empty = decideWhatsNew({
    currentVersion: '1.5.2',
    lastSeenVersion: '1.5.1',
    entries: [{ version: '1.5.2', date: '2026-08-29', notes: ['', '   '] }],
  });
  assert.equal(empty.show, false);
  assert.equal(empty.seed, true);
});

test('decide: no app version at all is a no-op (never claim a version we do not know)', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  for (const v of [null, '', 'not-a-version', undefined]) {
    assert.deepEqual(
      decideWhatsNew({ currentVersion: v, lastSeenVersion: '1.5.1', entries: ENTRIES }),
      { show: false, seed: false, vm: null },
      `currentVersion ${JSON.stringify(v)} must be inert`,
    );
  }
  assert.deepEqual(decideWhatsNew(), { show: false, seed: false, vm: null });
});

test('compareVersions orders numerically, not lexicographically', async () => {
  const { compareVersions } = await import(ADAPTER);
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0, '1.10.0 is newer than 1.9.0');
  assert.ok(compareVersions('1.5.2', '1.5.2') === 0);
  assert.ok(compareVersions('1.5', '1.5.1') < 0);
  assert.ok(compareVersions('1.6.0-beta.1', '1.6.0') === 0, 'a suffix never outranks its own release');
  assert.ok(compareVersions('garbage', '1.0.0') < 0, 'an unparseable version sorts below a real one');
});

// ---------------------------------------------------------------------------
// 2. loadWhatsNewInputs — the async seam degrades, never throws.
// ---------------------------------------------------------------------------

test('loadWhatsNewInputs returns inert inputs when the preload has no such surface', async () => {
  const prev = globalThis.window;
  globalThis.window = {};
  try {
    const { loadWhatsNewInputs } = await import(ADAPTER);
    assert.deepEqual(await loadWhatsNewInputs(), { entries: [], lastSeenVersion: null });
  } finally {
    globalThis.window = prev;
  }
});

test('loadWhatsNewInputs reads the changelog + lastSeenVersion and swallows a rejecting channel', async () => {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      app: { changelog: async () => ({ entries: ENTRIES }) },
      settings: { load: async () => ({ lastSeenVersion: '1.5.1', theme: 'dark' }) },
    },
  };
  try {
    const { loadWhatsNewInputs } = await import(ADAPTER);
    const got = await loadWhatsNewInputs();
    assert.equal(got.lastSeenVersion, '1.5.1');
    assert.equal(got.entries.length, 3);

    globalThis.window = {
      api: {
        app: { changelog: async () => { throw new Error('boom'); } },
        settings: { load: async () => { throw new Error('boom'); } },
      },
    };
    assert.deepEqual(await loadWhatsNewInputs(), { entries: [], lastSeenVersion: null });
  } finally {
    globalThis.window = prev;
  }
});

// ---------------------------------------------------------------------------
// 3 + 4. Render: escaping and delegated dismissal.
// ---------------------------------------------------------------------------

const HOSTILE = '<img src=x onerror="alert(1)"> & "quoted" \'notes\'';

test('render: every note is escaped — no live markup reaches the modal', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  const html = renderWhatsNewModal({
    version: HOSTILE,
    entries: [{ version: HOSTILE, date: HOSTILE, notes: [HOSTILE] }, { version: '1.5.1', date: null, notes: ['ok'] }],
  });
  assert.ok(!html.includes('<img src=x'), 'raw <img> must not survive');
  // The literal text "onerror=" DOES survive (as escaped prose) — what must not
  // survive is a live attribute, i.e. the quote that would open its value.
  assert.ok(!/onerror\s*=\s*["']/.test(html), 'no live onerror attribute');
  assert.ok(html.includes('onerror=&quot;'), 'the quote is escaped, so the attribute is inert text');
  assert.ok(html.includes('&lt;img src=x'), 'the note is rendered as escaped text');
  assert.ok(html.includes('&amp;'), 'ampersands escaped');
});

test('render: no inline on*= handler anywhere; dismissal is a delegated data-action', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  const html = renderWhatsNewModal({ version: '1.5.2', entries: [ENTRIES[0]] });
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, `inline handler found in:\n${html}`);
  assert.ok(!html.includes('javascript:'));
  // Three dismiss affordances: backdrop, ✕, and the confirm button.
  const hits = html.match(/data-action="whats-new-dismiss"/g) || [];
  assert.equal(hits.length, 3);
  assert.ok(html.includes('role="dialog"') && html.includes('aria-modal="true"'));
  assert.ok(html.includes('aria-labelledby="whats-new-title"'));
});

// Renderer-security send-back (Medium, 2026-08-29): aria-modal="true" is a
// promise with two halves. The Tab trap (components/dialog-focus.js, installed
// by the overlay module) keeps focus in; SOMETHING has to put it there first.
test('a11y: the dialog is focusable and focus is moved into it on open', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  const html = renderWhatsNewModal({ version: '1.5.2', entries: [ENTRIES[0]] });
  assert.match(
    html,
    /class="wn-modal[^"]*"[^>]*tabindex="-1"/,
    'the dialog itself must be programmatically focusable',
  );
  const overlay = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'overlays', 'whats-new.js'), 'utf8');
  assert.ok(
    overlay.includes("installDialogFocusTrap('.wn-modal')"),
    'the Tab trap half is installed by the overlay module',
  );
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  assert.ok(
    /import \{ focusFirstIn(, focusablesIn)? \} from '\.\/components\/dialog-focus\.js';/.test(app),
    'app.js takes the entry half from the shared component, not a private copy',
  );
  assert.ok(
    /if \(state\.whatsNew\) focusFirstIn\('\.wn-modal', '\.wn-ok'\);/.test(app),
    'focus lands on "Got it" once the boot render has mounted the dialog',
  );
  // …and it must run AFTER that render(), or the node does not exist yet.
  const renderIdx = app.indexOf('  render();\n  // "What\'s new" — the ENTRY half');
  const focusIdx = app.indexOf("focusFirstIn('.wn-modal', '.wn-ok')");
  assert.ok(renderIdx > -1 && focusIdx > renderIdx, 'the focus call follows the boot render');
});

test('render: nothing at all when there is nothing to say', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  assert.equal(renderWhatsNewModal(null), '');
  assert.equal(renderWhatsNewModal({ version: '1.5.2', entries: [] }), '');
});

test('render: one entry omits the per-version heading, several keep it', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  const one = renderWhatsNewModal({ version: '1.5.2', entries: [ENTRIES[0]] });
  assert.ok(!one.includes('wn-entry-head'), 'a single entry does not repeat its version');
  const many = renderWhatsNewModal({ version: '1.5.2', entries: [ENTRIES[0], ENTRIES[1]] });
  assert.ok(many.includes('Version 1.5.1'), 'a multi-version gap labels each section');
});

test('render: the product brand is Fanmetrics, never Green Door', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  const html = renderWhatsNewModal({ version: '1.5.2', entries: [ENTRIES[0]] });
  assert.ok(html.includes('Fanmetrics'));
  assert.ok(!/blue\s*key/i.test(html));
});

// ---------------------------------------------------------------------------
// 5. Dismiss persists lastSeenVersion.
// ---------------------------------------------------------------------------

test('dismiss: clears the popup, patches lastSeenVersion, and re-renders', async () => {
  const prev = globalThis.window;
  const patches = [];
  globalThis.window = {
    api: { settings: { patch: async (p) => { patches.push(p); return { success: true }; } } },
  };
  try {
    const { actions } = await import(OVERLAY);
    let rendered = 0;
    const ctx = { whatsNew: { version: '1.5.2', entries: [ENTRIES[0]] }, _render: () => { rendered += 1; } };
    await actions['whats-new-dismiss'](null, ctx, 'click');
    assert.equal(ctx.whatsNew, null, 'popup cleared');
    assert.equal(rendered, 1, 're-rendered once');
    // The patch is fire-and-forget; let the microtask queue drain.
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(patches, [{ lastSeenVersion: '1.5.2' }]);
  } finally {
    globalThis.window = prev;
  }
});

test('dismiss: non-click events are a no-op (event-type gating survives)', async () => {
  const { actions } = await import(OVERLAY);
  const ctx = { whatsNew: { version: '1.5.2', entries: [ENTRIES[0]] }, _render: () => {} };
  actions['whats-new-dismiss'](null, ctx, 'input');
  assert.ok(ctx.whatsNew, 'an input event must not dismiss the popup');
});

test('markVersionSeen never throws and reports a refused write', async () => {
  const prev = globalThis.window;
  try {
    const { markVersionSeen } = await import(ADAPTER);
    globalThis.window = {};
    assert.equal(await markVersionSeen('1.5.2'), false, 'no preload surface → false');
    globalThis.window = { api: { settings: { patch: async () => { throw new Error('nope'); } } } };
    assert.equal(await markVersionSeen('1.5.2'), false, 'a throwing patch → false, not a crash');
    globalThis.window = { api: { settings: { patch: async () => ({ success: false, error: 'x' }) } } };
    assert.equal(await markVersionSeen('1.5.2'), false, 'a refused patch → false');
    globalThis.window = { api: { settings: { patch: async () => ({ success: true }) } } };
    assert.equal(await markVersionSeen('1.5.2'), true);
    assert.equal(await markVersionSeen(''), false, 'an empty version is never written');
  } finally {
    globalThis.window = prev;
  }
});

// ---------------------------------------------------------------------------
// 6. The bundled changelog file itself.
// ---------------------------------------------------------------------------

test('config/changelog.json exists, parses, and describes the shipped version', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'config', 'changelog.json'), 'utf8');
  const parsed = JSON.parse(raw);
  assert.ok(Array.isArray(parsed.entries) && parsed.entries.length > 0);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const versions = parsed.entries.map((e) => e.version);
  assert.ok(
    versions.includes(pkg.version),
    `config/changelog.json has no entry for the shipped version ${pkg.version} `
    + `(every release adds its entry — see docs/PERF-1.5.2.md's ship checklist). Present: ${versions.join(', ')}`,
  );
  for (const e of parsed.entries) {
    assert.equal(typeof e.version, 'string');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.date), `entry ${e.version} needs an ISO date`);
    assert.ok(Array.isArray(e.notes) && e.notes.length > 0, `entry ${e.version} needs notes`);
    for (const n of e.notes) {
      assert.equal(typeof n, 'string');
      assert.ok(n.trim().length > 0);
      // Coworker language: no file paths, no code identifiers, no brand slip.
      assert.ok(!/[/\\]|`|\bnode_modules\b|\.js\b|\.json\b/.test(n), `note reads as jargon: ${n}`);
      assert.ok(!/blue\s*key/i.test(n), 'no Green Door branding');
    }
  }
});

test('config/**/* is in package.json build.files, so the changelog actually ships', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const files = (pkg.build && pkg.build.files) || [];
  const patterns = files.filter((f) => typeof f === 'string');
  assert.ok(
    patterns.some((p) => p === 'config/**/*' || p === 'config/**'),
    `build.files must bundle config/ — got: ${patterns.join(', ')}`,
  );
});

// ---------------------------------------------------------------------------
// 7. The wiring: contract/preload mirror, settings validation, app.js mount.
// ---------------------------------------------------------------------------

test('app:changelog is declared in the contract and mirrored in preload', () => {
  const contract = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-contract.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const handlers = fs.readFileSync(path.join(ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  assert.ok(contract.includes("CHANGELOG:            'app:changelog'"));
  assert.ok(preload.includes("CHANGELOG: 'app:changelog'"));
  assert.ok(preload.includes('changelog:        () => ipcRenderer.invoke(C.APP.CHANGELOG)'));
  assert.ok(handlers.includes('ipcMain.handle(CHANNELS.APP.CHANGELOG'));
});

test('lastSeenVersion is an allow-listed, string-only settings key', () => {
  const { validateSettingsPatch } = require(path.join(ROOT, 'electron', 'shared', 'validate.js'));
  assert.deepEqual(validateSettingsPatch({ lastSeenVersion: '1.5.2' }), { lastSeenVersion: '1.5.2' });
  assert.throws(() => validateSettingsPatch({ lastSeenVersion: 1.52 }), /lastSeenVersion/);
  assert.throws(() => validateSettingsPatch({ lastSeenVersion: null }), /lastSeenVersion/);
  assert.throws(() => validateSettingsPatch({ lastSeenVersionn: '1.5.2' }), /Unknown settings key/);
});

test('app.js mounts the overlay, seeds at boot, and gives it an Escape exit', () => {
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  assert.ok(app.includes('renderWhatsNewModal'), 'imports + renders the overlay');
  // 154-4/154-6 B1: the single `#app.innerHTML` concatenation became nine
  // per-overlay hosts. The what's-new modal keeps its exact slot — host #4,
  // right after the import modal, exactly where `${whatsNewHtml}` sat — and
  // gains what the split was FOR: its own commit. Its `modalin` entrance is an
  // entrance keyframe, so under the old single swap it replayed on every
  // unrelated render (6 restarts measured). A host whose markup is '' while it
  // is closed and is written once when it opens plays it exactly once per open.
  assert.ok(app.includes("['whatsnew', whatsNewHtml],"),
    'the overlay is mounted alongside the other overlays, in its own host');
  assert.ok(/OVERLAY_HOSTS = Object\.freeze\(\[[\s\S]*?'import',\s*'whatsnew',/.test(app),
    "and keeps its DOM slot right after the import modal");
  assert.ok(app.includes('decideWhatsNew('), 'the boot path asks for the decision');
  assert.ok(/Escape' && state\.whatsNew/.test(app), 'Escape dismisses it');
  const state = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
  assert.ok(/\bwhatsNew: null\b/.test(state), 'state field defaults to null');
});
