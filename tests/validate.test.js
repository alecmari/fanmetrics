'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateAccountPayload,
  validateSettingsPatch,
  MAX_ACCOUNT_NAME,
  MAX_SETTINGS_STRING,
} = require('../electron/shared/validate');

test('validateAccountPayload accepts a minimal valid payload', () => {
  const out = validateAccountPayload({ name: 'Test Artist', platforms: {} });
  assert.equal(out.name, 'Test Artist');
  assert.deepEqual(out.platforms, {});
});

test('validateAccountPayload rejects control characters in name', () => {
  assert.throws(
    () => validateAccountPayload({ name: 'bad\u0001name', platforms: {} }),
    /control characters/
  );
});

test('validateAccountPayload rejects oversized name', () => {
  const longName = 'a'.repeat(MAX_ACCOUNT_NAME + 1);
  assert.throws(
    () => validateAccountPayload({ name: longName, platforms: {} }),
    /exceeds/
  );
});

test('validateAccountPayload rejects empty name', () => {
  assert.throws(() => validateAccountPayload({ name: '   ', platforms: {} }), /required/);
});

test('validateAccountPayload rejects unknown platform key', () => {
  assert.throws(
    () => validateAccountPayload({ name: 'X', platforms: { madeup: { enabled: true } } }),
    /Invalid platform key/
  );
});

test('validateAccountPayload accepts compound platform keys', () => {
  const out = validateAccountPayload({
    name: 'X',
    platforms: { instagram_2: { enabled: true, username: 'u' } },
  });
  assert.equal(out.platforms.instagram_2.enabled, true);
  assert.equal(out.platforms.instagram_2.username, 'u');
});

test('validateSettingsPatch rejects function values (wrong type)', () => {
  // 'theme' is an allowed key; a function value still triggers the type error.
  assert.throws(
    () => validateSettingsPatch({ theme: () => 1 }),
    /Unsupported type/
  );
});

test('validateSettingsPatch accepts allowed keys with strings/numbers/booleans/null', () => {
  const out = validateSettingsPatch({ theme: 'dark', autoScrapeHour: 9, autoScrapeEnabled: true, notificationsEnabled: null });
  assert.equal(out.theme, 'dark');
  assert.equal(out.autoScrapeHour, 9);
  assert.equal(out.autoScrapeEnabled, true);
  assert.equal(out.notificationsEnabled, null);
});

test('validateSettingsPatch rejects oversized strings', () => {
  const big = 'x'.repeat(MAX_SETTINGS_STRING + 1);
  assert.throws(() => validateSettingsPatch({ theme: big }), /exceeds/);
});

test('validateSettingsPatch rejects oversized nested JSON blob', () => {
  // Pre-2026-08-31 this test could not actually reach the 200k guard: the only
  // object-shaped allowed key was `aiLoraAdapters`, whose own 10-item cap fired
  // first, so it asserted /at most 10/ and left the size guard uncovered. With
  // the LLM keys gone, `autoScrapePerArtist` is an allowed object key with no
  // earlier cap — so the guard is now genuinely exercised.
  const big = {};
  for (let i = 0; i < 20000; i++) big[`acct-${i}`] = { enabled: true, hour: 9 };
  assert.ok(JSON.stringify(big).length > 200_000, 'fixture must exceed the cap');
  assert.throws(
    () => validateSettingsPatch({ autoScrapePerArtist: big }),
    /payload too large/
  );
});

test('validateSettingsPatch rejects strings with control chars', () => {
  assert.throws(
    () => validateSettingsPatch({ theme: 'hi\u0001there' }),
    /control characters/
  );
});

test('validateSettingsPatch rejects symbol value', () => {
  assert.throws(
    () => validateSettingsPatch({ theme: Symbol('x') }),
    /Unsupported type/
  );
});

// --- Phase 2.3: autoScrapeHour bounds ---

test('validateSettingsPatch clamps autoScrapeHour below 0 to 0', () => {
  const out = validateSettingsPatch({ autoScrapeHour: -5 });
  assert.equal(out.autoScrapeHour, 0);
});

test('validateSettingsPatch clamps autoScrapeHour above 23 to 23', () => {
  const out = validateSettingsPatch({ autoScrapeHour: 99 });
  assert.equal(out.autoScrapeHour, 23);
});

test('validateSettingsPatch floors fractional autoScrapeHour', () => {
  const out = validateSettingsPatch({ autoScrapeHour: 9.9 });
  assert.equal(out.autoScrapeHour, 9);
});

test('validateSettingsPatch rejects non-finite autoScrapeHour', () => {
  assert.throws(() => validateSettingsPatch({ autoScrapeHour: Infinity }), /finite/);
  assert.throws(() => validateSettingsPatch({ autoScrapeHour: NaN }), /finite/);
});

// --- Phase 4.6: account names with quotes / HTML should pass (escapeHtml handles display) ---

test('validateAccountPayload accepts apostrophe in name', () => {
  const out = validateAccountPayload({ name: "O'Malley", platforms: {} });
  assert.equal(out.name, "O'Malley");
});

test('validateAccountPayload accepts angle-bracket in name (renderer escapes)', () => {
  const out = validateAccountPayload({ name: 'Artist <img>', platforms: {} });
  assert.equal(out.name, 'Artist <img>');
});

// --- Session-handle path safety (fields that become on-disk directory names) ---

test('validateAccountPayload rejects path traversal in instagram username', () => {
  assert.throws(
    () => validateAccountPayload({
      name: 'X',
      platforms: { instagram: { enabled: true, username: '../../../evil' } },
    }),
    /path separators|traversal/
  );
});

test('validateAccountPayload rejects forward slash in username', () => {
  assert.throws(
    () => validateAccountPayload({
      name: 'X',
      platforms: { instagram: { enabled: true, username: 'foo/bar' } },
    }),
    /path separators/
  );
});

test('validateAccountPayload rejects backslash in facebook pageId', () => {
  assert.throws(
    () => validateAccountPayload({
      name: 'X',
      platforms: { facebook: { enabled: true, pageId: 'foo\\bar' } },
    }),
    /path separators/
  );
});

test('validateAccountPayload rejects leading dot in username', () => {
  assert.throws(
    () => validateAccountPayload({
      name: 'X',
      platforms: { instagram: { enabled: true, username: '.hidden' } },
    }),
    /may not start with/
  );
});

test('validateAccountPayload accepts ordinary handles unchanged', () => {
  const out = validateAccountPayload({
    name: 'X',
    platforms: {
      instagram: { enabled: true, username: 'beyonce' },
      facebook:  { enabled: true, pageId: '1234567890' },
    },
  });
  assert.equal(out.platforms.instagram.username, 'beyonce');
  assert.equal(out.platforms.facebook.pageId, '1234567890');
});

test('validateAccountPayload normalizes NFC combining characters', () => {
  // "é" composed vs decomposed — both should normalize to the same canonical form.
  const composed = 'Beyonc\u00e9';        // é as single codepoint
  const decomposed = 'Beyonce\u0301';      // e + combining acute
  const out1 = validateAccountPayload({ name: composed, platforms: {} });
  const out2 = validateAccountPayload({ name: decomposed, platforms: {} });
  assert.equal(out1.name, out2.name);
});
