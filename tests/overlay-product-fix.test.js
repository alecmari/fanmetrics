'use strict';

// Focused regressions for the live 200/300/400% overlay pass.  These are
// source/contract checks because the repository's renderer tests intentionally
// use hand-rolled DOM shims rather than a browser DOM.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

test('covering overlays sync modality before the render restore pass and keep focus inside', () => {
  const app = read('renderer', 'social', 'app.js');
  const innerHtml = app.indexOf('app.innerHTML = `${shellHtml}');
  // U-LC1 RE-FILM: searched FROM the swap site. `__syncOverlayModality()` is
  // now also called from `_paletteTeardown()`, which sits earlier in the file
  // — a bare indexOf would compare the wrong occurrence and this test would
  // pass or fail for reasons that have nothing to do with render()'s ordering.
  // That second call site is the same contract this test protects, applied to
  // a surface that lives OUTSIDE #app: the palette's close edge cannot reach
  // the engine's #app-scoped MutationObserver, so the dismissal delivers it
  // explicitly, on its own tick, before deferring the shell repaint.
  const sync = app.indexOf('__syncOverlayModality();', innerHtml);
  const applyRestore = app.indexOf('const applyRestore = () => {');
  assert.ok(sync > innerHtml, 'the existing modality controller is synced after the fresh tree is mounted');
  assert.match(app, /function _paletteTeardown\(\) \{[\s\S]*?__syncOverlayModality\(\)[\s\S]*?\}/,
    'and the palette\'s own out-of-#app teardown delivers the same close edge');
  assert.ok(sync < applyRestore, 'sync happens before generic focus restoration');
  assert.match(app, /state\.activity\.open && !inActivity/);
  assert.match(app, /state\.journalOpen && !inJournal/);
  assert.match(app, /\.jr-panel\[aria-modal="true"\] #jr-title/);
});

test('Activity keeps a release-safe width at narrow and high-zoom viewport sizes', () => {
  const partial = read('renderer', 'social', 'styles', '00-base.css');
  const generated = read('renderer', 'social', 'styles.css');
  for (const css of [partial, generated]) {
    const rule = /\.activity-panel\s*\{([^}]*)\}/.exec(css);
    assert.ok(rule, 'Activity geometry rule exists');
    assert.match(rule[1], /width:\s*380px/);
    assert.match(rule[1], /max-inline-size:\s*calc\(100vw - var\(--space-4\) \* 2\)/);
  }
});

test('Journal and command palette keep programmatic headings out of the Tab ring', () => {
  const journal = read('renderer', 'social', 'screens', 'journal', 'view.js');
  const palette = read('renderer', 'social', 'components', 'command-palette.js');
  const modality = read('renderer', 'social', 'core', 'overlay-modality.js');
  assert.match(journal, /id="jr-title" tabindex="-1"/);
  assert.match(palette, /id="sheet-title" tabindex="-1"/);
  assert.match(palette, /PALETTE_INPUT_ID = 'sa-palette-search'/);
  // U-LC1 RE-FILM (a11y advisory): the panel widened from the pill to
  // `.pal-cluster` — the element containing the pill AND the four glass scope
  // satellites that 96-glass.css's no-glass-on-glass law forces outside it —
  // so the shared trap's ring actually reaches them. Registration only.
  assert.match(modality, /registerCoveringOverlay\(\{ selector: '\.pal-cluster', heading: '#sa-palette-search', covering: 'always' \}\)/,
    'the palette is on the shared live focus-trap roster');
  // 1.9 Plan B Task 10: the registered surface is a layer on the one focus
  // stack (core/focus-layers.js), cycled over the same live panel ring
  // handleTrapKeydown uses. Was: /handleTrapKeydown\(event, live, document\)/
  // (a keydown listener of the module's own).
  assert.match(modality, /cycle: 'every',\s*ring: \(live\) => panelFocusRing\(live\)/,
    'the registered surface is wired to the real Tab trap, not a palette-local copy');
});
