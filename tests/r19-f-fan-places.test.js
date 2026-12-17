'use strict';

// 1.9 Plan F task 4 (X4): where fans ask for you. Comments that name a place,
// counted by distinct commenter, beside each platform's listeners for that
// place and the last show there. Ordinary words and shared names wait for the
// person's answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadFanPlaces } = require('../electron/v2/read-models/fan-places-read-model');
const { answerPlaceName } = require('../electron/v2/write-models/place-answers');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');
const { world } = require('./helpers/r19-f-world');

const NOW = '2026-11-15T15:00:00.000Z';
const worlds = [];
function mk() { const x = world({ now: NOW }); worlds.push(x); return x; }
test.after(() => { for (const x of worlds) x.close(); });

function maxWorld() {
  const w = mk();
  w.account('acc-mel', 'Elias Thorne');
  w.ins('account_platforms', { account_id: 'acc-mel', platform_key: 'instagram', username: 'eliasthorne' });
  const day = '2026-11-09';
  // Six bigger cities put Denver seventh on Spotify's list.
  [['Berlin', 'DE', 990], ['London', 'GB', 980], ['Chicago', 'US', 970], ['Toronto', 'CA', 960], ['Sydney', 'AU', 950], ['Seattle', 'US', 940]]
    .forEach(([name, code, listeners]) => w.geo({ platform_key: 'spotify', captured_at: day, name, code, listeners }));
  w.geo({ platform_key: 'spotify', captured_at: day, name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
  w.geo({ platform_key: 'spotify', captured_at: day, name: 'Reading', code: 'GB', listeners: 30 });
  w.geo({ platform_key: 'spotify', captured_at: day, name: 'Paris', code: 'FR', listeners: 50 });
  // Apple lists cities, but not Denver; its Paris is the one in Texas.
  w.geo({ platform_key: 'applemusic', captured_at: day, period: 'l28', name: 'Austin', code: 'US', listeners: 70 });
  w.geo({ platform_key: 'applemusic', captured_at: day, period: 'l28', name: 'Paris', code: 'US', region: 'TX', listeners: 12 });
  const post = w.post({ account_id: 'acc-mel' });
  const c = (author_name, text) => w.comment({ account_id: 'acc-mel', post_id: post, author_name, text });
  c('a', 'come to denver');
  c('b', 'DENVER pls');
  c('a', 'denver!!');
  c('c', 'reading this on the bus');
  c('d', 'paris??');
  c('@eliasthorne', 'denver');
  c(null, 'denver');
  w.show({ accountId: 'acc-mel', city: 'Denver, CO', venue: 'Ogden Theatre', day: '2026-06-14' });
  return w;
}

const w = maxWorld();
const WORDS = path.join(w.dir, 'words');
fs.writeFileSync(WORDS, 'reading\nnice\n');

function load(db = w.db) { return loadFanPlaces(db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS }); }
function rowFor(key, r = load()) { return r.places.find((p) => p.placeKey === key); }
function denverRow() { return rowFor('city:denver|US'); }
function emptyWorld() { const e = mk(); e.account('acc-mel', 'Elias Thorne'); return e; }

test('fans are distinct commenters, and the artist is not a fan', () => {
  const r = loadFanPlaces(w.db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS });
  const denver = r.places.find((p) => p.placeKey === 'city:denver|US');
  assert.equal(denver.fans, 2);
  assert.equal(denver.comments, 4);                 // a twice, b, and the one with no author
  assert.equal(denver.commentIds.length, 4);
});

test('listeners sit side by side, and a missing city is said, not zero', () => {
  const d = denverRow();
  assert.deepEqual(d.listeners.map((l) => [l.platformKey, l.listeners, l.status]),
    [['applemusic', null, 'not-in-top'], ['spotify', 412, 'listed']]);
  assert.equal(d.listeners[0].statusText, "Not in this platform's top cities");
  assert.equal(d.listeners[1].rank, 7);
  assert.ok(d.listeners[1].sourceFacts.source);
  assert.equal('total' in d, false);
});

test('the last show, or no show on record', () => {
  assert.deepEqual(denverRow().lastShow.day, '2026-06-14');
  assert.equal(denverRow().lastShow.venue, 'Ogden Theatre');
  assert.equal(rowFor('city:paris|FR'), undefined);   // Paris waits in toConfirm
});

test('ordinary words and shared names wait for an answer', () => {
  const r = load();
  assert.deepEqual(r.toConfirm.map((t) => [t.folded, t.ambiguity]).sort(), [['paris', 'several-places'], ['reading', 'ordinary-word']]);
  const paris = r.toConfirm.find((t) => t.folded === 'paris');
  assert.deepEqual(paris.candidates.sort(), ['city:paris|FR', 'city:paris|US']);
  assert.equal(paris.fans, 1);
});

test('an answer moves the name', () => {
  const x = maxWorld();
  answerPlaceName({ accountId: 'acc-mel', name: 'Reading', answer: 'not-place' }, { db: x.db, now: NOW });
  answerPlaceName({ accountId: 'acc-mel', name: 'Paris', answer: 'place', placeKey: 'city:paris|FR' }, { db: x.db, now: NOW });
  const r = load(x.db);
  assert.equal(r.toConfirm.length, 0);
  assert.equal(r.places.find((p) => p.placeKey === 'city:paris|FR').fans, 1);
  assert.equal(r.places.some((p) => p.name === 'Reading'), false);
  assert.equal(rowFor('city:paris|FR', r).lastShowText, 'No show on record');
  assert.equal(rowFor('city:paris|FR', r).lastShow, null);
});

test('it says the comments stay on this Mac', () => {
  assert.equal(load().heldHere.thisMacOnly, true);
  assert.equal(load().sourceFacts.source, 'scrape');
});

test('no comments: available, empty, and no zero rows', () => {
  const r = loadFanPlaces(emptyWorld().db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS });
  assert.deepEqual([r.available, r.places, r.toConfirm], [true, [], []]);
});

test('a window of days leaves older comments out', () => {
  const x = maxWorld();
  x.comment({ account_id: 'acc-mel', author_name: 'e', text: 'denver', posted_at: '2026-01-01T00:00:00.000Z' });
  assert.equal(rowFor('city:denver|US', load(x.db)).fans, 3);
  const r = loadFanPlaces(x.db, { accountId: 'acc-mel', days: 30, now: NOW, wordListPath: WORDS });
  assert.equal(rowFor('city:denver|US', r).fans, 2);
  assert.equal(r.window.days, 30);
});

test('every sentence is plain and uses no cause word', () => {
  const r = load();
  const texts = [r.heldHere.text, ...r.toConfirm.map((t) => t.text),
    ...r.places.flatMap((p) => [p.lastShowText, ...p.listeners.map((l) => l.statusText)])].filter(Boolean);
  assert.ok(texts.length > 2);
  for (const t of texts) { assert.equal(causalVerbIn(t), null, t); assert.doesNotMatch(t, /degraded/i); }
});

// Fix round 1: a city an older capture listed is still a place; for now it is not in the top list.
test('a city only an older capture listed still counts, and is not in the top list now', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-09-07', name: 'Denver', code: 'US', listeners: 380 });
  x.geo({ platform_key: 'spotify', captured_at: '2026-09-21', name: 'Berlin', code: 'DE', listeners: 900 });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });
  const d = rowFor('city:denver|US', load(x.db));
  assert.equal(d.fans, 1);
  assert.deepEqual(d.listeners.map((l) => [l.platformKey, l.listeners, l.status]), [['spotify', null, 'not-in-top']]);
});

// Fix round 1: an answered name counts under its answered key even when no capture lists that place.
test('an answered place no capture lists still counts, never dropped', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Berlin', code: 'DE', listeners: 900 });
  x.comment({ account_id: 'acc-mel', author_name: 'd', text: 'lyon??' });
  x.comment({ account_id: 'acc-mel', author_name: 'e', text: 'paname please' });
  // Final review F6: an answer must name a place the catalog held when it was
  // given. Lyon and Paris were song readings then; those rows are gone now.
  x.ins('releases', { id: 'rel-gone', account_id: 'acc-mel', title: 'Gone' });
  for (const name of ['Lyon', 'Paris']) {
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-gone', platform_key: 'applemusic', captured_at: '2026-10-01T10:00:00.000Z',
      period: 'l28', scope: 'city', code: 'FR', name, listeners: 5 });
  }
  answerPlaceName({ accountId: 'acc-mel', name: 'Lyon', answer: 'place', placeKey: 'city:lyon|FR' }, { db: x.db, now: NOW });
  answerPlaceName({ accountId: 'acc-mel', name: 'Paname', answer: 'place', placeKey: 'city:paris|FR' }, { db: x.db, now: NOW });
  x.db.prepare("DELETE FROM release_geo WHERE release_id = 'rel-gone'").run();
  const r = load(x.db);
  const lyon = rowFor('city:lyon|FR', r);
  assert.equal(lyon.fans, 1);
  assert.equal(lyon.name, 'Lyon');
  assert.deepEqual(lyon.listeners.map((l) => [l.platformKey, l.listeners, l.status]), [['spotify', null, 'not-in-top']]);
  assert.equal(rowFor('city:paris|FR', r).fans, 1, 'a name answered as another place counts there');
  assert.equal(r.toConfirm.length, 0);
});

// Fix round 1: a city in the list with no figure is not "not in the top".
test('a listed city with no listener figure says so', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Berlin', code: 'DE', listeners: 900 });
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: null });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'denver' });
  const l = rowFor('city:denver|US', load(x.db)).listeners[0];
  assert.deepEqual([l.listeners, l.status, l.statusText], [null, 'no-figure', 'Listed, with no listener figure']);
  assert.equal(causalVerbIn(l.statusText), null);
});

// Fix round 1: a rank says whether the platform gave it or it is the place in the list.
test('a rank carries its basis', () => {
  assert.deepEqual([denverRow().listeners[1].rank, denverRow().listeners[1].rankBasis], [7, 'position-in-list']);
  assert.equal(denverRow().listeners[0].rankBasis, null);
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 412, payload_json: '{"rank":12}' });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'denver' });
  const l = rowFor('city:denver|US', load(x.db)).listeners[0];
  assert.deepEqual([l.rank, l.rankBasis], [12, 'stored']);
});

// Task 7 fix round 1, point 2: Instagram stores cities with no country code;
// its Denver is the one coded Denver, not "not in top".
test('a platform that stores cities with no code lists the one coded place of that name', () => {
  const w = mk();
  w.account('acc-mel', 'Elias Thorne');
  w.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
  w.geo({ platform_key: 'instagram', captured_at: '2026-11-09', period: null, name: 'Denver', code: null, listeners: 300 });
  const post = w.post({ account_id: 'acc-mel' });
  w.comment({ account_id: 'acc-mel', post_id: post, author_name: 'a', text: 'come to denver' });
  const r = loadFanPlaces(w.db, { accountId: 'acc-mel', now: NOW });
  const den = r.places.find((p) => p.placeKey === 'city:denver|US');
  const ig = den.listeners.find((l) => l.platformKey === 'instagram');
  assert.deepEqual([ig.listeners, ig.status], [300, 'listed']);
});

// Task 7 fix round 2, item 4b: a listed row with no figure says the
// platform's own word: followers on Instagram, listeners on Spotify.
test('a listed city with no figure uses the platform\'s audience word', () => {
  const w = mk();
  w.account('acc-mel', 'Elias Thorne');
  w.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: null });
  w.geo({ platform_key: 'instagram', captured_at: '2026-11-09', period: null, name: 'Denver', code: null, listeners: null });
  const post = w.post({ account_id: 'acc-mel' });
  w.comment({ account_id: 'acc-mel', post_id: post, author_name: 'a', text: 'come to denver' });
  const den = loadFanPlaces(w.db, { accountId: 'acc-mel', now: NOW }).places.find((p) => p.placeKey === 'city:denver|US');
  const by = Object.fromEntries(den.listeners.map((l) => [l.platformKey, [l.status, l.statusText]]));
  assert.deepEqual(by.instagram, ['no-figure', 'Listed, with no follower figure']);
  assert.deepEqual(by.spotify, ['no-figure', 'Listed, with no listener figure']);
});

// Final review F2: "today" is the Central day, as in show echo and Next up.
test('final F2: the evening before a show (UTC already the next day) is no last show', () => {
  const EVE = '2026-12-03T02:00:00.000Z'; // 8 pm Central on Dec 2
  const x = world({ now: EVE });
  worlds.push(x);
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-30', period: '', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
  x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', venue: 'Bluebird', day: '2026-12-03' });
  x.comment({ author_name: 'a', text: 'come to denver' });
  const r = loadFanPlaces(x.db, { accountId: 'acc-mel', now: EVE, wordListPath: WORDS });
  const denver = r.places.find((p) => p.placeKey === 'city:denver|US');
  assert.equal(denver.lastShow, null);
  assert.equal(denver.lastShowText, 'No show on record');
});

// Final review F3: with no comment held, X4 says so; once comments were read it does not.
test('final F3: no comments held carries a reason; comments read carry none', () => {
  const none = loadFanPlaces(emptyWorld().db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS });
  assert.deepEqual([none.available, none.places, none.reason], [true, [], 'no-comments-held']);
  const x = emptyWorld();
  x.comment({ author_name: 'a', text: 'lovely set' });
  const read = loadFanPlaces(x.db, { accountId: 'acc-mel', now: NOW, wordListPath: WORDS });
  assert.deepEqual([read.available, read.places, read.reason], [true, [], null]);
});

// Final review F4: each X4 listener figure says which window it counts and what kind of audience it is.
test('final F4: each listener entry carries its period and audience kind', () => {
  const x = emptyWorld();
  for (const [d, v] of [['2026-10-26', 380], ['2026-11-02', 400], ['2026-11-09', 412]]) {
    x.geo({ platform_key: 'spotify', captured_at: d, period: '', name: 'Denver', code: 'US', region: 'CO', listeners: v });
  }
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-12', period: 'last_28_days', name: 'Denver', code: 'US', region: 'CO', listeners: 2900 });
  x.geo({ platform_key: 'instagram', captured_at: '2026-11-12', period: 'l30', name: 'Denver', code: null, listeners: 300 });
  x.comment({ author_name: 'a', text: 'come to denver' });
  const ls = rowFor('city:denver|US', load(x.db)).listeners;
  assert.deepEqual(ls.map((l) => [l.platformKey, l.listeners, l.period, l.audience]),
    [['instagram', 300, 'l30', 'followers'], ['spotify', 2900, 'last_28_days', 'listeners']]);
});

// Final review F5: a posted_at the page gave as relative text ("2 days ago",
// Facebook) falls back to when the comment was read, so it stays in a days window.
test('final F5: an unparseable posted_at falls back to captured_at in a days window', () => {
  const x = emptyWorld();
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', period: '', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
  x.comment({ platform_key: 'facebook', author_name: 'a', text: 'come to denver', posted_at: '2 days ago', captured_at: '2026-11-14T10:00:00.000Z' });
  x.comment({ platform_key: 'instagram', author_name: 'b', text: 'denver please', posted_at: '2026-11-13T10:00:00.000Z', captured_at: '2026-11-14T10:00:00.000Z' });
  assert.equal(rowFor('city:denver|US', load(x.db)).fans, 2);
  const d30 = loadFanPlaces(x.db, { accountId: 'acc-mel', days: 30, now: NOW, wordListPath: WORDS });
  assert.equal(rowFor('city:denver|US', d30).fans, 2);
});

// Final review F8 (carried 7): the streaming-only "no figure" constant is gone;
// noFigureText(platformKey) gives the platform's own noun.
test('final F8: no fixed listener-noun "no figure" text is exported', () => {
  const FP = require('../electron/v2/read-models/fan-places-read-model');
  assert.equal(Object.hasOwn(FP, 'NO_FIGURE_TEXT'), false);
  assert.equal(FP.noFigureText('instagram'), 'Listed, with no follower figure');
});

// Plan D task 0 (re-review m-a): X4, the place page and Next up pick a
// platform's "now" period by one shared rule: the period of the newest
// capture; ties go to the period with the most captures.
function threeModels(x) {
  const { loadPlace } = require('../electron/v2/read-models/places-read-model');
  const { nextUpStanding } = require('../electron/v2/read-models/show-echo-read-model');
  const fan = loadFanPlaces(x.db, { accountId: 'acc-mel', now: NOW });
  const place = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
  const next = nextUpStanding(x.db, { accountId: 'acc-mel', now: NOW });
  return { fan: fan.places.find((p) => p.placeKey === 'city:denver|US'), place, next };
}

test('plan D 0.3: X4, the place page and Next up show one period and figure for a city', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'apple', captured_at: '2026-11-02', period: 'l28', name: 'Denver', code: 'US', listeners: 280 });
  x.geo({ platform_key: 'apple', captured_at: '2026-11-09', period: 'l28', name: 'Denver', code: 'US', listeners: 300 });
  // One capture holds both periods; l7 has the longer list.
  x.geo({ platform_key: 'apple', captured_at: '2026-11-09', period: 'l7', name: 'Denver', code: 'US', listeners: 90 });
  x.geo({ platform_key: 'apple', captured_at: '2026-11-09', period: 'l7', name: 'Boise', code: 'US', listeners: 10 });
  x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', day: '2026-11-20' });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });
  const { fan, place, next } = threeModels(x);
  const f = fan.listeners.find((l) => l.platformKey === 'apple');
  const p = place.platforms.find((l) => l.platformKey === 'apple');
  const n = next.platforms.find((l) => l.platformKey === 'apple');
  assert.deepEqual([f.period, f.listeners], ['l28', 300]);
  assert.deepEqual([p.period, p.points[p.points.length - 1].listeners], ['l28', 300]);
  assert.deepEqual([n.period, n.listeners], ['l28', 300]);
});

test('plan D 0.3: a newer capture of another period wins on all three, whatever the list lengths', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-10', period: '', name: 'Denver', code: 'US', listeners: 412 });
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-10', period: '', name: 'Boise', code: 'US', listeners: 40 });
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-11T15:00:00.000Z', period: 'last_28_days', name: 'Denver', code: 'US', listeners: 2900 });
  x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', day: '2026-11-20' });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });
  const { fan, place, next } = threeModels(x);
  const f = fan.listeners.find((l) => l.platformKey === 'spotify');
  const p = place.platforms.find((l) => l.platformKey === 'spotify');
  const n = next.platforms.find((l) => l.platformKey === 'spotify');
  assert.deepEqual([f.period, f.listeners], ['last_28_days', 2900]);
  assert.deepEqual([p.period, p.points[p.points.length - 1].listeners], ['last_28_days', 2900]);
  assert.deepEqual([n.period, n.listeners], ['last_28_days', 2900]);
});

test('plan D 0.3: the three models share one period rule', () => {
  const FP = require('../electron/v2/read-models/fan-places-read-model');
  assert.equal(typeof FP.pickNowPeriod, 'function');
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'electron/v2/read-models', f), 'utf8');
  assert.match(src('places-read-model.js'), /FP\.pickNowPeriod\(/);
  assert.match(src('show-echo-read-model.js'), /FP\.pickNowPeriod\(/);
  assert.match(src('fan-places-read-model.js'), /[^.]pickNowPeriod\(/);
});

// Plan D task 0 (re-review m-b): a stored '' period is the same value on X4,
// the place page and Next up (the stored value, as the other two return it).
test('plan D 0.4: a stored empty period reads the same on all three models', () => {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', period: '', name: 'Denver', code: 'US', listeners: 412 });
  x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', day: '2026-11-20' });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });
  const { fan, place, next } = threeModels(x);
  const f = fan.listeners.find((l) => l.platformKey === 'spotify').period;
  const p = place.platforms.find((l) => l.platformKey === 'spotify').period;
  const n = next.platforms.find((l) => l.platformKey === 'spotify').period;
  assert.equal(f, p);
  assert.equal(n, p);
  assert.equal(f, '');
});

// Plan D task 0, fix round 1 (review I1): one newest-capture comparator
// (Central day, then captured_at) in all three models, so a period that
// mixes a bare day and an instant cannot split them.
function nowOfThree(x) {
  const { fan, place, next } = threeModels(x);
  const f = fan.listeners.find((l) => l.platformKey === 'spotify');
  const p = place.platforms.find((l) => l.platformKey === 'spotify');
  const n = next.platforms.find((l) => l.platformKey === 'spotify');
  return { fan: [f.period, f.listeners], place: [p.period, p.points[p.points.length - 1].listeners], next: [n.period, n.listeners] };
}
function mixedWorld(rows) {
  const x = mk();
  x.account('acc-mel', 'Elias Thorne');
  for (const [period, captured_at, listeners] of rows) {
    x.geo({ platform_key: 'spotify', captured_at, period, name: 'Denver', code: 'US', listeners });
  }
  x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', day: '2026-11-20' });
  x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });
  return x;
}

test('fix 1 A: a bare day is newer than an instant on the Central day before it, on all three', () => {
  const x = mixedWorld([['l28', '2026-11-10', 500], ['l28', '2026-11-10T03:00:00.000Z', 400]]); // the instant is Nov 9 Central
  assert.deepEqual(nowOfThree(x), { fan: ['l28', 500], place: ['l28', 500], next: ['l28', 500] });
});

test('fix 1 B: two periods with mixed storage: all three agree on one period and figure', () => {
  const x = mixedWorld([
    ['p1', '2026-11-10', 500], ['p1', '2026-11-10T03:00:00.000Z', 400],
    ['p2', '2026-11-10', 900], ['p2', '2026-11-01', 800],
  ]);
  // Both periods' newest capture is the bare 2026-11-10 and both hold two
  // captures, so the period name decides: p1.
  assert.deepEqual(nowOfThree(x), { fan: ['p1', 500], place: ['p1', 500], next: ['p1', 500] });
});
