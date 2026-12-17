'use strict';

// settings-danger-fail-closed.test.js — B069 remediation U1.3, audit F-33.
//
// 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9 "Danger zone is deleted"): the
// Danger zone page is gone. It had rendered no control since F-33 (every
// advertised no-op was removed), so the whole page was one statement with
// nothing to run. This file keeps the fail-closed pin: the section module is
// gone, nothing registers or dispatches `sn-danger`, the three removed row ids
// render on no Settings page, and the old id resolves to Data & backups (the
// page that holds the one irreversible action, backup pruning, behind its own
// two-step confirm).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (...parts) => 'file://' + path.join(R, ...parts);

test('danger zone: the section module is deleted', () => {
  assert.equal(fs.existsSync(path.join(R, 'screens', 'settings', 'sections', 'danger.js')), false);
});

test('danger zone: the old id resolves to Data & backups, not to a blank pane', async () => {
  const rail = await import(url('screens', 'settings', 'rail.js'));
  assert.equal(rail.resolveSettingsSection('danger'), 'data');
  assert.ok(!rail.SETTINGS_SECTION_IDS.includes('danger'));
});

test('danger zone: no Settings page renders the removed rows or an sn-danger action', async () => {
  globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
  await import(url('screens', 'settings', 'index.js'));
  const view = await import(url('screens', 'settings', 'view.js'));
  const rail = await import(url('screens', 'settings', 'rail.js'));
  const { getRegisteredAction } = await import(url('core', 'events.js'));
  for (const id of rail.SETTINGS_SECTION_IDS) {
    const html = view.renderSettingsChassis(null, { settingsSectionId: id, settingsDisc: {} });
    for (const key of ['dz-archive', 'dz-regen-device', 'dz-regenesis', 'sn-danger']) {
      assert.ok(!html.includes(key), `${id} renders no ${key}`);
    }
  }
  assert.equal(getRegisteredAction('sn-danger', 'settings'), undefined);
});
