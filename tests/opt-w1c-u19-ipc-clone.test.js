'use strict';

// tests/opt-w1c-u19-ipc-clone.test.js — optimize-16 wave 1c, unit 1.9
// (2026-09-25). The read-only 1.6 wave-1 IPC channels answered through their
// real handlers on the owner's cloned profile (READ-ONLY: node:sqlite
// readOnly — any write would throw and come back as { code: 'E_READ' }). The
// clone's own settings.json and scheduler-state.json feed collection:schedule
// exactly as userData does in the app. Skips when the clone is not on this
// machine; tests/opt-w1c-u19-ipc-hermetic.test.js pins the boundary everywhere.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { CLONE_PROFILE_DIR } = require('./_clone-fixture.cjs');
const PROFILE = process.env.SA_U19_CLONE_PROFILE || CLONE_PROFILE_DIR;
const CLONE = path.join(PROFILE, 'fanmetrics.sqlite');
const skip = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional */ }
}
const registered = new Map();
stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCacheEntry('electron', {
  ipcMain: { handle: (ch, fn) => registered.set(ch, fn), on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: async () => {} },
  app: { getPath: () => PROFILE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: {},
});

const H = require('../electron/ipc-handlers');
const { CHANNELS } = require('../electron/ipc-contract');

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00Z';
const EVENT = Object.freeze({ senderFrame: { url: 'file:///app/renderer/index.html', isMainFrame: true } });

let db = null;
let decoded = [];
if (!skip) {
  db = new DatabaseSync(CLONE, { readOnly: true });
  const settings = JSON.parse(fs.readFileSync(path.join(PROFILE, 'settings.json'), 'utf8'));
  H._setWave1ReadSeamsForTests({
    db, now: NOW, settings, userDataDir: PROFILE, nativeTheme: null,
    // nativeImage is Electron-only; record which local file would be decoded.
    decodeCover: (file) => { decoded.push(file); return null; },
  });
  H._registerWave1ReadHandlers();
}
process.on('exit', () => { try { if (db) db.close(); } catch (_) {} });
const call = (ch, ...args) => registered.get(ch)(EVENT, ...args);
const ok = (res, what) => assert.equal(res && res.error, undefined, `${what}: ${JSON.stringify(res).slice(0, 200)}`);

test('briefing:weekly answers Elias\'s week, anchored on his newest reading, on the main clock', { skip }, async () => {
  const b = await call(CHANNELS.BRIEFING.WEEKLY, MAX, { role: 'writer' });
  ok(b, 'brief');
  assert.equal(b.ok, true);
  assert.deepEqual(b.artist, { id: MAX, name: 'Elias Thorne' });
  assert.equal(b.now, '2026-09-25');
  assert.equal(b.nowBasis, 'caller');
  assert.equal(b.week.days, 7);
  const reader = await call(CHANNELS.BRIEFING.WEEKLY, MAX, { role: 'reader' });
  assert.deepEqual(reader.needsYou.captureNext, [], 'a reader gets no Start actions');
});

test('collection:status and :queue cover both live artists, or one', { skip }, async () => {
  const all = await call(CHANNELS.COLLECTION.STATUS, null);
  ok(all, 'status');
  assert.deepEqual(all.artists.map((a) => a.name), ['Delia Marsh', 'Elias Thorne']);
  for (const a of all.artists) {
    const n = a.connections.length;
    assert.equal(Object.values(a.counts).reduce((s, v) => s + v, 0), n, `${a.name}: every collector graded once`);
  }
  const one = await call(CHANNELS.COLLECTION.STATUS, DELIA);
  assert.deepEqual(one.artists.map((a) => a.accountId), [DELIA]);
  const q = await call(CHANNELS.COLLECTION.QUEUE, null);
  ok(q, 'queue');
  assert.ok(Array.isArray(q.items));
  assert.equal(q.nowBasis, 'caller');
  assert.equal(JSON.stringify(q).includes('Run all'), false, 'no Run-all anywhere');
});

test('collection:coverage sizes weeks from the width; :ledger names the MrSynthman outage', { skip }, async () => {
  const cv = await call(CHANNELS.COLLECTION.COVERAGE, MAX, { width: 1400 });
  ok(cv, 'coverage');
  assert.equal(cv.weeks.length, Math.floor((1400 - 380) / 44));
  assert.equal(cv.caption, 'Each square is one week. Solid = collected. Click any square to see what happened.');
  const lg = await call(CHANNELS.COLLECTION.LEDGER, MAX, { from: '2026-07-01', to: '2026-09-25' });
  ok(lg, 'ledger');
  const titles = lg.artists[0].outages.map((o) => o.title);
  assert.ok(titles.some((t) => /MrSynthman/.test(t) && /Jul 20/.test(t)), titles.join('\n'));
});

// 2026-09-27 optimize-16: post-reboot the profile clone was rebuilt from a
// fresh .backup of the live DB (see .sa-work/README.md) and does not include
// scheduler-state.json or cover-cache-small/ — both are copied by hand from
// the real profile per the README and simply haven't been on this machine
// since. Same "skips when the clone is not on this machine" case the file
// header already documents for the DB itself, now made dynamic for these two
// files instead of crashing on a null/missing read.
const schedulerStateSkip = skip
  || (!fs.existsSync(path.join(PROFILE, 'scheduler-state.json'))
    && `SKIPPED — scheduler-state.json not found at ${path.join(PROFILE, 'scheduler-state.json')} (see .sa-work/README.md)`);
const COVER_KEY = '94c890aa61408c6f6b66f7402fba5d81351ba032';
const COVER_FILE = path.join(PROFILE, 'cover-cache-small', `${COVER_KEY}.jpg`);
const coverFileSkip = skip
  || (!fs.existsSync(COVER_FILE)
    && `SKIPPED — cover-cache-small/${COVER_KEY}.jpg not found (see .sa-work/README.md)`);

test('collection:schedule reads the clone\'s settings and scheduler state, and warns on the disagreement', { skip: schedulerStateSkip }, async () => {
  const sc = await call(CHANNELS.COLLECTION.SCHEDULE, null);
  ok(sc, 'schedule');
  assert.equal(sc.switch.on, false);
  assert.equal(sc.scheduler.lastRunDay, '2026-09-24');
  const delia = sc.artists.find((a) => a.accountId === DELIA);
  assert.deepEqual(delia.scheduledDays, ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24']);
  assert.ok(JSON.stringify(sc).includes('scheduled runs'), 'the switch-off-but-running warning is stated');
});

test('posts:performance: the Voice clip is led by Instagram, best is Facebook 485×', { skip }, async () => {
  const pp = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { groups: [[1631, 1644, 1646, 1651]] });
  ok(pp, 'performance');
  const g = pp.groups[0];
  assert.equal(g.lead.postId, 1651);
  assert.equal(g.bestText, 'best: Facebook 485×');
  assert.deepEqual(pp.missing, []);
  const delias = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [1640] });
  assert.deepEqual([delias.results.length, delias.missing], [0, [1640]], 'Delia\'s reel is never judged as Elias\'s');
  const recent = await call(CHANNELS.POSTS.PERFORMANCE, MAX);
  assert.equal(recent.results.length, 30);
  // 2026-09-25 verifier minor: Elias's Spotify catalog row 138 ("Cooler Than
  // Me") asked for by id is named, never silently dropped.
  const cat = await call(CHANNELS.POSTS.PERFORMANCE, MAX, { postIds: [138, 1651] });
  assert.deepEqual(cat.results.map((r) => r.postId), [1651]);
  assert.deepEqual(cat.missing, [138]);
  assert.deepEqual(cat.missingReasons, [{ postId: 138, reason: 'not a live upload' }]);
});

test('collection:ledger refuses a window ending after today on the clone clock (Sep 25 Central)', { skip }, async () => {
  const lg = await call(CHANNELS.COLLECTION.LEDGER, MAX, { from: '2026-09-01', to: '2026-12-31' });
  assert.equal(lg.code, 'E_INVALID');
  const clamped = await call(CHANNELS.COLLECTION.LEDGER, MAX, { from: '2026-09-01', to: '2026-09-26' });
  ok(clamped, 'ledger');
  assert.equal(clamped.window.to, '2026-09-25');
});

test('cover:wells resolves the real cached small cover by sha1 and never fetches', { skip: coverFileSkip }, async () => {
  decoded = [];
  const cw = await call(CHANNELS.COVER.WELLS, 'a5d9e8ea-b200-4c31-bb1b-4686176d515c');
  ok(cw, 'wells');
  assert.equal(cw.key, '94c890aa61408c6f6b66f7402fba5d81351ba032');
  assert.deepEqual(decoded, [path.join(PROFILE, 'cover-cache-small', `${cw.key}.jpg`)]);
  assert.equal(cw.reason, 'undecodable', 'no nativeImage outside Electron: said, not guessed');
  const twin = await call(CHANNELS.COVER.WELLS, '23de115c-cc0f-4b98-a05b-c5016c84955b');
  assert.equal(twin.reason, 'no_artwork', 'the "- Single" twin has no artwork of its own');
});
