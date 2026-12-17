'use strict';

// tests/opt-w2-u2d5-songlevel.test.js — optimize-16 w2pre, unit u2d5 fix
// round (2026-09-25). Rows with NO curator and NO playlist have no pitch
// identity; they fold only as exact song-level copies — same artist,
// platform, release_id, track, pitch day and status — and never across
// statuses or without a release. The clone shape: SubmitHub's "Cooler Than
// Me" song summary stored by the legacy path (NULL blanks, payload '{}') and
// twice by the song_summary path ('' blanks, same slug); Delia's 3 Groover
// campaign rows (blank curator, no release) that must stay 3. Also pins that
// Explore (trends-hub) agrees with Pitching once its loader is deduped (todo
// until that file, outside this unit, takes the handed-off snippet).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u2d5-song-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info() {}, warn() {}, error() {}, debug() {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { dedupePitchRows, songLevelKey, pitchIdentityKey } = require('../electron/v2/read-models/_pitch-dedupe');
const { loadPlaylisting } = require('../electron/v2/read-models/playlisting-read-model');
const { loadPitchRoi } = require('../electron/v2/read-models/pitch-roi-read-model');
const { loadWeeklyBrief } = require('../electron/v2/read-models/weekly-brief-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const SLUG = JSON.stringify({ type: 'song_summary', slug: 'elias-thorne-iii-cooler-than-me-mike-posner-cover' });
const song = (o) => ({
  id: 1, account_id: 'A', platform_key: 'submithub', curator_name: null, playlist_name: '',
  track_title: 'Paper Lanterns (Old Band Cover)', status: 'pending', date_pitched: '',
  date_resolved: null, release_id: 'rel-ctm', payload_json: SLUG, ...o,
});

// ── pure function ────────────────────────────────────────────────────────────

test('song-level copies fold: legacy NULL-blank row + two exact song_summary copies → 1 pitch, every id kept', () => {
  const r = dedupePitchRows([
    song({ id: 39, playlist_name: null, date_pitched: null, payload_json: '{}' }),
    song({ id: 336 }),
    song({ id: 337 }),
  ]);
  assert.deepEqual([r.rawRows, r.uniqueRows, r.twinsFolded], [3, 1, 2]);
  assert.deepEqual(r.rows[0].twinIds, [39, 336, 337]);
  assert.equal(r.rows[0].id, 337, 'latest-inserted copy is the base');
  assert.equal(r.rows[0].payload_json, SLUG, 'base keeps the song_summary payload');
  assert.equal(pitchIdentityKey(song({})), null, 'still no curator/playlist identity');
});

test('song-level rows never fold across statuses, days, releases or tracks', () => {
  for (const diff of [{ status: 'accepted' }, { date_pitched: '2026-06-22' }, { release_id: 'rel-other' },
    { track_title: 'Marlow' }, { platform_key: 'groover' }, { account_id: 'B' }]) {
    const r = dedupePitchRows([song({ id: 1 }), song({ id: 2, ...diff })]);
    assert.equal(r.uniqueRows, 2, JSON.stringify(diff));
  }
});

test('no release_id → no song identity: the 3 Groover campaign rows (1 accepted, 2 rejected) stay 3', () => {
  const g = (o) => song({ platform_key: 'groover', release_id: null, payload_json: '{}', track_title: 'Middle of Nowhere',
    date_pitched: '2026-06-22', ...o });
  const r = dedupePitchRows([g({ id: 620, status: 'accepted' }), g({ id: 621, status: 'rejected' }), g({ id: 622, status: 'rejected' })]);
  assert.equal(r.uniqueRows, 3);
  assert.equal(songLevelKey(g({ id: 621 })), null);
});

test('a group whose payload slugs name different songs is not folded', () => {
  const r = dedupePitchRows([
    song({ id: 1 }),
    song({ id: 2, payload_json: JSON.stringify({ type: 'song_summary', slug: 'someone-else' }) }),
  ]);
  assert.equal(r.uniqueRows, 2);
});

test('a loader that did not select curator/playlist/release_id never folds by song (blank must be known blank)', () => {
  const bare = (id) => ({ id, account_id: 'A', platform_key: 'submithub', track_title: 'T', status: 'pending', date_pitched: '' });
  assert.equal(dedupePitchRows([bare(1), bare(2)]).uniqueRows, 2);
  const noRel = (id) => ({ ...bare(id), curator_name: null, playlist_name: null });
  assert.equal(dedupePitchRows([noRel(1), noRel(2)]).uniqueRows, 2);
});

// ── loaders ──────────────────────────────────────────────────────────────────

const ACC = 'aaaaaaaa-0000-0000-0000-00000song0001';
const NOW = '2026-09-25T15:00:00Z';
let n = 0;
function seed() {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `song-${n}.sqlite`));
  upsertAccount({ id: ACC, name: 'Song Artist' });
  const db = getDb();
  const ts = '2026-06-01T00:00:00Z';
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run('rel-ctm', ACC, 'Paper Lanterns (Old Band Cover)', 'ctm', ts, ts);
  const ins = db.prepare(`INSERT INTO pitch_submissions
    (id, account_id, release_id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run(39, ACC, 'rel-ctm', 'submithub', null, null, 'Paper Lanterns (Old Band Cover)', 'pending', null, null, '{}');
  ins.run(336, ACC, 'rel-ctm', 'submithub', null, '', 'Paper Lanterns (Old Band Cover)', 'pending', '', null, SLUG);
  ins.run(337, ACC, 'rel-ctm', 'submithub', null, '', 'Paper Lanterns (Old Band Cover)', 'pending', '', null, SLUG);
  // A real curator response on SubmitHub (has a curator) — its own pitch.
  ins.run(400, ACC, 'rel-ctm', 'submithub', 'Some Curator', 'Indie Mix', 'Paper Lanterns (Old Band Cover)', 'rejected', '', 'Oct 03, 2025', '{}');
  // Groover campaign: blank curator, no release — never folded.
  ins.run(620, ACC, null, 'groover', null, '', 'Middle of Nowhere', 'accepted', '2026-06-22', null, '{}');
  ins.run(621, ACC, null, 'groover', null, '', 'Middle of Nowhere', 'rejected', '2026-06-22', null, '{}');
  ins.run(622, ACC, null, 'groover', null, '', 'Middle of Nowhere', 'rejected', '2026-06-22', null, '{}');
  return db;
}
const summary = (vm, label) => vm.summary.find((s) => s.label === label);

test('Pitching: 7 stored rows → 5 pitches; the song summary once, Groover 3', () => {
  seed();
  const vm = loadPlaylisting(ACC);
  assert.deepEqual(vm.pitchDedupe, { rawRows: 7, uniqueRows: 5, twinsFolded: 2 });
  assert.equal(summary(vm, 'Total pitched').value, 5);
  const sh = vm.submissions.filter((s) => s.platformKey === 'submithub' && !s.curatorName);
  assert.equal(sh.length, 1);
  assert.deepEqual(sh[0].twinIds, [39, 336, 337]);
  assert.equal(vm.submissions.filter((s) => s.platformKey === 'groover').length, 3);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM pitch_submissions').get().n, 7, 'stored rows untouched');
});

test('pitch ROI funnel counts the song summary once', () => {
  seed();
  const r = loadPitchRoi(ACC, { now: NOW });
  assert.deepEqual([r.funnel.submitted, r.funnel.accepted, r.funnel.rejected, r.funnel.pending], [5, 1, 3, 1]);
});

test('weekly brief: pitches waiting counts the song summary once', () => {
  const db = seed();
  const b = loadWeeklyBrief(db, { accountId: ACC, now: NOW });
  assert.equal(b.needsYou.pitchesWaiting.total, 1);
});

// ── Explore parity (trends-hub-read-model.js is outside unit u2d5) ───────────
// TODO(u2d5 → trends-hub owner): once the handed-off snippet dedupes
// _pitchFlows, Explore's funnel headline equals Pitching's again. Kept as a
// todo so the gap is visible in every run without failing the suite.
function findTotal(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (obj[key] && typeof obj[key] === 'object' && 'total' in obj[key]) return obj[key].total;
  for (const v of Object.values(obj)) {
    const t = findTotal(v, key);
    if (t !== undefined) return t;
  }
  return undefined;
}
// 2026-09-25 optimize-16 w2pre: trends-hub now dedupes (orchestrator landed the snippet); todo removed.
test('Explore funnel headline equals Pitching (Total pitched / Placements)', () => {
  seed();
  const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');
  const hub = loadTrendsHub(ACC, { rangeDays: 365 });
  const vm = loadPlaylisting(ACC);
  assert.equal(findTotal(hub, 'pitchesSent'), summary(vm, 'Total pitched').value);
  assert.equal(findTotal(hub, 'pitchesAccepted'), summary(vm, 'Placements').value);
});
