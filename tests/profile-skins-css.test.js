'use strict';

// ---------------------------------------------------------------------------
// Phase 5 — 00-skins.css must be present in BOTH the source partial AND the
// generated styles.css bundle the renderer actually loads (styles.css is
// GENERATED via scripts/build-css.mjs; a partial-only edit is a NO-OP until
// `npm run build:css` runs — see calendar-gap-strip-css.test.js's precedent).
//
// Also asserts build-order: 00-skins.css sorts immediately after 00-base.css
// (lexicographic glob) and that the roster screen's CSS partial (20-roster.css)
// is present in the bundle too.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKINS_PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '00-skins.css');
const ROSTER_PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '20-roster.css');
const GENERATED = path.join(ROOT, 'renderer', 'social', 'styles.css');
const STYLES_DIR = path.join(ROOT, 'renderer', 'social', 'styles');

function read(file) { return fs.readFileSync(file, 'utf8'); }

test('00-skins.css exists and defines all three skin attribute blocks', () => {
  assert.ok(fs.existsSync(SKINS_PARTIAL), '00-skins.css partial exists');
  const css = read(SKINS_PARTIAL);
  assert.match(css, /html\[data-skin="studio-dark"\]/, 'Studio Dark skin block present (v1 default)');
  assert.match(css, /html\[data-skin="editorial-light"\]/, 'Editorial Light skin block present (plumbed)');
  assert.match(css, /html\[data-skin="data-terminal"\]/, 'Data Terminal skin block present (plumbed)');
  assert.match(css, /html\[data-density="compact"\]/, 'density override block present (plumbed)');
  assert.match(css, /html\[data-motion="instant"\]/, 'instant motion override block present (plumbed)');
  // 1.9 Plan B Task 5 (R23): lively is migrated to flowing in profile.js; its block is gone.
  assert.doesNotMatch(css, /html\[data-motion="lively"\]/, 'no lively motion block (profile.js maps lively -> flowing)');
  assert.match(css, /html\[data-motion="flowing"\]/, 'flowing motion block present');
});

test('00-skins.css is present in the GENERATED styles.css bundle (build:css was run)', () => {
  assert.ok(fs.existsSync(GENERATED), 'styles.css bundle exists');
  const generated = read(GENERATED);
  assert.match(generated, /html\[data-skin="studio-dark"\]/, 'Studio Dark block reached the bundle');
  assert.match(generated, /html\[data-skin="editorial-light"\]/, 'Editorial Light block reached the bundle');
  assert.match(generated, /html\[data-skin="data-terminal"\]/, 'Data Terminal block reached the bundle');
});

test('00-skins.css sorts immediately after 00-base.css in the build order (scripts/build-css.mjs lexicographic glob)', () => {
  const files = fs.readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css')).sort();
  const baseIdx = files.indexOf('00-base.css');
  const skinsIdx = files.indexOf('00-skins.css');
  assert.ok(baseIdx >= 0 && skinsIdx >= 0);
  assert.equal(skinsIdx, baseIdx + 1, '00-skins.css sorts directly after 00-base.css');
});

test('20-roster.css exists and is present in the generated bundle', () => {
  assert.ok(fs.existsSync(ROSTER_PARTIAL), '20-roster.css partial exists');
  const css = read(ROSTER_PARTIAL);
  // 2026-09-25 optimize-16 w2b1 (u210): the placard grid (.roster-grid /
  // .roster-card) is retired with the Roster rebuild (DESIGN-1.6 §5.10); the
  // screen is one real table (.rst-table) under the .roster-page route marker.
  assert.match(css, /\.rst-table/);
  assert.match(css, /\.roster-page/);
  const generated = read(GENERATED);
  assert.match(generated, /\.roster-page/, 'the roster route marker reached the bundle');
});

// UNIT 10 (U10-05, 2026-07-24) — INVERTED, and here is why the old form was
// worthless. It asserted that the generated bundle still "defines" the Phase 5
// sidebar classes `.nav-section--primary`, `.nav--tools` and `.skin-cycle-btn`.
// Those three rules were actually deleted back in the TOPBAR unit, which
// replaced the whole `<aside class="sidebar">` with the topbar frame — the test
// kept passing only because 00-base.css's DELETED-block COMMENT still spelled
// the class names out and `read(GENERATED)` is a raw substring match over a
// file that includes its comments. It was pinning prose, not CSS.
//
// The honest contract for a shell that has no sidebar is the opposite one: no
// DECLARATION for any of them may reappear. Comments are stripped first, so a
// future note mentioning the retired names is still allowed to explain history.
//
// POSITIVE HALF TRANSCRIBED at W4 (U-91, U03-PIN-TABLE.md pins 5/7): the
// TOPBAR unit's own replacement classes (`.tb-route-btn` / `.tb-menu-item`)
// were themselves retired by U-03's island rewrite — the flow topbar's route
// buttons are now `#tabs .tab` pills and its menu rows are `.menurow`
// (12-dropdown.css, ported by U-11). The positive check now proves THOSE
// reached the bundle, so this test keeps proving a shell without a sidebar
// AND without a flow topbar, not just the intermediate topbar state.
test('00-base.css: the retired Phase 5 sidebar classes stay deleted (no declarations)', () => {
  const declarations = read(GENERATED).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const cls of ['.nav-section--primary', '.nav--tools', '.skin-cycle-btn', '.nav-item', '.sidebar-empty']) {
    assert.ok(
      !declarations.includes(cls),
      `${cls} was retired with the sidebar — a live declaration means dead CSS crept back in`
    );
  }
  // Positive half: the island classes that REPLACED the topbar's replacements
  // are really in the bundle.
  assert.match(declarations, /#tabs \.tab\s*\{/, 'the island tab pill reached the bundle');
  assert.match(declarations, /\.menurow\s*\{/, 'the island popover row reached the bundle');
});
