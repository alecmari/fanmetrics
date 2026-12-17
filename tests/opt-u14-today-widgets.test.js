'use strict';

// opt-u14-today-widgets.test.js — optimize-16 Unit U14 (Today widgets), 2026-09-24.
//
// Pins the Apple-widget pass on the Today board:
//   A  one anatomy: quiet head (glyph · plain title · ⓘ), a plain subtitle,
//      no "as of" stamp in the head — freshness is a hover footnote + the ⓘ
//   B  the Customize gallery: grouped by kind, S / M / L size picker mapped to
//      each template's LEGAL sizes, Add at the picked size; keyboard reorder
//   C  every widget has a one-sentence subtitle and a "what would fill it" hint
//   D  entrance marker only on the full render; spark endpoint on the last
//      MEASURED point
// plus escaping of every new string surface.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) { return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel); }

async function loadAll() {
  await import(rendererUrl('screens/today/widgets/index.js'));
  const board = await import(rendererUrl('screens/today/board.js'));
  const copy = await import(rendererUrl('screens/today/widget-copy.js'));
  const dock = await import(rendererUrl('screens/today/dock.js'));
  const { pack } = await import(rendererUrl('screens/today/pack.js'));
  return { board, copy, dock, pack };
}

// ── C · plain-language copy is complete ────────────────────────────────────

test('C: every visible template has a one-sentence subtitle and a fill hint', async () => {
  const { board, copy } = await loadAll();
  for (const tpl of board.visibleTpls()) {
    const sub = copy.subtitleOf(tpl, board.defaultCfg(tpl));
    assert.ok(sub && /\.$/.test(sub), `${tpl} has a sentence subtitle`);
    assert.ok(sub.length <= 80, `${tpl} subtitle stays one short line (${sub.length})`);
    assert.ok(!/[A-Z]{4,}/.test(sub), `${tpl} subtitle is sentence case, not shouting`);
    assert.ok(copy.fillHintOf(tpl), `${tpl} says what would fill it`);
  }
  assert.equal(copy.subtitleOf('quiet-gainers'), 'Songs growing faster than their usual pace.');
});

test('C: Top Movers’ subtitle follows its own scope knob', async () => {
  const { copy } = await loadAll();
  assert.match(copy.subtitleOf('top-movers', { scope: 'releases' }), /releases/);
  assert.match(copy.subtitleOf('top-movers', { scope: 'accounts' }), /accounts/);
});

// ── A · the card head ──────────────────────────────────────────────────────

// 2026-09-27 optimize-16 widgets: DEFAULT_LAYOUT is now the three designed
// kinds (release, streams, posts), whose card head is title-only — they draw
// their OWN window line in the body (wk-anatomy.js bodyHTML's `.wk-win`), so a
// second `.wsub` line in the head would just repeat it (board.js wheadHTML).
// Every other template still carries the plain-language `.wsub` subtitle.
test('A: the head carries title + subtitle + ⓘ and NO "as of" stamp; freshness is a footnote', async () => {
  const { board, pack } = await loadAll();
  const items = board.defaultBoard();
  const html = board.renderBoardHTML(items, pack(items, 4), { editing: true, cols: 4 });
  // 1.9 Plan D Today Task 1: a card's head is its tray's head (label on the left,
  // the cluster on the right); the subtitle leads the card's face.
  const heads = (html.match(/<section class="kit-tray wtray"[\s\S]*?<div class="wbody">/g) || []);
  assert.equal(heads.length, items.length, 'one head per placed card');
  const noSubTpls = ['streams', 'release', 'posts'];
  heads.forEach((h, i) => {
    assert.match(h, /class="kit-tray__label"/);
    if (noSubTpls.indexOf(items[i].tpl) < 0) {
      // Live look fix wave (1.9 Plan D): the sentence is the tray's accessible
      // description, not a visible line in the body.
      const id = /id="(w-[^"]+)"/.exec(h)[1];
      assert.match(h, new RegExp('aria-describedby="' + id + '-desc"'), `${items[i].tpl}: every other card states what it shows`);
      assert.match(h, new RegExp('<p class="kit-vh" id="' + id + '-desc">[^<]+</p>'));
      assert.ok(!/class="wsub"/.test(h), `${items[i].tpl}: no visible describing line in the body`);
    } else {
      assert.ok(!/class="wsub"|-desc"/.test(h), `${items[i].tpl}: the head stays title-only, its body draws the window line`);
    }
    assert.ok(!/stm--widget/.test(h), 'no per-card stamp in the head');
    assert.ok(!/as of \d{4}-\d{2}-\d{2}/i.test(h.replace(/(?:title|aria-label)="[^"]*"/g, '')),
      'no visible "as of" date in the head');
  });
  assert.match(html, /<div class="wfresh">/, 'the capture date survives as a footnote');
});

test('A: the ⓘ is a live popover button only where the template has a method note', async () => {
  const { board } = await loadAll();
  board.registerWidget('u14-noted', {
    title: 'Noted', note: 'How it is measured.', stamp: '2026-09-20', sizes: ['2x1'], render: () => '<p>x</p>',
  });
  board.registerWidget('u14-bare', { title: 'Bare', sizes: ['2x1'], render: () => '<p>x</p>' });
  const noted = board.makeItem('u14-noted', '2x1');
  const bare = board.makeItem('u14-bare', '2x1');
  const nh = board.wheadHTML(board.getWidget('u14-noted'), true, noted);
  assert.match(nh, /class="winfo" type="button" data-action="pop" data-pop="w:u14-noted#\d+"/);
  assert.match(nh, /aria-label="About Noted\. As of 2026-09-20"/);
  assert.ok(!/winfo/.test(board.wheadHTML(board.getWidget('u14-bare'), true, bare)));
  // In the tray (live=false) nothing may open a board popover.
  assert.ok(!/data-action="pop"/.test(board.wheadHTML(board.getWidget('u14-noted'), false, noted)));
  assert.equal(board.freshTextOf(board.getWidget('u14-noted'), noted), 'As of 2026-09-20');
});

test('A: size toggle names sizes (S / M / L / Tall / Wide) and remove is a minus', async () => {
  const { board, copy, pack } = await loadAll();
  const items = board.defaultBoard();
  const html = board.renderBoardHTML(items, pack(items, 4), { editing: true, cols: 4 });
  const labels = (html.match(/data-action="size"[^>]*>([^<]*)</g) || []).map((m) => m.replace(/.*>/, '').replace('<', ''));
  assert.ok(labels.length > 0);
  for (const l of labels) assert.ok(['S', 'M', 'L', 'Tall', 'Wide'].includes(l), `size chip "${l}" is a name`);
  assert.ok(!/✕/.test(html));
  assert.match(html, /data-action="remove"[^>]*>−<\/button>/);
  assert.equal(copy.sizeName('2x2', true), 'Large');
  assert.equal(copy.sizeName('weird'), 'weird');
});

// ── B · the gallery ────────────────────────────────────────────────────────

test('B: gallery groups by kind, in reading order, and loses no template', async () => {
  const { board, copy, dock } = await loadAll();
  const groups = copy.galleryGroups(board.visibleTpls());
  const kinds = groups.map((g) => g.kind);
  // 2026-09-27 optimize-16 widgets-7: the gallery now offers only the 7
  // owner-approved kinds (Metric/Streams/Release/Posts/Goal/Tasks/Saved
  // answer), which span exactly three of widget-copy's KINDS groups —
  // Streaming (streams, release), Social (posts, metric) and Tasks (goal,
  // tasks, saved-answer). Findings/Health have no member left to group.
  // ('Other' may trail here too — this file's OWN throwaway `u14-*` test
  // templates below register with no `cat`, which is real u14-noted/
  // u14-bare test pollution shared within this file's module cache, not a
  // product template; excluded rather than reordering the other tests.)
  assert.deepEqual(kinds.filter((k) => k !== 'Other'), ['Streaming', 'Social', 'Tasks']);
  const flat = groups.flatMap((g) => g.tpls).sort();
  assert.deepEqual(flat, board.visibleTpls().slice().sort(), 'every template appears exactly once');
  assert.equal(copy.kindOf('streaming-snapshot'), 'Streaming');
  assert.equal(copy.kindOf('latest-posts'), 'Social');
  assert.equal(copy.kindOf('tasks'), 'Tasks');
  // The scope pop-up offers the same kinds, and a kind scopes the list.
  const cats = dock.trayCategories('All').map((c) => c.v);
  assert.deepEqual(cats.slice(0, 1), ['All']);
  assert.ok(cats.includes('Streaming'));
  const only = dock.trayList([], { cat: 'Streaming' });
  assert.ok(only.length && only.every((t) => copy.kindOf(t) === 'Streaming'));
});

test('B: size picker maps S / M / L onto each template’s LEGAL sizes only', async () => {
  const { board, copy } = await loadAll();
  for (const tpl of board.visibleTpls()) {
    const def = board.getWidget(tpl);
    const choices = copy.sizeChoices(def);
    assert.deepEqual(choices.map((c) => c.size).sort(), def.sizes.slice().sort(), `${tpl}: picker = legal sizes`);
  }
  const ch = copy.sizeChoices({ sizes: ['2x2', '1x1', '2x1'] }).map((c) => c.short);
  assert.deepEqual(ch, ['S', 'M', 'L'], 'ordered S, M, L whatever the template lists first');
});

// 2026-09-27 optimize-16 widgets: `streaming-snapshot` is hidden from the
// gallery/dock now (merged into `streams`), so this proof uses `streams`
// itself — one of the three templates the gallery still offers.
test('B: the gallery row previews and adds at the picked size; an illegal pick falls back', async () => {
  const { dock } = await loadAll();
  const html = dock.renderDockHTML({ items: [], chrome: 'hairline', traySize: { streams: '1x1' } });
  const row = html.slice(html.indexOf('data-tray-tpl="streams"'));
  const rowEnd = row.indexOf('</li>');
  const r = row.slice(0, rowEnd);
  assert.match(r, /data-tray-size="1x1"/);
  assert.match(r, /class="wcard" data-size="1x1"/, 'the preview is drawn at the picked size');
  assert.match(r, /data-action="add" data-wid="streams" data-size="1x1"/);
  assert.match(r, /data-action="traysize" data-wid="streams" data-size="1x1" aria-pressed="true"/);
  assert.equal(dock.pickedSizeFor('streams', { streams: 'row' }), '2x1',
    'a size the template does not offer is never used');
  assert.match(html, /<div class="tgroups" id="tray">/);
  assert.match(html, /<h3 class="tgh">/);
});

test('B: a placed singleton keeps its gallery row with a disabled, reasoned Add', async () => {
  const { board, dock } = await loadAll();
  // 2026-09-27 optimize-16 widgets-7: `digest` is gallery-hidden now (it is
  // not one of the 7 kinds), so it no longer has a tray row to assert
  // against — use `goal`, a placed, non-multi... goal IS `multi: true`, so
  // pick `release`, one of the 7 kinds that is NOT multi-instance, to prove
  // the "already placed, disabled Add" row.
  const items = [board.makeItem('release', 'row')];
  const html = dock.renderDockHTML({ items, chrome: 'hairline' });
  const r = html.slice(html.indexOf('data-tray-tpl="release"'));
  assert.match(r.slice(0, r.indexOf('</li>')), /disabled aria-disabled="true" title="Already on the board\./);
});

test('B: keyboard reorder — Enter picks up, arrows move, Enter drops; Escape-cancel restores', async () => {
  const board = await import(rendererUrl('screens/today/board.js'));
  const km = await import(rendererUrl('screens/today/keymove.js'));
  km.resetKeyMoveForTest();
  let items = ['a', 'b', 'c'].map((t, i) => ({ iid: t + '#' + (i + 1), tpl: t, size: '2x1', cfg: {} }));
  const said = [];
  let saved = 0;
  const grab = (iid) => ({ dataset: { wid: iid }, closest: () => ({ dataset: { wid: iid } }) });
  let focused = grab('a#1');
  const api = {
    board: () => null,
    getItems: () => items,
    setItems: (next) => { items = next; },
    getPacked: () => null,
    rerenderBoard: () => {},
    save: () => { saved += 1; },
    say: (m) => said.push(m),
    closeCfg: () => {},
    editing: () => true,
    activeElement: () => focused,
  };
  const key = (k) => km.handleBoardKey({ key: k, preventDefault() {} }, api);
  assert.equal(key('Enter'), true);
  assert.equal(km.isCarrying(), true);
  key('ArrowRight');
  key('ArrowRight');
  assert.deepEqual(items.map((i) => i.iid), ['b#2', 'c#3', 'a#1']);
  key('Enter');
  assert.equal(km.isCarrying(), false);
  assert.ok(saved >= 1, 'the drop persists');
  assert.match(said[said.length - 1], /dropped at position 3 of 3/);
  // Cancel restores the order it started from — and persists that.
  focused = grab('c#3');
  key('ArrowLeft');
  assert.deepEqual(items.map((i) => i.iid), ['c#3', 'b#2', 'a#1']);
  km.cancelKeyMove(false, api);
  assert.deepEqual(items.map((i) => i.iid), ['b#2', 'c#3', 'a#1']);
  // A key outside edit mode is not consumed.
  const off = { ...api, editing: () => false };
  assert.equal(km.handleBoardKey({ key: 'ArrowLeft', preventDefault() {} }, off), false);
  assert.ok(board.indexOfIid(items, 'a#1') === 2);
});

// ── D · motion + spark ─────────────────────────────────────────────────────

test('D: only the full render marks cards for entrance', async () => {
  const { board, pack } = await loadAll();
  board.registerWidget('u14-full', { title: 'Full', sizes: ['2x1'], render: () => '<div class="kv">1</div>' });
  const items = [board.makeItem('u14-full', '2x1')];
  const fresh = board.renderBoardHTML(items, pack(items, 4), { cols: 4, enter: true });
  const inplace = board.renderBoardHTML(items, pack(items, 4), { cols: 4 });
  assert.match(fresh, /data-enter/);
  assert.ok(!/data-enter/.test(inplace));
});

test('D: the spark endpoint sits on the last MEASURED point and adds a faint baseline', async () => {
  const { withEndpoint, lastPointOf } = await import(rendererUrl('screens/today/spark-end.js'));
  const { sparkArea } = await import(rendererUrl('components/charts-svg.js'));
  const svg = withEndpoint(sparkArea([10, 20, 30, 40], 100, 30, { pad: 3, color: 'var(--chart-1)' }));
  assert.match(svg, /<line class="wspark-base"/);
  const dot = svg.match(/<circle class="wspark-end" cx="([\d.]+)" cy="([\d.]+)"/);
  assert.ok(dot, 'an endpoint is drawn');
  const line = svg.match(/<path class="sx-line" d="([^"]*)"/)[1];
  const last = lastPointOf(line);
  assert.equal(Number(dot[1]).toFixed(1), last[0].toFixed(1));
  assert.match(svg, /fill="var\(--chart-1\)"/, 'the dot wears the line’s own colour');
  assert.equal(withEndpoint(''), '', 'no series → nothing invented');
  assert.equal(withEndpoint('<p>no svg</p>'), '<p>no svg</p>');
});

// ── both artists' data shapes · streaming-snapshot at every size ───────────

function maxShape() {
  return {
    summary: [
      { label: 'Catalog streams', value: '4,812,330', delta: '+5,567 this week (+0.1%)' },
      { label: 'Releases', value: '38' },
      { label: 'Fastest this week', value: 'Aleph 2 · +1,204', releaseId: 'r1', spark: [100, 140, 190, 260, 330] },
    ],
    sourceMix: [
      { platformKey: 'spotify', name: 'Spotify', total: 4000000 },
      { platformKey: 'apple_music', name: 'Apple Music', total: 600000 },
    ],
    releases: [{ id: 'r1', title: 'Aleph 2' }],
  };
}
function deliaShape() {
  // One capture: no delta to difference, no gainer.
  return {
    summary: [
      { label: 'Catalog streams', value: '212,904', delta: null },
      { label: 'Releases', value: '9' },
    ],
    sourceMix: [{ platformKey: 'spotify', name: 'Spotify', total: 212904 }],
    releases: [],
  };
}

test('both shapes: streaming-snapshot renders one hero figure per size, honest when unmeasured', async () => {
  const { board } = await loadAll();
  const def = board.getWidget('streaming-snapshot');
  for (const size of def.sizes) {
    const item = board.makeItem('streaming-snapshot', size);
    const max = board.renderBody(def, item, { phase: 'ready', value: maxShape() });
    const kit = board.renderBody(def, item, { phase: 'ready', value: deliaShape() });
    assert.equal((max.match(/class="kv"/g) || []).length, 1, `Elias ${size}: exactly one hero figure`);
    assert.equal((kit.match(/class="kv"/g) || []).length, 1, `Delia ${size}: exactly one hero figure`);
    assert.match(kit, /class="kd none"/, `Delia ${size}: no prior capture is not a zero`);
    assert.ok(!/wspark-end/.test(kit), `Delia ${size}: no series, no endpoint`);
    if (size === '2x2') assert.match(max, /wspark-end/, 'Max 2x2: the gainer series ends on a dot');
  }
});

// ── escaping ───────────────────────────────────────────────────────────────

test('escaping: a hostile title and tray name never reach the head or the gallery raw', async () => {
  const { board, dock } = await loadAll();
  const evil = '<img src=x onerror=alert(1)>';
  board.registerWidget('u14-evil', {
    title: evil, tray: evil, note: evil, stampText: evil, desc: evil, cat: 'Actions', sizes: ['2x1', '1x1'],
    render: () => '<p>ok</p>',
  });
  const item = board.makeItem('u14-evil', '2x1');
  const card = board.widgetHTML(item, { c: 0, r: 0, w: 2, h: 1 }, { editing: true });
  assert.ok(!card.includes(evil), 'card escapes title / freshness');
  assert.match(card, /&lt;img src=x onerror=alert\(1\)&gt;/);
  const html = dock.renderDockHTML({ items: [], chrome: 'hairline', trayCat: 'Tasks' });
  assert.ok(!html.includes(evil), 'gallery escapes the tray name');
  const q = board.quietRowHTML([{ item, stmt: 'x' }], 0, 4);
  assert.ok(!q.includes(evil), 'quiet row escapes the title');
  assert.ok(!/\son[a-z]+=/i.test(card.replace(/&lt;[^&]*&gt;/g, '')), 'no inline handlers');
});
