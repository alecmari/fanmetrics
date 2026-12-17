'use strict';

// fix16 corrections guard (corrections-r1-1 / r2-2): every main-process read
// that PRINTS a stored daily_snapshots value goes through the corrections seam
// (electron/v2/read-models/_effective-snapshots.js → snapshotsFrom). The
// read-models tree is covered by tests/opt-b5b-corrected-everywhere.test.js;
// this test covers everything else under electron/ and src/ — the Present deck
// (electron/v2/report/**), findings, menubar, sync, exports, diagnostics —
// which is where the deck slipped past the seam and drew an uncorrected 0
// next to a corrected headline.
//
// A file that names `FROM|JOIN daily_snapshots` raw must be listed below with
// the exact count and a reason none of those queries prints a corrected
// VALUE (it reads dates, counts, payload keys, writes, or STORED readings on
// purpose). A new raw read fails here until it is routed through the seam or
// justified.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SCAN = ['electron', 'src'];
const SKIP_DIRS = new Set([path.join('electron', 'v2', 'read-models'), 'node_modules']);

const RAW_ALLOWED = {
  'electron/menubar/index.js': [1, 'MAX(rowid) change fingerprint, never a value'],
  'electron/sheets-sync.js': [1, 'MAX(snapshot_date): newest reading day, a date'],
  'electron/sync-import/index.js': [1, 'import merge reads the STORED row it is about to update (write path)'],
  'electron/csv-import/index.js': [3, 'import de-dup: existing snapshot dates / ids (write path)'],
  'electron/team/diag-bundle.js': [3, 'diagnostic bundle: row counts and the STORED latest readings, by design'],
  'electron/v2/db/backup.js': [1, 'MAX(scraped_at): newest capture time for backup freshness'],
  'electron/v2/findings/boot-pass.js': [1, 'MAX(scraped_at) input fingerprint, never a value'],
  'electron/v2/findings/notify-lane.js': [1, 'MAX(snapshot_date): context clock, a date'],
  'electron/v2/import/history/preview.js': [2, 'history import: does the account have any reading (SELECT 1), and the first capture DAY; kept values and the captured line read through snapshotsFrom'],
  'electron/v2/report/capture-clock.js': [1, 'MAX(snapshot_date) per platform, a date'],
  'electron/v2/report/deck.js': [1, 'Apple plays payload_json streams: not a correctable column'],
  'electron/v2/write-models/accounts.js': [2, 'removal purge DELETE; first/last capture DATES'],
  'electron/v2/write-models/data-tools.js': [2, 'correctNumber records the STORED reading as the ledger original; the ledger listing reports the STORED reading captured after a correction (r1-5)'],
};

function strip(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

function* jsFiles(dir) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(rel)) yield* jsFiles(rel); }
    else if (/\.(c|m)?js$/.test(e.name)) yield rel;
  }
}

test('scan: outside read-models, daily_snapshots is read raw only where allow-listed', () => {
  const found = {};
  for (const top of SCAN) {
    for (const rel of jsFiles(top)) {
      const n = (strip(fs.readFileSync(path.join(ROOT, rel), 'utf8')).match(/\b(?:FROM|JOIN)\s+daily_snapshots\b/gi) || []).length;
      if (n) found[rel.split(path.sep).join('/')] = n;
    }
  }
  const expected = Object.fromEntries(Object.entries(RAW_ALLOWED).map(([k, v]) => [k, v[0]]));
  assert.deepEqual(found, expected,
    'A main-process file names daily_snapshots raw. A query that prints a follower/listener value must read '
    + 'FROM ${snapshotsFrom(db, alias)} (electron/v2/read-models/_effective-snapshots.js); a query that only reads '
    + 'dates, counts, payload keys or writes goes on RAW_ALLOWED with a reason.');
  for (const [k, v] of Object.entries(RAW_ALLOWED)) assert.ok(v[1] && v[1].length > 10, `${k}: reason`);
});

test('the deck and findings value reads name the seam', () => {
  for (const rel of ['electron/v2/report/deck.js', 'electron/v2/findings/adapter.js']) {
    assert.match(fs.readFileSync(path.join(ROOT, rel), 'utf8'), /snapshotsFrom\(db/, `${rel} reads through snapshotsFrom`);
  }
});
