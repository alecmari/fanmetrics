'use strict';

// FIX-154 regression fixture — the adversarial end-to-end reproduction of the
// west-of-UTC permanent-skip hole, run as a TZ-pinned CHILD PROCESS because a
// timezone is process-global and cannot be varied inside the parent test run.
//
// Scenario (exactly the owner's, US Central, local evening):
//   pass 1 — a brand-new account is marked complete with ZERO dated files, so
//            the state records `last_imported_through: null`.
//   pass 2 — the scraper then writes a snapshot named with the LOCAL date, the
//            same local evening. Before the fix the inferred baseline was the
//            UTC date (one local day AHEAD), so this file was neither
//            newer-dated nor on the boundary day and was skipped forever.
//   pass 3 — the next day's file arrives; the earlier one must not be stranded.
//
// Prints a single JSON line on stdout for the parent to assert on.

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix154-tz-'));

const ELEC = require.resolve('electron', { paths: [ROOT] });
require.cache[ELEC] = {
  id: ELEC, filename: ELEC, loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

// Silence electron-log so the JSON result line is the only thing on stdout.
const log = require('electron-log');
for (const level of ['info', 'warn', 'error', 'debug', 'verbose']) {
  if (typeof log[level] === 'function') log[level] = () => {};
}

const { bootstrap, getDb, closeDatabase } = require(path.join(ROOT, 'electron/v2/db/index'));
const bootstrapImport = require(path.join(ROOT, 'electron/v2/import/bootstrap-import'));
const importState = require(path.join(ROOT, 'electron/v2/import/import-state'));
const { localDateKey } = require(path.join(ROOT, 'electron/store/shared/local-date'));

(async () => {
  bootstrap(path.join(TEST_BASE, 't.sqlite'));
  bootstrapImport.init(TEST_BASE);
  importState.init(TEST_BASE);
  fs.writeFileSync(path.join(TEST_BASE, 'accounts.json'), JSON.stringify({
    accounts: [{ id: 'tz-a', name: 'A', platforms: { instagram: { enabled: true, username: 'a' } } }],
  }));

  // PASS 1 — complete with no dated files → last_imported_through: null.
  await bootstrapImport.runBootstrapImport();
  const statePath = path.join(TEST_BASE, 'sqlite-import-state.json');
  const entry1 = JSON.parse(fs.readFileSync(statePath, 'utf8')).accounts['tz-a'];

  const localToday = localDateKey(new Date());
  const utcToday = new Date().toISOString().slice(0, 10);

  // PASS 2 — the scrape lands, named with the LOCAL date, written AFTER the
  // import completed. Same shape as electron/store/analytics-store.js.
  // Let the clock move on first. The import re-opens a same-day file only when
  // its modified time is later than the import's finish, to the millisecond,
  // and Linux stamps files from a coarser clock than Date.now(), so a file
  // written straight away can look no newer than the import.
  await new Promise((r) => setTimeout(r, 50));
  const dir = path.join(TEST_BASE, 'analytics-data', 'tz-a');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `instagram-${localToday}.json`),
    JSON.stringify({ scraped_at: new Date().toISOString(), followers: 4242, recent_posts: [] })
  );
  await bootstrapImport.runBootstrapImport();

  const row = getDb()
    .prepare('SELECT followers FROM daily_snapshots WHERE account_id = ? AND snapshot_date = ?')
    .get('tz-a', localToday);

  // PASS 3 — settles: nothing further to do once it has been carried through.
  await bootstrapImport.runBootstrapImport();
  const entry3 = JSON.parse(fs.readFileSync(statePath, 'utf8')).accounts['tz-a'];

  const result = {
    tz: process.env.TZ || null,
    localToday,
    utcToday,
    utcDiffersFromLocal: localToday !== utcToday,
    pass1Watermark: entry1.last_imported_through,
    pass1HasWatermarkKey: Object.prototype.hasOwnProperty.call(entry1, 'last_imported_through'),
    // The whole point: the evening scrape must reach SQLite.
    importedFollowers: row ? row.followers : null,
    finalWatermark: entry3.last_imported_through,
  };

  closeDatabase();
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
  process.stdout.write(`\n__FIX154__${JSON.stringify(result)}\n`);
})().catch((e) => {
  process.stdout.write(`\n__FIX154__${JSON.stringify({ error: e && e.message })}\n`);
  process.exitCode = 1;
});
