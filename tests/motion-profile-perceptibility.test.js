'use strict';

// motion-profile-perceptibility.test.js — the gate for Q29's owner directive.
//
// 1.9 Plan B F3 (docs/PLAN-1.9.md §5.4, D25) REWROTE THIS FILE ON PURPOSE.
// The 1.6 mechanism it pinned (per-recipe duration tokens, "profiles are not
// global multipliers") is superseded: the renderer has five speeds, and each
// motion setting sets exactly those five (Calm ×0.8, Standard ×1, Flowing
// ×1.2, Instant 0.001ms, Reduced fades only). What stays per setting, and
// still makes the settings perceptibly different beyond time, is CHARACTER:
// press depth, travel distance, focus-ring offset and trace emphasis. The
// load-bearing rule is unchanged and still pinned here: nothing writes a
// motion token inline (theme.js paints none; appearance-vars.js writes none),
// so the html[data-motion] blocks are live on first paint.
//
// THE LAW. GROUND-TRUTH-DIGEST §2.8, Q29 → B + amendment: "Owner directive:
// Calm/Standard/Flowing/Instant must be PERCEPTIBLY different on toast arrival (and
// audited across recipes) — not just numerically different." MOTION-SPEC v2 §4
// states the mechanism: "Profiles are resolved PER RECIPE. They are not global
// duration multipliers. Lively is never defined as 'Calm, but slower', and Calm
// does not slow direct controls into latency."
//
// WHY THIS FILE EXISTS. 00-base.css's own per-recipe token block ends with
// "tests/motion-profile-perceptibility.test.js pins that" — and the file did
// not exist. The LOAD-BEARING RULE it names (theme.js must never mirror a
// per-recipe token, because applyTheme() writes inline styles and inline always
// beats a stylesheet rule, which is precisely what left the LEGACY half of the
// profile axis dormant for months) was therefore protected by a comment and
// nothing else. One well-meaning "let's keep theme.js authoritative for motion"
// edit silently re-breaks the entire Motion preference, on every profile, with
// no test failing. This file makes that edit fail.
//
// It reads the three sources of truth directly — 00-base.css's :root (Calm),
// 00-skins.css's html[data-motion="lively"|"instant"] blocks, and theme.js /
// appearance-vars.js for the inline-write surface — rather than booting the app,
// so it is a fast structural gate rather than a rendering test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css');
const SKINS = path.join(ROOT, 'renderer', 'social', 'styles', '00-skins.css');
const THEME = path.join(ROOT, 'renderer', 'social', 'theme.js');
const APPEARANCE_VARS = path.join(
  ROOT, 'renderer', 'social', 'screens', 'settings', 'appearance-vars.js',
);

// Open `/*` to the FIRST `*/`, so the long rationale comments in these files —
// which name every token repeatedly — can never satisfy an assertion about live
// declarations. (Same tokenizer the topbar and btn-family CSS tests use.)
function stripComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

// Read a custom-property declaration out of a specific block.
function declsIn(css, blockRe) {
  const m = blockRe.exec(stripComments(css));
  if (!m) return null;
  const out = new Map();
  const DECL = /(--[\w-]+)\s*:\s*([^;}]+)/g;
  let d;
  while ((d = DECL.exec(m[1]))) out.set(d[1], d[2].trim());
  return out;
}

function rootDecls() {
  // The :root block runs from `:root {` to the first line that closes it. The
  // file's :root is one long block; match lazily to the first `\n}`.
  const css = stripComments(fs.readFileSync(BASE, 'utf8'));
  const start = css.indexOf(':root {');
  assert.notEqual(start, -1, '00-base.css must declare a :root token block');
  const end = css.indexOf('\n}', start);
  assert.notEqual(end, -1, ':root block must be closed');
  const body = css.slice(start, end);
  const out = new Map();
  const DECL = /(--[\w-]+)\s*:\s*([^;}]+)/g;
  let d;
  while ((d = DECL.exec(body))) out.set(d[1], d[2].trim());
  return out;
}

function skinDecls(profile) {
  const css = fs.readFileSync(SKINS, 'utf8');
  // There are TWO blocks per profile (the legacy half and the per-recipe half).
  // Merge them, later wins — which is also how the cascade resolves them.
  const stripped = stripComments(css);
  const RE = new RegExp(`html\\[data-motion="${profile}"\\]\\s*\\{([^}]*)\\}`, 'g');
  const out = new Map();
  let m;
  while ((m = RE.exec(stripped))) {
    const DECL = /(--[\w-]+)\s*:\s*([^;}]+)/g;
    let d;
    while ((d = DECL.exec(m[1]))) out.set(d[1], d[2].trim());
  }
  return out;
}

// Several Calm resolutions are ALIASES onto an earlier :root token
// (--dur-press-down: var(--dur-micro); --dur-hover: var(--dur-fast)). Follow
// one hop through the :root map before comparing, or the comparison silently
// reads the literal string "var(--dur-micro)" and every numeric assertion is
// vacuous. Bounded loop — a token that aliases in a cycle resolves to null
// rather than hanging the suite.
function deref(value, root) {
  let v = String(value == null ? '' : value).trim();
  for (let i = 0; i < 5; i += 1) {
    const m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v);
    if (!m) return v;
    if (!root.has(m[1])) return v;
    v = String(root.get(m[1])).trim();
  }
  return v;
}

function ms(value) {
  const m = /^([\d.]+)(ms|s)$/.exec(String(value).trim());
  if (!m) return null;
  return m[2] === 's' ? parseFloat(m[1]) * 1000 : parseFloat(m[1]);
}

// THE TWO SETS. FIVE: the only durations (1.9 F3). CHARACTER: what a
// setting changes besides time.
const FIVE = ['--dur-micro', '--dur-fast', '--dur', '--dur-slow', '--dur-chart'];
const CHARACTER_TOKENS = [
  '--scale-press', '--scale-press-icon',
  '--focus-ring-offset', '--focus-ring-offset-tight',
  '--dist-route-enter', '--dist-toast-enter',
  '--scale-trace-emphasis',
  '--dist-dialog-enter', '--dist-drawer-enter',
];
const ALL = [...FIVE, ...CHARACTER_TOKENS];

// ---------------------------------------------------------------------------

test('every speed and character token has a Standard (:root) resolution', () => {
  const root = rootDecls();
  const missing = ALL.filter((t) => !root.has(t));
  assert.deepEqual(missing, [], `missing from 00-base.css :root: ${missing.join(', ')}`);
});

test('every speed and character token has Calm, Standard, Flowing and Instant resolutions', () => {
  const gaps = [];
  for (const p of ['calm', 'standard', 'flowing', 'instant']) {
    const d = skinDecls(p);
    for (const t of ALL) if (!d.has(t)) gaps.push(`${t} — no html[data-motion="${p}"] value`);
  }
  assert.deepEqual(gaps, [], `a setting that inherits a token by accident is imperceptibly profiled:\n${gaps.join('\n')}`);
});

test('Instant resolves every speed to 0.001ms and removes the press compression (§4.2 "snap"/"appear")', () => {
  const instant = skinDecls('instant');
  const offenders = FIVE.filter((t) => instant.get(t) !== '0.001ms').map((t) => `${t} = ${instant.get(t)}`);
  assert.deepEqual(offenders, [], `Instant is not instant:\n${offenders.join('\n')}`);
  assert.equal(parseFloat(instant.get('--scale-press')), 1);
  assert.equal(parseFloat(instant.get('--scale-press-icon')), 1);
});

test('the settings are perceptibly different: Calm < Standard < Flowing on every speed, and in character', () => {
  const root = rootDecls();
  const calm = skinDecls('calm');
  const std = skinDecls('standard');
  const flo = skinDecls('flowing');
  for (const t of FIVE) {
    assert.equal(ms(std.get(t)), ms(root.get(t)), `${t}: Standard is the :root default (D25)`);
    assert.ok(ms(calm.get(t)) < ms(std.get(t)) && ms(std.get(t)) < ms(flo.get(t)), `${t}: Calm < Standard < Flowing`);
  }
  // Not only time: Calm travels less and emphasises less than Standard.
  const MUST_DIFFER = ['--dist-toast-enter', '--dist-dialog-enter', '--dist-drawer-enter',
    '--scale-trace-emphasis', '--focus-ring-offset', '--focus-ring-offset-tight'];
  const same = MUST_DIFFER.filter((t) => deref(calm.get(t), root) === deref(std.get(t), root));
  assert.deepEqual(same, [], `these resolve identically in Calm and Standard:\n${same.join('\n')}`);
  // DESIGN-1.6 §3.2: ONE press depth (.96, icons .92) in every moving setting.
  for (const d of [root, calm, std, flo]) {
    assert.equal(parseFloat(d.get('--scale-press')), 0.96);
    assert.equal(parseFloat(d.get('--scale-press-icon')), 0.92);
  }
});

test('no setting slows a direct control into latency, or a surface past the §5.4 ladder', () => {
  const offenders = [];
  for (const p of ['calm', 'standard', 'flowing']) {
    const d = skinDecls(p);
    if (ms(d.get('--dur-micro')) > 120) offenders.push(`${p}: press down ${d.get('--dur-micro')} is latency`);
    if (ms(d.get('--dur-fast')) > 150) offenders.push(`${p}: hover/menu ${d.get('--dur-fast')} exceeds 150ms`);
    if (ms(d.get('--dur-slow')) > 340) offenders.push(`${p}: dialog/sheet ${d.get('--dur-slow')} exceeds 340ms`);
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('no surface recipe travels more than §1.1\'s 12px ceiling, in any setting', () => {
  const root = rootDecls();
  const DIST = ['--dist-route-enter', '--dist-toast-enter', '--dist-dialog-enter', '--dist-drawer-enter'];
  const offenders = [];
  const sets = [['root', root], ...['calm', 'standard', 'flowing', 'instant', 'reduced'].map((p) => [p, skinDecls(p)])];
  for (const [name, decls] of sets) {
    for (const t of DIST) {
      if (!decls.has(t)) continue;
      const px = parseFloat(deref(decls.get(t), root));
      if (!Number.isFinite(px)) { offenders.push(`${name}/${t}: not a px length (${deref(decls.get(t), root)})`); continue; }
      if (px > 12) offenders.push(`${name}/${t} = ${px}px — §1.1 caps routine surface travel at 12px`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('Flowing strengthens liquid separation while keeping marker timing bounded', () => {
  const root = rootDecls();
  const standard = skinDecls('standard');
  const flowing = skinDecls('flowing');
  const standardLead = parseFloat(root.get('--liquid-lead-k'));
  const standardTrail = parseFloat(root.get('--liquid-trail-k'));
  const flowingLead = parseFloat(flowing.get('--liquid-lead-k'));
  const flowingTrail = parseFloat(flowing.get('--liquid-trail-k'));
  assert.ok(flowingLead - flowingTrail > standardLead - standardTrail);
  assert.ok(parseFloat(flowing.get('--liquid-wake-opacity')) > parseFloat(standard.get('--liquid-wake-opacity')));
  // 1.9 F3: the marker rides --dur, so Flowing's is exactly Standard ×1.2.
  const standardMarker = ms(standard.get('--dur'));
  const flowingMarker = ms(flowing.get('--dur'));
  assert.ok(Math.abs(flowingMarker - standardMarker * 1.2) < 0.5, `${flowingMarker} vs ${standardMarker}`);
});

// ---------------------------------------------------------------------------
// THE LOAD-BEARING RULE, still pinned: nothing writes a motion token inline.

test('theme.js applyTheme() paints no motion token (inline styles would kill the setting axis)', () => {
  const src = fs.readFileSync(THEME, 'utf8');
  const apply = src.slice(src.indexOf('export function applyTheme('));
  const painted = [...apply.matchAll(/setProperty\(\s*['"](--[\w-]+)['"]/g)].map((m) => m[1]);
  const offenders = painted.filter((t) => ALL.includes(t) || /^--(dur|ease|spring)/.test(t));
  assert.deepEqual(offenders, [],
    'applyTheme() writes its vars as INLINE styles on <html>, and inline always beats a stylesheet\n'
    + `rule, so 00-skins.css's html[data-motion] block could never override these:\n${offenders.join('\n')}`);
});

test('appearance-vars.js writes no motion token inline (one definition per setting)', () => {
  const src = fs.readFileSync(APPEARANCE_VARS, 'utf8');
  assert.match(src, /function motionVars\(_motionId\) \{\s*return \{\};\s*\}/);
  const stripped = src.replace(/\/\/[^\n]*\n/g, '\n');
  const offenders = CHARACTER_TOKENS.filter((t) => stripped.includes(`'${t}'`));
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('the speeds and the character tokens stay disjoint', () => {
  const overlap = CHARACTER_TOKENS.filter((t) => FIVE.includes(t));
  assert.deepEqual(overlap, [], `a token cannot be in both sets: ${overlap.join(', ')}`);
});
