// adapters/settings-adapter.js — U-70: the Settings chassis adapter.
//
// THIN BY DESIGN. This file loads the two payloads every Settings section needs
// a piece of, and nothing else: the local settings store and the workspace read
// model. Each section's OWN data source is named in U-71…U-73 and loaded by that
// section's own code — this is the spine, not a god-loader.
//
// Adapter law (CLAUDE.md · renderer rules): the ONLY async boundary, the ONLY
// place `window.api.*` is touched, and it imports no view and no screen. All
// shaping happens here; the chassis and the rows are pure string functions.
//
// NO WALL CLOCK. There is no `Date.now()`, no zero-argument `new Date()` in this
// file (RUL-08). A freshness claim on this screen comes from a capture date a
// payload actually carried, through U-08's dataset clock, or it is not made.

import { toIsoDate } from './_shared/dataset-clock.js';

/**
 * THE §4 DATA GAPS THIS SURFACE HITS, named once so ten sections cannot drift
 * into ten different sentences about the same missing read model. Each is
 * PORT-MAP §4's own finding, in the S-3 shape (what is missing · why · what it
 * would take), for a section to pass straight into U-09's typed-absent states.
 *
 * These are DESCRIPTIONS OF ABSENCE, not data. Nothing here is ever rendered as
 * a value.
 */
export const SETTINGS_GAPS = Object.freeze({
  // D-10 — freshness / mesh / fleet data is reachable only through `team.*`.
  teamGated: Object.freeze({
    id: 'D-10',
    statement: 'Team coordination is not online on this device.',
    explanation: 'The freshness board, mesh health and fleet health are reachable only through the '
      + 'team coordination channels, so a workspace that is not coordinating has no path to them. '
      + 'That is a gate, not an empty roster and not a zero.',
  }),
  // D-11 — no read model exposes token expiry / session age / re-auth-due.
  credentialExpiry: Object.freeze({
    id: 'D-11',
    statement: 'Re-authentication dates are not on the record.',
    explanation: 'Session rows carry what the health read model actually stores. Token expiry and '
      + 'when a connection is next due for re-authentication are not among them, so they are not '
      + 'shown rather than estimated.',
  }),
  // D-12 — NARROWED (1.5.2), because half of it is CLOSED.
  //
  // `window.api.storage.census()` now measures this app's on-disk footprint on
  // demand, so the disk figures on Settings › Data & storage are a live count
  // taken on this Mac. What is STILL missing is the other half: nothing
  // recounts stored ROWS per platform, so those figures remain the dated sweep
  // and keep printing the date they were counted on.
  //
  // The old sentence was not left in place. It said "nothing in this build
  // measures how much space the store takes on this disk", and that is false as
  // of the storage census — a stale honesty note is still a false statement on
  // a face, and this one would have been printed directly beside the live
  // number that refutes it.
  storeCensus: Object.freeze({
    id: 'D-12',
    statement: 'Row counts per platform have not been recounted.',
    explanation: 'Disk usage is counted live, on demand. The per-platform row counts are not: '
      + 'nothing in this build recounts the stored rows per platform, so those figures are the ones '
      + 'written down on the date beside them and have not been re-read since.',
  }),
  // O5 — the engine decisions are UNRULED. Not a missing read model: a missing
  // ruling. A control here would fake one.
  unruledDecision: Object.freeze({
    id: 'O5',
    statement: 'This decision has not been ruled.',
    explanation: 'The option is recorded and nothing is wired to it. Rendering a control here would '
      + 'present a choice as already made.',
  }),
});

function _obj(v) {
  return v && typeof v === 'object' ? v : {};
}

/**
 * loadSettingsChassisVM() → the shared spine.
 *
 * {
 *   ok:        boolean          — both reads answered
 *   settings:  object           — window.api.settings.load()
 *   workspace: object|null      — window.api.v2.workspace.load()
 *   role:      string|null      — the caller's role in the org, if the read
 *                                 model named one. NEVER defaulted to 'admin':
 *                                 defaulting a permission is how a member sees
 *                                 an admin-gated control.
 *   orgMode:   boolean|null
 *   errors:    string[]         — which read failed, by name
 * }
 *
 * Every field is `null` when the payload did not carry it. There is no `|| 0`,
 * no `|| ''` and no invented default anywhere in this function.
 */
export async function loadSettingsChassisVM() {
  const errors = [];
  const api = typeof window !== 'undefined' ? window.api : null;

  let settings = null;
  try {
    const s = await api.settings.load();
    settings = _obj(s);
  } catch (_e) {
    errors.push('settings');
  }

  let workspace = null;
  try {
    const w = await api.v2.workspace.load();
    workspace = w && typeof w === 'object' ? w : null;
  } catch (_e) {
    errors.push('workspace');
  }

  // COLD-USABILITY SEND-BACK ITEM 6 (owner audit, 2026-08-27, M-7): this used
  // to read `workspace.user.role` — a DISPLAY string ("Admin" / "Org Admin",
  // electron/v2/read-models/workspace-read-model.js's `_settingsCtx`, meant
  // for a name-tag-style greeting, capitalized and never gated on anything).
  // The actual UI-admin-gate signal is the TOP-LEVEL `workspace.role` field:
  // `loadWorkspace()`'s own header comment (D1, S8-ADMIN-DECISIONS.md) names
  // it explicitly as "the SAME advisory local-role signal… UI-gating only",
  // sourced from `resolveLocalRole(db)`, which returns the lowercase
  // 'admin' | 'member' every admin-gate comparison in the renderer (e.g.
  // screens/settings/sections/organization.js's `role === 'admin'`) expects.
  // Reading the wrong field meant an exact-case string compare against
  // "Admin"/"Org Admin" never matched 'admin', so the Organization section
  // rendered fully read-only for every genuine single-user admin — the
  // header strip said "you are Admin" while every control beneath it was
  // gated off, with no error and no explanation. `workspace.role` is the one
  // field this chassis spine's own doc comment already promises callers.
  const role = workspace && typeof workspace.role === 'string' && workspace.role !== ''
    ? workspace.role
    : null;

  return {
    ok: errors.length === 0,
    settings: settings || {},
    workspace,
    role,
    orgMode: workspace && typeof workspace.orgMode === 'boolean' ? workspace.orgMode : null,
    errors,
  };
}

/**
 * capturedAtOf(record, ...keys) → the first parseable ISO capture date among
 * `keys`, or `null`.
 *
 * Exported so ten sections resolve a capture date one way. `toIsoDate()` is
 * U-08's only door into the clock: it truncates a full instant to its UTC day,
 * round-trips to reject an impossible date, and returns `null` rather than
 * coercing a guess out of a locale string or a number.
 */
export function capturedAtOf(record, ...keys) {
  const r = _obj(record);
  for (const k of keys) {
    const iso = toIsoDate(r[k]);
    if (iso) return iso;
  }
  return null;
}

/* ═══ THE STORAGE CENSUS (1.5.2) ══════════════════════════════════════════════
 *
 * `window.api.storage.census()` walks this app's userData tree and reports what
 * is on disk, per category. It is ON DEMAND ONLY — the walk is real work, and
 * the preload comment says so in as many words — so nothing here is called from
 * a route loader that runs on every Settings pass. Settings › Data & storage
 * kicks it when that section is OPENED, and again when the owner asks for a
 * recount.
 *
 * STILL NO WALL CLOCK IN THIS FILE (RUL-08). `generatedAt` is passed through as
 * the ISO string the payload carried; the "captured just now / N min ago"
 * reading is composed at the render site from `lib.js`'s `relativeLabel()`,
 * which is the tree's one relative-time helper. That keeps the age reading
 * honest (it re-reads on every repaint instead of freezing at load time) and
 * keeps this adapter's no-clock law intact.
 */

/** The pre-migration snapshot floor `_applyPreMigrationRetention` keeps. */
export const PRE_MIGRATION_KEEP = 3;

/**
 * The one coercion in this file, and it refuses everything JavaScript would
 * happily turn into a zero: `null`, `undefined`, `''`, `true`, `[]`, `{}`.
 * A byte count of 0 is a real reading and an absent byte count is not, and
 * `Number()` cannot tell them apart.
 */
function _numeric(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * formatBytes(n) → '1.2 GB' · '412 kB' · '0 B', or `null` when `n` is not a
 * finite non-negative number.
 *
 * Base 1000, matching what macOS itself shows the owner for the same folder —
 * a size that disagrees with Finder by 7% reads as a bug in this screen. `null`
 * is returned rather than '0 B' for an absent figure, because 0 bytes is a real
 * measurement and "we did not get a number" is not.
 */
export function formatBytes(n) {
  // `Number(null)` is 0 and `Number('')` is 0, so a missing field would format
  // as a measured '0 B' if this coerced blindly. Only a number, or a string
  // that is entirely a number, is a figure.
  const v = _numeric(n);
  if (v === null || v < 0) return null;
  if (v < 1000) return `${Math.round(v)} B`;
  const units = ['kB', 'MB', 'GB', 'TB', 'PB'];
  let scaled = v / 1000;
  let i = 0;
  while (scaled >= 1000 && i < units.length - 1) {
    scaled /= 1000;
    i += 1;
  }
  // One decimal below 10 (2.4 GB), none above (412 MB) — the second decimal is
  // never a distinction the owner acts on.
  //
  // C3: the ROUNDED display value, not the raw `scaled` figure, is what has to
  // clear the next unit's floor. 999,950 B scales to 999.95 kB, which rounds
  // to "1000.0" at one decimal — printing "1000 kB" instead of promoting to
  // "1.0 MB" a hair under the boundary. Round first, THEN re-check whether the
  // rounded string reads as a full unit step, and promote to the next unit
  // when it does — so the displayed number and the displayed unit always
  // agree with each other.
  let shown = scaled < 10 ? scaled.toFixed(1) : String(Math.round(scaled));
  if (Number(shown) >= 1000 && i < units.length - 1) {
    scaled /= 1000;
    i += 1;
    shown = scaled < 10 ? scaled.toFixed(1) : String(Math.round(scaled));
  }
  return `${shown} ${units[i]}`;
}

function _int(v) {
  const n = _numeric(v);
  return n !== null && n >= 0 ? Math.round(n) : null;
}

function _str(v) {
  return typeof v === 'string' && v !== '' ? v : null;
}

/**
 * One `other`-bucket entry. These are files this app has no record of
 * creating and no recognised category for — not a claim that the owner put
 * them there by hand (recognised Chromium/Electron runtime artifacts are
 * routed to the `runtime` category upstream and never reach here; see
 * electron/v2/storage/census.js RUNTIME_NAMES). Every field is passed through
 * as data; `name` is escaped at the render site like any other external
 * string, and there is no code path by which one of these becomes an action
 * target. The app reports them and never touches them.
 */
function _shapeEntry(raw) {
  const e = _obj(raw);
  const name = _str(e.name);
  if (!name) return null;
  const bytes = _int(e.bytes);
  return {
    name,
    bytes,
    bytesLabel: formatBytes(bytes),
    mtime: _str(e.mtime),
    isDirectory: e.isDirectory === true,
    isSymlink: e.isSymlink === true,
  };
}

function _shapeCategory(raw, totalBytes) {
  const c = _obj(raw);
  const key = _str(c.key);
  if (!key) return null;
  const bytes = _int(c.bytes);
  const out = {
    key,
    // The backend names its own categories. A renderer-side label table would
    // be a second copy that drifts the first time a category is added.
    label: _str(c.label) || key,
    bytes,
    bytesLabel: formatBytes(bytes),
    files: _int(c.files),
    managedByApp: c.managedByApp !== false,
    prunable: c.prunable === true,
    truncated: c.truncated === true,
    // A share of nothing is not 0 — it is undefined, and a bar of width 0 would
    // claim a measured zero.
    share: (Number.isFinite(totalBytes) && totalBytes > 0 && bytes != null)
      ? bytes / totalBytes
      : null,
  };
  if (c.preMigrationCount !== undefined) out.preMigrationCount = _int(c.preMigrationCount);
  // Extra root: some categories (currently `logs`) sum bytes from a real
  // directory OUTSIDE `root` — census.js:690 reports its own path so the
  // provenance of the number stays truthful. Additive and only present when
  // the payload actually carries a non-empty path; a bare `null` (the common
  // case — no extra root walked) must not manufacture a provenance line.
  const externalPath = _str(c.externalPath);
  if (externalPath) out.externalPath = externalPath;
  if (Array.isArray(c.entries)) {
    out.entries = c.entries.map(_shapeEntry).filter(Boolean);
  }
  if (c.entriesOmitted !== undefined) out.entriesOmitted = _int(c.entriesOmitted) || 0;
  return out;
}

/**
 * loadStorageCensusVM() → the Data & storage disk reading.
 *
 * {
 *   ok:         true
 *   root:       string|null      — the folder that was walked
 *   generatedAt:string|null      — ISO instant the walk started
 *   elapsedMs:  number|null
 *   truncated:  boolean          — a cap stopped the walk; the totals are floors
 *   limits:     {maxDepth, maxEntries}|null
 *   totalBytes: number|null
 *   totalLabel: string|null
 *   totalFiles: number|null
 *   categories: [{ key, label, bytes, bytesLabel, files, managedByApp,
 *                  prunable, truncated, share,
 *                  preMigrationCount?, entries?, entriesOmitted? }]
 * }
 * on failure:
 * { ok:false, error:string, categories: [] }
 *
 * ERROR NORMALISATION. Three different failures — the bridge is missing, the
 * call threw, the handler answered `{ error }` — all reach the section as one
 * `{ok:false, error}` shape, so the section has one absent state to draw rather
 * than three. The message is whatever the backend said, and it is escaped at
 * the render site like every other external string.
 */
export async function loadStorageCensusVM(opts) {
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  if (!api || !api.storage || typeof api.storage.census !== 'function') {
    return { ok: false, error: 'The storage census is not available in this build.', categories: [] };
  }

  let raw;
  try {
    raw = await api.storage.census(opts);
  } catch (e) {
    return { ok: false, error: (e && e.message) ? String(e.message) : 'The census could not be run.', categories: [] };
  }

  const p = _obj(raw);
  if (p.error) return { ok: false, error: String(p.error), categories: [] };
  if (p.ok !== true) {
    return { ok: false, error: 'The census did not answer on this pass.', categories: [] };
  }

  const totalBytes = _int(p.totalBytes);
  const categories = Array.isArray(p.categories)
    // ORDER IS THE BACKEND'S. census.js emits CATEGORY_ORDER
    // (database · backups · models · browsers · partitions · logs · runtime · other)
    // "so the renderer never has to sort to be stable" — so this does not sort.
    ? p.categories.map((c) => _shapeCategory(c, totalBytes)).filter(Boolean)
    : [];

  return {
    ok: true,
    root: _str(p.root),
    generatedAt: _str(p.generatedAt),
    elapsedMs: _int(p.elapsedMs),
    truncated: p.truncated === true,
    limits: (p.limits && typeof p.limits === 'object')
      ? { maxDepth: _int(p.limits.maxDepth), maxEntries: _int(p.limits.maxEntries) }
      : null,
    totalBytes,
    totalLabel: formatBytes(totalBytes),
    totalFiles: _int(p.totalFiles),
    categories,
  };
}

/**
 * pruneStorageBackups() → { ok:true, scanned, kept, deleted, failed, invalid,
 * skipped } | { ok:false, error }.
 *
 * ARGUMENT-FREE, deliberately, and this wrapper takes none either: the backend
 * refuses a keep value crossing IPC because "a keep value crossing IPC could
 * delete every snapshot on disk". The retention policy is `backup.js`'s, not
 * this screen's, and nothing here may parameterise it.
 *
 * Every count is passed through as the backend reported it, including zeros. A
 * pass that deleted nothing must be able to SAY it deleted nothing, so `deleted`
 * is never coerced away.
 */
export async function pruneStorageBackups() {
  const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
  if (!api || !api.storage || typeof api.storage.pruneBackups !== 'function') {
    return { ok: false, error: 'Backup pruning is not available in this build.' };
  }

  let raw;
  try {
    raw = await api.storage.pruneBackups();
  } catch (e) {
    return { ok: false, error: (e && e.message) ? String(e.message) : 'The prune could not be run.' };
  }

  const p = _obj(raw);
  if (p.error) return { ok: false, error: String(p.error) };
  if (p.ok !== true) return { ok: false, error: 'The prune did not report an outcome.' };

  return {
    ok: true,
    scanned: _int(p.scanned),
    kept: _int(p.kept),
    deleted: _int(p.deleted),
    failed: _int(p.failed),
    invalid: _int(p.invalid),
    skipped: _int(p.skipped),
  };
}
