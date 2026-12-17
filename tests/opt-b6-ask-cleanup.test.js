'use strict';

// 1.6 B6 Ask (2026-09-30):
//   (a) release lift asks every release × window in ONE batched read
//       (v2:impact:compute batch form), counted; on a fixture copy the batch
//       answers exactly what the single form answers, item by item;
//   (b) cross-platform lives in Compare only — one entry, never offered in Ask;
//   (c) the pitching latency view is deleted;
//   (d) the geography label names the source platform of the window shown
//       (Apple Music on the fixture), never a fixed Spotify claim.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b6-ask-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

process.on('exit', () => {
  try { require('../electron/v2/db/index').closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;
const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));
const SRC = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

let _booted = false;
function boot() {
  if (_booted) return;
  const dest = path.join(TEST_BASE, 'fx.sqlite');
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  require('../electron/v2/db/index').bootstrap(dest);
  _booted = true;
}

// ── (a) lift batching ───────────────────────────────────────────────────────

test('(a) validateImpactOpts: the batch form is validated item by item and capped', () => {
  const { validateImpactOpts, IMPACT_BATCH_MAX } = require('../electron/shared/validate');
  const ok = validateImpactOpts({ batch: [{ event: { type: 'release', id: 'r1', date: '2026-05-01' }, windowDays: 14 }], metricKey: 'streamsTotal' });
  assert.equal(ok.batch.length, 1);
  assert.equal(ok.batch[0].windowDays, 14);
  assert.throws(() => validateImpactOpts({ batch: [], metricKey: 'streamsTotal' }));
  assert.throws(() => validateImpactOpts({ batch: [{ event: null }], metricKey: 'streamsTotal' }));
  assert.throws(() => validateImpactOpts({ batch: [{ event: { type: 'release', date: '2026-05-01' } }], metricKey: 'nope' }));
  assert.throws(() => validateImpactOpts({ batch: Array.from({ length: IMPACT_BATCH_MAX + 1 }, () => ({ event: { type: 'release', date: '2026-05-01' } })), metricKey: 'streamsTotal' }));
  assert.throws(() => validateImpactOpts({ event: { type: 'release', date: '2026-05-01' }, batch: [{ event: { type: 'release', date: '2026-05-01' } }], metricKey: 'streamsTotal' }));
  // The single form is unchanged.
  assert.equal(validateImpactOpts({ event: { type: 'release', date: '2026-05-01' }, metricKey: 'streamsTotal' }).event.date, '2026-05-01');
});

test('(a) on the fixture: Elias’s lift reads in ONE IPC call, and each batch answer equals the single-form answer', { skip }, async () => {
  boot();
  const { validateImpactOpts } = require('../electron/shared/validate');
  const { computeImpactWindow } = require('../electron/v2/read-models/correlation-read-model');
  const DR = require('../electron/v2/read-models/discography-read-model');
  // The handler's batch branch, verbatim in shape (ipc-handlers IMPACT_COMPUTE).
  let ipcCalls = 0;
  const handler = (accountId, opts) => {
    ipcCalls += 1;
    const clean = validateImpactOpts(opts);
    if (clean.batch) {
      const { batch, ...shared } = clean;
      return { results: batch.map((it) => computeImpactWindow(accountId, { ...shared, ...it })) };
    }
    return computeImpactWindow(accountId, clean);
  };
  const disco = DR.loadDiscography ? DR.loadDiscography(MAX) : null;
  assert.ok(disco && Array.isArray(disco.releases) && disco.releases.length > 2, 'fixture catalog read');
  globalThis.window = { api: { v2: { discography: { load: async () => disco }, correlation: { impactWindow: async (a, o) => handler(a, o) } } } };
  try {
    const L = await R('screens/explore/families/lift.js');
    const vm = await L.loadLiftFamilyVM(MAX);
    assert.equal(vm.supported, true);
    assert.ok(vm.releases.length >= 2);
    assert.equal(ipcCalls, 1, `ONE read for ${vm.releases.length} releases × ${L.LIFT_WINDOWS.length} windows (was ${vm.releases.length * L.LIFT_WINDOWS.length})`);
    for (const rel of vm.releases) {
      for (const win of L.LIFT_WINDOWS) {
        const single = L.normalizeImpact(computeImpactWindow(MAX, { event: { type: 'release', id: rel.id, date: rel.date }, metricKey: L.LIFT_METRIC_KEY, windowDays: Number(win) }));
        assert.deepEqual(vm.byRelease[rel.id][win], single, `${rel.title} · ${win} d`);
      }
    }
  } finally { delete globalThis.window; }
});

test('(a) a failed batch leaves every pair unread — never a measured 0', async () => {
  globalThis.window = { api: { v2: {
    discography: { load: async () => ({ releases: [{ id: 'r1', title: 'A', releaseDate: '2026-05-01' }, { id: 'r2', title: 'B', releaseDate: '2026-06-01' }] }) },
    correlation: { impactWindow: async () => ({ error: 'boom' }) },
  } } };
  try {
    const L = await R('screens/explore/families/lift.js');
    const vm = await L.loadLiftFamilyVM('acct');
    for (const id of ['r1', 'r2']) for (const w of L.LIFT_WINDOWS) assert.equal(vm.byRelease[id][w].unread, true);
  } finally { delete globalThis.window; }
});

// ── (b) cross-platform → Compare, one entry ─────────────────────────────────

test('(b) cross-platform is ONE entry, in Compare: never offered by Ask or its typed search', async () => {
  const F = await R('screens/explore/families.js');
  const A = await R('screens/explore/ask.js');
  assert.equal(F.familyById('crossplat').retired, 'compare');
  assert.equal(F.offeredFamilies().some((i) => i.id === 'crossplat'), false);
  const items = A.browseGroups({}).flatMap((g) => g.items);
  assert.equal(items.filter((i) => i.family === 'crossplat').length, 0);
  assert.doesNotMatch(SRC('renderer/social/screens/explore/ask-sheet-model.js'), /crossplat:/, 'no typed-search entry for the retired family');
  const S = await R('screens/explore/compare/starters.js');
  const crossplat = { unread: false, groups: [{ key: 'g1', caption: 'Same clip', confidence: 'high', arms: [
    { id: 't1', platformKey: 'tiktok', basePlatform: 'tiktok', publishedAt: '2026-08-01', hasMetricPoint: true, metrics: { views: 900 } },
    { id: 'i1', platformKey: 'instagram', basePlatform: 'instagram', publishedAt: '2026-08-01', hasMetricPoint: true, metrics: { views: 300 } },
  ] }] };
  const cards = S.compareStarters({ families: { crossplat } });
  assert.equal(cards.filter((c) => c.id === 'same-video').length, 1, 'exactly one cross-platform entry, in Compare');
});

// ── (c) latency cut ─────────────────────────────────────────────────────────

test('(c) the pitching latency view is deleted from the family, its chip and the evidence rail', async () => {
  const P = await R('screens/explore/families/pitching.js');
  const F = await R('screens/explore/families.js');
  assert.deepEqual([...P.PITCHING_VIEWS], ['roi', 'concentration']);
  assert.deepEqual([...F.CHIPS.pitching.view.opts], ['roi', 'concentration']);
  for (const f of ['renderer/social/screens/explore/families/pitching.js', 'renderer/social/screens/explore/evidence.js']) {
    assert.doesNotMatch(SRC(f).replace(/^\s*\/\/.*$/gm, ''), /latency/i, f);
  }
});

// ── (d) geography label ─────────────────────────────────────────────────────

test('(d) on the fixture: per-song geography is Apple Music, and the labels say so (plays, Apple Music for Artists)', { skip }, async () => {
  boot();
  const AR = require('../electron/v2/read-models/audience-read-model');
  globalThis.window = { api: { v2: { audience: { releaseGeo: async (a, r, o) => AR.loadReleaseGeoAll(a, o) } } } };
  try {
    const G = await R('screens/explore/families/geo.js');
    const F = await R('screens/explore/families.js');
    const raw = await G.loadGeoFamilyVM(MAX);
    assert.equal(raw.available, true);
    const g = G.geoVM(raw, { ...F.defaultParams(), geo: { song: raw.songs[0].id } });
    assert.equal(g.platformKey, 'applemusic');
    assert.equal(g.unitWord, 'plays');
    assert.equal(G.geoSourceName(g.platformKey), 'Apple Music for Artists');
  } finally { delete globalThis.window; }
  const ev = SRC('renderer/social/screens/explore/evidence.js');
  assert.match(ev, /fact\('Source', g\.platformKey \? geoSourceName\(g\.platformKey\)/);
  assert.match(ev, /fact\(`Captured \$\{g\.unitWord/);
  assert.doesNotMatch(ev, /Captured listeners/);
  assert.doesNotMatch(SRC('renderer/social/screens/explore/pop-keys.js'), /Spotify exposes location/);
});
