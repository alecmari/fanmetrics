'use strict';

// tests/controls-segmented-icon.test.js — S5-FIX-1 (live-qa #1) regression.
//
// Bug: Music catalog's view-mode toggle (screens/music/view.js's
// _catalogViewToggle) built each segmented() option's `label` by concatenating
// a pre-rendered icon() SVG string ahead of the text, e.g.
// `${icon('grid', {size:13})} Cards`. segmented() correctly escapeHtml's every
// label (XSS boundary — labels can originate from user/external data
// elsewhere), so the caller's raw <svg>...</svg> markup came back as literal
// "&lt;svg..." text on screen instead of rendering as an icon.
//
// Fix: segmented() options may carry an `icon` field — an ICON NAME (string)
// looked up through the house icon() helper and rendered by the COMPONENT
// itself, never by trusting caller-supplied markup. `label` keeps going
// through escapeHtml unconditionally, icon or no icon, so a hostile label
// string still can't inject anything.
//
// These tests pin: (1) an icon-bearing option renders a real <svg> and never
// literal escaped-SVG text; (2) a hostile label with an icon still escapes;
// (3) a plain option (no icon) is unaffected — zero regression for every
// other segmented() call site in the app.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadControls() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'controls.js')
  );
}

test('segmented(): an option with {icon} renders a real <svg>, never literal escaped markup', async () => {
  const { segmented } = await loadControls();
  const html = segmented('catalog-view-mode-set', [
    { value: 'cards', label: 'Cards', icon: 'grid' },
    { value: 'compact', label: 'Compact', icon: 'list' },
  ], 'cards');

  assert.match(html, /<svg[^>]*>.*<\/svg>/s, 'an actual <svg> element is rendered');
  assert.ok(!html.includes('&lt;svg'), 'the icon markup must never appear as literal escaped text');
  assert.ok(!html.includes('&lt;/svg&gt;'), 'no escaped closing svg tag either');
  // 1.9 Task 8a: the kit control wraps the label in its own span.
  assert.match(html, /<span class="kit-seg-label">Cards<\/span><\/button>/, 'the label text still renders');
});

test('segmented(): label text still escapes even when an icon is present (XSS boundary holds)', async () => {
  const { segmented } = await loadControls();
  const hostile = '<script>alert(1)</script>';
  // 1.9 Task 8a: the kit control takes two to five options, so a second one.
  const html = segmented('catalog-view-mode-set', [
    { value: 'cards', label: hostile, icon: 'grid' },
    { value: 'compact', label: 'Compact' },
  ], 'cards');

  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw hostile label must not appear unescaped');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'hostile label is escaped');
});

test('segmented(): an option with an UNKNOWN icon name degrades to no icon, label still renders', async () => {
  const { segmented } = await loadControls();
  const html = segmented('catalog-view-mode-set', [
    { value: 'cards', label: 'Cards', icon: 'not-a-real-icon-name' },
    { value: 'compact', label: 'Compact' },
  ], 'cards');

  assert.ok(!html.includes('<svg'), 'unknown icon name renders no svg (icon() returns empty string)');
  assert.ok(!html.includes('kit-seg-icon'), 'and no empty icon slot');
  assert.match(html, /Cards/, 'label still renders');
});

test('segmented(): options without an icon field are unaffected (no regression for existing callers)', async () => {
  const { segmented } = await loadControls();
  const html = segmented('export-set-window', [
    { label: '7d', value: 7 },
    { label: 'All', value: 0 },
  ], 7);

  assert.ok(!html.includes('<svg'), 'no icon requested, no svg emitted');
  // 1.9 Task 8a: the selected option is a tab with aria-selected="true"
  // (was `class="seg active"`); the other is aria-selected="false" (was `class="seg"`).
  assert.match(html, /<button type="button" class="kit-seg-tab" role="tab" aria-selected="true"[^>]*><span class="kit-seg-label">7d<\/span><\/button>/);
  assert.match(html, /<button type="button" class="kit-seg-tab" role="tab" aria-selected="false"[^>]*><span class="kit-seg-label">All<\/span><\/button>/);
});

test('segmented(): icon sits ahead of the label text in DOM order', async () => {
  const { segmented } = await loadControls();
  const html = segmented('catalog-view-mode-set', [
    { value: 'cards', label: 'Cards', icon: 'grid' },
    { value: 'compact', label: 'Compact' },
  ], 'cards');
  const svgIdx = html.indexOf('<svg');
  const labelIdx = html.indexOf('Cards');
  assert.ok(svgIdx > -1 && labelIdx > -1 && svgIdx < labelIdx, 'icon renders before the label text');
});
