'use strict';

// Variant-title resolution — the "don't mint a duplicate release" guard.
//
// Motivating bug: YouTube Music's Top-songs shelf labeled the live recording
// "Quill Of The 44's" while Spotify (and the existing release row) says
// "Quill Of The 44's - Live". Title-keyed identity minted a duplicate. The
// resolver matches suffix-variants ONLY when the platform's album name agrees
// with the candidate's album context, then the ingest records the variant as a
// titleAliases entry so upsertRelease routes onto the existing release.
//
// ALL tests offline — synthetic fixtures against a temp SQLite DB.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'variant-resolver-'));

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
const {
  upsertRelease,
  upsertReleaseMetricPoint,
  addReleaseTitleAliases,
} = require('../electron/v2/write-models/releases');
const { createReleaseGroup } = require('../electron/v2/write-models/release-groups');
const { resolveVariantTarget, _stripVariant } = require('../electron/v2/ingest/release-variant-resolver');
const { ingestYoutubeMusicDiscography } = require('../electron/v2/ingest/youtubemusic-discography');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `vr-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const ACC = 'bbbb0000-0000-0000-0000-000000000001';

function seedAccount(id = ACC, name = 'Variant Artist') {
  getDb().prepare(
    'INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
  ).run(id, name, NOW, NOW);
}

// Seed the Queen-shaped fixture: a "- Live" release with album context.
// contextVia: 'group' (member of an "Invocation (Live)" group) or 'points'
// (a metric point whose payload carries album: 'Invocation').
function seedLiveRelease(contextVia) {
  const live = upsertRelease({
    accountId: ACC, title: "Quill Of The 44's - Live", releaseDate: '2009-07-21', payload: {},
  });
  if (contextVia === 'group') {
    const other = upsertRelease({ accountId: ACC, title: 'Invocation - Live', payload: {} });
    createReleaseGroup({
      accountId: ACC, title: 'Invocation (Live)', releaseType: 'album',
      memberReleaseIds: [live.id, other.id],
    });
  } else {
    upsertReleaseMetricPoint({
      releaseId: live.id, platformKey: 'spotify', capturedAt: '2026-06-10',
      streams: 139277, payload: { album: 'Invocation' },
    });
  }
  return live;
}

// ── _stripVariant ─────────────────────────────────────────────────────────────

test('_stripVariant removes recognized trailing suffixes only', () => {
  assert.equal(_stripVariant('quill of the 44 s live'), 'quill of the 44 s');
  assert.equal(_stripVariant('song remastered 2014'), 'song');
  assert.equal(_stripVariant('song radio edit'), 'song');
  assert.equal(_stripVariant('alive'), 'alive', 'embedded "live" is not a suffix');
  assert.equal(_stripVariant('live'), 'live', 'a bare suffix word is a real title');
});

// ── resolveVariantTarget ──────────────────────────────────────────────────────

test('variant + agreeing album (group-parent context) resolves to the existing release', () => {
  freshDb();
  seedAccount();
  const live = seedLiveRelease('group');
  const hit = resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's", album: 'Invocation' });
  assert.ok(hit, 'variant resolves');
  assert.equal(hit.releaseId, live.id);
  assert.equal(hit.aliasNorm, 'quill of the 44 s');
});

test('variant + agreeing album (metric-point context) resolves to the existing release', () => {
  freshDb();
  seedAccount();
  const live = seedLiveRelease('points');
  const hit = resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's", album: 'Invocation' });
  assert.ok(hit, 'variant resolves');
  assert.equal(hit.releaseId, live.id);
});

test('no album info → never matches (a studio re-recording must not merge)', () => {
  freshDb();
  seedAccount();
  seedLiveRelease('points');
  assert.equal(resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's", album: '' }), null);
  assert.equal(resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's" }), null);
});

test('album disagreement → no match', () => {
  freshDb();
  seedAccount();
  seedLiveRelease('points');
  assert.equal(
    resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's", album: 'Some Other Album' }),
    null
  );
});

test('exact-title existing release → null (regular upsert path owns it)', () => {
  freshDb();
  seedAccount();
  upsertRelease({ accountId: ACC, title: "Quill Of The 44's", payload: {} });
  assert.equal(
    resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's", album: 'Invocation' }),
    null
  );
});

test('already-aliased title → null (alias path owns it)', () => {
  freshDb();
  seedAccount();
  const live = seedLiveRelease('points');
  addReleaseTitleAliases({ accountId: ACC, releaseId: live.id, aliases: ['quill of the 44 s'] });
  assert.equal(
    resolveVariantTarget({ accountId: ACC, title: "Quill Of The 44's", album: 'Invocation' }),
    null
  );
});

test('two agreeing candidates → ambiguous, no match', () => {
  freshDb();
  seedAccount();
  const a = upsertRelease({ accountId: ACC, title: 'Song - Live', payload: {} });
  const b = upsertRelease({ accountId: ACC, title: 'Song (Remastered)', payload: {} });
  for (const r of [a, b]) {
    upsertReleaseMetricPoint({
      releaseId: r.id, platformKey: 'spotify', capturedAt: '2026-06-10',
      streams: 1, payload: { album: 'Shared Album' },
    });
  }
  assert.equal(
    resolveVariantTarget({ accountId: ACC, title: 'Song', album: 'Shared Album' }),
    null
  );
});

// ── addReleaseTitleAliases ────────────────────────────────────────────────────

test('addReleaseTitleAliases is an idempotent set-union that preserves payload', () => {
  freshDb();
  seedAccount();
  const rel = upsertRelease({
    accountId: ACC, title: 'Anchor', payload: { artworkUrl: 'data:image/png;base64,x' },
  });
  addReleaseTitleAliases({ accountId: ACC, releaseId: rel.id, aliases: ['Anchor (Live)'] });
  addReleaseTitleAliases({ accountId: ACC, releaseId: rel.id, aliases: ['Anchor (Live)', 'Anchor Remaster'] });
  const payload = JSON.parse(
    getDb().prepare('SELECT payload_json FROM releases WHERE id = ?').get(rel.id).payload_json
  );
  assert.deepEqual(payload.titleAliases, ['anchor live', 'anchor remaster'], 'normalized, deduped');
  assert.equal(payload.artworkUrl, 'data:image/png;base64,x', 'other payload keys survive');
});

// ── End-to-end: the YT Music ingest can never re-mint the Queen duplicate ─────

test('ingest: variant title + agreeing album lands on the existing release (no dup)', async () => {
  freshDb();
  seedAccount();
  const live = seedLiveRelease('points');

  const rawResult = {
    songs: [
      // The Top-songs-shelf spelling that originally minted the duplicate.
      { title: "Quill Of The 44's", videoId: 'vQ', plays: 65000, album: 'Invocation' },
    ],
  };
  await ingestYoutubeMusicDiscography(ACC, rawResult, { capturedAt: '2026-06-12' });

  const rows = getDb().prepare(
    "SELECT id, title FROM releases WHERE account_id = ? AND title LIKE '%44%'"
  ).all(ACC);
  assert.equal(rows.length, 1, 'no duplicate release minted');
  assert.equal(rows[0].title, "Quill Of The 44's - Live", 'stored display title preserved');

  const pts = getDb().prepare(
    "SELECT platform_key, streams FROM release_metric_points WHERE release_id = ? AND platform_key = 'youtubemusic'"
  ).all(live.id);
  assert.equal(pts.length, 1, 'YT point landed on the existing release');
  assert.equal(pts[0].streams, 65000);

  // The variant spelling is now a recorded alias (fast path for every later import).
  const payload = JSON.parse(
    getDb().prepare('SELECT payload_json FROM releases WHERE id = ?').get(live.id).payload_json
  );
  assert.ok(payload.titleAliases.includes('quill of the 44 s'));

  // Re-ingesting the same result stays idempotent — still one release, one point.
  await ingestYoutubeMusicDiscography(ACC, rawResult, { capturedAt: '2026-06-12' });
  const again = getDb().prepare(
    "SELECT count(*) AS n FROM releases WHERE account_id = ? AND title LIKE '%44%'"
  ).get(ACC);
  assert.equal(again.n, 1);
});
