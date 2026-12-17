// screens/content/rail.js — U-30: THE DRILL-DOWN RAIL. Three levels, in the
// pane, not over it.
//
// CONTRACT: CONTENT-CALENDAR.html:596-605 (the design rationale), :1902-1909
// (the same rationale restated above the code), :1916-1925 (railBack /
// railNoteHTML), :2114-2196 (the dispatcher, focus movement, railStepBack),
// :2198-2232 (pruneDetail — ONE funnel for every open detail, the dormant
// view's included), :2215/2222/2227 (the three .railnote sentences).
//
// The artifact records WHY the modal day-drawer was replaced, and the reason
// is the whole design:
//
//     "A day used to open a drawer over a backdrop, which hid the month you
//      were reading and could not survive a filter change. The right rail now
//      holds three levels instead: the month (1), one day's posts (2), one
//      post (3). The grid stays visible the whole way down, and every level
//      re-renders against the shared predicate, so a filter change can never
//      leave a stale answer on screen."
//
// Nothing here is modal. Nothing traps focus. Escape walks back exactly one
// rung.
//
// LEVEL OWNERSHIP. This file is the HOST. Level 3 is screens/content/
// post-detail.js — ONE builder, both hosts. Levels 1 and 2 are the view
// units' own bodies (U-31 Posts, U-32 Table, U-33 Calendar) and register
// themselves here at import time, the same self-register-at-import shape
// core/islands.js already establishes in this tree. A level with no
// registered renderer draws the SHARED typed-absent state naming which one is
// missing — never a blank pane, and never a fabricated summary.
//
// Pure string rendering + pure state transitions. No DOM read, no await, no
// window.api, no wall clock. The focus MOVE is a selector this module
// returns; the handler performs it after the paint.

import { escapeHtml } from '../../lib.js';
import { card } from '../../components/kit/tray.js';
import { banner } from '../../components/kit/banner.js';
import { renderRailPost, railBack, monthLabel } from './post-detail.js';

export { railBack };

export function initContentRail() {
  return {
    // 1 month · 2 day · 3 post (calendar). The table's rail is level 1 (the
    // result summary) or level 3 (a row), and has no level 2.
    level: 1,
    day: null,
    post: null,
    tblPost: null,
    // A note per HOST, not one shared string: a level pruned in a DORMANT
    // view must announce itself when you arrive at that view, not hijack the
    // other one.
    notes: { table: null, calendar: null, posts: null },
    // Where focus goes when a level is closed — the control that opened it.
    retDay: null,
    retPost: null,
  };
}

// ---------------------------------------------------------------------------
// The level registry. `registerRailLevel('calendar', 1, fn)` etc.
// fn(ctxObj) -> HTML string, where ctxObj is { fs, vm, rail, ctx }.
// ---------------------------------------------------------------------------

const _levels = new Map();
const _key = (view, level) => `${view}::${level}`;

export function registerRailLevel(view, level, fn) {
  if (!view || typeof fn !== 'function') return false;
  _levels.set(_key(view, level), fn);
  return true;
}

export function hasRailLevel(view, level) {
  return _levels.has(_key(view, level));
}

export function _clearRailLevelsForTesting() {
  _levels.clear();
}

// ---------------------------------------------------------------------------
// The rail note. Consumed on read — the artifact clears S.notes[host] as it
// renders it, so a note announces once and does not follow the reader down.
// Pure: returns the HTML and the NEXT rail rather than mutating in place.
// ---------------------------------------------------------------------------

// The consume happens ONCE, at the state↔ctx seam (screens/content/index.js's
// render lambda), NOT inside the render below: the artifact clears S.notes as
// it paints, so the clear has to reach the store. Consuming inside a view
// would hand the caller a cleared rail it has nowhere to put — the note would
// then repeat on every subsequent render until the reader made an unrelated
// gesture, which is the opposite of "announce once".
export function railHostOf(view) {
  return view === 'calendar' ? 'calendar' : (view === 'table' ? 'table' : 'posts');
}

export function consumeRailNote(rail, host) {
  const note = rail && rail.notes ? rail.notes[host] : null;
  if (!note) return { html: '', rail };
  return {
    html: `<div class="railnote" role="status">${escapeHtml(note)}</div>`,
    rail: { ...rail, notes: { ...rail.notes, [host]: null } },
  };
}

// ---------------------------------------------------------------------------
// ONE FUNNEL FOR EVERY OPEN DETAIL — the dormant view's included.
//
// The artifact's own note: a table row detail or a calendar day/post left
// open in a view you were NOT looking at used to survive filters that
// excluded it and was still on screen when you switched back. Every stored
// detail id is validated HERE, with no per-view branches, on every predicate
// mutation and again before any view paints.
// ---------------------------------------------------------------------------

// `passTbl` is the TABLE's own composed predicate (filters.js's passTable:
// passPost && passTh && passMeta) — the artifact validates the open row
// against all three (:2213), because a row can leave the result by the
// threshold or the no-figures toggle without leaving the universe. It is
// supplied by the caller rather than imported here so this funnel stays a
// pure transition over predicates it is handed; it falls back to `passPost`
// only so a caller that has not composed one cannot crash the dispatcher.
export function pruneRailDetail(rail, fs, vm, passPost, winDef, passTbl) {
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  const byId = (id) => (id == null ? null : posts.find((p) => p.id === id) || null);
  const passRow = typeof passTbl === 'function' ? passTbl : passPost;
  let next = { ...rail, notes: { ...rail.notes } };

  if (next.tblPost != null) {
    const p = byId(next.tblPost);
    if (!p || !passRow(fs, vm, p)) {
      next.tblPost = null;
      next.notes.table = 'That post is no longer in this result under the current filter.';
    }
  }
  if (next.post != null) {
    const p = byId(next.post);
    if (!p || !passPost(fs, vm, p)) {
      next.post = null;
      next.notes.calendar = 'That post is no longer in view under the current filter.';
    }
  }
  if (next.day) {
    const w = winDef(fs, vm);
    if (w && w.from && next.day < w.from) {
      next.day = null;
      next.post = null;
      next.notes.calendar = `That day is outside the ${w.lab} window.`;
    }
  }
  // No level may outlive the state it is made of.
  if (next.level === 3 && next.post == null) next.level = next.day ? 2 : 1;
  if (next.level === 2 && !next.day) next.level = 1;
  return next;
}

// ---------------------------------------------------------------------------
// Descent + ascent. Each returns the NEXT rail plus the selector focus should
// land on. Descending moves focus to the new level's Back control; ascending
// returns it to the control that opened the level (the table row, the day
// cell, or the day's post row). Only USER gestures move focus — a filter
// change that prunes an open level must never yank the caret out of the
// toolbar chip being clicked.
// ---------------------------------------------------------------------------

// The Back control is the kit button (Task 12a); found by its action.
export const RAIL_TOP_FOCUS = '#content-side [data-action="rback"]';

export function openRailDay(rail, day) {
  return {
    rail: {
      ...rail,
      day,
      post: null,
      level: 2,
      retDay: `#content-calgrid .cell[data-d="${day}"]`,
    },
    focus: RAIL_TOP_FOCUS,
  };
}

export function openRailPost(rail, id) {
  return {
    rail: {
      ...rail,
      post: id,
      level: 3,
      retPost: `#content-side .l2row[data-i="${id}"]`,
    },
    focus: RAIL_TOP_FOCUS,
  };
}

export function openTableRow(rail, id) {
  return {
    rail: {
      ...rail,
      tblPost: id,
      retPost: `#content-ptable tbody tr[data-i="${id}"]`,
    },
    focus: RAIL_TOP_FOCUS,
  };
}

// Escape and the ← button walk the SAME ladder, one rung at a time.
// Returns { changed, rail, focus }.
export function railStepBack(rail, view) {
  if (view === 'table') {
    if (rail.tblPost == null) return { changed: false, rail, focus: null };
    return { changed: true, rail: { ...rail, tblPost: null }, focus: rail.retPost };
  }
  if (view !== 'calendar') return { changed: false, rail, focus: null };
  if (rail.level === 3) {
    return { changed: true, rail: { ...rail, level: 2, post: null }, focus: rail.retPost };
  }
  if (rail.level === 2) {
    return { changed: true, rail: { ...rail, level: 1, day: null }, focus: rail.retDay };
  }
  return { changed: false, rail, focus: null };
}

// ---------------------------------------------------------------------------
// The rail dispatcher — which level, in which host. PURE: the pending note's
// HTML is handed in already-consumed (see consumeRailNote above), so this
// returns a string and writes nothing.
// ---------------------------------------------------------------------------

// Task 12a: a level with no renderer says so in one kit banner line.
function _missingLevel(view, level) {
  const what = level === 1
    ? `the ${view} summary`
    : (level === 2 ? 'the day list' : 'the post detail');
  return banner({ tone: 'broken', text: `This rail cannot draw ${what}. This is a drawing gap in the app, not missing data.` });
}

// Task 12a: the host frame is the kit card (K16). The levels are drawn inside
// it as they were; the rail keeps its width, its levels, Enter and Esc.
export function renderContentRail(fs, vm, rail, ctx, noteHtml) {
  return card({ body: _railLevel(fs, vm, rail, ctx, noteHtml), cls: 'ctnt-railcard' });
}

function _railLevel(fs, vm, rail, ctx, noteHtml) {
  const view = fs.view;
  const note = noteHtml || '';
  const next = rail;
  const posts = (vm && Array.isArray(vm.posts)) ? vm.posts : [];
  const byId = (id) => (id == null ? null : posts.find((p) => p.id === id) || null);
  const arg = { fs, vm, rail: next, ctx, note };

  if (view === 'table') {
    const open = byId(next.tblPost);
    if (open) return renderRailPost(open, vm, 'All posts', 'Back to the result summary', note, ctx);
    const fn = _levels.get(_key('table', 1));
    return note + (fn ? fn(arg) : _missingLevel('table', 1));
  }

  if (view === 'calendar') {
    if (next.level === 3) {
      const open = byId(next.post);
      if (open) {
        const back = next.day ? monthDayLabel(next.day) : 'the month';
        return renderRailPost(open, vm, back, `Back to ${back}`, note, ctx);
      }
    }
    if (next.level === 2 && next.day) {
      const fn = _levels.get(_key('calendar', 2));
      return note + (fn ? fn(arg) : _missingLevel('calendar', 2));
    }
    const fn = _levels.get(_key('calendar', 1));
    return note + (fn ? fn(arg) : _missingLevel('calendar', 1));
  }

  const fn = _levels.get(_key('posts', 1));
  return note + (fn ? fn(arg) : _missingLevel('posts', 1));
}

// "Aug 4" — the short day label the calendar's Back control carries.
const MONN = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
export function monthDayLabel(iso) {
  const d = String(iso || '');
  if (d.length < 10) return '';
  return `${MONN[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
}

export { monthLabel };
