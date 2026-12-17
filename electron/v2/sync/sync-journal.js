'use strict';

// electron/v2/sync/sync-journal.js — release 18 sync safety net: an append-only
// record of what sharing did on this Mac (published, applied, held, declined,
// refused), for the debug snapshot and the diagnostics bundle.
//
//   <userData>/editions/sync-journal.jsonl     the live file, one JSON object per line
//   <userData>/editions/sync-journal.1.jsonl   the previous file after a rotation
//
// The live file holds at most MAX_LINES lines: the append that would pass the
// cap first renames it to .1 (replacing the older .1), so at most 2 × MAX_LINES
// lines are ever on disk. tail(n) reads across both files.
//
// What a line may hold (everything else is dropped):
//   at        ISO time of the record
//   kind      short lower-case word ('publish', 'apply', 'shrink', ...)
//   code      an E_* code or null
//   partition 'org' | 'artist:<id>' | 'artist:<id>:<service>' (≤ 120 chars) or null
//   seq       a non-negative integer or null
//   detail    a flat object of ≤ 12 small values: finite numbers, booleans,
//             null, strings ≤ 64 chars (redacted). No nesting, no arrays.
//   message   passed through diagnostics-export redactText, cut to 200 chars
// Never throws: record() answers { ok:false } when the disk refuses.

const fs = require('fs');
const path = require('path');
const { redactText } = require('../../diagnostics-export');

const MAX_LINES = 500;
const MAX_MESSAGE = 200;
const MAX_DETAIL_KEYS = 12;
const MAX_DETAIL_STRING = 64;
const FILE_NAME = 'sync-journal.jsonl';
const ROTATED_NAME = 'sync-journal.1.jsonl';

const KIND_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const CODE_RE = /^E_[A-Z0-9_]{1,60}$/;
const PARTITION_RE = /^(?:org|artist:[A-Za-z0-9_.-]{1,80}(?::[a-z0-9_-]{1,32})?)$/;
const DETAIL_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

function _cleanString(v, max) {
  return redactText(String(v)).replace(/[\r\n\t]+/g, ' ').slice(0, max);
}

function cleanDetail(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(detail)) {
    if (n >= MAX_DETAIL_KEYS) break;
    if (!DETAIL_KEY_RE.test(k)) continue;
    if (typeof v === 'number') { if (!Number.isFinite(v)) continue; out[k] = v; }
    else if (typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string') { if (v.length > MAX_DETAIL_STRING * 4) continue; out[k] = _cleanString(v, MAX_DETAIL_STRING); }
    else continue;
    n += 1;
  }
  return n ? out : null;
}

/** Shape one record into the line that is written. Pure. */
function cleanEntry(input, nowIso) {
  const e = input && typeof input === 'object' ? input : {};
  const seq = typeof e.seq === 'number' || (typeof e.seq === 'string' && /^\d{1,15}$/.test(e.seq)) ? Number(e.seq) : NaN;
  return {
    at: nowIso,
    kind: typeof e.kind === 'string' && KIND_RE.test(e.kind) ? e.kind : 'note',
    code: typeof e.code === 'string' && CODE_RE.test(e.code) ? e.code : null,
    partition: typeof e.partition === 'string' && PARTITION_RE.test(e.partition) ? e.partition : null,
    seq: Number.isSafeInteger(seq) && seq >= 0 ? seq : null,
    detail: cleanDetail(e.detail),
    message: e.message === undefined || e.message === null ? null : _cleanString(e.message, MAX_MESSAGE),
  };
}

function _readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0);
  } catch (_) { return []; }
}

function _parse(lines) {
  const out = [];
  for (const l of lines) {
    try { const o = JSON.parse(l); if (o && typeof o === 'object') out.push(o); } catch (_) { /* a torn line is skipped */ }
  }
  return out;
}

/**
 * @param {{ userDataDir?:string, dir?:string, maxLines?:number, now?:() => Date|number|string }} opts
 *   dir overrides <userDataDir>/editions (tests).
 */
function createSyncJournal(opts = {}) {
  const dir = opts.dir || (opts.userDataDir ? path.join(opts.userDataDir, 'editions') : null);
  if (!dir) throw new TypeError('createSyncJournal needs userDataDir or dir');
  const maxLines = Number.isInteger(opts.maxLines) && opts.maxLines > 0 ? opts.maxLines : MAX_LINES;
  const now = typeof opts.now === 'function' ? opts.now : () => new Date();
  const file = path.join(dir, FILE_NAME);
  const rotated = path.join(dir, ROTATED_NAME);
  let lineCount = null; // lazily counted from disk on first append

  function _iso() {
    try { return new Date(now()).toISOString(); } catch (_) { return new Date().toISOString(); }
  }

  /** Append one record. → { ok:true, entry } | { ok:false, code:'E_JOURNAL_WRITE' } */
  function record(input) {
    try {
      const entry = cleanEntry(input, _iso());
      fs.mkdirSync(dir, { recursive: true });
      if (lineCount === null) lineCount = _readLines(file).length;
      if (lineCount >= maxLines) {
        fs.renameSync(file, rotated);
        lineCount = 0;
      }
      fs.appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
      lineCount += 1;
      return { ok: true, entry };
    } catch (_) {
      lineCount = null;
      return { ok: false, code: 'E_JOURNAL_WRITE' };
    }
  }

  /** The newest n records, oldest first (n defaults to 50, at most 2 × maxLines). */
  function tail(n = 50) {
    const want = Math.max(0, Math.min(Number.isInteger(n) ? n : 50, maxLines * 2));
    if (!want) return [];
    let lines = _readLines(file);
    if (lines.length < want) lines = _readLines(rotated).concat(lines);
    return _parse(lines.slice(-want));
  }

  return { record, tail, file, rotatedFile: rotated, maxLines };
}

// The app's journal under Electron's userData, made on first use.
let _default = null;
function _defaultJournal() {
  if (_default) return _default;
  const { app } = require('electron');
  _default = createSyncJournal({ userDataDir: app.getPath('userData') });
  return _default;
}

/** Best-effort append to the app's journal; never throws. */
function record(input) {
  try { return _defaultJournal().record(input); } catch (_) { return { ok: false, code: 'E_JOURNAL_WRITE' }; }
}

/** The app journal's newest n records; [] when it cannot be read. */
function tail(n) {
  try { return _defaultJournal().tail(n); } catch (_) { return []; }
}

module.exports = {
  createSyncJournal,
  record,
  tail,
  cleanEntry,
  cleanDetail,
  MAX_LINES,
  MAX_MESSAGE,
  FILE_NAME,
  ROTATED_NAME,
};
