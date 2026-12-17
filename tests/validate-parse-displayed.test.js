// Unit tests for the validator helpers under tools/validate/parse-displayed.js.
// These helpers are load-bearing for every per-platform acceptance test —
// a bug in parseDisplayed silently turns a real scraper drift into a false
// pass, so the test surface here is deliberately wide.

const { test } = require('node:test');
const assert = require('node:assert');

const { parseDisplayed, trailingZeroCount, relativeDrift } = require('../tools/validate/parse-displayed');

test('parseDisplayed: integer string', () => {
  assert.equal(parseDisplayed('847'), 847);
});

test('parseDisplayed: comma-separated thousand', () => {
  assert.equal(parseDisplayed('1,234'), 1234);
  assert.equal(parseDisplayed('1,234,567'), 1234567);
});

test('parseDisplayed: K suffix', () => {
  assert.equal(parseDisplayed('88.1K'), 88100);
  assert.equal(parseDisplayed('1.2k'), 1200);
});

test('parseDisplayed: M suffix', () => {
  assert.equal(parseDisplayed('1.2M'), 1200000);
});

test('parseDisplayed: B suffix', () => {
  assert.equal(parseDisplayed('2.5B'), 2500000000);
});

test('parseDisplayed: surrounding whitespace and label', () => {
  assert.equal(parseDisplayed('  12.3K  '), 12300);
  assert.equal(parseDisplayed('Followers: 12.3K'), 12300);
  assert.equal(parseDisplayed('12.3K followers'), 12300);
});

test('parseDisplayed: garbage returns null', () => {
  assert.equal(parseDisplayed(''), null);
  assert.equal(parseDisplayed(null), null);
  assert.equal(parseDisplayed(undefined), null);
  assert.equal(parseDisplayed('hello'), null);
  assert.equal(parseDisplayed('NaN'), null);
});

test('trailingZeroCount', () => {
  assert.equal(trailingZeroCount(88143), 0);
  assert.equal(trailingZeroCount(88100), 2);
  assert.equal(trailingZeroCount(88000), 3);
  assert.equal(trailingZeroCount(0), 0);
  assert.equal(trailingZeroCount(1), 0);
});

test('relativeDrift', () => {
  assert.equal(relativeDrift(100, 100), 0);
  assert.equal(relativeDrift(99, 100), 0.01);
  assert.equal(relativeDrift(101, 100), 0.01);
  assert.equal(relativeDrift(88143, 88100), 43 / 88100); // ~0.000488
  assert.equal(relativeDrift(0, 0), 0);
  assert.equal(relativeDrift(50, 0), 1);
  assert.equal(relativeDrift(NaN, 100), 1);
});
