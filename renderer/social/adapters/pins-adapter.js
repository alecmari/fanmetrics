// adapters/pins-adapter.js — pins to Today and the per-Mac board snapshot
// (DESIGN-1.6 §1.3 "+ Pin as the only customisation", decision 18; unit 1.5,
// optimize-16 w1e 2026-09-25).
//
// PINS. A pin is the owner's bookmark to Today: a release, a post, or a
// screen, for one artist. It is a REFERENCE, never a figure — whatever the
// Today brief prints for a pin is read fresh from the read models (unit
// 2.1b draws the Pinned strip from `pinsForArtist`). Pins stay on this Mac by
// design (decision 18) and travel in the workspace export as board.json.
//
//   today.pins.v1 = { v: 1, pins: [{ id, accountId, kind, ref, label, route,
//                                    section, pinnedAt }] }
//     kind  'release' | 'post' | 'screen'
//     ref   the release id, the post id, or the screen's route[:section]
//
// REPORT PINS (1.9 Plan D, Task 5). A pin to Reports lives in the same
// record beside Today's pins and is told apart by `target: 'report'` (a pin
// without `target` is a Today pin):
//   { id, accountId, target: 'report', kind, ref, label, valueText, asOf,
//     route, section, pinnedAt }
//     kind       'number' | 'what-else' | 'release' | 'post' | 'screen'
//     valueText  the number exactly as it was drawn (clipped to 40), or null
//     asOf       the number's day (YYYY-MM-DD), or null
// pinsForArtist() returns Today's pins only; reportPinsFor() the report pins.
// Reports (Explore, Group 5) prints them; this module only stores them.
//
// THE BOARD SNAPSHOT. The workspace export carries the per-Mac Today layout
// and pins: `boardSnapshot()` reads exactly the allow-listed localStorage keys
// (the same list main validates, electron/workspace-transfer.js
// BOARD_KEY_RE) and `restoreBoardSnapshot(board)` writes them back after an
// import, ignoring any key it does not know.
//
// Every localStorage touch is try/caught: a quota, private-mode or missing
// storage never throws out of here (pins just do not persist). The one
// exception is restoreBoardSnapshot, which throws AFTER putting every key
// back when a restore could not be written whole.

export const PINS_KEY = 'today.pins.v1';
const TODAY_KINDS = Object.freeze(['release', 'post', 'screen']);
const PIN_KINDS = Object.freeze([...TODAY_KINDS, 'number', 'what-else']);
const REPORT_TARGET = 'report';
const VALUE_MAX = 40;
const MAX_PINS = 200;
const LABEL_MAX = 140;
// Mirror of electron/workspace-transfer.js BOARD_KEY_RE (kept in step by
// tests/opt-w1e-u15-ipc-export.test.js).
// 2026-09-27 optimize-16 w2c: ask.pins.v1 (pinned answers, screens/explore/ask-pins.js) travels too.
export const BOARD_KEY_RE = /^(?:today\.(?:boards\.v1|workspace\.v1|layout\.v2|pins\.v1|tasks\.v1\.[A-Za-z0-9_-]{1,64})|ask\.pins\.v1)$/;

function _ls() {
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch (_) { return null; }
}

function _read() {
  const ls = _ls();
  if (!ls) return { v: 1, pins: [] };
  try {
    const raw = ls.getItem(PINS_KEY);
    if (!raw) return { v: 1, pins: [] };
    const rec = JSON.parse(raw);
    if (!rec || rec.v !== 1 || !Array.isArray(rec.pins)) return { v: 1, pins: [] };
    return { v: 1, pins: rec.pins.filter(_validPin) };
  } catch (_) { return { v: 1, pins: [] }; }
}

// The limit counts per target (1.9 Plan D, S3 fix m3): Today pins and report
// pins never push each other out. Order is kept; past MAX_PINS of one target
// the later (older) ones of that target are dropped.
function _capped(pins) {
  let today = 0;
  let report = 0;
  return pins.filter((p) => {
    if (_isReport(p)) { report += 1; return report <= MAX_PINS; }
    today += 1;
    return today <= MAX_PINS;
  });
}

function _write(rec) {
  const ls = _ls();
  if (!ls) return false;
  try { ls.setItem(PINS_KEY, JSON.stringify({ v: 1, pins: _capped(rec.pins) })); return true; } catch (_) { return false; }
}

function _isReport(p) {
  return !!p && p.target === REPORT_TARGET;
}

function _validPin(p) {
  if (!(p && typeof p === 'object' && typeof p.id === 'string' && typeof p.accountId === 'string'
    && typeof p.ref === 'string' && p.ref)) return false;
  if (p.target == null) return TODAY_KINDS.includes(p.kind);
  return _isReport(p) && PIN_KINDS.includes(p.kind);
}

function _clip(s, max = LABEL_MAX) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function _id() {
  try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID(); } catch (_) { /* fall through */ }
  return `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** listPins() → every pin on this Mac, newest first. */
export function listPins() {
  return _read().pins.slice().sort((a, b) => String(b.pinnedAt || '').localeCompare(String(a.pinnedAt || '')));
}

/** pinsForArtist(accountId) → that artist's Today pins, newest first (the Pinned strip's source). */
export function pinsForArtist(accountId) {
  if (!accountId) return [];
  return listPins().filter((p) => p.accountId === String(accountId) && !_isReport(p));
}

/** reportPinsFor(accountId) → that artist's pins to Reports, newest first. */
export function reportPinsFor(accountId) {
  if (!accountId) return [];
  return listPins().filter((p) => p.accountId === String(accountId) && _isReport(p));
}

/**
 * addPin({ accountId, kind, ref, label, route, section }) → { pin, created } | null.
 * Pinning the same thing twice returns the existing pin (created: false).
 */
export function addPin(input, { now = null } = {}) {
  const i = input || {};
  const pin = {
    id: _id(),
    accountId: i.accountId != null ? String(i.accountId) : '',
    kind: i.kind,
    ref: i.ref != null ? String(i.ref) : '',
    label: _clip(i.label),
    route: typeof i.route === 'string' ? i.route : null,
    section: typeof i.section === 'string' ? i.section : null,
    pinnedAt: now || new Date().toISOString(),
  };
  if (!_validPin(pin)) return null;
  const rec = _read();
  const dup = rec.pins.find((p) => !_isReport(p) && p.accountId === pin.accountId && p.kind === pin.kind && p.ref === pin.ref);
  if (dup) return { pin: dup, created: false };
  rec.pins.unshift(pin);
  if (!_write(rec)) return null;
  return { pin, created: true };
}

/**
 * addReportPin({ accountId, kind, ref, label, valueText, asOf, route, section }, { now })
 * → { pin, created } | null. Pinning the same accountId + kind + ref to
 * Reports twice returns the existing pin (created: false); null when the
 * input is not a pin or the write failed.
 */
export function addReportPin(input, { now = null } = {}) {
  const i = input || {};
  const value = i.valueText == null ? '' : _clip(i.valueText, VALUE_MAX);
  const pin = {
    id: _id(),
    accountId: i.accountId != null ? String(i.accountId) : '',
    target: REPORT_TARGET,
    kind: i.kind,
    ref: i.ref != null ? String(i.ref) : '',
    label: _clip(i.label),
    valueText: value || null,
    asOf: typeof i.asOf === 'string' && DAY_RE.test(i.asOf) ? i.asOf : null,
    route: typeof i.route === 'string' ? i.route : null,
    section: typeof i.section === 'string' ? i.section : null,
    pinnedAt: now || new Date().toISOString(),
  };
  if (!pin.accountId || !_validPin(pin)) return null;
  const rec = _read();
  const dup = rec.pins.find((p) => _isReport(p) && p.accountId === pin.accountId && p.kind === pin.kind && p.ref === pin.ref);
  if (dup) return { pin: dup, created: false };
  rec.pins.unshift(pin);
  if (!_write(rec)) return null;
  return { pin, created: true };
}

/** removePin(id) → true when a pin was removed. */
export function removePin(id) {
  const rec = _read();
  const next = rec.pins.filter((p) => p.id !== id);
  if (next.length === rec.pins.length) return false;
  return _write({ v: 1, pins: next });
}

/** removePinsFor(accountId) → how many pins were removed (artist removal). */
export function removePinsFor(accountId) {
  const rec = _read();
  const next = rec.pins.filter((p) => p.accountId !== String(accountId));
  const n = rec.pins.length - next.length;
  if (n) _write({ v: 1, pins: next });
  return n;
}

/**
 * pinTargetFrom(ctx) → { accountId, kind, ref, label, route, section } | null.
 * "Pin this" pins what the screen is showing: an open release, an open post,
 * or else the screen itself (with its section). Labels come from what the
 * screen already names — never invented.
 */
export function pinTargetFrom(ctx) {
  const c = ctx || {};
  const accountId = c.activeArtistId ? String(c.activeArtistId) : null;
  if (!accountId) return null;
  const route = typeof c.route === 'string' ? c.route : null;
  if (route === 'music' && c.currentReleaseId && (c.musicSection === 'release' || !c.musicSection)) {
    const rel = _findRelease(c, c.currentReleaseId);
    return {
      accountId, kind: 'release', ref: String(c.currentReleaseId),
      label: rel && rel.title ? rel.title : 'This release', route: 'music', section: 'release',
    };
  }
  if (route === 'content' && c.contentSel != null && c.contentSel !== '') {
    return { accountId, kind: 'post', ref: String(c.contentSel), label: 'This post', route: 'content', section: null };
  }
  if (!route || route === 'today' || route === 'settings' || route === 'connections') return null;
  const section = route === 'music' ? (c.musicSection || null)
    : route === 'explore' ? (c.exploreSeg || null) : null;
  return {
    accountId, kind: 'screen', ref: section ? `${route}:${section}` : route,
    label: _screenLabel(route, section), route, section,
  };
}

const SCREEN_LABELS = Object.freeze({
  roster: 'Roster', content: 'Content', music: 'Music', explore: 'Ask', audience: 'Audience', reports: 'Reports',
});
const SECTION_LABELS = Object.freeze({
  catalog: 'Catalog', pitching: 'Pitching', playlists: 'Playlists', audience: 'Audience', report: 'Reports', ask: 'Ask',
});

function _screenLabel(route, section) {
  // Ask, Audience and Reports are segments of one route ('explore').
  if (route === 'explore') return SECTION_LABELS[section] || 'Ask';
  const r = SCREEN_LABELS[route] || route;
  const s = section ? (SECTION_LABELS[section] || null) : null;
  return s && s !== r ? `${r} › ${s}` : r;
}

function _findRelease(ctx, id) {
  const pools = [
    ctx.music && ctx.music.releases,
    ctx.discography && ctx.discography.releases,
    ctx.musicCatalog && ctx.musicCatalog.releases,
  ];
  for (const pool of pools) {
    if (!Array.isArray(pool)) continue;
    const hit = pool.find((r) => r && String(r.id) === String(id));
    if (hit) return hit;
  }
  return null;
}

// ── the board snapshot (decision 18: pins + Today layout in the export) ────

/** boardSnapshot() → { storage: { key: string } } | null (nothing to carry). */
export function boardSnapshot() {
  const ls = _ls();
  if (!ls) return null;
  const storage = {};
  let n = 0;
  try {
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (!key || !BOARD_KEY_RE.test(key)) continue;
      const value = ls.getItem(key);
      if (typeof value === 'string') { storage[key] = value; n += 1; }
    }
  } catch (_) { return null; }
  return n ? { storage } : null;
}

/**
 * restoreBoardSnapshot(board) → how many keys were written. Unknown keys are
 * ignored; a missing board writes nothing (an older bundle keeps this Mac's
 * own layout).
 *
 * ALL OR NOTHING (store audit L4, 2026-09-25). Every key's current value is
 * read first; if any write fails (quota), every key is put back as it was
 * (removed when it did not exist) and this THROWS — the one exception to
 * "never throws out of here", so the caller can say the layout was not
 * restored instead of leaving half of one board over half of another.
 */
export function restoreBoardSnapshot(board) {
  const ls = _ls();
  const storage = board && typeof board === 'object' && board.storage && typeof board.storage === 'object' ? board.storage : null;
  if (!ls || !storage) return 0;
  const writes = Object.entries(storage).filter(([key, value]) => BOARD_KEY_RE.test(key) && typeof value === 'string');
  if (!writes.length) return 0;
  let before;
  try {
    before = writes.map(([key]) => [key, ls.getItem(key)]);
  } catch (_) {
    throw new Error('This Mac’s Today layout could not be read, so the layout in the export was not restored.');
  }
  let n = 0;
  try {
    for (const [key, value] of writes) { ls.setItem(key, value); n += 1; }
  } catch (_) {
    for (const [key, old] of before) {
      try {
        if (old === null || old === undefined) ls.removeItem(key);
        else ls.setItem(key, old);
      } catch (__) { /* best effort: the previous value fit before, so it fits again */ }
    }
    throw new Error('The Today layout in the export could not be written on this Mac, so this Mac keeps its own layout.');
  }
  return n;
}

/**
 * exportWorkspaceWithBoard() → the workspace export result. The one door every
 * export button should use, so board.json always rides along.
 */
export async function exportWorkspaceWithBoard() {
  const api = typeof window !== 'undefined' && window.api && window.api.workspaceTransfer;
  if (!api || typeof api.export !== 'function') return { ok: false, error: 'Export is not available here.' };
  const board = boardSnapshot();
  return board ? api.export({ board }) : api.export();
}
