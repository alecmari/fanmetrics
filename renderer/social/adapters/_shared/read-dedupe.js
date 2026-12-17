// adapters/_shared/read-dedupe.js — IN-FLIGHT READ DEDUPE.
//
// 2026-09-27 optimize-16 w2c perf. Today's widgets each own their read, so one
// Today paint asked the main process for the SAME trends history up to five
// times at once (measured: one 90-day history read 5 ms, five concurrent ones
// 23 ms — the main process answers them one after another).
//
// sharedRead(key, fn) returns the pending promise for `key` when an identical
// read is already in flight, else starts `fn()`. The entry is dropped the
// moment the read settles, so nothing is ever served from a cache: a read
// issued after a capture, an import or an artist switch always goes to the
// main process. Callers put everything that decides the answer (account id,
// every payload field) into the key, and must treat the resolved value as
// READ-ONLY (it is shared by every caller that joined the flight).
//
// Renderer law: no DOM, no Node, no window.api of its own.

const _inflight = new Map();

export function sharedRead(key, fn) {
  if (typeof key !== 'string' || !key) return fn();
  const pending = _inflight.get(key);
  if (pending) return pending;
  let p;
  try {
    p = Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err);
  }
  const tracked = p.finally(() => { if (_inflight.get(key) === tracked) _inflight.delete(key); });
  _inflight.set(key, tracked);
  return tracked;
}

/** Test seam: how many reads are in flight. */
export function _inflightCount() { return _inflight.size; }
