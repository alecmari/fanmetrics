// screens/content/doors.js — the 1.5 owner-object doors Content uses, found by
// FEATURE DETECTION (DESIGN-1.6 §5.3; optimize-16 wave 2a-1, unit 2.2,
// 2026-09-25).
//
// "Pin to Today" belongs to unit 1.5 (adapters/pins-adapter.js). Content never
// imports it statically: probeDoors() loads it dynamically once, and the door
// renders only when the module answered with the functions it needs. Until
// then the button is simply absent (never a dead button).

let _pins = null;       // the pins module once detected, else null
let _probe = null;      // the one in-flight probe

/** pinDoor() → the pins module ({ addPin, removePin, pinsForArtist }) or null. Sync. */
export function pinDoor() {
  return _pins;
}

/** probeDoors() → Promise<boolean>: true when a door appeared on this call. */
export function probeDoors() {
  if (_pins) return Promise.resolve(false);
  if (_probe) return _probe.then(() => false);
  _probe = import('../../adapters/pins-adapter.js')
    .then((m) => {
      if (m && typeof m.addPin === 'function' && typeof m.removePin === 'function' && typeof m.pinsForArtist === 'function') {
        _pins = m;
        return true;
      }
      return false;
    })
    .catch(() => false);
  return _probe;
}

/** pinnedPost(accountId, ref) → the pin for this post, or null. */
export function pinnedPost(accountId, ref) {
  if (!_pins || !accountId || ref == null) return null;
  try {
    return _pins.pinsForArtist(accountId).find((p) => p.kind === 'post' && p.ref === String(ref)) || null;
  } catch (_) { return null; }
}

/** Test seam: install (or clear) a pins module without the dynamic import. */
export function _setPinDoorForTest(m) {
  _pins = m || null;
  _probe = null;
}
