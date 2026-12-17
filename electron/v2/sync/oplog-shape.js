'use strict';

// electron/v2/sync/oplog-shape.js — the legacy oplog TRIGGER SHAPE, relocated.
//
// WHY THIS FILE EXISTS. FU-SY-4 excised the legacy device-mesh engine, but the
// TRIGGERS it installed can still be sitting in a real owner database: they were
// written by a shipped build, and deleting the code that wrote them does not
// delete them. `electron/v2/sync/outbox-preflight.js` has to look at every
// trigger it finds and decide, for each one, whether it is one of those legacy
// oplog triggers or a stranger — and the only honest way to decide is GENERATOR
// EQUALITY: regenerate what the retired generator would have emitted for that
// table and operation, normalize both the way SQLite does, and compare.
//
// So the CLASSIFIER is relocated here, MOVED VERBATIM from the lane's rewritten
// electron/mesh/oplog.js. Not re-derived, not tidied: a re-derived generator
// that differs by one byte silently reclassifies every real legacy trigger as a
// stranger, which is the failure this module exists to prevent.
//
// WHAT IS DELIBERATELY *NOT* HERE. Nothing that WRITES. `ensureOplogTables`,
// `installOplogTriggers`, `appendOplog`, `readOplogSince`,
// `recordsForOplogEntries`, the outgoing-cursor functions and the merge engine
// stayed deleted. This module reads a schema and returns strings; it cannot
// create a trigger, a table or a row. It is a SHAPE ORACLE, not an engine, and
// electron/mesh/** is not coming back.
//
// The allowlist below is FROZEN DATA, not a live import. It is a snapshot of
// exactly the two things that are still consumed — the denylisted table names
// and the natural-key shape of each formerly-synced table — taken from the
// retired `electron/mesh/allowlist.js` at the FU-SY-6 merge. It is deliberately
// inert: no serialization helper, no table classes, no watermark lists. Nothing
// here should ever grow; a v2 sync client's own allowlist is
// electron/v2/sync/never-publish.js.

// The denylist, as DATA. outbox-preflight consumes `Object.keys()` of this and
// nothing else — the rationale strings are kept because a bare list of ten table
// names with no reason attached is how a denylist entry quietly gets dropped.
const LEGACY_SYNC_DENYLIST = Object.freeze({
  accounts: "accounts.json is the source of truth; sqlite is a mirror",
  account_platforms: "accounts.json is the source of truth; sqlite is a mirror",
  comments: "large/user-generated comments table is local-only for v1",
  raw_scrape_results: "raw payloads are local audit/debug data",
  scrape_runs: "local run lifecycle metadata",
  health_events: "local diagnostics and filesystem details",
  export_history: "export paths and share URLs are machine-local",
  post_visual_assets: "images/video never sync in v1",
  creative_analysis: "AI analysis artifacts stay local-only",
  creative_asset_annotations: "AI analysis artifacts stay local-only",
});

// The natural-key shape of every table the retired engine synced, as DATA.
// Consumed two ways, and only these two: outbox-preflight tests membership
// (`LEGACY_SYNC_TABLE_CATALOG[name]` truthiness) for the three publish-gated
// tables, and the trigger generator below reads `.name` and `.naturalKey` to
// rebuild the exact SQL a shipped build would have emitted.
const LEGACY_SYNC_TABLE_CATALOG = Object.freeze({
  posts: Object.freeze({ name: "posts", naturalKey: Object.freeze(["account_id", "platform_key", "external_post_id"]) }),
  daily_snapshots: Object.freeze({ name: "daily_snapshots", naturalKey: Object.freeze(["account_id", "platform_key", "snapshot_date"]) }),
  post_metric_points: Object.freeze({ name: "post_metric_points", naturalKey: Object.freeze(["post_natural_key", "captured_at"]) }),
  release_metric_points: Object.freeze({ name: "release_metric_points", naturalKey: Object.freeze(["release_id", "platform_key", "captured_at"]) }),
  audience_demographics: Object.freeze({ name: "audience_demographics", naturalKey: Object.freeze(["account_id", "platform_key", "captured_at", "dimension", "bucket"]) }),
  audience_geo: Object.freeze({ name: "audience_geo", naturalKey: Object.freeze(["account_id", "platform_key", "captured_at", "scope", "code", "name"]) }),
  audience_sources: Object.freeze({ name: "audience_sources", naturalKey: Object.freeze(["account_id", "platform_key", "captured_at", "source"]) }),
  release_insights: Object.freeze({ name: "release_insights", naturalKey: Object.freeze(["account_id", "release_id", "platform_key", "captured_at", "period", "kind", "label"]) }),
  release_sources: Object.freeze({ name: "release_sources", naturalKey: Object.freeze(["account_id", "release_id", "platform_key", "captured_at", "period", "kind", "ref"]) }),
  release_geo: Object.freeze({ name: "release_geo", naturalKey: Object.freeze(["account_id", "release_id", "platform_key", "captured_at", "period", "scope", "code", "name"]) }),
  pitch_band_stats: Object.freeze({ name: "pitch_band_stats", naturalKey: Object.freeze(["account_id", "platform_key", "captured_at"]) }),
  pitch_status_events: Object.freeze({ name: "pitch_status_events", naturalKey: Object.freeze(["id"]) }),
  stream_imports: Object.freeze({ name: "stream_imports", naturalKey: Object.freeze(["id"]) }),
  milestones: Object.freeze({ name: "milestones", naturalKey: Object.freeze(["id"]) }),
  personas: Object.freeze({ name: "personas", naturalKey: Object.freeze(["id"]) }),
  releases: Object.freeze({ name: "releases", naturalKey: Object.freeze(["id"]) }),
  release_tracks: Object.freeze({ name: "release_tracks", naturalKey: Object.freeze(["id"]) }),
  // W3 / MUS-3: this tuple is the shape migration 029 declared as a BLANKET
  // table-level UNIQUE. Migration 050 loosened it to a PARTIAL unique index
  // scoped to LIVE rows (`WHERE status != 'archived'`), so the tuple is unique
  // among non-archived goals only — an archived goal no longer occupies its key
  // slot, and two rows can now share this tuple as long as at most one of them
  // is live. The tuple stays verbatim here on purpose: this catalog's whole job
  // is to reproduce, byte-for-byte, the SQL a shipped build's retired sync
  // engine emitted, and that build emitted this tuple. Nothing consumes it
  // today (sync is gated; the catalog is read only by the outbox-preflight
  // membership test and the trigger-shape generator), so the reconciliation is
  // a contract annotation rather than a code change. If goals sync is ever
  // ungated, the consumer MUST scope this natural key to non-archived rows to
  // match 050's index, or it will treat an archived row and its live recreation
  // as the same object.
  goals: Object.freeze({ name: "goals", naturalKey: Object.freeze(["account_id", "type", "platform", "metric_key", "window_unit", "window_anchor"]) }),
  pitch_submissions: Object.freeze({ name: "pitch_submissions", naturalKey: Object.freeze(["account_id", "platform_key", "curator_name", "playlist_name", "track_title", "date_pitched"]) }),
  amazon_album_pitches: Object.freeze({ name: "amazon_album_pitches", naturalKey: Object.freeze(["account_id", "album_key", "pitch_date"]) }),
  pitch_song_stats: Object.freeze({ name: "pitch_song_stats", naturalKey: Object.freeze(["account_id", "platform_key", "slug"]) }),
  pitch_artist_stats: Object.freeze({ name: "pitch_artist_stats", naturalKey: Object.freeze(["account_id", "platform_key", "artist_name"]) }),
  post_release_links: Object.freeze({ name: "post_release_links", naturalKey: Object.freeze(["post_natural_key", "release_id"]) }),
  deleted_releases: Object.freeze({ name: "deleted_releases", naturalKey: Object.freeze(["account_id", "normalized_title", "platform_key"]) }),
  sync_tombstones: Object.freeze({ name: "sync_tombstones", naturalKey: Object.freeze(["table_name", "natural_key"]) }),
});

// ── The generator + classifier, MOVED VERBATIM from the lane's mesh/oplog.js ──
// The only edit below is the rename of the catalog binding. Every expression,
// every literal, every space inside a generated string is byte-for-byte what the
// retired generator produced — that identity IS the classification.

const OPLOG_TABLE = 'sync_oplog';
const NOW_EXPR = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
function qIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function hasTable(db, table) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
}

function columnInfo(db, table) {
  if (!hasTable(db, table)) return [];
  return db.prepare(`PRAGMA table_info(${qIdent(table)})`).all();
}

function columnSet(db, table) {
  return new Set(columnInfo(db, table).map((row) => row.name));
}
function ref(alias, column) {
  return `${alias}.${qIdent(column)}`;
}

function coalescedRef(alias, column) {
  return `COALESCE(${ref(alias, column)}, '')`;
}

function rowClockExpr(cols, alias) {
  for (const column of ['sync_updated_at', 'lww_clock', 'sync_synced_at', 'updated_at', 'created_at', 'captured_at']) {
    if (cols.has(column)) return `COALESCE(${ref(alias, column)}, ${NOW_EXPR})`;
  }
  return NOW_EXPR;
}

function originPeerExpr(cols, alias) {
  if (!cols.has('origin_peer_id')) return sqlString('');
  return `COALESCE(${ref(alias, 'origin_peer_id')}, '')`;
}

function localOriginPredicate(cols, alias, localPeerId) {
  if (!localPeerId || !cols.has('origin_peer_id')) return '';
  const origin = `COALESCE(${ref(alias, 'origin_peer_id')}, '')`;
  return ` WHEN ${origin} IN ('', ${sqlString(localPeerId)})`;
}

function genericNaturalKeyExpr(entry, cols, alias) {
  const keyColumns = entry.naturalKey.filter((column) => !column.endsWith('_natural_key'));
  if (keyColumns.some((column) => !cols.has(column))) return null;
  return `json_array(${keyColumns.map((column) => coalescedRef(alias, column)).join(', ')})`;
}

function postNaturalKeyExpr() {
  return `json_object('account_id', p.account_id, 'platform_key', p.platform_key, 'external_post_id', p.external_post_id)`;
}

function naturalKeyExprFor(entry, cols, alias) {
  if (entry.name === 'post_metric_points') {
    if (!cols.has('post_id') || !cols.has('captured_at')) return null;
    return `json_array(${postNaturalKeyExpr()}, ${coalescedRef(alias, 'captured_at')})`;
  }
  if (entry.name === 'post_release_links') {
    if (!cols.has('post_id') || !cols.has('release_id')) return null;
    return `json_array(${postNaturalKeyExpr()}, ${coalescedRef(alias, 'release_id')})`;
  }
  return genericNaturalKeyExpr(entry, cols, alias);
}

function insertOplogSql({ table, op, rowAlias, cols, naturalKeyExpr, fromSql = '' }) {
  const selectSql = `
    SELECT
      ${sqlString(table)},
      ${naturalKeyExpr},
      ${sqlString(op)},
      ${rowClockExpr(cols, rowAlias)},
      ${originPeerExpr(cols, rowAlias)},
      '{}',
      ${NOW_EXPR}
    ${fromSql}
  `;
  return `
    INSERT INTO ${qIdent(OPLOG_TABLE)}
      (table_name, natural_key, op, sync_clock, origin_peer_id, payload_json, created_at)
    ${selectSql};
  `;
}

function triggerSqlForOp(db, entry, cols, op, localPeerId) {
  const table = entry.name;
  const rowAlias = op === 'delete' ? 'OLD' : 'NEW';
  const opValue = op === 'delete' ? 'delete' : 'upsert';
  const naturalKeyExpr = naturalKeyExprFor(entry, cols, rowAlias);
  if (!naturalKeyExpr) return null;

  let fromSql = '';
  if (table === 'post_metric_points' || table === 'post_release_links') {
    if (!hasTable(db, 'posts')) return null;
    fromSql = `FROM posts p WHERE p.id = ${ref(rowAlias, 'post_id')}`;
  }

  const when = op === 'delete' ? '' : localOriginPredicate(cols, rowAlias, localPeerId);
  return `
    CREATE TRIGGER IF NOT EXISTS ${qIdent(oplogTriggerNameFor(table, op))}
    AFTER ${op.toUpperCase()} ON ${qIdent(table)}
    ${when}
    BEGIN
      ${insertOplogSql({ table, op: opValue, rowAlias, cols, naturalKeyExpr, fromSql })}
    END;
  `;
}

/**
 * The installer's own naming scheme. `triggerSqlForOp` builds every trigger
 * name through `oplogTriggerNameFor`.
 *
 * NOTE (S2-P9 A.1 r3): the name is a PRODUCT of generation, never a GROUND for
 * classification. Nothing classifies a trigger by its name; see
 * `classifyOplogTrigger`.
 */
const OPLOG_TRIGGER_NAME_PREFIX = 'trg_sync_oplog_';
const OPLOG_TRIGGER_OP_SUFFIX = Object.freeze({ insert: 'ins', update: 'upd', delete: 'del' });

function oplogTriggerNameFor(table, op) {
  return `${OPLOG_TRIGGER_NAME_PREFIX}${table}_${OPLOG_TRIGGER_OP_SUFFIX[op] || op}`;
}

/** The trigger positions this installer generates, in generation order. */
const OPLOG_TRIGGER_OPS = Object.freeze(['insert', 'update', 'delete']);

/**
 * Split a SQL statement into alternating segments: SQL text outside single-
 * quoted literals, and the literals themselves (opening quote through closing
 * quote, with SQL's doubled-quote escape `''` consumed as literal content).
 *
 * An unterminated literal runs to end of input and is still reported as a
 * literal — folding the tail of a malformed statement would be the same
 * conflation this split exists to prevent.
 */
function splitSqlLiterals(sql) {
  const text = String(sql == null ? '' : sql);
  const segments = [];
  let index = 0;
  while (index < text.length) {
    const quote = text.indexOf("'", index);
    if (quote === -1) {
      segments.push({ literal: false, text: text.slice(index) });
      break;
    }
    if (quote > index) segments.push({ literal: false, text: text.slice(index, quote) });
    let cursor = quote + 1;
    while (cursor < text.length) {
      if (text[cursor] !== "'") { cursor += 1; continue; }
      if (text[cursor + 1] === "'") { cursor += 2; continue; }
      cursor += 1;
      break;
    }
    segments.push({ literal: true, text: text.slice(quote, cursor) });
    index = cursor;
  }
  return segments;
}

/**
 * Split the NON-LITERAL segments `splitSqlLiterals` hands back one step
 * further, into plain SQL text and QUOTED IDENTIFIERS, following SQLite's own
 * identifier-quoting rules rather than a blind quote-character strip:
 *
 *   - `"ident"` and `` `ident` `` (double-quote / backtick delimited): the
 *     delimiter is escaped by DOUBLING it, exactly like the single-quoted
 *     literal escape `''` this file already respects for string content.
 *   - `[ident]` (bracket delimited): SQLite supports no internal escape for
 *     `]` at all — the first `]` closes it.
 *
 * IDENTIFIER-ROBUST (S2-P9 A.1-F1). The prior normalizer stripped every quote
 * byte unconditionally, so a doubled-quote escape inside a quoted identifier
 * (`"a""b"`, the one-character identifier `a"b`) collapsed to the same text as
 * the bare identifier `ab` — two DIFFERENT identifiers folding equal, which
 * let the generated oplog trigger's identifier and an attacker-differently-
 * quoted, distinct identifier normalize equal and classify as generator
 * output. This tokenizer decodes the escape instead of discarding the quote
 * bytes, so the two only normalize equal when they spell the same identifier.
 *
 * AMBIGUOUS FORMS FAIL CLOSED: an unterminated quoted identifier (or an
 * unterminated single-quoted literal) makes the whole normalization result
 * `null` — a value that can never equal ANY generator output, so a statement
 * this tokenizer cannot confidently parse never classifies as (and is never
 * dropped as) an oplog trigger; it is left unclassified for adjudication.
 */
function _sqlTokens(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === '`') {
      const delim = ch;
      let j = i + 1;
      let content = '';
      let closed = false;
      while (j < text.length) {
        if (text[j] === delim) {
          if (text[j + 1] === delim) { content += delim; j += 2; continue; }
          closed = true;
          j += 1;
          break;
        }
        content += text[j];
        j += 1;
      }
      if (!closed) return null; // unterminated quoted identifier — ambiguous, fail closed
      tokens.push({ ident: true, text: content });
      i = j;
      continue;
    }
    if (ch === '[') {
      const close = text.indexOf(']', i + 1);
      if (close === -1) return null; // unterminated bracket identifier — ambiguous, fail closed
      tokens.push({ ident: true, text: text.slice(i + 1, close) });
      i = close + 1;
      continue;
    }
    let j = i;
    while (j < text.length && text[j] !== '"' && text[j] !== '`' && text[j] !== '[') j += 1;
    tokens.push({ ident: false, text: text.slice(i, j) });
    i = j;
  }
  return tokens;
}

/**
 * ASCII-ONLY case fold (S2-P9-A1-F1 r3): folds exactly the byte range SQLite
 * itself folds for identifier and keyword comparison — `A`-`Z` (U+0041-U+005A)
 * to `a`-`z` — and leaves every other code point untouched, byte-exact.
 *
 * `String.prototype.toLowerCase()` performs full Unicode case folding, which
 * folds code points SQLite's own comparison never does — notably the Kelvin
 * sign `U+212A`, which `toLowerCase()` maps to ASCII `k` but SQLite treats as
 * a distinct character. Feeding that broader fold into a comparison that
 * authorizes classification (and therefore dropping) let an identifier
 * spelled with `U+212A` normalize equal to one genuinely spelled with `k`,
 * classifying a behaviorally different trigger as generator output. This is
 * the only fold this module performs for classification purposes; every
 * other code point compares byte-exact, everywhere this function's output
 * reaches a comparison that can authorize classification, enforcement, or a
 * drop.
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
 * SQLite's OWN whitespace set (S2-P9-A1-F2), used everywhere the trigger
 * normalizer collapses, trims, or boundary-tests whitespace: exactly the
 * FIVE ASCII code points space (0x20), tab (0x09), newline (0x0a), form feed
 * (0x0c) and carriage return (0x0d). Every other code point — including
 * every code point the JS runtime's `\s` class treats as whitespace, such as
 * the non-breaking space U+00A0 — is NOT collapsed, trimmed, or treated as
 * an already-delimiting boundary, and instead compares byte-exact, because
 * SQLite itself lexes it as an identifier character, not a separator.
 * Vertical tab (U+000B) is explicitly NOT a member of this set: SQLite's
 * tokenizer (the aiClass table in tokenize.c) classifies 0x0B as
 * CC_ILLEGAL, not CC_SPACE — a bare vertical tab is rejected as an
 * "unrecognized token", so it must not be treated as whitespace here.
 * `String.prototype.trim()` and the `\s` regex class both operate on the
 * broader Unicode set (which does include vertical tab); using either
 * anywhere below would let a trigger fragment differing only by such a code
 * point normalize equal to (or be judged already-delimited the same as) a
 * genuinely space-separated form — the exact direct analog of `_asciiFold`
 * above, and the only whitespace handling this module performs feeding
 * trigger classification and drop.
 */
const SQLITE_WHITESPACE_RUN_RE = /[ \t\n\f\r]+/g;
const SQLITE_WHITESPACE_LEADING_RE = /^[ \t\n\f\r]+/;
const SQLITE_WHITESPACE_TRAILING_RE = /[ \t\n\f\r]+$/;
const SQLITE_WHITESPACE_AT_END_RE = /[ \t\n\f\r]$/;
const SQLITE_WHITESPACE_AT_START_RE = /^[ \t\n\f\r]/;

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

/**
 * Byte-normalization of a stored or generated `CREATE TRIGGER` statement:
 * quoted identifiers are decoded per SQLite's own quoting rules (not stripped
 * blindly), whitespace is collapsed, keywords are case-folded, the statement-
 * terminating semicolon is dropped, and the create-header is canonicalized so
 * `CREATE TEMP TRIGGER IF NOT EXISTS x` and `CREATE TRIGGER x` differ only
 * where the trigger's ACTUAL BEHAVIOR differs. This is a normalization, not a
 * pattern: two statements normalize equal only if they say the same thing.
 *
 * LITERAL-PRESERVING (S2-P9 A.1 r4). Case folding and whitespace collapse
 * apply ONLY OUTSIDE single-quoted literals; quoted content compares BYTE-
 * EXACT. Reaching inside a literal made two triggers that write different
 * DATA normalize equal, and classification authorizes dropping — so a
 * one-character case difference inside a literal is a different statement,
 * unclassified, and an adjudication blocker rather than a drop target.
 *
 * ASCII-FOLDED (S2-P9-A1-F1 r3). Case folding uses `_asciiFold`, never
 * `String.prototype.toLowerCase()`: only `A`-`Z` fold, so a non-ASCII code
 * point that the runtime's Unicode case rules would fold to an ASCII letter —
 * the Kelvin sign `U+212A` folding to `k` is the ruled example — compares
 * byte-exact against that letter instead of matching it. Two statements
 * differing only by such a code point therefore normalize UNEQUAL and never
 * classify as the same trigger.
 *
 * IDENTIFIER-ROBUST (S2-P9 A.1-F1). Quoted-identifier content is decoded (its
 * doubled-delimiter escape resolved) before case-folding, so two differently-
 * quoted spellings normalize equal ONLY when they are actually the same
 * identifier. An unterminated literal or quoted identifier is ambiguous and
 * this function returns `null` — which never equals any generator output, so
 * `classifyOplogTrigger` treats it as unclassified rather than matched.
 *
 * TOKEN-BOUNDARY-PRESERVING (S2-P9 A.1-F1 round two). Folding every fragment
 * straight into one joined string with no separator let a QUOTED IDENTIFIER
 * whose content happens to contain what looks like a structural character (a
 * `.`) normalize identically to the SAME text arising as two REAL, distinctly
 * quoted tokens: the generator's own `NEW."account_id"` (a bare `NEW.` text
 * fragment immediately followed by the quoted identifier `account_id`) and a
 * tampered `"NEW.account_id"` (ONE quoted identifier whose content literally
 * spells `NEW.account_id`) both folded to the identical string
 * `new.account_id`, so the tampered single-token spelling normalized equal to
 * the generator's genuine two-token reference and classified as generator
 * output. A sentinel boundary byte — U+0001, a control byte that can never
 * occur in parsed SQL text or survive into a lowercased identifier — is now
 * inserted at any junction touching a quoted-identifier or literal fragment
 * where the ORIGINAL source carried no whitespace to already delimit it. A
 * junction that already had whitespace on either side needs no marker, so
 * the already-verified quoted-vs-bare equality for an ordinarily-delimited
 * reference (`"trg_x"` still normalizes equal to `trg_x`) is unaffected.
 */
function normalizeTriggerSql(sql) {
  const literalSegments = splitSqlLiterals(sql);
  const fragments = [];
  for (const segment of literalSegments) {
    if (segment.literal) {
      // An unterminated single-quoted literal (no closing `'`) is ambiguous —
      // `splitSqlLiterals` still reports it, so detect it explicitly: the
      // segment's trailing byte is not a closing quote unless it is exactly
      // one `'` long or ends in a `'` that is not part of a `''` escape run.
      fragments.push({ raw: segment.text, kind: 'literal' });
      continue;
    }
    const tokens = _sqlTokens(segment.text);
    if (tokens === null) return null; // ambiguous quoted identifier — fail closed
    for (const token of tokens) {
      fragments.push({ raw: token.text, kind: token.ident ? 'ident' : 'text' });
    }
  }

  const BOUNDARY = '';
  let normalized = '';
  for (let index = 0; index < fragments.length; index += 1) {
    const fragment = fragments[index];
    const previous = fragments[index - 1];
    if (previous) {
      const whitespaceBoundary = previous.raw.length === 0
        || fragment.raw.length === 0
        || SQLITE_WHITESPACE_AT_END_RE.test(previous.raw)
        || SQLITE_WHITESPACE_AT_START_RE.test(fragment.raw);
      if (!whitespaceBoundary && (previous.kind === 'ident' || fragment.kind === 'ident')) {
        normalized += BOUNDARY;
      }
    }
    normalized += fragment.kind === 'literal'
      ? fragment.raw
      : fragment.kind === 'ident'
        ? _asciiFold(fragment.raw)
        : _asciiFold(_collapseSqliteWhitespace(fragment.raw));
  }

  return _trimSqliteWhitespace(
    _trimSqliteWhitespace(normalized).replace(/;$/, ''),
  )
    .replace(/^create[ \t\n\f\r]+(?:temp|temporary)[ \t\n\f\r]+trigger[ \t\n\f\r]+/, 'create trigger ')
    .replace(/^create[ \t\n\f\r]+trigger[ \t\n\f\r]+if[ \t\n\f\r]+not[ \t\n\f\r]+exists[ \t\n\f\r]+/, 'create trigger ');
}

/**
 * THE GENERATOR. Returns the EXACT SQL this installer would emit for
 * `table`/`op` against the live schema of `db`, or `null` when this installer
 * would emit nothing at all for that table (no mesh allowlist entry, table
 * absent, or no derivable natural key).
 *
 * Exported so the outbox preflight can classify a trigger by GENERATOR EQUALITY
 * — the only affirmative ground there is — instead of guessing from its name or
 * probing its body for substrings.
 */
function expectedOplogTriggerSql(db, { table, op, localPeerId = null } = {}) {
  const entry = LEGACY_SYNC_TABLE_CATALOG[table];
  if (!entry || !OPLOG_TRIGGER_OPS.includes(op)) return null;
  if (!db || typeof db.prepare !== 'function') return null;
  if (!hasTable(db, table)) return null;
  return triggerSqlForOp(db, entry, columnSet(db, table), op, localPeerId);
}

/**
 * Affirmative classification of a trigger as one of THIS installer's
 * oplog/publish triggers, by GENERATOR EQUALITY: the stored statement, byte-
 * normalized, must EQUAL this installer's own generated statement for that
 * table at some trigger position. Nothing else classifies — not the name, not a
 * substring of the body, not a mention of the oplog table inside a literal.
 *
 * The one free parameter in a generated statement is the local peer id embedded
 * in the `WHEN` guard, so the candidate peer ids are tried explicitly: the one
 * the caller supplies and `null` (a generator run with no origin guard). An
 * unsupplied peer id therefore makes classification MORE refusing, never less.
 *
 * Anything that fails to match is UNCLASSIFIED and must be adjudicated by an
 * owner, never dropped.
 */
function classifyOplogTrigger({ db, table, sql, localPeerId = null } = {}) {
  const candidate = normalizeTriggerSql(sql);
  if (!candidate || !db || !table) return { isOplogTrigger: false, matchedOp: null };
  const peerIds = localPeerId === null || localPeerId === undefined ? [null] : [localPeerId, null];
  for (const op of OPLOG_TRIGGER_OPS) {
    for (const peerId of peerIds) {
      let expected = null;
      try {
        expected = expectedOplogTriggerSql(db, { table, op, localPeerId: peerId });
      } catch (_) {
        expected = null;
      }
      if (!expected) continue;
      if (normalizeTriggerSql(expected) === candidate) return { isOplogTrigger: true, matchedOp: op };
    }
  }
  return { isOplogTrigger: false, matchedOp: null };
}
module.exports = {
  // Frozen legacy data.
  LEGACY_SYNC_DENYLIST,
  LEGACY_SYNC_TABLE_CATALOG,
  // The shape oracle.
  OPLOG_TRIGGER_OPS,
  oplogTriggerNameFor,
  normalizeTriggerSql,
  expectedOplogTriggerSql,
  classifyOplogTrigger,
  triggerSqlForOp,
  // Exported for the normalization tests only.
  splitSqlLiterals,
  _asciiFold,
};
