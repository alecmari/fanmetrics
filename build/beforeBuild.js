'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { fetchLlamaServer, TARGETS, DEFAULT_TAG } = require('./fetch-llama-server');
const {
  fetchMediaTools,
  TARGETS: MEDIA_TOOL_TARGETS,
  DEFAULT_VERSION: DEFAULT_MEDIA_TOOLS_VERSION,
} = require('./fetch-media-tools');
const { fetchLabVendor } = require('./fetch-lab-vendor');
// THE RUNTIME'S OWN VALUE VALIDATORS (C-6-F3 director ruling).
//
// Not a build-side re-implementation of "what a Supabase URL / anon key looks
// like" — the very functions `describeRelayConfig` applies to the packaged
// resource at runtime, imported unchanged from electron/team/relay-config.js
// (which exports them for this one consumer and for nothing else). A value the
// packaged app would reject must not be stageable, and the only way to make
// that true BY CONSTRUCTION rather than by two parsers agreeing today is to run
// the same code. relay-config.js requires nothing but `fs`/`path` and has no
// import-time side effects, so pulling it into the build hook is inert.
//
// `_parseEnvFile` + `_pick` come along for the same reason one level down: they
// are how relay-config turns FILE TEXT into the value the validators are handed,
// and a gate that validated anything else is a second parser by another name
// (C-6-F3 round 1 — quoted dotenv values).
const {
  _describeRelayUrl: describeRelayUrlShape,
  _anonKeyFault: anonKeyFault,
  _projectBindingFault: projectBindingFault,
  _parseEnvFile: parseRuntimeEnvText,
  _pick: pickRuntimeValue,
  isRetiredProjectRef,
} = require('../electron/team/relay-config');

// CLIENT-KEY ALLOWLIST (fail-closed staging gate).
//
// The only two key names that may ever reach a packaged, user-side resource.
// Mirrors electron/team/relay-config.js "CLIENT-KEY POLICY": SUPABASE_SECRET_KEY
// and the DB connection string are SERVER-ONLY and are never read by the client.
// Everything staged into Contents/Resources is, by definition, handed to a user,
// so anything outside this list in .env.mesh.client is a leak and must stop the
// build rather than ship.
//
// C-6-F8 adds SUPABASE_PROJECT_REF. It is client-safe by construction — a
// project reference is public (it is the hostname's own first label) and carries
// no secret — and it is REQUIRED, because it is the only thing that binds an
// opaque `sb_publishable_…` key to a project. See PROJECT-REF BINDING
// DECLARATION in electron/team/relay-config.js.
const CLIENT_SAFE_MESH_KEY_NAMES = Object.freeze([
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_PROJECT_REF',
]);

// The operator instruction printed when the binding declaration is the thing
// that is missing (C-6-F8). Written out in full rather than left to the generic
// cardinality sentence because for every config that predates C-6-F8 this is a
// MIGRATION, not a typo: the file was correct yesterday and is refused today, so
// the refusal owes the operator the exact line to add and where its value comes
// from. Fixed literal — no byte of the source file can reach it.
const PROJECT_REF_MIGRATION_INSTRUCTION =
  ' SUPABASE_PROJECT_REF is a REQUIRED declaration added by C-6-F8, so a client config written ' +
  'before it is refused here rather than staged: a publishable key (sb_publishable_…) carries no ' +
  'project of its own, so nothing else in the file can catch a URL that points at the wrong ' +
  'project. TO MIGRATE: open the Supabase dashboard for the project whose publishable key is in ' +
  '.env.mesh.client, copy its Project Reference ID, add the line SUPABASE_PROJECT_REF=<that id> ' +
  'to .env.mesh.client, and keep the file at mode 600. Take the value from the dashboard, NOT ' +
  'from SUPABASE_URL — the declaration is only worth anything as an independent statement of ' +
  'which project the KEY belongs to.';

// CANONICAL LINE SPLIT (C-6-F2 director ruling §1).
//
// ONE regex, applied ONCE, ahead of any parsing, covering every terminator a
// dotenv-shaped file could carry: CRLF, LF, CR, LINE SEPARATOR (U+2028),
// PARAGRAPH SEPARATOR (U+2029) and NEXT LINE (U+0085). Round 2 split on
// /\r\n|\r|\n/ only, so the Unicode separators walked straight through the
// allowlist — U+2028 between the legitimate pair and SUPABASE_SECRET_KEY read
// as ONE line, one allow-listed name was vetted, and the whole polluted buffer
// shipped into Contents/Resources.
//
// The terminator is CAPTURED (String.prototype.split splices capture groups
// into the result) so every line also knows what preceded it — see
// `runtimeAligned` below.
//
// This same split feeds BOTH the vetting pass AND the canonical reconstruction
// that is staged, from one in-memory array, so the guard and the stager cannot
// disagree about where a line begins.
const CANONICAL_LINE_SPLIT = /(\r\n|[\n\r\u2028\u2029\u0085])/;

// The allow-listed names this file knows how to VALUE-check, in the order
// `describeRelayConfig` itself checks them (the URL first, because its project
// ref is an input to the key check). Kept separate from
// CLIENT_SAFE_MESH_KEY_NAMES on purpose: the two lists are cross-checked at
// staging time, so widening the allow-list without teaching this arm about the
// new name fails the build instead of staging an unvalidated value.
const VALUE_CHECKED_MESH_KEY_NAMES = Object.freeze([
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_PROJECT_REF',
]);

// Fixed literals for the two URL-side faults. Written here rather than taken
// from relay-config.js because that module builds its URL messages inline; the
// KEY-side message is taken from the runtime verbatim (see `anonKeyFault`),
// which documents that it never interpolates the key, a claim, or the ref.
const URL_VALUE_FAULT =
  'is not a Supabase project origin the packaged runtime would accept (expected ' +
  'https://<project-ref>.supabase.co with no path, query, fragment, port, or credentials).';
const URL_RETIRED_FAULT =
  'names a Supabase project that has been deleted upstream, so the packaged build could ' +
  'never connect to it.';
// The runtime's key messages are renderer-facing and all open with this exact
// prefix. Trimming it leaves the same fixed literal, just without the sentence
// scaffolding and the key name this refusal has already printed. A future
// message that does not match is left whole — verbose, never wrong.
const RUNTIME_ANON_FAULT_PREFIX = 'Team & Devices relay configuration is invalid: SUPABASE_ANON_KEY ';
// The binding fault (C-6-F8) arrives under one of two preambles, because an
// unproven binding can be either "not configured" (no declaration) or "invalid"
// (a declaration that disagrees). Both are fixed literals; trimming whichever
// one matched leaves the same fixed reason text.
const RUNTIME_FAULT_PREFIXES = Object.freeze([
  'Team & Devices relay configuration is invalid: SUPABASE_PROJECT_REF ',
  'Team & Devices is not configured: SUPABASE_PROJECT_REF ',
]);

// A dotenv key name as any tool would recognize it.
const KEY_NAME_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// THE HAZARD CLASS INSIDE A COMMENT (C-6-F4 director ruling).
//
// A key-name-shaped assignment written ANYWHERE in a comment's content — not
// only before its first `=` — is what a comment can hide: `# SUPABASE_SECRET_KEY=…`
// is the reviewer's original repro. The lookbehind pins the name's LEFT edge to
// a non-name character so a substring of a longer token cannot be mistaken for a
// key, and `[ \t]*` before the `=` mirrors the `.trim()` the uncommented path
// applies to its own key side (`# NAME = value` names NAME there too).
//
// Global, and every match collected: a comment carrying more than one such
// assignment must be judged on the offending one, not on whichever happened to
// come first.
const COMMENTED_ASSIGNMENT_SHAPE = /(?<![A-Za-z0-9_])([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/g;

/**
 * Every key-name-shaped assignment hidden in a comment's content, in order.
 *
 * @param {string} body the comment text with its leading `#`(s) stripped.
 * @returns {string[]} the NAMES only — the right-hand sides are never returned,
 *   so no value byte can reach a caller through this function.
 */
function commentedAssignmentNames(body) {
  const scan = new RegExp(COMMENTED_ASSIGNMENT_SHAPE.source, 'g');
  const names = [];
  let match;
  while ((match = scan.exec(body)) !== null) names.push(match[1]);
  return names;
}
// The ONLY thing a non-reportable token is ever rendered as. A literal — never
// derived from, and never containing, any byte of the source file.
const UNPARSEABLE_KEY_PLACEHOLDER = '<unparseable-key>';

/**
 * The source text cut into lines on every canonical terminator, each line
 * tagged with the terminator that PRECEDED it (`null` at start of file).
 *
 * @returns {{raw: string, precededBy: (string|null)}[]} lines, in file order.
 */
function canonicalLines(text) {
  // [line, sep, line, sep, …, line] — odd length, separators at odd indices.
  const parts = String(text).split(CANONICAL_LINE_SPLIT);
  const lines = [];
  let precededBy = null;
  for (let i = 0; i < parts.length; i += 2) {
    lines.push({ raw: parts[i], precededBy });
    precededBy = i + 1 < parts.length ? parts[i + 1] : null;
  }
  return lines;
}

/**
 * Every canonical line sorted into exactly one of four shapes.
 *
 *   blank        — nothing but whitespace. Contributes nothing and blocks
 *                  nothing; it is the one thing that may be dropped silently,
 *                  because dropping it cannot hide anything.
 *   assignment   — `NAME=VALUE` on an uncommented line. `name` is vetted
 *                  against the allowlist; `value` is used ONLY to build the
 *                  staged reconstruction and is never returned to a caller,
 *                  logged, or put in an error message.
 *   comment      — a line whose first non-whitespace character is `#` and whose
 *                  content carries NO key-name-shaped assignment: prose. It is
 *                  ACCEPTED and DISCARDED (C-6-F4 director ruling). It cannot
 *                  reach the staged output, because the reconstruction is built
 *                  from validated assignments alone.
 *   unstageable  — anything the reconstruction cannot carry AND must not
 *                  silently drop: a comment whose content DOES hide a
 *                  key-name-shaped assignment (`# SUPABASE_SECRET_KEY=…` — the
 *                  genuine hazard class), or a non-blank line that assigns
 *                  nothing. Either one stops the build.
 *
 * WHY PROSE IS NO LONGER REFUSED (C-6-F4 director ruling). The C-6-F2 round-2
 * rule refused EVERY comment, benign or not. Its fail-closed cost was
 * acknowledged speculative at the time; it is now proven — the owner's real,
 * gitignored `.env.mesh.client` opens with one benign header comment, so the
 * blanket rule broke the next real `npm run build` on that machine while adding
 * no protection the canonical reconstruction does not already provide. Both
 * original guarantees survive the narrowing: no source byte passes through (the
 * reconstruction stages only validated assignments), and a forbidden key name
 * never stages (an assignment-shaped comment is still refused, wherever the
 * assignment sits in the comment's text).
 *
 * WHY A SUPERSET OF THE RUNTIME PARSER. relay-config.js `_parseEnvFile` splits
 * on /\r?\n/ only. This gate is not deciding what the runtime will PARSE, it is
 * deciding what bytes get handed to a user inside Contents/Resources, and a
 * server-only key inside a shipped file is a leak whether or not any parser
 * ever assigns it. So every name ANY convention could produce is vetted —
 * including one written inside a comment, which the runtime ignores but which
 * a human reading Contents/Resources/.env.mesh would still read as a key.
 *
 * `runtimeAligned` records whether a canonical line ALSO begins a line for the
 * runtime parser — i.e. whether the terminator before it ended with LF. It is
 * the only thing that makes error reporting names-only BY CONSTRUCTION: a
 * canonical line that the runtime parser would read as part of a VALUE has a
 * "key side" made of value bytes, so that token can never be echoed. See
 * `reportableKeyName`.
 *
 * `number` is the 1-based canonical line index. A line NUMBER is the only thing
 * an unstageable-content refusal reports: it locates the problem without
 * echoing one byte of it.
 *
 * @param {{raw: string, precededBy: (string|null)}[]} lines from canonicalLines.
 * @returns {object[]} one classification per line, in file order.
 */
function classifyMeshEnvLines(lines) {
  return lines.map(({ raw, precededBy }, i) => {
    const runtimeAligned = precededBy === null || precededBy.endsWith('\n');
    const number = i + 1;
    const line = raw.trim();
    if (line === '') return { kind: 'blank', number, runtimeAligned };
    if (line.startsWith('#')) {
      // A commented assignment is still an assignment for VETTING purposes: the
      // reviewer's repro hid SUPABASE_SECRET_KEY behind a `#` and the old
      // scanner skipped it outright, so the name and its value rode into the
      // staged resource untouched. A comment with no assignment in it hides
      // nothing and stages nothing — it is prose, and it is discarded.
      const names = commentedAssignmentNames(line.replace(/^#+[ \t]*/, ''));
      if (names.length === 0) {
        return { kind: 'comment', number, commented: true, name: null, runtimeAligned };
      }
      // Judged on the OFFENDING name when there is one, so a comment that pairs
      // an allow-listed assignment with a server-only one still earns the
      // sharper `E_MESH_STAGING_NON_CLIENT_SAFE_KEY` refusal rather than the
      // generic unstageable-content one. Both refuse; only the code differs.
      const offendingName = names.find((n) => !CLIENT_SAFE_MESH_KEY_NAMES.includes(n));
      return {
        kind: 'unstageable',
        number,
        commented: true,
        name: offendingName === undefined ? names[0] : offendingName,
        runtimeAligned,
      };
    }
    const eq = line.indexOf('=');
    const name = eq === -1 ? '' : line.slice(0, eq).trim();
    if (eq === -1 || name === '') {
      return { kind: 'unstageable', number, commented: false, name: null, runtimeAligned };
    }
    return { kind: 'assignment', number, name, value: line.slice(eq + 1).trim(), runtimeAligned };
  });
}

/**
 * How an offending key may appear in a refusal (C-6-F2 director ruling §2).
 *
 * Only a token that is the KEY side (left of the first `=`) of a line the
 * RUNTIME parser would also start, and that is identifier-shaped, is echoed.
 * Everything else renders as the fixed literal placeholder.
 *
 * Round 2 gated echoing on identifier shape alone, which is not enough: in
 * `SUPABASE_ANON_KEY=prefix\rdummyValueFragment=dummy` the runtime parser reads
 * `prefix\rdummyValueFragment=dummy` as ONE value, so `dummyValueFragment` is
 * value bytes — yet it is identifier-shaped and was printed in the refusal,
 * turning the guard into the value leak it exists to prevent. A bare CR (or
 * U+2028/U+2029/U+0085) inside a value is indistinguishable from a real line
 * break, so NO token that follows one can be vouched for, whatever its shape.
 *
 * @returns {string} the key name, or UNPARSEABLE_KEY_PLACEHOLDER.
 */
function reportableKeyName(entry) {
  if (!entry.runtimeAligned) return UNPARSEABLE_KEY_PLACEHOLDER;
  if (!KEY_NAME_SHAPE.test(entry.name)) return UNPARSEABLE_KEY_PLACEHOLDER;
  return entry.name;
}

/**
 * THE VALUE THE PACKAGED RUNTIME WOULD SEE (C-6-F3 round 1).
 *
 * `classifyMeshEnvLines` records the raw right-hand side, trimmed — which is NOT
 * what `describeRelayConfig` validates. The runtime reads a file through
 * `_parseEnvFile` (which strips ONE layer of matching surrounding quotes) and
 * then `_pick` (which trims again and treats an empty result as ABSENT). Round 1
 * of this arm handed the raw text straight to the validators, so a legitimate
 * quoted source —
 *
 *     SUPABASE_URL="https://<ref>.supabase.co"
 *
 * — which the packaged parser unquotes and accepts, was refused at build time
 * with E_MESH_STAGING_INVALID_VALUE and could not be packaged at all. Same class
 * as the fault this whole arm exists to close, mirrored: the gate and the runtime
 * disagreed because the gate did its own reading.
 *
 * So the reading is delegated too. The assignment is re-materialized as the ONE
 * canonical line it would be staged as and pushed through the runtime's own
 * pipeline, unchanged and in order. No quote/whitespace/emptiness rule is written
 * down here, which is the point: there is nothing left in this file for the
 * runtime to drift from.
 *
 * Safe by construction, and cheap to see why:
 *   * `entry.value` cannot contain a line terminator — CANONICAL_LINE_SPLIT
 *     covers every one of them and ran before this — so the synthesized text is
 *     exactly one line for `_parseEnvFile`'s /\r?\n/ split too;
 *   * `entry.name` is non-empty and the line does not begin with `#` (a commented
 *     line is classified `unstageable` and never reaches here), so the line is
 *     always parsed, never skipped;
 *   * `_pick` returns null for a value the runtime reads as ABSENT. That is
 *     rendered as the empty string rather than special-cased, so it flows into
 *     the same validators and produces the same blank-value refusal as before.
 *
 * IDEMPOTENT UNDER RE-READING. The staged file carries this unquoted value, so
 * the runtime must not unquote it a SECOND time and get something else. It
 * cannot: a value that survives the validators below never starts with a quote
 * (`_describeRelayUrl` requires a parseable http/https origin, `_anonKeyFault`
 * requires `sb_publishable_…` or a dot-separated JWT), and `_parseEnvFile` only
 * strips when BOTH ends are a matching quote.
 *
 * @param {{name: string, value: string}} entry an allow-listed assignment.
 * @returns {string} the value `describeRelayConfig` would validate. Never null.
 */
function runtimeValueOf(entry) {
  const bag = parseRuntimeEnvText(`${entry.name}=${entry.value}`);
  const picked = pickRuntimeValue(bag, [entry.name]);
  return picked === null ? '' : picked;
}

/**
 * Stage the client-safe mesh relay config for electron-builder extraResources.
 *
 * package.json copies build/.env.mesh.staged → Contents/Resources/.env.mesh,
 * which relay-config.js reads at runtime (process.resourcesPath/.env.mesh).
 * electron-builder requires a literal (non-glob) `from` source to exist, so a
 * fresh clone / CI hard-fails if we point it at the gitignored .env.mesh.client
 * secret (generated by no build step). This always materializes the staged
 * file: the real client-safe config when present, otherwise a REPLACE_ME
 * placeholder that relay-config.js treats as unconfigured (returns null, never
 * throws). The real secret is never committed; the staged file is gitignored.
 *
 * FAIL-CLOSED (Stage 1.2 fail-loud doctrine, v1.3 §1.2-S2/S3; C-1 precedent).
 * The real-source arm used to `copyFileSync` verbatim, so a polluted
 * .env.mesh.client on a packaging machine shipped a server-only key straight
 * into the packaged resource. The source's key NAMES are now checked against
 * CLIENT_SAFE_MESH_KEY_NAMES first: any other name THROWS and nothing is
 * staged, so the build stops instead of packaging a polluted resource. The
 * thrown message names the offending key NAME only — never a value.
 *
 * CHECK-AND-USE ARE THE SAME BYTES (C-6-F1 round 1, tightened C-6-F2). The gate
 * reads the source EXACTLY ONCE and never reopens sourcePath, so there is no
 * window in which the source can be swapped for a polluted snapshot between the
 * check and the write. What is staged is DERIVED, in memory, from the very
 * `canonicalLines` array that was vetted — not from a second read and not from
 * an independently re-split copy of the text.
 *
 * NO SOURCE BYTE IS PASSED THROUGH (C-6-F2 round 2 director ruling). Staging
 * used to rejoin the vetted lines and write them, which meant any line the
 * scanner SKIPPED — a comment — still shipped verbatim: the reviewer's
 * `# SUPABASE_SECRET_KEY=<value>` reached Contents/Resources with both the
 * server-only NAME and the value beside it. The staged file is now a CANONICAL
 * RECONSTRUCTION: `NAME=VALUE` LF-terminated for exactly the allow-listed
 * assignments that passed the gate, and nothing else — no comments, no blank
 * lines, no unrecognized bytes.
 *
 * WHICH COMMENTS STOP THE BUILD (C-6-F4 director ruling, narrowing C-6-F2 round
 * 2). Round 2 refused EVERY comment on the reasoning that dropping one would be
 * silent data loss. The blanket rule's fail-closed cost was acknowledged
 * speculative; it is now proven to break the owner's real build — the real,
 * gitignored `.env.mesh.client` opens with one benign prose header comment —
 * while adding no protection the reconstruction does not already provide. So the
 * refusal is narrowed to the genuine hazard class: a comment whose content
 * carries a key-name-shaped assignment (`# SUPABASE_SECRET_KEY=…`, and equally
 * `# SUPABASE_URL=…` — assignment-shaped is assignment-shaped) still refuses,
 * while a prose comment is ACCEPTED and DISCARDED. Both original guarantees
 * hold: no source byte passes through, because the reconstruction stages only
 * validated assignments; and a forbidden key name never stages, because an
 * assignment-shaped comment is refused wherever the assignment sits in its text.
 * See `E_MESH_STAGING_UNSTAGEABLE_CONTENT` and `classifyMeshEnvLines`.
 *
 * EXACTLY ONE OF EACH KEY (C-6-F2 round 3). "Canonical reconstruction" names a
 * SHAPE — `SUPABASE_URL=…` then `SUPABASE_ANON_KEY=…`, once each — and every
 * check before this one bounded only which names were ALLOWED, never how many
 * times each had to appear. A source assigning one key, neither key, or the same
 * key twice therefore staged green and the gate vouched for a resource that is
 * not that shape. Cardinality is now enforced as its own fail-closed arm; see
 * `E_MESH_STAGING_KEY_CARDINALITY`.
 *
 * THE VALUES ARE VETTED BY THE RUNTIME (C-6-F3 director ruling). Everything
 * above bounds key NAMES and their cardinality only, so whatever text followed
 * the first `=` was reconstructed and shipped unread — which let an inline `#`
 * carry a server-only name and value through inside the URL's value, and let a
 * blank `SUPABASE_ANON_KEY=` package a half-config the runtime reads as absent.
 * The two values are now handed to `_describeRelayUrl` and `_anonKeyFault`,
 * imported UNCHANGED from electron/team/relay-config.js — the exact functions
 * `describeRelayConfig` applies to the packaged resource. No ad-hoc value
 * parsing remains in this file, so the gate cannot drift from the runtime, and
 * a value the packaged app would refuse to USE cannot be STAGED. See
 * `E_MESH_STAGING_INVALID_VALUE`.
 *
 * THE VALUE IS READ THE WAY THE RUNTIME READS IT (C-6-F3 round 1). Handing the
 * validators the raw right-hand side was still the gate doing its own reading:
 * relay-config turns a FILE into a value through `_parseEnvFile` (strips one
 * layer of matching surrounding quotes) and `_pick` (trims, empty means absent),
 * so `SUPABASE_URL="https://<ref>.supabase.co"` — a source the packaged parser
 * unquotes and ACCEPTS — was refused here and could not be packaged. Both
 * helpers are now imported too, and the value that is validated is the value
 * that is STAGED: see `runtimeValueOf`. The agreement is with the runtime's
 * whole file-reading pipeline, not with two thirds of it.
 *
 * LINE-ENDING BYPASS CLOSED (C-6-F1 round 2, completed C-6-F2). Round 2 split
 * on /\r\n|\r|\n/, which still let U+2028, U+2029 and U+0085 fold a whole
 * polluted file into ONE vetted line. There is now a single CANONICAL_LINE_SPLIT
 * covering every terminator, applied before any parsing, and the reconstruction
 * is built from that same split with LF terminators — so the guard and the
 * stager cannot disagree about line boundaries, and the runtime parser
 * (/\r?\n/) sees exactly the assignments the guard vetted, no more.
 *
 * @throws {Error} code `E_MESH_STAGING_NON_CLIENT_SAFE_KEY` when the source
 *   assigns any key outside the allowlist, under any line-ending convention,
 *   on a live line or inside a comment.
 * @throws {Error} code `E_MESH_STAGING_UNSTAGEABLE_CONTENT` when the source
 *   carries a non-blank line the reconstruction can neither carry nor safely
 *   drop — a comment hiding a key-name-shaped assignment, or a line that assigns
 *   nothing. A prose comment is not one of these (C-6-F4): it is discarded.
 *   Reports line NUMBERS only.
 * @throws {Error} code `E_MESH_STAGING_KEY_CARDINALITY` when the surviving
 *   assignments are not exactly one per allow-listed key — a key missing, or a
 *   key assigned more than once. Reports allow-list NAMES and line NUMBERS only.
 * @throws {Error} code `E_MESH_STAGING_UNDECODABLE_SOURCE` when the source is
 *   not valid UTF-8, so the gate cannot vouch for what it contains.
 * @throws {Error} code `E_MESH_STAGING_INVALID_VALUE` when either VALUE is one
 *   the packaged runtime would reject — judged by relay-config.js's own
 *   validators, not by a second parser here. Reports allow-list NAMES, line
 *   NUMBERS and fixed reason text only.
 * @throws {Error} code `E_MESH_STAGING_UNVALIDATED_KEY` when the allow-list has
 *   been widened past the names this file knows how to value-check.
 * @returns {string} absolute path to the staged file.
 */
function stageMeshRelayConfig({ repoRoot, buildDir }) {
  const stagedPath = path.join(buildDir, '.env.mesh.staged');
  const sourcePath = path.join(repoRoot, '.env.mesh.client');
  if (fs.existsSync(sourcePath)) {
    // ONE read, held in memory: these are the bytes that get vetted AND the
    // bytes the staged content is derived from. Re-opening sourcePath to copy it
    // would reintroduce the check/use race this arm exists to close.
    const sourceBytes = fs.readFileSync(sourcePath);
    const text = sourceBytes.toString('utf8');
    // A source that is not valid UTF-8 decodes through U+FFFD replacement
    // characters, which MASK the bytes underneath: the gate would be vetting
    // something other than what it holds. Fail closed rather than guess, and
    // rather than re-encode mojibake into a user-shipped resource.
    if (!Buffer.from(text, 'utf8').equals(sourceBytes)) {
      const err = new Error(
        '[beforeBuild] Refusing to stage .env.mesh.client: the file is not valid UTF-8, ' +
        'so its key names cannot be vetted. Re-save it as UTF-8 and rebuild. ' +
        'No value was read from the file by this check.'
      );
      err.code = 'E_MESH_STAGING_UNDECODABLE_SOURCE';
      throw err;
    }
    // THE canonical split — one array, classified once, shared by the guard
    // below and the reconstruction further down.
    const classified = classifyMeshEnvLines(canonicalLines(text));
    // Vet BEFORE anything is written: a refusal must leave no staged artifact
    // behind for a later step to pick up.
    //
    // An assignment-shaped name is vetted wherever it sits — live line or
    // comment. The comment case is the C-6-F2 round-2 finding: a `#` used to
    // make the scanner look away while the bytes shipped anyway.
    const offending = classified.filter(
      (entry) => entry.name && !CLIENT_SAFE_MESH_KEY_NAMES.includes(entry.name)
    );
    if (offending.length > 0) {
      // NAMES-ONLY BY CONSTRUCTION: `reportableKeyName` returns either a token
      // that is a key side under the runtime parser too, or the fixed literal
      // placeholder. Nothing else from the file can reach this string.
      const reportable = [...new Set(offending.map(reportableKeyName))];
      const err = new Error(
        '[beforeBuild] Refusing to stage .env.mesh.client: non-client-safe key name(s) ' +
        `present: ${reportable.join(', ')}. ` +
        `Only ${CLIENT_SAFE_MESH_KEY_NAMES.join(', ')} may reach a packaged client resource ` +
        '(everything under Contents/Resources ships to users). Commenting the key out is ' +
        'not enough — a commented assignment is still refused. Remove the key(s) from ' +
        `.env.mesh.client and rebuild. ${UNPARSEABLE_KEY_PLACEHOLDER} means the file uses a ` +
        'non-LF line terminator, so that assignment could not be told apart from value ' +
        'bytes and is deliberately not printed. No value was read from the file by this check.'
      );
      err.code = 'E_MESH_STAGING_NON_CLIENT_SAFE_KEY';
      // Same construction on the structured field: a caller that logs
      // err.keyNames must not be able to print value bytes either.
      err.keyNames = reportable;
      throw err;
    }
    // Everything the reconstruction cannot carry AND must not silently drop
    // stops the build: a comment hiding an assignment, or a non-blank line that
    // assigns nothing. A PROSE comment is neither (C-6-F4) — it is classified
    // `comment` and discarded here, and it has no path into the reconstruction
    // below, so accepting it cannot ship a byte of it.
    const unstageable = classified.filter((entry) => entry.kind === 'unstageable');
    if (unstageable.length > 0) {
      const commentCount = unstageable.filter((entry) => entry.commented).length;
      const err = new Error(
        '[beforeBuild] Refusing to stage .env.mesh.client: line(s) ' +
        `${unstageable.map((entry) => entry.number).join(', ')} are neither blank, nor a prose ` +
        `comment, nor an assignment of ${CLIENT_SAFE_MESH_KEY_NAMES.join(' / ')} ` +
        `(${commentCount} commented assignment(s), ${unstageable.length - commentCount} ` +
        'other line(s)). The staged resource is reconstructed from the vetted assignments ' +
        'alone, so nothing else can be carried through; a commented-out assignment is refused ' +
        'rather than silently dropped, because a `#` is exactly how a server-only key was once ' +
        'smuggled past this gate. Delete those lines from .env.mesh.client and rebuild. Only ' +
        'line NUMBERS are reported — no text from the file is printed by this check.'
      );
      err.code = 'E_MESH_STAGING_UNSTAGEABLE_CONTENT';
      // Numbers only: a caller that logs this field cannot print file content.
      err.lineNumbers = unstageable.map((entry) => entry.number);
      throw err;
    }
    const assignments = classified.filter((entry) => entry.kind === 'assignment');
    // EXACTLY ONE OF EACH ALLOW-LISTED KEY (C-6-F2 round-3 finding).
    //
    // Every check above bounds only the SET of names present: nothing so far
    // requires each allow-listed key to appear, or forbids it appearing twice.
    // So `SUPABASE_URL=…` alone staged a one-line resource, and two
    // `SUPABASE_ANON_KEY=` lines staged a three-line one — in both cases with no
    // throw, and in both cases the gate then vouched for a file that is not the
    // shape the ruling defines ("exactly the validated allowlisted assignments,
    // SUPABASE_URL=…, SUPABASE_ANON_KEY=…").
    //
    // Neither is a leak, and that is exactly why it has to be caught here: they
    // are the two ways the staged resource can disagree with the gate's own
    // contract WITHOUT tripping any name-level assertion. A missing key ships a
    // half-config that only surfaces as a runtime MISSING on a user's machine,
    // with no build-time signal; a duplicate makes the runtime parser's
    // last-assignment-wins the arbiter of which vetted value is live, which is a
    // decision no one wrote down. Fail closed on both, before anything is
    // written.
    //
    // This arm runs last among the NAME-level refusals so the more specific ones
    // keep their codes: a source that both leaks a name and misses a key is a
    // leak first. The VALUE-level arm below runs after it, because "exactly one
    // of each key" is what makes a single value per key well-defined.
    const countOf = (keyName) => assignments.filter((entry) => entry.name === keyName).length;
    // NAMES-ONLY BY CONSTRUCTION, and more strongly than anywhere else in this
    // file: every name reported below is an element of CLIENT_SAFE_MESH_KEY_NAMES
    // — a frozen module literal. No token from the source file can reach these
    // strings even in principle.
    const missingKeyNames = CLIENT_SAFE_MESH_KEY_NAMES.filter((keyName) => countOf(keyName) === 0);
    const duplicateKeyNames = CLIENT_SAFE_MESH_KEY_NAMES.filter((keyName) => countOf(keyName) > 1);
    if (missingKeyNames.length > 0 || duplicateKeyNames.length > 0) {
      const duplicateLineNumbers = assignments
        .filter((entry) => duplicateKeyNames.includes(entry.name))
        .map((entry) => entry.number);
      const err = new Error(
        '[beforeBuild] Refusing to stage .env.mesh.client: the staged resource must assign ' +
        `each of ${CLIENT_SAFE_MESH_KEY_NAMES.join(', ')} exactly once. ` +
        (missingKeyNames.length > 0 ? `Missing: ${missingKeyNames.join(', ')}. ` : '') +
        (duplicateKeyNames.length > 0
          ? `Assigned more than once: ${duplicateKeyNames.join(', ')} ` +
            `(line(s) ${duplicateLineNumbers.join(', ')}). `
          : '') +
        'A missing key would stage a half-config that only fails on a user machine; a repeated ' +
        'key would let the runtime parser decide which vetted value wins. Fix .env.mesh.client ' +
        'so it assigns each key once, and rebuild. Only allow-listed key NAMES and line NUMBERS ' +
        'are reported — no text from the file is printed by this check.' +
        // The one refusal that is a MIGRATION for existing operators, so it
        // carries the whole instruction instead of a symptom (C-6-F8).
        (missingKeyNames.includes('SUPABASE_PROJECT_REF') ? PROJECT_REF_MIGRATION_INSTRUCTION : '')
      );
      err.code = 'E_MESH_STAGING_KEY_CARDINALITY';
      // Both fields are built from the frozen allow-list, never from the source.
      err.missingKeyNames = missingKeyNames;
      err.duplicateKeyNames = duplicateKeyNames;
      // Numbers only, same rule as the unstageable-content refusal.
      err.lineNumbers = duplicateLineNumbers;
      throw err;
    }
    // VALUE SHAPE — DECIDED BY THE RUNTIME, NOT BY THIS FILE (C-6-F3 director
    // ruling).
    //
    // Every arm above bounds only key NAMES and their cardinality; the VALUE was
    // carried into the reconstruction as whatever text followed the first `=`.
    // Two ways that shipped something the packaged app cannot use:
    //
    //   * `SUPABASE_URL=https://…  # SUPABASE_SECRET_KEY=…` — an inline `#` does
    //     not begin a line, so the line is a legitimate SUPABASE_URL assignment
    //     and the server-only NAME and its value rode along inside the URL's
    //     value text, into Contents/Resources;
    //   * `SUPABASE_ANON_KEY=` — a blank value satisfies the cardinality gate
    //     (the assignment is present) but the runtime's `_pick` treats an empty
    //     value as ABSENT, so a half-written config packaged silently and only
    //     surfaced as "not configured" on a user's machine.
    //
    // Both are the same class — the gate vouched for a value it never looked at
    // — and the class is closed STRUCTURALLY rather than by adding two more
    // hand-rolled checks: the values are handed to the exact validators
    // `describeRelayConfig` applies at runtime. `_describeRelayUrl` rejects the
    // inline-comment URL (its trailing text becomes a path/fragment) and every
    // other non-origin; `_anonKeyFault` rejects the blank key, `REPLACE_ME`, a
    // service-role secret, and anything that is not a publishable key or a
    // structurally-signed anon JWT. There is no ad-hoc value parsing left in
    // this file to drift from the runtime, and no need to enumerate the hostile
    // shapes: anything the packaged app would refuse to USE cannot be STAGED.
    //
    // `isRetiredProjectRef` is applied for the same reason, in the same order
    // `describeRelayConfig` applies it: packaging a build aimed at a deleted
    // project is exactly the "only fails on a user machine" defect the
    // cardinality arm was added to stop.
    //
    // REPORTING. Allow-listed key NAMES (frozen module literals) and line
    // NUMBERS, plus a fixed reason literal — the URL ones declared above, the
    // key one returned by `_anonKeyFault`, which relay-config.js documents as
    // never interpolating the key, a claim value, or the project ref. No byte of
    // the source file can reach this message.
    const unvalidatedKeyNames = CLIENT_SAFE_MESH_KEY_NAMES.filter(
      (keyName) => !VALUE_CHECKED_MESH_KEY_NAMES.includes(keyName)
    );
    if (unvalidatedKeyNames.length > 0) {
      // Fail closed on a mis-edit of this file itself: an allow-listed name with
      // no value check would stage whatever text followed its `=`.
      const err = new Error(
        '[beforeBuild] Refusing to stage .env.mesh.client: no value check is defined for ' +
        `allow-listed key(s) ${unvalidatedKeyNames.join(', ')}. Add them to ` +
        'VALUE_CHECKED_MESH_KEY_NAMES and to the value-shape arm in build/beforeBuild.js ' +
        'before allowing them into a packaged resource.'
      );
      err.code = 'E_MESH_STAGING_UNVALIDATED_KEY';
      err.keyNames = unvalidatedKeyNames;
      throw err;
    }
    const entryFor = (keyName) => assignments.find((entry) => entry.name === keyName);
    const urlEntry = entryFor('SUPABASE_URL');
    const anonKeyEntry = entryFor('SUPABASE_ANON_KEY');
    // THE VALUES AS THE PACKAGED PARSER WOULD READ THEM (C-6-F3 round 1), not as
    // raw right-hand-side text. See `runtimeValueOf`. Computed once, here, and
    // used for BOTH the validation below and the reconstruction further down —
    // the same "check and use are the same bytes" discipline the rest of this
    // function is built on, now extended to the value.
    const runtimeValues = new Map(
      assignments.map((entry) => [entry.name, runtimeValueOf(entry)])
    );
    // Guaranteed present by the cardinality arm above (exactly one of each
    // allow-listed name), and the allow-list is cross-checked against
    // VALUE_CHECKED_MESH_KEY_NAMES immediately above.
    const urlShape = describeRelayUrlShape(runtimeValues.get('SUPABASE_URL'));
    const valueFaults = [];
    if (!urlShape) {
      valueFaults.push({ entry: urlEntry, why: URL_VALUE_FAULT });
    } else if (isRetiredProjectRef(urlShape.projectRef)) {
      valueFaults.push({ entry: urlEntry, why: URL_RETIRED_FAULT });
    }
    // The URL's ref binds the legacy-anon-JWT `ref` claim, exactly as at
    // runtime. It is null for the loopback dev origin, and null again when the
    // URL was itself rejected — a bad URL must not suppress the key's own
    // verdict, so both faults are collected and reported together.
    const anonFault = anonKeyFault(
      runtimeValues.get('SUPABASE_ANON_KEY'),
      urlShape ? urlShape.projectRef : null
    );
    // THE PROJECT-REF BINDING (C-6-F8), applied here for the same reason and in
    // the same order the runtime applies it: an opaque `sb_publishable_…` key
    // proves nothing about its project, so without this arm a staged build could
    // pair a perfectly valid key with an arbitrary WRONG project ref and the
    // fault would only ever appear as an auth failure on a user's machine. The
    // rule is not restated here — `_projectBindingFault` is imported from
    // relay-config.js unchanged, so the gate cannot drift from the runtime.
    //
    // Checked only when the URL itself survived. A rejected URL yields no ref,
    // and reporting the binding against a null ref would print the LOOPBACK
    // message ("SUPABASE_URL is a local development origin") about a URL that is
    // merely malformed — a false statement, which is the class of defect this
    // whole family exists to remove. The build stops on the URL fault either way,
    // so nothing is let through by staying quiet about a binding that could not
    // have been evaluated.
    const bindingFault = urlShape
      ? projectBindingFault(runtimeValues.get('SUPABASE_PROJECT_REF'), urlShape.projectRef)
      : null;
    if (anonFault) {
      valueFaults.push({
        entry: anonKeyEntry,
        // Strip the runtime's renderer-facing preamble; the remainder is the
        // same fixed literal, still free of any source byte.
        why: anonFault.startsWith(RUNTIME_ANON_FAULT_PREFIX)
          ? anonFault.slice(RUNTIME_ANON_FAULT_PREFIX.length)
          : anonFault,
      });
    }
    if (bindingFault) {
      valueFaults.push({
        entry: entryFor('SUPABASE_PROJECT_REF'),
        // Same treatment as the key fault: the runtime's messages are
        // renderer-facing and open with a fixed preamble naming the variable
        // this refusal has already printed. Trimming leaves the same fixed
        // literal. Both message families are documented as never interpolating
        // a value, so no source byte can reach here either way.
        why: RUNTIME_FAULT_PREFIXES.reduce(
          (msg, prefix) => (msg.startsWith(prefix) ? msg.slice(prefix.length) : msg),
          bindingFault.message
        ),
      });
    }
    if (valueFaults.length > 0) {
      const err = new Error(
        '[beforeBuild] Refusing to stage .env.mesh.client: ' +
        valueFaults
          .map(({ entry, why }) => `${entry.name} (line ${entry.number}) ${why}`)
          .join(' ') +
        ' The staged resource is vetted with the SAME validators ' +
        'electron/team/relay-config.js applies at runtime, so a value the packaged app ' +
        'would reject is never packaged — including a value carrying an inline "#" comment, ' +
        'surrounding junk, a blank right-hand side, or a leftover REPLACE_ME placeholder ' +
        '(the REPLACE_ME resource is staged only when there is no .env.mesh.client at all). ' +
        'Fix .env.mesh.client and rebuild. Only allow-listed key NAMES, line NUMBERS and ' +
        'fixed reason text are reported — no text from the file is printed by this check.'
      );
      err.code = 'E_MESH_STAGING_INVALID_VALUE';
      // Both fields are built from the frozen allow-list and line indices, never
      // from the source's own bytes.
      err.keyNames = valueFaults.map(({ entry }) => entry.name);
      err.lineNumbers = valueFaults.map(({ entry }) => entry.number);
      throw err;
    }
    // CANONICAL RECONSTRUCTION. Not a copy, not a rejoin of source lines: the
    // exact allow-listed assignments that passed the gate, `NAME=VALUE`,
    // LF-terminated, in file order, and nothing else. A byte that was not vetted
    // has no path into this buffer.
    //
    // The VALUE written is the one the validators just accepted — i.e. the value
    // as the packaged parser reads it, unquoted and trimmed (C-6-F3 round 1) —
    // not the raw source text. Writing the raw text would stage a byte the gate
    // did not validate, which is exactly the thing this function refuses to do
    // everywhere else; and because no accepted value starts with a quote, the
    // runtime reads this line back as the same string (see `runtimeValueOf`).
    const reconstruction = assignments
      .map((entry) => `${entry.name}=${runtimeValues.get(entry.name)}\n`)
      .join('');
    fs.writeFileSync(stagedPath, Buffer.from(reconstruction, 'utf8'));
    console.log('[beforeBuild] Staged client-safe .env.mesh from .env.mesh.client.');
  } else {
    // Placeholder uses the exact keys relay-config.js reads; REPLACE_ME values
    // make loadRelayConfig() return null (relay reported offline) without throwing.
    const placeholder =
      '# Auto-generated placeholder — no .env.mesh.client present at build time.\n' +
      '# relay-config.js treats REPLACE_ME as unconfigured (mesh offline).\n' +
      'SUPABASE_URL=REPLACE_ME\n' +
      'SUPABASE_ANON_KEY=REPLACE_ME\n' +
      // C-6-F8: the placeholder states the whole contract, so a developer who
      // fills it in by hand is told there is a third value and cannot half-fill
      // it into the exact unbound config this unit refuses.
      'SUPABASE_PROJECT_REF=REPLACE_ME\n';
    fs.writeFileSync(stagedPath, placeholder);
    console.log('[beforeBuild] No .env.mesh.client found; staged REPLACE_ME .env.mesh placeholder.');
  }
  return stagedPath;
}
exports.stageMeshRelayConfig = stageMeshRelayConfig;
exports.CLIENT_SAFE_MESH_KEY_NAMES = CLIENT_SAFE_MESH_KEY_NAMES;

/**
 * electron-builder beforeBuild hook.
 *
 * Writes two files into build/ that main.js picks up at runtime:
 *
 *   build-info.json     — signing state, channel, buildTime. Committed as the
 *                         unsigned-dev default; this hook overwrites it.
 *
 *   updater-auth.json   — private-GitHub PAT + owner/repo. Gitignored. Only
 *                         written if a token is available (local file or env).
 *                         main.js loads it and calls autoUpdater.setFeedURL()
 *                         with `{ private: true, token }` so the packaged app
 *                         can authenticate against a private release repo
 *                         without the installed user needing GH_TOKEN in env.
 *
 * Signing env vars (optional):
 *   CSC_LINK                    — path to .p12 or base64-encoded cert
 *   CSC_KEY_PASSWORD            — certificate password
 *   APPLE_ID                    — notarization Apple ID
 *   APPLE_APP_SPECIFIC_PASSWORD — app-specific password for notarization
 *   APPLE_TEAM_ID               — Apple Developer Team ID
 *
 * Updater-token env var (optional; overrides the file):
 *   FANMETRICS_UPDATE_TOKEN — fine-grained GitHub PAT with read-only
 *                                   access to the private release repo.
 */
exports.default = async function beforeBuild(context) {
  // --- Signing detection --------------------------------------------------
  // Detect signing across the three vectors that electron-builder honors:
  //  1. CLI override:  --config.mac.identity=<name|null>
  //  2. Env override:  CSC_LINK present
  //  3. Resolved package.json mac.identity
  // CLI override wins because beforeBuild fires before electron-builder fully
  // merges CLI flags into the packager config, so we parse argv directly.
  function readIdentityFromArgv() {
    const raw = process.argv.find((a) => a.startsWith('--config.mac.identity'));
    if (!raw) return undefined;
    const eq = raw.indexOf('=');
    if (eq === -1) return undefined;
    const v = raw.slice(eq + 1).replace(/^['"]|['"]$/g, '');
    if (v === 'null' || v === '') return null;
    return v;
  }
  function hasLocalSigningIdentity(identityName) {
    if (!identityName) return false;
    try {
      const output = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return output
        .split('\n')
        .some((line) => line.includes(identityName) && !line.includes('0 valid identities found'));
    } catch (err) {
      void err;
      return false;
    }
  }
  let macIdentity = readIdentityFromArgv();
  if (macIdentity === undefined) {
    try {
      macIdentity = context && context.packager && context.packager.config && context.packager.config.mac && context.packager.config.mac.identity;
    } catch (_) {
      macIdentity = undefined;
    }
  }
  let signed;
  if (macIdentity === null) {
    signed = false;
  } else if (typeof macIdentity === 'string' && macIdentity.length > 0) {
    signed = !!process.env.CSC_LINK || hasLocalSigningIdentity(macIdentity);
    if (!signed) {
      console.warn(`[beforeBuild] Requested mac identity "${macIdentity}" was not available; build will not be Developer ID signed.`);
    }
  } else {
    signed = !!process.env.CSC_LINK;
  }

  // Two credential modes, mirroring build/notarize.js: the APPLE_ID env triplet,
  // or a notarytool keychain profile (APPLE_KEYCHAIN_PROFILE) plus the public
  // APPLE_TEAM_ID the signature preflight compares against.
  const notarized = signed && (
    !!(
      process.env.APPLE_ID &&
      process.env.APPLE_APP_SPECIFIC_PASSWORD &&
      process.env.APPLE_TEAM_ID
    ) ||
    !!(process.env.APPLE_KEYCHAIN_PROFILE && process.env.APPLE_TEAM_ID)
  );

  // --- Private-updater auth (RUNTIME-injected, never baked) ---------------
  // SECURITY §2.2: we no longer write build/updater-auth.json (it was packaged
  // into the asar and the GitHub PAT was recoverable via `npx asar extract`).
  // The update-feed token is now resolved at RUNTIME from the
  // FANMETRICS_UPDATE_TOKEN env var (see main.js getPrivateFeedAuth).
  // Here we only purge any stale baked auth file from a previous build and
  // record the (non-secret) owner/repo + whether this build intends the private
  // feed. `privateFeed` reflects build-time token presence so a developer's own
  // local build (same env at build + runtime) keeps working; distributed builds
  // without a runtime token fall back to manual update.
  const buildDir = path.join(context.appDir, 'build');
  const staleAuthPath = path.join(buildDir, 'updater-auth.json');
  if (fs.existsSync(staleAuthPath)) {
    try { fs.unlinkSync(staleAuthPath); } catch (_) { /* non-fatal */ }
    console.log('[beforeBuild] Removed stale build/updater-auth.json (token is now runtime-injected).');
  }
  // privateFeed is ALWAYS true for packaged builds so shouldUseAutoUpdater()
  // returns true regardless of code-signing state. End users supply the GitHub
  // PAT via Settings → Workspace → "Update token" (persisted in the encrypted
  // secret store); the env var still wins when present (CI / developer builds).
  const privateFeedIntended = true;
  const envToken = process.env.FANMETRICS_UPDATE_TOKEN;
  console.log(`[beforeBuild] Private feed: always enabled for packaged builds; token is runtime-injected (env ${envToken ? 'PRESENT' : 'ABSENT'}).`);

  // --- build-info.json ----------------------------------------------------
  const info = {
    signed,
    notarized,
    // `privateFeed: true` tells main.js to engage electron-updater for the
    // check+download pass; the actual token is supplied at runtime via env.
    privateFeed: privateFeedIntended,
    // Non-secret feed coordinates so main.js doesn't hardcode them.
    updaterOwner: 'alecmari',
    updaterRepo: 'fanmetrics',
    channel: process.env.BUILD_CHANNEL || 'latest',
    buildTime: new Date().toISOString(),
  };

  const outPath = path.join(buildDir, 'build-info.json');
  fs.writeFileSync(outPath, JSON.stringify(info, null, 2));
  console.log(
    `[beforeBuild] Wrote build-info.json — signed: ${signed},` +
    ` notarized: ${notarized}, privateFeed: ${info.privateFeed}`
  );

  // --- Client-safe mesh relay config (extraResources source) -------------
  // electron-builder copies build/.env.mesh.staged → Resources/.env.mesh.
  // Materialize it here so the build never hard-fails on the missing local
  // secret while still shipping the real client-safe config when present.
  stageMeshRelayConfig({ repoRoot: context.appDir, buildDir });

  // --- Embedded llama-server binary --------------------------------------
  // Fetch the upstream llama.cpp release artifact for each electron-builder
  // arch we're packaging, extract llama-server (+ its dylib dependencies),
  // and stage it under electron/creative-analysis/llama-server-bins/. The
  // asarUnpack rule in package.json keeps the binary outside the asar
  // archive so it can actually execute at runtime.
  //
  // electron-builder gives us context.arch via context.arch (string) on
  // newer versions; older versions surface arch through electronPlatformName
  // / electronArch. We try a few attribute paths and fall back to packaging
  // every supported target so a missing field doesn't silently ship an
  // incomplete app.
  const requestedArch =
    (context && (context.arch || (context.platformPackager && context.platformPackager.platform && context.platformPackager.platform.archs))) || null;
  const targetKey = (() => {
    // Map electron-builder's arch number / string into our TARGETS keys.
    // Numeric arch comes from electron-builder's Arch enum: 0=ia32, 1=x64, 3=arm64.
    if (requestedArch === 3 || requestedArch === 'arm64') return 'mac-arm64';
    if (requestedArch === 1 || requestedArch === 'x64') return null; // mac-x64 not yet shipped
    return null;
  })();
  // P0-09: everything electron-builder stages is, by definition, handed to a
  // user. Every fetch below runs on the DISTRIBUTION path — unpinned artifacts
  // hard-fail here and the developer escape hatches are refused. See
  // build/supply-chain.js.
  // Windows (and any non-mac) targets ship NO llama-server / ffmpeg binaries:
  // Creative Analysis reports UNSUPPORTED_PLATFORM at runtime and the rest of
  // the app is unaffected. package.json build.win.files excludes the (tracked,
  // mac-only) llama-server-bins / media-tools-bins trees from the package, so
  // nothing on disk is deleted here.
  const buildPlatform = (context && context.platform && (context.platform.nodeName || context.platform.name)) || process.platform;
  const isMacBuild = buildPlatform === 'darwin' || buildPlatform === 'mac';
  if (!isMacBuild) {
    console.warn(
      `[beforeBuild] Non-mac build (${buildPlatform}) — llama-server and ffmpeg are NOT bundled; ` +
      'Creative Analysis local-lab features will show as unavailable.'
    );
  }

  if (isMacBuild && targetKey && TARGETS[targetKey]) {
    try {
      const tag = process.env.LLAMA_SERVER_TAG || DEFAULT_TAG;
      console.log(`[beforeBuild] fetching llama-server for ${targetKey} (tag=${tag})`);
      await fetchLlamaServer({ tag, targetKey, force: false, distribution: true });
    } catch (err) {
      // Hard-fail: shipping a packaged app without the embedded sidecar
      // means Creative Analysis silently doesn't work for end users.
      console.error('[beforeBuild] llama-server fetch failed:', err.message);
      throw err;
    }
  } else if (isMacBuild) {
    console.warn(
      `[beforeBuild] No llama-server target for arch=${requestedArch}. ` +
      `Creative Analysis will not function on this build target until a ` +
      `binary is added to TARGETS in build/fetch-llama-server.js.`
    );
  }

  // --- Embedded ffmpeg + ffprobe -----------------------------------------
  // The Creative Analysis pipeline shells out to ffmpeg (frame extraction,
  // contact sheets, audio extraction) and ffprobe (metadata) at every stage.
  // Bundling them removes the per-machine "install Homebrew" prerequisite.
  // Same target-key map as llama-server; arches we haven't shipped yet are
  // a soft warning so the build still succeeds while we expand support.
  // MEDIA_TOOLS_OMIT=1 — owner-sanctioned OMISSION for builds that should not
  // bundle ffmpeg/ffprobe. The binaries are pinned in fetch-media-tools.js to
  // the SHA-256 digests GitHub publishes for the ffmpeg-static b6.1.1 release
  // (GPL-3.0 builds, see THIRD_PARTY_LICENSES.md), so pinned builds can bundle
  // them; omission is for builds that skip them. It is not the unpinned escape:
  // no third-party binary ships at all.
  // Any previously dev-fetched (unverified) staged tree is REMOVED so it cannot
  // ride into the package via the electron/** files glob. Creative Analysis
  // falls back to a system-installed ffmpeg on the user's machine at runtime.
  if (process.env.MEDIA_TOOLS_OMIT === '1') {
    const stagedBins = path.join(__dirname, '..', 'electron', 'creative-analysis', 'media-tools-bins');
    fs.rmSync(stagedBins, { recursive: true, force: true });
    console.warn(
      '[beforeBuild] MEDIA_TOOLS_OMIT=1 — ffmpeg/ffprobe are NOT bundled in this build ' +
      'and any previously staged media-tools-bins tree was removed. Creative Analysis ' +
      'will require a system ffmpeg on the target machine.'
    );
  } else if (isMacBuild && targetKey && MEDIA_TOOL_TARGETS[targetKey]) {
    try {
      const version = process.env.MEDIA_TOOLS_VERSION || DEFAULT_MEDIA_TOOLS_VERSION;
      console.log(`[beforeBuild] fetching media tools for ${targetKey} (version=${version})`);
      await fetchMediaTools({ version, targetKey, force: false, distribution: true });
    } catch (err) {
      console.error('[beforeBuild] media-tools fetch failed:', err.message);
      throw err;
    }
  } else if (isMacBuild && targetKey) {
    console.warn(
      `[beforeBuild] No media-tools target for ${targetKey}. ` +
      `Creative Analysis will require ffmpeg/ffprobe to be installed by the ` +
      `end user on this build target until a binary is added to TARGETS in ` +
      `build/fetch-media-tools.js.`
    );
  }

  // --- Vendored lab Python deps (yt-dlp) ---------------------------------
  // The lab needs llama-server + ffmpeg, which only ship on mac, so non-mac
  // targets report UNSUPPORTED_PLATFORM and skip vendoring (no Python/pip needed).
  if (!isMacBuild) {
    console.warn('[beforeBuild] Non-mac build — lab vendor (yt-dlp) NOT installed.');
  } else {
    try {
      console.log('[beforeBuild] installing lab vendor deps (yt-dlp)');
      await fetchLabVendor({ force: false, distribution: true });
    } catch (err) {
      console.error('[beforeBuild] lab-vendor install failed:', err.message);
      throw err;
    }
  }
};
