'use strict';

// 1.6 B5 Tools (2) merge duplicate artists and (3) move one platform account.
// Runs on TEMP COPIES of the frozen clone fixture (VACUUM INTO; the fixture is
// opened read-only). Covers: preview counts == executed moves, merge/move undo
// restores identical per-table counts and accounts.json, the collision
// refusal, the merge tombstone mapping, the edition round-trip on a reader
// copy, and the pre-fix backup before each tool.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b5-merge-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const tools = require('../electron/v2/write-models/artist-merge');
const store = require('../electron/store/accounts-store');
const reg = require('../electron/v2/sync/edition-tables');
const build = require('../electron/v2/sync/edition-build');
const { applyEdition } = require('../electron/v2/sync/edition-apply');
const V = require('../electron/shared/validate');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DUP = '99999999-9999-4999-8999-999999999999';

let _n = 0;
let _dir = null;
function freshClone() {
  closeDatabase();
  // Keep at most one clone (plus backups/, reader.sqlite, editions) on disk at a time.
  if (_dir) { try { fs.rmSync(_dir, { recursive: true, force: true }); } catch (_) {} }
  _n++;
  _dir = path.join(TEST_BASE, `clone-${_n}`);
  const dest = path.join(_dir, 'fanmetrics.sqlite');
  fs.mkdirSync(_dir, { recursive: true });
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  const db = bootstrap(dest);
  // accounts.json = the live roster the clone's SQLite mirrors.
  const accounts = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY id').all().map((a) => {
    const platforms = {};
    for (const p of db.prepare('SELECT platform_key, config_json FROM account_platforms WHERE account_id = ? ORDER BY platform_key').all(a.id)) {
      let cfg = {};
      try { cfg = JSON.parse(p.config_json || '{}') || {}; } catch (_) { cfg = {}; }
      platforms[p.platform_key] = cfg;
    }
    return { id: a.id, name: a.name, platforms };
  });
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({ accounts, revision: 1 }, null, 2));
  fs.rmSync(path.join(TEST_BASE, 'tombstones.json'), { force: true });
  return { db, dest };
}

function backups() {
  const dir = path.join(_dir, 'backups');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.includes('-pre-fix')).length : 0;
}

function accountTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    .map((r) => r.name)
    .filter((t) => db.prepare(`PRAGMA table_info("${t}")`).all().some((c) => c.name === 'account_id'));
}

// Every table's total, plus per-(account, platform_key) counts of every
// account-scoped table — the "identical counts" fingerprint for undo.
function fingerprint(db) {
  const out = {};
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name)) {
    if (t === 'data_change_log') continue;
    out[t] = db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
  }
  for (const t of accountTables(db)) {
    const hasPk = db.prepare(`PRAGMA table_info("${t}")`).all().some((c) => c.name === 'platform_key');
    out[`${t}@by`] = db.prepare(`SELECT account_id${hasPk ? ', platform_key' : ''}, COUNT(*) AS n FROM "${t}" GROUP BY 1${hasPk ? ', 2' : ''} ORDER BY 1${hasPk ? ', 2' : ''}`).all()
      .map((r) => JSON.stringify(r)).join('|');
  }
  out.canonicalKeys = db.prepare("SELECT COUNT(*) AS n, SUM(LENGTH(canonical_key)) AS l, GROUP_CONCAT(SUBSTR(canonical_key, 1, 12), ',') AS s FROM (SELECT canonical_key FROM posts ORDER BY id)").get();
  out.personas = JSON.stringify(db.prepare('SELECT id, account_id, is_primary FROM personas ORDER BY id').all());
  out.personaRefs = JSON.stringify(db.prepare('SELECT id, persona_id FROM account_platforms ORDER BY id').all());
  return JSON.parse(JSON.stringify(out));
}
const rosterNow = () => JSON.parse(fs.readFileSync(path.join(TEST_BASE, 'accounts.json'), 'utf8')).accounts;

const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;

test('merge: refusal, preview == moves, tombstone mapping, edition round-trip, undo restores exactly', { skip }, async () => {
  const { db } = freshClone();
  // A duplicate of Delia with the SAME Instagram account (handle) and no data.
  const delia = rosterNow().find((a) => a.id === DELIA);
  await store.addAccount({ id: DUP, name: 'Delia Marsh (2)', platforms: { instagram: { ...delia.platforms.instagram } } });
  assert.ok(db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(DUP), 'mirrored');

  // Reader copy = the published state before the merge.
  const READER = path.join(_dir, 'reader.sqlite');
  db.exec(`VACUUM INTO '${READER.replace(/'/g, "''")}'`);
  const reader = new DatabaseSync(READER);
  const OUT1 = path.join(_dir, 'ed1');
  const first = build.buildAllEditions({ sourceDbPath: path.join(_dir, 'fanmetrics.sqlite'), outDir: OUT1, accounts: { accounts: rosterNow() }, settings: {} });
  for (const e of [...first.built].sort((a, b) => (a.partition === 'org' ? -1 : b.partition === 'org' ? 1 : 0))) {
    const r = await applyEdition(reader, e.filePath, { applyRoster: false, applySettings: false, force: true });
    assert.equal(r.ok, true, JSON.stringify(r));
  }

  // (1) Collision refusal: Delia and Elias both have Facebook/Instagram/… with
  // different handles. Nothing changes, no backup is taken.
  const fp0 = fingerprint(db);
  const b0 = backups();
  const refused = tools.previewMergeArtists({ fromId: DELIA, toId: MAX });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'collision');
  assert.match(refused.error, /different handles/);
  const refusedRun = await tools.mergeArtists({ fromId: DELIA, toId: MAX });
  assert.equal(refusedRun.code, 'collision');
  assert.equal(backups(), b0);
  assert.deepEqual(fingerprint(db), fp0);

  // (2) Preview Delia → DUP; the counts are exactly what moves.
  const rosterBefore = rosterNow();
  const before = {};
  for (const t of accountTables(db)) before[t] = db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE account_id = ?`).get(DUP).n;
  const pv = tools.previewMergeArtists({ fromId: DELIA, toId: DUP });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.ok(pv.summary.posts > 0 && pv.summary.dailyReadings > 0, 'Delia has posts and readings');
  assert.equal(pv.dropped.account_platforms, 1, 'the shared Instagram slot folds into the target');

  const res = await tools.mergeArtists({ fromId: DELIA, toId: DUP, planKey: pv.planKey });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(backups(), b0 + 1, 'pre-fix backup taken first');
  assert.deepEqual(res.tables, pv.tables, 'executed counts == preview counts');
  for (const [t, n] of Object.entries(pv.tables)) {
    const now = db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE account_id = ?`).get(DUP).n;
    assert.equal(now, before[t] + n, `${t}: moved rows land on the target`);
  }
  for (const t of Object.keys(pv.tables)) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE account_id = ?`).get(DELIA).n, 0, `${t}: nothing left under A`);
  }
  const roster = rosterNow();
  assert.equal(roster.some((a) => a.id === DELIA), false, 'A left accounts.json');
  const dup = roster.find((a) => a.id === DUP);
  assert.deepEqual(Object.keys(dup.platforms).sort(), Object.keys(delia.platforms).sort());
  assert.ok(db.prepare('SELECT archived_at FROM accounts WHERE id = ?').get(DELIA).archived_at, 'A archived in SQLite');

  // (3) Tombstone mapping: anything still naming A lands on B; a capture of
  // A's handle finds B in the roster; scrapes/ingest under A are blocked.
  assert.equal(store.isTombstoned(DELIA), true);
  assert.equal(store.resolveMergedAccountId(DELIA), DUP);
  assert.equal(store.resolveMergedAccountId(MAX), MAX);
  const fbHandle = JSON.stringify(delia.platforms.facebook);
  const owner = roster.find((a) => Object.values(a.platforms || {}).some((p) => JSON.stringify(p) === fbHandle));
  assert.equal(owner.id, DUP, 'a re-capture of A\'s Facebook handle runs for B');

  // (4) Edition round-trip: org first (drops A's partition), then B.
  const OUT2 = path.join(_dir, 'ed2');
  const second = build.buildAllEditions({ sourceDbPath: path.join(_dir, 'fanmetrics.sqlite'), outDir: OUT2, accounts: { accounts: roster }, settings: {}, minSeq: 2, force: true });
  const parts = second.built.map((e) => e.partition);
  assert.ok(!parts.includes(build.artistPartition(DELIA)), 'A is no longer published');
  const org = second.built.find((e) => e.partition === 'org');
  assert.deepEqual(org.manifest.sidecars.roster.accounts.map((a) => a.id).sort(), [DUP, MAX].sort());
  const orgApplied = await applyEdition(reader, org.filePath, { applyRoster: false, applySettings: false });
  assert.equal(orgApplied.ok, true, JSON.stringify(orgApplied));
  assert.deepEqual(orgApplied.dropped, [build.artistPartition(DELIA)]);
  const dupEd = second.built.find((e) => e.partition === build.artistPartition(DUP));
  const dupApplied = await applyEdition(reader, dupEd.filePath, { applyRoster: false, applySettings: false });
  assert.equal(dupApplied.ok, true, JSON.stringify(dupApplied));
  for (const t of reg.TRAVEL_ARTIST) {
    if (!reader.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)) continue;
    const rule = reg.partitionRule(t).sql;
    const cnt = (d, id) => d.prepare(`SELECT COUNT(*) AS n FROM (${rule}) WHERE account_id = ?`).get(id).n;
    assert.equal(cnt(reader, DELIA), 0, `reader ${t}: no rows left under A`);
    assert.equal(cnt(reader, DUP), cnt(db, DUP), `reader ${t}: B carries the merged rows`);
  }
  assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(DELIA).n, 0);
  assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM posts WHERE account_id = ?').get(DUP).n, pv.tables.posts);
  reader.close();

  // (5) History lists it; Undo restores identical counts and accounts.json.
  const hist = tools.listArtistToolHistory({ accountId: DUP });
  assert.equal(hist.rows.length, 1);
  assert.equal(hist.rows[0].undone, false);
  const undo = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal(backups(), b0 + 2, 'undo takes its own backup');
  assert.deepEqual(fingerprint(db), fp0, 'every table and every per-artist count is back');
  assert.equal(JSON.stringify(rosterNow()), JSON.stringify(rosterBefore), 'accounts.json identical');
  assert.equal(store.isTombstoned(DELIA), false);
  assert.equal(store.resolveMergedAccountId(DELIA), DELIA);
  assert.equal(db.prepare('SELECT archived_at FROM accounts WHERE id = ?').get(DELIA).archived_at, null);
  assert.equal(tools.listArtistToolHistory({ accountId: DELIA }).rows[0].undone, true);
  const again = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(again.alreadyUndone, true);
});

test('move account: into an occupied slot (renamed), preview == moves, undo exact; refusal when B has it', { skip }, async () => {
  const { db } = freshClone();
  const fp0 = fingerprint(db);
  const roster0 = rosterNow();
  const b0 = backups();
  const pv = tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'instagram' });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.newPlatformKey, 'instagram_2', 'Delia already has an Instagram → next free slot');
  assert.ok(pv.summary.posts > 0);
  assert.equal(pv.tables.releases, undefined, 'releases stay with the artist');
  const before = db.prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND platform_key = 'instagram'").get(MAX).n;
  assert.equal(pv.tables.posts, before);
  // canonical_key embeds a NUL ("<slot>\0<id>"), so count in JS, not SQL.
  const keysOf = (acct, slot) => db.prepare('SELECT canonical_key AS k FROM posts WHERE account_id = ? AND platform_key = ?').all(acct, slot).map((r) => r.k);
  const prefixed = keysOf(MAX, 'instagram').filter((k) => k.startsWith('instagram\u0000')).length;
  assert.ok(prefixed > 0);

  const res = await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'instagram', planKey: pv.planKey });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(backups(), b0 + 1);
  assert.deepEqual(res.tables, pv.tables);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND platform_key = 'instagram_2'").get(DELIA).n, before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts WHERE account_id = ? AND platform_key = 'instagram'").get(MAX).n, 0);
  assert.equal(keysOf(DELIA, 'instagram_2').filter((k) => k.startsWith('instagram_2\u0000')).length,
    prefixed, 'moved posts carry the new slot in canonical_key');
  for (const t of Object.keys(pv.tables)) {
    const hasPk = db.prepare(`PRAGMA table_info("${t}")`).all().some((c) => c.name === 'platform_key');
    if (hasPk) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE account_id = ? AND platform_key = 'instagram'`).get(MAX).n, 0, t);
  }
  const roster = rosterNow();
  assert.equal(Object.hasOwn(roster.find((a) => a.id === MAX).platforms, 'instagram'), false);
  assert.deepEqual(roster.find((a) => a.id === DELIA).platforms.instagram_2, roster0.find((a) => a.id === MAX).platforms.instagram);
  assert.equal(store.isTombstoned(MAX), false, 'a move never tombstones');

  const hist = tools.listArtistToolHistory({ accountId: MAX });
  assert.equal(hist.rows[0].kind, 'move');
  const undo = await tools.undoArtistTool({ undoToken: res.undoToken });
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.deepEqual(fingerprint(db), fp0);
  assert.equal(JSON.stringify(rosterNow()), JSON.stringify(roster0), 'accounts.json identical');

  // Refusal: B already has this exact account (same handle).
  const maxIg = db.prepare("SELECT username, profile_url FROM account_platforms WHERE account_id = ? AND platform_key = 'instagram'").get(MAX);
  db.prepare("UPDATE account_platforms SET username = ?, profile_url = ? WHERE account_id = ? AND platform_key = 'instagram'").run(maxIg.username, maxIg.profile_url, DELIA);
  const dup = tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'instagram' });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'already-has');
  const b1 = backups();
  assert.equal((await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'instagram' })).code, 'already-has');
  assert.equal(backups(), b1, 'a refusal takes no backup and changes nothing');
  // A stale preview is refused.
  assert.equal((await tools.moveAccount({ fromId: MAX, toId: DELIA, platformKey: 'tiktok', planKey: 'deadbeefdeadbeef' })).code, 'stale-preview');
  assert.equal(tools.previewMoveAccount({ fromId: MAX, toId: DELIA, platformKey: 'nope' }).code, 'not-found');
});

test('IPC validators: merge / move / undo / history payloads', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  assert.deepEqual(V.validateMergeArtistsPayload({ fromId: A, toId: B }), { fromId: A, toId: B, planKey: null });
  assert.equal(V.validateMergeArtistsPayload({ fromId: A, toId: B, planKey: 'abcdef0123456789' }).planKey, 'abcdef0123456789');
  assert.throws(() => V.validateMergeArtistsPayload({ fromId: A, toId: A }));
  assert.throws(() => V.validateMergeArtistsPayload({ fromId: 'x', toId: B }));
  assert.throws(() => V.validateMergeArtistsPayload({ fromId: A, toId: B, planKey: 'NOT HEX' }));
  assert.throws(() => V.validateMergeArtistsPayload(null));
  assert.deepEqual(V.validateMoveAccountPayload({ fromId: A, toId: B, platformKey: 'instagram_2' }), { fromId: A, toId: B, platformKey: 'instagram_2', planKey: null });
  assert.throws(() => V.validateMoveAccountPayload({ fromId: A, toId: B, platformKey: 'Insta gram' }));
  assert.throws(() => V.validateMoveAccountPayload({ fromId: A, toId: B }));
  assert.deepEqual(V.validateArtistToolUndoPayload({ undoToken: 'abcdef012345' }), { undoToken: 'abcdef012345' });
  assert.throws(() => V.validateArtistToolUndoPayload({ undoToken: '../x' }));
  assert.deepEqual(V.validateArtistToolHistoryPayload({ accountId: A }), { accountId: A });
  assert.throws(() => V.validateArtistToolHistoryPayload({ accountId: 5 }));
});

test('IPC trio: contract, preload and handlers carry the four channels', () => {
  const root = path.join(__dirname, '..');
  const contract = fs.readFileSync(path.join(root, 'electron/ipc-contract.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'electron/preload.js'), 'utf8');
  const handlers = fs.readFileSync(path.join(root, 'electron/ipc-handlers.js'), 'utf8');
  for (const [k, ch] of [['TOOLS_PREVIEW_MERGE', 'v2:tools:previewMerge'], ['TOOLS_MERGE_ARTISTS', 'v2:tools:mergeArtists'],
    ['TOOLS_PREVIEW_MOVE', 'v2:tools:previewMoveAccount'], ['TOOLS_MOVE_ACCOUNT', 'v2:tools:moveAccount'],
    ['TOOLS_UNDO_ARTIST_TOOL', 'v2:tools:undoArtistTool'], ['TOOLS_ARTIST_TOOL_HISTORY', 'v2:tools:artistToolHistory']]) {
    assert.ok(contract.includes(`${k}:`) && contract.includes(`'${ch}'`), `contract ${k}`);
    assert.ok(preload.includes(`'${ch}'`) && preload.includes(`C.V2.${k}`), `preload ${k}`);
    assert.ok(handlers.includes(`CHANNELS.V2.${k}`), `handler ${k}`);
  }
});

test('renderer: tools strip + move items are writer-only, escaped, and the preview names the counts', async () => {
  const T = await import('../renderer/social/overlays/artist-tools.js');
  const C = await import('../renderer/social/state/collect-role.js');
  const evil = '<img src=x onerror=1>';
  const drawer = {
    mode: 'edit', canWriteOwner: true,
    toolArtists: [{ id: DUP, name: evil }],
    toolHistory: [{ undoToken: 'abcdef012345', kind: 'merge', fromName: evil, toName: 'B', summary: { posts: 3 }, at: '2026-09-30T10:00:00Z', undone: false }],
  };
  const strip = T.renderToolsStrip(drawer, evil);
  assert.match(strip, /data-action="ah-merge-artist"/);
  assert.match(strip, /data-action="ah-tool-undo" data-token="abcdef012345"/);
  assert.equal(strip.includes('<img'), false, 'names are escaped');
  assert.match(T.moveMenuItems(drawer, 'instagram_2'), /data-action="ah-move-artist"\s+data-platform="instagram_2" data-to-id="/);
  const reader = { ...drawer, canWriteOwner: false };
  assert.equal(T.renderToolsStrip(reader, 'A'), '');
  assert.equal(T.moveMenuItems(reader, 'instagram'), '');
  for (const a of ['ah-move-artist', 'ah-merge-artist', 'ah-tool-undo']) {
    assert.ok(C.OWNER_DATA_WRITE_ACTIONS.includes(a), a);
    assert.equal(C.isRefusedForReader('reader', { dataset: { action: a } }), true, a);
  }
  const msg = T.mergePreviewMessage({ from: { name: 'A' }, to: { name: 'B' },
    summary: { posts: 1189, dailyReadings: 2308, releases: 14, pitches: 37, platforms: 2, totalRows: 3548, duplicatesDropped: 0 } });
  assert.match(msg, /^Moves 1,189 posts, 2,308 daily readings, 14 releases, 37 pitches from A into B\./);
});
