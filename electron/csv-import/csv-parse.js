'use strict';

// Minimal synchronous CSV parser — no external dependencies.
// Handles RFC 4180: quoted fields, embedded commas, embedded newlines,
// escaped double-quotes (""). Strips UTF-8 BOM from the first field.

/**
 * Parse a CSV string into an array of row arrays.
 * @param {string} text  Full CSV content.
 * @returns {string[][]} Array of rows, each row an array of field strings.
 */
function parseCsvRaw(text) {
  // Strip BOM
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

  const rows = [];
  let row = [];
  let field = '';
  let inQuote = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (inQuote) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          // Escaped quote
          field += '"';
          i += 2;
        } else {
          inQuote = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
    } else {
      // IMP-5: RFC 4180 only lets a quote OPEN quote-mode as the very FIRST
      // character of a field. The old check fired on ANY `"`, so one stray
      // quote mid-field (a company name with an inches mark, a curly-quote
      // artifact, a typo) flipped into quote-mode with nothing to close it —
      // every comma and newline for the rest of the file was then swallowed
      // as literal field content, silently merging the remaining rows into
      // one field with zero parse errors. `field === ''` means nothing has
      // been accumulated for this field yet (we are at its start); a `"`
      // anywhere else is kept as a literal character instead.
      if (ch === '"' && field === '') {
        inQuote = true;
        i++;
      } else if (ch === ',') {
        row.push(field);
        field = '';
        i++;
      } else if (ch === '\r') {
        // CRLF or bare CR
        row.push(field);
        field = '';
        rows.push(row);
        row = [];
        if (text[i + 1] === '\n') i++;
        i++;
      } else if (ch === '\n') {
        row.push(field);
        field = '';
        rows.push(row);
        row = [];
        i++;
      } else {
        field += ch;
        i++;
      }
    }
  }

  // Last field / row
  row.push(field);
  if (row.some(f => f !== '')) rows.push(row);

  return rows;
}

/**
 * Parse CSV into an array of objects keyed by normalised header names.
 * normalise: lowercase, trim, collapse whitespace.
 * @param {string} text
 * @returns {{ headers: string[], rows: Record<string, string>[] }}
 */
function parseCsvObjects(text) {
  const raw = parseCsvRaw(text);
  if (!raw || raw.length === 0) return { headers: [], rows: [], rowErrors: [] };

  const headers = raw[0].map(h => String(h).toLowerCase().trim().replace(/\s+/g, ' '));
  const rows = [];
  // IMP-6: a row with more or fewer cells than the header row used to pass
  // through silently — extra cells were dropped (the loop only reads up to
  // headers.length) and missing cells became ''. A comma-shifted row (an
  // unquoted value that itself contained a comma) then imported as a
  // well-formed record with no error at all. rowErrors names every row whose
  // cell count does not match the header, so callers can surface it instead
  // of accepting a silently-misaligned row.
  const rowErrors = [];

  for (let i = 1; i < raw.length; i++) {
    const cells = raw[i];
    if (cells.length !== headers.length) {
      rowErrors.push(
        `Row ${i + 1}: expected ${headers.length} column${headers.length === 1 ? '' : 's'}, got ${cells.length}`
      );
    }
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = cells[j] !== undefined ? cells[j].trim() : '';
    }
    rows.push(obj);
  }

  return { headers, rows, rowErrors };
}

module.exports = { parseCsvRaw, parseCsvObjects };
