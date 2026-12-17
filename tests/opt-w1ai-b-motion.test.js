'use strict';

// opt-w1ai-b-motion — optimize-16 wave 1a integrator B (2026-09-25), the
// verifier issues on unit 1.7 (DESIGN-1.6 §3):
//   · Reduce Motion departures really fade out (the arrival rule's #sa-route
//     argument out-specified the old departure rule);
//   · the drawer close under Reduce Motion is a 150ms fade, not a cut;
//   · a stored `lively` is Flowing everywhere (profile, legacy vars, skins);
//   · menus go through materialize.js (grow on snappy, 150ms opacity close);
//   · the palette closes on the 150ms family fade; sheets open on the sheet
//     spring;
//   · pressKind has no dead #wscap branch.
// Real-Chrome timing under emulated Reduce Motion: SP/builds/w1ai-b/motion-probe.cjs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = path.resolve(__dirname, '..', 'renderer', 'social');
const read = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

test('Reduce Motion: departures pick sa-rm-out through a non-inherited property, no specificity fight', () => {
  const css = strip(read('styles/25-shell-motion.css'));
  assert.match(css, /@property --sa-rm-anim \{\s*syntax: '<custom-ident>';\s*inherits: false;\s*initial-value: sa-rm-in;\s*\}/);
  const media = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('@property --sa-rm-o')));
  assert.match(media, /animation-name: var\(--sa-rm-anim, sa-rm-in\) !important;/);
  assert.match(media, /\.drawer\.is-closing, \.drawer-backdrop\.is-closing, \.modal-overlay\.is-closing \{\s*--sa-rm-anim: sa-rm-out;\s*\}/);
  assert.doesNotMatch(media, /animation-name: sa-rm-out !important/, 'the losing (0,3,0) rule is gone');
});

// 1.9 Plan A: core/drawer-exit.js went with the unreachable post drawer, so
// its three source assertions were removed; the shared token pins stay.
// 1.9 Plan B F3 (ruling R25): --dur-rm-fade is retired. The Reduce Motion
// fade is --dur-fast, held at 120ms under prefers-reduced-motion in EVERY
// setting — macOS Reduce Motion wins over Instant too and leaves fades only.
test('Reduce Motion fade speed: --dur-fast at 120ms in every setting, Instant included', () => {
  assert.doesNotMatch(read('styles/00-base.css'), /--dur-rm-fade/);
  const skins = strip(read('styles/00-skins.css'));
  const rm = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(skins);
  assert.ok(rm);
  assert.match(rm[1], /:root,\s*html\[data-motion\]\s*\{[^}]*--dur-fast:\s*120ms;/);
  assert.ok(skins.lastIndexOf('@media (prefers-reduced-motion: reduce)') > skins.lastIndexOf('html[data-motion="instant"]'),
    'later than the Instant block, so it wins at equal specificity');
});

// 1.9 Plan B F3: one definition per setting. appearance-vars.js writes no
// motion token and there is no lively block; profile.js turns a stored
// lively into flowing, whose 00-skins.css block is the whole definition.
test('a stored lively is Flowing: profile canonicalises it and the Flowing block is the one definition', async () => {
  const profile = await import(path.join(R, 'profile.js'));
  assert.equal(profile.normalizeMotionId('lively'), 'flowing');
  const vars = read('screens/settings/appearance-vars.js');
  assert.match(vars, /function motionVars\(_motionId\) \{\s*return \{\};\s*\}/, 'no inline motion');
  const skins = strip(read('styles/00-skins.css'));
  assert.doesNotMatch(skins, /data-motion="lively"/);
  const flowing = /html\[data-motion="flowing"\] \{([^}]*)\}/.exec(skins)[1];
  assert.match(flowing, /--dur: 216ms;/);
  assert.match(flowing, /--dur-slow: 336ms;/);
});

test('menus materialise: dropdown.js grows from its trigger and closes on the --dur-fast fade', () => {
  const src = read('components/dropdown.js');
  assert.match(src, /import \{ materializeOpen, materializeClose, interrupt as materializeInterrupt \} from '\.\/materialize\.js';/);
  assert.match(src, /materializeOpen\(menu, _getBtn\(wrap\)\);/);
  assert.match(src, /materializeClose\(leaving\.menu, _getBtn\(wrap\), \(\) => \{/);
  assert.doesNotMatch(src, /_materializeIn|MATERIALIZE_MS|_rampTimer/, 'the old 220ms displacement ramp is gone');
  const css = strip(read('styles/25-shell-motion.css'));
  assert.match(css, /:root \.sa-select-wrap\.sa-dd-open \.sa-dd-menu\[data-mat\],\s*:root \.sa-dd-menu\.is-portaled\[data-mat\] \{\s*animation: none;/,
    'no CSS keyframe runs against materialize.js\'s frames');
  // 1.9 F3: --dur-overlay-close is retired; a close defaults to --dur-fast.
  assert.match(read('components/materialize.js'), /o\.durVar \|\| '--dur-fast'/);
  assert.match(read('styles/00-base.css'), /--dur-fast: 0\.12s;/);
});

test('the palette closes on the family fade; the activity panel and the ? sheet open on the sheet spring', () => {
  const app = read('app.js');
  assert.doesNotMatch(app, /closeDurVar: '--dur-pal-close'/);
  assert.match(app, /damping: s\.key === 'palette' \? DAMPING\.SETTLE : DAMPING\.CRITICAL,\s*\n(?:\s*\/\/[^\n]*\n)*\s*spring: s\.key === 'palette' \? 'smooth' : 'sheet',/);
  assert.doesNotMatch(strip(read('styles/00-base.css')), /--dur-pal-close:/, 'the retired token is gone');
  const mat = read('components/materialize.js');
  assert.match(mat, /spring: 'snappy' \(default\) \| 'smooth' \(the palette; also DAMPING\.SETTLE\) \|\s*\n \* 'sheet' \(sheets\)/);
});

test('pressKind: no dead #wscap branch (it lives inside #sidebar, which is fill-only)', () => {
  const mat = read('components/materialize.js');
  assert.doesNotMatch(mat, /el\.closest\('#wscap'\)/);
  assert.match(mat, /capsule = el\.closest\('\.cpill'\);/);
});
