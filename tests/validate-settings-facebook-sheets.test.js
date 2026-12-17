// Shape tests for the Facebook + Sheets keys added under Bugs 6.5 / 6.6.

const { test } = require('node:test');
const assert = require('node:assert');

const { validateSettingsPatch } = require('../electron/shared/validate');

test('facebookManualFollowers: accepts integer overrides', () => {
  const out = validateSettingsPatch({
    facebookManualFollowers: { eliasthornemusic: 12345, mrsynthman: 678 },
  });
  assert.deepEqual(out.facebookManualFollowers, { eliasthornemusic: 12345, mrsynthman: 678 });
});

test('facebookManualFollowers: rejects non-integer value', () => {
  assert.throws(
    () => validateSettingsPatch({ facebookManualFollowers: { p: 12.5 } }),
    /must be a non-negative integer/
  );
});

test('facebookManualFollowers: rejects negative value', () => {
  assert.throws(
    () => validateSettingsPatch({ facebookManualFollowers: { p: -1 } }),
    /non-negative integer/
  );
});

test('facebookManualFollowers: rejects array', () => {
  assert.throws(
    () => validateSettingsPatch({ facebookManualFollowers: [12345] }),
    /must be an object/
  );
});

test('facebookManualFollowers: rejects unsafe key (path separator)', () => {
  assert.throws(
    () => validateSettingsPatch({ facebookManualFollowers: { '../etc': 100 } }),
    /unsafe characters/
  );
});

test('facebookManualFollowers: rejects oversized key', () => {
  const longKey = 'x'.repeat(300);
  assert.throws(
    () => validateSettingsPatch({ facebookManualFollowers: { [longKey]: 100 } }),
    /invalid/
  );
});

test('facebookAccessToken: accepts a string value', () => {
  const out = validateSettingsPatch({ facebookAccessToken: 'EAA-test-token' });
  assert.equal(out.facebookAccessToken, 'EAA-test-token');
});

test('facebookAccessToken: rejects non-string', () => {
  assert.throws(
    () => validateSettingsPatch({ facebookAccessToken: 42 }),
    /Unsupported type/
  );
});

test('sheetsServiceAccountJsonPath: accepts an absolute path string', () => {
  const out = validateSettingsPatch({
    sheetsServiceAccountJsonPath: '/Users/me/keys/sa.json',
  });
  assert.equal(out.sheetsServiceAccountJsonPath, '/Users/me/keys/sa.json');
});

test('sheetsServiceAccountJsonPath: accepts a well-formed absolute path (DEEP-024)', () => {
  const out = validateSettingsPatch({
    sheetsServiceAccountJsonPath: '/Users/alec/Documents/sa.json',
  });
  assert.equal(out.sheetsServiceAccountJsonPath, '/Users/alec/Documents/sa.json');
});

test('sheetsServiceAccountJsonPath: accepts empty string to clear the setting (DEEP-024)', () => {
  const out = validateSettingsPatch({ sheetsServiceAccountJsonPath: '' });
  assert.equal(out.sheetsServiceAccountJsonPath, '');
});

test('sheetsServiceAccountJsonPath: rejects absolute path with traversal segments (DEEP-024)', () => {
  assert.throws(
    () => validateSettingsPatch({ sheetsServiceAccountJsonPath: '/../../../etc/passwd' }),
    /absolute path/
  );
});

test('sheetsServiceAccountJsonPath: rejects relative path with traversal (DEEP-024)', () => {
  assert.throws(
    () => validateSettingsPatch({ sheetsServiceAccountJsonPath: '../foo.json' }),
    /absolute path/
  );
});

test('sheetsSpreadsheetId: accepts the typical 44-char ID', () => {
  const out = validateSettingsPatch({
    sheetsSpreadsheetId: '1AbCDefGhIJKlmnopQRSTuvWXyz1234567890abcdef',
  });
  assert.equal(out.sheetsSpreadsheetId, '1AbCDefGhIJKlmnopQRSTuvWXyz1234567890abcdef');
});

test('sheetsAutoSyncEnabled: accepts boolean', () => {
  assert.equal(validateSettingsPatch({ sheetsAutoSyncEnabled: true }).sheetsAutoSyncEnabled, true);
  assert.equal(validateSettingsPatch({ sheetsAutoSyncEnabled: false }).sheetsAutoSyncEnabled, false);
});
