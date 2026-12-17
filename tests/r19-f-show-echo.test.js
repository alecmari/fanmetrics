'use strict';

// 1.9 Plan F task 7 (X3): show echo, and the city's standing on Next up.
// HIGH RISK: a percent built on the wrong pair of readings, or on a different
// period, looks as believable as the right one. Each edge the brief names is
// pinned here: the fixed period, the 7-day wait, a city missing on a side, a
// zero or missing base, the rounded service, too few other cities, captures
// after now, and the missing-city cases.

const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../electron/v2/read-models/correlation-read-model');
const { loadShowEcho, nextUpStanding, ECHO_RULES } = require('../electron/v2/read-models/show-echo-read-model');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');
const { softDeleteEvent, cancelEvent, mergeEvents, createEvent } = require('../electron/v2/write-models/events');
const { world } = require('./helpers/r19-f-world');

const NOW = '2026-11-15T12:00:00.000Z';
const worlds = [];
test.after(() => { for (const x of worlds) x.close(); });

const OTHER = (i) => `Other City ${String(i).padStart(2, '0')}`;

// The brief's world. opts: dropDenverAfter (no Denver row in the 10-12
// Spotify capture), otherCities (how many other cities sit in both readings).
function build({ dropDenverAfter = false, otherCities = 20 } = {}) {
  const w = world({ now: NOW });
  worlds.push(w);
  w.account('acc-mel', 'Elias Thorne');
  const sp = (captured_at, name, listeners, extra = {}) => w.geo({ platform_key: 'spotify', period: '', captured_at, name, code: 'US', listeners, ...extra });

  // Spotify, period '': the pair is 09-28 (before) and 10-12 (after).
  sp('2026-09-28', 'Denver', 400, { region: 'CO' });
  if (!dropDenverAfter) sp('2026-10-12', 'Denver', 456, { region: 'CO' });
  for (let i = 0; i < otherCities; i += 1) {
    const before = 1000 + i * 100;
    // One city moves +40%; the rest +3%, so the median stays +3%.
    const after = i === 0 ? before * 1.4 : before * 1.03;
    sp('2026-09-28', OTHER(i), before);
    sp('2026-10-12', OTHER(i), Math.round(after));
  }
  if (otherCities >= 20) {
    // A 21st city in both readings, smallest by before: cut from the top 20.
    sp('2026-09-28', 'Small Town', 50);
    sp('2026-10-12', 'Small Town', 500);
    // A big city only before, and one only after: never in "others".
    sp('2026-09-28', 'Gone City', 9000);
    sp('2026-10-12', 'New City', 9000);
  }
  // Inside the 7-day wait: never the after reading.
  sp('2026-10-08', 'Denver', 999, { region: 'CO' });
  sp('2026-10-08', OTHER(1), 1);
  // Another period, inside the after window: never paired with ''.
  for (const [name, n] of [['Denver', 5000], [OTHER(0), 1], [OTHER(1), 1], [OTHER(2), 1]]) {
    w.geo({ platform_key: 'spotify', period: 'last_28_days', captured_at: '2026-10-11', name, code: 'US', listeners: n });
  }
  // Next up: Denver 368 on 09-14 and 412 (7th) on 11-09, 56 days apart.
  sp('2026-09-14', 'Denver', 368, { region: 'CO' });
  sp('2026-09-14', 'Big One', 9000);
  sp('2026-11-09', 'Denver', 412, { region: 'CO' });
  for (let i = 0; i < 6; i += 1) sp('2026-11-09', `Above ${i}`, 1000 + i);
  sp('2026-11-09', 'Below', 100);

  // YouTube Music: Denver 1,000 -> 2,000 (rounded service).
  for (const [day, denver] of [['2026-09-28', 1000], ['2026-10-12', 2000]]) {
    w.geo({ platform_key: 'youtubemusic', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: denver });
    for (let i = 0; i < 6; i += 1) w.geo({ platform_key: 'youtubemusic', period: '', captured_at: day, name: OTHER(i), code: 'US', listeners: 5000 + i });
  }

  const show = w.show({ accountId: 'acc-mel', title: 'Elias Thorne live', city: 'Denver, CO', venue: 'Bluebird Theater', day: '2026-10-04' });
  const future = w.show({ accountId: 'acc-mel', title: 'Elias Thorne live', city: 'Denver, CO', venue: 'Ogden Theatre', day: '2026-12-03' });
  const tulsa = w.show({ accountId: 'acc-mel', title: 'Elias Thorne live', city: 'Tulsa, OK', venue: 'Cains', day: '2026-09-20' });
  const press = createEvent({ accountId: 'acc-mel', type: 'press', title: 'Interview', allDay: true, startDay: '2026-10-20', city: 'Denver, CO' }, { db: w.db, now: NOW }).event;
  const gone = w.show({ accountId: 'acc-mel', title: 'Elias Thorne live', city: 'Denver, CO', venue: 'Gothic', day: '2026-10-25' });
  softDeleteEvent({ id: gone.id }, { db: w.db, now: NOW });

  // Three distinct commenters name Denver (one twice).
  const postId = w.post({ account_id: 'acc-mel' });
  for (const [author, text] of [['fan_a', 'come to Denver'], ['fan_b', 'Denver please'], ['fan_c', 'denver!!'], ['fan_a', 'Denver again']]) {
    w.comment({ account_id: 'acc-mel', post_id: postId, author_name: author, text });
  }
  return { w, showId: show.id, futureShowId: future.id, tulsaShowId: tulsa.id, pressId: press.id, deletedShowId: gone.id };
}

const base = build();
const w = base.w;
const { showId, futureShowId, tulsaShowId, pressId, deletedShowId } = base;
const noImpact = () => ({ notComputable: { reason: 'no-metric-data' } });

function echoIn(wx, eventId, opts = {}) {
  return loadShowEcho(wx.db, { accountId: 'acc-mel', eventId, now: NOW, impact: noImpact, ...opts });
}
function echo(opts = {}) { return echoIn(w, showId, opts); }
function echoOf(id) { return echoIn(w, id); }
function nextUp(opts = {}) { return nextUpStanding(w.db, { accountId: 'acc-mel', now: NOW, ...opts }); }
function sp(r) { return r.platforms.find((p) => p.platformKey === 'spotify'); }

function allTexts(...objs) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  objs.forEach(walk);
  return out;
}

test('the rules are the brief\'s', () => {
  assert.deepEqual({ ...ECHO_RULES }, { AFTER_MIN_DAYS: 7, AFTER_MAX_DAYS: 35, OTHERS_TOP: 20, OTHERS_MIN: 5, STANDING_WEEKS: 8, STANDING_SLACK_DAYS: 10, beforeMaxDays: 35, minBase: 20 });
});

test('the echo pairs the last reading before with the first one a week after, in one period', () => {
  const r = echo();
  assert.equal(r.available, true);
  assert.equal(r.placeKey, 'city:denver|US');
  const s = sp(r);
  assert.equal(s.period, '');
  assert.deepEqual([s.before.day, s.after.day], ['2026-09-28', '2026-10-12']);
  assert.deepEqual([s.before.listeners, s.after.listeners], [400, 456]);
  assert.equal(Math.round(s.change * 100), 14);
  assert.equal(s.change, (456 - 400) / 400);
  assert.equal(s.changeReason, null);
  assert.deepEqual([s.others.n, Math.round(s.others.median * 100)], [20, 3]);
  assert.equal(s.others.othersReason, null);
  assert.equal(s.text, 'Denver +14%; your other top 20 cities +3%');
  assert.ok(s.before.sourceFacts && s.after.sourceFacts);
  assert.equal(s.before.sourceFacts.capturedAt, null); // a bare day is not an instant
  assert.equal(s.changeNote, 'Between the readings of Sep 28 and Oct 12');
});

test('others: the show city, one-side cities and the 21st city are left out', () => {
  const o = sp(echo()).others;
  assert.equal(o.n, 20);
  assert.ok(!o.cities.some((c) => /denver/i.test(c.name)));
  assert.ok(!o.cities.some((c) => c.name === 'Gone City' || c.name === 'New City' || c.name === 'Small Town'));
});

test('YouTube Music gets no change', () => {
  const yt = echo().platforms.find((p) => p.platformKey === 'youtubemusic');
  assert.deepEqual([yt.change, yt.changeReason], [null, 'rounded-counts']);
  assert.equal(yt.others.median, null);
  assert.equal(yt.others.othersReason, 'rounded-counts');
  assert.equal(yt.text, 'YouTube Music gives rounded counts, so no change is shown');
});

test('a city missing after the show is not a fall', () => {
  const b = build({ dropDenverAfter: true });
  assert.equal(echoIn(b.w, null).reason, 'not-a-show'); // no id: guard
  const s = sp(echoIn(b.w, b.showId));
  assert.deepEqual([s.change, s.changeReason], [null, 'not-in-top-after']);
  assert.equal(s.after.listeners, null);
  assert.equal(s.after.status, 'not-in-top');
  assert.equal(s.text, "Not in this platform's top cities after the show");
  // The other cities still compare.
  assert.equal(s.others.n, 20);
});

test('a city missing before the show is not a rise', () => {
  const b = build();
  b.w.db.prepare("DELETE FROM audience_geo WHERE platform_key = 'spotify' AND captured_at = '2026-09-28' AND name = 'Denver'").run();
  const s = sp(echoIn(b.w, b.showId));
  assert.deepEqual([s.change, s.changeReason], [null, 'not-in-top-before']);
  assert.equal(s.text, "Not in this platform's top cities before the show");
});

test('a zero or missing base gives no percent', () => {
  for (const [val, text] of [[0, 'No listeners before the show to compare with'], [null, 'Listed before the show, with no listener figure']]) {
    const b = build();
    b.w.db.prepare("UPDATE audience_geo SET listeners = ? WHERE platform_key = 'spotify' AND captured_at = '2026-09-28' AND name = 'Denver'").run(val);
    const s = sp(echoIn(b.w, b.showId));
    assert.deepEqual([s.change, s.changeReason], [null, 'no-base']);
    assert.equal(s.text, text);
  }
});

test('listed after the show with no figure is not a fall', () => {
  const b = build();
  b.w.db.prepare("UPDATE audience_geo SET listeners = NULL WHERE platform_key = 'spotify' AND captured_at = '2026-10-12' AND name = 'Denver'").run();
  const s = sp(echoIn(b.w, b.showId));
  assert.deepEqual([s.change, s.changeReason], [null, 'no-figure-after']);
  assert.equal(s.after.status, 'no-figure');
});

test('no reading after yet: says when one can be', () => {
  const r = echo({ now: '2026-10-09T12:00:00.000Z' });
  const s = r.platforms.find((p) => p.platformKey === 'spotify');
  assert.deepEqual([s.changeReason, s.afterFrom], ['waiting-for-after', '2026-10-11']);
  assert.equal(s.change, null);
  assert.equal(s.after, null);
  assert.equal(s.before.day, '2026-09-28');
  assert.equal(s.text, 'Waiting for a reading on or after Oct 11');
  assert.equal(s.others.median, null);
});

test('captures after now are never read, and another period is never the after', () => {
  // 10-11 18:00 Central: the '' reading of 10-12 has not happened yet; the
  // last_28_days reading of 10-11 has, and must not stand in for it.
  const s = sp(echo({ now: '2026-10-11T23:00:00.000Z' }));
  assert.equal(s.period, '');
  assert.equal(s.changeReason, 'waiting-for-after');
  assert.equal(s.after, null);
});

test('a reading on show day + 6 is too soon; show day + 35 is the last day', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const g = (day, n) => x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: n });
  g('2026-08-01', 100); // show day: counts as before
  g('2026-08-07', 900); // + 6
  g('2026-09-05', 150); // + 35
  g('2026-09-06', 999); // + 36
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver', day: '2026-08-01' });
  const s = sp(echoIn(x, ev.id));
  assert.deepEqual([s.before.day, s.after.day], ['2026-08-01', '2026-09-05']);
  assert.equal(s.change, 0.5);
  assert.equal(s.others.othersReason, 'too-few-cities');
  assert.equal(s.text, 'Denver +50%; too few of your other cities are in both readings to compare');

  // No reading inside the window and the window has closed: not "waiting".
  x.db.prepare("DELETE FROM audience_geo WHERE captured_at = '2026-09-05'").run();
  const t = sp(echoIn(x, ev.id));
  assert.equal(t.changeReason, 'no-after-in-window');
  assert.equal(t.text, 'No reading from Aug 8 to Sep 5');
});

test('no reading before the show', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2026-08-20', name: 'Denver', code: 'US', listeners: 100 });
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver', day: '2026-08-01' });
  const s = sp(echoIn(x, ev.id));
  assert.deepEqual([s.change, s.changeReason, s.before], [null, 'no-reading-before', null]);
  assert.equal(s.text, 'No reading before the show');
});

test('fewer than five other cities: no comparison', () => {
  const b = build({ otherCities: 4 });
  const r = echoIn(b.w, b.showId);
  assert.equal(r.platforms[0].platformKey, 'spotify');
  assert.equal(r.platforms[0].others.median, null);
  assert.equal(r.platforms[0].others.n, 4);
  assert.equal(r.platforms[0].others.othersReason, 'too-few-cities');
  assert.equal(Math.round(r.platforms[0].change * 100), 14);
});

test('a falling city carries a neutral line', () => {
  const b = build();
  b.w.db.prepare("UPDATE audience_geo SET listeners = 380 WHERE platform_key = 'spotify' AND captured_at = '2026-10-12' AND name = 'Denver'").run();
  const s = sp(echoIn(b.w, b.showId));
  assert.equal(s.text, 'Denver −5%; your other top 20 cities +3%');
  assert.equal(s.changeNote, 'Between the readings of Sep 28 and Oct 12');
});

test('a show not yet played, a press day, a city nobody lists', () => {
  assert.equal(echoOf(futureShowId).reason, 'not-yet');
  assert.equal(echoOf(pressId).reason, 'not-a-show');
  assert.equal(echoOf(tulsaShowId).reason, 'city-not-in-lists');
  assert.equal(echoOf(deletedShowId).reason, 'not-a-show');
  assert.equal(echoOf('no-such-event').reason, 'not-a-show');
  for (const id of [futureShowId, pressId, tulsaShowId]) {
    const r = echoOf(id);
    assert.equal(r.available, false);
    assert.deepEqual(r.platforms, []);
    assert.equal(r.artistWide, null);
    assert.equal(r.heldHere.thisMacOnly, true);
  }
});

test('another artist\'s show is not this artist\'s show', () => {
  const ev = w.show({ accountId: 'acc-other', city: 'Denver, CO', day: '2026-10-05' });
  assert.equal(echoOf(ev.id).reason, 'not-a-show');
});

test('a city two places share is not guessed; an accent-free spelling joins', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  for (const [day, n] of [['2026-09-01', 100], ['2026-09-20', 120]]) {
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Paris', code: 'FR', region: 'Ile-de-France', listeners: n });
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Paris', code: 'US', region: 'TX', listeners: n / 10 });
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'São Paulo', code: 'BR', listeners: n * 2 });
  }
  const bare = x.show({ accountId: 'acc-mel', city: 'Paris', day: '2026-09-05' });
  assert.equal(echoIn(x, bare.id).reason, 'several-places');
  const tx = x.show({ accountId: 'acc-mel', city: 'Paris, TX', day: '2026-09-06' });
  const r = echoIn(x, tx.id);
  assert.equal(r.placeKey, 'city:paris|US');
  assert.equal(sp(r).before.listeners, 10);
  const sao = x.show({ accountId: 'acc-mel', city: 'Sao Paulo', day: '2026-09-07' });
  const s = echoIn(x, sao.id);
  assert.equal(s.placeKey, 'city:sao paulo|BR');
  assert.equal(sp(s).change, 0.2);
});

test('the artist-wide line is the impact window as it returns, or null', () => {
  const calls = [];
  const out = { anchorDate: '2026-10-04', lift: 120, liftPct: 0.02, notComputable: null };
  const r = echo({ impact: (acc, opts) => { calls.push([acc, opts]); return out; } });
  assert.equal(r.artistWide, out);
  assert.deepEqual(calls, [['acc-mel', { event: { type: 'event', id: showId }, metricKey: 'monthlyListeners' }]]);
  assert.equal(echo().artistWide, null);
  assert.equal(echo({ impact: () => { throw new Error('x'); } }).artistWide, null);
});

test('the impact window now resolves a calendar event', () => {
  assert.equal(C._resolveEventDate(w.db, 'acc-mel', { type: 'event', id: showId }), '2026-10-04');
  assert.equal(C._resolveEventDate(w.db, 'acc-mel', { type: 'event', id: deletedShowId }), null);
  assert.equal(C._resolveEventDate(w.db, 'acc-mel', { type: 'event', id: 'nope' }), null);
  assert.equal(C._resolveEventDate(w.db, 'acc-mel', { type: 'event' }), null);
});

test('a cancelled, merged-away or other artist\'s event resolves to no day', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  const a = x.show({ accountId: 'acc-mel', city: 'Denver', venue: 'A', day: '2026-10-01' });
  const b = x.show({ accountId: 'acc-mel', city: 'Denver', venue: 'B', day: '2026-10-02' });
  const c = x.show({ accountId: 'acc-mel', city: 'Denver', venue: 'C', day: '2026-10-03' });
  const other = x.show({ accountId: 'acc-other', city: 'Denver', day: '2026-10-04' });
  const all = createEvent({ accountId: null, type: 'show', title: 'Label night', allDay: true, startDay: '2026-10-05' }, { db: x.db, now: NOW }).event;
  cancelEvent({ id: a.id }, { db: x.db, now: NOW });
  assert.equal(mergeEvents({ keepId: c.id, dropId: b.id }, { db: x.db, now: NOW }).ok, true);
  assert.equal(C._resolveEventDate(x.db, 'acc-mel', { type: 'event', id: a.id }), null);
  assert.equal(C._resolveEventDate(x.db, 'acc-mel', { type: 'event', id: b.id }), null);
  assert.equal(C._resolveEventDate(x.db, 'acc-mel', { type: 'event', id: c.id }), '2026-10-03');
  assert.equal(C._resolveEventDate(x.db, 'acc-mel', { type: 'event', id: other.id }), null);
  assert.equal(C._resolveEventDate(x.db, 'acc-mel', { type: 'event', id: all.id }), '2026-10-05');
  // The four existing types are unchanged: a bare date still wins.
  assert.equal(C._resolveEventDate(x.db, 'acc-mel', { type: 'event', id: a.id, date: '2026-01-02' }), '2026-01-02');
});

test('Next up carries the standing in plain words', () => {
  const s = nextUpStanding(w.db, { accountId: 'acc-mel', now: '2026-11-15T12:00:00.000Z' });
  assert.equal(s.text, 'Denver, Dec 3 · 412 Spotify listeners, your 7th city, up 12% in 8 weeks · 3 fans asked for Denver');
  assert.equal(s.eventId, futureShowId);
  assert.equal(s.day, '2026-12-03');
  assert.equal(s.placeKey, 'city:denver|US');
  assert.equal(s.fansAsking, 3);
  const p = s.platforms.find((x) => x.platformKey === 'spotify');
  assert.deepEqual([p.listeners, p.rank, p.day], [412, 7, '2026-11-09']);
  assert.equal(p.change8w, (412 - 368) / 368);
  assert.equal(p.change8wReason, null);
  assert.equal(p.change8wNote, 'Between the readings of Sep 14 and Nov 9');
});

test('Next up: no 8-week change on a rounded service, and it does not lead the line', () => {
  const yt = nextUp().platforms.find((x) => x.platformKey === 'youtubemusic');
  assert.equal(yt.listeners, 2000);
  assert.deepEqual([yt.change8w, yt.change8wReason], [null, 'rounded-counts']);
});

test('Next up: no reading near 8 weeks back, or the city missing then, is said', () => {
  const b = build();
  b.w.db.prepare("UPDATE audience_geo SET captured_at = '2026-08-30' WHERE captured_at = '2026-09-14'").run(); // 71 days back: outside 56 ± 10
  // 09-28 is 42 days back, also outside.
  const p = nextUpStanding(b.w.db, { accountId: 'acc-mel', now: NOW }).platforms.find((x) => x.platformKey === 'spotify');
  assert.deepEqual([p.change8w, p.change8wReason], [null, 'no-reading-8-weeks-before']);
  const s = nextUpStanding(b.w.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.text, 'Denver, Dec 3 · 412 Spotify listeners, your 7th city · 3 fans asked for Denver');

  const c = build();
  c.w.db.prepare("DELETE FROM audience_geo WHERE captured_at = '2026-09-14' AND name = 'Denver'").run();
  const q = nextUpStanding(c.w.db, { accountId: 'acc-mel', now: NOW }).platforms.find((x) => x.platformKey === 'spotify');
  assert.deepEqual([q.change8w, q.change8wReason], [null, 'not-in-top-8-weeks-before']);
});

test('Next up: nothing next, or a press day next, gives null', () => {
  assert.equal(nextUp({ now: '2026-12-10T12:00:00.000Z' }), null);
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  createEvent({ accountId: 'acc-mel', type: 'press', title: 'Interview', allDay: true, startDay: '2026-11-20' }, { db: x.db, now: NOW });
  x.show({ accountId: 'acc-mel', city: 'Denver', day: '2026-11-25' });
  assert.equal(nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }), null);
});

test('Next up: no comments read is not 0 fans; comments that name nobody are 0', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 50 });
  x.show({ accountId: 'acc-mel', city: 'Denver', day: '2026-11-20' });
  let s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.fansAsking, null);
  assert.equal(s.text, 'Denver, Nov 20 · 50 Spotify listeners, your 1st city');
  x.comment({ account_id: 'acc-mel', post_id: x.post({}), author_name: 'z', text: 'great set' });
  s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.fansAsking, 0);
  assert.equal(s.text, 'Denver, Nov 20 · 50 Spotify listeners, your 1st city · No fans asked for Denver');
});

test('Next up: a city nobody lists keeps only its day', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 50 });
  x.show({ accountId: 'acc-mel', city: 'Tulsa, OK', day: '2026-11-20' });
  const s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.text, 'Tulsa, Nov 20');
  assert.deepEqual(s.platforms, []);
});

test('no cause words anywhere', () => {
  const b = build({ dropDenverAfter: true });
  const texts = allTexts(echo(), nextUp(), echo({ now: '2026-10-09T12:00:00.000Z' }), echoIn(b.w, b.showId),
    echoOf(futureShowId), echoOf(pressId), echoOf(tulsaShowId));
  assert.ok(texts.length > 10);
  for (const t of texts) assert.equal(causalVerbIn(t), null, t);
});

test('events and comments stay on this Mac', () => {
  assert.equal(echo().heldHere.thisMacOnly, true);
  assert.equal(nextUp().heldHere.thisMacOnly, true);
  assert.ok(echo().sourceFacts);
});

// Fix round 1, point 1: Apple writes every window at one captured_at
// (sync-import), so two periods share one capture instant. The row read must
// keep the chosen period, or the windows mix.
test('two periods at one captured_at never mix on the row read', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const ap = (at, period, name, listeners) => x.geo({ platform_key: 'applemusic', period, captured_at: at, name, code: 'US', listeners });
  for (const [at, d28, d7] of [['2026-09-28T15:00:00.000Z', 400, 5000], ['2026-10-12T15:00:00.000Z', 456, 9000]]) {
    ap(at, 'last_28_days', 'Denver', d28);
    ap(at, 'last_7_days', 'Denver', d7);
    for (let i = 0; i < 6; i += 1) {
      const b = 1000 + i * 100;
      ap(at, 'last_28_days', OTHER(i), at.startsWith('2026-09') ? b : Math.round(b * 1.03));
      ap(at, 'last_7_days', OTHER(i), at.startsWith('2026-09') ? 200 : 400);
    }
  }
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const a = echoIn(x, ev.id).platforms.find((p) => p.platformKey === 'applemusic');
  assert.equal(a.period, 'last_28_days');
  assert.deepEqual([a.before.listeners, a.after.listeners], [400, 456]);
  assert.deepEqual([a.others.n, Math.round(a.others.median * 100)], [6, 3]);
  assert.equal(a.text, 'Denver +14%; your other top 6 cities +3%');
});

// Fix round 1, point 2: Instagram stores cities with no country code.
test('a platform that stores cities with no code is the show city', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  for (const [day, s, i] of [['2026-09-28', 400, 300], ['2026-10-12', 456, 330]]) {
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: s });
    x.geo({ platform_key: 'instagram', period: null, captured_at: day, name: 'Denver', code: null, listeners: i });
  }
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const ig = echoIn(x, ev.id).platforms.find((p) => p.platformKey === 'instagram');
  assert.deepEqual([ig.before.status, ig.before.listeners, ig.changeReason], ['listed', 300, null]);
  assert.equal(Math.round(ig.change * 100), 10);
});

// Fix round 1, point 3: Instagram city figures are followers, never listeners.
test('the audience word comes from the platform', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'instagram', period: null, captured_at: '2026-09-14', name: 'Denver', code: null, listeners: 4000 });
  x.geo({ platform_key: 'instagram', period: null, captured_at: '2026-11-09', name: 'Denver', code: null, listeners: 5000 });
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-12-03' });
  const s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.text, 'Denver, Dec 3 · 5,000 Instagram followers, your 1st city, up 25% in 8 weeks');
  assert.equal(s.platforms[0].audience, 'followers');

  // A listener platform leads the line over a follower count.
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 412 });
  assert.match(nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }).text, /^Denver, Dec 3 · 412 Spotify listeners,/);

  // The echo's own sentences use the platform's word too.
  x.geo({ platform_key: 'instagram', period: null, captured_at: '2026-10-01', name: 'Denver', code: null, listeners: null });
  x.geo({ platform_key: 'instagram', period: null, captured_at: '2026-10-12', name: 'Denver', code: null, listeners: 10 });
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const ig = echoIn(x, ev.id).platforms.find((p) => p.platformKey === 'instagram');
  assert.equal(ig.changeReason, 'no-base');
  assert.equal(ig.text, 'Listed before the show, with no follower figure');
  for (const t of allTexts(echoIn(x, ev.id), nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }))) {
    if (/Instagram/.test(t)) assert.doesNotMatch(t, /listener/, t);
  }
});

// Fix round 1, point 4: the before reading is no more than 35 days before the
// show, and an old full pair in another period never replaces a recent one.
test('a before reading older than 35 days gives no percent', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const g = (day, n) => x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: n });
  g('2026-01-05', 100);
  g('2026-10-12', 456);
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const s = sp(echoIn(x, ev.id));
  assert.deepEqual([s.change, s.changeReason, s.before], [null, 'no-recent-reading-before', null]);
  assert.equal(s.lastBeforeDay, '2026-01-05');
  assert.equal(s.text, 'No reading in the 35 days before the show');
  assert.equal(s.others.median, null);
  // 35 days before is still recent; 36 is not.
  g('2026-08-29', 300);
  assert.equal(sp(echoIn(x, ev.id)).changeReason, 'no-recent-reading-before');
  g('2026-08-30', 400);
  const t = sp(echoIn(x, ev.id));
  assert.deepEqual([t.before.day, Math.round(t.change * 100)], ['2026-08-30', 14]);
});

test('a recent before with no after yet waits; an older full pair in another period does not stand in', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2026-10-01', name: 'Denver', code: 'US', listeners: 400 });
  x.geo({ platform_key: 'spotify', period: 'last_28_days', captured_at: '2026-06-01', name: 'Denver', code: 'US', listeners: 100 });
  x.geo({ platform_key: 'spotify', period: 'last_28_days', captured_at: '2026-10-15', name: 'Denver', code: 'US', listeners: 500 });
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const s = sp(echoIn(x, ev.id, { now: '2026-10-20T12:00:00.000Z' }));
  assert.equal(s.period, '');
  assert.equal(s.before.day, '2026-10-01');
  assert.deepEqual([s.change, s.changeReason], [null, 'waiting-for-after']);
});

// Fix round 1, point 5: another show in the same city between the two
// readings is named, and the figure stays.
test('another show here between the two readings is said', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  for (const [day, n] of [['2026-09-28', 400], ['2026-10-08', 420], ['2026-10-12', 456], ['2026-10-20', 470]]) {
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: n });
  }
  const a = x.show({ accountId: 'acc-mel', city: 'Denver, CO', venue: 'A', day: '2026-10-04' });
  const b = x.show({ accountId: 'acc-mel', city: 'Denver', venue: 'B', day: '2026-10-10' });
  x.show({ accountId: 'acc-mel', city: 'Tulsa, OK', venue: 'C', day: '2026-10-09' }); // another city: not named
  const sa = sp(echoIn(x, a.id));
  assert.equal(Math.round(sa.change * 100), 14);
  assert.deepEqual(sa.otherShowsInSpan, [{ eventId: b.id, day: '2026-10-10' }]);
  assert.equal(sa.otherShowsText, 'Another show here on Oct 10 falls between these readings');
  assert.equal(causalVerbIn(sa.otherShowsText), null);
  const sb = sp(echoIn(x, b.id));
  assert.deepEqual([sb.before.day, sb.after.day], ['2026-10-08', '2026-10-20']);
  assert.deepEqual(sb.otherShowsInSpan, []);
  assert.equal(sb.otherShowsText, null);
});

// Fix round 1, point 6: two readings inside the after window: the oldest is
// the after reading.
test('the after reading is the oldest one in the window', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  for (const [day, n] of [['2026-09-28', 400], ['2026-10-12', 456], ['2026-10-30', 999]]) {
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: n });
  }
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const s = sp(echoIn(x, ev.id));
  assert.equal(s.after.day, '2026-10-12');
  assert.equal(Math.round(s.change * 100), 14);
});

// Fix round 1, point 8: a percent is never built on a figure under 20.
test('a small base gives the two counts, never a percent', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const g = (day, name, n) => x.geo({ platform_key: 'spotify', period: '', captured_at: day, name, code: 'US', listeners: n });
  g('2026-09-28', 'Denver', 1);
  g('2026-10-12', 'Denver', 3);
  for (let i = 0; i < 6; i += 1) {
    g('2026-09-28', OTHER(i), 2);
    g('2026-10-12', OTHER(i), i < 3 ? 0 : 2);
  }
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const s = sp(echoIn(x, ev.id));
  assert.deepEqual([s.change, s.changeReason], [null, 'small-base']);
  assert.equal(s.text, 'Denver: 1 listener before the show, 3 after; too few to give a percent');
  assert.deepEqual([s.others.n, s.others.median, s.others.othersReason], [0, null, 'too-few-large-enough']);

  // A before of 19 is too small; 20 is enough. The floor is on the base only:
  // 20 -> 19 is a real -5%.
  x.db.prepare("UPDATE audience_geo SET listeners = 19 WHERE name = 'Denver' AND captured_at = '2026-09-28'").run();
  x.db.prepare("UPDATE audience_geo SET listeners = 25 WHERE name = 'Denver' AND captured_at = '2026-10-12'").run();
  assert.equal(sp(echoIn(x, ev.id)).changeReason, 'small-base');
  x.db.prepare("UPDATE audience_geo SET listeners = 20 WHERE name = 'Denver' AND captured_at = '2026-09-28'").run();
  assert.equal(sp(echoIn(x, ev.id)).change, 0.25);
  x.db.prepare("UPDATE audience_geo SET listeners = 19 WHERE name = 'Denver' AND captured_at = '2026-10-12'").run();
  assert.equal(sp(echoIn(x, ev.id)).change, -0.05);

  // Next up's 8-week change too.
  g('2026-09-14', 'Austin', 10);
  g('2026-11-09', 'Austin', 15);
  x.show({ accountId: 'acc-mel', city: 'Austin', day: '2026-12-03' });
  const p = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }).platforms[0];
  assert.deepEqual([p.listeners, p.change8w, p.change8wReason], [15, null, 'small-base']);
});

// Fix round 1, point 9: a rounded service's figure carries the house "≈".
test('a rounded figure on Next up carries the approximate mark', () => {
  const { APPROX_LEAD } = require('../electron/v2/read-models/presentation/platform-registry');
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'youtubemusic', period: '', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 2000 });
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-12-03' });
  const s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  // Final review m7: a rank among rounded values is partly alphabetical, so the
  // sentence leaves "your Nth city" out; the rank data field stays.
  assert.equal(s.text, `Denver, Dec 3 · ${APPROX_LEAD}2,000 YouTube Music listeners`);
  assert.deepEqual([s.platforms[0].rank, s.platforms[0].rankBasis], [1, 'position-in-list']);
});

// Fix round 1, point 10: a reading more than 14 days old is dated in the line
// and gives no 8-week change.
test('Next up dates an old reading and gives it no 8-week change', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const g = (day, n) => x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: n });
  g('2025-11-15', 300);
  g('2026-01-10', 412);
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-12-03' });
  let s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.asOf, '2026-01-10');
  assert.deepEqual([s.platforms[0].change8w, s.platforms[0].change8wReason], [null, 'reading-too-old']);
  assert.equal(s.text, 'Denver, Dec 3 · 412 Spotify listeners as of Jan 10, your 1st city');
  // 14 days old is still current.
  g('2026-09-06', 380);
  g('2026-11-01', 420);
  s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.asOf, '2026-11-01');
  assert.equal(s.text, 'Denver, Dec 3 · 420 Spotify listeners, your 1st city, up 11% in 8 weeks');
});

test('Next up asOf is the day of the reading the line uses', () => {
  assert.equal(nextUp().asOf, '2026-11-09');
});

// Fix round 2, item 1: minBase floors the figure a percent is divided by
// (the before figure) and nothing else. A city that falls below 20 after the
// show is a real fall, in the show city and in the others' median.
test('a fall below 20 after the show is still a fall, and stays in the median', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const g = (day, name, n) => x.geo({ platform_key: 'spotify', period: '', captured_at: day, name, code: 'US', listeners: n });
  g('2026-09-28', 'Denver', 400);
  g('2026-10-12', 'Denver', 456);
  for (let i = 0; i < 10; i += 1) {
    g('2026-09-28', OTHER(i), 400 + i);
    g('2026-10-12', OTHER(i), i < 5 ? 15 : 420 + i);
  }
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const s = sp(echoIn(x, ev.id));
  assert.equal(s.others.n, 10);
  assert.equal(Math.round(s.others.median * 100), -46);
  assert.equal(s.text, 'Denver +14%; your other top 10 cities −46%');

  x.db.prepare("UPDATE audience_geo SET listeners = 15 WHERE name = 'Denver' AND captured_at = '2026-10-12'").run();
  const t = sp(echoIn(x, ev.id));
  assert.deepEqual([t.changeReason, Math.round(t.change * 100)], [null, -96]);

  // Next up's 8-week change: a fall to 15 from 400 is a fall.
  g('2026-09-14', 'Austin', 400);
  g('2026-11-09', 'Austin', 15);
  x.show({ accountId: 'acc-mel', city: 'Austin', day: '2026-12-03' });
  const p = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }).platforms[0];
  assert.deepEqual([p.change8wReason, Math.round(p.change8w * 100)], [null, -96]);
});

// Fix round 2, item 2: cities that are in both readings but too small to be a
// base are not "missing from the readings".
test('too few other cities large enough says so, not that they are missing', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const g = (day, name, n) => x.geo({ platform_key: 'spotify', period: '', captured_at: day, name, code: 'US', listeners: n });
  g('2026-09-28', 'Denver', 400);
  g('2026-10-12', 'Denver', 456);
  for (const [i, b] of [[0, 1000], [1, 1100], [2, 1200], [3, 1300], [4, 5], [5, 10]]) {
    g('2026-09-28', OTHER(i), b);
    g('2026-10-12', OTHER(i), b * 2);
  }
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-10-04' });
  const s = sp(echoIn(x, ev.id));
  assert.deepEqual([s.others.n, s.others.median, s.others.othersReason], [4, null, 'too-few-large-enough']);
  assert.equal(s.text, 'Denver +14%; too few of your other cities had 20 or more listeners before the show to compare');
  // Fewer than five in both readings at all keeps its own reason and words.
  const b = build({ otherCities: 4 });
  const t = sp(echoIn(b.w, b.showId));
  assert.equal(t.others.othersReason, 'too-few-cities');
  assert.equal(t.text, 'Denver +14%; too few of your other cities are in both readings to compare');
});

// Fix round 2, item 3: each day is named once; the array keeps every show.
test('two shows here on one day name the day once', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  for (const [day, n] of [['2026-09-28', 400], ['2026-10-12', 456]]) {
    x.geo({ platform_key: 'spotify', period: '', captured_at: day, name: 'Denver', code: 'US', listeners: n });
  }
  const a = x.show({ accountId: 'acc-mel', city: 'Denver, CO', venue: 'Early', day: '2026-10-04' });
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', venue: 'Late', day: '2026-10-04' });
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', venue: 'Room One', day: '2026-10-08' });
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', venue: 'Room Two', day: '2026-10-08' });
  const s = sp(echoIn(x, a.id));
  assert.equal(s.otherShowsInSpan.length, 3);
  assert.deepEqual(s.otherShowsInSpan.map((o) => o.day), ['2026-10-04', '2026-10-08', '2026-10-08']);
  assert.equal(s.otherShowsText, 'Other shows here on Oct 4 and Oct 8 fall between these readings');
});

// Fix round 2, item 4a: a current reading leads Next up over one too old.
test('Next up leads with a current reading over an old one', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2025-12-20', name: 'Denver', code: 'US', listeners: 412 });
  x.geo({ platform_key: 'applemusic', period: 'l28', captured_at: '2026-09-14', name: 'Denver', code: 'US', listeners: 200 });
  x.geo({ platform_key: 'applemusic', period: 'l28', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 300 });
  x.show({ accountId: 'acc-mel', city: 'Denver, CO', day: '2026-12-03' });
  let s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.text, 'Denver, Dec 3 · 300 Apple Music listeners, your 1st city, up 50% in 8 weeks');
  assert.equal(s.asOf, '2026-11-09');
  // With no current reading at all, the old one leads, dated.
  x.db.prepare("DELETE FROM audience_geo WHERE platform_key = 'applemusic'").run();
  s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.text, 'Denver, Dec 3 · 412 Spotify listeners as of Dec 20, 2025, your 1st city');
});

// Final review m1: a Google hold (tentative) is not a show, so Next up gives no standing.
test('final m1: Next up gives null when the next show is a tentative hold', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', period: '', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 50 });
  const ev = x.show({ accountId: 'acc-mel', city: 'Denver', day: '2026-11-20' });
  assert.ok(nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }));
  // A Google row Google calls tentative (072 event_details.provider_hold).
  x.db.prepare("UPDATE events SET source = 'google' WHERE id = ?").run(ev.id);
  x.db.prepare('INSERT INTO event_details (event_id, provider_hold, updated_at) VALUES (?, 1, ?)').run(ev.id, NOW);
  assert.equal(nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW }), null);
});

// Final review m3: a show with no city leads with the owner's title, unless the
// title holds a cause word; then the sentence says "Next show" and the title
// stays unchanged in its data field.
test('final m3: an event title holding a cause word is not put inside the built sentence', () => {
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  const title = 'The show that caused the spike';
  assert.ok(causalVerbIn(title), 'the fixture title holds a cause word');
  x.show({ accountId: 'acc-mel', title, day: '2026-11-20' });
  const s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.name, title);
  assert.equal(s.text, 'Next show, Nov 20');
  assert.equal(causalVerbIn(s.text), null);
  const y = world({ now: NOW });
  worlds.push(y);
  y.account('acc-mel', 'Elias Thorne');
  y.show({ accountId: 'acc-mel', title: 'Club night', day: '2026-11-20' });
  assert.equal(nextUpStanding(y.db, { accountId: 'acc-mel', now: NOW }).text, 'Club night, Nov 20');
});

// Plan D task 0 (re-review m-c): an owner-typed city holding a cause word is
// never put inside Next up's built sentence; the sentence reads as it does
// for a show with no city (the title, or "Next show").
test('plan D 0.5: an owner-typed city holding a cause word is not put inside the built sentence', () => {
  const city = 'Caused By, ZZ';
  assert.ok(causalVerbIn(city), 'the fixture city holds a cause word');
  const x = world({ now: NOW });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.show({ accountId: 'acc-mel', title: 'Club night', city, day: '2026-11-20' });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'lovely set' });
  const s = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(s.name, 'Caused By', 'the owner\'s own city comes back unchanged as data');
  assert.equal(s.text, 'Club night, Nov 20');
  assert.equal(causalVerbIn(s.text), null);

  const y = world({ now: NOW });
  worlds.push(y);
  y.account('acc-mel', 'Elias Thorne');
  y.show({ accountId: 'acc-mel', title: 'The show that caused the spike', city, day: '2026-11-20' });
  const t = nextUpStanding(y.db, { accountId: 'acc-mel', now: NOW });
  assert.equal(t.text, 'Next show, Nov 20');
  assert.equal(causalVerbIn(t.text), null);
});
