'use strict';

// 1.9 Plan F task 2: place names fold, match in text and say when to ask.
// Pure functions: no db, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const P = require('../electron/v2/read-models/presentation/places');
const { causalVerbIn } = require('../electron/v2/read-models/presentation/timing-context');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-f-places-'));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const rows = [
  { scope: 'city', name: 'Denver', code: 'US', region: 'CO', from: 'audience_geo' },
  { scope: 'city', name: 'São Paulo', code: 'BR', region: null, from: 'audience_geo' },
  { scope: 'city', name: 'Reading', code: 'GB', region: 'England', from: 'audience_geo' },
  { scope: 'city', name: 'Paris', code: 'FR', region: null, from: 'audience_geo' },
  { scope: 'city', name: 'Paris', code: 'US', region: 'TX', from: 'audience_geo' },
  { scope: 'city', name: 'New York', code: 'US', region: 'NY', from: 'audience_geo' },
  { scope: 'city', name: 'York', code: 'GB', region: 'England', from: 'audience_geo' },
  { scope: 'city', name: 'Tulsa', code: '', region: 'OK', from: 'events' },
  { scope: 'country', name: 'Brazil', code: 'BR', region: null, from: 'audience_geo' },
];
const cat = P.buildPlaceCatalog(rows);

test('folding, keys and an event city', () => {
  assert.equal(P.foldPlace('São  Paulo!'), 'sao paulo');
  assert.equal(P.placeKey({ scope: 'city', name: 'São Paulo', code: 'br' }), 'city:sao paulo|BR');
  assert.equal(P.placeKey({ scope: 'city', name: 'Tulsa', code: '' }), 'city:tulsa|');
  assert.equal(P.placeKey({ scope: 'country', name: 'Brazil', code: 'br' }), 'country:BR');
  assert.deepEqual(P.splitEventCity('Denver, CO'), { name: 'Denver', hint: 'CO' });
  assert.deepEqual(P.splitEventCity('Denver'), { name: 'Denver', hint: null });
});
test('one place per key, every table it was seen in', () => {
  const c = P.buildPlaceCatalog([...rows, { scope: 'city', name: 'Denver', code: 'us', region: 'CO', from: 'events' }]);
  assert.deepEqual(c.byKey.get('city:denver|US').from.sort(), ['audience_geo', 'events']);
  assert.deepEqual(c.byFolded.get('denver'), ['city:denver|US']);
});
test('accents and punctuation fold away', () => {
  assert.deepEqual(P.findPlaceMentions('come to SAO PAULO!!', cat).map((m) => m.folded), ['sao paulo']);
});
test('the longest name wins and its words are not reused', () => {
  assert.deepEqual(P.findPlaceMentions('new york please', cat).map((m) => m.folded), ['new york']);
  const [m] = P.findPlaceMentions('new york please', cat);
  assert.equal('new york please'.slice(m.start, m.end), 'new york');
});
test('two places with one name share one folded entry', () => {
  assert.deepEqual(cat.byFolded.get('paris').sort(), ['city:paris|FR', 'city:paris|US']);
});
test('short words never match', () => {
  assert.deepEqual(P.findPlaceMentions('ok la ny', P.buildPlaceCatalog([{ scope: 'city', name: 'La', code: 'US', from: 'events' }])), []);
});
test('judging a name', () => {
  const words = new Set(['reading', 'nice']);
  const ctx = { catalog: cat, words, releaseTitles: new Set(['tulsa']), artistNames: new Set() };
  assert.equal(P.ambiguity('denver', ctx), null);
  assert.equal(P.ambiguity('reading', ctx), 'ordinary-word');
  assert.equal(P.ambiguity('paris', ctx), 'several-places');
  assert.equal(P.ambiguity('tulsa', ctx), 'release-title');
  assert.equal(P.ambiguity('denver', { ...ctx, words: null }), 'no-word-list');
  assert.equal(P.ambiguity('sao paulo', { ...ctx, words: null }), null);
});
test('the word list keeps lower-case entries only', () => {
  const f = path.join(tmp, 'words'); fs.writeFileSync(f, 'reading\nDenver\nnice\n');
  assert.deepEqual([...P.loadWordList(f)].sort(), ['nice', 'reading']);
  assert.equal(P.loadWordList(path.join(tmp, 'missing')), null);
});
test('every sentence is plain and uses no cause word', () => {
  for (const t of Object.values(P.AMBIGUITY_TEXT)) { assert.equal(causalVerbIn(t), null); assert.doesNotMatch(t, /degraded/i); }
  assert.deepEqual(Object.keys(P.AMBIGUITY_TEXT).sort(), ['artist-name', 'no-word-list', 'ordinary-word', 'release-title', 'several-places']);
});

// Review fix: an event city has a region hint, not a country code.
test('a show city with no code joins the one coded place of that name', () => {
  const c = P.buildPlaceCatalog([
    { scope: 'city', name: 'Denver', code: '', region: 'CO', from: 'events' },
    { scope: 'city', name: 'Denver', code: 'US', region: null, from: 'audience_geo' },
  ]);
  assert.deepEqual(c.byFolded.get('denver'), ['city:denver|US']);
  assert.equal(c.byKey.has('city:denver|'), false);
  assert.deepEqual(c.byKey.get('city:denver|US').from.sort(), ['audience_geo', 'events']);
  assert.equal(c.byKey.get('city:denver|US').region, 'CO');
  assert.equal(P.ambiguity('denver', { catalog: c, words: new Set() }), null);
});
test('a show city with no code stays apart when two coded places share the name', () => {
  const c = P.buildPlaceCatalog([
    { scope: 'city', name: 'Paris', code: 'FR', region: null, from: 'audience_geo' },
    { scope: 'city', name: 'Paris', code: '', region: null, from: 'events' },
    { scope: 'city', name: 'Paris', code: 'US', region: 'TX', from: 'audience_geo' },
  ]);
  assert.deepEqual(c.byFolded.get('paris').sort(), ['city:paris|', 'city:paris|FR', 'city:paris|US']);
  assert.equal(P.ambiguity('paris', { catalog: c, words: new Set() }), 'several-places');
});
test('a show city with no coded twin stays as it is', () => {
  const c = P.buildPlaceCatalog([{ scope: 'city', name: 'Tulsa', code: '', region: 'OK', from: 'events' }]);
  assert.deepEqual(c.byFolded.get('tulsa'), ['city:tulsa|']);
});

// Review fix: letters that do not decompose still fold.
test('letters with no accent mark to strip still fold', () => {
  assert.equal(P.foldPlace('Łódź'), 'lodz');
  assert.equal(P.foldPlace('Tromsø'), 'tromso');
  assert.equal(P.foldPlace('Straße ÆŒÞıĐ'), 'strasse aeoethid');
  const c = P.buildPlaceCatalog([
    { scope: 'city', name: 'Łódź', code: 'PL', from: 'audience_geo' },
    { scope: 'city', name: 'Tromsø', code: 'NO', from: 'audience_geo' },
  ]);
  assert.deepEqual(P.findPlaceMentions('Lodz and tromso please', c).map((m) => m.folded), ['lodz', 'tromso']);
});

// Task 7 fix round 1, point 2: Instagram stores cities with no country code.
// Such a row is the one coded place of its name, and never one of two.
test('a platform city row with no code is the one coded place of that name, never one of two', () => {
  const { rowIsPlace } = require('../electron/v2/read-models/fan-places-read-model');
  const cat = P.buildPlaceCatalog([
    { scope: 'city', name: 'Denver', code: 'US', region: 'CO', from: 'audience_geo' },
    { scope: 'city', name: 'Paris', code: 'FR', region: null, from: 'audience_geo' },
    { scope: 'city', name: 'Paris', code: 'US', region: 'TX', from: 'audience_geo' },
    { scope: 'city', name: 'Denver', code: null, region: null, from: 'audience_geo' },
    { scope: 'city', name: 'Paris', code: null, region: null, from: 'audience_geo' },
  ]);
  const den = cat.byKey.get('city:denver|US');
  assert.equal(rowIsPlace({ scope: 'city', name: 'Denver', code: null }, den), true);
  assert.equal(rowIsPlace({ scope: 'city', name: 'denver', code: '' }, den), true);
  assert.equal(rowIsPlace({ scope: 'city', name: 'Denver', code: 'GB' }, den), false);
  for (const k of ['city:paris|FR', 'city:paris|US']) {
    assert.equal(rowIsPlace({ scope: 'city', name: 'Paris', code: null }, cat.byKey.get(k)), false, k);
  }
  // The codeless Paris stays its own place, and only a codeless row is it.
  assert.equal(rowIsPlace({ scope: 'city', name: 'Paris', code: null }, cat.byKey.get('city:paris|')), true);
  assert.equal(rowIsPlace({ scope: 'city', name: 'Paris', code: 'FR' }, cat.byKey.get('city:paris|')), false);
});
