// adapters/app-presence-adapter.js — "keep this Mac running" (1.7 M4).
//
// The ONLY renderer caller of window.api.app.{loginItem,keepAwake}{Get,Set}.
// Shared by the first-run Welcome (screens/welcome) and Settings › General, so
// both surfaces agree on what is true. Never throws: an absent bridge (tests,
// browser preview) or a refusing main process resolves to a renderable value.
//
// DEV BUILD. The main process answers `{ supported:false, reason:'dev-build' }`
// for open-at-login on an unpackaged build (and registers nothing). The views
// draw that switch disabled with DEV_BUILD_NOTE — never as a switch that looks
// live and does nothing.

export const DEV_BUILD_NOTE = 'Only in the installed app. This is a development build, so nothing is registered.';

function _app() {
  const api = (typeof window !== 'undefined' && window && window.api) ? window.api : null;
  return api && api.app ? api.app : null;
}

function _shapeLogin(res) {
  const r = (res && typeof res === 'object') ? res : {};
  const supported = r.supported !== false;
  return {
    supported,
    enabled: supported && r.enabled === true,
    reason: typeof r.reason === 'string' ? r.reason : null,
  };
}

function _shapeAwake(res) {
  const r = (res && typeof res === 'object') ? res : {};
  return { supported: r.supported !== false, enabled: r.enabled === true, active: r.active === true };
}

/** { loginItem, keepAwake, known } — `known:false` when the bridge is absent. */
export async function loadKeepRunning() {
  const app = _app();
  if (!app || typeof app.loginItemGet !== 'function' || typeof app.keepAwakeGet !== 'function') {
    return {
      known: false,
      loginItem: { supported: true, enabled: false, reason: null },
      keepAwake: { supported: true, enabled: false, active: false },
    };
  }
  const [login, awake] = await Promise.all([
    app.loginItemGet().catch(() => null),
    app.keepAwakeGet().catch(() => null),
  ]);
  return { known: true, loginItem: _shapeLogin(login), keepAwake: _shapeAwake(awake) };
}

/** Returns the new login-item state, or { ok:false, error }. */
export async function setLoginItem(on) {
  const app = _app();
  if (!app || typeof app.loginItemSet !== 'function') return { ok: false, error: 'Not available here.' };
  try {
    const res = await app.loginItemSet(on === true);
    if (res && res.ok === false) return { ok: false, error: res.error || 'Could not change it.' };
    return { ok: true, ..._shapeLogin(res) };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not change it.' };
  }
}

export async function setKeepAwake(on) {
  const app = _app();
  if (!app || typeof app.keepAwakeSet !== 'function') return { ok: false, error: 'Not available here.' };
  try {
    const res = await app.keepAwakeSet(on === true);
    if (res && res.ok === false) return { ok: false, error: res.error || 'Could not change it.' };
    return { ok: true, ..._shapeAwake(res) };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not change it.' };
  }
}
