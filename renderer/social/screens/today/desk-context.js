// screens/today/desk-context.js — the facts a desk tile reads at render time
// (1.9 Plan D, Today Task 4).
//
// A widget's `render(cfg, item, data)` receives no ctx, so the page render
// (view.js renderTodayBoardPage) and the route load (index.js) hand the desk
// tiles what they need here: the shell's chosen artist (`activeArtistId`,
// null for All artists), the reader/writer role, the scope and per-chart
// windows, and the composed brief VM the capture and Needs you tiles draw.
//
// DESK_SOURCE_CARDS is the one Map of the desk tiles' source cards. It is
// handed to the popover context by reference (handlers.js popContextFor), so
// a card a tile registers on a settle patch is found when its trigger is
// pressed, with no second setPopoverContext call.
//
// No DOM, no window.api.

let CTX = Object.freeze({ scope: null, chartWindows: null, activeArtistId: null, collectRole: 'writer', brief: undefined });

const DESK_SOURCE_CARDS = new Map();

/** setDeskContext(patch) — merges the given keys into the desk context. */
export function setDeskContext(patch = {}) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const next = { ...CTX };
  for (const k of ['scope', 'chartWindows', 'activeArtistId', 'collectRole', 'brief']) {
    if (Object.prototype.hasOwnProperty.call(p, k)) next[k] = p[k];
  }
  next.collectRole = next.collectRole === 'reader' ? 'reader' : 'writer';
  next.activeArtistId = typeof next.activeArtistId === 'string' && next.activeArtistId !== '' ? next.activeArtistId : null;
  CTX = Object.freeze(next);
  return CTX;
}

/** deskContext() -> the frozen desk context. */
export function deskContext() { return CTX; }

/** deskSourceCards() -> the live Map of desk source cards (id -> sourceCard options). */
export function deskSourceCards() { return DESK_SOURCE_CARDS; }

/** setDeskSourceCard(id, card) — registers (or, with a null card, drops) one card. */
export function setDeskSourceCard(id, card) {
  if (id == null) return;
  if (card) DESK_SOURCE_CARDS.set(String(id), card);
  else DESK_SOURCE_CARDS.delete(String(id));
}

/** Test seam. */
export function resetDeskContextForTest() {
  CTX = Object.freeze({ scope: null, chartWindows: null, activeArtistId: null, collectRole: 'writer', brief: undefined });
  DESK_SOURCE_CARDS.clear();
}
