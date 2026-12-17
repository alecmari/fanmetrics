'use strict';

/**
 * r19-c-gate.test.js — the safety gate for the 1.9 capture rebuild (Plan C).
 *
 * Every later Plan C task must keep this file green. It holds:
 *   - the two frozen files (contract.js, tos-guard.js) byte for byte;
 *   - the observer's command surface: Network.enable + Network.getResponseBody
 *     and nothing that acts on a page;
 *   - the site / role / request-pattern lists and the pitching poll interval;
 *   - the call sites under electron/capture that touch a site's page;
 *   - for every platform, the payload a recorded capture builds and the rows
 *     it imports, exactly as on the 1.8.3 base commit.
 *
 * The baselines (tests/fixtures/r19-baseline/baseline-1.8.3*.json) were
 * written ONCE, on the base commit, with:
 *   R19_WRITE_BASELINE=1 sh scripts/test-isolated.sh tests/r19-c-gate.test.js
 * They are never regenerated. A task that must change one says so, with the
 * old and new value, in its commit body.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The replay helper installs the electron stub; require it first.
const {
  replayRun, importReplay, BASELINE_PATH, BASELINE_PAYLOADS_PATH,
} = require('./helpers/capture-replay-run.js');
const { PLATFORMS } = require('./helpers/capture-replay-fixtures.js');
const { grepRepo } = require('./helpers/grep-repo.js');
const { SPECS } = require('../electron/internal-tier/observer/checklist-spec.js');
const { SHAPERS } = require('../electron/capture/shapers/index.js');

const ROOT = path.join(__dirname, '..');
const BASELINE_FILE = BASELINE_PATH;
const PAYLOADS_FILE = BASELINE_PAYLOADS_PATH;

// ── Helpers ─────────────────────────────────────────────────────────────────

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function sha256(rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
}

/** Every `platform:role` the checklist SPECS declare, sorted. */
function specRoleList() {
  const out = [];
  for (const [platform, spec] of Object.entries(SPECS)) {
    for (const item of (spec && spec.items) || []) out.push(`${platform}:${item.role}`);
  }
  return out.sort();
}

/**
 * Every shaper's matchers as strings, sorted. A matcher is an object
 * `{ id, test }` (String() of it would only say "[object Object]"), so it is
 * written as `platform:id:<source of test>` with runs of whitespace collapsed;
 * a bare RegExp or string matcher is written as `platform:String(matcher)`.
 */
function matcherString(m) {
  if (m && typeof m === 'object' && !(m instanceof RegExp)) {
    return `${m.id}:${String(m.test).replace(/\s+/g, ' ')}`;
  }
  return String(m).replace(/\s+/g, ' ');
}
function shaperMatcherList() {
  const out = [];
  for (const [platform, shaper] of Object.entries(SHAPERS)) {
    for (const m of shaper.matchers || []) out.push(`${platform}:${matcherString(m)}`);
  }
  return out.sort();
}

/** The number assigned to DOM_POLL_MS in capture-host.js. */
function domPollMs() {
  const m = read('electron/capture/capture-host.js').match(/\bconst\s+DOM_POLL_MS\s*=\s*(\d+)\s*;/);
  return m ? Number(m[1]) : null;
}

/**
 * Every call under electron/capture that can touch a site's page, one entry per
 * occurrence (duplicates kept), as `file:word`, sorted. No line numbers, so an
 * unrelated edit does not move it.
 */
const PAGE_CALL_WORDS = 'executeJavaScript|insertCSS|sendInputEvent|loadURL|setPreloads';
function pageCallSites() {
  const out = [];
  for (const hit of grepRepo(new RegExp(PAGE_CALL_WORDS), ['electron/capture'], ['.js', '.html'])) {
    const sep = hit.lastIndexOf(':');
    const file = hit.slice(0, sep);
    const line = read(file).split('\n')[Number(hit.slice(sep + 1)) - 1];
    for (const m of line.matchAll(new RegExp(PAGE_CALL_WORDS, 'g'))) out.push(`${file}:${m[0]}`);
  }
  return out.sort();
}

/** The payload a full replay builds, as it would round-trip through JSON. */
function replayPayload(platform) {
  return JSON.parse(JSON.stringify(replayRun(platform).payload));
}

// ── Baseline (written once, on the base commit) ─────────────────────────────

if (process.env.R19_WRITE_BASELINE === '1') {
  const rowCounts = {};
  const payloads = {};
  for (const platform of PLATFORMS) {
    rowCounts[platform] = importReplay(platform).rowCounts;
    payloads[platform] = replayPayload(platform);
  }
  const baseline = {
    roles: specRoleList(),
    matchers: shaperMatcherList(),
    rowCounts,
    pageCallSites: pageCallSites(),
  };
  fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(baseline, null, 2)}\n`);
  fs.writeFileSync(PAYLOADS_FILE, `${JSON.stringify(payloads, null, 2)}\n`);
}

const BASELINE = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
const BASELINE_PAYLOADS = JSON.parse(fs.readFileSync(PAYLOADS_FILE, 'utf8'));

// ── The gate ────────────────────────────────────────────────────────────────

test('the two frozen files are byte-identical to the base commit', () => {
  assert.equal(sha256('electron/capture/contract.js'), '16bcb8fc559234a27b14370844cf566cc04f5e1739172442115106fb73164cce');
  assert.equal(sha256('electron/tos-guard.js'), 'db9c5a62c8c9f9b25be830a4e050e9cd63b4d8676021af8ef49477a3fa853747');
});

test('the observer sends exactly two commands, both reads', () => {
  const sent = [...read('electron/capture/cdp-observer.js').matchAll(/sendCommand\(\s*'([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(sent, ['Network.enable', 'Network.getResponseBody']);
});

test('nothing under electron/capture calls a domain that acts on the page', () => {
  assert.deepEqual(grepRepo(/sendCommand\(\s*'(Page|Runtime|Input|DOM|Emulation|Fetch)\./, ['electron/capture'], ['.js']), []);
});

test('no site, role or request pattern was added', () => {
  assert.deepEqual(specRoleList(), BASELINE.roles);
  assert.deepEqual(shaperMatcherList(), BASELINE.matchers);
  assert.equal(domPollMs(), 3000);
});

test('no call that touches a site\'s page was added or moved between files', () => {
  assert.deepEqual(pageCallSites(), BASELINE.pageCallSites);
});

for (const platform of PLATFORMS) {
  test(`${platform}: a recorded capture builds the same payload as 1.8.3`, () => {
    // Plan C Task 2 (C12) adds one key, `quality` (the run's own record of
    // which parts it got; stored on the ledger row, ignored by the import's
    // hash). It is not captured data, so it is left out here; every other key
    // must still equal the 1.8.3 payload. The baseline itself is unchanged.
    const { quality, ...captured } = replayPayload(platform);
    assert.ok(quality === null || (quality && quality.v === 1), 'the payload carries a run quality record');
    assert.deepEqual(captured, BASELINE_PAYLOADS[platform]);
  });

  // submithub's baseline is {} ON PURPOSE: its recorded HTTP corpus holds no
  // pitch data (SubmitHub moves it over a WebSocket; see the corpus README),
  // so the payload has no submissions and the preview refuses it as an empty
  // harvest. That is 1.8.3's behaviour, accepted as such. Do not "fix" it.
  test(`${platform}: a recorded capture imports the same rows as 1.8.3`, async () => {
    assert.deepEqual((await importReplay(platform)).rowCounts, BASELINE.rowCounts[platform]);
  });
}
