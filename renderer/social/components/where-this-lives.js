// components/where-this-lives.js — the "where this lives" chip (DESIGN-1.6
// §4.7 `whereThisLives`, AUDIT-PLAN gap3-nothing-crosses; unit 1.5,
// optimize-16 w1e 2026-09-25).
//
// Every object the owner creates says where it is stored, in plain words:
//   · "On this Mac · not shared with your team"  — nothing crosses to a
//     teammate today (the sync outbox is fail-closed: only observations
//     publish), so this is the truth for every owner object in 1.6;
//   · "Shared with your team"                     — reserved for the day a
//     sync unit publishes an object; no caller passes it yet;
//   · "In your export"                            — the second fact, said
//     when the workspace export carries the object (the database travels
//     whole; pins and the Today layout travel as board.json).
//
// One chip, one line, 12px `--text-3` (§4.8 caption floor). The full
// sentence is the accessible name, so a screen reader hears the complete
// fact even where the chip is shortened to "On this Mac".
//
// Usage (Journal, pins, goals and release windows; passport.js's generic
// 'local' / 'shared' chip is meant to delegate here too):
//   import { whereThisLives } from '../components/where-this-lives.js';
//   whereThisLives('goal')                    → the chip for a goal
//   whereThisLives('pin', { short: true })    → "On this Mac" (title/aria carry the rest)
//   whereThisLivesWords('release-window')     → the sentence, for copy
//
// Vanilla ESM, HTML strings, every interpolation escaped. No DOM, no state.

import { escapeHtml } from '../lib.js';

/**
 * Where each owner object lives. `shared` is false for all of them in 1.6;
 * `inExport` records how the workspace export carries it.
 */
export const OBJECT_HOMES = Object.freeze({
  goal:             Object.freeze({ noun: 'goal', shared: false, inExport: 'database' }),
  note:             Object.freeze({ noun: 'note', shared: false, inExport: 'database' }),
  task:             Object.freeze({ noun: 'task', shared: false, inExport: 'database' }),
  journal:          Object.freeze({ noun: 'Journal', shared: false, inExport: 'database' }),
  'release-window': Object.freeze({ noun: 'release window', shared: false, inExport: 'database' }),
  'hidden-span':    Object.freeze({ noun: 'hidden span', shared: false, inExport: 'database' }),
  'saved-question': Object.freeze({ noun: 'saved question', shared: false, inExport: 'database' }),
  pin:              Object.freeze({ noun: 'pin', shared: false, inExport: 'board' }),
  'today-layout':   Object.freeze({ noun: 'Today layout', shared: false, inExport: 'board' }),
});

// The two generic scopes of the older passport.js chip
// (`whereThisLives('local' | 'shared')`), so that chip can delegate here and
// the app keeps ONE "where this lives" (fix round 2026-09-25 w1e). Not owner
// objects: no export claim, because the caller did not say what the thing is.
const GENERIC_SCOPES = Object.freeze({
  local:  Object.freeze({ noun: 'item', shared: false, inExport: null }),
  shared: Object.freeze({ noun: 'item', shared: true, inExport: null }),
});

const LOCAL = 'On this Mac';
const LOCAL_LONG = 'On this Mac · not shared with your team';
const SHARED = 'Shared with your team';
const IN_EXPORT = 'In your export';

function _home(kind) {
  return OBJECT_HOMES[kind] || GENERIC_SCOPES[kind] || null;
}

/**
 * whereThisLivesWords(kind, { shared }) → the full sentence, e.g.
 *   "On this Mac · not shared with your team · In your export".
 * An unknown kind still gets the local sentence (never a claim of sharing).
 */
export function whereThisLivesWords(kind, { shared = null } = {}) {
  const home = _home(kind);
  const isShared = shared === true || (shared === null && home && home.shared === true);
  const parts = [isShared ? SHARED : LOCAL_LONG];
  if (home && home.inExport) parts.push(IN_EXPORT);
  return parts.join(' · ');
}

/** The spoken form: "Stored on this Mac, not shared with your team. Included in your workspace export." */
export function whereThisLivesSentence(kind, { shared = null } = {}) {
  const home = _home(kind);
  const isShared = shared === true || (shared === null && home && home.shared === true);
  const where = isShared ? 'Shared with your team.' : 'Stored on this Mac, not shared with your team.';
  if (!home || !home.inExport) return where;
  const how = home.inExport === 'board'
    ? 'Included in your workspace export (with the Today layout).'
    : 'Included in your workspace export.';
  return `${where} ${how}`;
}

const GLYPH_LOCAL = '<svg class="wtl__g" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"'
  + ' stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<rect x="1.5" y="2" width="9" height="6.2" rx="1.1"/><path d="M4.2 10.4h3.6M6 8.2v2.2"/></svg>';
const GLYPH_SHARED = '<svg class="wtl__g" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"'
  + ' stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<circle cx="4.1" cy="4.2" r="1.7"/><circle cx="8.3" cy="4.9" r="1.4"/>'
  + '<path d="M1.3 10c.4-1.8 1.5-2.8 2.8-2.8s2.4 1 2.8 2.8M7.4 7.6c1.5-.3 2.9.6 3.3 2.2"/></svg>';

/**
 * whereThisLives(kind, { shared, short, exportNote }) → the caption chip.
 *   short:      "On this Mac" only (the rest rides in title + aria-label)
 *   exportNote: false drops "· In your export" from the visible words
 */
export function whereThisLives(kind, { shared = null, short = false, exportNote = true } = {}) {
  const home = _home(kind);
  const isShared = shared === true || (shared === null && home && home.shared === true);
  const sentence = whereThisLivesSentence(kind, { shared });
  let words;
  if (short) words = isShared ? SHARED : LOCAL;
  else {
    const parts = [isShared ? SHARED : LOCAL_LONG];
    if (exportNote && home && home.inExport) parts.push(IN_EXPORT);
    words = parts.join(' · ');
  }
  return '<span class="wtl" data-where="' + (isShared ? 'shared' : 'local') + '"'
    + ' role="note" aria-label="' + escapeHtml(sentence) + '" title="' + escapeHtml(sentence) + '">'
    + (isShared ? GLYPH_SHARED : GLYPH_LOCAL)
    + '<span class="wtl__w" aria-hidden="true">' + escapeHtml(words) + '</span></span>';
}
