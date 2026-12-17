'use strict';

// tests/f6-import-modal-geometry.test.js — F6 cold-audit fix pin.
//
// THE DEFECT (cold audit, 2026-08-27/28): the Import-CSV overlay anchored to
// the viewport BOTTOM-RIGHT and was clipped at every window size tested
// (1280×900 measured the box at (946,641), 286px off the right edge and
// 210px off the bottom; "Choose CSV files", Close and Cancel all landed
// off-viewport; reproduced at 1024×768, 1600×1000, 1800×1200).
//
// ROOT CAUSE (see renderer/social/styles/96-glass.css, the "F6 FIX" comment
// beside it): `.modal` (00-base.css) is a self-centering standalone dialog —
// `position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
// z-index: 101;` — correct with no `.modal-overlay` wrapper, because
// `position: fixed` removes it from flow. `.lg` (96-glass.css) declares
// `position: relative` at the SAME specificity (0,1,0), and 96- concatenates
// AFTER 00- in the built bundle, so for any element carrying BOTH `.modal`
// and `.lg` (the flex-centered `.modal-overlay > .modal.lg` pairing every
// glass modal uses), `.lg` wins the `position` property alone —
// `top`/`left`/`transform`/`z-index` all survive from `.modal` because `.lg`
// never redeclares them. A `position: relative` element that ALSO carries
// `top: 50%; left: 50%; transform: translate(-50%, -50%)` resolves those
// against its containing block exactly as an absolutely-positioned element
// would, so the box drifts roughly another half-viewport toward the
// bottom-right ON TOP OF the flex parent's own centering — off-screen.
//
// This is the SAME cascade-trap shape 96-glass.css already names and fixes
// twice (the "A291 FIX" for `.pop.lg` and the "B-1 FIX" for
// `.activity-panel.lg`) — `.modal.lg` was the one shape neither fix covered.
//
// This file proves, from the SHIPPED bundle (no browser layout engine is
// available under node:test — this repo's house pattern, see
// tests/s9-final-route-overlays.test.js and tests/posts-row-clipping.test.js,
// is to resolve cascade/specificity and prove containment textually/
// arithmetically rather than read live getBoundingClientRect boxes):
//
//   1. the compound `.modal.lg` fix exists, outranks both single-class
//      rules, and nulls exactly the properties that caused the drift;
//   2. it does NOT regress the standalone self-centering `.modal` (no `.lg`)
//      path, which still needs its own fixed+transform centering;
//   3. `.modal-overlay`'s flex centering + `.imp-modal`'s viewport-relative
//      max-width + its content layer's `max-height: 90vh` internal scroll
//      together prove the box is fully contained at both 1280×900 and
//      1024×768 once the drift is removed;
//   4. the sweep — every `.modal`+`.lg` pairing found under renderer/social —
//      is exactly the 3 sites this fix covers, locked here so a future 4th
//      site is caught if it stops matching this list (the CSS fix itself
//      is class-based and already covers a 4th site automatically; this
//      assertion is a tripwire so the sweep result stays documented).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

const BUNDLE = stripCss(read('renderer/social/styles.css'));
const BASE_CSS = stripCss(read('renderer/social/styles/00-base.css'));
const GLASS_CSS = stripCss(read('renderer/social/styles/96-glass.css'));

// ── helpers ──────────────────────────────────────────────────────────────

// Pull the body of the FIRST rule whose selector, once whitespace-collapsed,
// exactly equals `selector` (top-level match only — good enough here since
// every rule under test is a bare compound-class selector, never nested in
// an @-rule).
function ruleBody(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[};])\\s*${esc}\\s*\\{([^}]*)\\}`, 'm');
  const m = re.exec(css);
  assert.ok(m, `no \`${selector}\` rule found`);
  return m[2];
}

function hasDecl(body, prop, value) {
  const esc = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${esc}\\s*:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[;}]`);
  return re.test(body);
}

// ── 1. the fix exists and nulls exactly the drift-causing properties ──────

test('F6: .modal.lg compound rule exists and nulls the drift properties', () => {
  const body = ruleBody(GLASS_CSS, '.modal.lg');
  assert.ok(hasDecl(body, 'position', 'relative'), `.modal.lg must declare position: relative — got: ${body}`);
  assert.ok(hasDecl(body, 'top', 'auto'), `.modal.lg must null top — got: ${body}`);
  assert.ok(hasDecl(body, 'left', 'auto'), `.modal.lg must null left — got: ${body}`);
  assert.ok(hasDecl(body, 'transform', 'none'), `.modal.lg must null transform — got: ${body}`);
  assert.ok(hasDecl(body, 'z-index', 'auto'), `.modal.lg must null z-index — got: ${body}`);
});

test('F6: the fix is a genuine compound selector, not a comma list', () => {
  // `.modal, .lg { ... }` would each resolve at specificity (0,1,0) and NOT
  // outrank `.modal` or `.lg` on their own — the fix only works as ONE
  // two-class compound selector, (0,2,0).
  assert.match(GLASS_CSS, /\.modal\.lg\s*\{/, 'expected a literal `.modal.lg { ... }` compound selector');
  assert.doesNotMatch(
    GLASS_CSS,
    /\.modal\s*,\s*\.lg\s*\{/,
    'the fix must not be a `.modal, .lg { ... }` selector list — that resolves at (0,1,0) and loses the cascade race again',
  );
});

// ── 2. cascade order: 96-glass.css concatenates AFTER 00-base.css ─────────

test('F6: the built bundle concatenates 00-base.css before 96-glass.css (the trap\'s precondition)', () => {
  const baseIdx = BUNDLE.indexOf('.modal-overlay { position: fixed;');
  const glassIdx = BUNDLE.indexOf('.modal.lg {');
  assert.ok(baseIdx >= 0, 'expected the base .modal-overlay rule in the bundle');
  assert.ok(glassIdx >= 0, 'expected the .modal.lg fix rule in the bundle');
  assert.ok(
    baseIdx < glassIdx,
    'if 96-glass.css ever moved before 00-base.css, `.lg`\'s position:relative would lose the (0,1,0) tie to `.modal`\'s position:fixed and the ORIGINAL bug (not this fix) would resolve — the fix depends on 96- being last, which the compound-selector approach makes irrelevant, but this pin documents the precondition the bug itself relied on',
  );
});

// ── 3. the standalone self-centering .modal (no .lg) path is untouched ────

test('F6: the standalone .modal (no .lg) still self-centers via fixed+transform', () => {
  // The "login refresh" dialog and any other bare `.modal-overlay > .modal`
  // pairing (no `.lg`) must keep working exactly as before — this fix must
  // not touch the base `.modal` rule at all, only add a MORE SPECIFIC one
  // for the `.lg` combination.
  const body = ruleBody(BASE_CSS, '.modal');
  assert.ok(hasDecl(body, 'position', 'fixed'), 'base .modal must still be position: fixed');
  assert.ok(/top\s*:\s*50%/.test(body), 'base .modal must still center via top: 50%');
  assert.ok(/left\s*:\s*50%/.test(body), 'base .modal must still center via left: 50%');
  assert.ok(/transform\s*:\s*translate\(-50%,\s*-50%\)/.test(body), 'base .modal must still center via translate(-50%, -50%)');
});

// ── 4. containment: flex parent + capped width + internal scroll ──────────

test('F6: .modal-overlay flex-centers its child (the only centering mechanism left once drift is removed)', () => {
  const body = ruleBody(BASE_CSS, '.modal-overlay');
  assert.ok(hasDecl(body, 'display', 'flex'), '.modal-overlay must be display: flex');
  assert.ok(hasDecl(body, 'align-items', 'center'), '.modal-overlay must vertically center via flex');
  assert.ok(hasDecl(body, 'justify-content', 'center'), '.modal-overlay must horizontally center via flex');
  assert.ok(hasDecl(body, 'position', 'fixed'), '.modal-overlay must be position: fixed to size to the viewport');
  assert.ok(/inset\s*:\s*0/.test(body), '.modal-overlay must span the full viewport (inset: 0)');
});

test('F6: .imp-modal caps its width to the viewport so a centered box never overflows horizontally', () => {
  const IMPORT_CSS = stripCss(read('renderer/social/styles/20-import-csv.css'));
  const body = ruleBody(IMPORT_CSS, '.imp-modal');
  assert.match(
    body,
    /width\s*:\s*min\(\s*620px\s*,\s*calc\(\s*100vw\s*-\s*48px\s*\)\s*\)/,
    '.imp-modal width must stay within 100vw - 48px at any viewport size, including 1024×768',
  );
});

test('F6: .imp-modal\'s content layer caps height and scrolls internally, never overflowing vertically', () => {
  const IMPORT_CSS = stripCss(read('renderer/social/styles/20-import-csv.css'));
  const body = ruleBody(IMPORT_CSS, '.imp-modal.lg > .imp-modal__content');
  assert.ok(hasDecl(body, 'max-height', '90vh'), 'the content layer must cap at 90vh so tall staged-file lists scroll instead of overflowing the viewport');
  assert.ok(hasDecl(body, 'overflow-y', 'auto'), 'the content layer must scroll its own content');
});

// ── 5. sweep: every .modal + .lg pairing under renderer/social ────────────

test('F6 sweep: every .modal+.lg overlay in the renderer is exactly the 3 known sites', () => {
  const RENDERER_DIR = path.join(ROOT, 'renderer', 'social');
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const text = fs.readFileSync(full, 'utf8');
      const re = /class="([^"]*)"/g;
      let m;
      while ((m = re.exec(text))) {
        const classes = m[1].split(/\s+/).filter(Boolean);
        if (classes.includes('modal') && classes.includes('lg')) {
          hits.push(path.relative(ROOT, full));
        }
      }
    }
  };
  walk(RENDERER_DIR);

  const uniqueFiles = [...new Set(hits)].sort();
  assert.deepEqual(
    uniqueFiles,
    [
      'renderer/social/overlays/import-csv.js',
      // 2026-09-24 optimize-16 C2: removed cases for screens/data/team/{view,cloud-view}.js (deleted runtime orphan)
    ],
    `sweep found a different set of .modal+.lg sites than expected — if this is a NEW site, it is already covered by the .modal.lg CSS fix (class-based, not per-file), but this list must be updated to document the sweep; found: ${JSON.stringify(uniqueFiles)}`,
  );
});
