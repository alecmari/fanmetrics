'use strict';

// 1.9 Plan E, Task 4 (N3 + N10): one for-Artists service list in the main
// process. reach.js, trends-read-model.js and the freshness board each kept
// their own copy of "which services have a for-Artists dashboard"; they now
// ask the platform registry (audience-change.js waits for Plan D; see
// AUDIENCE_CHANGE_MIRROR below). The board's
// copy lacked `applemusic`, so an Apple Music connection with no heartbeat was
// graded as social; it now grades as streaming, the same as `apple`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { grepRepo } = require('./helpers/grep-repo.js');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-e-one-registry-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const reach = require('../electron/v2/read-models/reach');
const audienceChange = require('../electron/v2/read-models/presentation/audience-change');
const { computeFreshnessBoard } = require('../electron/v2/read-models/freshness-board-read-model');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const KEYS = ['spotify', 'spotify_2', 'applemusic', 'apple', 'apple_2', 'amazon', 'amazonmusic', 'pandora',
  'youtube', 'youtubemusic', 'soundcloud', 'instagram', 'tiktok', '', null, 'Spotify'];

// audience-change.js is a pinned byte-for-byte mirror of
// renderer/social/adapters/_shared/audience-change.js
// (tests/opt-w0-3-audience-change-parity.test.js), and this plan does not write
// renderer/**. So it keeps its own STREAMING_BASES for now; both copies move
// to the registry together in Plan D (Track 1).
const AUDIENCE_CHANGE_MIRROR = 'electron/v2/read-models/presentation/audience-change.js';

// Recorded by running reach.isStreamingBase and audienceChange.isStreamingBase
// at commit 38c70e4b (the branch base), before any edit. Stated changes, made
// by hand, reach only:
//   • `amazonmusic` is true, because the registry folds it to `amazon` (it was
//     false before);
//   • `Spotify` is true, because the registry lower-cases (reach did not; it
//     was false before). Stored keys are lower-case already: every platform key
//     must match /^[a-z]+(?:_\d+)?$/ (src/shared/platforms.js COMPOUND_RE,
//     enforced in electron/shared/validate.js), so no live key changes side.
// audience-change is unchanged (see AUDIENCE_CHANGE_MIRROR): its `amazonmusic`
// stays false until Plan D; it already lower-cased, so `Spotify` was and is true.
const BEFORE = {
  reach: {
    spotify: true, spotify_2: true, applemusic: true, apple: true, apple_2: true, amazon: true,
    amazonmusic: true, pandora: true, youtube: false, youtubemusic: false, soundcloud: false,
    instagram: false, tiktok: false, '': false, null: false, Spotify: true,
  },
  audienceChange: {
    spotify: true, spotify_2: true, applemusic: true, apple: true, apple_2: true, amazon: true,
    amazonmusic: false, pandora: true, youtube: false, youtubemusic: false, soundcloud: false,
    instagram: false, tiktok: false, '': false, null: false, Spotify: true,
  },
};

const ACCOUNT = 'acct-r19-e-registry';
const NOW = '2026-11-12T12:00:00.000Z';
let n = 0;

// A board over one artist whose roster holds the given connections. None has
// a heartbeat, so each one's tier is inferred from its stored base platform.
function board({ connections }) {
  closeDatabase();
  n++;
  bootstrap(path.join(TEST_BASE, `registry-${n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(ACCOUNT, 'Registry Artist', NOW, NOW);
  for (const c of connections) {
    db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
      VALUES (?, ?, ?, 1, ?, ?)`).run(ACCOUNT, c.platformKey, c.basePlatform, NOW, NOW);
  }
  return computeFreshnessBoard(ACCOUNT, { nowSyncedIso: NOW });
}

function conn(key) {
  return { platformKey: key, basePlatform: key };
}

function connectionsOf(b) {
  const out = [];
  for (const artist of b.artists) for (const persona of artist.personas) out.push(...persona.connections);
  return out.sort((x, y) => x.platformKey.localeCompare(y.platformKey));
}

test('reach and audience-change answer exactly as before for every key', () => {
  for (const k of KEYS) {
    assert.equal(reach.isStreamingBase(k), BEFORE.reach[String(k)], `reach ${k}`);
    assert.equal(audienceChange.isStreamingBase(k), BEFORE.audienceChange[String(k)], `audience ${k}`);
  }
});

test('the board grades an applemusic connection as streaming, the same as apple', () => {
  const b = board({ connections: [conn('apple'), conn('applemusic')] });
  const [a, m] = connectionsOf(b);
  assert.equal(a.sourceTier, 'streaming');
  assert.equal(m.sourceTier, 'streaming');
  assert.equal(m.staleAfterDays, a.staleAfterDays);
  assert.deepEqual([a.platformKey, m.platformKey], ['apple', 'applemusic']);   // stored keys, never folded
});

test('no file under electron/v2 declares its own STREAMING_BASES (except the pinned audience-change mirror)', () => {
  const hits = grepRepo(/const STREAMING_BASES\s*=/, ['electron/v2'], ['.js'])
    .filter((hit) => !hit.startsWith(`${AUDIENCE_CHANGE_MIRROR}:`));
  assert.deepEqual(hits, []);
});

test('TEMPORARY until Plan D: audience-change still says amazonmusic is not streaming; the registry says it is', () => {
  const reg = require('../electron/v2/read-models/presentation/platform-registry');
  assert.equal(audienceChange.isStreamingBase('amazonmusic'), false);
  assert.equal(reg.isForArtistsService('amazonmusic'), true);
});

test('the registry exports the one frozen for-Artists list', () => {
  const reg = require('../electron/v2/read-models/presentation/platform-registry');
  assert.deepEqual([...reg.FOR_ARTISTS_SERVICE_KEYS], ['spotify', 'applemusic', 'amazon', 'pandora']);
  assert.ok(Object.isFrozen(reg.FOR_ARTISTS_SERVICE_KEYS));
  assert.equal(reach.STREAMING_BASES, undefined, 'reach.js no longer exports its own set');
});
