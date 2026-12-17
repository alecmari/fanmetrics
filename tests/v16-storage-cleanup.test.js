'use strict';

// 1.6 B5 — Status › Storage: the breakdown by category, the cleanup plan
// (expendable categories only, with exactly what goes), the Trash-only run and
// everything it must never touch: the database and sidecars, non-nightly
// backups, the 14 newest nightly copies, userData/files, the active log,
// anything recent, symlinks and anything outside the category folders.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sc = require('../electron/storage-cleanup');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-10-01T12:00:00Z');

function put(p, bytes, ageMs = 2 * DAY) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  const t = (NOW - ageMs) / 1000;
  fs.utimesSync(p, t, t);
}
function age(p, ageMs) { const t = (NOW - ageMs) / 1000; fs.utimesSync(p, t, t); }
// Folders get the real clock's mtime when created; NOW is fixed, so after NOW
// every new folder would look "recent". Age them like the files.
function ageDirs(dir, ageMs = 2 * DAY) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) ageDirs(path.join(dir, e.name), ageMs);
  age(dir, ageMs);
}

function stamp(i) {
  const d = new Date(Date.UTC(2026, 8, 1 + i, 3, 0, 0));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-030000`;
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-clean-'));
  const ud = path.join(root, 'userData');
  const logsOut = path.join(root, 'Logs');
  const db = path.join(ud, 'fanmetrics.sqlite');
  put(db, 5000); put(`${db}-wal`, 700); put(`${db}-shm`, 300);
  // 16 nightly copies: the 2 oldest are beyond keep-14.
  for (let i = 0; i < 16; i++) put(path.join(ud, 'backups', `${stamp(i)}-nightly.sqlite`), 100);
  put(path.join(ud, 'backups', '20260801-030000-pre-migration.sqlite'), 100);
  put(path.join(ud, 'backups', '20260802-030000-pre-fix.sqlite'), 100);
  put(path.join(ud, 'backups', '20260803-030000-manual.sqlite'), 100);
  put(path.join(ud, 'backups', '20260804-030000-pre-restore.sqlite'), 100);
  // Covers: originals are cover-cache/<sha1>; screen-size copies cover-cache-small/<sha1>.jpg|.png.
  put(path.join(ud, 'cover-cache', 'a'.repeat(40)), 400); // original WITH a small copy: offered
  put(path.join(ud, 'cover-cache-small', 'a'.repeat(40) + '.jpg'), 200);
  put(path.join(ud, 'cover-cache', 'f'.repeat(40)), 100); // original WITH a small .png: offered
  put(path.join(ud, 'cover-cache-small', 'f'.repeat(40) + '.png'), 100);
  put(path.join(ud, 'cover-cache', 'e'.repeat(40)), 30); // the only copy (no small): never
  put(path.join(ud, 'cover-cache-small', 'b'.repeat(40) + '.jpg'), 200); // small copies: never
  put(path.join(ud, 'cover-cache', 'c'.repeat(40)), 50, 60 * 1000); // recent: in use
  put(path.join(ud, 'tiktok-debug', 'eliasthorne', '1700000000-123', 'page.html'), 900);
  put(path.join(ud, 'editions', 'out', 'build', 'p.sqlite.gz'), 600);
  put(path.join(ud, 'editions', 'out', 'pending', 'p.1.sqlite.gz'), 800); // unsent: never
  put(path.join(ud, 'editions', 'reader-state.json'), 10);
  put(path.join(ud, 'files', 'contract.pdf'), 1000);
  put(path.join(ud, 'settings.json'), 20);
  put(path.join(logsOut, 'main.log'), 300, 60 * 1000); // active
  put(path.join(logsOut, 'main.old1.log'), 250);
  put(path.join(logsOut, 'renderer.log'), 90, 30 * DAY); // stale
  put(path.join(logsOut, 'updater.log'), 40, 2 * DAY); // recent enough: kept
  put(path.join(ud, 'logs', 'scrape.old.log'), 60);
  // A symlink into the Files store, planted in the cover cache.
  fs.symlinkSync(path.join(ud, 'files', 'contract.pdf'), path.join(ud, 'cover-cache', 'd'.repeat(40) + '.jpg'));
  ageDirs(root);
  const trashed = [];
  const deps = {
    now: () => NOW,
    userDataDir: () => ud,
    appLogsDir: () => logsOut,
    dbPath: () => db,
    activeLog: () => path.join(logsOut, 'main.log'),
    trash: async (p) => { trashed.push(p); fs.rmSync(p, { recursive: true, force: true }); },
    log: { warn() {}, info() {} },
  };
  return { root, ud, logsOut, db, deps, trashed };
}

const cat = (r, k) => r.categories.find((c) => c.key === k);

test('scan: seven categories in order, sizes add up, only expendable ones carry a plan', async () => {
  const fx = fixture();
  try {
    const r = await sc.createStorageCleanup(fx.deps).scan();
    assert.equal(r.ok, true);
    assert.deepEqual(r.categories.map((c) => c.key), ['database', 'backups', 'covers', 'logs', 'debug', 'editions', 'other']);
    assert.equal(cat(r, 'database').bytes, 6000);
    assert.equal(cat(r, 'backups').bytes, 2000);
    assert.equal(cat(r, 'covers').bytes, 400 + 200 + 100 + 100 + 30 + 200 + 50, 'the symlink is never sized');
    assert.equal(cat(r, 'logs').bytes, 740);
    assert.equal(cat(r, 'debug').bytes, 900);
    assert.equal(cat(r, 'editions').bytes, 600);
    assert.equal(cat(r, 'other').bytes, 800 + 10 + 1000 + 20, 'pending editions, reader state, files and settings');
    assert.equal(r.totalBytes, r.categories.reduce((n, c) => n + c.bytes, 0));
    assert.equal(cat(r, 'database').cleanable, null);
    assert.equal(cat(r, 'other').cleanable, null);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('the plan names exactly what goes and what it frees', async () => {
  const fx = fixture();
  try {
    const r = await sc.createStorageCleanup(fx.deps).scan();
    const names = (k) => cat(r, k).cleanable.items.map((i) => i.name).sort();
    assert.deepEqual(names('backups'), [`backups/${stamp(0)}-nightly.sqlite`, `backups/${stamp(1)}-nightly.sqlite`]);
    assert.equal(cat(r, 'backups').cleanable.bytes, 200);
    assert.deepEqual(names('covers'), [`cover-cache/${'a'.repeat(40)}`, `cover-cache/${'f'.repeat(40)}`], 'only originals that have a screen-size copy');
    assert.equal(cat(r, 'covers').cleanable.bytes, 500);
    assert.deepEqual(names('logs'), ['main.old1.log', 'renderer.log', 'scrape.old.log']);
    assert.deepEqual(names('debug'), [path.join('tiktok-debug', 'eliasthorne', '1700000000-123')]);
    assert.deepEqual(names('editions'), [path.join('editions', 'out', 'build', 'p.sqlite.gz')]);
    assert.equal(cat(r, 'debug').cleanable.bytes, 900);
    const offered = r.categories.filter((c) => c.cleanable).flatMap((c) => c.cleanable.items.map((i) => i.name)).join('\n');
    for (const never of ['pre-migration', 'pre-fix', '-manual', 'pre-restore', 'contract.pdf', 'pending', 'fanmetrics.sqlite', 'reader-state', 'settings.json', 'updater.log', 'c'.repeat(40), 'd'.repeat(40), 'e'.repeat(40), 'cover-cache-small']) {
      assert.ok(!offered.includes(never), `${never} offered`);
    }
    assert.ok(!/(^|\n)main\.log/.test(offered), 'the active log is not offered');
    for (const c of r.categories) if (c.cleanable) for (const it of c.cleanable.items) assert.ok(!path.isAbsolute(it.name), 'no absolute paths cross the bridge');
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('run moves only the previewed entries of the chosen categories to the Trash', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan();
    const res = await svc.run({ planId: r.planId, categories: ['covers', 'backups'] });
    assert.equal(res.ok, true);
    assert.equal(res.trashed.count, 4);
    assert.equal(res.trashed.bytes, 700);
    assert.equal(res.failed, 0);
    assert.ok(fx.trashed.every((p) => p.includes('cover-cache') || p.includes('nightly')));
    assert.equal(fs.readdirSync(path.join(fx.ud, 'backups')).filter((n) => n.includes('nightly')).length, 14, 'the newest 14 nightly copies stay');
    for (const keep of ['pre-migration', 'pre-fix', 'manual', 'pre-restore']) assert.ok(fs.readdirSync(path.join(fx.ud, 'backups')).some((n) => n.includes(keep)), keep);
    assert.ok(fs.existsSync(path.join(fx.ud, 'files', 'contract.pdf')), 'the symlink target in the Files store is untouched');
    assert.ok(fs.existsSync(fx.db) && fs.existsSync(`${fx.db}-wal`) && fs.existsSync(`${fx.db}-shm`));
    assert.ok(fs.existsSync(path.join(fx.ud, 'cover-cache', 'c'.repeat(40))), 'a recent cover stays');
    assert.ok(fs.existsSync(path.join(fx.ud, 'cover-cache', 'e'.repeat(40))), 'the only copy of a cover stays');
    assert.equal(fs.readdirSync(path.join(fx.ud, 'cover-cache-small')).length, 3, 'every screen-size copy stays');
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('run refuses unknown categories, stale or foreign plans, and a plan is single-use', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan();
    assert.deepEqual(await svc.run({ planId: r.planId, categories: ['database'] }), { ok: false, code: 'invalid' });
    assert.deepEqual(await svc.run({ planId: r.planId, categories: ['covers', 'other'] }), { ok: false, code: 'invalid' });
    assert.deepEqual(await svc.run({ planId: 'nope', categories: ['covers'] }), { ok: false, code: 'invalid' }, 'not a plan id shape');
    assert.deepEqual(await svc.run({ planId: 'a'.repeat(24), categories: ['covers'] }), { ok: false, code: 'stale-plan' }, 'a foreign plan');
    assert.deepEqual(await svc.run(null), { ok: false, code: 'invalid' });
    assert.deepEqual(await svc.run({ planId: r.planId, categories: [] }), { ok: false, code: 'invalid' });
    assert.equal(fx.trashed.length, 0);
    const ok = await svc.run({ planId: r.planId, categories: ['logs'] });
    assert.equal(ok.ok, true);
    assert.deepEqual(await svc.run({ planId: r.planId, categories: ['logs'] }), { ok: false, code: 'stale-plan' });
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('an entry that changed, became recent or turned into a symlink after the preview is skipped', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan();
    const a = path.join(fx.ud, 'cover-cache', 'a'.repeat(40));
    const b = path.join(fx.ud, 'cover-cache', 'f'.repeat(40));
    fs.appendFileSync(a, 'x'); age(a, 2 * DAY); // size changed
    fs.rmSync(b); fs.symlinkSync(path.join(fx.ud, 'files', 'contract.pdf'), b);
    const res = await svc.run({ planId: r.planId, categories: ['covers'] });
    assert.equal(res.trashed.count, 0);
    assert.equal(res.skipped, 2);
    assert.ok(fs.existsSync(path.join(fx.ud, 'files', 'contract.pdf')));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('a log that became the active log after the preview is skipped', async () => {
  const fx = fixture();
  try {
    let active = path.join(fx.logsOut, 'main.log');
    const svc = sc.createStorageCleanup({ ...fx.deps, activeLog: () => active });
    const r = await svc.scan();
    active = path.join(fx.logsOut, 'main.old1.log');
    const res = await svc.run({ planId: r.planId, categories: ['logs'] });
    assert.equal(res.trashed.count, 2);
    assert.ok(fs.existsSync(active));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('a Trash failure is counted, never thrown, and nothing is unlinked', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup({ ...fx.deps, trash: async () => { throw new Error('no Trash'); } });
    const r = await svc.scan();
    const res = await svc.run({ planId: r.planId, categories: ['debug'] });
    assert.equal(res.ok, true);
    assert.equal(res.failed, 1);
    assert.ok(fs.existsSync(path.join(fx.ud, 'tiktok-debug', 'eliasthorne', '1700000000-123', 'page.html')));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('protectedReason: the absolute rules', () => {
  const ud = '/u'; const db = '/u/fanmetrics.sqlite';
  const ctx = { userDataDir: ud, dbPath: db, backupsDir: '/u/backups', logsDirs: ['/L', '/u/logs'], activeLog: '/L/main.log', nightlyKeep: new Set(['20261001-030000-nightly.sqlite']) };
  const R = (p, c) => sc.protectedReason(p, c, ctx);
  assert.equal(R(db, 'covers'), 'database');
  assert.equal(R(`${db}-wal`, 'logs'), 'database');
  assert.equal(R(`${db}-shm`, 'backups'), 'database');
  assert.equal(R('/u', 'debug'), 'database', 'a folder holding the database');
  assert.equal(R('/u/files/a.pdf', 'covers'), 'files');
  assert.equal(R('/u/backups/20260101-030000-pre-migration.sqlite', 'backups'), 'kept-backup');
  assert.equal(R('/u/backups/20260101-030000-pre-fix.sqlite', 'backups'), 'kept-backup');
  assert.equal(R('/u/backups/20261001-030000-nightly.sqlite', 'backups'), 'newest-14');
  assert.equal(R('/u/backups/20250101-030000-nightly.sqlite', 'backups'), null);
  assert.equal(R('/u/cover-cache/x.jpg', 'covers'), null);
  assert.equal(R('/u/cover-cache/../files/x.pdf', 'covers'), 'files');
  assert.equal(R('/u/cover-cache/sub/x.jpg', 'covers'), 'outside');
  assert.equal(R('/u/cover-cache-small/x.jpg', 'covers'), 'screen-copy', 'screen-size copies are never cleanable');
  assert.equal(R('/u/tiktok-debug', 'debug'), 'outside');
  assert.equal(R('/u/tiktok-debug/a/b', 'debug'), null);
  assert.equal(R('/u/editions/out/pending/p.gz', 'editions'), 'outside');
  assert.equal(R('/L/main.log', 'logs'), 'in-use');
  assert.equal(R('/L/main.old1.log', 'logs'), null);
  assert.equal(R('/u/settings.json', 'other'), 'not-cleanable');
  assert.equal(R('relative/x', 'covers'), 'invalid');
});

test('nightlyBeyondKeep keeps the 14 newest by name stamp', () => {
  const names = Array.from({ length: 20 }, (_, i) => `${stamp(i)}-nightly.sqlite`).concat(['20200101-000000-manual.sqlite']);
  const beyond = sc.nightlyBeyondKeep(names);
  assert.equal(beyond.length, 6);
  assert.ok(beyond.includes(`${stamp(0)}-nightly.sqlite`));
  assert.ok(!beyond.includes(`${stamp(19)}-nightly.sqlite`));
  assert.ok(!beyond.some((n) => n.includes('manual')));
});

test('the module never unlinks: cleanup goes through the injected Trash only', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'storage-cleanup.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\b(unlink|unlinkSync|rmSync|rmdir|rm)\s*\(/);
  assert.match(src, /shell\.trashItem/);
});

// ── critic round 1 (2026-10-01): permanent repros ───────────────────────────

test('F1: cover-cache-small never appears in a plan, and an original without a small copy is kept', async () => {
  const fx = fixture();
  try {
    const r = await sc.createStorageCleanup(fx.deps).scan();
    const names = cat(r, 'covers').cleanable.items.map((i) => i.name);
    assert.ok(names.length > 0);
    for (const n of names) {
      assert.ok(n.startsWith(`cover-cache${path.sep}`), n);
      assert.ok(fs.existsSync(path.join(fx.ud, 'cover-cache-small', `${sc.coverStem(path.basename(n))}.jpg`))
        || fs.existsSync(path.join(fx.ud, 'cover-cache-small', `${sc.coverStem(path.basename(n))}.png`)), `${n} has a screen-size copy`);
    }
    assert.ok(!names.some((n) => n.includes('e'.repeat(40))));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('F3: a symlinked category folder is neither walked nor cleaned (cover-cache, tiktok-debug/<user>, editions/out)', async () => {
  const fx = fixture();
  const outside = path.join(fx.root, 'OUTSIDE');
  try {
    put(path.join(outside, 'precious'), 777);
    put(path.join(outside, 'deep', 'precious2'), 777);
    put(path.join(outside, 'build', 'precious3'), 777);
    put(path.join(fx.ud, 'cover-cache-small', 'precious.jpg'), 10);
    fs.rmSync(path.join(fx.ud, 'cover-cache'), { recursive: true });
    fs.symlinkSync(outside, path.join(fx.ud, 'cover-cache'));
    fs.symlinkSync(path.join(outside, 'deep'), path.join(fx.ud, 'tiktok-debug', 'evil-user'));
    fs.rmSync(path.join(fx.ud, 'editions', 'out'), { recursive: true });
    fs.symlinkSync(outside, path.join(fx.ud, 'editions', 'out'));
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan();
    const offered = r.categories.filter((c) => c.cleanable).flatMap((c) => c.cleanable.items.map((i) => i.name)).join('\n');
    assert.doesNotMatch(offered, /precious/);
    assert.equal(cat(r, 'covers').cleanable.count, 0);
    assert.equal(cat(r, 'editions').cleanable.count, 0);
    const res = await svc.run({ planId: r.planId, categories: ['covers', 'debug', 'editions'] });
    assert.equal(res.ok, true);
    assert.ok(fx.trashed.every((p) => !p.includes('OUTSIDE') && fs.realpathSync(path.dirname(p)).startsWith(fs.realpathSync(fx.ud))), fx.trashed.join(','));
    for (const f of ['precious', 'deep/precious2', 'build/precious3']) assert.ok(fs.existsSync(path.join(outside, f)), f);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('F3: a category folder swapped for a symlink AFTER the preview is refused at run time', async () => {
  const fx = fixture();
  const outside = path.join(fx.root, 'OUTSIDE');
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan();
    assert.ok(cat(r, 'debug').cleanable.count > 0);
    // Replace tiktok-debug/eliasthorne with a symlink to a look-alike tree outside userData.
    put(path.join(outside, 'eliasthorne', '1700000000-123', 'page.html'), 900);
    age(path.join(outside, 'eliasthorne', '1700000000-123'), 2 * DAY);
    fs.rmSync(path.join(fx.ud, 'tiktok-debug', 'eliasthorne'), { recursive: true });
    fs.symlinkSync(path.join(outside, 'eliasthorne'), path.join(fx.ud, 'tiktok-debug', 'eliasthorne'));
    // …and the cover cache root replaced by a different real folder (same name, new inode).
    fs.renameSync(path.join(fx.ud, 'cover-cache'), path.join(fx.root, 'old-covers'));
    fs.mkdirSync(path.join(fx.ud, 'cover-cache'));
    fs.symlinkSync(path.join(fx.root, 'old-covers', 'a'.repeat(40)), path.join(fx.ud, 'cover-cache', 'a'.repeat(40)));
    const res = await svc.run({ planId: r.planId, categories: ['debug', 'covers'] });
    assert.equal(res.trashed.count, 0, fx.trashed.join(','));
    assert.ok(fs.existsSync(path.join(outside, 'eliasthorne', '1700000000-123', 'page.html')));
    assert.ok(fs.existsSync(path.join(fx.root, 'old-covers', 'a'.repeat(40))));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('rootIdentity: a symlink anywhere between the base and the root is refused', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-root-'));
  try {
    fs.mkdirSync(path.join(root, 'ud', 'editions', 'real', 'build'), { recursive: true });
    fs.symlinkSync(path.join(root, 'ud', 'editions', 'real'), path.join(root, 'ud', 'editions', 'out'));
    assert.equal(sc.rootIdentity(path.join(root, 'ud', 'editions', 'out', 'build'), path.join(root, 'ud')), null);
    assert.ok(sc.rootIdentity(path.join(root, 'ud', 'editions', 'real', 'build'), path.join(root, 'ud')));
    assert.equal(sc.rootIdentity(path.join(root, 'elsewhere'), path.join(root, 'ud')), null, 'outside the base');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('F5: hard links are counted once, and a hard link to the database is never offered', async () => {
  const fx = fixture();
  try {
    fs.mkdirSync(path.join(fx.ud, 'tiktok-debug', 'user1'), { recursive: true });
    fs.linkSync(fx.db, path.join(fx.ud, 'tiktok-debug', 'user1', 'cap.sqlite'));
    const r = await sc.createStorageCleanup(fx.deps).scan();
    assert.equal(cat(r, 'database').bytes, 6000);
    assert.equal(cat(r, 'debug').bytes, 900, 'the hard link adds no bytes');
    assert.ok(!cat(r, 'debug').cleanable.items.some((i) => i.name.includes('cap.sqlite')));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('F5: cached never walks; plain scans share one walk; lastTotal matches the scan', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    assert.deepEqual(await svc.scan({ cached: true }), { ok: false, code: 'not-measured' });
    assert.equal(svc.lastTotal(), null);
    const [a, b] = await Promise.all([svc.scan(), svc.scan()]);
    assert.equal(a.planId, b.planId, 'one walk for two callers');
    assert.equal((await svc.scan({ cached: true })).planId, a.planId);
    assert.equal(svc.lastTotal().totalBytes, a.totalBytes);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('F6: a fresh scan never reuses an in-flight plain one, and a scan during a run is refused', async () => {
  const fx = fixture();
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    const svc = sc.createStorageCleanup({ ...fx.deps, trash: async (p) => { await gate; fx.trashed.push(p); } });
    const plain = svc.scan();
    const fresh = svc.scan({ fresh: true });
    const [p1, f1] = await Promise.all([plain, fresh]);
    assert.notEqual(p1.planId, f1.planId, 'the fresh request walked again');
    const running = svc.run({ planId: f1.planId, categories: ['logs'] });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await svc.scan({ fresh: true }), { ok: false, code: 'busy' });
    release();
    const res = await running;
    assert.equal(res.trashed.count, 3, 'the run kept its own plan');
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('F7: nightly order matches backup.js (a same-second -0002 copy is the newer one)', () => {
  const names = ['20261001-030000-nightly.sqlite', '20261001-030000-nightly-0002.sqlite', '20260930-030000-nightly.sqlite'];
  assert.deepEqual(sc.orderNewestFirst(names), ['20261001-030000-nightly-0002.sqlite', '20261001-030000-nightly.sqlite', '20260930-030000-nightly.sqlite']);
  assert.deepEqual(sc.nightlyBeyondKeep(names, 1), ['20261001-030000-nightly.sqlite', '20260930-030000-nightly.sqlite']);
  assert.deepEqual([...sc.nightlyKeepOf(names, 1)], ['20261001-030000-nightly-0002.sqlite']);
});

test('F9: IPC payload validators refuse every malformed request', () => {
  const okId = 'ab'.repeat(12);
  assert.deepEqual(sc.validateScanRequest(undefined), { ok: true, opts: { fresh: false, cached: false } });
  assert.deepEqual(sc.validateScanRequest({ fresh: true }), { ok: true, opts: { fresh: true, cached: false } });
  for (const bad of [[], 'x', 1, { fresh: 'yes' }, { cached: 1 }]) assert.deepEqual(sc.validateScanRequest(bad), { ok: false, code: 'invalid' }, JSON.stringify(bad));
  assert.deepEqual(sc.validateRunRequest({ planId: okId, categories: ['covers', 'covers'] }), { ok: true, opts: { planId: okId, categories: ['covers'] } });
  const bads = [null, [], { planId: 'XYZ', categories: ['covers'] }, { planId: okId.toUpperCase(), categories: ['covers'] }, { planId: okId, categories: [] },
    { planId: okId, categories: 'covers' }, { planId: okId, categories: ['database'] }, { planId: okId, categories: ['other'] },
    { planId: okId, categories: Array(9).fill('covers') }, { planId: okId, categories: [1] }, { planId: `${okId}0`, categories: ['logs'] }];
  for (const bad of bads) assert.deepEqual(sc.validateRunRequest(bad), { ok: false, code: 'invalid' }, JSON.stringify(bad));
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  assert.match(src, /validateScanRequest\(opts\)/);
  assert.match(src, /validateRunRequest\(opts\)/);
});

// ── critic round 2 (2026-10-01): permanent repros ───────────────────────────

test('excellence: a cover original whose small copy was evicted after the preview stays', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan({ fresh: true });
    assert.equal(cat(r, 'covers').cleanable.count, 2);
    // The cover janitor evicts the screen-size copy of 'a…' between preview and run.
    fs.rmSync(path.join(fx.ud, 'cover-cache-small', 'a'.repeat(40) + '.jpg'));
    const res = await svc.run({ planId: r.planId, categories: ['covers'] });
    assert.equal(res.trashed.count, 1);
    assert.equal(res.skipped, 1);
    assert.ok(fs.existsSync(path.join(fx.ud, 'cover-cache', 'a'.repeat(40))), 'the only copy left stays');
    assert.ok(!fs.existsSync(path.join(fx.ud, 'cover-cache', 'f'.repeat(40))));
    assert.equal(sc.hasSmallCopy(fx.ud, 'e'.repeat(40)), false);
    assert.equal(sc.hasSmallCopy(fx.ud, 'b'.repeat(40)), true);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('excellence: a debug folder with anything recent inside is in use (at scan and at run time)', async () => {
  const fx = fixture();
  try {
    const cap = path.join(fx.ud, 'tiktok-debug', 'eliasthorne', '1700000000-123');
    // A capture being written deep inside an old folder: the folder's own mtime stays old.
    put(path.join(fx.ud, 'tiktok-debug', 'eliasthorne', '1700000000-999', 'assets', 'shot.png'), 50, 60 * 1000);
    ageDirs(path.join(fx.ud, 'tiktok-debug'));
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan({ fresh: true });
    const names = cat(r, 'debug').cleanable.items.map((i) => i.name);
    assert.deepEqual(names, [path.relative(fx.ud, cap)], 'the folder with a recent file inside is not offered');
    // After the preview, a file lands in a subfolder of the offered capture.
    fs.mkdirSync(path.join(cap, 'assets'));
    put(path.join(cap, 'assets', 'late.png'), 10, 2 * DAY); // old mtime: only the subfolder changed
    age(cap, 2 * DAY); // and the capture folder's own mtime is put back
    const res = await svc.run({ planId: r.planId, categories: ['debug'] });
    assert.equal(res.trashed.count, 0);
    assert.equal(res.skipped, 1, 'changed inside since the preview');
    assert.ok(fs.existsSync(path.join(cap, 'page.html')));
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('G2: lastTotal carries when it was measured and whether the walk was cut short', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const r = await svc.scan();
    const t = svc.lastTotal();
    assert.equal(t.totalBytes, r.totalBytes);
    assert.equal(t.atMs, NOW);
    assert.equal(t.truncated, false);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('G2: cached never walks but joins the walk already in progress (the Status load)', async () => {
  const fx = fixture();
  try {
    const svc = sc.createStorageCleanup(fx.deps);
    const plain = svc.scan();
    const cached = await svc.scan({ cached: true });
    assert.equal(cached.ok, true);
    assert.equal(cached.planId, (await plain).planId, 'the same walk, not a second one');
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});

test('G6: a file with another hard link is offered but credited 0 bytes (moving it frees nothing)', async () => {
  const fx = fixture();
  try {
    const keep = path.join(fx.root, 'elsewhere.bin');
    put(keep, 5000);
    const log = path.join(fx.logsOut, 'linked.old1.log');
    fs.linkSync(keep, log);
    age(log, 2 * DAY);
    const r = await sc.createStorageCleanup(fx.deps).scan();
    const logs = cat(r, 'logs').cleanable;
    const it = logs.items.find((i) => i.name === 'linked.old1.log');
    assert.ok(it, 'still offered');
    assert.equal(it.bytes, 0);
  } finally { fs.rmSync(fx.root, { recursive: true, force: true }); }
});
