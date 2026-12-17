'use strict';

// ---------------------------------------------------------------------------
// U3c / OG-7 — THE READ-ONLY LIVE EXTRACTOR.
//
// OG-7's fork was: relax the census tool's `refuseLivePath` guard, or build a
// SEPARATE read-only extractor that snapshots live rows into a synthetic
// dataset the census tool consumes unchanged. It was adjudicated SEPARATE,
// because weakening a deliberate fail-closed guard as a side effect of a
// feature is exactly the class of change that must be explicit.
//
// So this file asserts two things at once: that the new extractor does its job
// under real fences, and that the census tool's guard is still exactly what it
// was. The second is not a formality — it is the acceptance criterion that
// makes "separate extractor" a real answer rather than a rewording.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const extractor = require('../scripts/identity-live-extract.cjs');
const censusCli = require('../scripts/identity-census.cjs');
const censusModule = require('../src/shared/identity-census');

const YTM_MAX = 'UC0UonqKOEZ_ctegvDces44J';
const YTM_DELIA = 'UCHpfYuMafDRlvVJyynY-YMW';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-live-extract-'));
process.on('exit', () => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* teardown only */ }
});

// ---------------------------------------------------------------------------
// A synthetic database shaped like the live one: eight quarantine-platform
// slots whose `page_id`, `external_id` and `profile_url` are all NULL, with the
// operator-typed value in `username` — plus recorded payloads matching the
// live counts (54 and 51 youtubemusic captures, zero everywhere else).
// ---------------------------------------------------------------------------

const { bootstrap, closeDatabase, getDb } = require('../electron/v2/db/index');

let dbCounter = 0;
function buildLiveShapedDb(mutate) {
  closeDatabase();
  dbCounter += 1;
  const file = path.join(TMP, `live-shaped-${dbCounter}.sqlite`);
  bootstrap(file);
  const db = getDb();
  const now = '2026-08-05T10:00:00.000Z';
  db.prepare('INSERT INTO accounts (id,name,revision,created_at,updated_at) VALUES (?,?,?,?,?)')
    .run('acct-a', 'Elias Thorne', 28, now, now);
  db.prepare('INSERT INTO accounts (id,name,revision,created_at,updated_at) VALUES (?,?,?,?,?)')
    .run('acct-b', 'Delia Marsh', 28, now, now);
  db.prepare('INSERT INTO accounts (id,name,revision,archived_at,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run('acct-gone', 'Removed Artist', 28, now, now, now);

  const slot = (accountId, platformKey, basePlatform, config) => {
    db.prepare(
      'INSERT INTO account_platforms (account_id,platform_key,base_platform,enabled,username,page_id,external_id,profile_url,config_json,created_at,updated_at) '
      + 'VALUES (?,?,?,1,?,?,?,?,?,?,?)'
    ).run(accountId, platformKey, basePlatform,
      config.username ?? null, config.pageId ?? null, config.externalId ?? null,
      config.url ?? null, JSON.stringify(config), now, now);
  };
  slot('acct-a', 'facebook', 'facebook', { username: 'eliasthornemusic' });
  slot('acct-a', 'facebook_2', 'facebook', { username: 'elias.thorne.50999' });
  slot('acct-a', 'twitch', 'twitch', { username: 'eliasthornemusic' });
  slot('acct-a', 'youtube', 'youtube', { username: 'eliasthornemusic' });
  slot('acct-a', 'youtube_2', 'youtube', { username: 'themrsynthmanofficial' });
  slot('acct-a', 'youtubemusic', 'youtubemusic', { username: `music.youtube.com/channel/${YTM_MAX}?si=R4Zo4aPbm2iA9q4a` });
  slot('acct-b', 'facebook', 'facebook', { username: 'DeliaMarshMusic' });
  slot('acct-b', 'youtubemusic', 'youtubemusic', { username: `music.youtube.com/channel/${YTM_DELIA}` });
  // The tombstoned account's surviving slot — the "17th row" the 2026-08-04 dry
  // run predicted would appear once the input became SQLite-sourced.
  slot('acct-gone', 'instagram', 'instagram', { username: 'eliasthorne music' });

  let runSeq = 0;
  const payload = (accountId, platformKey, basePlatform, raw, day) => {
    runSeq += 1;
    const runId = `run_${runSeq}`;
    const capturedAt = `2026-06-${String(day).padStart(2, '0')}T09:00:00.000Z`;
    db.prepare('INSERT INTO scrape_runs (id,account_id,platform_key,base_platform,run_type,status,started_at) VALUES (?,?,?,?,?,?,?)')
      .run(runId, accountId, platformKey, basePlatform, 'dashboard', 'success', capturedAt);
    db.prepare('INSERT INTO raw_scrape_results (run_id,account_id,platform_key,base_platform,raw_json,captured_at) VALUES (?,?,?,?,?,?)')
      .run(runId, accountId, platformKey, basePlatform, JSON.stringify(raw), capturedAt);
  };
  // Historic youtubemusic payloads: the id is present, but they PREDATE the
  // U3b instrumentation, so they carry neither `artist_id_source` nor
  // `artist_id_agrees_with_profile_url`.
  for (let day = 1; day <= 10; day += 1) {
    payload('acct-a', 'youtubemusic', 'youtubemusic',
      { artist_id: YTM_MAX, profile_url: `https://music.youtube.com/channel/${YTM_MAX}` }, day);
    payload('acct-b', 'youtubemusic', 'youtubemusic',
      { artist_id: YTM_DELIA, profile_url: `https://music.youtube.com/channel/${YTM_DELIA}` }, day);
  }
  // Facebook / twitch / youtube payloads carrying NO id at all — the live
  // shape, where 0 of 435 / 52 / 145 payloads hold one.
  for (let day = 1; day <= 5; day += 1) {
    payload('acct-a', 'twitch', 'twitch', { platform: 'Twitch', followers: 10 }, day);
    payload('acct-a', 'facebook', 'facebook', { platform: 'Facebook', followers: 10 }, day);
    payload('acct-a', 'youtube', 'youtube', { platform: 'YouTube', followers: 10 }, day);
  }
  if (mutate) mutate({ db, payload, slot });
  closeDatabase();
  return file;
}

function runExtract(dbFile, label) {
  const out = {
    dataset: path.join(TMP, `${label}-dataset.json`),
    evidence: path.join(TMP, `${label}-evidence.json`),
    tombstones: path.join(TMP, `${label}-tombstones.json`),
  };
  const code = extractor.main([
    '--db', dbFile,
    '--out-dataset', out.dataset,
    '--out-evidence', out.evidence,
    '--out-tombstones', out.tombstones,
    '--quiet',
  ]);
  return { code, out, read: k => JSON.parse(fs.readFileSync(out[k], 'utf8')) };
}

// A database whose ONLY youtubemusic payloads are the `[run_id, captured_at]`
// pairs given — the fixture for the independence-counting cases below.
function buildRunShapedDb(rows) {
  const raw = JSON.stringify({ artist_id: YTM_MAX, profile_url: `https://music.youtube.com/channel/${YTM_MAX}` });
  return buildLiveShapedDb(({ db }) => {
    db.prepare('DELETE FROM raw_scrape_results').run();
    for (const [runId, capturedAt] of rows) {
      // `raw_scrape_results.run_id` is NOT NULL with a foreign key onto
      // `scrape_runs`, so "no run id" is representable only as the empty
      // string — which is exactly the case the counter has to fail closed on.
      if (db.prepare('SELECT 1 FROM scrape_runs WHERE id = ?').all(runId).length === 0) {
        db.prepare('INSERT INTO scrape_runs (id,account_id,platform_key,base_platform,run_type,status,started_at) VALUES (?,?,?,?,?,?,?)')
          .run(runId, 'acct-a', 'youtubemusic', 'youtubemusic', 'dashboard', 'success', capturedAt);
      }
      db.prepare('INSERT INTO raw_scrape_results (run_id,account_id,platform_key,base_platform,raw_json,captured_at) VALUES (?,?,?,?,?,?)')
        .run(runId, 'acct-a', 'youtubemusic', 'youtubemusic', raw, capturedAt);
    }
  });
}

let runCaseSeq = 0;
function independentRuns(rows) {
  runCaseSeq += 1;
  const evidence = runExtract(buildRunShapedDb(rows), `runs-${runCaseSeq}`).read('evidence');
  return evidence['acct-a::youtubemusic'];
}

// ---------------------------------------------------------------------------
// §1. FENCES.
// ---------------------------------------------------------------------------

test('§1 the census tool\'s live-path guard is byte-stable and still refuses everything', () => {
  // The whole point of building a separate extractor is that THIS did not move.
  assert.deepEqual(censusCli.LIVE_DATA_MARKERS, [
    'Library/Application Support',
    'AppData/Roaming',
    '.config/Fanmetrics',
  ]);
  const source = censusCli.refuseLivePath.toString();
  assert.equal(source, [
    'function refuseLivePath(label, target) {',
    '  const resolved = path.resolve(target);',
    "  const normalized = resolved.split(path.sep).join('/');",
    '  for (const marker of LIVE_DATA_MARKERS) {',
    '    if (normalized.includes(marker)) {',
    '      throw new Error(',
    '        `refusing to ${label} "${resolved}": it is inside a live application data directory. `',
    "        + 'This tool is synthetic/dry-run only and never reads or writes live user data.'",
    '      );',
    '    }',
    '  }',
    '  return resolved;',
    '}',
  ].join('\n'), 'refuseLivePath must be preserved byte-for-byte');
  for (const marker of censusCli.LIVE_DATA_MARKERS) {
    assert.throws(() => censusCli.refuseLivePath('read', `/Users/x/${marker}/fanmetrics/accounts.json`));
    assert.throws(() => censusCli.refuseLivePath('write report to', `/Users/x/${marker}/out.json`));
  }
  // And the exit-code contract is unchanged: 2 on bad usage.
  assert.equal(censusCli.main([]), 2);
  assert.equal(censusCli.main(['--dataset']), 2);
});

test('§1 the extractor refuses to write any output into a live data directory', () => {
  for (const marker of extractor.LIVE_OUTPUT_MARKERS) {
    assert.throws(
      () => extractor.refuseLiveOutput(`/Users/x/${marker}/fanmetrics/dataset.json`),
      /never writes back into live user data|refusing to write/,
    );
  }
  // The refusal is fail-closed at the CLI boundary too, and nothing is created.
  const dbFile = buildLiveShapedDb();
  const target = `${os.homedir()}/Library/Application Support/fanmetrics/u3c-snapshot.json`;
  assert.equal(extractor.main(['--db', dbFile, '--out-dataset', target, '--quiet']), 1);
  assert.equal(fs.existsSync(target), false, 'nothing may be created on the refused path');
});

test('§1 TERRA R2 — the live-output refusal is CANONICAL: case games and symlinks both fail', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  // The reviewer's exact round-2 repro. This machine's volume is
  // case-INSENSITIVE, so this path names precisely the same directory as
  // `Library/Application Support` — and pre-fix the fence compared bytes and
  // let it through, returning a writable live-profile path.
  assert.throws(
    () => extractor.refuseLiveOutput('/Users/jdoe/library/application support/fanmetrics/snapshot.json'),
    /refusing to write/,
    'a lower-cased protected directory is the SAME directory',
  );

  // The whole case-variant set, per marker.
  const variants = marker => [
    marker,
    marker.toLowerCase(),
    marker.toUpperCase(),
    marker.split('').map((ch, i) => (i % 2 ? ch.toUpperCase() : ch.toLowerCase())).join(''),
  ];
  for (const marker of extractor.LIVE_OUTPUT_MARKERS) {
    for (const variant of variants(marker)) {
      assert.throws(
        () => extractor.refuseLiveOutput(`/Users/x/${variant}/fanmetrics/dataset.json`),
        /refusing to write/,
        `case variant must not walk through the fence: ${variant}`,
      );
    }
  }

  // The SYMLINK game: a link whose own name says nothing, pointing into a
  // protected directory. `path.resolve` does not follow links, so pre-fix this
  // was invisible to the fence.
  const live = path.join(TMP, 'Library', 'Application Support', 'fanmetrics');
  fs.mkdirSync(live, { recursive: true });
  const link = path.join(TMP, 'innocuous-out-dir');
  if (!fs.existsSync(link)) fs.symlinkSync(live, link);
  assert.throws(() => extractor.refuseLiveOutput(path.join(link, 'dataset.json')), /refusing to write/);
  // …including through a `..` that reconstitutes the same destination.
  assert.throws(() => extractor.refuseLiveOutput(path.join(link, 'nested', '..', 'dataset.json')), /refusing to write/);
  // …and a lower-cased spelling of the link's own path.
  assert.throws(() => extractor.refuseLiveOutput(path.join(link.toLowerCase(), 'dataset.json')), /refusing to write/);

  // A fence that refuses everything is not a fence. An ordinary target is still
  // returned, unchanged, so the write goes exactly where the caller asked.
  const ok = path.join(TMP, 'plainly-fine.json');
  assert.equal(extractor.refuseLiveOutput(ok), ok);

  // The canonicalizer itself: a not-yet-existing tail is preserved on top of a
  // resolved ancestor rather than throwing.
  const unborn = path.join(link, 'a', 'b', 'c.json');
  assert.equal(extractor.canonicalizePath(unborn), path.join(fs.realpathSync(live), 'a', 'b', 'c.json'));
});

test('§1 TERRA R2 — no output may land on the source database or its sidecars', () => {
  // The file's standing promise is "nothing is written to the live DB, ever".
  // A `--out` aimed at the database itself need not sit under any marker
  // directory, so pre-fix it was refused only by luck — and here, by nothing:
  // the run overwrote the database with JSON and reported success.
  const dbFile = buildLiveShapedDb();
  const before = fs.readFileSync(dbFile);
  const unchanged = msg => assert.ok(before.equals(fs.readFileSync(dbFile)), msg);

  assert.equal(extractor.main(['--db', dbFile, '--out-dataset', dbFile, '--quiet']), 1);
  unchanged('the source database must not be overwritten by its own snapshot');

  const alias = path.join(TMP, 'db-alias.sqlite');
  if (!fs.existsSync(alias)) fs.symlinkSync(dbFile, alias);
  assert.equal(extractor.main(['--db', dbFile, '--out-dataset', alias, '--quiet']), 1);
  unchanged('a symlink to the database is the database');

  // The sidecars are guarded too: a `-wal` this tool created by writing to it
  // would be as bad as touching the database.
  assert.equal(extractor.main([
    '--db', dbFile,
    '--out-dataset', path.join(TMP, 'guarded-ok.json'),
    '--out-evidence', `${dbFile}-wal`,
    '--quiet',
  ]), 1);
  unchanged('the write-ahead log is not an output target');
  if (fs.existsSync(`${dbFile}-wal`)) {
    const wal = fs.readFileSync(`${dbFile}-wal`, 'utf8');
    assert.ok(!wal.trimStart().startsWith('{'), 'the -wal must not have been replaced by a JSON snapshot');
  }
});

test('§1 TERRA R3 — a HARD LINK onto the database is the database, and the write is refused', () => {
  // The reviewer's exact round-3 repro. A hard link gives one file two names,
  // and `realpath` on a hard link returns the LINK'S OWN path — so every
  // name-based fence in this file, canonical or not, saw a perfectly ordinary
  // output target. Pre-fix `main()` returned 0 and `writeFileSync` truncated
  // the live SQLite file into JSON.
  const dbFile = buildLiveShapedDb();
  const before = fs.readFileSync(dbFile);
  const unchanged = msg => assert.ok(before.equals(fs.readFileSync(dbFile)), msg);

  const hardLink = path.join(TMP, 'hardlink-dataset.json');
  fs.rmSync(hardLink, { force: true });
  fs.linkSync(dbFile, hardLink);
  // Sanity: this really is a second NAME for the same file, and it is not a
  // symlink — so nothing above the inode layer can see the relationship.
  assert.equal(fs.lstatSync(hardLink).isSymbolicLink(), false, 'the repro must be a HARD link');
  assert.equal(fs.statSync(hardLink).ino, fs.statSync(dbFile).ino);
  assert.notEqual(extractor.canonicalizePath(hardLink), extractor.canonicalizePath(dbFile),
    'canonicalization can never collapse a hard link — which is exactly why the name fence missed it');

  assert.equal(extractor.main(['--db', dbFile, '--out-dataset', hardLink, '--quiet']), 1);
  unchanged('a hard link to the database must not be writable as an output');

  // The sidecars get the same inode treatment when they exist.
  const wal = `${dbFile}-wal`;
  if (fs.existsSync(wal)) {
    const walLink = path.join(TMP, 'hardlink-evidence.json');
    fs.rmSync(walLink, { force: true });
    fs.linkSync(wal, walLink);
    assert.equal(extractor.main([
      '--db', dbFile,
      '--out-dataset', path.join(TMP, 'hardlink-ok.json'),
      '--out-evidence', walLink,
      '--quiet',
    ]), 1);
    unchanged('the database is still untouched');
  }

  // And the fence still lets an ordinary target through: a fence that refuses
  // everything proves nothing.
  assert.equal(extractor.main([
    '--db', dbFile, '--out-dataset', path.join(TMP, 'hardlink-clean.json'), '--quiet',
  ]), 0);
  unchanged('the ordinary run leaves the database byte-identical too');
});

test('§1 TERRA R3 — a link created AFTER the first check is caught before the write, not after', () => {
  // The fence runs before `mkdirSync`, so a target that is clean when checked
  // can be a link onto the database by the time the write happens. The write
  // path therefore re-checks IMMEDIATELY before writing — and refuses BEFORE
  // any open, because `writeFileSync` truncates on open and a check made after
  // opening is a check made after the damage.
  //
  // Stated honestly in the source and here: this narrows the TOCTOU window
  // rather than closing it. It is not closable in userspace.
  const dbFile = buildLiveShapedDb();
  const before = fs.readFileSync(dbFile);
  const guarded = [dbFile, `${dbFile}-wal`, `${dbFile}-shm`];

  // t0: the target does not exist and the fence is happy with it.
  const target = path.join(TMP, 'appears-mid-run.json');
  fs.rmSync(target, { force: true });
  assert.equal(extractor.refuseLiveOutput(target, guarded), target);

  // t1: it becomes a second name for the live database.
  fs.linkSync(dbFile, target);

  // t2: the write refuses, and the database is byte-identical.
  assert.throws(() => extractor.writeJson(target, { synthetic: true }, guarded), /refusing to write/);
  assert.ok(before.equals(fs.readFileSync(dbFile)), 'the pre-write re-check must fire before any truncating open');

  // The symlink variant of the same race.
  const symTarget = path.join(TMP, 'symlink-appears-mid-run.json');
  fs.rmSync(symTarget, { force: true });
  assert.equal(extractor.refuseLiveOutput(symTarget, guarded), symTarget);
  fs.symlinkSync(dbFile, symTarget);
  assert.throws(() => extractor.writeJson(symTarget, { synthetic: true }, guarded), /refusing to write/);
  assert.ok(before.equals(fs.readFileSync(dbFile)), 'a symlink created mid-run is refused too');

  // An honest target still writes, through the very same path.
  const fine = path.join(TMP, 'mid-run-fine.json');
  fs.rmSync(fine, { force: true });
  assert.equal(extractor.writeJson(fine, { synthetic: true }, guarded), fine);
  assert.deepEqual(JSON.parse(fs.readFileSync(fine, 'utf8')), { synthetic: true });
});

test('§1 the extractor opens the database READ-ONLY, and never falls back to a writable handle', () => {
  const dbFile = buildLiveShapedDb();
  const sidecarState = () => [`${dbFile}-wal`, `${dbFile}-shm`].map(p => (
    fs.existsSync(p) ? `${p}:${fs.statSync(p).size}:${fs.statSync(p).mtimeMs}` : `${p}:absent`
  ));
  const mainBytes = () => fs.readFileSync(dbFile);

  // FENCE, stated as what is actually true rather than as a slogan. The
  // application database runs in WAL mode, and SQLite cannot read a WAL
  // database without its shared-memory index — so a `mode=ro` open MAY
  // materialise `-shm`/`-wal` while the connection is held, if they are not
  // already there. That is a property of the WAL format, not a write this tool
  // chooses to make, and the live device always has both already because the
  // app holds them open. What this tool guarantees, and what is asserted here,
  // is the part that matters: the DATABASE FILE never changes by one byte, the
  // write-ahead log is never appended to, and every write is refused by the
  // connection itself.
  const beforeSidecars = sidecarState();
  const dbBytesBefore = mainBytes();

  const { db, uri } = extractor.openReadOnly(dbFile);
  try {
    assert.match(uri, /^file:.*\?mode=ro$/, 'the ONLY permitted URI form');
    assert.ok(db.prepare('SELECT count(*) AS c FROM account_platforms').get().c > 0, 'reads work');
    // Any write at all is refused by the connection itself.
    assert.throws(() => db.exec('CREATE TABLE u3c_probe (x)'));
    assert.throws(() => db.exec("UPDATE account_platforms SET external_id = 'x'"));
  } finally {
    db.close();
  }
  assert.ok(dbBytesBefore.equals(mainBytes()), 'the database file must not change');
  if (fs.existsSync(`${dbFile}-wal`)) {
    assert.equal(fs.statSync(`${dbFile}-wal`).size, 0, 'nothing is ever written into the write-ahead log');
  }
  void beforeSidecars;
  // A missing database fails closed rather than being created.
  assert.throws(() => extractor.openReadOnly(path.join(TMP, 'does-not-exist.sqlite')), /no such database/);
  assert.equal(fs.existsSync(path.join(TMP, 'does-not-exist.sqlite')), false);
  // Usage errors are exit 2, refusals exit 1 — the census tool's contract.
  assert.equal(extractor.main([]), 2);
  assert.equal(extractor.main(['--db', path.join(TMP, 'nope.sqlite'), '--out-dataset', path.join(TMP, 'x.json')]), 1);
});

test('§1 the extraction leaves the source database byte-identical', () => {
  const dbFile = buildLiveShapedDb();
  const before = fs.readFileSync(dbFile);
  const { code } = runExtract(dbFile, 'byte-stable');
  assert.equal(code, 0);
  assert.ok(before.equals(fs.readFileSync(dbFile)), 'the live database must not change by one byte');
});

// ---------------------------------------------------------------------------
// §2. WHAT IT EXTRACTS.
// ---------------------------------------------------------------------------

test('§2 the emitted dataset round-trips through the UNCHANGED census tool', () => {
  const dbFile = buildLiveShapedDb();
  const { code, out, read } = runExtract(dbFile, 'roundtrip');
  assert.equal(code, 0);

  const reportPath = path.join(TMP, 'roundtrip-report.json');
  assert.equal(censusCli.main([
    '--dataset', out.dataset, '--org-id', 'org-u3c', '--install-id', 'install-u3c-0001',
    '--capture-evidence', out.evidence, '--out', reportPath, '--quiet',
  ]), 0);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

  // The two mundane findings the dossier predicts once the input is
  // SQLite-sourced rather than a copy of accounts.json.
  assert.equal(report.census.counts.identity_rows, 9,
    'every slot in the mirror is censused, including the tombstoned account\'s');
  const orphan = report.census.identities.find(r => r.local_account_id === 'acct-gone');
  assert.ok(orphan, 'the tombstoned account\'s surviving slot is the extra row');
  assert.equal(orphan.resolved, false);
  assert.equal(orphan.evidence.raw_identity, 'eliasthorne music');
  assert.equal(orphan.unresolved_reason, 'unparseable_external_identity');

  // Supplying the extractor's tombstones EXCLUDES that row instead — the two
  // answers are both correct and the difference is the tombstone input, not a
  // change in the derivation.
  const excludedPath = path.join(TMP, 'roundtrip-report-tombstoned.json');
  assert.equal(censusCli.main([
    '--dataset', out.dataset, '--org-id', 'org-u3c', '--install-id', 'install-u3c-0001',
    '--tombstones', out.tombstones, '--capture-evidence', out.evidence,
    '--out', excludedPath, '--quiet',
  ]), 0);
  const excluded = JSON.parse(fs.readFileSync(excludedPath, 'utf8'));
  assert.equal(excluded.census.counts.identity_rows, 8);
  assert.deepEqual(read('tombstones').accountIds, ['acct-gone']);

  // And every one of the eight live-shaped slots is owner-gated: the rule
  // landed, the capture did not, and nothing lifts on that.
  assert.equal(excluded.census.counts.lift_recommended, 0);
  assert.equal(excluded.census.counts.lift_owner_gated, 8);
});

test('§2 payload evidence matches the live shape: youtubemusic captured, the rest not', () => {
  const dbFile = buildLiveShapedDb();
  const evidence = runExtract(dbFile, 'evidence').read('evidence');

  const ytmA = evidence['acct-a::youtubemusic'];
  assert.equal(ytmA.capture_count, 10);
  assert.deepEqual(ytmA.distinct_captured_ids, [YTM_MAX]);
  assert.equal(ytmA.captured_id, YTM_MAX);
  assert.equal(ytmA.independent_run_count, 10, 'separate runs on separate wall-clock days');
  // D-U3C-5: the historic payloads predate the U3b flag, so the equality is
  // RECOMPUTED from artist_id and the UC id inside profile_url.
  assert.equal(ytmA.artist_id_agrees_with_profile_url, true);
  // …but no provenance marker exists on those historic rows, so the id is
  // undischargeable and the row cannot lift on it.
  assert.deepEqual(ytmA.provenance_markers, []);
  assert.deepEqual(ytmA.artist_id_sources, []);

  for (const slot of ['acct-a::twitch', 'acct-a::facebook', 'acct-a::youtube']) {
    assert.equal(evidence[slot].capture_count, 0, `${slot} has no id on disk`);
    assert.ok(evidence[slot].payload_count > 0, `${slot} has payloads, just no id in them`);
    assert.equal(evidence[slot].captured_id, null);
    assert.equal(evidence[slot].independent_run_count, 0);
  }
});

test('§2 TERRA R2 — one run spanning UTC midnight is ONE independent run, not two', () => {
  // The reviewer's round-2 case. Pre-fix the count asked only about the
  // calendar day, so a single run whose two rows straddle midnight was
  // reported as two independent runs — one observation of the plumbing
  // dressed up as two observations that the id is stable over time.
  const ev = independentRuns([
    ['run_midnight', '2026-08-05T23:59:59.000Z'],
    ['run_midnight', '2026-08-06T00:00:01.000Z'],
  ]);
  assert.equal(ev.capture_count, 2, 'both rows carry the id');
  assert.equal(ev.independent_run_count, 1, 'one run_id is ONE run, whatever the clock did');
});

test('§2 TERRA R2 — independence needs BOTH a distinct run_id and a distinct UTC day', () => {
  // Two genuinely separate runs on two separate days: the case the obligation
  // exists to reward. Unchanged.
  assert.equal(independentRuns([
    ['run_1', '2026-08-05T09:00:00.000Z'],
    ['run_2', '2026-08-06T09:00:00.000Z'],
  ]).independent_run_count, 2);

  // Two separate runs INSIDE one UTC day are one day's worth of evidence.
  assert.equal(independentRuns([
    ['run_1', '2026-08-05T01:00:00.000Z'],
    ['run_2', '2026-08-05T23:00:00.000Z'],
  ]).independent_run_count, 1, 'two runs in one UTC day are one day');

  // Many rows, one run: still one.
  assert.equal(independentRuns([
    ['run_1', '2026-08-05T09:00:00.000Z'],
    ['run_1', '2026-08-06T09:00:00.000Z'],
    ['run_1', '2026-08-07T09:00:00.000Z'],
  ]).independent_run_count, 1, 'a run is a run however long it ran');
});

test('§2 TERRA R2 — a row carrying no run_id can never establish independence', () => {
  // A row with no run_id names no run, so it cannot be a SECOND run — it
  // cannot be a run at all. Fail-closed: rows without a run_id contribute
  // nothing, which is strictly inside the "never more than one in total"
  // ceiling. Pre-fix this counted 2, because the midnight-straddling run
  // supplied two days.
  const mixed = independentRuns([
    ['run_single', '2026-08-05T23:59:59.000Z'],
    ['run_single', '2026-08-06T00:00:01.000Z'],
    ['', '2026-08-07T09:00:00.000Z'],
    ['', '2026-08-08T09:00:00.000Z'],
  ]);
  assert.equal(mixed.capture_count, 4, 'every row still counts as a capture');
  assert.ok(mixed.independent_run_count <= 1,
    'anonymous rows may never push the count past the one real run');
  assert.equal(mixed.independent_run_count, 1);

  // Nothing but anonymous rows, on three separate days: zero independent runs.
  const anonymous = independentRuns([
    ['', '2026-08-07T09:00:00.000Z'],
    ['', '2026-08-08T09:00:00.000Z'],
    ['', '2026-08-09T09:00:00.000Z'],
  ]);
  assert.equal(anonymous.capture_count, 3);
  assert.equal(anonymous.independent_run_count, 0);
});

test('§2 TERRA R3 — the UTC day is CONVERTED, not sliced off the front of the string', () => {
  // The reviewer's round-3 case. `captured_at` is not guaranteed Z-suffixed,
  // and slicing the first ten characters answers "what calendar day does this
  // string start with", which is not the same question. These two stamps are
  // the SAME UTC day — 00:30+01:00 is 23:30Z the day before — and pre-fix they
  // read as two, inflating the very count that exists to refuse one
  // observation dressed up as two.
  assert.equal(independentRuns([
    ['run_1', '2026-08-06T00:30:00.000+01:00'],
    ['run_2', '2026-08-05T23:45:00.000Z'],
  ]).independent_run_count, 1, 'one UTC day is one day however the offset is spelled');

  // The error runs the other way too: a negative offset pushes an instant into
  // the NEXT UTC day, and slicing under-counted two genuinely separate days as
  // one. Getting this direction wrong is quieter but no more correct.
  assert.equal(independentRuns([
    ['run_1', '2026-08-05T01:00:00.000Z'],
    ['run_2', '2026-08-05T23:30:00.000-05:00'],
  ]).independent_run_count, 2, 'two UTC days are two days even when the text says otherwise');

  // The unit itself, once the end-to-end behaviour is pinned.
  assert.equal(extractor.utcDay('2026-08-06T00:30:00.000+01:00'), '2026-08-05');
  assert.equal(extractor.utcDay('2026-08-05T23:45:00.000Z'), '2026-08-05');
  assert.equal(extractor.utcDay('2026-08-05T23:30:00.000-05:00'), '2026-08-06');
});

test('§2 TERRA R3 — an unreadable captured_at contributes no day, and says so out loud', () => {
  // Fail-closed: a timestamp the clock cannot read can never manufacture
  // independence. Pre-fix, `'not-a-timestamp'.slice(0,10)` was a
  // plausible-looking day, so two rows of garbage counted as two independent
  // runs — the strongest possible false stability signal, produced by the
  // weakest possible evidence.
  const ev = independentRuns([
    ['run_1', 'not-a-timestamp'],
    ['run_2', 'also-not-a-timestamp'],
  ]);
  assert.equal(ev.capture_count, 2, 'the rows are still captures');
  assert.equal(ev.independent_run_count, 0, 'an unreadable clock establishes nothing');

  // And it is not refused SILENTLY: broken evidence must not read as merely
  // sparse evidence, so the fault is stated in the same class of visible
  // advisory the recorded-id path uses.
  assert.equal(ev.unreadable_captured_at_count, 2);
  assert.equal(ev.advisories.length, 1);
  assert.match(ev.advisories[0], /^ADVISORY — /);
  assert.match(ev.advisories[0], /not parseable timestamps/);
  assert.match(ev.advisories[0], /capture-pipeline defect/);

  // A mixed slot: the readable row still counts, the garbage one still does not,
  // and the advisory still names the defect.
  const mixed = independentRuns([
    ['run_ok', '2026-08-05T09:00:00.000Z'],
    ['run_bad', 'whenever'],
  ]);
  assert.equal(mixed.independent_run_count, 1);
  assert.equal(mixed.unreadable_captured_at_count, 1);
  assert.equal(mixed.advisories.length, 1);

  // A clean slot carries the fields with nothing in them — the shape does not
  // change depending on whether anything went wrong.
  const clean = independentRuns([['run_ok', '2026-08-05T09:00:00.000Z']]);
  assert.equal(clean.unreadable_captured_at_count, 0);
  assert.deepEqual(clean.advisories, []);

  // The unit itself, once the end-to-end behaviour is pinned.
  assert.equal(extractor.utcDay('not-a-timestamp'), null);
  assert.equal(extractor.utcDay(''), null);
  assert.equal(extractor.utcDay(null), null);
});

test('§2 "" and null are ONE fact — an empty artist_id is not a capture', () => {
  // D-U3C-4. youtubemusic keeps emitting `artist_id: ''` in the
  // nothing-captured case under the ratified additive-only law, while the other
  // three scrapers emit null. Reading `''` as captured-but-empty would make
  // youtubemusic look captured on every run that captured nothing.
  const dbFile = buildLiveShapedDb(({ db, payload }) => {
    db.prepare('DELETE FROM raw_scrape_results').run();
    payload('acct-a', 'youtubemusic', 'youtubemusic', { artist_id: '', profile_url: null }, 20);
    payload('acct-a', 'youtubemusic', 'youtubemusic', { artist_id: '   ', profile_url: null }, 21);
    payload('acct-a', 'twitch', 'twitch', { external_id: null, identity_source: null }, 20);
    payload('acct-a', 'twitch', 'twitch', { external_id: '', identity_source: null }, 21);
  });
  const evidence = runExtract(dbFile, 'empty-vs-null').read('evidence');
  for (const slot of ['acct-a::youtubemusic', 'acct-a::twitch']) {
    assert.equal(evidence[slot].payload_count, 2, `${slot} recorded two payloads`);
    assert.equal(evidence[slot].capture_count, 0, `${slot} captured nothing in either`);
    assert.deepEqual(evidence[slot].distinct_captured_ids, []);
    assert.equal(evidence[slot].captured_id, null);
  }
});

test('§2 the historic equality is recomputed, and a contradiction fails closed', () => {
  // Agreement one method can see and the other cannot is not agreement.
  assert.equal(extractor.recomputeYtmEquality({
    artist_id: YTM_MAX, profile_url: `https://music.youtube.com/channel/${YTM_MAX}`,
  }), true);
  assert.equal(extractor.recomputeYtmEquality({
    artist_id: YTM_MAX, profile_url: `https://music.youtube.com/channel/${YTM_DELIA}`,
  }), false);
  assert.equal(extractor.recomputeYtmEquality({ artist_id: YTM_MAX, profile_url: null }), false);
  assert.equal(extractor.recomputeYtmEquality({ artist_id: '', profile_url: 'x' }), null);
  // The U3b flag claims agreement; the recomputation refutes it. Result: false.
  assert.equal(extractor.recomputeYtmEquality({
    artist_id: YTM_MAX,
    profile_url: `https://music.youtube.com/channel/${YTM_DELIA}`,
    artist_id_agrees_with_profile_url: true,
  }), false);

  // End to end: one disagreeing payload poisons the slot's equality, so the
  // obligation cannot be discharged by the other nine agreeing ones.
  const dbFile = buildLiveShapedDb(({ payload }) => {
    payload('acct-a', 'youtubemusic', 'youtubemusic',
      { artist_id: YTM_MAX, profile_url: `https://music.youtube.com/channel/${YTM_DELIA}` }, 25);
  });
  const evidence = runExtract(dbFile, 'equality-contradiction').read('evidence');
  assert.equal(evidence['acct-a::youtubemusic'].artist_id_agrees_with_profile_url, false);
});

test('§2 a SQLite-only id is reported as sqlite_direct, an accounts.json one as accounts_json', () => {
  // The discriminator that makes the mirror-erasure hazard REPORTABLE rather
  // than merely documented: an id in the mirror column but absent from the
  // mirrored config reached SQLite by some route the next mirror pass erases.
  const dbFile = buildLiveShapedDb(({ db }) => {
    db.prepare("UPDATE account_platforms SET external_id = ? WHERE account_id='acct-a' AND platform_key='youtubemusic'")
      .run(YTM_MAX);
    db.prepare("UPDATE account_platforms SET external_id = ?, config_json = ? WHERE account_id='acct-b' AND platform_key='youtubemusic'")
      .run(YTM_DELIA, JSON.stringify({
        username: `music.youtube.com/channel/${YTM_DELIA}`,
        externalId: YTM_DELIA,
        externalIdSource: 'subscribe_button',
        externalIdFirstObservedAt: '2026-08-05T10:00:00.000Z',
      }));
  });
  const evidence = runExtract(dbFile, 'write-path').read('evidence');
  assert.equal(evidence['acct-a::youtubemusic'].identity_write_path, 'sqlite_direct');
  assert.equal(evidence['acct-a::youtubemusic'].first_observed_at, null);
  assert.equal(evidence['acct-b::youtubemusic'].identity_write_path, 'accounts_json');
  assert.equal(evidence['acct-b::youtubemusic'].first_observed_at, '2026-08-05T10:00:00.000Z');

  // …and the census verdict says so, naming the obligation.
  const verdicts = censusModule.censusAccounts(
    JSON.parse(fs.readFileSync(path.join(TMP, 'write-path-dataset.json'), 'utf8')),
    { orgId: 'org-u3c', captureEvidence: evidence },
  ).lift_verdicts;
  const gated = verdicts.find(v => v.local_account_id === 'acct-a' && v.platform_key === 'youtubemusic');
  assert.equal(gated.verdict, censusModule.LIFT_VERDICT.OWNER_GATE);
  assert.ok(gated.failing_obligations.includes(
    censusModule.PROOF_OBLIGATION.WRITTEN_THROUGH_WRITE_MODEL));
});

test('§2 the reconstructed dataset preserves what the mirror actually holds', () => {
  const dbFile = buildLiveShapedDb();
  const dataset = runExtract(dbFile, 'shape').read('dataset');
  assert.equal(dataset.revision, 28);
  const a = dataset.accounts.find(x => x.id === 'acct-a');
  assert.equal(a.name, 'Elias Thorne');
  assert.deepEqual(Object.keys(a.platforms).sort(),
    ['facebook', 'facebook_2', 'twitch', 'youtube', 'youtube_2', 'youtubemusic']);
  // The eight live-shaped slots carry ONLY a username, exactly as the live
  // device does: page_id / external_id / profile_url are NULL on all of them.
  assert.deepEqual(a.platforms.twitch, { enabled: true, username: 'eliasthornemusic' });
  assert.equal(a.platforms.youtubemusic.externalId, undefined);
  assert.equal(a.platforms.youtubemusic.pageId, undefined);
  assert.equal(a.platforms.youtubemusic.url, undefined);
  // The mirror writes `pc.url || pc.profileUrl` into ONE column, so the inverse
  // reconstructs `url` and drops `profileUrl` — the two can never disagree in a
  // snapshot.
  const withUrl = buildLiveShapedDb(({ db }) => {
    db.prepare("UPDATE account_platforms SET profile_url = ? WHERE account_id='acct-a' AND platform_key='youtube'")
      .run('https://youtube.com/channel/UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk');
  });
  const yt = runExtract(withUrl, 'url-shape').read('dataset')
    .accounts.find(x => x.id === 'acct-a').platforms.youtube;
  assert.equal(yt.url, 'https://youtube.com/channel/UCq7Lm2Xv8Bd4Rn0Ts6Yh3Wk');
  assert.equal(yt.profileUrl, undefined);
});
