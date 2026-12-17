'use strict';

// 1.9 Plan D, Task 6 (M1, S2): one glass control, one set of choices.
//
// The Customizer's Transparency row and Settings › Appearance › Surfaces draw
// the same three choices, Clear · Tinted · Solid, from one mapping
// (`glassChoiceOf` in components/appearance-panel.js), which reuses the
// material's own threshold (`chromeTintOf`, ≥ .75 is Clear). Clear writes
// 0.85 (what the old "Sidebar & toolbar: Clear" wrote), Tinted 0.70;
// `standard` and `frosted` stay accepted as aliases of Tinted. The "Easier to
// read" preset stores 0.70. No stored value is migrated, clamped or rewritten
// on read: an old stored 0.45 keeps drawing as it does and the control shows
// Tinted for it. The duplicate "Sidebar & toolbar" row is gone. The Advanced
// note says what the top of the slider really does.
//
// The appearance store is cached in its module, so the review-focus-1 test
// (a stored 0.45 read fresh from localStorage) runs FIRST, before anything
// else has loaded or written the store.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const R = (...p) => path.join(ROOT, 'renderer', 'social', ...p);
const url = (...p) => 'file://' + R(...p);
const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

// ── the DOM/localStorage stub of tests/customizer-b4.test.js (installEnv) ──
// plus a log of every write to sa_appearance, so "nothing wrote it" is checked
// directly.
function installEnv() {
  const mem = {};
  const vars = {};
  const writes = [];
  const dataset = { mode: 'light' };
  const root = {
    dataset,
    style: {
      setProperty(k, v) { vars[k] = v; },
      removeProperty(k) { delete vars[k]; },
      getPropertyValue(k) { return vars[k] || ''; },
    },
    getAttribute: () => null,
    setAttribute() {},
    removeAttribute() {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  };
  const prev = {};
  const set = (k, v) => { prev[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  set('localStorage', {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { if (k === 'sa_appearance') writes.push(String(v)); mem[k] = String(v); },
    removeItem: (k) => { delete mem[k]; },
  });
  set('document', {
    documentElement: root, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, body: null, getElementById: () => null,
  });
  set('innerWidth', 1440);
  set('innerHeight', 900);
  const zoomCalls = [];
  set('window', {
    addEventListener() {},
    dispatchEvent() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    api: {
      textSize: {
        get: async () => ({ factor: 1, displayId: '1' }),
        set: async (f) => { zoomCalls.push(f); return { success: true, factor: f }; },
      },
    },
  });
  return {
    mem, vars, dataset, zoomCalls, writes,
    restore() { for (const [k, d] of Object.entries(prev)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } },
  };
}

const env = installEnv();
// An old "Clear" user: the level the old Clear button wrote, set before any
// module has read the store.
const OLD_CLEAR = JSON.stringify({ surfaces: 'glass', glass: 0.45 });
env.mem.sa_appearance = OLD_CLEAR;

let P; let S; let C; let M; let loadProfile;
test.before(async () => {
  P = await import(url('components', 'appearance-panel.js'));
  S = await import(url('screens', 'settings', 'sections', 'appearance.js'));
  C = await import(url('overlays', 'customizer.js'));
  M = await import(url('components', 'appearance-model.js'));
  ({ loadProfile } = await import(url('profile.js')));
});
test.after(() => env.restore());

const checkedGlass = (html) => [...html.matchAll(/aria-checked="true"[^>]*data-key="glass" data-value="([a-z]+)"/g)].map((m) => m[1]);

test('review focus 1: a stored 0.45 shows Tinted and is never rewritten', () => {
  assert.equal(env.mem.sa_appearance, OLD_CLEAR, 'nothing wrote the store while the modules loaded');
  const settings = S.renderAppearanceSection(null, { settingsDisc: { 'ap-more': true } });
  assert.deepEqual(checkedGlass(settings), ['tinted'], 'Settings shows Tinted for 0.45');
  const sheet = C.renderCustomizerSheet({ snap: {}, dirty: false, zoom: 1 });
  assert.deepEqual(checkedGlass(sheet), ['tinted'], 'the Customizer shows Tinted for 0.45');
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'tinted');
  assert.equal(P.getAppearance().glass, 0.45, 'the level in force is still 0.45 (it keeps drawing as it does)');
  assert.equal(JSON.parse(env.mem.sa_appearance).glass, 0.45, 'no migration, no clamp, no write on read');
  assert.equal(env.mem.sa_appearance, OLD_CLEAR, 'the stored string is untouched');
  assert.equal(env.writes.length, 0, 'nothing wrote sa_appearance during the renders and reads');
});

test('M1: one mapping, three choices, Clear is the clearer one', async () => {
  // One threshold: the control and the material (glass.js chromeTintOf, which
  // stamps html[data-chrome-tint]) can never disagree.
  const G = await import(url('components', 'glass.js'));
  for (const g of [0, 0.45, 0.70, 0.74, 0.749, 0.75, 0.85, 0.88, 1]) {
    assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: g }), G.chromeTintOf(g), `one threshold at ${g}`);
  }
  assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: 0.75 }), 'clear');
  assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: 0.749 }), 'tinted');
  assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: 0.70 }), 'tinted');
  assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: 0.45 }), 'tinted');
  assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: 0.85 }), 'clear');
  assert.equal(P.glassChoiceOf({ surfaces: 'glass', glass: 0.88 }), 'clear');
  assert.equal(P.glassChoiceOf({ surfaces: 'solid', glass: 0.85 }), 'solid');
  assert.equal(P.glassChoiceOf(null), 'tinted');
  for (const [v, want] of [['tinted', 0.70], ['clear', 0.85], ['standard', 0.70], ['frosted', 0.70]]) {
    P.applyOption('glass', v);
    assert.equal(JSON.parse(env.mem.sa_appearance).glass, want, v);
    assert.equal(JSON.parse(env.mem.sa_appearance).surfaces, 'glass', v);
  }
  P.applyOption('glass', 'solid');
  assert.equal(JSON.parse(env.mem.sa_appearance).surfaces, 'solid');
  assert.equal(P.applyOption('glass', 'bogus'), null);
  assert.equal(S.TRANSPARENCY_CLEAR, 0.85, 'the Clear tile writes what the old Sidebar & toolbar Clear wrote');
  P.applyOption('glass', 'clear');
  assert.equal(env.dataset.chromeTint, 'clear', 'Clear really is the clearer sidebar');
  P.applyOption('glass', 'tinted');
  assert.equal(env.dataset.chromeTint, 'tinted');
});

test('M1: Settings › Appearance draws Clear, Tinted, Solid in that order and no Sidebar & toolbar row', () => {
  P.applyOption('glass', 'clear');
  const html = S.renderAppearanceSection(null, { settingsDisc: { 'ap-more': true } });
  const tiles = [...html.matchAll(/data-action="cz-set" data-key="glass" data-value="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['clear', 'tinted', 'solid']);
  assert.deepEqual(checkedGlass(html), ['clear']);
  assert.match(html, /aria-checked="true" tabindex="0" data-action="cz-set" data-key="glass" data-value="clear"/, 'the chosen tile holds the tab stop');
  assert.deepEqual([...html.matchAll(/<span>(Tinted|Clear|Solid)<\/span><\/button>/g)].map((m) => m[1]), ['Clear', 'Tinted', 'Solid']);
  assert.doesNotMatch(html, /Sidebar &amp; toolbar|Sidebar & toolbar|data-action="ap-transparency"/);
  assert.doesNotMatch(html, /Frosted/);
  assert.doesNotMatch(html, /data-key="glass" data-value="(standard|frosted)"/);
  assert.match(text(html), /Clear lets more of the colour behind the sidebar and toolbar show through\. Tinted keeps the sidebar and toolbar mostly solid\. Solid turns the glass off in this app\./);
  P.applyOption('glass', 'solid');
  assert.deepEqual(checkedGlass(S.renderAppearanceSection(null, { settingsDisc: {} })), ['solid']);
});

test('M1: the Customizer row keeps its name Transparency and offers Clear, Tinted, Solid (no None)', () => {
  P.applyOption('glass', 'tinted');
  const html = C.renderCustomizerSheet({ snap: {}, dirty: false, zoom: 1 });
  const start = html.indexOf('>Transparency<');
  const end = html.indexOf('>Chart lines<');
  assert.ok(start > 0 && end > start, 'the row is named Transparency and sits above Chart lines');
  const row = html.slice(start, end);
  assert.deepEqual([...row.matchAll(/data-key="glass" data-value="([a-z]+)"/g)].map((m) => m[1]), ['clear', 'tinted', 'solid']);
  assert.deepEqual([...row.matchAll(/class="cz-ol">([^<]+)</g)].map((m) => m[1]), ['Clear', 'Tinted', 'Solid']);
  assert.match(row, /aria-checked="true"[^>]*data-value="tinted"/);
  assert.doesNotMatch(row, />None</);
  assert.match(row, />Solid</);
});

test('review focus 2: "Easier to read" stores Tinted, so turning Contrast back off gives the Tinted sidebar', async () => {
  assert.equal(M.PRESETS.easier.glass, 0.70);
  await P.applyPreset('easier');
  assert.equal(P.getAppearance().glass, 0.70);
  assert.equal(JSON.parse(env.mem.sa_appearance).glass, 0.70);
  assert.equal(M.presetOf(P.getAppearance(), loadProfile()), 'easier');
  P.applyOption('contrast', 'system');
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'tinted');
  assert.equal(env.dataset.chromeTint, 'tinted');
});

test('S2: the Advanced note says what the top of the slider does', () => {
  P.applyOption('glass', 'tinted');
  const html = P.renderAppearancePanel();
  assert.match(text(html), /Past 75% the sidebar and toolbar switch to Clear: more of the colour behind them shows through\. Content cards stay opaque\./);
  assert.doesNotMatch(text(html), /will not change what you see today|scale is reserved/);
  assert.doesNotMatch(html, /<b>reserved<\/b>/);
  assert.match(html, /data-action="ap-glass"/, 'the slider is still there');
  assert.match(text(html), /Matte.*Standard.*Showcase/, 'its labels are unchanged');
  assert.match(html, /data-ap-ctl="glass" min="0" max="100"/, 'its range is unchanged');
  const note = (html.match(/<p class="apnote">Past 75%[\s\S]*?<\/p>/) || [''])[0];
  assert.ok(note, 'the new note is its own paragraph');
  assert.doesNotMatch(note, /—/, 'the new note has no em dash');
});

// ── I2: arrow keys reach every Surfaces choice (screens/settings/handlers.js) ──
// A fake document built from the REAL Settings markup: each radiogroup
// (.sn-themes, .apm-gts) and its role="radio" buttons. `closest` understands
// the selector forms the handler uses (comma lists, ".group [role=radio]",
// ".group"). A click makes the real store write (cz-set → applyOption, or the
// theme tile's ap-theme) and re-renders, replacing every node, so the focus
// check after the re-render is on the NEW node.
function selectorMatches(el, sel) {
  return sel.split(',').map((s) => s.trim()).some((part) => {
    const bits = part.split(/\s+/);
    const one = (node, b) => {
      if (!node) return false;
      if (b.startsWith('.')) return node.classes.includes(b.slice(1));
      if (b === '[role="radio"]') return node.role === 'radio';
      return false;
    };
    if (bits.length === 1) return one(el, bits[0]);
    if (bits.length === 2) {
      if (!one(el, bits[1])) return false;
      for (let p = el.parent; p; p = p.parent) if (one(p, bits[0])) return true;
      return false;
    }
    return false;
  });
}

function settingsDoc(onClick) {
  const doc = { activeElement: null, nodes: [] };
  const paint = () => {
    const html = S.renderAppearanceSection(null, { settingsDisc: {} });
    doc.nodes = [];
    for (const cls of ['sn-themes', 'apm-gts']) {
      const start = html.indexOf(`<div class="${cls}" role="radiogroup"`);
      const end = html.indexOf('</div>', start);
      const group = { classes: [cls], role: 'radiogroup', parent: null, kids: [] };
      group.querySelectorAll = (q) => (q === '[role="radio"]' ? group.kids.slice() : []);
      for (const m of html.slice(start, end).matchAll(/<button class="([^"]*)" type="button" role="radio"\s*aria-checked="(true|false)" tabindex="(-?\d)"\s*data-action="([^"]+)"(?: data-key="[^"]+")? data-value="([^"]+)"/g)) {
        const el = {
          classes: m[1].split(/\s+/), role: 'radio', parent: group, ownerDocument: doc,
          tabIndex: Number(m[3]), dataset: { action: m[4], value: m[5] },
          getAttribute: (a) => (a === 'aria-checked' ? m[2] : null),
          closest: (sel) => { for (let n = el; n; n = n.parent) if (selectorMatches(n, sel)) return n; return null; },
          focus() { doc.activeElement = el; },
          click() { onClick(el); paint(); },
        };
        group.kids.push(el);
        doc.nodes.push(el);
      }
    }
  };
  doc.querySelectorAll = (sel) => doc.nodes.filter((n) => selectorMatches(n, sel));
  doc.tile = (cls, value) => doc.nodes.find((n) => n.parent.classes.includes(cls) && n.dataset.value === value);
  paint();
  return doc;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

test('I2: arrow keys reach every Surfaces tile; the chosen one holds the tab stop and focus after the re-render', async () => {
  const H = await import(url('screens', 'settings', 'handlers.js'));
  P.applyOption('glass', 'tinted');
  const doc = settingsDoc((el) => { if (el.dataset.action === 'cz-set') P.applyOption('glass', el.dataset.value); });
  assert.deepEqual(doc.nodes.filter((n) => n.parent.classes.includes('apm-gts')).map((n) => n.dataset.value), ['clear', 'tinted', 'solid']);

  let prevented = false;
  assert.equal(H.onSettingsKeydown({ key: 'ArrowRight', target: doc.tile('apm-gts', 'tinted'), preventDefault: () => { prevented = true; } }), true);
  assert.equal(prevented, true, 'the page does not scroll');
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'solid', 'ArrowRight from Tinted chooses Solid');
  await tick();
  let solid = doc.tile('apm-gts', 'solid');
  assert.equal(solid.getAttribute('aria-checked'), 'true');
  assert.equal(solid.tabIndex, 0, 'the chosen tile holds the tab stop after the re-render');
  assert.equal(doc.activeElement, solid, 'and focus, on the re-rendered node');

  P.applyOption('glass', 'tinted');
  const doc2 = settingsDoc((el) => { if (el.dataset.action === 'cz-set') P.applyOption('glass', el.dataset.value); });
  assert.equal(H.onSettingsKeydown({ key: 'ArrowLeft', target: doc2.tile('apm-gts', 'tinted'), preventDefault() {} }), true);
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'clear', 'ArrowLeft from Tinted chooses Clear');
  assert.equal(P.getAppearance().glass, 0.85);
  await tick();
  const clear = doc2.tile('apm-gts', 'clear');
  assert.equal(clear.tabIndex, 0);
  assert.equal(doc2.activeElement, clear);
  assert.deepEqual(doc2.nodes.filter((n) => n.parent.classes.includes('apm-gts')).map((n) => n.tabIndex), [0, -1, -1], 'one tab stop');

  // Wraps, and End / Home reach the ends.
  assert.equal(H.onSettingsKeydown({ key: 'ArrowLeft', target: doc2.tile('apm-gts', 'clear'), preventDefault() {} }), true);
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'solid', 'ArrowLeft from Clear wraps to Solid');
  assert.equal(H.onSettingsKeydown({ key: 'Home', target: doc2.tile('apm-gts', 'solid'), preventDefault() {} }), true);
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'clear');
  await tick();
});

test('I2: the theme tiles still move with the arrows as before', async () => {
  const H = await import(url('screens', 'settings', 'handlers.js'));
  const T = await import(url('theme.js'));
  P.applyOption('glass', 'tinted');
  const chosen = [];
  const doc = settingsDoc((el) => { if (el.dataset.action === 'ap-theme') chosen.push(el.dataset.value); });
  const themes = doc.nodes.filter((n) => n.parent.classes.includes('sn-themes'));
  assert.equal(themes.length, T.THEME_CHOICES.length);
  const on = themes.findIndex((n) => n.getAttribute('aria-checked') === 'true');
  assert.ok(on >= 0);
  assert.equal(H.onSettingsKeydown({ key: 'ArrowRight', target: themes[on], preventDefault() {} }), true);
  const want = themes[(on + 1) % themes.length].dataset.value;
  assert.deepEqual(chosen, [want], 'moving chooses the next theme tile, through its own ap-theme click');
  assert.equal(P.glassChoiceOf(P.getAppearance()), 'tinted', 'a theme key press does not touch the glass choice');
  await tick();
});
