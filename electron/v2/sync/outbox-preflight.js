'use strict';

// ---------------------------------------------------------------------------
// S2-P9 A.1 — mesh-disable / oplog-trigger PREFLIGHT.
//
// This module is the step that must run and PASS before a sync outbox can ever
// be enabled on a device. It only ever REFUSES; it grants nothing, enables
// nothing, and publishes nothing. Every unresolved condition resolves to the
// refusing side (fail-closed).
//
// What it verifies and enforces:
//   (a) legacy mesh sync is disabled and stays disabled on non-admin-writer
//       devices (the retired `electron/mesh/**` publish path);
//   (b) any oplog-trigger surface that would publish CSV or manual observations
//       is gated on the designated admin-writer device identity;
//   (c) the identity surface it checks is EXACTLY ALIGN-1 Option A's stored
//       `dedup_key` column — never a provisional or inferred identity shape.
//
// -------------------------- BINDING AUTHORITY ------------------------------
// ALIGN-1 is RULED-CONFIRMED as Option A WITH Riders 1-4
// (`docs/alpha/verification/INTERNAL-ALPHA-COMPLETION-LEDGER.md`, section
// "ALIGN-1 materialization (2026-08-03)"; dossier
// `docs/alpha/ALIGN-1-DECISION-DOSSIER.md`). The bindings this file carries:
//
//   * Identity is `dedup_key` (Option A). Echo suppression's local natural key
//     is `dedup_key` and the match is an equality test on ONE indexed column
//     (dependent-work item 4). This module therefore reads identity from the
//     stored `dedup_key` column and from the `observations_live_cell` partial
//     unique index over it, and from nothing else.
//
//   * RIDER 1 — `source_row_ref` is DEMOTED OUT OF IDENTITY. It persists as an
//     attribute. This module must never read it as identity, and must refuse a
//     database whose live-cell index is built over it. See
//     `NON_IDENTITY_COLUMNS` and `E_PREFLIGHT_IDENTITY_SHAPE`.
//
//   * REGISTER M2 (the non-import `source_row_ref` derivation) is UNPINNED.
//     Nothing here assumes either branch of it: this module never derives,
//     parses, compares or even SELECTs `source_row_ref`.
//
//   * The tombstone transition is BUCKET-SCOPED, NOT UNCONDITIONAL
//     (dependent-work item 5): it does not reach across a UTC-day boundary when
//     the incoming capture also describes the new day, and the backfill branch
//     is conditional on the unpinned M2. This module therefore makes NO
//     tombstone-transition determination of any kind and computes NO UTC-day
//     bucket. Tombstone transition behavior belongs to 2.10, not here.
//
//   * `dedup_key` is NOT DERIVED HERE. Migration 042 stores it as an opaque
//     TEXT column computed upstream, and Rider 3's F-SEP pin lives in the
//     envelope's key derivation (2.10's scope). This module reads the stored
//     column; it contains no digest recipe and no field-separator byte.
//
// CSV/manual publish scope is Option A (same ledger, "Owner rulings intake
// (2026-08-03, Prompt B)" section 4, quoted verbatim): "Only the designated
// admin-writer device may publish CSV or manual observations. Every other
// device remains local-only for that data. Pull-only devices may consume
// permitted shared results but must never enqueue or publish. The existing sync
// denylist is preserved without exceptions."
//
// The existing sync denylist was `NEVER_SYNC_TABLES` in
// `electron/mesh/allowlist.js`. FU-SY-4 deleted that module; FU-SY-6 froze the
// two things this preflight actually consumed from it — the denylisted table
// NAMES and the formerly-synced table NAMES — as inert data in
// `electron/v2/sync/oplog-shape.js`. This module reads that snapshot AND pins a
// frozen expected copy, so a future weakening of the list turns this preflight
// red instead of silently widening what may publish. The legacy engine is not
// coming back; the legacy TRIGGERS in real databases are why the snapshot must.
//
// -------------------------- WHAT THIS IS NOT -------------------------------
// Migration 042's §D is the most misread rule in this area and is repeated
// here: the admin-writer predicate applies to the PUBLISH path only. Local
// SQLite stays FULLY WRITABLE on every device. Devices B and C keep collecting
// locally; they simply never publish. Nothing in this module touches local
// collection, and `enforce` never disables a local write path.
// ---------------------------------------------------------------------------

const {
  LEGACY_SYNC_DENYLIST: NEVER_SYNC_TABLES,
  LEGACY_SYNC_TABLE_CATALOG: SYNC_TABLE_BY_NAME,
  classifyOplogTrigger,
} = require('./oplog-shape');

/** ALIGN-1 Option A's identity column. The ONLY identity surface permitted. */
const IDENTITY_COLUMN = 'dedup_key';

/** Owner ruling 3's ratified local live-cell index (042). */
const LIVE_CELL_INDEX = 'observations_live_cell';

/**
 * The live-cell index's partial predicate, NORMALIZED (lowercase, whitespace
 * collapsed, quoting stripped). The check against it is EQUALITY, never
 * containment: a broadened predicate such as `superseded_by IS NULL OR 1=1`
 * still "contains" the ruled text while destroying the uniqueness it encodes.
 */
const LIVE_CELL_PREDICATE = 'superseded_by is null';

/** The mesh settings flags that must be AUTHORITATIVELY, EXPLICITLY false. */
const MESH_SETTING_FLAGS = Object.freeze(['teamSyncEnabled', 'teamAutoSyncEnabled']);

/**
 * Columns that are ATTRIBUTES, never identity. `source_row_ref` heads the list
 * by Rider 1; `captured_at` by owner ruling 3 (D4: an attribute, not identity);
 * `sync_eligibility` by dependent-work item 4 (sync metadata, contract §5).
 */
const NON_IDENTITY_COLUMNS = Object.freeze([
  'source_row_ref',
  'captured_at',
  'sync_eligibility',
  'import_run_id',
  'capture_seq',
  'id',
]);

/**
 * The local tables that carry CSV/manual observation evidence and its ledger.
 * A trigger that would enqueue any of these for publication is gated on the
 * designated admin-writer device identity.
 */
const PUBLISH_GATED_TABLES = Object.freeze([
  'observations',
  'import_runs',
  'subject_tombstones',
]);

/** 042's `collector_kind` values that the CSV/manual publish ruling scopes. */
const CSV_MANUAL_COLLECTOR_KINDS = Object.freeze(['csv_export', 'manual']);

/**
 * Frozen expected copy of the existing sync denylist
 * (`NEVER_SYNC_TABLES`, electron/mesh/allowlist.js). The ruling says the
 * denylist is "preserved without exceptions" — so a REMOVAL from the live list
 * is a preflight failure. Additions are allowed (a longer denylist is strictly
 * more refusing); removals are not.
 */
const REQUIRED_SYNC_DENYLIST = Object.freeze([
  'account_platforms',
  'accounts',
  'comments',
  'creative_analysis',
  'creative_asset_annotations',
  'export_history',
  'health_events',
  'post_visual_assets',
  'raw_scrape_results',
  'scrape_runs',
]);

const ROLE_ADMIN_WRITER = 'admin-writer';
const ROLE_PULL_ONLY = 'pull-only';

const CODES = Object.freeze({
  IDENTITY_OVERRIDE: 'E_PREFLIGHT_IDENTITY_OVERRIDE',
  IDENTITY_MISSING: 'E_PREFLIGHT_IDENTITY_MISSING',
  IDENTITY_SHAPE: 'E_PREFLIGHT_IDENTITY_SHAPE',
  DENYLIST_WEAKENED: 'E_PREFLIGHT_DENYLIST_WEAKENED',
  DENYLIST_TRIGGER: 'E_PREFLIGHT_DENYLIST_TRIGGER',
  GATED_TABLE_ALLOWLISTED: 'E_PREFLIGHT_GATED_TABLE_ALLOWLISTED',
  PUBLISH_TRIGGER: 'E_PREFLIGHT_PUBLISH_TRIGGER',
  MESH_ENABLED: 'E_PREFLIGHT_MESH_ENABLED',
  MESH_UNRESOLVED: 'E_PREFLIGHT_MESH_UNRESOLVED',
  UNCLASSIFIED_TRIGGER: 'E_PREFLIGHT_UNCLASSIFIED_TRIGGER',
  IDENTITY_SCHEMA_SHADOWED: 'E_PREFLIGHT_IDENTITY_SCHEMA_SHADOWED',
  NOT_ADMIN_WRITER: 'E_PREFLIGHT_NOT_ADMIN_WRITER',
  DB_UNAVAILABLE: 'E_PREFLIGHT_DB_UNAVAILABLE',
  PREFLIGHT_REQUIRED: 'E_PREFLIGHT_REQUIRED',
  TOKEN_INVALID: 'E_PREFLIGHT_TOKEN_INVALID',
  PASS_STALE: 'E_PREFLIGHT_PASS_STALE',
  CANDIDATE_REFUSED: 'E_PREFLIGHT_CANDIDATE_REFUSED',
});

function _err(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  return error;
}

function _text(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim() : '';
}

// ---------------------------------------------------------------------------
// SNAPSHOT-ONCE DISCIPLINE (S2-P9 A.1 r3)
//
// Every exported function reads each property of its caller-supplied input
// EXACTLY ONCE, at entry, into a plain frozen snapshot, and then uses only the
// snapshot. Nothing below this line ever touches a caller object again.
//
// The class this closes is property-getter TOCTOU: an input whose `db` accessor
// returns a safe handle to the assertion and a broadened one to the query, or
// whose `teamSyncEnabled` accessor returns `false` to the enabled-check and
// `true` to the resolved-check. One read cannot disagree with itself.
//
// The mesh flags go one step further and are captured WITHOUT INVOCATION, from
// the own-property descriptor: only a literal own data property whose value is
// the boolean `false` is a disabled flag. An accessor is not a value — it is an
// unresolved flag, and unresolved refuses.
// ---------------------------------------------------------------------------

const FLAG_ACCESSOR = Object.freeze({ present: true, accessor: true, value: undefined });
const FLAG_ABSENT = Object.freeze({ present: false, accessor: false, value: undefined });

/**
 * FOREIGN-VALUE CONFINEMENT (S2-P9 A.1-F1). A captured flag's `value` is kept
 * ONLY when it is a primitive — precisely the shape a literal explicit `false`
 * (the only value that can ever pass, see below) can have. A non-primitive
 * `descriptor.value` (an object, array or function the CALLER owns) is never
 * placed in the snapshot at all: it is recorded as `foreign: true` with
 * `value: undefined` instead.
 *
 * CLOSES: `_snapshotInput` deep-freezes every snapshot field it owns —
 * INCLUDING, until this fix, whatever object a caller happened to have parked
 * as the literal value of `teamSyncEnabled`/`teamAutoSyncEnabled`. That value
 * was captured BY REFERENCE into the snapshot and then walked and frozen by
 * `_deepFreezeOwned` right alongside this module's own constructed structures
 * — an evaluation that is supposed to be read-only irreversibly freezing an
 * object the CALLER still owns and may need to mutate. A flag's value is only
 * ever meaningfully a boolean (anything else is already MESH_UNRESOLVED), so
 * refusing to retain a non-primitive reference at all costs nothing in
 * behavior and removes the class of caller-object mutation entirely — the
 * same "only what this module constructed is ever frozen" rule the `db`
 * handle already gets, extended to a value nested one level deeper.
 */
function _capturedFlagValue(raw) {
  return raw === null || (typeof raw !== 'object' && typeof raw !== 'function') ? raw : undefined;
}

function _snapshotMeshFlags(settings) {
  const isObject = settings !== null && typeof settings === 'object' && !Array.isArray(settings);
  if (!isObject) return Object.freeze({ supplied: false, flags: null });
  const flags = {};
  for (const flag of MESH_SETTING_FLAGS) {
    const descriptor = Object.getOwnPropertyDescriptor(settings, flag);
    if (!descriptor) {
      flags[flag] = FLAG_ABSENT;
    } else if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      // An accessor property. It is NOT read: invoking it would be the very
      // double-read this discipline removes, and its result is not a literal.
      flags[flag] = FLAG_ACCESSOR;
    } else {
      const value = _capturedFlagValue(descriptor.value);
      flags[flag] = Object.freeze({
        present: true,
        accessor: false,
        value,
        foreign: value === undefined && descriptor.value !== undefined,
      });
    }
  }
  return Object.freeze({ supplied: true, flags: Object.freeze(flags) });
}

/** The mesh-flag snapshot an explicit, authoritative disable produces. */
function _disabledMeshFlags() {
  const flags = {};
  for (const flag of MESH_SETTING_FLAGS) flags[flag] = Object.freeze({ present: true, accessor: false, value: false });
  return Object.freeze({ supplied: true, flags: Object.freeze(flags) });
}

/**
 * Coerce a caller-supplied scalar to an owned string EXACTLY ONCE. A value whose
 * `toString` is a getter is invoked here and nowhere else, so it cannot answer
 * differently on a later read.
 */
function _ownedString(value) {
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch (_) {
    return '<unstringifiable>';
  }
}

/**
 * Freeze an INTERNALLY OWNED structure and everything nested inside it. Only
 * values this module constructed are ever passed here — a caller's database
 * handle is explicitly excluded, because freezing someone else's live handle
 * would be a mutation of a caller object rather than a defense of ours.
 */
function _deepFreezeOwned(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      _deepFreezeOwned(descriptor.value, seen);
    }
  }
  return value;
}

/**
 * Read every caller-controlled input EXACTLY ONCE into a DEEP-FROZEN plain
 * object. This is the only place a property of a caller object is ever read.
 *
 * MATERIALIZATION (S2-P9 A.1 amendment): every caller-supplied aggregate is
 * copied into an owned plain structure with per-element string coercion at this
 * one chokepoint. A caller array whose elements are accessors therefore fires
 * those accessors HERE, once, before any evaluation — never later, mid-decision.
 * The resulting snapshot is deep-frozen, so a caller that later obtains a
 * reference to it (through a pass record) can neither re-point nor edit it.
 */
function _snapshotInput(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const db = source.db;
  const settings = source.settings;
  const deviceId = source.deviceId;
  const adminWriterDeviceId = source.adminWriterDeviceId;
  const syncDenylist = source.syncDenylist;
  const identityColumn = source.identityColumn;
  const localPeerId = source.localPeerId;
  const limit = source.limit;

  const denylistSource = syncDenylist === undefined ? NEVER_SYNC_TABLES : syncDenylist;
  // `Object.keys` materializes own enumerable key STRINGS into a fresh array;
  // the source object is never read again and its values are never touched.
  const denylist = denylistSource !== null && typeof denylistSource === 'object'
    ? Array.from(Object.keys(denylistSource), (name) => _ownedString(name)).sort()
    : [];

  const snapshot = {
    db: db === undefined ? null : db,
    mesh: _snapshotMeshFlags(settings === undefined ? null : settings),
    deviceId: _text(deviceId),
    adminWriterDeviceId: _text(adminWriterDeviceId),
    denylist,
    identityColumnSupplied: identityColumn !== undefined,
    identityColumn: identityColumn === undefined ? undefined : _ownedString(identityColumn),
    localPeerId: typeof localPeerId === 'string' && localPeerId ? localPeerId : null,
    limit: Number(limit) || 1000,
  };
  // Deep-freeze everything owned. `db` is a caller handle, not ours to freeze.
  for (const key of Object.keys(snapshot)) {
    if (key !== 'db') _deepFreezeOwned(snapshot[key]);
  }
  return Object.freeze(snapshot);
}

/** The same snapshot with the mesh flags authoritatively disabled. */
function _withMeshDisabled(snapshot) {
  const derived = { ...snapshot, mesh: _disabledMeshFlags() };
  for (const key of Object.keys(derived)) {
    if (key !== 'db') _deepFreezeOwned(derived[key]);
  }
  return Object.freeze(derived);
}

/**
 * Resolve this device's publish role. FAIL-CLOSED: anything other than an exact
 * match between a non-empty device identity and a non-empty designated
 * admin-writer identity resolves to `pull-only`. An absent designation does NOT
 * promote anybody — "every other device remains local-only for that data".
 *
 * THE REASONS ARE CLAIMS ABOUT THIS MAC, NEVER ABOUT THE ORGANIZATION.
 *
 * `adminWriterDeviceId` is a LOCAL derived cache and it is two-valued by
 * construction (identity/orchestrator.js R5): this Mac's own device id when the
 * CLOUD says this Mac's row holds `evidence_writer_at`, and null otherwise. It
 * is never another Mac's identity — writing an install id in there is the
 * documented trap that silently demotes a real writer to pull-only.
 *
 * So a null designation means "this Mac is not the writer", and it does NOT
 * mean "this organization has no writer". The old reason here said the second,
 * and the two-user proof caught it being reported for a teammate whose org
 * demonstrably had a writer she was not permitted to see (0003's
 * `devices_select_member` narrows a non-admin's roster to their own rows). The
 * refusal was fail-closed either way; the stated reason was simply false.
 */
function resolveDeviceRole({ deviceId, adminWriterDeviceId } = {}) {
  const device = _text(deviceId);
  const designated = _text(adminWriterDeviceId);
  if (!device) {
    return { role: ROLE_PULL_ONLY, deviceId: null, adminWriterDeviceId: designated || null, reason: 'device identity unresolved' };
  }
  if (!designated) {
    return { role: ROLE_PULL_ONLY, deviceId: device, adminWriterDeviceId: null, reason: 'this device holds no admin-writer designation' };
  }
  if (device !== designated) {
    return { role: ROLE_PULL_ONLY, deviceId: device, adminWriterDeviceId: designated, reason: 'device is not the designated admin-writer' };
  }
  return { role: ROLE_ADMIN_WRITER, deviceId: device, adminWriterDeviceId: designated, reason: 'device matches the designated admin-writer' };
}

/**
 * CATALOG-NAME COMPARISON FOLDED TO SQLITE IDENTIFIER RULES (S2-P9 A.1-F1
 * round two). SQLite resolves unqualified table/index names case-
 * INSENSITIVELY (ASCII case folding) regardless of how they were spelled at
 * CREATE time — the same folding `COLLATE NOCASE` performs. A binary-collated
 * `name = ?` comparison, by contrast, is exact-case, so it can find one
 * spelling of a name while SQLite itself resolves an unqualified reference to
 * a DIFFERENTLY-CASED object of the same name. Every catalog-name comparison
 * this module makes is folded here so it always agrees with what SQLite's
 * own unqualified resolution would find.
 */
function _hasTable(db, table) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE").get(table);
  return !!row;
}

/**
 * Tokenize a SQL fragment into single-quoted literals, quoted identifiers
 * (per SQLite's own quoting rules — `"..."`, `` `...` `` with the doubled-
 * delimiter escape decoded, and `[...]` with no internal escape), comments
 * (dropped to a single separating space), and plain SQL text (S2-P9 A.1-F1
 * round two).
 *
 * Returns `null` for an unterminated quoted identifier or bracket — ambiguous
 * input fails closed rather than being resolved by inference, mirroring
 * `electron/mesh/oplog.js`'s `_sqlTokens`.
 *
 * TOKEN-STRUCTURE WHERE-EXTRACTION (round two). The prior extractor searched
 * NORMALIZED TEXT for the last ` where ` occurrence after every quote
 * character had already been stripped — so a quoted column name whose
 * CONTENT happens to spell a where-clause (`" WHERE superseded_by IS
 * NULL"`, one identifier, quoted) became textually indistinguishable from a
 * real ` WHERE ` keyword once its delimiters were gone, letting an
 * always-false index (`WHERE 0=1 AND "<disguised text>"`) extract the
 * disguised text as though it were the enforced predicate. This tokenizer
 * keeps quoted-identifier content in its own opaque `ident` token, never
 * merged into the plain-text stream the WHERE keyword is searched in, so
 * identifier content can never satisfy that search.
 */
function _tokenizeSqlFragment(text) {
  const raw = String(text == null ? '' : text);
  const tokens = [];
  let buffer = '';
  const flush = () => {
    if (buffer.length) {
      tokens.push({ kind: 'text', text: buffer });
      buffer = '';
    }
  };
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "'") {
      flush();
      let j = i + 1;
      while (j < raw.length) {
        if (raw[j] === "'") {
          if (raw[j + 1] === "'") { j += 2; continue; }
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'literal', text: raw.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === '"' || ch === '`') {
      flush();
      const delim = ch;
      let j = i + 1;
      let content = '';
      let closed = false;
      while (j < raw.length) {
        if (raw[j] === delim) {
          if (raw[j + 1] === delim) { content += delim; j += 2; continue; }
          closed = true;
          j += 1;
          break;
        }
        content += raw[j];
        j += 1;
      }
      if (!closed) return null; // unterminated quoted identifier — ambiguous, fail closed
      tokens.push({ kind: 'ident', text: content });
      i = j;
      continue;
    }
    if (ch === '[') {
      flush();
      const close = raw.indexOf(']', i + 1);
      if (close === -1) return null; // unterminated bracket identifier — ambiguous, fail closed
      tokens.push({ kind: 'ident', text: raw.slice(i + 1, close) });
      i = close + 1;
      continue;
    }
    if (ch === '-' && raw[i + 1] === '-') {
      flush();
      const newline = raw.indexOf('\n', i);
      tokens.push({ kind: 'text', text: ' ' });
      i = newline === -1 ? raw.length : newline;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      flush();
      const close = raw.indexOf('*/', i + 2);
      tokens.push({ kind: 'text', text: ' ' });
      i = close === -1 ? raw.length : close + 2;
      continue;
    }
    buffer += ch;
    i += 1;
  }
  flush();
  return tokens;
}

/**
 * ASCII-ONLY case fold (S2-P9-A1-F1 r3): folds exactly the byte range SQLite
 * itself folds for identifier and keyword comparison — `A`-`Z` (U+0041-U+005A)
 * to `a`-`z` — and leaves every other code point untouched, byte-exact.
 *
 * `String.prototype.toLowerCase()` performs full Unicode case folding, a
 * broader fold than SQLite's own comparison rules perform. Feeding that
 * broader fold into the predicate comparison below would let a non-ASCII
 * code point that Unicode folds to an ASCII letter satisfy a comparison
 * SQLite itself would never treat as equal. This is the only fold this
 * module performs feeding the identity-shape comparison; every other code
 * point compares byte-exact.
 */
function _asciiFold(text) {
  const source = String(text == null ? '' : text);
  let out = '';
  for (const ch of source) {
    const code = ch.codePointAt(0);
    out += (code >= 0x41 && code <= 0x5a) ? String.fromCharCode(code + 32) : ch;
  }
  return out;
}

/**
 * SQLite's OWN whitespace set (S2-P9-A1-F2), used everywhere the identity-
 * shape comparison collapses or trims whitespace: exactly the FIVE ASCII
 * code points space (0x20), tab (0x09), newline (0x0a), form feed (0x0c)
 * and carriage return (0x0d). Every other code point — including every code
 * point the JS runtime's `\s` class treats as whitespace, such as the
 * non-breaking space U+00A0 — is NOT collapsed or trimmed and instead
 * compares byte-exact, because SQLite itself lexes it as an identifier
 * character, not a separator. Vertical tab (U+000B) is explicitly NOT a
 * member of this set: SQLite's tokenizer (the aiClass table in tokenize.c)
 * classifies 0x0B as CC_ILLEGAL, not CC_SPACE — a bare vertical tab is
 * rejected as an "unrecognized token", so it must not be treated as
 * whitespace here. `String.prototype.trim()` and the `\s` regex class both
 * strip the broader Unicode set (which does include vertical tab); using
 * either here would let a predicate or trigger fragment differing only by
 * such a code point fold equal to a space-separated form the identity-shape
 * check treats as distinct — the exact direct analog of `_asciiFold` above,
 * and the only whitespace handling this module performs feeding the
 * identity-shape comparison.
 */
const SQLITE_WHITESPACE_RUN_RE = /[ \t\n\f\r]+/g;
const SQLITE_WHITESPACE_LEADING_RE = /^[ \t\n\f\r]+/;
const SQLITE_WHITESPACE_TRAILING_RE = /[ \t\n\f\r]+$/;
const SQLITE_TRAILING_SEMI_RE = /;[ \t\n\f\r]*$/;

/** Collapse runs of ONLY SQLite's own whitespace set to a single space. */
function _collapseSqliteWhitespace(text) {
  return String(text == null ? '' : text).replace(SQLITE_WHITESPACE_RUN_RE, ' ');
}

/** Trim ONLY SQLite's own whitespace set from both ends. */
function _trimSqliteWhitespace(text) {
  return String(text == null ? '' : text)
    .replace(SQLITE_WHITESPACE_LEADING_RE, '')
    .replace(SQLITE_WHITESPACE_TRAILING_RE, '');
}

function _parenBalanced(text) {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * The normalized partial predicate of a `CREATE ... INDEX ... WHERE <pred>`
 * statement, with redundant wrapping parentheses removed so `(x IS NULL)` and
 * `x IS NULL` compare EQUAL while `x IS NULL OR 1=1` does not.
 *
 * TOKEN-STRUCTURE, NOT TEXTUAL SEARCH (S2-P9 A.1-F1 round two): the WHERE
 * keyword is located by scanning `\bwhere\b` ONLY inside `text`-kind tokens
 * from `_tokenizeSqlFragment` — never inside an `ident` (quoted identifier)
 * or `literal` token. Quoted-identifier content is opaque to this search by
 * construction, so no identifier's content can ever supply the clause
 * boundary the predicate is read from. Comments are already excluded: the
 * tokenizer drops them to a single separating space before any text is ever
 * scanned, so a comment cannot supply a fake boundary either.
 *
 * Returns the predicate's TOKEN SEGMENTS (each carrying the `kind` —
 * `text`, `ident`, or `literal` — it came from), or `null` when there is no
 * predicate to read. `_partialPredicateOf` folds these into the same display
 * string this function has always produced; `_predicateMatchesRuled` uses the
 * per-segment `kind` to decide whether the predicate can EQUAL the ruled
 * predicate at all (see that function's own doc comment).
 */
function _predicateSegments(indexSql) {
  const tokens = _tokenizeSqlFragment(indexSql);
  if (tokens === null) return null; // ambiguous quoting anywhere in the statement — fail closed

  let whereTokenIndex = -1;
  let whereCharEnd = -1;
  const wordRe = /\bwhere\b/gi;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== 'text') continue;
    wordRe.lastIndex = 0;
    let match;
    let last = null;
    while ((match = wordRe.exec(token.text)) !== null) last = match;
    if (last) {
      whereTokenIndex = index;
      whereCharEnd = last.index + last[0].length;
    }
  }
  if (whereTokenIndex === -1) return null;

  const segments = [{ kind: 'text', text: tokens[whereTokenIndex].text.slice(whereCharEnd) }];
  for (let index = whereTokenIndex + 1; index < tokens.length; index += 1) {
    segments.push({ kind: tokens[index].kind, text: tokens[index].text });
  }
  return segments;
}

/** Fold predicate token segments into the display/comparison string. */
function _foldPredicateSegments(segments) {
  let predicate = _trimSqliteWhitespace(
    _collapseSqliteWhitespace(
      _asciiFold(segments.map((segment) => segment.text).join(''))
        .replace(SQLITE_TRAILING_SEMI_RE, ''),
    ),
  );

  while (predicate.startsWith('(') && predicate.endsWith(')')) {
    const inner = _trimSqliteWhitespace(predicate.slice(1, -1));
    if (!_parenBalanced(inner)) break;
    predicate = inner;
  }
  return predicate;
}

function _partialPredicateOf(indexSql) {
  const segments = _predicateSegments(indexSql);
  if (segments === null) return null;
  return _foldPredicateSegments(segments);
}

/**
 * TOKEN-SEQUENCE EQUALITY (S2-P9-A1-F1 r3). The ruled live-cell predicate
 * (`LIVE_CELL_PREDICATE`) is a specific multi-token structure: three bare,
 * unquoted words. The prior check compared `_partialPredicateOf`'s FOLDED
 * DISPLAY STRING against the ruled predicate — a string built by
 * concatenating every token's raw text, `ident` and `literal` tokens
 * included, before folding. That let a SINGLE quoted identifier whose
 * CONTENT happens to spell the ruled words (`("superseded_by is null")`, one
 * identifier token) compare equal to the three-word bare sequence: a live
 * cell that enforces uniqueness over the ruled predicate's TEXT rather than
 * its MEANING, with two live duplicate rows possible underneath a clean
 * pass.
 *
 * This function is the ONLY one the identity-shape check consults for the
 * pass/fail decision. It requires EVERY token in the predicate's span to be
 * plain `text` — an `ident` or `literal` token anywhere in the span means
 * the predicate's token STRUCTURE already differs from the ruled bare-word
 * sequence, and it returns `false` immediately, never reaching a string
 * comparison a quoted identifier's content could win. Only an all-`text`
 * predicate is folded (via `_foldPredicateSegments`, ASCII-only — see
 * `_asciiFold` — never `toLowerCase()`) and compared for equality.
 * `_partialPredicateOf`'s display string is unaffected and keeps its
 * existing shape for messaging and the mixed-token diagnostics in §11.1.
 */
function _predicateMatchesRuled(indexSql) {
  const segments = _predicateSegments(indexSql);
  if (segments === null) return false;
  if (!segments.every((segment) => segment.kind === 'text')) return false;
  return _foldPredicateSegments(segments) === LIVE_CELL_PREDICATE;
}

/**
 * Read the identity surface. This is the ONLY place identity is read, and it
 * reads `dedup_key` and the live-cell index over it — nothing else.
 *
 * The read is STRUCTURAL, not textual: `pragma index_list('observations')`
 * proves the index exists, is UNIQUE, is PARTIAL and belongs to `observations`;
 * `pragma index_info` proves its column list; and the stored partial predicate
 * is normalized and compared for EQUALITY against the ruled predicate.
 */
/**
 * True when a TEMP table named `table` exists. `sqlite_temp_master` is the
 * temp-schema counterpart of `sqlite_master` and is never reached by a query
 * against `sqlite_master` alone.
 */
function _hasTempTable(db, table) {
  const row = db.prepare("SELECT name FROM sqlite_temp_master WHERE type = 'table' AND name = ? COLLATE NOCASE").get(table);
  return !!row;
}

/**
 * SCHEMA-PINNED (S2-P9 A.1-F1). Every identity read below resolves in the
 * DECLARED `main` schema, explicitly, via the pragma table-valued functions'
 * own schema-name argument — never left unqualified.
 *
 * CLOSES: `pragma_table_info`, `pragma_index_list` and `pragma_index_info`,
 * called unqualified, resolve against a TEMP table or index of the same name
 * FIRST when one exists — SQLite's own temp-shadows-main precedence — while
 * the `sqlite_master` reads beside them (for the index's stored SQL, and for
 * table existence) are hard-scoped to the main schema by construction. A
 * same-named TEMP table carrying its own same-named partial UNIQUE index
 * therefore let the unqualified pragmas answer with the TEMP index's
 * uniqueness, partiality and columns while the `sqlite_master` read supplied
 * the MAIN schema's actual (non-unique, unrelated) index SQL — one identity
 * surface stitched together out of two different schemas' answers, passing
 * clean. Pinning every pragma to `main` removes the ambiguity structurally;
 * a same-named TEMP shadow is additionally REFUSED outright below rather
 * than silently tolerated, because its mere presence is the adversarial
 * condition this precedence rule exists to exploit.
 */
function readIdentitySurface(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw _err(CODES.DB_UNAVAILABLE, 'a sqlite database handle with .prepare() is required');
  }
  const schemaShadowed = _hasTempTable(db, 'observations');
  if (!_hasTable(db, 'observations')) {
    return {
      present: false,
      identityColumn: IDENTITY_COLUMN,
      columns: [],
      indexPresent: false,
      indexColumns: [],
      indexSql: null,
      unique: false,
      partial: false,
      predicate: null,
      predicateMatchesRuled: false,
      schemaShadowed,
    };
  }
  if (schemaShadowed) {
    // FAIL CLOSED: a TEMP table of the same name makes every unqualified
    // pragma read ambiguous. Refuse before trusting ANY of them, rather than
    // resolve the ambiguity by inference.
    return {
      present: true,
      identityColumn: IDENTITY_COLUMN,
      columns: [],
      indexPresent: false,
      indexColumns: [],
      indexSql: null,
      unique: false,
      partial: false,
      predicate: null,
      predicateMatchesRuled: false,
      schemaShadowed,
    };
  }
  const columns = db.prepare("SELECT name FROM pragma_table_info('observations', 'main')").all().map((row) => row.name);
  // Scoped to `observations` in the `main` schema BY CONSTRUCTION: an index
  // of the same name belonging to some other table, or a TEMP-schema index,
  // simply does not appear in this list.
  const indexList = db.prepare("SELECT * FROM pragma_index_list('observations', 'main')").all();
  const entry = indexList.find((row) => row.name === LIVE_CELL_INDEX) || null;
  if (!entry) {
    return {
      present: true,
      identityColumn: IDENTITY_COLUMN,
      columns,
      indexPresent: false,
      indexColumns: [],
      indexSql: null,
      unique: false,
      partial: false,
      predicate: null,
      predicateMatchesRuled: false,
      schemaShadowed,
    };
  }
  const indexColumns = db
    .prepare(`SELECT name FROM pragma_index_info('${LIVE_CELL_INDEX}', 'main')`)
    .all()
    .map((row) => row.name);
  const indexRow = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
  ).get(LIVE_CELL_INDEX) || null;
  const indexSql = indexRow && typeof indexRow.sql === 'string' ? indexRow.sql : null;
  return {
    present: true,
    identityColumn: IDENTITY_COLUMN,
    columns,
    indexPresent: true,
    indexColumns,
    indexSql,
    unique: Number(entry.unique) === 1,
    partial: Number(entry.partial) === 1,
    predicate: _partialPredicateOf(indexSql),
    predicateMatchesRuled: _predicateMatchesRuled(indexSql),
    schemaShadowed,
  };
}

function _identityBlockers(surface) {
  const blockers = [];
  if (!surface.present) {
    blockers.push({
      code: CODES.IDENTITY_MISSING,
      detail: 'the observations table does not exist; migration 042 must be applied before an outbox can be enabled',
    });
    return blockers;
  }
  if (surface.schemaShadowed) {
    blockers.push({
      code: CODES.IDENTITY_SCHEMA_SHADOWED,
      detail:
        'a TEMP table named observations shadows the main-schema table; an unqualified identity read is ambiguous ' +
        'between the two schemas and is refused rather than resolved by inference',
    });
    return blockers;
  }
  if (!surface.columns.includes(IDENTITY_COLUMN)) {
    blockers.push({
      code: CODES.IDENTITY_MISSING,
      detail: `observations has no ${IDENTITY_COLUMN} column; ALIGN-1 Option A identity is unavailable`,
    });
  }
  if (!surface.indexPresent || surface.indexColumns.length === 0) {
    blockers.push({
      code: CODES.IDENTITY_SHAPE,
      detail: `${LIVE_CELL_INDEX} is absent from observations; the live-cell uniqueness ALIGN-1 keys on is unenforced`,
    });
    return blockers;
  }
  if (!surface.unique) {
    blockers.push({
      code: CODES.IDENTITY_SHAPE,
      detail: `${LIVE_CELL_INDEX} is not UNIQUE; a non-unique index enforces no live-cell identity at all`,
    });
  }
  const exact = surface.indexColumns.length === 1 && surface.indexColumns[0] === IDENTITY_COLUMN;
  if (!exact) {
    const demoted = surface.indexColumns.filter((column) => NON_IDENTITY_COLUMNS.includes(column));
    blockers.push({
      code: CODES.IDENTITY_SHAPE,
      detail:
        `${LIVE_CELL_INDEX} covers [${surface.indexColumns.join(', ')}] but ALIGN-1 Option A identity is exactly ` +
        `[${IDENTITY_COLUMN}]` +
        (demoted.length
          ? `; [${demoted.join(', ')}] is demoted out of identity (Rider 1 for source_row_ref, owner ruling 3 for captured_at)`
          : ''),
    });
  }
  if (!surface.partial) {
    blockers.push({
      code: CODES.IDENTITY_SHAPE,
      detail: `${LIVE_CELL_INDEX} is not partial on "${LIVE_CELL_PREDICATE}"; a full unique index makes supersession unrecordable`,
    });
  } else if (!surface.predicateMatchesRuled) {
    blockers.push({
      code: CODES.IDENTITY_SHAPE,
      detail:
        `${LIVE_CELL_INDEX}'s partial predicate normalizes to "${surface.predicate}" but the ruled ` +
        `live-cell predicate is exactly "${LIVE_CELL_PREDICATE}"; a broadened predicate silently ` +
        'widens what may coexist as live and is refused',
    });
  }
  return blockers;
}

function _denylistBlockers(live) {
  const blockers = [];
  const missing = REQUIRED_SYNC_DENYLIST.filter((table) => !live.includes(table));
  if (missing.length) {
    blockers.push({
      code: CODES.DENYLIST_WEAKENED,
      detail:
        `the existing sync denylist lost [${missing.join(', ')}]; the CSV/manual ruling preserves it without exceptions`,
    });
  }
  const allowlisted = PUBLISH_GATED_TABLES.filter((table) => !!SYNC_TABLE_BY_NAME[table]);
  if (allowlisted.length) {
    blockers.push({
      code: CODES.GATED_TABLE_ALLOWLISTED,
      detail: `[${allowlisted.join(', ')}] must never appear in the legacy mesh sync allowlist`,
    });
  }
  return { blockers, denylist: [...live] };
}

/** The schemas a trigger can live in. TEMP triggers are invisible in `sqlite_master`. */
const TRIGGER_SCHEMAS = Object.freeze([
  { origin: 'main', catalog: 'sqlite_master' },
  { origin: 'temp', catalog: 'sqlite_temp_master' },
]);

/**
 * Every trigger in the database — PERSISTENT AND TEMP — with the table it fires
 * on, its stored body, and its classification. Read by table name rather than
 * by trigger-name convention so a differently-named trigger on a denylisted or
 * publish-gated table is caught too; read from `sqlite_temp_master` as well
 * because a TEMP trigger on a gated table publishes exactly as effectively as a
 * persistent one while being absent from `sqlite_master`.
 *
 * CLASSIFICATION IS GENERATOR EQUALITY (r3): a trigger counts as one of this
 * codebase's own oplog triggers only when its stored statement, byte-normalized,
 * EQUALS what `electron/mesh/oplog.js` would itself generate for that table at
 * some trigger position. Names are not consulted and bodies are not probed for
 * substrings, so neither the installer's naming convention over an arbitrary
 * body nor oplog-looking text inside a string literal can pass as generated.
 */
function readTriggers(db, options = {}) {
  const handle = db;
  const source = options !== null && typeof options === 'object' ? options : {};
  const localPeerId = typeof source.localPeerId === 'string' && source.localPeerId ? source.localPeerId : null;

  const rows = [];
  for (const { origin, catalog } of TRIGGER_SCHEMAS) {
    const found = handle.prepare(
      `SELECT name, tbl_name, sql FROM ${catalog} WHERE type = 'trigger' ORDER BY name ASC`,
    ).all();
    for (const row of found) {
      const sql = typeof row.sql === 'string' ? row.sql : null;
      const classification = classifyOplogTrigger({ db: handle, table: row.tbl_name, sql, localPeerId });
      rows.push({
        name: row.name,
        table: row.tbl_name,
        origin,
        sql,
        isOplogTrigger: classification.isOplogTrigger,
        matchedOp: classification.matchedOp,
        classifiedBy: classification.isOplogTrigger ? ['generator-equality'] : [],
      });
    }
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.origin < b.origin ? -1 : 1));
}

function _label(trigger) {
  return `${trigger.name}(${trigger.table}${trigger.origin === 'temp' ? ', TEMP' : ''})`;
}

function _triggerBlockers(triggers, { role, denylist }) {
  const blockers = [];
  const denied = new Set(denylist);
  const gated = new Set(PUBLISH_GATED_TABLES);

  const denylistHits = triggers.filter((trigger) => denied.has(trigger.table));
  if (denylistHits.length) {
    blockers.push({
      code: CODES.DENYLIST_TRIGGER,
      detail: `triggers on denylisted tables: ${denylistHits.map(_label).join(', ')}`,
      triggers: denylistHits.map((t) => t.name),
    });
  }

  const gatedHits = triggers.filter((trigger) => gated.has(trigger.table));
  if (gatedHits.length && role !== ROLE_ADMIN_WRITER) {
    blockers.push({
      code: CODES.PUBLISH_TRIGGER,
      detail:
        `triggers that would enqueue CSV/manual observations exist on a ${role} device: ` +
        `${gatedHits.map(_label).join(', ')}; only the designated admin-writer device may publish`,
      triggers: gatedHits.map((t) => t.name),
    });
  }

  // A trigger on a watched table that this preflight cannot AFFIRMATIVELY
  // classify as one of the oplog installer's own is not an enforcement target:
  // it may be a local audit trigger with nothing to do with sync. It is
  // reported for adjudication and left intact — dropping it would be an
  // unreviewed destructive act on someone else's schema.
  const watched = [...new Set([...denylistHits, ...gatedHits])];
  const unclassified = watched.filter((trigger) => !trigger.isOplogTrigger);
  if (unclassified.length) {
    blockers.push({
      code: CODES.UNCLASSIFIED_TRIGGER,
      detail:
        `triggers on gated/denylisted tables that are NOT recognizable as sync-oplog triggers: ` +
        `${unclassified.map(_label).join(', ')}; they require owner adjudication and are left intact ` +
        '(enforcement drops only affirmatively classified oplog/publish triggers)',
      triggers: unclassified.map((t) => t.name),
    });
  }

  const enforceable = watched.filter(
    (trigger) => trigger.isOplogTrigger
      && (denied.has(trigger.table) || (gated.has(trigger.table) && role !== ROLE_ADMIN_WRITER)),
  );

  return { blockers, denylistHits, gatedHits, unclassified, enforceable };
}

/**
 * Legacy mesh publish must be off before an outbox is enabled.
 *
 * On a non-admin-writer device this is the ruling's own rule. On the
 * admin-writer device it is refused as well, because enabling the outbox while
 * the retired mesh publish path is live is exactly the dual-publish hazard this
 * disable step exists for. Refusing more is always safe: this module grants
 * nothing.
 */
const MESH_DISABLE_PATCH = Object.freeze({ teamSyncEnabled: false, teamAutoSyncEnabled: false });

function _meshBlockers(mesh, role) {
  const blockers = [];
  if (!mesh.supplied) {
    blockers.push({
      code: CODES.MESH_UNRESOLVED,
      detail:
        `the legacy mesh sync settings were not supplied on a ${role} device; ` +
        'an absent settings object is UNRESOLVED, not disabled — only an authoritative explicit ' +
        `false for [${MESH_SETTING_FLAGS.join(', ')}] may pass`,
      settingsPatch: { ...MESH_DISABLE_PATCH },
    });
    return blockers;
  }

  // ONE snapshotted value per flag, taken without invoking anything.
  const enabled = MESH_SETTING_FLAGS.filter((flag) => mesh.flags[flag].value === true);
  if (enabled.length) {
    blockers.push({
      code: CODES.MESH_ENABLED,
      detail:
        `legacy mesh sync is enabled (${enabled.join(', ')}) on a ${role} device; ` +
        'it must be disabled and stay disabled before an outbox may be enabled',
      settingsPatch: { ...MESH_DISABLE_PATCH },
    });
  }

  // FAIL-CLOSED: a missing flag, `undefined`, `null`, `0`, `'false'` — anything
  // that is not LITERALLY the boolean `false` — is an UNRESOLVED setting.
  // Treating it as "disabled" would let an unmigrated or truncated store
  // silently pass. An ACCESSOR is unresolved too: a getter is not a literal
  // value, it is a value that may differ on the next read, and a flag that can
  // answer `false` now and `true` later has never been authoritatively disabled.
  const unresolved = MESH_SETTING_FLAGS.filter((flag) => {
    const captured = mesh.flags[flag];
    return !captured.present || captured.accessor || typeof captured.value !== 'boolean';
  });
  if (unresolved.length) {
    blockers.push({
      code: CODES.MESH_UNRESOLVED,
      detail:
        `legacy mesh sync settings are unresolved on a ${role} device: ` +
        `${unresolved.map((flag) => `${flag}=${mesh.flags[flag].accessor ? '<accessor>' : JSON.stringify(mesh.flags[flag].value)}`).join(', ')}; ` +
        'an absent, non-boolean or accessor-backed flag is not a disabled flag — only an authoritative explicit false passes',
      settingsPatch: { ...MESH_DISABLE_PATCH },
    });
  }

  return blockers;
}

/**
 * Evaluate the preflight. Pure with respect to the database: it reads only.
 *
 * @param {object}  input
 * @param {object}  input.db                    sqlite handle (node:sqlite shape)
 * @param {object}  [input.settings]            app settings (teamSyncEnabled, ...)
 * @param {string}  [input.deviceId]            this device's identity
 * @param {string}  [input.adminWriterDeviceId] the DESIGNATED admin-writer identity
 * @param {object}  [input.syncDenylist]        defaults to the live NEVER_SYNC_TABLES
 * @param {string}  [input.identityColumn]      must be `dedup_key` if supplied
 * @returns {{ok:boolean, role:string, blockers:Array, identity:object, denylist:string[], triggers:Array}}
 */
function evaluateOutboxPreflight(input = {}) {
  return _evaluateSnapshot(_snapshotInput(input));
}

/**
 * The evaluation proper. It sees ONLY a frozen snapshot — never a caller
 * object — so every internal re-run (`enforceOutboxPreflight`'s "after" pass,
 * `revalidatePreflightPass`'s fresh authoritative check) evaluates exactly the
 * inputs the original assertion saw, on exactly the handle it captured.
 */
function _evaluateSnapshot(snapshot) {
  const db = snapshot.db;

  // An identity-column override is refused OUTRIGHT rather than honored: the
  // identity surface is ruled, not caller-selectable (ALIGN-1 Option A).
  if (snapshot.identityColumnSupplied && snapshot.identityColumn !== IDENTITY_COLUMN) {
    throw _err(
      CODES.IDENTITY_OVERRIDE,
      `identity is ALIGN-1 Option A's ${IDENTITY_COLUMN}; refusing to preflight against "${String(snapshot.identityColumn)}"`,
    );
  }

  const roleInfo = resolveDeviceRole({
    deviceId: snapshot.deviceId,
    adminWriterDeviceId: snapshot.adminWriterDeviceId,
  });
  const identity = readIdentitySurface(db);
  const denylistResult = _denylistBlockers(snapshot.denylist);
  const triggers = readTriggers(db, { localPeerId: snapshot.localPeerId });
  const triggerResult = _triggerBlockers(triggers, { role: roleInfo.role, denylist: snapshot.denylist });

  const blockers = [
    ..._identityBlockers(identity),
    ...denylistResult.blockers,
    ...triggerResult.blockers,
    ..._meshBlockers(snapshot.mesh, roleInfo.role),
  ];

  return {
    ok: blockers.length === 0,
    role: roleInfo.role,
    roleReason: roleInfo.reason,
    deviceId: roleInfo.deviceId,
    adminWriterDeviceId: roleInfo.adminWriterDeviceId,
    identityColumn: IDENTITY_COLUMN,
    identity,
    denylist: denylistResult.denylist,
    triggers,
    // ENFORCEABLE (droppable) triggers only: affirmatively classified as this
    // codebase's own oplog/publish triggers. Unclassified triggers never appear
    // here — see `unadjudicatedTriggers`.
    offendingTriggers: [...new Set(triggerResult.enforceable.map((t) => t.name))],
    offendingTriggerRefs: triggerResult.enforceable.map((t) => ({ name: t.name, origin: t.origin })),
    unadjudicatedTriggers: triggerResult.unclassified.map((t) => ({ name: t.name, table: t.table, origin: t.origin })),
    blockers,
  };
}

// ---------------------------------------------------------------------------
// PREFLIGHT PASS TOKEN
//
// A pass is a capability, not a claim. `assertOutboxPreflight` is the ONLY
// issuer, and it issues only when the full evaluation produced zero blockers.
// The registry is a module-private WeakMap keyed on the result object itself,
// so a caller cannot fabricate, clone or JSON round-trip a pass: a look-alike
// object is simply absent from the map. Each pass is bound to the database
// handle it was evaluated against and to the role that was resolved.
//
// THE RECORD IS IMMUTABLE (S2-P9 A.1 amendment). The registry stores a FROZEN
// record over a DEEP-FROZEN snapshot, and every accessor of a pass hands back
// frozen data. A caller holding the record can neither re-point `meta.db` (which
// would subvert the handle binding) nor swap `meta.snapshot` (which would subvert
// the fresh re-evaluation `revalidatePreflightPass` performs): in strict mode
// both throw, and in sloppy mode both are inert.
// ---------------------------------------------------------------------------
const PASS_REGISTRY = new WeakMap();

/**
 * Verify a preflight pass token.
 *
 * @param {object} pass  the object returned by `assertOutboxPreflight`
 * @param {object} [options]
 * @param {object} [options.db]                  handle the pass must be bound to
 * @param {boolean} [options.requireAdminWriter] refuse anything but admin-writer
 * @returns {Readonly<{db:object, role:string, snapshot:object}>} the FROZEN pass record
 */
function verifyPreflightPass(pass, options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const db = source.db === undefined ? null : source.db;
  const requireAdminWriter = source.requireAdminWriter === true;

  if (pass === undefined || pass === null) {
    throw _err(
      CODES.PREFLIGHT_REQUIRED,
      'a passing outbox preflight is REQUIRED here; pass the result of assertOutboxPreflight({ db, settings, deviceId, adminWriterDeviceId })',
    );
  }
  const meta = typeof pass === 'object' ? PASS_REGISTRY.get(pass) : undefined;
  if (!meta) {
    throw _err(
      CODES.TOKEN_INVALID,
      'the supplied preflight value was not issued by assertOutboxPreflight; a pass cannot be constructed, copied or asserted by a caller',
    );
  }
  if (db && meta.db !== db) {
    throw _err(
      CODES.TOKEN_INVALID,
      'the supplied preflight pass was issued for a different database handle; a pass is bound to the database it was evaluated against',
    );
  }
  if (requireAdminWriter && meta.role !== ROLE_ADMIN_WRITER) {
    throw _err(
      CODES.NOT_ADMIN_WRITER,
      `the supplied preflight pass resolved to ${meta.role}; only the designated admin-writer device may install a publish surface`,
    );
  }
  // The record was frozen at issue time (over a deep-frozen snapshot); it is
  // returned as-is precisely because there is nothing a holder can change.
  return meta;
}

/**
 * A pass is INTENT, NOT AUTHORITY: re-run the full evaluation on the handle the
 * pass captured, right now, and refuse on any blocker present NOW.
 *
 * `verifyPreflightPass` establishes only provenance — that this exact object
 * was issued by a genuine passing assertion, for this exact handle, at whatever
 * role. The decision to act is made HERE, by a fresh internal evaluation of the
 * snapshot the assertion took, so a pass that has since gone stale (the index
 * broadened, a publish trigger appeared, the denylist weakened) authorizes
 * nothing at all.
 *
 * @returns {{db:object, role:string, result:object}}
 */
function revalidatePreflightPass(pass, options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {};
  const db = source.db === undefined ? null : source.db;
  const requireAdminWriter = source.requireAdminWriter === true;

  const meta = verifyPreflightPass(pass, { db, requireAdminWriter });
  const snapshot = meta.snapshot;
  if (!snapshot || (db && snapshot.db !== db)) {
    throw _err(
      CODES.TOKEN_INVALID,
      'the supplied preflight pass carries no evaluable snapshot of the database it was issued for',
    );
  }

  const fresh = _evaluateSnapshot(snapshot);
  if (!fresh.ok) {
    const first = fresh.blockers[0];
    const error = _err(
      CODES.PASS_STALE,
      `the preflight no longer passes on this database, so the pass authorizes nothing: ${first.detail} ` +
        `(${fresh.blockers.length} blocker(s))`,
    );
    error.blockerCode = first.code;
    error.result = fresh;
    throw error;
  }
  if (requireAdminWriter && fresh.role !== ROLE_ADMIN_WRITER) {
    throw _err(
      CODES.NOT_ADMIN_WRITER,
      `the fresh preflight resolves to ${fresh.role}; only the designated admin-writer device may install a publish surface`,
    );
  }
  return Object.freeze({ db: snapshot.db, role: fresh.role, result: fresh });
}

/** Throw on the first blocker. The call an outbox-enable path makes. */
function assertOutboxPreflight(input = {}) {
  const snapshot = _snapshotInput(input);
  const result = _evaluateSnapshot(snapshot);
  if (!result.ok) {
    const first = result.blockers[0];
    const error = _err(first.code, `${first.detail} (${result.blockers.length} blocker(s))`);
    error.result = result;
    throw error;
  }
  // FROZEN RECORD over the DEEP-FROZEN snapshot the evaluation actually saw.
  PASS_REGISTRY.set(result, Object.freeze({ db: snapshot.db, role: result.role, snapshot }));
  return result;
}

/**
 * ENFORCE the disable half, then re-evaluate.
 *
 * Drops the offending oplog triggers (the only mutation this module ever makes,
 * and it only ever REMOVES a publish surface) and returns the settings patch
 * that disables legacy mesh sync. Settings persistence is the CALLER's — this
 * module owns no store.
 *
 * ENFORCEMENT IS CLASSIFIED, NOT BLANKET: only triggers affirmatively
 * recognized as this codebase's own oplog/publish triggers are dropped. A
 * trigger on a gated table that the classifier does not recognize is REPORTED
 * (`E_PREFLIGHT_UNCLASSIFIED_TRIGGER`) and left intact for owner adjudication,
 * so the preflight keeps refusing rather than destroying unrelated schema.
 */
function enforceOutboxPreflight(input = {}) {
  // SNAPSHOT-ONCE: one read of the caller's inputs serves the evaluation, the
  // drops and the re-evaluation, so the handle enforcement ACTS on is provably
  // the handle it EVALUATED.
  const snapshot = _snapshotInput(input);
  const db = snapshot.db;

  const before = _evaluateSnapshot(snapshot);
  const dropped = [];
  if (db && typeof db.exec === 'function') {
    for (const ref of before.offendingTriggerRefs) {
      const schema = ref.origin === 'temp' ? 'temp' : 'main';
      db.exec(`DROP TRIGGER IF EXISTS ${schema}."${String(ref.name).replace(/"/g, '""')}"`);
      dropped.push(ref.name);
    }
  }
  const settingsPatch = before.blockers.some(
    (blocker) => blocker.code === CODES.MESH_ENABLED || blocker.code === CODES.MESH_UNRESOLVED,
  )
    ? { ...MESH_DISABLE_PATCH }
    : null;
  const after = _evaluateSnapshot(settingsPatch ? _withMeshDisabled(snapshot) : snapshot);
  return { before, after, droppedTriggers: dropped, settingsPatch };
}

/**
 * The echo-suppression identity read (dependent-work item 4): the local natural
 * key IS `dedup_key`, and the match is an equality test on that one indexed
 * column. Returns identities only — no value, no provenance, and explicitly no
 * `source_row_ref` (Rider 1 / register M2).
 *
 * Refuses on any device that is not the designated admin-writer: "Pull-only
 * devices ... must never enqueue or publish."
 *
 * IT DOES NOT TRUST THE CALLER'S DEVICE IDENTIFIERS ALONE. Matching identifiers
 * establish only the role; the full preflight must ALSO pass against this same
 * database before any candidate identity is handed back. A caller cannot reach
 * publish candidates by supplying two equal strings.
 */
function readPublishCandidateIdentity(input = {}) {
  // SNAPSHOT-ONCE: the handle asserted against below and the handle queried
  // afterwards are THE SAME captured local. A `db` accessor cannot show a clean
  // database to the assertion and a red one to the SELECT.
  const snapshot = _snapshotInput(input);
  const db = snapshot.db;
  const limit = snapshot.limit;

  const roleInfo = resolveDeviceRole({
    deviceId: snapshot.deviceId,
    adminWriterDeviceId: snapshot.adminWriterDeviceId,
  });
  if (roleInfo.role !== ROLE_ADMIN_WRITER) {
    throw _err(
      CODES.NOT_ADMIN_WRITER,
      `this device is ${roleInfo.role} (${roleInfo.reason}); only the designated admin-writer device may publish CSV or manual observations`,
    );
  }
  if (!db || typeof db.prepare !== 'function') {
    throw _err(CODES.DB_UNAVAILABLE, 'a sqlite database handle with .prepare() is required');
  }

  // The preflight is INTERPOSED, not advisory: any blocker refuses the read.
  // It is evaluated from the SAME snapshot the SELECT below runs against.
  const result = _evaluateSnapshot(snapshot);
  if (!result.ok) {
    const codesSeen = [...new Set(result.blockers.map((blocker) => blocker.code))];
    const error = _err(
      CODES.CANDIDATE_REFUSED,
      `the outbox preflight does not pass on this database, so no publish candidate identity may be read [${codesSeen.join(', ')}]`,
    );
    error.blockerCode = result.blockers[0].code;
    error.result = result;
    throw error;
  }

  const placeholders = CSV_MANUAL_COLLECTOR_KINDS.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT dedup_key, capture_seq FROM observations
      WHERE collector_kind IN (${placeholders})
        AND superseded_by IS NULL
        AND synced_at IS NULL
      ORDER BY dedup_key ASC
      LIMIT ?`,
  ).all(...CSV_MANUAL_COLLECTOR_KINDS, limit);
  return rows.map((row) => ({ dedupKey: row.dedup_key, captureSeq: row.capture_seq }));
}

module.exports = {
  CODES,
  CSV_MANUAL_COLLECTOR_KINDS,
  IDENTITY_COLUMN,
  LIVE_CELL_INDEX,
  LIVE_CELL_PREDICATE,
  MESH_SETTING_FLAGS,
  NON_IDENTITY_COLUMNS,
  PUBLISH_GATED_TABLES,
  REQUIRED_SYNC_DENYLIST,
  ROLE_ADMIN_WRITER,
  ROLE_PULL_ONLY,
  assertOutboxPreflight,
  enforceOutboxPreflight,
  evaluateOutboxPreflight,
  readIdentitySurface,
  readPublishCandidateIdentity,
  readTriggers,
  resolveDeviceRole,
  revalidatePreflightPass,
  verifyPreflightPass,
};
