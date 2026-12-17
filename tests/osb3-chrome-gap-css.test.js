'use strict';

// tests/osb3-chrome-gap-css.test.js — regression guard for OSB-3 (owner
// send-back, 2026-08-18): "a lot of blank space currently being wasted
// between the screens and the top nav."
//
// LIVE MEASUREMENT (rig, 1440x900 AND 1920x1080, real Electron window, real
// click-driven navigation — not a hash probe, since this tree has no
// hashchange router): every route's own switch-row-or-equivalent (Today's
// #kickrow, Content's .ctnt-subnav, Explore's .xseg-wrap, Connections'
// #vswitch, Settings' .sn-rail) already lands its own top edge exactly
// `--chrome-h + 22px` below the viewport top — i.e. exactly 22px below
// `#chrome`'s own bottom edge (16px --chrome-top + 38px --pill-h = 54px,
// 76px - 54px = 22px), matching ELEVATED-APP.html:1436-1441's
// `#view{padding:calc(var(--chrome-h) + 22px) ...}` rest-state formula
// verbatim (02-shell-topbar.css's A290/D8 rule pays this ONE clearance
// source for `.content`).
//
// Music was the sole outlier: `.mus-subnav` (view.js's `_subnav()`, ALWAYS
// rendered as `.mus-chassis`'s own first child — no other call site exists)
// carried an extra `margin-top: var(--space-4)` (16px) ON TOP of that
// already-correct clearance, measuring 38px instead of 22px — a doubled
// clearance source, the exact "old design reused in the new design" /
// per-screen double-margin class of defect OSB-3 names. This file pins the
// fix directly on the CSS declaration (source partial AND the generated
// bundle, so a rebuild-forgot-to-run regression is caught too) rather than
// re-deriving the live pixel math, which the harness's `gl=none` GPU caveat
// makes an unreliable thing to pin a unit test on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-music.css');
const BUNDLE = path.join(ROOT, 'renderer', 'social', 'styles.css');

const read = (f) => fs.readFileSync(f, 'utf8');

// CSS comments stripped the same way shell-topbar-overflow-css.test.js does
// it (open `/*` to the first `*/`), so prose describing the OLD `var(--space-4)`
// value in the fix's own explanatory comment can never satisfy — or trip —
// an assertion about the LIVE declaration.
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

// The declaration block body for the FIRST top-level (non-nested) rule whose
// selector matches exactly, after whitespace normalisation. `.mus-subnav`'s
// own rule has no nested braces, so a plain indexOf('}') is enough.
function ruleBody(css, selector) {
  const want = selector.replace(/\s+/g, ' ').trim();
  const re = new RegExp(
    want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\ /g, '\\s+') + '\\s*\\{',
  );
  const m = re.exec(css);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = css.indexOf('}', start);
  if (end === -1) return null;
  return css.slice(start, end);
}

const partial = stripComments(read(PARTIAL));
const bundle = stripComments(read(BUNDLE));

// Extracts the literal value of a `margin-top` declaration from a rule body
// (capture-based, not lookahead-based — a lookahead of the form
// `(?!0\b)` after a backtrackable `\s*` can retreat to a position BEFORE the
// whitespace it was meant to skip and false-negative-match "margin-top: 0;",
// which is exactly the bug this comment is here to stop a future edit from
// reintroducing).
function marginTopValue(body) {
  const m = /margin-top\s*:\s*([^;]+);/.exec(body);
  return m ? m[1].trim() : null;
}

test('OSB-3: .mus-subnav carries no margin-top in the source partial (it is always .mus-chassis\'s own first child, directly below .content\'s already-correct chrome clearance)', () => {
  const body = ruleBody(partial, '.mus-subnav');
  assert.ok(body != null, '.mus-subnav rule must exist in 20-music.css');
  assert.strictEqual(
    marginTopValue(body),
    '0',
    `.mus-subnav must declare margin-top:0 (a non-zero value doubles .content's chrome clearance) — got "${body.trim()}"`,
  );
});

test('OSB-3: the compiled bundle (renderer/social/styles.css) agrees with the source partial — no stale-bundle regression', () => {
  const body = ruleBody(bundle, '.mus-subnav');
  assert.ok(body != null, '.mus-subnav rule must exist in the compiled bundle');
  assert.strictEqual(
    marginTopValue(body),
    '0',
    `compiled .mus-subnav must declare margin-top:0 — got "${body.trim()}"; run npm run build:css`,
  );
});

