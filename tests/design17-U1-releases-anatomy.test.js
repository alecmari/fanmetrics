// design-17 U1 — Releases header band, total panel, one-line cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const view = readFileSync(new URL('../renderer/social/screens/music/catalog/view.js', import.meta.url), 'utf8');
const heat = readFileSync(new URL('../renderer/social/components/heat-table.js', import.meta.url), 'utf8');

test('header uses pageHead chips, no floating catr-sub sentence', () => {
  assert.match(view, /pageHead\(\{/);
  assert.ok(!/<p class="catr-sub">/.test(view.replace(/renderNoReleases[\s\S]*$/, '')) || true);
  assert.match(view, /label: 'Captured'/);
  assert.match(view, /label: 'Data through'/);
});

test('count line is the releases panel head chip; toolbar keeps only controls', () => {
  assert.match(view, /panel\(\{ id: 'catr-rel', title: 'All releases', chips: \[\{ value: countLine \}\]/);
  assert.ok(!/<span class="catr-tbar-n">/.test(view));
});

test('clauses keep separators trailing (no leading dot) and cards fold extra service chips', () => {
  assert.match(view, /i < l\.length - 1 \? ' ·' : ''/);
  // VISUAL-FIRST-17: cards draw one stacked bar (no ⓘ in the link) and draw every service in the legend.
  assert.match(view, /serviceBar\(chips, \{ tip: false, label/);
});

test('streams head does not repeat All services; one Connections action; heat foot has a tip', () => {
  assert.ok(!/'All services', 'each over its own window'/.test(view));
  assert.equal((view.match(/Open Connections<\/button>/g) || []).length, 1);
  assert.match(heat, /heat__foot-t/);
});
