'use strict';

// optimize-16 w1a · unit 1.7 (u17-motion) — DESIGN-1.6 §3.3 "Never", for the
// files this unit owns, plus the press scope of §3.2 in 25-shell-motion.css.
//
//   · numbers never count up: the lens readout rolls (1.9 F3: --dur-chart);
//   · route changes never translate: --dist-route-enter is 0 everywhere;
//   · no looping or pulsing motion in the motion partials;
//   · no chart path morphs: the view-transition CSS names only art + title;
//   · press is buttons + glass capsule items; structure is fill-only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const BASE = strip(read('renderer/social/styles/00-base.css'));
const SKINS = strip(read('renderer/social/styles/00-skins.css'));
const SHELL = strip(read('renderer/social/styles/25-shell-motion.css'));
const VT = strip(read('renderer/social/styles/25-view-transitions.css'));

function rootDecl(token) {
  const start = BASE.indexOf(':root {');
  const body = BASE.slice(start, BASE.indexOf('\n}', start));
  const m = new RegExp(`${token}\\s*:\\s*([^;]+);`).exec(body);
  return m ? m[1].trim() : null;
}
function profileDecl(id, token) {
  let v = null;
  for (const m of SKINS.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!m[1].split(',').map((x) => x.trim()).includes(`html[data-motion="${id}"]`)) continue;
    const d = new RegExp(`${token}\\s*:\\s*([^;]+);`).exec(m[2]);
    if (d) v = d[1].trim();
  }
  return v;
}
const PROFILES = ['calm', 'standard', 'flowing', 'instant', 'lively'];
const resolve = (id, token) => profileDecl(id, token) ?? rootDecl(token);

// 1.9 Plan B F3 (fix round): --dur-odometer (0s in every shipped setting) is
// retired, and the lens readout does not animate at any setting: the lens
// follows the pointer with no delay. The licensed data-readopt hook stays,
// held still (animation: none), for the later rolling-numbers task.
test('u17 never · numbers never count up: the lens readout does not animate at any setting', () => {
  const LENS = strip(read('renderer/social/styles/10-lens.css'));
  assert.equal(rootDecl('--dur-odometer'), null, '--dur-odometer is retired');
  assert.match(LENS, /\.lens-value\[data-readopt\]\s*\{\s*animation:\s*none;\s*\}/);
  assert.doesNotMatch(LENS, /@keyframes lens-odometer/, 'no roll keyframe');
  assert.doesNotMatch(LENS, /\.lens-value[^{]*\{[^}]*\b(?:transition|animation)\s*:\s*(?!none\b)\S/, 'nothing on the readout moves');
});

test('u17 never · a route change never translates: --dist-route-enter is 0 in every profile', () => {
  for (const p of PROFILES) assert.equal(parseFloat(resolve(p, '--dist-route-enter')), 0, `${p} route distance`);
  // 1.9 F3: the incoming screen fades in over --dur (route change).
  assert.equal(rootDecl('--dur-route-enter'), null, '--dur-route-enter is retired');
  assert.match(BASE, /\.view-enter\s*\{\s*animation:\s*viewin var\(--dur\) var\(--ease-enter\) both;/);
});

test('u17 never · no looping or pulsing motion in the motion partials', () => {
  for (const [name, css] of [['25-shell-motion.css', SHELL], ['25-view-transitions.css', VT]]) {
    assert.equal(/\binfinite\b/.test(css), false, `${name}: nothing loops`);
  }
});

// Fix round 2026-09-25: scan EVERY partial, not only the two 25-* files. Each
// infinite animation must be (a) indeterminate progress — work of unknown
// length, a system affordance — or (b) neutralised by 25-shell-motion.css's
// "NO PULSING FLAGS" rule, or (c) one of the 97-backdrop.css field loops that
// unit 1.6 retires with the static #ambient (listed by name so the set cannot
// grow). Anything else fails.
const PROGRESS = new Set(['spin', 'boot-slide', 'eq-bounce']);
const BACKDROP_16 = new Set(['bd-field-orbit', 'bd-field-counterflow', 'bd-aurora-lift', 'bd-aurora-tide',
  'bd-paper-breathe', 'bd-ink-depth', 'bd-ink-pulse']);
test('u17 never · every infinite loop in every partial is progress, neutralised, or unit 1.6\'s backdrop', () => {
  const dir = path.join(ROOT, 'renderer/social/styles');
  const killed = new Set();
  for (const m of SHELL.matchAll(/([^{}]+)\{\s*animation:\s*none;\s*\}/g)) {
    for (const sel of m[1].split(',')) killed.add(sel.trim().replace(/^:root\s+/, ''));
  }
  const offenders = [];
  const backdrop = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.css'))) {
    const css = strip(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/\binfinite\b/.test(m[2])) continue;
      const name = (/animation(?:-name)?\s*:\s*([\w-]+)/.exec(m[2]) || [])[1] || '?';
      if (PROGRESS.has(name)) continue;
      if (f === '97-backdrop.css') { backdrop.push(name); continue; }
      const sels = m[1].split(',').map((x) => x.trim());
      const open = sels.filter((x) => !killed.has(x));
      if (open.length) offenders.push(`${f}: ${name} on ${open.join(', ')}`);
    }
  }
  assert.deepEqual(offenders, [], 'every pulsing flag is neutralised');
  for (const n of backdrop) assert.ok(BACKDROP_16.has(n) || n === '?', `97-backdrop.css loop ${n} is a known unit 1.6 item`);
  // 1.9 Plan A: the post drawer's warn dot went with the drawer (unreachable, removed).
  assert.ok(killed.has('.activity-live-dot'), '.activity-live-dot does not pulse');
});

test('u17 never · no chart path morphs: only artwork and title are ever named', () => {
  const src = read('renderer/social/core/view-transitions.js');
  assert.match(src, /const PARTS = Object\.freeze\(\['art', 'title'\]\);/);
  assert.equal(/sparkline|chart|path/i.test((VT.match(/view-transition-(?:group|old|new)\(([^)]*)\)/g) || []).join(' ')), false);
});

test('u17 never · press scope: brightness step + scale on marked controls, structure is fill-only', () => {
  // The step is a step: filter is set on the held state and never transitioned.
  assert.match(SHELL, /\[data-pressing="1"\]\s*\{\s*filter:\s*brightness\(var\(--press-brightness, 1\.14\)\);/);
  const transitions = SHELL.match(/transition\s*:[^;]+;/g) || [];
  for (const t of transitions) assert.equal(/\bfilter\b/.test(t), false, `no filter transition: ${t}`);
  // The contact glow is scoped to glass capsules and fades over the press
  // return's speed (1.9 F3: --dur-slow, a fade, so no spring curve).
  assert.match(SHELL, /\.cpill \[data-pressing="0"\]::after\s*\{\s*opacity:\s*0;\s*transition:\s*opacity var\(--dur-slow\) var\(--ease-standard\)/);
  assert.match(SHELL, /radial-gradient\(60% 60% at var\(--press-x, 50%\) var\(--press-y, 50%\)/);
  assert.match(SHELL, /rgb\(255 255 255 \/ 0\.18\)/, 'dark glow 18%');
  assert.match(SHELL, /rgb\(255 255 255 \/ 0\.35\)/, 'light glow 35%');
  // Sidebar rows, segmented controls, tabs and chart legends never scale.
  const m = /:root :is\(([^)]*(?:\([^)]*\)[^)]*)*)\):active\s*\{\s*transform:\s*none;/.exec(SHELL);
  assert.ok(m, 'the structure exclusion rule exists');
  for (const sel of ['#tabs .tab', '.seg button', '.seg-btn', '[role="tab"]', '.chart-legend-item', '.menurow']) {
    assert.ok(m[1].includes(sel), `${sel} is fill-only`);
  }
});

