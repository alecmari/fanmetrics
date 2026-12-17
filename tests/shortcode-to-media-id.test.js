'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { shortcodeToMediaId } = require('../src/scrapers/instagram-playwright-posts');

test('shortcodeToMediaId: known shortcode produces correct numeric ID', () => {
  // 'A' is index 0 in the IG alphabet — BigInt(0)*64+0 = 0
  assert.equal(shortcodeToMediaId('A'), '0');
});

test('shortcodeToMediaId: single char at index 1 produces "1"', () => {
  // 'B' is index 1
  assert.equal(shortcodeToMediaId('B'), '1');
});

test('shortcodeToMediaId: multi-char shortcode produces correct base-64 number', () => {
  // "AB" = 0*64 + 1 = 1
  assert.equal(shortcodeToMediaId('AB'), '1');
  // "BA" = 1*64 + 0 = 64
  assert.equal(shortcodeToMediaId('BA'), '64');
});

test('shortcodeToMediaId: throws on unknown character (space)', () => {
  assert.throws(
    () => shortcodeToMediaId('A B'),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes("unknown character ' '"));
      return true;
    }
  );
});

test('shortcodeToMediaId: throws on unknown character (@)', () => {
  assert.throws(
    () => shortcodeToMediaId('abc@def'),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes("unknown character '@'"));
      return true;
    }
  );
});

test('shortcodeToMediaId: valid alphanumeric shortcode does not throw', () => {
  assert.doesNotThrow(() => shortcodeToMediaId('CgYQ8A0'));
});

test('shortcodeToMediaId: valid shortcode with hyphen and underscore does not throw', () => {
  assert.doesNotThrow(() => shortcodeToMediaId('A-b_C'));
});
