'use strict';

// 1.7 U11a revision 1 — the critic's repros as tests.
//   C1 the banner click delivers route 'today' (a route the renderer knows),
//      then pushes digest:open { digestId }; no `today?digest=` string anywhere;
//   C2 a compose with zero artists is not a digest: nothing stored, the day is
//      not used up, the timer retries and then rests;
//   C3 release and event banner lines keep their day whole;
//   C4 the digest puts a release on the same Central day as the Calendar;
//   C6 the store file is not re-read every minute once the day is sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const { composeDigest, NOTIFY_MAX } = require('../electron/v2/read-models/digest-read-model');
const { createDigestTimer, MAX_FAILS_PER_DAY, DIGEST_ROUTE } = require('../electron/menubar/digest-timer');
const store = require('../electron/menubar/digest-store');
const ev = require('../electron/v2/write-models/events');
const { createMenuBar, NAV_READY_JS } = require('../electron/menubar');
const { CHANNELS } = require('../electron/ipc-contract');
// renderer/social/core/retired-routes.js is ESM: read its one Set literal.
const RETIRED_ROUTES = new Set((/RETIRED_ROUTES = new Set\(\[([^\]]*)\]/.exec(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'core', 'retired-routes.js'), 'utf8')) || ['', ''])[1]
  .split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean));

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-digest-rev1-'));
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* */ } });

const NOW = '2026-10-02T14:00:00.000Z'; // Friday Oct 2, Central morning
const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }];
let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(BASE, `rv-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-09-01T00:00:00.000Z';
  for (const a of ARTISTS) db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(a.id, a.name, t, t);
  return db;
}
const noTasks = () => [];
const cov = [{ lane: 'team', platform: 'spotify', name: 'Spotify', grade: 'current', accounts: 1, date: '2026-09-30' }];
const quietBrief = () => ({ ok: true, week: { to: '2026-09-30' }, coverage: { all: cov }, needsYou: { pitchesWaiting: { total: 0, bands: [] } }, cards: [] });
function addRelease(db, id, title, date) {
  const cols = db.prepare('PRAGMA table_info(releases)').all().map((c) => c.name);
  const row = { id, account_id: 'acc-mel', title, release_date: date, canonical_key: title.toLowerCase(), created_at: NOW, updated_at: NOW };
  const keys = Object.keys(row).filter((k) => cols.includes(k));
  db.prepare(`INSERT INTO releases (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => row[k]));
}
function addShow(db, title, venue, localStart) {
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title, venue, city: 'Kansas City', localStart, tz: 'America/Chicago' }, { db, now: NOW });
}

// ── C1 ─────────────────────────────────────────────────────────────────────

test('C1: the timer posts route "today" with the digest id beside it, never a query in the route', () => {
  const at = (h, mi) => new Date(2026, 9, 2, h, mi).getTime();
  let clock = at(9, 0);
  const posted = [];
  const vm = { ok: true, quiet: true, total: 0, lines: [], windowLabel: '7 days to Sep 30', more: { count: 0, note: null, lines: 0, events: 0 } };
  const t = createDigestTimer({ loadSettings: () => ({}), compose: () => vm, storePath: path.join(BASE, 'c1.json'), post: (x) => posted.push(x), nowMs: () => clock, timers: { setInterval: () => 1, clearInterval() {} } });
  t.check();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].route, 'today');
  assert.equal(DIGEST_ROUTE, 'today');
  assert.ok(!/[?=&]/.test(posted[0].route), 'no query string in the route');
  assert.match(posted[0].digestId, /^dg-\d{8}-[0-9a-f]{6}$/);
});

test('C1: the posted route is one the renderer knows (not retired, drawn by app.js)', () => {
  assert.ok(!RETIRED_ROUTES.has(DIGEST_ROUTE));
  const app = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'app.js'), 'utf8');
  assert.match(app, new RegExp(`route === '${DIGEST_ROUTE}'|case '${DIGEST_ROUTE}'`));
  // No renderer code builds or reads a `digest=` route string.
  const routeLike = /today\?digest=/;
  const main = ['electron/menubar/digest-timer.js', 'electron/menubar/index.js', 'electron/ipc/digest-handlers.js']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  for (const src of main) assert.ok(!routeLike.test(src), 'no today?digest= route in code');
});

test('C1: the banner click delivers OPEN_ARTIST_AT { route: "today" }, then digest:open { digestId }', async () => {
  const dir = fs.mkdtempSync(path.join(BASE, 'mb-'));
  const sent = [];
  const notes = [];
  class Tray { setImage() {} setTitle() {} setToolTip() {} setContextMenu() {} destroy() {} on() {} }
  class Notification {
    constructor(o) { this.o = o; this.h = {}; notes.push(this); }
    static isSupported() { return true; }
    on(e, f) { this.h[e] = f; }
    show() {}
  }
  const win = {
    isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {},
    webContents: {
      executeJavaScript: async (js) => (js === NAV_READY_JS ? '1' : /collectRole/.test(js) ? 'reader' : null),
      send: (ch, payload) => sent.push([ch, payload]), isLoading: () => false, once() {},
    },
  };
  const delays = [];
  let id = 0;
  const bar = createMenuBar({
    electron: {
      Tray, Notification,
      Menu: { buildFromTemplate: (t) => ({ items: t }) },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, setTemplateImage() {} }) },
      app: { on() {}, removeListener() {}, focus() {}, quit() {} },
      BrowserWindow: { getFocusedWindow: () => null },
    },
    getMainWindow: () => win,
    openWindow: () => win,
    userDataDir: dir,
    loadSettings: () => ({}),
    writer: (p, d) => fs.writeFileSync(p, d),
    log: { info() {}, warn() {}, debug() {} },
    now: () => new Date(2026, 9, 2, 9, 30, 0),
    enableDigest: true,
    composeDigest: () => ({ ok: true, quiet: true, total: 0, lines: [], windowLabel: '7 days to Sep 30', more: { count: 0, note: null, lines: 0, events: 0 } }),
    timers: {
      setTimeout: (fn, ms) => { if (ms === 1500) return 0; id += 1; delays.push({ id, fn, ms }); return id; },
      clearTimeout() {}, setInterval: () => { id += 1; return id; }, clearInterval() {},
    },
    readers: { listArtists: () => ARTISTS, headline: () => ({ services: [], followerCards: [] }), loadFindings: () => ({ read: true, findings: [] }), signature: () => 'sig' },
  });
  const prev = process.env.SA_UNATTENDED;
  process.env.SA_UNATTENDED = '1';
  try {
    bar.start();
    const st = bar._state;
    const d = delays.find((x) => x.id === st.digest._state.first);
    await d.fn();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    const last = st.digest._state.last;
    assert.equal(last.posted, true);
    assert.equal(notes.length, 1);
    notes[0].h.click();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    const nav = sent.find(([ch]) => ch === CHANNELS.NAV.OPEN_ARTIST_AT);
    assert.ok(nav, 'the route was delivered');
    assert.deepEqual(nav[1], { artistId: null, route: 'today' });
    const open = sent.find(([ch]) => ch === CHANNELS.DIGEST.OPEN);
    assert.ok(open, 'digest:open pushed');
    assert.deepEqual(open[1], { digestId: last.digestId });
    assert.ok(sent.indexOf(nav) < sent.indexOf(open), 'the route lands first, then the sheet opens');
    bar.stop();
  } finally {
    if (prev === undefined) delete process.env.SA_UNATTENDED; else process.env.SA_UNATTENDED = prev;
  }
});

// ── C2 ─────────────────────────────────────────────────────────────────────

test('C2: composeDigest with zero artists is not composable (no_artists)', () => {
  const db = freshDb();
  const vm = composeDigest({ artists: [], now: NOW }, { db, loadBrief: quietBrief, listOpenTasks: noTasks });
  assert.equal(vm.ok, false);
  assert.equal(vm.reason, 'no_artists');
  db.close();
});

test('C2: a zero-artist compose stores nothing, keeps the day open, retries, then rests', () => {
  const db = freshDb();
  const at = (h, mi) => new Date(2026, 9, 2, h, mi).getTime();
  let clock = at(9, 0);
  const file = path.join(BASE, 'c2.json');
  const posted = [];
  let composes = 0;
  const t = createDigestTimer({
    loadSettings: () => ({}), storePath: file, post: (x) => posted.push(x), nowMs: () => clock,
    timers: { setInterval: () => 1, clearInterval() {} },
    compose: ({ now }) => { composes += 1; return composeDigest({ artists: [], now }, { db, loadBrief: quietBrief, listOpenTasks: noTasks }); },
  });
  const r = t.check();
  assert.equal(r.posted, false);
  assert.equal(r.why, 'no_artists');
  assert.equal(store.sentOn(file, store.localDay(clock)), false, 'the day is not used up');
  assert.equal(store.loadDigest(file).ok === true, false, 'no empty digest stored');
  for (let i = 1; i < MAX_FAILS_PER_DAY + 3; i += 1) { clock += 60000; t.check(); }
  assert.equal(composes, MAX_FAILS_PER_DAY, 'retried, then rests for the day');
  assert.equal(posted.length, 0);
  db.close();
});

test('C2: a composed digest with no banner is not saved either', () => {
  const at = (h, mi) => new Date(2026, 9, 2, h, mi).getTime();
  const file = path.join(BASE, 'c2b.json');
  const empty = { ok: true, quiet: false, total: 0, lines: [], windowLabel: null, more: { count: 0, note: null, lines: 0, events: 0, unusual: 0 } };
  const t = createDigestTimer({ loadSettings: () => ({}), storePath: file, post() {}, nowMs: () => at(9, 1), timers: { setInterval: () => 1, clearInterval() {} }, compose: () => empty });
  const r = t.check();
  assert.equal(r.why, 'nothing');
  assert.equal(fs.existsSync(file) && store.listDigests(file).length > 0, false);
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('C3: a long release title keeps " out <day>" whole in the banner', () => {
  const db = freshDb();
  addRelease(db, 'rel-long', 'A Very Long Release Title That Goes On And On Forever', '2026-10-05');
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief, listOpenTasks: noTasks });
  const l = vm.lines.find((x) => x.kind === 'release');
  assert.ok(l, 'release line present');
  assert.ok(l.notifyText.length <= NOTIFY_MAX, l.notifyText);
  assert.match(l.notifyText, /^Elias: /);
  assert.match(l.notifyText, /… out Mon, Oct 5$/, l.notifyText);
  db.close();
});

test('C3: a long venue keeps " · <day>" whole in the banner', () => {
  const db = freshDb();
  addShow(db, 'Show', 'The Extraordinarily Long Named Concert Hall And Ballroom', '2026-10-03T20:00');
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief, listOpenTasks: noTasks });
  const l = vm.lines.find((x) => x.eventType === 'show');
  assert.ok(l, `show line present: ${JSON.stringify(vm.lines.map((x) => x.kind))}`);
  assert.ok(l.notifyText.length <= NOTIFY_MAX, l.notifyText);
  assert.match(l.notifyText, /… · Sat, Oct 3$/, l.notifyText);
  db.close();
});

test('C3: a short title is not cut', () => {
  const db = freshDb();
  addRelease(db, 'rel-short', 'Hollow', '2026-10-05');
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief, listOpenTasks: noTasks });
  assert.equal(vm.lines.find((x) => x.kind === 'release').notifyText, 'Elias: Hollow out Mon, Oct 5');
  db.close();
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('C4: a release timestamp lands on the Calendar\'s Central day', () => {
  const db = freshDb();
  addRelease(db, 'rel-tz', 'Late Night', '2026-10-06T03:00:00Z'); // Oct 5, 10 pm Central
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: quietBrief, listOpenTasks: noTasks });
  const l = vm.lines.find((x) => x.kind === 'release');
  assert.equal(l.figure.day, '2026-10-05');
  assert.match(l.text, /out Mon, Oct 5$/);
  db.close();
});

// ── C6 ─────────────────────────────────────────────────────────────────────

test('C6: once sent, later checks that day do not re-read the store', () => {
  const at = (h, mi) => new Date(2026, 9, 2, h, mi).getTime();
  let clock = at(9, 0);
  const file = path.join(BASE, 'c6.json');
  const vm = { ok: true, quiet: true, total: 0, lines: [], windowLabel: '7 days to Sep 30', more: { count: 0, note: null, lines: 0, events: 0 } };
  const posted = [];
  const t = createDigestTimer({ loadSettings: () => ({}), compose: () => vm, storePath: file, post: (x) => posted.push(x), nowMs: () => clock, timers: { setInterval: () => 1, clearInterval() {} } });
  t.check();
  assert.equal(posted.length, 1);
  const orig = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (p, ...rest) { if (String(p) === file) reads += 1; return orig.call(this, p, ...rest); };
  try {
    for (let i = 0; i < 30; i += 1) { clock += 60000; assert.equal(t.check().why, 'sent'); }
  } finally { fs.readFileSync = orig; }
  assert.equal(reads, 0, 'the sent day is kept in memory');
  assert.equal(posted.length, 1);
});
