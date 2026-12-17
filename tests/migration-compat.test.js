'use strict';

// PLAN-SYNC-1.7 U2: every schema file is labelled, and gapVerdict follows §11.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MIGRATIONS, gapVerdict } = require('../electron/v2/sync/migration-compat');

const SCHEMA_DIR = path.resolve(__dirname, '..', 'electron', 'v2', 'db', 'schema');
const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.sql')).sort();

test('every schema file is listed, none extra', () => {
  assert.deepEqual(Object.keys(MIGRATIONS).sort(), files);
});

test('kinds are valid and every breaking entry has a reason', () => {
  for (const [f, e] of Object.entries(MIGRATIONS)) {
    assert.ok(e.kind === 'additive' || e.kind === 'breaking', f);
    if (e.kind === 'breaking') assert.ok(e.note && e.note.length > 10, `${f} needs a note`);
  }
});

test('the files flagged for review are labelled', () => {
  const breaking = Object.entries(MIGRATIONS).filter(([, e]) => e.kind === 'breaking').map(([f]) => f.slice(0, 3));
  assert.deepEqual(breaking, ['010', '011', '027', '035', '039', '052', '054', '055', '059', '060', '063', '091']);
  assert.equal(MIGRATIONS['016_normalize_release_dates.sql'].kind, 'additive');
  assert.match(MIGRATIONS['016_normalize_release_dates.sql'].note, /borderline/);
});

test('gapVerdict over head pairs', () => {
  const cases = [
    [63, 63, { ok: true }],
    [63, 62, { ok: false, reason: 'writer_behind_breaking', firstBreaking: '063_corrections_ledger.sql' }], // 063 relabelled breaking
    [62, 61, { ok: true }],              // 062 additive
    [61, 63, { ok: false, reason: 'reader_behind_breaking', firstBreaking: '063_corrections_ledger.sql' }],
    [63, 64, { ok: true }],              // 064 additive
    [63, 59, { ok: false, reason: 'writer_behind_breaking', firstBreaking: '060_pitch_twin_merge.sql' }],
    [59, 63, { ok: false, reason: 'reader_behind_breaking', firstBreaking: '060_pitch_twin_merge.sql' }],
    [60, 59, { ok: false, reason: 'writer_behind_breaking', firstBreaking: '060_pitch_twin_merge.sql' }],
    [60, 60, { ok: true }],
    [9, 10, { ok: false, reason: 'reader_behind_breaking', firstBreaking: '010_remap_apple_metric_key.sql' }],
    [10, 9, { ok: false, reason: 'writer_behind_breaking', firstBreaking: '010_remap_apple_metric_key.sql' }],
    [12, 9, { ok: false, reason: 'writer_behind_breaking', firstBreaking: '010_remap_apple_metric_key.sql' }],
    [15, 12, { ok: true }],
    [53, 51, { ok: false, reason: 'writer_behind_breaking', firstBreaking: '052_audience_period_scoped.sql' }],
    ['062_org_display_name.sql', '061_held_capture_figures.sql', { ok: true }],
    ['064_edition_state.sql', '063_corrections_ledger.sql', { ok: true }],
  ];
  for (const [r, w, want] of cases) assert.deepEqual(gapVerdict(r, w), want, `reader ${r} writer ${w}`);
  assert.throws(() => gapVerdict('x', 1), TypeError);
});
