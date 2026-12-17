'use strict';

// tests/r19-b-raw-values.test.js — 1.9 Plan B, foundation (F1): no raw
// colour, time or curve outside the token files. Every later Plan B task is
// gated on this file.
//
// CSS: every partial in renderer/social/styles/ except the five token files
// holds zero raw colours (hex, rgb, hsl, and oklch/oklab/lab/lch/hwb with a
// numeric first channel), zero raw times on a motion declaration or in a
// custom property whose whole value is a time, and zero cubic-bezier(
// (tests/helpers/raw-values.js has the exact rule). A partial listed under
// "css" in tests/fixtures/raw-values-baseline.json keeps EXACTLY its count of
// offending lines, each entry carrying its kind ("a", or "c+a" when a
// partial holds two kinds) and reason:
// (a) a non-role value: mask black or white, a blank screen, the glass
//     material's layers (computed or literal alpha), or a colour whose hue
//     comes from data and whose lightness and chroma are the recipe,
// (b) print or export paper and ink,
// (c) a time no rewrite can remove (a loop period, a phase offset, a dwell or
//     timer), not an animation speed,
// (d) ink, ring or backdrop on a colour sample or other fill that does not
//     follow the theme, where no theme-stable token exists.
//
// JS: a ratchet. The baseline's "js" key maps each file under renderer/social
// to its count of raw colour and cubic-bezier( literals, and the count must
// equal the tree: a new literal fails, and a removed literal fails until the
// number comes down. Brand colour tables that are data are listed with
// "data": true and stay. Lines that are whole comments (//, /* and JSDoc *
// lines) are skipped; trailing comments count.
// renderer/social/capture-panel/** is excluded by path: another session owns
// it (Plan C) and it holds no literals today.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  rawValuesIn, rawValuesInText, countMismatches, TOKEN_FILES, STYLES, NUMERIC_COLOUR_FN,
} = require('./helpers/raw-values');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const BASELINE_FILE = path.join(__dirname, 'fixtures', 'raw-values-baseline.json');
const BASELINE_ALL = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
const BASELINE = BASELINE_ALL.js;
const CSS_BASELINE = BASELINE_ALL.css;

const JS_LITERAL = new RegExp(String.raw`#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|cubic-bezier\(|` + NUMERIC_COLOUR_FN, 'gi');
const JS_EXT = new Set(['.js', '.mjs', '.cjs']);
const JS_EXCLUDED = ['renderer/social/capture-panel']; // Plan C owns it

const partials = () => fs.readdirSync(STYLES).filter((f) => f.endsWith('.css') && !TOKEN_FILES.includes(f)).sort();

// { partial: n } for every non-token partial with at least one offending line.
function cssCountsNow() {
  const counts = {};
  for (const p of partials()) {
    const n = rawValuesIn(p).length;
    if (n) counts[p] = n;
  }
  return counts;
}

function cssOffenders() {
  const out = [];
  for (const p of partials()) {
    const hits = rawValuesIn(p);
    const listed = CSS_BASELINE[p]?.count ?? 0;
    if (hits.length === listed) continue;
    if (listed === 0) { for (const h of hits) out.push(`${p}:${h.line}: ${h.text}`); continue; }
    out.push(...countMismatches({ [p]: hits.length }, { [p]: listed }));
    if (hits.length > listed) for (const h of hits) out.push(`  ${p}:${h.line}: ${h.text}`);
  }
  return out;
}

function countJs(text) {
  let n = 0;
  let inBlock = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (inBlock) { if (t.includes('*/')) inBlock = false; continue; }
    if (t.startsWith('//') || t.startsWith('*')) continue;
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue; }
    n += (line.match(JS_LITERAL) || []).length;
  }
  return n;
}

function jsFiles(dir = SOCIAL, rel = 'renderer/social') {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const r = `${rel}/${name}`;
    if (JS_EXCLUDED.includes(r)) continue;
    if (fs.statSync(abs).isDirectory()) out.push(...jsFiles(abs, r));
    else if (JS_EXT.has(path.extname(name))) out.push(r);
  }
  return out;
}

// { 'renderer/social/…': count } for every JS file with at least one literal.
function countsNow() {
  const counts = {};
  for (const f of jsFiles()) {
    const n = countJs(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (n) counts[f] = n;
  }
  return counts;
}

const listedCounts = (baseline) => Object.fromEntries(Object.entries(baseline).map(([f, e]) => [f, e.count]));

test('no partial outside the token files holds a raw colour, time or curve', () => {
  assert.deepEqual(cssOffenders(), []);
});

test('no renderer file has more raw colour or curve literals than the baseline', () => {
  const over = countMismatches(countsNow(), listedCounts(BASELINE)).filter((m) => m.includes('never rises'));
  assert.deepEqual(over, []);
});

test('the baseline only ever shrinks: every listed count equals the tree', () => {
  assert.deepEqual(countMismatches(countsNow(), listedCounts(BASELINE)), [], 'js');
  assert.deepEqual(countMismatches(cssCountsNow(), listedCounts(CSS_BASELINE)), [], 'css');
  // Every listed file still exists, and a CSS exception says why.
  for (const f of Object.keys(BASELINE)) assert.ok(fs.existsSync(path.join(ROOT, f)), `baseline lists missing file ${f}`);
  for (const [p, e] of Object.entries(CSS_BASELINE)) {
    assert.ok(fs.existsSync(path.join(STYLES, p)), `baseline lists missing partial ${p}`);
    assert.ok(!TOKEN_FILES.includes(p), `${p} is a token file and needs no exception`);
    assert.ok(Number.isInteger(e.count) && e.count > 0 && typeof e.reason === 'string' && e.reason.length > 10, p);
    assert.match(String(e.kind), /^[abcd](\+[abcd])*$/, `${p}: kind is a, b, c or d (joined by + when mixed)`);
  }
});

test('the data colour tables stay listed as data', () => {
  for (const f of ['renderer/social/components/platform.js', 'renderer/social/platform-palette.js', 'renderer/social/adapters/_shared/platform-registry.js']) {
    assert.equal(BASELINE[f]?.data, true, f);
  }
});

test('rawValuesIn throws for a partial that does not exist', () => {
  assert.throws(() => rawValuesIn('13-kit-does-not-exist.css'), /not found/);
});

test('an oklch( literal is raw; a token-built colour function is not', () => {
  const hits = rawValuesInText([
    '.a { color: oklch(62% .19 296); }',
    '.b { background: oklch(.155 .008 255 / .5); }',
    '.c { color: oklch(from var(--accent) l c h); }',
    '.d { color: oklch(var(--l) var(--c) var(--h)); }',
    '.e { color: color-mix(in oklch, var(--accent) 20%, transparent); }',
    '.f { color: lab(50 20 30); border-color: hwb(120 10% 10%); }',
  ].join('\n'));
  assert.deepEqual(hits.map((h) => h.line), [1, 2, 6]);
});

test('a custom property whose whole value is a time is raw', () => {
  const hits = rawValuesInText([
    '.a { --pr-dur-in: 280ms; }',
    ':root {',
    '  --hold: 1.2s;',
    '  --dur-x: var(--dur-fast);',
    '  --w: 12px;',
    '}',
  ].join('\n'));
  assert.deepEqual(hits.map((h) => h.line), [1, 3]);
});

test('a listed count that is too high or too low fails, and says which way', () => {
  assert.deepEqual(countMismatches({ 'a.css': 2 }, { 'a.css': 2 }), []);
  const high = countMismatches({ 'a.css': 2 }, { 'a.css': 3 });
  assert.equal(high.length, 1);
  assert.match(high[0], /a\.css: 2 raw value\(s\), baseline 3 — lower the baseline to 2/);
  const low = countMismatches({ 'a.css': 4 }, { 'a.css': 3 });
  assert.match(low[0], /never rises/);
  assert.match(countMismatches({}, { 'gone.css': 1 })[0], /lower the baseline to 0/);
});

// Ruling R28/R30: Present's per-component durations were retired for the five
// speeds; only the dwell (--pr-dur-late) and the timer (--pr-dur-loop) stay.
// Nothing under renderer/social may still read another --pr-dur-* name: an
// undefined var() makes the whole declaration invalid at computed-value time
// (31-present-streaming.css's tooltip fade was the case that slipped).
// capture-panel/** is excluded by path (Plan C); the generated styles.css is
// skipped (it is rebuilt from the partials, which are scanned).
test('no file reads a retired --pr-dur-* duration', () => {
  const KEPT = new Set(['--pr-dur-late', '--pr-dur-loop']);
  const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const scan = (rel, text) => {
    for (const m of text.matchAll(/--pr-dur-[\w-]+/g)) if (!KEPT.has(m[0])) out.push(`${rel}: ${m[0]}`);
  };
  for (const p of fs.readdirSync(STYLES).filter((f) => f.endsWith('.css')).sort()) {
    scan(`renderer/social/styles/${p}`, strip(fs.readFileSync(path.join(STYLES, p), 'utf8')));
  }
  for (const f of jsFiles()) scan(f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
  assert.deepEqual(out, []);
});
