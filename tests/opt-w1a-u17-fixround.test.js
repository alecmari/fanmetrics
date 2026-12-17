'use strict';

// optimize-16 w1a · unit 1.7 (u17-motion) — FIX ROUND (2026-09-25).
//
// Invariants for the verifier's findings that live in this unit's CSS and
// materialize.js (the JS behaviour half is in opt-w1a-u17-materialize.test.js):
//   1. press scope: rows/cards rendered as buttons never compress — every
//      unmarked :active scale in the app is retired by ONE rule keyed on
//      materialize.js's [data-pressing] mark;
//   2. menus open on --dur-fast (1.9 F3): the interim .sa-dd-menu entrance is
//      the §3.2 materialise (scale from --mat-scale-from on --ease-enter,
//      layers over the first 40%, no translate) and stands down for [data-mat];
//   3. Reduce Motion: 120ms opacity fades replace the cut on summoned surfaces,
//      entrances, departures and toasts, through a registered property that
//      the 00-base.css opacity pin cannot beat;
//   4. toasts: smooth in, 150ms out (96-glass.css's .lg shorthand had removed
//      their transitions);
//   5. a press is released only when the WINDOW blurs, never an element.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const SHELL = strip(read('renderer/social/styles/25-shell-motion.css'));
const BASE = strip(read('renderer/social/styles/00-base.css'));
const MAT = read('renderer/social/components/materialize.js');

function rule(css, selectorRe) {
  const m = new RegExp(`${selectorRe}\\s*\\{([^}]*)\\}`).exec(css);
  return m ? m[1] : null;
}

test('fix · one press signal: any interactive :active without [data-pressing] never scales', () => {
  const m = /:root :is\(([^)]*)\):active:not\(\[data-pressing\]\)\s*\{\s*transform:\s*none;\s*\}/.exec(SHELL);
  assert.ok(m, 'the retirement rule exists');
  for (const sel of ['#tabs .tab', 'button', '[role="button"]', 'a', 'summary', '[tabindex]', '.chip', '.rail-pill', '.fbar-pill']) {
    assert.ok(m[1].split(',').map((x) => x.trim()).includes(sel), `${sel} is covered`);
  }
  // The #tabs .tab argument is what lends the list id specificity (beats 05-,
  // 11-, 26- and 00-base class-level :active rules without !important).
  assert.match(m[1], /#tabs \.tab/);
});

test('fix · the interim dropdown entrance is the §3.2 materialise and yields to materialize.js', () => {
  const body = rule(SHELL, ':root \\.sa-select-wrap\\.sa-dd-open \\.sa-dd-menu:not\\(\\[data-mat\\]\\),\\s*:root \\.sa-dd-menu\\.is-portaled:not\\(\\[data-mat\\]\\)');
  assert.ok(body, 'the interim rule exists, scoped to menus materialize.js does not drive');
  // 1.9 F3: a menu grows in --dur-fast on --ease-enter (no spring on a panel).
  assert.match(body, /sa-mat-grow var\(--dur-fast\) var\(--ease-enter\) both/);
  // 1.9 F3 live-check fix: no derived speeds; the layers fade on the micro speed.
  assert.match(body, /sa-mat-layers var\(--dur-micro\) var\(--ease-fade\) both/);
  assert.match(SHELL, /@keyframes sa-mat-grow \{ from \{ transform: scale\(var\(--mat-scale-from\)\); \} to \{ transform: none; \} \}/);
  assert.equal(/translate/i.test(SHELL.slice(SHELL.indexOf('@keyframes sa-mat-grow'), SHELL.indexOf('@keyframes sa-mat-layers') + 80)), false, 'no translate');
  assert.match(SHELL, /:root \.sa-dd-menu\.is-portaled\[data-mat\]\s*\{\s*animation:\s*none;/);
  assert.match(BASE, /--mat-scale-from:\s*0\.92;/);
  assert.match(BASE, /--ease-fade:\s*linear;/);
  assert.match(MAT, /scale: 0\.92,/, 'materialize.js grows from the same 92%');
});

test('fix · the palette scrim dims with the palette\'s layers (1.9 F3: on the fast speed, not a fraction of one)', () => {
  assert.match(SHELL, /:root \.pal-overlay\s*\{\s*animation-duration:\s*var\(--dur-fast\);/);
});

test('fix · Reduce Motion: a registered-property fade the 00-base pin cannot beat', () => {
  assert.match(SHELL, /@property --sa-rm-o \{\s*syntax: '<number>';\s*inherits: false;\s*initial-value: 1;\s*\}/);
  assert.match(SHELL, /@keyframes sa-rm-in\s*\{ from \{ --sa-rm-o: 0; \} to \{ --sa-rm-o: 1; \} \}/);
  assert.match(SHELL, /@keyframes sa-rm-out\s*\{ from \{ --sa-rm-o: 1; \} to \{ --sa-rm-o: 0; \} \}/);
  const media = SHELL.slice(SHELL.indexOf('@media (prefers-reduced-motion: reduce)', SHELL.indexOf('@property --sa-rm-o')));
  assert.ok(media.length > 0);
  // 2026-09-25 optimize-16 w1ai-b: the direction is read from --sa-rm-anim
  // (registered, not inherited, initial sa-rm-in), so an .is-closing surface
  // fades OUT without a specificity fight with the arrival list.
  // 1.9 F3 live-check fix: the arrivals split into a pilot-free block and a
  // block that stands down while the glass pilot drives its surfaces; read both.
  const blocks = [...media.matchAll(/:root(?::not\(\[data-glass-pilot="on"\]\))? :is\(([\s\S]*?)\)\s*\{\s*opacity: var\(--sa-rm-o\) !important;\s*transform: none !important;\s*animation-name: var\(--sa-rm-anim, sa-rm-in\) !important;\s*animation-duration: var\(--dur-fast\) !important;/g)];
  assert.ok(blocks.length >= 2, 'arrivals fade in over --dur-fast (1.9 F3: 120ms under Reduce Motion)');
  const arrivals = [null, blocks.map((b) => b[1]).join(',')];
  for (const s of ['.sa-dd-menu.is-portaled:not([data-mat])', '.modal-overlay', '.drawer', '.drawer-backdrop', '.pal-overlay',
    '#sa-route.view-enter:not([data-vt-entrance])', '[data-nav="fresh"] .empty-state']) {
    assert.ok(arrivals[1].includes(s), `${s} fades instead of cutting`);
  }
  assert.match(SHELL, /@property --sa-rm-anim \{\s*syntax: '<custom-ident>';\s*inherits: false;\s*initial-value: sa-rm-in;\s*\}/);
  assert.match(media, /\.drawer\.is-closing, \.drawer-backdrop\.is-closing, \.modal-overlay\.is-closing \{\s*--sa-rm-anim: sa-rm-out;/,
    'departures fade out, and their animationend arrives after the fade');
  assert.match(media, /:root \.sa-toast\s*\{\s*transform: none !important;\s*transition-property: opacity !important;\s*transition-duration: var\(--dur-fast\) !important;/,
    'toasts fade over --dur-fast with no travel');
  assert.match(media, /:root :is\(\.modal, \.sa-dd-menu, \.toast, \.activity-panel, \.drawer, #pop, \.pop\)\[data-mat\]:not\(\.lg\)\s*\{\s*opacity: var\(--mat-op, 1\) !important;/,
    'a non-glass surface materialize.js fades is not cut by the pin');
  // The pin being beaten is real: 00-base.css still pins these surfaces.
  assert.match(BASE, /\.view-enter, \.modal, \.sa-dd-menu, \.toast, \.activity-panel,[\s\S]*?opacity: 1 !important;/);
});

test('fix · toasts: in on --dur-slow, out on --dur-fast, the glass shadow transition kept', () => {
  const inRule = rule(SHELL, ':root \\.sa-toast\\.lg');
  assert.ok(inRule);
  // 1.9 F3: toast enter is --dur-slow on --ease-enter; exit --dur-fast.
  // 1.9 F3 live-check fix: the layers fade on the fast speed (was --dur-slow × 0.4).
  assert.match(inRule, /opacity var\(--dur-fast\) var\(--ease-fade\)/);
  assert.match(inRule, /transform var\(--dur-slow\) var\(--ease-enter\)/);
  assert.match(inRule, /box-shadow var\(--dur\) var\(--ease\)/);
  const outRule = rule(SHELL, ':root \\.sa-toast\\.lg\\.is-out');
  assert.ok(outRule);
  assert.match(outRule, /opacity var\(--dur-fast\) var\(--ease-exit\)/);
});

test('fix · the dropdown outline fades with the layers', () => {
  assert.match(SHELL, /\.sa-dd-menu\.lg\[data-mat-fade\]\s*\{\s*border-color:\s*color-mix\(in oklab, var\(--rule\) calc\(var\(--mat-o, 1\) \* 100%\), transparent\);/);
});

test('fix · materialize.js: the shadow never outlives the layers; the press is released by a WINDOW blur only', () => {
  assert.match(MAT, /const shadowCss = f\.shadow \* f\.opacity;/);
  assert.match(MAT, /s\.style\.setProperty\('--g-ctx-shadow', shadowCss\.toFixed\(5\)\);/);
  assert.equal(/document\.addEventListener\('blur'/.test(MAT), false, 'no capture-phase document blur (it fires for every element)');
  assert.match(MAT, /window\.addEventListener\('blur', \(e\) => \{ if \(!e \|\| e\.target === window\) pressUp\(\); \}\);/);
});

test('fix · Reduce Motion fade speed: 120ms (--dur-fast) in every setting; no per-component indicator token', () => {
  // 1.9 F3: --dur-rm-indicator (declared, never read) is retired; the Reduce
  // Motion fade is --dur-fast, which 00-skins.css holds at 120ms under
  // prefers-reduced-motion whatever the setting (Instant included).
  const SKINS = strip(read('renderer/social/styles/00-skins.css'));
  assert.doesNotMatch(BASE + SKINS, /--dur-rm-indicator/);
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(SKINS);
  assert.ok(rm);
  assert.match(rm[1], /html\[data-motion\]\s*\{[^}]*--dur-fast:\s*120ms;/);
});
