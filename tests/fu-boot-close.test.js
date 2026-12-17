'use strict';

// FU-BOOT close-out (fix16 w-ipc / w-ui leftovers), kept as permanent tests:
//   · the owner-data gate reads main's remembered reader role (edition-confirmed-role.js)
//   · E_EDITION_NOT_WRITER says "Not the writer"; publishing again is not offered
//   · previousOrg / localOnlyArtists / retired partitions are drawn (info notices, editions panel)
//   · a hand-off whose publish failed or timed out says the newest captures are held here
//   · roles-welcome-r1-5: no org and no account fail safe
//   · edition-write-r2-6: only https profile URLs, credential-like params stripped
//   · xss-a-r1-4: captured names render inside <bdi>
// No network, no Electron, no live profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');

const BASE = makeTempBase('fu-boot-close');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const ROOT = path.resolve(__dirname, '..');
const R = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const NOW = Date.parse('2026-10-01T12:00:00Z');

function readerRaw(extra = {}) {
  return {
    role: 'reader',
    publisher: { state: 'idle', partitions: {}, pending: [] },
    receiver: { cursor: null, lastCheckAt: '2026-10-01T11:00:00Z', lastError: null, partitions: {}, ...(extra.receiver || {}) },
    heartbeat: { state: 'ok', beats: 3 },
    writerLabel: 'Alec',
    ...(extra.top || {}),
  };
}

let A; let SA; let V; let C; let L; let ID; let SY;
test.before(async () => {
  A = await import(R('adapters/edition-sync-adapter.js'));
  SA = await import(R('adapters/status-adapter.js'));
  V = await import(R('screens/status/view.js'));
  C = await import(R('state/collect-role.js'));
  L = await import(R('lib.js'));
  ID = await import(R('adapters/identity-adapter.js'));
  SY = await import(R('screens/settings/sections/sync.js'));
});

// ── confirmed role ───────────────────────────────────────────────────────────

test('the gate role: live role first, else a remembered reader; a remembered writer never opens the gate by itself', () => {
  const off = (confirmedRole) => A.normalizeEditionStatus({ role: 'off', confirmedRole });
  assert.equal(A.editionGateRoleOf(off('reader')), 'reader');
  assert.equal(A.editionGateRoleOf(off('writer')), 'off');
  assert.equal(A.editionGateRoleOf(off('garbage')), 'off');
  assert.equal(off('garbage').confirmedRole, null);
  assert.equal(A.editionGateRoleOf(A.normalizeEditionStatus({ role: 'writer', confirmedRole: 'reader' })), 'writer', 'the live role wins');
  assert.equal(A.editionGateRoleOf(null), 'off');
  // The status row still reads the live role only.
  assert.equal(A.editionRoleOf(off('reader')), 'off');
  // app.js gates owner data on it.
  const app = read('renderer/social/app.js');
  assert.match(app, /state\.editionRole = editionGateRoleOf\(status\);/);
});

test('main adds the strict remembered role to the edition status', async () => {
  const H = require('../electron/ipc-handlers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-boot-role-'));
  try {
    assert.equal(H._withConfirmedRole({ role: 'off' }, dir).confirmedRole, null, 'no file');
    fs.writeFileSync(path.join(dir, 'edition-last-role.json'), JSON.stringify({ role: 'reader' }));
    assert.equal(H._withConfirmedRole({ role: 'off' }, dir).confirmedRole, 'reader');
    assert.equal((await H._withConfirmedRole(Promise.resolve({ role: 'off' }), dir)).confirmedRole, 'reader');
    fs.writeFileSync(path.join(dir, 'edition-last-role.json'), '{half');
    assert.equal(H._withConfirmedRole({ role: 'off' }, dir).confirmedRole, null, 'a damaged file is not a confirmed role');
    assert.equal(H._withConfirmedRole(null, dir), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.match(read('electron/ipc-handlers.js'), /return _withConfirmedRole\(_getEditionSyncHost\(\)\.status\(\)\);/);
});

// ── Not the writer ───────────────────────────────────────────────────────────

test('E_EDITION_NOT_WRITER reads "Not the writer" and offers no Publish now', async () => {
  const status = A.normalizeEditionStatus({
    role: 'writer',
    publisher: { state: 'error', lastPublishAt: '2026-10-01T10:00:00Z', lastError: { code: 'E_EDITION_NOT_WRITER' }, partitions: {}, pending: [] },
    receiver: {}, heartbeat: { state: 'ok' },
  });
  const sync = A.statusSyncFrom(status, { now: NOW });
  assert.equal(sync.reason, 'E_EDITION_NOT_WRITER');
  assert.equal(sync.fixAction, null);
  const vm = SA.buildStatusVM({ raw: { rows: [{ key: 'app', state: 'ok' }] }, role: 'writer', nowMs: NOW, sync });
  const row = vm.rows.find((r) => r.key === 'sync');
  assert.match(row.note, /^Not the writer\./);
  assert.notEqual(row.fix.run, 'edition-publish');
  // The editions panel names it too.
  const html = SY.editionsPanel({ editions: { role: 'writer', rows: [{ partition: 'org', label: 'Team', seq: 3, error: 'E_EDITION_NOT_WRITER' }] } });
  assert.match(html, />not the writer</);
});

// ── previousOrg / localOnlyArtists / retired ────────────────────────────────

test('a switched team, artists on this Mac only and retired artists are drawn as info notices', () => {
  const status = A.normalizeEditionStatus(readerRaw({
    receiver: {
      partitions: {
        org: { localPartition: 'org', appliedSeq: 4, localOnlyArtists: 2 },
        'artist:x': { localPartition: 'artist:a9', retired: true, retiredAt: '2026-09-30T08:00:00Z', lastError: { code: 'E_EDITION_APPLY' } },
      },
      retired: ['artist:a9'],
      previousOrg: { orgId: 'old', dropped: ['artist:p1', 'artist:p2', 'artist:p3'], keptLocalRows: { notes: 4, goals: 1 }, at: '2026-09-29T09:00:00Z' },
    },
  }));
  const att = A.editionAttentionFrom(status, { now: NOW });
  assert.deepEqual(att.previousOrg, { artists: 3, keptRows: 5, at: '2026-09-29T09:00:00Z' });
  assert.equal(att.localOnly, 2);
  assert.deepEqual(att.retired, ['artist:a9']);
  assert.equal(att.problems.length, 0, 'a retired partition is never a problem');
  const list = SA.syncNoticesFrom({ edition: status, artists: [{ id: 'a9', name: 'Old Artist' }], now: NOW });
  const byKey = Object.fromEntries(list.map((n) => [n.key, n]));
  assert.equal(byKey.retired.tone, 'info');
  assert.match(byKey.retired.tip, /Old Artist/);
  assert.equal(byKey['local-only'].figure, '2 artists on this Mac only');
  assert.equal(byKey['previous-org'].figure, 'Switched team');
  assert.match(byKey['previous-org'].line, /^3 artists from the previous team left this Mac\.$/);
  assert.match(byKey['previous-org'].tip, /5 rows made on this Mac/);
  for (const n of list) {
    assert.equal(n.action, null, n.key);
    assert.equal(n.line.split(/(?<=[.?!])\s+/).filter(Boolean).length, 1, n.line);
  }
  // Info never turns the sync row amber.
  const vm = SA.buildStatusVM({ raw: { rows: [{ key: 'app', state: 'ok' }] }, role: 'reader', nowMs: NOW, edition: status,
    sync: { state: 'ok', direction: 'receive', lastReceivedAt: '2026-10-01T11:00:00Z' } });
  assert.equal(vm.rows.find((r) => r.key === 'sync').state, 'ok');
  // Rendered with a neutral dot and the info class, everything escaped.
  const hostile = A.normalizeEditionStatus(readerRaw({ receiver: { partitions: { 'artist:hh': { localPartition: 'artist:h', retired: true, retiredAt: '2026-10-01T10:00:00Z' } }, retired: ['artist:h'] } }));
  const html = V.renderStatus(SA.buildStatusVM({ raw: { rows: [{ key: 'app', state: 'ok' }] }, role: 'reader', nowMs: NOW, edition: hostile,
    artists: [{ id: 'h', name: '<img src=x onerror=alert(1)>' }] }), {});
  assert.match(html, /sta-notice--info/);
  assert.match(html, /sta-dot--off" role="img" aria-label="Good to know"/);
  assert.doesNotMatch(html, /<img src=x/);
  // A week later the team switch is no longer said.
  assert.equal(A.editionAttentionFrom(status, { now: Date.parse('2026-10-10T12:00:00Z') }).previousOrg, null);
});

test('the status view draws an info notice with the neutral dot', () => {
  const src = read('renderer/social/screens/status/view.js');
  assert.match(src, /n\.tone === 'info' \? 'info' : 'warn'/);
  assert.match(read('renderer/social/styles/20-status.css'), /\.sta-notice--info \.sta-nline/);
});

test('retired partitions are drawn in the editions panel as removed by the team, after the live ones', () => {
  const status = A.normalizeEditionStatus(readerRaw({
    receiver: {
      partitions: {
        org: { localPartition: 'org', appliedSeq: 4 },
        'artist:x': { localPartition: 'artist:a9', retired: true, appliedSeq: null, lastError: { code: 'E_EDITION_APPLY' } },
        'artist:y': { localPartition: 'artist:b1', appliedSeq: 2 },
      },
    },
  }));
  const panel = A.editionsPanelFrom(status, { artists: [{ id: 'a9', name: 'Aaron' }, { id: 'b1', name: 'Zed' }] });
  assert.deepEqual(panel.rows.map((r) => [r.label, r.retired, r.error]), [['Team', false, null], ['Zed', false, null], ['Aaron', true, null]]);
  const html = SY.editionsPanel({ editions: panel });
  assert.match(html, /removed by the team/);
  assert.doesNotMatch(html, /not applied/);
});

// ── hand-off publish ────────────────────────────────────────────────────────

test('a hand-off whose publish failed or timed out says the newest captures are held here', () => {
  assert.equal(ID.handoffPublishFailed({ status: 'error', code: 'E_X' }), true);
  assert.equal(ID.handoffPublishFailed({ status: 'timeout' }), true);
  assert.equal(ID.handoffPublishFailed({ status: 'ok' }), false);
  assert.equal(ID.handoffPublishFailed({ status: 'skipped', reason: 'edition_sync_off' }), false);
  assert.equal(ID.handoffPublishFailed(null), false);
  assert.equal(ID.handoffPublishOf({ status: 'weird' }), null);
  assert.equal(ID.HANDOFF_HELD_TEXT, 'This Mac’s newest captures didn’t reach the team and are held here.');
  const acc = read('renderer/social/screens/settings/account.js');
  assert.match(acc, /if \(handoffPublishFailed\(res\.handoffPublish\)\) \{/);
  assert.match(read('renderer/social/adapters/identity-adapter.js'), /handoffPublish: handoffPublishOf\(res\.handoffPublish\)/);
  assert.match(read('renderer/social/screens/data/team/cloud-adapter.js'), /handoffPublish: h && typeof h\.status === 'string'/);
});

// ── roles-welcome-r1-5 ──────────────────────────────────────────────────────

test('roles-welcome-r1-5: without the org or the account the derivation fails safe', () => {
  // No org: a mixed answer is a reader; all-writer memberships are a writer.
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: [{ role: 'viewer' }, { role: 'owner' }] }).role, 'reader');
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: [{ orgId: 'A', role: 'viewer' }, { orgId: 'B', role: 'owner' }] }).role, 'reader');
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: [{ orgId: 'A', role: 'owner' }] }).role, 'writer');
  // No account: a writer answer saved for a named account is not trusted; a reader one is.
  const boundWriter = { role: 'writer', account: 'alec', orgId: 'A' };
  const r = C.deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: boundWriter });
  assert.equal(r.role, 'reader');
  assert.equal(r.confirmed, false);
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: { role: 'reader', account: 'alec', orgId: null } }).role, 'reader');
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: boundWriter, account: 'alec', orgId: 'A' }).role, 'writer', 'the same account still keeps its writer answer offline');
  // FU-BOOT rev2 (N2): without the org this Mac is in, even the same account's writer answer can't be checked.
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: boundWriter, account: 'alec' }).role, 'reader');
  // The break-it variant: another account, failed read.
  assert.equal(C.deriveCollectRole({ signedIn: true, memberships: null, lastConfirmed: boundWriter, account: 'boss' }).role, 'reader');
  // app.js: a describe that failed is not "signed out", and nothing is saved then.
  const app = read('renderer/social/app.js');
  assert.match(app, /if \(vm && vm\.available && vm\.loadError\) identityUnknown = true;/);
  assert.match(app, /signedIn: identityUnknown \|\| !!\(identity && identity\.signedIn\),/);
  assert.match(app, /if \(!identityUnknown\) saveConfirmedRole\(result, \{ orgId, account \}\);/);
});

// ── edition-write-r2-6 ──────────────────────────────────────────────────────

test('edition-write-r2-6: only https profile URLs travel, credential-like params are stripped', () => {
  const sp = require('../electron/setup-profile');
  assert.equal(sp._safeProfileUrl('http://instagram.com/a'), 'https://instagram.com/a');
  assert.equal(sp._safeProfileUrl('javascript:alert(1)'), null);
  assert.equal(sp._safeProfileUrl('data:text/html,x'), null);
  assert.equal(sp._safeProfileUrl('ftp://x.com/a'), null);
  assert.equal(sp._safeProfileUrl('https://u:p@x.com/a#f'), 'https://x.com/a');
  assert.equal(sp._safeProfileUrl('https://facebook.com/profile.php?id=123&access_token=t&pw=1&passcode=2&jwt=3&state=4'), 'https://facebook.com/profile.php?id=123');
  assert.equal(sp._safeProfileUrl('https://x.com/p?q=eyJhbGciOiJIUzI1NiJ9.e30.x&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://x.com/p?ref=ghp_abcdefghij1234'), 'https://x.com/p');
  const out = sp._sanitizePlatforms({ ig: { enabled: true, url: 'javascript:alert(1)', apiKey: 'k', username: ' a ' }, fb: { url: 'http://x.com/p?token=1&ok=1' } });
  assert.deepEqual(out, { ig: { enabled: true, username: 'a' }, fb: { enabled: false, url: 'https://x.com/p?ok=1' } });
});

// ── xss-a-r1-4 ──────────────────────────────────────────────────────────────

test('xss-a-r1-4: captured names render inside <bdi>, escaped, with override controls dropped', () => {
  assert.equal(L.bidi('a‮b<i>'), '<bdi>ab&lt;i&gt;</bdi>');
  assert.equal(L.bidi(null), '<bdi></bdi>');
  const wraps = [
    ['renderer/social/screens/content/table.js', /<span class="hh">\$\{bidi\(/],
    ['renderer/social/screens/content/table.js', /<q class="ctnt-trow__q">\$\{bidi\(cap\)\}<\/q>/],
    ['renderer/social/screens/music/release/view.js', /<span class="pl-curator">\$\{bidi\(p\.curatorName\)\}/],
    ['renderer/social/screens/music/release/view.js', /\? bidi\(rawName\)/],
    ['renderer/social/screens/music/release/discovery-section.js', /rdx-disc-pl-name">\$\{bidi\(p\.name\)\}/],
    ['renderer/social/screens/today/widgets/latest-posts.js', /' ' \+ bidi\(p\.handle\) \+ ' · '/],
    ['renderer/social/screens/today/widgets/pinned-post.js', /' ' \+ bidi\(p\.handle\)/],
  ];
  for (const [file, re] of wraps) assert.match(read(file), re, file);
});

// ── FU-BOOT rev1: critic C1-C8 repros, kept as permanent tests ─────────────

test('C1: a damaged, unopenable or full-disk read-only state offers no Restore or Back up now anywhere on Status', () => {
  const raw = (kind) => ({ dbReadOnly: { kind, code: 'E_DB_BOOT_FAILED' }, rows: [{ key: 'backups', state: 'ok', newest: { at: '2026-09-30T00:00:00Z', bytes: 1024 } }, { key: 'app', state: 'ok' }] });
  for (const kind of ['damaged', 'open', 'disk']) {
    const vm = SA.buildStatusVM({ raw: raw(kind), nowMs: NOW });
    const row = vm.rows.find((r) => r.key === 'backups');
    assert.equal(row.fix.run, 'show-storage', kind);
    assert.equal(row.fix.label, 'Show data folder', kind);
    assert.equal(row.secondary, null, kind);
    const html = V.renderStatus(vm, {});
    // No such button (the ⓘ words may still explain why they can't run).
    assert.doesNotMatch(html, />Restore…<\/button>/, kind);
    assert.doesNotMatch(html, />Back up now<\/button>/, kind);
    assert.match(row.tip, /can’t be made or brought back here/, kind);
    assert.doesNotMatch(html, /data-run="backup-now"|data-action="status-backups-open"/, kind);
    assert.match(html, /data-run="show-storage"/, kind);
  }
  // A failed migration (and a settings refusal) keep Restore, which can run
  // there, but drop Back up now, which can't (rev2, critic N1).
  for (const kind of ['migration', 'settings']) {
    const vm = SA.buildStatusVM({ raw: raw(kind), nowMs: NOW });
    const row = vm.rows.find((r) => r.key === 'backups');
    assert.equal(row.fix.run, 'show-storage', kind);
    assert.equal(row.secondary.action, 'status-backups-open', kind);
    assert.match(row.tip, /a new copy can’t be made, but Restore can still/, kind);
    const html = V.renderStatus(vm, {});
    assert.doesNotMatch(html, /data-run="backup-now"/, kind);
    assert.match(html, /data-action="status-backups-open"/, kind);
  }
  // No read-only state: unchanged.
  const ok = SA.buildStatusVM({ raw: { rows: [{ key: 'backups', state: 'ok' }] }, nowMs: NOW }).rows.find((r) => r.key === 'backups');
  assert.equal(ok.fix.run, 'backup-now');
  assert.ok(SA.STATUS_RUNS.includes('show-storage'));
});

function _loadMain() {
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function stub(request, ...rest) {
    if (request === 'electron') {
      return {
        app: { getVersion: () => '0.0.0', getPath: () => BASE, getName: () => 'fanmetrics', isPackaged: false, setPath() {}, setName() {}, setAppUserModelId() {},
          whenReady: () => ({ then: () => ({ catch: () => {} }) }), on() {}, quit() {}, requestSingleInstanceLock: () => true },
        BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
        shell: { openExternal() {} }, ipcMain: { handle() {} }, dialog: {},
      };
    }
    if (request === 'electron-log') return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
    if (request === 'electron-updater') return { autoUpdater: { on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {}, quitAndInstall() {}, logger: null } };
    return orig.call(this, request, ...rest);
  };
  try { return require('../electron/main'); } finally { Module._load = orig; }
}

test('C2: the hand steps for a damaged file move the -wal/-shm files too, and following them restores the backup', () => {
  const main = _loadMain();
  const plan = main.decideDbBootFailure(Object.assign(new Error('file is not a database'), { errcode: 26 }), { dbOpen: false, dataFile: '/U/a/fanmetrics.sqlite', backupsDir: '/U/a/backups' });
  assert.match(plan.message, /-wal or -shm/);
  const [n] = SA.syncNoticesFrom({ raw: { dbReadOnly: { kind: 'damaged' } } });
  assert.match(n.tip, /-wal or -shm/, 'the ⓘ tip says the same as the dialog');
  // The repro: a crash leaves a -wal beside the data file. Copying a VACUUM INTO
  // backup in and leaving the -wal replays the newer pages over the backup
  // (the restore silently does nothing); moving the -wal/-shm aside restores it.
  const sqlite = require('node:sqlite');
  const run = (moveSidecars) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-boot-wal-'));
    try {
      const live = path.join(dir, 'live.sqlite');
      const db = new sqlite.DatabaseSync(live);
      db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT);');
      for (let i = 0; i < 50; i++) db.prepare('INSERT INTO t(v) VALUES (?)').run('a'.repeat(200) + i);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const bk = path.join(dir, 'backup.sqlite');
      db.exec(`VACUUM INTO '${bk}'`);
      for (let i = 0; i < 200; i++) db.prepare('INSERT INTO t(v) VALUES (?)').run('b'.repeat(300) + i);
      const data = path.join(dir, 'fanmetrics.sqlite');
      fs.copyFileSync(live, data);
      fs.copyFileSync(`${live}-wal`, `${data}-wal`);
      if (fs.existsSync(`${live}-shm`)) fs.copyFileSync(`${live}-shm`, `${data}-shm`);
      db.close();
      fs.renameSync(data, `${data}.damaged`);
      if (moveSidecars) for (const sfx of ['-wal', '-shm']) if (fs.existsSync(data + sfx)) fs.renameSync(data + sfx, `${data}.damaged${sfx}`);
      fs.copyFileSync(bk, data);
      try {
        const d = new sqlite.DatabaseSync(data);
        const out = { ok: d.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', n: d.prepare('SELECT COUNT(*) AS n FROM t').get().n };
        d.close();
        return out;
      } catch (e) { return { ok: false, n: null }; }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const left = run(false);
  assert.ok(!(left.ok && left.n === 50), 'a -wal left behind does not give back the backup');
  assert.deepEqual(run(true), { ok: true, n: 50 }, 'the steps as written give back exactly the backup');
});

test('C3: signed in with no account, no answer and nothing usable remembered is a reader, not the default writer', () => {
  assert.deepEqual(C.deriveCollectRole({ signedIn: true }), { role: 'reader', source: 'default', confirmed: false });
  assert.deepEqual(C.deriveCollectRole({ signedIn: true, lastConfirmed: 'writer' }), { role: 'reader', source: 'default', confirmed: false });
  assert.equal(C.deriveCollectRole({ signedIn: true, workspaceRole: 'admin' }).role, 'reader', 'the local role names the DB owner, not who is signed in');
  assert.deepEqual(C.deriveCollectRole({ signedIn: true, lastConfirmed: 'reader' }), { role: 'reader', source: 'last-confirmed', confirmed: false });
  // With the account and org known (offline), the remembered writer for that
  // account and org still holds (decision 4). Without the org it does not (rev2, N2).
  assert.equal(C.deriveCollectRole({ signedIn: true, lastConfirmed: { role: 'writer', account: 'alec', orgId: 'o1' }, account: 'alec', orgId: 'o1' }).role, 'writer');
  assert.equal(C.deriveCollectRole({ signedIn: true, lastConfirmed: 'writer', account: 'alec' }).role, 'reader');
  // A solo install (signed out) is still the owner's own.
  assert.equal(C.deriveCollectRole({}).role, 'writer');
  // The boot seed keeps its offline answer and is never saved.
  const seed = C.deriveCollectRole({ signedIn: true, boot: true });
  assert.equal(seed.role, 'writer');
  assert.equal(seed.confirmed, false);
});

test('C4: the removed-artists notice says what happened, names nobody it can no longer name, and goes after a week', () => {
  const mk = (retiredAt) => A.normalizeEditionStatus(readerRaw({ receiver: {
    partitions: { 'artist:x': { localPartition: 'artist:gone', retired: true, ...(retiredAt ? { retiredAt } : {}) } },
    retired: ['artist:gone'],
  } }));
  const status = mk('2026-09-30T08:00:00Z');
  // The roster no longer names the artist (applyReaderRoster dropped it).
  const n = SA.syncNoticesFrom({ edition: status, artists: [{ id: 'other', name: 'Other' }], now: NOW }).find((x) => x.key === 'retired');
  assert.ok(n);
  assert.match(n.line, /team data left this Mac/);
  assert.doesNotMatch(n.tip, /An artist|stays until/);
  assert.doesNotMatch(n.tip, /Removed:/);
  assert.match(n.tip, /made on this Mac for it were kept/);
  assert.equal(A.editionAttentionFrom(status, { now: Date.parse('2026-10-08T12:00:00Z') }).retired.length, 0, 'gone a week later');
  assert.equal(A.editionAttentionFrom(mk(null), { now: NOW }).retired.length, 0, 'an undated retirement is not said');
  // The receiver dates the retirement once and keeps that date across checks.
  const recv = read('electron/v2/sync/edition-receiver.js');
  assert.match(recv, /retired: true, retiredAt: iso\(\), appliedSeq: null/);
  assert.match(recv, /retiredAt: \(prev && prev\.retired && prev\.retiredAt\) \|\| iso\(\)/);
});

test('C5: "Not the writer" claims only what is certain', () => {
  const src = read('renderer/social/adapters/status-adapter.js');
  assert.doesNotMatch(src, /Another Mac sends the team’s data now/);
  assert.match(src, /E_EDITION_NOT_WRITER: 'Not the writer\. This Mac can no longer send the team’s data'/);
});

test('C6: a full disk or I/O error is "disk", with no Restore advice', () => {
  const main = _loadMain();
  const cases = [
    Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 }),
    Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10 }),
    Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode: 778 }), // SQLITE_IOERR_WRITE
    Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
  ];
  for (const err of cases) {
    for (const dbOpen of [true, false]) {
      const plan = main.decideDbBootFailure(err, { dbOpen });
      assert.equal(plan.kind, 'disk', err.message);
      assert.equal(plan.lockHandle, dbOpen);
      assert.match(plan.message, /Free some disk space, then quit and reopen/);
      assert.doesNotMatch(plan.message, /copy made before this update|Status, then Backups/);
    }
  }
  // A read-only file during a migration stays a migration (Restore can run there).
  assert.equal(main.decideDbBootFailure(Object.assign(new Error('attempt to write a readonly database'), { errcode: 8 }), { dbOpen: true }).kind, 'migration');
  const [n] = SA.syncNoticesFrom({ raw: { dbReadOnly: { kind: 'disk' } } });
  assert.match(n.line, /^The disk is full/);
  assert.equal(n.action, null);
});

test('C7: more credential shapes are stripped, token path segments drop the URL, and the reader roster is re-sanitized', async () => {
  const sp = require('../electron/setup-profile');
  assert.equal(sp._safeProfileUrl('https://x.com/p?X-Amz-Credential=AKIAX%2F1&X-Amz-Signature=ab&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://x.com/p?k=ya29.a0AfH6SMB&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://x.com/p?k=glpat-abcdefghij&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://x.com/eyJhbGciOiJIUzI1NiJ9.e30.sig/x'), null);
  assert.equal(sp._safeProfileUrl('https://x.com/ya29.a0AfH6SMB/x'), null);
  // FU-BOOT rev2 (critic N4): Stripe-style, LinkedIn AQ… and CAS ticket shapes.
  assert.equal(sp._safeProfileUrl('https://x.com/p?p=sk_live_abcdefghijklmnop&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://x.com/p?tk=AQVxyz1234567890abcdef&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://x.com/p?ticket=ST-12345-abcdef&ok=1'), 'https://x.com/p?ok=1');
  assert.equal(sp._safeProfileUrl('https://www.tiktok.com/@band?lang=en'), 'https://www.tiktok.com/@band?lang=en');
  assert.equal(sp._safeProfileUrl('https://www.facebook.com/profile.php?id=1000123'), 'https://www.facebook.com/profile.php?id=1000123');
  // Ordinary handles still travel.
  assert.equal(sp._safeProfileUrl('https://instagram.com/sk-band'), 'https://instagram.com/sk-band');
  assert.equal(sp._safeProfileUrl('https://open.spotify.com/artist/BdzYIWCdUFcqCKdS4k8dFW'), 'https://open.spotify.com/artist/BdzYIWCdUFcqCKdS4k8dFW');
  // Reader side: an edition from an older writer can't land a javascript: URL.
  const acc = require('../electron/store/accounts-store');
  const res = await acc.applyReaderRoster({ accounts: [{ id: 'r1', name: 'R', platforms: { ig: { enabled: true, url: 'javascript:alert(1)', username: 'r', secret: 's' }, fb: { url: 'https://x.com/p?access_token=t&id=2' } } }] });
  assert.notEqual(res && res.ok, false, JSON.stringify(res));
  const stored = (acc.loadAccounts().accounts || []).find((a) => a.id === 'r1');
  assert.deepEqual(stored.platforms, { ig: { enabled: true, username: 'r' }, fb: { enabled: false, url: 'https://x.com/p?id=2' } });
});

test('C8: the roster and the artist switcher isolate artist names', async () => {
  // The switcher's markup is pinned elsewhere, so it isolates in CSS.
  assert.match(read('renderer/social/styles/03-sidebar.css'), /\.wsname,\n\.menurow\[data-action="select-artist"\] strong \{\n {2}unicode-bidi: isolate;/);
  assert.match(read('renderer/social/styles.css'), /\.menurow\[data-action="select-artist"\] strong/);
  assert.match(read('renderer/social/screens/roster/view.js'), /class="rst-art__name" \$\{_home\('today', a\.id\)\}>\$\{bidi\(a\.name\)\}/);
  // A right-to-left name stays inside its own isolate, escaped.
  assert.equal(L.bidi('فرقة <b>'), '<bdi>فرقة &lt;b&gt;</bdi>');
});

// FU-BOOT rev2 (critic N1 repro): main pins a read-only handle with
// PRAGMA query_only = ON. Back up now runs VACUUM INTO, which that handle
// refuses; Restore's safety copy (createVerifiedCopy, the online backup API)
// still succeeds. This is why the row keeps Restore and drops Back up now.
test('N1: on a query_only handle VACUUM INTO (Back up now) fails and the Restore safety copy succeeds', async () => {
  const sqlite = require('node:sqlite');
  const B = require('../electron/v2/db/backup.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-boot-qo-'));
  try {
    const file = path.join(dir, 'fanmetrics.sqlite');
    const db = new sqlite.DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t(v) VALUES (\'a\'),(\'b\');');
    db.exec('PRAGMA query_only = ON');
    const dest = path.join(dir, 'manual.sqlite');
    assert.throws(() => db.exec(`VACUUM INTO '${dest}'`), /readonly/i);
    const copy = await B.createVerifiedCopy({ db, backupDir: path.join(dir, 'backups'), tag: B.PRE_RESTORE_TAG, nowMs: NOW });
    assert.equal(copy.ok, true, JSON.stringify(copy));
    const c = new sqlite.DatabaseSync(copy.path, { readOnly: true });
    assert.equal(c.prepare('SELECT COUNT(*) AS n FROM t').get().n, 2);
    c.close();
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// FU-BOOT rev2 (critic N2 repros A, B, D, F): no orgId is reader-safe, the
// local admin role (an empty org_members) never makes a confirmed writer, a
// writer answer with no org is never saved, and one saved without an org is
// never trusted under an org.
test('N2: signed in without an org, or with an answered empty membership list, never derives or saves a writer', () => {
  const d = C.deriveCollectRole;
  // A: signed in, account known, no orgId, membership read slow or failed.
  assert.deepEqual(d({ signedIn: true, account: 'u1', memberships: null }), { role: 'reader', source: 'default', confirmed: false });
  // B: the same plus the local admin role.
  assert.deepEqual(d({ signedIn: true, account: 'u1', memberships: null, workspaceRole: 'admin' }), { role: 'reader', source: 'default', confirmed: false });
  // ...and a remembered reader answer is still used there.
  assert.equal(d({ signedIn: true, account: 'u1', memberships: null, lastConfirmed: { role: 'reader', account: 'u1', orgId: null } }).source, 'last-confirmed');
  // D: in org o1, the read answered with no membership, local admin role.
  assert.deepEqual(d({ signedIn: true, account: 'u1', orgId: 'o1', memberships: [], workspaceRole: 'admin' }), { role: 'reader', source: 'cloud', confirmed: true });
  // A real local reader role keeps its source.
  assert.equal(d({ signedIn: true, account: 'u1', orgId: 'o1', memberships: [], workspaceRole: 'member' }).source, 'local');
  // F: a writer answer saved with orgId null (the old B save) is not trusted later in o1, offline.
  assert.deepEqual(d({ signedIn: true, account: 'u1', orgId: 'o1', memberships: null, lastConfirmed: { role: 'writer', account: 'u1', orgId: null } }),
    { role: 'reader', source: 'default', confirmed: false });
  // Offline in o1 with nothing remembered: the local role is a fallback, never confirmed (never saved).
  const off = d({ signedIn: true, account: 'u1', orgId: 'o1', memberships: null, workspaceRole: 'admin' });
  assert.equal(off.confirmed, false);
  // A live answer in the org still decides.
  assert.deepEqual(d({ signedIn: true, account: 'u1', orgId: 'o1', memberships: [{ orgId: 'o1', role: 'owner' }] }), { role: 'writer', source: 'cloud', confirmed: true });
  // Save: a writer is saved only with its org.
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    C.saveConfirmedRole({ role: 'writer', source: 'cloud', confirmed: true }, { account: 'u1', orgId: null });
    assert.equal(C.loadLastConfirmedRole(), null, 'no writer saved without an org');
    C.saveConfirmedRole({ role: 'reader', source: 'cloud', confirmed: true }, { account: 'u1', orgId: null });
    assert.equal(C.loadLastConfirmedRole().role, 'reader', 'a reader answer is still saved');
    C.saveConfirmedRole({ role: 'writer', source: 'cloud', confirmed: true }, { account: 'u1', orgId: 'o1' });
    assert.deepEqual(C.loadLastConfirmedRole(), { role: 'writer', account: 'u1', orgId: 'o1' });
  } finally { if (prev === undefined) delete globalThis.localStorage; else globalThis.localStorage = prev; }
});

// FU-BOOT rev2 (critic N5): a right-to-left artist name in the roster's
// Present button stays inside its own isolate; the names and per-platform
// lines isolate in CSS.
test('N5: the roster isolates a right-to-left artist name in the Present label, the names line and the week line', async () => {
  const RA = await import(R('screens/roster/adapter.js'));
  const RV = await import(R('screens/roster/view.js'));
  const NAME = 'فرقة النور';
  const blk = {
    ok: true, now: '2026-09-25T15:00:00.000Z',
    windows: { followers: { ok: true, from: '2026-09-14', to: '2026-09-21', days: 7 }, spotify: { ok: true, from: '2026-09-12', to: '2026-09-20', days: 8 } },
    artists: [{
      id: 'x', name: NAME, names: 1, accounts: 2, up: null, asOf: '2026-09-21', newer: null,
      followers: { ok: false, reason: 'no_readings', rows: [], narrow: [], wide: [] },
      listeners: { state: 'absent', reason: 'not_collected' }, streams: { state: 'absent', reason: 'not_collected' },
      topPost: { state: 'absent', reason: 'no_posts' },
      postsThisWeek: { state: 'ok', from: '2026-09-15', to: '2026-09-21', perPlatform: [{ platform: 'instagram', count: 1 }] },
      errors: {},
    }],
  };
  const html = RV.renderRoster(RA.buildRosterVM({ status: 'ready', block: blk, spans: {} }), { collectRole: 'writer' });
  assert.match(html, new RegExp(`data-action="roster-present">Present <bdi>${NAME}</bdi></button>`));
  assert.match(html, new RegExp(`class="rst-art__name"[^>]*><bdi>${NAME}</bdi>`));
  const css = read('renderer/social/styles/20-roster.css');
  assert.match(css, /\.rst-art__names \{[^}]*unicode-bidi: isolate;/);
  assert.match(css, /\.rst-pw__i \{[^}]*unicode-bidi: isolate;/);
  // Escaping still holds inside the isolate.
  const evil = RV.renderRoster(RA.buildRosterVM({ status: 'ready', block: { ...blk, artists: [{ ...blk.artists[0], name: '<img src=x>' }] }, spans: {} }), { collectRole: 'writer' });
  assert.match(evil, /Present <bdi>&lt;img src=x&gt;<\/bdi>/);
  assert.doesNotMatch(evil, /<img src=x>/);
});
