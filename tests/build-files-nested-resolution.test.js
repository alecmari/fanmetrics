'use strict';

// Guards finding E1: `build.files` in package.json excludes ~238 root-anchored
// node_modules names (e.g. chalk, ora, which) that are NOT needed at the top
// level of the production dependency tree — they exist in the packaged app
// only as NESTED copies under packages like node-llama-cpp/ipull, because the
// exclusion pattern `!node_modules/<name>/**` is root-anchored and does not
// touch `node_modules/<dep>/node_modules/<name>/**`.
//
// This is safe today, but silent: if npm ever flattens (hoists) one of these
// excluded names to the TOP-LEVEL node_modules while it stays on the
// exclusion list, electron-builder would ship a build missing that package,
// and `import('node-llama-cpp')` (or whichever dependency needs it) would
// throw at runtime with nothing catching it beforehand.
//
// This test parses the exclusion list straight from package.json, computes
// the real production dependency closure (dependencies + optionalDependencies,
// walked recursively, ignoring devDependencies) using the same node_modules
// resolution order Node itself uses (nearest node_modules first), and asserts
// that every excluded name is either absent from that closure, or resolves
// from a NESTED node_modules directory rather than the top-level one.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const ROOT_NODE_MODULES = path.join(ROOT, 'node_modules');
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// --- (a) parse the root-anchored exclusion names out of build.files -------

function getExclusionEntry(buildFiles) {
  const entry = buildFiles.find(
    (f) => f && typeof f === 'object' && f.from === 'node_modules' && Array.isArray(f.filter)
  );
  assert.ok(entry, 'expected a { from: "node_modules", filter: [...] } entry in build.files');
  return entry;
}

function parseExcludedNames(filterList) {
  // Root-anchored single-segment exclusions look like "!chalk/**" or
  // "!@scope/**". Generic glob exclusions ("!**/*.d.ts", "!node_modules/**",
  // the test-dir blob, etc.) are not package-name exclusions and are skipped.
  const names = [];
  for (const pattern of filterList) {
    const m = /^!([^!*][^/]*)\/\*\*$/.exec(pattern);
    if (!m) continue;
    if (m[1] === 'node_modules') continue;
    names.push(m[1]);
  }
  return names;
}

const exclusionEntry = getExclusionEntry(rootPkg.build.files);
const excludedNames = parseExcludedNames(exclusionEntry.filter);

// --- (b) production dependency closure + real nested-vs-root resolution ---

function resolvePackageDir(name, fromDir) {
  // Mirrors Node's own node_modules lookup order: nearest node_modules
  // first, then walk up through ancestor directories. This is exactly the
  // mechanism that would let a hoist silently "fix" resolution while the
  // build.files exclusion still strips the top-level copy.
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function prodDepNames(pkgJson) {
  return Object.keys(Object.assign({}, pkgJson.dependencies, pkgJson.optionalDependencies));
}

function buildProductionClosure() {
  // name -> Set of resolved node_modules directories that satisfy it,
  // anchored at whichever package actually required it.
  const closure = new Map();
  const visitedDirs = new Set();

  function visit(names, fromDir) {
    for (const name of names) {
      const dir = resolvePackageDir(name, fromDir);
      if (!dir) continue; // declared but not installed (e.g. platform-specific optional dep) — not our concern here
      if (!closure.has(name)) closure.set(name, new Set());
      closure.get(name).add(dir);
      if (visitedDirs.has(dir)) continue;
      visitedDirs.add(dir);
      let childPkg;
      try {
        childPkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      } catch (_) {
        continue;
      }
      visit(prodDepNames(childPkg), dir);
    }
  }

  visit(prodDepNames(rootPkg), ROOT);
  return closure;
}

test('build.files root-anchored exclusion list is non-trivial (sanity)', () => {
  assert.ok(
    excludedNames.length >= 15,
    `expected a substantial exclusion list, parsed only ${excludedNames.length}`
  );
});

test('every root-anchored excluded name is either absent from prod deps or reachable only via a nested node_modules copy', () => {
  const closure = buildProductionClosure();
  const violations = [];
  let absentCount = 0;
  let nestedCount = 0;

  for (const name of excludedNames) {
    const dirs = closure.get(name);
    if (!dirs || dirs.size === 0) {
      absentCount += 1;
      continue;
    }
    let hasNested = false;
    for (const dir of dirs) {
      const parentNodeModules = path.dirname(dir);
      if (parentNodeModules === ROOT_NODE_MODULES) {
        // Hoisted to the TOP level while still on the root-anchored
        // exclusion list — this is the exact fragility finding E1 warns
        // about: electron-builder would strip this copy from the package.
        violations.push(
          `"${name}" resolves at the TOP-LEVEL node_modules (${path.relative(ROOT, dir)}) ` +
            `but is excluded by a root-anchored "!${name}/**" pattern in package.json build.files. ` +
            `If this package was hoisted by npm, the packaged app will be missing it.`
        );
      } else {
        hasNested = true;
      }
    }
    if (hasNested) nestedCount += 1;
  }

  assert.deepEqual(
    violations,
    [],
    `found ${violations.length} excluded name(s) hoisted to the top-level node_modules:\n` +
      violations.join('\n')
  );

  // Sanity: this test should actually be exercising real coverage, not
  // vacuously passing because the closure walk found nothing.
  assert.ok(
    absentCount + nestedCount === excludedNames.length,
    'every excluded name must be classified as either absent or nested'
  );
  assert.ok(
    nestedCount > 0,
    'expected at least one excluded name to be satisfied via a nested node_modules copy (e.g. chalk under node-llama-cpp/ipull) — ' +
      'if this is 0, the production dependency walk may no longer be reaching node-llama-cpp/ipull and this test is not covering the real risk'
  );
});
