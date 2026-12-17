'use strict';

// Hardened numeric parsing for platform-analytics CSV cells (hardening fix #5).
//
// The legacy idiom — parseInt(String(val).replace(/,/g, ''), 10) — silently
// TRUNCATED any value parseInt couldn't read as a leading US-grouped integer:
//   "13K"        -> 13          (abbreviation dropped)
//   "1.2M"       -> 1           (stops at the dot)
//   "1.234.567"  -> 1           (EU dot grouping: stops at first dot)
//   "1 234 567"  -> 1           (NBSP/space grouping: stops at first space)
// Each produced a wrong, real-looking SMALL number that was persisted as a
// metric point, then the next correct import showed a fake jump.
//
// This parser reads the WHOLE cell and returns null (absent — the metric point
// is simply not written) rather than a partial/truncated value when it cannot
// confidently parse. It expands K/M/B abbreviations and resolves grouping vs
// decimal separators across US and EU locales.

// Parse a CSV cell into a finite Number (possibly fractional), or null.
function parseNumberField(val) {
  if (val === undefined || val === null) return null;
  let s = String(val);
  // Strip a UTF-8 BOM (U+FEFF), carriage returns (CRLF cells), surrounding
  // whitespace, and surrounding quotes a CSV layer may have left on the value.
  s = s.replace(/^\uFEFF/, '').replace(/\r/g, '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (s === '') return null;

  let sign = 1;
  if (/^[-+]/.test(s)) { if (s[0] === '-') sign = -1; s = s.slice(1).trim(); }

  // Grouping whitespace/underscore separators, incl. NBSP (U+00A0) and narrow
  // NBSP (U+202F) used by some European-locale exports.
  s = s.replace(/[\s_]/g, ''); // \s covers NBSP U+00A0 and narrow NBSP U+202F
  if (s === '') return null;

  // Abbreviations: 13K, 1.2M, 2B, 1,5K (decimal mantissa in either locale).
  const abbr = s.match(/^(\d+(?:[.,]\d+)?)([kmbKMB])$/);
  if (abbr) {
    const mant = parseFloat(abbr[1].replace(',', '.'));
    if (!Number.isFinite(mant)) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[abbr[2].toLowerCase()];
    return sign * mant * mult;
  }

  // Past here only digits, commas, and dots are valid — anything else is junk.
  if (!/^[\d.,]+$/.test(s)) return null;

  const commas = (s.match(/,/g) || []).length;
  const dots = (s.match(/\./g) || []).length;

  let normalized;
  if (commas && dots) {
    // Both present: the LAST-occurring separator is the decimal, the other is
    // grouping. "1,234.56" -> 1234.56 (US); "1.234,56" -> 1234.56 (EU).
    const decimalSep = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const groupSep = decimalSep === ',' ? '.' : ',';
    normalized = s.split(groupSep).join('').replace(decimalSep, '.');
  } else if (commas || dots) {
    const sep = commas ? ',' : '.';
    const parts = s.split(sep);
    const last = parts[parts.length - 1];
    if (parts.length > 2) {
      // Two or more separators of one kind can only be grouping (you cannot have
      // two decimal points): "1.234.567" / "1,234,567" -> 1234567.
      normalized = parts.join('');
    } else if (last.length === 3 && parts[0].length >= 1) {
      // A single separator with exactly 3 trailing digits is grouping — the
      // dominant integer-count case, and consistent with how a single comma was
      // already treated ("1,234" -> 1234, so "1.234" -> 1234 too).
      normalized = parts.join('');
    } else {
      // Otherwise the single separator is a decimal point: "12.34", "1,5".
      normalized = `${parts[0]}.${last}`;
    }
  } else {
    normalized = s; // pure digits
  }

  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? sign * n : null;
}

// Integer field accessor — preserves the legacy contract (null for absent /
// unparseable) but NEVER returns a silently-truncated value. A fractional source
// (e.g. an average) is rounded rather than truncated.
function parseIntField(val) {
  const n = parseNumberField(val);
  return n == null ? null : Math.round(n);
}

module.exports = { parseIntField, parseNumberField };
