// U15 — Settings / Help / palette / capture panel anatomy (1.7 owner ruling).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const R = path.resolve('renderer/social');
const url = (p) => pathToFileURL(path.join(R, p)).href;

test('panel head is one line: title, ⓘ for the question, scope as a single chip', async () => {
  const { panel, head } = await import(url('screens/settings/row.js'));
  const h = head({ title: 'General', sub: 'How?', scope: 'Saved on this Mac only' });
  const html = panel({ id: 'x', title: 'Appearance', sub: 'How should it look?', scope: 'Saved on this Mac only. Your team sees their own choice.', body: '<div>b</div>' });
  assert.doesNotMatch(html, /sn-psub|class="sn-scope/);
  // The Mac-only scope is the Settings default: stated once at page level, not per panel.
  assert.doesNotMatch(html, /sn-pscope/);
  const team = panel({ id: 't', title: 'Invite', scope: 'Shared with your team', body: '<div>b</div>' });
  assert.match(team, /<span class="sn-pscope">Shared with your team<\/span>/);
  assert.match(html, /Your team sees their own choice/);
  assert.match(html, /fk-tip/);
  assert.doesNotMatch(h, /sn-sub|sn-scope/);
  assert.match(h, /fk-tip/);
  assert.match(h, /<span class="sn-pscope">Saved on this Mac only<\/span>/);
});

test('panel foot sits inside the plate; long notes go behind the info tip', async () => {
  const { panel } = await import(url('screens/settings/row.js'));
  const html = panel({ id: 'f', title: 'T', body: '<div>b</div>', foot: 'Short note', more: 'Long explanation.' });
  assert.match(html, /<div class="sn-plate"><div>b<\/div><div class="sn-fnote">Short note<\/div><\/div><\/section>/);
  assert.match(html, /Long explanation/);
});

test('data census pluralises one file', async () => {
  const src = fs.readFileSync(path.join(R, 'screens/settings/sections/data.js'), 'utf8');
  assert.match(src, /'file' : 'files'/);
});

test('palette browse row carries its shortcut as keys, not a sublabel', async () => {
  const src = fs.readFileSync(path.join(R, 'components/command-palette.js'), 'utf8');
  assert.match(src, /label: 'Browse all questions ›', keys: '⇧⌘K'/);
});

test('help cards omit the repeated group subtitle on the index', async () => {
  const { renderHelpSheet } = await import(url('overlays/help.js'));
  const html = renderHelpSheet({ query: '', sectionId: null, articleId: null, saving: false });
  assert.doesNotMatch(html, /hlp-card-m/);
  assert.match(html, /hlp-panel/);
});
