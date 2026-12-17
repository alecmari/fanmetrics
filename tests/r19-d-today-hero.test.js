'use strict';

// tests/r19-d-today-hero.test.js — 1.9 Plan D, Today Task 4: the Streams gained
// hero tile. One artist's combined gain on the inverse plane, with its span,
// how many services were counted, the left-out services in words, twelve
// weekly bars, and a gap (never 0) when nothing was read. With All artists the
// tile draws compared rows, never a total and never one artist alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const SUNDAYS = ['2026-08-23', '2026-08-30', '2026-09-06', '2026-09-13', '2026-09-20', '2026-09-27',
  '2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15'];
const CARD = {
  key: 'catalog', value: 1204331, delta: 18240,
  combinedGain: {
    gain: 18240, everySpanIsWindow: true,
    includedPlatforms: ['spotify', 'applemusic', 'amazonmusic', 'deezer', 'tidal'],
    excludedPlatforms: [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded' }],
    fromDate: '2026-11-08', toDate: '2026-11-15',
  },
  spark: SUNDAYS.map((_, i) => 1000000 + i * 15000 + (i * i * 37)),
  sparkDates: SUNDAYS.slice(),
  sparkBasis: 'measured-gain',
};
// The same artist with no rounded service in the readings (C1: a rounded
// service never adds into a weekly bar, so bars are drawn only for this one).
const COUNTED = {
  ...CARD,
  combinedGain: {
    ...CARD.combinedGain,
    includedPlatforms: ['spotify', 'applemusic', 'amazonmusic', 'deezer'],
    excludedPlatforms: [{ platform: 'tidal', label: 'TIDAL', reason: 'not-read-recently' }],
  },
};

// A missed week: the reading on that Sunday is not there (a gap, never 0).
function withGapWeek(card, day) {
  const i = card.sparkDates.indexOf(day);
  const spark = card.spark.slice();
  spark[i] = null;
  return { ...card, spark };
}

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const hero = await import(url('screens/today/widgets/desk-streams.js'));
  const board = await import(url('screens/today/board.js'));
  const desk = await import(url('screens/today/desk-context.js'));
  return { ...hero, board, desk };
}

// The buttons a person can press in view mode: the edit chrome (grip and the
// remove badge) is drawn on every card and shown only while editing.
function viewButtons(html) {
  return (html.match(/<button[^>]*>/g) || []).filter((b) => !/class="wgrab"|class="wbadge-rm"|class="wtool/.test(b));
}

test('the hero shows one artist’s combined gain on the inverse plane, with its source', async () => {
  const { deskStreamsRender } = await mods();
  const html = deskStreamsRender(CARD, { artistName: 'Juniper Vale', artistId: 'a' });
  assert.match(html, /kit-card--inv/);
  assert.match(html, /18,240/);
  // Live look 2: the tile title says Streams gained; the stat names the artist.
  assert.match(html, /kit-stat__label">Juniper Vale</);
  assert.match(html, /data-num-label="Streams gained, Juniper Vale, /);
  assert.match(html, /data-num-value="18240"/);
  assert.match(html, /data-num-account="a"/);
  assert.match(html, /kit-source-trigger[^>]*data-pop="src:today-streams"/);
  assert.match(html, /YouTube Music left out: its counts are rounded\./);
  assert.match(html, /kit-tray__label[^>]*>Streams gained</);
  assert.match(html, /data-action="route"[^>]*data-route="music"[^>]*>(?:<span[^>]*>)?Open Releases ›</);
});

test('the number names its artist and its window, so a second pin of another window is not the same figure', async () => {
  const { deskStreamsRender } = await mods();
  const html = deskStreamsRender(CARD, { artistName: 'Juniper Vale', artistId: 'a' });
  const ref = /data-num="([^"]*)"/.exec(html)[1];
  const label = /data-num-label="([^"]*)"/.exec(html)[1];
  assert.match(ref, /2026-11-08/); assert.match(ref, /2026-11-15/); assert.match(ref, /\ba\b/);
  assert.match(label, /Juniper Vale/); assert.match(label, /Nov 8 → Nov 15/);
});

test('the number says the span it covers and how many services were counted', async () => {
  const { deskStreamsRender } = await mods();
  const html = deskStreamsRender(CARD, { artistName: 'Juniper Vale' });
  assert.match(html, /Nov 8 → Nov 15/);
  assert.match(html, /5 of 6 services counted/);
  assert.doesNotMatch(html, /different spans/);
  const mixed = deskStreamsRender({ ...CARD, combinedGain: { ...CARD.combinedGain, everySpanIsWindow: false } }, { artistName: 'Juniper Vale' });
  assert.match(mixed, /Services were read over different spans\./);
});

test('twelve weekly bars, missed weeks hatched, no bar-top label', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  const m = heroModel(COUNTED, { weeks: 12 });
  assert.equal(m.weekly.bars.length, 12);
  const g = heroModel(withGapWeek(COUNTED, '2026-10-04'), { weeks: 12 });
  assert.equal(g.weekly.bars.filter((b) => b.state === 'gap').length, 1);
  const html = deskStreamsRender(withGapWeek(COUNTED, '2026-10-04'));
  assert.match(html, /ck-hole/, 'the missed week is hatched');
  assert.doesNotMatch(html, /class="[^"]*bar-top/);
});

test('change against the prior week only when both weeks are measured', async () => {
  const { heroModel } = await mods();
  // The headline is the last bar (review I4: the chip is a change of the
  // headline, so it shows only when the two are the same span and gain).
  const lastStep = COUNTED.spark[12] - COUNTED.spark[11];
  const same = { ...COUNTED, combinedGain: { ...COUNTED.combinedGain, gain: lastStep } };
  assert.equal(heroModel(same, { weeks: 12 }).prior.words, null);
  assert.equal(typeof heroModel(same, { weeks: 12 }).prior.change, 'number');
  const gap = heroModel(withGapWeek(same, '2026-11-08'), { weeks: 12 });
  assert.equal(gap.prior.words, 'No change shown: last week has no full reading.');
  assert.equal(gap.prior.change, null);
});

// Review C1, probe P1: Spotify gains 1,000 a week, YouTube Music (rounded)
// 50,000 a week. The catalog spark adds every lane, so a bar drawn from it
// would be 51,000: the headline (1,000) leaves the rounded service out, and
// the bars and the prior-week chip must too.
const P1_DAYS = SUNDAYS.slice();
const P1 = {
  key: 'catalog', value: 3000000, delta: 1000,
  combinedGain: {
    gain: 1000, everySpanIsWindow: true,
    includedPlatforms: ['spotify'],
    excludedPlatforms: [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded' }],
    fromDate: '2026-11-08', toDate: '2026-11-15',
  },
  spark: P1_DAYS.map((_, i) => 2000000 + i * 51000),
  sparkDates: P1_DAYS,
  sparkBasis: 'measured-gain',
};

test('a rounded service stays out of the weekly bars and the prior-week chip', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  const m = heroModel(P1, { weeks: 12 });
  assert.equal(m.gain, 1000);
  assert.equal(m.weekly, null, 'no bars: the only weekly series has the rounded service in it');
  assert.equal(m.prior.change, null);
  assert.equal(m.prior.words, 'No weekly bars: YouTube Music’s counts are rounded.');
  const html = deskStreamsRender(P1, { artistName: 'Juniper Vale', artistId: 'a' });
  assert.match(html, /data-num-value="1000"/);
  assert.doesNotMatch(html, /ck--weekly|ck-wk__bar/);
  assert.doesNotMatch(html, /kit-stat__delta/);
  assert.doesNotMatch(html, /51,000|50,000|51000|50000/);
  assert.match(html, /No weekly bars: YouTube Music’s counts are rounded\./);
  assert.doesNotMatch(html, /last week has no full reading/);
});

test('a rounded service read with no gain reason still keeps the bars out', async () => {
  const { heroModel } = await mods();
  const card = { ...COUNTED, lifetimeByPlatform: [
    { platform: 'spotify', label: 'Spotify', included: true },
    { platform: 'youtubemusic', label: 'YouTube Music', included: false, excludedReason: null, noGainReason: 'rounded-counts' },
  ] };
  const m = heroModel(card, { weeks: 12 });
  assert.equal(m.weekly, null);
  assert.equal(m.prior.change, null);
  assert.match(m.prior.words, /YouTube Music/);
});

// Task 7: the read model ships `countedGainSpark` (counted services only, on
// the same sparkDates) and names what it left out. P1 again: the combined
// spark steps 51,000 a week; the counted one steps Spotify's own 1,000 + 10·i.
// The headline (Nov 8 → Nov 15) is Spotify's last week, 1,120.
const countedLevel = (i) => 1000000 + 1000 * i + 5 * i * (i + 1);
const P1C = {
  ...P1,
  delta: 1120,
  combinedGain: { ...P1.combinedGain, gain: 1120 },
  countedGainSpark: P1_DAYS.map((_, i) => countedLevel(i)),
  countedGainSparkLeftOut: ['YouTube Music'],
};

test('with a rounded service read, the bars come from the counted spark and one line says what they leave out', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  const m = heroModel(P1C, { weeks: 12 });
  assert.ok(m.weekly, 'the bars stay');
  assert.equal(m.weekly.bars.length, 12);
  const changes = m.weekly.bars.filter((b) => b.state === 'week').map((b) => b.change);
  assert.equal(changes.length, 12);
  assert.deepEqual(changes, P1_DAYS.slice(1).map((_, k) => 1000 + 10 * (k + 1)), 'each bar is the counted step only');
  assert.equal(m.prior.change, 10, 'the chip compares counted weeks: 1,120 against 1,110');
  assert.equal(m.prior.words, null);
  assert.equal(m.barsNote, 'Bars leave out YouTube Music: its counts are rounded.');
  const html = deskStreamsRender(P1C, { artistName: 'Juniper Vale', artistId: 'a' });
  assert.match(html, /ck-wk__bar/);
  assert.match(html, /kit-stat__delta/);
  // Live look fix wave: the fact line above already says YouTube Music is left
  // out, so the bars note is not drawn a second time.
  assert.match(html, /YouTube Music left out: its counts are rounded\./);
  assert.doesNotMatch(html, /Bars leave out/);
  assert.doesNotMatch(html, /No weekly bars/);
});

test('no figure in a bar or the chip includes the rounded amount', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  const m = heroModel(P1C, { weeks: 12 });
  for (const b of m.weekly.bars) {
    if (b.change == null) continue;
    assert.ok(Math.abs(b.change) < 50000, `bar ${b.to} carries no rounded streams (${b.change})`);
  }
  assert.ok(Math.abs(m.prior.change) < 50000);
  const html = deskStreamsRender(P1C, { artistName: 'Juniper Vale', artistId: 'a' });
  assert.doesNotMatch(html, /5[01],\d{3}|5[01]\d{3}\b/);
});

test('the old no-bars sentence stays only when the counted spark has nothing to draw', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  for (const counted of [P1_DAYS.map(() => null), []]) {
    const card = { ...P1C, countedGainSpark: counted };
    const m = heroModel(card, { weeks: 12 });
    assert.equal(m.weekly, null);
    assert.equal(m.prior.change, null);
    assert.equal(m.prior.words, 'No weekly bars: YouTube Music’s counts are rounded.');
    assert.equal(m.barsNote, null);
    const html = deskStreamsRender(card, { artistName: 'Juniper Vale', artistId: 'a' });
    assert.doesNotMatch(html, /ck-wk__bar|kit-stat__delta|Bars leave out/);
    assert.match(html, /No weekly bars: YouTube Music’s counts are rounded\./);
  }
});

test('with nothing left out the counted spark draws the bars and no extra line', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  const card = { ...COUNTED, countedGainSpark: COUNTED.spark.slice(), countedGainSparkLeftOut: [] };
  const m = heroModel(card, { weeks: 12 });
  assert.equal(m.weekly.bars.length, 12);
  assert.equal(m.barsNote, null);
  assert.doesNotMatch(deskStreamsRender(card), /Bars leave out|No weekly bars/);
});

test('the bar over the headline’s span agrees with the headline’s counted gain', async () => {
  const { heroModel } = await mods();
  const m = heroModel(P1C, { weeks: 12 });
  const cg = P1C.combinedGain;
  const inSpan = m.weekly.bars.filter((b) => b.from >= cg.fromDate && b.to <= cg.toDate && b.state === 'week');
  assert.ok(inSpan.length >= 1);
  assert.equal(inSpan.reduce((s, b) => s + b.change, 0), cg.gain);
});

test('two services left out are both named', async () => {
  const { heroModel } = await mods();
  const m = heroModel({ ...P1C, countedGainSparkLeftOut: ['YouTube Music', 'Other Service'] }, { weeks: 12 });
  assert.equal(m.barsNote, 'Bars leave out YouTube Music and Other Service: their counts are rounded.');
});

test('the bars drawn from the counted spark move like any bars', async () => {
  const { deskStreamsRender, heroAfterPaint, resetHeroPaintForTest } = await mods();
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    doc.visibilityState = 'visible';
    resetHeroPaintForTest();
    heroAfterPaint(await paintIn(doc, deskStreamsRender(P1C, { artistId: 'a' })), { patched: false });
    const steeperCounted = { ...P1C, countedGainSpark: P1C.countedGainSpark.map((v, i) => v + i * i * 400) };
    const r = heroAfterPaint(await paintIn(doc, deskStreamsRender(steeperCounted, { artistId: 'a' })), { patched: false });
    assert.equal(r.moved, true);
    const rects = [...doc.querySelectorAll('.dk-hero__bars rect.ck-wk__bar')];
    assert.ok(rects.length >= 10);
    assert.ok(rects.every((x) => /var\(--dur-chart\)/.test(x.style.transition || '')));
  } finally { restore(); }
});

test('an artist with no streams read draws a gap and one action, never 0', async () => {
  const { deskStreamsRender } = await mods();
  const html = deskStreamsRender({ key: 'catalog', label: 'Catalog streams', value: 0, delta: null, spark: [] });
  assert.doesNotMatch(html, />0</);
  assert.match(html, /kit-gap/);
  assert.match(html, /No streams read for this artist yet\./);
  assert.equal(viewButtons(html).length, 1); // "Open Releases"
});

test('a failed read keeps the tile and says so in the broken banner', async () => {
  const { deskStreamsRender } = await mods();
  const html = deskStreamsRender(null, { error: 'boom' });
  assert.match(html, /kit-banner--broken/);
  assert.match(html, /data-avail="failed"/);
});

test('with All artists the hero draws one row per artist, never a total and never one artist alone', async () => {
  const { deskStreamsAllRender, heroRowsModel } = await mods();
  const ARTISTS = [{ id: 'a', name: 'Juniper Vale' }, { id: 'b', name: 'The Lanterns' }, { id: 'c', name: 'Mara Oak' }, { id: 'd', name: 'Low Hum' }];
  const cards = { a: CARD, b: { ...CARD, combinedGain: { ...CARD.combinedGain, gain: 4100 } }, c: { key: 'catalog', value: 0, delta: null, spark: [] }, d: CARD };
  const html = deskStreamsAllRender(heroRowsModel(cards, { artists: ARTISTS, cap: 3 }));
  assert.deepEqual([...html.matchAll(/data-artist-id="([a-z])"/g)].map((m) => m[1]), ['a', 'b', 'c']); // declared order
  assert.match(html, /18,240/); assert.match(html, /4,100/);
  assert.doesNotMatch(html, /22,340/);                    // never the sum of a and b
  assert.match(html, /Mara Oak[\s\S]*kit-gap/);           // c has no streams read: a gap, never 0
  assert.match(html, /data-action="chrome-wsmenu"[^>]*>(?:<span[^>]*>)?and 1 more</);
  assert.doesNotMatch(html, /ck--weekly|ck-wk/);          // bars only for one artist
  // each row's number says whose it is
  assert.match(html, /data-num-account="a"/); assert.match(html, /data-num-account="b"/);
  assert.match(html, /data-pop="src:today-streams-a"/);
});

test('All artists: a failed read is that row’s words, the others stay', async () => {
  const { deskStreamsAllRender, heroRowsModel } = await mods();
  const ARTISTS = [{ id: 'a', name: 'Juniper Vale' }, { id: 'b', name: 'The Lanterns' }];
  const html = deskStreamsAllRender(heroRowsModel({ a: CARD, b: { error: 'x' } }, { artists: ARTISTS, cap: 3 }));
  assert.match(html, /Couldn’t read this artist’s streams\./);
  assert.match(html, /18,240/);
  assert.doesNotMatch(html, /and \d+ more/);
});

test('the hero carries the What else happened entry for its window', async () => {
  const { deskStreamsRender } = await mods();
  assert.match(deskStreamsRender(CARD), /data-we-from="2026-08-23"[^>]*data-we-to="2026-11-15"[^>]*data-we-series="streams_total"/);
});

test('the hero registers as a single-instance desk template that holds its place', async () => {
  const { board } = await mods();
  const def = board.getWidget('desk-streams');
  assert.ok(def);
  assert.equal(def.title, 'Streams gained');
  assert.deepEqual(def.sizes, ['2x1', '2x2']);
  assert.equal(def.defaultSize, '2x2');
  assert.equal(def.multi, false);
  assert.equal(def.quiet, false);
  assert.equal(def.inverse, true);
  assert.ok(board.visibleTpls().includes('desk-streams'), 'addable from the dock');
});

test('the source trigger opens on press, never on hover', async () => {
  const { deskStreamsRender, deskStreamsAllRender, heroRowsModel } = await mods();
  const one = deskStreamsRender(CARD, { artistName: 'Juniper Vale' });
  const all = deskStreamsAllRender(heroRowsModel({ a: CARD }, { artists: [{ id: 'a', name: 'J' }, { id: 'b', name: 'K' }], cap: 3 }));
  for (const html of [one, all]) {
    const pops = html.match(/<[^>]*data-pop="[^"]*"[^>]*>/g) || [];
    assert.ok(pops.length >= 1);
    for (const p of pops) assert.match(p, /data-pop-press/, p);
  }
});

test('the desk source cards are handed to the popover context', async () => {
  const { deskStreamsRender, desk } = await mods();
  deskStreamsRender(CARD, { artistName: 'Juniper Vale' });
  const cards = desk.deskSourceCards();
  assert.ok(cards instanceof Map);
  assert.ok(cards.get('today-streams'), 'the one-artist card is registered');
  assert.match(cards.get('today-streams').sentence, /5 of 6 services counted/);
});

// ── Task 4b: the number roll, the 600 ms bar move, calendar markers on the
// bars, and the scopesEqual reload guard ─────────────────────────────────────

const { KitDocument, mount, install } = require('./helpers/kit-dom');

function paintIn(doc, html) {
  for (const n of [...doc.body.childNodes]) doc.body.removeChild(n);
  return mount(doc, html).then(() => doc.querySelector('section.wcard'));
}

const withGain = (card, gain) => ({ ...card, combinedGain: { ...card.combinedGain, gain } });
const steeper = (card) => ({ ...card, spark: card.spark.map((v, i) => v + i * i * 400) });

test('a real change while looking rolls the number; first paint does not', async () => {
  const { deskStreamsRender, heroAfterPaint, resetHeroPaintForTest } = await mods();
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    doc.visibilityState = 'visible';
    resetHeroPaintForTest();
    const first = await paintIn(doc, deskStreamsRender(COUNTED, { artistName: 'Juniper Vale', artistId: 'a' }));
    assert.equal(heroAfterPaint(first, { patched: true }).rolled, false, 'first paint never rolls');
    assert.equal(doc.querySelector('.kit-roll.is-armed'), null);
    // The same value again: nothing rolls.
    const same = await paintIn(doc, deskStreamsRender(COUNTED, { artistName: 'Juniper Vale', artistId: 'a' }));
    assert.equal(heroAfterPaint(same, { patched: true }).rolled, false);
    // A real change, patched in while visible: the old digits roll to the new.
    const next = await paintIn(doc, deskStreamsRender(withGain(COUNTED, 19004), { artistName: 'Juniper Vale', artistId: 'a' }));
    assert.equal(heroAfterPaint(next, { patched: true }).rolled, true);
    const root = doc.querySelector('.dk-hero__num .kit-roll');
    assert.ok(root && root.classList.contains('is-armed'));
    assert.equal(root.getAttribute('data-roll'), '19,004');
    // A full-page render (not a widget rerender) never rolls.
    const full = await paintIn(doc, deskStreamsRender(withGain(COUNTED, 20000), { artistName: 'Juniper Vale', artistId: 'a' }));
    assert.equal(heroAfterPaint(full, { patched: false }).rolled, false);
    // Another artist's number is not a change of this one.
    const other = await paintIn(doc, deskStreamsRender(withGain(COUNTED, 500), { artistName: 'The Lanterns', artistId: 'b' }));
    assert.equal(heroAfterPaint(other, { patched: true }).rolled, false);
  } finally { restore(); }
});

test('no roll and no bar move when hidden or under Fades only, Instant or Reduce Motion', async () => {
  const { deskStreamsRender, heroAfterPaint, resetHeroPaintForTest } = await mods();
  for (const setup of [
    (doc) => { doc.visibilityState = 'hidden'; },
    (doc) => { doc.visibilityState = 'visible'; doc.documentElement.setAttribute('data-motion', 'reduced'); },
    (doc) => { doc.visibilityState = 'visible'; doc.documentElement.setAttribute('data-motion', 'instant'); },
    (doc) => { doc.visibilityState = 'visible'; doc.window.matchMedia = () => ({ matches: true }); },
  ]) {
    const doc = new KitDocument();
    setup(doc);
    const extra = doc.window.matchMedia ? { matchMedia: doc.window.matchMedia } : {};
    const restore = install(doc, extra);
    try {
      resetHeroPaintForTest();
      heroAfterPaint(await paintIn(doc, deskStreamsRender(COUNTED, { artistId: 'a' })), { patched: true });
      const r = heroAfterPaint(await paintIn(doc, deskStreamsRender(steeper(withGain(COUNTED, 19004)), { artistId: 'a' })), { patched: true });
      assert.equal(r.rolled, false);
      assert.equal(r.moved, false);
      assert.equal(doc.querySelector('.kit-roll.is-armed'), null);
    } finally { restore(); }
  }
});

test('the bars move from their old height over the chart speed; the first paint sets them with no move', async () => {
  const { deskStreamsRender, heroAfterPaint, resetHeroPaintForTest } = await mods();
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    doc.visibilityState = 'visible';
    resetHeroPaintForTest();
    const first = await paintIn(doc, deskStreamsRender(COUNTED, { artistId: 'a' }));
    const r1 = heroAfterPaint(first, { patched: false });
    assert.equal(r1.moved, false, 'no draw-in on first paint');
    assert.ok(doc.querySelector('.dk-hero__bars[data-settled]'), 'settled on adopt');
    const oldH = [...doc.querySelectorAll('.dk-hero__bars rect.ck-wk__bar')].map((r) => r.getAttribute('height'));
    // a data or scope change, drawn by a full render: the bars move
    const next = await paintIn(doc, deskStreamsRender(steeper(COUNTED), { artistId: 'a' }));
    const r2 = heroAfterPaint(next, { patched: false });
    assert.equal(r2.moved, true);
    const rects = [...doc.querySelectorAll('.dk-hero__bars rect.ck-wk__bar')];
    assert.ok(rects.length >= 10);
    const moved = rects.filter((r) => /var\(--dur-chart\)/.test(r.style.transition || ''));
    assert.equal(moved.length, rects.length, 'every bar moves on the numbers-and-charts speed');
    assert.ok(rects.some((r, i) => r.getAttribute('height') !== oldH[i]), 'the fixture really changed a height');
    for (const r of rects) assert.equal(r.style.height, r.getAttribute('height') + 'px', 'each bar ends on its new height');
  } finally { restore(); }
});

test('calendar markers sit on the bars: primed once for the widest window, peeked by the hero', async () => {
  const { deskStreamsRender, resetHeroPaintForTest } = await mods();
  const markers = await import(url('screens/today/desk-markers.js'));
  const cms = await import(url('components/chart-marker-sources.js'));
  const calls = [];
  const prevWindow = globalThis.window;
  globalThis.window = { api: { v2: { events: { chartMarkers: async (p) => { calls.push(p); return { ok: true, available: true, markers: [
    { day: '2026-10-18', label: 'Oct 18 · Knuckleheads show', eventId: 'e1', type: 'show' },
    { day: '2026-10-20', label: 'Oct 20 · Board meeting', eventId: 'e2', type: 'meeting' },
  ] }; } } } } };
  try {
    cms.forgetCalendarMarkers();
    markers.resetDeskMarkersForTest();
    resetHeroPaintForTest();
    const scope = { startMs: Date.parse('2026-08-17T00:00:00Z'), endMs: Date.parse('2026-11-16T00:00:00Z'), preset: '90d' };
    assert.equal(await markers.primeDeskMarkers({ accountId: 'a', scope, today: '2026-11-16' }), true);
    assert.equal(calls.length, 1);
    // the widest window: the scope's start or fourteen weeks back, whichever is earlier, to today
    assert.equal(calls[0].from, '2026-08-10');
    assert.equal(calls[0].to, '2026-11-16');
    assert.equal(calls[0].accountId, 'a');
    const html = deskStreamsRender(COUNTED, { artistName: 'Juniper Vale', artistId: 'a' });
    assert.match(html, /chart-evt/);
    assert.match(html, /Knuckleheads show/);
    assert.doesNotMatch(html, /Board meeting/, 'show and press markers only');
    // not primed for this artist: no markers, and never an invented one
    assert.doesNotMatch(deskStreamsRender(COUNTED, { artistId: 'b' }), /chart-evt/);
  } finally { globalThis.window = prevWindow; cms.forgetCalendarMarkers(); }
});

test('the reload is guarded by scopesEqual: the same scope again reads nothing', async () => {
  const markers = await import(url('screens/today/desk-markers.js'));
  const cms = await import(url('components/chart-marker-sources.js'));
  const calls = [];
  const prevWindow = globalThis.window;
  globalThis.window = { api: { v2: { events: { chartMarkers: async (p) => { calls.push(p); return { ok: true, available: true, markers: [] }; } } } } };
  try {
    cms.forgetCalendarMarkers();
    markers.resetDeskMarkersForTest();
    const mk = () => ({ startMs: Date.parse('2026-10-19T00:00:00Z'), endMs: Date.parse('2026-11-16T00:00:00Z'), preset: '28d' });
    assert.equal(await markers.primeDeskMarkers({ accountId: 'a', scope: mk(), today: '2026-11-16' }), true);
    assert.equal(await markers.primeDeskMarkers({ accountId: 'a', scope: mk(), today: '2026-11-16' }), false, 'an equal scope (a new object) is not a change');
    assert.equal(calls.length, 1);
    const wider = { startMs: Date.parse('2025-11-16T00:00:00Z'), endMs: Date.parse('2026-11-16T00:00:00Z'), preset: 'custom' };
    assert.equal(await markers.primeDeskMarkers({ accountId: 'a', scope: wider, today: '2026-11-16' }), true);
    assert.equal(calls[1].from, '2025-11-16');
    assert.equal(await markers.primeDeskMarkers({ accountId: 'b', scope: wider, today: '2026-11-16' }), true, 'another artist is a new read');
    assert.equal(calls.length, 3);
    // All readings: no lower bound on the scope, so the prime reaches back to the start
    const all = { startMs: null, endMs: Date.parse('2026-11-16T00:00:00Z'), preset: 'all' };
    assert.equal(await markers.primeDeskMarkers({ accountId: 'b', scope: all, today: '2026-11-16' }), true);
    assert.match(calls[3].from, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(calls[3].from < '2010-01-01');
  } finally { globalThis.window = prevWindow; cms.forgetCalendarMarkers(); }
});

test('the board runs the hero’s afterPaint hook on a card rerender and on a board paint', async () => {
  const { board, heroAfterPaint } = await mods();
  assert.equal(board.getWidget('desk-streams').afterPaint, heroAfterPaint);
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'screens', 'today', 'handlers.js'), 'utf8');
  // Live look 2: the layout hook (the hero's bar fit) runs first, edit mode included.
  assert.match(src, /node\.outerHTML = html;[^\n]*\n\s*afterCardLayout\(cardNode\(iid\), item\);\n\s*if \(!BOARD\.editing\) afterCardPaint\(cardNode\(iid\), item, true\);/);
  assert.match(src, /notePainted\(\);\n\s*afterBoardPaint\(\);/);
  const idx = fs.readFileSync(path.join(ROOT, 'screens', 'today', 'index.js'), 'utf8');
  assert.match(idx, /primeDeskMarkers\(/);
});

test('loadCatalogCard hands the hero the counted spark and what it leaves out, from the summary-only read', async () => {
  const adapter = await import(url('adapters/today-brief-adapter.js'));
  const calls = [];
  const card = { key: 'catalog', value: 1, spark: [1, 2], sparkDates: ['2026-11-08', '2026-11-15'],
    countedGainSpark: [1, null], countedGainSparkLeftOut: ['YouTube Music'] };
  const prevWindow = globalThis.window;
  globalThis.window = { api: { v2: { discography: { load: async (id, opts) => { calls.push([id, opts]); return { summary: [{ key: 'releases' }, card] }; } } } } };
  try {
    adapter.forgetCatalogCards();
    const got = await adapter.loadCatalogCard('a');
    assert.deepEqual(calls, [['a', { summaryOnly: true }]]);
    assert.deepEqual(got.countedGainSpark, [1, null]);
    assert.deepEqual(got.countedGainSparkLeftOut, ['YouTube Music']);
  } finally { globalThis.window = prevWindow; adapter.forgetCatalogCards(); }
});

// ── T7 review fix wave: I4, M4 ───────────────────────────────────────────────

// Review probe I4: Spotify read Aug 2, 9, 16 then Sep 27 (its prior too old
// for the headline), Apple weekly, YouTube Music left out. The headline is
// Apple's 100; the last bar lumps Spotify's six weeks in: +28,100.
const I4_DAYS = ['2026-08-02', '2026-08-09', '2026-08-16', '2026-08-23', '2026-08-30', '2026-09-06', '2026-09-13', '2026-09-20', '2026-09-27'];
const I4 = {
  key: 'catalog', value: 900000, delta: 100,
  combinedGain: {
    gain: 100, everySpanIsWindow: true,
    includedPlatforms: ['applemusic'],
    excludedPlatforms: [{ platform: 'spotify', label: 'Spotify', reason: 'not-read-recently' }, { platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded' }],
    fromDate: '2026-09-20', toDate: '2026-09-27',
  },
  spark: I4_DAYS.map((_, i) => 800000 + i * 50000),
  sparkDates: I4_DAYS,
  sparkBasis: 'measured-gain',
  // counted: Spotify + Apple; Apple +100 a week, Spotify +1,000 a week but
  // read only on the first three days and the last.
  countedGainSpark: [10000, 11100, 12200, 12300, 12400, 12500, 12600, 12700, 40800],
  countedGainSparkLeftOut: ['YouTube Music'],
};

test('the prior-week chip shows only when the last bar is the headline’s own span and gain', async () => {
  const { heroModel, deskStreamsRender } = await mods();
  const m = heroModel(I4, { weeks: 12 });
  const last = m.weekly.bars[m.weekly.bars.length - 1];
  assert.equal(last.change, 28100, 'the probe: the last bar is not the headline');
  assert.equal(m.prior.change, null);
  const html = deskStreamsRender(I4, { artistName: 'Juniper Vale', artistId: 'a' });
  assert.match(html, /data-num-value="100"/);
  const stat = /<div class="kit-stat kit-stat--lg[\s\S]*?<\/div><\/div>/.exec(html)[0];
  assert.doesNotMatch(html, /kit-stat__delta/);
  assert.doesNotMatch(stat, /%|28,0|28,1|28000|28100/, 'the number above the bars carries no chip and no percent');
  assert.match(html, /No change shown: the last bar and the headline are not the same readings\./);
  // the same card where the headline is the last bar: the chip is back
  const agree = { ...I4, countedGainSpark: [10000, 10100, 10200, 10300, 10400, 10500, 10600, 10650, 10750] };
  const ma = heroModel(agree, { weeks: 12 });
  assert.equal(ma.prior.change, 50, 'last bar 100 against the bar before, 50');
  assert.match(deskStreamsRender(agree, { artistName: 'Juniper Vale', artistId: 'a' }), /kit-stat__delta/);
  // the last bar’s span differs from the headline’s: no chip
  const shifted = { ...agree, combinedGain: { ...agree.combinedGain, fromDate: '2026-09-21', toDate: '2026-09-27' } };
  assert.equal(heroModel(shifted, { weeks: 12 }).prior.change, null);
});

test('the bars-leave-out line escapes the service names', async () => {
  const { deskStreamsRender } = await mods();
  const html = deskStreamsRender({ ...P1C, countedGainSparkLeftOut: ['<img src=x onerror=alert(1)>'] }, { artistName: 'Juniper Vale', artistId: 'a' });
  assert.match(html, /Bars leave out &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
});
