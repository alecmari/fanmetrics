'use strict';

// tests/opt-w2-u2d5-clone.test.js — optimize-16 w2pre, unit u2d5
// (2026-09-25). Decision D5 read side on the owner's cloned profile
// (READ-ONLY: node:sqlite readOnly). Pins the MORNING-DECISIONS D5 figures —
// Elias Daily Playlists 392 → 216 rows (accepted 108 → 61), Delia 173 → 116
// (62 → 44), "Middle of Nowhere" placements 35 → 18 — and the weekly brief's
// "pitches waiting" after the fold (Elias 20 → 13, Delia 18 → 10) and
// Elias's SubmitHub 70 rows → 55 pitches, 12 → 10 pending (fix round
// 2026-09-25: song-level exact copies fold, as D5's own query counts them;
// DESIGN-1.6 "13 · 3 Daily Playlists · 10 SubmitHub"). Skips when
// the clone is not on this machine; tests/opt-w2-u2d5-loaders.test.js pins
// the same rules hermetically.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { dedupePitchRows } = require('../electron/v2/read-models/_pitch-dedupe');
const B = require('../electron/v2/read-models/weekly-brief-read-model.js');

// 2026-09-27 optimize-16 held-writes: the live profile clone now carries the
// 060 twin-merge (physically folded rows), so these pre-merge, raw-row pins
// would drift under it. The frozen CLONE_FIXTURE is built from a copy that
// stops at migration 059 (see .sa-work/README.md "Provenance") — it is the
// pre-060, raw-pitch-rows source these tests need. The old
// profile/backups/pre-held-writes-clone.sqlite fallback no longer exists
// post-reboot; CLONE_FIXTURE replaces it.
const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');
const CLONE = CLONE_FIXTURE;
const skip = CLONE_FIXTURE_SKIP;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00Z';

function withClone(fn) {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try { return fn(db); } finally { db.close(); }
}
// The identity columns loadPlaylisting selects (identity + status + dates +
// release_id/payload_json for song-level rows).
function rows(db, accountId, platform) {
  return db.prepare(`SELECT id, platform_key, curator_name, playlist_name, track_title, status, date_pitched, date_resolved,
      release_id, payload_json
    FROM pitch_submissions WHERE account_id = ? AND platform_key = ? ORDER BY id`).all(accountId, platform);
}
const count = (list, st) => list.filter((r) => r.status === st).length;

// 2026-09-27 optimize-16 W2 integrate (D5 slug≡title): the identity text now
// folds case, apostrophes, hyphens/underscores and other punctuation/emoji, so
// Daily Playlists row 23 ("Music Victory" / "Music Victory Jazz", pending) joins
// its twins 41/539 ("Music Victory 🎶✌" / "Music Victory 🎶✌ Jazz 🎺",
// rejected, same song "September", same day 2026-05-27): 216 → 215 pitches,
// pending 3 → 2, twins folded 176 → 177.
test('CLONE Elias Daily Playlists: 392 rows → 215 pitches; accepted 108 → 61, pending 8 → 2', { skip }, () => {
  withClone((db) => {
    const raw = rows(db, MAX, 'dailyplaylists');
    const d = dedupePitchRows(raw);
    assert.deepEqual([raw.length, count(raw, 'accepted'), count(raw, 'pending')], [392, 108, 8]);
    assert.deepEqual([d.uniqueRows, count(d.rows, 'accepted'), count(d.rows, 'rejected'), count(d.rows, 'pending')], [215, 61, 152, 2]);
    assert.equal(d.twinsFolded, 177);
    assert.deepEqual(d.rows.find((r) => r.twinIds.includes(23)).twinIds, [23, 41, 539]);
    assert.equal(d.rows.find((r) => r.twinIds.includes(23)).status, 'rejected');
    // Every stored id is carried by exactly one pitch (actions stay valid).
    const ids = d.rows.flatMap((r) => r.twinIds);
    assert.equal(ids.length, 392);
    assert.equal(new Set(ids).size, 392);
  });
});

test('CLONE Delia Daily Playlists: 173 rows → 116 pitches; accepted 62 → 44, pending 18 → 10', { skip }, () => {
  withClone((db) => {
    const raw = rows(db, DELIA, 'dailyplaylists');
    const d = dedupePitchRows(raw);
    assert.deepEqual([raw.length, count(raw, 'accepted')], [173, 62]);
    assert.deepEqual([d.uniqueRows, count(d.rows, 'accepted'), count(d.rows, 'rejected'), count(d.rows, 'pending')], [116, 44, 62, 10]);
  });
});

test('CLONE "Middle of Nowhere" Daily Playlists placements: 35 → 18', { skip }, () => {
  withClone((db) => {
    const raw = rows(db, MAX, 'dailyplaylists').filter((r) => /^middle of nowhere$/i.test(String(r.track_title || '').trim()));
    assert.equal(count(raw, 'accepted'), 35);
    assert.equal(count(dedupePitchRows(raw).rows, 'accepted'), 18);
  });
});

test('CLONE Delia Groover: the 3 blank-curator campaign rows are never folded', { skip }, () => {
  withClone((db) => {
    const d = dedupePitchRows(rows(db, DELIA, 'groover'));
    assert.equal(d.uniqueRows, 3);
  });
});

// 2026-09-27 optimize-16 W2 integrate (D5 slug≡title): SubmitHub's feed route
// stores the curator's URL slug ("the-wild-is-calling", "lost-panda", "jon-g")
// and the same route also stores the title ("The Wild Is Calling", "Lost
// Panda", "Jon G.") — same day, same decision, same feedback. 11 such pairs
// (302/320 … 316/332) now fold: 55 → 44 pitches, declined 35 → 24.
test('CLONE Elias SubmitHub: 70 rows → 44 pitches; pending 12 → 10 (the "Paper Lanterns" summary 39/336/337 counts once; slug and title are one curator)', { skip }, () => {
  withClone((db) => {
    const raw = rows(db, MAX, 'submithub');
    const d = dedupePitchRows(raw);
    assert.deepEqual([raw.length, count(raw, 'pending')], [70, 12]);
    assert.deepEqual([d.uniqueRows, count(d.rows, 'accepted'), count(d.rows, 'rejected'), count(d.rows, 'pending')], [44, 10, 24, 10]);
    assert.deepEqual(d.rows.find((r) => r.twinIds.includes(309)).twinIds, [309, 326], 'the-wild-is-calling ≡ The Wild Is Calling');
    assert.deepEqual(d.rows.find((r) => r.twinIds.includes(313)).twinIds, [313, 329], 'lost-panda ≡ Lost Panda');
    const ctm = d.rows.find((r) => r.twinIds.includes(336));
    assert.deepEqual(ctm.twinIds, [39, 336, 337]);
    assert.equal(new Set(d.rows.flatMap((r) => r.twinIds)).size, 70, 'every stored id still reachable');
  });
});

// 2026-09-27 optimize-16 W2 integrate (D5 slug≡title): Elias 13 → 12 — the
// "Music Victory" pending twin (row 23) folds into its declined spelling.
test('CLONE weekly brief: pitches waiting after the fold — Elias 20 → 12, Delia 18 → 10', { skip }, () => {
  withClone((db) => {
    const max = B.loadWeeklyBrief(db, { accountId: MAX, now: NOW }).needsYou.pitchesWaiting;
    const kit = B.loadWeeklyBrief(db, { accountId: DELIA, now: NOW }).needsYou.pitchesWaiting;
    // 2026-09-25 optimize-16 w2pre (u2d5 fix round): 15 → 13; the SubmitHub
    // song summary stored 3 times now counts once (12 → 10 undated).
    assert.equal(max.total, 12, '2 Daily Playlists + 10 SubmitHub (undated)');
    assert.equal((max.bands.find((b) => b.key === 'date_unknown') || {}).count, 10);
    assert.equal(kit.total, 10);
  });
});
