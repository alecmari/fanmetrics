'use strict';

// Stage 4 (hardening, fix #5) — the CSV importer must never silently truncate an
// abbreviated / non-US-grouped number into a wrong, real-looking SMALL value.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { parseIntField, parseNumberField } = require('../electron/csv-import/parse-number');

test('the legacy truncation cases now parse to the CORRECT integer', () => {
  assert.equal(parseIntField('13K'), 13000);       // was 13
  assert.equal(parseIntField('1.2M'), 1200000);    // was 1
  assert.equal(parseIntField('2B'), 2000000000);   // was 2
  assert.equal(parseIntField('1.234.567'), 1234567); // EU dot grouping; was 1
  assert.equal(parseIntField('1 234 567'), 1234567); // NBSP grouping; was 1
  assert.equal(parseIntField('1 234 567'), 1234567); // ordinary space grouping; was 1
  // None of these may EVER resolve to the truncated value again.
  assert.notEqual(parseIntField('1.234.567'), 1);
  assert.notEqual(parseIntField('13K'), 13);
});

test('US comma grouping is preserved (no regression)', () => {
  assert.equal(parseIntField('1,234'), 1234);
  assert.equal(parseIntField('1,234,567'), 1234567);
  assert.equal(parseIntField('12,345'), 12345);
});

test('plain integers, zero, and absent values', () => {
  assert.equal(parseIntField('1234567'), 1234567);
  assert.equal(parseIntField('0'), 0);
  assert.equal(parseIntField(0), 0);
  assert.equal(parseIntField(''), null);
  assert.equal(parseIntField(null), null);
  assert.equal(parseIntField(undefined), null);
  assert.equal(parseIntField('   '), null);
});

test('BOM, CRLF, surrounding quotes and whitespace are stripped', () => {
  assert.equal(parseIntField('﻿1234'), 1234);    // UTF-8 BOM
  assert.equal(parseIntField('1234\r'), 1234);        // CRLF cell
  assert.equal(parseIntField('"1,234"'), 1234);       // quoted
  assert.equal(parseIntField('  1,000  '), 1000);     // padded
  assert.equal(parseIntField('﻿1.234.567\r'), 1234567);
});

test('EU dot grouping vs decimal, single separator heuristic', () => {
  assert.equal(parseIntField('1.234'), 1234);    // single dot, 3 trailing -> grouping
  assert.equal(parseIntField('12.34'), 12);      // single dot, 2 trailing -> decimal 12.34 -> 12
  assert.equal(parseIntField('1.5'), 2);         // single dot, 1 trailing -> decimal 1.5 -> 2 (round, not truncate)
});

test('mixed comma+dot resolves the LAST separator as the decimal (US and EU)', () => {
  assert.equal(parseNumberField('1,234.56'), 1234.56);  // US
  assert.equal(parseNumberField('1.234,56'), 1234.56);  // EU
  assert.equal(parseIntField('1,234.56'), 1235);        // rounded to int
  assert.equal(parseIntField('1.234,56'), 1235);
});

test('decimal abbreviations expand correctly', () => {
  assert.equal(parseIntField('1.5K'), 1500);
  assert.equal(parseIntField('1,5K'), 1500);   // EU decimal mantissa
  assert.equal(parseIntField('2.4M'), 2400000);
  assert.equal(parseNumberField('1.2M'), 1200000);
});

test('genuinely non-numeric junk returns null (never a partial parse)', () => {
  assert.equal(parseIntField('abc'), null);
  assert.equal(parseIntField('12abc'), null);   // parseInt would have returned 12
  assert.equal(parseIntField('--5'), null);
  assert.equal(parseIntField('1.2.3K'), null);
  assert.equal(parseIntField('N/A'), null);
});

test('parseNumberField returns the fractional value; parseIntField rounds', () => {
  assert.equal(parseNumberField('12.5'), 12.5);
  assert.equal(parseIntField('12.5'), 13);
  assert.equal(parseNumberField('1234'), 1234);
});
