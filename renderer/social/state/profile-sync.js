// state/profile-sync.js — keeps the in-memory profile (app.js `state.profile`)
// in step with the stored one for the fields Appearance writes (1.9 Plan B,
// Task 9).
//
// THE BUG. components/appearance-panel.js writes Motion, Density and Chart
// colours to the stored profile (sa_profile) through profile.js, but it has no
// handle on `state.profile`. The sidebar toggle (app.js `sidebar-toggle`)
// re-applies `state.profile` — and applyProfile() saves it — so the next
// toggle put a stale Motion, Density or Chart colours back on disk (Motion
// went back to Standard). The same held for every other appearance writer:
// presets, Reset, Revert and the per-display memory.
//
// THE FIX. Every committed appearance write already announces itself through
// onAppearanceChange() (appearance-panel.js §6b). app.js installs this once at
// boot, and each announcement copies the appearance fields from the store into
// `state.profile`. Only those fields: `modeId` (a campaign override lives in
// memory only) and `ui` (the rail) are left as they are.

import { loadProfile } from '../profile.js';

export const APPEARANCE_PROFILE_FIELDS = Object.freeze(['motionId', 'density', 'chartPalette']);

/** Copy the appearance fields of `stored` onto state.profile. */
export function syncAppearanceFields(state, stored) {
  if (!state || !stored || typeof stored !== 'object') return;
  const next = { ...(state.profile || {}) };
  for (const k of APPEARANCE_PROFILE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(stored, k)) next[k] = stored[k];
  }
  state.profile = next;
}

/**
 * installProfileSync(state, subscribe) — `subscribe` is appearance-panel.js's
 * onAppearanceChange. Returns the unsubscribe function.
 */
export function installProfileSync(state, subscribe) {
  if (typeof subscribe !== 'function') return () => {};
  return subscribe(() => syncAppearanceFields(state, loadProfile()));
}
