'use strict';

// Settings Liquid Plane — Wave 1 surface contract.
//
// This test deliberately reads the source partials, not the generated bundle:
// the stylesheet bundle is produced by the integration build and is outside
// this unit's ownership. It pins the semantic markup and the geometry that
// make the material safe before that build consumes the partial.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const RAIL = read('renderer/social/screens/settings/rail.js');
const VIEW = read('renderer/social/screens/settings/view.js');
const SETTINGS_CSS = read('renderer/social/styles/20-settings.css');
const GLASS_CSS = read('renderer/social/styles/96-glass.css');
const GLASS_JS = read('renderer/social/components/glass.js');

// 2026-09-24 optimize-16 Rail Q — OWNER: "it's always one side tab, never two." The Settings
// rail's own glass plate + scroller are retired; its list is drawn INSIDE the one app sidebar
// (whose plate is the material and whose #tabs is the liquid tablist). What this test keeps
// pinning is the semantic contract: a labelled nav, the indicator, aria-current.
test('Settings rail is a canonical chrome material with a separate semantic scroll owner', () => {
  assert.match(RAIL, /<nav id="tabs" aria-label="Settings sections"\$\{liquidReadyAttr\(\)\}>/);
  assert.match(RAIL, /class="tab-liquid" aria-hidden="true"/);
  assert.match(RAIL, /aria-current="page"/);
  assert.doesNotMatch(RAIL, /class="sn-rail lg/, 'no second glass rail');
  assert.doesNotMatch(VIEW, /renderSettingsRail\(/, 'the chassis draws no rail of its own');
});

// 2026-09-25 optimize-16 w1a (DESIGN-1.6 §2.1 / §5.9): Settings panes are
// OPAQUE and the section list lives in the one app sidebar, so the Settings
// partial declares no rail plane and no glass of its own.
test('Settings panes are opaque: no rail plane, no material filter, the pane paints its own base', () => {
  assert.ok(!/\.sn-rail/.test(SETTINGS_CSS), 'no second rail plane is styled');
  assert.ok(!/backdrop-filter/.test(SETTINGS_CSS), 'no Settings surface owns a material filter');
  const pane = /\.sn-pane \{([\s\S]*?)\n\}/.exec(SETTINGS_CSS);
  assert.ok(pane, 'settings pane rule exists');
  assert.match(pane[1], /background: var\(--sf-base\)/);
  const plate = /\.sn-plate \{([\s\S]*?)\n\}/.exec(SETTINGS_CSS);
  assert.match(plate[1], /background: var\(--sf-raised\)/, 'rows sit on one opaque raised plate');
});

test('Settings pane carries no glass classes and stays a named region', () => {
  assert.match(VIEW, /'<div class="sn-pane">'/);
  assert.doesNotMatch(VIEW, /lg--workbench|data-glass/);
  assert.match(VIEW, /class="sn-pane__content" role="region"/);
  assert.doesNotMatch(RAIL, /lg--frame|lg--overlay/, 'the sidebar list stays a chrome navigation plane');
});

test('Settings rail remains legible if the route glass scan cannot mount it', () => {
  assert.match(GLASS_CSS, /\.sn-rail\.lg:not\(\[data-lg-mounted\]\) \{[\s\S]*?background: var\(--plane-control\)/);
  assert.match(GLASS_CSS, /\.sn-rail\.lg:not\(\[data-lg-mounted\]\) \{[\s\S]*?border: 1px solid var\(--plane-control-rule\)/);
  assert.match(GLASS_CSS, /html\[data-glass="off"\] \.lg__plate \{ background: var\(--sf-raised\); \}/,
    'the existing resolver remains the matte/reduced-transparency authority');
});

test('mounted Settings navigation has a visibly open liquid recipe, not an opaque white plate', () => {
  // The canonical engine mounts the complete, text-safe overlay layer family
  // for chrome rails. This pins the real runtime composition, not merely the
  // `lg` class the renderer happens to emit.
  assert.match(GLASS_JS, /const LAYERS_OVERLAY = \['lens', 'plate', 'tint', 'gloss', 'rim', 'grain'\]/);
  assert.match(GLASS_JS, /el\.classList\.contains\('lg--chrome'\) \? LAYERS_OVERLAY/);
  assert.match(GLASS_JS, /document\.querySelectorAll\('\.lg\[data-glass\]'\)/);

  // At full material, the Settings-only plate is 48% (not the generic 72%
  // light chrome veil), then it closes continuously as the shared glass level
  // approaches its Solid fallback. The tint is resolver/substrate-derived, so
  // the rail reads the surrounding field instead of owning a fixed colour.
  assert.match(GLASS_CSS, /\.sn-rail\.lg \{[\s\S]*?--sn-rail-plate-a: clamp\(\.48, calc\(1 - var\(--glass\) \* \.52\), \.86\)/);
  assert.match(GLASS_CSS, /\.sn-rail\.lg > \.lg__plate \{[\s\S]*?background: color-mix\(in oklab,[\s\S]*?var\(--sn-rail-plate-a\) \* 100%\), transparent\)/);
  assert.match(GLASS_CSS, /\.sn-rail\.lg > \.lg__tint \{[\s\S]*?oklch\(88% var\(--g-edge-c\) var\(--g-edge-h\)/);
  assert.match(GLASS_CSS, /html\[data-mode="dark"\] \.sn-rail\.lg \{[\s\S]*?--sn-rail-plate-a: clamp\(\.58, calc\(1 - var\(--glass\) \* \.42\), \.90\)/);
  assert.match(GLASS_CSS, /html\[data-glass="off"\] \.sn-rail\.lg > \.lg__plate \{ background: var\(--sf-raised\); \}/,
    'the rail-specific plate selector cannot bypass Reduce Transparency/glass-off');
});

// 2026-09-25 optimize-16 w1a: there is no rail band to compact any more (the
// list is in the app sidebar); at narrow widths a row stacks its control
// under its label so nothing leaves the viewport.
test('Settings rows stack at narrow widths so every control stays in the viewport', () => {
  const narrow = /@media \(max-width: 900px\) \{([\s\S]*?)\n\}/.exec(SETTINGS_CSS);
  assert.ok(narrow, 'Settings has a narrow-width contract');
  assert.match(narrow[1], /\.sn-row \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(narrow[1], /justify-self: start/);
});
