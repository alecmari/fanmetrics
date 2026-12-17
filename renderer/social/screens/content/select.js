// screens/content/select.js — 1.9 Plan D, Content Task 9: the selection set
// and its bar (select posts, then G groups them).
//
// The selection is a set of CARD ids (a card's `data-i`: the first upload of
// its post) kept on the screen state as `contentSelected` (a Set; nothing is
// stored). A card is selected with its toggle (a click; the toggle is out of
// the Tab order) or with X on the focused card (handlers.js). G with two or
// more selected posts groups every upload they hold (merge, source manual).
// G with exactly one selected MANUAL group ungroups it (the post page's own
// ungroup and Undo; C10 ride). Any other single post (a plain upload, or a
// group the app made by itself) asks for a second; G then writes nothing.
//
// MADE BY HAND (C11 fix wave, review C-1): a merge writes over an upload's
// override row in place, and no call can bring the old row back. So when two
// or more posts are selected and any upload they hold is already grouped or
// split by hand (a live override: a manual group, or a `solo:` split), G and
// the bar write nothing: the bar says "Ungroup the grouped post first" and G
// says why once.
//
// ONE WRITE AT A TIME (C10 ride): while a group or ungroup from the bar or G
// waits for its answer, the bar's action is drawn off but focusable
// (aria-disabled, its words say it is working) and handlers.js takes no
// second write. The flag lives here, in memory only, never stored.
//
// THE BAR sits under the field, above the grid. Its first span is the ONE
// polite live region that says the count ("2 selected"); it is drawn empty
// when nothing is selected, so the first count is a change to a node already
// in the page and is announced (handlers.js rerender carries the node across
// redraws). The list's own count keeps its own region; nothing else here is
// live. A reader Mac (no regroup) draws no bar and no toggle.
//
// PURE: strings and sets, plus the one in-memory busy flag.
import { escapeHtml } from '../../lib.js';
import { button } from '../../components/kit/button.js';

export const SELECT_STATUS_ID = 'content-select-status';

/** selectedSet(ctx) -> the selected card ids as a Set of numbers (never null). */
export function selectedSet(ctx) {
  const s = ctx && ctx.contentSelected;
  if (s instanceof Set) return new Set([...s].map(Number).filter((n) => Number.isInteger(n) && n > 0));
  if (Array.isArray(s)) return new Set(s.map(Number).filter((n) => Number.isInteger(n) && n > 0));
  return new Set();
}

/** toggled(set, id) -> a new Set with `id` added or taken out. */
export function toggled(set, id) {
  const next = new Set(set);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

/**
 * selectionPlan(groups, selected) -> { cards, postIds, handMade }
 * The selected posts that are in view (a card id no longer drawn is left out)
 * and every upload id they hold, each once, smallest first. `handMade` is
 * true when any of those uploads already sits under a live override made by
 * hand (its row carries a group id: a manual group or a `solo:` split);
 * `handSplit` when one of them is a split (CONTENT-WB M-9: a split has no
 * Ungroup, so the bar does not ask for one).
 */
export function selectionPlan(groups, selected) {
  const sel = selected instanceof Set ? selected : new Set();
  const cards = (Array.isArray(groups) ? groups : []).filter((g) => g && g.first && sel.has(Number(g.first.postId)));
  const postIds = [];
  const seen = new Set();
  let handMade = false;
  let handSplit = false;
  for (const g of cards) {
    for (const u of g.uploads || []) {
      if (u && u.groupId) handMade = true;
      if (u && typeof u.groupId === 'string' && u.groupId.startsWith('solo:')) handSplit = true;
      const id = Number(u.postId);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      postIds.push(id);
    }
  }
  postIds.sort((a, b) => a - b);
  return { cards, postIds, handMade, handSplit };
}

/**
 * handMadeIn(uploads, ids, freeIds) -> true unless every id is known to sit
 * under no override made by hand. An id found in `uploads` (the rows read)
 * counts by its own group id; an id not found there counts as free only when
 * `freeIds` (uploads a read answered as having no override) holds it. An id
 * known nowhere counts as made by hand: an Undo is offered only when it can
 * put back exactly what was there.
 */
export function handMadeIn(uploads, ids, freeIds = null) {
  const byId = new Map();
  for (const u of Array.isArray(uploads) ? uploads : []) {
    if (u && u.postId != null) byId.set(Number(u.postId), u);
  }
  const free = freeIds instanceof Set ? freeIds : new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = Number(raw);
    const u = byId.get(id);
    if (u) { if (u.groupId) return true; continue; }
    if (!free.has(id)) return true;
  }
  return false;
}

/**
 * ungroupRestorable(uploads, ids) -> true when post-groups:restore can put
 * back exactly what an ungroup of `ids` sets aside (CONTENT-LL item 1): every
 * id is a row read, each sits under a live group made by hand (not a split),
 * and all of them share that one group. Anything else: the ungroup asks first
 * and offers no Undo.
 */
export function ungroupRestorable(uploads, ids) {
  const byId = new Map();
  for (const u of Array.isArray(uploads) ? uploads : []) {
    if (u && u.postId != null) byId.set(Number(u.postId), u);
  }
  const list = Array.isArray(ids) ? ids : [];
  if (list.length < 2) return false;
  let gid = null;
  for (const raw of list) {
    const u = byId.get(Number(raw));
    const g = u && typeof u.groupId === 'string' ? u.groupId : '';
    if (!g || g.startsWith('solo:')) return false;
    if (gid == null) gid = g;
    else if (g !== gid) return false;
  }
  return true;
}

/**
 * keepShown(selected, shownGroups) -> the selection with every card id that
 * is not drawn now taken out (CONTENT-LL item 2): the selection only ever
 * holds posts on screen, so the bar's count is the count G acts on.
 */
export function keepShown(selected, shownGroups) {
  const sel = selected instanceof Set ? selected : new Set();
  const on = new Set((Array.isArray(shownGroups) ? shownGroups : [])
    .filter((g) => g && g.first).map((g) => Number(g.first.postId)));
  return new Set([...sel].filter((id) => on.has(id)));
}

/** canGroupSelection(plan) -> true when G would write (two or more posts, none made by hand). */
export function canGroupSelection(plan) {
  return !!plan && plan.cards.length >= 2 && plan.postIds.length >= 2 && !plan.handMade;
}

/** canUngroupSelection(plan) -> true when G would ungroup: exactly one selected manual group. */
export function canUngroupSelection(plan) {
  return !!plan && plan.cards.length === 1 && plan.cards[0].basis === 'manual' && plan.postIds.length >= 2;
}

/**
 * selectionMode(plan) -> 'group' | 'ungroup' | 'blocked' | 'ask' | 'none':
 * what G will do. 'blocked': two or more posts, one of them already grouped
 * or split by hand; G writes nothing and says why.
 */
export function selectionMode(plan) {
  if (!plan || !plan.cards.length) return 'none';
  if (canGroupSelection(plan)) return 'group';
  if (plan.cards.length >= 2 && plan.postIds.length >= 2 && plan.handMade) return 'blocked';
  if (canUngroupSelection(plan)) return 'ungroup';
  return 'ask';
}

let _busy = null; // 'group' | 'ungroup' while the bar's or G's write waits

/** selectBusy() -> the write in flight from the bar or G ('group' | 'ungroup'), else null. */
export function selectBusy() { return _busy; }

/** setSelectBusy(kind) — handlers.js marks the write in flight (null when answered). */
export function setSelectBusy(kind) { _busy = kind === 'group' || kind === 'ungroup' ? kind : null; }

const SEP = '<span class="ctnt-selbar__sep" aria-hidden="true"> · </span>';

/**
 * selectBar(plan) -> the bar's markup. Words follow what G will do (S8):
 * "2 selected · Group (G) · Clear (Esc)"; one manual group: "1 group
 * selected · Ungroup (G) · Clear (Esc)"; any other one: "1 selected · Select
 * two or more to group · Clear (Esc)"; two or more with one grouped or split
 * by hand: "2 selected · Ungroup the grouped post first · Clear (Esc)"; nothing selected: the empty live
 * region and the quiet "X selects" hint (shown while a card has focus).
 * While the bar's or G's write waits, its action says so ("Grouping…",
 * "Ungrouping…") and is off but stays in the Tab order (aria-disabled).
 */
export function selectBar(plan) {
  const n = plan ? plan.cards.length : 0;
  const mode = selectionMode(plan);
  const words = mode === 'ungroup' ? '1 group selected' : `${n} selected`;
  const status = `<span class="ctnt-selbar__count" id="${SELECT_STATUS_ID}" aria-live="polite" aria-atomic="true">${n ? escapeHtml(words) : ''}</span>`;
  const hint = '<span class="ctnt-selbar__hint">X selects</span>';
  if (!n) return `<div class="ctnt-selbar is-empty" data-select-bar>${status}${hint}</div>`;
  let what = mode === 'blocked'
    ? `<span class="ctnt-selbar__ask">${plan.handSplit ? 'One was split by hand, so these can’t be grouped' : 'Ungroup the grouped post first'}</span>`
    : '<span class="ctnt-selbar__ask">Select two or more to group</span>';
  if (mode === 'group' || mode === 'ungroup') {
    const ung = mode === 'ungroup';
    const busy = _busy != null;
    what = button({
      label: busy ? (_busy === 'ungroup' ? 'Ungrouping…' : 'Grouping…') : (ung ? 'Ungroup (G)' : 'Group (G)'),
      kind: 'primary',
      size: 'sm',
      action: ung ? 'content-ungroup-selected' : 'content-group-selected',
      disabled: busy,
      offFocusable: true,
      dataAttrs: { 'select-act': ung ? 'ungroup' : 'group' },
    });
  }
  const clear = button({ label: 'Clear (Esc)', kind: 'quiet', size: 'sm', action: 'content-select-clear' });
  return `<div class="ctnt-selbar" data-select-bar>${status}${SEP}${what}${SEP}${clear}${SEP.replace('class="ctnt-selbar__sep"', 'class="ctnt-selbar__sep ctnt-selbar__hint"')}${hint}</div>`;
}
