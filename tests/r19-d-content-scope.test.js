'use strict';

// tests/r19-d-content-scope.test.js — 1.9 Plan D, Content Task 3: Content's
// window follows the app's one scope (ctx.scope, the top bar) by LENGTH and
// stays anchored on the newest capture (decision 3). The Window menu is
// retired; the toolbar says the window in one plain line; at 7 days the dot
// strip says why it is not drawn and offers 28 days (S6).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount } = require('./helpers/kit-dom');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const D = (iso) => Date.parse(`${iso}T00:00:00Z`);

let F; let P; let SS; let A;
test.before(async () => {
  F = await import(url('screens', 'content', 'filters.js'));
  P = await import(url('screens', 'content', 'posts.js'));
  SS = await import(url('core', 'scope-state.js'));
  A = await import(url('adapters', 'content-adapter.js'));
});

const NOW = Date.parse('2026-11-16T15:00:00Z');

function fsFor(scope) {
  return F.syncContentWindow(F.initContentFilters(), scope);
}

test('scope 90d gives the 90-day window and the best order', () => {
  const w = F.contentWindowFor({ preset: '90d', startMs: D('2026-08-18'), endMs: D('2026-11-16') });
  assert.deepEqual(w, { key: '90d', days: 90 });
  assert.equal(F.windowOrder(w), 'best');
});

test('no scope keeps the 28-day default; All is every reading; a custom range keeps its length', () => {
  assert.deepEqual(F.contentWindowFor(null), { key: '28d', days: 28 });
  assert.deepEqual(F.contentWindowFor(SS.scopeFor('all', NOW)), { key: 'life', days: null });
  assert.deepEqual(F.contentWindowFor(SS.setScopeFromBrush('2026-11-01', '2026-11-10')), { key: 'custom', days: 10 });
  assert.deepEqual(F.contentWindowFor(SS.scopeFor('7d', NOW)), { key: '7d', days: 7 });
});

test('the store follows the scope and stays anchored on the newest capture', () => {
  const fs = fsFor(SS.setScopeFromBrush('2026-11-01', '2026-11-10'));
  assert.equal(fs.win, 'custom');
  assert.equal(fs.order, 'newest', 'ten days is a short window');
  const w = F.winDef(fs, { anchor: '2026-11-14', windows: A.contentWindows('2026-11-14') });
  assert.deepEqual([w.from, w.to], ['2026-11-05', '2026-11-14'], 'ten days ending on the newest capture, not the brushed days');
  assert.equal(F.syncContentWindow(fs, SS.setScopeFromBrush('2026-11-01', '2026-11-10')), fs, 'the same scope changes nothing');
  const wide = F.syncContentWindow(fs, SS.scopeFor('90d', NOW));
  assert.equal(wide.win, '90d');
  assert.equal(wide.order, 'best');
});

test('an order the person chose survives a scope change; Clear never moves the window', () => {
  const fs = F.setOrder(fsFor(SS.scopeFor('28d', NOW)), 'attention');
  const next = F.syncContentWindow(fs, SS.scopeFor('90d', NOW));
  assert.equal(next.order, 'attention');
  const cleared = F.resetFilters(next);
  assert.equal(cleared.win, '90d');
  assert.equal(cleared.order, 'best');
  assert.equal(F.filtering(fsFor(SS.scopeFor('7d', NOW))), false, 'the window is not a filter');
});

test('the window line names the days and the anchor, and there is no Window menu', () => {
  const vm = { anchor: '2026-11-14', windows: A.contentWindows('2026-11-14'), posts: [], accounts: [] };
  const html = F.renderContentFilterBar(fsFor({ preset: '7d', startMs: D('2026-11-09'), endMs: D('2026-11-16') }), vm, {});
  assert.match(html, /Last 7 days of readings, ending Nov 14 \(the newest capture\)/);
  assert.doesNotMatch(html, /data-action="cmenu"[^>]*data-menu="win"/);
  assert.doesNotMatch(html, /id="content-winbtn"|id="content-winpop"/);
});

test('all time says "Every reading"', () => {
  assert.match(F.windowLine({ key: 'life' }), /^Every reading/);
  assert.match(F.windowLine({ key: 'life', days: null }, '2026-11-14'), /^Every reading, through Nov 14/);
});

test('at 7 days the strip says why it is not drawn and offers 28 days', async () => {
  const fs = fsFor(SS.scopeFor('7d', NOW));
  const groups = Array.from({ length: 12 }, (_, i) => ({ key: `g${i}` }));
  const doc = new KitDocument();
  await mount(doc, P.renderDotStrip(fs, { accounts: [] }, groups, new Map()));
  const line = doc.querySelector('[data-strip-short]');
  assert.ok(line, 'the short-window line is drawn');
  assert.equal(line.querySelector('p').textContent, 'The strip needs 28 days or more of readings.');
  const b = line.querySelector('button[data-action="scope-set"]');
  assert.equal(b.dataset.preset, '28d');
  assert.equal(b.textContent.trim(), 'Use 28 days');
  assert.equal(doc.querySelectorAll('.ctnt-strip__dot').length, 0);
});

test('the short-window line is not drawn with no posts, nor when the strip draws', () => {
  assert.equal(P.renderDotStrip(fsFor(SS.scopeFor('7d', NOW)), { accounts: [] }, [], new Map()), '');
  assert.doesNotMatch(P.renderDotStrip(fsFor(SS.scopeFor('28d', NOW)), { accounts: [] }, [], new Map()), /data-strip-short/);
});

test('Content has no `win` action and no Window menu code', async () => {
  const fs = require('node:fs');
  const h = fs.readFileSync(path.join(SOCIAL, 'screens', 'content', 'handlers.js'), 'utf8');
  assert.doesNotMatch(h, /^\s{2}win: \(/m);
  const f = fs.readFileSync(path.join(SOCIAL, 'screens', 'content', 'filters.js'), 'utf8');
  assert.doesNotMatch(f, /_winMenu/);
  const p = fs.readFileSync(path.join(SOCIAL, 'screens', 'content', 'posts.js'), 'utf8');
  assert.doesNotMatch(p, /data-action="win"/);
});
