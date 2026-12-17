// screens/music/view.js — the Music screen (S5-M0 scaffold, D1/D3/D4; S5-M3
// adds the Pitch-ROI ledger above the Pitching pill's verbatim body).
//
// Pure HTML-string render, no DOM, no data fetching (the adapters + handlers
// shaped everything already). Three section pills — Catalog · Pitching ·
// conditional Release — with each pill's BODY the VERBATIM render output of
// the three already-built screens (screens/discography/view.js's
// renderDiscographyView, screens/release-detail/view.js's
// renderReleaseDetailView, screens/playlisting/view.js's
// renderPlaylistingView), exactly the Data screen's own recomposition pattern
// (screens/data/view.js) — no chrome-stripping here (unlike Data's sub-pills,
// each section keeps its OWN full page chrome — title/back-link/actions —
// since the wireframe's Music merge is a single shared pill rail sitting
// ABOVE three otherwise-unmodified page bodies, not a single unified header).
//
// D1: the Release pill only renders (and only appears in the pill rail) when
// ctx.currentReleaseId is set — its label is the open release's own title,
// truncated + escaped (never a static "Release" label once a real release is
// open, so users can tell which release the pill will return them to).
//
// TASK 3-SHELL (overnight-shell unit 3): the pill rail itself (Catalog ·
// Pitching · conditional Release) moved OUT of this file's page body into the
// topbar SUBBAR — see screens/music/index.js's subbar(ctx) selector, which
// owns _truncateReleaseLabel's twin now (the D1 truncation rule above still
// applies, just from that file). The outer "Music" pageHeader is also gone
// (the topbar owns the route title) — this file just composes the active
// section's own body inside `.mus-body`. `music-section-set` (the pill click
// action) STAYS registered exactly as before, unchanged, since
// release/view.js still dispatches it directly (back-links, "View
// pitching →") independent of the subbar; the new
// `subbar-select` route action in handlers.js shares its section-switch
// logic with `music-section-set` via one helper so the two paths can't drift
// (mirrors timeline/handlers.js's `_applyViewChange` precedent exactly).
//
// D4 (S5-M1): the Catalog pill's own OWN form is ranked "momentum cards" by
// default with a compact-list toggle. screens/discography/view.js itself is
// UNTOUCHED (per the brief's "Source screens' JS untouched") — it still
// exports only the full-page renderDiscographyView(vm, ctx), no finer-grained
// pieces. This file:
//   - renders NEW momentum cards (catalog-cards.js, this screen's own file)
//     when ctx.catalogViewMode !== 'compact' (the default);
//   - renders the discography screen's EXISTING table (sort select, group
//     toggle/expand/create, select-mode) VERBATIM — the real
//     renderDiscographyView(vm, ctx) output, unmodified — when the toggle is
//     set to 'compact'. Every existing action (discography-set-sort,
//     discography-toggle-group, discography-select-toggle, etc) ships
//     unchanged in compact mode.
//   - S7-A3: the "Audience — moving to the Audience surface" collapsed card
//     (orchestrator ruling 1) that used to render at the bottom of both modes
//     is RETIRED — that data now lives on the real Audience surface
//     (screens/audience/**). _recompose-catalog.js's slicing helper was
//     simplified back down to a 2-piece (prefix/catalogHtml) split.
// ── PORT UNIT U-40 (MUSIC-CATALOG-REFINED.html:57, :283-291) ───────────────
// The Music screen's page body becomes the contract's MULTI-PANE CHASSIS: the
// catalog rail on the left, the active section's body in the centre. The
// contract's third pane (#rightpane — release facts / tracklist / evidence) is
// U-41's deliverable (screens/music/right-pane.js, its own R: list); until it
// lands this renders TWO panes rather than an empty 340px column, and
// `.mus-page--3` is the one class U-41 adds to switch the grid on. Nothing
// about the section bodies below changed — the rail is a sibling of the body
// that was already there, not a replacement for any of it.
import { escapeHtml } from '../../lib.js';
import { renderMusicRail } from './rail.js';
import { segmented, select } from '../../components/controls.js';
import { icon } from '../../icons.js';
import { routeSkeleton } from '../../components/skeleton.js';
import { renderDiscographyView } from './catalog/view.js';
import { renderReleaseDetailView } from './release/view.js';
import { renderPlaylistingView, renderLogPitchModal } from './pitching/view.js';
import { renderCatalogCards } from './catalog-cards.js';
// U2.4 (audit — Compact residue): the dense listing that BELONGS to this
// workbench. It replaces the verbatim legacy Discography Releases section the
// compact branch used to re-mount as a second composition; see that module's
// header for the itemised equivalence.
import { renderCatalogCompact } from './catalog-compact.js';
import { recomposeCatalogPage } from './_recompose-catalog.js';
import { SORTS } from './catalog/adapter.js';
import { renderReleasePage } from './release/page.js';
import { musicSourceEntries } from './source-cards.js';
import { collectSourceCards } from '../../adapters/_shared/source-card.js';
import { SOURCE_POP_PREFIX } from '../../components/kit/source-card.js';
import { setPopoverContext } from '../../components/popover.js';

// ── PORT UNIT U-42 (MUSIC-CATALOG-REFINED.html:502-582, :584-615) ───────────
// The Pitching mode's centre pane and its own third pane. Same seam shape U-41
// took: two modules that nothing else imports would be dead code, so the mount
// points live here, in the two places the host already branches on section.
// SD-U42-1, RESOLVED — and this comment used to describe the problem as if it
// were still the shipping arrangement. It is not. The ported surface no longer
// simply STACKS ABOVE the existing Pitch Desk body: the two are reconciled
// through `_resolvePitchScope` below, which picks the release scope or the
// catalog desk from the live VM rather than rendering both one over the other.
// The reason the Desk was never deleted still stands and is worth keeping —
// it carries the funnel, cost·rate, capture chips, curator kanban, log and
// digest, none of which the artifact's pitching mode restores, and ~30 frozen
// tests pin its markup — but "stacks above" is no longer what happens.
import { renderMusicPitching } from './pitching.js';
import { renderMusicPitchRight } from './pitch-right.js';
// U11 (2026-09-24 optimize-16): Music › Playlists — built from stored pitch
// records + stored follower snapshots only (see the adapter's header).
import { renderMusicPlaylists } from './playlists/view.js';
import { buildPlaylistsVM, peekPlaylistSnapshots } from '../../adapters/playlists-adapter.js';
// F-04: the shared typed-state vocabulary. The release read failure renders as
// the register's own `section-error` state (components/absence.js), never as a
// hand-rolled card — same call the Audience screen's own section error makes.
// U2.4 (audit — three-pane invariant): the third pane is no longer allowed to
// vanish on a settled render, so the two typed states that can honestly fill it
// when there is nothing scoped to describe are imported alongside.
import { sectionErrorState, neverConfiguredState, routeAbsence } from '../../components/absence.js';
// U6.6 · liquid travel for this screen's subnav. See _subnav() below for the
// registration itself and why the spec overrides aria-current → aria-selected.
import { registerTablist, liquidReadyAttr } from '../../components/liquid-indicator.js';
// Pitch Desk rebuild: the standalone Pitch-ROI ledger module + its stacking seam
// are RETIRED (pitch-roi-view.js deleted). The Pitch Desk is now ONE view module
// (screens/music/pitching/view.js) that owns the funnel, cost·rate, capture
// chips, curator kanban + scorecards, log and digest — no ledger stacked above.

// Pitching's own skeleton branch (D3: shown while the lazy first-load is in
// flight — state.playlisting is still null but the section is already
// active). Mirrors routeSkeleton()'s own bare shape (no extra page chrome —
// the topbar/subbar already own the route title and pill rail above it, per
// TASK 3-SHELL).
function _pitchingSkeleton() {
  return routeSkeleton();
}

// Pitching pill body — S5-M3: the ROI ledger (funnel/costs/curator
// scorecards/aging board/bySong — pitch-roi-view.js) sits ABOVE the verbatim
// Playlisting body (the existing per-submission pitch log/filters, preserved
// unchanged — "deliverable, not casualty" per this wave's brief). The ledger
// reads ctx.pitchRoi (already-formatted VM from pitch-roi.js's
// formatPitchRoiVM, threaded by this screen's own render lambda below) and
// is entirely ADDITIVE — renderPitchRoiLedger returns '' when ctx.pitchRoi is
// null (e.g. the lazy load hasn't populated it yet, or the channel rejected),
// so the verbatim playlisting body still renders on its own in that case.
// ── U2.4 · G4 — ONE PITCHING SCOPE AT A TIME ────────────────────────────────
//
// SUPERSEDED: SD-U42-1 (recorded at this file's U-42 import block, ~:93-102)
// ruled that the ported release-scoped pitching surface would STACK ABOVE the
// existing catalog-wide Pitch Desk rather than replace it, because deleting the
// Desk would be silent scope loss. A203 then added `.mus-scopebreak`, a labelled
// separator between the two halves, to at least name the change of denominator.
//
// Audit F-11 measured the result: "new release-scoped pitching is stacked above
// the full catalog-wide legacy Pitch Desk" — one pane, one masthead naming one
// release, and then several thousand pixels of catalog-wide aggregate under a
// divider almost nobody scrolls to. OWNER GATE G4 (approved) supersedes
// SD-U42-1: ONE scope renders at a time, behind an EXPLICIT release⇄catalog
// switch. A203's separator has no job left and its markup is retired with the
// stack (its CSS rule stays in 20-music.css as an inert, documented remnant so
// tests/music-register-collapse.test.js's register assertion keeps its subject).
//
// NOTHING IS LOST: both halves are already loaded together by
// _loadPitchingSection (screens/music/handlers.js) and both are still rendered
// — just not simultaneously. The switch is render-only; it fires no fetch. The
// Pitch Desk's own pager, filters and sort are untouched.
const PITCH_SCOPES = ['release', 'catalog'];

// THE MALFORMED-VM GUARD (KNOWN HAZARD, U2.1 hand-off).
// `renderPlaylistingView` treats "truthy vm" as "fully-shaped vm" and
// dereferences `vm.filters.statuses` / `vm.filters.tracks` unconditionally
// (screens/music/pitching/view.js:182-183). A VM that arrived half-shaped —
// an older cached payload, a partial adapter return — therefore throws out of
// the render and takes the WHOLE Music route down, chassis included, which is
// precisely the failure mode U2.1 spent its budget closing everywhere else.
// This is the cheap shape check that makes the Desk fail CLOSED instead: a
// malformed VM degrades to the typed `section-error` state, the chassis and
// the rail stay live, and the reader is told which surface refused and why.
function _playlistingVmUsable(vm) {
  if (!vm || typeof vm !== 'object') return true; // null is a LEGAL vm — the Desk owns its own honest empty state
  return !!vm.filters && typeof vm.filters === 'object';
}

function _malformedDeskState() {
  return sectionErrorState({
    statement: 'The pitch desk could not be laid out.',
    explanation: 'The pitch record loaded, but not in a shape this desk can read — its filter vocabulary is missing, '
      + 'so no count on it could be trusted and none is shown. Nothing was written and nothing was lost; the catalog '
      + 'and the rail beside this pane are unaffected. Reload the pitch record to try again.',
    action: { label: 'Reload the pitch record', dataAction: 'music-pitch-reload' },
  });
}

// The default: the release scope when there IS a release-scoped VM to show,
// the catalog desk otherwise. An explicit choice wins, EXCEPT a choice of
// 'release' made while the release VM is gone (the reader deselected the
// release, or switched artist) — that falls back rather than rendering an
// empty pane under a switch claiming it is populated.
function _resolvePitchScope(ctx) {
  const wanted = PITCH_SCOPES.indexOf(ctx.musicPitchScope) >= 0 ? ctx.musicPitchScope : null;
  const hasRelease = !!ctx.musicPitch;
  if (wanted === 'release') return hasRelease ? 'release' : 'catalog';
  if (wanted === 'catalog') return 'catalog';
  return hasRelease ? 'release' : 'catalog';
}

// The switch. A real segmented control (`.segmented`'s own geometry, so it is
// the same object as every other segmented rail in the app), but hand-rolled
// rather than routed through `segmented()` because that primitive has no
// disabled channel and G4 requires the unavailable segment to still RENDER,
// honestly inert, carrying its reason — absence.js's `absenceAction` idiom
// (components/absence.js:160-186): a real `disabled` + `aria-disabled` button
// with the reason BESIDE it, never in a `title` alone.
function _pitchScopeSwitch(active, { releaseTitle, releaseDisabledReason, catalogDisabledReason }) {
  const segs = [
    {
      value: 'release',
      label: releaseTitle ? `This release · ${releaseTitle}` : 'This release',
      reason: releaseDisabledReason,
    },
    { value: 'catalog', label: 'Whole catalog', reason: catalogDisabledReason },
  ];
  const buttons = segs.map((s) => {
    const on = s.value === active;
    const off = !!s.reason;
    return `<button type="button" class="seg${on ? ' active' : ''}"`
      + ` data-action="music-pitch-scope" data-value="${escapeHtml(s.value)}"`
      + ` aria-pressed="${on ? 'true' : 'false'}"`
      + (off ? ` disabled aria-disabled="true" title="${escapeHtml(s.reason)}"` : '')
      + `>${escapeHtml(s.label)}</button>`;
  }).join('');
  const why = segs.filter((s) => s.reason)
    .map((s) => `<span class="mus-scope-why">${escapeHtml(s.reason)}</span>`)
    .join('');
  return `
    <div class="mus-scope">
      <div class="segmented mus-scope-seg" role="group" aria-label="Pitching scope">${buttons}</div>
      ${why}
    </div>`;
}

function _renderPitchingSection(ctx) {
  const scope = _resolvePitchScope(ctx);
  const deskVm = ctx.playlisting;
  const deskUsable = _playlistingVmUsable(deskVm);

  const releaseTitle = ctx.musicPitch && ctx.musicPitch.release && ctx.musicPitch.release.title
    ? String(ctx.musicPitch.release.title)
    : '';

  const switchHtml = _pitchScopeSwitch(scope, {
    releaseTitle,
    releaseDisabledReason: ctx.musicPitch
      ? null
      : 'No release is in focus, so there is nothing to scope these pitches to. Open a release from the catalog rail first.',
    catalogDisabledReason: deskUsable
      ? null
      : 'The catalog pitch record did not load in a readable shape, so the whole-catalog desk cannot be drawn.',
  });

  // ONE scope. Never both.
  const body = scope === 'release'
    ? renderMusicPitching(ctx.musicPitch, ctx)
    : (deskUsable ? renderPlaylistingView(deskVm, ctx) : _malformedDeskState());

  return `${switchHtml}${body}`;
}

// ── D4 (S5-M1): catalogViewMode segmented toggle (cards|compact) ────────────
// Sits beside the existing sort select in cards mode; in compact mode the
// discography table already renders its OWN sort select internally (verbatim
// renderDiscographyView output), so the toggle appears ABOVE that verbatim
// body rather than duplicating a second sort control.
function _catalogViewToggle(mode) {
  // S5-FIX-1 (live-qa #1): segmented() now renders icons itself from an ICON
  // NAME (never raw markup passed through `label` — that used to come back
  // as literal escaped "&lt;svg..." text once escapeHtml correctly refused
  // to trust it).
  return segmented('catalog-view-mode-set', [
    { value: 'cards', label: 'Cards', icon: 'grid' },
    { value: 'compact', label: 'Compact', icon: 'list' },
  ], mode);
}

// S7-A3: the "Audience — moving to the Audience surface" collapsed card
// (orchestrator ruling 1) that used to render here is RETIRED — see the file
// header comment for the rationale. _renderAudienceCard is deleted along with
// it; recomposeCatalogPage no longer returns an audienceHtml field.

// Catalog pill body: cards (new default) or compact (verbatim discography
// table). Slices the ONE real renderDiscographyView(vm, ctx) call via
// _recompose-catalog.js so every non-table piece (header, freshness chip,
// coverage strip, summary cards) stays byte-identical to the standalone
// Discography route regardless of which view mode is active.
function _renderCatalogSection(ctx) {
  const fullHtml = renderDiscographyView(ctx.discography, ctx);
  const { prefix, catalogHtml } = recomposeCatalogPage(fullHtml);
  // No catalog marker found at all (e.g. discography's own routeLoading/empty
  // branches that never reach the releases-card shape) — show that output
  // verbatim, unmodified, exactly as the M0 scaffold already did.
  if (!catalogHtml) return fullHtml;

  const mode = ctx.catalogViewMode === 'compact' ? 'compact' : 'cards';
  const vm = ctx.discography;
  const releases = vm && Array.isArray(vm.releases) ? vm.releases : [];
  const sort = ctx.discographySort || 'streams';

  // ── U2.4 (audit — Compact residue) ────────────────────────────────────────
  // The compact branch used to return `catalogHtml` VERBATIM: the sliced
  // `data-recompose="catalog-releases"` section of the pre-merge Discography
  // page, complete with its own `section()` shell, its own "Releases" title,
  // its own count note, its own sort `select()` and its own "Group" button —
  // a second, self-contained page composition sitting inside this workbench's
  // centre pane, under a toolbar that already carried a sort control. That is
  // the migration residue the audit names.
  //
  // Compact is now the workbench's OWN dense listing (catalog-compact.js), and
  // BOTH modes share ONE toolbar carrying the view toggle, the sort select and
  // the release count. Every action, every datum and the whole select/group
  // workflow survive; only the duplicate controls and the nested page
  // furniture are gone (ledgered in the unit report).
  //
  // WAVE-4 LIVE-QA (bug 3) — the "Group" control did NOT survive that move.
  // catalog/view.js:755 still builds it (`groupableCount >= 2`), but it builds
  // it into the Releases section's `control` slot, and that whole section is
  // the `catalogHtml` slice this function REPLACES with `body`. So on a
  // 7-release catalog the gate passed, the button was rendered, and it was
  // then thrown away — in cards mode AND in compact mode, because both modes
  // discard the same slice. The claim above that "the whole select/group
  // workflow survives" was false for its entry point: every downstream action
  // (`discography-toggle-pick`, `-group-type`, `-group-name`, `-group-create`,
  // `-ungroup`) was reachable only from a mode nobody could enter.
  //
  // Restored onto the SHARED toolbar, which is where the workbench's own
  // grammar puts a list-wide action, so it renders in both modes rather than
  // once per mode.
  const selectState = ctx.discographySelect || null;
  const selecting = !!(selectState && selectState.active);

  // Grouping is a LIST operation: the pick checkbox, the member rollup and the
  // group bar all live in the dense listing (catalog-compact.js). The momentum
  // cards have no pick affordance at all, so select mode renders the dense
  // list whichever mode the user was in — the alternative is a toolbar button
  // that, in the default view mode, opens a workflow with no visible controls.
  // `ctx.catalogViewMode` is NOT touched, so cancelling returns to the mode
  // the user actually chose.
  const bodyMode = selecting ? 'compact' : mode;
  const body = bodyMode === 'compact'
    ? renderCatalogCompact(releases, sort, ctx.mediaCache || {}, ctx)
    : renderCatalogCards(releases, sort, ctx.mediaCache || {}, ctx.comparePins || [], ctx);

  // Nothing to list in either form (no releases, or a VM shape neither renderer
  // can card up) — fall back to the verbatim honest empty state the catalog
  // screen itself already rendered, so an empty catalog is never silently
  // swallowed by a mode branch. The toolbar is omitted with it: a view-mode
  // toggle only means something once there is a list to switch the form of.
  if (!body) return `${prefix}${catalogHtml}`;

  const count = releases.length;
  // Item 22 (2026-09-24 optimize-16): the read model folds Apple's "X - Single"
  // / "X - EP" duplicate rows into "X". Said once, here, beside the count it
  // changed — only when something was folded.
  const folded = vm && Number.isFinite(Number(vm.foldedDuplicates)) ? Number(vm.foldedDuplicates) : 0;
  const foldedNote = folded > 0
    ? ` · <span title="${escapeHtml('Apple lists some releases a second time as “Title - Single” or “Title - EP”. '
      + 'Those rows are merged into the release they repeat; their data is kept and never counted twice.')}">`
      + `${escapeHtml(`${folded} Apple duplicate${folded === 1 ? '' : 's'} merged`)}</span>`
    : '';
  // The same gate catalog/view.js:755 applies — a group needs two groupable
  // (non-group) releases to exist at all, so below that the control is not
  // rendered rather than rendered disabled.
  const groupableCount = releases.filter((r) => !r.isGroup).length;
  const groupToggle = groupableCount >= 2
    ? `<button type="button" class="btn sm${selecting ? ' active' : ''}" data-action="discography-select-toggle"`
      + ` aria-pressed="${selecting ? 'true' : 'false'}">${icon('disc', { size: 13 })} Group</button>`
    : '';
  // While selecting, the view toggle is withheld: the body is pinned to the
  // dense list for the duration, so a control offering to switch it would be
  // a control that does nothing. The empty span keeps the toolbar's
  // space-between rhythm so the right cluster does not jump left.
  const toolbar = `
    <div class="mc-toolbar">
      ${selecting ? '<span></span>' : _catalogViewToggle(mode)}
      <div class="mc-toolbar-right">
        <span class="mc-toolbar-n">${escapeHtml(`${count} release${count === 1 ? '' : 's'}`)}${foldedNote}</span>
        ${groupToggle}
        ${select('discography-set-sort', SORTS, sort, { ariaLabel: 'Sort releases' })}
      </div>
    </div>`;

  return `${prefix}${toolbar}${body}`;
}

// ── Release pill body ─────────────────────────────────────────────────────────
// 2026-09-27 optimize-16 w2c (unit 2.3, DESIGN-1.6 §1.5 / §5.4): ONE page.
// The U-41 ported panels stacked over the legacy dossier, the comparable-periods
// toggle and the Campaign control are gone from this route; the condensed
// release page (release/page.js) leads with this week and puts lifetime one
// level down. renderReleaseDetailView still answers the no-VM path (its
// honest empty / loading state).
function _renderReleaseSection(ctx) {
  const vm = ctx.releaseDetailPage;
  if (!vm) return renderReleaseDetailView(vm, ctx); // honest empty / routeLoading passthrough
  return renderReleasePage(vm, ctx);
}

// ── PORT UNIT U-40: the `.xtabs` subnav (MUSIC-CATALOG-REFINED.html:275-281,
// styled at :50-52) ────────────────────────────────────────────────────────
// TWO MODES — the density floor's own minimum — labelled exactly as the
// artifact draws them: **Streaming | Pitching**. "Streaming" is the artifact's
// name for the mode whose panes are the catalog rail + the catalog body; the
// section id underneath stays `catalog`, which is what state.musicSection,
// every existing action and the topbar subbar segment already call it, so
// nothing downstream is rewritten to land this.
//
// The tabs dispatch 'music-subnav-select' (data-value), which delegates to the
// very same _setMusicSection helper 'music-section-set' and the subbar's
// 'subbar-select' use — one switch path, three doors, no drift. It carries its
// own key only because tests/music-screen.test.js pins the RETIRED three-pill
// rail's 'music-section-set' markup out of the page body (a TASK 3-SHELL
// decision predating this port, in a tree this unit cannot write); see
// handlers.js's entry and SD-U40-3 for the contract question that overlap
// raises. No new state, no addEventListener.
//
// PRESERVED DATASET MARKER (acceptance (b)): each tab carries the artifact's
// own `data-i` index attribute.
//
// RECORDED DEVIATION D-U40-3 (SCOPE-DEBT SD-U40-3): the artifact positions the
// sliding `.pill` by measuring offsetWidth/offsetLeft in script. This renderer
// paints from a string and has no layout pass to measure in, so the pill is
// positioned from the ACTIVE INDEX in CSS (`.xtabs[data-active="1"]`) — the
// identical substitution screens/content/filters.js's renderViewTabs already
// made for the same artifact component (D-U30-6). Blend mode, geometry and
// easing are the artifact's, unchanged. The tabs are real <button>s rather
// than the artifact's <span>s so Enter/Space operate them natively (there is
// no global Enter-on-[data-action] keydown branch in app.js to lean on).
const SUBNAV_TABS = [
  { id: 'catalog', label: 'Streaming' },
  { id: 'pitching', label: 'Pitching' },
  // U11 (2026-09-24 optimize-16): third mode — playlists placed on.
  { id: 'playlists', label: 'Playlists' },
];

// FR-14 (b) / pixel-verifier finding, 2026-08-18: `section` is 'catalog' |
// 'pitching' | 'release' (screens/music/view.js's own ctx.musicSection), but
// SUBNAV_TABS only ever has two ids ('catalog', 'pitching') — 'release' is a
// drill-in state WITHIN Streaming (MUSIC-CATALOG-REFINED.html has no third
// xtabs state; opening a release only changes `selId`, never `mode` — see
// release-detail.js's _backToCatalog() header comment). The PILL's visual
// position (`data-active`) already accounted for this (`idx` falls back to 0
// — Streaming — for 'release'), but each tab's `aria-selected` was computed
// from `section === t.id` directly, which is false for BOTH tabs when
// section is 'release': the pill was drawn over "Streaming" while the
// accessibility tree reported neither tab selected — an aria-honest CSS-only
// tri-state UI must derive both facts from the SAME index, not from two
// different comparisons that agree only for two of the three reachable
// section values.
// A192: the three missing halves of the tab pattern, added here (the fourth —
// arrow-key focus movement — is screens/music/xtabs-keys.js, booted from this
// screen's load()):
//   1. ROVING TABINDEX. Exactly ONE tab is in the Tab order (`tabindex="0"` on
//      the selected tab, `-1` on the other), which is what `role="tablist"`
//      promises. Both tabs were simultaneous tab stops before.
//   2. `aria-controls` → the panel each tab switches, and a matching
//      `role="tabpanel"` + `aria-labelledby` on `.mus-body` (rendered below).
//      Neither tab pointed at anything, so the relationship the roles assert
//      did not exist in the accessibility tree.
//   3. THE DEAD `.pill` SPAN IS GONE. It has been `display:none` since
//      D-W4C-1 retired the blend-mode fill (20-music.css) and its retention was
//      explicitly justified by "screens/music/view.js is out of this lane's
//      write scope" — that scope note no longer applies, and shipping an
//      element whose only job is to not be painted is the "old design reused in
//      the new design" class the owner named. The CSS rule that hides it stays
//      as a harmless guard.
const MUSIC_PANEL_ID = 'music-tabpanel';
function _tabId(id) { return `music-tab-${id}`; }

// ── U6.6 · THE SUBNAV IS A GLASS CAPSULE, AND IT IS CENTRED ─────────────────
// OWNER DIRECTIVE (2026-08-23, with screenshots): "These are not currently
// liquid glass but need to be since they're navigation. and also exist in two
// completely different placings. One is centered, the other is right aligned.
// i prefer center aligned."
//
// THE STRUCTURE, AND WHY IT IS A WRAPPER RATHER THAN `.lg` ON THE TABLIST.
// 96-glass.css's recorded deviation D-L13-1 refused the real material on these
// controls for a reason that is still true: the engine mounts its layer divs as
// the element's FIRST CHILDREN and expects the content in a `.lg__content`
// wrapper, and `.xtabs` is `role="tablist"` — neither six layer divs nor a
// wrapping div may sit inside a tablist without breaking what the role
// promises about its owned children. So the CAPSULE is a new element AROUND
// the tablist (`.xcap`, the same shape `.cpill` uses in the chrome:
// layout/shell.js:295 — `.lg` outside, `.lg__content` holding the real
// control), and the tablist keeps its exact markup, its exact children and its
// exact ARIA. mountGlass inserts before `firstElementChild`, so `.lg__content`
// stays last and the tabs paint above every layer.
//
// TIER: `.lg--chrome` — the md rung (96-glass.css:534 resolves it from
// --g-tier-md-*), which is what a chrome strip that carries small text takes.
// NOT the frame rung (this is not a content card) and NOT the transient rung
// (this is not a summoned surface, and U5.9's transient family is closed —
// tests/u55-size-tiers.test.js pins its three constructors, and a route-body
// capsule is not one of them). `tb-nodrag` is deliberately NOT taken — it opts
// out of the frameless window's titlebar drag region, and nothing in the route
// body is inside it.
//
// THE INDICATOR IS EMITTED, NOT CONJURED. components/liquid-indicator.js will
// create a `.tab-liquid` span if it does not find one, but that first creation
// lands a frame after the paint. Emitting it here (aria-hidden, exactly as
// layout/shell.js:919 emits the shell's own) means the fill is already in the
// right place on the frame the swap paints. Under no-JS it is `width: 0;
// opacity: 0` and the selected tab paints its own fill — see 20-music.css.
const SUBNAV_TABLIST_ID = 'music-xtabs';
// Idempotent by id (registerTablist merges a repeat registration), and at
// module scope so the ONE call in app.js's render path — syncLiquidIndicator()
// — finds this tablist the first time this screen's markup exists.
// aria-current/"page" is the DEFAULT spec because the shell's `#tabs` is a nav
// of links; a tablist marks its selection with aria-selected, so both halves of
// the pair are overridden here rather than the markup being bent to the engine.
registerTablist({
  id: 'music-subnav',
  selector: `#${SUBNAV_TABLIST_ID}`,
  currentAttr: 'aria-selected',
  currentValue: 'true',
});

function _subnav(section) {
  const idx = section === 'pitching' ? 1 : section === 'playlists' ? 2 : 0;
  const tabs = SUBNAV_TABS.map((t, i) => `<button type="button" class="tab" role="tab"`
    + ` id="${_tabId(t.id)}" aria-controls="${MUSIC_PANEL_ID}"`
    + ` tabindex="${i === idx ? '0' : '-1'}"`
    + ` data-action="music-subnav-select" data-value="${escapeHtml(t.id)}" data-i="${i}"`
    + ` aria-selected="${i === idx ? 'true' : 'false'}">${escapeHtml(t.label)}</button>`).join('');
  return `
    <div class="mus-subnav">
      <div class="xcap lg lg--chrome" data-glass>
        <div class="lg__content">
          <div class="xtabs" id="${SUBNAV_TABLIST_ID}" role="tablist" aria-label="Music mode" data-active="${idx}"${liquidReadyAttr()}>
            <span class="tab-liquid" aria-hidden="true"></span>
            ${tabs}
          </div>
        </div>
      </div>
    </div>`;
}

// `vm` is unused (Music has no single top-level VM of its own — each pill's
// body reads its OWN VM off ctx: ctx.discography / ctx.releaseDetailPage /
// ctx.playlisting, threaded by screens/music/index.js's render lambda). The
// (vm, ctx) signature is kept anyway to match every sibling screen's view
// export shape (renderDiscographyView(vm, ctx) etc.) for grep-friendliness.
//
// S5-FIX-2 (live-qa #2 root cause): this used to skeleton the ENTIRE body
// unconditionally whenever ctx.routeLoading was true — including background
// reloads fired by in-place filter/sort handlers (e.g. playlisting-set-status
// via ctx._rerenderWithLoad()) that already have their section's data in
// hand. That tore every control inside the body (the pitching status
// dropdown among them) out of the DOM on the immediate render(), so
// scroll-keeper's restoreFocus found nothing to restore focus onto — a
// stale-while-revalidate gap Explore/Data/Timeline/Posts/Today already close
// with a `routeLoading && !<section vm>` guard (see explore/view.js's
// renderExploreView). Mirrored here per active section: only fall back to
// the bare route skeleton when THAT section's own vm is genuinely absent
// (first paint / a hard route switch); once data exists, stay mounted and
// let each inner screen's OWN `if (!vm) { if (routeLoading) skeleton }` guard
// (already correct, see catalog/pitching/release view.js) do the same
// stale-while-revalidate render on its own body.
// ── F-04: the release-detail read failure, stated ───────────────────────────
// The copy names WHAT failed (this release's detail read, by id) and WHAT TO
// DO (retry it, or pick another release from the rail beside it) — never
// "Something went wrong", which tells the owner nothing they can act on and is
// exactly the class of copy this screen's register forbids. It is the typed
// `section-error` state, so the rest of the Music chassis — the rail, the
// subnav — stays live and usable underneath it: the release read failing does
// not make the catalog unreadable.
//
// `sectionErrorState` escapes both strings itself (absence.js's `pr`), so the
// id interpolated below cannot carry markup through.
function _releaseErrorBody(err) {
  const id = err && err.releaseId ? String(err.releaseId) : '';
  return sectionErrorState({
    statement: 'This release’s details could not be read.',
    explanation: (id ? `The detail read for release ${id} was refused, ` : 'The release detail read was refused, ')
      + 'so nothing is shown here — this is a failed read, not a release that is missing from the catalog. '
      + 'Retry the read, or pick another release from the catalog rail.',
    action: { label: 'Retry this release read', dataAction: 'music-release-retry' },
  });
}

export function renderMusicView(vm, ctx = {}) {
  const active = ctx.musicSection || 'catalog';

  const sectionVm = active === 'release' ? ctx.releaseDetailPage
    : (active === 'pitching' || active === 'playlists') ? ctx.playlisting
    : ctx.discography;

  // TASK 3-SHELL: no outer pageHeader here — the topbar owns the "Music"
  // route title and the Catalog/Pitching/Release pills (screens/music/
  // index.js's subbar). Bare skeleton, matching Timeline's own container
  // skeleton branch post-subbar-adoption.
  // FR-P6 (OWNER RULING, 2026-08-18) — NO LEGACY FRAME WHILE THE ENTRY
  // DECIDES. `ctx.musicEntryPending` is raised SYNCHRONOUSLY at the top of the
  // route loader (screens/music/handlers.js's _load) on every entry and
  // artist switch, and lowered in load()'s `finally` once the decision has
  // committed. While it is up, this route renders the ported loading state and
  // nothing else — the identical skeleton the guard below already paints on
  // first paint, so an entry shows ONE continuous skeleton rather than a
  // skeleton, a legacy catalog, and then the surface.
  //
  // It is checked FIRST, and independently of routeLoading/sectionVm, because
  // the frame this stops is precisely the one where BOTH of those look
  // healthy: the loader has already assigned state.discography (so sectionVm
  // is truthy) while it is still awaiting the default release's detail VM, and
  // any repaint landing in that window — a media-cover resolve, an activity
  // tick — would otherwise lay out the pre-port Discography body for as long
  // as that fetch takes (verifier finding (b)).
  // ── F-04 (audit) — THE CHASSIS INVARIANT ─────────────────────────────────
  // These two guards used to `return` a bare `<div class="page">` carrying the
  // skeleton and NOTHING else — no `.mus-chassis`, no `.mus-rail`. That is two
  // different page geometries for one route: the pane-scroll chassis and its
  // rail appear, disappear and reappear as the loader moves between states, so
  // an entry visibly re-lays-out (and the rail's own scroll position, which
  // `data-scroll-preserve` restores by node, has nothing to restore onto).
  // They are now BODIES, not early returns: every settled render of this route
  // — pending, loading, errored, empty, populated, in any section — emits the
  // same `.mus-chassis` + `.mus-rail` frame, and only the detail pane's
  // contents change. The skeleton itself is unchanged, and it still paints
  // instead of any section body while `musicEntryPending` is up (FR-P6), which
  // is the assertion tests/music-entry-fr-p6.test.js pins.
  let body;
  // True while the detail pane holds a LOADING SKELETON rather than a settled
  // body. The third pane is suppressed only for those: geometry that has not
  // resolved yet is not a render anyone can read a fact off.
  //
  // ── DIRECTOR RULING (Wave 2, supersedes U2.1's placeholder note) ──────────
  // A typed ERROR is NOT a placeholder. It is a settled render — the read is
  // over, it failed, and the screen is stating that fact. Folding it in with
  // skeletons dropped `.mus-right` on the error state and gave the route a
  // fourth geometry, which is exactly the defect U2.4 closed everywhere else.
  // So the error state keeps the third pane and fills it with its own typed
  // absence: the facts column says why it has no facts, at the same geometry
  // as every other settled state. Only musicEntryPending / routeLoading — real
  // skeletons — still suppress the pane.
  let placeholder = true;
  // The centre pane is showing the typed release-read failure. Tracked apart
  // from `placeholder` so the third pane can answer it rather than vanish.
  let detailReadFailed = false;
  // Same, for the typed CATALOG read failure (live-QA re-check).
  let catalogReadFailed = false;
  if (ctx.musicEntryPending) {
    body = routeSkeleton();
  } else if (ctx.routeLoading && !sectionVm) {
    body = routeSkeleton();
  } else if (active === 'release' && ctx.releaseDetailError) {
    // F-04: the read was REFUSED. Not an absent release, not an empty pane,
    // and not a silent bounce to Catalog — the typed section error names what
    // failed and offers the one action that fixes it.
    // Wave 2 ruling: a settled render, so the three-pane frame stays up.
    placeholder = false;
    detailReadFailed = true;
    body = _releaseErrorBody(ctx.releaseDetailError);
  } else if (active === 'release' && ctx.currentReleaseId && ctx.releaseDetailPage) {
    // A release is open AND its own read SUCCEEDED. This wins over any catalog
    // failure below: the release's read is a different read, and it worked —
    // hiding a successfully-read release behind the catalog's failure would be
    // its own dishonesty.
    placeholder = false;
    body = _renderReleaseSection(ctx);
  } else if (active === 'pitching') {
    // Lazy-load in flight: state.playlisting is still null on the FIRST
    // switch to this pill (the load fired but hasn't resolved yet) — render
    // the skeleton rather than falling through to playlisting's own "no vm"
    // empty state, which would incorrectly read as "no pitches ever".
    // U2.4: the skeleton is a PLACEHOLDER like every other, so U2.1's
    // suppression rule applies to it too (a facts column beside a skeleton
    // would be describing something the centre pane is not showing yet).
    if (ctx.playlisting) {
      placeholder = false;
      body = _renderPitchingSection(ctx);
    } else {
      body = _pitchingSkeleton();
    }
  } else if (active === 'playlists') {
    // U11: skeleton until the section loader has settled BOTH reads (pitch
    // records + stored follower snapshots) for this artist.
    const snap = peekPlaylistSnapshots(ctx.activeArtistId);
    if (snap && snap.settled) {
      placeholder = false;
      const sort = ctx.musicPitchUi && ctx.musicPitchUi.plSort === 'recent' ? 'recent' : 'audience';
      // 2026-09-27 optimize-16 W2 integration (u25 H): ctx travels so the
      // matrix names the artist and writer-only content follows the role.
      body = renderMusicPlaylists(buildPlaylistsVM(ctx.playlisting, snap, { sort, artistName: ctx.artistName }), { pitchesFailed: !ctx.playlisting, ctx });
    } else {
      body = _pitchingSkeleton();
    }
    // RELEASES WB I-3: "Log a pitch…" on Playlists opens the same dialog here,
    // where it was pressed (its handler aims focus at the first field), so
    // nothing is left set that would open it later on Pitching unasked.
    if (ctx.playlistingLogPitchOpen) body += renderLogPitchModal(ctx, ctx.playlisting || null);
  } else if (ctx.discographyError) {
    // ── LIVE-QA BUG 8 (Wave 2) — a refused CATALOG read is not an empty catalog
    // The loader used to let this rejection abort the whole route load, which
    // left whatever was last painted on screen (including a previous release's
    // numbers under a newly-selected release). It is typed now, and a typed
    // failure is a settled render: same three-pane frame, same retry grammar
    // as the release error above.
    //
    // ── LIVE-QA RE-CHECK (Wave 2, ordering fix) ──────────────────────────────
    // This branch used to sit LAST, behind `active === 'release' &&
    // ctx.currentReleaseId` — and `currentReleaseId` survives entry (FR-P6's
    // decision auto-opens a release), so on a live cold entry with the catalog
    // poisoned the release branch won every time and this was dead code in all
    // three driven states. It now sits AHEAD of the release branch, but only
    // of the branch that renders a release WITHOUT a valid detail VM: a
    // release whose own read succeeded (just above) still owns the centre, and
    // a release whose own read was REFUSED still gets the typed release error
    // (further above), because that error is about the thing the user is
    // actually pointing at. In both of those cases the catalog failure is
    // carried by the RAIL, which is the pane that owns the catalog.
    placeholder = false;
    catalogReadFailed = true;
    body = sectionErrorState({
      statement: 'The catalog could not be read.',
      explanation: 'The releases read was refused, so no catalog is listed here — this is a failed read, '
        + 'not an artist with no releases. Nothing is missing from the record; the releases, figures and '
        + 'dates are unchanged on disk. Retry the read, or switch to another surface.',
      action: { label: 'Retry the catalog read', dataAction: 'music-catalog-retry' },
    });
  } else if (active === 'release' && ctx.currentReleaseId) {
    // A release is open, its read did not fail, and it has no detail VM — the
    // genuine-absence path. _renderReleaseSection owns that copy.
    placeholder = false;
    body = _renderReleaseSection(ctx);
  } else {
    placeholder = false;
    body = _renderCatalogSection(ctx);
  }

  // ── U2.4 · THE THREE-PANE INVARIANT ──────────────────────────────────────
  //
  // SUPERSEDED: SD-U40-1 ruled that `.mus-page--3` would switch on ONLY when
  // the third pane had scoped data, on the reasoning that "an empty 340px
  // column is worse than an honest two-column grid". U-41 and U-42 both
  // inherited that rule verbatim.
  //
  // The audit measured what it actually produces: "Catalog is intentionally
  // two-pane; Pitching loses the third pane when scoped data is absent." One
  // route, three different page geometries, re-laying-out as the reader moves
  // between sections and as data arrives — the same class of defect U2.1
  // closed for the chassis and the rail one level up. The premise was also
  // false: the alternative to a populated column was never an empty one, it is
  // a TYPED one. absence.js already renders "there is nothing here, and here is
  // why" at the same geometry as every other state in the app.
  //
  // So: EVERY settled, non-placeholder render emits the third pane. What
  // changes is its CONTENT, never its presence. U2.1's placeholder suppression
  // is untouched and still stands — a skeleton or a typed error in the centre
  // pane keeps NO third pane, because a populated facts column beside either
  // would be claiming to describe something that is not on screen.
  let rightPane = '';
  let rightLabel = 'Release facts';
  if (placeholder) {
    rightPane = '';
  } else if (detailReadFailed) {
    // The read failed, so this column has no facts to state — and says so,
    // instead of disappearing and taking the page geometry with it. It does
    // NOT repeat the centre pane's retry action: one failure, one affordance.
    rightPane = sectionErrorState({
      statement: 'Release facts are unavailable while this read is failing.',
      explanation: 'This column states the facts, tracklist and captured signals of ONE release. The detail read '
        + 'for the open release was refused, so there are no facts to state — nothing here is missing data about '
        + 'the release, it is an unfinished read. Retry the read beside this column, or pick another release from '
        + 'the catalog rail.',
    });
  } else if (catalogReadFailed) {
    // The centre is showing the catalog failure, so nothing is open — and the
    // reason nothing is open is the failed read, not an empty selection.
    rightPane = sectionErrorState({
      statement: 'No release facts while the catalog read is failing.',
      explanation: 'This column states the facts, tracklist and captured signals of ONE release. The catalog '
        + 'read was refused, so there is no listing to pick a release from and nothing is open here. Retry the '
        + 'catalog read beside this column.',
    });
  } else if (active === 'release' && ctx.currentReleaseId) {
    // 2026-09-27 optimize-16 w2c (unit 2.3): the release page states its own
    // facts in its header (type, artist, release day; ISRC under •••), so the
    // "Release facts" column repeated them — "no duplicate facts on one
    // screen". The page takes the width, as the catalog does.
    rightPane = '';
  } else if (active === 'pitching' && ctx.musicPitch && _resolvePitchScope(ctx) === 'release') {
    rightPane = renderMusicPitchRight(ctx.musicPitch);
    rightLabel = 'Submission details';
  } else if (active === 'playlists') {
    // U11: the card grid takes the full width — nothing is selected, so there
    // is no single item for a facts column to describe (same collapse as the
    // catalog with no release open).
    rightPane = '';
  } else if (active === 'pitching') {
    // Whole-catalog scope (G4). The Pitch Desk is an artist-wide surface with
    // no single submission in focus, so there is no submission to describe —
    // said out loud rather than by deleting the column.
    rightLabel = 'Submission details';
    rightPane = routeAbsence(neverConfiguredState({
      statement: 'No single submission is in focus.',
      explanation: 'This column describes ONE pitch submission. The whole-catalog desk beside it counts every '
        + 'submission on this artist, so there is no one submission for it to be about. Switch the scope to a '
        + 'release, or open a release from the catalog rail, to fill this column.',
    }));
  } else {
    // Catalog (Streaming, no release open). 2026-09-24 optimize-16 (item 2):
    // the column COLLAPSES instead of spending a quarter of the screen on
    // "No release is open…". Nothing is selected, so there are no facts to
    // state; the catalog takes the width, and the column returns the moment a
    // release is opened. (The error and pitching branches above keep theirs.)
    rightPane = '';
  }

  // ── PANE-SCROLL CHASSIS (owner defect D7 / A180 / A181 / A197) ────────────
  // MUSIC-CATALOG-REFINED.html:55-59,82 — "Each pane owns its scroll: the page
  // never scrolls as one body." The contract bounds `#page` to the viewport
  // (`height:calc(100vh - 111px)`) and gives `#rail`/`#detail`/`#rightpane`
  // their own `overflow-y` + `min-height:0`.
  //
  // The `mus-chassis` class + `data-panes="1"` marker are the exact shape the
  // CONTENT screen already proved in this tree (`.ctnt-chassis[data-panes="1"]`,
  // 20-content.css:325-368): the class gives `.view-wrap` a real resolved
  // height to measure against, and `data-panes` is the one attribute the pane-
  // bounding rules key off so the sub-1100px breakpoint can hand every pane
  // back to the document scroller exactly as the contract does (:66-72).
  // `min-height:0` on EVERY grid ancestor is the load-bearing half — a grid
  // child's implicit min-size defeats `overflow` without it (ELEVATED-APP.html
  // :2069-2078 calls it "THE line. Without it overflow is inert").
  // 2026-09-24 optimize-16 Scroll K: ONE scroll plane. The detail and facts
  // columns (and, below 716px, `.mus-page`) no longer scroll on their own —
  // they flow into `main.content`, whose position scroll-keeper owns — so
  // they no longer carry data-scroll-preserve keys. The rail's rows list is
  // the one inner scroller and keeps its own key (rail.js).
  // 2026-09-27 optimize-16 nav: the in-body Streaming|Pitching|Playlists
  // xtabs (_subnav(), below) are RETIRED, not hidden — layout/shell.js's
  // sidebar now draws Releases and Pitching (with its own Playlists child)
  // as two top-level doors, and drawing this row too would be the exact
  // duplicate-navigation the owner asked to remove. `role="tabpanel"` /
  // `aria-labelledby` went with it: a tabpanel asserting a relationship to a
  // tab that no longer exists is the same defect tests/content-chassis-
  // failclosed.test.js already pins against for Content's own chassis.
  // 1.9 Plan D Releases Task 3: the screen's one popover context. Its source
  // cards are exactly the ones this paint drew a trigger for (only a service's
  // own figure on an open release has one, and the release page is the centre
  // body), so a card is never reachable for a number that is not on screen.
  // Set before the return so the chassis below stays the function's one
  // `return` template (tests/fixtures/foreground-ownership-ledger.json scopes
  // the no-release collapse branch up to it).
  const entries = active === 'release' && ctx.releaseDetailPage && !placeholder && !detailReadFailed
    ? musicSourceEntries(ctx.releaseDetailPage, 'release', ctx) : [];
  const drawn = String(body || '');
  const sourceCards = new Map([...collectSourceCards(entries)].filter(([id]) => drawn.includes(`data-pop="${SOURCE_POP_PREFIX}${id}"`)));
  setPopoverContext({ sourceCards });
  return `
    <div class="page mus-chassis" data-panes="1">
      <div class="mus-page${rightPane ? ' mus-page--3' : ''}">
        <aside class="mus-rail" aria-label="Catalog">${renderMusicRail(ctx.musicRail, ctx)}</aside>
        <div class="mus-detail"><div class="mus-body" id="${MUSIC_PANEL_ID}">${body}</div></div>
        ${rightPane ? `<aside class="mus-right" aria-label="${escapeHtml(rightLabel)}">${rightPane}</aside>` : ''}
      </div>
    </div>`;
}
