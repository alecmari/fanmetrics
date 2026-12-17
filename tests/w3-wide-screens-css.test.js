'use strict';

// tests/w3-wide-screens-css.test.js — 1.6 W3, "wide screens add content, not
// bigger boxes" (owner 2026-09-25: the boss's 32" display, 2560–3840 CSS px;
// checklist B8). Structural guards on the CSS source partials AND the built
// bundle (so a forgotten `npm run build:css` is caught too):
//   1. Today's wide arrangement is a CONTAINER query on the Today container
//      (`.board-page`, named `today`), never a viewport query, at 2300px+;
//   2. the Today page cap ladder and pack.js's colsNow() agree, rung for rung;
//   3. the dashboards changed here carry no fixed page cap past their wide
//      breakpoint (Audience: none; Status: lifted at 2400px+), and the one
//      that stays (Today) is documented as N whole columns;
//   4. the Audience tile spark is constrained to its tile (the 1280 overflow).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const S = (f) => fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', f), 'utf8');
const BUNDLE = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles.css'), 'utf8');
const TODAY = S('20-today.css');
const BRIEF = S('22-today-brief.css');
const AUD = S('22-explore-aud.css');
const STA = S('20-status.css');
const VIEW = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'screens', 'today', 'view.js'), 'utf8');

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
function ruleBody(css, selector) {
  const src = strip(css);
  const i = src.indexOf(selector + ' {');
  assert.ok(i >= 0, 'rule not found: ' + selector);
  return src.slice(i, src.indexOf('}', i));
}
function containerBlock(css, prelude) {
  const src = strip(css);
  const i = src.indexOf(prelude);
  assert.ok(i >= 0, 'block not found: ' + prelude);
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error('unbalanced block: ' + prelude);
}

test('W3 · Today is a named size container and the brief is wrapped for the wide grid', () => {
  const page = ruleBody(TODAY, '.board-page');
  assert.match(page, /container:\s*today\s*\/\s*inline-size/, '.board-page is the `today` container');
  assert.match(page, /width:\s*100%/, 'the container fills its cap (inline-size containment)');
  assert.doesNotMatch(VIEW, /tb-brief/, 'Task 13: the brief band is gone, so view.js wraps nothing in .tb-brief');
});

test('W3 · Today has no brief wide layout left (Task 13): the board alone scales with the cap ladder', () => {
  const css = strip(BRIEF);
  assert.ok(!/@container today \(min-width: (2300|2900)px\)/.test(css), 'the band\u2019s wide container queries left with the band');
  assert.ok(!/\.tb-brief|\.tb-changed|\.tb-card-grid/.test(css), 'no rule for the removed band classes');
  assert.ok(!/@media[^{]*min-width:\s*2[0-9]{3}px[^{]*\{[^}]*tb-/.test(css), 'no viewport query drives a brief layout');
});

test('W3 · Today page cap ladder = whole columns, mirrored by pack.js colsNow()', async () => {
  const caps = [...strip(TODAY).matchAll(/@media \(min-width: (\d+)px\) \{ \.board-page \{ max-width: ([\d.]+)px; \} \}/g)]
    .map((m) => ({ vw: Number(m[1]), cap: Number(m[2]) }));
  assert.deepEqual(caps.map((c) => c.vw), [1800, 2800, 3400]);
  const { colsNow, COL_IDEAL, COL_GAP, COL_MAX } = await import(
    pathToFileURL(path.join(ROOT, 'renderer', 'social', 'screens', 'today', 'pack.js')).href);
  assert.equal(COL_MAX, 10);
  for (const { vw, cap } of caps) {
    const n = colsNow(vw, 100000);
    assert.equal(Math.round(n * COL_IDEAL + (n - 1) * COL_GAP), Math.round(cap),
      `cap at ${vw}px is ${n} whole columns`);
  }
  assert.equal(colsNow(2560, 100000), 6, '2560 keeps its 6-column board');
  assert.equal(colsNow(3440, 100000), 10);
  assert.equal(colsNow(3440, 1600), 6, 'a narrower board (Journal open) still clamps down by twos');
});

test('W3 · dashboards grow columns: no fixed page cap on Audience; Status lifts its cap at 2400px+', () => {
  assert.match(ruleBody(AUD, '.aud'), /max-width:\s*none/, 'Audience has no page cap');
  assert.ok(!/\.aud \{[^}]*max-width:\s*2400px/.test(strip(BUNDLE)), 'bundle no longer caps Audience at 2400px');
  const aud = containerBlock(AUD, '@container aud (min-width: 2900px)');
  assert.match(aud, /aud-who-charts\s*\{[^}]*repeat\(2,/, 'Who’s charts go side by side at 2900+');
  const sta = containerBlock(STA, '@container sta-page (min-width: 2400px)');
  assert.match(sta, /\.sta-wrap\s*\{\s*max-width:\s*none/, 'Status cap lifts');
  assert.match(sta, /\.sta-list\s*\{[^}]*repeat\(2,/, 'Status rows run in two columns');
  assert.match(STA, /1440px = the rows' comfortable line/, 'the remaining 1440px cap is documented');
});

test('W3 · Audience spark is constrained to its tile (1280 sideways-scroll fix)', () => {
  const src = strip(AUD);
  const sparkRules = [...src.matchAll(/\.aud-tile__spark \{([^}]*)\}/g)].map((m) => m[1]);
  const last = sparkRules[sparkRules.length - 1];
  assert.match(last, /flex:\s*0 1 auto/, 'the spark may shrink');
  assert.match(last, /min-width:\s*0/);
  assert.match(last, /max-width:\s*100%/);
  assert.match(src, /\.aud-tile__spark svg \{[^}]*max-width:\s*100%/, 'its SVG scales inside the tile');
  assert.match(src, /\.aud-tile__foot \{[^}]*flex-wrap:\s*wrap/, 'the foot wraps instead of overflowing');
  assert.match(strip(BUNDLE), /\.aud-tile__spark svg \{[^}]*max-width:\s*100%/, 'bundle carries the fix');
});
