import { icon } from '../icons.js';
import { tip } from '../components/kit/tooltip.js';
import { syncDot as kitSyncDot, SYNC_TONES } from '../components/kit/sync-dot.js';
import {
  escapeHtml,
} from '../lib.js';
import { JOURNAL_ENABLED } from '../screens/journal/flag.js';
import { avatar, orgAvatar } from '../components/ui.js';
// 1.9 Plan B, Task 20 (F5): the scope bar and the freshness pill.
import { renderScopeBar, scopeBarHash, SCOPE_BAR_ID } from './scope-bar.js';
import { renderFreshnessPill } from './freshness-pill.js';
// UNIT S4 (10.6b fix): the notification bell's popover reuses the shared
// honest-empty idiom (journal/view.js's `quietNote('No notes yet…')` is the
// precedent) rather than inventing new empty-state markup/CSS.
import { quietNote } from '../components/section-grammar.js';
import { liquidReadyAttr, registerTablist } from '../components/liquid-indicator.js';
import { THEME_CHOICES, themeChoiceOf } from '../theme.js';
import { bellCount, bellParts } from './bell-model.js';
import { renderNotificationMenu } from './bell-panel.js';
import { fmtDay, daysApart } from '../lib/passport-format.js';
import { READER_EXPLANATION } from '../state/collect-role.js';
// 2026-09-27 optimize-16 nav — Releases' launch-window child row reads the
// SAME release-window IPC components/release-window.js already calls
// (window.api.v2.releaseWindows.list, existing channel, no new one).
import { listReleaseWindows } from '../adapters/release-window-adapter.js';
// 2026-09-27 optimize-16 sidebar-zones: the middle zone's two sections reuse
// EXISTING data sources rather than new reads — pins (Today's own pin store)
// and the Releases grid's cover helper (its monogram fallback for a release
// with no artwork on hand, the same honest "missing → monogram" rule).
import { pinsForArtist } from '../adapters/pins-adapter.js';
import { gridCoverHTML } from '../screens/music/catalog/view.js';
// "Up next" send-back (2026-09-27): the release date + saved-window rule
// needs the catalog's own day helpers — the SAME ones the Releases report
// already uses for "out in N days" and week N.
import { releaseDay } from '../screens/music/catalog/report-model.js';
import { todayDay } from '../screens/music/catalog/adapter.js';
// Registry population only (registerActions + registerIslandType), no DOM
// touched at import — the same posture every screens/*/handlers.js has. The
// chrome's delegated behaviour lives there so THIS file stays a pure
// HTML-string renderer. Its ONE installer, initChromeShell(), is U-90's call.
import './chrome-actions.js';
import { isUpNextExpanded } from './chrome-actions.js';

// ═══════════════════════════════════════════════════════════════════════════
// U-03 — THE FLOATING CHROME ISLANDS.
//
// CONTRACT: ELEVATED-APP.html:961-1180 (the SHELL section) and :2349-2412
// (the markup). OWNER RULING 2026-08-17, quoted in the approval register S1
// ("VERY good, i love that look"): the edge-to-edge topbar is RETIRED. Chrome
// is now three floating groups on one fixed, inert rail —
//
//   LEFT    history + the workspace (artist) switcher, in their own capsules.
//           NO WORDMARK: "the product name is not chrome furniture". Product
//           brand `Fanmetrics` lives in <title> and Settings ›
//           Organization; ORG identity (the tenant) renders in the account
//           popover's identity block, never as a product label in the bar.
//   CENTRE  the section tabs in ONE capsule sized to its content, centred on
//           the VIEWPORT (grid 1fr / auto / 1fr, so the island stays on the
//           centreline however wide the side groups get).
//   RIGHT   search (a circle that expands to a field), the live utility
//           capsule, Appearance, Settings, and the account circle.
//
// Everything floats with a real margin from the top and from each other, and
// the page scrolls THROUGH THE GAPS between them — which is the point of the
// layout, not a side effect (`#chrome` and every `.cx` group are
// `pointer-events:none`; only the capsules and popovers take the pointer).
//
// NOTHING HERE IS A BACKDROP ROOT (C-10b). Each capsule is exactly ONE `.lg`,
// i.e. one backdrop-filter element, and both popovers are SIBLINGS of their
// capsule inside a plain `.cx` group — never children of a `.lg`, which is
// what silently kills a lens.
//
// `header.tb` IS KEPT as the chrome element's identity (smoke's
// SHELL_MARKER_SELECTOR = 'header.tb'); it also carries `id="chrome"` so the
// contract's own `#chrome` rules apply to it. `.shell-body` still always
// renders with the docked Journal column as a SIBLING of `<main>` inside it,
// and `<main id="main-content">` is still the focusable landmark.
//
// U16 (2026-09-24 optimize-16, owner: "the 2 step navigation … can be kind of
// annoying"): the CENTRE island is RETIRED. Primary navigation is now a
// left source-list SIDEBAR (SIDEBAR_TREE below; one click to every
// destination, Music's modes and Explore's Audience/Ask/Reports included),
// and the bar keeps LEFT = sidebar toggle + history + page title, RIGHT =
// unchanged. The workspace switcher heads the sidebar. `#tabs` survives as the
// sidebar's nav, so the liquid engine, the route fence and every `#tabs`
// selection rule keep working on the vertical axis.
//
// U-90 HANDOFF — DONE (superseded by U16 above). The island was NAV_ITEMS-DRIVEN: `renderTabs` below
// renders every `NAV_ITEMS` entry with `placement: 'primary'`, in array order.
// U-90 landed the five-tab set (today · content · music · explore ·
// connections) purely by editing that array — no other line of this file
// changed, exactly as U-03 predicted.
// ═══════════════════════════════════════════════════════════════════════════

// ── Notification bell ────────────────────────────────────────────────────────
// U-03 (superseded detail below): relocated from the retired topbar's RIGHT
// zone into the RIGHT group's utility capsule, as an `.iconbtn`.
//
// UNIT S4 (10.6b bug fix — owner report): the bell used to MISROUTE. Its
// data-action was `"route"` with `data-route="music" data-section="pitching"`
// (see the retired A296/U-03 comment this block replaces) — a leftover from
// when the inline pitch-callout panel on Music -> Pitching was treated as the
// product's one notification surface. Nothing about a bell icon says "this
// takes you to Pitching", so a click from ANY screen silently abandoned
// wherever the user was.
//
// THE FIX (S4): the bell now OPENS A POPOVER (`notif-menu-toggle` — same
// toggle / outside-click / Esc / route-clear posture as `account-menu-toggle`;
// see `state.notifMenuOpen`, app.js's dispatcher entry, its outside-click
// listener, its Escape branch, and router/index.js's applyRouteAndClearState)
// instead of navigating anywhere.
//
// PHANTOM-99 FIX (post-U7, owner report — cold audit D2): S4 left the badge
// wired to `state.notificationsUnseen`, a count of UNACKNOWLEDGED PITCH
// CALLOUTS (screens/music/pitching/handlers.js, and app.js's now-retired
// `refreshNotificationsCount()` calling `v2.notifications.loadCallouts`) — a
// real, live number, but from the OLD migration-015 pitch-status surface that
// predates this campaign's information architecture, and one this popover
// never listed: it always rendered `quietNote('No notifications yet.')`
// regardless of the count, so the bell could sit at a permanent "99" (the
// clamp below) while its own popover swore nothing was pending. Two different
// "sources of truth" for one control is exactly the dishonest-badge shape
// this fix closes.
//
// Now that the findings notify lane is real (electron/v2/findings/notify-lane.js,
// migration 046) and has a read-model accessor (`notifyTierRows()`,
// adapters/findings-adapter.js), BOTH the badge and the popover are driven by
// the exact same array — `notifyBellRows`, app.js's shell-level read of
// `notifyTierRows(loadFindingsVM(activeArtistId))` (see the module comment
// above the `_notifyBellRows` cache in app.js). The pin this buys: badge count
// N ⟺ N rows listed in the popover, and count 0 ⟺ no badge at all — there is
// no path left where the two can disagree, because there is only one array.
//
// DESIGN-1.6 §5.1 "Bell" (2026-09-25 optimize-16 w1d): the bell now covers
// BOTH artists and draws from ONE model (layout/bell-model.js). The badge
// prints `bellCount(model)`, which is exactly the Needs-you rows plus the
// Worth-knowing rows the popover marks "new", so the PHANTOM-99 pin above
// still holds in its stronger form: one count definition, shared. (The
// popover header prints no number; §5.1 words it "Alerts · both artists ·
// since you looked {date}".) `notifyBellRows` (the old one-artist array) is still
// accepted and folded into a one-artist model, so every older caller and test
// keeps working.
function _bellModelFrom({ bell, rows }) {
  if (bell && Array.isArray(bell.groups)) return bell;
  const list = Array.isArray(rows) ? rows : [];
  const groups = list.length
    ? [{ id: 'worth', title: 'Worth knowing', rows: list.map((r) => ({
      kind: 'worth', text: r.ttl || '', sub: [r.entity, r.stamp].filter(Boolean).join(' · '),
      artistId: null, target: null, unseen: true,
    })) }]
    : [];
  const model = { groups, quiet: [], writer: true, seenAt: null, tooSmall: null, artistCount: 0 };
  model.count = bellCount(model);
  return model;
}

function renderNotificationBell({ model, open }) {
  const count = bellCount(model);
  const safeCount = Math.min(count, 99);
  const badgeHtml = safeCount > 0
    ? `<span class="notif-badge" aria-hidden="true">${safeCount}</span>`
    : '';
  const hasUnseen = safeCount > 0;
  // The accessible name says what the number adds up, in the same two terms
  // (bell-model bellParts): Needs-you items are to-dos, not news, so they are
  // never called "new" (2026-09-25 optimize-16 w1d fix round).
  const { needs, fresh } = bellParts(model);
  const aria = hasUnseen
    ? ['Alerts', needs > 0 ? `${needs} need you` : null, fresh > 0 ? `${fresh} new` : null].filter(Boolean).join(', ')
    : 'Alerts';

  return `
    <button
      id="notifbtn"
      class="iconbtn notif-bell-btn${hasUnseen ? ' has-unseen' : ''} tb-nodrag"
      type="button"
      data-action="notif-menu-toggle"
      aria-haspopup="dialog"
      aria-expanded="${open ? 'true' : 'false'}"
      aria-label="${escapeHtml(aria)}"
      title="Alerts"
    >
      ${icon('bell', { size: 16 })}
      ${badgeHtml}
    </button>
  `;
}

// 2026-09-27 optimize-16 figure-kit: the popover's rows moved to
// layout/bell-panel.js (renderNotificationMenu), drawn with the shared figure
// kit — one glanceable line per alert, the full sentence in its ⓘ.

// U-90 (W4, ruling C-1 + RUL-07) — THE ROUTE SET.
//
// ARRAY ORDER IS THE TAB ORDER. `renderTabs` below filters this array for
// `placement: 'primary'` and renders it in array order, so the five primary
// entries are laid out in exactly the order ELEVATED-APP.html:4496-4501 draws
// them: **today · content · music · explore · connections**. That is a
// port-as-drawn ordering (L1), not a preference.
//
// RECORDED DEVIATION D-U90-1 — WHERE THE SECTION LABELS LANDED.
// The 'Social'/'Streaming' divider labels are vestigial: nothing renders them
// any more (the island has no dividers), and their only remaining consumers
// are profile.js's `MODE_CONFIGS[…].navGroupEmphasis` (which references the
// two LITERAL STRINGS, never their positions) and tests/nav-crosslinks.test.js
// N-2. The contract's tab order interleaves the two domains — Content and
// Explore are social, Music is streaming — so no placement of two dividers can
// both preserve the drawn tab order AND keep S8-I1's strict domain reading.
// The drawn order wins. The labels are kept, in order, bounding the same
// STORY vs CATALOG+SYSTEM clusters S8-I1's own comment already described:
// 'Social' opens the story cluster (roster · today · content), 'Streaming'
// opens the catalog+system cluster (music · explore · connections · audience ·
// data · settings · admin). N-2's positional assertion is re-expressed against
// this by U-91 in the same commit.
//
// Also changed here, all in the same ruling:
//   · `timeline` DELETED — RUL-07 kills it from the IA (screens/timeline/**
//     and styles/20-timeline.css are deleted; deep links rehome to Content).
//   · `connections` ADDED as the fifth tab (promoted out of Settings).
//   · `audience` DEMOTED from a tab pill to a palette-only entry (see its own
//     comment below) — the chrome draws five pills and no overflow menu.
//   · `roster`, `data`, `settings`, `admin` are untouched: roster keeps its
//     manager-only workspace-popover row (pinned by tests/roster-screen.test.js
//     :670), the other three keep their account-popover 'menu' placement.
// What this file now does with the array:
//   `placement: 'primary'` — a TAB PILL in the centre island (`#tabs`).
//   `placement: 'menu'`    — a row in the account popover (`#acctmenu`).
//                            Settings additionally has its own chrome circle.
//   (none) — roster: reached from the WORKSPACE popover (`#wsmenu`), which is
//            the artist switcher, exactly as KICKOFF §4.1 ruled ("Roster via
//            artist-switcher, top-left"). `managerOnly` still gates it.
// `neverOverflow` is now inert (the island never overflows into a More menu —
// at ≤560px the rail goes TWO ROWS and the island keeps every pill, per the
// contract's own narrow-width ruling). The flag is left on its two entries
// rather than deleted, because tests/profile-mode-nav.test.js pins that
// NAV_ITEMS tolerates per-entry flags and the route set is U-90's tree.
export const NAV_ITEMS = [
  { section: 'Social' },
  // Roster (Phase 5 / D4): Manager-mode landing, hidden in Artist mode (the
  // unchanged default). `managerOnly` is consulted by the workspace popover's
  // roster-row gate below — Artist mode's reachability is untouched (D11/§1.4).
  { route: 'roster', iconName: 'users', label: 'Roster', managerOnly: true },
  // S4-U2 (DESIGN-SPEC §4.1 strangler swap, THE HOME SWAP): Dashboard retires
  // as its own nav entry — Today (screens/today/**, the editorial briefing)
  // replaces it in the exact same slot AND is the app's home route. Old
  // data-route="dashboard" deep links still resolve via REHOMED_ROUTES.
  { route: 'today', iconName: 'dashboard', label: 'Today', placement: 'primary', neverOverflow: true },
  // S6-C5 (THE CONTENT SWAP): Posts retires — Content (screens/content/**,
  // the Library · Comments · conditional Post pill merge) replaces it. U-90
  // also folds the retired Timeline's calendar surface in here (RUL-07).
  { route: 'content', iconName: 'film', label: 'Content', placement: 'primary' },
  { section: 'Streaming' },
  // S5-M4 (THE MUSIC SWAP): Discography and Playlisting retire — Music
  // (screens/music/**, the three-pill Catalog · Pitching · conditional Release
  // merge) replaces both.
  { route: 'music', iconName: 'disc', label: 'Music', placement: 'primary' },
  // S2-X4 (DESIGN-SPEC §4.3 strangler swap): Trends and Compare retire —
  // Explore (screens/explore/**) replaces both, with its own 'compare' canvas
  // mode standing in for the former standalone Compare screen.
  { route: 'explore', iconName: 'trending-up', label: 'Explore', placement: 'primary' },
  // U-90 (ruling C-1): Connections is PROMOTED out of Settings into a
  // first-class route and the island's fifth tab (ELEVATED-APP.html:4496-4501
  // `TABS`). screens/connections/** was built at W1c and registered by its own
  // index.js; this entry plus the barrel import plus the REHOMED_ROUTES
  // deletion are the three halves that make it reachable.
  { route: 'connections', iconName: 'link', label: 'Connections', placement: 'primary' },
  // U2.3 (audit F-32/F-23, owner gate G3): the 'audience' entry is DELETED.
  // U-90 left it here placement-less precisely so the ⌘K palette would keep
  // indexing it (core/nav-index.js indexes every NAV_ITEMS entry that carries a
  // `route`, placement or not) — which made this one line the standalone
  // screen's last shipped doorway, and the palette its only discoverable one.
  // G4 asked whether Audience deserved a tab seat; G3 answered the prior
  // question instead: it should not be a route at all, because Explore's own
  // Audience segment already owns that purpose and two unlabeled audience
  // authorities is the defect. Removing the entry removes the palette row with
  // it, so 'audience' now resolves to Today with its own retirement toast
  // (core/retired-routes.js's RETIRED_ROUTE_NOTICES) — the same fail-closed
  // shape the Data/Admin entries took at U1.1.
  // U1.1 (audit F-00 / D1 + A1): the 'data' and 'admin' entries are DELETED.
  // Both named RETIRED routes (router/index.js's RETIRED_ROUTES), so their
  // account-popover rows were the shell's last shipped doorways onto a chassis
  // the beta does not ship — clicking either now resolves to Today with the
  // retirement toast, which is honest but is not something a nav item should
  // ever DO. Removing the entries also removes them from the ⌘K palette, since
  // core/nav-index.js indexes exactly this array (F-17's other half is the
  // role/generation filter in buildRouteEntries).
  //
  // Settings is now the SOLE `placement: 'menu'` entry. The account popover's
  // route-row block is bracketed by two `.menusep` separators
  // (accountMenuHtml below) — with one row between them that still reads as a
  // deliberate single-item group (identity · org / Settings / theme toggle),
  // so both separators stay.
  { route: 'settings', iconName: 'settings', label: 'Settings', placement: 'menu' },
];

// ── U16 (2026-09-24 optimize-16) · ONE-STEP NAVIGATION: THE SIDEBAR ─────────
// OWNER (2026-09-24): "the 2 step navigation (main nav, and sub nav) can be
// kind of annoying … feel free to reorganize as long as all data is still
// reachable." The centred tab island is RETIRED; every destination is now one
// click away in a macOS source-list sidebar. SIDEBAR_TREE is the ONE ordered
// description of it — the sidebar markup, ⌘1…⌘7 (app.js), the page title and
// the ⌘K palette's "Go to" list (core/nav-index.js) all read this array, so the
// four can never disagree about what exists or in what order.
//
// Every entry names an EXISTING destination through an EXISTING mechanism:
//   · `route`   — a registered route (router/index.js navigateTo);
//   · `section` — Music's own `musicSection` (app.js's route afterClear seed,
//                 or `music-subnav-select` when Music is already open);
//   · `seg`     — Explore's own `exploreSeg` (app.js's route afterClear seed,
//                 or Explore's `a-seg` when Explore is already open).
// Audience and Reports are PROMOTED out of Explore's segment row.
// NAV_ITEMS above is untouched: it is still the route REGISTRY the palette's
// role/mode filter and the account popover read.
//
// 2026-09-27 optimize-16 sidebar (owner-approved second pass): five FIXED
// rows — Today · Audience · Releases · Content · Reports. Pitching (and its
// Playlists child) is FOLDED BACK into Releases rather than kept as its own
// top-level row: it no longer has a sidebar seat of its own, the same
// no-seat-but-still-reachable shape Roster and Ask already take (see
// core/nav-index.js's cmd-pitching-open, mirroring cmd-roster-open /
// cmd-ask-open). The Releases screen carries a "Pitching log ›" link
// (screens/music/view.js) and each release page's Placements card links to
// Pitching too (screens/music/release/page.js) — both plain
// `data-action="route" data-route="music" data-section="pitching"` visits,
// so the route and its handlers are UNCHANGED; only the sidebar seat moves.
// Roster and Ask stay retired from the tree exactly as the prior ruling left
// them (still reachable via ⌘K / Today's "All artists" link / the toolbar
// search).
export const SIDEBAR_TREE = Object.freeze([
  { id: 'today', label: 'Today', iconName: 'dashboard', route: 'today' },
  { id: 'audience', label: 'Audience', iconName: 'globe', route: 'explore', seg: 'audience' },
  // The parent row is Catalog under the hood (musicSection stays 'catalog');
  // its label is "Releases" per the owner-approved nav. `music-release-*`,
  // the launch-window child, is DYNAMIC (the current artist's own release
  // inside its release window) and is appended at render time by
  // renderTabs — it has no place in this static, test-enumerated tree.
  { id: 'music', label: 'Releases', iconName: 'disc', route: 'music', section: 'catalog' },
  { id: 'content', label: 'Content', iconName: 'film', route: 'content' },
  { id: 'reports', label: 'Reports', iconName: 'report', route: 'explore', seg: 'report' },
  // 1.7 U0 (owner 2026-10-01: "Calendar is the 6th sidebar row"): the
  // cross-artist events calendar. Route id is `event-calendar`, NOT
  // `calendar` — `calendar` is a live REHOMED_ROUTES alias onto Content's
  // post calendar and every existing post-calendar link still lands there.
  // While this route is open the switcher shows the org state (All artists).
  { id: 'event-calendar', label: 'Calendar', iconName: 'calendar', route: 'event-calendar' },
]);

// The bottom of the sidebar (DESIGN-1.6 §5.1 item 3): Connections (writers
// only — readers lose the item, decision 4 — with a NEUTRAL count capsule of
// the captures to do, hidden when 0 or unreadable) and Settings.
export const SIDEBAR_FOOTER = Object.freeze([
  // 1.7 U0: Files heads the Manage footer. NOT writerOnly (owner override
  // 2026-10-01): a reader Mac keeps its own files; they never cross Macs.
  { id: 'files', label: 'Files', iconName: 'file', route: 'files' },
  { id: 'connections', label: 'Connections', iconName: 'link', route: 'connections', writerOnly: true },
  // 1.6 B5: "Is everything working?" — every role sees it (a reader's Mac has
  // a disk, a backup and an update too). The red dot is the `statusRed` prop.
  { id: 'status', label: 'Status', iconName: 'shield', route: 'status' },
  { id: 'settings', label: 'Settings', iconName: 'settings', route: 'settings' },
]);

// ⌘1…⌘6 follow the sidebar's own top-level order.
export const SIDEBAR_SHORTCUTS = Object.freeze(SIDEBAR_TREE.map((item) => item.id));

// The kit's tooltip refuses a label over 60 characters (components/kit/
// tooltip.js); a longer title draws no tip.
const TITLE_TIP_MAX = 60;

/**
 * syncTitleTip(doc) -> true when the toolbar title is cut. SHARED-F4: the
 * title ends in an ellipsis when the top bar has no room for it
 * (03-sidebar.css); while it is cut it carries a kit tip (data-tip) with the
 * whole title, and the tip goes when the whole title shows again. Layout
 * only: it reads the title's widths and writes nothing else.
 */
export function syncTitleTip(doc) {
  let el = null;
  try { el = doc && typeof doc.querySelector === 'function' ? doc.querySelector('#chrome [data-nav-title]') : null; } catch (_) { el = null; }
  if (!el) return false;
  const full = String(el.textContent || '').replace(/\s+/g, ' ').trim();
  const cut = !!full && Number(el.scrollWidth) > Number(el.clientWidth) + 1;
  const want = cut && full.length <= TITLE_TIP_MAX ? full : null;
  const has = el.getAttribute('data-tip');
  if (want && has !== want) el.setAttribute('data-tip', want);
  if (!want && has != null) el.removeAttribute('data-tip');
  return cut;
}

/**
 * sidebarCurrentId(route, { musicSection, exploreSeg }) → the id of the ONE
 * sidebar row that is "here", or null for a route the sidebar does not seat
 * (a dev screen, Explore's un-promoted Investigations/Compare
 * segments, and now Music's Pitching/Playlists sections — 2026-09-27
 * optimize-16 sidebar: Pitching has no row any more, so those sections
 * highlight nothing, the same owner-approved fallback Ask's retirement
 * already established). Music's release dossier ('release') has no child
 * row of its own, so the Releases parent carries it. Roster is retired from
 * the tree but is still a real route (reachable via ⌘K / Today's "All
 * artists" link). SHARED-F4 (live look): on Roster no row of the tree is
 * current. The switcher's "All artists (Roster)" row is the one that carries
 * aria-current="page" there, so Today no longer carries it too (two rows
 * said "you are here" at once). The page title still seats Roster under
 * Today (_seatedRowId).
 */
export function sidebarCurrentId(route, sections = {}) {
  // 1.9 R5: the first-run Welcome (route 'onboarding', app.js boot) is the
  // app's landing, so its home row, Today, is lit. The page title keeps
  // _seatedRowId (Welcome has no title, as before).
  if (route === 'onboarding') return 'today';
  if (route === 'roster') return null;
  return _seatedRowId(route, sections);
}

function _seatedRowId(route, sections = {}) {
  const s = sections || {};
  if (route === 'roster') return 'today';
  if (route === 'music') {
    if (s.musicSection === 'pitching' || s.musicSection === 'playlists') return null;
    return 'music'; // catalog, release, or anything else the Releases pane owns
  }
  if (route === 'explore') {
    if (s.exploreSeg === 'audience') return 'audience';
    if (s.exploreSeg === 'report') return 'reports';
    return null; // investigations / compare: reachable via ⌘K, no sidebar row
  }
  if (SIDEBAR_TREE.some((item) => item.id === route) || SIDEBAR_FOOTER.some((item) => item.id === route)) {
    return route;
  }
  return null;
}

/**
 * sidebarDestinations() → every sidebar row, flattened in draw order, each
 * with its parent's label when it has one. Consumed by core/nav-index.js so
 * the palette's "Go to" list mirrors the sidebar exactly.
 */
export function sidebarDestinations({ profileModeId = 'artist', collectRole = 'writer' } = {}) {
  void profileModeId; // kept for call-site stability: no row is mode-gated any more (w1d)
  const out = [];
  for (const item of SIDEBAR_TREE) {
    out.push({ ...item, parentLabel: null });
    for (const child of item.children || []) out.push({ ...child, parentLabel: item.label });
  }
  for (const item of SIDEBAR_FOOTER) {
    if (item.writerOnly && collectRole === 'reader') continue;
    out.push({ ...item, parentLabel: null });
  }
  return out;
}

// The page title in the slim top bar: the current row's label, with its
// parent in front when it has one (no sidebar row has a static child any
// more since 2026-09-27's Pitching fold-in, but the parent/child shape stays
// for any future child row). Routes the sidebar does not seat fall back to
// their NAV_ITEMS label; nothing is invented.
function pageTitleParts(route, currentId, sections) {
  const s = sections || {};
  for (const item of [...SIDEBAR_TREE, ...SIDEBAR_FOOTER]) {
    if (item.id === currentId) {
      if (item.id === 'music' && s.musicSection === 'release') return { parent: item.label, leaf: (typeof s.releaseTitle === 'string' && s.releaseTitle.trim()) ? s.releaseTitle.trim() : 'Release' };
      return { parent: null, leaf: item.label };
    }
    for (const child of item.children || []) {
      if (child.id === currentId) return { parent: item.label, leaf: child.label };
    }
  }
  const nav = NAV_ITEMS.find((item) => item.route && item.route === route);
  return nav ? { parent: null, leaf: nav.label } : null;
}

// The action a row dispatches. OFF its route, a row is a plain
// `data-action="route"` link carrying its section/seg seed (app.js's route
// afterClear hook). ON its route, it dispatches the screen's OWN in-page
// switch — the exact action the in-page pills dispatch — so a sidebar click is
// never a second, parallel navigation path and never reloads the screen.
function sidebarActionAttrs(item, route) {
  if (item.route === 'music' && item.section && route === 'music') {
    return `data-action="music-subnav-select" data-value="${escapeHtml(item.section)}"`;
  }
  if (item.route === 'explore' && item.seg && route === 'explore') {
    return `data-action="a-seg" data-v="${escapeHtml(item.seg)}"`;
  }
  return `data-action="route" data-route="${escapeHtml(item.route)}"`
    + (item.section ? ` data-section="${escapeHtml(item.section)}"` : '')
    + (item.seg ? ` data-seg="${escapeHtml(item.seg)}"` : '');
}

// One row. `.tab` is the liquid engine's item class (`#tabs` is registered
// below on the y axis); the label is a real text node, so the button's
// accessible name is exactly what is drawn. In the collapsed rail the label
// span becomes the hover/focus tooltip (03-sidebar.css) — no title attribute
// (the native tooltip would double the styled one). Rail Q (2026-09-24
// optimize-16): the button also carries aria-label = the same escaped label,
// so an icon-only row is named even where the visually hidden span is not
// read (Music's parent label is clipped to 1px in the rail).
function sidebarRow(item, { route, currentId, focusId, sub = false, holds = false, shortcut = null, count = null, countNoun = '', dot = false }) {
  const current = item.id === currentId;
  const cls = sub ? 'tab tab--sub' : 'tab';
  // w1d: a NEUTRAL count capsule (Connections: captures to do). Printed only
  // for a real count above zero; the accessible name carries it in words.
  const hasCount = Number.isInteger(count) && count > 0;
  const aria = hasCount ? `${item.label}, ${count} ${countNoun}` : item.label;
  // 1.6 B5: the Status dot is never colour alone — the name says it.
  const ariaFull = dot ? `${aria}, needs you` : aria;
  return `<button class="${cls}" type="button" ${sidebarActionAttrs(item, route)}`
    + ` data-nav-id="${escapeHtml(item.id)}"`
    + `${current ? ' aria-current="page"' : ''}`
    + `${holds ? ' data-holds="1"' : ''}`
    + ` tabindex="${item.id === focusId ? '0' : '-1'}"`
    + `${shortcut ? ` aria-keyshortcuts="Meta+${shortcut}"` : ''}`
    + ` aria-label="${escapeHtml(ariaFull)}">`
    + `<span class="sb-ic" aria-hidden="true">${icon(item.iconName, { size: sub ? 14 : 16 })}</span>`
    + `<span class="sb-label">${escapeHtml(item.label)}</span>`
    + (hasCount ? `<span class="sb-count" aria-hidden="true">${escapeHtml(String(count))}</span>` : '')
    + (dot ? `<span class="sb-statusdot" aria-hidden="true"></span>` : '')
    + `</button>`;
}

// ── Releases' launch-window child row (2026-09-27 optimize-16 nav) ─────────
// The current artist's own release that is inside its release window RIGHT
// NOW — the same window components/release-window.js reads (migration 059,
// window.api.v2.releaseWindows.list). Cached per artist and refreshed
// lazily, fire-and-forget: a render never blocks on the IPC round-trip, and
// app.js's own render loop (it repaints at least once a second while the app
// is open — see refreshNotifyBell's precedent) picks up a landed answer on
// its next pass, exactly like the bell's own `_bellQueue` cache.
const _navReleaseCache = new Map(); // accountId → { row, windows, at, loading }
const NAV_RELEASE_TTL_MS = 60 * 1000;

function _computeNavReleaseRow(windows, today) {
  const list = Array.isArray(windows) ? windows : [];
  const w = list.find((x) => x && x.state === 'running');
  if (!w) return null;
  const title = String(w.releaseTitle || w.titleWhenSet || 'Untitled release');
  const notOutYet = today && w.releaseDay && String(w.releaseDay) > String(today);
  const label = notOutYet
    ? `${title} · out ${fmtDay(w.releaseDay)}`
    : `${title} · week ${Math.max(1, Math.ceil((Number(w.dayN) || 1) / 7))}`;
  return { releaseId: w.releaseRef, label };
}

// Synchronous read of the cache; starts (but never awaits) a refresh on a
// miss or a stale entry. Returns null while nothing has landed yet or the
// artist has no release currently inside its window — both render as "no
// row", per spec. `windows` (the raw list this pass fetched) rides along in
// the SAME cache entry so the sidebar's "Up next" zone (below) shares this
// one IPC round-trip rather than starting a second.
function _navReleaseRow(accountId) {
  if (!accountId) return null;
  const hit = _navReleaseCache.get(accountId);
  if (hit && (hit.loading || Date.now() - hit.at <= NAV_RELEASE_TTL_MS)) return hit.row;
  _navReleaseCache.set(accountId, { row: hit ? hit.row : null, windows: hit ? hit.windows : null, at: Date.now(), loading: true });
  listReleaseWindows(accountId).then((res) => {
    const ready = res && res.status === 'ready';
    const row = ready ? _computeNavReleaseRow(res.windows, res.today) : (hit ? hit.row : null);
    const windows = ready ? res.windows : (hit ? hit.windows : null);
    _navReleaseCache.set(accountId, { row, windows, at: Date.now(), loading: false });
  }).catch(() => {
    _navReleaseCache.set(accountId, { row: hit ? hit.row : null, windows: hit ? hit.windows : null, at: Date.now(), loading: false });
  });
  return hit ? hit.row : null;
}

// ── "Up next" (2026-09-27 optimize-16 sidebar-zones; send-back correction) ──
// OWNER: Up next = the next upcoming release(s) BY RELEASE DATE, plus any
// release currently inside its launch window — a SAVED window (the same
// release-windows cache above), or else, when nothing was saved, the first
// 28 days after release (the release page's own suggested default — see
// release-windows-read-model.js SUGGESTED_DAYS). A release with no window at
// all and no future release date (e.g. an old single, day 40+) shows nothing.
//
// Source: the catalog's own release list (id/title/releaseDate/artworkUrl —
// the exact fields adapters/discography-adapter.js's mapRelease reads off
// the SAME raw IPC payload window.api.v2.discography.load already returns,
// no new channel), lazily cached below with the same fire-and-forget/TTL
// posture as the release-windows fetch above, so a route that never visited
// Music still gets real rows on this Mac's next render pass.
const DEFAULT_WINDOW_DAYS = 28;

function _computeUpNextRows(releases, windows, todayD) {
  const list = Array.isArray(releases) ? releases : [];
  if (!todayD || !list.length) return [];
  const windowByRef = new Map();
  for (const w of (Array.isArray(windows) ? windows : [])) {
    if (w && w.releaseRef != null) windowByRef.set(String(w.releaseRef), w);
  }
  const rows = [];
  for (const r of list) {
    if (!r || r.id == null) continue;
    const id = String(r.id);
    const day = releaseDay(r.releaseDate);
    if (!day) continue;
    const daysTo = daysApart(todayD, day); // > 0: not out yet
    const w = windowByRef.get(id);
    let status = null;
    let sortKey = null;
    if (daysTo != null && daysTo > 0) {
      // Not out yet — always "up next" by release date, window or not.
      status = `in ${daysTo} day${daysTo === 1 ? '' : 's'}`;
      sortKey = 1000 + daysTo; // currently-running windows (below) sort first
    } else if (w) {
      // Out already, with a SAVED window — trust its own computed state.
      if (w.state === 'running') {
        const dayN = Math.max(1, Number(w.dayN) || 1);
        status = `week ${Math.ceil(dayN / 7)}`;
        sortKey = 0;
      }
    } else {
      // Out already, no saved window — the implicit default: first 28 days.
      const elapsed = daysApart(day, todayD); // >= 0 once released
      if (elapsed != null && elapsed >= 0 && elapsed < DEFAULT_WINDOW_DAYS) {
        status = `week ${Math.ceil((elapsed + 1) / 7)}`;
        sortKey = 0;
      }
    }
    if (status == null) continue;
    rows.push({ releaseId: r.id, title: String(r.title || 'Untitled release'), status, artworkUrl: r.artworkUrl || null, _sort: sortKey });
  }
  rows.sort((a, b) => a._sort - b._sort);
  return rows;
}

// The catalog's release list, cached the SAME way `_navReleaseRow` caches
// release-windows above: synchronous read of the last landed answer, with a
// fire-and-forget refresh on a miss/stale entry. Calls the exact IPC method
// adapters/discography-adapter.js's loadDiscographyVM already calls — reading
// `res.releases` directly (the raw, unmapped rows) rather than importing that
// whole adapter, since the sidebar needs only id/title/releaseDate/artworkUrl
// and mapRelease's badge/spark/share work would be wasted here.
const _discographyCache = new Map(); // accountId → { releases, at, loading }
const DISCOGRAPHY_TTL_MS = 60 * 1000;

function _hasDiscographyApi() {
  return typeof window !== 'undefined' && window.api && window.api.v2
    && window.api.v2.discography && typeof window.api.v2.discography.load === 'function';
}

function _upNextReleaseList(accountId) {
  if (!accountId) return [];
  const hit = _discographyCache.get(accountId);
  if (hit && (hit.loading || Date.now() - hit.at <= DISCOGRAPHY_TTL_MS)) return hit.releases || [];
  _discographyCache.set(accountId, { releases: hit ? hit.releases : [], at: Date.now(), loading: true });
  (_hasDiscographyApi() ? window.api.v2.discography.load(accountId) : Promise.resolve(null))
    .then((res) => {
      const releases = res && Array.isArray(res.releases) ? res.releases : (hit ? hit.releases : []);
      _discographyCache.set(accountId, { releases, at: Date.now(), loading: false });
    })
    .catch(() => {
      _discographyCache.set(accountId, { releases: hit ? hit.releases : [], at: Date.now(), loading: false });
    });
  return hit ? (hit.releases || []) : [];
}

// Synchronous read, same cache-miss-triggers-a-refresh posture as
// `_navReleaseRow` (it calls that function to (re)start the shared
// release-windows fetch; `_upNextReleaseList` starts its own release-list
// fetch the same way). When neither has landed yet (a fresh Mac, first
// render, nothing cached), this honestly returns [] — no row, not a guess.
function _upNextRows(accountId) {
  if (!accountId) return [];
  _navReleaseRow(accountId); // ensures the shared release-windows cache entry exists/refreshes
  const hit = _navReleaseCache.get(accountId);
  const releases = _upNextReleaseList(accountId);
  return _computeUpNextRows(releases, hit ? hit.windows : null, todayDay());
}

// The launch-window row's own markup — not a `sidebarRow()` call, since it
// dispatches the release page's own 'open-release' action (music/release/
// handlers.js), the exact mechanism catalog-cards.js / rail.js already use,
// rather than a route/section/seg triple.
function _navReleaseRowHtml(row, { focusId } = {}) {
  if (!row) return '';
  const navId = `music-release-${row.releaseId}`;
  return `<button class="tab tab--sub" type="button" data-action="open-release" data-drill data-drill-mode="descend"`
    + ` data-release-id="${escapeHtml(String(row.releaseId))}" data-id="${escapeHtml(String(row.releaseId))}"`
    + ` data-nav-id="${escapeHtml(navId)}"`
    + ` tabindex="${navId === focusId ? '0' : '-1'}"`
    + ` aria-label="${escapeHtml(row.label)}">`
    + `<span class="sb-ic" aria-hidden="true">${icon('bolt', { size: 14 })}</span>`
    + `<span class="sb-label">${escapeHtml(row.label)}</span>`
    + `</button>`;
}

// ── The sidebar's MIDDLE zone (2026-09-27 optimize-16 sidebar-zones) ────────
// "Up next" (live/upcoming releases) and "Pinned" (this artist's Today pins),
// each shown only when it has content. Neither is the liquid tablist's own
// list (#tabs) — these are convenience shortcuts, not routes of their own —
// so their rows are always tabindex="-1" (reachable by pointer/Tab-through,
// never a roving-tabindex stop) exactly like the Releases launch-window row
// above.

// One "Up next" row: a 20px cover (the Releases grid's own cover helper,
// carrying the release's REAL artworkUrl when the catalog has one — missing
// artwork honestly falls back to the SAME monogram tile the Releases grid
// shows) + the title + one status line computed from TODAY. `{ vt: false }`
// skips the cover helper's view-transition tag: this row and the Releases
// grid's own card can both be on screen at once (sidebar + main content),
// and two live nodes sharing one view-transition name is a real collision
// the grid itself never risks (only one grid is ever mounted at a time).
function _upNextRowHtml(row, mediaCache) {
  const coverHtml = gridCoverHTML({ id: row.releaseId, title: row.title, artworkUrl: row.artworkUrl || null }, mediaCache || {}, { vt: false });
  return `<button class="tab tab--sub sb-zonerow" type="button" data-action="open-release" data-drill data-drill-mode="descend"`
    + ` data-release-id="${escapeHtml(String(row.releaseId))}" data-id="${escapeHtml(String(row.releaseId))}"`
    + ` tabindex="-1" aria-label="${escapeHtml(`${row.title}, ${row.status}`)}">`
    + `<span class="sb-zonecover" aria-hidden="true">${coverHtml}</span>`
    + `<span class="sb-zonetext"><span class="sb-label">${escapeHtml(row.title)}</span>`
    + `<span class="sb-zonemeta">${escapeHtml(row.status)}</span></span>`
    + `</button>`;
}

// One "Pinned" row. A pin carries its own route/section (captured at pin
// time by pinTargetFrom) or, for a release pin, the release id — reusing the
// exact 'open-release' / 'route' actions every other doorway in this file
// already dispatches, never a new navigation path.
function _pinRowHtml(pin) {
  const label = String(pin.label || '').trim() || 'Untitled';
  const attrs = pin.kind === 'release'
    ? `data-action="open-release" data-drill data-drill-mode="descend" data-release-id="${escapeHtml(String(pin.ref))}" data-id="${escapeHtml(String(pin.ref))}"`
    : `data-action="route" data-route="${escapeHtml(pin.route || 'today')}"${pin.section ? ` data-section="${escapeHtml(pin.section)}"` : ''}`;
  return `<button class="tab tab--sub sb-zonerow" type="button" ${attrs} tabindex="-1" aria-label="${escapeHtml(label)}">`
    + `<span class="sb-ic" aria-hidden="true">${icon('pin', { size: 14 })}</span>`
    + `<span class="sb-label">${escapeHtml(label)}</span>`
    + `</button>`;
}

/**
 * renderSidebarMiddle(activeArtistId, mediaCache) → the "Up next" + "Pinned"
 * zone's HTML, or '' when neither has content (each section is independently
 * omitted, per spec — a zone that would render empty draws nothing, not an
 * empty header). `mediaCache` is the SAME live cover cache renderShell
 * already threads to the campaign strip (154-6 A1) — passed through so a
 * cover that resolves after this paint can still repaint via coverSlot.
 */
function renderSidebarMiddle(activeArtistId, mediaCache) {
  if (!activeArtistId) return '';
  const upNextAll = _upNextRows(activeArtistId);
  const expanded = isUpNextExpanded(activeArtistId);
  const upNextShown = expanded ? upNextAll : upNextAll.slice(0, 3);
  const moreHtml = (!expanded && upNextAll.length > 3)
    ? `<button class="tab tab--sub sb-zonemore" type="button" data-action="sb-upnext-more"`
      + ` data-artist-id="${escapeHtml(String(activeArtistId))}" tabindex="-1">Show more</button>`
    : '';
  const upNextHtml = upNextShown.length
    ? `<div class="sb-zone" role="group" aria-label="Up next">`
      + `<p class="sb-zonehead">Up next</p>`
      + upNextShown.map((row) => _upNextRowHtml(row, mediaCache)).join('')
      + moreHtml
      + `</div>`
    : '';

  const pins = pinsForArtist(activeArtistId).slice(0, 5);
  const pinnedHtml = pins.length
    ? `<div class="sb-zone" role="group" aria-label="Pinned">`
      + `<p class="sb-zonehead">Pinned</p>`
      + pins.map(_pinRowHtml).join('')
      + `</div>`
    : '';

  return (upNextHtml || pinnedHtml) ? `<div class="sb-mid">${upNextHtml}${pinnedHtml}</div>` : '';
}

// The primary nav. No row carries a static `children` list any more (2026-09-27
// optimize-16 sidebar: Pitching's Playlists child folded back with it), but
// the `.sb-sub` group machinery stays generic. Releases' launch-window row is
// the one DYNAMIC addition, appended to its own `.sb-sub` group when a
// window is live.
function renderTabs(route, { currentId, focusId, activeArtistId = null } = {}) {
  return SIDEBAR_TREE.map((item, i) => {
    const children = item.children || [];
    const navRowHtml = item.id === 'music' ? _navReleaseRowHtml(_navReleaseRow(activeArtistId), { focusId }) : '';
    const holds = children.some((c) => c.id === currentId);
    const row = sidebarRow(item, { route, currentId, focusId, holds, shortcut: String(i + 1) });
    if (!children.length && !navRowHtml) return row;
    const subRows = children
      .map((child) => sidebarRow(child, { route, currentId, focusId, sub: true }))
      .join('');
    return `<div class="sb-group">${row}`
      + `<div class="sb-sub" role="group" aria-label="${escapeHtml(item.label)}">${subRows}${navRowHtml}</div></div>`;
  }).join('');
}

// The "⟳ N captures to do ›" row (2026-09-27 optimize-16 sidebar-zones):
// REPLACES the plain Connections row for writers (readers never had either).
// Opens Connections via the exact same 'route' action every plain row
// dispatches.
//
// 1.9 Plan B, Task 21 (F7, D6): the number is capturesLeft's `total`
// (layout/bell-model.js), the one count Today and the Connections header
// print too. It takes the "needs you" tone only when some of them are urgent
// (`urgent > 0`), and the tone is never the only signal: the glyph turns
// from the refresh mark to the clock and the name says how many need you.
function _captureBadgeRowHtml({ total, urgent }, { route, currentId, focusId }) {
  const label = `${total} ${total === 1 ? 'capture' : 'captures'} to do`;
  const name = urgent > 0 ? `${label}, ${urgent} ${urgent === 1 ? 'needs' : 'need'} you` : label;
  const current = currentId === 'connections';
  return `<button class="tab sb-capturebadge${urgent > 0 ? ' sb-capturebadge--needs' : ''}" type="button" data-action="route" data-route="connections"`
    + ` data-nav-id="connections"`
    + `${current ? ' aria-current="page"' : ''}`
    + ` tabindex="${focusId === 'connections' ? '0' : '-1'}"`
    + ` aria-label="${escapeHtml(name)}">`
    + `<span class="sb-ic" aria-hidden="true">${icon(urgent > 0 ? 'clock' : 'refresh', { size: 16 })}</span>`
    + `<span class="sb-label">${escapeHtml(`${label} ›`)}</span>`
    + `<span class="sb-count" aria-hidden="true">${escapeHtml(String(total))}</span>`
    + `</button>`;
}

// connectionsCount is capturesLeft's { total, urgent } (app.js), or a bare
// whole number (read as a total with nothing marked urgent), or null.
function _capturesOf(count) {
  if (Number.isInteger(count)) return { total: count, urgent: 0 };
  if (count && typeof count === 'object' && Number.isInteger(count.total)) {
    return { total: count.total, urgent: Number.isInteger(count.urgent) ? count.urgent : 0 };
  }
  return null;
}

function renderSidebarFooter(route, { currentId, focusId, collectRole = 'writer', connectionsCount = null, statusRed = false }) {
  const isWriter = collectRole !== 'reader';
  const captures = _capturesOf(connectionsCount);
  const hasCount = isWriter && captures !== null && captures.total > 0;
  // The capture-badge row REPLACES the plain Connections row IN ITS SLOT
  // (1.7 U0: footer order is Files · Connections · Status · Settings whether
  // or not captures are pending). Only when it actually renders (a real count
  // above zero); with nothing to do, or the count unreadable, the ordinary
  // Connections row stays so the destination is still reachable and still
  // highlights as "here" when it's the current route.
  return SIDEBAR_FOOTER
    .filter((item) => !(item.writerOnly && collectRole === 'reader'))
    .map((item) => {
      if (item.id === 'connections' && hasCount) {
        return _captureBadgeRowHtml(captures, { route, currentId, focusId });
      }
      return sidebarRow(item, { route, currentId, focusId, dot: item.id === 'status' && statusRed === true });
    })
    .join('');
}

// The sidebar's nav is the chrome tablist the engine already drives, turned
// vertical: `axis: 'y'` is the whole cost (the Settings rail's own precedent),
// and `keyAttr` gives Audience/Ask/Reports — three rows on ONE route — their
// own identities. Merged into the existing 'chrome-tabs' registration.
registerTablist({ id: 'chrome-tabs', selector: '#tabs', axis: 'y', keyAttr: 'data-nav-id' });

// A popover row. The contract's own `.menurow` vocabulary (12-dropdown.css
// carries the styles, ported there by U-11).
function menuRow({ action, data = {}, iconName, label, sub, checked = false, current = false, kbd = null }) {
  const dataAttrs = Object.entries(data)
    .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(String(v))}"`)
    .join('');
  return `
    <button class="menurow" type="button" role="menuitem" data-action="${escapeHtml(action)}"${dataAttrs}`
    + `${checked ? ' aria-checked="true"' : ''}${current ? ' aria-current="page"' : ''}>`
    + (iconName ? `<span class="menurow-ic" aria-hidden="true">${icon(iconName, { size: 16 })}</span>` : '')
    + `<span><strong>${escapeHtml(label)}</strong>`
    + (sub ? `<span class="sub">${escapeHtml(sub)}</span>` : '')
    + `</span>`
    + (kbd ? `<kbd class="menurow-kbd" aria-hidden="true">${escapeHtml(kbd)}</kbd>` : '')
    + `</button>`;
}

// The first visible character of a name, for a one-letter monogram (U0-C1-L5):
// bidi / directional controls are dropped and the pick is a whole code point,
// so an RTL override never yields an invisible avatar and an emoji never a
// lone surrogate.
function _monogramChar(name) {
  const clean = String(name || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return Array.from(clean)[0] || '';
}

// ── The workspace (artist) capsule + its popover ────────────────────────────
// "An artist is a WORKSPACE; the org is the tenant shell and its identity
// recedes to Settings › Organization." (ELEVATED-APP.html:1085)
//
// The popover rows dispatch app.js's ALREADY-REGISTERED `select-artist`
// action, which reads `target.dataset.artistId` — so the switcher is live the
// moment it renders, with no wiring change. The empty-roster case renders its
// own honest state rather than a switcher with nothing in it.
function renderWorkspaceCapsule(artists, activeArtistId, { route = null, orgName = '', collectRole = 'writer' } = {}) {
  const list = Array.isArray(artists) ? artists : [];
  const activeArtist = list.find((a) => a.id === activeArtistId) || list[0] || null;
  const name = activeArtist ? String(activeArtist.name || '') : '';
  // 1.7 U0 (plan D3): the events Calendar covers every artist at once, so on
  // that route the switcher shows the ORG state ("All artists", dimmed); the
  // calendar's own artist layers filter it. The popover is unchanged.
  // U0 rev1 (critic U0-C1-M1): the org state is the WHOLE switcher's state on
  // this route — the trigger, the checked row and the artist rows agree. The
  // "All artists" row is the checked one (picking it just closes the menu, you
  // are already there); no artist row is checked; an artist pick leaves the
  // cross-artist page for that artist's Today (app.js select-artist). The
  // Elias/Delia filters live on the page as layer toggles (U5). "Up next" and
  // "Pinned" are per-artist, so the sidebar omits them here (U0-C1-L2).
  const orgState = route === 'event-calendar' && !!activeArtist;
  const initial = (orgState
    ? (_monogramChar(orgName) || 'A')
    : (_monogramChar(name) || '+')).toUpperCase(); // upper-ok: one-letter avatar monogram
  const label = orgState ? 'All artists' : (activeArtist ? name : 'Add artist');

  // DESIGN-1.6 §5.1 item 1 (2026-09-25 optimize-16 w1d): "All artists
  // (Roster)" is the FIRST entry, for every role — Roster is the one door for
  // artist setup (decision 21), no longer a manager-only row at the bottom.
  const allArtistsHtml = orgState
    ? `<button class="menurow wsmenu-orgrow" type="button" role="menuitemradio" data-action="chrome-wsmenu" aria-checked="true">`
      + `<span class="menurow-ic" aria-hidden="true">${icon('users', { size: 16 })}</span>`
      + `<span><strong>All artists</strong><span class="sub">This calendar</span></span></button>`
      + `<button class="menurow menurow--sub artist-switch-roster-btn" type="button" role="menuitem"`
      + ` data-action="route" data-route="roster" aria-label="Open Roster"><span>Roster…</span></button>`
    : `<button class="menurow artist-switch-roster-btn" type="button" role="menuitem"`
    + ` data-action="route" data-route="roster"${route === 'roster' ? ' aria-current="page"' : ''}`
    + ` aria-label="All artists (Roster)">`
    + `<span class="menurow-ic" aria-hidden="true">${icon('users', { size: 16 })}</span>`
    + `<span><strong>All artists</strong><span class="sub">Roster</span></span></button>`;

  let rowsHtml;
  if (!list.length) {
    // Honest empty state: no artists means there is nothing to switch BETWEEN,
    // so the menu offers the one action that exists rather than an empty list.
    rowsHtml = `<p class="menucap">No artists yet. Add one to start tracking.</p>`
      + (collectRole === 'reader' ? '' : menuRow({ action: 'open-add-artist', iconName: 'plus', label: 'Add artist' }));
  } else {
    // "Has data" = any posts OR any audience reading. optimize-16 w0-3
    // (2026-09-25), owner decision 10: there is no summed reach any more, so an
    // artist with readings but no posts is NOT an empty account, and the order
    // is post count then name — never a rank by a cross-platform total.
    const hasData = (a) => (a.postCount || 0) > 0 || a.hasAudienceData === true;
    const withData = list.filter(hasData);
    const empty = list.filter((a) => !hasData(a));
    withData.sort((a, b) => {
      if ((b.postCount || 0) !== (a.postCount || 0)) return (b.postCount || 0) - (a.postCount || 0);
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    empty.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    // Each artist, then "Edit {artist}…" under it (§5.1). The edit row opens
    // the artist window through its existing action (unit 1.5 owns the window).
    const row = (a) => {
      const nm = String(a.name || 'Untitled artist');
      return `<button class="menurow" type="button" role="menuitemradio"`
        + ` data-action="select-artist" data-artist-id="${escapeHtml(String(a.id))}"`
        + ` aria-checked="${!orgState && a.id === (activeArtist && activeArtist.id) ? 'true' : 'false'}">`
        + `<span class="wsav" aria-hidden="true">${escapeHtml((nm.trim()[0] || '?').toUpperCase())}</span>`
        + `<span><strong>${escapeHtml(nm)}</strong></span></button>`
        + (collectRole === 'reader' ? '' : `<button class="menurow menurow--sub" type="button" role="menuitem"`
          + ` data-action="open-edit-artist" data-artist-id="${escapeHtml(String(a.id))}">`
          + `<span>${escapeHtml(`Edit ${nm}…`)}</span></button>`);
    };
    rowsHtml = withData.map(row).join('')
      + (empty.length
        ? `<div class="menusep" role="separator"></div>`
          + `<p class="menucap">${escapeHtml(`No readings yet (${empty.length})`)}</p>`
          + empty.map(row).join('')
        : '');
  }

  // A stable freshness hash so the popover's live node (and its open state)
  // survives an unrelated re-render, but a genuinely changed roster always
  // wins — core/islands.js R1.
  const hash = `${list.map((a) => `${a.id}:${a.name || ''}`).join(',')}|${activeArtistId || ''}|${collectRole}|${route || ''}|${orgName || ''}`;
  // The tenant heads the switcher when an org row exists, in sentence case
  // from its display name (§2.8), never tracked caps. Org identity, never
  // product brand.
  const orgHeadHtml = orgName
    ? `<p class="menucap wsmenu-org">${escapeHtml(orgName)}</p>`
    : '';

  // U16: the switcher heads the SIDEBAR as a flat source-list row (the
  // sidebar's own plate is the material — a glass capsule on top of a glass
  // rail would be glass on glass). Same ids, same action, same popover; the
  // popover is returned separately so the sidebar can mount it OUTSIDE its
  // plate (a popover inside a `.lg` loses its lens — C-10b).
  return {
    switchHtml: `
    <div id="wscap" class="sb-ws tb-nodrag">
      <!-- aria-expanded is the HONEST initial value (the #wsmenu sibling
           renders hidden); it is kept in sync with the popover's real
           visibility by core/overlay-modality.js's syncAriaExpansion.
           aria-controls is safe to emit statically here because #wsmenu is
           an ALWAYS-MOUNTED container, not a transient node. -->
      <button id="wsbtn" class="wspill${orgState ? ' wspill--org' : ''}" type="button" data-action="chrome-wsmenu"
              aria-haspopup="menu" aria-expanded="false" aria-controls="wsmenu"
              aria-label="${escapeHtml(activeArtist ? `Workspace: ${label}` : 'Add artist')}">
        <span class="wsav" aria-hidden="true">${escapeHtml(initial)}</span>
        <span class="wsname">${escapeHtml(label)}</span>
        <svg class="caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 4.5L6 8l3-3.5"/></svg>
      </button>
    </div>`,
    menuHtml: `
    <!-- Never a child of the sidebar's glass plate: nesting a popover inside
         a .lg kills its lens SILENTLY (C-10b / register S4 constraint 1). -->
    <div id="wsmenu" class="pop lg lg--overlay" data-glass role="menu" aria-label="Switch artist"
         data-island="chrome-pop" data-island-id="wsmenu" data-island-hash="${escapeHtml(hash)}" hidden>
      <div class="lg__content">
        ${orgHeadHtml}
        ${allArtistsHtml}
        <div class="menusep" role="separator"></div>
        ${rowsHtml}
        <p class="menufoot menucap wsmenu-foot" title="Each artist’s data stays separate.">Each artist’s data is separate.</p>
      </div>
    </div>`,
  };
}

// DESIGN-1.6 §5.1 (2026-09-25 optimize-16 w1d): the IDLE / running activity
// pill is REMOVED from the toolbar with the gear, palette and doc buttons.
// The Activity panel itself stays reachable from the ⌘K palette ("Show
// activity") and its own toggle action.

// ── Subbar (Zone 2) ──────────────────────────────────────────────────────────
// A slot for per-screen view segments, filled by six screens today (Today ·
// Timeline · Content · Music · Data · Settings). Renders NOTHING when `subbar`
// is null/absent — the same "additive, zero-churn-on-absence" posture as every
// other optional shell prop.
//
// U-03 KEEPS IT. The contract's chrome has no subbar (its screens carry their
// own in-body switcher, e.g. Music's `.xtabs`), and SD-U40-3 already logged
// that BOTH surfaces now exist and CQ-U40-1 asks the owner to pick one.
// Retiring the shell half here would silently decide that open question and
// would leave four screens' section switching to an in-body control that only
// two of them have. It stays, below the fixed rail.

/**
 * THE "YOU ARE HERE" INVARIANT (fix wave D1 — pixel-gate REGATE FAILs (A)/(C)).
 *
 * A rendered subbar ALWAYS marks exactly one segment active. Resolved ONCE,
 * here, for every subbar-hosting screen rather than per-screen, because the
 * failure mode is structural, not screen-specific:
 *
 *   Music and Content each own a CONDITIONAL segment (Release / Post) whose
 *   existence is gated on a companion id (currentReleaseId / contentPostId)
 *   while the SELECTED segment lives in a separate field (musicSection /
 *   contentSection). router/index.js's applyRouteAndClearState clears the id
 *   on every route change but deliberately leaves the section field alone —
 *   so returning to Music/Content after drilling into a release/post dossier
 *   lands with section === 'release'/'post' and the matching segment already
 *   gone from the rail, and NO segment matched.
 *
 * The fallback is the FIRST renderable segment, which is exactly what both
 * body views fall back to (Library / Catalog), so the marker can never
 * contradict the surface underneath it. Also collapses an accidental
 * multi-active rail to its leftmost active segment — a segmented control has
 * one selection by definition, and `aria-current` must be singular.
 *
 * Pure index math over the segment list; no DOM, no ctx. Exported so the
 * invariant is pinnable directly (tests/shell-subbar-active-marker.test.js).
 *
 * @param {Array} segments — the screen's `{ id, label, active }` segment list.
 * @returns {number} index of the segment to mark active, or -1 when the list
 *   holds nothing renderable (an empty rail marks nothing — no fabrication).
 */
export function resolveActiveSegmentIndex(segments) {
  const segs = Array.isArray(segments) ? segments : [];
  let firstRenderable = -1;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    // Same skip rule renderSubbar's own map uses — a malformed segment is
    // never rendered, so it can never be the resolved active one either.
    if (!seg || seg.id == null) continue;
    if (firstRenderable === -1) firstRenderable = i;
    if (seg.active) return i;
  }
  return firstRenderable;
}

function renderSubbar(subbar) {
  if (!subbar) return '';
  const segments = Array.isArray(subbar.segments) ? subbar.segments : [];
  const activeIndex = resolveActiveSegmentIndex(segments);
  const segsHtml = segments.map((seg, i) => {
    if (!seg || seg.id == null) return '';
    const active = i === activeIndex;
    return `<button class="tb-subbar-seg${active ? ' active' : ''}" data-action="subbar-select" data-segment="${escapeHtml(String(seg.id))}"${active ? ' aria-current="true"' : ''}>${escapeHtml(String(seg.label ?? seg.id))}</button>`;
  }).join('');
  const metaHtml = subbar.meta
    ? `<div class="tb-subbar-meta mono">${escapeHtml(String(subbar.meta))}</div>`
    : '';
  return `
    <div class="tb-subbar-wrap lg lg--chrome" data-glass>
      <div class="lg__content">
        <div class="tb-subbar">
          <div class="tb-subbar-segs tb-nodrag">${segsHtml}</div>
          ${metaHtml}
        </div>
      </div>
    </div>
  `;
}

// 1.9 Plan B Task 16 · THE LIVE CAPSULE SLOT (K21). One empty element at the
// right end of the top bar, between Search and the utility group (so the
// account button keeps the corner). It is a named group, "Running jobs"
// (R114: a group of buttons, not a live region); its one child is the
// visually hidden status node core/capsules.js writes a line to when a job
// starts and when it is done. core/capsules.js paints the capsules into the
// slot, before that node, and patches them in place. It is a Stable Island
// (kind 'capsules', a constant hash) so a re-render puts the same live node
// back and a ring or a roll is never restarted. Its CSS is display: contents
// (13-kit-capsule.css), so empty it takes no room. Nothing drives it yet:
// renderShell still discards `activity`.
export const CAPSULE_SLOT_HTML = '<div id="capslot" class="kit-capsules tb-nodrag" role="group" aria-label="Running jobs"'
  + ' data-island="capsules" data-island-id="capslot" data-island-hash="capslot-1">'
  + '<span class="pp-vh kit-capsules__live" role="status" aria-live="polite"></span></div>';

// The 1.8.3 dot states, mapped to the nearest syncTone answer for a caller
// that passes no tone (or a tone that disagrees with its state).
const SYNC_STATE_TONE = Object.freeze({ ok: 'ok', warn: 'held', bad: 'bad', paused: 'held' });
// R113: the tones each state may draw. The dot never contradicts its own
// label: "Team sync: working" (ok) never draws offline, held or bad, and "not
// working" (bad) always draws bad. syncDotFrom returns the raw syncTone, which
// can be 'offline' (an offline reason) under an ok or a bad state; that tone
// is refused here and the state's own tone is drawn.
const SYNC_STATE_TONES_OK = Object.freeze({
  ok: Object.freeze(['ok', 'sending']),
  warn: Object.freeze(['held', 'offline']),
  bad: Object.freeze(['bad']),
  paused: Object.freeze(['held']),
});

// A model with no known `state` ('off', missing, anything else) is the off
// guard: no dot at all, whatever its `tone` says (as in 1.8.3).
function _syncDotModel(d) {
  if (!d || typeof d !== 'object' || !Object.hasOwn(SYNC_STATE_TONE, d.state)) return null;
  const tone = SYNC_TONES.includes(d.tone) && SYNC_STATE_TONES_OK[d.state].includes(d.tone) ? d.tone : SYNC_STATE_TONE[d.state];
  return { ...d, tone };
}

export function renderShell({ workspace, route, activeArtistId, bodyHtml, themeMode, theme, notice, activity,
  // PHANTOM-99 FIX: the bell's badge count IS `notifyBellRows.length` — see
  // the header comment above `renderNotificationBell`/`renderNotificationMenu`.
  // Defaults to `[]` so every pre-existing renderShell({...}) call/test renders
  // the bell with no badge and the popover's honest-empty state, same as the
  // old `notificationsUnseen = 0` default did.
  notifyBellRows = [],
  personaOptions = [], selectedPersonaId = null, corruptWarnings = [],
  // optimize-16 item 6: the ORG identity ({ name, … } | null) — the tenant,
  // rendered only in the account menu header, never as product brand.
  org = null,
  // Phase 5 — Skin × Mode × Motion. profileModeId drives Roster reachability
  // (isManager, via the workspace popover) and account-popover gating; profile
  // (the full object) is accepted for backward compatibility with every
  // pre-topbar renderShell({...}) call/test.
  profileModeId = 'artist', profile = null,
  // Campaign mode (LEAN — CAMPAIGN-SPEC.md §2, BUILD-PLAN §1/§2 reconciliation).
  // { releaseId, dayN, lengthDays, title, coverUrl, streamsLabel,
  // promoPostCount, rawArtworkUrl } | null. Defaults to null so every
  // pre-Campaign-mode renderShell({...}) call/test renders with no strip at all.
  campaignStrip = null,
  // 154-6 A1: the live media cache, so the strip's cover can be registered as a
  // repaintable slot. Defaults to {} — a caller that passes none simply gets the
  // cover it was already going to get.
  mediaCache = {},
  // W-INT-1 (INTERACTION-SPEC.md §2 VERB 2, §7): the DRILL breadcrumb stack.
  // Breadcrumbs are globally banned (KICKOFF §2) — this prop is kept in the
  // signature ONLY for call-site/back-compat stability; nothing renders it.
  drillStack = [],
  // W-INTERACT-FIX-2 (send-back Bug 4): the SCOPE verb's active-scope
  // indicator. Defaults to null so every pre-existing call renders no chip.
  globalScope = null,
  // 1.9 Plan B, Task 20: the scope bar's Compare button (the tray's open flag
  // and how many things are pinned) and the freshness pill's model
  // (layout/freshness-pill.js freshnessPillModel; null draws no pill).
  compareOpen = false,
  compareCount = 0,
  freshnessPill = null,
  // S8-I1 (D1): gates the Admin row in the account popover. Defaults to
  // 'admin' so every pre-S8-I1 call keeps rendering Admin visible — matches
  // the backend's own single-user-rule default.
  workspaceRole = 'admin',
  // MOTION-SPEC D1-A: the SAME fresh/same freshness flag app.js already stamps
  // on the main view-wrap ([data-nav], render() in app.js), carried on the
  // chrome root so the active-tab entrance animation is gated to real
  // navigations only.
  navFreshness = 'fresh',
  // Persistent browser-style history controls (⌘[ / ⌘]). The STACK lives in
  // core/history.js; these two booleans drive the `disabled` attribute.
  canGoBack = false,
  canGoForward = false,
  // Account popover open/closed. STATE-BACKED (app.js threads it), unlike the
  // two DOM-local chrome popovers — so it survives a re-render on its own.
  accountMenuOpen = false,
  // UNIT S4 (10.6b fix): the notification bell's own popover. Same
  // state-backed posture as accountMenuOpen just above.
  notifMenuOpen = false,
  // DORMANT · F-30b — see the one record at state/index.js's `moreMenuOpen`.
  // Retained for call-site/back-compat stability; renders nothing.
  moreMenuOpen = false,
  // RETIRED PROP (U-03) · F-30b — see the one record at state/index.js's
  // `moreMenuOpen`, which covers the Collection Hub too. The prop stays in the
  // signature so every existing call site keeps working unchanged; it renders
  // nothing. Restore it the day a stewardship read model and a hub panel exist.
  collectionDue = 0,
  // Subbar (Zone 2) content — { segments: [{id,label,active}], meta } | null.
  subbar = null,
  // ── The docked Journal column ────────────────────────────────────────────
  // `{ open: boolean, html: string } | null`. Defaults to null → renders
  // nothing at all.
  //
  // U9-R1: the Journal is a right-docked shell COLUMN that compresses the
  // route body, never an overlay that covers it — so it is a SIBLING of
  // <main> inside the always-rendered `.shell-body` row below. `.shell-body`
  // renders whether the Journal is open or not: a conditional wrapper would
  // change the frame's geometry between the two states and make the
  // open/closed captures impossible to compare.
  journal = null,
  // 2026-09-27 optimize-16: true while the Questions library is the page on
  // screen — the toolbar's Questions button then reads selected.
  questionsOpen = false,
  // U16 (2026-09-24): the two in-screen section fields the sidebar's rows
  // name — `{ musicSection, exploreSeg }` — so exactly one row is "here".
  // Defaults to {} (Music/Explore then mark their parent/Ask row).
  navSections = {},
  // U16: the persisted collapse preference (profile.ui.navCollapsed). Drives
  // only the toggle's label/aria-expanded; the geometry itself reads
  // html[data-rail], which applyProfile() writes before the first paint.
  sidebarCollapsed = false,
  // Rail Q (2026-09-24 optimize-16) — OWNER: "it's always one side tab, never
  // two." A route that owns a navigation list of its own (Settings) hands the
  // ONE sidebar its html through the screen's `sidebar` hook (core/screens.js);
  // the sidebar then shows that list in place of the app nav. null = app nav.
  sidebarNav = null,
  // ── w1d (2026-09-25 optimize-16) — DESIGN-1.6 §5.1 / §2.2 / §6 ─────────────
  // The bell's ONE model (layout/bell-model.js). null → built from the older
  // `notifyBellRows` prop so every earlier caller keeps rendering.
  bell = null,
  // 'writer' | 'reader' (state/collect-role.js). Readers lose Connections and
  // every writer-only control; one line says why.
  collectRole = 'writer',
  // The sidebar's captures to do: bell-model.js capturesLeft's
  // { total, urgent } (a bare whole number reads as a total). null = not
  // readable → no capsule.
  connectionsCount = null,
  // 1.6 B5: true when any Status row is red → a red dot on the Status row.
  // false/absent = no dot (an unread status never draws one).
  statusRed = false,
  syncDot = null, // { state, tone, label, detail, count } | null — the team sync dot on the avatar (1.8.3; drawn with K18 since 1.9); null = no badge
  // { signedIn, email } | null — the avatar menu's sync row and Sign out.
  identity = null,
  // 'workbench' | 'reading' — §6 width policy, stamped on <main>.
  widthKind = 'workbench',
  // The typed route read ({ status: 'ok'|'refused'|'unavailable', … }): a
  // failed read prints ONE section-level line with Retry above the body.
  routeRead = null,
  // PLAN-SYNC-1.7 U9: the reader freshness strip model. Kept in the
  // signature for call-site stability; 1.9 Plan D Task 8a: the shell no
  // longer draws the strip in <main> (the top bar's freshness pill is the one
  // place a reader Mac reads its as-of).
  freshness = null,
}) {
  void freshness;
  const artists = workspace?.artists || [];
  // w1d: profileModeId and workspaceRole stay in the signature for call-site
  // stability; no row is gated on them any more (collectRole is the one gate).
  void profileModeId; void workspaceRole; void profile; void activity; void mediaCache;
  const noticeHtml = notice
    ? `<div class="reset-banner ${escapeHtml(notice.kind || 'info')}">`
      + `<span class="reset-banner-text">${escapeHtml(notice.text)}</span>`
      + `<button type="button" class="reset-banner-dismiss" data-action="dismiss-notice" aria-label="Dismiss">&times;</button>`
      + `</div>`
    : '';

  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 decision 19 "Release window
  // replaces Campaign mode"): the Campaign context strip is RETIRED from the
  // shell. `campaignStrip` is still accepted (older callers pass it) but never
  // drawn, so no stale "End campaign" button (the campaign-end action, whose
  // global handler is gone) can reach the chrome. Unit 1.6 deletes the CSS.
  void campaignStrip;

  // NAV-2: persistent scope banner when the active persona has zero platforms.
  // app.js only passes personaOptions on persona-scoped (social) routes, so the
  // banner only appears where the empty persona actually blanks the data — and
  // it explains WHY (and that streaming stays artist-level) so the empty
  // screens don't read as a bug. Non-dismissible: the condition is structural.
  const activePersonaOpt = selectedPersonaId
    ? (Array.isArray(personaOptions) ? personaOptions : []).find((o) => o && o.value === selectedPersonaId)
    : null;
  const scopeBannerHtml = (activePersonaOpt && activePersonaOpt.empty)
    ? `<div class="reset-banner warn scope-banner" role="status">`
      + `<span class="reset-banner-text">`
      + `${escapeHtml(String(activePersonaOpt.label || 'This persona').replace(/ · no platforms$/, ''))} `
      + `has no platforms assigned — social metrics show blank. Add accounts in Settings › Artists › Personas. `
      + `Streaming totals remain artist-level.`
      + `</span></div>`
    : '';

  // 1.9 Plan D Task 8a: no scope chip in <main>. A set scope shows once, in
  // the top bar's scope bar, with its Clear (layout/scope-bar.js).
  // DEEP-035 / P4-34 (ship-blocker): surface on-disk store corruption that the
  // backend detected and quarantined (a settings/accounts file failed to
  // parse and was skipped) — otherwise the user has zero visible signal that
  // their numbers may be incomplete. One dismissible row per warning so each
  // can be acknowledged independently (acknowledgeCorrupt takes a filePath).
  const warnings = Array.isArray(corruptWarnings) ? corruptWarnings : [];
  const corruptBannerHtml = warnings.length
    ? warnings.map((w) => {
      const filePath = w && w.filePath ? String(w.filePath) : '';
      return `<div class="reset-banner error corrupt-banner" role="alert">`
        + `<span class="reset-banner-text">`
        + `Some saved data couldn’t be read and was skipped${filePath ? ` (${escapeHtml(filePath)})` : ''}. `
        + `Your numbers may be incomplete.`
        + `</span>`
        + `<button type="button" class="reset-banner-dismiss" data-action="dismiss-corrupt" `
        + `data-file-path="${escapeHtml(filePath)}" aria-label="Dismiss">&times;</button>`
        + `</div>`;
    }).join('')
    : '';

  // optimize-16 item 6: the org row's own name first; the workspace setting
  // second. No literal placeholder — with neither, the org line is omitted.
  const orgName = (org && typeof org.name === 'string' && org.name.trim())
    || (workspace && typeof workspace.name === 'string' && workspace.name.trim())
    || '';
  const userName = workspace?.user?.name || 'User';
  const isReader = collectRole === 'reader';
  // The role word the avatar menu and the org line print. A reader is a
  // Viewer; a writer keeps the workspace's own display role ("Admin").
  const roleWord = isReader ? 'Viewer' : String((workspace && workspace.user && workspace.user.role) || 'Admin');

  // ── the sidebar's "you are here" ──────────────────────────────────────────
  const currentId = sidebarCurrentId(route, navSections);
  // Roving tabindex: the current row is the sidebar's one Tab stop (Today
  // when nothing is current); ↑/↓ move between rows (layout/chrome-actions.js).
  const focusId = currentId || SIDEBAR_TREE[0].id;
  const titleParts = pageTitleParts(route, _seatedRowId(route, navSections), navSections);
  // §2.2: the page title fades into the toolbar only once the page has
  // scrolled under the band (html[data-scrolled="1"], 02-shell-topbar.css).
  const titleHtml = titleParts
    ? `<span class="tb-title" data-nav-title>`
      + (titleParts.parent
        ? `<span class="tb-title-parent">${escapeHtml(titleParts.parent)}</span><span class="tb-title-sep" aria-hidden="true">›</span>`
        : '')
      + `<span class="tb-title-leaf">${escapeHtml(titleParts.leaf)}</span></span>`
    : '';

  // ── LEADING group ─────────────────────────────────────────────────────────
  // §2.2: the sidebar toggle sits directly right of the traffic lights on the
  // one centreline; then Back and Forward (⌘[ / ⌘]). OWNER OVERRIDE (w1d):
  // the toggle collapses the sidebar to the icon rail (Rail Q), not a hide.
  // 2026-09-27 optimize-16 rail-titlebar: the toggle used to float on its own,
  // bare (no glass, no shared capsule) — OWNER: it must wear the same Liquid
  // Glass capsule material as Back/Forward, grouped with them (macOS Finder/
  // Notes: [sidebar] [‹ ›] in ONE capsule) rather than two glass shapes side
  // by side. Same button, same id/data-action/aria wiring — only its wrapper
  // changed from a bare div to the histcap capsule's own .lg__content.
  const sidebarToggleLabel = sidebarCollapsed ? 'Show sidebar labels (⌃⌘S)' : 'Collapse sidebar to icons (⌃⌘S)';
  const sidebarToggleBtnHtml = `
    <button id="sbtoggle" class="iconbtn" type="button" data-action="sidebar-toggle"
            aria-controls="sidebar" aria-expanded="${sidebarCollapsed ? 'false' : 'true'}"
            aria-keyshortcuts="Control+Meta+S"
            aria-label="${escapeHtml(sidebarToggleLabel)}" title="${escapeHtml(sidebarToggleLabel)}">
      ${icon('sidebar', { size: 16 })}
    </button>
  `;
  const historyCapsuleHtml = `
    <div id="histcap" class="cpill lg tb-nodrag" data-glass>
      <div class="lg__content">
        <div id="sbtogglecap">${sidebarToggleBtnHtml}</div>
        <span id="histsep" aria-hidden="true"></span>
        <button class="iconbtn" type="button" data-action="history-back" aria-label="Back (⌘[)" title="Back (⌘[)"${canGoBack ? '' : ' disabled'}>
          ${icon('chevron-left', { size: 16 })}
        </button>
        <button class="iconbtn" type="button" data-action="history-forward" aria-label="Forward (⌘])" title="Forward (⌘])"${canGoForward ? '' : ' disabled'}>
          ${icon('chevron-right', { size: 16 })}
        </button>
      </div>
    </div>
    ${titleHtml}
  `;
  const workspaceSwitch = renderWorkspaceCapsule(artists, activeArtistId, { route, orgName, collectRole });
  // One line for readers where the writer-only rows would have been.
  const readerNoteHtml = isReader ? `<p class="sb-note">${escapeHtml(READER_EXPLANATION)}</p>` : '';
  // §5.1 item 4: "{org display name} · You're the admin" (reader: "· Viewer").
  // The role is the part that carries information, so it never truncates: a
  // long org name gives way first (ellipsis), and the whole line is the
  // tooltip (2026-09-25 optimize-16 w1d fix round: the live 256px sidebar
  // clipped "You're the ad…").
  const orgRoleText = isReader ? '· Viewer' : (roleWord.toLowerCase() === 'admin' ? '· You’re the admin' : `· ${roleWord}`);
  const orgLineHtml = orgName
    ? `<p class="sb-org" title="${escapeHtml(`${orgName} ${orgRoleText}`)}">${orgAvatar(orgName, 22)}<span class="sb-org-name">${escapeHtml(orgName)}</span>`
      // A no-break space leads the role: a flex item drops an ordinary one.
      + `<span class="sb-org-role">${escapeHtml(`\u00a0${orgRoleText}`)}</span></p>`
    : '';
  // Rail Q: the sidebar's body — the app nav, or a route's own list (Settings)
  // in its place. The plate and the workspace popover are shared.
  const settingsNavHtml = sidebarNav && typeof sidebarNav.html === 'string' ? sidebarNav.html : null;
  const sidebarBodyHtml = settingsNavHtml != null
    ? `<div class="sb-body" data-sb-mode="${escapeHtml(sidebarNav.kind || 'route')}" data-scroll-preserve="sidebar-${escapeHtml(sidebarNav.kind || 'route')}">${settingsNavHtml}</div>`
    : `<div class="sb-body" data-sb-mode="app" data-scroll-preserve="sidebar">
            ${workspaceSwitch.switchHtml}
            <!-- U6.1 · THE LIQUID INDICATOR'S ONE ELEMENT, travelling on the
                 y axis. Rendered FIRST so every row that follows paints above
                 it. Inert decoration: aria-hidden, pointer-events:none. -->
            <nav id="tabs" aria-label="Sections"${liquidReadyAttr()}><span class="tab-liquid" aria-hidden="true"></span>${renderTabs(route, { currentId, focusId, activeArtistId })}</nav>
            ${route === 'event-calendar' ? '' : renderSidebarMiddle(activeArtistId, mediaCache)}
            <nav class="sb-foot" aria-label="Manage">${renderSidebarFooter(route, { currentId, focusId, collectRole, connectionsCount, statusRed })}</nav>
            ${readerNoteHtml}
            ${orgLineHtml}
          </div>`;

  // ── TRAILING group ────────────────────────────────────────────────────────
  // §2.2: a Search capsule "Search or jump to… ⌘K" (min 260px) that opens the
  // ONE palette (A301: one search surface), then ONE shared-glass group
  // [Journal · Bell · Avatar]. Gear, palette, doc icon and the IDLE pill are
  // removed (§1.7 "Toolbar"); Settings lives in the avatar menu and ⌘,.
  const searchCapsuleHtml = `
    <div id="searchcap" class="cpill lg tb-nodrag" data-glass
         data-island="chrome-pop" data-island-id="searchcap" data-island-hash="chrome-search-3">
      <div class="lg__content">
        <button id="searchbtn" class="srchbtn" type="button" data-action="search"
                aria-label="Search or jump to (⌘K)" aria-keyshortcuts="Meta+K"
                aria-haspopup="dialog" aria-expanded="false"${tip('Search or jump to', { keys: ['⌘', 'K'] })}>
          ${icon('search', { size: 15 })}
          <span class="srch-ph">Search or jump to…</span>
          <kbd class="kbd" aria-hidden="true">⌘K</kbd>
        </button>
      </div>
    </div>
  `;

  const journalOpen = !!(journal && journal.open);
  const bellModel = _bellModelFrom({ bell, rows: notifyBellRows });
  // `tb-journal-btn` leads the class list deliberately (journal-panel.test.js
  // reads aria-expanded off `<button class="tb-journal-btn…`). §5.11: the
  // Journal door is LABELLED and carries no badge; it reports the dock's
  // state with aria-expanded and is not a popup.
  const journalBtnHtml = (JOURNAL_ENABLED || journalOpen)
    ? `<button class="tb-journal-btn tb-textbtn" type="button" data-action="journal-toggle" aria-label="Journal" aria-expanded="${journalOpen ? 'true' : 'false'}"${tip('Journal')}>`
      + `${icon('file', { size: 15 })}<span class="tb-textbtn-label">Journal</span></button>`
    : '';
  // §2.2 / §2.7 PLAN OF RECORD (w1d integration, 2026-09-25): the trailing
  // [Journal · Bell · Avatar] is ONE capsule GROUP — three glass shapes (the
  // labelled Journal pill, the bell circle, the avatar circle) in one
  // `[data-glass-group]` container that glass.js renders with ONE lens and a
  // combined map (GlassEffectContainer). Search stays its own capsule with
  // its own lens. The popovers stay siblings of the group in `.cx-r`, never
  // children of a `.lg`.
  const journalCapHtml = journalBtnHtml
    ? `<div id="journalcap" class="cpill lg tb-nodrag" data-glass><div class="lg__content">${journalBtnHtml}</div></div>`
    : '';
  // 2026-09-27 optimize-16 (owner-approved): the Questions door — a thought
  // bubble with a small spark, a 36px circle capsule between Journal and the
  // bell. It opens the Questions library (⇧⌘K, Go › All questions) and reads
  // pressed while the library is the page on screen.
  const questionsCapHtml = `<div id="questionscap" class="cpill cpill--circ lg tb-nodrag${questionsOpen ? ' is-selected' : ''}" data-glass>`
    + `<div class="lg__content"><button id="questionsbtn" class="iconbtn tb-questions-btn" type="button" data-action="questions-open"`
    + ` aria-label="Questions" title="Questions ⇧⌘K"${tip('Questions', { keys: ['⇧', '⌘', 'K'] })} aria-keyshortcuts="Shift+Meta+K" aria-pressed="${questionsOpen ? 'true' : 'false'}">`
    + `${icon('question-bubble', { size: 19 })}</button></div></div>`;
  // The team sync dot (K18, components/kit/sync-dot.js). `tone` is syncTone's
  // answer (adapters/sync-safety-adapter.js), drawn only when it agrees with
  // `state` (R113, _syncDotModel); otherwise, and for a caller that passes
  // only the 1.8.3 `state`, the state's own tone. 'off' (and anything
  // unknown) draws no dot, and nothing here throws on a live screen.
  const dot = _syncDotModel(syncDot);
  const utilCapsuleHtml = `
    <div id="utilcap" class="cx-group tb-nodrag" data-glass-group="trailing" role="group" aria-label="Journal, questions, alerts and account">
      ${journalCapHtml}
      ${questionsCapHtml}
      <div id="bellcap" class="cpill cpill--circ lg tb-nodrag" data-glass>
        <div class="lg__content"><div class="notif-wrap">${renderNotificationBell({ model: bellModel, open: notifMenuOpen })}</div></div>
      </div>
      <div id="acctcap" class="cpill cpill--circ lg tb-nodrag" data-glass>
        <div class="lg__content">
          <button id="acctbtn" class="iconbtn" type="button" data-action="account-menu-toggle"
                  aria-haspopup="menu" aria-expanded="${accountMenuOpen ? 'true' : 'false'}" aria-label="${dot ? escapeHtml(`Account menu. ${dot.label}`) : 'Account menu'}"${dot ? ` title="${escapeHtml(dot.label + (dot.detail ? ` · ${dot.detail}` : ''))}"` : ''}>
            ${avatar(userName, 24)}${dot ? kitSyncDot({ tone: dot.tone }) : ''}
          </button>
        </div>
      </div>
    </div>
  `;

  // ── 1.9 Plan B, Task 20 (F5): the scope bar and the freshness pill ────────
  // In the left group after whatever it holds (history, the page title), in
  // the mockup's order; each in its own glass capsule, so they join the left
  // group's one lens (glass.js GROUP_HOST_SELECTOR '#chrome > .cx-l'). The
  // artist is not here: the switcher is in the sidebar (ruling R92).
  // The capsule is a Stable Island (kind 'chrome-pop', as #searchcap) whose
  // hash is its own markup's: a repaint of the top bar for anything outside
  // the bar (the pill, the bell, a count) puts the same live node back, so an
  // open Custom range popover keeps its trigger and stays open with the dates
  // typed into it (final review A2 I-1). A change to the bar itself is a new
  // hash, and the fresh markup wins (core/islands.js R1).
  const scopeBarHtml = renderScopeBar({ scope: globalScope, compareOpen, compareCount });
  const scopeCapsuleHtml = `<div id="${SCOPE_BAR_ID}" class="cpill lg tb-nodrag" data-glass`
    + ` data-island="chrome-pop" data-island-id="${SCOPE_BAR_ID}" data-island-hash="${scopeBarHash(scopeBarHtml)}"><div class="lg__content">`
    + scopeBarHtml
    + '</div></div>';
  const freshCapsuleHtml = freshnessPill
    ? `<div id="freshcap" class="cpill lg tb-nodrag" data-glass><div class="lg__content">${renderFreshnessPill(freshnessPill)}</div></div>`
    : '';

  // ── The avatar menu (§5.1, 300px) ─────────────────────────────────────────
  const themeChoice = themeChoiceOf(theme && typeof theme === 'object' ? theme : { mode: themeMode === 'dark' ? 'dark' : 'light' });
  const themeSegHtml = `<div class="acct-theme">`
    + `<span class="acct-theme-label" id="acct-theme-label">Theme</span>`
    + `<div class="seg4" role="group" aria-labelledby="acct-theme-label">`
    + THEME_CHOICES.map((c) => `<button class="seg4-opt" type="button" role="menuitemradio" data-action="theme-set" data-choice="${escapeHtml(c.id)}"`
      + ` aria-checked="${c.id === themeChoice ? 'true' : 'false'}" tabindex="${c.id === themeChoice ? '0' : '-1'}">${escapeHtml(c.name)}</button>`).join('')
    + `</div></div>`;
  let syncRowHtml = '';
  if (identity && typeof identity === 'object') {
    const on = identity.signedIn === true;
    syncRowHtml = `<div class="acct-sync" role="presentation">`
      + `<span class="acct-sync-dot${on ? ' is-on' : ''}" aria-hidden="true"></span>`
      + `<span class="acct-sync-text">${escapeHtml(on
        ? `Team sync on${identity.email ? ` · ${identity.email}` : ''}`
        : 'Team sync off · this Mac only')}</span>`
      + (on ? '' : `<button class="linkbtn" type="button" role="menuitem" data-action="route" data-route="settings" data-section="team">Turn on…</button>`)
      + `</div>`;
  }
  const accountMenuHtml = accountMenuOpen
    ? `
      <div id="acctmenu" class="pop lg lg--overlay" data-glass role="menu" aria-label="Account">
        <div class="lg__content">
          <div class="menuid" role="presentation">
            ${avatar(userName, 32)}
            <div class="menuid-text">
              <div class="menuid-name">${escapeHtml(userName)}</div>
              <div class="menuid-role">${escapeHtml([roleWord, orgName].filter(Boolean).join(' · '))}</div>
            </div>
          </div>
          ${syncRowHtml}${dot ? `<button class="acct-safety" type="button" role="menuitem" data-action="route" data-route="status">`
    + kitSyncDot({ tone: dot.tone, count: dot.count })
    + `<span class="acct-safety-text">${escapeHtml(dot.label)}${dot.detail ? `<span class="acct-safety-sub">${escapeHtml(dot.detail)}</span>` : ''}</span>`
    + `<span class="acct-safety-go">Open Status</span></button>` : ''}
          <div class="menusep" role="separator"></div>
          ${themeSegHtml}
          <div class="menusep" role="separator"></div>
          ${menuRow({ action: 'route', data: { route: 'settings' }, label: 'Settings…', kbd: '⌘,', current: route === 'settings' })}
          ${menuRow({ action: 'help-open', label: 'Help', kbd: '⌘?' })}
          ${menuRow({ action: 'open-shortcuts', label: 'Keyboard shortcuts', kbd: '?' })}
          ${menuRow({ action: 'whats-new-open', label: 'What’s new in 1.6' })}
          ${identity && identity.signedIn === true ? `<div class="menusep" role="separator"></div>${menuRow({ action: 'identity-signout', label: 'Sign out' })}` : ''}
        </div>
      </div>
    `
    : '';

  // §6 width policy + the typed route read's one section-level line.
  const width = widthKind === 'reading' ? 'reading' : 'workbench';
  let routeReadHtml = '';
  if (routeRead && (routeRead.status === 'unavailable' || routeRead.status === 'refused')) {
    const text = routeRead.status === 'refused'
      ? 'This Mac was refused this view’s data.'
      : 'Couldn’t read this view just now.';
    routeReadHtml = `<div class="route-read" role="status" data-status="${escapeHtml(routeRead.status)}">`
      + `<span class="route-read-text">${escapeHtml(text)}</span>`
      + `<button class="btn sm" type="button" data-action="route-read-retry">Retry</button></div>`;
  }

  return `
    <div class="app app--topbar app--sidebar">
      <!-- U4.2 LEDGER · THE SKIP LINK — FIRST FOCUSABLE IN DOM ORDER (not "the
           first key after boot": focus already lands on main's H1 at boot,
           core/scroll-keeper.js). A button, not a fragment link, because the
           app routes on the URL hash. tests/skip-link.test.js pins this. -->
      <button type="button" class="skip-link" data-action="skip-to-main">Skip to main content</button>

      <div id="scrimtop" aria-hidden="true"></div>
      <!-- FR-3 · the frameless window's drag surface (a 12px strip); every
           capsule is -webkit-app-region:no-drag regardless. -->
      <div id="dragstrip" aria-hidden="true"></div>

      <header class="tb" id="chrome" data-nav="${escapeHtml(navFreshness)}" data-collect-role="${isReader ? 'reader' : 'writer'}">
        <!-- THE SIDEBAR, edge to edge (§2.2). THREE siblings, never nested:
             the glass PLATE (material only), the BODY (rows, unclipped so the
             rail's flyouts can leave it) and the workspace popover (a popover
             inside a .lg loses its lens). The resize handle is the fourth. -->
        <aside id="sidebar" class="sb" aria-label="Sidebar">
          <div class="sb-plate lg lg--chrome" data-glass data-lens="frost" aria-hidden="true"><div class="lg__content"></div></div>
          ${sidebarBodyHtml}
          ${workspaceSwitch.menuHtml}
          <div class="sb-resize" role="separator" aria-orientation="vertical" aria-label="Sidebar width"
               aria-valuemin="220" aria-valuemax="320" tabindex="0" data-sb-resize></div>
        </aside>

        <div class="cx cx-l">
          ${historyCapsuleHtml}
          ${scopeCapsuleHtml}
          ${freshCapsuleHtml}
        </div>

        <div class="cx cx-r">
          ${searchCapsuleHtml}
          ${CAPSULE_SLOT_HTML}
          ${utilCapsuleHtml}
          <!-- Both popovers are SIBLINGS of their capsule inside this plain .cx
               group, never children of a .lg. -->
          ${renderNotificationMenu({ model: bellModel, open: notifMenuOpen })}
          ${accountMenuHtml}
        </div>
      </header>

      ${renderSubbar(subbar)}

      <!-- The routed screen lives in a real <main> landmark (tabindex -1 so the
           route-change focus hook can land on it). U9-R1: .shell-body holds
           <main> and the docked Journal column side by side, ALWAYS rendered
           so the frame never changes geometry between the two states. -->
      <div class="shell-body">
        <main id="main-content" class="content" tabindex="-1" aria-label="Main content" data-width="${width}">
          ${noticeHtml}
          ${scopeBannerHtml}
          ${corruptBannerHtml}
          ${routeReadHtml}
          ${bodyHtml}
        </main>
        ${journalOpen ? (journal.html || '') : ''}
      </div>
    </div>
  `;
}
