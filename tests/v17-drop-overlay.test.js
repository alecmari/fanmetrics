'use strict';

// 1.7 U9 · drop overlay + sheet rendering and wiring (.sa-work/UI-17-BUILD-PLAN.md §2 U9).
// Pins: every file name / sender / reason is escaped; the header figure and the
// Add button show the same number; D12 document-level preventDefault on
// dragover AND drop; delegated data-action only; the barrel registers the
// actions; CSS stays at 12 px or larger with tokens.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');
const EVIL = '<img src=x onerror=alert(1)>';

const g = (acct) => ({ type: { value: 'cover', source: 'drop' }, account: { value: acct, source: 'drop' }, release: { value: null }, event: { value: null }, confidence: 0.9 });
const st = (id, acct = 'a1', name = `${EVIL}${id}.png`) => ({ ok: true, queueId: id, path: `/x/${name}`, sniff: { kind: 'png', mime: 'image/png' }, guess: g(acct), existing: [], facts: {} });

async function sheetHtml(rows, extra = {}) {
  const { renderSheet } = await import(url('overlays/drop/sheet.js'));
  return renderSheet({ phase: 'ready', rows, filter: '', ...extra }, { artists: [{ id: 'a1', name: `Elias ${EVIL}` }], orgName: 'Org', releases: {}, events: {}, byArtist: {} });
}

test('multi sheet: escaped, header figure == button count, no-artist unticked', async () => {
  const { buildRows } = await import(url('adapters/drop-adapter.js'));
  const rows = buildRows({
    staged: { staged: [st('q1'), st('q2'), st('q3', null)], refused: [{ path: `/x/${EVIL}.zip`, code: 'archive', reason: EVIL }] },
    spreadsheets: ['/x/h.csv'], canImport: true,
  });
  const html = await sheetHtml(rows);
  assert.ok(!html.includes(EVIL), 'nothing unescaped');
  assert.match(html, /<b>2<\/b><span>to add<\/span>/);
  assert.match(html, />Add 2</);
  assert.match(html, /then 1 import to check/);
  assert.match(html, /aria-checked="false"[^>]*data-action="drop-tick" data-row="q3"/);
  assert.match(html, /5 files dropped/);
  assert.ok(!/\son[a-z]+=/i.test(html.replace(/&lt;[^&]*&gt;/g, '')), 'no inline handlers');
});

test('single sheet: "Looks like" with the guess, one Add', async () => {
  const { buildRows } = await import(url('adapters/drop-adapter.js'));
  const rows = buildRows({ staged: { staged: [st('q1')], refused: [] } });
  const html = await sheetHtml(rows, { targetLabel: 'Blue Skies' });
  assert.match(html, /Looks like:<\/span> Cover for Elias/);
  assert.match(html, /Dropped on Blue Skies/);
  assert.match(html, />Add</);
});

test('filter: Not added shows refused rows only, with Show all', async () => {
  const { buildRows } = await import(url('adapters/drop-adapter.js'));
  const rows = buildRows({ staged: { staged: [st('q1')], refused: [{ path: '/x/k.pdf', code: 'contract-suspected' }] } });
  const html = await sheetHtml(rows, { filter: 'no' });
  assert.match(html, /Show all/);
  assert.match(html, /data-action="drop-add-anyway"/);
  assert.ok(!html.includes('data-row="q1"'));
});

test('overlay: escaped, pointer-transparent, target label', async () => {
  const { renderDragOverlay } = await import(url('overlays/drop/overlay.js'));
  const { dragVM } = await import(url('adapters/drop-adapter.js'));
  const t = renderDragOverlay(dragVM(['image/png'], { targetLabel: EVIL }), { hot: { left: 1, top: 2, width: 3, height: 4 } });
  assert.ok(!t.includes(EVIL));
  assert.match(t, /dp-hot/);
  const o = renderDragOverlay(dragVM(['image/png', 'application/zip']), { pane: { left: 10, top: 10, right: 10, bottom: 10 } });
  assert.match(o, /Drop to add to Fanmetrics/);
  assert.match(o, /An archive won’t be added/);
  const css = read('styles/23-drop.css');
  assert.match(css, /\.dp-over \{[^}]*pointer-events: none/);
});

test('D12: document-level preventDefault on dragover and drop; actions registered in the barrel', () => {
  const src = read('overlays/drop/index.js');
  assert.match(src, /addEventListener\('dragover', _onDragOver\)/);
  assert.match(src, /addEventListener\('drop', _onDrop\)/);
  const over = src.slice(src.indexOf('function _onDragOver'), src.indexOf('function _onDrop'));
  const drop = src.slice(src.indexOf('function _onDrop'), src.indexOf('function _onKey'));
  assert.match(over, /e\.preventDefault\(\)/);
  assert.match(drop, /e\.preventDefault\(\)/);
  const barrel = read('overlays/index.js');
  assert.match(barrel, /from '\.\/drop\/index\.js'/);
  assert.match(barrel, /registerActions\(dropActions\)/);
});

test('handlers: every rendered data-action has a handler', async () => {
  const { actions } = await import(url('overlays/drop/handlers.js'));
  const files = ['overlays/drop/sheet.js', 'overlays/drop/rows.js', 'adapters/drop-adapter.js'].map(read).join('\n');
  const used = new Set([...files.matchAll(/(?:data-action="|action: '|selectWidget\(')(drop-[a-z-]+)/g)].map((m) => m[1]));
  for (const a of used) assert.equal(typeof actions[a], 'function', a);
});

test('CSS: tokens only, nothing under 12 px', () => {
  const css = read('styles/23-drop.css');
  for (const m of css.matchAll(/font(?:-size)?:[^;]*?(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12, m[0]);
  const hex = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/#[0-9a-f]{3,6}\b/gi) || [];
  assert.deepEqual(hex.filter((h) => h.toLowerCase() !== '#fff'), [], 'only the paper white is literal');
});
