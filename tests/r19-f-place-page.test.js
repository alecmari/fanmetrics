'use strict';

// 1.9 Plan F task 5 (X2): a page for each place, and the places list ⌘K
// searches. A week a city fell out of a platform's list is a gap with its
// reason, never a fall to 0.

const test = require('node:test');
const assert = require('node:assert/strict');

const { listPlaces, loadPlace } = require('../electron/v2/read-models/places-read-model');
const { foldPlace } = require('../electron/v2/read-models/presentation/places');
const { upsertContact, linkEvent } = require('../electron/v2/write-models/events');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');
const { world } = require('./helpers/r19-f-world');
const { sourceFactsForAudienceWindow } = require('../electron/v2/read-models/presentation/source-facts');

// The seven keys every sourceFacts in the branch carries.
const SEVEN = Object.keys(sourceFactsForAudienceWindow({})).sort();

const NOW = '2026-11-15T15:00:00.000Z';
const w = world({ now: NOW });
test.after(() => w.close());

w.account('acc-mel', 'Elias Thorne');
for (const [day, denver] of [['2026-09-07', 380], ['2026-09-14', null], ['2026-09-21', 412]]) {
  w.geo({ platform_key: 'spotify', captured_at: day, name: 'Berlin', code: 'DE', listeners: 900 });
  if (denver != null) w.geo({ platform_key: 'spotify', captured_at: day, name: 'Denver', code: 'US', region: 'CO', listeners: denver, active_listeners: 40 });
}
// Apple gives countries here, no city list at all.
w.geo({ platform_key: 'applemusic', captured_at: '2026-09-21', period: 'l28', scope: 'country', name: 'United States', code: 'US', listeners: 1200 });
w.ins('platform_placements', {
  account_id: 'acc-mel', platform_key: 'applemusic', subject_key: 'song:111', kind: 'radio', external_id: 'kuvo',
  name: 'KUVO', metric: 'spins', value_num: 14, city: 'Denver', region: 'CO', country_code: 'US', period: 'l28',
  captured_at: '2026-08-02', source_origin: 'passive',
});
w.ins('platform_placements', {
  account_id: 'acc-mel', platform_key: 'applemusic', subject_key: 'song:111', kind: 'radio', external_id: 'wbez',
  name: 'WBEZ', metric: 'spins', value_num: 3, city: 'Chicago', country_code: 'US', period: 'l28', captured_at: '2026-08-02',
});
const ev = w.show({ accountId: 'acc-mel', title: 'Elias Thorne live', city: 'Denver, CO', venue: 'Bluebird Theater', day: '2026-12-03' });
const contact = upsertContact({ name: 'Sam Booker', email: 'sam@example.test' }, { db: w.db, now: NOW }).contact;
linkEvent({ eventId: ev.id, targetType: 'contact', targetId: contact.id }, { db: w.db, now: NOW });
w.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Molten Landscapes' });
w.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'applemusic', captured_at: '2026-09-01', period: 'l28', scope: 'city', code: 'US', name: 'Denver', listeners: 60 });
w.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'applemusic', captured_at: '2026-10-01', period: 'l28', scope: 'city', code: 'US', name: 'Denver', listeners: 96 });
w.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });

function page() { return loadPlace(w.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW }); }

test('a week the city fell out of the list is a gap with a reason', () => {
  const sp = page().platforms.find((p) => p.platformKey === 'spotify');
  assert.deepEqual(sp.points.map((p) => [p.day, p.listeners, p.status]),
    [['2026-09-07', 380, 'listed'], ['2026-09-14', null, 'not-in-top'], ['2026-09-21', 412, 'listed']]);
  assert.equal(sp.points[2].rank, 2);
  assert.equal(sp.points[2].activeListeners, 40);
});

test('a platform with no city list says so', () => {
  const am = page().platforms.find((p) => p.platformKey === 'applemusic');
  assert.equal(am.status, 'no-city-list');
  assert.equal(am.statusText, 'This platform gives no city list');
  assert.deepEqual(am.points, []);
});

test('stations, shows, venue, contacts and songs', () => {
  const p = page();
  assert.deepEqual(p.stations.map((s) => [s.name, s.firstSeen, s.spins]), [['KUVO', '2026-08-02', 14]]);
  assert.deepEqual(p.shows.coming.map((s) => s.day), ['2026-12-03']);
  assert.deepEqual(p.venues, ['Bluebird Theater']);
  assert.equal(p.contacts.length, 1);
  assert.deepEqual(p.songs[0].platforms.map((q) => [q.platformKey, q.measure, q.value]), [['applemusic', 'plays', 96]]);
  assert.equal(p.songs.length, 1, 'only each release\'s newest capture');
  assert.deepEqual([p.comments.count, p.comments.fans], [1, 1]);
  assert.equal(p.heldHere.thisMacOnly, true);
  // Final review m4: place_name_answers is read through placeCatalog.
  assert.deepEqual(p.heldHere.tables, ['events', 'event_contacts', 'event_links', 'comments', 'place_name_answers']);
});

test('every number carries its source', () => {
  for (const pt of page().platforms[0].points.filter((x) => x.listeners != null)) assert.ok(pt.sourceFacts.source);
  const p = page();
  for (const pt of p.platforms.flatMap((x) => x.points).filter((x) => x.listeners != null)) assert.ok(pt.sourceFacts.source);
  for (const s of [...p.stations, ...p.songs.flatMap((x) => x.platforms)]) assert.ok(s.sourceFacts.source);
  assert.ok(p.sourceFacts);
});

test('no point is 0 unless the stored row says 0', () => {
  for (const pt of page().platforms.flatMap((x) => x.points)) assert.notEqual(pt.listeners, 0);
});

test('the list finds Denver by its folded name', () => {
  assert.ok(listPlaces(w.db, { accountId: 'acc-mel' }).some((p) => p.placeKey === 'city:denver|US'));
  const list = listPlaces(w.db, { accountId: 'acc-mel' });
  assert.deepEqual(list.map((p) => p.name), list.map((p) => p.name).slice().sort((a, b) => a.localeCompare(b)));
  assert.ok(list.some((p) => foldPlace(p.name) === foldPlace('DENVER')));
  assert.equal(list.filter((p) => foldPlace(p.name) === 'denver').length, 1, 'the show city joins the Spotify city');
});

test('an unknown key is not available, and nothing is invented', () => {
  assert.deepEqual(loadPlace(w.db, { accountId: 'acc-mel', placeKey: 'city:nowhere|US', now: NOW }), { available: false, reason: 'unknown-place' });
});

test('every sentence is plain and uses no cause word', () => {
  const p = page();
  const texts = [p.heldHere.text, ...p.platforms.map((x) => x.statusText), ...p.platforms.flatMap((x) => x.points.map((pt) => pt.statusText))].filter(Boolean);
  assert.ok(texts.length >= 2);
  for (const t of texts) { assert.equal(causalVerbIn(t), null, t); assert.doesNotMatch(t, /degraded/i); }
});

// Fix round 1: the catalog reads every stored capture, not only the latest.
test('a city that fell out of the latest list still has a page', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    for (const [day, denver] of [['2026-09-07', 380], ['2026-09-14', 412], ['2026-09-21', null]]) {
      x.geo({ platform_key: 'spotify', captured_at: day, name: 'Berlin', code: 'DE', listeners: 900 });
      if (denver != null) x.geo({ platform_key: 'spotify', captured_at: day, name: 'Denver', code: 'US', listeners: denver });
    }
    x.comment({ account_id: 'acc-mel', author_name: 'a', text: 'come to denver' });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.equal(p.available, true);
    assert.deepEqual(p.platforms.find((q) => q.platformKey === 'spotify').points.map((q) => [q.day, q.listeners, q.status]),
      [['2026-09-07', 380, 'listed'], ['2026-09-14', 412, 'listed'], ['2026-09-21', null, 'not-in-top']]);
    assert.equal(p.comments.fans, 1);
    assert.ok(listPlaces(x.db, { accountId: 'acc-mel' }).some((q) => q.placeKey === 'city:denver|US'));
  } finally { x.close(); }
});

// Fix round 1: a song's newest capture is found per scope, and a song shows once.
test('songs: city and territory captures apart, and one row per song', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-10-01', name: 'Denver', code: 'US', listeners: 400 });
    x.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Song One' });
    x.ins('releases', { id: 'rel-2', account_id: 'acc-mel', title: 'Song Two' });
    const rg = (release_id, captured_at, scope, name, code, period, listeners) => x.ins('release_geo',
      { account_id: 'acc-mel', release_id, platform_key: 'applemusic', captured_at, period, scope, code, name, listeners });
    rg('rel-1', '2026-10-01T10:00:00.000Z', 'city', 'Denver', 'US', 'l28', 96);
    rg('rel-1', '2026-10-01T10:05:00.000Z', 'country', 'United States', 'US', 'l28', 900);
    rg('rel-2', '2026-10-02T10:00:00.000Z', 'city', 'Denver', 'US', 'l28', 20);
    rg('rel-2', '2026-10-02T10:00:00.000Z', 'city', 'Denver', 'US', 'l84', 55);
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.deepEqual(p.songs.map((s) => [s.releaseId, s.platforms[0].value, s.platforms[0].period]).sort(), [['rel-1', 96, 'l28'], ['rel-2', 55, 'l84']]);
  } finally { x.close(); }
});

test('a listed city with no figure is its own point, not a gap', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-10-01', name: 'Berlin', code: 'DE', listeners: 900 });
    x.geo({ platform_key: 'spotify', captured_at: '2026-10-01', name: 'Denver', code: 'US', listeners: null });
    const sp = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW }).platforms[0];
    assert.deepEqual(sp.points.map((q) => [q.listeners, q.status, q.statusText]), [[null, 'no-figure', 'Listed, with no listener figure']]);
    assert.equal(sp.status, 'listed');
  } finally { x.close(); }
});

test('each point rank carries its basis', () => {
  const sp = page().platforms.find((p) => p.platformKey === 'spotify');
  assert.deepEqual(sp.points.map((q) => q.rankBasis), ['position-in-list', null, 'position-in-list']);
});

// Fix round 2: Apple's page line ('apple') and its song rows ('applemusic') are one platform.
test('a song uses the period of the page line for its platform', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'apple', captured_at: '2026-10-01', period: 'l28', name: 'Denver', code: 'US', listeners: 300 });
    x.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Song One' });
    for (const [period, listeners] of [['l28', 96], ['l365', 800]]) {
      x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'applemusic', captured_at: '2026-10-01T10:00:00.000Z',
        period, scope: 'city', code: 'US', name: 'Denver', listeners });
    }
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.equal(p.platforms.find((q) => q.platformKey === 'apple').period, 'l28');
    assert.deepEqual(p.songs.map((s) => [s.platforms[0].value, s.platforms[0].period]), [[96, 'l28']]);
  } finally { x.close(); }
});

// Fix round 2: a song is one entry, its platforms side by side, never added.
test('a song on two platforms is one entry with each platform labelled', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-10-01', name: 'Denver', code: 'US', listeners: 400 });
    x.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Song One' });
    x.ins('releases', { id: 'rel-2', account_id: 'acc-mel', title: 'Song Two' });
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'applemusic', captured_at: '2026-10-01T10:00:00.000Z',
      period: 'l28', scope: 'city', code: 'US', name: 'Denver', listeners: 96 });
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'spotify', captured_at: '2026-10-02T10:00:00.000Z',
      period: 'last_28_days', scope: 'city', code: 'US', name: 'Denver', listeners: 1400, payload_json: '{"measure":"streams"}' });
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-2', platform_key: 'applemusic', captured_at: '2026-10-01T10:00:00.000Z',
      period: 'l28', scope: 'city', code: 'US', name: 'Denver', listeners: 500 });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.deepEqual(p.songs.map((s) => s.title), ['Song One', 'Song Two'], 'ordered by the largest single platform value');
    const one = p.songs[0];
    assert.deepEqual(Object.keys(one).sort(), ['platforms', 'releaseId', 'title']);
    assert.deepEqual(one.platforms.map((q) => [q.platformKey, q.measure, q.value, q.period]),
      [['applemusic', 'plays', 96, 'l28'], ['spotify', 'streams', 1400, 'last_28_days']]);
    // Final review F9: the label sits beside platformKey; sourceFacts keeps its seven keys.
    for (const q of one.platforms) assert.deepEqual(Object.keys(q.sourceFacts).sort(), SEVEN);
    assert.deepEqual(one.platforms.map((q) => q.label), ['Apple Music', 'Spotify']);
    assert.equal(p.songs[1].platforms.length, 1);
    assert.doesNotMatch(JSON.stringify(p.songs), /"(total|plays|sum)":/);
  } finally { x.close(); }
});

// Fix round 2: a place's name comes from its newest reading in either table.
test('the newest reading names the place, whichever table holds it', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-09-01', name: 'Munchen', code: 'DE', listeners: 50 });
    x.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Song One' });
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'applemusic', captured_at: '2026-10-01T10:00:00.000Z',
      period: 'l28', scope: 'city', code: 'DE', name: 'München', listeners: 9 });
    const list = listPlaces(x.db, { accountId: 'acc-mel' });
    assert.deepEqual(list.filter((q) => q.placeKey === 'city:munchen|DE').map((q) => q.name), ['München']);
  } finally { x.close(); }
});

// Task 7 fix round 1, point 2: a codeless platform city row is the one coded
// place of its name on the place page too.
test('a platform that stores cities with no code is on the coded place page', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: 412 });
    x.geo({ platform_key: 'instagram', captured_at: '2026-11-09', period: null, name: 'Denver', code: null, listeners: 300 });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    const ig = p.platforms.find((q) => q.platformKey === 'instagram');
    assert.deepEqual(ig.points.map((q) => [q.listeners, q.status]), [[300, 'listed']]);
  } finally { x.close(); }
});

// Task 7 fix round 2, item 4b: the place page says followers for an
// Instagram row with no figure.
test('a listed city with no figure uses the platform\'s audience word on the place page', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', name: 'Denver', code: 'US', listeners: null });
    x.geo({ platform_key: 'instagram', captured_at: '2026-11-09', period: null, name: 'Denver', code: null, listeners: null });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    const by = Object.fromEntries(p.platforms.map((q) => [q.platformKey, q.points.map((pt) => [pt.status, pt.statusText])]));
    assert.deepEqual(by.instagram, [['no-figure', 'Listed, with no follower figure']]);
    assert.deepEqual(by.spotify, [['no-figure', 'Listed, with no listener figure']]);
  } finally { x.close(); }
});

// Final review F2: "today" and a capture's day are Central days, as in show echo and Next up.
test('final F2: the evening before a show (UTC already the next day) files it as coming', () => {
  const EVE = '2026-12-03T02:00:00.000Z'; // 8 pm Central on Dec 2
  const x = world({ now: EVE });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-11-30', period: '', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
    x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', venue: 'Bluebird', day: '2026-12-03' });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: EVE });
    assert.deepEqual(p.shows.past, []);
    assert.deepEqual(p.shows.coming.map((s) => s.day), ['2026-12-03']);
  } finally { x.close(); }
});

test('final F2: a capture stored as an instant is plotted on its Central day', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'instagram', captured_at: '2026-11-10T03:00:00.000Z', period: null, name: 'Denver', code: 'US', listeners: 300 });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    const ig = p.platforms.find((q) => q.platformKey === 'instagram');
    assert.deepEqual(ig.points.map((q) => q.day), ['2026-11-09']);
  } finally { x.close(); }
});

// Final review F3: missing is never zero. With no comment held the count is
// null with a reason (as Next up's fansAsking); 0 only once comments were read.
test('final F3: no comments held is null with a reason, not 0 fans', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', period: '', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
    x.show({ accountId: 'acc-mel', title: 'Elias live', city: 'Denver, CO', day: '2026-12-03' });
    const none = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.deepEqual(none.comments, { count: null, fans: null, commentIds: [], reason: 'no-comments-held' });
    x.comment({ author_name: 'a', text: 'lovely set' });
    const read = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.deepEqual(read.comments, { count: 0, fans: 0, commentIds: [], reason: null });
  } finally { x.close(); }
});

// Final review F4: the page line is the period of the platform's newest
// capture (the figure X4 and Next up show), and every platform says its audience kind.
test('final F4: the page line follows the newest capture\'s period, and carries the audience kind', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    for (const [d, v] of [['2026-10-26', 380], ['2026-11-02', 400], ['2026-11-09', 412]]) {
      x.geo({ platform_key: 'spotify', captured_at: d, period: '', name: 'Denver', code: 'US', region: 'CO', listeners: v });
    }
    x.geo({ platform_key: 'spotify', captured_at: '2026-11-12', period: 'last_28_days', name: 'Denver', code: 'US', region: 'CO', listeners: 2900 });
    x.geo({ platform_key: 'instagram', captured_at: '2026-11-09', period: null, name: 'Denver', code: null, listeners: 300 });
    x.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Song One' });
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'spotify', captured_at: '2026-11-12T10:00:00.000Z',
      period: 'last_28_days', scope: 'city', code: 'US', name: 'Denver', listeners: 1400 });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    const sp = p.platforms.find((q) => q.platformKey === 'spotify');
    assert.equal(sp.period, 'last_28_days');
    assert.deepEqual(sp.points.map((q) => q.listeners), [2900]);
    assert.deepEqual(p.platforms.map((q) => [q.platformKey, q.audience]), [['instagram', 'followers'], ['spotify', 'listeners']]);
    assert.deepEqual(p.songs[0].platforms.map((q) => [q.platformKey, q.audience]), [['spotify', 'listeners']]);
  } finally { x.close(); }
});

test('final F4: two periods with the same newest capture: the one with more captures', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'apple', captured_at: '2026-11-02', period: 'l28', name: 'Denver', code: 'US', listeners: 280 });
    x.geo({ platform_key: 'apple', captured_at: '2026-11-09', period: 'l28', name: 'Denver', code: 'US', listeners: 300 });
    x.geo({ platform_key: 'apple', captured_at: '2026-11-09', period: 'l7', name: 'Denver', code: 'US', listeners: 90 });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.equal(p.platforms.find((q) => q.platformKey === 'apple').period, 'l28');
  } finally { x.close(); }
});

// Final review F9: when a song reading is the newest fact, the page's
// top-level sourceFacts still has the seven keys.
test('final F9: the page sourceFacts keeps the seven keys when a song reading is newest', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-09-21', period: '', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
    x.ins('releases', { id: 'rel-1', account_id: 'acc-mel', title: 'Song' });
    x.ins('release_geo', { account_id: 'acc-mel', release_id: 'rel-1', platform_key: 'applemusic', captured_at: '2026-10-01T12:00:00.000Z',
      period: 'l28', scope: 'city', code: 'US', name: 'Denver', listeners: 96 });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.equal(SEVEN.length, 7);
    assert.deepEqual(Object.keys(p.sourceFacts).sort(), SEVEN);
    assert.equal(p.sourceFacts.capturedAt, '2026-10-01T12:00:00.000Z');
  } finally { x.close(); }
});

// Plan D task 0 (re-review I1): a station's first and last sighting are on the
// Central calendar, the day what-else puts the same station on.
test('plan D 0.1: station days are Central capture days', () => {
  const x = world({ now: NOW });
  try {
    x.account('acc-mel', 'Elias Thorne');
    x.geo({ platform_key: 'spotify', captured_at: '2026-11-09', period: '', name: 'Denver', code: 'US', region: 'CO', listeners: 412 });
    x.ins('platform_placements', {
      account_id: 'acc-mel', platform_key: 'spotify', subject_key: 'song:111', kind: 'radio', external_id: 'kuvo',
      name: 'KUVO', metric: 'spins', value_num: 5, city: 'Denver', country_code: 'US', period: 'l28',
      captured_at: '2026-11-10T03:00:00.000Z', // 9 pm Central on Nov 9
    });
    const p = loadPlace(x.db, { accountId: 'acc-mel', placeKey: 'city:denver|US', now: NOW });
    assert.deepEqual(p.stations.map((s) => [s.name, s.firstSeen, s.lastSeen]), [['KUVO', '2026-11-09', '2026-11-09']]);
  } finally { x.close(); }
});
