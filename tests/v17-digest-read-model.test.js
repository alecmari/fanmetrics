'use strict';

// 1.7 U11a — the Friday digest read model, the shared 7-day events query
// (D26) and the frozen store. Plan §2 U11 acceptance:
//   · a quiet digest never coexists with a Next-up event inside 7 days (both
//     read events-soon.eventsSoon);
//   · a past digest renders byte-identical after the underlying data changes;
//   · notification lines ≤ 48 characters;
//   · cap 5 + "+N more on Today", never dropped silently;
//   · an account with no reading is a Needs-you line, never quiet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../electron/v2/db/migrate');
const { applyPragmas } = require('../electron/v2/db/pragmas');
const ev = require('../electron/v2/write-models/events');
const rm = require('../electron/v2/read-models/events-read-model');
const { eventsSoon, SOON_TYPES } = require('../electron/v2/read-models/events-soon');
const { composeDigest, notificationOf, clipNotify } = require('../electron/v2/read-models/digest-read-model');
const store = require('../electron/menubar/digest-store');
const { CHANNELS } = require('../electron/ipc-contract');
const { registerCalendarHandlers } = require('../electron/ipc/calendar-handlers');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-digest-'));
process.on('exit', () => { try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* */ } });

// Fri Oct 2 2026, 9:00 am Central.
const NOW = '2026-10-02T14:00:00.000Z';
const ARTISTS = [{ id: 'acc-mel', name: 'Elias Thorne' }, { id: 'acc-delia', name: 'Delia Marsh' }];
let n = 0;
function freshDb() {
  n += 1;
  const db = new DatabaseSync(path.join(TEST_BASE, `dg-${n}.sqlite`));
  applyPragmas(db);
  runMigrations(db);
  const t = '2026-09-01T00:00:00.000Z';
  for (const a of ARTISTS) db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(a.id, a.name, t, t);
  return db;
}

const current = (platform, name, accounts = 1) => ({ lane: 'team', platform, name, grade: 'current', accounts, date: '2026-09-30' });
function briefStub({ cards = {}, coverage = null, bands = {}, weekTo = {} } = {}) {
  return (db, { accountId }) => ({
    ok: true,
    week: { to: weekTo[accountId] || '2026-09-30' },
    cards: cards[accountId] || [],
    coverage: { all: coverage ? (coverage[accountId] || []) : [current('instagram', 'Instagram', 2), current('spotify', 'Spotify')] },
    needsYou: { pitchesWaiting: { total: 0, bands: bands[accountId] || [] } },
  });
}
const noTasks = () => [];
function audienceCard(i, value, extra = {}) {
  return {
    id: `c${i}`, kind: 'audience', family: 'audience', platform: 'instagram', distance: 10 - i,
    kicker: { platformName: 'Instagram', account: `@handle${i}` },
    change: { value, rounded: false }, passport: { noun: 'followers', compare: { usual: { median: 18 } } },
    door: { route: 'explore', params: { section: 'audience' } }, usualLine: 'Usual: ≈ +18 a week', ...extra,
  };
}

test('quiet week: no lines, accounts read, and Next up has nothing inside the same 7 days', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'recordBar', venue: 'recordBar', localStart: '2026-10-17T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub(), listOpenTasks: noTasks });
  assert.equal(vm.ok, true);
  assert.equal(vm.quiet, true);
  assert.equal(vm.lines.length, 0);
  assert.equal(vm.windowLabel, '7 days to Sep 30');
  assert.equal(vm.coverage.accountsRead, 6);
  assert.equal(vm.events.then.day, '2026-10-17', 'the quiet line can name the next show after the window');
  const soon = eventsSoon({ now: NOW }, { db });
  assert.equal(soon.next, null);
  const nu = rm.nextUp({ now: NOW }, { db }).event;
  assert.ok(nu && nu.centralDay > soon.to, 'Next up sits after the 7-day window');
  assert.deepEqual(notificationOf(vm), { title: 'Friday digest', subtitle: '7 days to Sep 30', body: 'Quiet week: everything within usual.' });
});

test('quiet agreement holds over many event layouts (one events query for both)', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let round = 0; round < 12; round += 1) {
    const db = freshDb();
    const count = Math.floor(rnd() * 5);
    for (let i = 0; i < count; i += 1) {
      const off = Math.floor(rnd() * 16) - 1; // yesterday .. +14 days
      const d = new Date(Date.parse('2026-10-02T00:00:00Z') + off * 86400000).toISOString().slice(0, 10);
      const hour = 8 + Math.floor(rnd() * 14);
      const r = rnd();
      // Every stored type, including the planning marks Today must not count
      // either (critic F1: campaign / other / release_milestone).
      const type = r < 0.4 ? 'show' : r < 0.55 ? 'press' : r < 0.65 ? 'radio_tv_sync' : r < 0.77 ? 'campaign' : r < 0.89 ? 'other' : 'release_milestone';
      ev.createEvent({ accountId: rnd() < 0.5 ? 'acc-mel' : 'acc-delia', type, title: `E${round}-${i}`, venue: `V${i}`,
        localStart: `${d}T${String(hour).padStart(2, '0')}:00`, tz: 'America/Chicago' }, { db, now: NOW });
    }
    const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub(), listOpenTasks: noTasks });
    const soon = eventsSoon({ now: NOW }, { db });
    const nu = rm.nextUp({ now: NOW }, { db }).event;
    // Today's Next-up card = eventsSoon(...).next (D26: one query, one type rule).
    if (vm.quiet) {
      assert.equal(soon.next, null, `round ${round}: quiet digest but Today has a Next-up inside 7 days`);
      // Critic N1: no gate on the event types. The raw nextUp (what the
      // events:next-up IPC returns) names every type, so quiet must hold
      // against it too.
      assert.ok(!nu || nu.centralDay > soon.to, `round ${round}: nextUp ${nu && nu.type} ${nu && nu.centralDay} inside the window`);
    }
    if (soon.next) {
      assert.equal(vm.quiet, false, `round ${round}: Next-up ${soon.next.type} ${soon.next.centralDay} beside a quiet digest`);
      assert.ok(vm.lines.some((l) => l.eventType) || vm.more.count > 0, `round ${round}: an event inside 7 days must be a line`);
    }
    for (const v of soon.events) assert.ok(SOON_TYPES.includes(v.type));
    if (soon.then) assert.ok(SOON_TYPES.includes(soon.then.type), `round ${round}: then is a ${soon.then.type}`);
  }
});

test('lines: ranked unusual → soon → needs you, capped at 5 with "+N more on Today"', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'Knuckleheads', venue: 'Knuckleheads Saloon', city: 'Kansas City',
    localStart: '2026-10-03T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  db.prepare(`INSERT INTO releases (id, account_id, title, release_date, canonical_key, created_at, updated_at)
              VALUES ('r1', 'acc-mel', 'Gilded Hour', '2026-10-08', 'gilded hour', ?, ?)`).run(NOW, NOW);
  const cards = { 'acc-mel': [audienceCard(1, 8851), audienceCard(2, 1200), audienceCard(3, -40)] };
  const coverage = { 'acc-mel': [current('instagram', 'Instagram', 2)], 'acc-delia': [{ lane: 'team', platform: 'tiktok', name: 'TikTok', grade: 'missing', accounts: 1, date: '2026-09-12' }] };
  const bands = { 'acc-mel': [{ key: '30_60', label: '30–60 days', count: 3 }, { key: 'under_30', label: 'Under 30 days', count: 4 }, { key: 'date_unknown', label: 'Date unknown', count: 12 }] };
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub({ cards, coverage, bands }), listOpenTasks: noTasks });
  assert.equal(vm.quiet, false);
  assert.equal(vm.total, 7);
  assert.equal(vm.lines.length, 5);
  assert.deepEqual(vm.more, { count: 2, note: '+2 more on Today', lines: 2, unusual: 0, events: 0 });
  assert.deepEqual(vm.lines.map((l) => l.kind), ['unusual', 'unusual', 'unusual', 'show', 'release']);
  assert.equal(vm.lines[0].figure.value, 8851);
  assert.equal(vm.lines[0].figure.usual, 18);
  assert.deepEqual(vm.lines[0].account, { platform: 'instagram', handle: '@handle1' });
  assert.equal(vm.lines[3].route.name, 'event-calendar');
  assert.equal(vm.lines[3].figure.value, 1);
  // The two beyond the cap are the Needs-you lines: the missing reading and the 3 due pitches (undated never due).
  const all = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub({ cards: {}, coverage, bands }), listOpenTasks: noTasks });
  const missing = all.lines.find((l) => l.kind === 'missing');
  assert.ok(missing, 'an account with no reading is a Needs-you line');
  assert.match(missing.text, /No TikTok reading since Sep 12/);
  const pitches = all.lines.find((l) => l.kind === 'pitches');
  assert.equal(pitches.figure.value, 3);
  const n1 = notificationOf(vm);
  assert.equal(n1.title, 'Friday digest · top 5 of 7');
  assert.equal(n1.body.split('\n').length, 5);
});

test('notification lines are at most 48 characters and start with the first name', () => {
  const db = freshDb();
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'x', venue: 'The Extraordinarily Long Venue Name Of The Midwest Ballroom',
    localStart: '2026-10-04T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  const cards = { 'acc-mel': [audienceCard(1, 1234567, { kind: 'release', releaseTitle: 'A Very Long Song Title That Goes On And On' })] };
  const tasks = () => [{ noteId: 't1', body: 'Post the flyer for the show on every account we have and then some more', due: '2026-09-30', eventTitle: 'Knuckleheads', eventId: null }];
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub({ cards }), listOpenTasks: tasks });
  assert.ok(vm.lines.length >= 3);
  for (const l of vm.lines) {
    assert.ok(l.notifyText.length <= 48, `${l.notifyText} (${l.notifyText.length})`);
    assert.match(l.notifyText, /^(Elias|Delia): /);
  }
  const task = vm.lines.find((l) => l.kind === 'tasks');
  assert.match(task.text, /2 days late/);
  assert.ok(clipNotify('x'.repeat(200)).length <= 48);
});

test('a stale artist names its own window; the digest names the newest once', () => {
  const db = freshDb();
  const cards = { 'acc-mel': [audienceCard(1, 500)], 'acc-delia': [audienceCard(2, 300)] };
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub({ cards, weekTo: { 'acc-delia': '2026-09-21' } }), listOpenTasks: noTasks });
  assert.equal(vm.windowLabel, '7 days to Sep 30');
  const max = vm.lines.find((l) => l.artistId === 'acc-mel');
  const kit = vm.lines.find((l) => l.artistId === 'acc-delia');
  assert.equal(max.window, null);
  assert.equal(kit.window, '7 days to Sep 21');
});

test('a past digest is byte-identical after the data changes; seen marks sit beside it', () => {
  const db = freshDb();
  const file = path.join(TEST_BASE, `store-${n}.json`);
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'A', venue: 'Venue A', localStart: '2026-10-05T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub(), listOpenTasks: noTasks });
  const rec = store.saveDigest(file, vm, { nowMs: Date.parse(NOW) });
  const before = JSON.stringify(store.loadDigest(file, rec.digestId));
  // The data moves on: another show, the old one renamed.
  ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'B', venue: 'Venue B', localStart: '2026-10-06T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  db.prepare("UPDATE events SET venue = 'Renamed'").run();
  vm.lines.push({ kind: 'mutated' });
  assert.equal(JSON.stringify(store.loadDigest(file, rec.digestId)), before);
  // A later digest gets prev/next links; the list is newest first.
  const rec2 = store.saveDigest(file, composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: briefStub(), listOpenTasks: noTasks }), { nowMs: Date.parse(NOW) + 7 * 86400000 });
  const first = store.loadDigest(file, rec.digestId);
  assert.equal(first.nextId, rec2.digestId);
  assert.equal(store.loadDigest(file).digestId, rec2.digestId);
  assert.deepEqual(store.listDigests(file).map((d) => d.digestId), [rec2.digestId, rec.digestId]);
  // Seen state: local, per line, never inside the frozen VM.
  assert.deepEqual(store.markSeen(file, rec.digestId, 0, { nowMs: Date.parse(NOW) }), { ok: true });
  assert.equal(store.loadDigest(file, rec.digestId).lines[0].seenAt, NOW);
  assert.equal(store.markSeen(file, rec.digestId, 9).ok, false);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.digests[0].vm.lines[0].seenAt, null, 'the frozen VM is untouched by seen marks');
});

test('the store keeps 52 digests and reads a missing or broken file as empty', () => {
  const file = path.join(TEST_BASE, 'keep.json');
  for (let i = 0; i < 55; i += 1) store.saveDigest(file, { ok: true, quiet: true, total: 0, lines: [] }, { nowMs: Date.parse(NOW) + i * 7 * 86400000 });
  assert.equal(store.listDigests(file).length, 52);
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(store.listDigests(file), []);
  assert.equal(store.loadDigest(file).ok, false);
  // Critic F8: the next save moves the unreadable file aside, never over it.
  const warn = console.warn; console.warn = () => {};
  try { store.saveDigest(file, { ok: true, quiet: true, total: 0, lines: [] }, { nowMs: Date.parse(NOW) }); } finally { console.warn = warn; }
  const aside = fs.readdirSync(TEST_BASE).filter((f) => f.startsWith('keep.json.corrupt-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(TEST_BASE, aside[0]), 'utf8'), '{not json', 'the old bytes are kept');
  assert.equal(store.listDigests(file).length, 1);
  assert.equal(store.loadDigest(path.join(TEST_BASE, 'absent.json')).code, 'E_NONE');
});

test('no DB answers ok:false, never throws', () => {
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, {});
  assert.equal(vm.ok, false);
  assert.equal(vm.quiet, false);
});

// ── revision 1: the critic's repros (U11a-critic1/repro.cjs), as tests ──────

const chip = (platform, name, grade = 'current', accounts = 1) => ({ lane: 'team', platform, name, grade, accounts, date: '2026-09-30' });
const onlyCov = (fn) => (db, { accountId }) => ({ ok: true, week: { to: '2026-09-30' }, cards: [], coverage: { all: fn(accountId) }, needsYou: { pitchesWaiting: { bands: [] } } });

test('F1: campaign / other / release_milestone inside 7 days never sit beside a quiet digest', () => {
  for (const type of ['campaign', 'other', 'release_milestone']) {
    const db = freshDb();
    ev.createEvent({ accountId: 'acc-mel', type, title: `T-${type}`, localStart: '2026-10-04T10:00', tz: 'America/Chicago' }, { db, now: NOW });
    ev.createEvent({ accountId: 'acc-mel', type: 'show', title: 'Later', venue: 'recordBar', localStart: '2026-10-17T20:00', tz: 'America/Chicago' }, { db, now: NOW });
    const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: onlyCov(() => [chip('instagram', 'Instagram')]), listOpenTasks: noTasks });
    const soon = eventsSoon({ now: NOW }, { db });
    assert.equal(soon.next, null, `${type}: not a "soon" line (one type rule)`);
    // Critic N1 (rev 2): events:next-up names every type, so a planning mark
    // in the window is not a quiet week. It is counted, never a line.
    assert.equal(vm.quiet, false, `${type}: not quiet while Next-up can name it`);
    assert.equal(vm.lines.length, 0);
    assert.equal(vm.more.events, 1);
    assert.equal(vm.more.count, 1);
    assert.equal(vm.more.note, '+1 more on Calendar');
    assert.deepEqual(notificationOf(vm), { title: 'Friday digest', subtitle: '7 days to Sep 30', body: '1 event in 7 days · on Calendar' });
    assert.equal(vm.events.then && vm.events.then.day, '2026-10-17', `${type}: then names the next show, never the ${type}`);
    assert.equal(vm.events.then.type, 'show');
    // Every type, on request, still sees the row (nothing hidden from callers who ask).
    assert.equal(eventsSoon({ now: NOW, types: null }, { db }).next.type, type);
  }
});

test('F3: an incomplete source or an unreadable artist is never a quiet week', () => {
  const db = freshDb();
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, {
    db, listOpenTasks: noTasks,
    loadBrief: onlyCov((id) => (id === 'acc-mel' ? [chip('instagram', 'Instagram'), chip('spotify', 'Spotify', 'incomplete')] : [chip('tiktok', 'TikTok', 'incomplete')])),
  });
  assert.equal(vm.quiet, false);
  assert.equal(vm.coverage.accountsMissing, 2);
  const inc = vm.lines.filter((l) => l.kind === 'missing' && l.grade === 'incomplete');
  assert.equal(inc.length, 2);
  assert.ok(inc.some((l) => l.artistId === 'acc-delia' && /^Delia: TikTok reading incomplete/.test(l.notifyText)));
  assert.notEqual(notificationOf(vm).body, 'Quiet week: everything within usual.');

  const vm2 = composeDigest({ artists: ARTISTS, now: NOW }, {
    db, listOpenTasks: noTasks,
    loadBrief: (d, o) => { if (o.accountId === 'acc-delia') throw new Error('x'); return onlyCov(() => [chip('instagram', 'Instagram')])(d, o); },
  });
  assert.equal(vm2.quiet, false);
  assert.equal(vm2.coverage.unreadable, 1);
  const un = vm2.lines.find((l) => l.grade === 'unreadable');
  assert.equal(un.artistId, 'acc-delia');
  assert.equal(un.figure.value, null, 'not read is never 0');
  assert.equal(un.notifyText, 'Delia: Not read this week');
});

test('F4: two accounts on one platform carry the handle in the line and the banner', () => {
  const db = freshDb();
  const card = (h, v) => ({ kind: 'audience', platform: 'instagram', distance: 5, kicker: { platform: 'instagram', platformName: 'Instagram', account: h }, change: { value: v, rounded: true }, passport: { noun: 'followers' }, door: {} });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, {
    db, listOpenTasks: noTasks,
    loadBrief: (d, o) => ({ ...onlyCov(() => [chip('instagram', 'Instagram', 'current', 2)])(d, o), cards: o.accountId === 'acc-mel' ? [card('@eliasthornepiano', 1200), card('@mrsynthman', 1150)] : [] }),
  });
  const ig = vm.lines.filter((l) => l.kind === 'unusual');
  assert.equal(ig.length, 2);
  assert.notEqual(ig[0].notifyText, ig[1].notifyText);
  assert.notEqual(ig[0].text, ig[1].text);
  for (const l of ig) {
    assert.ok(l.notifyText.includes(l.account.handle), l.notifyText);
    assert.ok(l.text.includes(l.account.handle), l.text);
    assert.ok(l.notifyText.length <= 48);
    assert.match(l.notifyText, /^Elias: @/);
  }
  assert.equal(ig.find((l) => l.account.handle === '@mrsynthman').notifyText, 'Elias: @mrsynthman ≈ +1,150 followers');
  // One account on the platform: no handle in the text (the sub-line has it).
  const single = composeDigest({ artists: ARTISTS, now: NOW }, {
    db, listOpenTasks: noTasks,
    loadBrief: (d, o) => ({ ...onlyCov(() => [chip('instagram', 'Instagram')])(d, o), cards: o.accountId === 'acc-mel' ? [card('@eliasthornepiano', 1200)] : [] }),
  });
  assert.equal(single.lines[0].text, 'Instagram followers ≈ +1,200');
  // A missing chip covering 2 accounts says so.
  const miss = composeDigest({ artists: ARTISTS, now: NOW }, { db, listOpenTasks: noTasks, loadBrief: onlyCov(() => [chip('instagram', 'Instagram', 'missing', 2)]) });
  assert.match(miss.lines[0].text, /^No Instagram \(2 accounts\) reading since Sep 30$/);
  assert.equal(miss.lines[0].account.accounts, 2);
});

test('F6: press and radio events keep their kind; an org-wide event leads with "Team"', () => {
  const db = freshDb();
  ev.createEvent({ accountId: null, type: 'press', title: 'Pitchfork interview', localStart: '2026-10-04T10:00', tz: 'America/Chicago' }, { db, now: NOW });
  ev.createEvent({ accountId: 'acc-mel', type: 'press', title: 'KCUR interview', localStart: '2026-10-05T10:00', tz: 'America/Chicago' }, { db, now: NOW });
  ev.createEvent({ accountId: 'acc-delia', type: 'radio_tv_sync', title: 'KKFI session', localStart: '2026-10-06T10:00', tz: 'America/Chicago' }, { db, now: NOW });
  ev.createEvent({ accountId: 'acc-delia', type: 'show', title: 'K', venue: 'Knuckleheads', localStart: '2026-10-07T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: onlyCov(() => [chip('instagram', 'Instagram')]), listOpenTasks: noTasks });
  const kinds = vm.lines.map((l) => [l.kind, l.eventType]);
  assert.deepEqual(kinds, [['press', 'press'], ['press', 'press'], ['radio', 'radio_tv_sync'], ['show', 'show']]);
  assert.match(vm.lines[0].notifyText, /^Team: Pitchfork interview/);
  assert.match(vm.lines[1].notifyText, /^Elias: KCUR interview/);
  assert.deepEqual(vm.events.byKind, { show: 1, press: 2, radio: 1 });
  assert.equal(vm.events.count, 4);
});

// ── revision 2: the critic's repros (U11a-critic2/repro2.cjs), as tests ──────

function nextUpIpc(db) {
  const h = {};
  registerCalendarHandlers({ ipcMain: { handle: (c, f) => { h[c] = f; } }, CHANNELS, validateSender: () => true, deps: { db, now: () => NOW } });
  assert.equal(typeof h[CHANNELS.EVENTS.NEXT_UP], 'function', 'events:next-up is registered');
  return (payload) => h[CHANNELS.EVENTS.NEXT_UP]({ sender: {} }, payload);
}

test('N1: the registered events:next-up handler never names an event in 7 days beside a quiet digest (all six types)', async () => {
  const types = ['show', 'press', 'radio_tv_sync', 'campaign', 'other', 'release_milestone'];
  const inWindow = (r, to) => !!(r && r.event && r.event.centralDay <= to);
  for (const type of types) {
    for (const where of ['in', 'out']) {
      const db = freshDb();
      const day = where === 'in' ? '2026-10-03' : '2026-10-12';
      ev.createEvent({ accountId: 'acc-mel', type, title: `T-${type}`, venue: 'recordBar', localStart: `${day}T10:00`, tz: 'America/Chicago' }, { db, now: NOW });
      const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: onlyCov(() => [chip('instagram', 'Instagram')]), listOpenTasks: noTasks });
      const call = nextUpIpc(db);
      const to = eventsSoon({ now: NOW }, { db }).to;
      for (const payload of [{ accountId: 'acc-mel' }, {}]) {
        const r = await call(payload);
        assert.ok(r && 'event' in r, `${type}: next-up answered ${JSON.stringify(r)}`);
        if (vm.quiet) assert.equal(inWindow(r, to), false, `${type}/${where}: quiet digest beside next-up ${r.event && r.event.type} ${r.event && r.event.centralDay}`);
        if (inWindow(r, to)) assert.equal(vm.quiet, false);
      }
      assert.equal(vm.quiet, where === 'out', `${type}/${where}: quiet only when nothing is in the window`);
      db.close();
    }
  }
});

test('N2: an event on an archived account blocks quiet and is counted, never an empty non-quiet digest', async () => {
  const db = freshDb();
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?)').run('acc-old', 'Old Act', NOW, NOW, NOW);
  ev.createEvent({ accountId: 'acc-old', type: 'show', title: 'Old show', venue: 'Old venue', localStart: '2026-10-03T20:00', tz: 'America/Chicago' }, { db, now: NOW });
  const vm = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: onlyCov(() => [chip('instagram', 'Instagram')]), listOpenTasks: noTasks });
  const r = await nextUpIpc(db)({});
  assert.equal(r.event && r.event.centralDay, '2026-10-03', 'the org-wide Next-up can name it');
  assert.equal(vm.quiet, false);
  assert.equal(vm.lines.length, 0);
  assert.equal(vm.events.count, 0);
  assert.equal(vm.events.unlisted, 1);
  assert.equal(vm.more.count, 1);
  assert.equal(vm.more.note, '+1 more on Calendar');
  assert.ok(notificationOf(vm), 'a non-quiet digest with something to say gets a banner');
  // Beside real lines, the note names both places.
  const vm2 = composeDigest({ artists: ARTISTS, now: NOW }, { db, loadBrief: onlyCov(() => [chip('instagram', 'Instagram', 'missing')]), listOpenTasks: noTasks });
  assert.equal(vm2.lines.length, 2);
  assert.equal(vm2.more.note, '+1 more on Calendar');
  assert.equal(vm2.total, 2, 'total counts lines; unlisted events sit in more.events');
  db.close();
});

test('N3: a store file that exists but cannot be read is moved aside, never overwritten', { skip: process.getuid && process.getuid() === 0 }, () => {
  const file = path.join(TEST_BASE, 'eacces.json');
  store.saveDigest(file, { ok: true, quiet: true, total: 0, lines: [] }, { nowMs: Date.parse(NOW) });
  store.saveDigest(file, { ok: true, quiet: true, total: 0, lines: [] }, { nowMs: Date.parse(NOW) + 7 * 86400000 });
  const before = fs.readFileSync(file, 'utf8');
  fs.chmodSync(file, 0o000);
  const warn = console.warn; console.warn = () => {};
  try {
    assert.deepEqual(store.listDigests(file), []);
    store.saveDigest(file, { ok: true, quiet: true, total: 0, lines: [] }, { nowMs: Date.parse(NOW) + 14 * 86400000 });
  } finally { console.warn = warn; }
  const aside = fs.readdirSync(TEST_BASE).filter((f) => f.startsWith('eacces.json.corrupt-'));
  assert.equal(aside.length, 1, 'the unreadable file is kept aside');
  fs.chmodSync(path.join(TEST_BASE, aside[0]), 0o600);
  assert.equal(fs.readFileSync(path.join(TEST_BASE, aside[0]), 'utf8'), before, 'the two frozen digests are intact');
  assert.equal(store.listDigests(file).length, 1);
  // A file that is simply absent is still empty, with nothing moved aside.
  assert.equal(store.loadDigest(path.join(TEST_BASE, 'never.json')).code, 'E_NONE');
});
