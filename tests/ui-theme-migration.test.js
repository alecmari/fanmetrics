'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSettingsPatch } = require('../electron/shared/validate');
const { migrateSettingsToV4, DEFAULT_UI_THEME } = require('../electron/store/shared/migration');

// ---------------------------------------------------------------------------
// Deliverable 2 — uiTheme settings validation
// ---------------------------------------------------------------------------

// 1. Accept valid uiTheme object
test('validateSettingsPatch accepts valid uiTheme object', () => {
  assert.doesNotThrow(() => validateSettingsPatch({
    uiTheme: { mode: 'dark', preset: 'cyan', cardStyle: 'outlined', customHue: null, customChroma: null },
  }));
});

// 2. Reject uiTheme with invalid mode
test('validateSettingsPatch throws on uiTheme with invalid mode', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: { mode: 'bogus' } }),
    /uiTheme.mode invalid/
  );
});

// 3. Reject uiTheme with customHue out of range
test('validateSettingsPatch throws on uiTheme with customHue 999', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: { customHue: 999 } }),
    /uiTheme.customHue/
  );
});

// 4. Accept uiTheme: null without throwing
test('validateSettingsPatch accepts uiTheme: null without throwing', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: null }));
  const out = validateSettingsPatch({ uiTheme: null });
  assert.equal(out.uiTheme, null);
});

// Additional mode/preset/cardStyle validation coverage
test('validateSettingsPatch accepts uiTheme with valid mode light', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: { mode: 'light' } }));
});

test('validateSettingsPatch accepts uiTheme with valid preset indigo', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: { preset: 'indigo' } }));
});

test('validateSettingsPatch throws on uiTheme with invalid preset', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: { preset: 'rainbow' } }),
    /uiTheme.preset invalid/
  );
});

test('validateSettingsPatch accepts uiTheme with valid cardStyle glass', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: { cardStyle: 'glass' } }));
});

test('validateSettingsPatch throws on uiTheme with invalid cardStyle', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: { cardStyle: 'frosted' } }),
    /uiTheme.cardStyle invalid/
  );
});

test('validateSettingsPatch accepts uiTheme with customHue 0', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: { customHue: 0 } }));
});

test('validateSettingsPatch accepts uiTheme with customHue 360', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: { customHue: 360 } }));
});

test('validateSettingsPatch throws on uiTheme with negative customHue', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: { customHue: -1 } }),
    /uiTheme.customHue/
  );
});

test('validateSettingsPatch accepts uiTheme with customChroma 0.1', () => {
  assert.doesNotThrow(() => validateSettingsPatch({ uiTheme: { customChroma: 0.1 } }));
});

test('validateSettingsPatch throws on uiTheme with customChroma 0.5', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: { customChroma: 0.5 } }),
    /uiTheme.customChroma/
  );
});

test('validateSettingsPatch throws on uiTheme as array', () => {
  assert.throws(
    () => validateSettingsPatch({ uiTheme: ['dark'] }),
    /uiTheme must be an object/
  );
});

// ---------------------------------------------------------------------------
// Deliverable 3 — migrateSettingsToV4
// ---------------------------------------------------------------------------

// 5. schemaVersion: 3 → adds uiTheme + sets schemaVersion=4
test('migrateSettingsToV4 upgrades schemaVersion 3 to 4', () => {
  const settings = { schemaVersion: 3, apifyToken: 'tok' };
  const result = migrateSettingsToV4(settings);
  assert.equal(result.schemaVersion, 4);
  assert.ok(result.uiTheme, 'uiTheme should be set');
  assert.equal(result.uiTheme.mode, DEFAULT_UI_THEME.mode);
  assert.equal(result.uiTheme.preset, DEFAULT_UI_THEME.preset);
  assert.equal(result.uiTheme.cardStyle, DEFAULT_UI_THEME.cardStyle);
  // Preserves v3 keys — never deletes
  assert.equal(result.apifyToken, 'tok');
});

// 6. schemaVersion: 4 with existing uiTheme → returns unchanged
test('migrateSettingsToV4 does not overwrite existing uiTheme at v4', () => {
  const settings = { schemaVersion: 4, uiTheme: { mode: 'dark' } };
  const result = migrateSettingsToV4(settings);
  assert.equal(result.schemaVersion, 4);
  assert.deepEqual(result.uiTheme, { mode: 'dark' });
});

// 7. Empty object → adds uiTheme + sets schemaVersion=4
test('migrateSettingsToV4 handles empty settings object', () => {
  const settings = {};
  const result = migrateSettingsToV4(settings);
  assert.equal(result.schemaVersion, 4);
  assert.ok(result.uiTheme, 'uiTheme should be set on empty object');
  assert.equal(result.uiTheme.mode, 'system');
  assert.equal(result.uiTheme.preset, 'indigo');
});

// Extra: existing uiTheme at v3 is not overwritten
test('migrateSettingsToV4 preserves existing uiTheme when already present at v3', () => {
  const settings = { schemaVersion: 3, uiTheme: { mode: 'light', preset: 'amber' } };
  const result = migrateSettingsToV4(settings);
  assert.equal(result.schemaVersion, 4);
  // uiTheme was already present — do not overwrite
  assert.deepEqual(result.uiTheme, { mode: 'light', preset: 'amber' });
});

// Extra: schemaVersion > 4 is untouched
test('migrateSettingsToV4 skips settings at schemaVersion 5', () => {
  const settings = { schemaVersion: 5, uiTheme: { mode: 'light' } };
  const result = migrateSettingsToV4(settings);
  assert.equal(result.schemaVersion, 5);
});
