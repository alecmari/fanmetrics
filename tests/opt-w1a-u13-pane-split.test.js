// tests/opt-w1a-u13-pane-split.test.js — unit 1.3, the resizable pane splitter
// (2026-09-25 optimize-16 w1a). DESIGN-1.6 §1.5 "Resizable panes", §3.2
// "Splitter", §5.4 "Shared split", §7 hit areas.
//
// Invariants, not pins: the measures come from PANE_SPLIT_DEFAULTS (the spec's
// numbers live in one place), the stylesheet is read for the contract the
// component relies on (a 9px hit area, motion only while a hide/show runs,
// Reduce Motion snaps, hover never tints). Pointer 1:1 tracking, the spring
// hide/show and persistence across reload were verified headlessly in real
// Chrome against the clone DB (scratchpad builds/u13-pane-split/harness.cjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PANE_SPLIT_DEFAULTS as D,
  PANE_SPLIT_STORAGE_KEY,
  normalizeSplitOptions,
  leadBounds,
  defaultLeadWidth,
  dblClickAction,
  clampLead,
  widthFromDrag,
  nextStateForKey,
  isToggleShortcut,
  readPaneSplitPref,
  readPaneSplitPrefs,
  writePaneSplitPref,
  paneSplitHtml,
  paneSplitToggleHtml,
  mountPaneSplit,
  _resetPaneSplitMemory,
} from '../renderer/social/components/pane-split.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/08-workbench.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function memStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _m: m,
  };
}
const envWith = (storage) => ({ localStorage: storage });
const O = normalizeSplitOptions({ storageKey: 'music', label: 'release list' });

// ── Spec measures ───────────────────────────────────────────────────────────

test('defaults are the §5.4 measures', () => {
  assert.deepEqual(
    { ...D },
    { leadMin: 248, leadMax: 420, leadDefault: 296, leadDefaultWide: 340, wideAt: 2200,
      detailMin: 640, collapseBelow: 200, step: 16, stepLarge: 64 },
  );
  assert.equal(PANE_SPLIT_STORAGE_KEY, 'sa_pane_split');
});

test('options: min accepts a number, [lead, detail] and {lead, detail}; a bad key throws', () => {
  assert.equal(normalizeSplitOptions({ storageKey: 'a', min: 300 }).leadMin, 300);
  const arr = normalizeSplitOptions({ storageKey: 'a', min: [340, 500] });
  assert.equal(arr.leadMin, 340); assert.equal(arr.detailMin, 500);
  const obj = normalizeSplitOptions({ storageKey: 'a', min: { lead: 320, detail: 700 } });
  assert.equal(obj.leadMin, 320); assert.equal(obj.detailMin, 700);
  // the default and the maximum are pulled up to a larger minimum, never below it
  const big = normalizeSplitOptions({ storageKey: 'a', min: 500 });
  assert.ok(big.leadMax >= big.leadMin && big.leadDefault >= big.leadMin);
  assert.ok(big.collapseBelow <= big.leadMin);
  assert.throws(() => normalizeSplitOptions({}), TypeError);
  assert.throws(() => normalizeSplitOptions({ storageKey: 'x"><img>' }), TypeError);
});

test('bounds: the detail pane keeps its minimum; the lead never goes below its own', () => {
  assert.deepEqual(leadBounds(1728, O), { min: D.leadMin, max: D.leadMax });
  const tight = leadBounds(1000, O);
  assert.equal(tight.max, 1000 - D.detailMin - 1, 'max leaves detailMin + the 1px hairline');
  const tooNarrow = leadBounds(700, O);
  assert.equal(tooNarrow.max, D.leadMin, 'too narrow for both: the lead holds its minimum');
});

// 2026-09-25 optimize-16 w1a fix round: §5.4 reads "340 at ≥2200 DETAIL
// width". The first build compared the whole split width; a verifier showed a
// 2560 window with the 256px sidebar (split 2304) got 340 and a 1963 detail.
test('default width: 296, and 340 only when the resulting detail is at least 2200 wide', () => {
  const wideSplit = D.wideAt + D.leadDefaultWide + 1; // detail exactly 2200
  assert.equal(defaultLeadWidth(1472, O), D.leadDefault);
  assert.equal(defaultLeadWidth(wideSplit - 1, O), D.leadDefault, 'detail 2199: 296');
  assert.equal(defaultLeadWidth(wideSplit, O), D.leadDefaultWide, 'detail 2200: 340');
  assert.equal(defaultLeadWidth(D.wideAt, O), D.leadDefault, 'a 2200 split leaves a 1859 detail: 296');
  // the app-like case the verifier reproduced: 2560 window − 256 sidebar
  assert.equal(defaultLeadWidth(2560 - 256, O), D.leadDefault, '2304 split → 296');
  assert.equal(defaultLeadWidth(2560, O), D.leadDefaultWide, 'full 2560 split → detail 2219 → 340');
  assert.equal(defaultLeadWidth(NaN, O), D.leadDefault);
});

test('double-click: §5.4 hide/show by default, ⌥ resets; a mount option swaps them', () => {
  assert.equal(O.doubleClick, 'collapse');
  assert.equal(dblClickAction({ altKey: false }, O), 'toggle');
  assert.equal(dblClickAction({ altKey: true }, O), 'reset');
  const R = normalizeSplitOptions({ storageKey: 'music', doubleClick: 'reset' });
  assert.equal(dblClickAction({ altKey: false }, R), 'reset');
  assert.equal(dblClickAction({ altKey: true }, R), 'toggle');
  assert.equal(normalizeSplitOptions({ storageKey: 'm', doubleClick: 'bogus' }).doubleClick, 'collapse');
});

// ── Pointer ─────────────────────────────────────────────────────────────────

test('drag is 1:1, stops at the minimum (soft edge), snaps closed below the threshold', () => {
  const b = leadBounds(1728, O);
  assert.deepEqual(widthFromDrag(296, 37, b, O), { collapsed: false, width: 333 }, 'follows the pointer exactly');
  assert.deepEqual(widthFromDrag(296, -60, b, O), { collapsed: false, width: D.leadMin }, 'between threshold and min: holds min');
  assert.deepEqual(widthFromDrag(296, -(296 - D.collapseBelow), b, O), { collapsed: false, width: D.leadMin }, 'at the threshold: still open');
  assert.deepEqual(widthFromDrag(296, -(296 - D.collapseBelow) - 1, b, O), { collapsed: true, width: 0 }, 'below it: closed');
  assert.deepEqual(widthFromDrag(296, 900, b, O), { collapsed: false, width: D.leadMax });
  // from a collapsed split the drag starts at 0 and must pass the threshold to reopen
  assert.equal(widthFromDrag(0, 150, b, O).collapsed, true);
  assert.deepEqual(widthFromDrag(0, 230, b, O), { collapsed: false, width: D.leadMin });
});

// ── Keyboard ────────────────────────────────────────────────────────────────

test('keys: ←/→ 16, ⇧ 64, Home/End, Enter hides and shows', () => {
  const b = leadBounds(1728, O);
  const open = { collapsed: false, w: 296 };
  assert.deepEqual(nextStateForKey({ key: 'ArrowRight' }, open, b, O), { collapsed: false, w: 296 + D.step });
  assert.deepEqual(nextStateForKey({ key: 'ArrowLeft' }, open, b, O), { collapsed: false, w: 296 - D.step });
  assert.deepEqual(nextStateForKey({ key: 'ArrowRight', shiftKey: true }, open, b, O), { collapsed: false, w: 296 + D.stepLarge });
  assert.deepEqual(nextStateForKey({ key: 'ArrowLeft', shiftKey: true }, open, b, O), { collapsed: false, w: D.leadMin }, 'clamped at min, never collapsed by stepping');
  assert.deepEqual(nextStateForKey({ key: 'Home' }, open, b, O), { collapsed: false, w: b.min });
  assert.deepEqual(nextStateForKey({ key: 'End' }, open, b, O), { collapsed: false, w: b.max });
  assert.deepEqual(nextStateForKey({ key: 'Enter' }, open, b, O), { collapsed: true, w: 296 });
  const closed = { collapsed: true, w: 330 };
  assert.deepEqual(nextStateForKey({ key: 'Enter' }, closed, b, O), { collapsed: false, w: 330 }, 'Enter restores the remembered width');
  assert.deepEqual(nextStateForKey({ key: 'ArrowRight' }, closed, b, O), { collapsed: false, w: 330 });
  assert.deepEqual(nextStateForKey({ key: 'ArrowLeft' }, closed, b, O), { collapsed: true, w: 330 });
  assert.equal(nextStateForKey({ key: 'a' }, open, b, O), null);
});

test('⌥⌘S is the toggle; ⌃⌘S (the app sidebar) and ⇧⌥⌘S are not', () => {
  assert.equal(isToggleShortcut({ altKey: true, metaKey: true, code: 'KeyS', key: 'ß' }), true);
  assert.equal(isToggleShortcut({ ctrlKey: true, metaKey: true, code: 'KeyS', key: 's' }), false);
  assert.equal(isToggleShortcut({ altKey: true, metaKey: true, shiftKey: true, code: 'KeyS' }), false);
  assert.equal(isToggleShortcut({ metaKey: true, code: 'KeyS' }), false);
});

// ── Persistence ─────────────────────────────────────────────────────────────

test('persistence: per key, round-trips, merges, and clamps what it reads', () => {
  _resetPaneSplitMemory();
  const s = memStorage();
  const env = envWith(s);
  assert.deepEqual(readPaneSplitPref(O, env), { w: D.leadDefault, collapsed: false, chosen: false });
  writePaneSplitPref(O, { w: 333, collapsed: true }, env);
  const content = normalizeSplitOptions({ storageKey: 'content', min: 340 });
  writePaneSplitPref(content, { w: 500, collapsed: false }, env);
  assert.deepEqual(JSON.parse(s.getItem(PANE_SPLIT_STORAGE_KEY)), {
    music: { w: 333, collapsed: true }, content: { w: 420, collapsed: false },
  }, 'one entry per screen family; widths clamped to that family\'s range');
  assert.deepEqual(readPaneSplitPref(O, env), { w: 333, collapsed: true, chosen: true });
  s.setItem(PANE_SPLIT_STORAGE_KEY, JSON.stringify({ music: { w: 9000, collapsed: 'yes' } }));
  assert.deepEqual(readPaneSplitPref(O, env), { w: D.leadMax, collapsed: false, chosen: true }, 'never trusts a raw stored value');
  s.setItem(PANE_SPLIT_STORAGE_KEY, '{not json');
  assert.deepEqual(readPaneSplitPrefs(env), {});
  assert.deepEqual(readPaneSplitPref(O, env), { w: 333, collapsed: true, chosen: true }, 'unreadable storage falls back to the session mirror');
});

test('persistence: a throwing storage never throws out of the component', () => {
  _resetPaneSplitMemory();
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); } };
  const env = envWith(bad);
  assert.doesNotThrow(() => writePaneSplitPref(O, { w: 310, collapsed: false }, env));
  assert.deepEqual(readPaneSplitPref(O, env), { w: 310, collapsed: false, chosen: true });
  _resetPaneSplitMemory();
});

// ── HTML ────────────────────────────────────────────────────────────────────

test('HTML: a focusable separator with value attributes; the stored state paints first', () => {
  _resetPaneSplitMemory();
  const s = memStorage({ [PANE_SPLIT_STORAGE_KEY]: JSON.stringify({ music: { w: 360, collapsed: false } }) });
  const html = paneSplitHtml({ storageKey: 'music', label: 'release list', lead: '<ul></ul>', detail: '<article></article>', env: envWith(s) });
  const div = html.match(/<div class="psplit__divider"[^>]*>/)[0];
  for (const attr of ['role="separator"', 'tabindex="0"', 'aria-orientation="vertical"', 'aria-valuenow="360"',
    'aria-valuemin="0"', `aria-valuemax="${D.leadMax}"`, 'aria-label="Resize release list"', 'aria-controls="psplit-lead-music"']) {
    assert.ok(div.includes(attr), `divider carries ${attr}`);
  }
  assert.ok(!/\stitle=/.test(div), 'hover shows the cursor only: no tooltip on the divider');
  assert.match(html, /style="--wb-lead-w:360px;/);
  assert.match(html, /data-collapsed="0"/);
  assert.ok(!/\son[a-z]+=/i.test(html), 'no inline handlers');
  // order: lead, divider, detail
  const iLead = html.indexOf('psplit__lead'); const iDiv = html.indexOf('psplit__divider'); const iDet = html.indexOf('psplit__detail');
  assert.ok(iLead < iDiv && iDiv < iDet);
});

test('HTML: a hidden list is inert and zero wide; labels are escaped', () => {
  _resetPaneSplitMemory();
  const s = memStorage({ [PANE_SPLIT_STORAGE_KEY]: JSON.stringify({ music: { w: 300, collapsed: true } }) });
  const html = paneSplitHtml({ storageKey: 'music', label: '<b>"x"</b>', lead: '', detail: '', env: envWith(s) });
  assert.match(html, /--wb-lead-w:0px/);
  assert.match(html, /data-lead-w="300"/, 'the remembered width survives the hide');
  assert.match(html, /<section class="psplit__pane psplit__lead"[^>]* inert aria-hidden="true"/);
  assert.ok(!html.includes('<b>'), 'label is escaped');
  assert.ok(html.includes('&lt;b&gt;&quot;x&quot;&lt;/b&gt;'));
  const toggle = paneSplitToggleHtml({ storageKey: 'music', label: 'release list', env: envWith(s) });
  assert.match(toggle, /aria-expanded="false"/);
  assert.match(toggle, /aria-label="Show release list"/);
  assert.match(toggle, /data-pane-split-toggle="music"/);
  assert.match(toggle, /aria-keyshortcuts="Alt\+Meta\+S"/);
  _resetPaneSplitMemory();
});

test('mount refuses a container without two panes', () => {
  assert.throws(() => mountPaneSplit(null, { storageKey: 'music' }), TypeError);
});

// ── Stylesheet contract (08-workbench.css) ──────────────────────────────────

function rule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = CSS.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : null;
}

test('CSS: --wb-lead-w is registered so the hide/show can interpolate it', () => {
  assert.match(CSS, /@property\s+--wb-lead-w\s*\{[^}]*syntax:\s*'<length-percentage>'[^}]*inherits:\s*true/);
  assert.match(CSS, /:root\s*\{[^}]*--wb-lead-w:\s*296px/);
});

test('CSS: a 1px hairline with a 9px hit area; hover changes nothing but the cursor', () => {
  const d = rule('.psplit__divider');
  assert.match(d, /width:\s*1px/);
  assert.match(d, /background:\s*var\(--rule-faint\)/);
  assert.match(d, /cursor:\s*col-resize/);
  const hit = rule('.psplit__divider::before');
  const inset = hit.match(/inset:\s*0\s+-(\d+)px/);
  assert.ok(inset, 'hit area extends either side of the line');
  assert.equal(1 + 2 * Number(inset[1]), 9, 'hit area is 9px (§7)');
  assert.ok(!/\.psplit__divider[^{]*:hover/.test(CSS), 'no hover rule: no tint, no grip');
  assert.match(rule('.psplit__divider:focus-visible::before'), /var\(--accent-ring\)/, 'keyboard focus shows the accent ring');
  // the grid clamps the displayed width so the detail keeps its minimum
  // 2026-09-25 optimize-16 w1ai-b: the track reads the non-inheriting
  // --psplit-track (computed from --wb-lead-w), which is what animates.
  assert.match(rule('.psplit'), /--psplit-track:\s*var\(--wb-lead-w\)/);
  assert.match(rule('.psplit'), /grid-template-columns:\s*min\(var\(--psplit-track\),\s*max\(var\(--psplit-lead-min\),\s*100%\s*-\s*var\(--psplit-detail-min\)\s*-\s*1px\)\)\s*1px\s*minmax\(0,\s*1fr\)/);
});

test('CSS: motion only while a hide/show runs, on the smooth spring; Reduce Motion and Instant snap', () => {
  // The only transitions in the splitter block are the data-animating ones.
  const splitterCss = CSS.slice(CSS.indexOf('@property --wb-lead-w'));
  const transitions = [...splitterCss.matchAll(/([^{}]+)\{[^}]*\btransition:\s*([^;]+);/g)]
    .map((m) => ({ sel: m[1].trim(), val: m[2].trim() }))
    .filter((t) => t.val !== 'none');
  assert.ok(transitions.length >= 1);
  for (const t of transitions) {
    assert.match(t.sel, /\[data-animating="1"\]/, `${t.sel}: transition only while animating (drag stays 1:1)`);
    // 1.9 Plan B Task 5 (R25): one of the five speeds on --ease-standard, no spring.
    assert.match(t.val, /var\(--dur\) var\(--ease-standard\)/, `${t.sel}: --dur on --ease-standard (no raw fallback, r19-b-raw-values)`);
  }
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.psplit\[data-animating="1"\][^{]*\{\s*transition:\s*none/);
  assert.match(CSS, /html\[data-motion="instant"\] \.psplit\[data-animating="1"\][^{]*\{\s*transition:\s*none/);
  assert.match(CSS, /@media \(prefers-contrast: more\)\s*\{\s*\.psplit__divider\s*\{\s*background:\s*var\(--rule-strong\)/);
});
