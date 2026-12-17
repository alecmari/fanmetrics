'use strict';

// Reading an old spreadsheet for the history import (PLAN-1.7 §4.2, README-drop §3).
// 1.7 night run 2026-10-01. No dependencies: CSV/TSV by hand, XLSX by reading the zip
// with zlib and the sheet XML with a few regexes.
//
// VALUES ONLY. An XLSX formula cell is read as the value Excel last saved for it
// (<v>), never evaluated; a cell with no saved value is empty. Macros, links and
// styles beyond "is this number a date" are ignored.
//
//   readTable(buffer, { name?, sheet?, maxRows?, separator? })
//     -> { format: 'csv'|'xlsx', encoding, separator, sheets, sheet, headers, rows }
//        rows are arrays of trimmed strings; XLSX date cells come back as 'YYYY-MM-DD'.
//        `multiline` lists every quoted CSV cell holding a newline ({ row, col, line,
//        text }); the preview refuses one that sits in the date or a count column, or
//        whose lines read as dated rows (a stray quote that swallowed rows, N1). A header
//        cell whose lines read as dated rows refuses here already (FU-IMPORT M2).
//        The separator is, in order: `separator` (the owner's override), an Excel
//        'sep=;' first line (dropped), '\t' for a .tsv, else detected from the first
//        records read QUOTE-AWARE (a multi-line quoted note never skews it). A quote
//        that is never closed, or one quoted cell spanning more than MAX_QUOTED_LINES
//        lines, or one that closes mid-cell ("1000\n2025-01-02,1010\n2025-01-03,"1020"),
//        refuses with code 'malformed-quote' and the line it opened on (e.line), never
//        silently swallowing rows.
//   detectDateFormat(values, { header?, allowSerial? })
//                              -> { fmt, proven } | null   (null: not a date column)
//        Excel serial days (45292 = 2024-01-01) are only considered for a column whose
//        header says date, or one the owner mapped as the date (allowSerial); they are
//        proven only by the header, so a mapped column of bare numbers is asked about.
//   parseDay(value, fmt)       -> 'YYYY-MM-DD' | null
//   parseCount(value, decimal) -> { value, rounded, placeholder? } | null  ('' / '-' / 'n/a' -> { value: null })
//   detectDecimal(cells, { separator?, format? }) -> { mark: '.'|','|null, proven }

const zlib = require('zlib');
const { fail, isRealDay } = require('../../write-models/_local-tx');

const MAX_ROWS = 20000;
const MAX_UNZIPPED = 64 * 1024 * 1024;
const MAX_QUOTED_LINES = 200;
const SNIFF_RECORDS = 10;
const SEPARATORS = [',', ';', '\t', '|'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// ── text files ─────────────────────────────────────────────────────────────

function _decode(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return { text: buf.subarray(3).toString('utf8'), encoding: 'utf-8' };
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch (_) {
    // Old Excel "CSV" on a Mac or PC: the Western code page, where every byte is a character.
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'windows-1252' };
  }
}

// The separator whose quote-aware split gives the first records the same number of
// cells (two or more), most cells wins. Each candidate is tried with the real
// tokenizer, so a quoted cell holding a newline or another separator is one cell.
function _detectSeparator(text) {
  let best = null; // no candidate fits: readTable reads with ',' after checking the header
  let bestN = 0;
  for (const sep of SEPARATORS) {
    const r = _splitCsv(text, sep, SNIFF_RECORDS);
    if (r.unclosed != null || r.tooLong != null || r.stray != null || !r.rows.length) continue;
    const w = r.rows[0].length;
    if (w < 2 || r.rows.some((row) => row.length !== w)) continue;
    if (w > bestN) { best = sep; bestN = w; }
  }
  return best;
}

// RFC 4180 with any one-character separator, STRICT about quotes (N1). A quote opens
// quoted mode only at the start of a field, leading spaces allowed (N3: `1000, "a, b"`
// is one note); a quote anywhere else is text (7" single). After a closing quote only
// spaces, then the separator, a newline or the end may follow: anything else means
// the quote was a stray that swallowed text, so it is reported (`stray`, the line it
// opened on) instead of silently merging rows. `limit` stops after that many non-empty
// records (separator sniffing). Returns the rows; the 1-based line a quote opened on
// when it is never closed (`unclosed`), runs past MAX_QUOTED_LINES lines (`tooLong`)
// or closes mid-cell (`stray`); and every quoted cell that holds a newline
// (`multiline`: [{ row, col, line, text }], row indexing `rows`), which the preview
// checks against the mapping (a stray quote that closes right before a separator is
// still RFC-valid, so only the mapping can tell a swallowed row from a long note).
function _splitCsv(text, sep, limit = Infinity) {
  const rows = [];
  const multiline = [];
  let row = [];
  let rowMulti = [];
  let field = '';
  let q = false;
  let quotedNl = false;
  let line = 1;
  let openLine = 0;
  let tooLong = null;
  let stray = null;
  const endField = () => {
    if (quotedNl) rowMulti.push({ col: row.length, line: openLine, text: field });
    quotedNl = false;
    row.push(field);
    field = '';
  };
  const push = () => {
    const r = row.map((c) => c.trim());
    if (r.some((c) => c !== '')) {
      for (const m of rowMulti) multiline.push({ row: rows.length, ...m });
      rows.push(r);
    }
    row = [];
    rowMulti = [];
  };
  const pad = sep === '\t' ? /[ ]/ : /[ \t]/;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) line += 1;
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; continue; }
        q = false;
        let j = i + 1;
        while (j < text.length && pad.test(text[j])) j += 1;
        if (j < text.length && text[j] !== sep && text[j] !== '\r' && text[j] !== '\n') { stray = openLine; break; }
        i = j - 1;
      } else {
        field += ch;
        if (ch === '\n' || ch === '\r') quotedNl = true;
        if (line - openLine > MAX_QUOTED_LINES && tooLong == null) { tooLong = openLine; break; }
      }
    } else if (ch === '"' && field.trim() === '') { q = true; openLine = line; field = ''; }
    else if (ch === sep) endField();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') { i += 1; line += 1; }
      endField();
      push();
      if (rows.length >= limit) return { rows, unclosed: null, tooLong: null, stray: null, multiline };
    } else field += ch;
  }
  const unclosed = q && tooLong == null && stray == null ? openLine : null;
  endField();
  push();
  return { rows, unclosed, tooLong, stray, multiline };
}

function _malformedQuote(lineNo, how = 'open') {
  const why = how === 'stray'
    ? `A quote that opens on line ${lineNo} closes in the middle of a cell, so the rows after it would be read as part of one cell.`
    : how === 'swallowed'
      ? `A quoted cell that opens on line ${lineNo} runs over several lines that look like rows of their own, so those days would be lost.`
      : `A quote that opens on line ${lineNo} is never closed, so the rest of the file would be read as one cell.`;
  const e = new Error(`${why} Fix that quote (or save the file again from the spreadsheet app) and try again.`);
  e.code = 'malformed-quote';
  e.line = lineNo;
  throw e;
}

// ── xlsx ───────────────────────────────────────────────────────────────────

function _unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail('This spreadsheet could not be read.', 'unreadable');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) fail('This spreadsheet could not be read.', 'unreadable');
    const method = buf.readUInt16LE(p + 10);
    const flags = buf.readUInt16LE(p + 8);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) fail('This spreadsheet is password-locked.', 'locked');
    if (!/^xl\/(workbook\.xml|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml|_rels\/workbook\.xml\.rels)$/.test(name)) continue;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) fail('This spreadsheet could not be read.', 'unreadable');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    let out;
    if (method === 0) out = data;
    else if (method === 8) {
      try { out = zlib.inflateRawSync(data, { maxOutputLength: MAX_UNZIPPED - total }); } catch (_) { fail('This spreadsheet is too large or damaged.', 'unreadable'); }
    } else fail('This spreadsheet could not be read.', 'unreadable');
    total += out.length;
    files.set(name, out.toString('utf8'));
  }
  return files;
}

function _xmlText(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

function _attr(tag, name) {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? _xmlText(m[1]) : null;
}

function _runs(xml) {
  const plain = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of plain.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += _xmlText(m[1]);
  return out;
}

// Built-in number formats 14-17 and 22 are dates (18-21 and 45-47 are times of day, not
// days); a custom format is a date when it has a day or year code outside quotes and
// brackets, or an 'm' with no hour or second code ('h:mm' and 'mm:ss' are minutes).
function _dateStyles(stylesXml) {
  const custom = new Map();
  for (const m of (stylesXml || '').matchAll(/<numFmt\b[^>]*\/?>/g)) custom.set(Number(_attr(m[0], 'numFmtId')), _attr(m[0], 'formatCode') || '');
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml || '');
  const out = [];
  if (!xfs) return out;
  for (const m of xfs[1].matchAll(/<xf\b[^>]*\/?>/g)) {
    const id = Number(_attr(m[0], 'numFmtId') || 0);
    const code = (custom.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
    out.push((id >= 14 && id <= 17) || id === 22 || (custom.has(id) && (/[dy]/i.test(code) || (/m/i.test(code) && !/[hs]/i.test(code)))));
  }
  return out;
}

function _serialDay(serial, date1904) {
  const ms = Math.round((serial - (date1904 ? -1462 : 0) - 25569) * 86400000);
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

function _colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return null;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function _readXlsx(buf, wantSheet, maxRows) {
  const files = _unzip(buf);
  const wb = files.get('xl/workbook.xml');
  if (!wb) fail('This spreadsheet could not be read.', 'unreadable');
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
  const rels = new Map();
  for (const m of (files.get('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\b[^>]*\/?>/g)) rels.set(_attr(m[0], 'Id'), _attr(m[0], 'Target'));
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const target = rels.get(_attr(m[0], 'r:id')) || '';
    sheets.push({ name: _attr(m[0], 'name'), path: `xl/${target.replace(/^\/?xl\//, '').replace(/^\//, '')}` });
  }
  if (!sheets.length) fail('This spreadsheet has no sheets.', 'unreadable');
  const pick = wantSheet == null ? sheets[0] : sheets.find((s) => s.name === wantSheet);
  if (!pick) fail('That sheet is not in this file.', 'no-sheet');
  const xml = files.get(pick.path);
  if (xml == null) fail('This spreadsheet could not be read.', 'unreadable');
  const shared = [];
  for (const m of (files.get('xl/sharedStrings.xml') || '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(_runs(m[1]));
  const isDate = _dateStyles(files.get('xl/styles.xml'));
  const rows = [];
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const at = ` ${cm[1]}`;
      const idx = _colIndex(_attr(at, 'r'));
      const body = cm[2] || '';
      const t = _attr(at, 't');
      const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
      let v = '';
      if (t === 's') v = vm ? (shared[Number(vm[1])] ?? '') : '';
      else if (t === 'inlineStr') v = _runs(body);
      else if (t === 'str') v = vm ? _xmlText(vm[1]) : '';
      else if (t === 'b') v = vm ? (vm[1] === '1' ? 'TRUE' : 'FALSE') : '';
      else if (t === 'e') v = '';
      else if (vm) {
        v = _xmlText(vm[1]);
        if (isDate[Number(_attr(at, 's') || 0)] && Number.isFinite(Number(v))) v = _serialDay(Number(v), date1904) || '';
      }
      row[idx == null ? row.length : idx] = String(v).trim();
    }
    const cells = Array.from(row, (c) => c ?? '');
    if (cells.some((c) => c !== '')) rows.push(cells);
    if (rows.length > maxRows + 1) fail(`This file has more than ${maxRows} rows.`, 'too-many-rows');
  }
  return { sheets: sheets.map((s) => s.name), sheet: pick.name, rows };
}

function readTable(buf, { name = '', sheet = null, maxRows = MAX_ROWS, separator: forced = null } = {}) {
  if (forced != null && !SEPARATORS.includes(forced)) fail('The column separator is a comma, semicolon, tab or bar.', 'bad-separator');
  if (!Buffer.isBuffer(buf)) fail('File is required.');
  const isZip = buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
  let out;
  let multiline = [];
  if (isZip || /\.xlsx$/i.test(name)) {
    out = { format: 'xlsx', encoding: 'utf-8', separator: null, ..._readXlsx(buf, sheet, maxRows) };
  } else {
    if (buf.indexOf(0) >= 0 && !(buf[0] === 0xFF || buf[0] === 0xFE)) fail('This is not a spreadsheet.', 'unreadable');
    let { text, encoding } = _decode(buf); // eslint-disable-line prefer-const
    // Excel's own hint line ('sep=;') names the separator and is not the header row.
    const hint = /^sep=(.)[ \t]*(\r\n|\n|\r|$)/i.exec(text);
    if (hint) text = text.slice(hint[0].length);
    let separator = forced || (hint && SEPARATORS.includes(hint[1]) ? hint[1] : null)
      || (/\.tsv$/i.test(name) ? '\t' : _detectSeparator(text));
    if (!separator) {
      // FU-IMPORT rev 2 (L2): no separator gives the first records one width. When a
      // stray quote in the HEADER swallowed rows under some separator ('Date\t"Followers'
      // then rows through a closing quote), the width test fails for every candidate and
      // the file used to read as one column; refuse with the line instead.
      for (const sep of SEPARATORS) {
        for (const m of _splitCsv(text, sep).multiline) {
          if (m.row === 0 && (_swallowsDay(m.text, sep, DAY_FORMATS) || _swallowsSerialRow(m.text, sep))) {
            _malformedQuote(m.line + (hint ? 1 : 0), 'swallowed');
          }
        }
      }
      separator = ',';
    }
    const split = _splitCsv(text, separator);
    if (split.tooLong != null) _malformedQuote(split.tooLong + (hint ? 1 : 0));
    if (split.unclosed != null) _malformedQuote(split.unclosed + (hint ? 1 : 0));
    if (split.stray != null) _malformedQuote(split.stray + (hint ? 1 : 0), 'stray');
    const { rows } = split;
    // A header cell holding a newline is a wrapped heading ("Followers\n(IG)") unless one
    // of its lines reads as a day: then a stray quote in the header swallowed data rows
    // (FU-IMPORT M2). Checked here, before any mapping, so inspect refuses too.
    // A serial-day file (45658,1000) swallows rows too: a header line counts when all of
    // its pieces are numbers and one is an in-range Excel serial (FU-IMPORT rev 1, C4).
    for (const m of split.multiline) {
      if (m.row === 0 && (_swallowsDay(m.text, separator, DAY_FORMATS) || _swallowsSerialRow(m.text, separator))) {
        _malformedQuote(m.line + (hint ? 1 : 0), 'swallowed');
      }
    }
    // Multi-line quoted cells of the data rows (header row 0 dropped below), line numbers
    // in the file as given.
    multiline = split.multiline.filter((m) => m.row > 0).map((m) => ({ row: m.row - 1, col: m.col, line: m.line + (hint ? 1 : 0), text: m.text }));
    if (rows.length > maxRows + 1) fail(`This file has more than ${maxRows} rows.`, 'too-many-rows');
    out = { format: 'csv', encoding, separator, sheets: [], sheet: null, rows };
  }
  if (!out.rows.length) fail('This file is empty.', 'empty');
  const width = Math.max(...out.rows.map((r) => r.length));
  const pad = (r) => Array.from({ length: width }, (_, i) => r[i] ?? '');
  const [head, ...rest] = out.rows;
  return { format: out.format, encoding: out.encoding, separator: out.separator, sheets: out.sheets, sheet: out.sheet, headers: pad(head), rows: rest.map(pad), multiline };
}

// ── dates ──────────────────────────────────────────────────────────────────

const ISO_RE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const DMY_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:[T ,]+[\d:.]+(?:\s?[AaPp][Mm])?)?$/;
const D_MON_RE = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-,]+(\d{4}|\d{2})$/; // '2-Jan-25' (Excel d-mmm-yy) too
const MON_D_RE = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/;
// An Excel serial day as a CSV (or a General-format XLSX cell) writes it: 45292 is
// 2024-01-01. Only 20000-80000 (1954-2119), so a small count is never a day.
const SERIAL_RE = /^(\d{5})(\.\d+)?$/;
const SERIAL_MIN = 20000;
const SERIAL_MAX = 80000;
const DATE_HEADER_RE = /\b(date|day|datum|fecha|dia|jour|tag)\b/i;

function _year(y) {
  const n = Number(y);
  return y.length === 2 ? (n < 70 ? 2000 + n : 1900 + n) : n;
}
function _mon(s) {
  const i = MONTHS.indexOf(String(s).slice(0, 3).toLowerCase());
  return i < 0 ? null : i + 1;
}
function _ymd(y, m, d) {
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isRealDay(s) ? s : null;
}

/** One cell as a day in the given format, or null. */
function parseDay(value, fmt) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  if (fmt === 'YYYY-MM-DD') {
    const m = ISO_RE.exec(v);
    return m ? _ymd(+m[1], +m[2], +m[3]) : null;
  }
  if (fmt === 'DD/MM/YYYY' || fmt === 'MM/DD/YYYY') {
    const m = DMY_RE.exec(v);
    if (!m) return null;
    return fmt === 'DD/MM/YYYY' ? _ymd(_year(m[3]), +m[2], +m[1]) : _ymd(_year(m[3]), +m[1], +m[2]);
  }
  if (fmt === 'D MMM YYYY') {
    const m = D_MON_RE.exec(v);
    return m && _mon(m[2]) ? _ymd(_year(m[3]), _mon(m[2]), +m[1]) : null;
  }
  if (fmt === 'MMM D YYYY') {
    const m = MON_D_RE.exec(v);
    return m && _mon(m[1]) ? _ymd(+m[3], _mon(m[1]), +m[2]) : null;
  }
  if (fmt === 'EXCEL_SERIAL') {
    const m = SERIAL_RE.exec(v);
    const n = m ? Number(v) : NaN;
    if (!(n >= SERIAL_MIN && n <= SERIAL_MAX)) return null;
    const day = _serialDay(Math.floor(n), false);
    return day && isRealDay(day) ? day : null;
  }
  return null;
}

/**
 * Which format a column of day cells is written in. `proven` is true only when the
 * file itself rules the other reading out: for numeric day/month files some first
 * part is over 12 ("13 can't be a month") or some second part is. Year-first and
 * month-name formats cannot be misread, so they are always proven. A column where most
 * non-empty cells read in no format is not a date column (null).
 */
function detectDateFormat(values, { header = null, allowSerial = false } = {}) {
  const cells = values.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (!cells.length) return null;
  const enough = (fmt) => cells.filter((c) => parseDay(c, fmt)).length >= Math.ceil(cells.length * 0.8);
  for (const fmt of ['YYYY-MM-DD', 'D MMM YYYY', 'MMM D YYYY']) if (enough(fmt)) return { fmt, proven: true };
  const dateHeader = typeof header === 'string' && DATE_HEADER_RE.test(header);
  // Bare numbers are a count unless the header (or the owner's mapping) says day.
  if ((dateHeader || allowSerial) && enough('EXCEL_SERIAL')) return { fmt: 'EXCEL_SERIAL', proven: dateHeader };
  const dmy = cells.map((c) => DMY_RE.exec(c)).filter(Boolean);
  if (dmy.length < Math.ceil(cells.length * 0.8)) return null;
  const firstBig = dmy.some((m) => +m[1] > 12);
  const secondBig = dmy.some((m) => +m[2] > 12);
  if (firstBig && secondBig) return null; // neither reading works for every row
  if (firstBig) return enough('DD/MM/YYYY') ? { fmt: 'DD/MM/YYYY', proven: true } : null;
  if (secondBig) return enough('MM/DD/YYYY') ? { fmt: 'MM/DD/YYYY', proven: true } : null;
  return { fmt: 'MM/DD/YYYY', proven: false }; // a guess the owner must confirm
}

// ── numbers ────────────────────────────────────────────────────────────────

// What a spreadsheet writes for "no number that day". They read as blank, never invalid,
// so the day joins the "blank in file" band instead of the unreadable count.
const PLACEHOLDERS = new Set(['-', '–', '—', '--', 'n/a', 'na', 'n.a.', 'none', 'null', 'nil', '#n/a', '?']);

/**
 * A count cell. '1.4K' is 1,400 and `rounded` (the file only knew it to a hundred);
 * a non-integer like 12.5 is rounded to 13 and `rounded`. Thousands marks are the
 * other mark from `decimal`. '' and placeholders ('-', 'n/a') are { value: null }
 * (blank); anything else that is not a count (text, a negative, a percentage) is null
 * (invalid).
 */
function parseCount(value, decimal = '.') {
  let v = String(value ?? '').trim().replace(/[\s\u00A0\u202F']/g, '');
  if (!v) return { value: null, rounded: false };
  if (PLACEHOLDERS.has(v.toLowerCase())) return { value: null, rounded: false, placeholder: true };
  const thousands = decimal === ',' ? '.' : ',';
  const m = /^(\d[\d.,]*)([KkMm])?$/.exec(v);
  if (!m) return null;
  let num = m[1];
  if (num.includes(thousands)) {
    const t = thousands === '.' ? '\\.' : ',';
    const d = decimal === ',' ? ',' : '\\.';
    if (!new RegExp(`^\\d{1,3}(${t}\\d{3})+(${d}\\d+)?$`).test(num)) return null;
    num = num.split(thousands).join('');
  }
  if (decimal === ',') num = num.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(num)) return null;
  let n = Number(num);
  const mult = m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1;
  n *= mult;
  if (!Number.isFinite(n) || n > 1e12) return null;
  const rounded = mult > 1 || !Number.isInteger(n);
  return { value: Math.round(n), rounded };
}

// What one count cell says about the decimal mark: '.', ',', 'ambiguous.' / 'ambiguous,'
// (that one mark followed by exactly three digits: 1,234 is a thousand in Chicago and
// one-point-two in Berlin) or null (no mark at all, or not a number).
function _markEvidence(cell) {
  const v = String(cell ?? '').trim().replace(/[\s\u00A0\u202F']/g, '').replace(/[KkMm]$/, '');
  if (!/^\d[\d.,]*$/.test(v)) return null;
  const dots = (v.match(/\./g) || []).length;
  const commas = (v.match(/,/g) || []).length;
  if (!dots && !commas) return null;
  if (dots && commas) return v.lastIndexOf('.') > v.lastIndexOf(',') ? '.' : ','; // the last mark is the decimal
  const mark = dots ? '.' : ',';
  const other = dots ? ',' : '.';
  if (dots + commas > 1) return other; // 1.234.567: the repeated mark groups thousands
  const [whole, frac] = v.split(mark);
  if (frac.length !== 3 || whole === '0') return mark; // 12.5, 1,25, 0,123: only a decimal reads that way
  return dots ? 'ambiguous.' : 'ambiguous,';
}

/**
 * The decimal mark of a file's COUNT columns (the caller passes only the cells of the
 * mapped or number columns, never notes or text). `proven` is false when the cells could
 * be read either way (only 1,234-shaped values, or both marks used as decimals), the
 * date-format rule for numbers: the importer then asks instead of reading 1,234 as 1.
 * XLSX numbers are machine values ('.' always). A cell that proves a mark always beats
 * the separator convention below.
 */
function detectDecimal(cells, { separator = null, format = 'csv' } = {}) {
  if (format === 'xlsx') return { mark: '.', proven: true };
  let dot = 0;
  let comma = 0;
  let ambDot = 0;
  let ambComma = 0;
  for (const c of (cells || []).slice(0, 5000)) {
    const e = _markEvidence(c);
    if (e === '.') dot += 1;
    else if (e === ',') comma += 1;
    else if (e === 'ambiguous.') ambDot += 1;
    else if (e === 'ambiguous,') ambComma += 1;
  }
  if (dot && comma) return { mark: null, proven: false };
  if (dot) return { mark: '.', proven: true };
  if (comma) return { mark: ',', proven: true };
  if (!ambDot && !ambComma) return { mark: '.', proven: true }; // no marks at all: nothing to read wrong
  // Only 1,234-shaped cells. The separator settles ONE shape, the one its convention can
  // only mean as thousands: a ',' file can hold 1,234 only quoted, which is how US Excel
  // writes a thousands group ('.' decimal); a ';' file is the European convention, where
  // 1.234 is a thousands group (',' decimal). It never proves the reading that would turn
  // every ambiguous count into a fraction (12.345 in a ',' file, 1,234 in a ';' file),
  // and a tab or '|' file says nothing: ask.
  if (separator === ',' && ambComma && !ambDot) return { mark: '.', proven: true };
  if (separator === ';' && ambDot && !ambComma) return { mark: ',', proven: true };
  return { mark: '.', proven: false };
}

/**
 * N1: refuse a multi-line quoted cell that must be a stray quote. `cols` is the
 * mapping's { date, metrics: [{ index }] }. A newline inside the date or a count column
 * is never real data. In any other column (a note, an ignored column) it is a long note
 * unless one of its lines splits, at the file's separator, into a piece that reads as a
 * day, which is a row the quote swallowed (_swallowsDay; the first line counts after its
 * first separator). `fmt` null checks only the mapped
 * columns (before the date format is known); with a format, the day check runs too.
 */
function checkMultiline(table, cols, fmt = null) {
  const list = Array.isArray(table && table.multiline) ? table.multiline : [];
  if (!list.length) return;
  const strict = new Set([cols.date, ...cols.metrics.map((m) => m.index)]);
  const fmts = fmt ? [fmt, ...DAY_FORMATS.filter((f) => f !== fmt)] : [];
  const sep = table.separator || ',';
  const lastMapped = Math.max(cols.date, ...cols.metrics.map((x) => x.index));
  for (const m of list) {
    if (strict.has(m.col)) _malformedQuote(m.line, 'swallowed');
    // The first line can only hold the rest of the cell's OWN row, so it counts only
    // when it lines up with the mapping: the date column comes after this cell, the
    // piece at the date column's position reads as a day, and the line reaches every
    // mapped column (FU-IMPORT rev 1, C5: "Paris, 2025-01-01\nencore" is a note).
    const first = cols.date > m.col ? { dateAt: cols.date - m.col, minPieces: lastMapped - m.col + 1 } : null;
    if (fmt && _swallowsDay(m.text, sep, fmts, first)) _malformedQuote(m.line, 'swallowed');
  }
}

// The formats a swallowed row's day may be written in (the file's own format first when
// known). Excel serial days only when the file's format is serial: a bare 5-digit number
// in a note is a count far more often than a day.
const DAY_FORMATS = Object.freeze(['YYYY-MM-DD', 'D MMM YYYY', 'MMM D YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY']);

/**
 * Does a multi-line quoted cell hold a row it swallowed? True when a piece of the cell,
 * split at the file's separator, reads as a day: on every extra line, and on the FIRST
 * line after its first separator (FU-IMPORT M1: a stray quote in a note column that
 * comes before the date column swallows the rest of its own row, "oops,2025-01-01,1000",
 * on the line it opened on). The first line's first piece is the cell's own start, so a
 * note that begins with a date ("2025-01-01\nsold out") is still a note.
 */
function _swallowsDay(text, sep, fmts, first) {
  const lines = String(text).split(/\r\n|\n|\r/);
  const isDay = (x) => !!x && fmts.some((f) => parseDay(x, f));
  for (let i = 0; i < lines.length; i += 1) {
    const pieces = lines[i].split(sep).map((x) => x.trim().replace(/^"|"$/g, ''));
    if (i === 0 && first !== undefined) {
      // checkMultiline: `first` null (the date column is not after this cell) means the
      // first line cannot hold a swallowed day; else it must line up with the mapping.
      if (first && pieces.length >= first.minPieces && isDay(pieces[first.dateAt])) return true;
      continue;
    }
    for (const x of i === 0 ? pieces.slice(1) : pieces) {
      if (isDay(x)) return true;
    }
  }
  return false;
}

/**
 * The header-row check for Excel serial-day files: a line of the cell (an extra line,
 * or the first line after its first separator) that reads as a swallowed serial row.
 * Either every non-empty piece is a number and one of them an in-range serial day
 * ("45658,1000"), or (FU-IMPORT rev 2, M2) the line STARTS with an in-range serial and
 * a later piece is a count, whatever else it holds ("45658,1000,great show": a note
 * column after the counts). A wrapped heading never is.
 */
function _swallowsSerialRow(text, sep) {
  const lines = String(text).split(/\r\n|\n|\r/);
  const isNum = (x) => /^\d[\d.,]*[KkMm]?$/.test(x);
  const isSerial = (x) => !!parseDay(x, 'EXCEL_SERIAL');
  for (let i = 0; i < lines.length; i += 1) {
    const all = lines[i].split(sep).map((x) => x.trim().replace(/^"|"$/g, '')).slice(i === 0 ? 1 : 0);
    const pieces = all.filter(Boolean);
    if (!pieces.length) continue;
    if (pieces.every(isNum) && pieces.some(isSerial)) return true;
    if (isSerial(all[0]) && all.slice(1).some((x) => !!x && isNum(x))) return true;
  }
  return false;
}

module.exports = { checkMultiline, readTable, detectDateFormat, parseDay, parseCount, detectDecimal, MAX_ROWS, PLACEHOLDERS, SEPARATORS, MAX_QUOTED_LINES };
