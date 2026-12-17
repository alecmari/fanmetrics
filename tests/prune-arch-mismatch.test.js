'use strict';

// PACKAGED-QA BUG (handoff 10.2) — the x64 DMG carried ~31.2MB of arm64-only
// native trees (electron/creative-analysis/llama-server-bins/mac-arm64/ and
// node_modules/@node-llama-cpp/mac-arm64-metal/) because package.json's
// `build.files`/`asarUnpack` globs are not arch-aware. build/prune-arch-mismatch.js
// is the electron-builder `afterPack` hook that removes arch-mismatched trees
// AFTER packing but BEFORE macOS code signing, off a small fail-safe manifest
// of {relPath, arch}.
//
// These tests exercise the two pure/injectable seams without ever invoking
// electron-builder or touching a real .app bundle:
//   1. `_planPrune` — pure manifest -> {toPrune, toKeep} decision.
//   2. `_executePrune` — the removal step, run against a FAKE in-memory
//      directory tree (an injectable fsImpl), so "only known paths are ever
//      touched" and "a missing/unrelated path is left alone" are provable
//      without a real filesystem.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const prune = require('../build/prune-arch-mismatch.js');

// ---------------------------------------------------------------------------
// _archNameFromBuilderArch
// ---------------------------------------------------------------------------

test('_archNameFromBuilderArch: maps electron-builder Arch enum + string forms', () => {
  assert.strictEqual(prune._archNameFromBuilderArch(1), 'x64');
  assert.strictEqual(prune._archNameFromBuilderArch('x64'), 'x64');
  assert.strictEqual(prune._archNameFromBuilderArch(3), 'arm64');
  assert.strictEqual(prune._archNameFromBuilderArch('arm64'), 'arm64');
});

test('_archNameFromBuilderArch: unrecognized/universal arch is null (fail-safe, never guess)', () => {
  assert.strictEqual(prune._archNameFromBuilderArch(4), null); // universal
  assert.strictEqual(prune._archNameFromBuilderArch(0), null); // ia32
  assert.strictEqual(prune._archNameFromBuilderArch(2), null); // armv7
  assert.strictEqual(prune._archNameFromBuilderArch(undefined), null);
  assert.strictEqual(prune._archNameFromBuilderArch(null), null);
});

// ---------------------------------------------------------------------------
// _planPrune — pure decision over a FAKE manifest (never the real one), so
// the decision logic is proven independent of what's currently in
// ARCH_PRUNE_MANIFEST.
// ---------------------------------------------------------------------------

const FAKE_MANIFEST = [
  { relPath: 'app.asar.unpacked/thing-arm64-only', arch: 'arm64' },
  { relPath: 'app.asar.unpacked/thing-x64-only', arch: 'x64' },
];

test('_planPrune: x64 build prunes arm64-only entries, keeps x64-only', () => {
  const { toPrune, toKeep } = prune._planPrune(FAKE_MANIFEST, 'x64');
  assert.deepStrictEqual(toPrune.map((e) => e.relPath), ['app.asar.unpacked/thing-arm64-only']);
  assert.deepStrictEqual(toKeep.map((e) => e.relPath), ['app.asar.unpacked/thing-x64-only']);
});

test('_planPrune: arm64 build prunes x64-only entries, keeps arm64-only (the survive-check)', () => {
  const { toPrune, toKeep } = prune._planPrune(FAKE_MANIFEST, 'arm64');
  assert.deepStrictEqual(toPrune.map((e) => e.relPath), ['app.asar.unpacked/thing-x64-only']);
  assert.deepStrictEqual(toKeep.map((e) => e.relPath), ['app.asar.unpacked/thing-arm64-only']);
});

test('_planPrune: unknown buildArchName prunes nothing (fail-safe over guessing)', () => {
  const { toPrune, toKeep } = prune._planPrune(FAKE_MANIFEST, null);
  assert.deepStrictEqual(toPrune, []);
  assert.strictEqual(toKeep.length, FAKE_MANIFEST.length);
});

test('_planPrune: real ARCH_PRUNE_MANIFEST — x64 build prunes both known arm64 llama trees', () => {
  const { toPrune } = prune._planPrune(prune.ARCH_PRUNE_MANIFEST, 'x64');
  const pruned = toPrune.map((e) => e.relPath);
  assert.ok(
    pruned.some((p) => p.includes(path.join('llama-server-bins', 'mac-arm64'))),
    'expected the llama-server-bins/mac-arm64 tree to be pruned on x64'
  );
  assert.ok(
    pruned.some((p) => p.includes(path.join('@node-llama-cpp', 'mac-arm64-metal'))),
    'expected the @node-llama-cpp/mac-arm64-metal tree to be pruned on x64'
  );
});

test('_planPrune: real ARCH_PRUNE_MANIFEST — arm64 build prunes nothing (both entries survive)', () => {
  const { toPrune, toKeep } = prune._planPrune(prune.ARCH_PRUNE_MANIFEST, 'arm64');
  assert.deepStrictEqual(toPrune, []);
  assert.strictEqual(toKeep.length, prune.ARCH_PRUNE_MANIFEST.length);
});

// ---------------------------------------------------------------------------
// _executePrune — run against a FAKE in-memory directory tree (no real fs),
// proving: known-and-mismatched paths are removed, sizes are reported, an
// unrelated/unlisted path already on disk is left completely alone, and a
// manifest entry that doesn't exist on disk is skipped rather than throwing.
// ---------------------------------------------------------------------------

/**
 * A tiny in-memory filesystem: a flat map of absolute path -> either a
 * Buffer-length-bearing "file" ({ size }) or a "dir" ({ children: [names] }).
 * Implements just the fs surface _sizeOfPath/_executePrune use.
 */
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
      return {
        isFile: () => node.type === 'file',
        isDirectory: () => node.type === 'dir',
        isSymbolicLink: () => node.type === 'symlink',
        size: node.type === 'file' ? node.size : 0,
      };
    },
    readdirSync(p) {
      const node = tree[p];
      return node && node.type === 'dir' ? node.children : [];
    },
    rmSync(p) {
      // Simulate recursive removal: delete this key and every key nested
      // under it in the fake tree.
      const prefix = p + path.sep;
      for (const key of Object.keys(tree)) {
        if (key === p || key.startsWith(prefix)) delete tree[key];
      }
      removedPaths.push(p);
    },
  };
}

test('_executePrune: removes only the mismatched tree, reports its size, leaves an unrelated tree untouched', () => {
  const resourcesDir = '/fake/App.app/Contents/Resources';
  const arm64Dir = path.join(resourcesDir, 'app.asar.unpacked', 'thing-arm64-only');
  const arm64File1 = path.join(arm64Dir, 'bin1');
  const arm64File2 = path.join(arm64Dir, 'lib.dylib');
  const unrelatedDir = path.join(resourcesDir, 'some-unrelated-thing');
  const unrelatedFile = path.join(unrelatedDir, 'keep-me.txt');

  const tree = {
    [resourcesDir]: { type: 'dir', children: ['app.asar.unpacked', 'some-unrelated-thing'] },
    [path.join(resourcesDir, 'app.asar.unpacked')]: { type: 'dir', children: ['thing-arm64-only'] },
    [arm64Dir]: { type: 'dir', children: ['bin1', 'lib.dylib'] },
    [arm64File1]: { type: 'file', size: 1000 },
    [arm64File2]: { type: 'file', size: 2500 },
    [unrelatedDir]: { type: 'dir', children: ['keep-me.txt'] },
    [unrelatedFile]: { type: 'file', size: 42 },
  };
  const fsImpl = makeFakeFs(tree);
  const logs = [];

  const manifest = [{ relPath: path.join('app.asar.unpacked', 'thing-arm64-only'), arch: 'arm64' }];
  const plan = prune._planPrune(manifest, 'x64');
  const { removed, skipped } = prune._executePrune({
    resourcesDir,
    plan,
    fsImpl,
    log: (msg) => logs.push(msg),
  });

  assert.strictEqual(removed.length, 1);
  assert.strictEqual(removed[0].relPath, path.join('app.asar.unpacked', 'thing-arm64-only'));
  assert.strictEqual(removed[0].bytes, 3500); // 1000 + 2500
  assert.strictEqual(skipped.length, 0);

  // The removed tree and everything nested under it is gone from the fake fs.
  assert.strictEqual(fsImpl.existsSync(arm64Dir), false);
  assert.strictEqual(fsImpl.existsSync(arm64File1), false);
  assert.strictEqual(fsImpl.existsSync(arm64File2), false);

  // The unrelated tree was never touched — never even passed to rmSync.
  assert.strictEqual(fsImpl.existsSync(unrelatedDir), true);
  assert.strictEqual(fsImpl.existsSync(unrelatedFile), true);
  assert.deepStrictEqual(fsImpl.removedPaths, [arm64Dir]);

  assert.ok(
    logs.some((l) => l.includes('thing-arm64-only') && l.includes('MB')),
    `expected a log line naming the pruned path and its size in MB, got: ${JSON.stringify(logs)}`
  );
});

test('_executePrune: a manifest entry not present on disk is skipped, not thrown', () => {
  const resourcesDir = '/fake/App.app/Contents/Resources';
  const tree = {
    [resourcesDir]: { type: 'dir', children: [] },
  };
  const fsImpl = makeFakeFs(tree);
  const manifest = [{ relPath: path.join('app.asar.unpacked', 'never-fetched-arm64-tree'), arch: 'arm64' }];
  const plan = prune._planPrune(manifest, 'x64');

  const { removed, skipped } = prune._executePrune({ resourcesDir, plan, fsImpl, log: () => {} });

  assert.strictEqual(removed.length, 0);
  assert.strictEqual(skipped.length, 1);
  assert.strictEqual(skipped[0].relPath, path.join('app.asar.unpacked', 'never-fetched-arm64-tree'));
  assert.strictEqual(skipped[0].reason, 'not present');
});

test('_executePrune: a removal failure is caught and reported, not thrown (never break an otherwise-good build)', () => {
  const resourcesDir = '/fake/App.app/Contents/Resources';
  const badDir = path.join(resourcesDir, 'app.asar.unpacked', 'thing-arm64-only');
  const tree = {
    [resourcesDir]: { type: 'dir', children: ['app.asar.unpacked'] },
    [path.join(resourcesDir, 'app.asar.unpacked')]: { type: 'dir', children: ['thing-arm64-only'] },
    [badDir]: { type: 'dir', children: [] },
  };
  const fsImpl = makeFakeFs(tree);
  fsImpl.rmSync = () => {
    throw new Error('simulated EPERM');
  };
  const manifest = [{ relPath: path.join('app.asar.unpacked', 'thing-arm64-only'), arch: 'arm64' }];
  const plan = prune._planPrune(manifest, 'x64');

  assert.doesNotThrow(() => {
    const { removed, skipped } = prune._executePrune({ resourcesDir, plan, fsImpl, log: () => {} });
    assert.strictEqual(removed.length, 0);
    assert.strictEqual(skipped.length, 1);
    assert.match(skipped[0].reason, /simulated EPERM/);
  });
});

test('_executePrune: a versioned dylib symlink chain is not double-counted (lstat, not stat)', () => {
  // Mirrors the real llama-server-bins layout: libfoo.dylib -> libfoo.0.dylib
  // -> libfoo.0.10.0.dylib, where only the last hop is a real file. A real
  // build once logged 52.2MB removed for a tree `du -sh` reports as 26MB
  // because the size walk followed symlinks (statSync) instead of reporting
  // each link's own size (lstatSync) — this proves the fix without touching
  // a real filesystem.
  const resourcesDir = '/fake/App.app/Contents/Resources';
  const dir = path.join(resourcesDir, 'app.asar.unpacked', 'thing-arm64-only');
  const real = path.join(dir, 'libfoo.0.10.0.dylib');
  const mid = path.join(dir, 'libfoo.0.dylib');
  const top = path.join(dir, 'libfoo.dylib');

  const tree = {
    [resourcesDir]: { type: 'dir', children: ['app.asar.unpacked'] },
    [path.join(resourcesDir, 'app.asar.unpacked')]: { type: 'dir', children: ['thing-arm64-only'] },
    [dir]: { type: 'dir', children: ['libfoo.0.10.0.dylib', 'libfoo.0.dylib', 'libfoo.dylib'] },
    [real]: { type: 'file', size: 3_000_000 },
    [mid]: { type: 'symlink' },
    [top]: { type: 'symlink' },
  };
  const fsImpl = makeFakeFs(tree);
  const manifest = [{ relPath: path.join('app.asar.unpacked', 'thing-arm64-only'), arch: 'arm64' }];
  const plan = prune._planPrune(manifest, 'x64');

  const { removed } = prune._executePrune({ resourcesDir, plan, fsImpl, log: () => {} });

  assert.strictEqual(removed.length, 1);
  // Exactly the real file's 3,000,000 bytes — the two symlinks contribute
  // ~0, not another 3,000,000 each (which the old statSync-following code
  // would have produced: 9,000,000).
  assert.strictEqual(removed[0].bytes, 3_000_000);
});

test('_executePrune: empty plan removes nothing', () => {
  const fsImpl = makeFakeFs({});
  const { removed, skipped } = prune._executePrune({
    resourcesDir: '/fake/App.app/Contents/Resources',
    plan: { toPrune: [] },
    fsImpl,
    log: () => {},
  });
  assert.deepStrictEqual(removed, []);
  assert.deepStrictEqual(skipped, []);
});
