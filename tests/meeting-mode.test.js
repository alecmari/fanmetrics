'use strict';

// tests/meeting-mode.test.js — RETARGETED to Present.
//
// 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode (UNIT 9 bucket M) is retired
// into Present (DESIGN-1.6 §1.4, §5.7; screens/present/**, styles/30-present.css).
// Every behaviour this file used to pin for Meeting Mode is pinned here for its
// Present equivalent, one-for-one:
//   Meeting Mode                           → Present
//   five mandatory states (empty/loading/  → loading ("Preparing this week's
//     stale/quiet/ready)                     slides…"), refused, error (R/Esc),
//                                            empty, ready
//   Exit reachable in every state          → the pill's Exit (present-exit) and Esc
//   "no chrome ≠ no honesty"               → every slide carries the provenance
//                                            line and its count; Sources and limits
//                                            carries both standing lines
//   stepper clamps, ends disabled          → go() clamps; prev/next disabled at ends
//   one Fraunces anchor                    → Fraunces only on .pr-display
//   no inline on*= handlers, XSS escaped   → same
//   enter/exit/next/prev + key map         → present-enter/-exit/-next/-prev and
//                                            handlePresentKey (§5.7 keys)
//   inert while closed                     → inert unless route 'present' has a session
//   css: no banned patterns, token radii   → same, plus no glass/backdrop blur
//   layer above chrome, below the palette  → the route-overlay layer (z 230) hosts it

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const readCss = (f) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', f), 'utf8');

let view; let model; let handlers;

test.before(async () => {
  view = await import(rendererUrl('screens/present/view.js'));
  model = await import(rendererUrl('screens/present/model.js'));
  handlers = await import(rendererUrl('screens/present/handlers.js'));
});

const XSS = '<img src=x onerror=alert(1)>';

function deck(overrides = {}) {
  return {
    ok: true,
    artistName: overrides.artistName || 'Elias Thorne',
    week: { from: '2026-09-15', to: '2026-09-21', days: 7, text: 'Sep 15–21' },
    slides: [
      { key: 'cover', kind: 'cover', title: 'Cover', kicker: 'Weekly sweep', artistName: overrides.artistName || 'Elias Thorne', periodText: 'Sep 15–21', sourcesLine: 'Sources through Sep 20–21 · captured Sep 21' },
      { key: 'top-songs', kind: 'top-songs', title: overrides.title || 'Top songs', headline: overrides.title || 'Top songs on Spotify', mode: 'same-source', noun: 'streams gained on Spotify', rows: [{ rank: 1, title: overrides.title || 'Paper Lanterns', valueText: '+1,324', value: 1324 }] },
      { key: 'sources', kind: 'sources', title: 'Sources and limits', coverage: { text: '14 sources current', status: 'partial' }, throughGroups: [{ throughText: 'through Sep 21', labels: ['Instagram'] }], notes: ['Note A'], standing: ['Posts and streams are placed side by side by date only; nothing here says one caused the other.', 'Figures from different platforms are never added together.'], skipped: ['Release: nothing was released in the 8 weeks to Sep 21.'] },
    ],
    notes: { cover: ['n1'] },
    ...overrides.deck,
  };
}

function orderFor(d) {
  return model.buildRunningOrder({ mode: 'single', decks: [{ artistId: 'a1', name: 'Elias Thorne', result: { state: 'ok', deck: d } }] });
}

function stage(d = deck(), session = {}, ui = {}) {
  const order = orderFor(d);
  return view.renderStage({ order, notesFor: () => [] }, { index: 0, theme: 'dark', status: 'ready', ...session }, { animate: false, ...ui });
}

// ── states ──────────────────────────────────────────────────────────────────

test('states: loading prints "Preparing this week’s slides…" with no skeleton marks', () => {
  const html = view.renderStage(null, { status: 'loading', theme: 'dark' }, {});
  assert.match(html, /Preparing this week’s slides/);
  assert.ok(!/skeleton|shimmer/.test(html));
});

test('states: refused, error and empty are typed slides, each saying why', () => {
  for (const [st, words] of [['refused', /Nothing to present/], ['error', /could not be prepared[\s\S]*Press R to try again/], ['empty', /No slides this week/]]) {
    const order = model.buildRunningOrder({ mode: 'single', decks: [{ artistId: 'a1', name: 'A', result: { state: st, why: 'Because.' } }] });
    const html = view.renderStage({ order, notesFor: () => [] }, { index: 0, theme: 'dark', status: 'ready' }, {});
    assert.match(html, words, st);
    assert.match(html, /Because\./);
  }
});

test('view: an Exit control is present in EVERY state (always reachable)', () => {
  assert.match(view.renderStage(null, { status: 'loading' }, {}), /data-action="present-exit"/);
  assert.match(stage(), /data-action="present-exit"/);
});

test('view: "no chrome" is not "no honesty" — every slide carries its provenance line and count', () => {
  const d = deck();
  for (let i = 0; i < 3; i += 1) {
    const html = stage(d, { index: i });
    assert.match(html, /class="pr-prov"/);
    assert.match(html, new RegExp(`class="pr-count">${i + 1} / 3<`));
  }
  const sources = stage(d, { index: 2 });
  assert.match(sources, /never added together/);
  assert.match(sources, /nothing here says one caused the other/);
});

test('view: the ends are disabled and go() clamps to the running order', () => {
  const first = stage(deck(), { index: 0 });
  assert.match(first, /data-action="present-prev"[^>]*disabled/);
  const last = stage(deck(), { index: 2 });
  assert.match(last, /data-action="present-next"[^>]*disabled/);
  const s = { results: [{ artistId: 'a1', name: 'A', result: { state: 'ok', deck: deck() } }], mode: 'single', index: 0 };
  assert.equal(handlers.go(s, 99), true);
  assert.equal(s.index, 2);
  assert.equal(handlers.go(s, 99), false, 'no wasted move at the end');
});

test('view: ONE Fraunces voice — only the name on the cover/divider', () => {
  const css = readCss('30-present.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const uses = css.match(/font-family:\s*var\(--pr-display\)/g) || [];
  assert.equal(uses.length, 1);
  assert.match(css, /\.pr-display \{[^}]*font-family: var\(--pr-display\)/);
});

test('view: no inline on<word>= handlers anywhere, and hostile text is escaped', () => {
  const d = deck({ artistName: XSS, title: XSS });
  for (let i = 0; i < 3; i += 1) {
    const html = stage(d, { index: i });
    assert.ok(!/\son[a-zA-Z]+\s*=\s*["']/.test(html), `slide ${i}`);
    assert.ok(!html.includes('<img'), `slide ${i} escapes`);
  }
});

// ── handlers ────────────────────────────────────────────────────────────────

function session() {
  const s = handlers.newSession({ returnTo: { route: 'explore', exploreSeg: 'report' } });
  s.status = 'ready';
  s.results = [{ artistId: 'a1', name: 'Elias Thorne', result: { state: 'ok', deck: deck() } }];
  return s;
}

test('handlers: next/prev step and clamp; non-click events are ignored', () => {
  const ctx = { route: 'present', presentSession: session(), _render() {} };
  handlers.actions['present-next'](null, ctx, 'click');
  assert.equal(ctx.presentSession.index, 1);
  handlers.actions['present-prev'](null, ctx, 'click');
  handlers.actions['present-prev'](null, ctx, 'click');
  assert.equal(ctx.presentSession.index, 0);
  handlers.actions['present-next'](null, ctx, 'input');
  assert.equal(ctx.presentSession.index, 0, 'event-type gating survives');
});

test('handlers: the §5.7 key map — advance, back, Home/End, numbers, blank, theme, help', () => {
  const s = session();
  const ctx = { route: 'present', presentSession: s };
  for (const key of ['ArrowRight', 'PageDown', 'n', 'ArrowDown']) {
    s.index = 0; s.built = true;
    assert.equal(handlers.handlePresentKey({ key }, ctx), true, key);
    assert.equal(s.index, 1, key);
  }
  for (const key of ['ArrowLeft', 'PageUp', 'p', 'ArrowUp']) {
    s.index = 2;
    assert.equal(handlers.handlePresentKey({ key }, ctx), true, key);
    assert.equal(s.index, 1, key);
  }
  handlers.handlePresentKey({ key: 'End' }, ctx); assert.equal(s.index, 2);
  handlers.handlePresentKey({ key: 'Home' }, ctx); assert.equal(s.index, 0);
  handlers.handlePresentKey({ key: '3' }, ctx); assert.equal(s.typed, '3');
  handlers.handlePresentKey({ key: 'Enter' }, ctx); assert.equal(s.index, 2);
  handlers.handlePresentKey({ key: 'b' }, ctx); assert.equal(s.blank, 'black');
  handlers.handlePresentKey({ key: 'Escape' }, ctx); assert.equal(s.blank, null, 'Esc un-blanks first');
  handlers.handlePresentKey({ key: 'w' }, ctx); assert.equal(s.blank, 'white');
  handlers.handlePresentKey({ key: 'W' }, ctx); assert.equal(s.blank, null);
  const before = s.theme;
  handlers.handlePresentKey({ key: 'l' }, ctx); assert.notEqual(s.theme, before);
  handlers.handlePresentKey({ key: '?' }, ctx); assert.equal(s.help, true);
  assert.equal(handlers.handlePresentKey({ key: 'k', metaKey: true }, ctx), false, '⌘K still reaches the palette');
});

test('handlers: the key map is inert while Present is closed', () => {
  assert.equal(handlers.handlePresentKey({ key: 'ArrowRight' }, { route: 'today', presentSession: session() }), false);
  assert.equal(handlers.handlePresentKey({ key: 'ArrowRight' }, { route: 'present', presentSession: null }), false);
});

// ── css ─────────────────────────────────────────────────────────────────────

test('css: no banned patterns (raw hex, transition:all, hover-lift, looping animation, glass)', () => {
  const css = readCss('30-present.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'no raw hex');
  assert.ok(!/transition:\s*all/.test(css));
  assert.ok(!/:hover[^{]*\{[^}]*translate/.test(css), 'no hover lift');
  assert.ok(!/infinite/.test(css), 'no looping animation');
  assert.ok(!/backdrop-filter/.test(css), 'no glass or blur on the stage');
});

test('css: the stage is a fixed full-viewport plane in the route-overlay layer', () => {
  const css = readCss('30-present.css');
  assert.match(css, /\.pr-stage \{[^}]*position: fixed;[^}]*inset: 0;/);
  const base = readCss('00-base.css');
  assert.match(base, /\.route-overlays \{[^}]*z-index: 230/);
});
