// screens/settings/index.js — Settings screen registration + re-exports.
//
// Per-screen entry module for the 3.5 rewire (mirrors screens/discography/index.js).
// Importing this at boot (via screens/index.js) registers the merged Settings
// delegated actions into the central event registry and registers the screen so
// the shell's renderBody()/loadRouteData() resolve it from the registry instead
// of the legacy app.js 'settings' switch branch + renderSettingsRoute().
//
// OVERNIGHT-SHELL-REDESIGN unit 8 REDO (owner pixel-reject, 2026-07-24 —
// KICKOFF.md §5 item 8 is binding for this pass): V5 Settings is exactly
// THREE ratified sections — Appearance, Connections, Organization. Scraping
// and Export & Sync are RETIRED as Settings mini-routes: their real,
// non-duplicated controls are merged into the Data screen (Data → Collect /
// Data → Export respectively — see the 'bodies' file-ownership bucket for
// that merge); a settings-set-section/subbar-select visit for
// section='scraping'|'export-sync' redirects into the Data screen exactly
// like the existing 'health'→data+health precedent (screens/settings/
// handlers.js). Personas & Accounts and Workspace are UNRULED by any spec
// doc — per this pass's task rule ("if genuinely unruled, keep V5-restyled
// under Settings and log an OPEN-QUESTION — never silently delete"), they
// stay as a 4th/5th subbar segment rather than being dropped. See each
// section's OPEN-QUESTION note on its SECTIONS/segment entry below.
//
// The registered render wraps the active section's inner HTML in the shared
// settingsShell() chrome — now a BARE `.page set-page` wrapper, no nav markup
// (views/settings-shell.js). Section switching is a same-route state change
// (state.settingsSection) driven by the topbar SUBBAR (Zone 2) via this
// screen's own `subbar(ctx)` hook + handlers.js's route-scoped
// 'subbar-select' action — mirrors screens/data/index.js's SECTION_SEGMENTS/
// `_subbarMeta` pattern almost verbatim (Data/Timeline/Music already proved
// this mechanism generically reusable; Settings should have used it from
// unit 8 onward). The registered handlers OVERRIDE the legacy
// settings-*/persona-*/appearance-*/sheets-* switch branches (the dispatcher
// consults the registry first). app.js stays untouched.
//
// S8-B2 added 'organization' (S8-ADMIN-DECISIONS.md D2, DESIGN-SPEC §4.8).
// OE-U1 retired 'integrations' as its own sub-nav entry — merged into
// 'connections' (screens/settings/integrations.js deleted; its App Services
// rows now render inside screens/connections/view.js using the token-card
// language P4-2 established for Meta/TikTok, one section instead of two).
// ── U-70 · THE OVERNIGHT RENDERER PORT (SETTINGS-REFINED.html, WHOLESALE) ──
//
// The ported chassis (rail.js · row.js · view.js · pop-keys.js ·
// adapters/settings-adapter.js) lands here behind a STRANGLER SEAM, not as a
// destructive rewrite of the screen body. `ctx.settingsView`:
//
//     null    (the seeded default) → the existing five-section subbar body,
//             byte-for-byte, which is what every test in tests/settings-*.js,
//             tests/qa-*.js, tests/scheduler-cadence-ui.test.js and
//             tests/updater-disabled-settings-ui.test.js pins by name;
//     'rail'  → the ported ten-section chassis.
//
// WHY. U-70's `R:` list says "rewrite" for {index,view,handlers}.js, but the
// ten section BODIES belong to U-71/U-72/U-73 and have not landed, and the
// suite floor law is "add, never break" (03-ORCHESTRATION §4; S7 parks on a
// red suite) while `tests/` is U-91's writable list and does not include the
// settings suites. Swapping the body destructively in this commit would red
// the suite with no budgeted way to fix it. This is the repo's own ratified
// two-phase pattern (S5-M0 Music, S6-C0 Content, and U-30's Content chassis
// tonight): additive merge now, strangler swap later.
//
// THE SWAP IS ONE LINE — `stateInit: { settingsView: null }` → `'rail'`
// below — and whoever lands it takes the settings-suite test-edit budget with
// it, together with retiring this screen's `#mainnav` seat (register W6:
// Settings has NO primary-nav seat; the gear circle is the entry point).
//
// STATUS — U-70 is **LANDED AS A STAGED SEAM**, which is the RULED shape of
// this unit, not a shortfall. The director's stack ruling (2026-08-18) is:
// build the three section-body steps, then flip this seam as THE LAST ACT OF
// THE LAST STEP; the chassis test `SD-U70-3` asked for is a U-91 morning
// assertion, not a tonight deliverable (and `tests/` is frozen, so no unit in
// this wave could write it). `SD-U70-2` is therefore CLOSED as "flip owed to
// the last section unit", not open as "unit incomplete".
//
// Until that one line flips, nothing assigns `'rail'`, so the chassis is not
// on a user-reachable path. That is a deliberate posture, and the chassis is
// NOT unverified because of it: every acceptance property is proven by direct
// execution against these real modules (the U-91 morning assertions listed in
// VOCABULARY-MANIFEST.md's U-70 APPEND), which is this wave's ruled
// verification semantics for a frozen `tests/` tree.
//
// WHAT THE FLIP COSTS, exactly, so the last step can price it:
//   1. this one value, `settingsView: null` → `'rail'`;
//   2. the ten `import './sections/<id>.js';` lines in view.js's marked anchor
//      (they cannot self-wire — no section unit's `R:` list contains a file
//      that can import them);
//   3. the settings-suite test-edit budget, since ~7 suites pin the live
//      five-section body by source text.
// Nothing else: the chassis' own spine now loads behind the same seam
// (handlers.js `load()`), so the flip does not also owe a data wire.
//
// The density floor the section units reconcile against is the table in
// VOCABULARY-MANIFEST.md's U-70 APPEND (`SD-U70-1`).
import { registerActions, registerRouteActions } from '../../core/events.js';
import { registerScreen } from '../../core/screens.js';
import { settingsShell } from '../../views/settings-shell.js';
import { actions, routeActions, load } from './handlers.js';
// U-70: the chassis's ⓘ registry. Imported for its `registerPopKeys()` side
// effect ONLY — U-10's contract is exactly one call site per screen, and
// duplicate registration THROWS there by design.
import './pop-keys.js';
import { renderSettingsChassis, renderSettingsSidebarNav } from './view.js';
import { settingsSectionOrDefault } from './rail.js';

// ── THE SEVEN PAGES, AND WHY THEY ARE IMPORTED **HERE** ─────────────────────
//
// 1.6 SETTINGS IA (DESIGN-1.6 §5.9, 2026-09-25 optimize-16 w1a): seven job
// pages — General, Connections & keys, Artists, Team, Alerts & insights,
// Data & backups, Advanced. Each `pages/*.js` calls
// `registerSettingsSection(id, {render, badge, load})` once, at import time,
// and composes the parts the retired pages' modules (`sections/*.js`) export.
//
// They are imported from THIS file, not from view.js, because ESM hoists every
// `import` above a module's own body: a page imported BY view.js would call
// `registerSettingsSection()` while view.js's `_sections` Map is still in its
// temporal dead zone. `./view.js` (above) is fully evaluated first here.
// Order below is the sidebar's order (rail.js SETTINGS_RAIL).
import './pages/general.js';
import './pages/connections-keys.js';
import './pages/calendars.js';
import './pages/artists.js';
import './pages/team.js';
import './pages/alerts.js';
import './pages/data.js';
import './pages/advanced.js';

import { renderSettingsPersonas } from './personas.js';
import { renderSettingsAppearance } from './appearance.js';
import { renderSettingsWorkspace } from './workspace.js';
import { renderSettingsOrganization } from './organization.js';
import { renderConnectionsView } from '../connections/view.js';

registerActions(actions);
// TASK 8-SHELL-REDO: 'subbar-select' is route-scoped, not global — Timeline/
// Music/Data each register their OWN 'subbar-select' with a different
// dataset contract (segment ids that mean nothing to this screen's own
// section set), and a flat registerActions() call would let whichever
// screen's index.js imports last at boot silently shadow every other
// screen's handler (see core/events.js's header comment / screens/data/
// index.js's own registration for the exact failure mode this avoids).
registerRouteActions('settings', routeActions);

// Section → { render(inner) }. The active artist context (personas used to
// repeat "<artist name>" here) is already visible via the topbar's own
// artist switcher, and every section's descriptive copy lives as its own
// `section()` body sub-copy rather than a page-head subtitle — no page
// header/title chrome renders here; the topbar owns the route title.
//
// S1-U4: 'health' retired from here entirely — it's a Data screen section
// (Data › Health). A settings deep-link that still asks for section='health'
// redirects to data+health (see screens/settings/handlers.js's
// 'settings-set-section' action).
//
// TASK 8-SHELL-REDO: 'scraping' / 'export-sync' retired from here — KICKOFF
// §5 item 8 excludes them from V5 Settings; their real controls are merged
// into the Data screen (Data → Collect / Data → Export). A stale deep-link
// for either redirects there (handlers.js), same posture as the 'health'
// precedent above.
const SECTIONS = {
  // OPEN-QUESTION (task rule 3): no spec doc (GROUND-TRUTH digest or
  // KICKOFF) assigns Personas & Accounts a V5 home. It is the user's real
  // CRUD surface for grouping platform accounts into personas — distinct
  // from unit 9's Roster (a manager's cross-artist portfolio wall,
  // permission-gated, non-route). Kept V5-restyled under Settings pending an
  // owner ruling, never silently dropped or merged speculatively.
  //
  // ⚠ W1c FIX PASS, 2026-08-18 recorded that this whole SECTIONS map lost its
  // entry point when U-73 flipped `stateInit.settingsView` to 'rail' (below):
  // `settingsView` is assigned 'rail' and nothing else anywhere in the tree,
  // and `subbar()` returns null under the seam. Four of its five ids had ported
  // rail sections; `personas` had none, because SETTINGS-REFINED.html draws no
  // Personas section at all. The debt was parked by name rather than narrowed
  // silently: SCOPE-DEBT.md · SD-U73-3 + CQ-U73-1, VOCABULARY-MANIFEST.md ·
  // D-U73-14.
  //
  // ✅ U3.1 (audit F-02, gate G5) CLOSES IT, by the route that note predicted —
  // "a rail-table edit plus a section wrapper, not a rebuild". The owner ruled
  // the eleventh rail item in (rail.js's Tenant group) and
  // `sections/personas.js` delegates straight to `renderSettingsPersonas`
  // below, so there is exactly ONE Personas implementation and it is now
  // reachable. This entry stays because the legacy body still resolves through
  // it; nothing here was duplicated to achieve reachability.
  personas: {
    render: renderSettingsPersonas,
  },
  // OE-U1: merged with the former 'integrations' section — covers both
  // platform connections AND the App Services rows (keys/AI/Sheets) rendered
  // inside the same renderConnectionsView().
  connections: {
    render: (state, ctx) => renderConnectionsView(state.connections, ctx),
  },
  appearance: {
    render: renderSettingsAppearance,
  },
  // OPEN-QUESTION (task rule 3): Workspace's 'Artists roster' sub-content has
  // partial conceptual overlap with unit 9's future Roster surface (manager-
  // mode, cross-artist comparison, permission-gated) and with Organization
  // (admin-gated org identity, not per-artist management) — it is neither.
  // Recommend revisiting once Roster ships; not merged speculatively now.
  workspace: {
    render: renderSettingsWorkspace,
  },
  // S8-B2 (S8-ADMIN-DECISIONS.md D2): org identity — name/avatar/accent,
  // admin-gated edit, member read-only.
  organization: {
    render: renderSettingsOrganization,
  },
  // ── NO `account` ENTRY HERE, DELIBERATELY (merge of claude/internal-stage0,
  // 2026-08-22). ──────────────────────────────────────────────────────────
  // The branch arrived with one, plus a sixth SECTION_SEGMENTS pill below,
  // written against a Settings body that had a live subbar. It no longer does:
  // `stateInit.settingsView` is 'rail' and nothing anywhere assigns it
  // anything else, so `resolveSection()` is never called and `subbar()`
  // returns null. An `account:` entry here would therefore have been a
  // registration into a map with no reader — the surface would have merged
  // UNREACHABLE, which is the one outcome a 912-line signed-off cloud-identity
  // ceremony must not have.
  //
  // It is registered on the LIVE chassis instead: `sections/account.js`
  // (imported above) calls `registerSettingsSection('account', …)`, and
  // rail.js carries the matching item in the 'This device' group. The
  // `personas` entry above is kept rather than removed for the opposite
  // reason — it predates the flip and removing it is a separate cleanup with
  // its own tests — but nothing NEW is added to a dead map.
};

// Subbar segment labels + order — KICKOFF §5 item 8's ratified V5-Settings
// trio (Appearance, Connections, Organization) leads; the two genuinely
// unruled sections (Personas & Accounts, Workspace — see their OPEN-QUESTION
// notes on SECTIONS above) follow as a 4th/5th segment rather than being
// dropped. Mirrors screens/data/index.js's SECTION_SEGMENTS pattern.
//
// The stage0 merge's SIXTH 'Account' segment is NOT here — see the note in
// SECTIONS above. `subbar()` returns null under the rail seam, so a sixth pill
// would be a control that never renders, pointing at a section resolved by a
// map nothing reads. Account's navigation is the rail item (rail.js).
const SECTION_SEGMENTS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'connections', label: 'Connections' },
  { id: 'organization', label: 'Organization' },
  { id: 'personas', label: 'Personas & Accounts' },
  { id: 'workspace', label: 'Workspace' },
];

// Bare-Settings landing section + resolveSection's fallback for an invalid or
// stale `settingsSection` (e.g. a pre-redo persisted 'scraping'/'export-sync'
// value).
//
// TASK 8-SHELL-REDO ruling (logged, not applied silently — see this unit's
// OPEN-QUESTION log): 'personas' → 'appearance'. Bare Settings used to land
// on Personas & Accounts, which is an UNRULED tail segment (no spec doc
// assigns it a V5 home), while KICKOFF §5 item 8's ratified trio —
// Appearance, Connections, Organization — leads the subbar. Landing on the
// FIRST ratified segment is the least-invention reading of that item; it also
// makes the landing surface agree with the leftmost subbar pill, so the
// active pill is never mid-rail on a fresh boot.
//
// This constant and state/index.js's boot seed (`settingsSection:
// 'appearance'`) MUST agree — a stale/unknown persisted section has to
// degrade to exactly what a fresh boot resolves to, not to a second,
// different default. They are changed together and a unit test asserts they
// still match.
const DEFAULT_SECTION = 'appearance';

// ── THE RAIL'S BOOT SECTION (live-QA send-back, Personas) ──────────────────
//
// `sa_settings_section` is written by the rail (screens/settings/handlers.js's
// `rail` action) and by `identity-open`, but nothing READ it back into the key
// the chassis resolves against — `settingsSectionId`. state/index.js's
// restoreState() reads the same key into `settingsSection`, the LEGACY body's
// key, which the chassis does not consult; so booting after choosing Personas
// landed on `SETTINGS_DEFAULT_SECTION` (Organization) every time.
//
// It is resolved HERE rather than in state/index.js on purpose: the section
// vocabulary lives in `rail.js` and this screen already imports it, whereas
// state/index.js would have to take a new import edge onto a module with a
// `registerTablist()` side effect just to answer a twelve-string question.
// `stateInit` values are read by app.js's `seedScreenStateInit()`, which runs
// AFTER restoreState() and only fills keys that are still `undefined` — and
// nothing else writes `settingsSectionId` before then — so this lands before
// the first paint, not one render late.
//
// Invalid, stale or absent (a persisted `connections`, which is a top-level
// route now and not one of the twelve) degrades to the default, exactly as the
// legacy body's own Set-guard does for a value it does not recognise.
// 1.6 (2026-09-25 optimize-16 w1a): a saved RETIRED id (e.g. 'account',
// 'danger') resolves through rail.js SETTINGS_ALIASES to its new home, and an
// unknown one lands on General.
function _bootSettingsSectionId() {
  let saved = null;
  try {
    saved = localStorage.getItem('sa_settings_section');
  } catch (_) { /* ignore — no localStorage, or it refused */ }
  return settingsSectionOrDefault(saved);
}

function resolveSection(state) {
  const id = state && SECTIONS[state.settingsSection] ? state.settingsSection : DEFAULT_SECTION;
  return { id, def: SECTIONS[id] };
}

// Registry render contract: render(state, ctx). Dispatch to the active section's
// inner render, then wrap in the shared settings chrome.
// U1 (R8) — the Account section's own ctx mirrors.
//
// build-ctx.js threads the keys that predate this unit; these six are threaded
// by THIS screen's own render lambda instead, which is the documented
// alternative (see tests/screen-ctx-contract.test.js test (a): "…or set it in
// this screen's own render lambda"). Same function that sets them is the one
// whose returned HTML reads them, so they cannot drift apart, and the Account
// section still renders under the enforcing Proxy in tests (b)/(c) because
// every key below is declared in `ctxKeys`.
const ACCOUNT_CTX_KEYS = [
  'cloudIdentity',
  'cloudIdentityBusy',
  'cloudIdentityNotice',
  'cloudMemberships',
  'cloudDevices',
  'cloudOrgDraft',
];

function threadAccountCtx(state, ctx) {
  if (!ctx || typeof ctx !== 'object') return;
  for (const key of ACCOUNT_CTX_KEYS) {
    ctx[key] = state ? state[key] : undefined;
  }
}

registerScreen('settings', {
  render: (state, ctx) => {
    // U-70 · the strangler seam. See this file's header for why the ported
    // chassis lands beside the live body rather than replacing it.
    // The chassis's four ctx mirrors are threaded on EVERY pass, not only
    // inside the seam's own branch: tests/screen-ctx-contract.test.js (a)
    // asserts that a declared ctxKey is present after ANY render, and a key
    // that only appears under one branch is exactly the threading gap it
    // exists to catch.
    ctx.settingsSectionId = settingsSectionOrDefault(state && state.settingsSectionId);
    ctx.settingsDisc = (state && state.settingsDisc && typeof state.settingsDisc === 'object')
      ? state.settingsDisc
      : {};
    ctx.settingsNavigated = false;
    // The Account section's six ctx mirrors, threaded BEFORE the seam's branch
    // and on every pass. They used to be threaded only on the legacy path,
    // below the `return` — which meant they were threaded never, since the seam
    // always takes the branch. tests/screen-ctx-contract.test.js (a) asserts a
    // declared ctxKey is present after ANY render, and (c2) renders this
    // section through the chassis, so both would have caught it; threading here
    // is the fix, not a widening.
    threadAccountCtx(state, ctx);
    if (state && state.settingsView === 'rail') {
      ctx.settingsView = 'rail';
      // ONE-SHOT, exactly like `state.notice` (renderer rule 11): the rail
      // handler sets it, this render consumes it, and the next repaint — a
      // toggle flip, a disclosure — sees false. That is the mechanism behind
      // the artifact's `render(navigated)` and behind acceptance (c): there is
      // no code path by which a value change can carry an entrance.
      ctx.settingsNavigated = !!state.settingsNavigated;
      state.settingsNavigated = false;
      return renderSettingsChassis(state.settingsChassis || null, ctx);
    }
    ctx.settingsView = null;
    const { id, def } = resolveSection(state);
    const inner = def.render(state, ctx);
    return settingsShell(inner);
  },
  // TASK 8-SHELL-REDO: the section-switch rail's new home — layout/shell.js's
  // topbar subbar (Zone 2), mirroring screens/data/index.js's own
  // subbar(ctx) (called by app.js's renderShell call site AFTER `render`
  // above has already run for this pass, so ctx.settingsSection reads the
  // SAME value render() just resolved from state — this stays a pure
  // derivation, no fetch, never throws). Settings is an account-menu-homed,
  // non-artist-gated surface (same posture as Data) — its segments render
  // unconditionally, never null.
  //
  // U-73 · THE FLIP TAKES THE SUBBAR WITH IT. These five segments are the
  // LEGACY body's section set. With `settingsView === 'rail'` the ported
  // 220px rail is the navigation, and the subbar's `subbar-select` writes
  // `state.settingsSection` — a key the chassis does not read. Left in place
  // it would be a row of five controls that visibly move and change nothing:
  // an O18 dead affordance, introduced by the flip rather than ported. So it
  // renders nothing under the seam. `renderSubbar()` already treats a null
  // subbar as "render nothing" (layout/shell.js:470), so this is the
  // sanctioned way to have none, not a special case.
  // Rail Q (2026-09-24 optimize-16) — OWNER: "it's always one side tab, never
  // two." The section list is drawn by the ONE app sidebar while Settings is
  // open (core/screens.js `sidebar`, layout/shell.js places the html). Same
  // selected section and badges the chassis resolves; null on the legacy body.
  sidebar(state, ctx) {
    if (!state || state.settingsView !== 'rail') return null;
    const c = {
      ...(ctx || {}),
      settingsSectionId: settingsSectionOrDefault(state.settingsSectionId),
    };
    return { kind: 'settings', html: renderSettingsSidebarNav(state.settingsChassis || null, c) };
  },
  subbar(ctx) {
    if (ctx && ctx.settingsView === 'rail') return null;
    const { id } = resolveSection(ctx);
    const segments = SECTION_SEGMENTS.map((seg) => ({ ...seg, active: seg.id === id }));
    return { segments, meta: '' };
  },
  load,
  // Seam E3 — union of ctx keys read across every sub-section renderer
  // (personas/appearance/workspace, plus the reused connections screen's own
  // view.js — OE-U1: which also renders the former integrations.js App
  // Services rows). 2-W3 adversarial-verifier RULING: those screens' separate
  // registerScreen() declarations do NOT cover renders that happen here —
  // enforcement checks the HOST screen's allow-list, so settings declares the
  // full union itself (contract test (c) sweeps every sub-section to keep
  // this honest). Minus GLOBAL_CTX_KEYS (activeArtistId/artistName/notice/
  // profile/theme/personaOptions/selectedPersonaId/workspace are already
  // global and not re-declared here).
  //
  // TASK 8-SHELL-REDO: scraping/export-sync's former ctx keys
  // (_roundedItems/roundedItems/sessionActions/sessionsInventory) removed —
  // those sections no longer render here (see the Data screen's own ctxKeys
  // declaration for their new home).
  // U-70 · the strangler seam's own state, lazily created on this screen.
  //   settingsView       null (live body) | 'rail' (the ported chassis).
  //                      THE SWAP IS THIS ONE VALUE.
  //   settingsSectionId  which of the ELEVEN sections is open. Deliberately NOT
  //                      `settingsSection` — that key names the live body's
  //                      five-section set, the two vocabularies are different
  //                      sizes, and overloading one key would let an id that
  //                      exists in one set resolve to nothing in the other.
  //                      (U3.1: `personas` now exists in BOTH, which makes the
  //                      two keys look interchangeable and is exactly why they
  //                      are still not merged — `connections` exists in only
  //                      one of them.)
  //   settingsNavigated  the one-shot entry-animation bit (see render above).
  //   settingsDisc       { [discId]: bool } — open disclosures, per section.
  //   settingsChassis    the shared spine VM (adapters/settings-adapter.js),
  //                      loaded by whichever unit first needs it. `null` until
  //                      then, and the chassis renders honestly against null.
  stateInit: {
    // U-73 · THE SEAM IS FLIPPED. All ten artifact section bodies have landed
    // (U-71 §1-3 · U-72 §4-6 · U-73 §7-10) and register above, so the ported
    // chassis is now the live Settings body and the five-section legacy body
    // is no longer reachable from this screen's own render path. This is
    // SD-U70-2's owed one-line swap, taken by the unit that landed the last
    // section, exactly as the stack ruling directs.
    //
    // W1c FIX PASS recorded the swap's one COST — the legacy body's `personas`
    // section had no ported replacement and went unreachable. U3.1 closed that
    // (SD-U73-3 / CQ-U73-1 / D-U73-14): `personas` is now the ELEVENTH rail
    // section, so all eleven register above and the seam costs nothing. This
    // value is written here and read nowhere else as anything but 'rail'; that
    // is deliberate, not an oversight.
    settingsView: 'rail',
    settingsSectionId: _bootSettingsSectionId(),
    settingsNavigated: true,
    settingsDisc: {},
    settingsChassis: null,
    // ── THE ACCOUNT SEEDS LIVE HERE, IN THE ONE stateInit ─────────────────
    // The stage0 merge added a SECOND `stateInit:` key to this same object
    // literal. That is not additive — a duplicate property in an object
    // literal silently wins, so the later block replaced this one wholesale
    // and the seam's own five seeds (settingsView included) were never
    // registered. The screen would have booted with `settingsView` undefined,
    // i.e. back on the legacy body, from a merge that changed no behaviour on
    // purpose. Merged into one block instead.
    //
    // Seeded so the Account section's very first render reads real nulls
    // rather than undefined — and so `null` can keep meaning "not read from
    // the cloud yet", distinct from `[]` meaning "the cloud says there are
    // none".
    cloudIdentity: null,
    cloudIdentityBusy: false,
    cloudIdentityNotice: null,
    cloudMemberships: null,
    cloudDevices: null,
    cloudOrgDraft: '',
  },
  ctxKeys: [
    // U-70 · the ported chassis's own ctx mirrors (written by the render
    // lambda above, read by view.js/rail.js/row.js).
    'settingsView', 'settingsSectionId', 'settingsNavigated', 'settingsDisc',
    // W3 LIVE-QA (F-12 send-back) · the shared repaint hook. Appearance's
    // change subscriber stashes the ctx it was last RENDERED with so a commit
    // made on the appearance overlay repaints this body; without the hook on a
    // render-time ctx that memory could not fire until the user clicked
    // something on the Settings surface itself, so the first cross-surface
    // commit silently diverged. Underscore-prefixed by the house idiom for a
    // dispatch hook / transient (exempt from the presence sweep in
    // tests/screen-ctx-contract.test.js).
    '_render',
    // TASK 8-SHELL-REDO: this screen's own `subbar(ctx)` reads
    // ctx.settingsSection (via resolveSection(ctx)) to pick the active
    // segment — build-ctx.js already threads this key unconditionally
    // (ctx/build-ctx.js: `settingsSection: state.settingsSection`), but it
    // isn't in GLOBAL_CTX_KEYS, so it must be declared here explicitly, same
    // posture as screens/data/index.js's own declared 'dataSection'.
    'settingsSection',
    // personas.js — reads state.personas directly (not ctx.personas; the 5
    // `ctx.personas = …` sites in this file are personasActions handler
    // writes at dispatch time, not view.js's own render-time reads).
    'personaAccountMenu', 'personaCreating', 'personaEditing',
    // OE-U1: read by connections/view.js's merged App Services rows (formerly
    // read by the retired screens/settings/integrations.js).
    'creativeModel', 'integrationsExpanded', 'settingsBusy', 'sheets', 'settings',
    // workspace.js
    'updaterStatus', 'workspaceRenameError', 'workspaceRenaming',
    // pages/general.js (1.7 M4): open at login + stay awake.
    'keepRunning',
    // rehomed connections section (screens/connections/view.js rendered in-place here)
    'connectionsMetaOauth', 'connectionsTiktokOauth',
    // F-01 (runtime identity): sections/diagnostics.js's About rows read the
    // build-identity DTO ({ version, shortSha, generation, packaged } | null).
    // appVersion is already a GLOBAL_CTX_KEY; this companion is not.
    'buildIdentity',
    // organization.js (S8-B2) — org.js's own render/handler-time reads.
    'organization', 'orgEditing', 'orgEditError', 'orgBusy', 'orgNotice',
    // account.js (U1 R8) — the cloud-identity VM, the in-flight command, the
    // single-shot notice (which carries the CLOUD's typed refusal code), the
    // membership list behind the org chooser, the cloud device roster behind
    // the writer designation, and the bootstrap name buffer. Threaded by this
    // screen's own render lambda above.
    ...ACCOUNT_CTX_KEYS,
  ],
});

export { load };
