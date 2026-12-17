'use strict';

// 1.5.2 — Settings › Data & storage, the REAL census.
//
// The section used to print a dated `310 MB` literal and a row that said
// "Store size on this device today · ◌ not captured", because nothing in the
// build measured the folder. `window.api.storage.census()` measures it now, and
// `window.api.storage.pruneBackups()` can delete the pre-migration snapshots
// retention no longer keeps. This file pins the renderer half of that wiring.
//
// What is asserted, and why each one is worth a test rather than a reading:
//
//   1 · ADAPTER SHAPING. The section renders from the adapter's view-model and
//       from nothing else, so the view-model is the contract. Three different
//       failures (no bridge · the call threw · the handler answered `{error}`)
//       must arrive as ONE `{ok:false, error}` shape, or the section grows
//       three absent states for one absence.
//
//   2 · ESCAPING THE OWNER'S OWN FILENAMES. The `other` bucket lists files the
//       app did not create. A file named `<img src=x onerror=alert(1)>.bak` is
//       a legal filename on this disk, and the owner can create one by accident
//       or on purpose; it must render as its NAME. This is the one place on
//       this screen where arbitrary external text reaches a face.
//
//   3 · PRUNE GATING. The prune deletes files. The button may exist only when
//       there is genuinely something to delete — `prunable` from the payload
//       AND more pre-migration snapshots than the retention floor — and the
//       destructive call may fire only out of the confirm step.
//
//   4 · HONEST OUTCOMES. A prune that deleted nothing says so. `0 deleted` is a
//       real result and must not round itself up into a success sentence.
//
//   5 · NO INLINE HANDLERS, in any of the four panel states.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

function readRenderer(rel) {
  return fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', rel), 'utf8');
}

// A window whose `api.storage` is whatever a test hands it. Installed and torn
// down per test so no case inherits another's bridge.
function installWindow(storage) {
  globalThis.window = { api: storage === null ? {} : { storage } };
}
function clearWindow() {
  delete globalThis.window;
}

// A payload in exactly the shape electron/v2/storage/census.js emits.
function censusPayload(over = {}) {
  return Object.assign({
    ok: true,
    root: '/Users/owner/Library/Application Support/fanmetrics',
    generatedAt: '2026-08-28T18:00:00.000Z',
    elapsedMs: 812,
    truncated: false,
    limits: { maxDepth: 12, maxEntries: 250000 },
    totalBytes: 1_234_567_890,
    totalFiles: 4312,
    categories: [
      { key: 'database', label: 'Database', bytes: 310_000_000, files: 3, managedByApp: true, prunable: false, truncated: false },
      { key: 'backups', label: 'Backups', bytes: 400_000_000, files: 9, managedByApp: true, prunable: true, truncated: false, preMigrationCount: 7 },
      { key: 'models', label: 'Local models', bytes: 0, files: 0, managedByApp: true, prunable: false, truncated: false },
      { key: 'browsers', label: 'Browser engines', bytes: 500_000_000, files: 900, managedByApp: true, prunable: false, truncated: false },
      { key: 'partitions', label: 'Login sessions', bytes: 24_000_000, files: 400, managedByApp: true, prunable: false, truncated: false },
      { key: 'logs', label: 'Logs', bytes: 500_000, files: 12, managedByApp: true, prunable: false, truncated: false },
      {
        key: 'other',
        label: 'Other files',
        bytes: 67_000,
        files: 2,
        managedByApp: false,
        prunable: false,
        truncated: false,
        entries: [
          { name: 'my-backup.bak', bytes: 60_000, mtime: '2026-08-01T00:00:00.000Z', isDirectory: false, isSymlink: false, notManagedByApp: true },
          { name: 'notes.txt', bytes: 7_000, mtime: null, isDirectory: false, isSymlink: false, notManagedByApp: true },
        ],
        entriesOmitted: 0,
      },
    ],
  }, over);
}

// The ready-state chassis VM the section renders from.
function readyVM(censusOver, pruneCell) {
  const cats = censusPayload(censusOver).categories.map((c) => Object.assign({}, c, {
    bytesLabel: `${c.bytes} B`,
    share: 0.1,
    entries: c.entries
      ? c.entries.map((e) => Object.assign({}, e, { bytesLabel: `${e.bytes} B` }))
      : undefined,
  }));
  const p = censusPayload(censusOver);
  return {
    dataStorage: {
      phase: 'ready',
      error: null,
      vm: {
        ok: true,
        root: p.root,
        generatedAt: p.generatedAt,
        elapsedMs: p.elapsedMs,
        truncated: p.truncated,
        limits: p.limits,
        totalBytes: p.totalBytes,
        totalLabel: '1.2 GB',
        totalFiles: p.totalFiles,
        categories: cats,
      },
    },
    dataPrune: pruneCell || null,
  };
}

// `row()`'s `nw()` renders a value with NON-BREAKING spaces, on purpose — a
// figure must not wrap mid-number. Tests read the prose, so they normalise the
// spaces back rather than asserting against `&nbsp;` runs.
function plain(html) {
  return String(html).replace(/&nbsp;/g, ' ');
}

// An inline handler is an ATTRIBUTE, so the probe is tag-scoped. A naive
// `\son\w+=` scan is worse than useless here: the escaped filename this suite
// deliberately feeds in contains the literal text ` onerror=alert(1)`, and a
// scan that flags its own fixture reports a defect that is in fact the fix
// working.
function hasInlineHandler(html) {
  return /<[a-z][^>]*\son[a-z]+\s*=/i.test(String(html));
}

// Comments quote the channel by name. A source probe that greps prose finds the
// documentation and calls it a call site.
function codeOnly(src) {
  return String(src)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · ADAPTER — formatBytes
// ═══════════════════════════════════════════════════════════════════════════

test('formatBytes: 0 bytes is a real measurement and prints as one', async () => {
  const { formatBytes } = await import(rendererUrl('adapters/settings-adapter.js'));
  assert.strictEqual(formatBytes(0), '0 B');
  assert.strictEqual(formatBytes(999), '999 B');
  assert.strictEqual(formatBytes(1000), '1.0 kB');
  assert.strictEqual(formatBytes(1_234_567), '1.2 MB');
  assert.strictEqual(formatBytes(412_000_000), '412 MB');
  assert.strictEqual(formatBytes(1_234_567_890), '1.2 GB');
});

test('C3 · formatBytes: rounding must not print a unit-crossing "1000" — it promotes instead', async () => {
  const { formatBytes } = await import(rendererUrl('adapters/settings-adapter.js'));
  // 999,950 B scales to 999.95 kB, which rounds to "1000.0" at one decimal —
  // the bug printed "1000 kB" instead of promoting to the next unit a hair
  // under the boundary. The DISPLAYED number and the DISPLAYED unit must
  // always agree with each other.
  assert.strictEqual(formatBytes(999_950), '1.0 MB');
  assert.strictEqual(formatBytes(999_950_000), '1.0 GB');
  assert.strictEqual(formatBytes(999_950_000_000), '1.0 TB');
  // Just below the rounding cliff, no promotion is warranted.
  assert.strictEqual(formatBytes(999_000), '999 kB');
  assert.strictEqual(formatBytes(994_000), '994 kB');
});

test('formatBytes: an absent figure is null, never a fabricated 0 B', async () => {
  const { formatBytes } = await import(rendererUrl('adapters/settings-adapter.js'));
  for (const bad of [null, undefined, NaN, -1, 'not a number', {}]) {
    assert.strictEqual(formatBytes(bad), null, `${String(bad)} should not format`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 1 · ADAPTER — loadStorageCensusVM
// ═══════════════════════════════════════════════════════════════════════════

test('loadStorageCensusVM shapes the payload and keeps the backend category ORDER', async () => {
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  installWindow({ census: async () => censusPayload() });
  try {
    const vm = await loadStorageCensusVM();
    assert.strictEqual(vm.ok, true);
    assert.deepStrictEqual(
      vm.categories.map((c) => c.key),
      ['database', 'backups', 'models', 'browsers', 'partitions', 'logs', 'other'],
      'the adapter must not sort — census.js emits a stable order on purpose',
    );
    assert.strictEqual(vm.totalLabel, '1.2 GB');
    assert.strictEqual(vm.totalFiles, 4312);
    assert.strictEqual(vm.generatedAt, '2026-08-28T18:00:00.000Z');
    assert.strictEqual(vm.root, '/Users/owner/Library/Application Support/fanmetrics');

    const backups = vm.categories.find((c) => c.key === 'backups');
    assert.strictEqual(backups.preMigrationCount, 7);
    assert.strictEqual(backups.prunable, true);
    assert.strictEqual(backups.bytesLabel, '400 MB');

    const other = vm.categories.find((c) => c.key === 'other');
    assert.strictEqual(other.managedByApp, false);
    assert.strictEqual(other.entries.length, 2);
    assert.strictEqual(other.entries[0].bytesLabel, '60 kB');
    assert.strictEqual(other.entriesOmitted, 0);
  } finally { clearWindow(); }
});

test('loadStorageCensusVM: a category share is null when the total is zero, never a zero-width claim', async () => {
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  installWindow({
    census: async () => censusPayload({
      totalBytes: 0,
      totalFiles: 0,
      categories: [{ key: 'database', label: 'Database', bytes: 0, files: 0, managedByApp: true, prunable: false, truncated: false }],
    }),
  });
  try {
    const vm = await loadStorageCensusVM();
    assert.strictEqual(vm.categories[0].share, null);
    assert.strictEqual(vm.categories[0].bytesLabel, '0 B', '0 bytes measured is still 0 bytes');
    assert.strictEqual(vm.totalLabel, '0 B');
  } finally { clearWindow(); }
});

test('loadStorageCensusVM passes truncated and entriesOmitted through untouched', async () => {
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  const p = censusPayload({ truncated: true });
  p.categories[6].entries = [];
  p.categories[6].entriesOmitted = 41;
  p.categories[0].truncated = true;
  installWindow({ census: async () => p });
  try {
    const vm = await loadStorageCensusVM();
    assert.strictEqual(vm.truncated, true);
    assert.strictEqual(vm.categories[0].truncated, true);
    assert.strictEqual(vm.categories[6].entriesOmitted, 41);
    assert.deepStrictEqual(vm.limits, { maxDepth: 12, maxEntries: 250000 });
  } finally { clearWindow(); }
});

test('loadStorageCensusVM normalises all three failure modes to ONE shape', async () => {
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));

  // (a) no bridge at all
  installWindow(null);
  let vm = await loadStorageCensusVM();
  assert.strictEqual(vm.ok, false);
  assert.match(vm.error, /not available/i);
  assert.deepStrictEqual(vm.categories, []);

  // (b) the call threw
  installWindow({ census: async () => { throw new Error('EPERM: operation not permitted'); } });
  vm = await loadStorageCensusVM();
  assert.strictEqual(vm.ok, false);
  assert.match(vm.error, /EPERM/);
  assert.deepStrictEqual(vm.categories, []);

  // (c) the handler answered { error }
  installWindow({ census: async () => ({ error: 'Database unavailable' }) });
  vm = await loadStorageCensusVM();
  assert.strictEqual(vm.ok, false);
  assert.strictEqual(vm.error, 'Database unavailable');

  // (d) a payload that is neither ok nor an error
  installWindow({ census: async () => ({}) });
  vm = await loadStorageCensusVM();
  assert.strictEqual(vm.ok, false);
  assert.ok(vm.error);

  clearWindow();
});

test('loadStorageCensusVM drops an entry with no name rather than rendering a nameless row', async () => {
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  const p = censusPayload();
  p.categories[6].entries = [{ bytes: 10 }, { name: 'real.bak', bytes: 20 }];
  installWindow({ census: async () => p });
  try {
    const vm = await loadStorageCensusVM();
    const other = vm.categories.find((c) => c.key === 'other');
    assert.strictEqual(other.entries.length, 1);
    assert.strictEqual(other.entries[0].name, 'real.bak');
  } finally { clearWindow(); }
});

// ═══════════════════════════════════════════════════════════════════════════
// 1 · ADAPTER — pruneStorageBackups
// ═══════════════════════════════════════════════════════════════════════════

test('pruneStorageBackups is argument-free and preserves every count, zeros included', async () => {
  const { pruneStorageBackups } = await import(rendererUrl('adapters/settings-adapter.js'));
  const calls = [];
  installWindow({
    pruneBackups: async (...args) => {
      calls.push(args);
      return { ok: true, scanned: 9, kept: 3, deleted: 0, failed: 0, invalid: 0, skipped: 0 };
    },
  });
  try {
    const r = await pruneStorageBackups();
    assert.deepStrictEqual(calls, [[]], 'a keep value must never cross this bridge');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.deleted, 0, '0 deleted must survive as 0, not vanish');
    assert.strictEqual(r.kept, 3);
    assert.strictEqual(r.scanned, 9);
  } finally { clearWindow(); }
});

test('pruneStorageBackups normalises its failures the same way the census does', async () => {
  const { pruneStorageBackups } = await import(rendererUrl('adapters/settings-adapter.js'));

  installWindow(null);
  let r = await pruneStorageBackups();
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /not available/i);

  installWindow({ pruneBackups: async () => { throw new Error('ENOENT'); } });
  r = await pruneStorageBackups();
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /ENOENT/);

  installWindow({ pruneBackups: async () => ({ error: 'Database unavailable' }) });
  r = await pruneStorageBackups();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'Database unavailable');

  clearWindow();
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE SECTION — four states, and each says which it is
// ═══════════════════════════════════════════════════════════════════════════

test('the disk panel with no VM says "not counted" and offers the count, not a zero', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = plain(mod.renderDataSection(null, {}));
  assert.match(html, /On this disk/);
  assert.match(html, /not counted/);
  assert.match(html, /data-action="sn-census-refresh"/);
  assert.ok(!/0 B/.test(html), 'an uncounted folder must not render as an empty one');
  // The retired dated literal must not come back with it.
  assert.ok(!/310 MB/.test(html), 'the dated byte literal is gone');
  assert.ok(!/Store size on this device today/.test(html));
});

test('the disk panel says it is counting while it counts, and shows no partial total', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = plain(mod.renderDataSection({ dataStorage: { phase: 'loading', vm: null, error: null } }, {}));
  assert.match(html, /counting…/);
  assert.match(html, /data-action="sn-census-refresh"/);
  assert.match(html, /<button[^>]*disabled/, 'the recount is inert while a count is running');
});

test('a failed count reports the failure and does not print a figure', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = mod.renderDataSection(
    { dataStorage: { phase: 'error', vm: null, error: 'EPERM: operation not permitted' } },
    {},
  );
  assert.match(plain(html), /count failed/);
  assert.match(plain(html), /EPERM/);
  assert.match(plain(html), /not counted/);
  assert.match(html, /data-action="sn-census-refresh"/);
});

test('a counted folder renders the total, every category and the instant it was taken', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = plain(mod.renderDataSection(readyVM(), {}));
  assert.match(html, /1\.2 GB/);
  assert.match(html, /4,312 files/);
  for (const label of ['Database', 'Backups', 'Local models', 'Browser engines', 'Login sessions', 'Logs', 'Other files']) {
    assert.ok(html.includes(label), `the ${label} category is missing`);
  }
  // 2026-09-25 optimize-16 w0b (u06 format kernel): the age is paired with its date ("Aug 28 · 28 days ago"),
  // and the face prose makes the date unbreakable (&nbsp;).
  assert.match(html, /counted (just now|(<span class="nd">)?[A-Z][a-z]{2}(&nbsp;| )\d)/, 'the panel kick must date the count');
});

// ═══════════════════════════════════════════════════════════════════════════
// 2b · LOGS PROVENANCE (B4/BUG-1, live-qa send-back) — the total sums bytes
// from a real directory OUTSIDE this app's counted folder (census.js:690,
// the OS log dir electron-log actually writes to). The renderer must say so
// on the Logs row and stop claiming the total is "everything in this app's
// folder" when that is no longer true.
// ═══════════════════════════════════════════════════════════════════════════

test('B4: an externalPath on the logs category renders as escaped provenance on that row', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const vm = readyVM();
  const logs = vm.dataStorage.vm.categories.find((c) => c.key === 'logs');
  logs.externalPath = '/Users/owner/Library/Logs/fanmetrics';
  const html = mod.renderDataSection(vm, {});
  assert.match(html, /sn-cenprov/, 'the logs row must carry its own provenance element');
  assert.ok(
    html.includes('/Users/owner/Library/Logs/fanmetrics'),
    'the external log directory path must be shown',
  );
});

test('B4: no externalPath on any category renders no provenance element at all', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = mod.renderDataSection(readyVM(), {});
  assert.ok(!/sn-cenprov/.test(html), 'an absent externalPath must not fabricate a provenance line');
});

test('B4: a hostile externalPath string renders escaped, never as markup', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const hostile = '<img src=x onerror=alert(1)>';
  const vm = readyVM();
  const logs = vm.dataStorage.vm.categories.find((c) => c.key === 'logs');
  logs.externalPath = hostile;
  const html = mod.renderDataSection(vm, {});
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the hostile path must render escaped');
  assert.ok(!hasInlineHandler(html), 'the hostile path must never become a live attribute');
});

test('B4: the total row stops claiming "everything in this app\'s folder" once logs has an external path', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));

  const plainVm = readyVM();
  const plainHtml = plain(mod.renderDataSection(plainVm, {}));
  assert.match(plainHtml, /Everything in this app.s folder/, 'the folder-only claim is the honest default when nothing is external');

  const externalVm = readyVM();
  const logs = externalVm.dataStorage.vm.categories.find((c) => c.key === 'logs');
  logs.externalPath = '/Users/owner/Library/Logs/fanmetrics';
  const externalHtml = plain(mod.renderDataSection(externalVm, {}));
  assert.ok(
    !/Everything in this app.s folder/.test(externalHtml),
    'the total row must not claim everything is in the app folder once logs sums an external directory',
  );
  assert.match(externalHtml, /plus its log folder/i, 'the corrected label must say the total also covers the log folder');
  assert.match(externalHtml, /log files it writes to a separate folder outside it/i, 'the corrected help copy must explain the total includes the external log folder');
});

test('a capped walk says "partial count — walk capped" in plain words', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const vm = readyVM();
  vm.dataStorage.vm.truncated = true;
  const html = plain(mod.renderDataSection(vm, {}));
  assert.match(html, /Partial count — walk capped/);
  assert.match(html, /floor/i, 'a capped total must be described as a floor, not a total');
});

test('a truncated walk with maxEntries but a non-numeric maxDepth falls through to the generic sentence', async () => {
  // Guards against interpolating a missing/non-numeric maxDepth into the help
  // line — which used to render the literal string "null levels deep".
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const vm = readyVM();
  vm.dataStorage.vm.truncated = true;
  vm.dataStorage.vm.limits = { maxEntries: 250000, maxDepth: null };
  const html = plain(mod.renderDataSection(vm, {}));
  assert.ok(!/null/.test(html), 'a non-numeric maxDepth must never reach the page as "null"');
  assert.match(html, /The walk stopped at its own cap, so the figures above are floors rather than totals\./);
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE OWNER'S OWN FILES — read-only, and escaped
// ═══════════════════════════════════════════════════════════════════════════

test('a file named like markup renders as its NAME and is inert', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const hostile = '<img src=x onerror=alert(1)>.bak';
  const vm = readyVM();
  const other = vm.dataStorage.vm.categories.find((c) => c.key === 'other');
  other.entries = [{ name: hostile, bytes: 10, bytesLabel: '10 B', mtime: null, isDirectory: false, isSymlink: false }];
  const html = mod.renderDataSection(vm, {});

  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;.bak'), 'the name must render escaped');
  assert.ok(!html.includes('<img'), 'no element may be constructed from a filename');
  assert.ok(!hasInlineHandler(html), 'and no handler attribute may appear anywhere in the output');
});

test('the root path and the error message are escaped too — both are external strings', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const vm = readyVM();
  vm.dataStorage.vm.root = '/Users/<script>alert(1)</script>/Library';
  let html = mod.renderDataSection(vm, {});
  assert.ok(!html.includes('<script>'), 'the walked path must not construct an element');
  assert.ok(html.includes('&lt;script&gt;'));

  html = mod.renderDataSection(
    { dataStorage: { phase: 'error', vm: null, error: '<script>alert(1)</script>' } },
    {},
  );
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('the other-files bucket carries a not-managed note and NO action of any kind', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const vm = readyVM();
  const html = mod.renderDataSection(vm, {});
  assert.match(html, /Not part of this app.s inventory/);
  assert.match(html, /nothing on this screen moves, prunes or deletes them/i);
  // The bucket must never claim the owner put these files there — the census
  // cannot know that, only that they are unrecognised (live-QA bug 3).
  assert.doesNotMatch(html, /you added/i);
  assert.doesNotMatch(html, /\byours\b/i);

  // Every action on the whole section, enumerated, across every prune-cell
  // phase — not just the phase-less ready state. The owner's files may never
  // add one, so the list is pinned rather than spot-checked.
  // 2026-09-25 optimize-16 w1ai-b: a settings bundle that was not read (this
  // fixture carries none) draws the §5.9 failed-read row, whose one control
  // is Retry (sn-retry-read: re-reads the settings; it touches no file).
  const allowed = [
    'sn-census-refresh', 'sn-open-export', 'sn-prune-backups', 'sn-prune-cancel',
    'sn-prune-confirm', 'sn-set-retention', 'sn-toggle-sheets-autosync', 'disc',
    'sn-retry-read',
  ];
  const pruneCells = [
    undefined,
    { phase: 'confirm', result: null, error: null },
    { phase: 'running', result: null, error: null },
    { phase: 'done', result: { ok: true, scanned: 9, kept: 3, deleted: 1, failed: 0, invalid: 0, skipped: 0 }, error: null },
    { phase: 'error', result: null, error: 'x' },
  ];
  for (const pruneCell of pruneCells) {
    const cellHtml = mod.renderDataSection(readyVM(undefined, pruneCell), {});
    const actions = [...cellHtml.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]).sort();
    for (const a of new Set(actions)) {
      assert.ok(allowed.includes(a), `unexpected action on Data & storage (prune cell ${JSON.stringify(pruneCell)}): ${a}`);
    }
  }
});

test('an other-bucket entry list that was omitted says so instead of reading as empty', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const vm = readyVM();
  const other = vm.dataStorage.vm.categories.find((c) => c.key === 'other');
  other.entries = [];
  other.entriesOmitted = 41;
  const html = plain(mod.renderDataSection(vm, {}));
  assert.match(html, /41 more/);
  assert.ok(!/Loose files/.test(html), '"none" is a different claim from "not listed"');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 · PRUNE GATING
// ═══════════════════════════════════════════════════════════════════════════

test('the prune button appears only above the retention floor', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const { PRE_MIGRATION_KEEP } = await import(rendererUrl('adapters/settings-adapter.js'));
  assert.strictEqual(PRE_MIGRATION_KEEP, 3, 'mirrors MAX_PRE_MIGRATION_BACKUPS in electron/v2/db/backup.js');

  const withCount = (n, extra) => {
    const vm = readyVM();
    const b = vm.dataStorage.vm.categories.find((c) => c.key === 'backups');
    b.preMigrationCount = n;
    Object.assign(b, extra || {});
    return mod.renderDataSection(vm, {});
  };

  assert.match(withCount(7), /data-action="sn-prune-backups"/, '7 > 3: there is something to prune');
  assert.ok(!/data-action="sn-prune-backups"/.test(withCount(3)), 'at the floor a prune deletes nothing');
  assert.ok(!/data-action="sn-prune-backups"/.test(withCount(0)));
  assert.ok(!/data-action="sn-prune-backups"/.test(withCount(null)), 'an uncounted backups folder offers no prune');
  assert.ok(
    !/data-action="sn-prune-backups"/.test(withCount(9, { prunable: false })),
    'the payload decides what is prunable, not this screen',
  );
});

test('the prune asks before it deletes, and the confirm carries a cancel', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = mod.renderDataSection(readyVM(undefined, { phase: 'confirm', result: null, error: null }), {});
  assert.match(html, /data-action="sn-prune-confirm"/);
  assert.match(html, /data-action="sn-prune-cancel"/);
  assert.ok(!/data-action="sn-prune-backups"/.test(html), 'the ask is replaced by the answer, not stacked on it');
  assert.match(html, /permanently/i, 'the confirm must say what it does');
});

test('a prune that deleted nothing SAYS it deleted nothing', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = plain(mod.renderDataSection(readyVM(undefined, {
    phase: 'done',
    result: { ok: true, scanned: 3, kept: 3, deleted: 0, failed: 0, invalid: 0, skipped: 0 },
    error: null,
  }), {}));
  assert.match(html, /nothing deleted/);
  assert.match(html, /3 scanned/);
  assert.match(html, /3 kept/);
  assert.match(html, /0 deleted/);
});

test('a prune that deleted files reports the count, and a failure is not dressed as a success', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  let html = plain(mod.renderDataSection(readyVM(undefined, {
    phase: 'done',
    result: { ok: true, scanned: 9, kept: 3, deleted: 6, failed: 0, invalid: 0, skipped: 0 },
    error: null,
  }), {}));
  assert.match(html, /6 deleted/);

  html = plain(mod.renderDataSection(readyVM(undefined, {
    phase: 'done',
    result: { ok: true, scanned: 9, kept: 3, deleted: 5, failed: 1, invalid: 0, skipped: 0 },
    error: null,
  }), {}));
  assert.match(html, /1 could not be deleted/);
  assert.match(html, /glyphm--bad/, 'a partial failure carries the broken glyph, not the set one');

  html = plain(mod.renderDataSection(readyVM(undefined, { phase: 'error', result: null, error: 'Database unavailable' }), {}));
  assert.match(html, /did not run/);
  assert.match(html, /Database unavailable/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 · HANDLERS AND THE ON-DEMAND CONTRACT
// ═══════════════════════════════════════════════════════════════════════════

test('every census control has a registered delegated handler', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  for (const name of ['sn-census-refresh', 'sn-prune-backups', 'sn-prune-cancel', 'sn-prune-confirm']) {
    assert.strictEqual(typeof mod.dataSectionActions[name], 'function', `${name} has no handler`);
  }
});

test('the section loader walks the folder ONCE — a second entry reuses the reading', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  let calls = 0;
  installWindow({ census: async () => { calls += 1; return censusPayload(); } });
  try {
    const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };
    await mod.loadDataSection(state);
    // The loading cell is published BEFORE the walk resolves, so the paint the
    // loader returns into already shows the counting state.
    assert.strictEqual(state.settingsChassis.dataStorage.phase, 'loading');
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(state.settingsChassis.dataStorage.phase, 'ready');
    assert.strictEqual(calls, 1);

    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(calls, 1, 'a re-entry must not re-walk the whole folder');
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

test('an armed prune confirm does not survive leaving and re-entering the section', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  installWindow({ census: async () => censusPayload() });
  try {
    const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };
    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));

    // Arm the confirm step, as if the owner clicked "prune" then routed away
    // before answering it.
    await mod.dataSectionActions['sn-prune-backups'](null, state, 'click');
    assert.strictEqual(state.settingsChassis.dataPrune.phase, 'confirm');

    // Re-entering the section (loadDataSection runs again on route return)
    // must disarm the confirm rather than leave a destructive action primed.
    await mod.loadDataSection(state);
    assert.strictEqual(state.settingsChassis.dataPrune, null, 'a re-entry must not carry an armed confirm forward');
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

test('a failed walk is not retried on a loop — the owner asks again', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  let calls = 0;
  installWindow({ census: async () => { calls += 1; return { error: 'EPERM' }; } });
  try {
    const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };
    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(state.settingsChassis.dataStorage.phase, 'error');
    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(calls, 1);

    // …but the button does re-ask.
    await mod.dataSectionActions['sn-census-refresh'](null, state, 'click');
    assert.strictEqual(calls, 2);
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

test('the destructive prune fires ONLY out of the confirm step', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  let pruned = 0;
  installWindow({
    census: async () => censusPayload(),
    pruneBackups: async () => { pruned += 1; return { ok: true, scanned: 9, kept: 3, deleted: 6, failed: 0, invalid: 0, skipped: 0 }; },
  });
  try {
    const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };

    // Out of the blue: refused.
    await mod.dataSectionActions['sn-prune-confirm'](null, state, 'click');
    assert.strictEqual(pruned, 0, 'a prune with no confirm behind it must delete nothing');

    // Ask, then cancel: still nothing.
    await mod.dataSectionActions['sn-prune-backups'](null, state, 'click');
    assert.strictEqual(state.settingsChassis.dataPrune.phase, 'confirm');
    await mod.dataSectionActions['sn-prune-cancel'](null, state, 'click');
    assert.strictEqual(state.settingsChassis.dataPrune, null);
    await mod.dataSectionActions['sn-prune-confirm'](null, state, 'click');
    assert.strictEqual(pruned, 0);

    // Ask, then confirm: it runs once, reports, and recounts.
    await mod.dataSectionActions['sn-prune-backups'](null, state, 'click');
    await mod.dataSectionActions['sn-prune-confirm'](null, state, 'click');
    assert.strictEqual(pruned, 1);
    assert.strictEqual(state.settingsChassis.dataPrune.phase, 'done');
    assert.strictEqual(state.settingsChassis.dataPrune.result.deleted, 6);
    assert.strictEqual(state.settingsChassis.dataStorage.phase, 'ready', 'the figures are recounted after a delete');
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

// ═══════════════════════════════════════════════════════════════════════════
// 6 · SOURCE CONFORMANCE
// ═══════════════════════════════════════════════════════════════════════════

test('no inline on* handler in any of the four panel states', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const states = [
    null,
    { dataStorage: { phase: 'loading', vm: null, error: null } },
    { dataStorage: { phase: 'error', vm: null, error: 'nope' } },
    readyVM(),
    readyVM(undefined, { phase: 'confirm', result: null, error: null }),
    readyVM(undefined, { phase: 'running', result: null, error: null }),
  ];
  for (const vm of states) {
    const html = mod.renderDataSection(vm, {});
    assert.ok(!hasInlineHandler(html), 'inline handler found in a Data & storage state');
    assert.ok(!/href="javascript:/i.test(html));
  }
});

test('the section reaches storage only through window.api — no Node in the renderer', () => {
  const src = codeOnly(readRenderer('screens/settings/sections/data.js'));
  assert.ok(!/require\(/.test(src));
  assert.ok(!/\bfs\./.test(src));
  assert.ok(!/child_process|__dirname|process\.\w/.test(src));
  // The IPC call itself belongs to the adapter, not the section.
  assert.ok(!/window\.api\.storage/.test(src), 'the section must not call the bridge directly');

  const adapter = codeOnly(readRenderer('adapters/settings-adapter.js'));
  assert.match(adapter, /api\.storage\.census/);
  assert.match(adapter, /api\.storage\.pruneBackups/);
});

test('the retired "nothing measures storage" claim is gone from the gap note', async () => {
  const { SETTINGS_GAPS } = await import(rendererUrl('adapters/settings-adapter.js'));
  const text = `${SETTINGS_GAPS.storeCensus.statement} ${SETTINGS_GAPS.storeCensus.explanation}`;
  assert.ok(
    !/nothing in this build measures how much space/i.test(text),
    'that sentence is false as of the storage census and must not print beside a live figure',
  );
  assert.match(text, /row/i, 'what SURVIVES of D-12 is the per-platform row census');
});

// ═══════════════════════════════════════════════════════════════════════════
// 7 · C1 — CONCURRENCY: "Count again" vs a prune in flight
// ═══════════════════════════════════════════════════════════════════════════

test('C1: sn-census-refresh is ignored while a prune is running, so no second walk races the post-prune recount', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  let censusCalls = 0;
  let resolvePrune;
  const prunePromise = new Promise((resolve) => { resolvePrune = resolve; });
  installWindow({
    census: async () => { censusCalls += 1; return censusPayload(); },
    pruneBackups: async () => {
      await prunePromise;
      return { ok: true, scanned: 9, kept: 3, deleted: 6, failed: 0, invalid: 0, skipped: 0 };
    },
  });
  try {
    const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };
    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(censusCalls, 1);

    await mod.dataSectionActions['sn-prune-backups'](null, state, 'click');
    const confirmPromise = mod.dataSectionActions['sn-prune-confirm'](null, state, 'click');

    // The prune is now "running" (its own async work is blocked on
    // `prunePromise`). A click on "Count again" landing in this window must
    // be refused outright, not merely disabled in the UI.
    await mod.dataSectionActions['sn-census-refresh'](null, state, 'click');
    assert.strictEqual(censusCalls, 1, 'a recount must not start while a prune is in flight');

    resolvePrune();
    await confirmPromise;
    // The post-prune recount this same confirm triggers still runs exactly
    // once, on schedule.
    assert.strictEqual(censusCalls, 2);
    assert.strictEqual(state.settingsChassis.dataPrune.phase, 'done');
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

test('C1: the recount button is rendered disabled while a prune is running', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = mod.renderDataSection(readyVM(undefined, { phase: 'running', result: null, error: null }), {});
  const recountTag = html.match(/<button[^>]*data-action="sn-census-refresh"[^>]*>/);
  assert.ok(recountTag, 'the recount control must still be present while pruning');
  assert.match(recountTag[0], /disabled/, '"Count again" must not be clickable while a prune is running');
});

test('C1: a cancel that lands while the post-prune recount is running wins over the stale "done" outcome', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  let censusCalls = 0;
  let resolveSecondCensus;
  installWindow({
    census: async () => {
      censusCalls += 1;
      if (censusCalls === 2) {
        // The SECOND call is the post-prune recount. Hold it open so a
        // cancel can land while it is still in flight.
        await new Promise((resolve) => { resolveSecondCensus = resolve; });
      }
      return censusPayload();
    },
    pruneBackups: async () => ({ ok: true, scanned: 9, kept: 3, deleted: 6, failed: 0, invalid: 0, skipped: 0 }),
  });
  try {
    const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };
    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));

    await mod.dataSectionActions['sn-prune-backups'](null, state, 'click');
    const confirmPromise = mod.dataSectionActions['sn-prune-confirm'](null, state, 'click');

    // Let the confirm handler run through the (synchronous-resolving) delete
    // and into the post-prune recount, where it is now parked on
    // `resolveSecondCensus`.
    await new Promise((r) => setTimeout(r, 5));

    // The race: a cancel — dispatched directly, the same way the existing
    // "destructive prune fires ONLY out of the confirm step" test above
    // exercises actions without going through the DOM — arrives while that
    // recount is still running.
    await mod.dataSectionActions['sn-prune-cancel'](null, state, 'click');
    assert.strictEqual(state.settingsChassis.dataPrune, null, 'the cancel applies immediately');

    resolveSecondCensus();
    await confirmPromise;

    assert.strictEqual(
      state.settingsChassis.dataPrune,
      null,
      'the stale "done" outcome must not overwrite the cancel that landed in between (C1)',
    );
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

// ═══════════════════════════════════════════════════════════════════════════
// 8 · C2 — "Count again" must visibly repaint into the counting state
// ═══════════════════════════════════════════════════════════════════════════

test('C2: clicking "Count again" repaints into the counting state before the walk resolves', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  mod._resetDataSectionState();
  installWindow({ census: async () => censusPayload() });
  const state = { route: 'settings', settingsSectionId: 'data', settingsChassis: {}, _render: () => {} };
  try {
    await mod.loadDataSection(state);
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(state.settingsChassis.dataStorage.phase, 'ready');

    let resolveSecond;
    const secondCensus = new Promise((resolve) => { resolveSecond = resolve; });
    installWindow({ census: async () => { await secondCensus; return censusPayload(); } });

    let sawLoadingRepaint = false;
    state._render = () => {
      if (state.settingsChassis.dataStorage.phase === 'loading') sawLoadingRepaint = true;
    };

    const clickPromise = mod.dataSectionActions['sn-census-refresh'](null, state, 'click');
    // Give the handler a turn to publish + repaint the loading cell — it must
    // not need the whole walk to finish to do so (that is the C2 bug: the
    // loading cell used to be published but never actually repainted for a
    // click, only for the section's own first paint).
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(sawLoadingRepaint, true, '"Count again" must repaint the counting state on its own, not wait for dispatch() to settle');

    resolveSecond();
    await clickPromise;
    assert.strictEqual(state.settingsChassis.dataStorage.phase, 'ready');
  } finally { clearWindow(); mod._resetDataSectionState(); }
});

// ═══════════════════════════════════════════════════════════════════════════
// 9 · C4 — ROBUSTNESS against additive payload extension
// ═══════════════════════════════════════════════════════════════════════════
//
// Another unit is extending the census payload additively (a new app-owned
// category, and a logs-path field on the logs category). These tests are
// written against the payload SHAPE generically, so they hold regardless of
// whether that unit's own code has landed yet.

test('C4: an unrecognised extra category in the payload renders via the generic path without crashing', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  const p = censusPayload();
  // An app-owned category this file has never heard of.
  p.categories.push({
    key: 'appState', label: 'App state', bytes: 12_000, files: 4,
    managedByApp: true, prunable: false, truncated: false,
  });
  installWindow({ census: async () => p });
  try {
    const vm = await loadStorageCensusVM();
    assert.strictEqual(vm.ok, true);
    const appState = vm.categories.find((c) => c.key === 'appState');
    assert.ok(appState, 'an unrecognised category must still be shaped, not dropped');
    assert.strictEqual(appState.bytesLabel, '12 kB');

    const html = mod.renderDataSection({ dataStorage: { phase: 'ready', vm, error: null }, dataPrune: null }, {});
    assert.match(html, /App state/, 'an unrecognised category renders generically, by its own label');
  } finally { clearWindow(); }
});

test('C4: a logs category carrying an extra path field renders fine and does not leak the field as a value', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  const p = censusPayload();
  const logs = p.categories.find((c) => c.key === 'logs');
  logs.path = '/Users/owner/Library/Application Support/fanmetrics/logs';
  installWindow({ census: async () => p });
  try {
    const vm = await loadStorageCensusVM();
    const shapedLogs = vm.categories.find((c) => c.key === 'logs');
    assert.ok(shapedLogs);
    assert.strictEqual(shapedLogs.path, undefined, 'an unrecognised field must not pass through the shaping boundary');

    const html = mod.renderDataSection({ dataStorage: { phase: 'ready', vm, error: null }, dataPrune: null }, {});
    assert.ok(!html.includes(logs.path), 'the raw path string must not reach the rendered output');
  } finally { clearWindow(); }
});

test('C4: an appState-like category plus a logs path together do not crash the four-state panel', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const { loadStorageCensusVM } = await import(rendererUrl('adapters/settings-adapter.js'));
  const p = censusPayload();
  p.categories.find((c) => c.key === 'logs').path = '/some/logs/path';
  p.categories.push({
    key: 'appState', label: 'App state', bytes: 0, files: 0,
    managedByApp: true, prunable: false, truncated: false,
  });
  installWindow({ census: async () => p });
  try {
    const vm = await loadStorageCensusVM();
    assert.doesNotThrow(() => mod.renderDataSection({ dataStorage: { phase: 'ready', vm, error: null }, dataPrune: null }, {}));
  } finally { clearWindow(); }
});
