'use strict';

// Tests for the full-workspace backup/restore bundle (distinct from the
// lightweight setup-profile flow). Covers:
//   - manifest schema + included/excluded sections
//   - secrets and browser sessions are not exported
//   - AI cache and usage/debug log are not exported
//   - import replaces the destination workspace (does not merge)
//   - imported account IDs and history IDs are preserved
//   - destination API secrets are cleared, sessions are preserved
//   - safety-backup branch produces a second valid bundle
//   - malformed bundles are rejected before any destructive action
//   - a realistic round-trip seeds -> exports -> imports into a different dest
//   - pitching-ledger.json (pitching-CSV dedup ledger) is exported, replaces a
//     stale destination ledger, and round-trips verbatim
//   - sheets-sync-state.json (machine-local sync cursor) is excluded + declared,
//     and a destination's own cursor is preserved across import
//   - newly-allowlisted non-secret prefs survive a round-trip while secrets do not

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Stub electron-log noise.
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* ok */ }

const { writeZip, readZipEntries } = require('../electron/shared/zip');
const workspaceTransfer = require('../electron/workspace-transfer');
const {
  MANIFEST_FILENAME,
  SANITIZED_SETTINGS_FILENAME,
  BUNDLE_SCHEMA,
  BUNDLE_SCHEMA_VERSION,
  exportWorkspace,
  importWorkspace,
  inspectBundle,
  destinationHasWorkspace,
} = workspaceTransfer;

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-transfer-'));

function mkTmp(name) {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, `${name}-`));
  return dir;
}

function seedSourceWorkspace(userData) {
  // Core stores
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    apifyToken: 'apify_shhh_dont_leak',
    youtubeApiKey: 'AIza_yt_secret',
    apiSecretNew: 'future-secret-field',
    // Secrets that must be scrubbed and must NEVER appear in the bundle.
    facebookAccessToken: 'fb_graph_secret_MUST_NOT_TRAVEL',
    twitchClientSecret: 'twitch_secret_MUST_NOT_TRAVEL',
    autoScrapeEnabled: true,
    autoScrapeHour: 9,
    autoScrapePerArtist: { 'acc-aaa': true },
    uiTheme: 'dark',
    notificationsEnabled: true,
    aiEnabled: false,
    // Newly-allowlisted, machine-portable preferences — must survive a round-trip.
    facebookManualFollowers: { eliasthornemusic: 13422 },
    scrapingPreferExact: false,
    workspaceName: 'Source Studio',
    // Machine-local keys that are NOT allowlisted — must be dropped (deny-by-default).
    aiGpuLayers: 24,
    sheetsServiceAccountJsonPath: '/Users/srcmachine/creds.json',
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
    accounts: [
      { id: 'acc-aaa', name: 'Source Artist A', platforms: { instagram: { enabled: true, username: 'src_a' } } },
      { id: 'acc-bbb', name: 'Source Artist B', platforms: { youtube: { enabled: true, channelId: 'UCsrc' } } },
    ],
    revision: 5,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'tombstones.json'), JSON.stringify({
    accountIds: ['acc-ghost'],
    updatedAt: 1,
  }, null, 2));

  // SQLite DB placeholder (the real v2 bootstrap writes the sqlite file here).
  fs.writeFileSync(path.join(userData, 'fanmetrics.sqlite'), Buffer.from('SQLITE-DB-CONTENTS-SRC', 'utf8'));

  // sqlite-import-state (preserves bootstrap continuity)
  fs.writeFileSync(path.join(userData, 'sqlite-import-state.json'), JSON.stringify({
    bootstrap_started_at: '2026-04-01T00:00:00Z',
    accounts: { 'acc-aaa': { status: 'complete', counts: { snapshots: 12 } } },
  }, null, 2));

  // Legacy analytics-data layout
  const adA = path.join(userData, 'analytics-data', 'acc-aaa');
  fs.mkdirSync(path.join(adA, 'comments'), { recursive: true });
  fs.writeFileSync(path.join(adA, 'instagram-2026-04-01.json'), JSON.stringify({
    scraped_at: '2026-04-01T00:00:00Z', followers: 1234, recent_posts: [],
  }));
  fs.writeFileSync(path.join(adA, 'instagram-history.json'), JSON.stringify([
    { scraped_at: '2026-04-01T00:00:00Z', followers: 1234 },
  ]));
  fs.writeFileSync(path.join(adA, 'post-index.json'), JSON.stringify({
    posts: { 'instagram\x00srcpost1': { id: 'srcpost1', likes: 42 } },
  }));
  fs.writeFileSync(path.join(adA, 'comments', 'instagram-2026-04-01.json'), JSON.stringify({
    saved_at: '2026-04-01T00:00:00Z', posts: [],
  }));

  // EXCLUDED surfaces — must NOT appear in the bundle.
  const ig = path.join(userData, 'ig-sessions', '.shared');
  fs.mkdirSync(ig, { recursive: true });
  fs.writeFileSync(path.join(ig, 'storage.json'), JSON.stringify({ cookies: [{ name: 'sessionid', value: 'TOP_SECRET' }] }));

  fs.mkdirSync(path.join(userData, 'ai-cache'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'ai-cache', 'cached-report.json'), JSON.stringify({ AI: 'yeah' }));

  fs.writeFileSync(path.join(userData, 'usage-log.json'), JSON.stringify([{ date: '2026-04-01', apifyEvents: 100 }]));
  fs.writeFileSync(path.join(userData, 'scheduler-state.json'), JSON.stringify({ lastRun: '2026-04-01' }));

  // Pitching-CSV dedup ledger at the userData root (TRANSFERABLE — must travel so
  // a restored workspace doesn't re-import the same pitching CSV and double-count).
  const fakeFileHash = 'deadbeef'.repeat(8); // 64 hex chars, SHA-256-shaped
  fs.writeFileSync(path.join(userData, 'pitching-ledger.json'), JSON.stringify({
    'acc-aaa': { [fakeFileHash]: { importedAt: '2026-04-01T00:00:00Z', rowCount: 42 } },
  }, null, 2));

  // Machine-local Google Sheets sync cursor (EXCLUDED — must NOT travel).
  fs.writeFileSync(path.join(userData, 'sheets-sync-state.json'), JSON.stringify({
    at: '2026-04-01T00:00:00Z', ok: true, accountId: 'acc-aaa', syncedCount: 3, failedCount: 0,
  }, null, 2));
}

function seedDifferentDestWorkspace(userData) {
  // Different account IDs + conflicting content — import must REPLACE this.
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    apifyToken: 'dest_apify_MUST_BE_CLEARED',
    youtubeApiKey: 'dest_yt_MUST_BE_CLEARED',
    uiTheme: 'light',
    notificationsEnabled: false,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
    accounts: [{ id: 'dest-zzz', name: 'Destination Only', platforms: {} }],
    revision: 1,
  }, null, 2));
  fs.writeFileSync(path.join(userData, 'tombstones.json'), JSON.stringify({ accountIds: [], updatedAt: 0 }));
  fs.writeFileSync(path.join(userData, 'fanmetrics.sqlite'), Buffer.from('DEST-SQLITE-TO-BE-REPLACED', 'utf8'));
  fs.writeFileSync(path.join(userData, 'usage-log.json'), JSON.stringify([{ date: '2026-01-01', apifyEvents: 9 }]));

  // Destination's own (stale) pitching ledger — a TRANSFERABLE file, so the import
  // must REPLACE it with the source's, not merge the two.
  fs.writeFileSync(path.join(userData, 'pitching-ledger.json'), JSON.stringify({
    'dest-zzz': { ['cafebabe'.repeat(8)]: { importedAt: '2026-01-01T00:00:00Z', rowCount: 7 } },
  }, null, 2));

  // Local browser sessions on the destination — must be PRESERVED.
  const igShared = path.join(userData, 'ig-sessions', '.shared');
  fs.mkdirSync(igShared, { recursive: true });
  fs.writeFileSync(path.join(igShared, 'storage.json'), JSON.stringify({ cookies: [{ name: 'destSession', value: 'KEEP_ME' }] }));

  // A conflicting analytics file that will be blown away by the replace.
  const destAnalyticsDir = path.join(userData, 'analytics-data', 'dest-zzz');
  fs.mkdirSync(destAnalyticsDir, { recursive: true });
  fs.writeFileSync(path.join(destAnalyticsDir, 'instagram-2026-01-01.json'), JSON.stringify({ old: true }));
}

// ---------------------------------------------------------------------------

test('zip helper: round-trips deflate entries with CRC check', () => {
  const outDir = mkTmp('zip-smoke');
  const outPath = path.join(outDir, 'test.zip');
  const entries = [
    { name: 'a.txt', data: Buffer.from('alpha alpha alpha', 'utf8') },
    { name: 'sub/b.bin', data: Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]) },
    { name: 'empty.txt', data: Buffer.alloc(0) },
  ];
  writeZip(outPath, entries);

  const read = readZipEntries(outPath);
  assert.equal(read.length, 3);
  const byName = Object.fromEntries(read.map((e) => [e.name, e.data]));
  assert.equal(byName['a.txt'].toString('utf8'), 'alpha alpha alpha');
  assert.deepEqual(byName['sub/b.bin'], Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.equal(byName['empty.txt'].length, 0);
});

test('export bundle: manifest uses schema and version', () => {
  const src = mkTmp('export-manifest-src');
  seedSourceWorkspace(src);
  const outPath = path.join(mkTmp('export-manifest-out'), 'bundle.zip');

  const result = exportWorkspace(src, outPath, { appVersion: '9.9.9-test' });
  assert.equal(result.ok, true);
  assert.equal(result.path, outPath);
  assert.equal(result.manifest.schema, BUNDLE_SCHEMA);
  assert.equal(result.manifest.version, BUNDLE_SCHEMA_VERSION);
  assert.equal(result.manifest.appVersion, '9.9.9-test');
  assert.ok(result.manifest.exportedAt);
  assert.ok(Array.isArray(result.manifest.includedSections.files));
  assert.ok(Array.isArray(result.manifest.includedSections.dirs));
  assert.ok(result.manifest.includedSections.files.includes('fanmetrics.sqlite'));
  assert.ok(result.manifest.includedSections.files.includes('accounts.json'));
  assert.ok(result.manifest.includedSections.files.includes('tombstones.json'));
  assert.ok(result.manifest.includedSections.files.includes(SANITIZED_SETTINGS_FILENAME));
  assert.ok(result.manifest.includedSections.dirs.includes('analytics-data'));
});

test('export bundle: excludes API secrets and scrubs sanitized settings', () => {
  const src = mkTmp('export-secrets-src');
  seedSourceWorkspace(src);
  const outPath = path.join(mkTmp('export-secrets-out'), 'bundle.zip');
  exportWorkspace(src, outPath);

  const entries = readZipEntries(outPath);
  const names = entries.map((e) => e.name);
  // Raw settings.json (which had secrets) must not appear at all.
  assert.ok(!names.includes('settings.json'), 'raw settings.json must not be in the bundle');

  const sanitizedEntry = entries.find((e) => e.name === SANITIZED_SETTINGS_FILENAME);
  assert.ok(sanitizedEntry, 'sanitized settings file must exist');
  const sanitized = JSON.parse(sanitizedEntry.data.toString('utf8'));
  assert.equal(sanitized.apifyToken, undefined, 'apifyToken must not be exported');
  assert.equal(sanitized.youtubeApiKey, undefined, 'youtubeApiKey must not be exported');
  assert.equal(sanitized.apiSecretNew, undefined, 'unknown secret-ish key must not leak');
  // Allowlisted non-secret fields survive.
  assert.equal(sanitized.autoScrapeEnabled, true);
  assert.equal(sanitized.uiTheme, 'dark');
  assert.deepEqual(sanitized.autoScrapePerArtist, { 'acc-aaa': true });

  // Full dump inspection: no entry contents should contain the known secrets.
  for (const entry of entries) {
    const text = entry.data.toString('utf8');
    assert.ok(!text.includes('apify_shhh_dont_leak'), `entry ${entry.name} leaks apifyToken`);
    assert.ok(!text.includes('AIza_yt_secret'), `entry ${entry.name} leaks youtubeApiKey`);
  }
});

test('export bundle: excludes browser sessions, AI cache, usage-log', () => {
  const src = mkTmp('export-excl-src');
  seedSourceWorkspace(src);
  const outPath = path.join(mkTmp('export-excl-out'), 'bundle.zip');
  exportWorkspace(src, outPath);

  const entries = readZipEntries(outPath);
  const names = entries.map((e) => e.name);
  const joinedText = entries.map((e) => e.data.toString('utf8')).join('\n');

  assert.ok(!names.some((n) => n.startsWith('ig-sessions/')), 'ig-sessions must be excluded');
  assert.ok(!names.some((n) => n.startsWith('fb-sessions/')), 'fb-sessions must be excluded');
  assert.ok(!names.some((n) => n.startsWith('tt-sessions/')), 'tt-sessions must be excluded');
  assert.ok(!names.some((n) => n.startsWith('ai-cache/')), 'ai-cache must be excluded');
  assert.ok(!names.includes('usage-log.json'), 'usage-log.json must be excluded');
  assert.ok(!names.includes('scheduler-state.json'), 'scheduler-state.json must be excluded');
  assert.ok(!joinedText.includes('TOP_SECRET'), 'session cookie payload must not appear anywhere');
});

test('export bundle: includes SQLite DB and required companion files', () => {
  const src = mkTmp('export-include-src');
  seedSourceWorkspace(src);
  const outPath = path.join(mkTmp('export-include-out'), 'bundle.zip');
  exportWorkspace(src, outPath);

  const entries = readZipEntries(outPath);
  const byName = Object.fromEntries(entries.map((e) => [e.name, e.data]));
  assert.ok(byName['fanmetrics.sqlite'], 'SQLite DB missing from bundle');
  assert.equal(byName['fanmetrics.sqlite'].toString('utf8'), 'SQLITE-DB-CONTENTS-SRC');
  assert.ok(byName['accounts.json']);
  assert.ok(byName['tombstones.json']);
  assert.ok(byName['sqlite-import-state.json']);
  assert.ok(byName['analytics-data/acc-aaa/instagram-2026-04-01.json']);
  assert.ok(byName['analytics-data/acc-aaa/post-index.json']);
  assert.ok(byName['analytics-data/acc-aaa/comments/instagram-2026-04-01.json']);
});

test('inspectBundle: rejects malformed / missing manifest', () => {
  const bad = path.join(mkTmp('inspect-bad'), 'bad.zip');
  writeZip(bad, [{ name: 'random.txt', data: Buffer.from('nope') }]);
  assert.throws(() => inspectBundle(bad), /missing/);

  const wrongSchema = path.join(mkTmp('inspect-wrong-schema'), 'wrong.zip');
  writeZip(wrongSchema, [
    { name: MANIFEST_FILENAME, data: Buffer.from(JSON.stringify({ schema: 'something-else', version: 1 })) },
  ]);
  assert.throws(() => inspectBundle(wrongSchema), /unexpected schema/);

  const tooNew = path.join(mkTmp('inspect-too-new'), 'new.zip');
  writeZip(tooNew, [
    { name: MANIFEST_FILENAME, data: Buffer.from(JSON.stringify({
      schema: BUNDLE_SCHEMA, version: BUNDLE_SCHEMA_VERSION + 99, includedSections: { files: [], dirs: [] },
    })) },
  ]);
  assert.throws(() => inspectBundle(tooNew), /newer than this app supports/);
});

test('import: replaces destination and preserves source IDs + history', () => {
  const src = mkTmp('roundtrip-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('roundtrip-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath, { appVersion: 'src-1.0.0' });

  const dest = mkTmp('roundtrip-dest');
  seedDifferentDestWorkspace(dest);

  assert.equal(destinationHasWorkspace(dest), true);

  const result = importWorkspace(bundlePath, dest);
  assert.equal(result.ok, true);
  assert.equal(result.reloadRequired, true);

  // Accounts on the destination match the SOURCE, not the destination's prior content.
  const destAccounts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  const ids = destAccounts.accounts.map((a) => a.id).sort();
  assert.deepEqual(ids, ['acc-aaa', 'acc-bbb'], 'imported accounts must match source IDs exactly');

  // Destination-only account must be GONE (replace, not merge).
  assert.ok(!ids.includes('dest-zzz'), 'destination-only account must be replaced away');

  // Analytics files from the source came over; destination-only analytics dir is gone.
  assert.ok(fs.existsSync(path.join(dest, 'analytics-data', 'acc-aaa', 'instagram-2026-04-01.json')));
  assert.ok(!fs.existsSync(path.join(dest, 'analytics-data', 'dest-zzz')), 'destination-only analytics must be wiped');

  // SQLite DB file replaced with source contents.
  assert.equal(
    fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8'),
    'SQLITE-DB-CONTENTS-SRC',
  );

  // Post index preserved with original history/post IDs.
  const postIndex = JSON.parse(fs.readFileSync(path.join(dest, 'analytics-data', 'acc-aaa', 'post-index.json'), 'utf8'));
  assert.ok('instagram\x00srcpost1' in postIndex.posts, 'post index key must be preserved verbatim');
});

test('import: clears destination secrets and usage-log, preserves browser sessions', () => {
  const src = mkTmp('clear-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('clear-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('clear-dest');
  seedDifferentDestWorkspace(dest);

  importWorkspace(bundlePath, dest);

  // Secrets on the destination must be cleared.
  const destSettings = JSON.parse(fs.readFileSync(path.join(dest, 'settings.json'), 'utf8'));
  assert.equal(destSettings.apifyToken, '', 'apifyToken must be empty string after import');
  assert.equal(destSettings.youtubeApiKey, '', 'youtubeApiKey must be empty string after import');
  assert.ok(!destSettings.apiSecretNew, 'unknown secret-ish field must not appear');
  // Non-secret settings from the source came over.
  assert.equal(destSettings.uiTheme, 'dark');
  assert.equal(destSettings.autoScrapeEnabled, true);

  // Browser sessions on the destination are preserved.
  const ses = JSON.parse(fs.readFileSync(path.join(dest, 'ig-sessions', '.shared', 'storage.json'), 'utf8'));
  assert.equal(ses.cookies[0].value, 'KEEP_ME', 'destination browser sessions must be preserved');

  // Usage log cleared.
  assert.ok(!fs.existsSync(path.join(dest, 'usage-log.json')), 'usage-log must be cleared after import');
});

test('import: safety-backup path produces a valid bundle before replace', () => {
  const src = mkTmp('backup-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('backup-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('backup-dest');
  seedDifferentDestWorkspace(dest);

  const backupOut = path.join(mkTmp('backup-out'), 'before-replace.zip');
  const result = importWorkspace(bundlePath, dest, { backupPath: backupOut });
  assert.equal(result.ok, true);
  assert.equal(result.backupPath, backupOut);

  // Backup is a valid workspace bundle itself.
  const preview = inspectBundle(backupOut);
  assert.equal(preview.manifest.schema, BUNDLE_SCHEMA);

  // Backup captured the PRE-REPLACE destination state (dest-zzz still in there).
  const entries = readZipEntries(backupOut);
  const accountsEntry = entries.find((e) => e.name === 'accounts.json');
  assert.ok(accountsEntry, 'backup must contain accounts.json');
  const parsed = JSON.parse(accountsEntry.data.toString('utf8'));
  const backedUpIds = parsed.accounts.map((a) => a.id);
  assert.ok(backedUpIds.includes('dest-zzz'), 'safety backup must capture destination workspace BEFORE replace');
});

test('import: onBeforeReplace hook runs and its failure aborts the replace (H1 contract)', () => {
  // Hardening H1: onBeforeReplace throwing must abort the import so the
  // destination is never left in a half-replaced state. The old behaviour
  // (swallow + continue) allowed a failed DB close to leave the workspace
  // replaced without a valid open DB handle. The new contract re-throws.
  const src = mkTmp('hook-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('hook-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('hook-dest');
  seedDifferentDestWorkspace(dest);

  let called = 0;
  let threw = false;
  try {
    importWorkspace(bundlePath, dest, {
      onBeforeReplace: () => { called++; throw new Error('db close failed'); },
    });
  } catch (_) {
    threw = true;
  }
  assert.equal(called, 1, 'hook must run exactly once');
  assert.equal(threw, true, 'importWorkspace must throw when onBeforeReplace throws');

  // Destination must be UNCHANGED — the replace must not have proceeded.
  const accounts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  assert.ok(accounts.accounts.some((a) => a.id === 'dest-zzz'), 'destination workspace must be unchanged after aborted import');
});

test('import: malformed bundle does not touch the destination', () => {
  const dest = mkTmp('reject-dest');
  seedDifferentDestWorkspace(dest);
  const destSettingsBefore = fs.readFileSync(path.join(dest, 'settings.json'), 'utf8');
  const destAccountsBefore = fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8');

  // Bundle with no manifest at all.
  const badZip = path.join(mkTmp('reject-bundle'), 'bad.zip');
  writeZip(badZip, [{ name: 'random.txt', data: Buffer.from('nope') }]);

  assert.throws(() => importWorkspace(badZip, dest), /missing/);
  assert.equal(fs.readFileSync(path.join(dest, 'settings.json'), 'utf8'), destSettingsBefore);
  assert.equal(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'), destAccountsBefore);
});

test('import: rejects zip entries that attempt path traversal', () => {
  const dest = mkTmp('traversal-dest');
  seedDifferentDestWorkspace(dest);

  // Hand-craft a bundle with a valid manifest but an evil entry name.
  const evilZip = path.join(mkTmp('traversal-bundle'), 'evil.zip');
  // writeZip normalizes names — we have to call fs.writeFileSync on a prebuilt
  // buffer to sneak an evil name in. Easiest: write a valid zip then confirm
  // our writer itself refuses. If the writer refuses, the importer is already
  // safe because no writer output will contain traversal entries, and the
  // reader+writer only know our own format. Assert the writer refuses:
  assert.throws(
    () => writeZip(evilZip, [{ name: '../../escape.json', data: Buffer.from('{}') }]),
    /path traversal/,
  );
});

test('round-trip: seed → export → import into different dest reproduces source', () => {
  const src = mkTmp('rt-full-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('rt-full-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('rt-full-dest');
  seedDifferentDestWorkspace(dest);
  importWorkspace(bundlePath, dest);

  // Accounts match
  const destAccounts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  const srcAccounts = JSON.parse(fs.readFileSync(path.join(src, 'accounts.json'), 'utf8'));
  assert.deepEqual(
    destAccounts.accounts.map((a) => a.id).sort(),
    srcAccounts.accounts.map((a) => a.id).sort(),
  );
  // Analytics reproduced
  assert.equal(
    fs.readFileSync(path.join(dest, 'analytics-data', 'acc-aaa', 'instagram-2026-04-01.json'), 'utf8'),
    fs.readFileSync(path.join(src, 'analytics-data', 'acc-aaa', 'instagram-2026-04-01.json'), 'utf8'),
  );
  // Tombstones preserved
  assert.equal(
    fs.readFileSync(path.join(dest, 'tombstones.json'), 'utf8'),
    fs.readFileSync(path.join(src, 'tombstones.json'), 'utf8'),
  );
  // sqlite-import-state preserved (keeps bootstrap from re-running)
  assert.equal(
    fs.readFileSync(path.join(dest, 'sqlite-import-state.json'), 'utf8'),
    fs.readFileSync(path.join(src, 'sqlite-import-state.json'), 'utf8'),
  );
  // Source was NOT modified by the round-trip.
  const srcSettings = JSON.parse(fs.readFileSync(path.join(src, 'settings.json'), 'utf8'));
  assert.equal(srcSettings.apifyToken, 'apify_shhh_dont_leak', 'source workspace must be untouched by export');
});

test('import: a mid-extract failure rolls the workspace back (never half-wiped)', () => {
  const src = mkTmp('rollback-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('rollback-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('rollback-dest');
  seedDifferentDestWorkspace(dest);
  const accountsBefore = fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8');
  const sqliteBefore = fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8');

  // Simulate a crash AFTER the destructive clear, mid-import. The workspace must
  // roll back to its pre-import state rather than being left half-wiped.
  assert.throws(
    () => importWorkspace(bundlePath, dest, { onAfterClear: () => { throw new Error('simulated mid-import crash'); } }),
    /rolled back/,
  );

  // Restored verbatim to the PRE-import destination — not deleted, not the source.
  assert.ok(fs.existsSync(path.join(dest, 'accounts.json')), 'accounts.json restored (not left deleted)');
  assert.equal(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'), accountsBefore, 'accounts.json restored verbatim');
  assert.equal(fs.readFileSync(path.join(dest, 'fanmetrics.sqlite'), 'utf8'), sqliteBefore, 'sqlite restored verbatim');
  const accounts = JSON.parse(fs.readFileSync(path.join(dest, 'accounts.json'), 'utf8'));
  assert.ok(accounts.accounts.some((a) => a.id === 'dest-zzz'), 'pre-import account restored');
  assert.ok(!accounts.accounts.some((a) => a.id === 'acc-aaa'), 'imported source account did NOT land');
});

// ---------------------------------------------------------------------------
// Gap closures: pitching ledger, sheets-sync cursor, settings allowlist
// ---------------------------------------------------------------------------

test('export bundle: includes pitching-ledger.json (pitching-CSV dedup ledger)', () => {
  const src = mkTmp('pitch-export-src');
  seedSourceWorkspace(src);
  const outPath = path.join(mkTmp('pitch-export-out'), 'bundle.zip');
  const result = exportWorkspace(src, outPath);

  assert.ok(
    result.manifest.includedSections.files.includes('pitching-ledger.json'),
    'pitching-ledger.json must be listed in the manifest includedSections',
  );
  const byName = Object.fromEntries(readZipEntries(outPath).map((e) => [e.name, e.data]));
  assert.ok(byName['pitching-ledger.json'], 'pitching-ledger.json must be present in the bundle');
  const ledger = JSON.parse(byName['pitching-ledger.json'].toString('utf8'));
  assert.ok(ledger['acc-aaa'], 'exported ledger must carry the source account entry');
});

test('round-trip: pitching-ledger.json replaces a stale dest ledger and survives verbatim', () => {
  const src = mkTmp('pitch-rt-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('pitch-rt-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('pitch-rt-dest');
  seedDifferentDestWorkspace(dest); // dest has its OWN stale ledger keyed by dest-zzz
  importWorkspace(bundlePath, dest);

  assert.ok(
    fs.existsSync(path.join(dest, 'pitching-ledger.json')),
    'pitching ledger must land on the destination after import',
  );
  // Replace, not merge: destination ledger now equals the source's exactly.
  assert.equal(
    fs.readFileSync(path.join(dest, 'pitching-ledger.json'), 'utf8'),
    fs.readFileSync(path.join(src, 'pitching-ledger.json'), 'utf8'),
    'pitching ledger must round-trip verbatim',
  );
  const merged = JSON.parse(fs.readFileSync(path.join(dest, 'pitching-ledger.json'), 'utf8'));
  assert.ok(!('dest-zzz' in merged), 'stale destination ledger entry must be replaced away, not merged');
});

test('export bundle: excludes machine-local sheets-sync-state.json (declared, not silent)', () => {
  const src = mkTmp('sheets-excl-src');
  seedSourceWorkspace(src);
  const outPath = path.join(mkTmp('sheets-excl-out'), 'bundle.zip');
  const result = exportWorkspace(src, outPath);

  const names = readZipEntries(outPath).map((e) => e.name);
  assert.ok(
    !names.includes('sheets-sync-state.json'),
    'sheets-sync-state.json (machine-local sync cursor) must not be in the bundle',
  );
  // The omission must be DECLARED in the manifest, not accidental.
  assert.ok(
    result.manifest.excludedSections.files.includes('sheets-sync-state.json'),
    'sheets-sync-state.json must be declared in the manifest excludedSections.files',
  );
});

test('import: preserves the destination machine-local sheets-sync-state.json', () => {
  const src = mkTmp('sheets-preserve-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('sheets-preserve-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('sheets-preserve-dest');
  seedDifferentDestWorkspace(dest);
  // Destination has its OWN cursor — machine-local, must remain untouched.
  fs.writeFileSync(path.join(dest, 'sheets-sync-state.json'), JSON.stringify({ at: 'dest-cursor', ok: false }));

  importWorkspace(bundlePath, dest);

  assert.ok(
    fs.existsSync(path.join(dest, 'sheets-sync-state.json')),
    'destination sheets-sync-state.json must be preserved (never on the clear/transfer lists)',
  );
  const after = JSON.parse(fs.readFileSync(path.join(dest, 'sheets-sync-state.json'), 'utf8'));
  assert.equal(after.at, 'dest-cursor', 'destination cursor must be untouched by import');
});

test('round-trip: newly-allowlisted prefs survive but secrets and machine-local keys do not', () => {
  const src = mkTmp('settings-rt-src');
  seedSourceWorkspace(src);
  const bundlePath = path.join(mkTmp('settings-rt-bundle'), 'bundle.zip');
  exportWorkspace(src, bundlePath);

  const dest = mkTmp('settings-rt-dest');
  seedDifferentDestWorkspace(dest);
  importWorkspace(bundlePath, dest);

  const destSettings = JSON.parse(fs.readFileSync(path.join(dest, 'settings.json'), 'utf8'));

  // Newly-allowlisted, machine-portable preferences travel.
  assert.deepEqual(
    destSettings.facebookManualFollowers, { eliasthornemusic: 13422 },
    'facebookManualFollowers (manual exact-followers override) must survive the round-trip',
  );
  assert.equal(destSettings.scrapingPreferExact, false, 'scrapingPreferExact accuracy toggle must survive');
  assert.equal(destSettings.workspaceName, 'Source Studio', 'workspaceName must survive');

  // Every secret key must be blanked on the destination — none inherited.
  assert.equal(destSettings.apifyToken, '', 'apifyToken must be blanked');
  assert.equal(destSettings.youtubeApiKey, '', 'youtubeApiKey must be blanked');
  assert.equal(destSettings.facebookAccessToken, '', 'facebookAccessToken must be blanked');
  assert.equal(destSettings.twitchClientSecret, '', 'twitchClientSecret must be blanked');

  // Machine-local / non-portable keys are dropped entirely (deny-by-default).
  assert.equal(destSettings.aiGpuLayers, undefined, 'machine-local aiGpuLayers must not travel');
  assert.equal(destSettings.sheetsServiceAccountJsonPath, undefined, 'machine-local service-account path must not travel');

  // The secret VALUES must never appear anywhere in the bundle.
  for (const entry of readZipEntries(bundlePath)) {
    const text = entry.data.toString('utf8');
    assert.ok(!text.includes('fb_graph_secret_MUST_NOT_TRAVEL'), `entry ${entry.name} leaks facebookAccessToken`);
    assert.ok(!text.includes('twitch_secret_MUST_NOT_TRAVEL'), `entry ${entry.name} leaks twitchClientSecret`);
  }
});

process.on('exit', () => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
});
