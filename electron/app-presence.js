'use strict';

// electron/app-presence.js — "keep this Mac running" (1.7 M4 first-run Welcome).
//
// Two independent, owner-visible switches, both persisted in settings:
//   - Open at login  → settings.openAtLogin  → app.setLoginItemSettings
//   - Stay awake     → settings.keepAwake    → powerSaveBlocker 'prevent-app-suspension'
//
// Pure factory: Electron's `app` / `powerSaveBlocker` and the settings
// reader/writer are injected, so the dev-build refusal below is unit-testable
// without booting Electron (tests/app-presence.test.js).
//
// DEV-BUILD REFUSAL (load-bearing): when `!app.isPackaged` the login-item
// setter registers NOTHING. A dev Electron launched from a checkout would
// otherwise add the bare Electron binary to the owner's login items. The
// setter returns { supported:false, reason:'dev-build' } and the UI shows the
// switch disabled with a short note. The getter never reads OS state there.
//
// DEFAULTS. The Welcome step presents both switches ON (owner decision). An
// ABSENT settings key means "never asked", so an existing profile that never
// saw the Welcome keeps today's behaviour: nothing is registered and nothing
// is held awake until the owner (or the Welcome) writes the key.

const DEV_BUILD = Object.freeze({ supported: false, reason: 'dev-build' });

function createAppPresence({ app, powerSaveBlocker, readSettings, patchSettings, log } = {}) {
  const logger = log || { warn: () => {}, info: () => {} };
  let blockerId = null;

  function _stored(key) {
    try {
      const s = typeof readSettings === 'function' ? readSettings() : null;
      return s && s[key] === true;
    } catch (_) { return false; }
  }

  function _packaged() { return !!(app && app.isPackaged === true); }

  function getLoginItem() {
    if (!_packaged()) return { ...DEV_BUILD, enabled: false };
    let os = _stored('openAtLogin');
    try {
      const got = app.getLoginItemSettings();
      if (got && typeof got.openAtLogin === 'boolean') os = got.openAtLogin;
    } catch (_) { /* fall back to the stored preference */ }
    return { supported: true, enabled: os };
  }

  async function setLoginItem(on) {
    if (typeof on !== 'boolean') return { ok: false, error: 'openAtLogin must be a boolean' };
    if (!_packaged()) return { ok: true, ...DEV_BUILD, enabled: false };
    let before = null;
    try { before = app.getLoginItemSettings().openAtLogin === true; } catch (_) { before = null; }
    try {
      app.setLoginItemSettings({ openAtLogin: on });
    } catch (err) {
      logger.warn('[presence] setLoginItemSettings failed:', err && err.message);
      return { ok: false, error: (err && err.message) || 'Could not change the login item.' };
    }
    const saved = await _persist({ openAtLogin: on });
    if (!saved.ok) {
      // The preference did not persist: put the OS back so what is shown is what will happen.
      if (before !== null) { try { app.setLoginItemSettings({ openAtLogin: before }); } catch (_) { /* best effort */ } }
      return saved;
    }
    return { ok: true, supported: true, enabled: on };
  }

  // patchSettings can resolve { success:false } (blocked/corrupt settings file)
  // or reject. Either means the choice will not survive a restart: say so.
  async function _persist(patch) {
    if (typeof patchSettings !== 'function') return { ok: true };
    try {
      const r = await patchSettings(patch);
      if (r && r.success === false) { // the real writer always answers { success }; an explicit false is the failure
        logger.warn('[presence] settings were not saved:', r && r.message);
        return { ok: false, error: (r && r.message) || 'Could not save the setting. It will not survive a restart.' };
      }
      return { ok: true };
    } catch (err) {
      logger.warn('[presence] settings were not saved:', err && err.message);
      return { ok: false, error: (err && err.message) || 'Could not save the setting. It will not survive a restart.' };
    }
  }

  function _stopBlocker() {
    if (blockerId === null) return;
    try { powerSaveBlocker.stop(blockerId); } catch (_) { /* already stopped */ }
    blockerId = null;
  }

  function _startBlocker() {
    if (blockerId !== null) return;
    try {
      blockerId = powerSaveBlocker.start('prevent-app-suspension');
    } catch (err) {
      blockerId = null;
      logger.warn('[presence] powerSaveBlocker.start failed:', err && err.message);
    }
  }

  function getKeepAwake() {
    return { supported: true, enabled: _stored('keepAwake'), active: blockerId !== null };
  }

  async function setKeepAwake(on) {
    if (typeof on !== 'boolean') return { ok: false, error: 'keepAwake must be a boolean' };
    const wasActive = blockerId !== null;
    if (on) _startBlocker(); else _stopBlocker();
    const saved = await _persist({ keepAwake: on });
    if (!saved.ok) {
      if (wasActive) _startBlocker(); else _stopBlocker();
      return saved;
    }
    return { ok: true, supported: true, enabled: on, active: blockerId !== null };
  }

  // Boot hook: start the blocker when the stored preference is ON.
  function startAtBoot() {
    if (_stored('keepAwake')) _startBlocker();
    return { active: blockerId !== null };
  }

  return { getLoginItem, setLoginItem, getKeepAwake, setKeepAwake, startAtBoot, stop: _stopBlocker };
}

module.exports = { createAppPresence, DEV_BUILD };
