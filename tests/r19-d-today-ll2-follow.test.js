'use strict';

// tests/r19-d-today-ll2-follow.test.js — 1.9 Plan D, Today live look 2
// follow-up: no tile title shares its line with the dates (Since moves its
// window into the body's first line); no reason or honesty line is cut with
// an ellipsis (Since's gap words and left-out line, Next up's standing and
// held-here note); Coverage's artist cell is left-aligned. The foot sentence
// rule (same sources said once) is pinned in r19-d-today-coverage.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const css = () => fs.readFileSync(path.join(ROOT, 'styles', '22-today-desk.css'), 'utf8');
const rule = (sel) => {
  const s = css();
  const i = s.indexOf(sel + ' {');
  assert.ok(i >= 0, 'rule ' + sel);
  return s.slice(i, s.indexOf('}', i) + 1);
};

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const since = await import(url('screens/today/widgets/desk-since.js'));
  const adapter = await import(url('adapters/today-since-adapter.js'));
  const board = await import(url('screens/today/board.js'));
  return { since, adapter, board };
}

const VM = (adapter) => adapter.sinceModel({
  ok: true, accountId: 'a', since: '2026-11-05T18:00:00.000Z', sinceBasis: 'last-capture', fromDate: '2026-11-05', toDate: '2026-11-09', newCaptures: 2, text: '',
  stats: [
    { key: 'followers', from: 5000, to: 5400, change: 400, platforms: ['instagram'], byPlatform: [{ platformKey: 'instagram', from: 3000, to: 3300, change: 300 }] },
    { key: 'streams', from: null, to: null, change: null, platforms: [], byPlatform: [] },
    { key: 'listeners', from: null, to: null, change: null, platforms: [], byPlatform: [] },
  ],
  leftOut: [{ platformKey: 'applemusic', reason: 'one-side-only', stat: 'listeners' }, { platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' }, { platformKey: 'deezer', reason: 'one-side-only', stat: 'listeners' }],
});

test('Since: the tile head carries no dates; the window is the body’s first line', async () => {
  const { since, adapter, board } = await mods();
  const def = board.getWidget('desk-since');
  assert.equal(typeof def.headActions, 'undefined', 'nothing shares the title’s line');
  const html = since.deskSinceRender(VM(adapter), { size: '1x1', accountId: 'a' });
  const head = html.slice(0, html.indexOf('class="wbody"'));
  assert.doesNotMatch(head, /Nov 5 → Nov 9/);
  const body = html.slice(html.indexOf('class="wbody"'));
  assert.match(body, /^class="wbody"><div class="dk-since[^"]*"[^>]*><p class="dk-since__top"><span class="dk-since__range mono">Nov 5 → Nov 9<\/span>/);
});

test('Since at 1x1: "N left out" on the window’s line, short true gap words; every reason is in the source card', async () => {
  const { since, adapter } = await mods();
  const vm = VM(adapter);
  assert.equal(vm.leftOutNames.length, 3);
  assert.equal(vm.leftOutNames[0], 'Apple Music');
  const html = since.deskSinceBody(vm, { size: '1x1', accountId: 'a' });
  const top = /<p class="dk-since__top">[\s\S]*?<\/p>/.exec(html)[0];
  assert.match(top, />3 left out</);
  assert.doesNotMatch(html, /title=|dk-since__left/);
  assert.match(html, /data-stat="streams"[\s\S]*>Not read twice\.</);
  const wide = since.deskSinceBody(vm, { size: '2x1', accountId: 'a' });
  assert.match(wide, /Not read on both sides yet\./);
  assert.match(wide, /Apple Music left out: read on one side only\./);
});

test('no reason line is cut: Since’s gap words and left-out line, Next up’s standing and held-here note wrap', () => {
  for (const sel of ['.dk-since__words', '.dk-next__echo', '.dk-next__held']) {
    const r = rule(sel);
    assert.doesNotMatch(r, /ellipsis|nowrap/, sel);
  }
  assert.doesNotMatch(rule('.dk-since__left > span:first-child'), /ellipsis|nowrap/);
  assert.doesNotMatch(css(), /\.dk-since--compact \.dk-since__left \{ flex-wrap: nowrap; \}/);
});

test('Coverage: the artist cell is left-aligned inside Today’s own partial', () => {
  assert.match(rule('.desk-cov-grid th.desk-cov-who'), /text-align: left/);
  assert.match(rule('.desk-cov-whotxt'), /align-items: flex-start/);
});
