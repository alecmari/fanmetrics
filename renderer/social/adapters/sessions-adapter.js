// Sessions adapter — under the platform-scoped session model the main process
// returns exactly one entry per supported platform, already annotated with the
// artists that reference it. This adapter is now a thin pass-through that just
// forwards the IPC shape to the renderer.
//
// Shape returned from `loadSessionInventory`:
//   {
//     sessions: [{
//       platform,              // 'instagram' | 'facebook' | 'tiktok'
//       lastSavedAt: ISO|null,
//       sizeBytes: number,
//       hasStorage: boolean,
//       artists: [{ accountId, accountName, platformKey, handle }],
//     }, ...],
//   }
//
// Validity is only known after the user clicks Recheck on a card. This load
// is cheap (filesystem + accounts.list).

export async function loadSessionInventory() {
  const resp = await window.api.sessions.list().catch(() => ({ sessions: [] }));
  const sessions = Array.isArray(resp?.sessions) ? resp.sessions : [];
  return { sessions };
}

export function platformApiFor(base) {
  if (base === 'instagram') return window.api.instagram;
  if (base === 'facebook') return window.api.facebook;
  if (base === 'tiktok') return window.api.tiktok;
  return null;
}

// All three session ops are platform-scoped — the handle param is accepted but
// ignored (the main process uses the shared per-platform storage path). We
// keep the handle argument in the adapter signature so older call sites that
// still pass a value continue to work without edits.
export async function checkSessionFor(platformBase, _handle) {
  const api = platformApiFor(platformBase);
  if (!api) throw new Error(`Unsupported platform: ${platformBase}`);
  return api.checkSession(null);
}

export async function loginSessionFor(platformBase, _handle) {
  const api = platformApiFor(platformBase);
  if (!api) throw new Error(`Unsupported platform: ${platformBase}`);
  return api.login(null);
}

export async function logoutSessionFor(platformBase, _handle, opts) {
  const api = platformApiFor(platformBase);
  if (!api) throw new Error(`Unsupported platform: ${platformBase}`);
  return api.logout(null, opts);
}
