// screens/today/workspace.js — which artist's board is open (U-20, M13 ·
// register W1d, owner ruling 2026-08-14). Since 1.9 Plan D Task 3 it draws no
// switch: the shell's menu is the one artist switch.
//
// WHAT A WORKSPACE IS HERE. The artifact hard-codes two — Elias Thorne and Delia
// Marsh — because a mockup has no read model. The port reads the REAL roster
// through `window.api.v2.workspace.load()` (via `adapters/workspace-adapter.js`,
// the one channel already in the contract), so the switcher lists the artists
// this install actually has. A workspace id IS an `accountId`; that is what
// makes every social adapter's scoping honest without a second concept.
//
// W2 SCOPE — what is NOT workspace-scoped, and why. Devices / team-integrity,
// the local capture advisory, the dataset date, and countdown/goal events are
// TENANT/CALENDAR FACTS, not artist facts: they describe this Mac and this
// calendar, not this artist. Everything else scopes.
// **CROSS-ARTIST AGGREGATION IS BANNED (L6).** Nothing in this file, and
// nothing downstream of it, may sum two workspaces together.
//
// W4 — THE SWAP MUST BE REAL. A workspace whose data class is genuinely absent
// shows its own honest absent state; it NEVER shows the other artist's data.
// That is enforced structurally: every adapter read is keyed by the active
// workspace id, so there is no code path on which one artist's rows can reach
// another's card.
//
// No `await`, no `window.api` (the adapter owns that), no wall clock, no DOM.

// ── state ───────────────────────────────────────────────────────────────────

let WORKSPACES = [];
let activeId = null;

function initialOf(ws) {
  if (ws && ws.initials) return String(ws.initials).slice(0, 1).toUpperCase();
  const n = String((ws && ws.name) || '').trim();
  return n ? n.slice(0, 1).toUpperCase() : '·';
}

/**
 * setWorkspaces(artists, preferredId) → the resolved active id.
 *
 * W8 boot rule, verbatim: restore the saved id if it names an EXISTING artist,
 * else the first artist in declared order — and the same fallback applies if an
 * artist is later removed. A saved id pointing at a deleted artist must never
 * strand the board on a workspace that does not exist.
 */
export function setWorkspaces(artists, preferredId) {
  WORKSPACES = (Array.isArray(artists) ? artists : [])
    .filter((a) => a && a.id != null)
    .map((a) => ({
      id: String(a.id),
      name: a.name || 'Untitled artist',
      initial: initialOf(a),
    }));
  const wanted = preferredId != null ? String(preferredId) : null;
  activeId = (wanted && WORKSPACES.some((w) => w.id === wanted))
    ? wanted
    : (WORKSPACES.length ? WORKSPACES[0].id : null);
  return activeId;
}

export function workspaces() { return WORKSPACES.slice(); }
export function activeWorkspaceId() { return activeId; }
export function workspaceById(id) {
  return WORKSPACES.filter((w) => w.id === String(id))[0] || null;
}
export function activeWorkspace() { return workspaceById(activeId); }
export function activeWorkspaceName() {
  const w = activeWorkspace();
  return w ? w.name : '';
}
export function firstWorkspaceId() { return WORKSPACES.length ? WORKSPACES[0].id : null; }

/** setActiveWorkspace(id) → true when the pointer actually moved. */
export function setActiveWorkspace(id) {
  const w = workspaceById(id);
  if (!w || w.id === activeId) return false;
  activeId = w.id;
  return true;
}

export function resetWorkspacesForTest() { WORKSPACES = []; activeId = null; }

// ── the artist switch ──────────────────────────────────────────────────────
//
// 1.9 Plan D Task 3: Today draws no switch of its own. The shell's menu
// (`#wsmenu`, layout/shell.js) is the one place an artist is chosen; its choice
// reaches the board through Today's load (`initBoard({ activeArtistId })`).

/**
 * switchAnnouncement(name, widgetCount, taskCount) → the `say()` line.
 *
 * The artifact's own sentence, verbatim in shape:
 *   "Switched to X. N widgets on this workspace's board, and N tasks."
 */
export function switchAnnouncement(name, widgetCount, taskCount) {
  const w = Number(widgetCount) || 0;
  const t = Number(taskCount) || 0;
  return 'Switched to ' + name + '. ' + w + ' widget' + (w === 1 ? '' : 's')
    + ' on this workspace’s board, and ' + t + ' task' + (t === 1 ? '' : 's') + '.';
}
