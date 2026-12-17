// 2026-09-27 optimize-16 cmdk — the ⌘K labelled query set. Each query names
// its expected TOP HIT (an Ask family+params, a thing, an action) or `null`
// for a query that must return NO answer (irrelevant, or a metric/platform no
// question can speak about). Deterministic: the parser and scorer in
// core/query-parse.js + core/nav-index.js's cmdkSearch, no network, no LLM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cmdkSearch, cmdkSuggested, CMDK_MAX_ROWS } from '../renderer/social/core/nav-index.js';
import { parseQuery, parseWindow, norm, editDistance } from '../renderer/social/core/query-parse.js';
import { browseGroups } from '../renderer/social/screens/explore/ask.js';

const releases = [
  { id: 'r1', title: 'Amber Signal' },
  { id: 'r2', title: 'Café Nuit' },
  { id: 'r3', title: 'Emergence (Remix)' },
  { id: 'r4', title: 'Waves' },
];
const songs = [{ id: 's1', title: 'Amber Signal' }];
const catalog = browseGroups({ releases, songs }).flatMap((g) => g.items);
const posts = [
  { kind: 'post', id: 'post-1', postId: 1, label: 'Tour announcement — Berlin, Paris, London', caption: 'Tour announcement — Berlin, Paris, London', sublabel: 'Content · Instagram' },
  { kind: 'post', id: 'post-2', postId: 2, label: 'Studio session clip', caption: 'Studio session clip', sublabel: 'Content · TikTok' },
];
const pins = [{ kind: 'pin', id: 'pin-1', label: 'Spotify followers weekly', sublabel: 'Pinned to Today' }];
const artists = [{ id: 'a1', name: 'Elias Thorne' }, { id: 'a2', name: 'Delia Stoltz' }];
const SRC = { catalog, releases, posts, pins, artists, artist: 'Elias Thorne', now: '2026-09-27T12:00:00Z' };

const Q = (family, params = {}) => ({ family, params });
const CASES = [
  // timing — why / rise, streams
  ['why did my streams rise', Q('timing', { metric: 'streams' })],
  ['why are streams up', Q('timing', { metric: 'streams' })],
  ['what explains the jump in plays', Q('timing', { metric: 'streams' })],
  ['streams spike reason', Q('timing', { metric: 'streams' })],
  ['why did straems go up', Q('timing', { metric: 'streams' })], // typo
  ['Why did Spotify streams jump?', Q('timing', { metric: 'streams' })],
  // timing — listeners
  ['why did monthly listeners rise', Q('timing', { metric: 'listeners' })],
  ['spotify listeners jump why', Q('timing', { metric: 'listeners' })],
  ['why are my listners up', Q('timing', { metric: 'listeners' })], // typo
  // growth
  ['which releases grew the most', Q('growth', { win: '90', rank: 'gained' })],
  ['top songs by streams gained', Q('growth', { win: '90', rank: 'gained' })],
  ['fastest growing releases this month', Q('growth', { win: '30', rank: 'pct' })],
  ['release growth percent', Q('growth', { win: '30', rank: 'pct' })],
  ['best releases this year', Q('growth', { win: '365', rank: 'gained' })],
  ['biggest gains over 12 months', Q('growth', { win: '365', rank: 'gained' })],
  ['amber signal growth', Q('growth', { win: '90', rank: 'gained' }), 'Amber Signal'],
  ['why did amber signal rise', Q('timing', { metric: 'streams' }), 'Amber Signal'],
  // lift / launch
  ['did my latest release lift streams', Q('lift')],
  ['release lift', Q('lift')],
  ['how is the new release starting', Q('launch')],
  ['latest single launch', Q('launch')],
  // outliers
  ['best posts', Q('outliers', { dir: 'above' })],
  ['which videos went viral', Q('outliers', { dir: 'above' })],
  ['top instagram posts', Q('outliers', { dir: 'above' })],
  ['worst posts', Q('outliers', { dir: 'below' })],
  ['posts that flopped', Q('outliers', { dir: 'below' })],
  ['underperforming reels', Q('outliers', { dir: 'below' })],
  // trajectories
  ['how do posts do in their first week', Q('trajectories')],
  ['post trajectories', Q('trajectories')],
  // pitching
  ['did pitching pay off', Q('pitching', { view: 'roi' })],
  ['is playlist pitching worth it', Q('pitching', { view: 'roi' })],
  ['which curators accepted the most', Q('pitching', { view: 'concentration' })],
  ['top curators', Q('pitching', { view: 'concentration' })],
  // geo
  ['where are my listeners', Q('geo')],
  ['which countries stream the most', Q('geo')],
  ['top cities', Q('geo')],
  // things
  ['amber signal', { thing: 'release', label: 'Amber Signal' }],
  ['cafe nuit', { thing: 'release', label: 'Café Nuit' }], // accents
  ['CAFÉ-NUIT', { thing: 'release', label: 'Café Nuit' }], // case + punctuation
  ['emergance', { thing: 'release', label: 'Emergence (Remix)' }], // typo
  ['tour announcement', { thing: 'post', label: 'Tour announcement — Berlin, Paris, London' }],
  ['studio session', { thing: 'post', label: 'Studio session clip' }],
  ['spotify followers weekly', { thing: 'pin', label: 'Spotify followers weekly' }],
  // actions — only on a typed verb
  ['new note', { action: 'cmd-note-new' }],
  ['add a task', { action: 'cmd-task-new' }],
  ['present this week', { action: 'cmd-present' }],
  ['capture next', { action: 'cmd-capture-next' }],
  // a setting only when its name is typed
  ['appearance settings', { action: 'settings-general' }], // appearance is General's alias
  ['settings team', { action: 'settings-team' }],
  // irrelevant / unanswerable → NO answer
  ['weather in paris', null],
  ['pizza', null],
  ['asdfghjkl', null],
  ['who won the game last night', null],
  ['instagram followers last month', null], // no question speaks about IG followers
  ['tiktok streams', null], // streams are not a TikTok metric in any question
  ['go to music', null], // navigation is the sidebar's job now
  ['inspect', null], // verb entries are gone
];

function topOf(r) { return r.top; }

for (const [q, want, focusTitle] of CASES) {
  test(`cmdk · "${q}"`, () => {
    const r = cmdkSearch(q, SRC);
    const top = topOf(r);
    if (want === null) {
      assert.ok(!top || top.kind !== 'question', `expected no answer, got ${top && top.label}`);
      if (!top) {
        assert.ok(r.none, 'an honest "no good match" with suggestions');
        assert.equal(r.none.suggestions.length, 2);
      }
      return;
    }
    assert.ok(top, `expected a top hit for "${q}", got none`);
    if (want.family) {
      assert.equal(top.kind, 'question', `top was ${top.kind} "${top.label}"`);
      assert.equal(top.family, want.family, `top family ${top.family} (${top.label})`);
      for (const k of Object.keys(want.params)) assert.equal(String(top.params[k]), want.params[k], `${k} of "${top.label}"`);
      if (focusTitle) assert.equal(top.focus && top.focus.title, focusTitle);
    } else if (want.thing) {
      assert.equal(top.kind, want.thing, `top was ${top.kind} "${top.label}"`);
      assert.equal(top.label, want.label);
    } else if (want.action) {
      assert.equal(top.id, want.action, `top was ${top.id} "${top.label}"`);
    }
    assert.ok(r.flat.length <= CMDK_MAX_ROWS, 'at most 8 rows');
  });
}

test('cmdk · no "Go to", verb, or cheat-sheet rows ever', () => {
  for (const q of ['go', 'music', 'today', 'drill', 'compare', 'roster', 'ask', 'pitching']) {
    const r = cmdkSearch(q, SRC);
    for (const e of r.flat) {
      assert.ok(!/^Go to /.test(e.label), `"${q}" listed ${e.label}`);
      assert.notEqual(e.kind, 'verb');
      assert.notEqual(e.kind, 'route');
    }
  }
});

test('cmdk · actions appear only when a verb is typed', () => {
  for (const q of ['amber signal', 'streams', 'best posts', 'where']) {
    const r = cmdkSearch(q, SRC);
    assert.ok(!r.flat.some((e) => /^cmd-(note|task|present|capture)/.test(e.id || '')), q);
  }
});

test('cmdk · groups only when non-empty, top hit not repeated', () => {
  const r = cmdkSearch('amber signal growth', SRC);
  for (const g of r.groups) assert.ok(g.items.length > 0);
  assert.ok(!r.groups.some((g) => g.items.includes(r.top)));
});

test('cmdk · suggested questions come from unusual moves, max 3', () => {
  const cards = [{ family: 'streams', tone: 'up', headline: 'Streams rose 40% this week' }, { family: 'gauge', tone: 'up', headline: 'Listeners up' }];
  const s = cmdkSuggested(cards, catalog, { artist: 'Elias Thorne' });
  assert.equal(s.length, 3);
  assert.equal(s[0].family, 'timing'); assert.equal(s[0].params.metric, 'streams');
  assert.equal(s[1].params.metric, 'listeners');
  assert.match(s[0].label, /Elias Thorne’s streams/);
});

test('query-parse · entities', () => {
  const p = parseQuery('why did ig followers drop since June', { now: '2026-09-27T00:00:00Z' });
  assert.deepEqual(p.platforms, ['instagram']);
  assert.deepEqual(p.metrics, ['followers']);
  assert.ok(p.intents.includes('why') && p.intents.includes('drop'));
  assert.equal(p.window.label, 'since June');
  assert.equal(parseWindow('last 90 days').days, 90);
  assert.equal(parseWindow('this week').days, 7);
  assert.equal(norm('Café-Nuit!'), 'cafe nuit');
  assert.equal(editDistance('straems', 'streams'), 1);
  assert.equal(parseQuery('monthly listeners').window, null);
});

// ── 2026-09-27 optimize-16 cmdk · Journal notes/tasks + curators are Things ──
test('cmdkSearch (2026-09-27 optimize-16 cmdk): a note/task is found by its words; "task" alone never lists the Journal', async () => {
  const notes = [
    { id: 'n1', kind: 'note', body: 'Call Delia about the Berlin mastering' },
    { id: 'n2', kind: 'task', body: 'Send stems to the label', due: '2026-10-01' },
  ];
  const r = cmdkSearch('berlin mastering', { notes });
  assert.equal(r.top && r.top.kind, 'note');
  assert.equal(r.top.noteId, 'n1');
  const t = cmdkSearch('stems', { notes });
  assert.equal(t.top && t.top.noteKind, 'task');
  assert.match(t.top.sublabel, /due 2026-10-01/);
  const bare = cmdkSearch('task', { notes });
  assert.ok(!bare.flat.some((e) => e.kind === 'note'), 'a lexicon word alone lists no notes');
});

test('cmdkSearch (2026-09-27 optimize-16 cmdk): a curator is found by name, never by the word "curator" alone', async () => {
  const curators = [{ name: 'Chill Horizons', accepted: 3, pitches: 7 }, { name: 'Deep Focus Radio', accepted: 1, pitches: 2 }];
  const r = cmdkSearch('chill horizons', { curators });
  assert.equal(r.top && r.top.kind, 'curator');
  assert.equal(r.top.label, 'Chill Horizons');
  assert.match(r.top.sublabel, /3 of 7 accepted/);
  assert.ok(!cmdkSearch('curator', { curators }).flat.some((e) => e.kind === 'curator'));
});

test('scoreAnswer (2026-09-27 optimize-16 cmdk): "why did instagram jump" answers with the posts-above-usual question (a social platform means posts)', async () => {
  const catalog = [
    { family: 'outliers', params: { thr: '3', dir: 'above' }, q: 'Which posts did 3× better than usual for their account?' },
    { family: 'outliers', params: { thr: '2', dir: 'below' }, q: 'Which posts fell well short of their account’s usual?' },
    { family: 'timing', params: { metric: 'streams', sens: 'balanced' }, q: 'What might explain a rise in my streams?' },
  ];
  const r = cmdkSearch('why did instagram jump', { catalog });
  assert.equal(r.top && r.top.family, 'outliers');
  assert.equal(r.top.params.dir, 'above');
  const d = cmdkSearch('why did tiktok drop', { catalog });
  assert.equal(d.top && d.top.params.dir, 'below');
  assert.ok(!r.flat.some((e) => e.family === 'timing'), 'streams questions never answer an Instagram query');
});
