'use strict';

// 1.6 B6 Ask follow-up (2026-09-30): geo sources/scope name only the window's platform; question wording follows the unit.
// Original header:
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


test('geo: evidence sources, scope logos and the question wording name only the window platform and unit', { skip }, async () => {
  boot();
  const AR = require('../electron/v2/read-models/audience-read-model');
  globalThis.window = { api: { v2: { audience: { releaseGeo: async (a, r, o) => AR.loadReleaseGeoAll(a, o) } } } };
  try {
    const G = await R('screens/explore/families/geo.js');
    const F = await R('screens/explore/families.js');
    const E = await R('screens/explore/evidence.js');
    const Q = await R('screens/explore/question-bar.js');
    const raw = await G.loadGeoFamilyVM(MAX);
    const song = raw.songs[0];
    const params = { ...F.defaultParams(), geo: { song: song.id } };
    const g = G.geoVM(raw, params);
    assert.equal(g.platformKey, 'applemusic');

    const platforms = [
      { platformKey: 'applemusic', basePlatform: 'applemusic', label: 'Apple Music', capturedAt: '2026-08-23T00:00:00Z' },
      { platformKey: 'spotify', basePlatform: 'spotify', label: 'Spotify', capturedAt: '2026-08-23T00:00:00Z' },
    ];
    const only = g.platformKey ? [g.platformKey] : null;
    const rail = E.sourcesBlock('geo', { platforms }, only);
    assert.match(rail, /Apple Music/);
    assert.doesNotMatch(rail, /xe-pn">Spotify/);
    assert.match(E.sourcesBlock('geo', { platforms }, null), /xe-pn">Spotify/, 'without a window the declared set is unchanged');

    const scopes = Q.renderScopes('geo', params, { artistName: 'Elias', basePlatforms: ['applemusic', 'spotify'] }, { platforms: ['applemusic'] });
    assert.equal((scopes.match(/class="pg-chip"/g) || []).length, 1, 'one logo: the window platform only');
    assert.match(scopes, />AM</);
    const both = Q.renderScopes('geo', params, { artistName: 'Elias', basePlatforms: ['applemusic', 'spotify'] }, {});
    assert.equal((both.match(/class="pg-chip"/g) || []).length, 2, 'without a window the declared set is unchanged');

    const songs = [{ id: song.id, title: 'Test Song', ok: true, unit: 'plays' }];
    assert.equal(F.geoQuestionUnit(songs, song.id), 'plays');
    const sent = Q.sentence(F.familyById('geo'), { geo: { song: song.id } }, { songs });
    assert.match(sent, /plays come from/);
    assert.doesNotMatch(sent, /streams come from/);
    assert.match(Q.sentence(F.familyById('geo'), { geo: { song: song.id } }, { songs: [{ ...songs[0], unit: null }] }), /listeners come from/);
  } finally { delete globalThis.window; }
});
