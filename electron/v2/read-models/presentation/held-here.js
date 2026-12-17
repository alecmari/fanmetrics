'use strict';

// presentation/held-here.js — the "stays on this Mac" line (1.9 Plan F,
// task 1).
//
// Comments, events and journal notes never travel between Macs (LOCAL_ONLY in
// electron/v2/sync/edition-tables.js), so a figure built from them shows only
// what this Mac holds. Every Plan F read model that reads one of them returns
// heldHere(tablesItRead), so a screen can say so.
//
// heldHere(tables) -> { thisMacOnly, tables, text }
//   thisMacOnly  true when any table read stays on this Mac
//   tables       the list as given
//   text         the sentence a screen shows, or null

const { classify } = require('../../sync/edition-tables');

const TEXT = 'Comments, events and notes stay on this Mac, so this shows what this Mac holds.';

// Classified by edition-tables (Task 3 adds it there); named here as well so
// the line holds even if that entry is ever missing.
const ALSO_LOCAL = new Set(['place_name_answers']);

function _isLocal(table) {
  const t = typeof table === 'string' ? table : '';
  return ALSO_LOCAL.has(t) || classify(t) === 'LOCAL_ONLY';
}

function heldHere(tables) {
  const list = Array.isArray(tables) ? tables.slice() : [];
  const thisMacOnly = list.some(_isLocal);
  return { thisMacOnly, tables: list, text: thisMacOnly ? TEXT : null };
}

module.exports = { heldHere, HELD_HERE_TEXT: TEXT };
