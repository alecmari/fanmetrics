'use strict';

// Phase 5 — Mode-driven nav composition (renderer/social/layout/shell.js).
//
// TOPBAR UNIT reconciliation (overnight-shell unit 1, docs/v5-redesign/
// OVERNIGHT-SHELL-REDESIGN/KICKOFF.md §4.1): the ratified topbar has NO
// nav-section emphasis class (nav-section--primary) and NO secondary "Tools"
// band (nav--tools) — those zones simply don't exist in the new shell, so
// every assertion that pinned them tested dead structure and has been
// retired outright (no replacement needed; the underlying features were
// removed by the ratified design, not accidentally regressed). The
// sidebar-footer skin-cycle button is gone too — light/dark switching moved
// into the topbar's account-menu popover (`.tb-menu-item[data-action=
// "toggle-theme"]`) — that surviving contract is re-pinned below instead of
// being lost.
//
// The REAL surviving contract from Phase 5 is mode-gated reachability:
//   - Roster: 2026-09-27 optimize-16 nav retires it from the sidebar TAB rows
//     entirely (every mode) — it is reachable through the workspace
//     switcher's "All artists (Roster)" link (layout/shell.js's
//     renderWorkspaceCapsule, always the popover's first row) and the ⌘K
//     palette's cmd-roster-open command instead, for every mode.
//   - Admin: hidden for a non-admin workspaceRole even when a gating menu is
//     open; present only when workspaceRole === 'admin' AND the account (or
//     More) menu is rendered open — Admin is `placement: 'menu'` peripheral
//     chrome now, never a standalone topbar button (KICKOFF §4.1 interim
//     ruling 1).
//
// Coverage:
//   - Artist mode (default / no profile threaded): Roster absent — proves
//     every pre-Phase-5 renderShell({...}) call site (no profileModeId/
//     profile args) still renders correctly.
//   - Manager mode: Roster item appears.
//   - Admin gating: hidden for non-admin workspaceRole; present only inside
//     an open account menu for an admin; absent entirely while both the
//     account menu and More menu are closed (peripheral routes are
//     menu-only — KICKOFF §4.1).
//   - renderNav's mode filter directly (unit-level, no full shell render).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderShell, NAV_ITEMS;

test.before(async () => {
  const mod = await import(rendererUrl('layout/shell.js'));
  renderShell = mod.renderShell;
  NAV_ITEMS = mod.NAV_ITEMS;
});

function baseShellArgs(overrides = {}) {
  return {
    workspace: { artists: [] },
    route: 'dashboard',
    activeArtistId: null,
    bodyHtml: '<div>body</div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

// ── Artist mode (default / unchanged nav) ────────────────────────────────────

// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §5.1 / §1.7 "Sidebar position",
// decision 21): Roster is in the main nav directly after Today, for EVERY
// mode — it is the home for artist setup, not a manager-only door. The
// artist mode still never gets a Tools band or the emphasis class.
test('renderShell with no profile args: Roster has no sidebar TAB row, but is the workspace switcher\'s first door', () => {
  const html = renderShell(baseShellArgs());
  assert.doesNotMatch(html, /data-nav-id="roster"/, 'Roster is retired from the sidebar tab rows (2026-09-27 optimize-16 nav)');
  assert.match(html, /data-action="route" data-route="roster"[^>]*aria-label="All artists \(Roster\)"/,
    'Roster stays one click away via the workspace switcher\'s "All artists" link');
});

test('renderShell with profileModeId explicitly "artist": identical to the no-args case', () => {
  const html = renderShell(baseShellArgs({ profileModeId: 'artist', profile: { skinId: 'studio-dark', modeId: 'artist', motionId: 'calm' } }));
  assert.match(html, /data-route="roster"/);
  assert.doesNotMatch(html, /nav--tools/);
  assert.doesNotMatch(html, /nav-section--primary/, 'Artist mode never gets the emphasis class, even with a profile threaded');
});

// ── Manager mode ──────────────────────────────────────────────────────────────

test('renderShell with profileModeId "manager": Roster stays reachable via the workspace switcher (no mode gate any more)', () => {
  const html = renderShell(baseShellArgs({ profileModeId: 'manager', profile: { skinId: 'studio-dark', modeId: 'manager', motionId: 'calm' } }));
  assert.match(html, /data-route="roster"/);
  assert.doesNotMatch(html, /data-nav-id="roster"/, 'still no sidebar tab row for Roster in manager mode');
});

// ── Admin gating (S8-I1 D1) — REWRITTEN for the topbar's menu-only peripheral routes ──
// Admin is `placement: 'menu'` chrome now (KICKOFF §4.1 interim ruling 1):
// it never renders as a standalone topbar button, only inside the account
// menu / More menu, and only once open — and only for workspaceRole==='admin'.

// U1.1 (audit F-00 / A1) INVERTS this one. It pinned that an admin-role user
// DOES get an Admin row in the open account menu. Admin is a retired route
// now, so the honest pin is the opposite: NO role gets the row, because the
// screen behind it is not reachable. The two sibling tests below (absent for a
// member, absent while menus are closed) still pass unchanged and are kept —
// they now assert the same absence from the other two directions.
test('renderShell: NO Admin menu item renders for ANY workspaceRole (U1.1: admin is a retired route; was "renders for admin")', () => {
  const adminHtml = renderShell(baseShellArgs({ workspaceRole: 'admin', accountMenuOpen: true }));
  assert.doesNotMatch(adminHtml, /data-route="admin"/, 'Admin is retired — no row even for an admin-role user');
  // And no other retired route sneaked into the popover either.
  assert.doesNotMatch(adminHtml, /data-route="data"/, 'Data is retired — no account-menu row');
  // The popover is still a working menu, not emptied by accident.
  assert.match(adminHtml, /data-route="settings"/, 'Settings is still the account menu\'s route row');
});

test('renderShell: Admin menu item is absent when workspaceRole is not "admin", even with the account menu open', () => {
  const html = renderShell(baseShellArgs({ workspaceRole: 'member', accountMenuOpen: true }));
  assert.doesNotMatch(html, /data-route="admin"/, 'Admin route item hidden for a non-admin workspaceRole');
});

test('renderShell: Admin menu item does not render at all while every gating menu is closed (peripheral routes are menu-only, KICKOFF §4.1)', () => {
  const html = renderShell(baseShellArgs({ workspaceRole: 'admin' }));
  assert.doesNotMatch(html, /data-route="admin"/, 'Admin is peripheral chrome — it only renders inside an open account/More menu, never as a standalone topbar button');
});

// MIGRATED (not a Roster/Admin gating contract, but the one still-live
// assertion worth preserving out of the retired "sidebar-footer button is
// the light/dark quick toggle" test): the light/dark toggle survives the
// sidebar→topbar rewrite, relocated into the account-menu popover and
// reusing the already-registered 'toggle-theme' action — no sidebar footer
// exists to house a "skin-cycle-btn" anymore.
// 2026-09-24 optimize-16 (owner decision): four theme modes. The menu item
// cycles Daylight → Dusk → Midnight → Daylight and names its destination.
// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §5.1 "Avatar menu"): the one-way
// cycle becomes a four-way segmented Theme control (Daylight / Dusk /
// Midnight / System), a radiogroup whose checked segment is the current
// choice, applied instantly through the ONE theme event (data-action
// "theme-set"). The quick toggle action stays registered for other callers.
test('renderShell: the account menu carries the four-way Theme control (data-action="theme-set"), checking the current choice', () => {
  const checked = (html) => (html.match(/role="menuitemradio" data-action="theme-set" data-choice="(\w+)" aria-checked="true"/) || [])[1];
  const duskHtml = renderShell(baseShellArgs({ themeMode: 'dark', accountMenuOpen: true }));
  assert.match(duskHtml, /role="group" aria-labelledby="acct-theme-label"/);
  for (const name of ['Daylight', 'Dusk', 'Midnight', 'System']) assert.match(duskHtml, new RegExp(`>${name}</button>`));
  assert.equal(checked(duskHtml), 'dark');
  const midHtml = renderShell(baseShellArgs({
    themeMode: 'dark', theme: { mode: 'dark', darkTone: 'midnight', preset: 'indigo' }, accountMenuOpen: true,
  }));
  assert.equal(checked(midHtml), 'midnight');
  const lightHtml = renderShell(baseShellArgs({
    themeMode: 'light', theme: { mode: 'light', preset: 'indigo' }, accountMenuOpen: true,
  }));
  assert.equal(checked(lightHtml), 'light');
  assert.equal(checked(renderShell(baseShellArgs({ theme: { mode: 'system' }, accountMenuOpen: true }))), 'system');
  const darkHtml = duskHtml;
  // The raw internal skin id must no longer leak into the account menu.
  assert.doesNotMatch(darkHtml, /data-action="profile-cycle-skin"/);
});

// ── Admin stays inline in both modes (not a toolsItem) ───────────────────────
// S8-I1 (D4): Team & Devices retired as its own nav route — Admin (S8-B1)
// supersedes its fleet-health half. This test's original concern (the item
// must not silently land in the Manager-mode Tools band) still applies to
// Admin, which is `adminOnly` gated the same way Roster is `managerOnly`
// gated, not `toolsItem`-flagged.

// U1.1 (audit F-00 / A1): the admin NAV_ITEMS entry is DELETED, so "admin is
// not flagged toolsItem" has no subject. Absence is the stronger form of the
// same guarantee — an entry that does not exist cannot land in a Tools band.
test('admin route has NO NAV_ITEMS entry at all (U1.1: retired; supersedes the "not a toolsItem" pin)', () => {
  assert.equal(NAV_ITEMS.find((i) => i.route === 'admin'), undefined, 'admin is retired — no nav entry');
});

test('NAV_ITEMS: no route is flagged toolsItem (S1-U4: Sync/Export retired, Connections rehomed to Settings)', () => {
  // Sync and Export were the only two NAV_ITEMS ever flagged `toolsItem: true`
  // (Connections was never a NAV_ITEMS entry — it's a settings sub-section).
  // Both retired into the Data screen's own sections this unit, so the Tools
  // band's item set is empty. UNIT 10 (U10-19, 2026-07-24): `renderToolsBand`
  // itself was deleted from layout/shell.js — it had been unreachable since
  // the topbar unit (renderShell never called it) and its surviving sidebar
  // markup was the only thing keeping the dead `.nav-*` CSS family looking
  // live. This assertion is unchanged and still meaningful: it pins that no
  // NAV_ITEMS entry carries the flag, so nothing silently expects a band.
  const toolsRoutes = NAV_ITEMS.filter((i) => i.toolsItem).map((i) => i.route).sort();
  assert.deepEqual(toolsRoutes, []);
  // U1.1 (audit F-00 / D1): the trailing "data is a primary nav item, not a
  // toolsItem" pair is replaced by an absence pin — Data is a retired route
  // and has no nav entry to flag either way.
  assert.equal(NAV_ITEMS.find((i) => i.route === 'data'), undefined, 'data is retired — no nav entry');
});
