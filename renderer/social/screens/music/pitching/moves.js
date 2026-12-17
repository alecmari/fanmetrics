// screens/music/pitching/moves.js — the record of pitches moved between
// artists from the Log (DESIGN-1.6 §5.4 "reassign … original owner recorded";
// optimize-16 w2b1, unit u25, 2026-09-25).
//
// The move itself is the existing guarded data fix
// (window.api.v2.fixes.reassignPitchRows: backup first, one transaction). The
// stored row does not keep who it belonged to before, so this Mac keeps that
// record: which stored ids moved, from which artist, to which, and when. The
// Log prints "moved from Delia Marsh on Sep 25" on those rows, and the Undo in
// the toast moves them back and drops the record.
//
// WHERE IT LIVES: this Mac's browser storage (a per-viewer convenience).
// It is not shared with the team and does not travel in an export; the
// durable version (the original owner stored on the row) is requested from
// the write-model owner in the unit report. Every read and write is guarded:
// storage can be missing or throw, and the Log then simply has no note.

const KEY = 'sa_pitch_moves_v1';
const MAX = 200;

function _store() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_) {
    return null;
  }
}

export function readMoves() {
  const s = _store();
  if (!s) return [];
  try {
    const v = JSON.parse(s.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((m) => m && Array.isArray(m.ids)) : [];
  } catch (_) {
    return [];
  }
}

function _write(list) {
  const s = _store();
  if (!s) return false;
  try {
    s.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    return true;
  } catch (_) {
    return false;
  }
}

/** recordMove({ ids, from, fromName, to, toName, at }) → true when stored. */
export function recordMove(m) {
  if (!m || !Array.isArray(m.ids) || !m.ids.length || !m.from || !m.to) return false;
  const entry = {
    ids: m.ids.map(String), from: String(m.from), fromName: String(m.fromName || ''),
    to: String(m.to), toName: String(m.toName || ''), at: String(m.at || new Date().toISOString()),
  };
  return _write(readMoves().concat([entry]));
}

/** forgetMove(ids, to) — drop the record of these ids arriving at `to` (after an undo). */
export function forgetMove(ids, to) {
  const set = new Set((ids || []).map(String));
  const next = readMoves().filter((m) => !(String(m.to) === String(to) && m.ids.some((id) => set.has(String(id)))));
  return _write(next);
}

/** movedInfo(artistId) → { [storedId]: { fromName, from, at } } for rows now on this artist. */
export function movedInfo(artistId) {
  const out = {};
  if (!artistId) return out;
  for (const m of readMoves()) {
    if (String(m.to) !== String(artistId)) continue;
    for (const id of m.ids) out[String(id)] = { from: m.from, fromName: m.fromName || 'another artist', at: m.at };
  }
  return out;
}
