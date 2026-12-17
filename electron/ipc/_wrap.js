'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.7 IPC: the one sender / never-throw / write-refusal policy shared by the
// per-domain modules under electron/ipc/ (unit U0b).
// ─────────────────────────────────────────────────────────────────────────────
//
//   const { read, write, send } = makeWrap({ validateSender, label, writeRefusal });
//   ipcMain.handle(CH.LIST,   read((payload, event) => ...));
//   ipcMain.handle(CH.CREATE, write((payload, event) => ...));
//   ipcMain.on(CH.START_DRAG, send((payload, event) => ...));
//
// Order for every invoke handler:
//   1. validateSender(event). A refused frame answers { ok:false, code:'E_SENDER' }.
//   2. write() only: writeRefusal(). main passes () => _restoreRefusal(), which
//      answers E_DB_READ_ONLY when the DB opened read-only at boot and
//      E_RESTORE_IN_PROGRESS while a backup restore owns the file. A non-null
//      refusal is answered as is and the body never runs. If writeRefusal itself
//      throws, the write is refused (E_INTERNAL), never let through.
//   3. body(payload, event). Every channel takes ONE payload object, so the
//      payload comes first and the event (event.sender for Quick Look and
//      start-drag) second. A throw or rejection answers { ok:false, code:'E_INTERNAL' }.
// Nothing throws across the bridge.
//
// send() is for ipcMain.on channels (no reply): a refused frame is ignored, and a
// throw or rejection in the body is logged, never raised.

function _warn(label, err) {
  try { console.warn(`[${label}] handler failed:`, err && err.message); } catch (_) { /* ignore */ }
}

const INTERNAL = Object.freeze({ ok: false, error: 'Something went wrong.', code: 'E_INTERNAL' });

/**
 * @param {{ validateSender:function, label:string, writeRefusal?:function }} opts
 */
function makeWrap({ validateSender, label = 'ipc', writeRefusal = null } = {}) {
  if (typeof validateSender !== 'function') throw new TypeError('makeWrap needs validateSender');

  const _sender = (event) => {
    try {
      validateSender(event);
      return null;
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'Blocked IPC', code: 'E_SENDER' };
    }
  };

  const _refusal = () => {
    if (typeof writeRefusal !== 'function') return null;
    try {
      const r = writeRefusal();
      return r && typeof r === 'object' && r.ok === false ? r : null;
    } catch (err) {
      _warn(label, err);
      return { ...INTERNAL };
    }
  };

  const _make = (isWrite) => (body) => async (event, payload) => {
    const refused = _sender(event);
    if (refused) return refused;
    if (isWrite) {
      const blocked = _refusal();
      if (blocked) return blocked;
    }
    try {
      return await body(payload, event);
    } catch (err) {
      _warn(label, err);
      return { ...INTERNAL };
    }
  };

  const send = (body) => (event, payload) => {
    if (_sender(event)) return;
    try {
      const out = body(payload, event);
      if (out && typeof out.then === 'function') out.catch((err) => _warn(label, err));
    } catch (err) {
      _warn(label, err);
    }
  };

  return { read: _make(false), write: _make(true), send };
}

module.exports = { makeWrap };
