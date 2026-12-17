// screens/settings/view.js — U-70: the Settings CHASSIS.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     #page / #rail / #pane / #inner  :96-113, :343-346  — SLOT S1, 220px rail
//                                                          + single content pane
//     SECTIONS                        :1036-1040 — the ten-section registry
//     render(navigated)               :1063-1077 — "arriving at a section is a
//                                                  transition; flipping a switch
//                                                  is not"
//
// Layered truth (register §2.2, W6): SETTINGS-REFINED.html is AUTHORITATIVE,
// WHOLESALE. `ELEVATED-APP.html:6500` is a reduced sketch that is MISSING THREE
// ENTIRE SECTIONS (Sync, Data & storage, Diagnostics & about) — A2, do not port
// it. Ten of the eleven sections this chassis registers are the REFINED file's
// ten; the eleventh (`personas`) is a ruled addition — see rail.js's header.
//
// ── THE SECTION REGISTRY, AND WHY IT IS A REGISTRY ─────────────────────────
// The ten section BODIES are not this unit's: U-71 owns §1-3 (organization ·
// workspace · appearance), U-72 owns §4-6 (capture · team · sync), U-73 owns
// §7-10 (data · engine · diagnostics · danger), each in its own
// `screens/settings/sections/<id>.js`. Those files do not exist yet, and an
// `import` of a file that is not in the tree reds every suite that touches this
// screen — so this chassis does not import them. It opens a door instead:
//
//     registerSettingsSection('organization', { render, badge })
//
// exactly the pattern U-10 established with `registerPopKeys` (one call, at
// import time, from the module that owns the content). A section that has not
// registered renders the shared TYPED-ABSENT state naming itself — never a
// blank pane, and never a placeholder that could be mistaken for a real empty
// section.
//
// ONE IMPORT LINE IS OWED TO THIS FILE, and it is reported as text rather than
// written here, exactly as a route registration is (03 §2.2). The section units
// land their files; whoever integrates adds, below the imports above:
//
//     import './sections/organization.js';   // U-71
//     import './sections/workspace.js';      // U-71
//     import './sections/appearance.js';     // U-71
//     import './sections/capture.js';        // U-72
//     import './sections/team.js';           // U-72
//     import './sections/sync.js';           // U-72
//     import './sections/data.js';           // U-73
//     import './sections/engine.js';         // U-73
//     import './sections/diagnostics.js';    // U-73
//     import './sections/danger.js';         // U-73
//     import './sections/personas.js';       // U3.1 — the ruled eleventh
//
// (They land in `screens/settings/index.js` rather than here — see that file's
// own note on ESM hoisting and the temporal dead zone.)
//
// ── A23 — THERE IS NO PREVIEW CANVAS ON THIS SURFACE. The app is the preview.

import { escapeHtml } from '../../lib.js';
import { captureScopeOf, STREAMING_HIDDEN_SETTINGS } from '../../state/collect-role.js';
import { sectionErrorState, routeAbsence } from '../../components/absence.js';
import {
  renderSettingsSidebar,
  SETTINGS_SECTION_IDS,
  SETTINGS_SECTION_LABELS,
  isCanonicalSettingsSection,
  resolveSettingsSection,
  settingsSectionOrDefault,
} from './rail.js';

// id -> { render(vm, ctx) → html, badge(vm, ctx) → …|null, load(state) → void }
const _sections = new Map();

/**
 * The registry door. A section module calls this ONCE at import time.
 *
 * Duplicate registration THROWS, following U-10's registry precedent and
 * manifest rule 2: last-wins would let one unit silently take over another
 * unit's section, and the failure would be invisible until someone noticed the
 * wrong rows under the right label.
 *
 * Returns an unregister function (used by tests and by nothing else).
 */
export function registerSettingsSection(id, def) {
  // 1.6 (2026-09-25 optimize-16 w1a): only the seven CANONICAL ids register.
  // A retired id is an address (rail.js SETTINGS_ALIASES), not a page.
  if (!isCanonicalSettingsSection(id)) {
    throw new Error(`registerSettingsSection: '${id}' is not one of the Settings sections`);
  }
  if (!def || typeof def.render !== 'function') {
    throw new Error(`registerSettingsSection('${id}'): a section must supply render(vm, ctx)`);
  }
  if (_sections.has(id)) {
    throw new Error(`registerSettingsSection('${id}'): already registered`);
  }
  _sections.set(id, {
    render: def.render,
    badge: typeof def.badge === 'function' ? def.badge : null,
    // OPTIONAL DATA DOOR. A section that needs its own read model declares
    // `async load(state)` here and it runs on entry to that section, before
    // the render — see `loadSettingsSection()` below.
    //
    // Why this exists at all: the render door alone would leave the section
    // units with no way to fetch anything. `screens/settings/handlers.js`'s
    // route loader is U-70's file and no section unit's `R:` list contains it,
    // so without this door a landed section could only ever render whatever
    // the shared spine happened to carry — and the honest states it would draw
    // for everything else would be describing a wiring gap, not an absence in
    // the data. Same reasoning as the render registry: the unit that owns the
    // fact owns the fetch.
    load: typeof def.load === 'function' ? def.load : null,
  });
  return () => { _sections.delete(id); };
}

/**
 * loadSettingsSection(state) — run the ACTIVE section's own loader, if it
 * declared one. Called by the route loader behind the same strangler seam as
 * the render (`screens/settings/handlers.js`), so it is inert until the flip.
 *
 * Only the active section loads. Loading all ten on entry would make one rail
 * click cost ten read models, and nine of them would be discarded unread.
 *
 * A section loader that throws is swallowed HERE rather than at the section:
 * a failed fetch must leave `state` with whatever it already had, so the
 * section renders its own typed-absent state on the next pass. It must never
 * take the route loader — and with it the rail and the other nine sections —
 * down with it.
 */
export async function loadSettingsSection(state) {
  const id = settingsSectionOrDefault(state && state.settingsSectionId);
  const def = _sections.get(id);
  if (!def || !def.load) return;
  try {
    await def.load(state);
  } catch (_e) {
    // Deliberately silent: see above. The section's own absent state is the
    // user-visible consequence, and it is the honest one.
  }
}

/** Whether a section body has landed (a retired id answers for its home). */
export function hasSettingsSection(id) {
  const home = resolveSettingsSection(id);
  return !!home && _sections.has(home);
}

/** The registered ids, for the count gate. */
export function registeredSettingsSections() {
  return SETTINGS_SECTION_IDS.filter((id) => _sections.has(id));
}

/** Test teardown only. */
export function clearSettingsSections() {
  _sections.clear();
}

/**
 * The typed-absent body for a section whose module has not landed.
 *
 * `section-error` is the honest state here and `unsupported` is not: the rows
 * are not missing because the platform cannot provide them (a capability fact),
 * they are missing because this build does not carry that section — and the
 * rest of the screen, rail included, is unaffected. SD-U09-2 licenses a caller
 * to pass its own words where the artifact has none, and the artifact has none
 * for this state, so these are authored and named as such.
 */
function _missingSection(id) {
  const label = SETTINGS_SECTION_LABELS[id] || id;
  return routeAbsence(sectionErrorState({
    statement: `${label} is not in this build.`,
    explanation: 'The rail, the state vocabulary and every other section are unaffected. '
      + 'Nothing is shown here rather than an empty section, because an empty section would read '
      + 'as "there is nothing to configure" — which is a different claim.',
    stampIso: null,
  }));
}

/**
 * renderSettingsChassis(vm, ctx) → the whole surface.
 *
 * `ctx.settingsSectionId`  which of the ten is open
 * `ctx.settingsNavigated`  TRUE only for a rail move and the first paint.
 *
 * The `navigated` bit is the whole of the artifact's `render(navigated)` rule,
 * :1061-1064 verbatim: "Arriving at a section is a transition; flipping a switch
 * is not. A toggle or a disclosure holds your scroll position and repaints
 * still, because a value changing is not a reason for the page to re-enter."
 *
 * It is carried by TWO mechanisms, both of which are the same one bit:
 *   - `.sn-enter` on the pane's inner — present ONLY when navigated, so the
 *     entrance animation cannot fire on a toggle flip (acceptance (c));
 *   - `data-scroll-preserve` on the pane — present ONLY when NOT navigated, so
 *     app.js's rAF pass restores the scroll offset on a value change and lets a
 *     navigation start at the top. That is the artifact's own
 *     `keep = navigated ? 0 : pane.scrollTop`, expressed in this tree's
 *     existing scroll-preservation mechanism rather than a second one.
 *   SUPERSEDED 2026-09-24 optimize-16 Scroll K for the second bit: the pane
 *   no longer scrolls (one scroll plane), so the "navigated → top" half is
 *   handlers.js `_planeToTop()` on `main.content`, and a value change keeps
 *   the plane where it is through the shell's same-route restore.
 */
/**
 * settingsSidebarModel(vm, ctx) → { activeId, badges } — the selected section
 * and the badges each section declares for itself. Rail Q (2026-09-24
 * optimize-16): the Settings navigation lives in the ONE app sidebar now, so
 * the shell asks for this through the screen's `sidebar` hook
 * (screens/settings/index.js) instead of the chassis drawing a second rail.
 */
export function settingsSidebarModel(vm, ctx) {
  const c = ctx || {};
  const activeId = settingsSectionOrDefault(c.settingsSectionId);
  const badges = {};
  for (const id of SETTINGS_SECTION_IDS) {
    const def = _sections.get(id);
    if (!def || !def.badge) continue;
    let b = null;
    try {
      b = def.badge(vm, c);
    } catch (_e) {
      // A section that throws while reporting its own badge reports no badge.
      // A thrown badge is not a broken device.
      b = null;
    }
    if (b && b.state) badges[id] = b;
  }
  // PLAN-TEAM-SYNC U8: a streaming capturer has no API connections or schedule.
  const hidden = captureScopeOf(c) === 'streaming' ? [...STREAMING_HIDDEN_SETTINGS] : [];
  return hidden.length ? { activeId, badges, hidden } : { activeId, badges };
}

/** The sidebar's Settings list for the current state (layout/shell.js places it). */
export function renderSettingsSidebarNav(vm, ctx) {
  return renderSettingsSidebar(settingsSidebarModel(vm, ctx));
}

export function renderSettingsChassis(vm, ctx) {
  const c = ctx || {};
  const activeId = settingsSectionOrDefault(c.settingsSectionId);
  const navigated = !!c.settingsNavigated;

  const def = _sections.get(activeId);
  let body;
  if (captureScopeOf(c) === 'streaming' && STREAMING_HIDDEN_SETTINGS.includes(activeId)) {
    // PLAN-TEAM-SYNC U8: removed for a streaming capturer (a stale deep link).
    body = '<p class="tcap-empty">Sign-ins, keys and the collection schedule are managed on the team owner’s Mac.</p>';
  } else if (!def) {
    body = _missingSection(activeId);
  } else {
    try {
      body = def.render(vm, c);
    } catch (_e) {
      body = routeAbsence(sectionErrorState({
        statement: `${SETTINGS_SECTION_LABELS[activeId]} could not be rendered.`,
        explanation: 'The sidebar and the other sections are unaffected. Nothing below this line was read, '
          + 'so nothing below this line is a reading.',
        stampIso: null,
      }));
    }
  }

  // 1.6 (2026-09-25 optimize-16 w1a, DESIGN-1.6 §2.1 / §5.9): Settings panes
  // are OPAQUE — "never glass: … Settings panes" — so the pane no longer
  // carries the workbench glass classes or a glass-host attribute. It is a reading screen:
  // centred at the reading measure, one scroll plane (`main.content`), and the
  // section list lives in the one app sidebar (Rail Q).
  return '<div class="sn-page" id="settings-page">'
    + '<div class="sn-pane">'
    + `<div class="sn-pane__content" role="region"`
    + ` aria-label="${escapeHtml(SETTINGS_SECTION_LABELS[activeId] || 'Settings')}">`
    + `<div class="sn-inner${navigated ? ' sn-enter' : ''}" data-section="${escapeHtml(activeId)}">`
    + body
    + '</div></div></div></div>';
}
