// screens/settings/sections/personas.js — U3.1 · SETTINGS §11, PERSONAS.
//
// ── THIS SECTION IS NOT A PORT, AND IT IS NOT A SECOND IMPLEMENTATION ──────
// SETTINGS-REFINED.html draws no Personas section, so there is no artifact to
// port. What there IS, and has been all along, is a complete, working Personas
// surface: `screens/settings/personas.js` — real create / rename / remove /
// reassign against `adapters/personas-adapter.js` → `window.api.v2.personas.*`.
// The rail chassis simply never offered a way in, which is audit finding F-02
// and the recorded debt SD-U73-3 / CQ-U73-1 / D-U73-14.
//
// So this file DELEGATES. `renderSettingsPersonas()` is imported and called,
// not copied — one implementation, two presentations, exactly the posture
// `sections/appearance.js` takes toward `components/appearance-panel.js`. A
// second copy of persona CRUD would be two surfaces that can disagree about
// what deleting a persona destroys, and that copy is precisely what the debt
// note forbade ("restoring reachability … is a rail-table edit plus a section
// wrapper, not a rebuild").
//
// ── DATA SOURCES (every displayed value, named) ────────────────────────────
//   personas + their accounts   window.api.v2.personas.list, via
//                               adapters/personas-adapter.js → loadPersonasVM
//   follower figure per account the latest snapshot the personas read model
//                               already carries on each account row
//
// The section's own `load(state)` puts that VM on BOTH `state.personas` (the
// key the delegated renderer and every `personasActions` handler already read
// and write) and the chassis VM this registry hands to `render(vm, ctx)`. Two
// homes for one fetch is not two sources: the chassis argument is the only
// thing `render` is given, and `state.personas` is the only thing the handlers
// can reach — they are the same object, written once, in one place.

import { panel, SCOPE_TEAM } from '../row.js';
import { renderSettingsPersonas } from '../personas.js';
import { loadPersonasVM, loadPersonasByArtist } from '../../../adapters/personas-adapter.js';
import { loadWorkspaceVM } from '../../../adapters/workspace-adapter.js';

const EMPTY_VM = Object.freeze({ personas: Object.freeze([]) });

/**
 * render(vm, ctx) — the section body.
 *
 * `vm` is the chassis spine, extended by this section's own `load()` with
 * `personas`. An absent `vm.personas` is NOT defaulted into an empty roster
 * silently: the delegated renderer draws its own guided-empty state, which is
 * the honest reading of "this artist has no personas yet", and the separate
 * "no artist selected" branch it already owns covers the other absence.
 */
export function renderPersonasSection(vm, ctx) {
  const c = ctx || {};
  // ── THE DELEGATED RENDERER TAKES `state`, NOT A PERSONAS VM ───────────────
  // `renderSettingsPersonas(state, ctx)` reads `state.personas` (it was written
  // for the legacy body's `render(state, ctx)` contract and is still called
  // that way from screens/settings/index.js's SECTIONS map). This wrapper used
  // to hand it `vm.personas` — which IS the personas VM `{ personas: [...] }` —
  // so the delegate then read `.personas` off it a SECOND time, got `undefined`,
  // and drew "No personas yet" over a workspace that had personas.
  //
  // So the wrapper re-wraps: the delegate is handed a `state`-shaped object
  // whose `.personas` is the VM. One unwrap, in the one place that owns it.
  const personasVM = (vm && vm.personas && typeof vm.personas === 'object')
    ? vm.personas
    : EMPTY_VM;
  // 2026-10-01 redesign: one card per artist. The by-artist map and the
  // artist list ride on the chassis VM (set by load() below); absent, the
  // delegate draws the active artist alone, exactly as before.
  const delegateState = {
    personas: personasVM,
    personasByArtist: vm && vm.personasByArtist && typeof vm.personasByArtist === 'object' ? vm.personasByArtist : null,
    personaArtists: vm && Array.isArray(vm.personaArtists) ? vm.personaArtists : null,
  };

  // 1.6 (2026-09-25 optimize-16 w1a): Personas is one panel of the Artists
  // page (old id `personas`, an alias of `artists` now).
  return panel({
    id: 'pe-personas',
    title: 'Personas',
    sub: 'How each artist’s social accounts are grouped.',
    scope: SCOPE_TEAM,
    embed: true,
    body: renderSettingsPersonas(delegateState, c),
  });
}

/**
 * load(state) — the data door.
 *
 * Mirrors the legacy route loader's own personas branch byte-for-byte in
 * behaviour, including DEEP-015: an artist switch that lands while this fetch
 * is in flight must not let the OLD artist's persona list overwrite the new
 * artist's. The chassis swallows a throw from here, so a failed read leaves
 * whatever was already on state and the delegated renderer draws its empty
 * state rather than half a roster.
 */
export async function loadPersonasSection(state) {
  if (!state) return;

  if (!state.activeArtistId) {
    state.personas = { personas: [] };
  } else {
    const loadArtist = state.activeArtistId;
    const personas = await loadPersonasVM(loadArtist).catch(() => ({ personas: [] }));
    // The artist changed under us — discard this answer rather than publish it
    // against the wrong artist.
    if (state.activeArtistId !== loadArtist) return;
    state.personas = personas;
  }

  // Every artist's personas for the one-card-per-artist panel. The artist
  // list is the workspace the boot already holds; read it only when absent.
  let personaArtists = null;
  let personasByArtist = null;
  try {
    const ws = state.workspace && Array.isArray(state.workspace.artists)
      ? state.workspace
      : await loadWorkspaceVM().catch(() => null);
    const artists = ws && Array.isArray(ws.artists) ? ws.artists : [];
    if (artists.length) {
      personaArtists = artists.map((a) => ({ id: a.id, name: a.name || '' }));
      personasByArtist = await loadPersonasByArtist(personaArtists.map((a) => a.id));
    }
  } catch (_) {
    personaArtists = null;
    personasByArtist = null;
  }

  state.settingsChassis = {
    ...(state.settingsChassis || {}),
    personas: state.personas,
    personaArtists,
    personasByArtist,
  };
}

// NO BADGE. The rail badge vocabulary is a claim about state — "something here
// is broken", "a decision is unruled" — and this section has neither to report:
// having no personas is a legitimate configuration, not a fault, and a count of
// personas is not a state glyph. Nothing is declared rather than a mark
// invented to fill the slot.
