'use strict';

// electron/diagnostics-export.js — Status › "Diagnostics · Export…" (1.6 B5,
// 2026-10-01).
//
// Builds a small, redacted support bundle for THIS Mac and, after the owner has
// seen exactly what is inside (preview) and picked a place (save dialog), writes
// it as sa-diag-<device>-<stamp>.zip.
//
// WHAT IS INSIDE (each a generated JSON/text file, nothing copied):
//   app.json        app / Electron / OS versions and architecture
//   schema.json     the schema ledger (schema_migrations: id, name, applied_at)
//   tables.json     row counts per table (counts only, never a row)
//   log.txt         the last 2,000 log lines, redacted as one text
//   sync.json       sync role and heads (edition sync status, redacted)
//   sync-detail.json  the sync debug snapshot (v2/sync/sync-debug.js): per
//                   partition published / received seq, pending work, holds,
//                   the newest journal records in plain words (release 18)
//   sync-errors.json  the sync journal's newest 200 records in plain words
//   backups.json    the backups list (file name, kind, time, size)
//   settings.json   settings with every secret-shaped key REMOVED
//
// WHAT IS NEVER INSIDE: a database file, a captured data file, tokens, keys,
// passwords, cookies, Authorization headers, sb_ secrets, ghp_/github_pat_
// tokens or OAuth codes; quoted captions, comments, titles, descriptions and
// bios in log lines are cut (`redactContent`). Three layers make that true:
//   1. the bundle is assembled only from the readers below (no file copies);
//   2. `redactText` / `redactValue` are pure and tested; settings drop secret
//      keys entirely and never ship a value from one;
//   3. `findLeaks` scans every generated file right before writing; a hit
//      fails the export (nothing is written) rather than shipping a secret.
//
// Seams: createDiagnosticsExport(deps) takes every outside fact as a function
// so tests run it with fakes; defaultDeps() wires the real ones lazily.
// No network. No collection. The only writes are the temp folder (removed in
// `finally`) and the zip at the path the owner chose (or, for the release 18
// "Send diagnostics" button, the Desktop: writeToDesktop()).
//
// collectForUpload() builds the SMALL subset the team owner may receive
// (app, sync, sync-detail, sync-errors, tables — never log.txt or settings),
// gated again with findLeaks and capped at UPLOAD_MAX_BYTES of JSON. This
// module never sends it; electron/ipc/sync-debug-handlers.js does.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const LOG_TAIL_LINES = 2000;
// Read at most this much of the log's end; 2,000 lines are far smaller.
const LOG_TAIL_BYTES = 4 * 1024 * 1024;
const MAX_LINE_CHARS = 2000;
const EXCERPT_LINES = 20;
const REDACTED = '[redacted]';
const SYNC_ERRORS_TAIL = 200;
const UPLOAD_MAX_BYTES = 512 * 1024;
// The only sections that may leave this Mac for the team owner.
const UPLOAD_SECTIONS = Object.freeze(['app', 'sync', 'sync-detail', 'sync-errors', 'tables']);

// ── redaction (pure) ────────────────────────────────────────────────────────
//
// ONE table drives both the redactor and the leak gate: every rule's pattern
// never matches its own output (values become `[redacted]`, which no value
// pattern accepts), so `findLeaks` tests the same patterns on the finished
// text. The gate can therefore never be weaker than the redactor.

// Secret NAMES, matched as the END of a key in any casing or separator style:
// refresh_token, refreshToken, REFRESH-TOKEN, SA_SYNC_TOKEN, x-api-key,
// clientSecret, SUPABASE_SERVICE_ROLE_KEY, sp_dc, sessionid, webhookUrl…
// Shared by the text pair rule, the leak gate and `isSecretKey`.
const SECRET_NAME_SRC = '(?:token|secret|passw(?:or)?d|pwd|passphrase|api[_-]?key|apikey|key|private[_-]?key|credentials?|cookies?|authorization|auth|auth[_-]?code|session[_-]?id|sid|sp[_-]?dc|csrf|dsn|signature|sig|webhook(?:[_-]?url)?|service[_-]?role|bearer|otp|pin|jwt|github[_-]?pat)';
// Names too common to match as a suffix (autoRefresh, compat): only the whole
// name or after a separator — refresh=…, auth.refresh=…, github_pat=…, PAT=….
const BARE_NAME_SRC = '(?:[A-Za-z0-9_.-]*?[_.-])?(?:refresh|pat)';
// A whole key name ending in a secret name (camelCase, snake, kebab, ENV).
const NAME_RE_SRC = `(?:[A-Za-z0-9_.-]*?${SECRET_NAME_SRC}|${BARE_NAME_SRC})`;
// A value: a quoted string, or an optional auth scheme + one token.
const VALUE_SRC = `(?:"(?!\\[redacted\\])[^"\\r\\n]+"|'(?!\\[redacted\\])[^'\\r\\n]+'|(?!["']?\\[redacted\\])(?:(?:Bearer|Basic|Token|Digest)\\s+)?[^\\s,;&#"'}\\[\\])]+)`;
// `name = value`, `name: value`, `"name": "value"`, `export NAME=value`.
const PAIR_SRC = `(?<![A-Za-z0-9_.-])(["']?${NAME_RE_SRC}["']?\\s*[:=]\\s*)(${VALUE_SRC})`;

// Key names whose VALUES are secrets (settings / JSON objects). Case-insensitive:
// a name ending in a secret name (optionally + s/Url/Path/Json/File/Value), or
// containing one of the unmistakable words.
const SECRET_KEY_RE = new RegExp(`${SECRET_NAME_SRC}(?:s|[_-]?(?:url|path|json|file|value))?$`
  + '|(?:^|[_.-])(?:refresh|pat)$'
  + '|token|secret|passw|private|credential|cookie|session|oauth|code_verifier|^code$|serviceaccount|service_account|keyfile|pkcs|seed|salt|nonce', 'i');

/** True when a settings/object key names a secret (its value never ships). */
function isSecretKey(key) {
  return typeof key === 'string' && SECRET_KEY_RE.test(key);
}

const REDACTED_Q = (v) => (v[0] === '"' || v[0] === "'" ? `${v[0]}${REDACTED}${v[0]}` : REDACTED);

// Long base64 runs only when they look like key material, never like a path:
// a `+` or `=`, or no `/` with upper, lower and digits all present.
function looksLikeKeyLine(run) {
  if (/[+=]/.test(run)) return true;
  return !run.includes('/') && /[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run);
}

// Ordered: block and header shapes first, then name=value pairs, then token shapes.
// Every open-ended run starts at a boundary (lookbehind), so a long line costs
// linear time, not quadratic.
// Each: { name, re (global), rep } — `name` is what the leak gate reports.
const RULES = [
  // PEM blocks (redactText runs over the whole log text, so a block spans lines);
  // a block cut by the tail start leaves body lines before an orphan END line.
  { name: 'private key', re: /-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|$(?![\s\S]))/g, rep: REDACTED },
  { name: 'private key', re: /(?:^[ \t]*[A-Za-z0-9+/=]{16,}[ \t]*\r?\n)+[ \t]*-----END [A-Z ]+-----/gm, rep: REDACTED },
  { name: 'key material', re: /^[ \t]*[A-Za-z0-9+/]{40,}={0,2}[ \t]*$/gm, rep: (m) => (looksLikeKeyLine(m.trim()) ? REDACTED : m) },
  // Cookie headers: every cookie to the end of the line (or the closing quote).
  { name: 'cookie header', re: /(\b(?:set-)?cookie["']?\s*[:=]\s*)(?:"(?!\[redacted\])[^"\r\n]*"|'(?!\[redacted\])[^'\r\n]*'|(?![\s"']*\[redacted\])\S[^\r\n]*)/gi, rep: (m, pre) => `${pre}${REDACTED_Q(m.slice(pre.length))}` },
  // Authorization-type headers: the scheme and the one credential after it.
  { name: 'authorization header', re: /(\b(?:proxy-)?authorization["']?\s*[:=]\s*)((?:"(?!\[redacted\])[^"\r\n]*"|'(?!\[redacted\])[^'\r\n]*'|(?!["']?\[redacted\])(?:(?:Bearer|Basic|Token|Digest)\s+)?[^\s,;"'})]+))/gi, rep: (m, pre, v) => `${pre}${REDACTED_Q(v)}` },
  // Any `name=value` / `"name": "value"` / `export NAME=value` whose name ends in a secret name.
  { name: 'secret value', re: new RegExp(PAIR_SRC, 'gi'), rep: (m, pre, v) => `${pre}${REDACTED_Q(v)}` },
  { name: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, rep: `Bearer ${REDACTED}` },
  { name: 'basic credentials', re: /\bBasic\s+[A-Za-z0-9+/=]{8,}/g, rep: `Basic ${REDACTED}` },
  // Supabase secret / publishable keys and personal access tokens.
  { name: 'supabase key', re: /\bsb_(secret|publishable)_[A-Za-z0-9_-]{4,}/g, rep: `sb_$1_${REDACTED}` },
  { name: 'supabase token', re: /\bsbp_[A-Za-z0-9]{8,}/g, rep: `sbp_${REDACTED}` },
  // GitHub tokens.
  { name: 'github token', re: /\bgithub_pat_[A-Za-z0-9_]{4,}/g, rep: `github_pat_${REDACTED}` },
  { name: 'github token', re: /\bgh[pousr]_[A-Za-z0-9]{8,}/g, rep: REDACTED },
  // Google (OAuth access tokens, API keys, auth codes), Slack, OpenAI/Anthropic-style, AWS.
  { name: 'google token', re: /\bya29\.[A-Za-z0-9._-]{8,}/g, rep: REDACTED },
  { name: 'google api key', re: /\bAIza[0-9A-Za-z_-]{20,}/g, rep: REDACTED },
  { name: 'oauth code', re: /(?<![A-Za-z0-9])4\/0A[A-Za-z0-9_-]{8,}/g, rep: REDACTED },
  { name: 'spotify cookie', re: /\bAQ[A-Za-z0-9_-]{20,}/g, rep: REDACTED },
  { name: 'spotify token', re: /\bBQ[A-Za-z0-9_-]{60,}/g, rep: REDACTED },
  // Google refresh tokens (Sheets, YouTube) and Meta / Instagram Graph tokens.
  { name: 'google refresh token', re: /(?<![A-Za-z0-9])1\/\/0[A-Za-z0-9_-]{20,}/g, rep: REDACTED },
  { name: 'meta token', re: /\bEAA[A-Za-z0-9]{60,}/g, rep: REDACTED },
  { name: 'instagram token', re: /\bIG[A-Z]{2}[A-Za-z0-9_-]{60,}/g, rep: REDACTED },
  { name: 'slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{8,}/g, rep: REDACTED },
  { name: 'webhook url', re: /\bhttps?:\/\/(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/[^\s"'<>]+/gi, rep: REDACTED },
  { name: 'api key', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{12,}/g, rep: REDACTED },
  { name: 'aws key', re: /\bAKIA[0-9A-Z]{16}\b/g, rep: REDACTED },
  // JWTs (header.payload.signature).
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, rep: REDACTED },
  // Credentials inside a URL: scheme://user:pass@host.
  { name: 'url credentials', re: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)(?!\[redacted\])[^\s/@:"']+:[^\s/@"']+@/gi, rep: `$1${REDACTED}@` },
  // URL / query parameters that carry secrets, incl. the OAuth `code=` and `state=`.
  { name: 'secret url parameter', re: /([?&#;]\s*(?:access_token|refresh_token|id_token|token|auth_token|code|state|client_secret|secret|password|passwd|pwd|api[_-]?key|apikey|key|sig|signature|session|sessionid|sid|sp_dc|sp_key|oauth_verifier|oauth_token|oauth_token_secret|x-amz-signature|x-amz-security-token)=)(?!\[redacted\])[^\s&#;,"']+/gi, rep: `$1${REDACTED}` },
  // E-mail addresses and home folder names (identities, not needed for support).
  { name: null, re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, rep: '[email]' },
  { name: null, re: /(\/Users\/)(?!~(?:[/\s"']|$))[^/\s"']+/g, rep: '$1~' },
];

/** Redact one string. Pure; never throws; non-strings come back as ''. */
function redactText(input) {
  if (typeof input !== 'string') return '';
  let s = input;
  for (const { re, rep } of RULES) {
    try { re.lastIndex = 0; s = s.replace(re, rep); } catch (_) { /* keep going */ }
  }
  return s;
}

// Captured text that a log line might quote (a caption, a comment…): the
// quoted value after a content-named key is cut. Log text only — settings and
// sync keys such as `title` are product facts, not captured content. Gated on
// log.txt like the secret rules (the pattern never matches its own output).
const CONTENT_RE = /(?<![A-Za-z0-9_.-])(["']?[A-Za-z0-9_]*?(?:caption|comment|text|title|description|bio|body|transcript|lyrics)s?["']?\s*[:=]\s*)("(?!\[content\]")(?:[^"\\\r\n]|\\.)+"|'(?!\[content\]')[^'\r\n]+')/gi;
const CONTENT_LEAK_RE = new RegExp(CONTENT_RE.source, 'i');

/** Cut captured-text values from log text. Pure; non-strings come back as ''. */
function redactContent(input) {
  if (typeof input !== 'string') return '';
  CONTENT_RE.lastIndex = 0;
  return input.replace(CONTENT_RE, (m, pre, v) => `${pre}${v[0]}[content]${v[0]}`);
}

/** The log's full redaction: secrets, then captured text. Pure. */
function redactLogText(input) {
  return redactContent(redactText(input));
}

/**
 * Deep-redact a JSON-like value. Secret-named keys are REMOVED (their names are
 * returned in `removed`, never their values); every string is redactText'd.
 * `dropKey` (optional) removes further keys silently (identity labels).
 * Circular references and non-JSON values are dropped. Pure.
 * → { value, removed: string[] }
 */
function redactValue(input, { dropKey = null } = {}) {
  const removed = new Set();
  const seen = new WeakSet();
  function walk(v, depth) {
    if (v === null || v === undefined) return v === undefined ? undefined : null;
    if (typeof v === 'string') return redactText(v);
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'boolean') return v;
    if (typeof v !== 'object' || depth > 12) return undefined;
    if (seen.has(v)) return undefined;
    seen.add(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1)).filter((x) => x !== undefined);
    if (Buffer.isBuffer(v) || ArrayBuffer.isView(v)) return undefined;
    const out = {};
    for (const k of Object.keys(v)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (isSecretKey(k)) { removed.add(k); continue; }
      if (dropKey && dropKey.test(k)) continue;
      const w = walk(v[k], depth + 1);
      if (w !== undefined) out[k] = w;
    }
    return out;
  }
  const value = walk(input, 0);
  return { value: value === undefined ? null : value, removed: [...removed].sort() };
}

// The gate: the same rules, non-global (no rule matches its own output), plus
// the one shape no rule rewrites. 'key material' is checked line by line.
const KEY_LINE_RE = /^[ \t]*[A-Za-z0-9+/]{40,}={0,2}[ \t]*$/;
const LEAK_RULES = [
  ...RULES.filter((r) => r.name && r.name !== 'key material').map((r) => [r.name, new RegExp(r.re.source, r.re.flags.replace('g', ''))]),
  ['key material', { test: (t) => t.split(/\r?\n/).some((l) => KEY_LINE_RE.test(l) && looksLikeKeyLine(l.trim())) }],
  ['sqlite file', /^SQLite format 3\u0000/],
];

/**
 * Every leak-shaped match in a text, by rule name (deduplicated). Pure.
 * `content: true` (log text) also reports quoted captured text. → string[]
 */
function findLeaks(text, { content = false } = {}) {
  if (typeof text !== 'string') return [];
  const hits = [];
  for (const [name, re] of LEAK_RULES) if (re.test(text) && !hits.includes(name)) hits.push(name);
  if (content && CONTENT_LEAK_RE.test(text)) hits.push('captured text');
  return hits;
}

/** The gate for one generated file: log.txt is also checked for captured text. */
function leaksOf(file, text) {
  return findLeaks(text, { content: file === 'log.txt' });
}

// ── small helpers ───────────────────────────────────────────────────────────

/** Device name for the file name: letters, digits and dashes, at most 40. */
function deviceSlug(name) {
  const s = String(name || '').replace(/\.local$/i, '').replace(/[^A-Za-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return (s || 'mac').slice(0, 40);
}

/** YYYYMMDD-HHMMSS in local time. */
function stampOf(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function fileNameOf(device, ms) {
  return `sa-diag-${deviceSlug(device)}-${stampOf(ms)}.zip`;
}

/** The Desktop file name: sa-diag-<device label>-<YYYYMMDD-HHMM>.zip (local time). */
function desktopFileNameOf(label, ms) {
  return `sa-diag-${deviceSlug(label)}-${stampOf(ms).slice(0, 13)}.zip`;
}

/** The last `n` lines of a file, reading at most LOG_TAIL_BYTES of its end. → string[] | null */
function tailLines(filePath, n = LOG_TAIL_LINES, fsImpl = fs) {
  if (!filePath) return null;
  let fd = null;
  try {
    const st = fsImpl.statSync(filePath);
    if (!st.isFile()) return null;
    const len = Math.min(st.size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fd = fsImpl.openSync(filePath, 'r');
    fsImpl.readSync(fd, buf, 0, len, st.size - len);
    const lines = buf.toString('utf8').split(/\r?\n/);
    if (len < st.size) lines.shift(); // first line is partial
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-n);
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) { try { fsImpl.closeSync(fd); } catch (_) { /* closed */ } }
  }
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** Row counts per table (no content). → [{ table, rows|null }] | null */
function readTableCounts(db) {
  if (!db) return null;
  let names;
  try {
    names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  } catch (_) {
    return null;
  }
  return names.map((table) => {
    try {
      const r = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get();
      return { table, rows: r ? Number(r.n) : null };
    } catch (_) {
      return { table, rows: null };
    }
  });
}

/** The schema ledger. → [{ id, name, appliedAt }] | null */
function readSchemaLedger(db) {
  if (!db) return null;
  try {
    return db.prepare('SELECT id, name, applied_at AS appliedAt FROM schema_migrations ORDER BY id').all()
      .map((r) => ({ id: r.id, name: r.name, appliedAt: r.appliedAt }));
  } catch (_) {
    return null;
  }
}

// Identity fields that are not needed to diagnose sync (device and person labels).
const SYNC_IDENTITY_KEY_RE = /label|device_?id|install_?id|writer_?install|org_?id|hostname|e-?mail|user_?id|^owner|display_?name/i;

/** Sync role and heads, from edition sync status(). Only shape facts survive:
 *  secret-named keys and identity labels (writerLabel, deviceId…) are dropped. */
function syncFacts(status) {
  if (!status || typeof status !== 'object') return null;
  return redactValue({
    role: status.role || 'off',
    publisher: status.publisher || null,
    receiver: status.receiver || null,
    heartbeat: status.heartbeat || null,
  }, { dropKey: SYNC_IDENTITY_KEY_RE }).value;
}

// ── real sources (lazy) ─────────────────────────────────────────────────────

function defaultDeps() {
  const lazy = (fn) => { try { return fn(); } catch (_) { return null; } };
  return {
    now: () => Date.now(),
    hostname: () => lazy(() => os.hostname()),
    app: () => lazy(() => {
      const { app } = require('electron');
      return { name: app.getName(), version: app.getVersion(), packaged: app.isPackaged, locale: app.getLocale() };
    }),
    os: () => ({
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      version: typeof os.version === 'function' ? os.version() : null,
      cpus: lazy(() => os.cpus().length),
      memoryGB: Math.round(os.totalmem() / (1024 ** 3)),
      electron: process.versions.electron || null,
      chrome: process.versions.chrome || null,
      node: process.versions.node || null,
    }),
    db: () => lazy(() => require('./v2/db/helpers/db-safe').tryDb()),
    dbPath: () => lazy(() => require('./v2/db').getDatabasePath()),
    settings: () => lazy(() => require('./store/settings-store').loadSettings()),
    logPath: () => lazy(() => {
      const log = require('electron-log');
      const f = log.transports.file.getFile();
      return f && f.path ? f.path : null;
    }),
    syncStatus: () => null,
    // Release 18: the sync journal tail and the Desktop write.
    journalTail: (n) => require('./v2/sync/sync-journal').tail(n),
    desktopDir: () => { const { app } = require('electron'); return app.getPath('desktop'); },
    deviceLabel: () => lazy(() => {
      const id = require('./store/device-key-store').getIdentity();
      return id && typeof id.deviceLabel === 'string' && id.deviceLabel.trim() ? id.deviceLabel : null;
    }),
    reveal: (p) => { const { shell } = require('electron'); shell.showItemInFolder(p); },
    listBackups: (dir) => require('./v2/db/backup').listBackupFiles(dir),
    tmpdir: () => os.tmpdir(),
    zip: (srcDir, destZip) => new Promise((resolve, reject) => {
      execFile('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--keepParent', srcDir, destZip], { timeout: 60000 }, (err) => (err ? reject(err) : resolve()));
    }),
    log: lazy(() => require('electron-log')) || { warn() {}, info() {} },
  };
}

// ── service ─────────────────────────────────────────────────────────────────

const SECTIONS = Object.freeze([
  { key: 'app', file: 'app.json', label: 'App, OS and version' },
  { key: 'schema', file: 'schema.json', label: 'Schema ledger' },
  { key: 'tables', file: 'tables.json', label: 'Row counts per table' },
  { key: 'log', file: 'log.txt', label: 'Last 2,000 log lines' },
  { key: 'sync', file: 'sync.json', label: 'Sync role and heads' },
  { key: 'sync-detail', file: 'sync-detail.json', label: 'Sharing detail per artist' },
  { key: 'sync-errors', file: 'sync-errors.json', label: 'Recent sharing events' },
  { key: 'backups', file: 'backups.json', label: 'Backups list' },
  { key: 'settings', file: 'settings.json', label: 'Settings' },
]);

function createDiagnosticsExport(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  const safe = (fn) => { try { return fn(); } catch (_) { return null; } };
  // The sync debug snapshot, fed from THIS export's own sources (so a test's
  // fakes reach it) unless the caller passes its own.
  if (typeof deps.debugSnapshot !== 'function') {
    deps.debugSnapshot = () => require('./v2/sync/sync-debug').debugSnapshot({
      status: () => deps.syncStatus(),
      db: () => deps.db(),
      appVersion: () => { const a = deps.app(); return a && a.version ? a.version : null; },
      journalTail: (n) => deps.journalTail(n),
      now: () => deps.now(),
    });
  }

  /**
   * Gather every section. → { device, at, fileName, files: {name: text}, sections: [...] }
   * Each section: { key, label, file, count|null, detail, ok }.
   */
  function collect() {
    const at = deps.now();
    const device = safe(() => deps.hostname()) || 'mac';
    const db = safe(() => deps.db());
    const dbPath = safe(() => deps.dbPath());
    const files = {};
    const sections = [];
    const add = (key, text, count, detail) => {
      const meta = SECTIONS.find((s) => s.key === key);
      files[meta.file] = text;
      sections.push({ key, label: meta.label, file: meta.file, count, detail, ok: count !== null, bytes: Buffer.byteLength(text, 'utf8') });
    };
    const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

    const appInfo = redactValue({ generatedAt: new Date(at).toISOString(), app: safe(() => deps.app()), os: safe(() => deps.os()) }).value;
    add('app', json(appInfo), 1, appInfo && appInfo.app && appInfo.app.version ? `Version ${appInfo.app.version}` : 'Version unknown');

    const ledger = readSchemaLedger(db);
    const head = ledger && ledger.length ? ledger[ledger.length - 1].name : null;
    add('schema', json(ledger), ledger ? ledger.length : null, head ? `Newest ${head}` : 'Not readable');

    const counts = readTableCounts(db);
    add('tables', json(counts), counts ? counts.length : null, counts ? 'Counts only, no rows' : 'Not readable');

    const lines = tailLines(safe(() => deps.logPath()), LOG_TAIL_LINES);
    // Redacted as ONE text, so a secret that spans lines (a PEM block) goes whole.
    const logText = lines ? `${redactLogText(lines.map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l)).join('\n'))}\n` : '';
    add('log', logText, lines ? lines.length : null, lines ? 'Redacted' : 'No log file found');

    const sync = syncFacts(safe(() => deps.syncStatus()));
    add('sync', json(sync), sync ? 1 : null, sync ? `Role ${sync.role}` : 'Not running');

    const detail = safe(() => deps.debugSnapshot());
    // sync-debug's own pass (strings redacted, identity keys dropped); it keeps
    // `code` keys, which redactValue would remove as secret-named.
    const detailValue = detail && typeof detail === 'object' ? safe(() => require('./v2/sync/sync-debug').sanitize(detail)) : null;
    add('sync-detail', json(detailValue), detailValue ? (Array.isArray(detailValue.partitions) ? detailValue.partitions.length : 0) : null,
      detailValue ? `${Array.isArray(detailValue.partitions) ? detailValue.partitions.length : 0} shared parts` : 'Not running');

    const errs = safe(() => require('./v2/sync/sync-debug').journalWords((n) => deps.journalTail(n), SYNC_ERRORS_TAIL));
    add('sync-errors', json(errs), Array.isArray(errs) ? errs.length : null, Array.isArray(errs) ? 'Plain words, no names' : 'Not readable');

    const backupsDir = dbPath ? path.join(path.dirname(dbPath), 'backups') : null;
    const backups = backupsDir ? safe(() => deps.listBackups(backupsDir)) : null;
    const backupRows = Array.isArray(backups)
      ? backups.map((b) => ({ name: b.name, kind: b.kind, at: Number.isFinite(b.at) ? new Date(b.at).toISOString() : null, bytes: b.bytes }))
      : null;
    add('backups', json(backupRows), backupRows ? backupRows.length : null, backupRows ? 'Names and sizes only' : 'Not readable');

    const rawSettings = safe(() => deps.settings());
    const red = rawSettings && typeof rawSettings === 'object' ? redactValue(rawSettings) : null;
    add('settings', json(red ? { settings: red.value, removedKeys: red.removed.length } : null),
      red ? Object.keys(red.value || {}).length : null,
      red ? `${red.removed.length} secret ${red.removed.length === 1 ? 'value' : 'values'} removed` : 'Not readable');

    // For the preview only (never written separately): the newest redacted log
    // lines and the NAMES of the settings that were removed, so the owner can
    // see the redaction working before saving.
    const excerpt = logText ? logText.replace(/\n$/, '').split('\n').slice(-EXCERPT_LINES) : [];
    return { device, at, fileName: fileNameOf(device, at), files, sections, excerpt, removedKeys: red ? red.removed : [] };
  }

  /** What would be inside, for the preview sheet. Never throws. */
  function preview() {
    try {
      const c = collect();
      const leaks = [...new Set(Object.entries(c.files).flatMap(([f, t]) => leaksOf(f, t)))];
      // The excerpt is shown on screen, so it passes the same gate as the files.
      const excerptClean = findLeaks(c.excerpt.join('\n'), { content: true }).length === 0;
      return {
        ok: true,
        fileName: c.fileName,
        sections: c.sections.map(({ key, label, file, count, detail, ok, bytes }) => ({ key, label, file, count, detail, ok, bytes })),
        totalBytes: c.sections.reduce((n, s) => n + s.bytes, 0),
        clean: leaks.length === 0,
        leaks,
        excerpt: excerptClean ? c.excerpt : [],
        removedKeys: c.removedKeys.slice(0, 60),
      };
    } catch (_) {
      return { ok: false, code: 'collect-failed' };
    }
  }

  /**
   * Write the zip to `destPath` (the owner's choice from the save dialog).
   * → { ok:true, path, bytes } | { ok:false, code }
   */
  async function writeZip(destPath) {
    if (typeof destPath !== 'string' || !path.isAbsolute(destPath) || !/\.zip$/i.test(destPath)) {
      return { ok: false, code: 'invalid-path' };
    }
    let c;
    try { c = collect(); } catch (_) { return { ok: false, code: 'collect-failed' }; }
    for (const [file, text] of Object.entries(c.files)) {
      if (leaksOf(file, text).length) return { ok: false, code: 'leak-blocked' };
    }
    let tmp = null;
    try {
      tmp = fs.mkdtempSync(path.join(deps.tmpdir(), 'sa-diag-'));
      const folder = path.join(tmp, c.fileName.replace(/\.zip$/i, ''));
      fs.mkdirSync(folder);
      for (const [name, text] of Object.entries(c.files)) fs.writeFileSync(path.join(folder, name), text, { mode: 0o600 });
      fs.writeFileSync(path.join(folder, 'README.txt'),
        'Fanmetrics diagnostics. No database file and no captured data file is included. Log lines and settings are redacted (tokens, keys, passwords, cookies; quoted captions, comments, titles, descriptions and bios in log lines) and checked again before saving.\n', { mode: 0o600 });
      try { fs.rmSync(destPath, { force: true }); } catch (_) { /* the dialog already confirmed a replace */ }
      await deps.zip(folder, destPath);
      const bytes = fs.statSync(destPath).size;
      return { ok: true, path: destPath, bytes };
    } catch (err) {
      try { deps.log.warn('[diagnostics] export failed:', err && err.message); } catch (_) { /* no log */ }
      return { ok: false, code: 'write-failed' };
    } finally {
      if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ } }
    }
  }

  /**
   * "Send diagnostics": write the zip straight to the Desktop (no dialog) as
   * sa-diag-<device label>-<YYYYMMDD-HHMM>.zip and show it in Finder. The
   * same leak gate as writeZip. → { ok:true, path, bytes } | { ok:false, code }
   */
  async function writeToDesktop() {
    let dir;
    try { dir = deps.desktopDir(); } catch (_) { dir = null; }
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: false, code: 'no-desktop' };
    const label = safe(() => deps.deviceLabel()) || safe(() => deps.hostname()) || 'mac';
    const base = desktopFileNameOf(label, deps.now()).replace(/\.zip$/, '');
    let dest = path.join(dir, `${base}.zip`);
    for (let i = 2; i < 100 && fs.existsSync(dest); i += 1) dest = path.join(dir, `${base}-${i}.zip`);
    if (fs.existsSync(dest)) return { ok: false, code: 'write-failed' };
    const res = await writeZip(dest);
    if (res && res.ok) { try { deps.reveal(res.path); } catch (_) { /* the file is there either way */ } }
    return res;
  }

  /**
   * The subset the team owner may receive: app, sync, sync-detail, sync-errors
   * and tables — never log.txt or settings. Each file passes the leak gate,
   * then the whole body again; oldest journal records are dropped to stay
   * under UPLOAD_MAX_BYTES. → { ok:true, body, bytes } | { ok:false, code }
   */
  // opts.note: the person's own words for the team owner (≤ 500 chars); it
  // goes through the same whole-body leak gate.
  function collectForUpload(opts = {}) {
    let c;
    try { c = collect(); } catch (_) { return { ok: false, code: 'collect-failed' }; }
    const files = {};
    for (const key of UPLOAD_SECTIONS) {
      const meta = SECTIONS.find((s) => s.key === key);
      const text = c.files[meta.file];
      if (typeof text !== 'string') continue;
      if (leaksOf(meta.file, text).length) return { ok: false, code: 'leak-blocked' };
      try { files[meta.file] = JSON.parse(text); } catch (_) { files[meta.file] = null; }
    }
    const note = opts && typeof opts.note === 'string' ? opts.note.trim().slice(0, 500) : '';
    const body = { format: 'sa-diag-upload-1', generatedAt: new Date(c.at).toISOString(), ...(note ? { note } : {}), files };
    const size = () => Buffer.byteLength(JSON.stringify(body), 'utf8');
    // Trim the longest lists, oldest first, until the body fits.
    const trims = [
      () => { const e = files['sync-errors.json']; if (Array.isArray(e) && e.length > 1) { files['sync-errors.json'] = e.slice(Math.ceil(e.length / 2)); return true; } return false; },
      () => { const d = files['sync-detail.json']; if (d && Array.isArray(d.errors) && d.errors.length > 1) { d.errors = d.errors.slice(Math.ceil(d.errors.length / 2)); d.journal = d.errors; return true; } return false; },
      () => { const d = files['sync-detail.json']; if (d && Array.isArray(d.partitions) && d.partitions.length > 1) { d.partitions = d.partitions.slice(0, Math.floor(d.partitions.length / 2)); d.partitionsTrimmed = true; return true; } return false; },
      () => { const t = files['tables.json']; if (Array.isArray(t) && t.length) { files['tables.json'] = null; return true; } return false; },
    ];
    let bytes = size();
    for (const trim of trims) {
      while (bytes > UPLOAD_MAX_BYTES && trim()) bytes = size();
    }
    if (bytes > UPLOAD_MAX_BYTES) return { ok: false, code: 'too-large' };
    if (findLeaks(JSON.stringify(body)).length) return { ok: false, code: 'leak-blocked' };
    return { ok: true, body, bytes };
  }

  return { collect, preview, writeZip, writeToDesktop, collectForUpload, _deps: deps };
}

let _default = null;
function getDiagnosticsExport() {
  if (!_default) _default = createDiagnosticsExport();
  return _default;
}

module.exports = {
  createDiagnosticsExport,
  getDiagnosticsExport,
  redactText,
  redactContent,
  redactLogText,
  redactValue,
  isSecretKey,
  findLeaks,
  RULES,
  tailLines,
  readTableCounts,
  readSchemaLedger,
  deviceSlug,
  fileNameOf,
  desktopFileNameOf,
  SECTIONS,
  UPLOAD_SECTIONS,
  UPLOAD_MAX_BYTES,
  SYNC_ERRORS_TAIL,
  LOG_TAIL_LINES,
};
