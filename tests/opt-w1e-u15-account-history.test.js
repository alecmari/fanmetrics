// 2026-09-25 optimize-16 w1e (unit 1.5): the read-only account history
// summary behind the Accounts & history sheet, against a COPY of the real
// clone: the honest header line, per-account first → last, readings/posts
// counts, Collected by from the collection read model, the copied-Facebook
// flag (G-FB: 27 of 53 dates) and the YouTube Music identity flag. Hiding
// the copied span is display-only: every reading survives.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase, freshDb, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('opt-w1e-u15-hist');
installElectronStub(BASE);
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { closeDatabase } = require('../electron/v2/db/index');
const { loadAccountHistory, loadHiddenSpans } = require('../electron/v2/read-models/account-history-read-model');
const spans = require('../electron/v2/write-models/chart-hidden-spans');

process.on('exit', () => { try { closeDatabase(); } catch (_) {} cleanup(BASE); });

// The real clone: SA_CLONE_DB, else the w1e session's scratchpad profile
// (audit fix L6 2026-09-25 — no hard-coded path only). That profile can be a
// LIVE dev profile, so the test never opens it: it copies the file and its
// -wal into a temp dir and opens the copy (store audit L6).
const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_CLONE_DB
  || CLONE_DB;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const KIT = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00.000Z';
const HAVE = fs.existsSync(CLONE);

// copyClone(name) → the copy's path inside BASE. Copies the database file and
// its -wal (the committed pages a live writer has not checkpointed yet). The
// -shm is NOT copied on purpose: it is only the WAL's index, SQLite rebuilds
// it from the copied -wal on first open, and a copy taken a moment apart
// from the -wal could disagree with it.
function copyClone(name) {
  const copy = path.join(BASE, name);
  // FICLONE: a copy-on-write clone where the volume can (APFS), else a plain copy.
  fs.copyFileSync(CLONE, copy, fs.constants.COPYFILE_FICLONE);
  if (fs.existsSync(`${CLONE}-wal`)) fs.copyFileSync(`${CLONE}-wal`, `${copy}-wal`, fs.constants.COPYFILE_FICLONE);
  return copy;
}

let db = null;
function cloneDb() {
  if (db) return db;
  closeDatabase();
  copyClone('clone.sqlite');
  db = freshDb(BASE, 'clone.sqlite');
  return db;
}

test('no database or unknown artist → an honest empty, never zeros', () => {
  const r = loadAccountHistory(null);
  assert.equal(r.ok, false);
  assert.deepEqual(r.accounts, []);
});

test('REAL clone: Elias — header facts, per-account rows, Collected by, both flags', { skip: !HAVE && 'clone not present' }, () => {
  cloneDb();
  const h = loadAccountHistory(MAX, { now: NOW });
  assert.equal(h.ok, true);
  assert.equal(h.name, 'Elias Thorne');
  assert.deepEqual(h.history, { firstDay: '2024-01-01', firstImported: true, firstLiveDay: '2026-04-19', lastDay: '2026-09-21' });
  assert.deepEqual(h.personas.map((p) => [p.name, p.isPrimary]), [['Elias Thorne III', true], ['MrSynthman', false]]);
  const by = Object.fromEntries(h.accounts.map((a) => [a.platformKey, a]));
  assert.equal(Object.keys(by).length, 12);
  assert.equal(by.facebook.readings, 118);
  assert.equal(by.facebook.posts, 274);
  assert.equal(by.facebook.history.firstDay, '2025-04-11');
  assert.equal(by.facebook.history.importedThrough, '2026-05-18');
  assert.deepEqual(by.facebook.history.importWords, ['team spreadsheet']);
  assert.equal(by.spotify.readings, 908);
  assert.equal(by.spotify.postsNoun, 'tracks', 'music services count tracks, never posts');
  assert.equal(by.spotify.collectedBy.words, 'Team captures');
  assert.equal(by.instagram.collectedBy.words, 'Automatic (sign-in)');
  assert.equal(by.youtube.collectedBy.words, 'Automatic (official)');
  assert.equal(by.soundcloud.collectedBy.words, 'Automatic (public page)');
  assert.equal(by.facebook_2.personaName, 'MrSynthman');

  const copied = by.facebook_2.flags.find((f) => f.code === 'copied_history');
  assert.ok(copied, 'facebook_2 looks copied');
  assert.equal(copied.matchesPlatformKey, 'facebook');
  assert.equal(copied.matchesHandle, 'eliasthornemusic');
  assert.equal(copied.sameDates, 27);
  assert.equal(copied.sharedDates, 53);
  assert.equal(copied.addedOn, '2026-04-21');
  assert.deepEqual(copied.span, { fromDay: '2025-04-11', toDay: '2026-04-20' });
  assert.equal(copied.hiddenSpanId, null);
  assert.ok(!by.facebook.flags.some((f) => f.code === 'copied_history'), 'the older account is the source, not the copy');
  for (const k of ['instagram_2', 'tiktok_2', 'youtube_2']) {
    assert.ok(!by[k].flags.some((f) => f.code === 'copied_history'), `${k} shares no follower counts: not flagged`);
  }
  const ident = by.youtubemusic.flags.find((f) => f.code === 'identity_unverified');
  assert.ok(ident && /Channel identity unverified since Aug 24/.test(ident.line));

  const whole = Object.fromEntries(h.wholeArtist.map((w) => [w.platformKey, w]));
  assert.deepEqual(Object.keys(whole).sort(), ['amazon', 'apple', 'applemusic', 'pandora']);
  assert.equal(whole.applemusic.collectedBy.words, 'Imported', 'a series that only ever arrived by import says so');
});

test('REAL clone: hiding the copied span is display-only — every reading stays, the flag reports it, Show again un-hides', { skip: !HAVE && 'clone not present' }, () => {
  const d = cloneDb();
  const before = d.prepare("SELECT COUNT(*) n, MIN(snapshot_date) f FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook_2'").get(MAX);
  const flag = loadAccountHistory(MAX, { collectors: false }).flags.find((f) => f.code === 'copied_history');
  const res = spans.hideSpan({ accountId: MAX, platformKey: 'facebook_2', ...flag.span, detail: { sameDates: flag.sameDates } });
  assert.equal(res.ok, true);
  const after = d.prepare("SELECT COUNT(*) n, MIN(snapshot_date) f FROM daily_snapshots WHERE account_id = ? AND platform_key = 'facebook_2'").get(MAX);
  assert.deepEqual(after, before, 'no reading deleted, none written');
  const h = loadAccountHistory(MAX, { collectors: false });
  assert.equal(h.flags.find((f) => f.code === 'copied_history').hiddenSpanId, res.id);
  assert.deepEqual(loadHiddenSpans(MAX).spans.map((s) => [s.platformKey, s.fromDay, s.toDay]), [['facebook_2', '2025-04-11', '2026-04-20']]);
  spans.showSpan({ accountId: MAX, id: res.id });
  assert.deepEqual(loadHiddenSpans(MAX).spans, []);
  assert.deepEqual(loadHiddenSpans(KIT).spans, [], 'the other artist is untouched');
});

test('REAL clone: Delia — her own history line and her YouTube Music identity flag; nothing looks copied', { skip: !HAVE && 'clone not present' }, () => {
  cloneDb();
  const h = loadAccountHistory(KIT, { now: NOW });
  assert.equal(h.history.firstDay, '2023-11-12');
  assert.ok(!h.flags.some((f) => f.code === 'copied_history'));
  assert.ok(h.flags.some((f) => f.code === 'identity_unverified' && f.platformKey === 'youtubemusic'));
});
