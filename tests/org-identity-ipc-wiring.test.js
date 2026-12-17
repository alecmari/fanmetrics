'use strict';

// S8 D2 — org identity channels (ORG.IDENTITY_GET / ORG.IDENTITY_SET /
// ORG.AVATAR_PICK), DESIGN-SPEC §4.8 Settings → Organization mini-route.
//
// Strategy mirrors tests/stage2-ipc-wiring.test.js: stub Electron + heavy
// deps via require.cache, bootstrap a real temp SQLite DB, call the real
// registerIpcHandlers(), then drive each handler with a mock ipcMain/dialog
// and assert the contract/shape — including the admin-only gate on SET/PICK.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'org-identity-ipc-wiring-'));

function stubCacheEntry(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCacheEntry('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const registeredHandlers = new Map();
const mockIpcMain = {
  handle: (channel, fn) => registeredHandlers.set(channel, fn),
  on: () => {},
  removeAllListeners: () => {},
};

// A canned open-dialog result the AVATAR_PICK handler will see.
let _nextOpenDialog = { canceled: true };

stubCacheEntry('electron', {
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: async () => _nextOpenDialog, showSaveDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

stubCacheEntry('../electron/store', {
  loadSettings: () => ({ aiEnabled: false, organizationMode: false }),
  loadAccounts: () => ({ accounts: [], revision: 0 }),
  loadLatestData: () => ({}),
  loadHistory: () => [],
  getPostsByDate: () => ({ days: {}, totalPosts: 0 }),
  loadPostIndex: () => ({ posts: {}, lastUpdated: null }),
  getBasePlatform: (p) => p.split('_')[0],
  peekCorruptWarnings: () => [],
  drainCorruptWarnings: () => [],
  acknowledgeCorruptFile: () => {},
});

stubCacheEntry('../electron/scraper-runner', {
  runScraper: async () => {}, runAllScrapers: async () => {}, runAllAccounts: async () => {},
  runScheduledScrapes: async () => {}, cancelAllScrapes: () => {}, cancelScrapesForAccount: () => {},
  ALLOWED_PLATFORMS: [],
});

stubCacheEntry('../electron/usage-tracker', {
  logScrapeRun: () => {}, fetchApifyUsage: async () => ({}),
  getYouTubeQuotaEstimate: () => 0, estimateMonthlyCost: () => ({}),
  getFullUsageReport: () => ({}), loadUsageLog: () => [],
  COST_ESTIMATES: {},
});

stubCacheEntry('../electron/v2/ingest/scrape-runs-mirror', {
  mirrorInsertRun: () => {}, mirrorFinishRun: () => {}, mirrorInsertRawResult: () => {},
  RUN_TYPE: { scrape: 'scrape', history: 'history', comment: 'comment' },
  STATUS: { running: 'running', success: 'success', failed: 'failed' },
});

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
bootstrap(path.join(TEST_BASE, 'org-identity-wiring.sqlite'));

const { CHANNELS } = require('../electron/ipc-contract');
const { registerIpcHandlers } = require('../electron/ipc-handlers');

registerIpcHandlers();

const RENDERER_URL = new URL(
  'file://' + path.join(__dirname, '..', 'renderer', 'index.html').replace(/\\/g, '/'),
).href;
const MOCK_EVENT = Object.freeze({ senderFrame: { url: RENDERER_URL, isMainFrame: true } });

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = new Date().toISOString();

function seedOrg(db, id, name) {
  db.prepare('INSERT INTO organizations (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, id, NOW, NOW);
}

function seedSelfIdentity(db, peerId, orgId) {
  db.prepare(`
    INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, schema_version, paired_at)
    VALUES ('self', ?, ?, 'This Mac', 1, ?)
    ON CONFLICT(id) DO UPDATE SET peer_id = excluded.peer_id, org_id = excluded.org_id
  `).run(peerId, orgId, NOW);
}

function seedRole(db, orgId, peerId, role) {
  db.prepare(`
    INSERT INTO org_members (org_id, peer_id, role, added_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(org_id, peer_id) DO UPDATE SET role = excluded.role
  `).run(orgId, peerId, role, NOW);
}

function clearMeshTables(db) {
  for (const t of ['org_members', 'sync_local_identity', 'organizations']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

test('all ORG channels are registered on ipcMain', () => {
  for (const ch of ['org:identity:get', 'org:identity:set', 'org:avatar:pick']) {
    assert.ok(registeredHandlers.has(ch), `${ch} not registered`);
  }
});

test('CHANNELS.ORG declares exactly the three D2 channels', () => {
  assert.deepEqual(Object.values(CHANNELS.ORG), ['org:identity:get', 'org:identity:set', 'org:avatar:pick']);
});

// ---------------------------------------------------------------------------
// IDENTITY_GET — open to any role, honest empty when no org exists
// ---------------------------------------------------------------------------

test('org:identity:get returns { ok:true, org:null } honestly when no organization exists yet', () => {
  const db = getDb();
  clearMeshTables(db);
  const r = registeredHandlers.get('org:identity:get')(MOCK_EVENT);
  assert.deepEqual(r, { ok: true, org: null });
});

test('org:identity:get resolves the org via sync_local_identity.org_id and returns identity fields', () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-get-1', 'Green Door Artists');
  seedSelfIdentity(db, 'peer-get-1', 'org-get-1');

  const r = registeredHandlers.get('org:identity:get')(MOCK_EVENT);
  assert.equal(r.ok, true);
  assert.equal(r.org.id, 'org-get-1');
  assert.equal(r.org.name, 'Green Door Artists');
  assert.equal(r.org.avatarPath, null);
  assert.equal(r.org.accent, null);
});

test('org:identity:get is readable by a member (no role gate on reads)', () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-get-2', 'Member Readable Org');
  seedSelfIdentity(db, 'peer-get-2', 'org-get-2');
  seedRole(db, 'org-get-2', 'peer-get-2', 'member');
  seedRole(db, 'org-get-2', 'peer-other', 'admin');

  const r = registeredHandlers.get('org:identity:get')(MOCK_EVENT);
  assert.equal(r.ok, true);
  assert.equal(r.org.id, 'org-get-2');
});

// ---------------------------------------------------------------------------
// IDENTITY_SET — admin-only, validated, writes through setOrgIdentity
// ---------------------------------------------------------------------------

test('org:identity:set is forbidden for a member caller', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-member', 'Gate Test Org');
  seedSelfIdentity(db, 'peer-set-member', 'org-set-member');
  seedRole(db, 'org-set-member', 'peer-set-member', 'member');
  seedRole(db, 'org-set-member', 'peer-other-admin', 'admin');

  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { name: 'Hijacked Name' });
  assert.deepEqual(r, { error: 'forbidden' });

  // The name must NOT have changed.
  const row = db.prepare('SELECT name FROM organizations WHERE id = ?').get('org-set-member');
  assert.equal(row.name, 'Gate Test Org');
});

test('org:identity:set succeeds for an admin caller and the read model reflects it', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-admin', 'Original Name');
  seedSelfIdentity(db, 'peer-set-admin', 'org-set-admin');
  seedRole(db, 'org-set-admin', 'peer-set-admin', 'admin');

  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { name: 'Green Door Artists', accent: '#8855ff' });
  assert.equal(r.ok, true);
  assert.equal(r.org.name, 'Green Door Artists');
  assert.equal(r.org.accent, '#8855ff');

  const fetched = registeredHandlers.get('org:identity:get')(MOCK_EVENT);
  assert.equal(fetched.org.name, 'Green Door Artists');
  assert.equal(fetched.org.accent, '#8855ff');
});

test('org:identity:set — single-user mode (empty org_members) reads as admin and is allowed, per the single-user rule', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-solo', 'Solo Org');
  seedSelfIdentity(db, 'peer-solo', 'org-set-solo');
  // No org_members rows at all — single-user rule applies.

  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { name: 'Solo Renamed' });
  assert.equal(r.ok, true);
  assert.equal(r.org.name, 'Solo Renamed');
});

test('org:identity:set rejects an empty name with { error } (validated before the write)', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-badname', 'Keep Me');
  seedSelfIdentity(db, 'peer-set-badname', 'org-set-badname');
  seedRole(db, 'org-set-badname', 'peer-set-badname', 'admin');

  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { name: '   ' });
  assert.ok(r.error);
  const row = db.prepare('SELECT name FROM organizations WHERE id = ?').get('org-set-badname');
  assert.equal(row.name, 'Keep Me', 'invalid payload must not reach the write model');
});

test('org:identity:set rejects a non-hex accent with { error }', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-badaccent', 'Accent Test');
  seedSelfIdentity(db, 'peer-set-badaccent', 'org-set-badaccent');
  seedRole(db, 'org-set-badaccent', 'peer-set-badaccent', 'admin');

  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { accent: 'javascript:alert(1)' });
  assert.ok(r.error);
});

test('org:identity:set rejects an attempt to set avatarPath directly with { error }', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-avatarblock', 'Avatar Block Test');
  seedSelfIdentity(db, 'peer-set-avatarblock', 'org-set-avatarblock');
  seedRole(db, 'org-set-avatarblock', 'peer-set-avatarblock', 'admin');

  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { avatarPath: '/etc/passwd' });
  assert.ok(r.error);
  const row = db.prepare('SELECT avatar_path FROM organizations WHERE id = ?').get('org-set-avatarblock');
  assert.equal(row.avatar_path, null);
});

test('org:identity:set returns an honest error when no organization exists yet', async () => {
  const db = getDb();
  clearMeshTables(db);
  // No org row at all, no identity — pre-mesh single-user mode with nothing to write to.
  const r = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { name: 'No Org Yet' });
  assert.ok(r.error);
});

test('org:identity:set partial update preserves accent when only name is patched', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-set-partial', 'Partial Org');
  seedSelfIdentity(db, 'peer-set-partial', 'org-set-partial');
  seedRole(db, 'org-set-partial', 'peer-set-partial', 'admin');

  await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { accent: '#123456' });
  const r2 = await registeredHandlers.get('org:identity:set')(MOCK_EVENT, { name: 'Renamed Only' });
  assert.equal(r2.org.name, 'Renamed Only');
  assert.equal(r2.org.accent, '#123456', 'accent must survive a name-only patch');
});

// ---------------------------------------------------------------------------
// AVATAR_PICK — admin-only, mirrors DISCOGRAPHY.UPLOAD_ARTWORK precedent
// ---------------------------------------------------------------------------

test('org:avatar:pick is forbidden for a member caller (dialog never opens)', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-avatar-member', 'Avatar Gate Org');
  seedSelfIdentity(db, 'peer-avatar-member', 'org-avatar-member');
  seedRole(db, 'org-avatar-member', 'peer-avatar-member', 'member');
  seedRole(db, 'org-avatar-member', 'peer-other-admin2', 'admin');

  // A dialog result that would only be consumed if the handler proceeded past
  // the role gate; asserting it's still sitting here unconsumed alongside the
  // { error: 'forbidden' } DTO is a weak signal on its own, so the real proof
  // is the organizations row (avatar_path) staying untouched below.
  _nextOpenDialog = { canceled: false, filePaths: [path.join(TEST_BASE, 'unused.png')] };
  const r = await registeredHandlers.get('org:avatar:pick')(MOCK_EVENT);
  assert.deepEqual(r, { error: 'forbidden' });

  const row = db.prepare('SELECT avatar_path FROM organizations WHERE id = ?').get('org-avatar-member');
  assert.equal(row.avatar_path, null, 'a forbidden caller must never reach the file dialog or the write');
});

test('org:avatar:pick returns { ok:false, canceled:true } when the dialog is dismissed by an admin', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-avatar-cancel', 'Cancel Test Org');
  seedSelfIdentity(db, 'peer-avatar-cancel', 'org-avatar-cancel');
  seedRole(db, 'org-avatar-cancel', 'peer-avatar-cancel', 'admin');

  _nextOpenDialog = { canceled: true };
  const r = await registeredHandlers.get('org:avatar:pick')(MOCK_EVENT);
  assert.deepEqual(r, { ok: false, canceled: true });
});

test('org:avatar:pick stores a small image as a data: URL and identity:get reflects it', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-avatar-ok', 'Avatar Success Org');
  seedSelfIdentity(db, 'peer-avatar-ok', 'org-avatar-ok');
  seedRole(db, 'org-avatar-ok', 'peer-avatar-ok', 'admin');

  const imgPath = path.join(TEST_BASE, 'avatar.png');
  // Minimal valid PNG header bytes are not required — the handler only reads
  // bytes + base64-encodes them; it never decodes/validates image content.
  fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  _nextOpenDialog = { canceled: false, filePaths: [imgPath] };

  const r = await registeredHandlers.get('org:avatar:pick')(MOCK_EVENT);
  assert.equal(r.ok, true);
  assert.match(r.avatarPath, /^data:image\/png;base64,/);

  const fetched = registeredHandlers.get('org:identity:get')(MOCK_EVENT);
  assert.equal(fetched.org.avatarPath, r.avatarPath);
});

test('org:avatar:pick rejects a file over the 3MB cap with { error }', async () => {
  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-avatar-toobig', 'Too Big Org');
  seedSelfIdentity(db, 'peer-avatar-toobig', 'org-avatar-toobig');
  seedRole(db, 'org-avatar-toobig', 'peer-avatar-toobig', 'admin');

  const bigPath = path.join(TEST_BASE, 'big.png');
  fs.writeFileSync(bigPath, Buffer.alloc(3 * 1024 * 1024 + 1, 1));
  _nextOpenDialog = { canceled: false, filePaths: [bigPath] };

  const r = await registeredHandlers.get('org:avatar:pick')(MOCK_EVENT);
  assert.ok(r.error);
  assert.match(r.error, /too large/i);
});

test('org:avatar:pick returns an honest error when no organization exists yet (dialog never opens)', async () => {
  const db = getDb();
  clearMeshTables(db);
  // No org, no identity — the handler must bail before opening the dialog.
  const r = await registeredHandlers.get('org:avatar:pick')(MOCK_EVENT);
  assert.ok(r.error);
});

// ---------------------------------------------------------------------------
// Sender validation happens before any DB/role work (matches TEAM's pattern)
// ---------------------------------------------------------------------------

test('org:identity:set validates sender before the role gate', async () => {
  const badEvent = { senderFrame: { url: 'https://evil.example.com/', isMainFrame: true } };
  await assert.rejects(() => Promise.resolve(registeredHandlers.get('org:identity:set')(badEvent, { name: 'X' })));
});

test('org:avatar:pick validates sender before the role gate', async () => {
  const badEvent = { senderFrame: { url: 'https://evil.example.com/', isMainFrame: true } };
  await assert.rejects(() => Promise.resolve(registeredHandlers.get('org:avatar:pick')(badEvent)));
});

// ---------------------------------------------------------------------------
// Verification item 1 (S8-ADMIN-DECISIONS.md wave verification list) — ORG
// half. Enumerates the gated channels DIRECTLY from CHANNELS.ORG (minus the
// one deliberately-open read, IDENTITY_GET) rather than a hand-copied list,
// so a future ORG channel added without wiring the admin gate fails this
// test by construction instead of silently escaping coverage.
// ---------------------------------------------------------------------------

const ORG_ADMIN_GATED_CHANNELS = Object.values(CHANNELS.ORG).filter((ch) => ch !== CHANNELS.ORG.IDENTITY_GET);

test('S8 verification item 1 (ORG half): every ORG admin-gated channel returns forbidden for a member caller', async () => {
  assert.deepEqual(ORG_ADMIN_GATED_CHANNELS, ['org:identity:set', 'org:avatar:pick'], 'pin the gated set so a silent contract addition is caught here too');

  const db = getDb();
  clearMeshTables(db);
  seedOrg(db, 'org-enum-member', 'Enumeration Gate Org');
  seedSelfIdentity(db, 'peer-enum-member', 'org-enum-member');
  seedRole(db, 'org-enum-member', 'peer-enum-member', 'member');
  seedRole(db, 'org-enum-member', 'peer-enum-admin', 'admin');

  for (const channel of ORG_ADMIN_GATED_CHANNELS) {
    const handler = registeredHandlers.get(channel);
    assert.ok(handler, `${channel} must be registered`);
    const result = await handler(MOCK_EVENT, { name: 'Should Not Land' });
    assert.deepEqual(result, { error: 'forbidden' }, `${channel} did not forbid a member caller`);
  }
});
