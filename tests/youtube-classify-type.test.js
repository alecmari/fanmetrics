'use strict';

// YT-COV-2 — fixture-driven behavioural tests for classifyYouTubeType and its
// dependency parseIsoDurationSeconds. No network calls; all inputs are synthetic
// fixtures that mirror real YouTube Data-API shapes.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { classifyYouTubeType, parseIsoDurationSeconds } = require('../src/scrapers/youtube');

// ── parseIsoDurationSeconds ────────────────────────────────────────────────────

test('parseIsoDurationSeconds: PT45S → 45', () => {
  assert.equal(parseIsoDurationSeconds('PT45S'), 45);
});

test('parseIsoDurationSeconds: PT1M5S → 65', () => {
  assert.equal(parseIsoDurationSeconds('PT1M5S'), 65);
});

test('parseIsoDurationSeconds: PT1H2M3S → 3723', () => {
  assert.equal(parseIsoDurationSeconds('PT1H2M3S'), 3723);
});

test('parseIsoDurationSeconds: PT59S → 59', () => {
  assert.equal(parseIsoDurationSeconds('PT59S'), 59);
});

test('parseIsoDurationSeconds: PT60S → 60', () => {
  assert.equal(parseIsoDurationSeconds('PT60S'), 60);
});

test('parseIsoDurationSeconds: PT0S → 0', () => {
  assert.equal(parseIsoDurationSeconds('PT0S'), 0);
});

test('parseIsoDurationSeconds: null → null', () => {
  assert.equal(parseIsoDurationSeconds(null), null);
});

test('parseIsoDurationSeconds: undefined → null', () => {
  assert.equal(parseIsoDurationSeconds(undefined), null);
});

test('parseIsoDurationSeconds: empty string → null', () => {
  assert.equal(parseIsoDurationSeconds(''), null);
});

test('parseIsoDurationSeconds: malformed string → null', () => {
  assert.equal(parseIsoDurationSeconds('not-a-duration'), null);
});

test('parseIsoDurationSeconds: PT30M → 1800', () => {
  assert.equal(parseIsoDurationSeconds('PT30M'), 1800);
});

// ── classifyYouTubeType ────────────────────────────────────────────────────────
// Signal 1: /shorts/ URL → always 'short', regardless of duration

test('classifyYouTubeType: /shorts/ URL with no duration → short', () => {
  assert.equal(
    classifyYouTubeType({ url: 'https://youtube.com/shorts/abc123' }),
    'short'
  );
});

test('classifyYouTubeType: /shorts/ URL with long duration still → short (URL wins)', () => {
  assert.equal(
    classifyYouTubeType({ url: 'https://youtube.com/shorts/abc123', duration: 'PT3M0S' }),
    'short'
  );
});

// Signal 2: duration < 60s (no /shorts/ in URL) → 'short'

test('classifyYouTubeType: watch URL + duration 59s → short', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT59S',
    }),
    'short'
  );
});

test('classifyYouTubeType: watch URL + duration 45s → short', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT45S',
    }),
    'short'
  );
});

test('classifyYouTubeType: watch URL + duration 1s → short', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT1S',
    }),
    'short'
  );
});

// Boundary: exactly 60s is NOT a short (condition is strictly < 60)

test('classifyYouTubeType: watch URL + duration exactly 60s → video', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT60S',
    }),
    'video'
  );
});

test('classifyYouTubeType: watch URL + duration exactly 1m0s → video', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT1M0S',
    }),
    'video'
  );
});

// Signal 3: duration 0s — treated as unknown-ish (>0 check prevents this) → video

test('classifyYouTubeType: watch URL + duration PT0S → video (0 excluded by >0 guard)', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT0S',
    }),
    'video'
  );
});

// Long-form video

test('classifyYouTubeType: watch URL + duration 3m30s → video', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT3M30S',
    }),
    'video'
  );
});

test('classifyYouTubeType: watch URL + duration 10min → video', () => {
  assert.equal(
    classifyYouTubeType({
      url: 'https://youtube.com/watch?v=abc123',
      duration: 'PT10M',
    }),
    'video'
  );
});

// Unknown duration defaults to 'video'

test('classifyYouTubeType: watch URL + no duration field → video (unknown = long-form)', () => {
  assert.equal(
    classifyYouTubeType({ url: 'https://youtube.com/watch?v=abc123' }),
    'video'
  );
});

test('classifyYouTubeType: watch URL + null duration → video', () => {
  assert.equal(
    classifyYouTubeType({ url: 'https://youtube.com/watch?v=abc123', duration: null }),
    'video'
  );
});

test('classifyYouTubeType: watch URL + unparseable duration → video', () => {
  assert.equal(
    classifyYouTubeType({ url: 'https://youtube.com/watch?v=abc123', duration: 'bad' }),
    'video'
  );
});

// Null / missing video object

test('classifyYouTubeType: null video → video (safe default)', () => {
  assert.equal(classifyYouTubeType(null), 'video');
});

test('classifyYouTubeType: empty object → video (no url, no duration)', () => {
  assert.equal(classifyYouTubeType({}), 'video');
});
