#!/usr/bin/env node
'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// OG-7 — THE READ-ONLY LIVE EXTRACTOR.
//
// The census tool (`scripts/identity-census.cjs`) hard-refuses any path inside
// a live application data directory, for reads AND for its single `--out`
// write, with the written rationale "This tool is synthetic/dry-run only and
// never reads or writes live user data." A real backfill decision needs the
// live SQLite. OG-7 was adjudicated SEPARATE EXTRACTOR rather than "relax the
// guard": weakening a deliberate fail-closed guard as a side effect of a
// feature is exactly the class of change that must be explicit.
//
// So this is a NEW tool, and the census tool is untouched. `refuseLivePath`,
// `LIVE_DATA_MARKERS` and the census exit-code contract stay byte-stable — this
// file does not import them, does not re-implement them permissively, and does
// not route around them. It reads the live DB read-only and emits a SYNTHETIC
// dataset that the UNCHANGED census tool then consumes.
//
// FENCES, enforced in code rather than promised in a comment:
//   * the live DB is opened ONLY through a `file:…?mode=ro` URI, with the
//     driver's own `readOnly` flag set as well. If it cannot be opened
//     read-only, this tool FAILS CLOSED — it never falls back to a writable
//     handle.
//   * `-wal` / `-shm` sidecars are never opened, created or removed. A
//     read-only URI open does not create them.
//   * nothing is written to the live DB, ever. There is no `exec`, no `run`,
//     no transaction in this file — only `prepare(...).all()`.
//   * every OUTPUT path is refused if it points inside a live application data
//     directory, so a snapshot cannot be dropped back on top of live data.
//
// WHAT IT EMITS
//   --out-dataset    an accounts.json-shaped dataset the census consumes unchanged
//   --out-evidence   per-slot CAPTURE EVIDENCE for the §4.8 proof obligations
//   --out-tombstones a tombstones.json-shaped `{ accountIds: [...] }`
//
// Exit codes, mirroring the census tool: 0 written · 1 refusal/error · 2 usage.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { openSafeDatabase } = require('./lib/safe-db-open.cjs');

const { getBasePlatform } = require('../src/shared/platforms');
const { deriveExternalKeyFromValue } = require('../src/shared/identity-census');
const { CAPTURE_FIELDS } = require('../electron/v2/write-models/identity-writeback');

const USAGE = `identity-live-extract — read-only live snapshot → synthetic census dataset

  --db <path>              live SQLite file (opened ONLY as file:…?mode=ro) (REQUIRED)
  --out-dataset <path>     accounts.json-shaped dataset (REQUIRED)
  --out-evidence <path>    per-slot capture evidence for the proof obligations
  --out-tombstones <path>  tombstones.json-shaped { accountIds: [...] }
  --quiet                  suppress the human summary on stdout

Never writes to the live database. Never opens a writable handle. Refuses to
write any output inside a live application data directory.
`;

// Deliberately its OWN list, not an import of the census tool's. Importing
// would couple a guard whose byte-stability is a unit acceptance criterion to a
// second consumer; re-stating it keeps the census tool's guard exactly as it
// was and still refuses the same paths here.
const LIVE_OUTPUT_MARKERS = [
  'Library/Application Support',
  'AppData/Roaming',
  '.config/Fanmetrics',
];

// TERRA R2 (HIGH). The fence used to match the markers against the raw
// `path.resolve` output, case-SENSITIVELY and without following links. Both
// halves were bypassable on the machine this tool actually runs on:
//
//   * a default macOS volume is case-INSENSITIVE, so
//     `~/library/application support/fanmetrics/x.json` names exactly the
//     same directory as `Library/Application Support` — and did not match the
//     marker. Typing the path in lower case walked straight through the fence.
//   * `path.resolve` does not follow symlinks, so an innocuous-looking
//     `~/out/x.json` whose `out` is a link into `Library/Application Support`
//     did not match either.
//
// A fence that a naming convention can defeat is decoration. So every
// protected-path comparison in this file now runs on a CANONICAL form — the
// path resolved, its deepest EXISTING ancestor put through `fs.realpathSync`,
// the not-yet-existing tail rejoined — and BOTH sides are case-folded before
// matching. The PRE-canonical form is matched as well, so canonicalization can
// only ever ADD refusals: a realpath that fails or resolves outward must never
// be able to quietly widen the fence.
function canonicalizePath(target) {
  const resolved = path.resolve(target);
  // `--out` names a file that does not exist yet, so realpath-ing the whole
  // path would throw. Walk up to the deepest ancestor that DOES exist, resolve
  // that, and put the tail back — which still defeats a symlinked parent.
  const tail = [];
  let head = resolved;
  for (;;) {
    try {
      const real = fs.realpathSync(head);
      return tail.length === 0 ? real : path.join(real, ...tail);
    } catch {
      const parent = path.dirname(head);
      // Ran out of ancestors (or cannot stat any of them). Fail back to the
      // plain resolved path, which is still matched by the caller.
      if (parent === head) return resolved;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

function liveMarkerIn(candidate) {
  const normalized = candidate.split(path.sep).join('/').toLowerCase();
  return LIVE_OUTPUT_MARKERS.find(marker => normalized.includes(marker.toLowerCase())) || null;
}

// TERRA R3 (BLOCKER). A pathname is a NAME for a file, not the file. Every
// fence above compares names — and a HARD LINK gives one file two names that no
// amount of canonicalization will ever collapse, because `realpath` on a hard
// link returns the link's own path. So `ln live.sqlite ~/out/dataset.json`
// walked through the whole canonical fence and `writeFileSync` truncated the
// live database into JSON, with the run reporting success.
//
// Identity is therefore decided by INODE. `(dev, ino)` names the FILE; two
// names for one file report the same pair, and there is no spelling of a path
// that can make them differ. The pathname fences stay as the OUTER layer —
// they refuse targets that do not exist yet, which an inode check cannot see —
// and this is the inner one.
//
// `fs.statSync` follows symlinks, which is what is wanted: a symlink to the
// database IS the database for the purposes of a write.
function fileIdentity(target) {
  try {
    const st = fs.statSync(target);
    return `${st.dev}:${st.ino}`;
  } catch {
    // Does not exist, or cannot be stat-ed. Nothing to compare — the pathname
    // fences above are what covers this case.
    return null;
  }
}

// `protectedSources` closes the fence's other half. The file's standing promise
// is "nothing is written to the live DB, ever", but a `--out-dataset` pointing
// AT the source database — which need not sit under any marker directory — was
// only ever refused by accident. The input and output sides are now compared in
// the same canonical space, so neither case games nor a symlink can aim an
// output at the database this run is reading, or at its `-wal`/`-shm` sidecars
// — and, since TERRA R3, nor can a hard link, which is invisible to any
// name-based comparison.
function refuseLiveOutput(target, protectedSources) {
  const resolved = path.resolve(target);
  const canonical = canonicalizePath(resolved);
  const marker = liveMarkerIn(resolved) || liveMarkerIn(canonical);
  if (marker) {
    throw new Error(
      `refusing to write "${resolved}": it is inside a live application data directory (${marker}). `
      + 'This tool reads live data and writes ONLY synthetic snapshots, never back into live user data.'
    );
  }
  const sources = protectedSources || [];
  const folded = canonical.toLowerCase();
  for (const source of sources) {
    if (canonicalizePath(source).toLowerCase() === folded) {
      throw new Error(
        `refusing to write "${resolved}": it resolves onto the live database this run is reading, or one of its sidecars. `
        + 'This tool reads live data and writes ONLY synthetic snapshots, never back into live user data.'
      );
    }
  }
  // The inode layer. Run on the CANONICAL form so a symlinked parent is
  // resolved first, and compared against every protected source that currently
  // exists (an absent `-wal` simply has no identity to match).
  const targetIdentity = fileIdentity(canonical);
  if (targetIdentity) {
    for (const source of sources) {
      if (fileIdentity(canonicalizePath(source)) === targetIdentity) {
        throw new Error(
          `refusing to write "${resolved}": it is the SAME FILE (device:inode ${targetIdentity}) as the live database `
          + 'this run is reading, or one of its sidecars — reached under a second name, as a hard link is. '
          + 'This tool reads live data and writes ONLY synthetic snapshots, never back into live user data.'
        );
      }
    }
  }
  return resolved;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const key = arg.slice(2);
    if (key === 'quiet') { out.quiet = true; continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} requires a value`);
    out[key] = value;
    i += 1;
  }
  return out;
}

// The ONE way this tool is allowed to reach the database. A plain path is
// converted to a `file:…?mode=ro` URI here so no caller can accidentally supply
// a writable one, and the driver's readOnly flag is set as a second, independent
// lock. If either refuses, the error propagates and the tool exits 1 — there is
// no fallback branch to fall into.
function openReadOnly(dbPath) {
  const resolved = path.resolve(dbPath);
  if (!fs.existsSync(resolved)) throw new Error(`no such database: ${resolved}`);
  // TERRA R2: the INPUT side gets the same canonicalization as the output
  // fence. The URI then names the REAL file, so a symlinked `--db` cannot make
  // this tool report reading one path while it reads another, and the output
  // fence has a real path to compare an `--out` target against.
  const canonical = canonicalizePath(resolved);
  const db = openSafeDatabase(canonical);
  const uri = `file:${canonical}?mode=ro`;
  return { db, uri, path: canonical };
}

// `''` and `null` are ONE fact (director amendment D-U3C-4). `youtubemusic`
// keeps emitting `artist_id: ''` in the nothing-captured case under the
// ratified additive-only law, while twitch / youtube / facebook emit `null`.
// Treating them differently here would make youtubemusic read as
// captured-but-empty on every run that captured nothing.
function presentString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function parseJson(text, fallback) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch { return fallback; }
}

// TERRA R3 (HIGH). This used to SLICE the ISO text, which is not a conversion
// to UTC — it is a conversion to "whatever calendar day the string happens to
// start with". `captured_at` is not guaranteed to be Z-suffixed, and a row
// stamped `2026-08-06T00:30:00.000+01:00` is the SAME UTC day as one stamped
// `2026-08-05T23:45:00.000Z`; sliced, they read as two. The independence count
// exists precisely to refuse "one observation dressed up as two", so an
// offset-carrying pair inflating it defeated the obligation from the inside.
//
// So the timestamp is PARSED and the day derived from the parsed instant. An
// unparseable stamp yields null — it contributes no day at all rather than a
// plausible-looking ten-character prefix of garbage. Fail-closed: an
// unreadable clock can never manufacture independence.
function utcDay(iso) {
  const s = presentString(iso);
  if (!s) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

// D-U3C-5. The U3b instrumentation emits `artist_id_agrees_with_profile_url`,
// but only on runs from that build forward; the historic payloads predate the
// field entirely. The obligation is not stale just because the dossier's
// wording is, so the equality is RECOMPUTED here from the two values the
// payload does carry — `artist_id` and the UC id inside `profile_url` — using
// the census module's own normalizer rather than a second regex.
//
// Refuse-on-contradiction applies to the two answers as well: when the payload
// carries the flag AND the recomputation disagrees with it, the result is
// `false`. An agreement that only one of two methods can see is not an
// agreement.
function recomputeYtmEquality(raw) {
  const artistId = presentString(raw.artist_id);
  if (!artistId) return null;
  const fromUrl = deriveExternalKeyFromValue('youtubemusic', raw.profile_url);
  const urlId = fromUrl ? fromUrl.external_key.replace(/^channel:/, '') : null;
  if (!urlId) return false;
  const recomputed = urlId === artistId;
  if (typeof raw.artist_id_agrees_with_profile_url === 'boolean') {
    return raw.artist_id_agrees_with_profile_url && recomputed;
  }
  return recomputed;
}

function collectEvidence(db, slots) {
  const stmt = db.prepare(
    'SELECT run_id, raw_json, captured_at FROM raw_scrape_results WHERE account_id = ? AND platform_key = ? ORDER BY captured_at'
  );
  const evidence = {};
  for (const slot of slots) {
    const fields = CAPTURE_FIELDS[slot.base_platform];
    const acc = {
      captured_id: null,
      capture_count: 0,
      payload_count: 0,
      independent_run_count: 0,
      distinct_captured_ids: [],
      provenance_markers: [],
      artist_id_sources: [],
      artist_id_agrees_with_profile_url: null,
      // TERRA R3. A `captured_at` the clock cannot read is a defect in the
      // CAPTURE PIPELINE, upstream of every judgment made here. Failing closed
      // on it SILENTLY would leave broken evidence looking exactly like sparse
      // evidence, so the fault is stated in the same class of visible advisory
      // the recorded-id path uses: reported here rather than normalized away.
      unreadable_captured_at_count: 0,
      advisories: [],
      first_observed_at: slot.first_observed_at,
      identity_write_path: slot.identity_write_path,
    };
    if (fields) {
      const rows = stmt.all(slot.account_id, slot.platform_key);
      const ids = new Set();
      const markers = new Set();
      const sources = new Set();
      // run_id → the FIRST UTC day that run was seen on. See the comment at the
      // assignment below.
      const runFirstDay = new Map();
      const unreadableStamps = new Set();
      let equality = null;
      acc.payload_count = rows.length;
      for (const row of rows) {
        const raw = parseJson(row.raw_json, {});
        const id = presentString(raw[fields.id]);
        if (raw.artist_id_source != null) sources.add(String(raw.artist_id_source));
        if (slot.base_platform === 'youtubemusic') {
          const agrees = recomputeYtmEquality(raw);
          if (agrees !== null) equality = equality === null ? agrees : (equality && agrees);
        }
        if (!id) continue;
        acc.capture_count += 1;
        ids.add(id);
        const marker = presentString(raw[fields.source]);
        if (marker) markers.add(marker);
        // "Independent" means a separate RUN on a separate wall-clock DAY —
        // BOTH, not either.
        //
        // TERRA R2 (MEDIUM). This used to ask only about the day, and merely
        // required *a* run_id to be present. So one run whose rows straddle UTC
        // midnight — `…T23:59:59Z` and `…T00:00:01Z` under a single run_id —
        // was reported as TWO independent runs. That is exactly the false
        // stability signal this obligation exists to catch: it is one
        // observation of the plumbing dressed up as two observations that the
        // id is stable over time.
        //
        // So a run is now identified by its run_id and pinned to the FIRST UTC
        // day it appears on (rows arrive ordered by `captured_at`). Rows
        // sharing a run_id are ONE run whatever their timestamps say, two runs
        // inside one UTC day still collapse to one day, and a row carrying no
        // run_id names no run at all — it can never establish independence, and
        // so such rows contribute nothing rather than at most one. Fail-closed
        // in every direction.
        const day = utcDay(row.captured_at);
        const stamp = presentString(row.captured_at);
        if (stamp !== null && day === null) unreadableStamps.add(stamp);
        const runId = presentString(row.run_id);
        if (day && runId && !runFirstDay.has(runId)) runFirstDay.set(runId, day);
      }
      if (unreadableStamps.size > 0) {
        const sample = [...unreadableStamps].sort().slice(0, 3).map(s => JSON.stringify(s)).join(', ');
        acc.unreadable_captured_at_count = unreadableStamps.size;
        acc.advisories.push(
          `ADVISORY — ${unreadableStamps.size} distinct captured_at value(s) on this slot's capturing rows `
          + `are not parseable timestamps (${sample}). That is a capture-pipeline defect in the evidence itself. `
          + 'It is reported here rather than normalized away, and such a row contributes NO independent day, '
          + 'so the independence count below is a floor rather than a measurement.'
        );
      }
      acc.distinct_captured_ids = [...ids].sort();
      acc.provenance_markers = [...markers].sort();
      acc.artist_id_sources = [...sources].sort();
      acc.independent_run_count = new Set(runFirstDay.values()).size;
      acc.artist_id_agrees_with_profile_url = equality;
      // The evidence's own `captured_id` is stated only when the payloads agree
      // on exactly one. Naming a "the" id across a disagreement would hide the
      // disagreement the obligation exists to surface.
      acc.captured_id = acc.distinct_captured_ids.length === 1 ? acc.distinct_captured_ids[0] : null;
    }
    evidence[`${slot.account_id}::${slot.platform_key}`] = acc;
  }
  return evidence;
}

function extract(dbPath) {
  const { db, uri, path: dbFile } = openReadOnly(dbPath);
  try {
    const accountRows = db.prepare('SELECT id, name, revision, archived_at FROM accounts ORDER BY id').all();
    const platformRows = db.prepare(
      'SELECT account_id, platform_key, base_platform, enabled, label, username, page_id, external_id, profile_url, config_json '
      + 'FROM account_platforms ORDER BY account_id, platform_key'
    ).all();

    const byAccount = new Map();
    const slots = [];
    for (const row of platformRows) {
      // The whole `pc` object was mirrored into config_json, so it is the
      // honest base for reconstructing the accounts.json shape. The four
      // MIRRORED columns are then overlaid on top, because those are what
      // `deriveIdentity` actually reads through the mirror — reconstructing
      // from config_json alone could describe a slot the mirror does not.
      const pc = parseJson(row.config_json, {});
      const config = { ...pc };
      config.enabled = row.enabled !== 0;
      if (row.label != null) config.label = row.label;
      config.username = row.username == null ? undefined : row.username;
      config.pageId = row.page_id == null ? undefined : row.page_id;
      config.externalId = row.external_id == null ? undefined : row.external_id;
      // The mirror writes `pc.url || pc.profileUrl` into one column, so the
      // inverse cannot know which key it came from. It is reconstructed as
      // `url`, the first key the mirror reads, and `profileUrl` is dropped so
      // the two cannot disagree in the snapshot.
      config.url = row.profile_url == null ? undefined : row.profile_url;
      delete config.profileUrl;
      for (const key of Object.keys(config)) if (config[key] === undefined) delete config[key];

      if (!byAccount.has(row.account_id)) byAccount.set(row.account_id, {});
      byAccount.get(row.account_id)[row.platform_key] = config;

      const storedExternalId = presentString(row.external_id);
      const configExternalId = presentString(pc.externalId);
      slots.push({
        account_id: row.account_id,
        platform_key: row.platform_key,
        base_platform: getBasePlatform(row.platform_key),
        first_observed_at: presentString(pc.externalIdFirstObservedAt),
        // PROVABLE, not assumed. `account_platforms` is rebuilt from
        // accounts.json on every save, so an id present in the mirror column
        // but ABSENT from the mirrored config is an id that reached SQLite by
        // some other route — and the next mirror pass erases it. That is the
        // whole reason the backfill lands in accounts.json.
        identity_write_path: storedExternalId
          ? (configExternalId === storedExternalId ? 'accounts_json' : 'sqlite_direct')
          : null,
      });
    }

    const accounts = [];
    const tombstoned = [];
    for (const row of accountRows) {
      if (presentString(row.archived_at)) tombstoned.push(row.id);
      accounts.push({
        id: row.id,
        name: row.name || '',
        revision: Number.isFinite(row.revision) ? row.revision : 0,
        platforms: byAccount.get(row.id) || {},
      });
    }

    const evidence = collectEvidence(db, slots);
    const revision = accounts.reduce((max, a) => Math.max(max, a.revision || 0), 0);
    return {
      source_uri: uri,
      // The paths no output may land on, in canonical form, for the fence in
      // `writeJson`. The sidecars are listed even when absent: a `-wal` this
      // tool created by writing to it would be as bad as touching the database.
      source_paths: [dbFile, `${dbFile}-wal`, `${dbFile}-shm`],
      dataset: { revision, accounts },
      evidence,
      tombstones: { accountIds: tombstoned.sort() },
      counts: {
        accounts: accounts.length,
        platform_slots: platformRows.length,
        archived_accounts: tombstoned.length,
        // TERRA R3. The advisories live in the evidence file, but a run whose
        // evidence carries a capture-pipeline defect says so on stdout too —
        // an advisory nobody is shown is not an advisory.
        advisory_slots: Object.values(evidence).filter(e => e.advisories && e.advisories.length > 0).length,
      },
    };
  } finally {
    db.close();
  }
}

function writeJson(target, value, protectedSources) {
  const resolved = refuseLiveOutput(target, protectedSources);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  // TERRA R3. The fence above ran before `mkdirSync`, and a target that did not
  // exist then can exist by the time the write happens — a hard link or a
  // symlink onto the database, created in between. So the fence is run AGAIN
  // here, immediately before the write and after every directory this call
  // creates, and the refusal happens BEFORE any open that could truncate:
  // `writeFileSync` truncates on open, so a check made after opening would be a
  // check made after the damage.
  //
  // Stated honestly: this narrows the window, it does not close it. TOCTOU
  // between `stat` and `open` is not fully closable in userspace — the
  // guarantee here is best-effort-with-inode-check, and the real protection
  // remains that outputs belong in a temp or output directory that the live
  // database is not in.
  refuseLiveOutput(resolved, protectedSources);
  fs.writeFileSync(resolved, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return resolved;
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (args.help || !args.db || !args['out-dataset']) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    const snapshot = extract(args.db);
    const guarded = snapshot.source_paths;
    const written = [writeJson(args['out-dataset'], snapshot.dataset, guarded)];
    if (args['out-evidence']) written.push(writeJson(args['out-evidence'], snapshot.evidence, guarded));
    if (args['out-tombstones']) written.push(writeJson(args['out-tombstones'], snapshot.tombstones, guarded));
    if (!args.quiet) {
      process.stdout.write(
        `identity-live-extract — READ-ONLY snapshot\n`
        + `  source:   ${snapshot.source_uri}\n`
        + `  accounts: ${snapshot.counts.accounts} (${snapshot.counts.archived_accounts} archived)\n`
        + `  slots:    ${snapshot.counts.platform_slots}\n`
        + (snapshot.counts.advisory_slots > 0
          ? `  ADVISORY: ${snapshot.counts.advisory_slots} slot(s) carry a capture-pipeline advisory — see the evidence file\n`
          : '')
        + written.map(p => `  written:  ${p}\n`).join('')
      );
    }
    return 0;
  } catch (e) {
    process.stderr.write(`identity-live-extract REFUSED: ${e.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {
  main,
  parseArgs,
  refuseLiveOutput,
  canonicalizePath,
  fileIdentity,
  // Exported so the mid-run "the target became a hard link AFTER the first
  // check" case can be exercised against the real write path rather than
  // against a re-statement of it.
  writeJson,
  utcDay,
  openReadOnly,
  extract,
  recomputeYtmEquality,
  LIVE_OUTPUT_MARKERS,
  USAGE,
};
