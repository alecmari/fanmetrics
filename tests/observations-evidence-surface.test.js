'use strict';

// ---------------------------------------------------------------------------
// OBS-RM · the RENDERER half — adapters/observations-adapter.js and the
// Settings › Sync "Received evidence" panel it feeds.
//
// WHAT IS PINNED
//   1. THE BRIDGE PATH IS REAL. The adapter's `window.api.*` path is derived
//      from the ADAPTER'S OWN SOURCE and checked against electron/preload.js's
//      real api shape. This is the bridge-path-stubbing trap
//      (tests/settings-live-qa-doorways.test.js UNIT 1): a stub written to the
//      path the adapter probes proves only that the adapter agrees with itself.
//   2. THREE STATES, THREE SENTENCES. No bridge / read failed / read-and-empty
//      are three different renderings, and the two that mean "nothing to show"
//      never wear the successful one's clothes.
//   3. A REAL ZERO PRINTS. `cells: 0` renders as a stated zero with the `unset`
//      glyph; `null` (not read) renders as an absence. `|| 0` anywhere in this
//      chain would collapse them.
//   4. THE D3 BANNER. `IMPORTED_SNAPSHOT_NOTE` is ONE constant, and all THREE
//      surfaces that print it (this panel's foot, the legacy Workspace
//      screen's import row, and the live Settings › Workspace section's
//      Workspace-transfer panel) import it rather than retyping the sentence.
//   5. ESCAPING + DELEGATION. Adversarial strings from the payload reach the
//      HTML escaped, and the panel adds no `on*` attribute and no control.
//
// Pure renderer. No Electron, no DB.
// ---------------------------------------------------------------------------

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

function withApi(api, fn) {
  const prev = globalThis.window;
  globalThis.window = { api };
  return Promise.resolve()
    .then(fn)
    .finally(() => { globalThis.window = prev; });
}

/** A read-model answer in the shape `v2:observations:load` actually returns. */
function evidencePayload(over = {}) {
  return {
    accountId: null,
    read: true,
    reason: null,
    totals: { cells: 6, rows: 8, supersededRows: 2, subjects: 2 },
    phases: {
      snapshots: { phase: 'snapshots', cells: 3, rows: 4, latestCapturedAt: '2026-08-03T12:00:00.000Z', latestReceivedAt: '2026-08-03T12:05:00.000Z' },
      postMetrics: { phase: 'postMetrics', cells: 2, rows: 3, latestCapturedAt: '2026-08-03T12:00:00.000Z', latestReceivedAt: '2026-08-03T12:10:00.000Z' },
      comments: { phase: 'comments', cells: 1, rows: 1, latestCapturedAt: '2026-08-03T12:00:00.000Z', latestReceivedAt: '2026-08-03T12:10:02.000Z' },
    },
    lanes: [
      { lane: 'received', cells: 5, phases: { snapshots: 3, postMetrics: 2, comments: 0 }, collectorIds: ['scrape'], latestCapturedAt: '2026-08-03T12:00:00.000Z', latestReceivedAt: '2026-08-03T12:10:00.000Z' },
      { lane: 'local', cells: 1, phases: { snapshots: 0, postMetrics: 0, comments: 1 }, collectorIds: ['scrape'], latestCapturedAt: '2026-08-03T12:00:00.000Z', latestReceivedAt: '2026-08-03T12:10:02.000Z' },
    ],
    devices: [{ deviceId: null, basis: 'not-recorded', lane: 'received', cells: 6, latestReceivedAt: '2026-08-03T12:10:02.000Z' }],
    subjects: [],
    subjectsTruncated: false,
    latestArrival: { receivedAt: '2026-08-03T12:10:02.000Z', capturedAt: '2026-08-03T12:00:00.000Z', lane: 'local' },
    quarantine: { rows: 0, latestAt: null, reasons: [] },
    ...over,
  };
}

const EMPTY_PAYLOAD = Object.freeze({
  accountId: null,
  read: true,
  reason: null,
  totals: { cells: 0, rows: 0, supersededRows: 0, subjects: 0 },
  phases: {
    snapshots: { phase: 'snapshots', cells: 0, rows: 0, latestCapturedAt: null, latestReceivedAt: null },
    postMetrics: { phase: 'postMetrics', cells: 0, rows: 0, latestCapturedAt: null, latestReceivedAt: null },
    comments: { phase: 'comments', cells: 0, rows: 0, latestCapturedAt: null, latestReceivedAt: null },
  },
  lanes: [],
  devices: [],
  subjects: [],
  subjectsTruncated: false,
  latestArrival: null,
  quarantine: { rows: 0, latestAt: null, reasons: [] },
});

// ═══ 1 · THE BRIDGE PATH IS REAL ════════════════════════════════════════════

test('OBS-RM bridge: the adapter probes a path the REAL preload exposes', () => {
  const adapterSrc = readRenderer('adapters/observations-adapter.js');
  // Every `api.<namespace>.<sub>.<method>` path the adapter reaches for. Only
  // FULL method paths are checked — the two-segment `api.v2.observations` the
  // existence guard also produces names a namespace, not a method.
  const paths = new Set();
  const re = /\bapi\.((?:[a-zA-Z0-9_$]+\.){2,3}[a-zA-Z0-9_$]+)\b/g;
  let m;
  while ((m = re.exec(adapterSrc)) !== null) paths.add(m[1]);
  assert.ok(paths.size > 0, 'the adapter must actually reach for a bridge path');

  const preloadSrc = fs.readFileSync(
    path.resolve(__dirname, '..', 'electron', 'preload.js'), 'utf8',
  );
  for (const dotted of paths) {
    const leaf = dotted.split('.').pop();
    const namespace = dotted.split('.').slice(-2, -1)[0];
    // The preload must declare the namespace AND the leaf method on it. A
    // hallucinated `v2.sync.runOnce`-style path fails here, which is exactly
    // the send-back this assertion exists for.
    assert.match(
      preloadSrc,
      new RegExp(`${namespace}:\\s*\\{[\\s\\S]{0,400}?\\b${leaf}\\s*:`),
      `the adapter probes api.${dotted} but electron/preload.js exposes no such method`,
    );
  }
});

test('OBS-RM bridge: the adapter is the ONLY renderer module touching this channel', () => {
  // ADAPTER LAW: `window.api.v2.observations` has exactly one renderer caller.
  const root = path.resolve(__dirname, '..', 'renderer', 'social');
  const hits = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')
        && /api\.v2\.observations/.test(fs.readFileSync(full, 'utf8'))) hits.push(full);
    }
  }(root));
  assert.deepEqual(
    hits.map((f) => path.relative(root, f)),
    ['adapters/observations-adapter.js'],
    'only the adapter may touch the bridge — a view reaching it directly breaks the adapter law',
  );
});

// ═══ 2 · THREE STATES, THREE SENTENCES ══════════════════════════════════════

test('OBS-RM adapter: no bridge is `available:false` with a null read — not an empty answer', async () => {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  await withApi({}, async () => {
    const vm = await loadReceivedEvidenceVM(null);
    assert.equal(vm.available, false);
    assert.equal(vm.read, null, '"there is no channel" is not "the store said nothing"');
    assert.equal(vm.cells, null);
    assert.deepEqual(vm.errors, ['observations-bridge']);
  });
});

test('OBS-RM adapter: a read:false answer keeps its reason and never reports 0 cells', async () => {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  await withApi({
    v2: { observations: { load: async () => ({ read: false, reason: 'no-database', totals: { cells: 0, rows: 0, supersededRows: 0, subjects: 0 }, phases: {}, lanes: [], devices: [], subjects: [], latestArrival: null, quarantine: null }) } },
  }, async () => {
    const vm = await loadReceivedEvidenceVM(null);
    assert.equal(vm.available, true);
    assert.equal(vm.read, false);
    assert.equal(vm.reason, 'no-database');
    assert.equal(vm.phases, null, 'phase counts from a failed read are not counts of anything');
  });
});

test('OBS-RM adapter: a boundary refusal is an error, not a read:false store answer', async () => {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  await withApi({
    v2: { observations: { load: async () => ({ error: 'subjectLimit must be an integer between 1 and 500' }) } },
  }, async () => {
    const vm = await loadReceivedEvidenceVM(null);
    assert.ok(vm.errors.includes('observations-refused'));
    assert.match(vm.reason, /subjectLimit/);
    assert.equal(vm.cells, null);
  });
});

test('OBS-RM adapter: a thrown bridge call is contained and reported', async () => {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  await withApi({
    v2: { observations: { load: async () => { throw new Error('boom'); } } },
  }, async () => {
    const vm = await loadReceivedEvidenceVM(null);
    assert.equal(vm.available, false, 'nothing came back, so nothing is claimed');
    assert.ok(vm.errors.includes('observations'));
  });
});

test('OBS-RM adapter: the device-wide read passes an explicit null, never undefined', async () => {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  const seen = [];
  await withApi({
    v2: { observations: { load: async (...args) => { seen.push(args); return EMPTY_PAYLOAD; } } },
  }, async () => {
    await loadReceivedEvidenceVM();
    await loadReceivedEvidenceVM('acc-1');
  });
  assert.deepEqual(seen[0], [null, null]);
  assert.deepEqual(seen[1], ['acc-1', null]);
});

test('OBS-RM adapter: a populated read carries lanes, phases and the arrival through', async () => {
  const { loadReceivedEvidenceVM, LANES } = await import(rendererUrl('adapters/observations-adapter.js'));
  await withApi({
    v2: { observations: { load: async () => evidencePayload() } },
  }, async () => {
    const vm = await loadReceivedEvidenceVM(null);
    assert.equal(vm.read, true);
    assert.equal(vm.cells, 6);
    assert.equal(vm.rows, 8);
    assert.equal(vm.supersededRows, 2);
    assert.equal(vm.phases.postMetrics.cells, 2);
    assert.equal(vm.lanes.length, 2);
    assert.equal(vm.lanes[0].key, 'received');
    assert.equal(vm.lanes[0].label, LANES.received.label, 'the lane sentence is not retyped per surface');
    assert.equal(vm.latestArrival.receivedAt, '2026-08-03T12:10:02.000Z');
    // The device bucket keeps its honest `null` rather than inventing a name.
    assert.equal(vm.devices[0].deviceId, null);
    assert.equal(vm.devices[0].basis, 'not-recorded');
  });
});

// ═══ 3 · THE PANEL ══════════════════════════════════════════════════════════

async function renderSync(evidence) {
  const mod = await import(rendererUrl('screens/settings/sections/sync.js'));
  return mod.renderSyncSection({ sync: { canSyncNow: false, syncNow: null, evidence } }, {});
}

/** The adapter's own output, so the panel is fed the shape it really gets. */
async function vmFor(payload) {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  let out = null;
  await withApi({ v2: { observations: { load: async () => payload } } }, async () => {
    out = await loadReceivedEvidenceVM(null);
  });
  return out;
}

test('OBS-RM panel: it renders, and it is a SECOND panel beside Replication', async () => {
  const html = await renderSync(await vmFor(evidencePayload()));
  assert.match(html, /data-panel="sy-replication"/, 'the existing panel must survive');
  assert.match(html, /data-panel="sy-evidence-panel"/);
  assert.match(html, /Received evidence/);
  // Panel order: the rule, then the readings taken under it.
  assert.ok(
    html.indexOf('sy-replication') < html.indexOf('sy-evidence-panel'),
    'Replication states how this build replicates; the evidence panel states what arrived',
  );
});

test('OBS-RM panel: a real ZERO is stated as a zero, with the never-configured glyph', async () => {
  const html = await renderSync(await vmFor(EMPTY_PAYLOAD));
  assert.match(html, /data-row="sy-evidence"/);
  // Every phase row prints its real 0 rather than vanishing.
  for (const id of ['sy-evidence-snapshots', 'sy-evidence-postMetrics', 'sy-evidence-comments']) {
    assert.match(html, new RegExp(`data-row="${id}"`), `${id} must render on an empty store`);
  }
  assert.match(html, /read and it is empty|is empty/i,
    'an empty store must say so as a real answer, not as a failure');
  assert.doesNotMatch(html, /could not be read/,
    'an empty store must NEVER borrow the failed read\'s sentence');
});

test('OBS-RM panel: a FAILED read says so and does not print counts', async () => {
  const vm = await vmFor({
    read: false, reason: 'no-database',
    totals: { cells: 0, rows: 0, supersededRows: 0, subjects: 0 },
    phases: {}, lanes: [], devices: [], subjects: [], latestArrival: null, quarantine: null,
  });
  const html = await renderSync(vm);
  // The VALUE slot runs through `nw()`, which makes a date/short value
  // unbreakable — so the words are joined by non-breaking spaces there.
  assert.match(html, /could(&nbsp;| )not(&nbsp;| )be(&nbsp;| )read/);
  assert.match(html, /not the same as holding nothing/i,
    'the row must name the difference it is protecting');
  assert.match(html, /no-database/, 'the store\'s own reason is carried, not swallowed');
});

test('OBS-RM panel: no bridge renders a not-applicable row, not a zero', async () => {
  const { loadReceivedEvidenceVM } = await import(rendererUrl('adapters/observations-adapter.js'));
  let vm = null;
  await withApi({}, async () => { vm = await loadReceivedEvidenceVM(null); });
  const html = await renderSync(vm);
  assert.match(html, /carries no channel for reading the evidence store/);
  assert.doesNotMatch(html, /could not be read/);
});

test('OBS-RM panel: a populated read states the lanes, the arrival and the phase counts', async () => {
  const html = await renderSync(await vmFor(evidencePayload()));
  assert.match(html, /5 received from another mac/i);
  assert.match(html, /1 collected on this workspace/i);
  assert.match(html, /data-row="sy-evidence-arrival"/);
  assert.match(html, /2026-08-03T12:10:02/);
  // The append-only history is stated, not hidden.
  assert.match(html, /8 captures stand behind them/);
  assert.match(html, /never overwritten/);
});

test('OBS-RM panel: a REFUSED arrival is surfaced with its reason, even so', async () => {
  const html = await renderSync(await vmFor(evidencePayload({
    quarantine: { rows: 2, latestAt: '2026-08-05T00:00:00.000Z', reasons: [{ code: 'ROW_INCOMPLETE', count: 2 }] },
  })));
  assert.match(html, /data-row="sy-evidence-refused"/);
  assert.match(html, /ROW_INCOMPLETE ×2/);
  assert.match(html, /recorded and skipped/);
});

test('OBS-RM panel: refusals are reported on an EMPTY store too', async () => {
  const html = await renderSync(await vmFor({
    ...EMPTY_PAYLOAD,
    quarantine: { rows: 1, latestAt: '2026-08-05T01:00:00.000Z', reasons: [{ code: 'SUBJECT_UNRESOLVED', count: 1 }] },
  }));
  assert.match(html, /SUBJECT_UNRESOLVED ×1/,
    'nothing landed AND something was refused is the case that matters most');
});

// ═══ 4 · THE D3 BANNER ══════════════════════════════════════════════════════

test('OBS-RM D3: the imported-snapshot line is ONE constant, imported by both surfaces', async () => {
  const { IMPORTED_SNAPSHOT_NOTE } = await import(rendererUrl('adapters/observations-adapter.js'));
  assert.match(IMPORTED_SNAPSHOT_NOTE, /point-in-time copy that drifts until sync/);

  // None of the three surfaces may retype the sentence.
  for (const rel of [
    'screens/settings/sections/sync.js',
    'screens/settings/workspace.js',
    'screens/settings/sections/workspace.js',
  ]) {
    const src = readRenderer(rel);
    assert.match(src, /IMPORTED_SNAPSHOT_NOTE/, `${rel} must import the constant`);
    assert.ok(
      !src.includes('point-in-time copy that drifts until sync'),
      `${rel} retypes the sentence instead of importing it — two copies is two promises`,
    );
  }
});

test('OBS-RM D3: the banner prints on the evidence panel AND on the import row', async () => {
  const html = await renderSync(await vmFor(EMPTY_PAYLOAD));
  assert.match(html, /point-in-time copy that drifts until sync/,
    'the evidence panel foot carries the honesty line');

  const workspaceSrc = readRenderer('screens/settings/workspace.js');
  // The import row's own describedby must name the drift note, so a screen
  // reader reaching the destructive button hears it too.
  assert.match(workspaceSrc, /id="ws-import-drift"/);
  assert.match(workspaceSrc, /aria-describedby="ws-import-help ws-import-drift"/);
  assert.match(workspaceSrc, /escapeHtml\(IMPORTED_SNAPSHOT_NOTE\)/,
    'even a constant crosses the escape boundary — the slot is HTML');
});

// ═══ D3 HIGH DEFECT · THE LIVE DOOR ═════════════════════════════════════════
//
// The legacy assertions above pin the OLD workspace body, which sits behind a
// dead SECTIONS map nothing renders (`stateInit.settingsView` is `'rail'`;
// `resolveSection` is never called there). This pins the surface that
// actually paints: `screens/settings/sections/workspace.js`, registered with
// `registerSettingsSection('workspace', …)` and reached through the real
// render path (`renderWorkspaceSection`), not a source-text grep of dead
// code. Mirrors tests/settings-live-qa-doorways.test.js's own posture:
// derive the claim through the render function actually invoked, not through
// markup that merely exists somewhere in the tree.

test('D3 FIX: the LIVE Settings › Workspace section renders both transfer doors and the banner', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/workspace.js'));
  const html = mod.renderWorkspaceSection(
    {},
    { workspace: { name: 'Test Workspace', timezone: 'UTC', role: 'admin', artists: [] }, profile: null },
  );

  assert.match(html, /data-action="settings-export-workspace"/,
    'the export door must be reachable from the live chassis, not only the dead legacy body');
  assert.match(html, /data-action="settings-import-workspace"/,
    'the import door must be reachable from the live chassis, not only the dead legacy body');
  assert.match(html, /id="ws-import-drift"/);
  assert.match(html, /aria-describedby="ws-import-help ws-import-drift"/);
  assert.match(html, /point-in-time copy that drifts until sync/,
    'the D3 honesty banner must be visible on the live surface, not only reachable via aria-describedby');

  // The exact source string a coworker needs to size the export, kept as a
  // real fact rather than a vague "large file" — and it must not overstate a
  // single number as a universal promise.
  assert.match(html, /83\.6MB/, 'the measured export size must be stated, not hand-waved');
  assert.match(html, /without secrets/i);
  assert.match(html, /full local database|full database/i);
});

test('D3 FIX: the live section\'s two transfer buttons dispatch through the SAME global handlers the legacy body used, not a duplicate', async () => {
  // screens/settings/index.js:153 — `registerActions(actions)` — is a FLAT,
  // non-route-scoped registration of screens/settings/handlers.js's
  // settingsActions map, which is where 'settings-export-workspace' and
  // 'settings-import-workspace' live. sections/workspace.js's own
  // `registerRouteActions('settings', workspaceSectionActions)` call must NOT
  // shadow those two names — a route-scoped override for either would mean
  // this fix quietly duplicated handler logic instead of reusing it.
  const { workspaceSectionActions } = await import(rendererUrl('screens/settings/sections/workspace.js'));
  assert.ok(
    !Object.prototype.hasOwnProperty.call(workspaceSectionActions, 'settings-export-workspace'),
    'the live section must reuse the global export handler, not shadow it with a route-scoped one',
  );
  assert.ok(
    !Object.prototype.hasOwnProperty.call(workspaceSectionActions, 'settings-import-workspace'),
    'the live section must reuse the global import handler, not shadow it with a route-scoped one',
  );

  const { actions } = await import(rendererUrl('screens/settings/handlers.js'));
  assert.strictEqual(typeof actions['settings-export-workspace'], 'function');
  assert.strictEqual(typeof actions['settings-import-workspace'], 'function');
});

// ═══ 5 · ESCAPING AND DELEGATION ════════════════════════════════════════════

test('OBS-RM panel: adversarial payload strings reach the HTML escaped', async () => {
  const nasty = '<img src=x onerror="alert(1)">';
  const html = await renderSync(await vmFor(evidencePayload({
    latestArrival: { receivedAt: nasty, capturedAt: nasty, lane: 'received' },
    quarantine: { rows: 1, latestAt: nasty, reasons: [{ code: nasty, count: 1 }] },
  })));
  assert.ok(!html.includes('<img'), 'a payload string reached the DOM as a real tag');
  assert.ok(!html.includes('onerror="'), 'a live event-handler attribute survived from the payload');
  assert.match(html, /&lt;img/, 'the string is present, escaped — not silently dropped');
  assert.match(html, /onerror=&quot;/, 'the handler text survives as TEXT, quotes entity-escaped');
});

test('OBS-RM panel: the evidence rows add NO control and NO inline handler', async () => {
  const src = readRenderer('screens/settings/sections/sync.js');
  // The section's ONE write stays the pre-existing `sn-sync-now`. This unit
  // added no second door to the same verb.
  const actions = (src.match(/data-action="([^"]+)"/g) || []);
  assert.deepEqual(actions, [], 'no literal data-action is emitted by this section file');
  assert.ok(!/\bon[a-z]+\s*=\s*["'`]/.test(src.replace(/onerror/g, '')),
    'inline on* handlers are forbidden — interactions are delegated');

  const html = await renderSync(await vmFor(evidencePayload()));
  const evidencePanelHtml = html.slice(html.indexOf('sy-evidence-panel'));
  assert.ok(!/data-action=/.test(evidencePanelHtml),
    'the Received evidence panel is read-only: it starts nothing and writes nothing');
});

test('OBS-RM panel: no wall clock anywhere in the chain', () => {
  for (const rel of ['adapters/observations-adapter.js', 'screens/settings/sections/sync.js']) {
    // Comments stripped: the adapter's header DECLARES the rule by name and
    // must be allowed to.
    const src = readRenderer(rel)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/Date\.now\(\)/.test(src), `${rel} reaches for the wall clock`);
    assert.ok(!/new Date\(\s*\)/.test(src), `${rel} reaches for the wall clock`);
  }
});
