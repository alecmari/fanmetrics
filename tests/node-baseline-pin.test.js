'use strict';

// Single machine-checkable source of truth for the certified Node toolchain
// (breakdown v1.3 Stage 1.4-S1: "install the same Node 24 release and npm
// version on each machine"). The expected release is hardcoded here on purpose
// so drift in ANY source — .nvmrc, package.json engines, or a workflow — goes
// red instead of silently agreeing with itself.
//
// Three properties this file has to actually PROVE, not merely gesture at:
//   1. Every version string is a STRICT semantic version. Number.parseInt() is
//      not a semver parser — it reads "24x.0.0" as 24 — so a numeric-prefix
//      typo must not sail past a ">= 24" floor check.
//   2. The engines ranges ADMIT the certified line and nothing else. A range is
//      not pinned just because it opens with the right ">=": ">=24.18.1 <25 ||
//      >=1" opens with it too, and admits Node 20.
//   3. A workflow's node-version is an INPUT to actions/setup-node. The literal
//      merely appearing somewhere in the YAML proves nothing — parked under
//      "env:" it is inert and the job silently runs the runner's default Node.
//
// ---------------------------------------------------------------------------
// Why the workflow checks PARSE instead of SCAN
// ---------------------------------------------------------------------------
//
// A raw-text scanner can only see the spelling it was written for. The earlier
// version of this file keyed off `^\s*uses:` and `^\s*node-version:` — i.e. it
// assumed unquoted, block-style mapping keys. A step written with quoted keys
// (`"uses": actions/setup-node@v4` + `"with": { "node-version": "23.9.9" }`),
// in flow style, or reached through a YAML anchor/alias was invisible to every
// guard here while js-yaml — and therefore GitHub Actions — parsed it as a
// real setup-node step that replaces the certified runtime. That evasion is a
// CLASS, not a spelling, so patching the regex only moves the hole. The
// workflow guards below parse each file with the repo's js-yaml and assert on
// the PARSED STRUCTURE: every `jobs.*.steps[*]` whose `uses` resolves to
// `actions/setup-node` is enumerated, however it was written.
//
// RESIDUAL LIMITS of the guarantee — stated up front so it is scoped
// best-effort rather than assumed total. These guards prove things about the
// static, literal contents of the files in WORKFLOW_FILES. They do NOT prove:
//
//   L1. Dynamic values. `node-version: ${{ matrix.node }}` / `${{ vars.X }}` /
//       `${{ inputs.X }}` cannot be resolved here. Such a value fails the
//       strict-semver assertion (fail-closed — an expression can never be
//       ACCEPTED), but the guard cannot tell you which Node the job would in
//       fact install.
//   L2. Node installed by anything other than actions/setup-node: a composite
//       or local action (`uses: ./.github/actions/...`), a third-party action
//       that bundles a Node install, a `run:` step invoking nvm/asdf/volta/apt,
//       a `container:` image shipping its own Node, or a self-hosted runner's
//       preinstalled Node.
//   L3. Node used by a CALLED reusable workflow (`jobs.<id>.uses: ...`), whose
//       steps live in another file. The non-vacuity assertion below (at least
//       one setup-node step per guarded file) is what stops a job from being
//       quietly moved out of this guard's reach without going red.
//   L4. Anything outside WORKFLOW_FILES. A newly added workflow is unguarded
//       until it is listed there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const REPO_ROOT = path.join(__dirname, '..');
const EXPECTED_NODE_VERSION = '24.18.1';
const EXPECTED_NPM_VERSION = '11.16.0';

const WORKFLOW_FILES = [
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml'
];

// Strict x.y.z: three dot-separated numeric parts, no leading zeros, and
// nothing else — no prefixes, suffixes, ranges or wildcards.
const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function readNvmrcVersion() {
  return readRepoFile('.nvmrc').trim();
}

function readPackageJson() {
  return JSON.parse(readRepoFile('package.json'));
}

function parseStrictSemver(value, what) {
  assert.equal(typeof value, 'string', `${what} must be a string`);
  const match = STRICT_SEMVER.exec(value.trim());
  assert.ok(match, `${what} ("${value}") is not a strict x.y.z semantic version`);
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

// An engines range for a pinned toolchain has exactly one shape: floor at the
// certified release, ceiling at the next major. Anything else — a union ("||"),
// a wildcard ("*"), a missing upper bound — re-admits releases the project has
// never certified against, which is precisely the drift this file exists to
// catch.
function assertMajorLineRange(range, expectedFloor, what) {
  assert.equal(typeof range, 'string', `${what} must be a string`);
  const trimmed = range.trim();
  assert.ok(trimmed.length > 0, `${what} must not be empty`);
  assert.ok(
    !trimmed.includes('||'),
    `${what} ("${range}") must not union another range — a union re-admits uncertified releases`
  );

  const comparators = trimmed.split(/\s+/);
  assert.equal(
    comparators.length,
    2,
    `${what} ("${range}") must be exactly ">=<floor> <<next-major>"`
  );

  const lower = /^>=(.+)$/.exec(comparators[0]);
  assert.ok(lower, `${what} ("${range}") must open with ">=<floor>"`);
  assert.equal(lower[1], expectedFloor, `${what} floor must be exactly ${expectedFloor}`);
  const floor = parseStrictSemver(lower[1], `${what} floor`);

  const upper = /^<(\d+)(?:\.0\.0)?$/.exec(comparators[1]);
  assert.ok(upper, `${what} ("${range}") must cap the certified line with "<<next-major>"`);
  assert.equal(
    Number(upper[1]),
    floor.major + 1,
    `${what} ("${range}") must cap at major ${floor.major + 1}`
  );
}

function isPlainMapping(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// `actions/setup-node`, however the ref was written: quoted or bare, with or
// without a version suffix, in any case. Anything else (a local action, a
// fork, a lookalike) is deliberately NOT treated as a setup-node step — see
// residual limit L2.
function isSetupNodeRef(uses) {
  if (typeof uses !== 'string') return false;
  const ref = uses.trim().toLowerCase();
  return ref === 'actions/setup-node' || ref.startsWith('actions/setup-node@');
}

function parseWorkflow(relPath) {
  const doc = yaml.load(readRepoFile(relPath));
  assert.ok(isPlainMapping(doc), `${relPath} must parse as a YAML mapping`);
  return doc;
}

// Every setup-node step across every job of the parsed document. Quoting, flow
// style and anchors/aliases are all resolved by the parser before this runs, so
// the enumeration cannot be dodged by respelling the step.
function findSetupNodeSteps(doc, relPath) {
  assert.ok(isPlainMapping(doc.jobs), `${relPath} must declare a "jobs:" mapping`);

  const steps = [];
  for (const [jobId, job] of Object.entries(doc.jobs)) {
    if (!isPlainMapping(job) || !Array.isArray(job.steps)) continue;
    job.steps.forEach((step, index) => {
      if (!isPlainMapping(step) || !isSetupNodeRef(step.uses)) return;
      steps.push({ where: `${relPath} jobs.${jobId}.steps[${index}]`, step });
    });
  }

  return steps;
}

// YAML resolves an unquoted `24` to the NUMBER 24 and a bare `node-version:`
// to null. Normalise to a string so a non-string scalar fails the strict-semver
// assertion instead of throwing or vanishing from the check.
function scalarToString(value) {
  return typeof value === 'string' ? value : String(value);
}

// Every mapping ANYWHERE in the document that owns a `node-version` key.
// Identity (not a count) is what the caller compares against the setup-node
// `with:` mappings, so a `with:` block reached through a YAML alias is
// recognised as the same mapping rather than double-counted, and a recursive
// anchor cannot loop.
function findNodeVersionOwners(node, seen = new Set(), owners = []) {
  if (!node || typeof node !== 'object') return owners;
  if (seen.has(node)) return owners;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) findNodeVersionOwners(item, seen, owners);
    return owners;
  }

  if (Object.prototype.hasOwnProperty.call(node, 'node-version')) owners.push(node);
  for (const value of Object.values(node)) findNodeVersionOwners(value, seen, owners);
  return owners;
}

test('.nvmrc pins the exact certified Node release', () => {
  const nvmrc = readNvmrcVersion();
  parseStrictSemver(nvmrc, '.nvmrc');
  assert.equal(nvmrc, EXPECTED_NODE_VERSION, `.nvmrc must pin ${EXPECTED_NODE_VERSION} exactly`);
});

test('package.json engines.node admits the certified Node line and nothing else', () => {
  const pkg = readPackageJson();
  const engines = pkg.engines || {};
  assert.ok(
    typeof engines.node === 'string' && engines.node.trim().length > 0,
    'package.json must declare engines.node'
  );

  // Checked twice on purpose: once against .nvmrc (the two sources must agree)
  // and once against the hardcoded expectation (so they cannot drift together).
  assertMajorLineRange(engines.node, readNvmrcVersion(), 'package.json engines.node');
  assertMajorLineRange(engines.node, EXPECTED_NODE_VERSION, 'package.json engines.node');
});

test('package.json engines.npm admits the certified npm line and nothing else', () => {
  const pkg = readPackageJson();
  const engines = pkg.engines || {};
  assert.ok(
    typeof engines.npm === 'string' && engines.npm.trim().length > 0,
    'package.json must declare engines.npm so the npm version is pinned too'
  );

  assertMajorLineRange(engines.npm, EXPECTED_NPM_VERSION, 'package.json engines.npm');
});

for (const workflowFile of WORKFLOW_FILES) {
  test(`${workflowFile} passes the .nvmrc version to actions/setup-node`, () => {
    const expected = readNvmrcVersion();
    const doc = parseWorkflow(workflowFile);
    const steps = findSetupNodeSteps(doc, workflowFile);

    // Non-vacuity: a guarded workflow that installs no Node at all would pass
    // every loop below by iterating zero times.
    assert.ok(
      steps.length > 0,
      `${workflowFile} must use actions/setup-node to install the certified toolchain`
    );

    const guardedWith = new Set();
    for (const { where, step } of steps) {
      assert.ok(
        isPlainMapping(step.with),
        `${where} — the actions/setup-node step has no "with:" mapping, so it receives no node-version input`
      );
      guardedWith.add(step.with);

      assert.ok(
        Object.prototype.hasOwnProperty.call(step.with, 'node-version'),
        `${where} — actions/setup-node must receive a node-version input`
      );

      const pin = scalarToString(step.with['node-version']);
      parseStrictSemver(pin, `${where} node-version`);
      assert.equal(
        pin,
        expected,
        `${workflowFile} pins node-version "${pin}" but .nvmrc says "${expected}"`
      );
      assert.equal(
        pin,
        EXPECTED_NODE_VERSION,
        `${workflowFile} must pin node-version ${EXPECTED_NODE_VERSION}`
      );
    }

    // No node-version key may live anywhere else in the document: a stray one
    // is either dead config (e.g. parked under `env:`, where it is inert) or a
    // second, disagreeing pin. Compared by identity against the setup-node
    // `with:` mappings above, so an alias to a guarded block is not a stray.
    for (const owner of findNodeVersionOwners(doc)) {
      assert.ok(
        guardedWith.has(owner),
        `${workflowFile} declares node-version ("${scalarToString(
          owner['node-version']
        )}") outside an actions/setup-node "with:" mapping, where it has no effect`
      );
    }
  });
}
