'use strict';
require('../electron/calendar/artist-rules').DEFAULT_TITLE_RULES.push({ phrase: 'Frost and Feathers', artistName: 'Elias Thorne' });

// U1 (UI-17-BUILD-PLAN §1.1): calendar:* IPC handlers. Google is the in-process
// fake (tests/fixtures/fake-google); no request ever leaves the process.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, freshDb, memSecrets, CHANNELS } = require('./fixtures/v17-ipc-calendar-harness');
const { createCalendarService } = require('../electron/v17-services');
const { createFakeGoogle } = require('./fixtures/fake-google');
const { writeChannels, titleRulesFromSettings } = require('../electron/ipc/calendar-handlers');

const EMAIL = 'boss@greendoor.example';
const OCT = { from: '2026-10-01', to: '2026-10-31' };
// The owner's OAuth client (G1), stored where the calendar service reads it.
function configuredSecrets() {
  const s = memSecrets();
  s.data.google = { calendar: { clientId: 'cid' } };
  return s;
}
const tokenOf = (secrets, email) => {
  const e = secrets.getEntry('google', 'calendar');
  return e && e.accounts && e.accounts[email] ? e.accounts[email].refreshToken : null;
};

function spyFetch() {
  const calls = [];
  const fn = async (url) => { calls.push(url); return { error: 'network', status: 0 }; };
  fn.calls = calls;
  return fn;
}

function googleHarness(extraDeps = {}) {
  const g = createFakeGoogle();
  g.addCalendar(EMAIL, { summary: 'Boss', primary: true });
  g.addCalendar('shows@group', { summary: 'Shows' });
  g.addEvent('shows@group', {
    id: 'gig-1', summary: 'Frost and Feathers at Knuckleheads', location: 'Knuckleheads, Kansas City, MO',
    start: { dateTime: '2026-10-18T20:00:00-05:00' }, end: { dateTime: '2026-10-18T22:00:00-05:00' },
  });
  const authCalls = [];
  const h = harness({
    deps: {
      secretStore: configuredSecrets(),
      fetchImpl: g.fetchImpl,
      authorize: async (opts) => { authCalls.push(opts); return { refreshToken: g.refreshToken, scope: 'https://www.googleapis.com/auth/calendar.readonly' }; },
      ...extraDeps,
    },
  });
  return { g, h, authCalls };
}

test('U1 calendar: connect with no client id answers gcal_not_configured and makes no request', async () => {
  const fetchImpl = spyFetch();
  let authorized = 0;
  const h = harness({ deps: { fetchImpl, authorize: async () => { authorized += 1; return {}; } } });
  const out = await h.invoke(CHANNELS.CALENDAR.CONNECT);
  assert.deepEqual([out.ok, out.code], [false, 'gcal_not_configured']);
  assert.equal(typeof out.error, 'string');
  assert.equal(authorized, 0);
  assert.equal(fetchImpl.calls.length, 0);
  const st = await h.invoke(CHANNELS.CALENDAR.STATUS);
  assert.deepEqual([st.configured, st.connected], [false, false]);
  const rd = await h.invoke(CHANNELS.CALENDAR.READ, {});
  assert.deepEqual([rd.ok, rd.skipped], [true, 'not-configured']);
  assert.equal(fetchImpl.calls.length, 0);
});

test('U1 calendar: read with no connected account makes no request', async () => {
  const fetchImpl = spyFetch();
  const h = harness({ deps: { secretStore: configuredSecrets(), fetchImpl } });
  const rd = await h.invoke(CHANNELS.CALENDAR.READ, { force: true });
  assert.deepEqual([rd.ok, rd.skipped], [true, 'not-connected']);
  assert.equal(fetchImpl.calls.length, 0);
});

test('U1 calendar: scope mismatch keeps the agreed wording', async () => {
  const h = harness({ deps: { secretStore: configuredSecrets(), authorize: async () => ({ error: 'gcal_scope_mismatch' }) } });
  const out = await h.invoke(CHANNELS.CALENDAR.CONNECT);
  assert.deepEqual([out.ok, out.code, out.error], [false, 'gcal_scope_mismatch', 'Sign-in did not grant read-only Calendar access.']);
});

test('U1 calendar: connect -> tick -> read -> title rules -> disconnect', async () => {
  const { g, h, authCalls } = googleHarness();
  const con = await h.invoke(CHANNELS.CALENDAR.CONNECT);
  assert.equal(con.ok, true, JSON.stringify(con));
  assert.equal(con.accountEmail, EMAIL);
  assert.equal(authCalls[0].clientId, 'cid');
  assert.equal(con.sources.length, 2);
  assert.ok(con.sources.every((s) => s.enabled === false && s.kind === 'personal'), 'found calendars start unticked and personal');
  assert.equal(JSON.stringify(con).includes(g.refreshToken), false, 'the refresh token never crosses IPC');
  // Keyed by the discovered account email; never in the reply.
  assert.equal(tokenOf(h.deps.secretStore, EMAIL), g.refreshToken);
  assert.deepEqual(Object.keys(h.deps.secretStore.data.google), ['calendar'], 'one entry holds the client and the tokens');

  const st = await h.invoke(CHANNELS.CALENDAR.STATUS);
  assert.deepEqual([st.configured, st.connected, st.accounts], [true, true, [EMAIL]]);
  assert.equal(JSON.stringify(st).includes(g.refreshToken), false);

  const shows = con.sources.find((s) => s.calendarId === 'shows@group');
  const set = await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, enabled: true, kind: 'shows' });
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.deepEqual([set.source.enabled, set.source.kind], [true, 'shows']);

  const rd = await h.invoke(CHANNELS.CALENDAR.READ, { force: true });
  assert.equal(rd.ok, true, JSON.stringify(rd));
  assert.equal(rd.results.length, 1);
  const list = await h.invoke(CHANNELS.EVENTS.LIST, OCT);
  assert.equal(list.events.length, 1);
  assert.equal(list.events[0].accountId, 'acc-mel', 'the default title rule: Frost and Feathers is Elias');

  // Read again at once: fresh, no request.
  const before = g.requests.length;
  const again = await h.invoke(CHANNELS.CALENDAR.READ, {});
  assert.equal(again.skipped, 'fresh');
  assert.equal(g.requests.length, before);

  // The owner moves the phrase to Delia: the stored event follows at once.
  const rules = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES);
  assert.deepEqual([rules.custom, rules.rules], [false, [{ phrase: 'Frost and Feathers', accountId: 'acc-mel' }]]);
  const rs = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [{ phrase: 'Frost and Feathers', accountId: 'acc-delia' }] });
  assert.equal(rs.ok, true, JSON.stringify(rs));
  assert.equal(rs.remapped, 1);
  assert.equal((await h.invoke(CHANNELS.EVENTS.LIST, OCT)).events[0].accountId, 'acc-delia');
  assert.deepEqual(titleRulesFromSettings(h.settingsStore.value), [{ phrase: 'Frost and Feathers', accountId: 'acc-delia' }]);
  // A calendar's artist re-map uses the SAME rules (artistFor): the title rule still wins.
  const art = await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, accountId: 'acc-mel' });
  assert.equal(art.ok, true);
  assert.equal((await h.invoke(CHANNELS.EVENTS.LIST, OCT)).events[0].accountId, 'acc-delia');
  const bad = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [{ phrase: 'x', accountId: 'acc-nobody' }] });
  assert.equal(bad.code, 'E_INVALID');

  const dis = await h.invoke(CHANNELS.CALENDAR.DISCONNECT, { accountEmail: EMAIL });
  assert.deepEqual([dis.ok, dis.unticked], [true, 1]);
  assert.equal(tokenOf(h.deps.secretStore, EMAIL), null);
  const st2 = await h.invoke(CHANNELS.CALENDAR.STATUS);
  assert.equal(st2.connected, false);
  assert.equal(st2.sources.length, 2, 'sources stay');
  assert.ok(st2.sources.every((s) => !s.enabled), 'unticked');
  const n = g.requests.length;
  assert.equal((await h.invoke(CHANNELS.CALENDAR.READ, { force: true })).skipped, 'not-connected');
  assert.equal(g.requests.length, n);
});

test('U1 calendar: load, day posts and the pre-migration shape', async () => {
  const h = harness();
  const load = await h.invoke(CHANNELS.CALENDAR.LOAD, { ...OCT, layers: ['shows', 'releases'] });
  assert.equal(load.available, true);
  assert.ok(Array.isArray(load.layers) && Array.isArray(load.windows) && typeof load.days === 'object');
  assert.equal((await h.invoke(CHANNELS.CALENDAR.LOAD, { from: '2026-01-01', to: '2026-12-31' })).code, 'E_INVALID', 'a grid is never a year');
  const dp = await h.invoke(CHANNELS.CALENDAR.DAY_POSTS, { day: '2026-10-18' });
  assert.deepEqual([dp.available, dp.posts], [true, []]);
  const { DatabaseSync } = require('node:sqlite');
  const old = harness({ db: new DatabaseSync(':memory:') });
  const st = await old.invoke(CHANNELS.CALENDAR.STATUS);
  assert.deepEqual([st.available, st.connected], [false, false]);
});

test('U1 calendar: listing pages are https pages of their own site', async () => {
  const h = harness();
  const ok = await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, {
    pages: { 'acc-mel': { songkick: 'https://www.songkick.com/artists/123-elias-thorne', bandsintown: '' } },
    billedAs: { 'Frost and Feathers': 'acc-mel' },
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const got = await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES);
  assert.deepEqual(got, { pages: { 'acc-mel': { songkick: 'https://www.songkick.com/artists/123-elias-thorne' } }, billedAs: { 'Frost and Feathers': 'acc-mel' } });
  for (const url of ['http://www.songkick.com/a', 'https://evil.example/songkick.com', 'https://user:pw@songkick.com/a', 'javascript:alert(1)', 'https://songkick.com.evil.io/a']) {
    const out = await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages: { 'acc-mel': { songkick: url } }, billedAs: {} });
    assert.equal(out.code, 'E_INVALID', url);
  }
  assert.equal((await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages: { 'acc-nobody': { songkick: 'https://songkick.com/a' } } })).code, 'E_INVALID');
  assert.equal((await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages: { 'acc-mel': { myspace: 'https://myspace.com/a' } } })).code, 'E_INVALID');
});

test('U1: a foreign frame is refused on every channel, and writes honour writeRefusal', async () => {
  const h = harness({ validateSender: () => { throw new Error('Blocked IPC from foreign frame'); } });
  const mine = ['CALENDAR', 'EVENTS', 'TASKS'].flatMap((ns) => Object.values(CHANNELS[ns]));
  assert.equal(h.handle.size, mine.length, 'every calendar/events/tasks channel is registered here');
  for (const ch of mine) {
    const out = await h.invoke(ch, {});
    assert.deepEqual([out.ok, out.code], [false, 'E_SENDER'], ch);
  }
  const ro = harness({ deps: { writeRefusal: () => ({ ok: false, code: 'E_DB_READ_ONLY', error: 'read-only' }) } });
  for (const ch of writeChannels(CHANNELS)) {
    assert.equal((await ro.invoke(ch, {})).code, 'E_DB_READ_ONLY', ch);
  }
  assert.equal((await ro.invoke(CHANNELS.EVENTS.LIST, OCT)).available, true, 'reads still answer');
});

// Critic U1-C1 repro: main's calendar service (U4) and these handlers share one
// sign-in. Connect through the handlers, then read through the SAME service.
test('U1 calendar: with main\'s calendar service wired, connect -> tick -> read reads', async () => {
  const g = createFakeGoogle();
  g.addCalendar(EMAIL, { summary: 'Boss', primary: true });
  g.addCalendar('shows@group', { summary: 'Shows' });
  g.addEvent('shows@group', {
    id: 'gig-1', summary: 'Frost and Feathers at Knuckleheads', location: 'Knuckleheads, Kansas City, MO',
    start: { dateTime: '2026-10-18T20:00:00-05:00' }, end: { dateTime: '2026-10-18T22:00:00-05:00' },
  });
  const db = freshDb();
  const secrets = configuredSecrets();
  const authorize = async () => ({ refreshToken: g.refreshToken, scope: 'https://www.googleapis.com/auth/calendar.readonly' });
  const svc = createCalendarService({
    secretStore: secrets, getDb: () => db, fetchImpl: g.fetchImpl, now: () => Date.parse('2026-10-01T15:00:00Z'),
    googleClient: { ...require('../electron/calendar/google-client'), authorize },
  });
  const h = harness({ db, deps: { secretStore: secrets, getCalendarService: () => svc, fetchImpl: g.fetchImpl } });
  assert.equal((await h.invoke(CHANNELS.CALENDAR.STATUS)).configured, true);
  const con = await h.invoke(CHANNELS.CALENDAR.CONNECT);
  assert.equal(con.ok, true, JSON.stringify(con));
  assert.deepEqual(svc.connectedAccounts(), [EMAIL], 'the service sees the sign-in');
  const st = await h.invoke(CHANNELS.CALENDAR.STATUS);
  assert.deepEqual([st.connected, st.accounts], [true, [EMAIL]]);
  const shows = con.sources.find((s) => s.calendarId === 'shows@group');
  assert.equal((await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, enabled: true, kind: 'shows' })).ok, true);
  const rd = await h.invoke(CHANNELS.CALENDAR.READ, { force: true });
  assert.equal(rd.ok, true, JSON.stringify(rd));
  assert.equal(rd.skipped, undefined);
  assert.ok(rd.results.length > 0, 'the read reached the ticked calendar');
  assert.equal(typeof rd.results[0].errors, 'number', 'errors cross as a count');
  assert.equal((await h.invoke(CHANNELS.EVENTS.LIST, OCT)).events.length, 1);
  const dis = await h.invoke(CHANNELS.CALENDAR.DISCONNECT, { accountEmail: EMAIL.toUpperCase() });
  assert.deepEqual([dis.ok, dis.unticked], [true, 1]);
  assert.deepEqual(svc.connectedAccounts(), []);
});

// Critic U1-C4 repro: two reads asked at the same moment share one Google read,
// and freshness is per account (15 minutes), not "any calendar read lately".
test('U1 calendar: concurrent reads share one read; freshness is the service\'s 15 minutes', async () => {
  const setup = async () => {
    const { g, h } = googleHarness();
    const con = await h.invoke(CHANNELS.CALENDAR.CONNECT);
    const shows = con.sources.find((s) => s.calendarId === 'shows@group');
    await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, enabled: true, kind: 'shows' });
    return { g, h, before: g.requests.length };
  };
  const one = await setup();
  assert.equal((await one.h.invoke(CHANNELS.CALENDAR.READ, { force: true })).ok, true);
  const single = one.g.requests.length - one.before;
  assert.ok(single > 0);
  const two = await setup();
  const [a, b] = await Promise.all([two.h.invoke(CHANNELS.CALENDAR.READ, { force: true }), two.h.invoke(CHANNELS.CALENDAR.READ, { force: true })]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(two.g.requests.length - two.before, single, 'two asks at once made the requests of one read');
  // Not forced and read moments ago: fresh, no request.
  const n = two.g.requests.length;
  assert.equal((await two.h.invoke(CHANNELS.CALENDAR.READ, {})).skipped, 'fresh');
  assert.equal(two.g.requests.length, n);
});

// Critic U1-C3 repro: a refusal partway through changes nothing.
test('U1 calendar: source-set is all or nothing', async () => {
  const { h } = googleHarness();
  const con = await h.invoke(CHANNELS.CALENDAR.CONNECT);
  const shows = con.sources.find((s) => s.calendarId === 'shows@group');
  const row = () => h.db.prepare('SELECT display_name, kind, account_id, enabled FROM calendar_sources WHERE id = ?').get(shows.id);
  const before = { ...row() };
  const r1 = await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, displayName: 'Changed', kind: 'bogus' });
  assert.equal(r1.ok, false);
  assert.deepEqual({ ...row() }, before, 'the name did not change');
  const r2 = await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, kind: 'shows', accountId: 'acc-nobody' });
  assert.deepEqual([r2.ok, r2.error], [false, 'Unknown artist.']);
  assert.deepEqual({ ...row() }, before, 'the kind did not change');
  const r3 = await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: shows.id, displayName: 'Shows 2026', kind: 'shows', accountId: 'acc-mel', enabled: true });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.deepEqual([r3.source.displayName, r3.source.kind, r3.source.accountId, r3.source.enabled], ['Shows 2026', 'shows', 'acc-mel', true]);
  assert.equal((await h.invoke(CHANNELS.CALENDAR.SOURCE_SET, { sourceId: 'nope', enabled: true })).code, 'E_NOT_FOUND');
});

// Critic U1-C2 repro: a DB before the 1.7 migrations answers empty shapes.
test('U1: every read on a pre-migration DB answers a shape, never E_INTERNAL', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const old = harness({ db: new DatabaseSync(':memory:') });
  const { CALENDAR, EVENTS, TASKS } = CHANNELS;
  assert.deepEqual(await old.invoke(EVENTS.DEDUPE_CANDIDATES, { id: 'e1' }), []);
  assert.deepEqual(await old.invoke(TASKS.TEMPLATES, {}), []);
  for (const [ch, p] of [[TASKS.FOR_EVENT, { eventId: 'e1' }], [TASKS.OPEN, {}], [TASKS.FLAGGED, {}]]) {
    assert.deepEqual(await old.invoke(ch, p), { available: false, tasks: [] }, ch);
  }
  const tr = await old.invoke(CALENDAR.TITLE_RULES);
  assert.deepEqual([tr.available, tr.custom], [false, false]);
  for (const [ch, p] of [
    [CALENDAR.LOAD, OCT], [CALENDAR.DAY_POSTS, { day: '2026-10-18' }], [CALENDAR.STATUS], [CALENDAR.LISTING_PAGES],
    [EVENTS.LIST, OCT], [EVENTS.GET, { id: 'e1' }], [EVENTS.DELETED, {}], [EVENTS.PENDING_DUPLICATES, OCT],
    [EVENTS.NEXT_UP, {}], [EVENTS.CHART_MARKERS, OCT], [EVENTS.CONTACTS, {}],
  ]) {
    const out = await old.invoke(ch, p);
    assert.notEqual(out && out.code, 'E_INTERNAL', `${ch} ${JSON.stringify(out)}`);
  }
  assert.equal((await old.invoke(EVENTS.PENDING_DUPLICATES, OCT)).available, false);
  const rd = await old.invoke(CALENDAR.READ, { force: true });
  assert.equal(rd.ok, true);
});

// Critic U1-R1-5 repro: settings writes on a pre-migration DB never answer E_INTERNAL.
test('U1: title-rules-set and listing-pages-set on an empty DB answer a shape', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const old = harness({ db: new DatabaseSync(':memory:') });
  assert.deepEqual(await old.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages: {} }), { ok: true, pages: {}, billedAs: {} });
  assert.deepEqual(await old.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [] }), { ok: true, remapped: 0 });
  const unknown = await old.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [{ phrase: 'Elias', accountId: 'acc-mel' }] });
  assert.deepEqual([unknown.ok, unknown.code], [false, 'E_INVALID']);
});

// Critic U1-R1-4 repro: a failed settings save never carries fs text.
test('U1: a settings-save failure answers fixed copy, a blocked save its own message', async () => {
  const failing = (r) => ({ loadSettings: () => ({}), async savePartialSettings() { return r; } });
  const leak = harness({ deps: { settingsStore: failing({ success: false, message: "EACCES: permission denied, open '/Users/alec/Library/Application Support/fanmetrics/settings.json'" }) } });
  const out = await leak.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [] });
  assert.deepEqual(out, { ok: false, code: 'E_SETTINGS', error: 'Settings could not be saved.' });
  const blocked = harness({ deps: { settingsStore: failing({ success: false, blocked: true, message: 'Settings are locked while a restore runs.' }) } });
  const b = await blocked.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages: {} });
  assert.deepEqual(b, { ok: false, code: 'E_SETTINGS_BLOCKED', error: 'Settings are locked while a restore runs.' });
});

// Critic U1-C6 repros.
test('U1: done must be a boolean; reserved keys never vanish silently', async () => {
  const h = harness();
  const ev = (await h.invoke(CHANNELS.EVENTS.CREATE, {
    accountId: 'acc-mel', type: 'show', title: 'Elias at Knuckleheads', venue: 'Knuckleheads', tz: 'America/Chicago', localStart: '2026-11-14T20:00',
  })).event;
  assert.equal((await h.invoke(CHANNELS.EVENTS.SET_LISTING, { eventId: ev.id, site: 'songkick', done: 'false' })).code, 'E_INVALID');
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const pages = JSON.parse(`{"${key}": {"songkick": "https://songkick.com/a"}}`);
    assert.equal((await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages })).code, 'E_INVALID', key);
    const billedAs = JSON.parse(`{"${key}": "acc-mel"}`);
    assert.equal((await h.invoke(CHANNELS.CALENDAR.LISTING_PAGES_SET, { pages: {}, billedAs })).code, 'E_INVALID', key);
  }
});

test('U1 calendar (rev1): a count range outside from..to is E_INVALID, never zero counts', async () => {
  const h = harness();
  const OCTR = { from: '2026-10-01', to: '2026-10-31' };
  const bad = await h.invoke(CHANNELS.CALENDAR.LOAD, { ...OCTR, countFrom: '2026-09-28', countTo: '2026-10-31' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_INVALID');
  const late = await h.invoke(CHANNELS.CALENDAR.LOAD, { ...OCTR, countFrom: '2026-10-05', countTo: '2026-11-02' });
  assert.equal(late.code, 'E_INVALID');
  const good = await h.invoke(CHANNELS.CALENDAR.LOAD, { ...OCTR, countFrom: '2026-10-05', countTo: '2026-10-11' });
  assert.equal(good.available, true);
  assert.equal(good.error, undefined);
  assert.equal(good.ok, undefined);
});

test('U1 calendar (rev1): a read-model error on load is mapped to E_INVALID', async () => {
  const crm = require('../electron/v2/read-models/event-calendar-read-model');
  const orig = crm.loadEventCalendar;
  crm.loadEventCalendar = () => ({ available: true, error: 'bad-count-range', shows: { count: 0, connected: false } });
  try {
    const h = harness();
    const out = await h.invoke(CHANNELS.CALENDAR.LOAD, { from: '2026-10-01', to: '2026-10-31' });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'E_INVALID');
    assert.equal(out.shows, undefined, 'no zero counts cross');
  } finally { crm.loadEventCalendar = orig; }
});

// Critic U1-C1-L1 repro: a failed read carries a top-level code and fixed copy.
test('U1 calendar (rev2): a failed calendar:read answers a top-level code and error', async () => {
  const svc = {
    configured: () => true,
    readIfStale: async () => ({ ok: false, results: [{ sourceId: 's1', ok: false, error: 'gcal_auth_failed', errors: ['raw google text'] }], candidates: [] }),
  };
  const h = harness({ deps: { getCalendarService: () => svc } });
  const out = await h.invoke(CHANNELS.CALENDAR.READ, { force: true });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'gcal_auth_failed');
  assert.equal(typeof out.error, 'string');
  assert.equal(JSON.stringify(out).includes('raw google text'), false);
  const svc2 = { configured: () => true, readIfStale: async () => ({ ok: false, results: [{ sourceId: 's1', ok: false }], candidates: [] }) };
  const out2 = await harness({ deps: { getCalendarService: () => svc2 } }).invoke(CHANNELS.CALENDAR.READ, {});
  assert.deepEqual([out2.ok, out2.code, out2.error], [false, 'gcal_read_failed', 'Some calendars could not be read.']);
});

// Critic U1-C1-L3 repros: rules:null restores the defaults; a failed remap is not a failed save.
test('U1 calendar (rev2): title rules reset with rules:null; a remap failure answers pendingRemap', async () => {
  const h = harness();
  const empty = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [] });
  assert.equal(empty.ok, true);
  assert.deepEqual(await h.invoke(CHANNELS.CALENDAR.TITLE_RULES), { rules: [], custom: true });
  const reset = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: null });
  assert.equal(reset.ok, true, JSON.stringify(reset));
  const back = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES);
  assert.deepEqual([back.custom, back.rules], [false, [{ phrase: 'Frost and Feathers', accountId: 'acc-mel' }]]);

  const cal = require('../electron/v2/write-models/calendar-sync');
  const orig = cal.reapplyArtists;
  cal.reapplyArtists = () => { throw new Error('boom /Users/x/db'); };
  try {
    const out = await h.invoke(CHANNELS.CALENDAR.TITLE_RULES_SET, { rules: [{ phrase: 'Frost and Feathers', accountId: 'acc-delia' }] });
    assert.deepEqual(out, { ok: true, remapped: null, pendingRemap: true });
    assert.deepEqual(titleRulesFromSettings(h.settingsStore.value), [{ phrase: 'Frost and Feathers', accountId: 'acc-delia' }]);
  } finally { cal.reapplyArtists = orig; }
});
