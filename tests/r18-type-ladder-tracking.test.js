'use strict';

// tests/r18-type-ladder-tracking.test.js — release-18 type unit.
//
//   1. <body> steps the ladder's Hanken body size (--fs-body 13px) instead of
//      the off-ladder 14px/1.55; it sets no letter-spacing and a fixed 1.5.
//   2. The Hanken UI roles carry SF-style size-specific tracking (Apple macOS
//      table, thousandths of an em) written inline in em; the Fraunces display
//      and JetBrains Mono roles keep their hand-set tracking.
//   3. Half-pixel type sizes (12.5 / 13.5) are gone from the partials, and the
//      count of literal `font-size: Npx` declarations only ratchets down.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const STYLES = path.join(__dirname, '..', 'renderer', 'social', 'styles');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ');
const read = (f) => strip(fs.readFileSync(path.join(STYLES, f), 'utf8'));
const partials = fs.readdirSync(STYLES).filter((f) => f.endsWith('.css')).sort();
const TOKENS = read('01-tokens.css');

function bodyRule() {
  const m = /(^|\})\s*body\s*\{([^}]*)\}/m.exec(read('00-base.css'));
  assert.ok(m, 'the base body rule exists');
  return m[2];
}

function token(name) {
  const m = new RegExp('--' + name + '\\s*:\\s*([^;]+);').exec(TOKENS);
  assert.ok(m, '--' + name + ' is defined in 01-tokens.css');
  return m[1].trim();
}

test('body steps the ladder body size, not 14px/1.55', () => {
  const body = bodyRule();
  assert.match(body, /font-size:\s*var\(--fs-body\)/);
  assert.doesNotMatch(body, /font-size:\s*14px/);
  assert.doesNotMatch(body, /line-height:\s*1\.55/);
  assert.equal(token('fs-body'), '13px');
});

// Fix round 1 (medium): an em letter-spacing resolves to px where declared and
// is inherited as px, so tracking on <body> leaked -0.078px onto 12px meta,
// JetBrains Mono and Fraunces text. Tracking belongs to role consumers only.
test('body sets no letter-spacing (tracking is never inherited from body)', () => {
  assert.doesNotMatch(bodyRule(), /letter-spacing/);
});

// Fix round 1 (low): body leading is fixed so the Customizer's --lh-scale keeps
// its pre-r18 reach (role consumers only), not every inherited line of text.
test('body leading is a fixed 1.5, not scaled by the Customizer', () => {
  const body = bodyRule();
  assert.match(body, /line-height:\s*1\.5\s*;/);
  assert.doesNotMatch(body, /--lh-scale|--lh-body/);
  assert.equal(token('lh-body'), 'calc(1.50 * var(--lh-scale))', 'the body ROLE still scales');
});

// Fix round 1 (high): role tracking is a literal em value — the L01 ladder
// contract (tests/renderer/tokens/type-ladder-contract.js) reads it as such.
test('Hanken roles carry SF-style size-specific tracking, written inline in em', () => {
  const ROLES = { body: -6, label: 0, meta: 0, num: -16 }; // 13px, 12px, 12px, 15px (Hanken)
  for (const [role, thou] of Object.entries(ROLES)) {
    const v = token('tr-' + role);
    const m = /^(-?\d*\.?\d+)em$/.exec(v);
    assert.ok(m, `--tr-${role} is a literal em value (got ${v})`);
    assert.equal(Math.round(Number(m[1]) * 1000), thou, `--tr-${role} is ${thou}/1000 em`);
  }
  assert.match(fs.readFileSync(path.join(STYLES, '01-tokens.css'), 'utf8'), /--font-num:\s*var\(--font-sans\)/,
    '--tr-num is the 15px Hanken value because --font-num is Hanken');
});

// Fix round 1 (low): no dead size-keyed tracking tokens.
test('no unused size-keyed --tr-NN tokens are defined', () => {
  assert.doesNotMatch(TOKENS, /--tr-\d+\s*:/);
});

test('Fraunces and JetBrains Mono role tracking is untouched', () => {
  assert.equal(token('tr-display'), '-0.024em');
  assert.equal(token('tr-title'), '-0.018em');
  assert.equal(token('tr-heading'), '-0.012em');
  assert.equal(token('tr-stamp'), '0.010em');
  assert.equal(token('tr-kicker'), '0em');
});

test('journal header comment matches the 13px body', () => {
  const raw = fs.readFileSync(path.join(STYLES, '30-journal.css'), 'utf8');
  assert.doesNotMatch(raw, /body 13\.5px/);
});

test('no half-pixel 12.5 / 13.5 type sizes remain', () => {
  const hits = [];
  for (const f of partials) {
    const css = read(f);
    for (const m of css.matchAll(/font-size\s*:[^;{}]*\b1[23]\.5px/g)) hits.push(f + ': ' + m[0]);
    for (const m of css.matchAll(/(?:^|[^-\w])font\s*:[^;{}]*\b1[23]\.5px/g)) hits.push(f + ': ' + m[0].trim());
  }
  assert.deepEqual(hits, []);
  assert.equal(token('pp-row'), '13px');
  assert.equal(read('00-base.css').match(/--text-table-floor\s*:\s*([^;]+);/)[1].trim(), '12px');
});

test('literal px font-size declarations only ratchet down (r18: 749 -> 199)', () => {
  let n = 0;
  for (const f of partials) {
    for (const m of read(f).matchAll(/(^|[^-\w])font-size\s*:\s*\d*\.?\d+px/g)) if (m) n++;
  }
  assert.ok(n <= 199, `literal font-size px declarations: ${n} (ceiling 199)`);
});
