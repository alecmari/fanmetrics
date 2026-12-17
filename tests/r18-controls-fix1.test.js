'use strict';

// tests/r18-controls-fix1.test.js — release-18 controls unit, fix round 1.
// Regression pins for the review findings:
//   1  OS Reduce Transparency and Appearance › Surfaces: Solid paint the same
//      matte family: the CSS-only RT fallback's plate fills cover only the
//      pre-boot window (html:not([data-glass="off"])), so once glass.js writes
//      data-glass="off" the §2.6 ambient-tinted sidebar wins;
//   2  form fields share the --ctl-h rung with the controls beside them;
//   3  box-shadow-only focus cues carry a transparent outline (forced colors);
//   4  .seg buttons do not title-case their labels (sentence-case ruling).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'renderer', 'social', 'styles');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = (f) => strip(fs.readFileSync(path.join(DIR, f), 'utf8'));

// The body of the first `@media <query> {` block whose body contains `needle`.
function mediaBlock(src, query, needle) {
  let from = 0;
  for (;;) {
    const i = src.indexOf(`@media ${query} {`, from);
    if (i < 0) return null;
    let depth = 0;
    let j = src.indexOf('{', i);
    const start = j + 1;
    for (; j < src.length; j += 1) {
      if (src[j] === '{') depth += 1;
      else if (src[j] === '}') { depth -= 1; if (depth === 0) break; }
    }
    const body = src.slice(start, j);
    if (body.includes(needle)) return body;
    from = j;
  }
}

// The LAST rule opening with `selector {` — the one that wins the cascade
// when a partial restates a selector further down.
// (`selector` must open the rule: `.sn-ctl .ws-rename-input {` is not
// `.ws-rename-input {`.)
function rule(src, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = [...src.matchAll(new RegExp(`(?:^|[\\n}])[ \\t]*(${esc} \\{)`, 'g'))];
  assert.ok(all.length, `rule ${selector} exists`);
  const m = all[all.length - 1];
  const i = m.index + m[0].length - m[1].length;
  return src.slice(i, src.indexOf('}', i));
}

test('1 · RT fallback plate fills are pre-boot only; the matte family wins once data-glass="off"', () => {
  const glass = css('96-glass.css');
  const rt = mediaBlock(glass, '(prefers-reduced-transparency: reduce)', '.lg__plate');
  assert.ok(rt, 'the reduced-transparency fallback block exists');
  for (const line of rt.split('\n')) {
    if (!/\.lg__plate|^\s*\.lg\s*\{|\.pop\.lg\)\s*\{/.test(line)) continue;
    if (!/background\s*:/.test(line)) continue;
    assert.match(line, /^\s*html:not\(\[data-glass="off"\]\)\s/, `plate/surface fill is scoped to pre-boot: ${line.trim()}`);
  }
  // no unscoped !important fill can outrank the §2.6 sidebar rule
  assert.doesNotMatch(rt, /^\s*:is\(\.lg, \.cpill\) > \.lg__plate\s*\{[^}]*!important/m);
  // and the §2.6 matte sidebar it must not override is still there
  assert.match(glass, /html\[data-glass="off"\] #sidebar \.sb-plate > \.lg__plate \{\s*background: color-mix\(in oklab, var\(--sf-sunken\) 92%/);
});

test('2 · form fields sit on the --ctl-h rung with the controls beside them', () => {
  const H = /height: calc\(var\(--ctl-h\) \+ var\(--hit-x\)\);/;
  assert.match(rule(css('20-settings.css'), '.ws-rename-input'), H);
  assert.match(rule(css('20-connections.css'), '.conn-field-input'), H);
  assert.match(rule(css('20-goals.css'), '.goal-input'), H);
  assert.match(rule(css('20-playlisting.css'), '.lp-input'), H);
  assert.match(rule(css('12-dropdown.css'), '.sa-dd-btn'), H);
  assert.match(rule(css('00-base.css'), '.sa-input'), H);
  // the notes textarea shares .lp-input but keeps its own height
  assert.match(rule(css('20-playlisting.css'), '.lp-notes'), /height: auto/);
  // a dense button inline with a form field takes the field's rung
  assert.match(css('20-settings.css'), /\.row-flex:has\(> \.ws-rename-input\) > \.btn\.sm \{ height: calc\(var\(--ctl-h\) \+ var\(--hit-x\)\); \}/);
  for (const f of ['20-settings.css', '20-connections.css', '20-goals.css']) {
    assert.doesNotMatch(css(f), /\.(ws-rename-input|conn-field-input|goal-input) \{[^}]*height: 32px/, `${f}: no 32px form field left`);
  }
});

test('3 · box-shadow focus cues keep a forced-colors outline; .p2-info has a ring', () => {
  const T = /outline: var\(--focus-w\) solid transparent/;
  // 1.9 Plan D Releases, Task 8: the release page's ••• menu is the kit menu (K5);
  // its rows' focus is an outline, which forced colors keeps.
  assert.match(rule(css('13-kit-menu.css'), '.kit-menu .kit-menu__item:is(:focus-visible, .is-focus):not([aria-disabled="true"])'), /outline: var\(--focus-w\) solid/);
  assert.match(rule(css('12-dropdown.css'), '.sa-dd-search:focus-visible'), T);
  assert.match(rule(css('22-content-posts.css'), '.ctnt-strip__dot:focus-visible'), T);
  assert.match(rule(css('31-present-figures.css'), '.p2-info:focus-visible'), /outline: calc\(0\.3 \* var\(--pr-sh\)\) solid var\(--pr-accent\)/);
});

test('4 · .seg buttons keep their authored sentence case', () => {
  assert.doesNotMatch(rule(css('00-base.css'), '.seg button'), /text-transform/);
});
