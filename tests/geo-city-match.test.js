'use strict';

// Unit tests for renderer/social/components/geo-city-match.js
//
// Tests: asciiFold.
// All pure — no network, no DB, no file I/O.

const test  = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');

const SCRIPT = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'geo-city-match.js');

async function load() { return import(SCRIPT); }

test('asciiFold strips diacritics and lowercases', async () => {
  const { asciiFold } = await load();
  assert.equal(asciiFold('São Paulo'), 'sao paulo');
  assert.equal(asciiFold('München'),   'munchen');
  assert.equal(asciiFold('London'),    'london');
  assert.equal(asciiFold('TOKYO'),     'tokyo');
  assert.equal(asciiFold(null),        '');
  assert.equal(asciiFold(undefined),   '');
  assert.equal(asciiFold(''),          '');
});

// 2026-09-24 optimize-16 C2: removed cases for buildCityIndex/matchCity/matchCities in components/geo-city-match.js (deleted runtime orphan)
