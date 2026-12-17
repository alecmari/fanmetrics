// tests/opt-w1ai-b-pane-split.test.js — optimize-16 wave 1a integrator B
// (2026-09-25), the verifier issues on unit 1.3 (components/pane-split.js):
//   · opts.text is escaped (was a reproducible XSS);
//   · ⌥⌘S never fires while focus is in a text field;
//   · the orchestrator ruling on double-click is §5.4 (hide/show; ⌥ resets);
//   · the hide/show tweens a NON-inheriting track, measured cheap;
//   · one-edge panes (the Journal dock): trailing drag/keys, never collapse.
// Real-Chrome behaviour (XSS, ⌥⌘S in a field, timing) was probed in
// SP/builds/w1ai-b/motion-probe.cjs and psplit-perf.cjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizeSplitOptions,
  paneSplitToggleHtml,
  paneEdgeParts,
  isTextEntryTarget,
  isToggleShortcut,
  widthFromDrag,
  nextStateForKey,
  dblClickAction,
  leadBounds,
  listenPaneSplits,
  _resetPaneSplitMemory,
} from '../renderer/social/components/pane-split.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'renderer/social/components/pane-split.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/08-workbench.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('the toggle label is escaped like every other interpolation', () => {
  _resetPaneSplitMemory();
  const html = paneSplitToggleHtml({ storageKey: 'music', label: 'release list', text: '<img src=x onerror="window.__xss=1">', env: { localStorage: memStorage() } });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=&quot;window\.__xss=1&quot;&gt;<\/button>$/);
});

test('⌥⌘S: a text field keeps the keystroke', () => {
  const el = (tagName, attrs = {}, extra = {}) => ({ tagName, getAttribute: (k) => (k in attrs ? attrs[k] : null), ...extra });
  assert.equal(isTextEntryTarget(el('INPUT', { type: 'text' })), true);
  assert.equal(isTextEntryTarget(el('INPUT', {})), true, 'a bare input is text');
  assert.equal(isTextEntryTarget(el('INPUT', { type: 'search' })), true);
  assert.equal(isTextEntryTarget(el('TEXTAREA')), true);
  assert.equal(isTextEntryTarget(el('SELECT')), true);
  assert.equal(isTextEntryTarget(el('DIV', {}, { isContentEditable: true })), true);
  assert.equal(isTextEntryTarget(el('DIV', { contenteditable: 'true' })), true);
  assert.equal(isTextEntryTarget(el('INPUT', { type: 'checkbox' })), false);
  assert.equal(isTextEntryTarget(el('BUTTON')), false);
  assert.equal(isTextEntryTarget(null), false);
  // The shortcut handler bails on the target and on the focused element.
  const on = SRC.slice(SRC.indexOf('function _onKeyDown'), SRC.indexOf('function _onClick'));
  assert.match(on, /if \(isToggleShortcut\(e\)\) \{[\s\S]{0,200}if \(isTextEntryTarget\(e\.target\) \|\| isTextEntryTarget\(active\)\) return;/);
  assert.equal(isToggleShortcut({ altKey: true, metaKey: true, code: 'KeyS', key: 'ß' }), true);
});

test('double-click: the orchestrator ruling (§5.4) is documented and is the default', () => {
  assert.match(SRC, /ORCHESTRATOR RULING \(2026-09-25, w1ai-b\): DESIGN-1\.6 §5\.4 is the/);
  const o = normalizeSplitOptions({ storageKey: 'music' });
  assert.equal(o.doubleClick, 'collapse');
  assert.equal(dblClickAction({ altKey: false }, o), 'toggle', 'plain double-click hides or shows the list');
  assert.equal(dblClickAction({ altKey: true }, o), 'reset', '⌥-double-click resets the width');
});

test('the hide/show tweens a non-inheriting track (measured cheap), not the inherited token', () => {
  assert.match(CSS, /@property --psplit-track \{\s*syntax: '<length-percentage>';\s*inherits: false;/);
  assert.match(CSS, /\.psplit \{[^}]*--psplit-track: var\(--wb-lead-w\);/);
  assert.match(CSS, /\.psplit\[data-animating="1"\] \{\s*transition: --psplit-track var\(--dur\) var\(--ease-standard\)/);
  assert.doesNotMatch(CSS, /transition: --wb-lead-w/);
  assert.match(SRC, /2\.6 ms layout \+ ≈0\.4 ms style per frame/, 'the measurement is recorded where the contract lives');
});

test('one-edge pane: a trailing pane widens as its edge moves left and never collapses', () => {
  const o = normalizeSplitOptions({ storageKey: 'journal', min: { lead: 320, detail: 480 }, max: 520, leadDefault: 380,
    side: 'trailing', collapsible: false, edge: true, widthVar: '--jr-w', paneId: 'jr-panel' });
  assert.equal(o.side, 'trailing');
  assert.equal(o.collapsible, false);
  assert.equal(o.widthVar, '--jr-w');
  const b = { min: 320, max: 520 };
  assert.deepEqual(widthFromDrag(380, -60, b, o), { collapsed: false, width: 440 }, 'drag left = wider');
  assert.deepEqual(widthFromDrag(380, 40, b, o), { collapsed: false, width: 340 });
  assert.deepEqual(widthFromDrag(380, 300, b, o), { collapsed: false, width: 320 }, 'held at the minimum, never hidden');
  assert.deepEqual(widthFromDrag(380, -400, b, o), { collapsed: false, width: 520 });
  assert.deepEqual(nextStateForKey({ key: 'ArrowLeft' }, { w: 380, collapsed: false }, b, o), { collapsed: false, w: 396 }, '← widens');
  assert.deepEqual(nextStateForKey({ key: 'ArrowRight', shiftKey: true }, { w: 380, collapsed: false }, b, o), { collapsed: false, w: 320 });
  assert.equal(nextStateForKey({ key: 'Enter' }, { w: 380, collapsed: false }, b, o), null, 'Enter never hides it');
  assert.equal(dblClickAction({ altKey: false }, o), 'reset');
  // Bounds against the row: the rest keeps 480.
  assert.deepEqual(leadBounds(1344, o), { min: 320, max: 520 });
  assert.deepEqual(leadBounds(900, o), { min: 320, max: 419 });
  // A leading two-pane split is unchanged.
  const m = normalizeSplitOptions({ storageKey: 'music' });
  assert.deepEqual(widthFromDrag(296, 40, { min: 248, max: 420 }, m), { collapsed: false, width: 336 });
  assert.deepEqual(widthFromDrag(296, -120, { min: 248, max: 420 }, m), { collapsed: true, width: 0 });
});

test('paneEdgeParts: the stored width paints first; the divider is a bounded separator', () => {
  _resetPaneSplitMemory();
  const ls = memStorage();
  ls.setItem('sa_pane_split', JSON.stringify({ journal: { w: 470, collapsed: true } }));
  const p = paneEdgeParts({ storageKey: 'journal', label: 'Journal', min: { lead: 320, detail: 480 }, max: 520,
    leadDefault: 380, side: 'trailing', widthVar: '--jr-w', paneId: 'jr-panel', env: { localStorage: ls } });
  assert.equal(p.width, 470);
  assert.match(p.attrs, /data-pane-split="journal"/);
  assert.match(p.attrs, /data-collapsed="0"/, 'a stored collapsed flag never hides a one-edge pane');
  assert.match(p.attrs, /style="--jr-w:470px"/);
  assert.match(p.divider, /class="psplit__divider psplit__divider--edge" role="separator" tabindex="0"/);
  assert.match(p.divider, /aria-controls="jr-panel"/);
  assert.match(p.divider, /aria-valuemin="320" aria-valuemax="520" aria-valuenow="470"/);
  assert.match(p.divider, /aria-valuetext="Journal 470 points wide"/);
  // A width outside the range is clamped, never trusted raw.
  ls.setItem('sa_pane_split', JSON.stringify({ journal: { w: 9000 } }));
  _resetPaneSplitMemory();
  assert.equal(paneEdgeParts({ storageKey: 'journal', min: { lead: 320, detail: 480 }, max: 520, leadDefault: 380, env: { localStorage: ls } }).width, 520);
});

test('listenPaneSplits: installs the delegated listeners once, and they stay', () => {
  const added = [];
  const doc = { addEventListener: (t) => added.push(t), removeEventListener() {} };
  assert.equal(listenPaneSplits(doc), true);
  assert.equal(listenPaneSplits(doc), true);
  assert.deepEqual(added.sort(), ['click', 'dblclick', 'keydown', 'pointercancel', 'pointerdown', 'pointermove', 'pointerup']);
  assert.equal(listenPaneSplits({}), false);
  assert.match(SRC, /if \(_mounted\.size === 0 && !_pinned\) _unlisten\(\);/);
});
