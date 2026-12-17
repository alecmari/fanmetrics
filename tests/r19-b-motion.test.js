'use strict';

// tests/r19-b-motion.test.js — 1.9 Plan B, Task 5 (F3, D25): five speeds,
// one definition per motion setting, and the Liveliness slider's data.
//
// The renderer declares exactly five durations (--dur-micro 90, --dur-fast
// 120, --dur 180, --dur-slow 280, --dur-chart 600 ms at Standard, the
// default). Each of the five stored motion settings sets those five and no
// other duration: Calm is 0.8 times Standard, Flowing 1.2 times, Instant
// 0.001ms for all five, Reduced keeps --dur-fast at 120 ms for fades and sets
// the other four to 0.001ms. No setting swaps in an overshooting curve; only
// --spring-press springs, and only on a toggle thumb or a pressed control.
//
// Fix round: Reduced ("Fades only") and macOS Reduce Motion still fade an
// overlay, drawer, sheet or menu in, over --dur-fast, with transform none:
// 25-shell-motion.css swaps each such entrance keyframe (which may travel or
// scale) for the opacity-only sa-rm-in, and motionAllowed() gives Reduced the
// same 'fade' plan as Reduce Motion for the JS-driven surfaces.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const STYLES = path.join(ROOT, 'renderer', 'social', 'styles');

const FIVE = ['--dur', '--dur-chart', '--dur-fast', '--dur-micro', '--dur-slow'];
const ORDER = ['--dur-micro', '--dur-fast', '--dur', '--dur-slow', '--dur-chart'];
const IDS = ['calm', 'standard', 'flowing', 'instant', 'reduced'];

// A custom property that is a duration by name: --dur, --dur-*, or *-dur
// (so a --spring-…-dur declaration counts too).
const DUR_NAME = /^--(?:dur(?:-[\w-]+)?|[\w-]+-dur)$/;

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const partialNames = () => fs.readdirSync(STYLES).filter((f) => f.endsWith('.css')).sort();
const read = (name) => strip(fs.readFileSync(path.join(STYLES, name), 'utf8'));
const allPartials = () => partialNames().map(read).join('\n');

// Every innermost rule as { selector, body, file, media }. @media preludes
// are tracked so a rule inside @media (prefers-reduced-motion) is told apart.
function rules() {
  const out = [];
  for (const file of partialNames()) {
    const css = read(file);
    const stack = [];
    let start = 0;
    for (let i = 0; i < css.length; i += 1) {
      const c = css[i];
      if (c === '{') {
        stack.push({ prelude: css.slice(start, i).trim(), at: i + 1 });
        start = i + 1;
      } else if (c === '}') {
        const open = stack.pop();
        if (!open) continue;
        const body = css.slice(open.at, i);
        if (!body.includes('{')) {
          const media = stack.map((s) => s.prelude).filter((p) => p.startsWith('@')).join(' ');
          out.push({ selector: open.prelude, body, file, media });
        }
        start = i + 1;
      }
    }
  }
  return out;
}

const decls = (body) => body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
  const k = d.indexOf(':');
  return [d.slice(0, k).trim(), d.slice(k + 1).trim()];
});
const selectorsOf = (rule) => rule.selector.split(',').map((s) => s.trim());

// Rules (outside @media) whose selector list contains `selector` exactly.
const blocksFor = (selector) => rules().filter((r) => !r.media && selectorsOf(r).includes(selector));

function durTokensSetBy(selector) {
  const names = new Set();
  for (const r of blocksFor(selector)) for (const [k] of decls(r.body)) if (DUR_NAME.test(k)) names.add(k);
  return [...names].sort();
}

// A duration by name (DUR_NAME) or by value: any custom property whose name
// contains `dur` and whose value is a time literal (so a --pr-dur-*-style
// name is seen). Task 4 kept two holds in 30-present.css by name, kind (c):
// the late-cue delay and the presentation loop period are not speeds.
const PRESENT_HOLDS = new Set(['--pr-dur-late', '--pr-dur-loop']);
const TIME = /^-?\d*\.?\d+(?:ms|s)$/;
function declaredDurTokens() {
  const names = new Set();
  for (const r of rules()) {
    for (const [k, v] of decls(r.body)) {
      if (!k.startsWith('--')) continue;
      if (r.file === '30-present.css' && PRESENT_HOLDS.has(k)) continue;
      if (DUR_NAME.test(k) || (k.includes('dur') && TIME.test(v))) names.add(k);
    }
  }
  return [...names].sort();
}

function valueIn(selector, name) {
  let v;
  for (const r of blocksFor(selector)) for (const [k, val] of decls(r.body)) if (k === name) v = val;
  return v;
}

function toMs(v) {
  const m = /^(-?\d*\.?\d+)(ms|s)$/.exec(String(v).trim());
  assert.ok(m, `not a plain time: ${v}`);
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
}

const msIn = (selector) => (name) => toMs(valueIn(selector, name));
const ms = msIn('html[data-motion="standard"]');

// Custom properties whose value reaches a --spring* token through var().
function springAliases() {
  const decl = new Map();
  for (const r of rules()) for (const [k, v] of decls(r.body)) if (k.startsWith('--')) decl.set(k, `${decl.get(k) || ''} ${v}`);
  const names = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [k, v] of decl) {
      if (names.has(k) || /^--spring/.test(k)) continue;
      const refs = [...v.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
      if (refs.some((r) => /^--spring/.test(r) || names.has(r))) { names.add(k); grew = true; }
    }
  }
  return names;
}

// Selectors of every rule that USES (through var()) a token starting with
// `prefix`, or an alias that resolves to one.
function rulesUsing(prefix) {
  const aliases = prefix === '--spring' ? springAliases() : new Set();
  const out = [];
  for (const r of rules()) {
    const refs = [...r.body.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
    if (refs.some((n) => n.startsWith(prefix) || aliases.has(n))) out.push(...selectorsOf(r));
  }
  return out;
}

// A curve overshoots if a cubic-bezier y control point leaves [0, 1] or a
// linear() stop goes above 1 or below 0.
function overshoots(value) {
  for (const m of value.matchAll(/cubic-bezier\(([^)]*)\)/g)) {
    const [, y1, , y2] = m[1].split(',').map(Number);
    if (y1 < 0 || y1 > 1 || y2 < 0 || y2 > 1) return true;
  }
  for (const m of value.matchAll(/linear\(([^)]*)\)/g)) {
    for (const stop of m[1].split(',')) {
      const y = Number(stop.trim().split(/\s+/)[0]);
      if (y < 0 || y > 1) return true;
    }
  }
  return false;
}

// Loaded inside the tests that need them, so a missing module fails those
// tests only and the CSS tests still report on their own.
let kit;
let profile;
async function load() {
  kit = kit || await import(path.join(ROOT, 'renderer', 'social', 'components', 'kit', 'liveliness.js'));
  profile = profile || await import(path.join(ROOT, 'renderer', 'social', 'profile.js'));
}
const stopIndexFor = (id) => kit.stopIndexFor(id);
const motionIdAt = (i) => kit.motionIdAt(i);
const normalizeMotionId = (v) => profile.normalizeMotionId(v);

test('the duration scan sees a --pr-dur-* style name', () => {
  const seen = (k, v) => DUR_NAME.test(k) || (k.includes('dur') && TIME.test(v));
  assert.ok(seen('--pr-dur-late', '400ms') && seen('--x-dur-y', '0.2s'));
  assert.ok(!seen('--pr-dur-late', 'var(--dur)') || DUR_NAME.test('--pr-dur-late') === false);
  for (const k of PRESENT_HOLDS) assert.match(read('30-present.css'), new RegExp(k + ':'), `${k} is still a hold in 30-present.css`);
});

test('only the five speed tokens are declared', () => {
  assert.deepEqual(declaredDurTokens().sort(), ['--dur', '--dur-chart', '--dur-fast', '--dur-micro', '--dur-slow']);
});

test('the standard values are 90, 120, 180, 280 and 600 ms', () => {
  assert.deepEqual(['--dur-micro', '--dur-fast', '--dur', '--dur-slow', '--dur-chart'].map(ms), [90, 120, 180, 280, 600]);
});

test('the :root base declaration carries the Standard values', () => {
  assert.deepEqual(ORDER.map(msIn(':root')), [90, 120, 180, 280, 600]);
});

test('calm is 0.8 times standard and flowing 1.2 times', () => {
  assert.deepEqual(ORDER.map(msIn('html[data-motion="calm"]')), [72, 96, 144, 224, 480]);
  assert.deepEqual(ORDER.map(msIn('html[data-motion="flowing"]')), [108, 144, 216, 336, 720]);
});

test('instant sets all five to 0.001ms', () => {
  for (const name of ORDER) assert.equal(valueIn('html[data-motion="instant"]', name), '0.001ms', name);
});

test('reduced keeps fades at 120 ms and stops everything else', () => {
  const sel = 'html[data-motion="reduced"]';
  assert.equal(msIn(sel)('--dur-fast'), 120);
  for (const name of ['--dur-micro', '--dur', '--dur-slow', '--dur-chart']) assert.equal(valueIn(sel, name), '0.001ms', name);
  assert.equal(valueIn(sel, '--motion-distance'), '0', 'travel is dropped');
  assert.equal(valueIn(sel, '--scale-press'), '1', 'press does not scale');
  assert.equal(valueIn(sel, '--mat-scale-from'), '1', 'a materialized menu does not grow');
});

// ── Every overlay entrance fades in Reduced and under Reduce Motion ────────
// The surfaces are FOUND, not listed. A rule counts as an overlay entrance
// when, outside any @media (other than @supports):
//   · its selector's last compound names a class or id with one of the words
//     overlay, backdrop, scrim, modal, sheet, drawer, dialog, popover, pop,
//     menu, alert, layer or preview (split on - and _, e.g. .ah-alert-scrim,
//     .ctnt-preview__fig, .ck-keyall__pop, .ask-sheet), and
//   · it gives that element an entrance: an `animation` whose name is not
//     `none`, or a `transition` that includes opacity (or `all`).
// Exits (.is-closing / .is-out / .is-leaving) are left out: they already
// fade on --dur-fast, which Reduced keeps. Rules scoped to Instant, to the
// glass pilot, or that ARE the fade twins in 25-shell-motion.css are skipped.
const OVERLAY_WORDS = new Set(['overlay', 'backdrop', 'scrim', 'modal', 'sheet', 'drawer', 'dialog',
  'popover', 'pop', 'menu', 'alert', 'layer', 'preview']);
// Deliberately not covered, each with its reason.
const NOT_OVERLAYS = {
  // The page's ambient backdrop art: always on screen, never summoned. Its
  // own crossfade has a Reduce Motion rule in 97-backdrop.css.
  '#ambient > .amb-layer': 'ambient backdrop, not a summoned surface',
};
// Centred surfaces whose REST transform is a centring translate (not
// travel), and the chrome menus (no entrance keyframe of their own; their
// rest transform places them): the fade twin fades them but must not pin
// transform: none, which would move them.
const CENTRED = new Set(['.ah-alert', '.cx-pop', '.cx-pop--end', '#acctmenu', '#wsmenu', '#notifmenu']);

const norm = (sel) => sel.replace(/\s+/g, ' ').replace(/\s*([>+~])\s*/g, ' $1 ').trim();
// Split a selector list on its top-level commas (not those inside :is()/:not()).
function splitList(sel) {
  const parts = []; let depth = 0; let cur = '';
  for (const c of sel) {
    if (c === '(') depth += 1;
    if (c === ')') depth -= 1;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  return parts.map((x) => norm(x)).filter(Boolean);
}
const lastCompound = (part) => part.split(/\s+[>+~]?\s*|\s*[>+~]\s*/).filter(Boolean).pop() || '';
const isOverlayLeaf = (part) => [...lastCompound(part).matchAll(/[.#]([\w-]+)/g)]
  .some((m) => m[1].split(/[-_]+/).some((w) => OVERLAY_WORDS.has(w)));
const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const names = (hay, needle) => new RegExp('(^|[\\s(,])' + escapeRe(needle) + '(?![\\w-])').test(norm(hay));

// A surface summoned by an attribute flip (data-motion="enter"/"open",
// data-enter, data-open, data-state="open") is an overlay whatever its name:
// the About card (.pp-about) is entered that way and "about" is no overlay word.
const FLIP = /\[data-(?:motion|state)="(?:enter|open|in)"\]|\[data-(?:enter|open)\]/g;
function flipBases() {
  const out = new Set();
  for (const r of rules()) {
    if (/^(from|to|\d+%)/.test(r.selector)) continue;
    for (const raw of splitList(r.selector)) {
      const last = lastCompound(raw);
      if (!last.match(FLIP)) continue;
      const base = last.replace(FLIP, '');
      if (/[.#][\w-]/.test(base)) out.add(base);
    }
  }
  return out;
}
function overlayEntrances() {
  const out = [];
  const flips = flipBases();
  for (const r of rules()) {
    if (r.media && !/^@supports/.test(r.media)) continue;
    if (/^(from|to|\d+%)/.test(r.selector)) continue;
    const d = decls(r.body);
    const anim = d.find(([k]) => k === 'animation' || k === 'animation-name');
    const tr = d.find(([k]) => k === 'transition');
    const animates = anim && !/^none\b/.test(anim[1]);
    const fadesByTransition = tr && /(^|,)\s*(opacity|all)\b/.test(tr[1]);
    if (!animates && !fadesByTransition) continue;
    for (const raw of splitList(r.selector)) {
      if (/^html\[data-motion="reduced"\]|^:root:not\(\[data-glass-pilot|data-motion="instant"|data-glass-pilot="on"/.test(raw)) continue;
      if (/\.is-(closing|out|leaving)\b/.test(raw)) continue;
      const part = raw.replace(/^:root\s+/, '');
      if (!isOverlayLeaf(part) && !flips.has(lastCompound(part))) continue;
      out.push({ part, file: r.file, by: animates ? 'animation' : 'transition' });
    }
  }
  return out;
}

function coveredIn(context, { part, by }) {
  return rules().filter(context).some((r) => {
    if (!names(r.selector, part)) return false;
    const d = Object.fromEntries(decls(r.body));
    if (by === 'transition') return d['transition-duration'] === 'var(--dur-fast) !important';
    if (d['animation-duration'] !== 'var(--dur-fast) !important') return false;
    if (d['animation-name'] === 'sa-rm-hold !important') return d['opacity'] === '1 !important' && d['transform'] === 'none !important';
    if (d['animation-name'] !== 'var(--sa-rm-anim, sa-rm-in) !important' || d['opacity'] !== 'var(--sa-rm-o) !important') return false;
    return CENTRED.has(part) || d['transform'] === 'none !important';
  });
}
// The surfaces the glass pilot really drives, read from its own source (not
// copied): SURFACES is an array of string literals, SCRIMS one string.
const PILOT_SRC = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'components', 'glass-pilot-motion.js'), 'utf8');
function pilotLeaves() {
  const arr = PILOT_SRC.match(/const SURFACES\s*=\s*\[([\s\S]*?)\]/);
  const scr = PILOT_SRC.match(/const SCRIMS\s*=\s*'([^']*)'/);
  assert.ok(arr && scr, 'glass-pilot-motion.js still declares SURFACES and SCRIMS');
  const surfaces = [...arr[1].matchAll(/'([^']+)'/g)].map((m) => norm(m[1]));
  const scrims = scr[1].split(',').map(norm).filter(Boolean);
  return { surfaces, scrims, all: [...surfaces, ...scrims] };
}
const tokensOf = (part) => [...lastCompound(part).matchAll(/[.#][\w-]+/g)].map((m) => m[0]);
const PILOT_TOKENS = new Set(pilotLeaves().all.map(lastCompound));
// A part is the pilot's when its leaf is a pilot leaf, or a BEM modifier of one.
const isPilot = (part) => tokensOf(part).some((t) => PILOT_TOKENS.has(t)
  || [...PILOT_TOKENS].some((p) => t.startsWith(p + '--')));
const GATE = ':not([data-glass-pilot="on"])';
const gated = (r) => r.selector.includes(GATE);
const ungated = (r) => !/data-glass-pilot/.test(r.selector);
// Pilot wrappers whose own box never fades: the scrim child and the panel
// inside do (each covered on its own).
const PILOT_WRAPPERS = {
  '.ge-overlay': 'wrapper; .ge-scrim and .ge-sheet fade',
  '.am-overlay': 'wrapper; .am-backdrop and .am-modal fade',
};
const IN_REDUCED = (r) => !r.media && /^html\[data-motion="reduced"\]/.test(r.selector);
const IN_RM = (r) => /prefers-reduced-motion:\s*reduce/.test(r.media);

test('the overlay scan finds the surfaces it must (it is not vacuous)', () => {
  const found = new Set(overlayEntrances().map((e) => e.part));
  for (const must of ['.sa-confirm-backdrop', '.ask-sheet-layer.is-entering .ask-sheet', '.cx-sheet', '.cx-scrim',
    '.ge-overlay[data-enter] .ge-sheet', '.ge-overlay[data-enter] .ge-scrim', '.dp-sheet', '.evs-sheet', '.cz-overlay',
    '.am-overlay[data-enter] .am-modal', '.drawer', '.modal-overlay', '.ah-alert',
    '.pp-about']) { // .pp-about: found by its data-motion flip, not by a word
    assert.ok(found.has(must), `the scan finds ${must}`);
  }
  for (const x of Object.keys(NOT_OVERLAYS)) assert.ok(found.has(x), `${x} is still there to exclude`);
  assert.ok(!found.has('.drawer.is-closing'), 'exits are not entrances');
});

test('every overlay, sheet, dialog, drawer, menu and scrim entrance fades in Reduced and under Reduce Motion', () => {
  const missing = [];
  for (const e of overlayEntrances()) {
    if (NOT_OVERLAYS[e.part]) continue;
    // A pilot surface's twin stands down while the pilot drives it; every
    // other surface's twin does not depend on the pilot at all.
    const pilot = e.by === 'animation' && isPilot(e.part);
    const want = pilot ? gated : ungated;
    const tag = pilot ? 'pilot-gated' : 'pilot-free';
    for (const [name, ctx] of [['Reduced', IN_REDUCED], ['Reduce Motion', IN_RM]]) {
      if (!coveredIn((r) => ctx(r) && want(r), e)) missing.push(`${name}: ${e.part} (${e.file}, ${e.by}, ${tag})`);
    }
  }
  assert.deepEqual(missing, [], 'add these to both fade twins in 25-shell-motion.css');
  // A transition-driven dialog does not scale or rise.
  for (const ctx of [IN_REDUCED, IN_RM]) {
    assert.ok(rules().filter(ctx).some((r) => names(r.selector, '.sa-confirm-dialog') && /transform:\s*none !important/.test(r.body)),
      'the confirm dialog does not scale or rise');
  }
  // The fade itself moves opacity only (through the registered --sa-rm-o).
  const shell = read('25-shell-motion.css');
  assert.match(shell, /@keyframes sa-rm-in\s*\{\s*from\s*\{\s*--sa-rm-o:\s*0;\s*\}\s*to\s*\{\s*--sa-rm-o:\s*1;\s*\}\s*\}/);
  // Closes keep fading: the .is-closing exits run sa-rm-out in Reduced too.
  assert.ok(rules().some((r) => IN_REDUCED(r) && names(r.selector, '.drawer.is-closing') && /--sa-rm-anim:\s*sa-rm-out/.test(r.body)));
  // Toasts: the fade stays on --dur-fast, the travel goes.
  const toast = rules().find((r) => IN_REDUCED(r) && r.selector === 'html[data-motion="reduced"] .sa-toast');
  assert.ok(toast && /transform:\s*none !important/.test(toast.body) && /transition-duration:\s*var\(--dur-fast\) !important/.test(toast.body));
});

test('every surface the glass pilot drives fades with the pilot off, and is never faded twice with it on', () => {
  const { all } = pilotLeaves();
  assert.ok(all.includes('#acctmenu') && all.includes('.ctnt-menu'), 'the pilot lists are read, not empty');
  const missing = [];
  for (const leaf of all) {
    if (PILOT_WRAPPERS[leaf]) continue;
    const part = lastCompound(leaf);
    for (const [name, ctx] of [['Reduced', IN_REDUCED], ['Reduce Motion', IN_RM]]) {
      if (!coveredIn((r) => ctx(r) && gated(r), { part, by: 'animation' })) missing.push(`${name}: ${leaf}`);
    }
  }
  assert.deepEqual(missing, [], 'pilot surfaces need a pilot-gated fade twin (the chrome menus have no keyframe for the scan to see)');
  for (const x of Object.keys(PILOT_WRAPPERS)) assert.ok(all.includes(x), `${x} is still a pilot scrim to exempt`);
  // Never fade a pilot surface twice: no ungated fade twin names one.
  const twice = [];
  for (const r of rules().filter((x) => (IN_REDUCED(x) || IN_RM(x)) && /sa-rm-(in|hold)/.test(x.body))) {
    if (gated(r)) continue;
    for (const raw of splitList(r.selector)) {
      const part = raw.replace(/^(:root|html\[data-motion="reduced"\])\s+/, '');
      if (isPilot(part)) twice.push(part);
    }
  }
  assert.deepEqual(twice, [], 'these pilot surfaces fade even while the pilot drives them');
});

test('the pilot fade plan runs the fast speed, read from the document', () => {
  const fadeFn = PILOT_SRC.match(/function fadeMs\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fadeFn && /'--dur-fast'/.test(fadeFn[0]) && /return 120;/.test(fadeFn[0]), 'fadeMs reads --dur-fast, 120 if unread');
  const fadeBranches = [...PILOT_SRC.matchAll(/if \(mode === 'fade'\) \{[\s\S]*?\n {2}\}/g)].map((m) => m[0]);
  assert.ok(fadeBranches.length >= 2, 'enter() and the exit ghost have fade branches');
  for (const b of fadeBranches) {
    assert.match(b, /fadeMs\(\)/);
    assert.doesNotMatch(b, /\b150\b|FADE_IN_MS|EXIT_MS/);
  }
  assert.match(PILOT_SRC, /mode === 'fade' \? fadeMs\(\) : 260/, 'the scrim fades on the fast speed');
  // The full plan is untouched (R34): the gel, 540 ms, the 150 ms layer fade.
  assert.match(PILOT_SRC, /const GEL_MS = 540;/);
  assert.match(PILOT_SRC, /const FADE_IN_MS = 150;/);
});

// A speed is one of the five. A partial that multiplies or divides a --dur*
// token inside calc() makes a sixth; a sum of the five (a start, a delay) is
// fine (R28). Each exception carries its reason.
const CALC_EXCEPTIONS = {
  '20-settings.css|calc(var(--dur-chart) * 2.5)': 'sn-landed: a 1.5 s landing highlight that holds, not a move',
  '23-drop.css|calc(var(--i, 0) * var(--dur-micro) / 2)': 'a per-row stagger delay (index × step), not a duration',
};
function calcsIn(css) {
  const out = [];
  let i = css.indexOf('calc(');
  while (i !== -1) {
    let depth = 0; let j = i + 4;
    for (; j < css.length; j += 1) {
      if (css[j] === '(') depth += 1;
      if (css[j] === ')') { depth -= 1; if (depth === 0) break; }
    }
    out.push(css.slice(i, j + 1).replace(/\s+/g, ' '));
    i = css.indexOf('calc(', j);
  }
  return out;
}
// Task 13 (K10): the toast's countdown line is the one animation whose
// duration is not one of the five speeds. It reports the time left over the
// toast's own duration (--toast-ms, written inline on each toast, never
// declared in a partial), so it is a hold, kind (c), like PRESENT_HOLDS: not a
// speed. Recorded here by file and name, each with its reason.
const COUNTDOWN_HOLDS = {
  '13-kit-toast.css|--toast-ms': 'the toast countdown line: the time left on that toast, not a move between states',
};
test('the one duration that is not a speed is the toast countdown, used once, never looping', () => {
  const uses = [];
  for (const f of partialNames()) if (/var\(--toast-ms\)/.test(read(f))) uses.push(`${f}|--toast-ms`);
  assert.deepEqual(uses, Object.keys(COUNTDOWN_HOLDS));
  const using = rules().filter((r) => /var\(--toast-ms\)/.test(r.body));
  assert.equal(using.length, 1, 'one rule runs the line');
  assert.match(using[0].body, /animation:\s*kit-toast-drain var\(--toast-ms\) linear forwards/);
  assert.doesNotMatch(using[0].body, /infinite|alternate|iteration-count/);
  assert.doesNotMatch(allPartials(), /--toast-ms\s*:/, 'never declared as a token');
});

test('no partial multiplies or divides a speed into a new one', () => {
  const found = [];
  for (const f of partialNames()) {
    for (const c of calcsIn(read(f))) {
      if (!/var\(--dur[\w-]*\)/.test(c)) continue;
      if (!/[*/]/.test(c)) continue;
      found.push(`${f}|${c}`);
    }
  }
  const unexplained = found.filter((k) => !CALC_EXCEPTIONS[k]);
  assert.deepEqual(unexplained, [], 'use one of the five speeds (or a sum of them) instead');
  for (const k of Object.keys(CALC_EXCEPTIONS)) assert.ok(found.includes(k), `${k} is still there to except`);
});

test('Reduced takes the Reduce Motion plan for JS-driven motion (fade, no travel)', async () => {
  const vt = await import(path.join(ROOT, 'renderer', 'social', 'core', 'view-transitions.js'));
  const env = (motion, reduce = false) => ({ env: {
    document: { documentElement: { dataset: { motion } } },
    matchMedia: () => ({ matches: reduce }),
  } });
  assert.deepEqual(vt.motionAllowed(env('reduced')), { kind: 'fade' });
  assert.deepEqual(vt.motionAllowed(env('standard')), { kind: 'full' });
  assert.deepEqual(vt.motionAllowed(env('standard', true)), { kind: 'fade' });
  assert.deepEqual(vt.motionAllowed(env('instant', true)), { kind: 'none' });
});

test('macOS Reduce Motion leaves 120 ms fades at every setting and nothing travels or scales', () => {
  const rm = rules().filter((r) => /prefers-reduced-motion:\s*reduce/.test(r.media));
  const tokens = rm.filter((r) => selectorsOf(r).includes('html[data-motion]'));
  const set = (name) => tokens.flatMap((r) => decls(r.body)).filter(([k]) => k === name).map(([, v]) => v).pop();
  assert.equal(toMs(set('--dur-fast')), 120, 'the fade speed is 120 ms whatever the setting');
  assert.equal(set('--scale-press'), '1');
  assert.equal(set('--motion-distance'), '0');
  const kill = rm.find((r) => selectorsOf(r).includes('*'));
  assert.ok(kill, 'the universal kill layer is still there');
  assert.match(kill.body, /transition-duration:\s*0\.001ms\s*!important/);
});

test('every motion setting defines all five and nothing else that is a duration', () => {
  for (const id of ['calm', 'standard', 'flowing', 'instant', 'reduced']) assert.deepEqual(durTokensSetBy(`html[data-motion="${id}"]`), FIVE, id);
});

test('no curve a setting or :root sets overshoots, except --spring-press', () => {
  for (const sel of [':root', ...IDS.map((id) => `html[data-motion="${id}"]`)]) {
    for (const r of blocksFor(sel)) {
      for (const [k, v] of decls(r.body)) {
        if (k === '--spring-press' || !/^--(ease|spring)/.test(k)) continue;
        assert.ok(!overshoots(v), `${sel} ${k}: ${v}`);
      }
    }
  }
});

test('no block is keyed on the retired value lively', () => assert.doesNotMatch(allPartials(), /data-motion="lively"/));

test('the liveliness stops are the five stored values, slowest to liveliest', async () => {
  await load();
  assert.deepEqual(kit.LIVELINESS_STOPS.map((s) => s.id), ['instant', 'reduced', 'calm', 'standard', 'flowing']);
  assert.deepEqual(kit.LIVELINESS_STOPS.map((s) => s.label), ['Instant', 'Fades only', 'Calm', 'Standard', 'Flowing']);
  assert.ok(Object.isFrozen(kit.LIVELINESS_STOPS));
  assert.equal(motionIdAt(-3), 'instant', 'an index below the track clamps to the first stop');
  assert.equal(motionIdAt(99), 'flowing', 'an index past the track clamps to the last stop');
});

test('every stored value lands on a stop, including old and unknown ones', async () => {
  await load();
  for (const id of ['calm', 'standard', 'flowing', 'instant', 'reduced']) assert.equal(motionIdAt(stopIndexFor(id)), id);
  assert.equal(motionIdAt(stopIndexFor(normalizeMotionId('lively'))), 'flowing');
  assert.equal(motionIdAt(stopIndexFor(normalizeMotionId('nonsense'))), 'standard');
});

test('liveliness.js is a pure kit module', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'components', 'kit', 'liveliness.js'), 'utf8');
  for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] || m[2];
    assert.ok(spec.startsWith('./') || /lib\/passport-format\.js$/.test(spec), `imports ${spec}`);
  }
  assert.doesNotMatch(src, /window\.api|core\/events/);
});

test('no overshoot curve is used on a card, panel, chart or dialog', () => {
  // switch__k is the BEM knob of a toggle switch (.ah-switch__k). A bare
  // `switch` would also admit the view switch (.cnx-vswitch, #vswitch) and the
  // artist switcher (.artist-switch…), which are not thumbs.
  const THUMB_OR_PRESS = /toggle|thumb|switch__k\b|is-pressed/;
  // The press RELEASE rule, by name. `:active` inside :not() is not a press,
  // so it may not pass on that alone.
  const RELEASE = '[data-pressing="0"]:not(:active)';
  const allowed = (sel) => THUMB_OR_PRESS.test(sel) || sel === RELEASE
    || /:active\b/.test(sel.replace(/:not\([^)]*\)/g, ''));
  for (const notThumb of ['.cnx-vswitch', '#vswitch', '.artist-switch--dd', '.artist-switch-empty--enter', '.ah-switch__t', '.cz-switch',
    '.panel:not(:active)']) {
    assert.ok(!allowed(notThumb), `${notThumb} is not a toggle thumb or a pressed control`);
  }
  assert.ok(allowed('.ah-switch input:checked + .ah-switch__t .ah-switch__k'));
  assert.deepEqual(rulesUsing('--spring').filter((sel) => !allowed(sel)), []);
  assert.ok(rulesUsing('--spring').includes(RELEASE), 'the press release springs');
  // Both toggle thumbs do spring.
  for (const thumb of ['.toggle .knob', '.ah-switch__k']) {
    assert.ok(rulesUsing('--spring').some((sel) => sel.includes(thumb)), `${thumb} springs`);
  }
});
