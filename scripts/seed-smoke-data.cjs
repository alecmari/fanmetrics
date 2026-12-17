'use strict';
// Seed a userData dir's fanmetrics.sqlite with one artist + a Pandora
// release carrying release_sources (migration 022) + pitching data across
// Groover/SubmitHub/Daily Playlists, so a live smoke run renders the integrated
// surfaces (Pandora Source breakdown card + unified Pitching-by-platform).
// Usage: node scripts/seed-smoke-data.cjs <userDataDir>
const path = require('path');
const { assertSafeDatabasePath } = require('./lib/safe-db-open.cjs');
const dir = process.argv[2];
if (!dir) { console.error('need <userDataDir>'); process.exit(2); }
const dbPath = path.join(dir, 'fanmetrics.sqlite');
assertSafeDatabasePath(dbPath);

// Mock electron so the db module derives <dir>/fanmetrics.sqlite.
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => dir } },
};

const ROOT = path.resolve(__dirname, '..');
const { bootstrap, closeDatabase } = require(path.join(ROOT, 'electron/v2/db/index'));
const { upsertAccount } = require(path.join(ROOT, 'electron/v2/write-models/accounts'));
const { upsertRelease, upsertReleaseMetricPoint, upsertReleaseSource, insertStreamImport } = require(path.join(ROOT, 'electron/v2/write-models/releases'));
const { upsertPitchSubmission, upsertPitchBandStats, upsertPitchSongStats, upsertPitchArtistStats } = require(path.join(ROOT, 'electron/v2/write-models/pitches'));

bootstrap(); // default path = <dir>/fanmetrics.sqlite

const ACC = '11111111-1111-4111-8111-111111111111'; // must satisfy validateAccountId UUID_RE
upsertAccount({ id: ACC, name: 'Elias Thorne III' });

// Pandora release + per-track Source Breakdown (release_sources, migration 022).
const rel = upsertRelease({ accountId: ACC, title: 'Paper Lanterns', canonicalKey: 'pandora-track:TR:134260073', releaseType: 'Single', releaseDate: '2025-12-05' });
upsertReleaseMetricPoint({
  releaseId: rel.id, platformKey: 'pandora', capturedAt: '2026-06-15', streams: 740, source: 'passive',
  payload: { period: 'lifetime', signals: { radioSpins: 129, interactivePlays: 208, stationAdds: 6, thumbsUp: 1 } }, mode: 'replace',
});
const common = { accountId: ACC, releaseId: rel.id, platformKey: 'pandora', capturedAt: '2026-06-15', period: 'lifetime', source: 'passive', payload: {} };
upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ORGANIC', name: 'ORGANIC', category: 'ORGANIC', pct: 64.1, streams: 216 });
upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ALGORITHMIC', name: 'ALGORITHMIC', category: 'ALGORITHMIC', pct: 35.6, streams: 120 });
upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:EDITORIAL', name: 'EDITORIAL', category: 'EDITORIAL', pct: 0.3, streams: 1 });
upsertReleaseSource({ ...common, kind: 'source', ref: 'src:PL:1|User Playlist|ORGANIC', name: 'Songs that are actually good', sourceType: 'User Playlist', category: 'ORGANIC', streams: 17, pandoraId: 'PL:1' });
upsertReleaseSource({ ...common, kind: 'source', ref: 'src:TR:82156082|Song Station|ALGORITHMIC', name: 'Setting Sail', sourceType: 'Song Station', category: 'ALGORITHMIC', streams: 32, pandoraId: 'TR:82156082' });

// Pitching data across the three pitching platforms.
const sub = (platformKey, status, i) => upsertPitchSubmission({
  accountId: ACC, platformKey, status, curatorName: `Cur ${platformKey}${i}`, playlistName: `List ${i}`,
  trackTitle: 'Paper Lanterns', datePitched: '2026-05-01', source: 'passive',
});
sub('groover', 'accepted', 1); sub('groover', 'rejected', 2); sub('groover', 'pending', 3);
sub('submithub', 'accepted', 1); sub('submithub', 'pending', 2);
for (let i = 1; i <= 5; i++) sub('dailyplaylists', i <= 2 ? 'accepted' : 'pending', i);

upsertPitchBandStats({ accountId: ACC, platformKey: 'groover', capturedAt: '2026-06-15', feedbacks: 10, shared: 4, sharePromise: 2, contacted: 8, source: 'passive', payload: { responseFeed: { total: 12, captured: 3, complete: false } } });
upsertPitchSongStats({ accountId: ACC, platformKey: 'submithub', slug: 's1', trackTitle: 'A', artistName: 'Elias Thorne III', popularityScore: 30, approvedCount: 1, approvalPct: 50, capturedAt: '2026-06-15' });
upsertPitchArtistStats({ accountId: ACC, platformKey: 'submithub', artistName: 'Elias Thorne III', songs: 5, approved: 2, approvalPct: 40, spentPremium: 30, spentStandard: 10, capturedAt: '2026-06-15' });
insertStreamImport({ accountId: ACC, service: 'dailyplaylists', fileHash: 'dp-smoke', rowCount: 5, sourceOrigin: 'passive',
  payload: { kind: 'pitching', dpHeaderStats: { songs: 4, submissions: 176, approved: 20, pending: 12 }, dpSongSummaries: [{ track: 'Paper Lanterns', collaborators: 'feat. X', approved: 3, pending: 2, declined: 1 }] },
  createdAt: '2026-06-15T00:00:00.000Z' });

closeDatabase();
console.log('SEED_OK', path.join(dir, 'fanmetrics.sqlite'));
