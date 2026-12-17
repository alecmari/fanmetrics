'use strict';

// PERF DEFECT (1.5.2 unit 3.1) — build/prune-package-cruft.js is the
// electron-builder `afterPack` hook that prunes per-package cruft
// (TypeScript declarations, source maps, foreign-platform binaries,
// development directories) from the UNPACKED
// `app.asar.unpacked/node_modules` tree, off a small fail-safe manifest.
// It is the sibling of build/prune-arch-mismatch.js and follows the same
// house pattern: frozen manifest, pure planner (`_planCruftPrune`),
// fs-injectable executor (`_executeCruftPrune`), lstat-based sizer
// (`_sizeOfPath`).
//
// These tests exercise the pure/injectable seams without ever invoking
// electron-builder or touching a real .app bundle, against a FAKE
// in-memory directory tree (an injectable fsImpl).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const cruft = require('../build/prune-package-cruft.js');

// ---------------------------------------------------------------------------
// Fake in-memory filesystem — flat map of absolute path -> a node describing
// a "file" ({ size }), "dir" ({ children: [names] }), or "symlink" ({ size }).
// Implements just the fs surface _planCruftPrune/_executeCruftPrune/_sizeOfPath
// use: existsSync, lstatSync, readdirSync, rmSync.
// ---------------------------------------------------------------------------
function makeFakeFs(tree) {
  const removedPaths = [];
  return {
    _tree: tree,
    removedPaths,
    existsSync(p) {
      return Object.prototype.hasOwnProperty.call(tree, p);
    },
    lstatSync(p) {
      const node = tree[p];
      if (!node) {
        const err = new Error(`ENOENT: no such file or directory, lstat '${p}'`);
        err.code = 'ENOENT';
        throw err;
      }
      return {
        isFile: () => node.type === 'file',
        isDirectory: () => node.type === 'dir',
        isSymbolicLink: () => node.type === 'symlink',
        size: node.type === 'dir' ? 0 : node.size || 0,
      };
    },
    readdirSync(p) {
      const node = tree[p];
      if (!node || node.type !== 'dir') {
        const err = new Error(`ENOTDIR: not a directory, scandir '${p}'`);
        err.code = 'ENOTDIR';
        throw err;
      }
      return node.children;
    },
    rmSync(p) {
      const prefix = p + path.sep;
      for (const key of Object.keys(tree)) {
        if (key === p || key.startsWith(prefix)) delete tree[key];
      }
      removedPaths.push(p);
    },
  };
}

const ROOT = '/fake/App.app/Contents/Resources/app.asar.unpacked/node_modules';

/**
 * Builds a representative fake node_modules tree exercising every manifest
 * category plus deliberate non-matches, so a single tree can back several
 * assertions:
 *
 *   pkg-a/index.js               kept   — ordinary runtime file
 *   pkg-a/index.d.ts             pruned — typescript-declarations
 *   pkg-a/index.d.mts            pruned — typescript-declarations
 *   pkg-a/index.js.map           pruned — source-maps
 *   pkg-a/style.css.map          pruned — source-maps
 *   pkg-a/tool.exe               pruned — foreign-platform-binaries
 *   pkg-a/debug.pdb              pruned — foreign-platform-binaries
 *   pkg-a/lib.dll                pruned — foreign-platform-binaries
 *   pkg-a/signer.keychain        pruned — foreign-platform-binaries
 *   pkg-a/types.ts               kept   — .ts SOURCE is deliberately spared
 *   pkg-a/test/unit.js           pruned as a unit — development-directories
 *   pkg-a/__tests__/a.js         pruned as a unit — development-directories
 *   pkg-a/fixtures/f.json        pruned as a unit — development-directories
 *   pkg-a/.github/workflows.yml  pruned as a unit — development-directories
 *   pkg-a/lib/nested.d.ts        pruned — declaration nested inside a KEPT dir
 *   pkg-a/lib/real.js            kept
 *   pkg-a/link-to-elsewhere      symlink — never descended, never matched
 */
function buildTree() {
  const pkgA = path.join(ROOT, 'pkg-a');
  const testDir = path.join(pkgA, 'test');
  const testsDir = path.join(pkgA, '__tests__');
  const fixturesDir = path.join(pkgA, 'fixtures');
  const githubDir = path.join(pkgA, '.github');
  const libDir = path.join(pkgA, 'lib');

  return {
    [ROOT]: { type: 'dir', children: ['pkg-a'] },
    [pkgA]: {
      type: 'dir',
      children: [
        'index.js', 'index.d.ts', 'index.d.mts', 'index.js.map', 'style.css.map',
        'tool.exe', 'debug.pdb', 'lib.dll', 'signer.keychain', 'types.ts',
        'test', '__tests__', 'fixtures', '.github', 'lib', 'link-to-elsewhere',
      ],
    },
    [path.join(pkgA, 'index.js')]: { type: 'file', size: 100 },
    [path.join(pkgA, 'index.d.ts')]: { type: 'file', size: 10 },
    [path.join(pkgA, 'index.d.mts')]: { type: 'file', size: 10 },
    [path.join(pkgA, 'index.js.map')]: { type: 'file', size: 500 },
    [path.join(pkgA, 'style.css.map')]: { type: 'file', size: 300 },
    [path.join(pkgA, 'tool.exe')]: { type: 'file', size: 2000 },
    [path.join(pkgA, 'debug.pdb')]: { type: 'file', size: 4000 },
    [path.join(pkgA, 'lib.dll')]: { type: 'file', size: 3000 },
    [path.join(pkgA, 'signer.keychain')]: { type: 'file', size: 50 },
    [path.join(pkgA, 'types.ts')]: { type: 'file', size: 25 },
    [testDir]: { type: 'dir', children: ['unit.js'] },
    [path.join(testDir, 'unit.js')]: { type: 'file', size: 60 },
    [testsDir]: { type: 'dir', children: ['a.js'] },
    [path.join(testsDir, 'a.js')]: { type: 'file', size: 61 },
    [fixturesDir]: { type: 'dir', children: ['f.json'] },
    [path.join(fixturesDir, 'f.json')]: { type: 'file', size: 12 },
    [githubDir]: { type: 'dir', children: ['workflows.yml'] },
    [path.join(githubDir, 'workflows.yml')]: { type: 'file', size: 9 },
    [libDir]: { type: 'dir', children: ['nested.d.ts', 'real.js'] },
    [path.join(libDir, 'nested.d.ts')]: { type: 'file', size: 15 },
    [path.join(libDir, 'real.js')]: { type: 'file', size: 200 },
    [path.join(pkgA, 'link-to-elsewhere')]: { type: 'symlink', size: 8 },
  };
}

function relPathsByRule(plan) {
  const out = {};
  for (const hit of plan) {
    (out[hit.rule] = out[hit.rule] || []).push(hit.relPath);
  }
  for (const key of Object.keys(out)) out[key].sort();
  return out;
}

// ---------------------------------------------------------------------------
// _planCruftPrune — matches exactly the manifest's cruft categories
// ---------------------------------------------------------------------------

test('_planCruftPrune: matches every manifest category and nothing else', () => {
  const fsImpl = makeFakeFs(buildTree());
  const plan = cruft._planCruftPrune(fsImpl, ROOT);

  const byRule = relPathsByRule(plan);
  const pkgA = 'pkg-a';

  assert.deepStrictEqual(byRule['typescript-declarations'].sort(), [
    path.join(pkgA, 'index.d.mts'),
    path.join(pkgA, 'index.d.ts'),
    path.join(pkgA, 'lib', 'nested.d.ts'),
  ].sort());

  assert.deepStrictEqual(byRule['source-maps'].sort(), [
    path.join(pkgA, 'index.js.map'),
    path.join(pkgA, 'style.css.map'),
  ].sort());

  assert.deepStrictEqual(byRule['foreign-platform-binaries'].sort(), [
    path.join(pkgA, 'debug.pdb'),
    path.join(pkgA, 'lib.dll'),
    path.join(pkgA, 'signer.keychain'),
    path.join(pkgA, 'tool.exe'),
  ].sort());

  assert.deepStrictEqual(byRule['development-directories'].sort(), [
    path.join(pkgA, '.github'),
    path.join(pkgA, '__tests__'),
    path.join(pkgA, 'fixtures'),
    path.join(pkgA, 'test'),
  ].sort());

  // Nothing else was matched: total hit count equals the sum of the
  // categories above (no stray/duplicate hits, no false positives on
  // index.js, types.ts, lib/real.js, or the symlink).
  const expectedTotal =
    byRule['typescript-declarations'].length +
    byRule['source-maps'].length +
    byRule['foreign-platform-binaries'].length +
    byRule['development-directories'].length;
  assert.strictEqual(plan.length, expectedTotal);

  const relPaths = plan.map((h) => h.relPath);
  assert.ok(!relPaths.includes(path.join(pkgA, 'index.js')), 'runtime .js must survive');
  assert.ok(!relPaths.includes(path.join(pkgA, 'types.ts')), '.ts SOURCE must survive (only .d.ts is pruned)');
  assert.ok(!relPaths.includes(path.join(pkgA, 'lib', 'real.js')), 'kept dir contents must survive');
  assert.ok(!relPaths.includes(path.join(pkgA, 'link-to-elsewhere')), 'symlink must never be matched');
});

test('_planCruftPrune: a dev-directory hit is recorded once and NOT descended (no double-count of nested content)', () => {
  const fsImpl = makeFakeFs(buildTree());
  const plan = cruft._planCruftPrune(fsImpl, ROOT);
  const testHits = plan.filter((h) => h.relPath === path.join('pkg-a', 'test'));
  assert.strictEqual(testHits.length, 1);
  assert.strictEqual(testHits[0].isDir, true);
  // unit.js inside test/ never appears as its own hit.
  assert.ok(!plan.some((h) => h.relPath === path.join('pkg-a', 'test', 'unit.js')));
});

// ---------------------------------------------------------------------------
// empty / missing target dir is a no-op
// ---------------------------------------------------------------------------

test('_planCruftPrune: missing root directory is a no-op', () => {
  const fsImpl = makeFakeFs({}); // ROOT not present at all
  const plan = cruft._planCruftPrune(fsImpl, ROOT);
  assert.deepStrictEqual(plan, []);
});

test('_planCruftPrune: empty root directory is a no-op', () => {
  const fsImpl = makeFakeFs({ [ROOT]: { type: 'dir', children: [] } });
  const plan = cruft._planCruftPrune(fsImpl, ROOT);
  assert.deepStrictEqual(plan, []);
});

test('_executeCruftPrune: an empty plan removes nothing', () => {
  const fsImpl = makeFakeFs({ [ROOT]: { type: 'dir', children: [] } });
  const result = cruft._executeCruftPrune({ plan: [], fsImpl });
  assert.strictEqual(result.totalFiles, 0);
  assert.strictEqual(result.totalBytes, 0);
  assert.strictEqual(result.failed, 0);
  assert.strictEqual(result.byRule.size, 0);
});

// ---------------------------------------------------------------------------
// _executeCruftPrune — removes exactly the planned entries
// ---------------------------------------------------------------------------

test('_executeCruftPrune: removes exactly the planned entries, leaves everything else untouched', () => {
  const tree = buildTree();
  const fsImpl = makeFakeFs(tree);
  const plan = cruft._planCruftPrune(fsImpl, ROOT);

  const result = cruft._executeCruftPrune({ plan, fsImpl });

  assert.strictEqual(result.failed, 0);
  assert.strictEqual(result.totalFiles, plan.length);
  assert.strictEqual(fsImpl.removedPaths.length, plan.length);
  assert.deepStrictEqual(new Set(fsImpl.removedPaths), new Set(plan.map((h) => h.absPath)));

  // Everything planned is gone from the fake fs.
  for (const hit of plan) {
    assert.strictEqual(fsImpl.existsSync(hit.absPath), false, `${hit.relPath} should have been removed`);
  }

  // Survivors remain exactly.
  const pkgA = path.join(ROOT, 'pkg-a');
  assert.strictEqual(fsImpl.existsSync(path.join(pkgA, 'index.js')), true);
  assert.strictEqual(fsImpl.existsSync(path.join(pkgA, 'types.ts')), true);
  assert.strictEqual(fsImpl.existsSync(path.join(pkgA, 'lib', 'real.js')), true);
  assert.strictEqual(fsImpl.existsSync(path.join(pkgA, 'link-to-elsewhere')), true);

  // byRule totals match category counts and byte sums.
  const declHits = plan.filter((h) => h.rule === 'typescript-declarations');
  assert.strictEqual(result.byRule.get('typescript-declarations').files, declHits.length);
});

// ---------------------------------------------------------------------------
// per-entry failure is fail-safe: one unremovable entry doesn't abort the rest
// ---------------------------------------------------------------------------

test('_executeCruftPrune: one unremovable entry does not abort the rest (fail-safe, counted)', () => {
  const tree = buildTree();
  const fsImpl = makeFakeFs(tree);
  const plan = cruft._planCruftPrune(fsImpl, ROOT);

  const badHit = plan.find((h) => h.relPath === path.join('pkg-a', 'test'));
  assert.ok(badHit, 'fixture must include the test/ dev-directory hit');

  const realRmSync = fsImpl.rmSync.bind(fsImpl);
  fsImpl.rmSync = (p) => {
    if (p === badHit.absPath) {
      throw new Error('simulated EPERM');
    }
    return realRmSync(p);
  };

  assert.doesNotThrow(() => {
    const result = cruft._executeCruftPrune({ plan, fsImpl });
    assert.strictEqual(result.failed, 1);
    // Every other planned entry still got removed despite the one failure.
    assert.strictEqual(result.totalFiles, plan.length - 1);
  });

  // The failed entry's tree is left in place (removal never happened).
  assert.strictEqual(fsImpl.existsSync(badHit.absPath), true);
  assert.strictEqual(fsImpl.existsSync(path.join(badHit.absPath, 'unit.js')), true);

  // Every other planned entry is gone.
  for (const hit of plan) {
    if (hit.absPath === badHit.absPath) continue;
    assert.strictEqual(fsImpl.existsSync(hit.absPath), false);
  }
});

// ---------------------------------------------------------------------------
// symlinks: lstat-based sizing, never followed, never deleted through a link
// ---------------------------------------------------------------------------

test('_sizeOfPath: a symlink contributes only its own (lstat) size, not a followed target — no double-count', () => {
  // Mirrors a versioned dylib symlink chain: only the real file is a "file",
  // the two links point at it, and only their own tiny lstat size counts.
  const dir = '/fake/dir';
  const real = path.join(dir, 'libfoo.0.10.0.dylib');
  const mid = path.join(dir, 'libfoo.0.dylib');
  const top = path.join(dir, 'libfoo.dylib');
  const tree = {
    [dir]: { type: 'dir', children: ['libfoo.0.10.0.dylib', 'libfoo.0.dylib', 'libfoo.dylib'] },
    [real]: { type: 'file', size: 3_000_000 },
    [mid]: { type: 'symlink', size: 12 },
    [top]: { type: 'symlink', size: 8 },
  };
  const fsImpl = makeFakeFs(tree);

  const total = cruft._sizeOfPath(fsImpl, dir);
  // Real file's 3,000,000 bytes plus each symlink's own tiny size — never the
  // target's size counted again per link (which would be 9,000,020).
  assert.strictEqual(total, 3_000_000 + 12 + 8);
});

test('_planCruftPrune / _executeCruftPrune: a matching name reachable only through a symlink is never planned or deleted through the link', () => {
  // "test" here is itself a symlink (not a real directory) — a naive walk
  // that didn't check isSymbolicLink() first would treat it as a
  // development-directory hit and rm -rf through the link.
  const dir = path.join(ROOT, 'pkg-b');
  const linkedTest = path.join(dir, 'test');
  const tree = {
    [ROOT]: { type: 'dir', children: ['pkg-b'] },
    [dir]: { type: 'dir', children: ['test', 'index.js'] },
    [linkedTest]: { type: 'symlink', size: 5 },
    [path.join(dir, 'index.js')]: { type: 'file', size: 100 },
  };
  const fsImpl = makeFakeFs(tree);

  const plan = cruft._planCruftPrune(fsImpl, ROOT);
  assert.deepStrictEqual(plan, []);

  const result = cruft._executeCruftPrune({ plan, fsImpl });
  assert.strictEqual(result.totalFiles, 0);
  assert.strictEqual(fsImpl.existsSync(linkedTest), true, 'the symlink itself must survive — never deleted');
});

// ---------------------------------------------------------------------------
// determinism / idempotency
// ---------------------------------------------------------------------------

test('_planCruftPrune: is deterministic — repeated planning of an unchanged tree yields an identical plan', () => {
  const fsImpl = makeFakeFs(buildTree());
  const planA = cruft._planCruftPrune(fsImpl, ROOT);
  const planB = cruft._planCruftPrune(fsImpl, ROOT);
  assert.deepStrictEqual(planA, planB);
});

test('_planCruftPrune: is idempotent — after executing the plan once, a second planning pass finds nothing', () => {
  const tree = buildTree();
  const fsImpl = makeFakeFs(tree);

  const firstPlan = cruft._planCruftPrune(fsImpl, ROOT);
  assert.ok(firstPlan.length > 0, 'fixture must produce a non-empty first plan');
  cruft._executeCruftPrune({ plan: firstPlan, fsImpl });

  const secondPlan = cruft._planCruftPrune(fsImpl, ROOT);
  assert.deepStrictEqual(secondPlan, []);
});
