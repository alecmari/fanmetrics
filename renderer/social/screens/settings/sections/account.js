// screens/settings/sections/account.js — the V5 rail home for Settings ›
// Account (the in-app CLOUD identity: sign in, resolve or bootstrap the
// organization, enrol this Mac, designate the evidence writer).
//
// ── THIS SECTION IS NOT A PORT, AND IT IS NOT A SECOND IMPLEMENTATION ──────
// Exactly the posture `sections/personas.js` takes, and for exactly the same
// reason. `screens/settings/account.js` is a complete, working, IPC-backed
// surface (owner ruling FU-SY-9): it arrived on `claude/internal-stage0`
// registered into `screens/settings/index.js`'s LEGACY `SECTIONS` map and its
// sixth subbar segment — a body that has been unreachable since
// `stateInit.settingsView` was flipped to 'rail'. The live chassis is the
// 220px rail plus `registerSettingsSection`, so the merge would have landed a
// 912-line signed-off surface that no navigation in the product could reach.
//
// So this file DELEGATES: `renderSettingsAccount()` is imported and called,
// never copied. One implementation of the cloud-identity ceremony, one place
// where "this Mac is the evidence writer" can be asserted. A second copy would
// be two surfaces that can disagree about which device holds the designation.
//
// ── DATA SOURCES (every displayed value, named) ────────────────────────────
//   the identity VM        window.api.sync.identity.* via
//                          adapters/identity-adapter.js → loadIdentityVM
//   org memberships        …→ loadMemberships   (null = not read yet)
//   the cloud device roster …→ loadDevices      (null = not read yet)
// all three are fetched by `reloadIdentity()`, which `screens/settings/
// account.js` exports and which the legacy route loader called on section
// entry (screens/settings/handlers.js's `if (section === 'account')` branch).
// That same function is this section's `load()` — the legacy branch is left in
// place and inert rather than moved, because it is the loader for a body this
// unit does not own and did not delete.
//
// ── WHERE THE ctx KEYS COME FROM ───────────────────────────────────────────
// `renderSettingsAccount(_state, ctx)` reads six keys off ctx (cloudIdentity,
// cloudIdentityBusy, cloudIdentityNotice, cloudMemberships, cloudDevices,
// cloudOrgDraft). They are threaded by the Settings screen's own render lambda
// (`threadAccountCtx` in screens/settings/index.js) on EVERY pass — including
// the chassis pass — and declared in that screen's `ctxKeys`, so this section
// renders under the enforcing Proxy in tests (b)/(c)/(c2) rather than reading
// keys nobody declared.

import { panel } from '../row.js';
import { renderSettingsAccount, reloadIdentity } from '../account.js';

/**
 * render(vm, ctx) — the section body.
 *
 * `vm` is the chassis spine and is deliberately unused: this surface's every
 * value comes from the cloud identity reads on ctx, not from the shared
 * settings VM. The delegated renderer is given `null` for its `state`
 * parameter, which it already ignores by name (`_state`).
 *
 * The `head()` above the body is this file's own, not the delegated
 * renderer's: the rail chassis's design contract is that every section opens
 * with `.sn-head > .sn-title` (it is what the smoke harness's
 * `settings-account` design marker photographs, and what distinguishes a real
 * section from the chassis's `_missingSection()` fallback).
 */
export function renderAccountSection(_vm, ctx) {
  const c = ctx || {};
  // 1.6 (2026-09-25 optimize-16 w1a): the Account page (old id `account`, an
  // alias of `team` now) is one panel of the Team page.
  return panel({
    id: 'ac-account',
    title: 'This Mac’s account',
    sub: 'Is this Mac signed in, and is it sharing with your team?',
    scope: 'Saved on this Mac only. Signing in here changes nothing on your other Macs.',
    embed: true,
    body: renderSettingsAccount(null, c),
  });
}

/**
 * load(state) — the data door.
 *
 * `reloadIdentity` is duck-typed over "an object with the six cloud keys", so
 * the shared `state` object is a valid receiver — the same object the render
 * lambda later mirrors onto ctx. It never throws and never returns null: an
 * absent bridge and a refusing main process both resolve to a renderable VM,
 * so this cannot leave the section stuck on its pre-fetch placeholder.
 *
 * Always re-fetched on entry (not "only if null"): the cloud identity can
 * change from outside this screen — a token expiring, another device taking
 * the evidence-writer designation, a sign-out in a second window — and a
 * cached VM would let the section state something that stopped being true.
 */
export async function loadAccountSection(state) {
  if (!state) return;
  await reloadIdentity(state);
}

// NO BADGE. The rail badge vocabulary is a claim about state, and every claim
// this section could make ("not signed in", "this Mac is not enrolled") is a
// legitimate configuration rather than a fault — a fresh install is signed out
// by design. Nothing is declared rather than a mark invented to fill the slot,
// same ruling as sections/personas.js records.
