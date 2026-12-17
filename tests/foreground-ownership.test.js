'use strict';

// B151 / U6.4 follow-up: route-level foreground ownership census.
//
// The animated backdrop is atmosphere. A settled route-level sentence or
// absence envelope must have a home: normally `.absence-plate` or an equivalent
// token-backed route surface. This is deliberately source-level and
// deterministic: it catches a branch that can regress without requiring an
// Electron launch, fixture data, or a particular viewport.
//
// The ledger also records nested-safe states. Those are expected to inherit a
// card/panel/rail surface and must not be forced to add a second plate.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ledger = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'tests/fixtures/foreground-ownership-ledger.json'), 'utf8',
));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (text) => text
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^\s*\/\/.*$/gm, ' ');

function sliceScope(text, check) {
  const start = text.indexOf(check.start);
  assert.notEqual(start, -1, `missing scope start ${JSON.stringify(check.start)}`);
  const from = start + check.start.length;
  const end = check.end ? text.indexOf(check.end, from) : text.length;
  assert.notEqual(end, -1, `missing scope end ${JSON.stringify(check.end)}`);
  return text.slice(start, end);
}

function assertCheck(check, label) {
  const source = stripComments(read(check.source));
  const scope = check.start ? sliceScope(source, check) : source;
  const matched = (check.requiredAny || []).some((token) => scope.includes(token));
  assert.ok(
    matched,
    `${label}: expected one of ${JSON.stringify(check.requiredAny)} in ${check.source}`,
  );
  for (const token of check.forbiddenAny || []) {
    assert.equal(
      scope.includes(token), false,
      `${label}: forbidden token ${JSON.stringify(token)} is present in ${check.source}`,
    );
  }
}

for (const state of ledger.required) {
  test(`foreground ownership · ${state.route} · ${state.state}`, () => {
    if (state.alternatives) {
      assert.ok(
        state.alternatives.some((check) => {
          try {
            assertCheck(check, state.id);
            return true;
          } catch (_) {
            return false;
          }
        }),
        `${state.id}: no accepted foreground ownership evidence was found`,
      );
      return;
    }
    assertCheck(state, state.id);
  });
}

for (const state of ledger.nestedSafe) {
  test(`foreground ownership · nested-safe · ${state.route} · ${state.state}`, () => {
    assertCheck(state, state.id);
  });
}

for (const masthead of ledger.mastheads || []) {
  test(`foreground ownership · masthead plane · ${masthead.route} · ${masthead.id}`, () => {
    assertCheck(masthead, masthead.id);
  });
}

for (const state of ledger.alreadyCovered) {
  test(`foreground ownership · already covered · ${state.id}`, () => {
    const source = stripComments(read(state.source));
    assert.ok(
      state.requiredAny.some((token) => source.includes(token)),
      `${state.id}: landed plate evidence is missing from ${state.source}`,
    );
  });
}

test('foreground ownership ledger is closed over the six audited absence route families', () => {
  const routes = new Set(ledger.required.map((state) => state.route.split('/')[0]));
  assert.deepEqual([...routes].sort(), ['connections', 'content', 'explore', 'music', 'roster', 'settings']);
});

test('foreground ownership ledger is closed over every reachable route family', () => {
  const owners = ledger.routeOwners || [];
  const routes = owners.map((entry) => entry.route);
  assert.deepEqual(routes.sort(), [
    'connections', 'content', 'explore', 'login', 'music', 'onboarding',
    'roster', 'settings', 'today',
  ]);
});

// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §1.2 Q3 / §2.1): the route
// WORKBENCH is retired — content sits opaque on the window and glass is chrome
// only. The pin is inverted: app.js wraps no routed body in any glass host,
// and the body is committed straight into the #sa-route view-wrap.
test('foreground ownership · ordinary routes are committed unwrapped — no glass workbench host at all', () => {
  const app = read('renderer/social/app.js');
  assert.doesNotMatch(app, /const ROUTE_WORKBENCH_ROUTES = new Set\(\[/, 'the workbench registry is gone');
  assert.doesNotMatch(app, /class="route-workbench lg lg--workbench"/, 'no workbench glass host is emitted');
  assert.doesNotMatch(app, /<div class="route-workbench__content">/, 'no workbench content wrapper either');
  assert.match(app, /const routeInnerHtml = wantRoute \? bodyHtml : null;/, 'the routed body is committed as-is');
});

test('foreground ownership · Settings owns sibling rail and stationary scrollable workbench planes', () => {
  const view = stripComments(read('renderer/social/screens/settings/view.js'));
  const css = stripComments(read('renderer/social/styles/20-settings.css'));
  // 2026-09-25 optimize-16 w1a: Settings panes are OPAQUE (DESIGN-1.6 §2.1
  // "never glass: … Settings panes") — no `.lg` workbench, no data-glass; the
  // pane paints the window's own base rung.
  assert.match(view, /'<div class="sn-pane">'/);
  assert.doesNotMatch(view, /sn-pane lg|data-glass/);
  // 2026-09-24 optimize-16 Scroll K: its content does not scroll (or take a
  // tab stop) on its own — it flows into `main.content`, the one scroll plane.
  assert.match(view, /class="sn-pane__content" role="region"/);
  assert.match(css, /\.sn-pane \{[^}]*background: var\(--sf-base\);/);
  assert.doesNotMatch(css, /\.sn-pane > \.sn-pane__content \{[^}]*overflow-y: auto;/);
});

test('foreground ownership · workbench stays visibly translucent at the Standard detent', () => {
  const glass = read('renderer/social/styles/96-glass.css');
  assert.match(glass, /\.lg--workbench \{[\s\S]*?--g-a: clamp\(\.42, calc\(\.76 - var\(--g-chrome-glass\) \* \.24 - var\(--g-content\) \* \.10\), \.76\)/);
  // Standard resolves to chrome=1/content=0, so the plate is .52 — materially
  // open, unlike the opaque content-frame default. This must read the
  // unshadowed resolver outputs: the frame recipe deliberately rebinds
  // `--glass` to .16 at Standard and would otherwise yield a matte .706.
  const standardPlateAlpha = 0.76 - (1 * 0.24) - (0 * 0.10);
  assert.ok(standardPlateAlpha < 0.60, `Standard workbench alpha must stay open, got ${standardPlateAlpha}`);
});

// 2026-09-25 optimize-16 w1d: identity routes (onboarding, login) share the
// same unwrapped commit as every other route — there is no workbench left to
// share, and no per-route foreground exception list.
test('foreground ownership · identity routes use the same unwrapped commit as every route', () => {
  const app = read('renderer/social/app.js');
  assert.doesNotMatch(app, /ROUTE_FOREGROUND_EXCEPTIONS/);
  assert.doesNotMatch(app, /renderRouteWorkbench\(/);
});

test('foreground ownership · shared routeAbsence emits fixed route-plane classes', () => {
  const text = stripComments(read('renderer/social/components/absence.js'));
  assert.match(text, /export function routeAbsence\(html, \{ className = '' \} = \{\}\)/);
  assert.match(text, /ROUTE_ABSENCE_CLASS_NAMES/);
  assert.match(text, /class="\$\{classes\}"/);
  assert.doesNotMatch(text, /class="\$\{className\}"/);
});

for (const source of new Set(
  ledger.required
    .filter((state) => state.route.split('/')[0] === 'explore')
    .map((state) => state.source),
)) {
  test(`foreground ownership · Explore uses the shared routeAbsence · ${source}`, () => {
    const text = stripComments(read(source));
    assert.match(
      text,
      /\brouteAbsence\(/,
      `${source}: route-level absence must use shared routeAbsence`,
    );
    assert.doesNotMatch(text, /function routeAbsence\(/, `${source}: routeAbsence must not be redefined locally`);
  });
}
