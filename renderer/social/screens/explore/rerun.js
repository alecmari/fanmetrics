// screens/explore/rerun.js — RE-RUN ONE SAVED QUESTION.
//
// The saved-investigation feature's whole contract is one sentence:
//
//   "The answer is RE-RUN, never stored."
//
// This module is the executable form of it. Given a saved record it re-reads the
// family's payload UNDER THE SCOPE THE QUESTION WAS SAVED WITH, then hands the
// payload and the saved chips to the pure derivation in answer.js. Nothing here
// reads a stored figure and nothing here writes one.
//
// WHY THE LOADER MAP LIVES HERE AND NOT IN handlers.js. Two surfaces re-run a
// question — Explore's own route load and Today's Explore-pin card — and a
// second copy of "which loader answers which family, and which of them take a
// persona" is exactly the kind of duplication that drifts into a card printing a
// persona-scoped number under an artist-scoped label. handlers.js imports this
// map rather than keeping its own.
//
// PERSONA SCOPING, stated so a future edit cannot get it wrong: growth, geo and
// lift are STREAMING questions — artist-level per CLAUDE.md — and are never
// given a personaId. outliers, crossplat and timing are social and take it.

import { loadGrowthFamilyVM } from './families/growth.js';
import { loadOutliersFamilyVM } from './families/outliers.js';
import { loadCrossplatFamilyVM } from './families/crossplat.js';
import { loadTimingFamilyVM } from './families/timing.js';
import { loadGeoFamilyVM } from './families/geo.js';
import { loadLiftFamilyVM } from './families/lift.js';
import { loadSurgesFamilyVM } from './families/surges.js';
import { loadTrajectoriesFamilyVM } from './families/trajectories.js';
import { loadPitchingFamilyVM } from './families/pitching.js';
import { loadLaunchFamilyVM } from './families/launch.js'; // U15
import { investigationAnswer } from './answer.js';

// S9 · U4 — PERSONA SCOPING for the four new families, stated the same way
// this file's own header states it for the original five: trajectories reads
// posts (social) and takes a persona; surges' POSTS half is persona-scoped
// (its RELEASES half stays artist-level inside the read itself, per the surge
// read model's own header — this loader forwards personaId either way since
// the read is the one that applies or ignores it per item kind); milestones
// and pitching are artist-level with no persona concept at all and take none.
export const FAMILY_LOADERS = {
  growth: (accountId) => loadGrowthFamilyVM(accountId),
  outliers: (accountId, personaId) => loadOutliersFamilyVM(accountId, { personaId }),
  crossplat: (accountId, personaId) => loadCrossplatFamilyVM(accountId, { personaId }),
  timing: (accountId, personaId) => loadTimingFamilyVM(accountId, { personaId }),
  geo: (accountId) => loadGeoFamilyVM(accountId),
  // S9 · U3 — release lift is a STREAMING question: artist-level, no persona.
  lift: (accountId) => loadLiftFamilyVM(accountId),
  surges: (accountId, personaId) => loadSurgesFamilyVM(accountId, { personaId }),
  trajectories: (accountId, personaId) => loadTrajectoriesFamilyVM(accountId, { personaId }),
  pitching: (accountId) => loadPitchingFamilyVM(accountId),
  // U15 — launch curves are STREAMING: artist-level, no persona.
  launch: (accountId) => loadLaunchFamilyVM(accountId),
};

/**
 * rerunInvestigation(accountId, rec) → the answer shape from answer.js.
 *
 * `rec` is a saved record from adapters/investigations-adapter.js. The persona
 * scope comes off the RECORD, never off whatever scope the screen happens to be
 * showing — that is the reproduce-fidelity guarantee: a pinned card on Today
 * answers the question that was saved, not the question the last visit to
 * Explore left selected.
 *
 * A record whose persona has been deleted (`personaMissing`) is re-run at ARTIST
 * scope. The caller is responsible for saying so on the surface; this function
 * does not pretend the scope is intact.
 *
 * Never throws: a failed read is handed to the derivation as its own documented
 * `{ unread: true }` shape, so the answer says "could not be read" rather than
 * an empty result that would read as "nothing happened".
 */
export async function rerunInvestigation(accountId, rec) {
  if (!accountId || !rec) return null;
  const fn = FAMILY_LOADERS[rec.family];
  if (!fn) return investigationAnswer(rec.family, null, rec.params);
  const personaId = rec.personaMissing ? null : (rec.personaId || null);
  const raw = await Promise.resolve(fn(accountId, personaId)).catch(() => ({ unread: true }));
  return investigationAnswer(rec.family, raw, rec.params);
}
