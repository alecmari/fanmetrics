// adapters/content-dismiss-adapter.js — the Undo of "Not related" on the post
// page (1.9 Plan D, Content Task 13).
//
// "Not related" is the owner's answer kept on this Mac (content-adapter.js
// dismissRelease, frozen): one string `${accountId}|${anchor}|${releaseId}`
// per answer in localStorage under REL_DISMISS_KEY. That module keeps the key
// private, so the same literal is named here; the value, its shape and its
// cap are unchanged and nothing new is stored.
//
//   dismissUndoable(accountId, anchor, releaseId) -> true only when the next
//     dismissRelease() can be taken back EXACTLY: the answer is not stored yet
//     (dismissRelease would only move it), the list is plain strings (it would
//     drop anything else) and it has room (at the cap it drops the oldest).
//   undismissRelease(accountId, anchor, releaseId) -> { ok, reason? }: removes
//     that one entry and nothing else.
//
// Every localStorage touch is try/caught; a store that cannot be read or
// written is a refusal, never a throw.

export const REL_DISMISS_KEY = 'content.releaseSuggest.notRelated.v1';
const CAP = 500; // dismissRelease keeps the newest 500

const GONE = 'That suggestion is already back. Nothing changed.';
const NO_STORE = 'This Mac’s storage could not be read. Nothing changed.';

function _ls() {
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function' ? ls : null;
  } catch (_) { return null; }
}

// The raw stored list, or null when it cannot be read as a list.
function _readRaw() {
  const ls = _ls();
  if (!ls) return null;
  try {
    const raw = ls.getItem(REL_DISMISS_KEY);
    if (!raw) return [];
    const a = JSON.parse(raw);
    return Array.isArray(a) ? a : null;
  } catch (_) { return null; }
}

const _entry = (accountId, anchor, releaseId) => `${accountId}|${anchor}|${releaseId}`;

/** dismissUndoable(accountId, anchor, releaseId) -> true when a dismiss now can be undone exactly. */
export function dismissUndoable(accountId, anchor, releaseId) {
  if (!accountId || anchor == null || releaseId == null) return false;
  const list = _readRaw();
  if (!list) return false;
  if (!list.every((x) => typeof x === 'string')) return false;
  if (list.length >= CAP) return false;
  return !list.includes(_entry(accountId, anchor, releaseId));
}

/** undismissRelease(accountId, anchor, releaseId) -> { ok, reason? }. Removes that one entry. */
export function undismissRelease(accountId, anchor, releaseId) {
  const ls = _ls();
  const list = _readRaw();
  if (!ls || !list) return { ok: false, reason: NO_STORE };
  const k = _entry(accountId, anchor, releaseId);
  const at = list.indexOf(k);
  if (at === -1) return { ok: false, reason: GONE };
  const next = list.slice(0, at).concat(list.slice(at + 1));
  try {
    ls.setItem(REL_DISMISS_KEY, JSON.stringify(next));
  } catch (_) { return { ok: false, reason: NO_STORE }; }
  return { ok: true };
}
