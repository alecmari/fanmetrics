'use strict';

// deck-17 · U1 — the meeting order: MEETING_ORDER, buildDeck reorder with stub
// builders, tolerant missing modules, Elias-before-Delia roster order.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

const DIR = path.resolve(__dirname, '../electron/v2/report');
const D = require('../electron/v2/report/deck');

const ELIAS = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

// Install stub builder modules (a null entry = a module that is missing).
function withStubs(stubs, fn) {
  const orig = Module._resolveFilename;
  const fakes = {};
  for (const [name, exp] of Object.entries(stubs)) {
    const f = path.join(DIR, name + '.js');
    fakes[f] = name;
    if (exp) require.cache[f] = { id: f, filename: f, loaded: true, exports: exp, children: [], paths: [] };
  }
  Module._resolveFilename = function (req, parent, ...rest) {
    const f = Object.keys(fakes).find((k) => path.resolve(path.dirname(parent && parent.filename || ''), req) === k.replace(/\.js$/, '') || req === k);
    if (f && parent && parent.filename === path.join(DIR, 'deck.js')) {
      if (stubs[fakes[f]]) return f;
      const err = new Error("Cannot find module '" + req + "'"); err.code = 'MODULE_NOT_FOUND'; throw err;
    }
    return orig.call(this, req, parent, ...rest);
  };
  try { return fn(); } finally {
    Module._resolveFilename = orig;
    for (const f of Object.keys(fakes)) delete require.cache[f];
  }
}

const brief = () => ({
  ok: true,
  week: { from: '2026-10-05', to: '2026-10-11', days: 7 },
  masthead: { artist: 'Elias Thorne' },
  tiles: [], lanes: [], sections: [],
});
const doc = { ok: true, cover: {}, sections: [] };
const mk = (kind) => ({ key: kind, kind, title: kind });

test('MEETING_ORDER lists streaming, posts, followers in order', () => {
  const o = D.MEETING_ORDER;
  const at = (k) => o.indexOf(k);
  assert.equal(o[0], 'cover');
  assert.equal(o[o.length - 1], 'sources');
  const seq = ['stream-total', 'stream-cumulative', 'stream-weekly-spike', 'stream-songs', 'posts-recent', 'post-history', 'post-comments', 'followers-board', 'followers:*', 'coming-up'];
  for (let i = 1; i < seq.length; i += 1) assert.ok(at(seq[i - 1]) >= 0 && at(seq[i - 1]) < at(seq[i]), seq[i - 1] + ' before ' + seq[i]);
  assert.ok(at('trend') > at('stream-songs') && at('geography') < at('posts-recent'));
  assert.ok(Object.isFrozen(o));
});

test('buildDeck puts stub builders in meeting order and a skip lands in skipped', () => {
  const r = withStubs({
    'deck-followers': { build: () => [mk('followers-board')] },
    'deck-posts': { build: () => [mk('post-comments'), mk('posts-recent')] },
    'deck-streaming': { build: () => [mk('stream-songs'), mk('stream-total')] },
  }, () => D.buildDeck({}, doc, { accountId: 'a', brief: brief() }));
  assert.equal(r.ok, true);
  const kinds = r.slides.map((s) => s.kind);
  const pos = (k) => kinds.indexOf(k);
  assert.ok(pos('stream-total') < pos('stream-songs'));
  assert.ok(pos('stream-songs') < pos('posts-recent'));
  assert.ok(pos('posts-recent') < pos('post-comments'));
  assert.ok(pos('post-comments') < pos('followers-board'));
  assert.equal(kinds[0], 'cover');
  assert.equal(kinds[kinds.length - 1], 'sources');
});

test('a missing module, a skip and a throw never throw out of buildDeck', () => {
  const r = withStubs({
    'deck-streaming': null,
    'deck-posts': { build: () => ({ skip: 'Posts: none this week.' }) },
    'deck-followers': { build: () => { throw new Error('boom'); } },
  }, () => D.buildDeck({}, doc, { accountId: 'a', brief: brief() }));
  assert.equal(r.ok, true);
  assert.ok(r.skipped.some((s) => /Posts: none this week/.test(s.why)));
  assert.ok(r.skipped.some((s) => /Followers board/.test(s.title)));
  assert.ok(r.slides.some((s) => s.kind === 'sources'));
});

test('roster order puts Elias before Delia whatever the input order', async () => {
  const { buildRunningOrder, meetingSort, MEETING_ARTIST_ORDER } = await import('../renderer/social/screens/present/model.js');
  MEETING_ARTIST_ORDER.splice(0, MEETING_ARTIST_ORDER.length, { id: ELIAS, name: 'Elias Thorne' }, { id: DELIA, name: 'Delia Marsh' });
  const deck = (n) => ({ state: 'ok', deck: { artistName: n, week: null, roster: null, slides: [{ key: 'cover', kind: 'cover' }, { key: 'sources', kind: 'sources' }] } });
  const decks = [
    { artistId: 'z', name: 'Zed', result: deck('Zed') },
    { artistId: DELIA, name: 'Delia Marsh', result: deck('Delia Marsh') },
    { artistId: 'q', name: 'Q', result: deck('Q') },
    { artistId: ELIAS, name: 'Elias Thorne', result: deck('Elias Thorne') },
  ];
  assert.deepEqual(meetingSort(decks).map((d) => d.name), ['Elias Thorne', 'Delia Marsh', 'Zed', 'Q']);
  const o = buildRunningOrder({ mode: 'roster', decks });
  assert.deepEqual(o.chapters.map((c) => c.name), ['Elias Thorne', 'Delia Marsh', 'Zed', 'Q']);
  // name fallback when ids differ
  const byName = [{ artistId: 'x1', name: 'Delia Marsh', result: deck('Delia Marsh') }, { artistId: 'x2', name: 'elias thorne', result: deck('elias thorne') }];
  assert.deepEqual(meetingSort(byName).map((d) => d.artistId), ['x2', 'x1']);
});
