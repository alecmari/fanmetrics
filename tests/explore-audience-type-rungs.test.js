'use strict';

// tests/explore-audience-type-rungs.test.js — the Audience page's type rungs.
//
// HISTORY: this file pinned four `xa-*` sites of the U-53 segment
// (`.xa-gauge`, `.xa-reg`, `.xa-gseg > span`, `.xa-dchip`) onto token rungs
// after live QA found "28-DAY GAUGE" painted at 8.5px.
//
// 2026-09-25 optimize-16 w2a1: that segment's markup and CSS are deleted
// (DESIGN-1.6 §5.5 rebuilds Audience as one seven-section page, `aud-*`). The
// law the old pins served still holds and is pinned here against the new
// partial:
//   · every font-size in the Audience block is a token (or a calc over one),
//     never a raw px literal — so nothing can fall under the type floor;
//   · the caption rung is --pp-meta (12px, the TV floor for captions, §6) and
//     the table value rung is at least --pp-row (13px, collapsed from 13.5 in
//     the r18 type unit) + 1 = 14px;
//   · no uppercase transform and no letter-spaced label (§4.8).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

const FULL = read('renderer/social/styles/22-explore-aud.css');
const AUD = stripCss(FULL.slice(FULL.indexOf('2 · THE AUDIENCE PAGE')));
const TOKENS = read('renderer/social/styles/01-tokens.css');

function ruleBody(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[},])\\s*${esc}\\s*\\{([^}]*)\\}`, 'm');
  const m = re.exec(css);
  assert.ok(m, `no \`${selector}\` rule found`);
  return m[2];
}

test('the Audience block exists and carries no raw-px font-size', () => {
  assert.ok(AUD.length > 1000, 'the 1.6 Audience block is present in the partial');
  const raw = [...AUD.matchAll(/font-size\s*:\s*(-?[\d.]+px)\s*[;}]/g)].map((m) => m[1]);
  assert.deepEqual(raw, [], 'every font-size is a token or a calc over one');
});

test('captions sit on the 12px caption rung and table numbers reach 14px (TV floor)', () => {
  assert.match(TOKENS, /--pp-meta:\s*12px/, 'the caption rung is 12px');
  assert.match(TOKENS, /--pp-row:\s*13px/, 'the table value rung is 13px (no half-pixel rung)');
  assert.match(ruleBody(AUD, '.aud-table .pp-num--row'), /font-size:\s*calc\(var\(--pp-row\) \+ 1px\)/,
    'the Growing? table\'s numbers are 14px');
  assert.match(ruleBody(AUD, '.aud-foot, .aud-note'), /font-size:\s*var\(--pp-meta\)/);
  assert.doesNotMatch(AUD, /font-size:\s*var\(--fs-(meta|kicker|stamp)\)/,
    'no rung under 12px (--fs-meta / --fs-kicker / --fs-stamp are 11 / 9.5 / 11px) is used');
});

test('no uppercase transform and no letter-spaced label in the Audience block', () => {
  assert.doesNotMatch(AUD, /text-transform\s*:\s*uppercase/);
  for (const m of AUD.matchAll(/letter-spacing\s*:\s*(-?[\d.]+)em/g)) {
    assert.ok(Number(m[1]) <= 0.02, `letter-spacing ${m[1]}em is above the 0.02em label limit`);
  }
});
