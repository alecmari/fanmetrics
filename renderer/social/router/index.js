// router/index.js — seam E4 (PHASE2-PLAN D-2.1-4): the ONE navigation module.
//
// Before this seam, app.js's 'route' action handler (plain nav) and 'navigate'
// action handler (deep-link nav that pre-seeds postsFilter/calendarSelectedDay/
// trends.focusPlatform from data-attributes) each carried their OWN copy of:
//   (a) the REHOMED_ROUTES redirect check (old route → new route+section), and
//   (b) the state-clear block (notice/calendarSelectedDay/artistDrawer/
//       postDetail/activity.open/releaseDetail/currentReleaseId/currentPostId+
//       friends/fbManual/personaCreating/personaEditing).
// A third conceptual copy of the REHOMED_ROUTES check lived in the restoreState()
// rehome hook (state/index.js) via `hooks.rehome(route)`.
//
// This module is now the ONE source for REHOMED_ROUTES + REHOMED_SECTIONS and
// the shared redirect+clear+load+render flow (navigateTo). app.js and the
// restoreState() rehome hook both import REHOMED_ROUTES (+ REHOMED_SECTIONS,
// S1-U4) from here. Zero behavior change beyond the S1-U4 swap itself — pure
// extraction + deduplication of the redirect mechanism.
//
// loadRouteData() (the per-route data loader, formerly a module-level function
// in app.js) moves here verbatim too, since it's the "load" half of every
// navigation and is only reachable through the registry it delegates to
// (core/screens.js's getScreen(route).load(state)).
//
// rerenderWithLoad (the render pump: paint immediately, await loadRouteData(),
// refresh the notification badge, paint again) stays in app.js — grep shows it
// has many non-navigation callers (persona-set, select-artist, scrapers
// actions, import completion, etc.), not just the two nav branches this seam
// targets. Rather than duplicate or relocate that shared pump, navigateTo()
// below receives it as an injected dependency via opts.rerenderWithLoad,
// exactly as loadRouteData() is consumed by many non-nav call sites in app.js.

import { loadPersonaOptions } from '../adapters/personas-adapter.js';
import { getScreen } from '../core/screens.js';
// perf U2 — retained view models (see core/vm-cache.js for the epoch, the
// isolation rules and the memory cap). routeCacheKey is the SAME identity the
// html route cache uses: artist + route + section + persona + entity ids.
import {
  vmCache, dataEpoch, isFresh, installEpochSources, createMemo, retentionEnabled,
  inputFingerprint, inputsMismatch, isCacheableField, epochLog, bridgeKey,
} from '../core/vm-cache.js';
import { routeCacheKey } from '../core/route-cache.js';
import { noteUserIntent, peekUserIntent } from '../core/view-transitions.js';
// S9 · U5 — the ONE authority on which Explore segment ids actually render.
// Imported rather than mirrored so REHOMED_SECTIONS can name a segment without
// this file holding a second list of segment ids that could drift from
// families.js's. That module is a pure frozen registry: no DOM, no window.api,
// no import-time side effect, and it imports nothing itself.
import { isSegmentEnabled } from '../screens/explore/families.js';
import { state, PERSONA_KEY, clearRouteRedirect } from '../state/index.js';
// (The retired-route toast import is GONE. The refusal now speaks through the
// shell's banner slot and nothing else — see the "EXACTLY ONE NOTICE SURFACE"
// note in applyRouteAndClearState. This module raises no toasts at all.)
// U1.1 (audit F-00): the retired-route FACTS. Pure, zero-import module — see
// its header for why they do not live in this file, and the re-export below
// for how every existing `from '../router/index.js'` importer keeps working.
import {
  RETIRED_ROUTES, RETIRED_FALLBACK_ROUTE, RETIRED_ROUTE_NOTICE, RETIRED_ROUTE_NOTICES, noticeFor,
  raiseRetiredNotice,
} from '../core/retired-routes.js';

// Routes where the social-only persona filter applies (never discography).
// S2-X4: trends/compare retired — Explore is their replacement (personas still
// apply; Explore's series builder can chart social OR streaming metrics, but
// the persona filter itself remains social-only exactly as it did for Trends).
// S3-T4: 'calendar' is NOT replaced by 'timeline' here — Timeline is a
// cross-domain surface spanning social AND streaming lanes (posts, releases,
// pitching, milestones, imports, goals — see timeline-read-model.js's header
// comment), so unlike Calendar (which was social-only), it is intentionally
// never persona-scoped (screens/timeline/handlers.js's load() comment: "not
// persona-scoped... consistent with the Spine being a cross-domain surface").
// S4-U2: 'dashboard' is NOT replaced by 'today' here — Today is likewise a
// cross-domain briefing surface (movers/signals compose artist-wide read
// models spanning social + streaming; see screens/today/handlers.js's load()
// comment), so it is intentionally never persona-scoped either, same posture
// as Timeline.
// S6-C5: 'posts' → 'content' — Content's Library pill is the direct
// replacement for the social-only Posts screen (persona-scoped exactly as
// Posts was; Comments/conditional Post pills are still reached through the
// SAME 'content' route so this Set entry covers them too — see
// screens/content/handlers.js's load(), which calls the persona-scoped
// Library loader unconditionally on every visit).
export const SOCIAL_ROUTES = new Set(['explore', 'content']);
// Routes that have been re-homed onto another screen (old route → target
// route). Applied in restoreState() (via the rehome hook) and navigateTo()
// below — the ONE source now; old deep-links and persisted routes
// transparently redirect to their new home.
//   U-90 (W4, ruling C-1): `connections` is GONE from this map. It was
//     rehomed onto Settings while it was a sub-section; the port promotes it
//     to a FIRST-CLASS ROUTE (screens/connections/**, now in the boot barrel
//     and in the island's five tab pills). Leaving the entry here would have
//     made the promotion a silent no-op: applyRouteAndClearState below
//     rewrites state.route from this map, so every click on the new
//     Connections tab would have landed the user on Settings instead.
//   timeline → content (RUL-07, U-90: TIMELINE IS KILLED — removed from the
//     IA, not hidden. screens/timeline/** and styles/20-timeline.css are
//     DELETED. Its calendar views were already legitimately rehomed into
//     Content by CONTENT-CALENDAR.html, so old timeline deep-links land on
//     Content's Library › Calendar view — see the contentView seed in
//     applyRouteAndClearState below.)
//   calendar → content (U-90: was calendar → timeline; with Timeline killed,
//     the old Calendar route redirects one hop further to the surface that
//     actually absorbed it. Same Library › Calendar landing as `timeline`.)
//   health, scrapers, sync → data (S1-U4: the strangler swap — these three
//     top-level routes AND settings' former health mini-route all retire into
//     the Data screen's own section pills; see REHOMED_SECTIONS below for
//     which section id each one lands on). 'export' USED TO be a fourth member
//     of this swap, then got pulled back out as its own route (live-QA
//     send-back), then landed here for good: S9-EXPLORE-REDESIGN.md §2.5b/U10
//     retired the export WORKBENCH (screens/data/export/view.js + handlers.js,
//     deleted) while keeping the engine (adapter.js/report-template.js) alive
//     under Explore › Report — see the entry below, next to 'compare'.
//   trends, compare → explore (S2-X4: the strangler swap — Explore's series
//     builder + overlay canvas replaces the classic Trends chart, and
//     Explore's own 'compare' canvas mode (screens/explore/compare-*.js, a
//     verbatim relocation of the former standalone Compare screen) replaces
//     the standalone Compare route; see REHOMED_SECTIONS below for how
//     'compare' additionally seeds the landing MODE, generalizing the same
//     "which sub-selection on the target" mechanism settings/data sections use).
//   (S3-T4's calendar → timeline hop is superseded by U-90's calendar →
//     content above; Timeline no longer exists to be an intermediate home.)
//   dashboard → today (S4-U2: THE HOME SWAP — Today's editorial briefing
//     replaces the classic KPI-grid Dashboard as both the nav entry AND the
//     app's home/landing route; no REHOMED_SECTIONS entry needed since Today
//     has no sub-navigation to seed).
//   discography, playlisting → music (S5-M4: THE MUSIC SWAP — Music's three
//     pills (Catalog · Pitching · conditional Release) replace all three
//     former standalone routes; see REHOMED_SECTIONS below for the
//     discography→'catalog' / playlisting→'pitching' section seed).
//   release-detail → music (S5-M4: same swap — Release is a CONDITIONAL pill
//     (only appears when state.currentReleaseId is set), so it has NO entry
//     in REHOMED_SECTIONS below; instead applyRouteAndClearState's dedicated
//     'music' branch seeds musicSection='release' directly ONLY when a
//     release id survived the redirect (i.e. a release-detail deep-link that
//     carried data-release-id — see 'navigate' in app.js), otherwise it falls
//     through to Music's own default section ('catalog'). This preserves the
//     "release-detail deep-links carrying a release id must still open that
//     release" contract without a companion REHOMED_SECTIONS entry, since the
//     section to land on depends on RUNTIME STATE (currentReleaseId), not a
//     static old-route→section mapping the other REHOMED_SECTIONS entries use.
//   posts → content (S6-C5: THE CONTENT SWAP — Content's three pills
//     (Library · Comments · conditional Post) replace the standalone Posts
//     screen; see REHOMED_SECTIONS below for the posts→'library' section
//     seed).
//   post-detail → content (S6-C5: same swap — Post is a CONDITIONAL pill
//     (only appears when state.contentPostId is set), so it has NO entry in
//     REHOMED_SECTIONS below — same posture as release-detail→music just
//     above; instead applyRouteAndClearState's dedicated 'content' branch
//     seeds contentSection='post' directly ONLY when a post id survived the
//     redirect (i.e. a post-detail deep-link that carried data-post-id — see
//     'navigate' in app.js), otherwise it falls through to Content's own
//     default section ('library').
//   team → data (S8-I1, docs/v5-redesign/S8-ADMIN-DECISIONS.md D4: THE TEAM
//     RETIREMENT — the pairing/sync half recomposes into the Data screen's
//     new "Devices & Sync" section pill; the fleet-health half is superseded
//     by the new Admin screen, layout/shell.js's NAV_ITEMS 'admin' entry —
//     see REHOMED_SECTIONS below for the team→'devices' section seed).
//   U1.1 (audit F-00) SUPERSEDES the health/scrapers/sync/export/team entries
//   described immediately above: all five — plus 'data' and 'admin' themselves
//   — are RETIRED ROUTES now, not re-homed ones. An alias that redirects onto a
//   retired chassis is worse than no alias at all (it lands the user on a
//   screen the beta does not ship), so the five aliases are DELETED from both
//   maps here and RETIRED_ROUTES below owns them instead. Every other rehome
//   in both maps is untouched.
//   export → explore (S9-EXPLORE-REDESIGN.md §2.5b, U10: THE WORKBENCH
//     RETIREMENT — same posture as 'compare' just above it. 'export' rode the
//     U1.1 wave into RETIRED_ROUTES with its four true Data-chassis siblings,
//     then live-QA found that wrong (it had no survivor, unlike Collect/
//     Health/Sync/Team) and it was pulled back OUT into its own registered
//     route. §2.5b closes the loop for good: the route it was pulled back into
//     — the ~811-line rail workbench — is deleted along with it, but Explore's
//     new Report segment imports the SAME engine (adapter.js/report-template.js)
//     the workbench did, so an old 'export' link is re-homed here rather than
//     re-retired — see REHOMED_SECTIONS below for the segment it lands on).
export const REHOMED_ROUTES = {
  trends: 'explore', compare: 'explore', export: 'explore', calendar: 'content', timeline: 'content',
  dashboard: 'today',
  discography: 'music', 'release-detail': 'music', playlisting: 'music',
  posts: 'content', 'post-detail': 'content',
};
// Companion map: for a REHOMED_ROUTES target that has its own sub-navigation
// (settings' settingsSection, data's dataSection, explore's exploreFamily —
// S2-X4 generalizes this to a THIRD target kind), which section/mode id the
// old route should land on. Consulted alongside REHOMED_ROUTES everywhere the
// latter is (applyRouteAndClearState below + the restoreState() rehome hook
// in state/index.js), so an old deep link/persisted route lands on the exact
// right pill/mode, not just the right screen. 'trends' has no entry — Explore's
// own default question is already the correct landing place for it.
//
// S9 · U5 (§2.6) — RETARGETED, exactly as U1 said it would be. U1 could not
// send this link to Compare because Compare did not render, so it seeded the
// **crossplat family** as "the honest interim, not a permanent home". The
// Compare SEGMENT now exists, so the old link lands on the capability it was
// always asking for: this entry names a SEGMENT id, and
// applyRouteAndClearState below routes a segment-named section to
// `state.exploreSeg` instead of `state.exploreFamily` (the two are told apart
// by families.js's own `isSegmentEnabled`, never by a second literal list here
// that could drift from it).
// U-90: 'calendar' and 'timeline' both seed contentSection='library' now.
// Because Content's Library hosts THREE views (posts · table · calendar) and
// 'posts' is its default, applyRouteAndClearState additionally seeds
// state.contentView='calendar' for exactly those two origins — that seed keys
// off the PRE-REDIRECT route name rather than a static section id, so it lives
// in the branch, not in this map (the same reasoning that keeps
// 'release-detail' and 'post-detail' out of it).
// SUPERSEDED (S3-T4, kept for the record): 'calendar' used to seed timelineView
// (a FOURTH consuming
// shape, alongside settingsSection/dataSection/exploreMode — S3-T4 adds the
// branch in applyRouteAndClearState below) since Timeline's default view
// ('spine') is NOT what a calendar deep-link expects to land on.
// 'discography' seeds musicSection='catalog' and 'playlisting' seeds
// musicSection='pitching' (S5-M4) — 'release-detail' deliberately has NO
// entry here (see the REHOMED_ROUTES comment above for why: the Release pill
// is conditional on runtime state, not a static section id, so it's seeded by
// a dedicated branch in applyRouteAndClearState below instead). 'posts' seeds
// contentSection='library' (S6-C5) — 'post-detail' deliberately has NO entry
// here either, same reasoning as 'release-detail'.
// 'team' seeds dataSection='devices' (S8-I1 D4).
// U1.1 (audit F-00): the health/scrapers/sync/team companions are gone with
// their REHOMED_ROUTES aliases above — a section seed for a screen that is no
// longer reachable is dead weight, and leaving it would invite a future reader
// to restore the alias. 'export' seeds 'report' (S9-EXPLORE-REDESIGN.md §2.5b,
// U10) — a SEGMENT id exactly like 'compare' just above it, landing the old
// link on Explore › Report via the same isSegmentEnabled branch in
// applyRouteAndClearState below.
export const REHOMED_SECTIONS = {
  compare: 'compare', export: 'report', calendar: 'library', timeline: 'library',
  discography: 'catalog', playlisting: 'pitching',
  posts: 'library',
};

// ── U1.1 · THE RETIRED-ROUTE CHOKE POINT (audit F-00 / F-17) ────────────────
//
// Data and Admin are retired for beta. "Retired" here means UNREACHABLE as a
// ROUTE, at every layer, fail-closed.
//
// WHAT IS ACTUALLY ON DISK NOW (this comment used to say "still exist" of both
// trees, and half of that stopped being true when U1.1b landed):
//   · screens/admin/**  — DELETED, along with styles/20-admin.css. Follow-on
//     unit U1.1b did what this note said it would; Settings › Organization
//     carries what survived. Its tombstone is recorded in
//     tests/v5-design-gate.test.js's SCOPE_TOMBSTONES.
//   · screens/data/**   — STILL PRESENT, and deliberately: sync/ and team/
//     remain, imported by this module's own sync/team cleanup hooks. export/
//     lost its route (view.js/handlers.js/index.js deleted, S9 §2.5b/U10) but
//     export/adapter.js and export/report-template.js — the engine, not the
//     doorway — remain too, imported by Explore › Report and by Meeting
//     Mode's export path. Note that Meeting Mode is itself dormant (F-41 —
//     see screens/meeting/index.js), so that particular consumer is not a
//     reason the tree is reachable, only a reason it still compiles.
//
// ONE source of truth, ONE resolver. Every navigation in the app funnels
// through applyRouteAndClearState() below, and the three BOOT paths that do
// NOT (restoreState's rehome hook, app.js's _applyHashParams, and the history
// stack's own round-trip) all delegate to resolveRoute() rather than carrying
// their own copy of the check — the single failure mode this unit exists to
// prevent is a second, drifting list.
//
// Fail-closed means: a rejected target NEVER lands on the retired chassis and
// NEVER lands on a blank screen. It lands on RETIRED_FALLBACK_ROUTE with an
// honest toast saying where the capability went.
//
// Why 'today' and not 'connections' (director ruling): Connections is not
// workspace-safe for a no-artist boot, and this fallback fires at boot (a
// persisted `sa_route` of 'data' is the single most likely trigger). Today is
// the app's home route and renders honestly with zero artists. The CTA
// retargets in this unit (D4–D10) still point DIRECTLY at Connections, because
// those are deliberate user clicks with a live workspace behind them.
//
// The three FACTS live in core/retired-routes.js (a pure, zero-import module)
// and are RE-EXPORTED here so this file stays the address you reach for when
// you want the resolver, and so every existing importer keeps working. They
// were split out because core/drill-stack.js — a documented pure data
// transform, itself imported by three Music VIEW modules for one href helper —
// must consult the same Set without taking on this module's dependencies (the
// `state` singleton, core/screens.js, two screens/data/** cleanup hooks). See
// that module's header for the full rationale.
// (Imported at the top of the file; re-exported here so `import { … } from
// '../router/index.js'` keeps resolving for every existing call site and test.)
// U2.3 adds the per-route notice map and its accessor to the same re-export, so
// a call site that already reaches for the router to raise the retirement toast
// does not need a second import path to get the right SENTENCE for it.
export {
  RETIRED_ROUTES, RETIRED_FALLBACK_ROUTE, RETIRED_ROUTE_NOTICE, RETIRED_ROUTE_NOTICES, noticeFor,
};

/**
 * resolveRoute(route) — the ONE route resolver. PURE: no DOM, no `state`, no
 * toast, no localStorage. Callers own the side effects, which is what lets a
 * test assert the decision without a renderer.
 *
 * @param {string} route  a requested route id, PRE-redirect (whatever a nav
 *                        click, deep link, hash or persisted key supplied).
 * @returns {{route: string, section: (string|null), rejected: boolean}}
 *   rejected:true  → `route` names a retired surface; `route` is
 *                    RETIRED_FALLBACK_ROUTE and `section` is null. The caller
 *                    must surface RETIRED_ROUTE_NOTICE exactly once.
 *   rejected:false → `route` is the re-homed target (or the input unchanged
 *                    when it is not re-homed) and `section` is its
 *                    REHOMED_SECTIONS companion, or null when it has none.
 *
 * Retired is checked FIRST, before the rehome maps, so a retired id can never
 * be rescued by a stale alias — belt-and-braces on top of deleting the five
 * aliases above.
 */
export function resolveRoute(route) {
  if (RETIRED_ROUTES.has(route)) {
    return { route: RETIRED_FALLBACK_ROUTE, section: null, rejected: true };
  }
  const target = REHOMED_ROUTES[route];
  if (target) return { route: target, section: REHOMED_SECTIONS[route] ?? null, rejected: false };
  return { route, section: null, rejected: false };
}

// perf U2 — routes whose VM is retained per (artist, route, section, persona).
// Each of these screens' load() is a pure function of the store plus small UI
// inputs and writes only its own state fields. NOT retained, by design: Today
// (its board runtime is module state and memoizes its own reads — see
// screens/today/index.js), Settings / Data / Files / the org calendar (writes,
// pairing, live subscriptions), Present and onboarding.
//
// perf U2 r1 (critic U2-C3b): NOT Status or Connections either. Their numbers
// move in main with no push the renderer could hear — a nightly backup, disk
// free space, a session expiring — so an epoch-fresh restore could show an
// old line with no marker. They keep the U23 path: the last settled html
// painted stale-marked (data-stale + aria-busy), then the real load patches it.
export const RETAINED_ROUTES = new Set(['explore', 'content', 'music', 'roster']);

// Each retained route's own VM fields: exactly what the clear block below
// nulls when the route is left. An entry ALWAYS carries the ones that are set
// when it is stored, changed by this load or not. A field a load edits in place
// keeps its identity, so the "what did this load write" diff alone missed it,
// and the restore after the clear block brought the screen back without it
// (Audience, owner 2026-10-12: "audience is not loading"). Keep in step with
// the clear block.
export const ROUTE_VM_FIELDS = Object.freeze({
  explore: ['explore'],
  content: ['posts', 'postsCohorts'],
  music: ['discography', 'discographyError', 'releaseDetail', 'releaseDetailPage', 'releaseDetailError',
    'playlisting', 'pitchCallouts', 'pitchRoi'],
  roster: [],
});

// The live visit's bookkeeping: what the last retained load started from, so
// the late (progressive) writes it made after resolving can be folded into its
// entry on the way out.
let _visit = null;
// Every field any screen load has ever written (or written late): outputs,
// never inputs, so they are left out of the restore-time inputs comparison.
const _outputFields = new Set();
// Persona options per artist: single-flight + epoch memo (one read per artist
// until something that could change personas happens).
const _personaMemo = createMemo({ accept: (r) => Array.isArray(r) });

// perf U2 r1 — IDLE PREFETCH, read-only memos only. 3 s after a social route
// settles, in an idle slot, warm the persona options of the OTHER artists
// (the read every artist switch waits on before its first paint). Pure read:
// no state write, no dataset-clock claim. Route VMs and the other artist's
// Today board are NOT prefetched: every screen load claims the page-global
// dataset clock (adapters/_shared/dataset-clock.js), so a background load
// would re-scope the VISIBLE page's date stamps to another artist.
export const PREFETCH_DELAY_MS = 3000;
let _prefetchTimer = null;
function _schedulePersonaPrefetch(api, currentArtist) {
  if (!retentionEnabled() || typeof setTimeout !== 'function') return;
  if (_prefetchTimer) clearTimeout(_prefetchTimer);
  _prefetchTimer = setTimeout(() => {
    _prefetchTimer = null;
    const run = () => {
      const others = (Array.isArray(state.artists) ? state.artists : [])
        .map((a) => (a && a.id != null ? String(a.id) : null))
        .filter((id) => id && id !== String(currentArtist))
        .slice(0, 3);
      for (const id of others) _personaMemo.get(`${bridgeKey(api)}:${id}`, () => loadPersonaOptions(id)).catch(() => {});
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
    else run();
  }, PREFETCH_DELAY_MS);
  if (_prefetchTimer && typeof _prefetchTimer.unref === 'function') _prefetchTimer.unref();
}

/** Test/debug seam: what the last restore decided, and why. */
export const vmRetentionStats = { restored: 0, missed: 0, lastMiss: null, lastRestoreKey: null, epochLog };
// Read-only counters for the perf harness (no data, no keys beyond route ids).
try { if (typeof globalThis !== 'undefined') globalThis.__saVmStats = vmRetentionStats; } catch (_) { /* frozen global */ }

function _shallow(st) {
  const m = new Map();
  for (const k of Object.keys(st)) m.set(k, st[k]);
  return m;
}

function _changedSince(before, st) {
  const out = [];
  for (const k of Object.keys(st)) if (!before.has(k) || before.get(k) !== st[k]) out.push(k);
  return out;
}

// Fold the leaving visit's late writes (progressive sections that landed after
// load() resolved) into its entry. Only while nothing could have changed the
// store since it started (same epoch), only for the same artist.
//
// perf U2 r1 (critic U2-C5): WHAT is folded is narrowed to the route's own
// fields — those its load() wrote (the entry's keys) plus, on a navigateTo()
// leave, the fields the clear block nulls for the route being left (that is
// the route's VM by definition). Chrome objects a read-only action touched
// during the visit, and the next route's afterClear seeds (applied after the
// fold), are never folded in. Every object field that changed during the visit
// is still recorded as an OUTPUT, so a shell-written field (contentCoverage)
// moving cannot read as a changed load input on the way back.
//
// `snap` — the state as it stood when the visit ended (navigateTo passes the
// pre-clear snapshot); `cleared` — the keys the clear block reset.
// perf U2 r1 — late writes of ANY route (retained or not: Status writes
// statusTools after its load resolves) are outputs, never inputs. Snapshot at
// the end of every load; diffed on the way out.
let _lateWatch = null;
function _noteLateOutputs(snap) {
  const w = _lateWatch;
  _lateWatch = null;
  if (!w) return;
  for (const k of _changedSince(w, snap)) if (isCacheableField(k, snap[k])) _outputFields.add(k);
}

function _foldLeavingVisit(snap = state, cleared = null) {
  _noteLateOutputs(snap);
  const v = _visit;
  _visit = null;
  if (!v || String(state.activeArtistId) !== v.artistId || dataEpoch() !== v.epoch) return;
  const entry = vmCache.get(v.key, v.artistId);
  if (!entry || entry.epoch !== v.epoch) return;
  let fields = null;
  const take = (k) => {
    if (entry.fields[k] === snap[k] || !isCacheableField(k, snap[k])) return;
    if (!fields) fields = { ...entry.fields };
    fields[k] = snap[k];
  };
  for (const k of Object.keys(entry.fields)) take(k);
  if (v.before) {
    for (const k of _changedSince(v.before, snap)) {
      if (!isCacheableField(k, snap[k])) continue;
      _outputFields.add(k);
      if (cleared && cleared.has(k)) take(k);
    }
  }
  if (!fields) return; // nothing landed late: the entry already holds it all
  vmCache.put(v.key, v.artistId, fields, { epoch: entry.epoch, readAt: entry.readAt }, { primitives: true, inputs: entry.inputs });
}

export async function loadRouteData() {
  if (retentionEnabled()) installEpochSources();
  _foldLeavingVisit();
  // S4-U2: the standalone Dashboard route (and its state.dashboard VM field)
  // retired — Today (state.today) is the live equivalent now; Today's own
  // load() always repopulates on route entry (same posture Dashboard had), so
  // no null-on-leave entry is needed for it.
  // U-90 (RUL-07): Timeline is DELETED too. state.timelineRaw/timelineOverlay
  // have no writer left (screens/timeline/** is gone), so the S3-T4 note just
  // below is historical — Content owns the calendar surface now, and its own
  // load() repopulates on every visit exactly as Timeline's did.
  // S3-T4: the standalone Calendar route (and its state.calendar VM field)
  // retired — Timeline (state.timelineRaw/timelineOverlay) is the live
  // equivalent now; Timeline's own load() always repopulates on route entry
  // (same posture Calendar had), so no null-on-leave entry is needed for it.
  // S2-X4: the standalone Trends route (and its state.trends.data field)
  // retired — Explore (state.explore) is the live equivalent now.
  if (state.route !== 'explore') state.explore = null;
  // S5-M4 (THE SWAP): Discography, Release detail and Playlisting are RETIRED
  // as their own top-level routes — Music (screens/music/**) is their ONLY
  // home now (Catalog/Release/Pitching pills on the ONE 'music' route), so
  // every null-on-leave check below that used to test the three old route
  // names individually now tests `state.route !== 'music'` instead. Music's
  // own load() (screens/music/handlers.js) independently repopulates
  // state.discography / state.releaseDetailPage / state.playlisting /
  // state.pitchRoi / state.pitchCallouts on every visit — this preamble's job
  // is only to null them when navigating AWAY from Music so a later,
  // unrelated screen never sees a stale VM.
  if (state.route !== 'music') state.discography = null;
  // Leaving Music's Catalog pill exits group-select mode (stale picks must
  // never carry into a later visit); expandedGroups intentionally persists.
  if (state.route !== 'music' && state.discographySelect && state.discographySelect.active) {
    state.discographySelect = { active: false, picked: {}, type: 'album', name: '', error: null, busy: false };
  }
  // S7-A3: state.discographyAudience (the Catalog audience UI-selector state
  // — demo/segments platform tabs, geo drill-down + search) had no remaining
  // reader once the Discovery/Demographics/Geo sections it drove were
  // retired (see screens/music/catalog/view.js's retirement note) — this
  // route-leave clear is removed along with the field itself.
  if (state.route !== 'music') state.releaseDetail = null;
  // S6-C5: 'post-detail' is no longer its own route (Post is a CONDITIONAL
  // Content pill, only shown while state.contentPostId is set) — this line
  // now always nulls (mirrors state.postDetailPage's own former guard, and
  // state.releaseDetail's identical S5-M4 fate just above). state.postDetailPage
  // itself is DORMANT (content/post/handlers.js's own global load() writes
  // it, keyed off state.currentPostId — a field nothing sets anymore); the
  // LIVE equivalent is state.contentPostDetailPage, populated by content/
  // handlers.js's own load() and left untouched by this preamble (Content's
  // own load() repopulates/nulls it every visit — see that file's load()).
  if (state.route !== 'post-detail') state.postDetailPage = null;
  if (state.route !== 'music') state.releaseDetailPage = null;
  // U2.1 typed release-read failure (Wave 2 hygiene G): the error record is a
  // Music-owned VM field exactly like the three above it, so it nulls on the
  // same route-leave condition. Music's own load() already re-derives it every
  // visit — this line only removes the dependence on view-guard ORDERING (the
  // view renders the error body when musicSection === 'release', so a stale
  // record surviving a route leave was one badly-timed re-entry away from
  // painting a failure that belongs to a previous visit).
  if (state.route !== 'music') state.releaseDetailError = null;
  // Live-QA bug 8: the typed CATALOG read failure, same lane, same reason.
  if (state.route !== 'music') state.discographyError = null;
  // S1-U4: scrapers/sync/export/health are no longer their own routes — each
  // is now a section pill on the Data screen (state.dataSection), and the
  // Data screen's own handlers.js independently repopulates whichever
  // section's VM is active (see that file's header comment for why this
  // preamble staying a blunt "null unless the OLD standalone route is live"
  // check is fine: it always nulls now since none of these route names are
  // ever set again, and the host screen re-populates right after).
  // S9-EXPLORE-REDESIGN.md §2.5b/U10: the 'export' ROUTE is gone (rehomed onto
  // 'explore' above), so `state.route` can never equal 'export' again — this
  // always nulls now, same posture as the S1-U4 form before it (a guard
  // testing a route name nothing sets is honest dead weight, not a bug, since
  // nothing composes state.export any more either; Meeting Mode's own
  // ctx.export read tolerates the null — see screens/meeting/adapter.js).
  state.export = null;
  // S6-C5: 'posts' is no longer its own route — state.posts is now populated
  // ONLY by Content's Library pill (content/library/handlers.js's load(),
  // called from content/handlers.js's own load() on every 'content' visit),
  // so the guard tests 'content' instead of the retired 'posts' route name.
  if (state.route !== 'content') state.posts = null;
  // S6-C2 (D2 cohorts view mode): populated by the SAME content/library/
  // handlers.js load() as state.posts (both mirror each other exactly — see
  // that guard just above), so it nulls on the same condition.
  if (state.route !== 'content') state.postsCohorts = null;
  if (!(state.route === 'data' && state.dataSection === 'collect')) state.scrapers = null;
  // DEEP-027: tear down the route's live subscription BEFORE nulling its VM,
  // so a stale event arriving mid-teardown writes to a field we're about to
  // null anyway rather than to a field some OTHER route now owns.
  if (!(state.route === 'data' && state.dataSection === 'sync')) { state.sync = null; }
  if (state.route !== 'music') {
    state.playlisting = null;
    state.pitchCallouts = null;
    state.pitchRoi = null;
  }
  // U3.5 · THE LAST SETTINGS-CONNECTIONS RESIDUE. This guard used to spare
  // `state.connections` while the LEGACY Settings body sat on its 'connections'
  // sub-section. Three things retired that condition and this unit closed the
  // last of them: the legacy body became unreachable (settingsView is 'rail'),
  // 'connections' is not one of the rail's eleven sections, and U3.5
  // retargeted the last four `data-route="settings" data-section="connections"`
  // links at the first-class Connections route. Nothing can set
  // `state.settingsSection` to 'connections' any more and nothing renders the
  // VM if it did, so the condition was permanently false and the guard was
  // pure residue. The field is cleared unconditionally, like any other VM with
  // no live surface. The ROUTE's own board (`state.connectionsBoard`, below)
  // is a different field and keeps its own guard.
  state.connections = null;
  // U-90 (C-1): Connections is a FIRST-CLASS ROUTE now, with its own VM field
  // (state.connectionsBoard — a different field from the Settings section's
  // state.connections just above, which is why both guards exist). Its own
  // load() repopulates on every visit; this only nulls it on the way OUT so a
  // later screen never renders against another route's stale board.
  if (state.route !== 'connections') state.connectionsBoard = null;
  if (!(state.route === 'data' && state.dataSection === 'health')) state.health = null;
  // S8-I1 (D4): Team & Devices retired as its own route into the Data
  // screen's 'devices' section. screens/data/handlers.js's own load() and
  // 'data-section-set' action already null state.team/state.teamPair (+ tear
  // down the live team:onEvent subscription/poll, DEEP-027) when the visit
  // stays inside the Data screen (entering 'data' on a different section, or
  // switching pills away from 'devices' client-side). Neither of those fires
  // when navigating AWAY from Data(devices) to a DIFFERENT top-level route —
  // this preamble runs before the destination screen's own load(), so the
  // Data screen's load() never gets a chance to clean up after itself. That
  // gap left the pairing modal's bearer secrets (invite code + SAS words) in
  // state.teamPair, and the live subscription, alive across a route-nav
  // (found by renderer-security-auditor, S8 audit). Guarded here exactly like
  // cleanupSyncScreen/state.sync just above: unconditional section+route
  // check, teardown BEFORE null so a stale in-flight event lands on a field
  // we're about to null anyway rather than one some other route now owns.
  //
  // FU-SY-8 VERIFICATION ROUND — THE CLOUD MODAL BELONGS IN THIS GUARD TOO, AND
  // FOR A SHARPER REASON THAN THE PAIRING ONE. `state.cloudTeamModal` holds the
  // one-shot invitation token while the copy ceremony is open. Leaving Data for
  // another top-level route does NOT change `state.dataSection` — it stays
  // 'devices' — so neither the 'data-section-set' action nor the Data screen's
  // own load() ever fires its nulling, and navigating away and back re-rendered
  // the dialog with the token still in it. The token's lifetime has to be
  // bounded by the ceremony, not by which pill happens to be remembered.
  if (!(state.route === 'data' && state.dataSection === 'devices')) {
    state.team = null;
    state.teamPair = null;
    state.cloudTeam = null;
    state.cloudTeamModal = null;
    state.cloudTeamBusy = false;
  }

  // TODO(E4b): the null-on-leave list above is a hand-maintained list, moved
  // AS-IS from app.js (not converted to registry-driven). A future seam can
  // fold each screen's null-on-leave fields into its registerScreen()
  // `stateInit`-style metadata (core/screens.js) so this stops growing by hand
  // every time a screen adds a route-scoped VM field.

  // Persona options follow the active artist; loaded lazily for the social
  // routes + settings personas section. Cheap, tolerant of failure.
  // perf U2 — RESTORE A RETAINED VM, SYNCHRONOUSLY (before the first await,
  // so the activation paint the caller has already requested draws real
  // content). Only when the entry is provably current: same artist (the key
  // and the cache both check it), same data epoch, younger than the TTL, the
  // same load inputs, and no one-shot seed pending. Otherwise the ordinary
  // load runs, exactly as before.
  const retain = retentionEnabled() && RETAINED_ROUTES.has(state.route) && !!state.activeArtistId;
  const vmKeyNow = retain ? routeCacheKey(state, { view: false }) : null;
  let restored = false;
  if (vmKeyNow && !state.exploreFocusPlatform) {
    const entry = vmCache.get(vmKeyNow, state.activeArtistId);
    if (entry && isFresh(entry)) {
      const miss = inputsMismatch(entry.inputs, inputFingerprint(state, new Set(Object.keys(entry.fields))), _outputFields);
      if (!miss.length) {
        Object.assign(state, entry.fields);
        restored = true;
        // Explore's whole canvas lives on `state.explore`, which the clear
        // block above nulled on the way out. An entry that did not carry it
        // (cached from an older in-place load) is not a restore: load instead.
        if (state.route === 'explore' && !state.explore) restored = false;
      }
      if (restored) {
        vmRetentionStats.restored += 1;
        vmRetentionStats.lastRestoreKey = vmKeyNow;
        _visit = { key: vmKeyNow, artistId: String(state.activeArtistId), epoch: entry.epoch, before: _shallow(state) };
        _lateWatch = _visit.before;
      } else {
        vmRetentionStats.missed += 1;
        vmRetentionStats.lastMiss = { key: vmKeyNow, fields: miss.slice(0, 12) };
      }
    } else if (entry) {
      vmRetentionStats.missed += 1;
      vmRetentionStats.lastMiss = { key: vmKeyNow, fields: ['<stale>'], epoch: entry.epoch, now: dataEpoch() };
    }
  }

  if (state.activeArtistId && SOCIAL_ROUTES.has(state.route)) {
    // DEEP-015: capture the artist this fetch is scoped to before the await; a
    // newer artist switch may resolve first while this is in flight. Bail before
    // writing so the stale result (scoped to the OLD artist) never overwrites
    // newer state or clobbers the new artist's persona selection.
    const loadArtist = state.activeArtistId;
    const personaApi = typeof window !== 'undefined' ? window.api : null;
    const personaOptions = await _personaMemo.get(`${bridgeKey(personaApi)}:${loadArtist}`, () => loadPersonaOptions(loadArtist)).catch(() => []);
    if (state.activeArtistId !== loadArtist) return;
    state.personaOptions = personaOptions;
    _schedulePersonaPrefetch(personaApi, loadArtist);
    // Self-heal a stale / now-hidden persona selection (e.g. a zero-platform persona
    // that is no longer a valid option) → fall back to All personas so the user is
    // never stuck scoped to an empty set.
    if (state.selectedPersonaId
        && !state.personaOptions.some((o) => o.value === state.selectedPersonaId)) {
      state.selectedPersonaId = null;
      try { localStorage.removeItem(PERSONA_KEY); } catch (_) { /* ignore */ }
    }
  }

  // SCREEN REGISTRY (single source — every product route is registry-owned).
  // The screen registered for the live route owns the load; the preamble above
  // (null other routes' VMs + lazy personaOptions for social routes) has
  // already run, exactly as each screen's load expects. Every artist-scoped
  // screen guards internally on state.activeArtistId, so we only require an
  // active artist before delegating EXCEPT for 'settings', which loads its
  // bundle (and per-section data) with or without an active artist.
  // Workspace-level routes that load without an active artist (they guard
  // internally on null accountId). Artist-scoped screens guard internally too,
  // but we gate here to avoid pointless API calls when no artist is selected.
  // S8-I1 (D4): 'data' replaces the retired 'team' — Data's own load()
  // already branches on !loadArtist internally (Export/Health handle it, and
  // now Devices too, since Devices & Sync is WORKSPACE-LEVEL exactly as the
  // old standalone Team route was) — gating it out here would have made the
  // whole Data screen (Overview included) never load with no artist active,
  // a reachability regression from Team's prior no-active-artist posture.
  // 'sync' is a dead leftover from before S1-U4 retired it as its own route
  // (superseded by 'data' — left as harmless dead weight, out of this unit's
  // scope to clean up).
  // 'export' is REMOVED from this set (S9-EXPLORE-REDESIGN.md §2.5b/U10): the
  // route it named no longer exists (REHOMED_ROUTES redirects it onto
  // 'explore' before this preamble ever sees it), so gating a route id that
  // can never arrive here would be dead weight inviting a future reader to
  // believe 'export' is still reachable as a top-level route.
  // PACKAGED-QA fix — 'today' joins this set for the same reason 'data' did:
  // loadTodayBoardVM(state.activeArtistId) already tolerates a null artist
  // (returns the honest ungraded/empty vm — see today-adapter.js and its own
  // "with NO artist there is no roster to grade" test) and initBoard() already
  // tolerates an empty artist list (handlers.js:516 sets BOARD.ready/items
  // safely). Gating 'today' out here was the actual reason the D4 teammate
  // first-run card was unreachable on a TRUE first launch: with zero artists,
  // `state.activeArtistId` is falsy, so screen.load(state) was never called,
  // `state.todayBoard` stayed at its `stateInit` null, and
  // firstRunTeammateCardHTML(vm, ...) always saw `vm === null` and bailed on
  // its own `!vm` guard — no amount of fixing the view-layer render branch can
  // reach the card without the VM (and its `workspaceEmpty` flag) actually
  // loading first.
  const WORKSPACE_ROUTES = new Set(['settings', 'sync', 'data', 'roster', 'today']);
  const screen = getScreen(state.route);
  if (restored) return;
  if (screen && screen.load && (state.activeArtistId || WORKSPACE_ROUTES.has(state.route))) {
    const loadBefore = _shallow(state);
    const rec = vmKeyNow && routeCacheKey(state, { view: false }) === vmKeyNow
      ? { artistId: String(state.activeArtistId), epoch: dataEpoch(), readAt: Date.now(), before: loadBefore }
      : null;
    try {
      await screen.load(state);
    } finally {
      for (const k of _changedSince(loadBefore, state)) _outputFields.add(k);
    }
    // Consume exploreFocusPlatform: after the initial explore load builds
    // railPlatforms, derive hiddenPlatforms to isolate the focused platform and
    // reload so the chart reflects the new hidden set. One-shot: cleared here.
    // S2-X4: ported verbatim from the former state.trends.focusPlatform
    // two-pass (screens/trends/**, retired) — same mechanism, Explore's own
    // flat exploreHiddenPlatforms array in place of trends' Set.
    if (state.route === 'explore' && state.exploreFocusPlatform) {
      const focus = state.exploreFocusPlatform;
      state.exploreFocusPlatform = null;
      const rail = (state.explore && state.explore.railPlatforms) || [];
      const allKeys = rail.map((p) => p.platformKey);
      const newHidden = allKeys.filter((k) => k !== focus);
      if (newHidden.length > 0) {
        state.exploreHiddenPlatforms = newHidden;
        await screen.load(state);
      }
    }
    // perf U2 — retain what this load wrote, stamped with the epoch it STARTED
    // under (a write that landed mid-load moved the epoch, so the entry is
    // born stale and never restored). Never across an artist or key change.
    if (rec && state.activeArtistId != null && String(state.activeArtistId) === rec.artistId
      && routeCacheKey(state, { view: false }) === vmKeyNow && dataEpoch() === rec.epoch) {
      const wrote = _changedSince(rec.before, state);
      for (const k of ROUTE_VM_FIELDS[state.route] || []) {
        if (state[k] != null && !wrote.includes(k) && isCacheableField(k, state[k])) wrote.push(k);
      }
      const fields = {};
      for (const k of wrote) fields[k] = state[k];
      const inputs = inputFingerprint(rec.before.size ? Object.fromEntries(rec.before) : {}, new Set(wrote));
      if (vmCache.put(vmKeyNow, rec.artistId, fields, { epoch: rec.epoch, readAt: rec.readAt }, { primitives: true, inputs })) {
        _visit = { key: vmKeyNow, artistId: rec.artistId, epoch: rec.epoch, before: _shallow(state) };
      }
    }
    // Every route (retained or not) has its late writes noted as outputs.
    if (retentionEnabled()) _lateWatch = _shallow(state);
  }
}

// Shared redirect+clear block for both the plain 'route' action and the
// deep-link 'navigate' action — byte-identical in both before this seam.
// Mutates `state` in place; does not load or render (see navigateTo below).
/**
 * _raiseRetiredNotice(state, route) — the PERSISTENT half of a refusal.
 *
 * A retired-route redirect already toasts, and a toast is the wrong instrument
 * on its own for this particular event: it is the only navigation in the app
 * that lands you somewhere you did not ask for, it fires at BOOT for the most
 * likely trigger (a persisted `sa_route` naming a retired surface), and it is
 * gone in four seconds. Live QA's finding was exactly that — the redirect
 * happened silently and the user was left on Today with no account of why.
 *
 * `state.notice` is the shell's own dismissible banner (layout/shell.js). It is
 * single-shot by house rule 11 — the next navigation's clear block nulls it —
 * which is precisely the lifetime a redirect explanation wants: it explains the
 * screen you just landed on, and stops the moment you go somewhere on purpose.
 *
 * Raised HERE rather than inside applyRouteAndClearState because that function's
 * clear block nulls `state.notice` and its final statement is anchored by two
 * source-regex tests, so nothing may be appended after it. Exported so app.js's
 * two BOOT bypasses (`_applyHashParams`, `_resolveRehomeForRestore`) raise the
 * same banner from the same sentence rather than growing a second copy.
 *
 * No-ops for a route that was not refused, so every call site can call it
 * unconditionally.
 */
export function _raiseRetiredNotice(state, route) {
  if (!state || !resolveRoute(route).rejected) return;
  // `state.retiredNotice`, NOT `state.notice`. Second live-QA send-back: this
  // wrote `state.notice`, which render()'s `drainNoticeToToast()` empties into
  // the toast tray on the very next paint — so the "persistent banner" was a
  // THIRD toast, and the shell's banner slot (which only ever read
  // `state.storageHealthWarning`) stayed empty. Two identical toasts, four
  // seconds, no banner. Its own field is what makes it survive the drain and
  // reach the slot; app.js feeds the slot from here first.
  //
  // Delegated to core/retired-routes.js so drill.js's two bypassNavigate
  // guards raise the SAME object from the SAME place rather than a fourth and
  // fifth copy — the divergence that produced the double-toast to begin with.
  raiseRetiredNotice(state, route);
}

function applyRouteAndClearState(state, route) {
  // Re-homed routes: transparently redirect an old top-level route (or a
  // settings deep-link — see settings/handlers.js's section-set action) to its
  // new home + section so any lingering links work without per-site updates.
  // REHOMED_ROUTES supplies the TARGET ROUTE (settings, data, explore, or
  // timeline); the companion REHOMED_SECTIONS supplies which section/mode id
  // on that target the old route lands on (S1-U4, generalized at S2-X4 to a
  // third target kind and at S3-T4 to a fourth — the ONE place both maps are
  // consulted together, mirroring the ONE place they're defined above).
  // U1.1 (audit F-00): the retired check runs FIRST, ahead of the rehome
  // branch, so no alias and no history snapshot can route into a retired
  // chassis. This is the ONE live-navigation choke point — the 'route' action,
  // the 'navigate' deep-link action, the ⌘K palette, drillTo() and Back/
  // Forward all reach it through navigateTo() below, so guarding here guards
  // all of them without a single per-call-site check.
  const resolved = resolveRoute(route);
  if (resolved.rejected) {
    state.route = RETIRED_FALLBACK_ROUTE;
    // EXACTLY ONE NOTICE SURFACE (second live-QA send-back). The `showToast`
    // that stood here was the first of three fires for one refusal — this one,
    // plus `_raiseRetiredNotice`'s `state.notice` write that render() drained
    // into a second toast, plus app.js's own showToast on each boot bypass.
    // Live: two identical toasts, gone in four seconds, and no banner at all.
    //
    // The refusal now speaks once, through the shell's dismissible banner slot,
    // raised by `_raiseRetiredNotice(state, route)` in navigateTo() immediately
    // after this function returns. It cannot be raised HERE because the clear
    // block below nulls it, and that block's last statement is load-bearing for
    // two source-anchored tests, so nothing may be appended after it.
    //
    // U2.3: `noticeFor(route)` reads the REQUESTED id, not the fallback, so the
    // sentence names where THAT capability went (Audience → Explore) instead of
    // the Data/Admin family's Connections default.
  } else if (REHOMED_ROUTES[route]) {
    const target = REHOMED_ROUTES[route];
    const section = REHOMED_SECTIONS[route];
    state.route = target;
    if (target === 'settings') {
      state.settingsSection = section;
      try { localStorage.setItem('sa_settings_section', section); } catch (_) { /* ignore */ }
    } else if (target === 'explore' && section && isSegmentEnabled(section)) {
      // S9 · U5: the section names a SEGMENT (today: 'compare'). Landing on it
      // is the whole intent of the old link, so the segment is set and no
      // family is touched — the family already selected stays selected for
      // whenever the reader steps back to Investigations.
      state.exploreSeg = section;
    } else if (target === 'explore' && section) {
      // U1.1: the former `target === 'data'` branch is DELETED. 'data' was
      // only ever a rehome TARGET for the five aliases this unit retired, so
      // the branch is unreachable now — and leaving a live `state.dataSection`
      // writer here would be the seam a future alias restoration slips through.
      // S9 · U1: only 'compare' supplies a section here, and it now names a
      // FAMILY ('crossplat') rather than the deleted canvas mode. The segment
      // is forced alongside it because a family is only visible on
      // Investigations — seeding one while Explore boots on Audience would
      // land the deep link on a screen that shows no sign of having honored
      // it. 'trends' has no REHOMED_SECTIONS entry, so this branch is a no-op
      // for it and Explore's own default question stands.
      state.exploreFamily = section;
      state.exploreSeg = 'investigations';
    } else if (target === 'music' && section) {
      // S5-M4: 'discography'→'catalog' and 'playlisting'→'pitching' supply a
      // section here. 'release-detail' has NO REHOMED_SECTIONS entry (this
      // branch is a no-op for it) — its musicSection='release' seed happens
      // below instead, conditional on a release id actually surviving the
      // clear block (see the currentReleaseId comment just below).
      state.musicSection = section;
    } else if (target === 'content' && section) {
      // S6-C5: 'posts'→'library' supplies a section here. 'post-detail' has
      // NO REHOMED_SECTIONS entry (this branch is a no-op for it) — its
      // contentSection='post' seed happens below instead, conditional on a
      // post id actually surviving the clear block (see the contentPostId
      // comment just below, mirroring currentReleaseId's identical S5-M4
      // treatment).
      state.contentSection = section;
      // U-90 (RUL-07): the two CALENDAR-shaped origins. Content's Library
      // hosts three views and defaults to 'posts', so a calendar/timeline
      // deep-link that only seeded the SECTION would land on the post list —
      // visibly the wrong surface for a link that said "see this day".
      // Keyed off the pre-redirect route name (`route`), which is why this
      // cannot live in REHOMED_SECTIONS: that map has one value per old route
      // and Content already consumes it for contentSection.
      if (route === 'calendar' || route === 'timeline') state.contentView = 'calendar';
    }
  } else {
    state.route = route;
  }
  state.notice = null;
  // The refusal banner explains the screen you just landed on and stops the
  // moment you go somewhere on purpose — so it clears on EVERY navigation and
  // is re-raised, after this function returns, only when the new route is
  // itself refused. (House rule 11's single-shot lifetime, one field over.)
  state.retiredNotice = null;
  state.artistDrawer = null;
  // Migration 012: failed rows inside the Activity panel route to Scrapers
  // ("open Scrapers to reconnect" is now a real click) — close the overlay so
  // the destination screen isn't rendered underneath it. No-op when closed.
  state.activity.open = false;
  // 3.5 screens: clear transient detail/modal state so navigating away never
  // leaves a stale release/posts list behind. currentReleaseId only persists
  // when explicitly opening a release (the 'open-release' action, which sets
  // it directly and never routes through applyRouteAndClearState/navigateTo
  // at all — see screens/music/release/handlers.js's openRelease()).
  state.releaseDetail = null;
  // S5-M4: release-detail is no longer its own route (Release is a
  // CONDITIONAL Music pill, only shown while currentReleaseId is set) — EVERY
  // call into applyRouteAndClearState (the plain 'route' nav action, or a
  // 'navigate' deep-link) unconditionally clears currentReleaseId now,
  // exactly as it did pre-swap for every destination other than
  // 'release-detail' itself. A 'release-detail' deep-link's release id
  // survives this clear via a dedicated afterClear seed in app.js's
  // 'navigate' handler (mirrors the timelineMonthSelectedDay /
  // exploreFocusPlatform seeds right below it), which runs AFTER this
  // function returns and re-sets both currentReleaseId and musicSection.
  state.currentReleaseId = null;
  // Dormant fields (content/post/handlers.js's own global load()/openPostDetail()
  // still key off these — see router preamble's postDetailPage comment above —
  // but nothing sets state.route to the retired 'post-detail' literal anymore,
  // so this condition is now always true, same fate currentReleaseId's own
  // guard had at S5-M4).
  if (state.route !== 'post-detail') { state.currentPostId = null; state.postDetailPage = null; state.postDetailOrigin = null; state.postDetailVsTypical = null; }
  // S6-C5: post-detail is no longer its own route (Post is a CONDITIONAL
  // Content pill, only shown while contentPostId is set) — EVERY call into
  // applyRouteAndClearState unconditionally clears contentPostId now, exactly
  // as currentReleaseId is cleared just above for Music's own conditional
  // Release pill. A 'post-detail' deep-link's post id survives this clear via
  // a dedicated afterClear seed in app.js's 'navigate' handler (mirrors the
  // currentReleaseId/musicSection seed right above it), which runs AFTER this
  // function returns and re-sets both contentPostId and contentSection.
  state.contentPostId = null;
  state.contentPostDetailPage = null;
  state.contentPostDetailSort = 'top';
  state.contentPostDetailOrigin = null;
  state.contentPostDetailVsTypical = null;
  state.contentEvidenceOpen = false;
  // S3-T2: the Impact Lens right-rail selection is transient per-visit UI
  // state (its impact fracs are computed against a specific window) — clear
  // it on every route-leave, same posture as releaseDetail above,
  // so returning to Timeline later never reopens a stale selection.
  state.timelineSelected = null;
  state.timelineImpact = null;
  // S3-T4: the month-grid day-drill selection (calendarSelectedDay's direct
  // replacement) is the same kind of transient per-visit UI state — cleared
  // here rather than in Timeline's own load() so a calendar deep-link's
  // afterClear seed (app.js) can set it AFTER this clear runs, same ordering
  // calendarSelectedDay used before it.
  state.timelineMonthSelectedDay = null;
  state.fbManual = null;
  state.personaCreating = false;
  state.personaEditing = null;
  // W-INT-1: the drill breadcrumb stack is transient per-visit UI state, same
  // posture as releaseDetail/timelineSelected above — a drill path
  // built on one screen must never survive an UNRELATED navigation (e.g. the
  // sidebar nav 'route' action). A caller that wants ITS OWN drill to push a
  // frame (adapters/drill.js's drillTo()) does so via navigateTo's afterClear
  // hook, which runs AFTER this clear — so the frame it pushes is NOT wiped
  // by this line (see drill.js's own ordering comment for why the push can't
  // happen before this clear runs).
  state.drillStack = [];
  // release-18 Audience overview: a tile's detail page is a drill-in, opened
  // through drillTo()'s seed (or restored by a history travel) AFTER this
  // clear — so the sidebar, ⌘K or a menu always lands on the overview.
  state.audienceSection = null;
  // W-INT-2: a pinned Lens is per-visit UI state anchored to a datum on the
  // CURRENT screen's chart — same posture as drillStack/timelineSelected
  // above, cleared on every route-leave so it never survives to float over
  // an unrelated screen after navigation.
  state.lens = null;
  // W-INT-5: the command palette and `?` cheat-sheet are per-visit UI state,
  // same posture as lens/drillStack above — a genuinely DIFFERENT posture
  // from the Compare Tray's own persistent-across-routes fields (see the
  // W-INT-4 comment on those fields in state/index.js for that contrast). In
  // practice components/command-palette.js's own closePalette() already runs
  // before every navigation it triggers (the palette closes itself the
  // instant an entry executes), but this clear also covers navigation the
  // palette did NOT initiate (a sidebar 'route' click while the palette
  // happens to be open) — the overlay must never survive an unrelated
  // navigation either way.
  // TOPBAR UNIT (overnight-shell unit 1, TASK 1C): the two topbar popovers
  // (account menu top-right, More overflow menu) are shell-level UI state
  // with the SAME "must not survive an unrelated navigation" posture as
  // palette/shortcutSheetOpen just below — without this, selecting a
  // Data/Settings/Admin row FROM INSIDE one of these menus (both render
  // their route rows as ordinary `data-action="route"` buttons, nested
  // inside the popover markup — layout/shell.js's accountMenuHtml/
  // moreMenuHtml) would leave the popover floating open over the
  // destination screen, since nothing else in this function's clear block
  // touches either flag. Placed BEFORE the palette/shortcutSheetOpen pair
  // (not appended after) so `state.shortcutSheetOpen = false;` stays the
  // literal last statement in this function — tests/compare-app-wiring.test.js
  // and tests/palette-app-wiring.test.js both anchor a source-regex on
  // `state.shortcutSheetOpen = false;` being immediately followed by this
  // function's closing brace, and (compare-app-wiring.test.js) additionally
  // asserts that matched span never contains the substring naming the
  // Compare Tray's own pinned-set field — appending after the anchor line, or
  // naming that field literally in this very comment, would each
  // independently break that assertion even though neither test's own
  // subject actually changed.
  // UNIT 9 (U9-R2) — READ THIS BEFORE ADDING A LINE BELOW: `state.journalOpen`
  // is deliberately NOT cleared here, and must never be. The two topbar
  // popovers cleared just below are route-scoped chrome (a menu item click IS
  // a navigation, so the popover must not float over the destination). The
  // Journal is the opposite: a SHELL-level docked column that survives
  // navigation by design — you take notes about the screen you are moving to.
  // Adding `state.journalOpen = false;` here would silently close the panel on
  // every nav click and look like a rendering bug, not a policy change.
  // tests/journal-panel.test.js pins this absence.
  state.accountMenuOpen = false;
  state.moreMenuOpen = false;
  // UNIT S4 (10.6b fix): the notification bell's popover — same route-scoped
  // chrome posture as the two lines above it.
  state.notifMenuOpen = false;
  state.palette = null;
  state.shortcutSheetOpen = false;
}

// ── Browser-style back/forward history (overnight-shell unit 1, TASK 1C) ────
//
// KICKOFF.md §4.1: "Persistent browser-style BACK/FORWARD history controls
// live in the topbar (⌘[ / ⌘]). NO breadcrumbs anywhere." This is the ONE
// stack backing them, hooked into the ONE place every top-level navigation in
// the app already funnels through: navigateTo() below (not app.js's 'route'
// handler — grep confirms navigateTo has FIVE call sites beyond it: the
// 'navigate' deep-link branch in app.js, screens/settings/handlers.js's
// data-section redirect, components/command-palette.js's entry executor, and
// TWO in adapters/drill.js's drillTo()/jumpToFrame(). Hooking app.js's
// 'route' branch alone would silently miss all of those — a palette jump or
// a drill-to-entity click would never become a Back target). state.route
// itself already the ONE way this codebase tracks "where am I" (no separate
// router object) — this stack lives alongside it in the same fashion.
//
// Shape: state.routeHistory = { stack: [{route, section}], index }. `stack`
// is a bounded array (see MAX_HISTORY_ENTRIES) of ONLY route + its
// "sub-selection" (settingsSection/dataSection/exploreMode/timelineView/
// musicSection/contentSection — the SAME per-target-kind fields
// REHOMED_SECTIONS above already knows how to seed) — never a deep state
// snapshot. `index` points at the entry representing the CURRENT page,
// exactly like a browser's own session-history cursor.
//
// A bounded stack, not unlimited: this Electron window can live for a whole
// work session (hours), and every real navigation (route clicks, palette
// jumps, drill-ins) pushes an entry — an unbounded array is a slow, silent
// per-session memory leak for a feature whose entries are each ~40 bytes but
// whose UPPER usefulness is "a handful of screens back," never "replay my
// whole day." 50 is a round number well past any plausible manual back-chain
// (a keyboard user mashing ⌘[ fifty times has functionally reached "restart
// from Today" anyway) while staying trivially cheap to keep in memory.
const MAX_HISTORY_ENTRIES = 50;

// Which state field holds the route's "sub-selection," for the routes that
// have one — the exact same set of target kinds applyRouteAndClearState's
// REHOMED_ROUTES branch above already special-cases (settings/data/explore/
// timeline), plus music/content (S5-M4/S6-C5's own section fields). A route
// with no entry here (today, audience, roster, admin, …) has no sub-nav to
// restore — its history entry's `section` is always null.
// U1.1 (audit F-00): `data: 'dataSection'` removed — 'data' is a RETIRED
// route, so a history entry can never legitimately carry it again, and a stale
// pre-U1.1 snapshot that still does is rejected by resolveRoute() on the way
// back through navigateTo() (see _travelHistory below). Same disposition the
// U-90 'timeline' removal got, for the same reason.
const ROUTE_SECTION_FIELD = {
  settings: 'settingsSection',
  // S9 · U1: was 'exploreMode' (the deleted canvas-mode field). Explore's real
  // sub-selection is now which QUESTION FAMILY is open, so Back/Forward and a
  // restored history entry put you back on the same question — which is what a
  // reader means by "where I was" on this screen.
  explore: 'exploreFamily',
  // U-90: 'timeline' removed — the route is deleted (RUL-07), so a history
  // entry can never carry it again.
  music: 'musicSection',
  content: 'contentSection',
};

// release-18 Audience overview (2026-10-26): a route can also carry a DETAIL
// page opened from inside one of its sections — Explore > Audience's tile
// detail pages (`state.audienceSection`, null = the overview). The entry
// stores it only when set, so every other entry keeps its { route, section }
// shape; a travel restores it (null when the entry has none), so Back from a
// detail lands on the overview and Forward re-opens it. The clear block nulls
// the field, so any other navigation to the route lands on the overview.
const ROUTE_DETAIL_FIELD = {
  explore: 'audienceSection',
};

function _historySnapshot(state) {
  const field = ROUTE_SECTION_FIELD[state.route];
  const snap = { route: state.route, section: field ? (state[field] ?? null) : null };
  const dField = ROUTE_DETAIL_FIELD[state.route];
  if (dField && state[dField] != null) snap.detail = state[dField];
  return snap;
}

// Push the CURRENT (post-navigation) route+section onto the stack. Standard
// browser-history contract: navigating while the cursor sits behind the top
// (the user went Back once, then clicked a THIRD, different link) discards
// the abandoned forward branch first — `slice(0, index + 1)` does that (a
// no-op when index is already at the top, i.e. every normal forward nav).
// Capped at MAX_HISTORY_ENTRIES by dropping the OLDEST entry once full and
// holding the cursor at the new top (a plain array shift — 50 entries is
// cheap enough that this never needs to be a real ring buffer).
// ── F-27 (Wave 2 live-QA bug 1): the CURRENT entry is a LIVE cursor, not a
// write-once snapshot ───────────────────────────────────────────────────────
// _historySnapshot() freezes `section` at PUSH time, i.e. at the moment the
// visit BEGAN. But a section is exactly the thing a visit changes while it is
// running: Music's subnav ('music-subnav-select' → _setMusicSection), Explore's
// mode switch, Settings' section rail. Nothing ever wrote those in-visit
// changes back onto the entry representing the visit, so Back restored the
// section the visit STARTED on — leave Music on Catalog, switch to Pitching,
// go to Today, press Back, and the restore asks for 'catalog'.
//
// The fix is generic and lives here rather than in any screen: before the
// cursor moves off an entry — a new push, or a Back/Forward travel — re-read
// that entry's section from LIVE state through ROUTE_SECTION_FIELD, the same
// map _historySnapshot already uses. Every route with a section field gets it;
// no screen gains a writer into routeHistory (a per-screen writer is precisely
// the drift this map exists to prevent).
//
// Guarded on `cur.route === state.route`: the refresh only ever runs while
// state still IS the outgoing route (navigateTo calls it BEFORE
// applyRouteAndClearState; historyBack/Forward call it BEFORE moving the
// index), and the route check makes a mis-ordered future caller a no-op rather
// than a corrupter — section fields are deliberately NOT cleared on route
// leave, so writing musicSection onto a 'content' entry would otherwise be
// silently plausible.
function refreshCurrentHistoryEntry(state) {
  const h = state && state.routeHistory;
  if (!h || !Array.isArray(h.stack)) return;
  const cur = h.stack[h.index];
  if (!cur || cur.route !== state.route) return;
  const field = ROUTE_SECTION_FIELD[state.route];
  cur.section = field ? (state[field] ?? null) : null;
  const dField = ROUTE_DETAIL_FIELD[state.route];
  if (dField && state[dField] != null) cur.detail = state[dField];
  else delete cur.detail;
}

function _pushHistory(state) {
  const h = state.routeHistory || (state.routeHistory = { stack: [], index: -1 });
  h.stack = h.stack.slice(0, h.index + 1);
  h.stack.push(_historySnapshot(state));
  if (h.stack.length > MAX_HISTORY_ENTRIES) h.stack.shift();
  h.index = h.stack.length - 1;
}

// Seed the stack with the CURRENT (boot) route as its sole entry. Boot never
// goes through navigateTo() — app.js's init sequence calls loadRouteData()+
// render() directly for the very first paint (a real, pre-existing app.js
// convention this unit did not introduce: rerenderWithLoad IS what
// navigateTo eventually calls, but the FIRST call is inline in app.js's own
// boot function, not via navigateTo) — so without this seed, the very FIRST
// real navigation would push a lone entry at index 0 and canGoBack would read
// false even though the user visibly came from somewhere. Call once, from
// app.js's boot sequence, AFTER the initial loadRouteData() resolves (so a
// boot route with a sub-selection — e.g. a persisted 'music' route — snapshots
// its actual landing section, not just stateInit's pre-load default; in
// practice they're identical today since no screen's load() reassigns its own
// section field, but seeding post-load is the more honest contract).
// release-18 Audience overview: a boot that lands on a DETAIL page (a reload
// or deep link on `#/explore?seg=audience&section=who`) seeds the page it
// belongs to BEHIND it — the same entry minus `detail` — so ⌘[ and the Back
// control both return to the overview (and its tile), as they do after a tap.
export function seedHistory(state) {
  const snap = _historySnapshot(state);
  if (snap.detail != null) {
    const parent = { route: snap.route, section: snap.section };
    state.routeHistory = { stack: [parent, snap], index: 1 };
    return;
  }
  state.routeHistory = { stack: [snap], index: 0 };
}

export function canGoBack(state) {
  const h = state.routeHistory;
  return !!h && h.index > 0;
}

export function canGoForward(state) {
  const h = state.routeHistory;
  return !!h && h.index < h.stack.length - 1;
}

// historyBack/historyForward(state, opts) — move the cursor and re-navigate
// to the entry now under it via navigateTo(..., { pushHistory: false }) so
// stepping through history never itself grows the stack (a Back that pushed
// a new entry could never be Forward'd from — every real browser's back/
// forward buttons share this exact "traveling the stack doesn't mutate it"
// contract). The target entry's `section` is restored via an afterClear hook
// — same mechanism/ordering navigateTo's other callers already use for a
// post-clear seed (see the REHOMED_SECTIONS comment block above) — because
// ROUTE_SECTION_FIELD's fields (musicSection etc.) are NOT cleared by
// applyRouteAndClearState (they persist across ordinary navigation so a
// screen remembers its last-viewed pill), so the value living there at the
// moment of a Back/Forward is whatever the CURRENT visit left it at, not
// necessarily what it was during the historical visit being restored.
// opts.rerenderWithLoad is required, same contract as navigateTo itself.
// opts.afterClear, if supplied, runs AFTER the section restore (mirrors
// navigateTo's own afterClear composition elsewhere in this file).
async function _travelHistory(state, entry, opts) {
  await navigateTo(state, entry.route, {
    pushHistory: false,
    afterClear: (s) => {
      const field = ROUTE_SECTION_FIELD[entry.route];
      if (field && entry.section != null) {
        s[field] = entry.section;
        // ── F-27 (audit): a history restore is an EXPLICIT ASK ──────────────
        // Music's route loader decides where an entry LANDS (FR-P6: every
        // entry opens the release surface by default), and it only honours a
        // section that arrives with `musicSectionSeed` stamped alongside it —
        // see screens/music/handlers.js's `seededSection`. The two other legal
        // writers of a section-on-entry already stamp it in the same statement
        // (app.js's 'route' afterClear seed; state/index.js's boot-time
        // rehome); this one did not, so it leaned entirely on the loader's
        // fallback value-diff heuristic (`musicSection !== musicSectionLast`)
        // — which is structurally blind to a restore asking for the SAME
        // section the visit already left off on. Concretely: leave Music on
        // Pitching, navigate away, press Back — the restore writes 'pitching'
        // over a 'pitching' that is already there, the diff reads "nothing
        // new", and FR-P6's default opens the Release surface instead. Back
        // silently lost the Pitching restoration the user asked for.
        //
        // MUSIC-ONLY, deliberately: `musicSectionSeed` is Music's own field
        // and Music's loader is the only consumer — no other route in
        // ROUTE_SECTION_FIELD has an entry decision that can override a
        // restored section, so no other route needs (or has) a marker to
        // suppress. Stamping a generic `<route>SectionSeed` for fields nobody
        // reads would be inventing contract, not honouring one.
        if (entry.route === 'music') s.musicSectionSeed = true;
      }
      const dField = ROUTE_DETAIL_FIELD[entry.route];
      if (dField) s[dField] = entry.detail != null ? entry.detail : null;
      if (typeof opts.afterClear === 'function') opts.afterClear(s);
    },
    rerenderWithLoad: opts.rerenderWithLoad,
  });
}

export async function historyBack(state, opts = {}) {
  if (!canGoBack(state)) return;
  // F-27: bank the outgoing visit's live section before the cursor leaves it,
  // so a later Forward returns to where the visit actually ENDED.
  refreshCurrentHistoryEntry(state);
  state.routeHistory.index -= 1;
  await _travelHistory(state, state.routeHistory.stack[state.routeHistory.index], opts);
}

export async function historyForward(state, opts = {}) {
  if (!canGoForward(state)) return;
  // F-27: same banking as historyBack — see refreshCurrentHistoryEntry.
  refreshCurrentHistoryEntry(state);
  state.routeHistory.index += 1;
  await _travelHistory(state, state.routeHistory.stack[state.routeHistory.index], opts);
}

// navigateTo(state, route, opts) — the shared redirect+clear+load+render flow
// underlying both the 'route' and 'navigate' handleAction branches in app.js.
//
//   state    — the one shared app state object.
//   route    — the target route (pre-redirect; REHOMED_ROUTES redirects handled
//              internally, same as both former inline copies).
//   opts.beforeClear    — optional sync hook run BEFORE the redirect+clear
//                          block. Neither current caller needs it (both only
//                          need to react AFTER state.route/settingsSection are
//                          resolved) — kept symmetric with afterClear for any
//                          future caller that needs to read pre-clear state.
//   opts.afterClear     — optional sync hook run AFTER the redirect+clear
//                          block but BEFORE rerenderWithLoad. Both current
//                          callers use this: the 'route' branch's settings-
//                          section deep-link pre-select (reads the resolved
//                          state.route), and the 'navigate' branch's
//                          calendarSelectedDay / trends.focusPlatform
//                          post-clear seeding — exactly as both ran inline
//                          before this seam.
//   opts.rerenderWithLoad — REQUIRED: the shared render pump (paint, await
//                          loadRouteData(), refresh notifications, paint again).
//                          Lives in app.js (many non-nav callers — see the
//                          module doc-comment above) and is threaded in here
//                          as a wired dependency rather than duplicated or
//                          imported back (that would create an import cycle:
//                          app.js already imports REHOMED_ROUTES/loadRouteData
//                          from this module).
//   opts.pushHistory     — TASK 1C: default true — every real navigation
//                          through this function becomes a Back/Forward-
//                          reachable entry (see the history-stack block just
//                          above). historyBack/historyForward pass `false`
//                          here when THEY call navigateTo to travel the
//                          stack, so stepping through history never itself
//                          grows it (brief requirement, verbatim: "back/
//                          forward must NOT push new entries when they
//                          themselves navigate").
// r18 QA: transient sheets that belong to the route being left (the Ask
// answer sheet) close when the route changes. They register here rather than
// being imported, because they import navigateTo themselves (no cycle).
const _routeLeaveHooks = new Set();
/** onRouteLeave(fn) — fn(state, fromRoute, toRoute) runs before a navigation
 *  to a DIFFERENT route clears state. Returns an unsubscribe function. */
export function onRouteLeave(fn) {
  if (typeof fn !== 'function') return () => {};
  _routeLeaveHooks.add(fn);
  return () => _routeLeaveHooks.delete(fn);
}

export async function navigateTo(state, route, opts = {}) {
  // B2b: THIS is the user choosing a route. Every click, palette entry,
  // keyboard shortcut and history step arrives here; the fresh-boot landing
  // guard does not (it assigns state.route directly), so releasing the
  // persistence latch here — before anything else, and regardless of whether
  // the target happens to EQUAL the guard's route — is what separates
  // "the machine put me here" from "I went here". See state/index.js's
  // clearRouteRedirect for the case this fixes.
  clearRouteRedirect();
  // optimize-16 U23: every caller of navigateTo is a user choosing a route
  // (click, palette, shortcut, history step), so the commit this navigation
  // causes may play its route transition. Keeps an existing intent's target
  // (the clicked card) when dispatch already stamped one this gesture.
  if (!peekUserIntent()) noteUserIntent(null);
  // F-27: a real forward navigation is the other moment the cursor leaves the
  // current entry. Refresh it from live state FIRST — while state.route is
  // still the outgoing route and its section field still holds what the visit
  // ended on — so the entry we are about to navigate away from remembers the
  // in-visit section switches instead of the section the visit opened on.
  // Skipped on the pushHistory:false path because that path IS history travel
  // (historyBack/Forward), which has already banked the outgoing entry and
  // moved the cursor onto the TARGET entry — refreshing here would overwrite
  // the target's restored section with the outgoing visit's.
  if (opts.pushHistory !== false) refreshCurrentHistoryEntry(state);
  if (state && state.route !== route) {
    for (const fn of _routeLeaveHooks) { try { fn(state, state.route, route); } catch (_) { /* a hook never blocks navigation */ } }
  }
  if (typeof opts.beforeClear === 'function') opts.beforeClear(state);
  // perf U2: what the nav clear block resets is navigation chrome, never a
  // load input — note it so it cannot spuriously invalidate a retained VM.
  // (Deep-link seeds from opts.afterClear below ARE inputs and stay compared.)
  const preClear = _shallow(state);
  applyRouteAndClearState(state, route);
  const cleared = new Set(_changedSince(preClear, state));
  for (const k of cleared) _outputFields.add(k);
  // perf U2 r1: fold the leaving visit HERE, against the state as the visit
  // left it and before afterClear seeds the next route.
  _foldLeavingVisit(Object.fromEntries(preClear), cleared);
  _raiseRetiredNotice(state, route);
  if (typeof opts.afterClear === 'function') opts.afterClear(state);
  await opts.rerenderWithLoad();
  if (opts.pushHistory !== false) _pushHistory(state);
}
