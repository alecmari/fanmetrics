'use strict';

// perf U3 — a navigation commits only the route region.
//
// core/render-regions.js planChromePatch() decides whether two chrome
// templates differ ONLY in navigation slots (sidebar row attributes, header
// freshness, toolbar title, <main> width, the artist switcher, the sidebar's
// middle zone, the history buttons, an island's hash) — in which case app.js
// patches those slots in place instead of rewriting `#sa-chrome`. These tests
// run the REAL layout/shell.js renderShell for every sidebar destination and
// pin: (1) every destination-to-destination pair is patchable, (2) a change
// outside the slots is never patchable (full write), (3) the slot fill is the
// exact template a full write would carry, (4) the app wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const APP_JS = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'), 'utf8');

let renderShell; let R;
test.before(async () => {
  ({ renderShell } = await import(url('layout/shell.js')));
  R = await import(url('core/render-regions.js'));
});

const ARTISTS = [{ id: 'a1', name: 'Elias Thorne' }, { id: 'a2', name: 'Delia Marsh' }];
const SETTINGS_NAV = {
  kind: 'settings',
  html: '<div class="sb-sethead"><button class="tab sb-back" type="button" data-action="sidebar-settings-back" aria-label="Leave Settings">Back</button></div>'
    + '<nav id="setnav"><button class="tab" type="button" data-nav-id="settings-general" aria-current="page" tabindex="0">General</button></nav>',
};

// The 12 sidebar destinations as app.js hands them to renderShell.
const DESTS = {
  today: { route: 'today' },
  audience: { route: 'explore', navSections: { exploreSeg: 'audience' } },
  music: { route: 'music', navSections: { musicSection: 'catalog' } },
  content: { route: 'content' },
  reports: { route: 'explore', navSections: { exploreSeg: 'report' } },
  'event-calendar': { route: 'event-calendar', widthKind: 'reading' },
  files: { route: 'files' },
  connections: { route: 'connections' },
  status: { route: 'status' },
  settings: { route: 'settings', sidebarNav: SETTINGS_NAV },
};

function shellFor(dest, over = {}) {
  const d = DESTS[dest];
  return renderShell({
    workspace: { name: 'Green Door Artists', artists: ARTISTS, user: { name: 'Alec', role: 'Admin' } },
    org: { name: 'Green Door Artists' },
    route: d.route,
    activeArtistId: 'a1',
    bodyHtml: R.CHROME_ROUTE_SLOT,
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    navSections: { musicSection: 'catalog', exploreSeg: 'audience', ...(d.navSections || {}) },
    sidebarNav: d.sidebarNav || null,
    widthKind: d.widthKind || 'workbench',
    collectRole: 'writer',
    canGoBack: true,
    canGoForward: false,
    notifyBellRows: [],
    ...over,
  });
}

test('every destination-to-destination navigation is a slot patch, never a shell rewrite', () => {
  const names = Object.keys(DESTS);
  const tpl = Object.fromEntries(names.map((n) => [n, shellFor(n)]));
  for (const a of names) {
    for (const b of names) {
      if (a === b) continue;
      const plan = R.planChromePatch(tpl[a], tpl[b]);
      assert.ok(plan, `${a} → ${b} must be patchable`);
      assert.ok(plan.ops.length > 0, `${a} → ${b} changes something`);
      for (const op of plan.ops) {
        assert.ok(['nav', 'row', 'hist', 'title', 'width', 'mid', 'outer', 'island', 'body'].includes(op.kind), op.kind);
        // Every value written comes verbatim from the destination's template.
        if (op.raw) assert.ok(tpl[b].includes(op.raw), `${a} → ${b}: ${op.kind} raw is the full-write markup`);
      }
    }
  }
});

test('a sidebar row patch carries the full-render accessibility attributes', () => {
  const plan = R.planChromePatch(shellFor('today'), shellFor('content'));
  const rows = plan.ops.filter((op) => op.kind === 'row');
  const content = rows.find((op) => op.id === 'content');
  const today = rows.find((op) => op.id === 'today');
  assert.match(content.raw, / aria-current="page"/);
  assert.match(content.raw, / tabindex="0"/);
  assert.match(content.raw, / aria-label="Content"/);
  assert.doesNotMatch(today.raw, /aria-current/);
  assert.match(today.raw, / tabindex="-1"/);
  // Rows that did not change are not touched.
  assert.ok(!rows.some((op) => op.id === 'music'), 'an unchanged row is left alone');
});

test('anything outside the navigation slots forces the full write', () => {
  const base = shellFor('today');
  assert.equal(R.planChromePatch(base, shellFor('today', { notice: { kind: 'error', text: 'Disk full' } })), null, 'a notice banner');
  // An org rename only touches slots that are rewritten whole (the sidebar
  // body and the switcher menu), so it patches — and the patch carries the
  // new name verbatim.
  const renamed = shellFor('today', { org: { name: 'Other Org' }, workspace: { name: 'Other Org', artists: ARTISTS, user: { name: 'Alec', role: 'Admin' } } });
  const p = R.planChromePatch(base, renamed);
  if (p) assert.ok(p.ops.some((op) => op.raw && op.raw.includes('Other Org')), 'the rename is carried by a whole-slot op');
  assert.equal(R.planChromePatch(base, shellFor('content', { corruptWarnings: [{ file: 'x.json', reason: 'bad' }] })), null, 'a new banner');
  assert.equal(R.planChromePatch(base, shellFor('today', { collectRole: 'reader' })), null, 'a role change');
  assert.equal(R.planChromePatch(base, shellFor('today', { notifMenuOpen: true })), null, 'an opened popover');
  assert.equal(R.planChromePatch(null, base), null, 'nothing on record');
  assert.equal(R.planChromePatch(base, `${base}<div>tail</div>`), null, 'extra markup');
});

test('identical templates plan zero ops (app.js skips the chrome entirely)', () => {
  const plan = R.planChromePatch(shellFor('music'), shellFor('music'));
  assert.ok(plan);
  assert.equal(plan.ops.length, 0);
});

test('the switcher menu keeps its node when only its island hash moved', () => {
  const plan = R.planChromePatch(shellFor('today'), shellFor('content'));
  assert.ok(!plan.ops.some((op) => op.kind === 'outer' && op.id === 'wsmenu'), 'no menu rewrite');
  const isl = plan.ops.find((op) => op.kind === 'island' && op.id === 'wsmenu');
  assert.ok(isl && /\|content\|/.test(isl.value), 'the hash carries the new route');
});

test('fillChromeSlot reproduces the full-write shell byte for byte', () => {
  const body = '<div id="sa-route" class="view-wrap" data-nav="same"><p>$& $1 body</p></div>';
  const viaSlot = R.fillChromeSlot(shellFor('content'), body);
  const direct = shellFor('content', { bodyHtml: body });
  assert.equal(viaSlot, direct);
});

test('app.js wiring: route-only commits, patch before the write decision, template recorded', () => {
  assert.match(APP_JS, /bodyHtml: CHROME_ROUTE_SLOT,/);
  assert.match(APP_JS, /const plan = lastTpl === shellTpl \? \{ ops: \[\] \} : planChromePatch\(lastTpl, shellTpl\);/);
  assert.match(APP_JS, /if \(!plan \|\| !canApplyChromePatch\(host, plan\)\) return null;\s*noteHost\(host, shellHtml\);/,
    'a patched chrome is recorded as on screen, so the gate sees no shell write');
  // The decision is taken BEFORE the write gates, which then answer "no".
  const decide = APP_JS.indexOf('const _chromePatch = wantChrome ? _planChromeCommit(shellTpl, shellHtml) : null;');
  const gate = APP_JS.indexOf('const _chromeWrites = wantChrome && wouldCommit(_chromeHostEl, shellHtml);');
  assert.ok(decide > -1 && gate > decide);
  assert.match(APP_JS, /if \(_chromePatch && _applyChromePatch\(_chromeHostEl, _chromePatch\)\) _wroteAnything = true;/);
  assert.match(APP_JS, /_chromeTplByHost\.set\(liveChrome, shellTpl\);/);
  // The chrome harvest only runs for a real shell write.
  assert.match(APP_JS, /if \(_chromeWrites\) _harvestRegions\.push\(_chromeHostEl\);/);
});

test('app.js wiring: the view transition swaps prebuilt hosts', () => {
  const start = APP_JS.indexOf('function _commitRender()');
  const body = APP_JS.slice(start, APP_JS.indexOf('function _commitRenderNow()', start));
  const prep = body.indexOf('const apply = _prepareCommit();');
  const vt = body.indexOf('withTransition(');
  assert.ok(prep > -1 && vt > prep, 'the next frame is built before startViewTransition');
  assert.match(body, /try \{ apply\(\); \} finally \{ _vtInCommit = false; \}/);
  assert.match(body, /if \(hasDirtyRegions\(\)\) scheduleCommit\(_commitRender\);/,
    'a request that landed during capture commits on the next frame');
  assert.match(APP_JS, /function _commitRenderNow\(\) \{\s*const apply = _prepareCommit\(\);\s*if \(apply\) apply\(\);\s*\}/);
});
