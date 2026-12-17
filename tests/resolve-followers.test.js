'use strict';

// Stage 1 (hardening) — unit tests for the follower-count resolver that replaces
// the fake-0-producing `meta.a || meta.b || 0` idiom in twitter/bluesky/spotify.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { resolveFollowerCount, toFiniteCount } = require('../src/scrapers/resolve-followers');

test('toFiniteCount: numbers (incl. a legitimate 0) pass through; non-finite -> null', () => {
  assert.equal(toFiniteCount(4800), 4800);
  assert.equal(toFiniteCount(0), 0);
  assert.equal(toFiniteCount(-5), -5); // negative is "finite"; callers treat <=0 as non-positive
  assert.equal(toFiniteCount(NaN), null);
  assert.equal(toFiniteCount(Infinity), null);
});

test('toFiniteCount: plain numeric strings parse; separators stripped; junk -> null', () => {
  assert.equal(toFiniteCount('1234'), 1234);
  assert.equal(toFiniteCount('1,234'), 1234);
  assert.equal(toFiniteCount('1 234'), 1234); // ordinary + NBSP whitespace
  assert.equal(toFiniteCount('0'), 0);
  assert.equal(toFiniteCount(''), null);
  assert.equal(toFiniteCount('   '), null);
  assert.equal(toFiniteCount('13K'), null, 'abbreviations are NOT expanded here (that is the CSV importer)');
  assert.equal(toFiniteCount('abc'), null);
});

test('toFiniteCount: null/undefined/objects -> null', () => {
  assert.equal(toFiniteCount(null), null);
  assert.equal(toFiniteCount(undefined), null);
  assert.equal(toFiniteCount({}), null);
  assert.equal(toFiniteCount([]), null);
});

test('resolveFollowerCount: no recognized value -> { value: null, known: false }', () => {
  assert.deepEqual(resolveFollowerCount([undefined, null]), { value: null, known: false });
  assert.deepEqual(resolveFollowerCount([]), { value: null, known: false });
  assert.deepEqual(resolveFollowerCount(['abc', '13K']), { value: null, known: false });
});

test('resolveFollowerCount: a legitimate explicit 0 is KNOWN (brand-new account)', () => {
  assert.deepEqual(resolveFollowerCount([0]), { value: 0, known: true });
  assert.deepEqual(resolveFollowerCount([0, 999]), { value: 0, known: true }); // first defined wins
});

test('resolveFollowerCount: first recognized candidate wins (skips undefined/junk)', () => {
  assert.deepEqual(resolveFollowerCount([undefined, 4800, 1]), { value: 4800, known: true });
  assert.deepEqual(resolveFollowerCount(['nope', '1,200']), { value: 1200, known: true });
});
