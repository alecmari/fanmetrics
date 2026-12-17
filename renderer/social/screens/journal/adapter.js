// screens/journal/adapter.js — the Journal dock's view model and its async
// boundary to window.api.v2.journal.* (migrations 056 + 058).
//
// DESIGN-1.6 §1.7 / §5.11 (unit 1.4, optimize-16 w1a 2026-09-25): the Journal
// is the right Inspector dock and it keeps two kinds of entry, NOTES and
// TASKS, both the owner's own words and never a figure:
//
//   entry { id, accountId, kind: 'note'|'task',
//           scopeType: 'artist'|'release'|'post'|'date', scopeRef, scopeLabel,
//           scopeMissing, body, pinned, createdAt, updatedAt,
//           due: 'YYYY-MM-DD'|null, doneAt: ISO|null,
//           doneAtBasis: 'marked'|'moved'|null, origin, legacyId }
//
// Entries belong to ONE artist (the active one) and are never mixed across
// artists.
//
// WHAT THIS FILE OWNS
//   · the per-artist cache and the three-state read (below);
//   · the list model: open tasks first, then notes by day, then done tasks,
//     under a kind filter and a scope filter (`buildSections`);
//   · the composer model: Note | Task, scope chips prefilled from the screen
//     (Artist · Release · Post · Date), a due day for tasks (`composerModel`);
//   · the doors other screens use: `openJournalFor(scope)`;
//   · the chart marker feed (`journalMarkerNotes`, `loadJournalMarkerFeed`,
//     `peekJournalMarkerFeed`) the chart kernel's markersFor takes as
//     `feeds.notes`;
//   · the ONE-TIME move of the old Today task list (localStorage
//     today.tasks.v1.<artistId>) into journal tasks (`moveTodayTasks`).
//
// WHY loadJournalVM STAYS SYNCHRONOUS. app.js composes the dock inside its
// synchronous render (`loadJournalVM(state)` → `renderJournalPanel(vm)`), so
// this adapter keeps a small per-artist cache and, when the dock is OPEN and
// the cache does not hold the active artist, starts ONE list read and returns
// a 'loading' VM. The read's completion re-renders through ctx._render(). A
// closed dock never reads. Writes re-read the list afterwards, so what the
// dock shows is always what the store holds.
//
// THE READ IS THREE-STATE, and the three are never merged:
//   ready  + entries   — the store answered
//   ready  + []        — the store answered, nothing written yet
//   error              — the store could NOT be read (prints as such, never
//                        as "No notes yet")
//
// Renderer law: adapters own all shaping, views own none. Strings are emitted
// RAW — view.js escapes at the render site.
import { devFlag } from '../../core/dev-switch.js';
import { getPlatformMeta } from '../../lib.js';
import { dayKey, fmtDay, fmtMoment, fmtAgeWords } from '../../lib/passport-format.js';

export const BODY_MAX = 4000;
export const SCOPE_TYPES = Object.freeze(['artist', 'release', 'post', 'date']);
export const KINDS = Object.freeze(['note', 'task']);
export const FILTER_KINDS = Object.freeze(['all', 'note', 'task']);
export const FILTER_SCOPES = Object.freeze(['all', 'artist', 'release', 'post', 'date']);

/* The old Today board's per-Mac task list. MIRRORS
   screens/today/persistence.js's TASK_KEY_BASE (pinned equal by
   tests/opt-w1a-u14-journal-dock.test.js) rather than importing it: the board
   is retired in wave 2 and the Journal must not break when it goes. */
export const TODAY_TASK_KEY_BASE = 'today.tasks.v1.';
/* Where the move keeps a verbatim copy of every list it moved, so nothing the
   owner typed is ever lost even after the old key is cleared. */
export const MOVED_TASKS_KEY_BASE = 'journal.todayTasksMoved.v1.';
export const TODAY_TASKS_ORIGIN = 'today-tasks';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LABEL_MAX = 60;

// ── the per-artist cache ──────────────────────────────────────────────────
// Module-level on purpose: the Journal is a shell zone, not a screen, and the
// shared state object's shape is owned elsewhere. `token` discards a read
// that finished after the artist changed.
const _idle = () => ({ accountId: null, status: 'idle', notes: [], truncated: false, generatedAt: null, error: null });
let _cache = _idle();
let _token = 0;
// The app state object the dock last rendered with. openJournalFor(scope)
// reaches it without every wave-2 screen having to thread ctx through.
let _lastCtx = null;
// Artists whose Today task list this session has already offered to move.
const _moveTried = new Set();

/** Test seam: forget everything the cache holds. */
export function _resetJournalCache() {
  _cache = _idle();
  _token += 1;
  _moveTried.clear();
  _postMenu = _postMenuIdle();
  _postToken += 1;
}

function _api() {
  return (typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.journal)
    ? window.api.v2.journal
    : null;
}

function _storage() {
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch (_) {
    return null;
  }
}

// ── entries ────────────────────────────────────────────────────────────────

const _isOpenTask = (n) => n && n.kind === 'task' && !n.doneAt;

/**
 * sortNotes(entries) — the read model's order, repeated here so a seeded or
 * re-read list is always shown the same way: OPEN TASKS first (due day
 * ascending, undated last, then newest), then everything else pinned first,
 * newest first, then id.
 */
export function sortNotes(notes) {
  return [...(Array.isArray(notes) ? notes : [])].sort((a, b) => {
    const oa = _isOpenTask(a);
    const ob = _isOpenTask(b);
    if (oa !== ob) return oa ? -1 : 1;
    if (oa && ob) {
      const da = a.due || '9999-12-31';
      const db = b.due || '9999-12-31';
      if (da !== db) return da < db ? -1 : 1;
    } else if (!!b.pinned !== !!a.pinned) {
      return b.pinned ? 1 : -1;
    }
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    if (ca !== cb) return ca < cb ? 1 : -1;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
}

/** normalizeNote(raw) → entry | null. Drops anything without an id/body. */
export function normalizeNote(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id || typeof raw.body !== 'string') return null;
  const scopeType = SCOPE_TYPES.includes(raw.scopeType) ? raw.scopeType : 'artist';
  const kind = raw.kind === 'task' ? 'task' : 'note';
  const doneAt = kind === 'task' && raw.doneAt ? String(raw.doneAt) : null;
  return {
    id: String(raw.id),
    accountId: raw.accountId ? String(raw.accountId) : null,
    kind,
    scopeType,
    scopeRef: scopeType === 'artist' || raw.scopeRef == null ? null : String(raw.scopeRef),
    scopeLabel: typeof raw.scopeLabel === 'string' ? raw.scopeLabel : '',
    scopeMissing: raw.scopeMissing === true,
    body: raw.body,
    pinned: raw.pinned === true,
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || raw.createdAt || null,
    due: kind === 'task' && typeof raw.due === 'string' && DATE_RE.test(raw.due) ? raw.due : null,
    doneAt,
    doneAtBasis: doneAt ? (raw.doneAtBasis === 'moved' ? 'moved' : 'marked') : null,
    origin: typeof raw.origin === 'string' ? raw.origin : null,
    legacyId: typeof raw.legacyId === 'string' ? raw.legacyId : null,
  };
}

/**
 * shapeListResult(result) → { read, notes, truncated, generatedAt, error }.
 * `generatedAt` is the read model's own "the read ran" marker: the frozen
 * EMPTY spread carries null, a real (even empty) read carries an ISO stamp.
 */
export function shapeListResult(result) {
  if (!result || typeof result !== 'object' || result.error || !result.generatedAt) {
    return {
      read: false,
      notes: [],
      truncated: false,
      generatedAt: null,
      error: (result && typeof result.error === 'string' && result.error) || 'The Journal could not be read.',
    };
  }
  const rows = Array.isArray(result.notes) ? result.notes : [];
  return {
    read: true,
    notes: sortNotes(rows.map(normalizeNote).filter(Boolean)),
    truncated: result.truncated === true,
    generatedAt: result.generatedAt,
    error: null,
  };
}

/**
 * refreshJournal(ctx) → Promise<void>. Reads the active artist's entries into
 * the cache, then re-renders. After the FIRST good read of an artist in this
 * session it offers that artist's old Today task list to the one-time move
 * (moveTodayTasks) and re-reads if anything moved. Never throws.
 */
export async function refreshJournal(ctx = {}) {
  const accountId = ctx.activeArtistId || null;
  const token = ++_token;
  if (!accountId) {
    _cache = _idle();
    return;
  }
  const keep = _cache.accountId === accountId ? _cache.notes : [];
  _cache = { ..._cache, accountId, status: 'loading', notes: keep, error: null };
  // Yield before anything else: loadJournalVM starts this read from INSIDE a
  // render, so the completion's ctx._render() must never run synchronously
  // within that same render (it would when the API is absent).
  await Promise.resolve();
  const api = _api();
  let shaped;
  if (!api) {
    shaped = shapeListResult(null);
  } else {
    try {
      shaped = shapeListResult(await api.list(accountId, null));
    } catch (_) {
      shaped = shapeListResult(null);
    }
  }
  if (token !== _token) return; // the artist changed while this read was in flight
  _cache = {
    accountId,
    status: shaped.read ? 'ready' : 'error',
    notes: shaped.notes,
    truncated: shaped.truncated,
    generatedAt: shaped.generatedAt,
    error: shaped.error,
  };
  if (shaped.read && api && !_moveTried.has(accountId)) {
    _moveTried.add(accountId);
    const moved = await moveTodayTasks(accountId, { api });
    if (moved.moved > 0 && token === _token) {
      await refreshJournal(ctx);
      return;
    }
  }
  if (typeof ctx._render === 'function') ctx._render();
}

// ── writes (called by handlers.js) — each re-reads the list afterwards ─────

async function _write(ctx, fn) {
  const accountId = ctx.activeArtistId || null;
  const api = _api();
  if (!accountId || !api) return { error: 'The Journal is not available right now.' };
  let res;
  try {
    res = await fn(api, accountId);
  } catch (err) {
    res = { error: (err && err.message) || 'The note could not be saved.' };
  }
  if (!res || res.error || !res.ok) {
    return { error: (res && res.error) || 'The note could not be saved.' };
  }
  await refreshJournal(ctx);
  return res;
}

export function createJournalNote(ctx, payload) {
  return _write(ctx, (api, accountId) => api.create(accountId, payload));
}
export function updateJournalNote(ctx, id, patch) {
  return _write(ctx, (api, accountId) => api.update(accountId, id, patch));
}
export function deleteJournalNote(ctx, id) {
  return _write(ctx, (api, accountId) => api.delete(accountId, id));
}

/**
 * loadOpenTasks(accountId, api?) → Promise<{ read, tasks, error }>
 * 2026-09-27 optimize-16 widgets-7 — the Today "Tasks" kind's own read. Tasks
 * only (kind === 'task'), open first (sortNotes' own order, which this
 * mirrors), on the SAME journal store the Journal screen writes — never the
 * old device-local `today.tasks.v1`, which `moveTodayTasks` above already
 * folds in one time. A widget's `load()` is independent of the Journal
 * screen's ctx/cache, so this issues its own `api.list` read.
 */
export async function loadOpenTasks(accountId, api = _api()) {
  if (!accountId) return { read: false, tasks: [], error: 'No artist is active.' };
  if (!api) return { read: false, tasks: [], error: 'The Journal is not available right now.' };
  let shaped;
  try {
    shaped = shapeListResult(await api.list(accountId, null));
  } catch (_) {
    shaped = shapeListResult(null);
  }
  if (!shaped.read) return { read: false, tasks: [], error: shaped.error };
  return { read: true, tasks: sortNotes(shaped.notes.filter((n) => n.kind === 'task')), error: null };
}

/**
 * fetchJournalNotesForRange(accountId, { from, to }, api?) →
 *   Promise<{ read, notes, truncated, generatedAt, error }>
 *
 * DATE-scoped entries whose date falls in the inclusive ISO range [from, to],
 * sorted by date ascending (the order an x-axis wants). The chart marker
 * source injected by index.js. Never throws.
 */
export async function fetchJournalNotesForRange(accountId, range = {}, api = _api()) {
  const from = range && range.from;
  const to = range && range.to;
  if (!accountId || !DATE_RE.test(String(from || '')) || !DATE_RE.test(String(to || '')) || from > to) {
    return { read: false, notes: [], truncated: false, generatedAt: null, error: 'A date range needs two ISO dates.' };
  }
  if (!api) return shapeListResult(null);
  let shaped;
  try {
    // The chart-marker feed's own query (w1ai-a/b 2026-09-25): dated notes
    // only, its own order and cap, `truncated` reported — never the panel
    // list, whose 500-row cap is ordered open tasks first.
    shaped = shapeListResult(await api.list(accountId, { feed: 'markers', from, to }));
  } catch (_) {
    shaped = shapeListResult(null);
  }
  if (!shaped.read) return shaped;
  const dated = shaped.notes
    .filter((n) => n.scopeType === 'date' && n.kind === 'note' && n.scopeRef && n.scopeRef >= from && n.scopeRef <= to)
    .sort((a, b) => (a.scopeRef === b.scopeRef
      ? String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      : (a.scopeRef < b.scopeRef ? -1 : 1)));
  return { ...shaped, notes: dated };
}

// ── the chart marker feed ────────────────────────────────────────────────
//
// DESIGN-1.6 §5.11: "Dated notes draw markers on scoped charts via the marker
// feed (initial plus first line)." The rule, one place:
//   · a DATE note     → a marker on its own day, on every chart of the artist;
//   · a RELEASE note  → a marker on the day it was written, only on that
//                       release's charts;
//   · a POST note     → the same, only on that post's charts;
//   · an ARTIST note  → no marker (it is about everything, so it dates nothing);
//   · a TASK          → never a marker (a to-do is not an event).
// Each item is shaped for components/chart-marker-sources.js markersFor's
// `feeds.notes` ({ date, label }) plus `initial` (the monogram a marker can
// print) and the note's id/scope so a chart can open it.

function _firstLine(body) {
  const line = String(body || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  const chars = Array.from(line.replace(/\s+/g, ' '));
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : chars.join('');
}

function _initial(text) {
  const m = /[\p{L}\p{N}]/u.exec(String(text || ''));
  return m ? m[0].toUpperCase() : ''; // upper-ok: monogram
}

function _scopeOf(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const type = scope.type || scope.scopeType;
  const ref = scope.ref != null ? scope.ref : scope.scopeRef;
  if ((type === 'release' || type === 'post') && ref != null && ref !== '') return { type, ref: String(ref) };
  return null;
}

/**
 * journalMarkerNotes(entries, { scope, from, to }) → [{ date, kind:'note',
 *   label, initial, noteId, scopeType, scopeRef }]  (date ascending). Pure.
 * `scope` is the chart's own scope ({ type:'release'|'post', ref }) or null
 * for an artist-level chart.
 */
export function journalMarkerNotes(notes, { scope = null, from = null, to = null } = {}) {
  const want = _scopeOf(scope);
  const lo = DATE_RE.test(String(from || '')) ? from : null;
  const hi = DATE_RE.test(String(to || '')) ? to : null;
  const out = [];
  for (const raw of Array.isArray(notes) ? notes : []) {
    const n = raw && raw.kind !== undefined ? raw : normalizeNote(raw);
    if (!n || n.kind !== 'note') continue;
    let date = null;
    if (n.scopeType === 'date') date = DATE_RE.test(String(n.scopeRef || '')) ? n.scopeRef : null;
    else if ((n.scopeType === 'release' || n.scopeType === 'post') && want
      && want.type === n.scopeType && want.ref === n.scopeRef && !n.scopeMissing) {
      date = dayKey(n.createdAt);
    }
    if (!date) continue;
    if ((lo && date < lo) || (hi && date > hi)) continue;
    const label = _firstLine(n.body);
    out.push({ date, kind: 'note', label, initial: _initial(label), noteId: n.id, scopeType: n.scopeType, scopeRef: n.scopeRef });
  }
  return out.sort((a, b) => (a.date === b.date ? 0 : (a.date < b.date ? -1 : 1)));
}

/**
 * loadJournalMarkerFeed(accountId, { scope, from, to }, api?) →
 *   Promise<{ read, notes, truncated }>.
 * `read: false` means the Journal could not be read — pass `null` (not []) to
 * markersFor so the chart says "Journal notes not loaded" instead of drawing
 * an empty history. `truncated: true` means the feed's cap cut the oldest
 * markers (the chart can say so). Never throws.
 *
 * It reads the marker feed (`{ feed: 'markers' }`, w1ai-a/b 2026-09-25), not
 * the panel list: that list's 500-row cap is ordered open tasks first, so on
 * a long history an older dated note could fall off a chart silently.
 */
export function markerFeedQuery(opts = {}) {
  const q = { feed: 'markers' };
  const from = opts && opts.from;
  const to = opts && opts.to;
  if (DATE_RE.test(String(from || '')) && DATE_RE.test(String(to || '')) && from <= to) {
    q.from = from;
    q.to = to;
  }
  const want = _scopeOf(opts && opts.scope);
  if (want) { q.scopeType = want.type; q.scopeRef = want.ref; }
  return q;
}

export async function loadJournalMarkerFeed(accountId, opts = {}, api = _api()) {
  if (!accountId || !api) return { read: false, notes: [], truncated: false };
  let shaped;
  try {
    shaped = shapeListResult(await api.list(accountId, markerFeedQuery(opts)));
  } catch (_) {
    shaped = shapeListResult(null);
  }
  if (!shaped.read) return { read: false, notes: [], truncated: false };
  return { read: true, notes: journalMarkerNotes(shaped.notes, opts), truncated: shaped.truncated === true };
}

/**
 * peekJournalMarkerFeed(accountId, { scope, from, to }) → notes[] | null.
 * Synchronous, from the dock's own cache: null when the cache does not hold
 * this artist's finished read (not read ≠ none).
 */
export function peekJournalMarkerFeed(accountId, opts = {}) {
  if (!accountId || _cache.accountId !== accountId || _cache.status !== 'ready') return null;
  return journalMarkerNotes(_cache.notes, opts);
}

// ── the one-time move of the old Today task list ─────────────────────────
//
// Decision #18 (OVERNIGHT-PLAN): tasks go to the database. The Today board
// kept a per-Mac list at localStorage `today.tasks.v1.<artistId>` as
// [{ id, text, done }]. moveTodayTasks writes each one as a journal TASK for
// that artist, and is:
//   · IDEMPOTENT — every task carries origin 'today-tasks' and a legacyId of
//     `${id}:${fingerprint(text)}` (the board reuses ids once a list is
//     cleared, so the id alone could name two different tasks). The write
//     model answers a repeat with the row that already holds it, live OR
//     deleted, so a retried or interrupted move never duplicates a task and
//     never resurrects one the owner deleted.
//   · NON-DESTRUCTIVE — the old key is kept until EVERY task was written, and
//     before it is cleared a verbatim copy of it is kept under
//     journal.todayTasksMoved.v1.<artistId>. A list that cannot be parsed is
//     left exactly as it was.
//   · HONEST about done tasks — the old list never recorded WHEN a task was
//     done, so a done task arrives with the move time as a "done by" date
//     (the write model records doneAtBasis 'moved').
// Empty or whitespace-only tasks are nothing to move and are skipped.

/** fingerprint(text) → 8 hex chars (FNV-1a, 32-bit). Not security — identity. */
export function taskFingerprint(text) {
  let h = 0x811c9dc5;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** parseTodayTasks(raw) → [{ id, text, done }] | null (null = unreadable). */
export function parseTodayTasks(raw) {
  if (raw == null || raw === '') return [];
  let list;
  try {
    list = JSON.parse(raw);
  } catch (_) {
    return null;
  }
  if (!Array.isArray(list)) return null;
  return list
    .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && typeof t.text === 'string')
    .map((t) => ({ id: t.id, text: t.text, done: t.done === true }));
}

/**
 * moveTodayTasks(accountId, { storage, api, now }) →
 *   Promise<{ status, moved, skipped, failed }>
 *   status: 'none'        — nothing to move
 *           'moved'       — every task written; old key cleared, copy kept
 *           'partial'     — some writes failed; the old key is kept as-is
 *           'unreadable'  — the old list is not a list; left as-is
 *           'unavailable' — no store or no localStorage; nothing touched
 * Never throws.
 */
export async function moveTodayTasks(accountId, { storage = _storage(), api = _api(), now = Date.now() } = {}) {
  const out = { status: 'none', moved: 0, skipped: 0, failed: 0 };
  if (!accountId || !storage) return { ...out, status: 'unavailable' };
  const key = TODAY_TASK_KEY_BASE + String(accountId);
  let raw = null;
  try { raw = storage.getItem(key); } catch (_) { return { ...out, status: 'unavailable' }; }
  if (raw == null) return out;
  const tasks = parseTodayTasks(raw);
  if (tasks === null) return { ...out, status: 'unreadable' };
  if (!tasks.length) return out;
  if (!api || typeof api.create !== 'function') return { ...out, status: 'unavailable' };
  for (const t of tasks) {
    const body = t.text.trim();
    if (!body) { out.skipped += 1; continue; }
    let res;
    try {
      res = await api.create(accountId, {
        body,
        kind: 'task',
        done: t.done === true,
        origin: TODAY_TASKS_ORIGIN,
        legacyId: `${t.id}:${taskFingerprint(body)}`,
      });
    } catch (_) {
      res = null;
    }
    if (res && res.ok) out.moved += 1;
    else out.failed += 1;
  }
  if (out.failed) return { ...out, status: 'partial' };
  // Every task is in the store. Keep a verbatim copy, then clear the old key —
  // and only clear it when the copy was written.
  const copyKey = MOVED_TASKS_KEY_BASE + String(accountId);
  let kept = false;
  try {
    let prior = [];
    try {
      const p = JSON.parse(storage.getItem(copyKey) || 'null');
      if (p && Array.isArray(p.lists)) prior = p.lists;
    } catch (_) { prior = []; }
    storage.setItem(copyKey, JSON.stringify({ v: 1, lists: [...prior, { movedAt: new Date(now).toISOString(), raw }] }));
    kept = true;
  } catch (_) {
    kept = false;
  }
  if (kept) {
    try { storage.removeItem(key); } catch (_) { /* the copy exists; the old list simply stays */ }
  }
  return { ...out, status: 'moved' };
}

// ── the Post menu's list ─────────────────────────────────────────────────
// DESIGN-1.6 §5.11: the composer's scope chips are Artist · Release · Post ·
// Date on EVERY screen, not only on a post page (2026-09-25 optimize-16 w1a
// fix round). The Post menu lists the artist's most recent posts, read once
// per artist per session through the existing v2:postHistory:load channel —
// a read of the local database, never a collection request — and only when
// the composer is open in an open dock. Same three-state honesty as the list:
// 'loading' | 'ready' (possibly empty) | 'error', never merged.
export const POST_MENU_MAX = 40;
const _postMenuIdle = () => ({ accountId: null, status: 'idle', posts: [] });
let _postMenu = _postMenuIdle();
let _postToken = 0;

function _postHistoryApi() {
  return (typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.postHistory
    && typeof window.api.v2.postHistory.load === 'function')
    ? window.api.v2.postHistory
    : null;
}

/**
 * postMenuLabel(row, nowMs) → "caption… · Instagram · Sep 21" (RAW). A post
 * with no words of its own is named by platform and day, never by the read
 * model's 'Untitled post' placeholder. Pure.
 */
export function postMenuLabel(row, nowMs = Date.now()) {
  if (!row || typeof row !== 'object') return 'A post';
  const key = row.platform || row.basePlatform;
  const platform = row.platformLabel ? String(row.platformLabel)
    : (key ? String(getPlatformMeta(String(key)).name || '') : '');
  const day = row.publishedAt ? fmtDay(row.publishedAt, { now: nowMs }) : '';
  const words = row.captionMissing === true ? '' : _clip(row.caption);
  const head = words && words !== 'Untitled post' ? words : (platform ? `${platform} post` : 'A post');
  const tail = [words && words !== 'Untitled post' ? platform : '', day].filter(Boolean).join(' · ');
  return tail ? `${head} · ${tail}` : head;
}

/**
 * shapePostMenu(resp, nowMs) → { read, posts: [{ key, label }] }. Pure.
 * `read` is false when the answer is not a post list (the menu then says the
 * posts could not be read, never "no posts").
 */
export function shapePostMenu(resp, nowMs = Date.now()) {
  if (!resp || typeof resp !== 'object' || resp.error || !Array.isArray(resp.posts)) return { read: false, posts: [] };
  const posts = [];
  const seen = new Set();
  for (const row of resp.posts) {
    if (!row || row.id == null || row.id === '') continue;
    const key = `post:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    posts.push({ key, label: postMenuLabel(row, nowMs) });
    if (posts.length >= POST_MENU_MAX) break;
  }
  return { read: true, posts };
}

/**
 * loadJournalPostMenu(ctx) — one read of the artist's recent posts for the
 * composer's Post menu; re-renders through ctx._render() when it lands.
 * Never throws. A read for an artist that is no longer active is dropped.
 */
export async function loadJournalPostMenu(ctx = {}) {
  const accountId = ctx.activeArtistId || null;
  const token = ++_postToken;
  if (!accountId) {
    _postMenu = _postMenuIdle();
    return;
  }
  _postMenu = { accountId, status: 'loading', posts: [] };
  // Started from inside a render (loadJournalVM): never re-render in the
  // same tick.
  await Promise.resolve();
  const api = _postHistoryApi();
  let shaped = { read: false, posts: [] };
  if (api) {
    try {
      shaped = shapePostMenu(await api.load(accountId, { limit: POST_MENU_MAX, offset: 0, sort: 'recent' }));
    } catch (_) {
      shaped = { read: false, posts: [] };
    }
  }
  if (token !== _postToken) return;
  _postMenu = { accountId, status: shaped.read ? 'ready' : 'error', posts: shaped.posts };
  if (typeof ctx._render === 'function') ctx._render();
}

/** Test seam: seed the Post menu as if its read had completed. */
export function _seedJournalPostMenu(accountId, resp, nowMs = Date.now()) {
  const shaped = shapePostMenu(resp, nowMs);
  _postToken += 1;
  _postMenu = { accountId, status: shaped.read ? 'ready' : 'error', posts: shaped.posts };
}

// ── composer scope ────────────────────────────────────────────────────────

function _releaseList(ctx) {
  const disc = ctx && ctx.discography;
  const rows = disc && Array.isArray(disc.releases) ? disc.releases : [];
  return rows
    .filter((r) => r && r.id && r.title)
    .map((r) => ({ id: String(r.id), title: String(r.title) }));
}

function _artistName(ctx) {
  const list = ctx && ctx.workspace && Array.isArray(ctx.workspace.artists) ? ctx.workspace.artists : [];
  const hit = list.find((a) => a && String(a.id) === String(ctx.activeArtistId || ''));
  return hit && hit.name ? String(hit.name) : '';
}

function _clip(text) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : chars.join('');
}

/**
 * contextScope(ctx) → { scopeType, scopeRef, label } | null.
 * The scope the current screen makes OBVIOUS: an open post page, or an open
 * release (Music › Release). Anything less certain defaults to the artist.
 */
export function contextScope(ctx = {}) {
  if (ctx.route === 'post-detail' && ctx.currentPostId != null) {
    const id = String(ctx.currentPostId);
    const page = ctx.postDetailPage && String(ctx.postDetailPage.id) === id ? ctx.postDetailPage : null;
    const cap = page ? _clip(page.caption) : '';
    const platform = page && page.platformName ? page.platformName : '';
    const label = cap && cap !== 'Untitled post' ? cap : (platform ? `${platform} post` : 'This post');
    return { scopeType: 'post', scopeRef: id, label };
  }
  if (ctx.route === 'music' && ctx.musicSection === 'release' && ctx.currentReleaseId) {
    const id = String(ctx.currentReleaseId);
    const hit = _releaseList(ctx).find((r) => r.id === id);
    return { scopeType: 'release', scopeRef: id, label: hit ? hit.title : 'This release' };
  }
  return null;
}

function _keyOf(scopeType, scopeRef) {
  if (scopeType === 'release' && scopeRef) return `release:${scopeRef}`;
  if (scopeType === 'post' && scopeRef) return `post:${scopeRef}`;
  if (scopeType === 'date') return 'date';
  return 'artist';
}

function _draftOf(ctx) {
  const raw = ctx.journalDraft && typeof ctx.journalDraft === 'object' ? ctx.journalDraft : {};
  // A draft belongs to the artist it was typed for: switching artists never
  // carries half a note (or a release scope) over to someone else.
  return raw.accountId && raw.accountId !== (ctx.activeArtistId || null) ? {} : raw;
}

/**
 * composerModel(ctx, nowMs) → {
 *   open, kind, body, scopeKey, date, due,
 *   chips: [{ key, type, label, selected }],   Artist · Date (the two plain chips)
 *   releases: [{ key, label }], releaseKey,      the Release menu
 *   posts: [{ key, label }], postKey,            the Post menu
 *   postsState: 'loading'|'ready'|'error',       the Post menu's own read
 *   saveLabel, placeholder,
 * }
 * `scopeKey` is 'artist' | 'date' | 'release:<id>' | 'post:<id>'. The draft
 * lives on ctx.journalDraft (in memory only); with no draft the key defaults
 * to the current screen's obvious scope, else the artist.
 */
export function composerModel(ctx = {}, nowMs = Date.now()) {
  const draft = _draftOf(ctx);
  const here = contextScope(ctx);
  const kind = draft.kind === 'task' ? 'task' : 'note';
  const artistName = _artistName(ctx);

  const releases = [];
  const seen = new Set();
  if (here && here.scopeType === 'release') {
    releases.push({ key: `release:${here.scopeRef}`, label: here.label });
    seen.add(here.scopeRef);
  }
  for (const r of _releaseList(ctx)) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    releases.push({ key: `release:${r.id}`, label: r.title });
  }
  // A release scope handed in by openJournalFor (it carries its label) that
  // the loaded discography does not list is still offered; a bare stale key
  // with no label falls back to the artist.
  if (typeof draft.scopeKey === 'string' && draft.scopeKey.startsWith('release:') && draft.scopeLabel
    && !releases.some((r) => r.key === draft.scopeKey)) {
    releases.unshift({ key: draft.scopeKey, label: draft.scopeLabel });
  }

  // The Post menu: the post this screen is about, a post handed in by
  // openJournalFor (it carries its label), then the artist's recent posts.
  const posts = [];
  const seenPosts = new Set();
  const addPost = (key, label) => {
    if (!key || seenPosts.has(key)) return;
    seenPosts.add(key);
    posts.push({ key, label });
  };
  if (here && here.scopeType === 'post') addPost(`post:${here.scopeRef}`, here.label);
  const draftPost = typeof draft.scopeKey === 'string' && draft.scopeKey.startsWith('post:') && draft.scopeKey.length > 5
    ? draft.scopeKey : null;
  if (draftPost && draft.scopeLabel) addPost(draftPost, draft.scopeLabel);
  const accountId = ctx.activeArtistId || null;
  const menu = _postMenu.accountId === accountId && accountId ? _postMenu : _postMenuIdle();
  for (const p of menu.posts) addPost(p.key, p.label);
  // A post key with no label that the recent list does not hold either is
  // still offered, as "This post", so the owner's choice is never dropped.
  if (draftPost) addPost(draftPost, 'This post');
  const postsState = menu.status === 'idle' ? 'loading' : menu.status;

  const offered = new Set(['artist', 'date', ...releases.map((r) => r.key), ...posts.map((p) => p.key)]);
  const fallback = here ? _keyOf(here.scopeType, here.scopeRef) : 'artist';
  const wanted = typeof draft.scopeKey === 'string' ? draft.scopeKey : fallback;
  const scopeKey = offered.has(wanted) ? wanted : 'artist';
  const today = dayKey(nowMs) || '';
  const date = typeof draft.date === 'string' && DATE_RE.test(draft.date) ? draft.date : today;
  const due = typeof draft.due === 'string' && DATE_RE.test(draft.due) ? draft.due : '';

  // Artist · Release▾ · Post▾ · Date, in that order (§5.11). The chosen day is
  // shown once, in the date field below.
  const chips = [
    { key: 'artist', type: 'artist', label: artistName || 'This artist', selected: scopeKey === 'artist' },
    { key: 'date', type: 'date', label: 'Date', selected: scopeKey === 'date' },
  ];

  const body = typeof draft.body === 'string' ? draft.body : '';
  return {
    open: ctx.journalComposerOpen === true || body.trim().length > 0,
    kind,
    body,
    scopeKey,
    date,
    due,
    chips,
    releases,
    releaseKey: scopeKey.startsWith('release:') ? scopeKey : '',
    posts,
    postKey: scopeKey.startsWith('post:') ? scopeKey : '',
    postsState,
    saveLabel: kind === 'task' ? 'Add task' : 'Add note',
    placeholder: kind === 'task' ? 'What needs doing?' : 'Write a note…',
  };
}

/**
 * scopeFromKey(key, date) → { scopeType, scopeRef } — the create payload's
 * scope half. Unknown keys fall back to the artist.
 */
export function scopeFromKey(key, date) {
  if (key === 'date') return { scopeType: 'date', scopeRef: DATE_RE.test(String(date || '')) ? date : null };
  if (typeof key === 'string' && key.startsWith('release:') && key.length > 8) {
    return { scopeType: 'release', scopeRef: key.slice(8) };
  }
  if (typeof key === 'string' && key.startsWith('post:') && key.length > 5) {
    return { scopeType: 'post', scopeRef: key.slice(5) };
  }
  return { scopeType: 'artist', scopeRef: null };
}

// ── the door other screens use ───────────────────────────────────────────

/**
 * openJournalFor(scope, ctx?) → boolean
 *
 * Opens the dock with the composer ready and its scope set. Wave-2 screens
 * call it from their own handlers (or emit `journalDoorAttrs(scope)` from
 * view.js on a button, which routes through the `journal-open-for` action).
 *
 *   scope = { type: 'artist'|'release'|'post'|'date', ref?, label?,
 *             kind?: 'note'|'task', date? }
 *
 * `ctx` defaults to the app state the dock last rendered with. A draft already
 * typed for this artist keeps its text; only its kind and scope change.
 * Returns false when there is no artist to write for.
 */
export function openJournalFor(scope = {}, ctx = _lastCtx) {
  if (!ctx || typeof ctx !== 'object' || !ctx.activeArtistId) return false;
  const s = scope && typeof scope === 'object' ? scope : {};
  const type = SCOPE_TYPES.includes(s.type) ? s.type : 'artist';
  const ref = s.ref != null && s.ref !== '' ? String(s.ref) : null;
  const prev = _draftOf(ctx);
  const draft = { accountId: ctx.activeArtistId, body: typeof prev.body === 'string' ? prev.body : '' };
  draft.kind = s.kind === 'task' ? 'task' : (s.kind === 'note' ? 'note' : (prev.kind === 'task' ? 'task' : 'note'));
  if (type === 'date') {
    draft.scopeKey = 'date';
    const d = s.date || ref;
    if (DATE_RE.test(String(d || ''))) draft.date = String(d);
  } else if ((type === 'release' || type === 'post') && ref) {
    draft.scopeKey = `${type}:${ref}`;
    if (typeof s.label === 'string' && s.label.trim()) draft.scopeLabel = _clip(s.label);
  } else {
    draft.scopeKey = 'artist';
  }
  if (typeof prev.due === 'string') draft.due = prev.due;
  ctx.journalDraft = draft;
  ctx.journalOpen = true;
  ctx.journalComposerOpen = true;
  ctx.journalFocusComposer = true;
  if (typeof ctx._render === 'function') ctx._render();
  return true;
}

// ── the list model ─────────────────────────────────────────────────────────

function _time(iso, nowMs) {
  if (!iso) return '';
  const m = fmtMoment(iso, { now: nowMs });
  const i = m.lastIndexOf(', ');
  return i > 0 ? m.slice(i + 2) : '';
}

function _dayHeading(day, nowMs) {
  const words = fmtAgeWords(day, { now: nowMs });
  if (words === 'today') return 'Today';
  if (words === 'yesterday') return 'Yesterday';
  return fmtDay(day, { now: nowMs });
}

// What an entry is about, in words: "About Sep 21" · "Release · September"
// · "Instagram post · we got some shows…" (the read model names the post).
function _scopeText(n, nowMs) {
  if (!n || n.scopeType === 'artist') return '';
  if (n.scopeType === 'date') return `About ${fmtDay(n.scopeRef, { now: nowMs }) || n.scopeRef || ''}`;
  if (n.scopeType === 'release') return `Release · ${n.scopeLabel || n.scopeRef || ''}`;
  return n.scopeLabel || 'A post';
}

/**
 * decorate(entry, nowMs) → entry + display fields (all RAW strings):
 *   timeLabel, whenLabel, scopeText, dueLabel, dueState ('overdue'|'today'|'upcoming'|null),
 *   doneLabel, originText, edited
 */
export function decorate(n, nowMs = Date.now()) {
  const today = dayKey(nowMs);
  let dueLabel = '';
  let dueState = null;
  if (n.kind === 'task' && n.due && !n.doneAt) {
    if (today && n.due < today) { dueState = 'overdue'; dueLabel = `Overdue · was due ${fmtDay(n.due, { now: nowMs })}`; } else if (n.due === today) { dueState = 'today'; dueLabel = 'Due today'; } else { dueState = 'upcoming'; dueLabel = `Due ${fmtDay(n.due, { now: nowMs })}`; }
  }
  let doneLabel = '';
  if (n.kind === 'task' && n.doneAt) {
    doneLabel = n.doneAtBasis === 'moved'
      ? `Done by ${fmtDay(n.doneAt, { now: nowMs })}`
      : `Done ${fmtDay(n.doneAt, { now: nowMs })}`;
  }
  return {
    ...n,
    timeLabel: _time(n.createdAt, nowMs),
    whenLabel: n.createdAt ? fmtMoment(n.createdAt, { now: nowMs }) : '',
    scopeText: _scopeText(n, nowMs),
    dueLabel,
    dueState,
    doneLabel,
    originText: n.origin === TODAY_TASKS_ORIGIN ? "Moved from Today's task list" : '',
    edited: !!(n.updatedAt && n.createdAt && n.updatedAt !== n.createdAt && n.kind === 'note'),
  };
}

function _matchesScope(n, filterScope) {
  if (!filterScope || filterScope === 'all') return true;
  if (filterScope.startsWith('release:') || filterScope.startsWith('post:')) {
    return _keyOf(n.scopeType, n.scopeRef) === filterScope;
  }
  return n.scopeType === filterScope;
}

/**
 * buildSections(entries, { kind, scope }, nowMs) → {
 *   todo:   open tasks (due first),
 *   pinned: pinned notes,
 *   days:   [{ day, label, entries }] notes by the day they were written, newest day first,
 *   done:   done tasks, most recently done first,
 *   total, shown, filtered,
 * }
 */
export function buildSections(notes, filter = {}, nowMs = Date.now()) {
  const kind = FILTER_KINDS.includes(filter.kind) ? filter.kind : 'all';
  const scope = typeof filter.scope === 'string' && filter.scope ? filter.scope : 'all';
  const all = sortNotes((Array.isArray(notes) ? notes : [])
    .map((n) => (n && KINDS.includes(n.kind) ? n : normalizeNote(n))).filter(Boolean));
  const kept = all.filter((n) => (kind === 'all' || n.kind === kind) && _matchesScope(n, scope)).map((n) => decorate(n, nowMs));
  const todo = kept.filter(_isOpenTask);
  const pinned = kept.filter((n) => n.kind === 'note' && n.pinned);
  const done = kept.filter((n) => n.kind === 'task' && n.doneAt)
    .sort((a, b) => (a.doneAt === b.doneAt ? 0 : (a.doneAt < b.doneAt ? 1 : -1)));
  const days = [];
  const byDay = new Map();
  for (const n of kept) {
    if (n.kind !== 'note' || n.pinned) continue;
    const day = dayKey(n.createdAt) || 'undated';
    if (!byDay.has(day)) {
      const group = { day, label: day === 'undated' ? 'Date not recorded' : _dayHeading(day, nowMs), entries: [] };
      byDay.set(day, group);
      days.push(group);
    }
    byDay.get(day).entries.push(n);
  }
  return { todo, pinned, days, done, total: all.length, shown: kept.length, filtered: kind !== 'all' || scope !== 'all' };
}

/** The scope filter's menu: fixed kinds, plus the screen's own release/post. */
export function scopeFilterOptions(ctx = {}) {
  const opts = [
    { key: 'all', label: 'Everything' },
    { key: 'artist', label: 'About the artist' },
    { key: 'release', label: 'About releases' },
    { key: 'post', label: 'About posts' },
    { key: 'date', label: 'About a date' },
  ];
  const here = contextScope(ctx);
  if (here && (here.scopeType === 'release' || here.scopeType === 'post')) {
    opts.splice(1, 0, { key: _keyOf(here.scopeType, here.scopeRef), label: `Only ${here.label}` });
  }
  return opts;
}

// ── the VM ─────────────────────────────────────────────────────────────────

const EMPTY_VM = Object.freeze({
  state: 'no-artist',
  provenance: 'none',
  accountId: null,
  notes: Object.freeze([]),
  truncated: false,
  generatedAt: null,
  error: null,
});

function _fixtureNotes(nowMs) {
  const iso = (back) => new Date(nowMs - back).toISOString();
  const HOUR = 3600 * 1000;
  const day = (back) => dayKey(nowMs - back);
  return [
    { id: 'jr-fix-1', accountId: 'fixture', kind: 'note', scopeType: 'artist', scopeRef: null, scopeLabel: '', scopeMissing: false, body: 'Keep the Friday edit style for the next three posts and compare saves.', pinned: true, createdAt: iso(50 * HOUR), updatedAt: iso(50 * HOUR) },
    { id: 'jr-fix-2', accountId: 'fixture', kind: 'note', scopeType: 'release', scopeRef: 'fixture-release', scopeLabel: 'Fixture single', scopeMissing: false, body: 'Pitch went to editorial on Tuesday.', pinned: false, createdAt: iso(3 * HOUR), updatedAt: iso(3 * HOUR) },
    { id: 'jr-fix-3', accountId: 'fixture', kind: 'note', scopeType: 'date', scopeRef: day(26 * HOUR), scopeLabel: day(26 * HOUR), scopeMissing: false, body: 'Radio interview aired.', pinned: false, createdAt: iso(26 * HOUR), updatedAt: iso(26 * HOUR) },
    { id: 'jr-fix-4', accountId: 'fixture', kind: 'task', scopeType: 'artist', scopeRef: null, scopeLabel: '', scopeMissing: false, body: 'Send the tour dates to the playlist curator.', pinned: false, createdAt: iso(5 * HOUR), updatedAt: iso(5 * HOUR), due: day(-72 * HOUR) },
  ].map(normalizeNote);
}

/**
 * loadJournalVM(ctx, opts) → JournalVM   (synchronous)
 *
 * {
 *   state: 'no-artist' | 'loading' | 'ready' | 'error',
 *   provenance: 'none' | 'local' | 'fixture',
 *   accountId, notes: entry[], truncated, generatedAt, error,
 *   sections: buildSections(...), filter: { kind, scope }, scopeOptions,
 *   composer: composerModel(ctx),
 *   editingId, editDraft, editDueDraft, confirmDeleteId, busy, notice,
 *   showDone, focusComposer,
 * }
 *
 * There is no unread count: the Journal holds the owner's own words, so
 * nothing in it is ever "unread" (the old always-zero badge source is gone).
 *
 * opts.fixtures — the shared dev switch (core/dev-switch.js); returns clearly
 *   labelled fixture entries and never reads. opts.noFetch — build the VM from
 *   the cache without starting a read (tests). opts.now pins the clock.
 */
export function loadJournalVM(ctx = {}, opts = {}) {
  if (ctx && typeof ctx === 'object' && ctx.activeArtistId !== undefined) _lastCtx = ctx;
  const nowMs = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const filter = {
    kind: FILTER_KINDS.includes(ctx.journalFilterKind) ? ctx.journalFilterKind : 'all',
    scope: typeof ctx.journalFilterScope === 'string' && ctx.journalFilterScope ? ctx.journalFilterScope : 'all',
  };
  const scopeOptions = scopeFilterOptions(ctx);
  if (!scopeOptions.some((o) => o.key === filter.scope)) filter.scope = 'all';
  const ui = {
    composer: composerModel(ctx, nowMs),
    filter,
    scopeOptions,
    editingId: ctx.journalEditingId || null,
    editDraft: typeof ctx.journalEditDraft === 'string' ? ctx.journalEditDraft : null,
    editDueDraft: typeof ctx.journalEditDueDraft === 'string' ? ctx.journalEditDueDraft : null,
    confirmDeleteId: ctx.journalConfirmDeleteId || null,
    busy: ctx.journalBusy === true,
    notice: typeof ctx.journalNotice === 'string' ? ctx.journalNotice : null,
    showDone: ctx.journalShowDone === true,
    focusComposer: ctx.journalFocusComposer === true,
  };
  const withSections = (vm) => ({ ...vm, sections: buildSections(vm.notes, filter, nowMs) });
  // The Post menu reads only while the composer is open in an open dock.
  if (ctx.journalOpen && ui.composer.open && !opts.noFetch && !devFlag('fixtures', opts)
    && ctx.activeArtistId && _postMenu.accountId !== ctx.activeArtistId) {
    loadJournalPostMenu(ctx);
  }

  if (devFlag('fixtures', opts)) {
    return withSections({
      ...EMPTY_VM, ...ui,
      state: 'ready',
      provenance: 'fixture',
      accountId: 'fixture',
      notes: sortNotes(_fixtureNotes(nowMs)),
      generatedAt: new Date(nowMs).toISOString(),
    });
  }

  const accountId = ctx.activeArtistId || null;
  if (!accountId) return withSections({ ...EMPTY_VM, ...ui, notes: [] });

  if (_cache.accountId !== accountId || _cache.status === 'idle') {
    if (ctx.journalOpen && !opts.noFetch) {
      // Start the read; the VM for THIS render is 'loading'.
      refreshJournal(ctx);
    }
    if (_cache.accountId !== accountId) {
      return withSections({ ...EMPTY_VM, ...ui, state: 'loading', provenance: 'local', accountId, notes: [] });
    }
  }

  const status = _cache.status === 'idle' ? 'loading' : _cache.status;
  return withSections({
    ...EMPTY_VM, ...ui,
    // A re-read after a write keeps the previous entries on screen ('ready'
    // with the old list) rather than flashing a loading state.
    state: status === 'loading' && _cache.notes.length ? 'ready' : status,
    provenance: 'local',
    accountId,
    notes: _cache.notes.slice(),
    truncated: _cache.truncated,
    generatedAt: _cache.generatedAt,
    error: _cache.error,
  });
}

/** Test seam: seed the cache as if a read had completed. */
/**
 * 2026-09-27 optimize-16 cmdk · journalNotesForSearch(accountId) → Promise<notes[]>.
 * ⌘K searches notes and tasks. The Journal's own cache is used when it already
 * holds this artist; otherwise ONE read-only `list` (the existing channel — no
 * new IPC, no Today-task move, no render) is made and remembered for the
 * session. Never throws; an unreadable Journal is an empty list.
 */
const _searchNotes = new Map();
export function journalNotesCached(accountId) {
  if (!accountId) return null;
  if (_cache.accountId === accountId && _cache.status === 'ready') return _cache.notes;
  return _searchNotes.has(accountId) ? _searchNotes.get(accountId) : null;
}
export async function journalNotesForSearch(accountId, api = _api()) {
  const have = journalNotesCached(accountId);
  if (have) return have;
  if (!accountId || !api) return [];
  try {
    const shaped = shapeListResult(await api.list(accountId, null));
    if (shaped.read) _searchNotes.set(accountId, shaped.notes);
    return shaped.notes;
  } catch (_) { return []; }
}

export function _seedJournalCache(accountId, result) {
  const shaped = shapeListResult(result);
  _token += 1;
  _cache = {
    accountId,
    status: shaped.read ? 'ready' : 'error',
    notes: shaped.notes,
    truncated: shaped.truncated,
    generatedAt: shaped.generatedAt,
    error: shaped.error,
  };
}

export { EMPTY_VM };
