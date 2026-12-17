'use strict';

// LIVE-QA SEND-BACK — three doorways that were closed, and the reason each one
// closed silently rather than loudly.
//
// UNIT 1 · Settings › Sync's "Sync now" always failed. The button rendered
//   (its probe found `window.api.team.syncNow`) and the click called that same
//   method — whose main-process implementation opens with an unconditional
//   E_SYNC_LEGACY_PROTOCOL throw in any real install. So the affordance was
//   live, honest-looking and guaranteed to fail. The working channel,
//   `window.api.v2.syncEngine.runOnce`, had ZERO renderer consumers. Both the
//   PROBE and the CALL move onto it here — a probe reading one channel while
//   the click writes another is what made the defect possible.
//
//   SECOND SEND-BACK (the bridge-path-stubbing trap). The first fix repointed
//   both onto `window.api.v2.sync.runOnce` — the right ipcMain channel string
//   behind the WRONG preload path. `v2.sync` carries only `load`; the engine
//   control surface is `v2.syncEngine`. The probe therefore never matched,
//   `canSyncNow` was permanently false, the button vanished and the row
//   asserted "This build carries no sync channel" about a build that has one.
//   These unit tests shipped it green because their stubs were written to the
//   path the ADAPTER probed rather than the path the PRELOAD exposes — a stub
//   that agrees with the code under test proves only that it agrees with
//   itself. The guard below now derives the probed path out of the adapter's
//   own source and checks it against electron/preload.js's real api shape, so
//   a renamed or hallucinated bridge can never go green again.
//
// UNIT 2 · Settings › Personas drew "No personas yet" over a workspace that
//   had personas. `renderSettingsPersonas(state, ctx)` reads `state.personas`;
//   the section wrapper handed it the personas VM itself, so the delegate
//   unwrapped `.personas` a SECOND time and got undefined. Every existing
//   assertion passed through it, because the head, the create button and the
//   section wrapper all render for an empty roster too. Secondary: the rail
//   never persisted its section and nothing restored one, so every boot landed
//   on the default no matter where the user had been.
//
// UNIT 3 · Export was unreachable. It retired as one of the Data chassis's
//   five aliases, but unlike the other four NO survivor inherited it: the owner
//   could not produce a file at all, while Settings › Data & storage kept
//   describing the report and the workbook. It is a registered route again,
//   with two deliberate doors and no nav seat.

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

function installLocalStorage(seed = {}) {
  const store = { ...seed };
  globalThis.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  return store;
}

// ═══ UNIT 1 · SYNC NOW ══════════════════════════════════════════════════════

async function loadDeviceAdapter() {
  return import(rendererUrl('adapters/settings-device-adapter.js'));
}

function withApi(api, fn) {
  const prev = globalThis.window;
  globalThis.window = { api };
  return Promise.resolve()
    .then(fn)
    .finally(() => { globalThis.window = prev; });
}

// ── the bridge-path guard (source inspection, the preload-mirror house idiom) ─
//
// tests/preload-channels-mirror.test.js pins the preload's channel STRINGS
// against the contract by reading both files. This does the same job one layer
// up, for the api SHAPE: the renderer's probe is a claim that a path exists on
// `window.api`, and only electron/preload.js can settle it.

const REPO_ROOT = path.resolve(__dirname, '..');

/** Block comments + whole-line `//` comments. Prose must not answer a probe. */
// Whole-line `//` comments go FIRST: a line comment that mentions a glob such as
// `renderer/**` or `electron/ai/**` contains `/*`, and stripping block comments
// first read it as an opener and swallowed real code up to the next `*/`
// (preload.js lines 394 and 661 hid the whole `v2: { … }` bridge, 2026-10-08).
function stripJsComments(src) {
  return src.replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * The source text inside `key: { … }`, brace-balanced, or null when the key
 * declares no object literal. Structural on purpose: a mention of `syncEngine`
 * anywhere else in the file must not satisfy a nested lookup.
 */
function objectBlockAfterKey(src, key) {
  const m = new RegExp('\\b' + key + '\\s*:\\s*\\{').exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let j = open; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, j);
    }
  }
  return null;
}

/** Does electron/preload.js expose `window.api.<parts…>`? */
function preloadExposes(parts) {
  let scope = stripJsComments(fs.readFileSync(path.join(REPO_ROOT, 'electron', 'preload.js'), 'utf8'));
  for (let i = 0; i < parts.length - 1; i += 1) {
    scope = objectBlockAfterKey(scope, parts[i]);
    if (scope == null) return false;
  }
  return new RegExp('\\b' + parts[parts.length - 1] + '\\s*:').test(scope);
}

/** The `window.api.*` path `_syncEngine()` actually probes, read from its source. */
function probedSyncPath() {
  const src = readRenderer('adapters/settings-device-adapter.js');
  const body = /function _syncEngine\s*\(\)\s*\{[\s\S]*?\n\}/.exec(src);
  assert.ok(body, '_syncEngine() must still be the single probe site');
  const m = /typeof\s+api((?:\.[A-Za-z0-9_$]+)+)\s*===\s*'function'/.exec(stripJsComments(body[0]));
  assert.ok(m, '_syncEngine() must probe a window.api path with a typeof check');
  return m[1].slice(1).split('.');
}

test('UNIT 1 — the sync path the adapter probes EXISTS on the real preload api surface', () => {
  const parts = probedSyncPath();
  assert.ok(
    preloadExposes(parts),
    `\n\n❌ renderer/social/adapters/settings-device-adapter.js probes window.api.${parts.join('.')},\n` +
    `   which electron/preload.js does not expose. A probe that misses answers "false"\n` +
    `   silently: the Sync-now button disappears and the row claims this build has no\n` +
    `   sync channel. Repoint the probe (and the call) at the real bridge, or add the\n` +
    `   bridge to preload.js.\n`,
  );

  // Teeth. The exact stale path this test was written for must FAIL the check —
  // otherwise `preloadExposes` is a rubber stamp and the guard is theatre.
  assert.strictEqual(
    preloadExposes(['v2', 'sync', 'runOnce']), false,
    'v2.sync carries only `load`; if this ever passes, the shape check is not structural',
  );
  assert.strictEqual(preloadExposes(['v2', 'syncEngine', 'runOnce']), true);
});

test('UNIT 1 — every window.api path stubbed by these sync tests is a REAL preload path', () => {
  // The trap, closed from the other side: the stubs themselves are checked.
  // A future edit that invents `v2.syncDriver` in a fixture now fails here
  // rather than passing against a path no preload ever exposed.
  const src = stripJsComments(fs.readFileSync(__filename, 'utf8'));
  const stubbed = new Set();
  const re = /v2:\s*\{\s*(syncEngine|sync)\s*:\s*\{\s*([A-Za-z0-9_$]+)\s*:/g;
  let m;
  while ((m = re.exec(src)) !== null) stubbed.add(`v2.${m[1]}.${m[2]}`);
  assert.ok(stubbed.size >= 1, 'expected the sync fixtures to be discovered');
  const bogus = [...stubbed].filter((p) => !preloadExposes(p.split('.')));
  assert.deepStrictEqual(bogus, [], `stubs for window.api paths preload does not expose: ${bogus.join(', ')}`);
});

test('UNIT 1 — canSyncNow probes v2.syncEngine.runOnce, NOT the always-throwing team.syncNow', async () => {
  const { loadSettingsSyncVM } = await loadDeviceAdapter();

  // The exact shape that produced the defect: the legacy channel present, the
  // working one absent. The button must NOT be offered.
  await withApi({ team: { syncNow: async () => ({ ok: true }) } }, async () => {
    const vm = await loadSettingsSyncVM(null);
    assert.strictEqual(
      vm.canSyncNow, false,
      'team.syncNow must never license the button — its main-process gate throws unconditionally',
    );
  });

  // The working channel alone is enough.
  await withApi({ v2: { syncEngine: { runOnce: async () => ({}) }, sync: { load: async () => ({ platforms: [] }) } } }, async () => {
    const vm = await loadSettingsSyncVM(null);
    assert.strictEqual(vm.canSyncNow, true);
  });
});

test('UNIT 1 — runSettingsSyncNow reports ok / failed / skipped / unavailable as DIFFERENT outcomes', async () => {
  const { runSettingsSyncNow } = await loadDeviceAdapter();

  // No channel at all.
  await withApi({}, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'unavailable');
  });

  // A clean cycle: two transport-summary halves, no `outcome` field.
  await withApi({ v2: { syncEngine: { runOnce: async () => ({ push: { sent: 3 }, pull: { applied: 1 } }) } } }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'ok');
    assert.strictEqual(r.message, null);
  });

  // The handler's own refusal envelope, typed.
  await withApi({ v2: { syncEngine: { runOnce: async () => ({ error: { code: 'E_X', detail: 'the relay is unreachable' } }) } } }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'failed');
    assert.match(r.message, /relay is unreachable/);
  });

  // A failed half is a failed cycle.
  await withApi({ v2: { syncEngine: { runOnce: async () => ({ push: { outcome: 'failed', detail: 'push rejected' }, pull: { applied: 0 } }) } } }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'failed');
    assert.match(r.message, /push rejected/);
  });

  // A wholly SKIPPED cycle is neither complete nor broken — it gets its own
  // word, or "Sync complete" would be a lie about a cycle that sent nothing.
  await withApi({
    v2: {
      syncEngine: {
        runOnce: async () => ({
          push: { outcome: 'skipped', skipped: 'E_SYNC_NO_SESSION' },
          pull: { outcome: 'skipped', skipped: 'E_SYNC_NO_SESSION' },
        }),
      },
    },
  }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'skipped');
    assert.match(r.message, /not signed in/);
  });

  // A thrown IPC call never escapes.
  await withApi({ v2: { syncEngine: { runOnce: async () => { throw new Error('boom'); } } } }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'failed');
    assert.match(r.message, /boom/);
  });

  // MIXED shape: one recognized half, one the adapter cannot read (version
  // skew / degraded response). This must FAIL CLOSED — 'failed', because the
  // channel answered but its answer is not a completed sync — never 'ok':
  // "half completed, half unintelligible" rounding up to "Sync complete" is a
  // false success. (Codex adversarial finding, 2026-08-26.)
  await withApi({ v2: { syncEngine: { runOnce: async () => ({ push: { sent: 1 }, pull: { outcome: 'future-shape' } }) } } }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'failed');
    assert.match(r.message, /can not read/);
  });

  // Same rule when the unknown half sits beside a SKIP: unknown outranks
  // skipped — a cycle with an unreadable half is not honestly "skipped" either.
  await withApi({
    v2: {
      syncEngine: {
        runOnce: async () => ({
          push: { outcome: 'skipped', skipped: 'E_SYNC_NO_SESSION' },
          pull: { outcome: 'future-shape' },
        }),
      },
    },
  }, async () => {
    const r = await runSettingsSyncNow();
    assert.strictEqual(r.outcome, 'failed');
  });
});

test('UNIT 1 — the sn-sync-now handler calls v2.syncEngine.runOnce and states the outcome on the VM', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/sync.js'));
  const handler = mod.syncSectionActions['sn-sync-now'];
  assert.strictEqual(typeof handler, 'function');

  let legacyCalls = 0;
  let engineCalls = 0;
  const api = {
    team: { syncNow: async () => { legacyCalls += 1; throw new Error('E_SYNC_LEGACY_PROTOCOL'); } },
    v2: { syncEngine: { runOnce: async () => { engineCalls += 1; return { push: { sent: 1 }, pull: { applied: 0 } }; } } },
  };

  await withApi(api, async () => {
    const ctx = {
      settingsChassis: { sync: { canSyncNow: true, syncNow: null } },
      _render() {},
      _rerenderWithLoad() {},
    };
    await handler(null, ctx, 'click');
    assert.strictEqual(engineCalls, 1, 'the working channel was never called');
    assert.strictEqual(legacyCalls, 0, 'the always-throwing legacy channel must not be touched');
    assert.strictEqual(ctx.settingsChassis.sync.syncNow.busy, false);
    assert.strictEqual(ctx.settingsChassis.sync.syncNow.outcome, 'ok');
  });

  // A refusal is recorded as a refusal, with the reason kept.
  await withApi({ v2: { syncEngine: { runOnce: async () => ({ error: 'nope' }) } } }, async () => {
    const ctx = { settingsChassis: { sync: { canSyncNow: true, syncNow: null } }, _render() {} };
    await handler(null, ctx, 'click');
    assert.strictEqual(ctx.settingsChassis.sync.syncNow.outcome, 'failed');
    assert.strictEqual(ctx.settingsChassis.sync.syncNow.message, 'nope');
  });

  // And the button is gated on the VM's own probe, not a second hand-written
  // one — the drift that caused the defect.
  await withApi({ v2: { syncEngine: { runOnce: async () => { throw new Error('must not run'); } } } }, async () => {
    const ctx = { settingsChassis: { sync: { canSyncNow: false, syncNow: null } }, _render() {} };
    await handler(null, ctx, 'click');
    assert.strictEqual(ctx.settingsChassis.sync.syncNow, null, 'a section that cannot sync must not try');
  });
});

test('UNIT 1 — the row states failed / did-not-run / completed as three different sentences', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/sync.js'));
  const of = (syncNow) => mod.renderSyncSection({ sync: { canSyncNow: true, syncNow } }, {});

  assert.match(of({ busy: false, outcome: 'failed', message: 'relay down' }), /did not complete: relay down/);
  assert.match(of({ busy: false, outcome: 'skipped', message: 'this Mac is not signed in' }), /did not run: this Mac is not signed in/);
  assert.match(of({ busy: false, outcome: 'ok', message: null }), /last attempt completed/i);
  // No attempt yet says nothing about an attempt.
  assert.doesNotMatch(of(null), /last attempt/i);
});

test('UNIT 1 — nothing in the Sync section or its adapter reaches team.syncNow any more', () => {
  // Comments are stripped first, deliberately: BOTH files now explain in prose
  // why the legacy channel is not used, and a census that cannot tell an
  // explanation from a call would forbid the explanation. (Same trap
  // screens/settings/row.js's own grep invariant already hit once.)
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  for (const rel of ['screens/settings/sections/sync.js', 'adapters/settings-device-adapter.js']) {
    const code = stripComments(readRenderer(rel));
    assert.ok(
      !/api\.team\.syncNow|team\?\.syncNow|team\.syncNow/.test(code),
      `${rel} still reaches the legacy sync channel — a live probe or call on it is the defect`,
    );
  }
});

// ═══ B5 · CONNECTIONS ROUTING NEVER THROWS ON A MISSING ACCOUNT ════════════
//
// A THIRD live-QA send-back, same shape as UNIT 1's: routing to Connections
// with no active artist called `loadSettingsSyncVM(null)`, which called
// `api.v2.sync.load(null)` — the main-process handler (`v2:sync:load`)
// requires a real account id and throws `Invalid account ID` on anything
// else, unconditionally, with no try/catch of its own. The renderer adapter's
// OWN try/catch swallowed that throw into `errors: ['sync']`, and the
// Team·Devices pane rendered `sync.lastSyncedIso` falsy exactly the way it
// renders a genuinely never-synced account — a FAILED read wearing a
// recorded-absence's clothes, indistinguishable from it. Fixed upstream of
// the try/catch: the call is never placed at all when there is no real
// account to scope it to.

test('B5 — loadSettingsSyncVM NEVER calls sync.load with a missing accountId, under any fixture', async () => {
  const { loadSettingsSyncVM } = await loadDeviceAdapter();

  for (const bad of [null, undefined, '', '   ']) {
    let calls = 0;
    // eslint-disable-next-line no-loop-func
    await withApi({ v2: { sync: { load: async () => { calls += 1; throw new Error('Invalid account ID'); } } } }, async () => {
      const vm = await loadSettingsSyncVM(bad);
      assert.equal(calls, 0, `sync.load must never be invoked for accountId=${JSON.stringify(bad)}`);
      assert.equal(vm.attempted, false, 'a skipped read says so on its own record');
      assert.equal(vm.available, false, 'nothing was read, so nothing is available');
      assert.ok(!vm.errors.includes('sync'), 'a SKIPPED call is not a FAILED one — it never earns the sync error');
    });
  }
});

test('B5 — loadSettingsSyncVM DOES call sync.load, and reports it as attempted, once a real accountId is handed to it', async () => {
  const { loadSettingsSyncVM } = await loadDeviceAdapter();

  let seen = null;
  await withApi({ v2: { sync: { load: async (id) => { seen = id; return { platforms: [] }; } } } }, async () => {
    const vm = await loadSettingsSyncVM('11111111-1111-1111-1111-111111111111');
    assert.equal(seen, '11111111-1111-1111-1111-111111111111', 'the real id is passed through unmodified');
    assert.equal(vm.attempted, true);
    assert.equal(vm.available, true);
  });

  // And a genuine failure on an ATTEMPTED call is still `errors: ['sync']` —
  // the skip guard narrows WHEN the call is placed, not what happens if the
  // placed call itself throws.
  await withApi({ v2: { sync: { load: async () => { throw new Error('boom'); } } } }, async () => {
    const vm = await loadSettingsSyncVM('11111111-1111-1111-1111-111111111111');
    assert.equal(vm.attempted, true);
    assert.equal(vm.available, false);
    assert.ok(vm.errors.includes('sync'));
  });
});

test('B5 — loadConnectionsIntegrity(accountId) threads a real artist id through, and never places the call with none', async () => {
  const rp = await import(rendererUrl('screens/connections/right-pane.js'));

  let calls = 0;
  await withApi({
    team: { status: async () => ({ deviceId: null, members: [] }) },
    v2: { sync: { load: async () => { calls += 1; throw new Error('Invalid account ID'); } } },
  }, async () => {
    const integrity = await rp.loadConnectionsIntegrity(null);
    assert.equal(calls, 0, 'no account selected → the sync read is never attempted, never a throw');
    assert.equal(integrity.sync.read, 'skipped');
  });

  let seenId = null;
  await withApi({
    team: { status: async () => ({ deviceId: null, members: [] }) },
    v2: { sync: { load: async (id) => { seenId = id; return { platforms: [] }; } } },
  }, async () => {
    const integrity = await rp.loadConnectionsIntegrity('22222222-2222-2222-2222-222222222222');
    assert.equal(seenId, '22222222-2222-2222-2222-222222222222', 'a real active artist id reaches the sync read');
    assert.equal(integrity.sync.read, 'ok');
  });
});

test('B5 — the Team·Devices pane distinguishes a FAILED read, a SKIPPED read, and a genuine "never recorded" — three different sentences, never one', async () => {
  const rp = await import(rendererUrl('screens/connections/right-pane.js'));
  const devicesVM = { available: true, read: true, devices: [] };

  const failedEngine = rp.renderEngineBlock(
    rp.buildConnectionsIntegrityVM(devicesVM, { lastSyncedIso: null, relay: null, errors: ['sync'] })
  );
  assert.match(failedEngine, /could not read/, 'a failed read says so, in its own words');
  assert.doesNotMatch(failedEngine, /◇ never recorded/, 'and it is NEVER rendered as the recorded-absence sentence');

  const skippedEngine = rp.renderEngineBlock(
    rp.buildConnectionsIntegrityVM(devicesVM, { lastSyncedIso: null, relay: null, attempted: false, errors: [] })
  );
  assert.match(skippedEngine, /not attempted/, 'a skipped read says so, in its own words');
  assert.doesNotMatch(skippedEngine, /◇ never recorded/, 'and it is not conflated with a recorded absence either');
  assert.doesNotMatch(skippedEngine, /could not read/, 'nor with a failed read — it was never tried');

  const okEngine = rp.renderEngineBlock(
    rp.buildConnectionsIntegrityVM(devicesVM, { lastSyncedIso: null, relay: null, errors: [] })
  );
  assert.match(okEngine, /◇ never recorded/, 'a call that answered and found nothing is the ONLY case that renders this');
});

// ═══ UNIT 2 · PERSONAS ══════════════════════════════════════════════════════

test('UNIT 2 — the rail runs the target section\'s load door BEFORE it paints', async () => {
  installLocalStorage();
  // 2026-09-25 optimize-16 w1a: Personas is a panel of the Artists page
  // (pages/artists.js registers it); the retired id resolves there.
  await import(rendererUrl('screens/settings/pages/artists.js'));
  const { routeActions } = await import(rendererUrl('screens/settings/handlers.js'));

  const prevWindow = globalThis.window;
  globalThis.window = {
    api: {
      v2: {
        personas: {
          list: async () => ({ personas: [{ id: 'p1', name: 'Mr. Synth Man', platforms: [] }] }),
        },
      },
    },
  };
  try {
    let paints = 0;
    let personasAtFirstPaint;
    const ctx = {
      route: 'settings',
      activeArtistId: 'acct-1',
      settingsSectionId: 'organization',
      settingsChassis: {},
      _render() { paints += 1; personasAtFirstPaint = ctx.personas; },
    };
    await routeActions.rail({ dataset: { id: 'personas' } }, ctx, 'click');

    assert.strictEqual(ctx.settingsSectionId, 'artists');
    assert.strictEqual(paints, 1, 'exactly one repaint per rail move');
    assert.ok(
      personasAtFirstPaint && personasAtFirstPaint.personas.length === 1,
      'the section was painted before its own data arrived — that paint is what read as "No personas yet"',
    );
    assert.strictEqual(ctx.settingsChassis.personas.personas[0].name, 'Mr. Synth Man');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('UNIT 2 — the rail PERSISTS its section, and boot restores it', async () => {
  const store = installLocalStorage();
  const { routeActions } = await import(rendererUrl('screens/settings/handlers.js'));

  const prevWindow = globalThis.window;
  globalThis.window = { api: {} };
  try {
    const ctx = { route: 'settings', settingsSectionId: 'organization', settingsChassis: {}, _render() {} };
    await routeActions.rail({ dataset: { id: 'diagnostics' } }, ctx, 'click');
    // 2026-09-25 optimize-16 w1a: the stored key is always the canonical id.
    assert.strictEqual(store.sa_settings_section, 'advanced');
  } finally {
    globalThis.window = prevWindow;
  }

  // The restore half. `stateInit` is evaluated at module load, so the seeded
  // value has to be in place before the screen module is first imported —
  // hence the fresh module URL.
  installLocalStorage({ sa_settings_section: 'personas' });
  const { getScreenMeta } = await import(rendererUrl('core/screens.js'));
  await import(rendererUrl('screens/settings/index.js') + '?boot-restore');
  const meta = getScreenMeta('settings');
  // 2026-09-25 optimize-16 w1a: a persisted retired id lands on its new home.
  assert.strictEqual(
    meta.stateInit.settingsSectionId, 'artists',
    'a persisted rail section must be where a reload lands',
  );
});

test('UNIT 2 — a persisted section the rail does not own degrades to the default', async () => {
  installLocalStorage({ sa_settings_section: 'connections' });
  const { SETTINGS_DEFAULT_SECTION } = await import(rendererUrl('screens/settings/rail.js'));
  await import(rendererUrl('screens/settings/index.js') + '?boot-degrade');
  const { getScreenMeta } = await import(rendererUrl('core/screens.js'));
  // 'connections' is a top-level route now, not one of the twelve.
  assert.strictEqual(getScreenMeta('settings').stateInit.settingsSectionId, SETTINGS_DEFAULT_SECTION);
});

// ═══ UNIT 3 · EXPORT ════════════════════════════════════════════════════════

test('UNIT 3 — Settings › Data & storage carries a REAL Open Report door', async () => {
  const mod = await import(rendererUrl('screens/settings/sections/data.js'));
  const html = mod.renderDataSection(null, {});
  assert.match(html, /data-action="sn-open-export"/, 'the section still only describes export/report');
  assert.match(html, /Open Report/);
  // O18: the retired dead-affordance vocabulary must not come back with it.
  assert.ok(!/data-action="noop"/.test(html));

  const handler = mod.dataSectionActions['sn-open-export'];
  assert.strictEqual(typeof handler, 'function');
});

test('UNIT 3 — the Open Report door goes through navigateTo and seeds Explore\'s Report segment, not a hand-written route write', () => {
  const src = readRenderer('screens/settings/sections/data.js');
  assert.match(
    src,
    /'sn-open-export':[\s\S]{0,400}exploreSeg = 'report'[\s\S]{0,200}navigateTo\(ctx, 'explore'/,
  );
  assert.ok(
    !/ctx\.route = 'explore'/.test(src),
    'a hand-written route assignment would bypass the retired-route guard, the clear block and the history push',
  );
});

test('UNIT 3 — ⌘K offers "Open report" and the palette executes it through navigateTo, landing on Explore\'s Report segment', async () => {
  const { COMMAND_ENTRIES } = await import(rendererUrl('core/nav-index.js'));
  const entry = COMMAND_ENTRIES.find((e) => e.id === 'cmd-export-open');
  assert.ok(entry, 'the palette has no report entry');
  assert.strictEqual(entry.route, 'explore');
  assert.strictEqual(entry.seg, 'report');
  assert.strictEqual(entry.kind, 'command');

  const src = readRenderer('components/command-palette.js');
  // 2026-09-27 optimize-16 held-writes: the inner slack widened from 300 to
  // 700 — cmd-pitching-open's arrival (opt-railQ-icon-rail, Pitching folding
  // into Releases with no sidebar seat) added an explanatory comment between
  // `if (entry.route)` and the `navigateTo` call it documents.
  assert.match(
    src,
    /if \(entry\.kind === 'command'\) \{[\s\S]{0,1200}?if \(entry\.route\) \{[\s\S]{0,700}?navigateTo\(ctx, entry\.route/,
    'a command entry that names a destination must navigate through the shared choke point',
  );
  assert.match(
    src,
    /if \(entry\.seg\) ctx\.exploreSeg = entry\.seg;/,
    'the palette must seed the target segment before navigating, same as the settings doorway does',
  );
});

test('UNIT 3 — state.export nulls unconditionally now that the export route is gone (S9-EXPLORE-REDESIGN.md §2.5b, U10)', () => {
  // Was: `if (state.route !== 'export') state.export = null;` — a plain
  // route-scoped null-on-leave guard, live while 'export' was a registered
  // route. §2.5b deletes that route (rehomed onto Explore's Report segment
  // instead), so `state.route` can never equal 'export' again and the guard
  // always fired — the same "honest dead weight, not a bug" posture the S1-U4
  // form had before THIS unit's own redo of it, so it is now unconditional.
  const src = readRenderer('router/index.js');
  assert.match(src, /state\.export = null;/);
  assert.ok(
    !/if \(state\.route !== 'export'\)/.test(src),
    'no route-scoped guard remains for a route id that can never arrive here',
  );
  assert.ok(
    !/state\.dataSection === 'export'/.test(src),
    'the old guard tested a Data section that can never be active — it always nulled, '
    + 'which wipes the composed VM on every in-place reload the Export rail triggers',
  );
});

test('UNIT 3 — a retired-route redirect leaves a VISIBLE notice, not only a 4-second toast', async () => {
  const { _raiseRetiredNotice } = await import(rendererUrl('router/index.js'));

  const rejected = { notice: null, retiredNotice: null };
  _raiseRetiredNotice(rejected, 'audience');
  assert.ok(rejected.retiredNotice, 'the redirect explained itself to nobody');
  assert.match(rejected.retiredNotice.text, /Explore/, 'and it names where THAT capability went');
  // SECOND SEND-BACK: it must NOT ride on `state.notice`. app.js's render()
  // drains that field into the toast tray on every paint, so the "persistent
  // banner" written there was really a third toast — and the shell's banner
  // slot (fed only by storageHealthWarning) stayed empty the whole time.
  assert.strictEqual(rejected.notice, null, 'state.notice is drained to a toast — the banner may not live there');

  // A live route is not explained, because nothing happened to it.
  const fine = { notice: null, retiredNotice: null };
  _raiseRetiredNotice(fine, 'music');
  assert.strictEqual(fine.retiredNotice, null);

  // Both BOOT bypasses raise it — those are the paths where a toast is least
  // likely to be seen and the redirect most likely to happen.
  const appSrc = readRenderer('app.js');
  const raises = appSrc.match(/_raiseRetiredNotice\(state, route\)/g) || [];
  assert.strictEqual(raises.length, 2, 'the hash bypass and the persisted-route bypass must both raise it');
});

test('UNIT 3 — EXACTLY ONE notice surface fires per retired-route landing (the live-QA repro)', async () => {
  // The repro, end to end: sa_route='data' at boot. Live it produced TWO
  // identical toasts (router + boot bypass, plus the drained state.notice) and
  // ZERO banners. This row counts BOTH surfaces at once, which is the only
  // framing that could have caught it.
  const { state, restoreState } = await import(rendererUrl('state/index.js'));
  const app = await import(rendererUrl('app.js'));
  const { renderShell } = await import(rendererUrl('layout/shell.js'));

  const toasts = [];
  globalThis.__SA_TOAST_SPY__ = (t) => { toasts.push(t); };
  const prevLs = globalThis.localStorage;
  installLocalStorage({ sa_route: 'data' });
  state.retiredNotice = null;
  state.notice = null;
  try {
    restoreState({ rehome: app._resolveRehomeForRestore });

    assert.strictEqual(state.route, 'today', "sa_route='data' lands on the fallback");
    assert.strictEqual(toasts.length, 0, 'ZERO toasts — it used to fire two identical ones');
    assert.ok(state.retiredNotice, 'ONE banner');
    assert.strictEqual(state.notice, null, 'and nothing queued for the toast drain');

    // And the banner slot actually RENDERS it. `state.storageHealthWarning` was
    // the slot's only feed before this fix, which is why the notice was
    // invisible even once it existed.
    const html = renderShell({
      workspace: { artists: [] },
      route: 'today',
      bodyHtml: '',
      notice: state.retiredNotice,
    });
    assert.match(html, /reset-banner/, 'the shell paints the banner');
    assert.ok(html.includes(state.retiredNotice.text), 'carrying the refusal sentence');
    assert.match(html, /data-action="dismiss-notice"/, 'and it is dismissible');
  } finally {
    delete globalThis.__SA_TOAST_SPY__;
    globalThis.localStorage = prevLs;
    state.retiredNotice = null;
  }
});

test('UNIT 3 — no renderer path raises the retired sentence as a toast any more', () => {
  // The census that would have caught the double-fire statically: five call
  // sites can refuse a route, and NONE of them may hand the sentence to
  // showToast. Comments are stripped first — all five explain the history in
  // prose, and a census that cannot tell an explanation from a call would
  // forbid the explanation (screens/settings/row.js hit this trap once).
  for (const rel of ['router/index.js', 'app.js', 'adapters/drill.js']) {
    const src = stripJsComments(readRenderer(rel));
    assert.doesNotMatch(
      src, /showToast\(\s*'info'\s*,\s*noticeFor\(/,
      `${rel} still toasts a retired-route refusal — the banner is the one surface`,
    );
  }
  // And the one author writes the one field.
  const core = stripJsComments(readRenderer('core/retired-routes.js'));
  assert.match(core, /export function raiseRetiredNotice/, 'the shared raiser must exist');
  assert.match(core, /carrier\.retiredNotice\s*=/, 'and it writes retiredNotice, never notice');
});
