'use strict';

// Shared fixture for the optimize-16 w0-5 tests: the owner's REAL clone rows
// (Elias Thorne, 2026-09-25) and a publish → notify-lane helper. See
// tests/opt-w0-5-notify-lane.test.js for what each row proves.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { runMigrations } = require('../../electron/v2/db/migrate');
const { applyPragmas } = require('../../electron/v2/db/pragmas');
const findings = require('../../electron/v2/write-models/findings');
const lane = require('../../electron/v2/findings/notify-lane');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w0-5-lane-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
let seq = 0;
function freshDb() {
  seq += 1;
  const db = new DatabaseSync(path.join(TMP, `lane-${seq}.sqlite`));
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  return db;
}

const ACCT = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const M = (n) => (BigInt(Math.round(n * 1e6))).toString();

// Real clone rows: Elias Thorne, youtubemusic, api source.
const YTM_DAYS = ['2026-08-24', '2026-08-25', '2026-08-31', '2026-09-08', '2026-09-14', '2026-09-21'];
const YTM = {
  'Pantomime': [706, 706, 707, 717, 731, 743],
  'Watch the Clock': [1000, 1000, 1000, 1000, 1000, 1100],
  'Paper Lanterns': [4900, 4900, 5000, 5200, 5300, 5600],
  'Middle of Nowhere': [897, 902, 912, 927, 941, 962],
  'Amber Signal': [991, 992, 1000, 1000, 1000, 1100],
  'Come Around Again': [401, 401, 411, 424, 428, 439],
  'Rooms I Outgrew': [1600, 1600, 1600, 1600, 1600, 1600],
  'Marlow': [3300, 3300, 3300, 3300, 3400, 3400],
  'September (feat. Ava Lindqvist)': [159, 160, 170, 184, 187, 195],
  'The Daydreamer': [643, 643, 644, 648, 650, 655],
};

function seedCaptures(db) {
  db.prepare("INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, 'Elias Thorne', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')").run(ACCT);
  const rel = db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
  const pt = db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json, account_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  let i = 0;
  for (const [title, values] of Object.entries(YTM)) {
    i += 1;
    const id = 'rel-' + i;
    rel.run(id, ACCT, title, 'key-' + i);
    values.forEach((v, k) => pt.run(id, 'youtubemusic', YTM_DAYS[k], v, 'api', '{}', ACCT));
    if (title === 'Paper Lanterns') {
      // Spotify: the import lane, the manual point, then passive captures.
      pt.run(id, 'spotify', '2026-05-26', 57100, 'imported', '{}', ACCT);
      pt.run(id, 'spotify', '2026-06-02', 57560, 'imported', '{}', ACCT);
      pt.run(id, 'spotify', '2026-06-16T12:00:00.000Z', 58110, 'manual', '{}', ACCT);
      for (const [d, v] of [['2026-08-30', 66662], ['2026-09-06', 67392], ['2026-09-12', 67939], ['2026-09-20', 69263]]) {
        pt.run(id, 'spotify', d, v, 'passive', '{"period":"last_28_days"}', ACCT);
      }
    }
  }
}

// Repair round r5 (2026-09-25 optimize-16 w0r). The real clone series above
// CONFIRM Amber Signal's and Paper Lanterns's rounded crossings (later readings
// stay at or above the rung), so the "awaiting confirmation" case needs a
// series whose rung reading is the newest capture. This one is SYNTHETIC (no
// clone row): a YouTube Music song at 1,950 on Sep 14 and 2,000 on Sep 21.
const AWAIT_TITLE = 'Awaiting Song';
function seedAwaiting(db, points) {
  const pts = points || [['2026-09-14', 1950], ['2026-09-21', 2000]];
  db.prepare(`INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at)
    VALUES ('rel-await', ?, ?, 'key-await', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run(ACCT, AWAIT_TITLE);
  const pt = db.prepare(`INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, source, payload_json, account_id)
    VALUES ('rel-await', 'youtubemusic', ?, ?, 'api', '{}', ?)`);
  for (const [d, v] of pts) pt.run(d, v, ACCT);
}

// ── roster fixture helpers ──────────────────────────────────────────────────
const ORDER_MAX = 10n ** 20n - 1n;
const orderKey = (score, fp) => `${(ORDER_MAX - BigInt(score)).toString().padStart(20, '0')}:${fp}`;
const BASE = 9007199254740993n * 1000n;

function rec(fp, rank, tier, evidence, status = 'active') {
  const score = (BASE - BigInt(rank)).toString();
  return {
    schemaVersion: 'findings-v1',
    identityFp: fp,
    tier,
    status,
    evidenceUnit: 'micros',
    evidence,
    rankInputs: {
      tierMicros: '1000000', recencyMicros: '500000', magnitudeMicros: '250000', preScoreMicros: '1750000',
      diversityK: 0, diversityNum: '1', diversityDen: '1', diversifiedMicros: '1750000',
    },
    rankScoreMicros: score,
    orderKey: orderKey(score, fp),
  };
}
const tup = (fp, detectorId, entity, platform, metric, start, end, direction, qualifier = '') => ({
  identityFp: fp, detectorId, entity, platform, metric, window: { start, end }, direction, qualifier,
});

const LADDER_EV = (rung, prev, cur) => [
  { k: 'thresholdMicros', vMicros: M(rung) },
  { k: 'previousValueMicros', vMicros: M(prev) },
  { k: 'currentValueMicros', vMicros: M(cur) },
  { k: 'deltaMicros', vMicros: M(cur - prev) },
];
const RISE_EV = (weekly, base) => [
  { k: 'weeklyDeltaMicros', vMicros: M(weekly) },
  { k: 'baselineMedianMicros', vMicros: M(base) },
  { k: 'sustainedWeeksCount', vMicros: '2' },
  { k: 'cadenceDays', vMicros: '7' },
];

function publish(db, rows, generation = 1) {
  findings.publishRoster({
    accountId: ACCT,
    records: rows.map((r) => r.record),
    identityTuples: rows.map((r) => r.tuple),
    findingsRoot: 'root-' + generation,
    generation,
    evaluatedOver: { u: ['obs'], generation },
    publishedAt: '2026-09-21T12:00:00.000Z',
  }, { db });
  return lane.decideNotifications({
    accountId: ACCT,
    generation,
    decidedAt: '2026-09-21T12:00:01.000Z',
    identityTuples: rows.map((r) => r.tuple),
    db,
  });
}

function staleCrossing(fp, rank, entity, end) {
  return {
    record: rec(fp, rank, 'notify', LADDER_EV(10000, 9800, 10100)),
    tuple: tup(fp, 'milestone-ladder', entity, 'spotify', 'streams:spotify', end, end, 'up', M(10000)),
  };
}


module.exports = {
  freshDb, seedCaptures, seedAwaiting, AWAIT_TITLE, rec, tup, publish, staleCrossing, LADDER_EV, RISE_EV, M, ACCT, YTM, YTM_DAYS,
};
