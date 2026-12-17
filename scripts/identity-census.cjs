#!/usr/bin/env node
'use strict';
/* eslint-env node */

// ---------------------------------------------------------------------------
// Thin CLI over src/shared/identity-census.js (breakdown v1.3 §2.5 steps 4-7).
//
// This file is the ONLY place in the unit that touches the filesystem, and it
// does exactly two kinds of I/O:
//   READ  — the dataset the operator names, plus optional tombstones/install
//           map. Never the live app's userData directory (see §refuseLivePath).
//   WRITE — one file: the `--out` path. Nothing else, ever.
//
// It does not import electron, electron/store/**, or electron/v2/**. It cannot
// persist a mapping; §2.5 step 8 ("Persist mappings only after approval") is
// not this tool's job and there is no code path here that could do it.
//
// Usage:
//   node scripts/identity-census.cjs \
//     --dataset tests/fixtures/identity-census/accounts-dataset.json \
//     --org-id org-synthetic-alpha \
//     --install-id install-synthetic-aaaa-0001 \
//     [--install-map <path>] [--tombstones <path>] \
//     [--generated-at <iso8601>] [--dataset-label <text>] \
//     --out <path>
//
// Exit codes: 0 report written · 1 refusal/error (fail-closed) · 2 bad usage.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');

const census = require('../src/shared/identity-census');

const USAGE = `identity-census — local identity census + dry-run convergence proposal

  --dataset <path>        accounts.json-shaped dataset (REQUIRED)
  --org-id <id>           org scope for the census (REQUIRED)
  --out <path>            report destination; the only file written (REQUIRED)
  --install-id <id>       default device install_id for mapping rows
  --install-map <path>    JSON { default_install_id, by_account_id: {...} }
  --tombstones <path>     tombstones.json-shaped { accountIds: [...] }
  --capture-evidence <path>   per-slot capture evidence keyed "<accountId>::<platformKey>",
                              as emitted by scripts/identity-live-extract.cjs; drives the
                              §4.8 proof-obligation columns and the lift verdict
  --owner-affirmations <path> JSON { affirmations: [ { obligation, local_account_id,
                              platform_key, captured_id }, ... ] } — recorded owner answers.
                              Each answer is SCOPED: it discharges its gate only on the one
                              account + slot it names, and only while that slot's captured id
                              still matches byte-for-byte. An unscoped or partial entry (e.g.
                              a bare obligation string) is REFUSED by name, never read as a
                              blanket lift. Gates the census lists as non-dischargeable are
                              NOT satisfied by an entry here however precisely scoped; the
                              report says so.
  --generated-at <iso>    stamped verbatim; omit for a clock-free report
  --dataset-label <text>  free-text label recorded in the report
  --quiet                 suppress the human summary on stdout
`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const key = arg.slice(2);
    if (key === 'quiet') { out.quiet = true; continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`--${key} requires a value`);
    }
    out[key] = value;
    i += 1;
  }
  return out;
}

// Fail-closed guard. The unit is explicitly synthetic-only: reading the live
// Electron userData directory is out of scope, so the tool refuses paths that
// look like it rather than relying on the operator to remember.
const LIVE_DATA_MARKERS = [
  'Library/Application Support',
  'AppData/Roaming',
  '.config/Fanmetrics',
];

function refuseLivePath(label, target) {
  const resolved = path.resolve(target);
  const normalized = resolved.split(path.sep).join('/');
  for (const marker of LIVE_DATA_MARKERS) {
    if (normalized.includes(marker)) {
      throw new Error(
        `refusing to ${label} "${resolved}": it is inside a live application data directory. `
        + 'This tool is synthetic/dry-run only and never reads or writes live user data.'
      );
    }
  }
  return resolved;
}

function readJson(label, target) {
  const resolved = refuseLivePath(`read ${label} from`, target);
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n\n${USAGE}`);
    return 2;
  }

  if (args.help || !args.dataset || !args['org-id'] || !args.out) {
    process.stderr.write(USAGE);
    return 2;
  }

  try {
    const dataset = readJson('dataset', args.dataset);

    let installId = args['install-id'];
    let installIdByAccountId;
    if (args['install-map']) {
      const map = readJson('install map', args['install-map']);
      if (installId === undefined) installId = map.default_install_id;
      installIdByAccountId = map.by_account_id;
    }

    let tombstonedAccountIds;
    if (args.tombstones) {
      const tomb = readJson('tombstones', args.tombstones);
      tombstonedAccountIds = Array.isArray(tomb.accountIds) ? tomb.accountIds : [];
    }

    // §4.8 passthroughs. Both route through `readJson`, so both are covered by
    // the same `refuseLivePath` guard as every other read — the extractor
    // writes its evidence to a synthetic path, and this tool still refuses to
    // read anything out of a live application data directory.
    let captureEvidence;
    if (args['capture-evidence']) captureEvidence = readJson('capture evidence', args['capture-evidence']);

    // TERRA R1. The canonical key is `affirmations` and each entry is a SCOPED
    // owner answer; the census refuses anything it cannot bind to one account,
    // one slot and one captured id. The legacy `{ affirmed: ["<obligation>"] }`
    // key is still read and passed through UNCHANGED so that file fails loudly
    // in the census with `E_OWNER_AFFIRMATION_UNSCOPED` — dropping it here
    // instead would turn a recorded owner answer into a silent no-op, and
    // round 1's behavior of honoring it would lift every slot on the platform.
    let ownerAffirmations;
    if (args['owner-affirmations']) {
      const affirm = readJson('owner affirmations', args['owner-affirmations']);
      if (affirm && typeof affirm === 'object' && affirm.affirmations !== undefined) {
        ownerAffirmations = affirm.affirmations;
      } else if (affirm && typeof affirm === 'object' && affirm.affirmed !== undefined) {
        ownerAffirmations = affirm.affirmed;
      } else {
        throw new Error(
          `owner affirmations file "${args['owner-affirmations']}" must carry `
          + '{ affirmations: [ { obligation, local_account_id, platform_key, captured_id }, ... ] }'
        );
      }
    }

    const report = census.buildReport(dataset, {
      orgId: args['org-id'],
      installId,
      installIdByAccountId,
      tombstonedAccountIds,
      captureEvidence,
      ownerAffirmations,
      generatedAt: args['generated-at'],
      datasetLabel: args['dataset-label'] || args.dataset,
    });

    const outPath = refuseLivePath('write report to', args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, census.renderJsonReport(report), 'utf8');

    if (!args.quiet) {
      process.stdout.write(census.renderHumanSummary(report));
      process.stdout.write(`\nreport written: ${outPath}\n`);
    }
    return 0;
  } catch (e) {
    process.stderr.write(`identity-census REFUSED: ${e.message}\n`);
    if (e.detail) process.stderr.write(`${JSON.stringify(e.detail, null, 2)}\n`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { main, parseArgs, refuseLivePath, LIVE_DATA_MARKERS, USAGE };
