// 2026-09-30 1.6 W3 — checklist B8 "Type and labels" (owner-approved).
// DESIGN-1.6 §4.8: caption floor is 12px EVERYWHERE; Fraunces is for the
// screen title only (plus the Present cover/divider name, the Ask heading and
// the report cover name — DESIGN-1.6 §1.1 "Fraunces" row).
//
// Gates:
//   1. No font-size below 12px in renderer/social/styles/** or
//      capture-panel/** CSS (px, rem < 0.75, bare em < 1, font shorthand,
//      --fs-* tokens). Relative sizes must be floored: max(12px, 0.92em).
//      Present-stage sizes are proportional (calc(N * var(--pr-sh)), §5.7) and
//      are not literals, so they are out of this scan by construction.
//   2. No SVG/inline text below 12px in renderer/social JS (chart kernel axis
//      and legend text, inline style strings). Print documents set pt sizes
//      and are not matched.
//   3. One serif per screen: every rule that sets var(--font-display) is on the
//      allow-list below, each one a screen title (or a spec-named exception).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.join(__dirname, '..', 'renderer', 'social');
const FLOOR = 12;

function walk(dir, ext, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== 'node_modules' && ent.name !== 'fonts') walk(p, ext, out); }
    else if (ent.name.endsWith(ext) && ent.name !== 'styles.css') out.push(p);
  }
  return out;
}
const blank = (m) => m.replace(/[^\n]/g, ' ');
const stripCss = (s) => s.replace(/\/\*[\s\S]*?\*\//g, blank);
const lineOf = (s, i) => s.slice(0, i).split('\n').length;

function cssSizeFindings(src) {
  const css = stripCss(src);
  const out = [];
  const push = (i, txt) => out.push(lineOf(css, i) + ': ' + txt.trim());
  for (const m of css.matchAll(/font-size\s*:\s*(\d*\.?\d+)(px|rem|em)\b/gi)) {
    const v = Number(m[1]); const u = m[2].toLowerCase();
    const px = u === 'px' ? v : u === 'rem' ? v * 16 : null;
    if (px != null ? px < FLOOR : v < 1) push(m.index, m[0]);
  }
  for (const m of css.matchAll(/(?<![-\w])font\s*:\s*([^;{}]*?)(\d*\.?\d+)px/gi)) {
    if (Number(m[2]) < FLOOR) push(m.index, m[0]);
  }
  for (const m of css.matchAll(/--fs-[\w-]+\s*:\s*(\d*\.?\d+)px/gi)) {
    if (Number(m[1]) < FLOOR) push(m.index, m[0]);
  }
  return out;
}

function jsSizeFindings(src) {
  const out = [];
  src.split('\n').forEach((l, i) => {
    if (/^\s*(\/\/|\*)/.test(l)) return;
    for (const m of l.matchAll(/font-size="(\d*\.?\d+)"/g)) if (Number(m[1]) < FLOOR) out.push((i + 1) + ': ' + m[0]);
    for (const m of l.matchAll(/font-size\s*:\s*(\d*\.?\d+)px/g)) if (Number(m[1]) < FLOOR) out.push((i + 1) + ': ' + m[0]);
    for (const m of l.matchAll(/font-size:\$\{Math\.max\((\d+),/g)) if (Number(m[1]) < FLOOR) out.push((i + 1) + ': ' + m[0]);
  });
  return out;
}

// SVG user-unit sizes inside a viewBox that renders SCALED UP. They are not
// CSS px; the design gate's TYPE_EXCEPTIONS rows carry the measured scale.
// OPEN (2026-09-30): `.sn-ns` lands at ~10.3 effective px (5.9 x 1.7391) and
// 5.9 is the largest that clears the 322-unit viewBox — reaching 12px needs a
// container/diagram change, not a font-size change.
const SVG_UNIT_ALLOW = [
  { file: 'styles/22-settings-b.css', text: 'font-size: 7.4px', reason: '.sn-nt, 7.4 x 1.7391 = 12.87 px' },
  { file: 'styles/22-settings-b.css', text: 'font-size: 5.9px', reason: '.sn-ns, 5.9 x 1.7391 = 10.26 px (open)' },
];

test('B8: no CSS font-size below the 12px caption floor', () => {
  const files = [...walk(path.join(R, 'styles'), '.css'), ...walk(path.join(R, 'capture-panel'), '.css')];
  assert.ok(files.length > 80, 'walked the style partials');
  const hits = [];
  for (const f of files) {
    const rel = path.relative(R, f);
    for (const h of cssSizeFindings(fs.readFileSync(f, 'utf8'))) {
      if (SVG_UNIT_ALLOW.some((a) => a.file === rel && h.endsWith(a.text))) continue;
      hits.push(rel + ':' + h);
    }
  }
  assert.deepEqual(hits, []);
  assert.ok(SVG_UNIT_ALLOW.length <= 2, 'the SVG-unit allow-list may only shrink');
});

test('B8: type tokens sit at or above the floor', () => {
  const tok = fs.readFileSync(path.join(R, 'styles', '01-tokens.css'), 'utf8');
  for (const name of ['meta', 'stamp', 'kicker', 'label']) {
    const m = new RegExp('--fs-' + name + '\\s*:\\s*(\\d*\\.?\\d+)px').exec(stripCss(tok));
    assert.ok(m && Number(m[1]) >= FLOOR, '--fs-' + name + ' >= 12px');
  }
  assert.match(stripCss(tok), /--tr-kicker\s*:\s*0(em)?;/, 'the label treatment carries no caps tracking');
});

test('B8: chart kernel + inline JS text is at least 12px', () => {
  const kernel = fs.readFileSync(path.join(R, 'components', 'chart-kernel.js'), 'utf8');
  const m = /const FONT = (\d+)/.exec(kernel);
  assert.ok(m && Number(m[1]) >= FLOOR, 'chart-kernel FONT >= 12');
  const lines = fs.readFileSync(path.join(R, 'components', 'chart-lines.js'), 'utf8');
  const ax = /const AX_FS = (\d+)/.exec(lines);
  assert.ok(ax && Number(ax[1]) >= FLOOR, 'chart-lines AX_FS mirrors the 12px axis');
  const hits = [];
  for (const f of walk(R, '.js')) for (const h of jsSizeFindings(fs.readFileSync(f, 'utf8'))) hits.push(path.relative(R, f) + ':' + h);
  assert.deepEqual(hits, []);
});

// Every selector that sets the display serif. Each is a screen title or a
// DESIGN-1.6 §1.1 named exception. Adding one needs a cited reason.
const SERIF_ALLOW = new Map([
  ['h1, .ph-title', 'screen title (one h1 per screen)'],
  ['h1', 'screen title (one h1 per screen; the base rule, after its dead .ph-title twin was pruned)'],
  ['.ph-title, .page-title', 'screen title'],
  ['.page-title', 'release page title'],
  ['.rp-title', 'release page title (page.js h1)'],
  ['.mrd-title h2', 'release detail title'],
  ['.aud .aud-title', 'Explore · Audience h1'],
  ['.qlib-title', 'Explore · Questions h1'],
  ['.expl-chassis .xq-text', 'Explore question = the Ask heading (§1.1)'],
  ['.pd-anchor', 'post page title'],
  ['.sta-h1', 'Status h1'],
  ['.wel-h1', 'Welcome title (§ onboarding: title in Fraunces)'],
  ['.tb-week', 'Weekly brief title'],
  ['.catr-title', 'Releases h1 (2026-09-30, matches the other screen titles)'],
  ['.pa-title', 'anatomy header-band screen title (SCREEN-ANATOMY-17)'],
  ['.ctnt-title', 'Content screen title (anatomy header band)'],
  ['.kitp-title', 'Kit page h1 (1.9 Plan B developer page; one h1 per screen, matches the other screen titles)'],
  ['.rpt-cover-artist', 'report cover name (§1.1)'],
  ['.rep-cover-title', 'export report cover name (§1.1)'],
]);

test('B8: one serif per screen — display serif only on allow-listed titles', () => {
  const found = [];
  const bad = [];
  for (const f of walk(path.join(R, 'styles'), '.css')) {
    const css = stripCss(fs.readFileSync(f, 'utf8'));
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(font-family|(?<![-\w])font)\s*:[^;]*var\(--font-display/.test(m[2])) continue;
      const sel = m[1].trim().replace(/\s+/g, ' ');
      if (sel.startsWith('@')) continue;
      found.push(sel);
      if (!SERIF_ALLOW.has(sel)) bad.push(path.relative(R, f) + ': `' + sel + '`');
    }
  }
  assert.ok(found.length >= 5, 'the scan found the screen titles');
  assert.deepEqual(bad, [], 'these use the display serif; move them to the sans heading style');
});

test('B8 self-check: the scanners catch what they must', () => {
  assert.equal(cssSizeFindings('.a{font-size:11px}.b{font: 500 9.5px/1 x}.c{font-size:.6rem}.d{font-size:.9em}.e{font-size:max(12px,.9em)}/* font-size:8px */').length, 4);
  assert.equal(jsSizeFindings('<text font-size="9">a</text> <span style="font-size:10px">b</span> <text font-size="12">').length, 2);
});
