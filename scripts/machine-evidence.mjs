#!/usr/bin/env node
/**
 * machine-evidence.mjs
 *
 * Capture uniform, NON-SECRET machine evidence for alpha verification runs so
 * that machines A (owner), B (Al) and C (Zoe) produce identical-shaped evidence
 * with a single command.
 *
 * Covers breakdown v1.3:
 *   - Stage 1.4-S11: machine label, OS platform/release/arch, Node version,
 *     npm version, git SHA + branch, ISO timestamp, gate outcome.
 *   - Stage 1.3-S6 (non-secret fields only): TikTok identity, granted scopes,
 *     captured_at, result state, observation IDs.
 *
 * This tool is PREP ONLY. It satisfies no external step by itself, and both
 * output files state that explicitly.
 *
 * Node builtins only. No dependencies.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

// Each allowlisted field also has a fixed value SHAPE. A root-key allowlist on
// its own is not a boundary: an object nested under an allowed field can carry
// arbitrary keys (`identity: { access_token: "…" }`) and serialize them into
// both outputs, defeating the "ONLY these keys" rule (director ruling C-3-F1,
// round 2). Scalars must be strings; list fields must be arrays of strings.
// Nested objects and nested arrays are refused everywhere.
const TIKTOK_FIELD_SHAPES = Object.freeze({
  identity: 'string',
  granted_scopes: 'string[]',
  captured_at: 'string',
  result_state: 'string',
  observation_ids: 'string[]'
});

const TIKTOK_ALLOWED_KEYS = Object.freeze(Object.keys(TIKTOK_FIELD_SHAPES));

const PREP_NOTICE =
  'PREP ONLY: this evidence file satisfies no external verification step on its own. ' +
  'It records local machine context for cross-machine comparison.';

const HELP = `machine-evidence.mjs — capture non-secret machine evidence

Usage:
  node scripts/machine-evidence.mjs --machine <label> --out <dir> [options]

Required:
  --machine <label>     Machine label (e.g. A-owner, B-al, C-zoe)
  --out <dir>           Output directory (created if missing)

Options:
  --lint-log <path>     Path to a captured \`npm run lint\` log; summary lines
                        (error/warning counts) and a short raw tail are quoted.
  --test-log <path>     Path to a captured \`npm test\` log; summary lines
                        (pass/fail counts) and a short raw tail are quoted.
  --tiktok-json <path>  JSON file with ONLY these keys, in these shapes:
                          identity        string (or null)
                          granted_scopes  array of strings (or null)
                          captured_at     string (or null)
                          result_state    string (or null)
                          observation_ids array of strings (or null)
                        Any other key is a hard error (non-zero exit), and so is
                        a wrong shape. Nested objects and nested arrays are
                        refused everywhere: a root-key allowlist alone would let
                        a forbidden key (e.g. access_token) ride in underneath an
                        allowed field.
  --force               Overwrite existing output files.
  --help                Show this help.

Outputs:
  <out>/<machine>-<utc-date>.json
  <out>/<machine>-<utc-date>.md
  Existing files are NEVER overwritten without --force.

Secret refusal rules (hard error, non-zero exit) — applied to every value that
would be written, including tiktok-json values and log tails:
  1. Full JWT shape: an "eyJ"-prefixed three-segment token (x.y.z).
  2. Supabase-style tokens: ANY "sb_"-prefixed token, not only "sb_secret_"
     and "sb_publishable_" (director ruling C-3-F1).
  3. Any whitespace-free string of 48 or more characters.

Scope of the rule-3 path exemption:
  - --tiktok-json values (and their key names): NO exemption of any kind. Any
    whitespace-free string of 48+ characters is a hard error, path-shaped or
    not. Shorten or redact the value upstream.
  - Log tails and other machine-derived strings: a token is exempt from rule 3
    ONLY when it is genuinely path-shaped: it contains "/" or "\\"; it is
    rooted/explicitly relative ("/", "./", "../", "~/", "C:\\") or ends in a
    file extension; every separator-delimited segment is shorter than 48
    characters; no segment carries an opaque alphanumeric run (24+ characters
    mixing upper and lower case, or 32+ characters of any single case); and at
    most one segment carries a 24+ character run at all. Rules 1 and 2 still
    apply to path-shaped tokens.

Final pre-write scan:
  Both fully serialized outputs (json and md) are re-scanned immediately before
  writing. If either contains a JWT shape ("eyJ"-prefixed x.y.z) or ANY
  "sb_"-prefixed token — in its literal form OR after
  structural quoting/punctuation is condensed away — the run hard-errors and no
  file is written, regardless of where the fragment came from (including quoted
  log tails and values split across adjacent array elements).

This script NEVER serializes process.env and NEVER reads any .env* file.
`;

class EvidenceError extends Error {}

function parseArgs(argv) {
  const opts = { force: false, help: false };
  const flags = new Map([
    ['--machine', 'machine'],
    ['--out', 'out'],
    ['--lint-log', 'lintLog'],
    ['--test-log', 'testLog'],
    ['--tiktok-json', 'tiktokJson']
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--force') {
      opts.force = true;
      continue;
    }
    const key = flags.get(arg);
    if (!key) {
      throw new EvidenceError(`Unknown argument: ${arg}`);
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new EvidenceError(`Missing value for ${arg}`);
    }
    opts[key] = value;
    i += 1;
  }
  return opts;
}

const MAX_TOKEN_LENGTH = 48;
const MAX_PATH_SEGMENT_LENGTH = 48;
// Opaque-run thresholds, applied to each maximal [A-Za-z0-9] run inside a path
// segment (NOT to the segment as a whole: a single "." or "-" must not buy an
// exemption for an otherwise credential-shaped blob).
//   - Mixed-case runs are base64/token shaped and are refused from 24 chars.
//   - Single-case/digit runs (hex, base32, macOS `/var/folders` temp blobs,
//     which are 30 chars) are refused from 32 chars.
// A path may carry at most one "dense" segment (any run >= 24); more than one
// means the value is a blob that was merely chopped up with separators.
const OPAQUE_MIXED_CASE_RUN = 24;
const OPAQUE_SINGLE_CASE_RUN = 32;
const MAX_DENSE_SEGMENTS = 1;
const ALNUM_RUN = /[A-Za-z0-9]+/g;
// Quoting/punctuation that wraps a path when it is embedded in rendered JSON or
// Markdown. Stripped before shape analysis so `"/a/b.md",` still reads as a path.
const WRAPPER_PUNCTUATION = /^[`"'([{<,;:]+|[`"')\]}>,;:.]+$/g;
const PATH_ANCHOR = /^(?:[\\/]|\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/])/;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;

function stripWrapperPunctuation(token) {
  return token.replace(WRAPPER_PUNCTUATION, '');
}

/**
 * True only for tokens that genuinely look like filesystem paths.
 *
 * Merely containing a "/" or "\" is NOT enough: an opaque credential can carry
 * a separator (base64 uses "/") and would otherwise buy a blanket exemption
 * from the length rule. A path-shaped token must (a) be rooted or explicitly
 * relative, or end in a file extension, and (b) break down into segments that
 * are each short and none of which carries an opaque blob. Blob detection looks
 * at the alphanumeric runs INSIDE a segment, so sprinkling "." or "-" into a
 * credential does not make it path-shaped.
 */
function segmentDensity(segment) {
  let dense = false;
  for (const [run] of segment.matchAll(ALNUM_RUN)) {
    if (run.length >= OPAQUE_SINGLE_CASE_RUN) return 'opaque';
    if (run.length >= OPAQUE_MIXED_CASE_RUN) {
      if (/[a-z]/.test(run) && /[A-Z]/.test(run)) return 'opaque';
      dense = true;
    }
  }
  return dense ? 'dense' : 'plain';
}

function isFilesystemPathShaped(rawToken) {
  const token = stripWrapperPunctuation(rawToken);
  if (!token.includes('/') && !token.includes('\\')) return false;
  const segments = token.split(/[\\/]+/).filter((segment) => segment !== '');
  if (segments.length === 0) return false;
  const anchored = PATH_ANCHOR.test(token);
  const named = FILE_EXTENSION.test(segments[segments.length - 1]);
  if (!anchored && !named) return false;
  let denseSegments = 0;
  for (const segment of segments) {
    if (segment.length >= MAX_PATH_SEGMENT_LENGTH) return false;
    const density = segmentDensity(segment);
    if (density === 'opaque') return false;
    if (density === 'dense') denseSegments += 1;
  }
  return denseSegments <= MAX_DENSE_SEGMENTS;
}

const JWT_SHAPE = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/;
// Director ruling C-3-F1: ANY "sb_"-prefixed token hard-errors, not only the
// secret/publishable variants — an unknown or future Supabase key class must
// never be serialized just because its infix is not on a hard-coded list.
const SB_TOKEN = /\bsb_[A-Za-z0-9_-]+/;

/**
 * Returns a reason string when the value looks like a secret, else null.
 *
 * `allowPathExemption` controls rule 3 only. Director ruling C-3-F1 (2026-08-01):
 * --tiktok-json values get NO exemption of any kind — any whitespace-free 48+
 * character string is a hard error, path-shaped or not. Machine-derived strings
 * (log tails, tool-reported paths) keep the narrow path exemption because real
 * checkout and temp-dir paths are legitimately long.
 */
function secretReason(value, { allowPathExemption = true } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (JWT_SHAPE.test(trimmed)) {
    return 'value matches a full JWT shape (eyJ-prefixed x.y.z)';
  }
  if (SB_TOKEN.test(trimmed)) {
    return 'value matches a Supabase-style sb_-prefixed token';
  }
  for (const token of trimmed.split(/\s+/)) {
    if (token.length < MAX_TOKEN_LENGTH) continue;
    // Filesystem paths are legitimately long and are not opaque credentials,
    // but only genuinely path-shaped tokens earn the exemption, and only where
    // the exemption applies at all.
    if (allowPathExemption && isFilesystemPathShaped(token)) continue;
    return `value contains a whitespace-free string of ${token.length} chars (>= ${MAX_TOKEN_LENGTH})`;
  }
  return null;
}

function assertNoSecret(label, value, options) {
  const reason = secretReason(value, options);
  if (reason) {
    throw new EvidenceError(`Refusing to write ${label}: ${reason}.`);
  }
}

function scanDeep(label, value, options) {
  if (typeof value === 'string') {
    assertNoSecret(label, value, options);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => scanDeep(`${label}[${index}]`, entry, options));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      assertNoSecret(`${label}.${key} (key name)`, key, options);
      scanDeep(`${label}.${key}`, entry, options);
    }
  }
}

// --- Final pre-write scan (director ruling C-3-F1, rule 2) -------------------
// The per-value scans above see each string in isolation. This scan sees the
// two fully serialized documents exactly as they would land on disk, and also
// a "condensed" form with structural quoting/punctuation removed, so a token
// chopped across adjacent JSON array elements or Markdown list items still
// reads as one credential. Anchorless variants of the JWT/Supabase patterns are used
// because condensing removes the word boundary that would otherwise precede
// the token.
const JWT_SHAPE_ANYWHERE = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/;
const SB_TOKEN_ANYWHERE = /sb_[A-Za-z0-9_-]+/;
const STRUCTURAL_NOISE = /[\s"'`,[\]{}()<>:;|]+/g;

function assertNoRenderedToken(label, text) {
  const variants = [
    ['literal', String(text)],
    ['punctuation-condensed', String(text).replace(STRUCTURAL_NOISE, '')]
  ];
  for (const [variant, subject] of variants) {
    if (JWT_SHAPE_ANYWHERE.test(subject)) {
      throw new EvidenceError(
        `Refusing to write ${label}: serialized output contains a full JWT shape ` +
          `(eyJ-prefixed x.y.z) in its ${variant} form.`
      );
    }
    if (SB_TOKEN_ANYWHERE.test(subject)) {
      throw new EvidenceError(
        `Refusing to write ${label}: serialized output contains a Supabase-style ` +
          `sb_-prefixed token in its ${variant} form.`
      );
    }
  }
}

function runCommand(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    return { ok: false, value: null, detail: `${command} ${args.join(' ')} unavailable` };
  }
  return { ok: true, value: String(result.stdout || '').trim(), detail: null };
}

function readLogSummary(kind, filePath) {
  if (!filePath) return null;
  if (!fs.existsSync(filePath)) {
    throw new EvidenceError(`${kind} log not found: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const patterns =
    kind === 'lint'
      ? [/\d+\s+problems?/i, /\d+\s+errors?/i, /\d+\s+warnings?/i, /error\b/i, /warning\b/i]
      : [/^#\s*(pass|fail|tests|suites|cancelled|skipped|todo)\b/i, /\bpass\s+\d+/i, /\bfail\s+\d+/i];
  const summary = lines.filter((line) => patterns.some((re) => re.test(line))).slice(-12);
  const tail = lines.filter((line) => line.trim() !== '').slice(-15);
  const block = {
    path: filePath,
    summary_lines: summary,
    raw_tail: tail
  };
  scanDeep(`${kind}_log`, block);
  return block;
}

function describeJsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Hard-errors unless `value` matches the declared shape for a tiktok field.
 *
 * `null` is always accepted (it is how an omitted field is recorded). Anything
 * else must be a string, or an array of strings for a list field. Objects are
 * refused outright: they are the vector that lets a forbidden key such as
 * `access_token` ride into the outputs underneath an allowed root key.
 */
function assertTiktokShape(key, value, shape) {
  if (value === null || value === undefined) return;
  if (shape === 'string') {
    if (typeof value !== 'string') {
      throw new EvidenceError(
        `tiktok-json field "${key}" must be a string or null, got ${describeJsonType(value)}. ` +
          'Nested objects and arrays are refused: they can carry keys outside the ' +
          `non-secret allowlist (${TIKTOK_ALLOWED_KEYS.join(', ')}).`
      );
    }
    return;
  }
  if (!Array.isArray(value)) {
    throw new EvidenceError(
      `tiktok-json field "${key}" must be an array of strings or null, got ` +
        `${describeJsonType(value)}. Nested objects are refused: they can carry keys ` +
        `outside the non-secret allowlist (${TIKTOK_ALLOWED_KEYS.join(', ')}).`
    );
  }
  value.forEach((entry, index) => {
    if (typeof entry !== 'string') {
      throw new EvidenceError(
        `tiktok-json field "${key}[${index}]" must be a string, got ${describeJsonType(entry)}. ` +
          'Nested objects and arrays are refused: they can carry keys outside the ' +
          `non-secret allowlist (${TIKTOK_ALLOWED_KEYS.join(', ')}).`
      );
    }
  });
}

function readTiktokJson(filePath) {
  if (!filePath) return null;
  if (!fs.existsSync(filePath)) {
    throw new EvidenceError(`tiktok-json not found: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new EvidenceError(`tiktok-json is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new EvidenceError('tiktok-json must be a JSON object.');
  }
  const unknown = Object.keys(parsed).filter((key) => !TIKTOK_ALLOWED_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new EvidenceError(
      `tiktok-json contains keys outside the non-secret allowlist: ${unknown.join(', ')}. ` +
        `Allowed keys: ${TIKTOK_ALLOWED_KEYS.join(', ')}.`
    );
  }
  // Shape check BEFORE the secret scan: the allowlist is only a boundary if the
  // allowed fields cannot themselves carry arbitrary nested keys.
  for (const [key, shape] of Object.entries(TIKTOK_FIELD_SHAPES)) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) continue;
    assertTiktokShape(key, parsed[key], shape);
  }
  // No path exemption here: operator-supplied identity fields never need a
  // 48+ character value, so a long opaque string is refused even when it is
  // shaped like a filesystem path.
  scanDeep('tiktok', parsed, { allowPathExemption: false });
  const out = {};
  for (const key of TIKTOK_ALLOWED_KEYS) {
    out[key] = Object.prototype.hasOwnProperty.call(parsed, key) ? parsed[key] : null;
  }
  return out;
}

function buildRecord(opts) {
  const now = new Date();
  const npm = runCommand('npm', ['--version']);
  const head = runCommand('git', ['rev-parse', 'HEAD']);
  const branch = runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD']);

  const lintLog = readLogSummary('lint', opts.lintLog);
  const testLog = readLogSummary('test', opts.testLog);
  const tiktok = readTiktokJson(opts.tiktokJson);

  const gates = [];
  if (lintLog) gates.push('lint');
  if (testLog) gates.push('test');

  const outcome =
    gates.length === 0
      ? 'no-gate-logs-supplied'
      : `gate-logs-captured: ${gates.join(', ')}`;

  const record = {
    schema: 'fanmetrics/machine-evidence@1',
    prep_notice: PREP_NOTICE,
    covers: ['breakdown-v1.3 stage 1.4-S11', 'breakdown-v1.3 stage 1.3-S6 (non-secret fields only)'],
    machine: opts.machine,
    captured_at_utc: now.toISOString(),
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      type: os.type()
    },
    runtime: {
      node_version: process.version,
      npm_version: npm.ok ? npm.value : null,
      npm_detail: npm.ok ? null : npm.detail
    },
    git: {
      sha: head.ok ? head.value : null,
      branch: branch.ok ? branch.value : null,
      detail: head.ok ? null : head.detail
    },
    outcome,
    lint_log: lintLog,
    test_log: testLog,
    tiktok
  };

  scanDeep('record', record);
  return record;
}

function renderMarkdown(record) {
  const lines = [];
  lines.push(`# Machine evidence — ${record.machine}`);
  lines.push('');
  lines.push(`> ${record.prep_notice}`);
  lines.push('');
  lines.push('## Identity');
  lines.push('');
  lines.push(`- machine: \`${record.machine}\``);
  lines.push(`- captured_at_utc: \`${record.captured_at_utc}\``);
  lines.push(`- outcome: \`${record.outcome}\``);
  lines.push(`- covers: ${record.covers.join('; ')}`);
  lines.push('');
  lines.push('## Machine and runtime');
  lines.push('');
  lines.push(`- os.platform: \`${record.os.platform}\``);
  lines.push(`- os.release: \`${record.os.release}\``);
  lines.push(`- os.arch: \`${record.os.arch}\``);
  lines.push(`- os.type: \`${record.os.type}\``);
  lines.push(`- node_version: \`${record.runtime.node_version}\``);
  lines.push(`- npm_version: \`${record.runtime.npm_version ?? 'unavailable'}\``);
  lines.push(`- git.sha: \`${record.git.sha ?? 'unavailable'}\``);
  lines.push(`- git.branch: \`${record.git.branch ?? 'unavailable'}\``);
  lines.push('');

  for (const [title, block] of [
    ['Lint log', record.lint_log],
    ['Test log', record.test_log]
  ]) {
    lines.push(`## ${title}`);
    lines.push('');
    if (!block) {
      lines.push('- not supplied');
      lines.push('');
      continue;
    }
    lines.push(`- source: \`${block.path}\``);
    lines.push('');
    lines.push('Summary lines:');
    lines.push('');
    lines.push('```text');
    lines.push(...(block.summary_lines.length ? block.summary_lines : ['(no summary lines matched)']));
    lines.push('```');
    lines.push('');
    lines.push('Raw tail:');
    lines.push('');
    lines.push('```text');
    lines.push(...(block.raw_tail.length ? block.raw_tail : ['(empty log)']));
    lines.push('```');
    lines.push('');
  }

  lines.push('## TikTok non-secret fields (1.3-S6)');
  lines.push('');
  if (!record.tiktok) {
    lines.push('- not supplied');
  } else {
    for (const key of TIKTOK_ALLOWED_KEYS) {
      const value = record.tiktok[key];
      const rendered = value === null || value === undefined ? 'null' : JSON.stringify(value);
      lines.push(`- ${key}: \`${rendered}\``);
    }
  }
  lines.push('');
  lines.push('## Secret handling');
  lines.push('');
  lines.push('- process.env is never serialized by this tool.');
  lines.push('- no `.env*` file is ever read by this tool.');
  lines.push(
    '- JWT-shaped values, Supabase-style tokens of any class, and 48+ char opaque values are refused.'
  );
  lines.push(
    '- tiktok-json values get no path exemption: any whitespace-free 48+ char string is refused.'
  );
  lines.push(
    '- both serialized outputs are re-scanned for JWT and Supabase token shapes immediately before writing.'
  );
  lines.push('');
  return lines.join('\n');
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  try {
    if (!opts.machine) throw new EvidenceError('--machine is required.');
    if (!opts.out) throw new EvidenceError('--out is required.');
    if (!/^[A-Za-z0-9._-]+$/.test(opts.machine)) {
      throw new EvidenceError('--machine must match [A-Za-z0-9._-]+');
    }

    const record = buildRecord(opts);
    const utcDate = record.captured_at_utc.slice(0, 10);
    const outDir = path.resolve(opts.out);
    fs.mkdirSync(outDir, { recursive: true });

    const jsonPath = path.join(outDir, `${opts.machine}-${utcDate}.json`);
    const mdPath = path.join(outDir, `${opts.machine}-${utcDate}.md`);
    for (const target of [jsonPath, mdPath]) {
      if (fs.existsSync(target) && !opts.force) {
        throw new EvidenceError(`Refusing to overwrite existing file without --force: ${target}`);
      }
    }

    const json = `${JSON.stringify(record, null, 2)}\n`;
    const md = renderMarkdown(record);
    assertNoSecret('rendered json', json);
    assertNoSecret('rendered markdown', md);
    // Final pre-write scan of BOTH fully serialized outputs.
    assertNoRenderedToken('rendered json', json);
    assertNoRenderedToken('rendered markdown', md);

    fs.writeFileSync(jsonPath, json, 'utf8');
    fs.writeFileSync(mdPath, md, 'utf8');
    process.stdout.write(`wrote ${jsonPath}\nwrote ${mdPath}\n`);
    return 0;
  } catch (error) {
    if (error instanceof EvidenceError) {
      process.stderr.write(`machine-evidence: ${error.message}\n`);
      return 1;
    }
    process.stderr.write(`machine-evidence: unexpected failure: ${error.message}\n`);
    return 1;
  }
}

process.exitCode = main();
