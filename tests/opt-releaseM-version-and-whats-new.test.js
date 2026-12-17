'use strict';

// 2026-09-24 optimize-16 · Release M — preparing 1.6.0.
//
// Pins:
//   1. the product version is 1.6.0 and agrees in every place it is written
//      (package.json, package-lock.json's two root stamps, the bundled
//      changelog's newest entry) — the running app reads app.getVersion(),
//      which is package.json's field, so these are the whole set.
//   2. the "What's new" sheet shows once per version, and never on a fresh
//      install's first run (that run seeds lastSeenVersion silently).
//   3. the 1.6 notes render as titled items with icons, escape everything, and
//      are driven by delegated data-actions only; reopening from Settings reads
//      the same bundled notes and records nothing on dismiss.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ADAPTER = 'file://' + path.join(ROOT, 'renderer', 'social', 'adapters', 'whats-new-adapter.js');
const OVERLAY = 'file://' + path.join(ROOT, 'renderer', 'social', 'overlays', 'whats-new.js');
const DIAG = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'settings', 'sections', 'diagnostics.js');
const ICONS = 'file://' + path.join(ROOT, 'renderer', 'social', 'icons.js');

// release-18 (2026-10-26): the shipped version moved to 1.8.0; the 1.6 pins
// below now ride on the newest entry the same way.
// 1.8.3 (2026-11-04): safety-net release
// 1.8.4 (2026-11-20): collector mode
const EXPECTED = '1.8.4';

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function changelogEntries() {
  return readJson('config/changelog.json').entries;
}

// ---------------------------------------------------------------------------
// 1. Version consistency.
// ---------------------------------------------------------------------------

test('version: 1.6.0 in package.json, package-lock.json and the newest changelog entry', () => {
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');
  assert.equal(pkg.version, EXPECTED, 'package.json is the version app.getVersion() reports');
  assert.equal(lock.version, pkg.version, 'package-lock.json root version mirrors package.json');
  assert.equal(lock.packages[''].version, pkg.version, 'package-lock.json packages[""] mirrors package.json');
  const entries = changelogEntries();
  assert.equal(entries[0].version, pkg.version, 'the newest changelog entry is the shipped version');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(entries[0].date));
});

test('version: no source file hardcodes the previous release as the running version', () => {
  // The About row and the updater read the version from the running app, never
  // from a constant. Guard the two renderer files that display or compare it.
  for (const rel of [
    'renderer/social/screens/settings/sections/diagnostics.js',
    'renderer/social/overlays/whats-new.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/['"]1\.5\.\d['"]/.test(src), `${rel} must not carry a literal 1.5.x version`);
  }
});

// ---------------------------------------------------------------------------
// 2. Shown once per version; never on a fresh install's first run.
// ---------------------------------------------------------------------------

test('decide: a fresh install on 1.6.0 shows nothing and seeds 1.6.0 silently', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const d = decideWhatsNew({
    currentVersion: EXPECTED, lastSeenVersion: null, entries: changelogEntries(), hasExistingData: false,
  });
  assert.deepEqual(d, { show: false, seed: true, vm: null });
});

test('decide: updating from 1.5.3 shows the 1.6.0 notes once, then never again', async () => {
  const { decideWhatsNew } = await import(ADAPTER);
  const entries = changelogEntries();
  const first = decideWhatsNew({ currentVersion: EXPECTED, lastSeenVersion: '1.8.3', entries, hasExistingData: true });
  assert.equal(first.show, true);
  assert.deepEqual(first.vm.entries.map((e) => e.version), [EXPECTED], 'only the 1.6.0 notes are in the window');
  // After dismissal lastSeenVersion is 1.6.0 — the next launch is quiet.
  const second = decideWhatsNew({ currentVersion: EXPECTED, lastSeenVersion: EXPECTED, entries, hasExistingData: true });
  assert.deepEqual(second, { show: false, seed: false, vm: null });
});

test('boot seeds through markVersionSeen, and dismiss records the version', async () => {
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  assert.ok(/if \(_whatsNew\.seed\) markVersionSeen\(state\.appVersion\);/.test(app),
    'the silent first-run seed is one call after the boot decision');
  const prev = globalThis.window;
  const patches = [];
  globalThis.window = { api: { settings: { patch: async (p) => { patches.push(p); return { success: true }; } } } };
  try {
    const { actions } = await import(OVERLAY);
    const ctx = { whatsNew: { version: EXPECTED, entries: [] }, _render: () => {} };
    actions['whats-new-dismiss'](null, ctx, 'click');
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(patches, [{ lastSeenVersion: EXPECTED }]);
  } finally {
    globalThis.window = prev;
  }
});

// ---------------------------------------------------------------------------
// 3. The 1.6 notes: titled items with icons, escaped, delegated actions.
// ---------------------------------------------------------------------------

test('items: every 1.6.0 note is a titled item whose icon exists; older notes stay plain', async () => {
  const { noteItem, selectWhatsNewEntries } = await import(ADAPTER);
  const { icon } = await import(ICONS);
  const entries = changelogEntries();
  const e16 = entries.find((e) => e.version === EXPECTED);
  assert.ok(e16.notes.length >= 1 && e16.notes.length <= 8, 'a few short items (a patch may have only one or two)');
  for (const n of e16.notes) {
    const it = noteItem(n);
    assert.ok(it.title, `note has a known title: ${n}`);
    assert.ok(it.icon && icon(it.icon, { size: 16 }).includes('<svg'), `icon "${it.icon}" is drawable`);
    assert.ok(it.text.length > 0 && it.text.length <= 220, `short: ${n}`);
  }
  // An em dash used as punctuation in an older note must not become a heading.
  const older = entries.find((e) => e.version === '1.5.3');
  if (older) for (const n of older.notes) assert.equal(noteItem(n).title, null, n);
  const picked = selectWhatsNewEntries(entries, '1.5.3', EXPECTED);
  assert.equal(picked[0].items.length, picked[0].notes.length, 'items ride beside notes');
});

const HOSTILE = '<img src=x onerror="alert(1)"> & "q"';

test('render: titled items escape title and text; only delegated data-actions', async () => {
  const { renderWhatsNewModal } = await import(OVERLAY);
  const html = renderWhatsNewModal({
    version: EXPECTED,
    entries: [{
      version: EXPECTED,
      date: '2026-09-24',
      notes: [HOSTILE],
      items: [{ icon: 'note', title: HOSTILE, text: HOSTILE }],
    }],
  });
  assert.ok(!html.includes('<img src=x'), 'no live markup');
  assert.ok(!/onerror\s*=\s*["']/.test(html), 'no live attribute');
  assert.ok(html.includes('&lt;img src=x'));
  assert.ok(html.includes('wn-note-title') && html.includes('<svg'), 'icon + title drawn');
  // Look inside tags only: the hostile string survives as escaped PROSE
  // ("onerror=&quot;…"), which is correct; a live attribute would sit in a tag.
  assert.equal(/<[^>]*\son[a-z]+\s*=/i.test(html), false, 'no inline on*= handler');
  assert.ok(!html.includes('javascript:'));
  const actions = html.match(/data-action="[^"]+"/g) || [];
  assert.ok(actions.length >= 3 && actions.every((a) => a === 'data-action="whats-new-dismiss"'));
  assert.ok(html.includes('role="dialog"') && html.includes('aria-modal="true"'));
  assert.ok(html.includes('lg lg--overlay') && html.includes('data-glass'), 'the shared glass sheet');
});

test('render: the real newest notes render with one icon per item', async () => {
  const { selectWhatsNewEntries } = await import(ADAPTER);
  const { renderWhatsNewModal } = await import(OVERLAY);
  const entries = selectWhatsNewEntries(changelogEntries(), '1.8.3', EXPECTED);
  const html = renderWhatsNewModal({ version: EXPECTED, entries });
  const items = html.match(/class="wn-note wn-note--item"/g) || [];
  assert.equal(items.length, entries[0].notes.length);
  assert.ok(html.includes(`What&#39;s new in ${EXPECTED}`) || html.includes(`What's new in ${EXPECTED}`));
  assert.ok(!/blue\s*key/i.test(html));
});

// ---------------------------------------------------------------------------
// Reopen from Settings › Diagnostics & about.
// ---------------------------------------------------------------------------

test('reopen VM: the running version, else the newest notes below it, else null', async () => {
  const { buildReopenWhatsNewVM } = await import(ADAPTER);
  const entries = changelogEntries();
  assert.equal(buildReopenWhatsNewVM(EXPECTED, entries).version, EXPECTED);
  assert.equal(buildReopenWhatsNewVM('1.8.5', entries).version, EXPECTED, 'a notes-less patch shows the newest notes below it');
  assert.equal(buildReopenWhatsNewVM('1.0.0', entries), null);
  assert.equal(buildReopenWhatsNewVM(null, entries), null);
  assert.equal(buildReopenWhatsNewVM(EXPECTED, entries).reopened, true);
});

test('reopen action: opens the sheet from the bundled notes; its dismiss records nothing', async () => {
  const prev = globalThis.window;
  const patches = [];
  globalThis.window = {
    api: {
      app: { changelog: async () => ({ entries: changelogEntries() }) },
      settings: {
        load: async () => ({ lastSeenVersion: EXPECTED }),
        patch: async (p) => { patches.push(p); return { success: true }; },
      },
    },
  };
  try {
    const { actions } = await import(OVERLAY);
    let renders = 0;
    const ctx = { appVersion: EXPECTED, whatsNew: null, _render: () => { renders += 1; } };
    await actions['whats-new-open'](null, ctx, 'click');
    assert.ok(ctx.whatsNew && ctx.whatsNew.version === EXPECTED && ctx.whatsNew.reopened);
    assert.equal(renders, 1);
    actions['whats-new-dismiss'](null, ctx, 'click');
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(ctx.whatsNew, null);
    assert.deepEqual(patches, [], 'a reopened sheet does not re-record the version');

    // Nothing bundled → a one-line notice, no empty sheet.
    globalThis.window.api.app.changelog = async () => ({ entries: [] });
    const ctx2 = { appVersion: EXPECTED, whatsNew: null, _render: () => {} };
    await actions['whats-new-open'](null, ctx2, 'click');
    assert.equal(ctx2.whatsNew, null);
    assert.ok(ctx2.notice && /No release notes/.test(ctx2.notice.text));

    // Non-click events are ignored.
    const ctx3 = { appVersion: EXPECTED, whatsNew: null, _render: () => {} };
    await actions['whats-new-open'](null, ctx3, 'input');
    assert.equal(ctx3.whatsNew, null);
  } finally {
    globalThis.window = prev;
  }
});

// 2026-09-25 optimize-16 w1a: "What's new" moved from Diagnostics & about to
// Settings › General › Updates (DESIGN-1.6 §5.9); the row itself is unchanged.
test('Settings › General carries the reopen button as a delegated action', async () => {
  const { whatsNewRow } = await import(DIAG);
  const html = whatsNewRow();
  assert.ok(html.includes('data-row="ab-whats-new"'));
  assert.ok(html.includes('data-action="whats-new-open"'));
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  // The action is registered globally by the overlay barrel, not per-route.
  const barrel = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'overlays', 'index.js'), 'utf8');
  assert.ok(barrel.includes('registerActions(whatsNewActions)'));
});
