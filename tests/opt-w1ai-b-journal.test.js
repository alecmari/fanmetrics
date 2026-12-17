// tests/opt-w1ai-b-journal.test.js — optimize-16 wave 1a integrator B
// (2026-09-25), the renderer half of the unit 1.4 verifier issues (DESIGN-1.6
// §5.11):
//   · the dock is 380px, resizable 320–520 through components/pane-split.js;
//   · the always-zero unread badge and its stale TODO are gone (app/shell);
//   · note markers keep their `initial` (letter plus first line);
//   · the marker feed reads its own query ({ feed: 'markers' }) and reports
//     `truncated`, never the panel list's 500-row cap.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = path.join(ROOT, 'renderer', 'social');
const read = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');

{
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

const view = await import('../renderer/social/screens/journal/view.js');
const A = await import('../renderer/social/screens/journal/adapter.js');
const S = await import('../renderer/social/components/chart-marker-sources.js');

test('the dock carries its leading-edge divider: 380 default, 320–520, trailing, never hidden by it', () => {
  assert.deepEqual({ ...view.JOURNAL_DOCK_SPLIT, min: { ...view.JOURNAL_DOCK_SPLIT.min } }, {
    storageKey: 'journal', label: 'Journal', min: { lead: 320, detail: 480 }, max: 520, leadDefault: 380,
    side: 'trailing', widthVar: '--jr-w', paneId: 'jr-panel',
  });
  globalThis.localStorage.removeItem('sa_pane_split');
  const html = view.renderJournalPanel({ state: 'ready', notes: [], provenance: 'db' }, { covering: false });
  assert.match(html, /<aside class="jr-panel" role="complementary" aria-label="Journal" data-state="[^"]*" id="jr-panel" data-pane-split="journal"/);
  assert.match(html, /style="--jr-w:380px"/);
  assert.match(html, /<div class="psplit__divider psplit__divider--edge" role="separator"[^>]*aria-controls="jr-panel"[^>]*aria-valuemin="320" aria-valuemax="520" aria-valuenow="380"/);
  globalThis.localStorage.setItem('sa_pane_split', JSON.stringify({ journal: { w: 480, collapsed: false } }));
  assert.match(view.renderJournalPanel({ state: 'ready', notes: [] }, { covering: false }), /style="--jr-w:480px"/, 'the chosen width paints first');
});

test('the dock CSS: the divider is the hit area over the dock\'s own hairline; hidden on the sheet', () => {
  const css = read('styles/30-journal.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.jr-panel \{[^}]*--jr-w: 380px;[^}]*width: var\(--jr-w\);[^}]*position: relative;/);
  assert.match(css, /\.jr-panel > \.psplit__divider--edge \{[^}]*position: absolute;[^}]*left: 0;[^}]*background: transparent;/);
  assert.match(css, /\.jr-panel > \.psplit__divider--edge::before \{ inset: 0 -8px 0 0; \}/, '9px, inside the clipped dock');
  assert.match(css, /@media \(max-width: 900px\) \{[^@]*\.jr-panel > \.psplit__divider--edge \{ display: none; \}/);
  assert.match(read('screens/journal/index.js'), /if \(typeof document !== 'undefined'\) listenPaneSplits\(document\);/);
});

test('no unread badge, no stale TODO (app.js, shell.js)', () => {
  assert.doesNotMatch(read('app.js'), /journalUnread|journalVm\.unread/);
  const shell = read('layout/shell.js');
  assert.doesNotMatch(shell, /journalUnread|journalBadgeHtml|tb-journal-badge/);
  assert.doesNotMatch(shell, /no Journal read model exists yet/);
});

test('markers keep the note\'s initial (one letter or digit, never invented)', () => {
  assert.deepEqual(S.notesToMarkers([{ date: '2026-09-16', label: 'facebook reaction went up', initial: 'F' }]),
    [{ date: '2026-09-16', kind: 'note', label: 'facebook reaction went up', initial: 'F' }]);
  const bad = S.notesToMarkers([{ date: '2026-09-16', label: 'x', initial: 'FB' }, { date: '2026-09-17', label: 'y', initial: '<' }, { date: '2026-09-18', label: 'z' }]);
  assert.ok(bad.every((m) => !('initial' in m)), 'no monogram unless the feed supplied a real one');
  const { markers } = S.markersFor({ accountId: 'a' }, { notes: [{ date: '2026-09-16', label: 'É first line', initial: 'É' }] }, {});
  assert.equal(markers.find((m) => m.kind === 'note').initial, 'É');
  assert.match(read('screens/journal/index.js'), /\(\{ date: m\.date, label: m\.label, initial: m\.initial \}\)/);
});

test('the marker feed reads its own query and reports a cut', async () => {
  assert.deepEqual(A.markerFeedQuery({}), { feed: 'markers' });
  assert.deepEqual(A.markerFeedQuery({ from: '2026-09-01', to: '2026-09-30', scope: { type: 'release', ref: 'r1' } }),
    { feed: 'markers', from: '2026-09-01', to: '2026-09-30', scopeType: 'release', scopeRef: 'r1' });
  assert.deepEqual(A.markerFeedQuery({ from: '2026-09-30', to: '2026-09-01' }), { feed: 'markers' }, 'a backwards range is not sent');
  const calls = [];
  const res = await A.loadJournalMarkerFeed('acct-1', { scope: { type: 'post', ref: '1650' } }, {
    list: async (id, q) => { calls.push(q); return { generatedAt: 'x', truncated: true, notes: [] }; },
  });
  assert.deepEqual(calls, [{ feed: 'markers', scopeType: 'post', scopeRef: '1650' }]);
  assert.equal(res.truncated, true);
});
