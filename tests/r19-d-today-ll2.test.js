'use strict';

// tests/r19-d-today-ll2.test.js — Today live look 2, commit 1: the hero chart
// fits its plane; the capture tile, its count and its doors are one story;
// every door on Today is real; the "+ Goal" sheet is keyboard-safe.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  return {
    hero: await import(url('screens/today/widgets/desk-streams.js')),
    cap: await import(url('screens/today/widgets/desk-capture.js')),
    cov: await import(url('screens/today/widgets/desk-coverage.js')),
    needs: await import(url('screens/today/widgets/desk-needs.js')),
    board: await import(url('screens/today/board.js')),
    pack: await import(url('screens/today/pack.js')),
    handlers: await import(url('screens/today/handlers.js')),
  };
}

// ── the hero chart fits its plane ────────────────────────────────────────────

const SUNDAYS = ['2026-08-23', '2026-08-30', '2026-09-06', '2026-09-13', '2026-09-20', '2026-09-27',
  '2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15'];
const CARD = {
  key: 'catalog', value: 1204331, delta: 18240,
  combinedGain: {
    gain: 18240, everySpanIsWindow: true,
    includedPlatforms: ['spotify', 'applemusic'],
    excludedPlatforms: [{ platform: 'tidal', label: 'TIDAL', reason: 'not-read-recently' }],
    fromDate: '2026-11-08', toDate: '2026-11-15',
  },
  spark: SUNDAYS.map((_, i) => 1000000 + i * 15000 + (i * i * 37)),
  sparkDates: SUNDAYS.slice(),
  sparkBasis: 'measured-gain',
};

function viewBox(html) {
  const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(html);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

test('the bars are drawn at the plane’s own size: zero line, bar feet and labels inside', async () => {
  const { hero } = await mods();
  const m = hero.heroModel(CARD, { weeks: 12 });
  assert.ok(m.weekly && m.weekly.bars.length > 2);
  for (const [w, h] of [[640, 160], [420, 96], [560, 120], [700, 72]]) {
    const g = hero.heroBarsGeometry(m.weekly, [], { width: w, height: h });
    assert.ok(g && g.html, `drawn at ${w}x${h}`);
    const vb = viewBox(g.html);
    assert.deepEqual(vb, { w, h }, `the svg is the plane: ${w}x${h}`);
    // Every text and line sits inside the plane's height.
    for (const y of [...g.html.matchAll(/<text[^>]* y="([\d.-]+)"/g)].map((x) => Number(x[1]))) assert.ok(y <= h, `text at y ${y} inside ${h}`);
    for (const y of [...g.html.matchAll(/<line[^>]* y2="([\d.-]+)"/g)].map((x) => Number(x[1]))) assert.ok(y <= h, `line at y ${y} inside ${h}`);
    assert.match(g.html, />0<\/text>/, 'the zero label is drawn');
  }
});

test('a plane too short for a readable plot draws no bars, never cut ones', async () => {
  const { hero } = await mods();
  const m = hero.heroModel(CARD, { weeks: 12 });
  const g = hero.heroBarsGeometry(m.weekly, [], { width: 600, height: 40 });
  assert.equal(g.html, '');
  assert.ok(g.plotH < hero.HERO_MIN_PLOT);
});

test('after a paint the hero draws its bars again at the plane’s measured size', async () => {
  const { hero } = await mods();
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    hero.resetHeroPaintForTest();
    await mount(doc, hero.deskStreamsRender(CARD, { artistId: 'a', artistName: 'Juniper Vale' }));
    const card = doc.querySelector('section.wcard');
    const plane = card.querySelector('.dk-hero__bars');
    assert.equal(viewBox(plane.querySelector('svg').getAttribute('viewBox') ? 'viewBox="' + plane.querySelector('svg').getAttribute('viewBox') + '"' : '').w, 420);
    plane.clientWidth = 610; plane.clientHeight = 150;
    const r = hero.heroAfterPaint(card, { patched: false });
    assert.equal(r.fitted, true);
    assert.equal(plane.querySelector('svg').getAttribute('viewBox'), '0 0 610 150');
    assert.equal(plane.getAttribute('data-fit'), '610x150');
    // The same size again draws nothing new.
    assert.equal(hero.heroAfterPaint(card, { patched: false }).fitted, false);
  } finally { restore(); }
});

test('the hero plane’s height never comes from the chart (css)', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles', '22-today-desk.css'), 'utf8');
  assert.match(css, /\.dk-hero__bars \{[^}]*overflow: hidden/);
  assert.match(css, /\.dk-hero__bars \.ck-svg \{ width: 100%; height: auto; \}/);
});

// ── one count, always ────────────────────────────────────────────────────────

const chip = (platform, grade) => ({ platform, name: platform, grade, lane: 'auto', accounts: 1 });
const COVERAGE = [{ artistId: 'a', artistName: 'Elias Thorne III',
  chips: [chip('instagram', 'current'), chip('tiktok', 'missing'), chip('youtube', 'missing'), chip('spotify', 'stale')] }];
const QUEUE1 = { items: [{ key: 'dp', tier: 'overdue', label: 'Daily Playlists', artists: [{ accountId: 'a', name: 'Elias Thorne III' }],
  action: { route: 'connections', params: { capture: { platform: 'dailyplaylists' } } } }] };
const EMPTY = { items: [], upToDate: { line: 'Every source is up to date.' } };

const numValue = (html) => { const m = /data-num-value="([^"]*)"/.exec(html); return m ? m[1] : null; };

test('the capture tile’s headline is Coverage’s count, queue present or empty', async () => {
  const { cap, cov } = await mods();
  const coverage = cov.deskCoverageBody(cov.coverageGrid({ coverageByArtist: COVERAGE, missing: [] }, { artistId: 'a' }), { size: '2x1' });
  assert.match(coverage, /3 need a capture/);
  for (const queue of [QUEUE1, EMPTY]) {
    const html = cap.deskCaptureBody(queue, { artistId: 'a', role: 'writer', artistName: 'Elias Thorne III', coverage: COVERAGE });
    assert.equal(numValue(html), '3', 'the headline is the shared count');
    const visible = html.replace(/<[^>]*>/g, ' ');
    assert.match(html, /kit-stat__label">Need a capture</);
    assert.doesNotMatch(html, /kit-stat__label">Captures to do</, 'the queue number is never the headline');
    assert.doesNotMatch(html, /Coverage map/, 'Coverage owns the map door');
    assert.doesNotMatch(html, /up to date/);
    assert.equal((visible.match(/need a capture/gi) || []).length, 1, 'said once, as the headline');
  }
  const withQueue = cap.deskCaptureBody(QUEUE1, { artistId: 'a', role: 'writer', artistName: 'Elias Thorne III', coverage: COVERAGE });
  assert.match(withQueue, /1 capture to do, 1 urgent\./, 'the queue count is labelled for what it is');
  assert.match(withQueue, /Next: Daily Playlists/);
  assert.match(/data-num-label="([^"]*)"/.exec(withQueue)[1], /Elias Thorne III.*latest brief/);
});

test('the capture tile has one door of its own, Continue capture', async () => {
  const { cap } = await mods();
  for (const queue of [QUEUE1, EMPTY]) {
    const html = cap.deskCaptureBody(queue, { artistId: 'a', role: 'writer', coverage: COVERAGE });
    const doors = [...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(doors, ['route']);
    assert.match(html, /data-route="connections"[^>]*>(?:<span[^>]*>)?Continue capture</);
  }
});

test('a reader is told where captures are made in every branch where something is owed', async () => {
  const { cap } = await mods();
  for (const queue of [QUEUE1, EMPTY]) {
    const html = cap.deskCaptureBody(queue, { artistId: 'a', role: 'reader', coverage: COVERAGE });
    assert.match(html, /Captures are made on the writer’s Mac\./);
    assert.doesNotMatch(html, /data-action=/);
  }
  const done = cap.deskCaptureBody(EMPTY, { artistId: 'a', role: 'reader', coverage: [{ artistId: 'a', chips: [chip('instagram', 'current')] }] });
  assert.match(done, /Every source is up to date\./);
});

test('unread coverage is a gap, never 0', async () => {
  const { cap } = await mods();
  const html = cap.deskCaptureBody(QUEUE1, { artistId: 'a', role: 'writer', coverage: undefined });
  assert.match(html, /kit-gap/);
  assert.match(html, /Sources that need a capture could not be read\./);
  assert.doesNotMatch(html, /kit-stat__value">0</);
});

test('a fresh board is 1x1 for the capture tile and stays whole', async () => {
  const { board, pack } = await mods();
  const d = board.defaultBoard();
  assert.equal(d.find((i) => i.tpl === 'desk-capture').size, '1x1');
  assert.equal(board.getWidget('desk-capture').defaultSize, '1x1');
  for (const cols of [1, 2, 4]) assert.deepEqual(pack.pack(d, cols).holes, [], `whole at ${cols} columns`);
  const six = pack.pack(d, 6);
  assert.ok(six.holes.every((h) => h.r === six.rows - 1), 'at 6 columns only the last row is open');
});

test('a stored board is not touched: layout v6 still inserts the desk as it shipped', async () => {
  const M = await import(url('screens/today/migration.js'));
  const out = M.insertDeskTiles([], { seq: 0 });
  assert.equal(out.items.find((i) => i.tpl === 'desk-capture').size, '1x2');
  assert.equal(out.items.find((i) => i.tpl === 'desk-unusual').size, '1x1');
});

// ── every door on Today is real ──────────────────────────────────────────────

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

function registeredRoutes() {
  const out = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) {
        for (const m of stripComments(fs.readFileSync(p, 'utf8')).matchAll(/registerScreen\(\s*'([a-z-]+)'/g)) out.add(m[1]);
      }
    }
  };
  walk(path.join(ROOT, 'screens'));
  return out;
}

test('the route registry is read from code, not comments (journal is a shell zone)', () => {
  const routes = registeredRoutes();
  assert.ok(routes.has('today') && routes.has('music') && routes.has('connections'));
  assert.ok(!routes.has('journal'), 'the Journal is not a route');
});

test('every route-like attribute Today draws names a registered route', async () => {
  const routes = registeredRoutes();
  const router = await import(url('router/index.js')).catch(() => null);
  const rehomed = router && router.REHOMED_ROUTES ? Object.keys(router.REHOMED_ROUTES) : [];
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) files.push(p);
    }
  };
  walk(path.join(ROOT, 'screens', 'today'));
  const found = [];
  const pats = [/\broute: '([a-z-]+)'/g, /data-route="([a-z-]+)"/g, /'data-route', '([a-z-]+)'/g, /\broute: "([a-z-]+)"/g];
  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'));
    for (const re of pats) for (const m of src.matchAll(re)) found.push([path.basename(f), m[1]]);
  }
  assert.ok(found.length >= 8, 'routes found: ' + found.length);
  for (const [f, r] of found) {
    assert.ok(routes.has(r), f + ': ' + r + ' is a registered route');
    assert.ok(!rehomed.includes(r), f + ': ' + r + ' is not a rehomed alias');
  }
});

test('every card door (data-src) is a registered route or the Journal zone, which opens the dock', async () => {
  const { board, handlers } = await mods();
  const routes = registeredRoutes();
  for (const tpl of Object.keys(board.allWidgets())) {
    const src = board.sourceOf(tpl, board.defaultCfg ? board.defaultCfg(tpl) : {});
    if (!src) continue;
    if (src.zone) { assert.equal(src.zone, 'journal', tpl); continue; }
    assert.ok(routes.has(src.route), tpl + ': ' + src.route + ' is a registered route');
  }
  assert.equal(board.sourceOf('tasks', {}).zone, 'journal');
  let renders = 0;
  const ctx = { journalOpen: false, _render() { renders += 1; } };
  await handlers.boardActions['board-src']({ dataset: { src: 'journal', tpl: 'tasks' }, closest: () => null }, ctx, 'click', null, null);
  assert.equal(ctx.journalOpen, true);
  assert.equal(ctx.journalFilterKind, 'task');
});

test('Needs you “Open” on open tasks opens the Journal, filtered to tasks', async () => {
  const { needs, handlers } = await mods();
  const rows = needs.needsRowsModel({ openTasks: [{ artistId: 'a', id: 't1' }] }, { artistId: 'a' });
  const row = rows.find((r) => r.key === 'tasks');
  assert.equal(row.button.action, 'today-journal-tasks');
  assert.equal(row.button.dataAttrs, undefined);
  let renders = 0;
  const ctx = { route: 'today', journalOpen: false, journalFilterKind: 'all', _render() { renders += 1; } };
  handlers.actions['today-journal-tasks']({}, ctx, 'click');
  assert.equal(ctx.journalOpen, true);
  assert.equal(ctx.journalFilterKind, 'task');
  assert.equal(ctx.route, 'today', 'the page stays');
  assert.equal(renders, 1);
});

// ── the "+ Goal" sheet is keyboard-safe ──────────────────────────────────────

test('+ Goal: focus moves in, Escape closes from the field and the button, Cancel gives focus back', async () => {
  const { handlers } = await mods();
  const { goalSheetHTML } = await import(url('screens/today/goal-form.js'));
  const { nodesFromMarkup } = await import(url('core/markup-nodes.js'));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    const ctx = { goalFormOpen: false };
    // The app's render is synchronous; so is this one.
    ctx._render = () => {
      for (const n of [...doc.body.childNodes]) doc.body.removeChild(n);
      const html = '<section class="wcard" data-wid="desk-needs#1"><button type="button" data-action="goal-create-open">+ Goal</button></section>'
        + goalSheetHTML(ctx);
      for (const n of nodesFromMarkup(html, doc)) doc.body.appendChild(n);
    };
    ctx._render();
    handlers.wireGoalSheetKeys();
    const plus = () => doc.querySelector('[data-action="goal-create-open"]');
    const open = () => { const b = plus(); b.focus(); handlers.actions['goal-create-open'](b, ctx); };
    const inSheet = () => !!(doc.activeElement && doc.activeElement.closest && doc.activeElement.closest('.goal-sheet'));

    open();
    assert.equal(ctx.goalFormOpen, true);
    assert.ok(inSheet(), 'focus moves into the sheet on open');
    doc.key('Escape');
    assert.equal(ctx.goalFormOpen, false, 'Escape from its field closes it');
    assert.equal(doc.activeElement, plus(), 'focus is back on + Goal');

    open();
    plus().focus(); // focus still on the button
    doc.key('Escape');
    assert.equal(ctx.goalFormOpen, false, 'Escape from the button closes it');

    open();
    handlers.actions['goal-create-cancel'](doc.querySelector('.goal-sheet [data-action="goal-create-cancel"]'), ctx);
    assert.equal(ctx.goalFormOpen, false);
    assert.equal(doc.activeElement, plus(), 'Cancel gives focus back to + Goal');

    // Escape anywhere else, with the sheet closed, is not the sheet's.
    const ev = doc.key('Escape');
    assert.equal(ev.defaultPrevented, false);
  } finally { restore(); }
});

test('+ Goal: focus still moves in when the render lands after the handler returns (measured live)', async () => {
  const { handlers } = await mods();
  const { goalSheetHTML } = await import(url('screens/today/goal-form.js'));
  const { nodesFromMarkup } = await import(url('core/markup-nodes.js'));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    const ctx = { goalFormOpen: false };
    const paint = () => {
      for (const n of [...doc.body.childNodes]) doc.body.removeChild(n);
      const html = '<section class="wcard" data-wid="desk-needs#1"><button type="button" data-action="goal-create-open">+ Goal</button></section>'
        + goalSheetHTML(ctx);
      for (const n of nodesFromMarkup(html, doc)) doc.body.appendChild(n);
    };
    paint();
    ctx._render = () => { setTimeout(paint, 10); };
    const b = doc.querySelector('[data-action="goal-create-open"]');
    b.focus();
    handlers.actions['goal-create-open'](b, ctx);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(doc.querySelector('.goal-sheet'), 'the sheet is drawn');
    assert.ok(doc.activeElement && doc.activeElement.closest && doc.activeElement.closest('.goal-sheet'), 'focus is in the sheet');
  } finally { restore(); }
});

test('+ Goal: leaving Today closes the sheet (Today’s load finds it off the page)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'screens', 'today', 'index.js'), 'utf8');
  assert.match(src, /state\.goalFormOpen === true && typeof document !== 'undefined' && !document\.querySelector\('\.goal-sheet'\)/);
  assert.match(src, /closeGoalSheet\(state, \{ refocus: false, render: false \}\)/);
});

test('closeGoalSheet without a render clears the sheet’s state', async () => {
  const { handlers } = await mods();
  const ctx = { goalFormOpen: true, goalFormDraft: { a: 1 }, goalFormError: 'x', goalFormBusy: true, _render() { throw new Error('no render during load'); } };
  handlers.closeGoalSheet(ctx, { refocus: false, render: false });
  assert.deepEqual([ctx.goalFormOpen, ctx.goalFormDraft, ctx.goalFormError, ctx.goalFormBusy], [false, {}, '', false]);
});

test('the bars are fitted in edit mode too: afterLayout runs on every paint, before the edit-mode return', async () => {
  const { board, hero } = await mods();
  assert.equal(board.getWidget('desk-streams').afterLayout, hero.heroAfterLayout);
  const src = fs.readFileSync(path.join(ROOT, 'screens', 'today', 'handlers.js'), 'utf8');
  const body = /function afterBoardPaint\(\) \{([\s\S]*?)\n\}/.exec(src)[1];
  assert.ok(body.indexOf('afterCardLayout') >= 0 && body.indexOf('afterCardLayout') < body.indexOf('if (BOARD.editing) return;'));
  assert.match(src, /afterCardLayout\(cardNode\(iid\), item\);\n  if \(!BOARD\.editing\) afterCardPaint/);
});
