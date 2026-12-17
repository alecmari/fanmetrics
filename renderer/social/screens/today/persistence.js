// screens/today/persistence.js — the board's four localStorage keys (U-20, W8).
//
// PORTED FROM TODAY-REFINED.html:6243-6244, 6460, 6569-6625, 5783.
//
// THE SEPARATION IS LOAD-BEARING, and the artifact says why in one sentence:
//
//   today.boards.v1      { v:1, seq, chrome, chromeBy:{wsId:chrome},
//                          boards:{ wsId:[{iid,tpl,size,cfg}] }, mig:[] }
//   today.workspace.v1   the active workspace id, DELIBERATELY ITS OWN KEY
//                        "so a corrupt or cleared board never takes the
//                         selection with it and vice versa."
//   today.tasks.v1.<ws>  the tasks widget's checklist, per workspace. DEVICE-
//                        LOCAL BY DESIGN — it has no read model and that is a
//                        designed property, not a gap (port map, U-20 Data
//                        source line).
//   today.layout.v2      LEGACY. Read exactly ONCE, never written, NEVER
//                        DELETED — "it is the owner's own arrangement; a
//                        migration that also destroys its source is a
//                        migration you cannot check."
//
// Every read and every write is try/caught: on quota, private mode, or a
// missing `localStorage` the board still works, it just will not persist. A
// throw here would take the whole screen down for a storage problem.
//
// No DOM beyond `localStorage`, no `await`, no `window.api`, no wall clock.

export const LEGACY_LS_KEY = 'today.layout.v2';
export const BOARDS_KEY = 'today.boards.v1';
export const WS_KEY = 'today.workspace.v1';
export const TASK_KEY_BASE = 'today.tasks.v1.';

/* THE LAYOUT VERSION — separate from the storage-format `v` above, on purpose.
 * `v` is checked for EQUALITY by readBoardsRecord, so bumping it would make
 * every existing record unreadable and silently reset every owner's board.
 * `lv` records which STOCK ARRANGEMENT a board was written against, so a
 * one-time reorder can find the boards that predate it without touching the
 * format. See screens/today/migration.js's migrateBoardLayout for what it
 * gates. */
// 2026-09-27 optimize-16 today: bumped 1 → 2. Version 2 adds the cut-widget
// strip (migration.js CUT_WIDGET_TPLS) — the owner approved dropping
// collector-health/digest/notify-findings/movement/team-integrity from Today
// (their content now lives in the brief sections above the board), and that
// has to reach every STORED board, not just new ones, the same way the F-10
// reorder did. A record already stamped at lv 1 (reordered, pre-cut) still
// needs this pass, so it is a real version bump rather than folded silently
// into the same number.
// 2026-09-27 optimize-16 widgets: 2 → 3. Version 3 maps streaming-snapshot /
// top-movers / quiet-gainers → streams, countdown / pinned-release → release,
// latest-posts / pinned-post → posts (duplicates merged into one), and leaves
// every unmapped widget exactly where it was (migration.js mapToKinds).
// 2026-09-30 optimize-16 cleanup: 4 -> 5. Version 5 strips the six more
// widgets whose templates were deleted (migration.js CUT_WIDGET_TPLS_V5).
// 1.9 Plan D, Today Task 12: 5 -> 6. Version 6 puts the eight desk tiles in
// front of every stored board, once (migration.js insertDeskTiles). `v`
// stays 1.
export const BOARD_LAYOUT_VERSION = 6;

export const CHROMES = Object.freeze(['hairline', 'bare', 'tinted']);
export const DEFAULT_CHROME = 'hairline';

function store() {
  try {
    const ls = globalThis.localStorage;
    return (ls && typeof ls.getItem === 'function') ? ls : null;
  } catch (_) { return null; }
}

function readRaw(key) {
  const ls = store();
  if (!ls) return null;
  try { return ls.getItem(key); } catch (_) { return null; }
}

function writeRaw(key, value) {
  const ls = store();
  if (!ls) return false;
  try { ls.setItem(key, value); return true; } catch (_) { return false; }
}

function parse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

// ── the boards record ───────────────────────────────────────────────────────

/**
 * emptyBoardsRecord() — the shape every other function in this module assumes.
 * Never `null`, so no caller has to guard for one.
 */
export function emptyBoardsRecord() {
  // `v` is the STORAGE FORMAT version and is checked for equality on read, so
  // it may not move without a reader that accepts both. `lv` is the LAYOUT
  // version — which stock arrangement a board was written against — and is a
  // separate number for exactly that reason. A fresh record is already at the
  // current layout; there is nothing to migrate forward.
  return { v: 1, lv: BOARD_LAYOUT_VERSION, seq: 0, chrome: DEFAULT_CHROME, chromeBy: {}, boards: {}, mig: [] };
}

/**
 * readBoardsRecord() → a validated record, or `null` when nothing this build
 * recognises is stored. Every field is validated; a malformed record degrades
 * to `null` (and the caller falls through to the default) rather than throwing.
 */
export function readBoardsRecord() {
  const p = parse(readRaw(BOARDS_KEY));
  if (!p || typeof p !== 'object' || p.v !== 1 || !p.boards || typeof p.boards !== 'object' || Array.isArray(p.boards)) return null;
  return {
    v: 1,
    // Absent, or anything that is not a finite number, means "written before
    // layout versions existed" — which is precisely the population the
    // collector-first reorder is for. 0 is the honest reading of a record that
    // never carried the field.
    lv: (typeof p.lv === 'number' && Number.isFinite(p.lv) && p.lv > 0) ? Math.floor(p.lv) : 0,
    chrome: CHROMES.indexOf(p.chrome) >= 0 ? p.chrome : DEFAULT_CHROME,
    chromeBy: (p.chromeBy && typeof p.chromeBy === 'object') ? { ...p.chromeBy } : {},
    seq: (typeof p.seq === 'number' && Number.isFinite(p.seq) && p.seq > 0) ? Math.floor(p.seq) : 0,
    boards: p.boards,
    mig: Array.isArray(p.mig) ? p.mig.slice() : [],
  };
}

/**
 * boardsKeyHeld() → true when something is stored under the boards key, read
 * or not. A read that throws counts as held: this build cannot tell what is
 * there, so it must not write over it (1.9 Plan D, Today T11). With
 * `readBoardsRecord()` returning null this is the "stored but unreadable"
 * case: the default board is shown, the stored value is left byte for byte,
 * and only a person's own change to a board replaces it.
 */
export function boardsKeyHeld() {
  const ls = store();
  if (!ls) return false;
  try { return ls.getItem(BOARDS_KEY) !== null; } catch (_) { return true; }
}

export const UNREADABLE_BOARDS_SENTENCE = 'Your saved Today boards could not be read, so the default board is showing. '
  + 'They are kept exactly as they are. Changing a board will replace them.';

/** persistBoards(record) → true when it actually reached storage. */
export function persistBoards(record) {
  if (!record) return false;
  return writeRaw(BOARDS_KEY, JSON.stringify({
    v: 1,
    lv: (typeof record.lv === 'number' && Number.isFinite(record.lv)) ? record.lv : 0,
    seq: record.seq || 0,
    chrome: CHROMES.indexOf(record.chrome) >= 0 ? record.chrome : DEFAULT_CHROME,
    chromeBy: record.chromeBy || {},
    boards: record.boards || {},
    mig: record.mig || [],
  }));
}

/**
 * readLegacyBoard() → the raw pre-workspace record, parsed, or `null`.
 * READ ONLY. Nothing in this module ever writes or removes `today.layout.v2`.
 * `{ parsed: null, present: true }` is a real, distinct answer: the key exists
 * but does not parse, and the caller must WARN rather than silently ignore it.
 */
export function readLegacyBoard() {
  const raw = readRaw(LEGACY_LS_KEY);
  if (raw == null) return { present: false, parsed: null };
  return { present: true, parsed: parse(raw) };
}

// ── the active workspace id (its own key, W8) ───────────────────────────────

export function readWorkspaceId() {
  const raw = readRaw(WS_KEY);
  return typeof raw === 'string' && raw ? raw : null;
}

export function saveWorkspaceId(id) {
  if (!id || typeof id !== 'string') return false;
  return writeRaw(WS_KEY, id);
}

// ── tasks: device-local by design, per workspace ───────────────────────────
//
// `tasks` is the ONE widget on this board that reports nothing. It has no read
// model and needs none — the words are the owner's own, typed on this device.
// That is why its template carries `stamp: ''`: stamping user-typed words
// "as of 2026-08-13" would claim a capture provenance it explicitly does not
// have.

export function taskKey(wsId) { return TASK_KEY_BASE + String(wsId || ''); }

export function readTasks(wsId) {
  const p = parse(readRaw(taskKey(wsId)));
  if (!Array.isArray(p)) return [];
  return p
    .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && typeof t.text === 'string')
    .map((t) => ({ id: t.id, text: t.text, done: t.done === true }));
}

export function saveTasks(wsId, tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  return writeRaw(taskKey(wsId), JSON.stringify(
    list.map((t) => ({ id: t.id, text: t.text, done: t.done === true })),
  ));
}
