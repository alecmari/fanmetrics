'use strict';

// tests/r19-b-contrast.test.js — 1.9 Plan B Task 23 (PLAN-1.9 row F11).
//
// The small link-style controls on Content (13px body, 12px label) must meet
// the 4.5:1 text floor in light, dark and Midnight, for every accent the
// product offers. They are:
//
//   .ctnt-link         22-content-posts.css  13px  Retry / Show 90 days / Clear
//                      filters / More / Show more / Release › / ‹ Content /
//                      Music › Catalog (menu foot)
//   .ctnt-openon       22-content-page.css   13px  "Open on <platform>"
//   .ctnt-menu__whole  22-content-posts.css  12px  "Whole artist" in the menu
//   .ctnt-sug__go      22-content-posts.css  13px  "Review" / "Hide" on the
//                                                  suggestion row
//
// The ink is read from the partial (whatever token the rule names), then
// resolved through theme.js's own themeVars() for each accent; the planes are
// the painted --sf-* ladder from 00-base.css at the --sub-h the accent engine
// derives for that accent, plus the engine's --accent-sf. Nothing here is a
// hand-copied colour. The ratio is scripts/measure-contrast.mjs's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const STYLES = path.join(ROOT, 'renderer', 'social', 'styles');
const read = (n) => fs.readFileSync(path.join(STYLES, n), 'utf8');

// Each link, its partial, and the planes it really sits on (from the markup
// in screens/content/*.js and the partials' own backgrounds).
const LINKS = [
  // page: empty state, grid error, post toolbar (transparent band);
  // card: coverage panel, post-page panels, release card;
  // card-in-card: post-page sticky head;
  // menu: the account menu's foot ("Music › Catalog");
  // accent-sf: the suggested release card (.ctnt-rel--sug).
  { sel: '.ctnt-link', file: '22-content-posts.css', planes: ['sf-base', 'sf-raised', 'sf-raised-2', 'sf-overlay', 'accent-sf'] },
  { sel: '.ctnt-openon', file: '22-content-page.css', planes: ['sf-raised'] },
  { sel: '.ctnt-menu__whole', file: '22-content-posts.css', planes: ['sf-overlay'] },
  { sel: '.ctnt-sug__go', file: '22-content-posts.css', planes: ['accent-sf'] },
];

const MODES = [
  { id: 'light', theme: { mode: 'light' }, block: 'html[data-mode="light"], :root {' },
  { id: 'dark', theme: { mode: 'dark', darkTone: 'dusk' }, block: 'html[data-mode="dark"] {' },
  { id: 'midnight', theme: { mode: 'dark', darkTone: 'midnight' }, block: 'html[data-mode="dark"][data-tone="midnight"] {' },
];

// Every rule (outside @media too) whose selector list names `sel` exactly,
// optionally with a pseudo-class; returns [{ selector, body }].
function rulesFor(css, sel) {
  const out = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const selectors = m[1].split(',').map((s) => s.trim());
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = selectors.find((s) => new RegExp(`(^|\\s)${esc}(:[a-z-]+(\\([^)]*\\))?)*$`).test(s));
    if (hit) out.push({ selector: hit, body: m[2] });
  }
  return out;
}

function colorToken(body) {
  const m = /(?:^|;|\s)color:\s*var\((--[a-z0-9-]+)\)/.exec(body);
  return m ? m[1] : null;
}

function ladder(block) {
  const css = read('00-base.css');
  const start = css.indexOf(block);
  assert.ok(start >= 0, `00-base.css has no block ${block}`);
  const body = css.slice(start, css.indexOf('\n}', start));
  const rungs = {};
  for (const name of ['sf-sunken-2', 'sf-sunken', 'sf-base', 'sf-raised', 'sf-raised-2', 'sf-overlay']) {
    const m = new RegExp(`--${name}:\\s*oklch\\(\\s*([\\d.]+)%\\s+([\\d.]+)\\s+var\\(--sub-h\\)\\)`).exec(body);
    assert.ok(m, `could not read --${name} from ${block}`);
    rungs[name] = { L: m[1], C: m[2] };
  }
  return rungs;
}

let contrast;
let theme;
let engine;
test.before(async () => {
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = { documentElement: { dataset: {}, style: { setProperty() {} } } };
  globalThis.localStorage = { getItem() { return null; }, setItem() {} };
  globalThis.window.localStorage = globalThis.localStorage;
  contrast = await import(pathToFileURL(path.join(ROOT, 'scripts', 'measure-contrast.mjs')).href);
  theme = await import(pathToFileURL(path.join(ROOT, 'renderer', 'social', 'theme.js')).href);
  engine = await import(pathToFileURL(path.join(ROOT, 'renderer', 'social', 'components', 'accent-engine.js')).href);
});

function accentsOffered() {
  const rail = engine.RAIL.map((s) => ({ id: s.id, hue: s.h, chroma: s.c }));
  const legacy = theme.THEME_PRESETS.map((p) => ({ id: p.id, hue: p.hue, chroma: p.chroma }));
  return rail.concat(legacy);
}

test('measure-contrast.mjs is importable: it exports ratio and does not exit on import', () => {
  assert.equal(typeof contrast.ratio, 'function');
  assert.equal(typeof contrast.parseOklch, 'function');
  assert.ok(Math.abs(contrast.ratio('oklch(0% 0 0)', 'oklch(100% 0 0)') - 21) < 0.01, 'black on white is 21:1');
});

test('no Content link reads raw --accent as its text colour (rest, hover, visited)', () => {
  for (const link of LINKS) {
    const rules = rulesFor(read(link.file), link.sel);
    assert.ok(rules.some((r) => !r.selector.includes(':') && colorToken(r.body)), `${link.sel} has a base rule with a colour in ${link.file}`);
    for (const r of rules) {
      assert.notEqual(colorToken(r.body), '--accent', `${r.selector} must not read var(--accent) for color`);
    }
  }
});

test('every Content link clears 4.5:1 on each plane it sits on, in light, dark and Midnight, for every accent', () => {
  const accents = accentsOffered();
  assert.ok(accents.length >= 17, 'the ten rail seeds and the seven legacy presets');
  const failures = [];
  let checked = 0;
  for (const mode of MODES) {
    const rungs = ladder(mode.block);
    for (const a of accents) {
      const vars = theme.themeVars({ ...mode.theme, preset: a.id, cardStyle: 'outlined' });
      const derived = engine.deriveAccent({ hue: a.hue, chroma: a.chroma, dark: mode.id !== 'light' });
      const plane = (name) => (name === 'accent-sf'
        ? derived.accentSf
        : `oklch(${rungs[name].L}% ${rungs[name].C} ${derived.subH})`);
      for (const link of LINKS) {
        const base = rulesFor(read(link.file), link.sel).find((r) => !r.selector.includes(':') && colorToken(r.body));
        const token = colorToken(base.body);
        const ink = vars[token];
        assert.ok(ink, `${token} is not a token theme.js resolves`);
        for (const p of link.planes) {
          const r = contrast.ratio(ink, plane(p));
          checked += 1;
          if (r < 4.5) failures.push(`${mode.id} ${a.id} ${link.sel} (${token}) on ${p}: ${r.toFixed(2)}:1`);
        }
      }
    }
  }
  assert.ok(checked > 0);
  assert.deepEqual(failures, [], `below 4.5:1:\n${failures.join('\n')}`);
});
