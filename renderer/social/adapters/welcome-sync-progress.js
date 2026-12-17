// adapters/welcome-sync-progress.js — THE HOOK for first-sync progress.
//
// This module is the ONE place the Welcome's "Receiving your team's data" step
// asks "how far along is it?". It reads the edition receiver through
// adapters/edition-sync-adapter.js (PLAN-SYNC-1.7 U9); with the bridge absent
// it answers `{ state: 'waiting' }`.
//
// Shape:
//   {
//     state: 'waiting' | 'receiving' | 'done',
//     senderLabel: string,            // the writer's label; "the capture Mac" until known
//     artists: [{ id, name, state: 'waiting'|'applied'|'refused' }],
//     kinds: [{ id, label, icon, received?: number, expected?: number|null, approx?: boolean }]
//     etaMinutes?: number|null,
//   }
// A kind is NEVER reported as 0 to mean "unknown": omit received/expected and
// the view draws it as waiting.

import { loadEditionStatus, welcomeProgressFrom, writerLabelOf, FALLBACK_WRITER_LABEL } from './edition-sync-adapter.js';

// Never "this Mac": until the roster names the writer, the capture Mac.
export const DEFAULT_SENDER_LABEL = 'the owner’s Mac';

// What will arrive, and what will not. The second list is honest copy for the
// things that never leave a Mac (journal, goals, tasks).
export const ARRIVES = Object.freeze([
  Object.freeze({ id: 'social', label: 'Social numbers', icon: 'bar-chart' }),
  Object.freeze({ id: 'streaming', label: 'Streaming: Spotify, Apple, Amazon, Pandora', icon: 'play' }),
  Object.freeze({ id: 'releases', label: 'Releases and covers', icon: 'disc' }),
  Object.freeze({ id: 'pitches', label: 'Pitches and playlists', icon: 'list' }),
]);

export const STAYS_LOCAL = Object.freeze([
  Object.freeze({ id: 'journal', label: 'Journal', icon: 'file' }),
  Object.freeze({ id: 'goals', label: 'Goals', icon: 'shield' }),
  Object.freeze({ id: 'tasks', label: 'Tasks', icon: 'check' }),
]);

/**
 * The hook. Never throws. Reads the edition receiver (edition-sync-adapter.js):
 * `waiting` until the first partition applies, `receiving` while some artists
 * are in, `done` once the team partition and every artist partition applied.
 * `artists` lists per-artist progress ({ id, name, state: waiting|applied|refused }).
 * The per-kind list stays as the honest "what will arrive" list; a kind is never
 * given a count this Mac cannot measure.
 */
export async function loadWelcomeSyncProgress({ api, artists = [] } = {}) {
  let status = null;
  try { status = await loadEditionStatus(api); } catch (_) { status = null; }
  const prog = welcomeProgressFrom(status, { artists });
  const label = status ? writerLabelOf(status) : null;
  return {
    state: prog.state,
    senderLabel: label && label !== FALLBACK_WRITER_LABEL ? label : DEFAULT_SENDER_LABEL,
    kinds: ARRIVES.map((k) => ({ ...k, ...(prog.state === 'done' ? { done: true } : {}) })),
    artists: prog.artists,
    etaMinutes: null,
  };
}
