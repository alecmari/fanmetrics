'use strict';

// tests/wave5-exit-gate.test.js
//
// WAVE 5 EXIT-GATE SEND-BACK — the seven live-diagnosed defects, pinned so
// that each one fails HERE rather than in another live session.
//
//   B-1  the Activity panel rendered off-screen: `.activity-panel`'s
//        `position: fixed` (00-base.css) and `.lg`'s `position: relative`
//        (96-glass.css) are both (0,1,0) and 96- sorts last, so `relative`
//        won, the panel fell into flow at the bottom of the shell and its own
//        scrim covered it. The app dead-ended until Escape.
//   B-2  applyGlass() had ZERO callers outside glass.js, so the resolved
//        glass tokens froze at boot: an in-session colourway switch kept a
//        chromatic rim over a neutral substrate, and a mode flip kept the
//        other theme's opacity floor.
//   B-3  every bordered child of the transient family overhung the 6px plate
//   B-4  ...by exactly 6px on both sides, and the sheet's last row clipped.
//   B-5  the `?` sheet set no durable initial focus: entry fired once at
//        travel start and the double-rAF `applyRestore` replay took it back.
//   B-6  --g-spec-x/y were UNREGISTERED inherited custom properties on
//        <html>, so each write invalidated the whole inherited subtree.
//   B-7  palette hover and keyboard-active resolved the same background
//        token, so two rows read as selected at once.
//
// IDIOM. Three kinds of gate are used, and each is used where it is the
// honest one:
//   · a real cascade resolution over the BUILT bundle, for B-1 — the defect
//     was a cascade outcome, so nothing less than resolving the cascade can
//     witness it (a grep for `position: fixed` passed all along);
//   · a live resolver pass over the hand-rolled DOM shim this repo already
//     uses for glass.js (tests/u51-substrate-edge-colour.test.js), for B-2;
//   · source assertions for the rest, per tests/palette-app-wiring.test.js —
//     app.js is a DOM-dependent monolith with no exported render internals.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (...p) => path.join(ROOT, ...p);
const read = (...p) => fs.readFileSync(R(...p), 'utf8');

const BUNDLE = read('renderer', 'social', 'styles.css');
const BASE_CSS = read('renderer', 'social', 'styles', '00-base.css');
const PROPS_CSS = read('renderer', 'social', 'styles', '01-properties.css');
const GLASS_CSS = read('renderer', 'social', 'styles', '96-glass.css');
const PALETTE_CSS = read('renderer', 'social', 'styles', '10-command-palette.css');
const GLASS_JS = read('renderer', 'social', 'components', 'glass.js');
const BACKDROP_JS = read('renderer', 'social', 'components', 'backdrop.js');
const THEME_JS = read('renderer', 'social', 'theme.js');
const APP_JS = read('renderer', 'social', 'app.js');

// Source assertions are about CODE. Every file here documents at length what
// it must NOT do, so a raw-text scan would match the rationale.
const cssCode = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const jsCode = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/* ═══════════════════════════════════════════════════════════════════════════
   A MINIMAL CASCADE

   Enough of one to decide which declaration wins on a single element whose
   identity is a SET OF CLASSES — which is exactly the shape of both `.lg`
   cascade traps this file guards (A291's `.pop.lg`, and B-1's own).

   Deliberately narrow, and it says so rather than pretending to be a browser:
   it walks TOP-LEVEL rules only and matches CLASS-ONLY compound selectors. A
   rule that is inside an at-rule, or that carries a combinator, an id, an
   attribute or a pseudo, is SKIPPED — and `assertNoSkippedGovernor` below
   makes that skip provable rather than assumed, by failing if any such rule
   ever starts declaring `position` for these class names.
   ═══════════════════════════════════════════════════════════════════════════ */

/** Every top-level `selector { body }` pair in a comment-stripped stylesheet. */
function topLevelRules(css) {
  const src = cssCode(css);
  const out = [];
  let i = 0;
  let selStart = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '@') {
      // Skip the whole at-rule: either `@x ...;` or `@x ... { ... }`.
      let j = i;
      let depth = 0;
      let opened = false;
      while (j < src.length) {
        if (src[j] === '{') { depth++; opened = true; }
        else if (src[j] === '}') { depth--; if (depth === 0) { j++; break; } }
        else if (src[j] === ';' && !opened) { j++; break; }
        j++;
      }
      i = j;
      selStart = i;
      continue;
    }
    if (ch === '{') {
      const selector = src.slice(selStart, i).trim();
      let depth = 1;
      let j = i + 1;
      while (j < src.length && depth > 0) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      out.push({ selector, body: src.slice(i + 1, j - 1), index: out.length });
      i = j;
      selStart = i;
      continue;
    }
    i++;
  }
  return out;
}

/** `.a.b` -> ['a','b']; anything else (combinator, id, attr, pseudo) -> null. */
function classOnly(selector) {
  const s = selector.trim();
  if (!s || !/^(\.[A-Za-z0-9_-]+)+$/.test(s)) return null;
  return s.slice(1).split('.');
}

/** The last `prop: value` declared in a rule body, or null. */
function decl(body, prop) {
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;}]+)`, 'g');
  let m;
  let last = null;
  while ((m = re.exec(body))) last = m[1].trim();
  return last;
}

/**
 * Resolve one property for an element carrying `classes`, over `css`.
 * Returns the winning declaration plus the selector that won, so a failure
 * message can name the rule that took it.
 */
function resolve(css, classes, prop) {
  const own = new Set(classes);
  let best = null;
  for (const rule of topLevelRules(css)) {
    for (const sel of rule.selector.split(',')) {
      const parts = classOnly(sel);
      if (!parts || !parts.every((c) => own.has(c))) continue;
      const value = decl(rule.body, prop);
      if (value == null) continue;
      const spec = parts.length;
      if (!best || spec > best.spec || (spec === best.spec && rule.index >= best.index)) {
        best = { value, spec, index: rule.index, selector: sel.trim() };
      }
    }
  }
  return best;
}

/**
 * The narrowness guard for `resolve`. Fails if ANY rule the resolver skips —
 * an at-rule's child, or a selector with a combinator/id/attribute/pseudo —
 * mentions one of these class names AND declares `prop`. Without this the
 * cascade gate could pass vacuously the day someone moves the declaration
 * into a media query.
 */
function assertNoSkippedGovernor(css, classes, prop, label) {
  const src = cssCode(css);
  const names = classes.map((c) => `.${c}`);
  const inTopLevel = new Set(topLevelRules(css).map((r) => r.selector));
  // Every `... { ... }` in the file, at any nesting depth.
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const selector = m[1].trim();
    const body = m[2];
    if (!selector || selector.startsWith('@')) continue;
    if (decl(body, prop) == null) continue;
    if (!names.some((n) => selector.includes(n))) continue;
    if (inTopLevel.has(selector)) continue;
    assert.fail(
      `${label}: a rule the cascade gate does not model declares ${prop} for ` +
        `${names.join('/')} — "${selector}". Widen the resolver or move the ` +
        'declaration back to a top-level class-only rule.'
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   B-1 · THE ACTIVITY PANEL STAYS OUT OF FLOW
   ═══════════════════════════════════════════════════════════════════════════ */

// The class set layout/activity-panel.js actually emits (u59 gate 1 pins it).
const ACTIVITY_CLASSES = ['activity-panel', 'lg', 'lg--overlay', 'lg--sheet'];

test('B-1 · the built bundle resolves `position: fixed` for the Activity panel', () => {
  const won = resolve(BUNDLE, ACTIVITY_CLASSES, 'position');
  assert.ok(won, 'no rule in the bundle declares `position` for the Activity panel');
  assert.equal(
    won.value,
    'fixed',
    'THE PANEL FELL INTO FLOW. The winning `position` declaration for ' +
      `.${ACTIVITY_CLASSES.join('.')} is "${won.value}" from "${won.selector}". ` +
      '`.lg { position: relative }` is a default for an IN-FLOW surface and is ' +
      'only (0,1,0); a fixed-position surface that takes the .lg class needs a ' +
      'compound rule beside `.pop.lg` in 96-glass.css.'
  );
});

test('B-1 · and it wins on SPECIFICITY, not on source order', () => {
  // The regression is re-openable by a rename (96-glass.css's own header says
  // the filename is part of the contract) or by a partial re-number, both of
  // which move source order and neither of which touches specificity. So the
  // winner must outrank `.lg` outright.
  const won = resolve(BUNDLE, ACTIVITY_CLASSES, 'position');
  const lg = resolve(BUNDLE, ['lg'], 'position');
  assert.ok(lg, 'sanity: `.lg` still declares a position');
  assert.ok(
    won.spec > lg.spec,
    `the fixed-position rule ("${won.selector}", specificity 0,${won.spec},0) must ` +
      `outrank "${lg.selector}" (0,${lg.spec},0) regardless of which file sorts last`
  );
});

test('B-1 · the cascade gate models every rule that governs this property', () => {
  assertNoSkippedGovernor(BUNDLE, ACTIVITY_CLASSES, 'position', 'B-1');
});

test('B-1 · A291 is not re-broken by the fix (`.pop.lg` still resolves absolute)', () => {
  const won = resolve(BUNDLE, ['pop', 'lg', 'lg--overlay'], 'position');
  assert.equal(won && won.value, 'absolute');
});

test('B-1 · 96-glass.css warns, at the rule, that `.lg` must not assume in-flow', () => {
  const i = GLASS_CSS.indexOf('.activity-panel.lg');
  assert.ok(i > 0, '96-glass.css must carry the compound rule');
  const preamble = GLASS_CSS.slice(Math.max(0, i - 2200), i);
  assert.match(preamble, /must never be assumed to leave positioning alone|never be assumed/i);
});

/* ═══════════════════════════════════════════════════════════════════════════
   B-2 · THE RESOLVER RE-RUNS WHEN ITS INPUTS MOVE
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-2 · glass.js exports a re-resolve entry point', () => {
  assert.match(jsCode(GLASS_JS), /export function glassResolve\s*\(/);
});

test('B-2 · backdrop.js re-resolves the material after writing the wells', () => {
  const code = jsCode(BACKDROP_JS);
  assert.match(code, /import \{[^}]*glassResolve[^}]*\} from '\.\/glass\.js'/);
  // The call has to sit INSIDE applySubstrateColor and AFTER the four
  // --bd-h/--bd-c writes: the resolver reads exactly those.
  const start = code.indexOf('export function applySubstrateColor');
  assert.ok(start > 0, 'applySubstrateColor must still exist');
  const body = code.slice(start, code.indexOf('\n}', start));
  const wells = body.indexOf("setProperty('--bd-ink-k'");
  const call = body.indexOf('glassResolve()');
  assert.ok(wells > 0, 'sanity: applySubstrateColor still writes the wells');
  assert.ok(call > wells, 'glassResolve() must be called AFTER the wells are written');
});

test('B-2 · theme.js re-resolves the material after the mode flip', () => {
  const code = jsCode(THEME_JS);
  // 2026-09-25 optimize-16 w1d: theme.js also imports setGlassA11y (the G-RT
  // a11y bridge), so the import list is matched as "includes glassResolve".
  assert.match(code, /import \{[^}]*\bglassResolve\b[^}]*\} from '\.\/components\/glass\.js'/);
  const start = code.indexOf('export function applyTheme');
  assert.ok(start > 0);
  const body = code.slice(start, code.indexOf('\n}', start));
  const mode = body.indexOf('documentElement.dataset.mode');
  const call = body.indexOf('glassResolve()');
  assert.ok(mode > 0 && call > mode, 'glassResolve() must be called AFTER data-mode is written');
});

test('B-2 · glass.js is still a LEAF, so neither call site creates a cycle', () => {
  assert.equal(
    (jsCode(GLASS_JS).match(/^\s*import\s/gm) || []).length,
    0,
    'glass.js must import nothing — both new arrows point INTO it'
  );
});

/* ---- the live half: a real resolver pass over the shim ------------------- */

const MQ = { transparency: false, contrast: false };

function makeStyle() {
  const props = new Map();
  return {
    props,
    getPropertyValue: (k) => (props.has(k) ? props.get(k) : ''),
    setProperty: (k, v) => props.set(k, String(v)),
    removeProperty: (k) => props.delete(k),
  };
}

function makeNode(tag, attrs) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attrs: Object.assign({}, attrs),
    style: makeStyle(),
    children: [],
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    setAttributeNS(_ns, k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
  };
  const dashed = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  node.dataset = new Proxy({}, {
    get: (_t, k) => (typeof k === 'string' ? node.attrs[dashed(k)] : undefined),
    set: (_t, k, v) => { node.attrs[dashed(k)] = String(v); return true; },
    has: (_t, k) => Object.prototype.hasOwnProperty.call(node.attrs, dashed(k)),
    deleteProperty: (_t, k) => { delete node.attrs[dashed(k)]; return true; },
    ownKeys: () => Object.keys(node.attrs).filter((k) => k.startsWith('data-')),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
  return node;
}

// The idiom is tests/u51-substrate-edge-colour.test.js's, unchanged: `sheet`
// stands in for what the cascade resolved, and an inline write always wins
// over it — exactly as in a browser.
function installDom(mode) {
  const docEl = makeNode('html', { 'data-mode': mode || 'light', 'data-backdrop': 'aurora' });
  const doc = {
    documentElement: docEl,
    body: makeNode('body'),
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementById() { return null; },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.getComputedStyle = (el) => ({
    getPropertyValue: (k) => (el && el.style ? el.style.getPropertyValue(k) : ''),
  });
  globalThis.CSS = { supports: () => true };
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  globalThis.matchMedia = (q) => ({
    get matches() {
      if (/reduced-transparency/.test(q)) return MQ.transparency;
      if (/prefers-contrast/.test(q)) return MQ.contrast;
      return false;
    },
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  return docEl;
}

/** Write the four wells the way backdrop.js's resolver does. */
function writeWells(docEl, hue, chroma) {
  for (let i = 1; i <= 4; i++) {
    docEl.style.setProperty(`--bd-h${i}`, hue.toFixed(1));
    docEl.style.setProperty(`--bd-c${i}`, chroma.toFixed(4));
  }
}

const num = (docEl, k) => parseFloat(docEl.style.getPropertyValue(k));

test('B-2 · a substrate colour change re-resolves the edge tokens (live)', async () => {
  const docEl = installDom('dark');
  const g = await import('../renderer/social/components/glass.js');

  // Boot over a CHROMATIC substrate: the rim takes that well's hue.
  writeWells(docEl, 296, 0.16);
  g.initGlass({ level: g.GLASS_STANDARD });
  const hueAtBoot = num(docEl, '--g-edge-h');
  assert.ok(num(docEl, '--g-edge-c') > 0, 'sanity: a chromatic substrate lights the rim');
  assert.ok(Math.abs(hueAtBoot - 296) < 1, 'sanity: the rim reports the well hue');

  // Now the user picks a NEUTRAL colourway. backdrop.js rewrites the wells;
  // before B-2 nothing re-ran the resolver and the chromatic rim survived.
  writeWells(docEl, 296, 0);
  g.glassResolve();
  assert.equal(num(docEl, '--g-edge-c'), 0, 'a neutral substrate must produce a neutral rim');
  assert.equal(docEl.style.getPropertyValue('--g-edge-neutral'), '1');

  // ...and back, so the gate cannot pass by the tokens simply being stuck low.
  writeWells(docEl, 120, 0.16);
  g.glassResolve();
  assert.ok(num(docEl, '--g-edge-c') > 0);
  assert.ok(Math.abs(num(docEl, '--g-edge-h') - 120) < 1);
});

test('B-2 · a mode flip re-resolves the per-theme half (live)', async () => {
  const docEl = installDom('light');
  const g = await import('../renderer/social/components/glass.js');
  writeWells(docEl, 296, 0.16);
  g.initGlass({ level: g.GLASS_STANDARD });
  g.setGlassLevel(g.GLASS_STANDARD);

  // C-15's per-theme opacity floor: 0.58 light, 0.44 dark (re-tuned 2026-09-24;
  // the overlay lift rose to .56 so summoned plates still clamp to 100%).
  assert.equal(num(docEl, '--glass-floor'), 0.58, 'sanity: light resolves light\'s floor');
  const satLight = num(docEl, '--g-sat');

  // theme.js's applyTheme writes data-mode, then calls glassResolve().
  docEl.setAttribute('data-mode', 'dark');
  g.glassResolve();
  assert.equal(num(docEl, '--glass-floor'), 0.44, 'the dark floor must take over on the flip');
  assert.ok(num(docEl, '--g-sat') > satLight, 'dark takes the STRONGER saturate, not the weaker one');

  docEl.setAttribute('data-mode', 'light');
  g.glassResolve();
  assert.equal(num(docEl, '--glass-floor'), 0.58, 'and back');
});

test('B-2 · glassResolve() is a no-op before the engine has booted', async () => {
  // The boot-order guarantee the two call sites depend on: applyTheme runs
  // during boot, BEFORE U-90 reaches initGlass, and must not stamp the token
  // set one frame ahead of the engine's own first pass.
  const { execFileSync } = require('child_process');
  const url = require('url').pathToFileURL(R('renderer', 'social', 'components', 'glass.js')).href;
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e',
      `const g = await import(${JSON.stringify(url)});` +
      'process.stdout.write(String(g.glassResolve()));'],
    { encoding: 'utf8' }
  );
  assert.equal(out.trim(), 'null');
});

/* ═══════════════════════════════════════════════════════════════════════════
   B-3 / B-4 · THE CONTENT LAYER IS INSET TO THE PLATE
   ═══════════════════════════════════════════════════════════════════════════ */

/** The body of a top-level rule whose selector list contains `sel`. */
function ruleBody(css, sel) {
  for (const rule of topLevelRules(css)) {
    if (rule.selector.split(',').some((s) => s.trim() === sel)) return rule.body;
  }
  return null;
}

test('B-3/B-4 · the sheet tier\'s content inset equals its plate inset', () => {
  const plate = ruleBody(GLASS_CSS, '.lg--sheet > .lg__plate');
  const content = ruleBody(GLASS_CSS, '.lg--sheet > .lg__content');
  assert.ok(plate, '.lg--sheet > .lg__plate must exist');
  assert.ok(content, '.lg--sheet > .lg__content must exist — the content layer is NOT inset');

  const plateInset = decl(plate, 'inset');
  const contentInset = decl(content, 'padding');
  assert.match(plateInset, /^\d+px$/, 'the plate inset is a single length');
  assert.equal(
    contentInset,
    plateInset,
    'THE CHILDREN OVERHANG THE PLATE. Every bordered child of the transient ' +
      `family sits on the content layer; the plate stops ${plateInset} short of ` +
      'the surface edge, so the content layer has to stop there too or the ' +
      'hairlines and the last row stand on the translucent band.'
  );
});

test('B-3/B-4 · and its clip radius follows the plate\'s, not the outer surface\'s', () => {
  const plate = ruleBody(GLASS_CSS, '.lg--sheet > .lg__plate');
  const content = ruleBody(GLASS_CSS, '.lg--sheet > .lg__content');
  assert.equal(decl(content, 'border-radius'), decl(plate, 'border-radius'));
});

test('B-3/B-4 · the content rule sorts AFTER the family\'s `border-radius: inherit`', () => {
  const code = cssCode(GLASS_CSS);
  const family = code.indexOf('.activity-panel > .lg__content');
  const tier = code.indexOf('.lg--sheet > .lg__content');
  assert.ok(family > 0 && tier > family, 'equal specificity — the tier rule must come last');
});

test('B-3/B-4 · the family\'s own scroll math is untouched', () => {
  // U3.4's reflow contract: both scrollers still shrink below their content,
  // which is what makes 12px less space a scroll rather than a clip.
  assert.match(cssCode(PALETTE_CSS), /\.sheet-scroll\s*\{[^}]*min-block-size:\s*0[^}]*overflow-y:\s*auto/);
  assert.match(cssCode(PALETTE_CSS), /\.pal-listbox\s*\{[^}]*overflow-y:\s*auto[^}]*flex:\s*1 1 auto/);
  const fam = ruleBody(GLASS_CSS, '.activity-panel > .lg__content');
  assert.equal(decl(fam, 'max-block-size'), '100%');
  assert.equal(decl(fam, 'min-block-size'), '0');
});

test('B-3/B-4 · border-box is global, so the padding resolves inside the cap', () => {
  assert.match(cssCode(BASE_CSS), /\*\s*\{\s*box-sizing:\s*border-box;\s*\}/);
});

/* ═══════════════════════════════════════════════════════════════════════════
   B-5 · THE `?` SHEET TAKES INITIAL FOCUS
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-5 · the sheet still declares the focus target the contract names', () => {
  const PALETTE_JS = read('renderer', 'social', 'components', 'command-palette.js');
  assert.match(PALETTE_JS, /<h2 id="sheet-title" tabindex="-1">/);
  assert.match(PALETTE_JS, /aria-labelledby="sheet-title"/);
  // U5.9's arrival-path entry, unchanged — the new assertion is additive.
  assert.match(jsCode(APP_JS), /focusIn: \(\) => _q\('#sheet-title'\)/);
});

test('B-5 · render() asserts focus into #sheet-title while the sheet is open', () => {
  const code = jsCode(APP_JS);
  const m = code.match(/if \(state\.shortcutSheetOpen\) \{([\s\S]*?)\n {4}\}/);
  assert.ok(m, 'render()\'s applyRestore must carry a sheet focus block');
  const block = m[1];
  assert.match(block, /getElementById\('sheet-title'\)/);
  assert.match(block, /\.focus\(\{ preventScroll: true \}\)/);
});

test('B-5 · it lands inside applyRestore, so it survives the double-rAF replay', () => {
  // THE ACTUAL DEFECT. U5.9's entry fires ONCE, at the arrival's travel start;
  // applyRestore then runs again from requestAnimationFrame(requestAnimation-
  // Frame(applyRestore)) and restoreFocus() puts focus back where it was
  // BEFORE the render. Anywhere but inside applyRestore, the replay wins.
  const code = jsCode(APP_JS);
  const start = code.indexOf('const applyRestore = ');
  assert.ok(start > 0, 'applyRestore must still exist');
  const end = code.indexOf('applyRestore();', start);
  assert.ok(end > start);
  const body = code.slice(start, end);
  assert.ok(body.includes('if (state.shortcutSheetOpen) {'), 'the sheet block must be INSIDE applyRestore');
  // ...and the replay that would otherwise undo it is still there, so the
  // reason this placement matters cannot quietly evaporate.
  assert.match(code.slice(end), /requestAnimationFrame\(\(\) => requestAnimationFrame\(applyRestore\)\)/);
});

test('B-5 · and it never steals focus that is already inside the sheet', () => {
  const code = jsCode(APP_JS);
  const m = code.match(/if \(state\.shortcutSheetOpen\) \{([\s\S]*?)\n {4}\}/);
  assert.match(m[1], /closest\('\.sheet-dialog'\)/);
  assert.match(m[1], /if \(!inSheet\)/);
});

test('B-5 · the fix is in the wiring, not in the frozen focus engines', () => {
  // The send-back's constraint, made mechanical: B-5 is app.js's job. The two
  // Wave 3 engines are FROZEN (u59 gate 3 hash-pins them for the same reason),
  // so the gate here is that neither of them grew a sheet-specific branch —
  // the sheet is registered in the modality table exactly as it was, and the
  // trap knows nothing about WHEN the heading takes focus.
  const modality = jsCode(read('renderer', 'social', 'core', 'overlay-modality.js'));
  const trap = jsCode(read('renderer', 'social', 'components', 'dialog-focus.js'));
  assert.ok(
    !/shortcutSheetOpen/.test(modality) && !/shortcutSheetOpen/.test(trap),
    'neither engine may learn the sheet\'s open flag — the arrival path owns entry'
  );
  assert.ok(!/sheet-title/.test(trap), 'the focus trap must not name the sheet\'s heading');
  // ...and app.js is where the new assertion actually lives.
  assert.match(jsCode(APP_JS), /getElementById\('sheet-title'\)/);
});

/* ═══════════════════════════════════════════════════════════════════════════
   B-5 ROUND 2 · …AND NOTHING TAKES IT BACK IN THE SAME PASS
   ───────────────────────────────────────────────────────────────────────────
   Round 1 asserted focus INTO `#sheet-title` from inside applyRestore, which
   was correct and is untouched above. The live re-trace then showed the title
   focused and yanked within 1ms on the palette→`?` path, because TWO opener
   restores fire after that assert on the same render:

     1 · app.js:1711, `if (_paletteClosing && sameRoute) _restorePaletteOpener()`
         — inside applyRestore, textually AFTER the sheet block, so it runs on
         the synchronous restore and on every double-rAF replay;
     2 · `_transientRestoreOpener()` → `_restorePaletteOpener()`, fired from
         `_transientAfterRender()`, which app.js calls AFTER applyRestore() —
         strictly the last word on focus in the pass.

   `?` over an open palette dismisses the palette BY SUPERSESSION, so both were
   firing on a handoff and sending focus to the topbar search capsule. Both are
   now gated on the sheet's own open flag. The gate is the same predicate in
   both places on purpose: one rule, stated twice where it has to hold.
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-5 r2 · the applyRestore-side opener restore stands down while the sheet is open', () => {
  const code = jsCode(APP_JS);
  assert.match(
    code,
    /if \(_paletteClosing && sameRoute && !state\.shortcutSheetOpen\) _restorePaletteOpener\(\);/,
    'STEAL SITE 1: the palette close-edge restore must not fire on a supersession by the sheet',
  );
  // The two ORIGINAL conjuncts survive — this gate narrows the branch, it does
  // not replace its reasoning. `sameRoute` is what keeps a navigating
  // activation's focus on the new screen's heading.
  assert.ok(!/if \(_paletteClosing\) _restorePaletteOpener\(\);/.test(code), 'sameRoute must still gate it');
});

test('B-5 r2 · the transient-family opener restore stands down while the sheet is open', () => {
  const code = jsCode(APP_JS);
  const start = code.indexOf('function _transientRestoreOpener(');
  assert.ok(start > 0, 'the transient family still restores openers at travel START');
  const body = code.slice(start, code.indexOf('\nfunction ', start + 1));
  assert.match(
    body,
    /if \(state\.shortcutSheetOpen && s\.key !== 'sheet'\) return;/,
    'STEAL SITE 2: a dismissal caused by the sheet opening must not move focus',
  );
  // The sheet's OWN dismissal must still restore its opener, or `?` twice in a
  // row would drop focus to <body>.
  assert.ok(/s\.key !== 'sheet'/.test(body), "the sheet's own dismissal is exempt from its own gate");
  assert.match(body, /_restorePaletteOpener\(\)/, 'and the palette branch it guards is still there');
});

test('B-5 r2 · the ordering the two gates exist to survive is still the real ordering', () => {
  // If _transientAfterRender ever moved BEFORE applyRestore, gate 2 would be
  // guarding a call that no longer runs last and the sheet block would no
  // longer be the last word on focus. Pin the order rather than the prose.
  const code = jsCode(APP_JS);
  // 154-4/154-6 B1 moved the four post-commit repair passes inside an
  // `if (_didCommit)` guard — they exist to repair state an innerHTML write
  // threw away, and when NOTHING was written there is nothing to repair (a
  // 1 Hz tick that changes no markup must not run a scroll restore that can
  // fight the reader). The guard changed the INDENT, never the ORDER, which is
  // what this test is for; the guard itself is pinned as well so the passes
  // cannot quietly be moved out from under it.
  assert.match(code, /const _didCommit = _wroteAnything \|\| wantOverlays;\n\s*[\s\S]{0,200}?if \(_didCommit\) \{/,
    'the post-commit repair passes are guarded on something actually having been written');
  const restore = code.indexOf('\n    applyRestore();');
  const transient = code.indexOf('_transientAfterRender();', restore);
  assert.ok(restore > 0, 'render() still calls applyRestore() synchronously');
  assert.ok(transient > restore, '_transientAfterRender() must still run AFTER applyRestore()');
  const replay = code.indexOf('requestAnimationFrame(() => requestAnimationFrame(applyRestore))', transient);
  assert.ok(replay > transient, 'and the double-rAF replay is still what makes the in-applyRestore placement matter');
});

test('B-5 r2 · both gates read the SAME flag, and neither engine learned about it', () => {
  const code = jsCode(APP_JS);
  // Two sites, one predicate — a divergence here is how half a fix ships.
  const gates = code.match(/state\.shortcutSheetOpen/g) || [];
  assert.ok(gates.length >= 4, `the sheet flag is read at the focus-assert and at both gates; got ${gates.length}`);
  // The frozen engines stay frozen (round 1's own constraint, re-asserted here
  // because round 2 touched the same subject).
  const modality = jsCode(read('renderer', 'social', 'core', 'overlay-modality.js'));
  const trap = jsCode(read('renderer', 'social', 'components', 'dialog-focus.js'));
  assert.ok(
    !/shortcutSheetOpen/.test(modality) && !/shortcutSheetOpen/.test(trap),
    'the fix stayed in the wiring; overlay-modality.js and dialog-focus.js are untouched',
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   B-6 · THE LIVE-WRITTEN GLASS PROPERTIES ARE REGISTERED
   ═══════════════════════════════════════════════════════════════════════════ */

/** Parse every `@property --x { ... }` block in a stylesheet. */
function properties(css) {
  const out = new Map();
  const re = /@property\s+(--[A-Za-z0-9_-]+)\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(cssCode(css)))) {
    out.set(m[1], {
      syntax: (decl(m[2], 'syntax') || '').replace(/^["']|["']$/g, ''),
      inherits: decl(m[2], 'inherits'),
      initial: decl(m[2], 'initial-value'),
    });
  }
  return out;
}

const REGISTERED = [
  ['--g-spec-x', '<percentage>', '30%'],
  ['--g-spec-y', '<percentage>', '14%'],
  ['--g-energy', '<number>', '0'],
];

test('B-6 · every live-written glass custom property is registered', () => {
  const props = properties(PROPS_CSS);
  for (const [name, syntax, initial] of REGISTERED) {
    const p = props.get(name);
    assert.ok(p, `${name} must be registered — an unregistered inherited custom property invalidates the whole subtree on every write`);
    assert.equal(p.syntax, syntax, `${name} needs a declared syntax; that is what makes its computed value comparable`);
    assert.equal(p.initial, initial, `${name}'s initial-value must match 00-base.css's idle declaration`);
  }
});

test('B-6 · all three INHERIT — a non-inherited registration would freeze the light', () => {
  // The writer is the `.lg[data-glass]` surface (round 2 — see below); the
  // consumers are `.lg__gloss` / `.lg__rim`, its own descendants. `inherits:
  // false` would resolve every descendant's var() to the initial value and the
  // specular origin would never move again. This was true when the writer was
  // <html> and it is still true now that the writer is the surface — moving
  // the write target does not make the property any less inherited.
  const props = properties(PROPS_CSS);
  for (const [name] of REGISTERED) {
    assert.equal(props.get(name).inherits, 'true', `${name} must inherit — its consumers are descendants of its writer`);
  }
});

test('B-6 · the initial values do not drift from 00-base.css\'s :root declarations', () => {
  const base = cssCode(BASE_CSS);
  const props = properties(PROPS_CSS);
  for (const [name] of REGISTERED) {
    const m = base.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
    assert.ok(m, `${name} must still be declared in 00-base.css`);
    assert.equal(
      props.get(name).initial,
      m[1].trim(),
      `${name}: the registration's initial-value and 00-base.css's declaration are two descriptions of one idle state`
    );
  }
});

test('B-6 · the registrations reach the renderer through the built bundle', () => {
  for (const [name] of REGISTERED) {
    assert.ok(
      properties(BUNDLE).has(name),
      `${name}'s registration is missing from renderer/social/styles.css — run npm run css:build`
    );
  }
});

test('B-6 · registering them animates nothing that was not animated before', () => {
  // A registered custom property becomes animatable. Nothing may name these
  // three in a transition, and the bundle carries no `transition: all`.
  const code = cssCode(BUNDLE);
  assert.ok(!/transition:\s*all/.test(code), 'a `transition: all` would now interpolate the registered properties');
  const transitions = code.match(/transition(?:-property)?\s*:[^;}]+/g) || [];
  for (const t of transitions) {
    for (const [name] of REGISTERED) {
      assert.ok(!t.includes(name), `${name} must not be named in a transition: "${t.trim()}"`);
    }
  }
});

test('B-6 · the file registers and does nothing else', () => {
  const code = cssCode(PROPS_CSS).replace(/@property\s+--[A-Za-z0-9_-]+\s*\{[^}]*\}/g, '').trim();
  assert.equal(code, '', `01-properties.css must declare no selector and no token (leftover: ${code.slice(0, 120)})`);
});

/* ── B-6 ROUND 2 · THE WRITE TARGET, NOT JUST THE VALUE'S TYPE ──────────────
   The registrations above were necessary and INSUFFICIENT. The re-trace after
   round 1 still measured 1871 elements per recalc, because `inherits: true`
   dirties every descendant of :root on write no matter how the property is
   typed — the fast path buys a cheaper propagation, not a smaller subtree.

   Round 2 moves the WRITE from <html> to the `.lg[data-glass]` surface under
   the pointer, where the whole consuming subtree lives. The registrations stay
   and change role: with 00-base.css's `:root` declarations and glass.js's
   `--g-energy: 0`, they are now the IDLE AUTHORITY, and rest is expressed by
   REMOVING the surface's inline override rather than writing 30%/14%/0 onto
   anything. Behaviour is pinned in tests/u54-light-origin.test.js (which drives
   the real module against an instrumented root AND surface); these two rows are
   the source-level gate that the write target cannot quietly migrate back.  */

test('B-6 r2 · light-origin.js writes on the SURFACE — documentElement.style is not a write target', () => {
  const LO = jsCode(read('renderer', 'social', 'components', 'light-origin.js'));
  assert.ok(
    !/document\.documentElement\.style/.test(LO) && !/rootEl\(\)\.style/.test(LO),
    'no path may reach <html>.style; a write there invalidates the whole inherited subtree',
  );
  // The resolver, and the fact that it is a SELECTOR match rather than a
  // measurement (that distinction is the reason this is cheap at all).
  assert.match(LO, /closest\('\.lg\[data-glass\]'\)/, 'the target is resolved off the event target by selector');
  assert.match(LO, /el\.style\.setProperty\('--g-spec-x'/, 'and the three properties land on that element');
  // Rest is a release, not a restatement.
  assert.match(LO, /removeProperty\(p\)/, 'idle is expressed by removing the override');
  // The root is still read for the disablement gate — the module must keep its
  // `data-glass` short-circuit, which is a dataset READ and not a style write.
  assert.match(LO, /root\.dataset && root\.dataset\.glass === 'off'/, 'the fail-closed gate still reads <html>');
});

test('B-6 r2 · the surface writer keeps every piece of U5.4\'s discipline', () => {
  const LO = jsCode(read('renderer', 'social', 'components', 'light-origin.js'));
  // One rAF, coalesced by one boolean; the settle self-terminates; the three
  // disablement gates are unchanged. Retargeting the writes may not buy itself
  // an exemption from any of it.
  assert.match(LO, /function schedule\(\) \{\s*if \(rafQueued\) return;/, 'the single coalescing flag survives');
  assert.ok(
    (LO.match(/requestAnimationFrame\(frame\)/g) || []).length === 1,
    'exactly ONE place schedules a frame',
  );
  assert.match(LO, /mqMotion && mqMotion\.matches/, 'reduced motion still closes the gate');
  assert.match(LO, /mqTrans && mqTrans\.matches/, 'reduced transparency still closes the gate');
  assert.match(LO, /const DEADBAND = 0\.1;/, 'the deadband is unchanged');
  assert.equal(LO.includes('SETTLE_MS = 240'), true, 'and the settle budget');
  // The handoff is adopted INSIDE the frame, so N crossings in one frame are
  // one handoff — the coalescing guarantee extended to the new mechanism
  // rather than punched a hole in.
  assert.match(LO, /adoptTarget\(\);/, 'the frame adopts the target surface');
  assert.ok(!/adoptTarget\(\)/.test(LO.slice(LO.indexOf('function onPointerMove'), LO.indexOf('function onFocusOut'))),
    'no handler may adopt a surface outside the rAF');
});

/* ═══════════════════════════════════════════════════════════════════════════
   B-7 · HOVER AND KEYBOARD-ACTIVE ARE DISTINGUISHABLE
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-7 · the palette\'s hover and active rows resolve DIFFERENT backgrounds', () => {
  const hover = ruleBody(BUNDLE, '.pal-item:hover');
  const active = ruleBody(BUNDLE, '.pal-item.pal-active');
  assert.ok(hover, '.pal-item:hover must have its own rule');
  assert.ok(active, '.pal-item.pal-active must have its own rule');
  const hb = decl(hover, 'background');
  const ab = decl(active, 'background');
  assert.ok(hb && ab, 'both states must declare a background');
  assert.notEqual(
    hb,
    ab,
    'TWO ROWS READ AS SELECTED AT ONCE. Hover and keyboard-active resolved the ' +
      `same declaration (${hb}), so the row aria-activedescendant points at — ` +
      'the one Enter runs — was undecidable by eye.'
  );
});

test('B-7 · active takes the house active pair, and hover stays a neutral wash', () => {
  const active = ruleBody(BUNDLE, '.pal-item.pal-active');
  const hover = ruleBody(BUNDLE, '.pal-item:hover');
  // The pattern 22-content-table.css (`tr:hover` vs `tr.open`) and
  // 12-dropdown.css (`[aria-selected="true"]`) already run.
  assert.match(decl(active, 'background'), /--accent-tint\)/);
  assert.match(decl(active, 'color'), /--accent-tint-ink\)/);
  assert.ok(!/accent/.test(decl(hover, 'background')), 'hover must stay neutral');
});

test('B-7 · the active rule sorts after the hover rule (equal specificity)', () => {
  const code = cssCode(PALETTE_CSS);
  const h = code.indexOf('.pal-item:hover');
  const a = code.indexOf('.pal-item.pal-active {');
  assert.ok(h > 0 && a > h, 'a hovered active row must keep reading as the active one');
});

test('B-7 · the active row re-points its muted children off --text-3', () => {
  // .muted is (0,1,0) and would leave grey text on the tinted plate.
  const code = cssCode(PALETTE_CSS);
  assert.match(code, /\.pal-item\.pal-active \.pal-item-sub/);
  assert.match(code, /\.pal-item\.pal-active \.pal-item-keys/);
});

test('B-7 · the tint pair is the theme\'s own solved pair, so AA is carried', () => {
  // --accent-tint-ink is solved FOR --accent-tint per seed and per mode; the
  // gate is that the palette takes the PAIR, never the tint alone.
  const active = ruleBody(BUNDLE, '.pal-item.pal-active');
  assert.ok(
    /--accent-tint\)/.test(decl(active, 'background')) && /--accent-tint-ink\)/.test(decl(active, 'color')),
    'the tint without its solved ink is an untested contrast claim'
  );
  assert.match(THEME_JS, /setProperty\('--accent-tint-ink'/);
});
