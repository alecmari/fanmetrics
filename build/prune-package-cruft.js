'use strict';

const fs = require('fs');
const path = require('path');

/**
 * electron-builder afterPack hook (sibling of build/prune-arch-mismatch.js,
 * chained from build/afterPack.js): prune per-package cruft from the UNPACKED
 * node_modules tree.
 *
 * PERF DEFECT (1.5.2 unit 3.1): package.json's `build.files` stages
 * `node_modules` wholesale via an explicit `{from: "node_modules"}` entry. With
 * only three exclusions it shipped every devDependency (eslint,
 * electron-builder itself, @electric-sql/pglite, …) along with
 * ~3,300 files of per-package cruft (TypeScript declarations, source maps,
 * test/fixture/example directories, Windows binaries). Shipped 1.5.1 baseline:
 * app.asar 361.8MB, .app 715MB.
 *
 * The primary fix is in `build.files` itself. NOTE: the blanket
 * `{from: "node_modules"}` FileSet is still present and must stay — this build
 * does not rely on electron-builder's native production-only dependency
 * collection. The fix is that the FileSet's `filter` now carries a large list
 * of negative globs that drop devDependencies and cruft AT COPY TIME. That is
 * the only place cruft
 * inside `app.asar` can be removed: macOS builds record an
 * `ElectronAsarIntegrity` header hash in Info.plist, so rewriting the asar in
 * an afterPack hook would produce an app that fails Electron's own integrity
 * check at launch. This hook therefore covers the region a post-pack hook CAN
 * safely touch: `app.asar.unpacked/node_modules`, where the asarUnpack'd
 * native trees (playwright-core, node-llama-cpp, @node-llama-cpp) live as real
 * files on disk.
 *
 * In a healthy build the copy-time globs have already removed everything this
 * hook looks for, so it reports "0 files" — that zero is the running proof the
 * globs are still doing their job. It exists so a future `build.files`
 * regression cannot silently re-inflate the unpacked trees, and so the
 * unpacked region is covered by the same manifest-driven, fail-safe, sized-log
 * discipline as build/prune-arch-mismatch.js.
 *
 * FAIL-SAFE BY MANIFEST, same as its sibling. It removes only what
 * CRUFT_PRUNE_MANIFEST names, and only underneath
 * `<App>.app/Contents/Resources/app.asar.unpacked/node_modules`. It never
 * follows symlinks out of that tree, never removes a symlink's target, and a
 * removal failure is logged and swallowed — a pruning defect must never be the
 * reason an otherwise-shippable build fails.
 *
 * CONSERVATIVE BY CONSTRUCTION. Every rule below covers files Node's module
 * loader can never reach at runtime (declaration files, source maps) or
 * directories that are, by near-universal npm convention, development-only.
 * `*.ts` SOURCE files are deliberately NOT pruned — only `*.d.ts`-family
 * declarations — because a package that ships `.ts` and resolves it through a
 * loader would break. When in doubt, keep it.
 */
const CRUFT_PRUNE_MANIFEST = Object.freeze([
  Object.freeze({
    id: 'typescript-declarations',
    kind: 'file',
    // .d.ts / .d.cts / .d.mts. Consumed only by tsc/editors; `require()` never
    // resolves one. This is the single biggest category (googleapis alone
    // ships 910 declaration files).
    test: (name) => /\.d\.[cm]?ts$/i.test(name),
  }),
  Object.freeze({
    id: 'source-maps',
    kind: 'file',
    // Read only by a debugger that is explicitly asked to. A missing .map
    // degrades a devtools stack trace; it cannot break execution.
    test: (name) => /\.(?:js|cjs|mjs|css)\.map$/i.test(name),
  }),
  Object.freeze({
    id: 'foreign-platform-binaries',
    kind: 'file',
    // Windows executables/debug symbols and a stray code-signing keychain:
    // inert weight in a macOS bundle, and .pdb/.keychain are never loaded at all.
    test: (name) => /\.(?:exe|pdb|dll|keychain)$/i.test(name),
  }),
  Object.freeze({
    id: 'development-directories',
    kind: 'dir',
    test: (name) => DEV_DIR_NAMES.has(name.toLowerCase()),
  }),
]);

/**
 * Directory names pruned by the `development-directories` rule. Kept as a
 * literal set (not a regex) so adding coverage is a one-word edit and so the
 * match is exact — a package's runtime `lib/spectrum/` is not `spec/`.
 */
const DEV_DIR_NAMES = new Set([
  'test', 'tests', '__tests__',
  'spec', '__spec__', '__mocks__',
  'fixture', 'fixtures', '__fixtures__',
  'example', 'examples',
  'benchmark', 'benchmarks',
  'coverage',
  '.github', '.circleci', '.vscode', '.idea',
]);

/**
 * Walk `rootDir` and decide what the manifest says to remove. Pure planning
 * apart from directory reads, and takes an injectable fs-like object so the
 * decision is exercisable against a fake in-memory tree.
 *
 * Symlinks are never descended into and never removed: an unpacked native tree
 * is full of versioned dylib symlink chains, and following one could walk out
 * of the bundle entirely. A directory that matches a dev-directory rule is
 * recorded and NOT descended (its contents go with it), so a nested match is
 * never double-counted.
 *
 * @param {{existsSync: Function, lstatSync: Function, readdirSync: Function}} fsImpl
 * @param {string} rootDir absolute path to prune beneath
 * @returns {{absPath: string, relPath: string, rule: string, isDir: boolean}[]}
 */
function planCruftPrune(fsImpl, rootDir) {
  const hits = [];
  if (!fsImpl.existsSync(rootDir)) return hits;

  const walk = (absDir, relDir) => {
    let names;
    try {
      names = fsImpl.readdirSync(absDir);
    } catch (_) {
      return;
    }
    for (const name of names) {
      const abs = path.join(absDir, name);
      const rel = relDir ? path.join(relDir, name) : name;
      let st;
      try {
        st = fsImpl.lstatSync(abs);
      } catch (_) {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        const dirRule = CRUFT_PRUNE_MANIFEST.find((r) => r.kind === 'dir' && r.test(name));
        if (dirRule) {
          hits.push({ absPath: abs, relPath: rel, rule: dirRule.id, isDir: true });
          continue; // do not descend — the whole directory is going
        }
        walk(abs, rel);
        continue;
      }
      if (!st.isFile()) continue;
      const fileRule = CRUFT_PRUNE_MANIFEST.find((r) => r.kind === 'file' && r.test(name));
      if (fileRule) hits.push({ absPath: abs, relPath: rel, rule: fileRule.id, isDir: false });
    }
  };

  walk(rootDir, '');
  return hits;
}

/**
 * Recursively sum sizes under `absPath` with `lstatSync` (never `statSync`),
 * so a symlink contributes its own tiny size rather than its target's — the
 * same double-counting trap documented in build/prune-arch-mismatch.js.
 *
 * @param {{existsSync: Function, lstatSync: Function, readdirSync: Function}} fsImpl
 * @param {string} absPath
 * @returns {number} total bytes
 */
function sizeOfPath(fsImpl, absPath) {
  try {
    if (!fsImpl.existsSync(absPath)) return 0;
    const st = fsImpl.lstatSync(absPath);
    if (st.isSymbolicLink()) return st.size || 0;
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    for (const child of fsImpl.readdirSync(absPath)) {
      total += sizeOfPath(fsImpl, path.join(absPath, child));
    }
    return total;
  } catch (_) {
    return 0;
  }
}

/**
 * Execute a cruft plan. Per-entry fail-safe: a removal failure is caught,
 * counted, and does not throw. Returns per-rule counts and byte totals so the
 * caller can log one line per category instead of thousands of file lines.
 *
 * @param {{plan: object[], fsImpl?: object}} args
 * @returns {{byRule: Map<string, {files: number, bytes: number}>, failed: number, totalFiles: number, totalBytes: number}}
 */
function executeCruftPrune({ plan, fsImpl = fs }) {
  const byRule = new Map();
  let failed = 0;
  let totalFiles = 0;
  let totalBytes = 0;
  for (const entry of plan) {
    let bytes = 0;
    try {
      bytes = sizeOfPath(fsImpl, entry.absPath);
      fsImpl.rmSync(entry.absPath, { recursive: true, force: true });
    } catch (_) {
      failed += 1;
      continue;
    }
    const acc = byRule.get(entry.rule) || { files: 0, bytes: 0 };
    acc.files += 1;
    acc.bytes += bytes;
    byRule.set(entry.rule, acc);
    totalFiles += 1;
    totalBytes += bytes;
  }
  return { byRule, failed, totalFiles, totalBytes };
}

/**
 * electron-builder afterPack hook.
 *
 * @param {import('electron-builder').AfterPackContext} context
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename;
  const rootDir = path.join(
    context.appOutDir, `${appName}.app`, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules'
  );

  if (!fs.existsSync(rootDir)) {
    console.log('[prune-package-cruft] No app.asar.unpacked/node_modules tree — nothing to prune.');
    return;
  }

  const plan = planCruftPrune(fs, rootDir);
  if (plan.length === 0) {
    console.log(
      '[prune-package-cruft] 0 cruft entries under app.asar.unpacked/node_modules — ' +
      'the build.files copy-time globs already removed them.'
    );
    return;
  }

  const { byRule, failed, totalFiles, totalBytes } = executeCruftPrune({ plan });
  for (const [rule, acc] of byRule) {
    console.log(
      `[prune-package-cruft] ${rule}: removed ${acc.files} entr(ies), ` +
      `${(acc.bytes / (1024 * 1024)).toFixed(2)}MB`
    );
  }
  console.log(
    `[prune-package-cruft] Done — removed ${totalFiles} entr(ies), ` +
    `${(totalBytes / (1024 * 1024)).toFixed(2)}MB total, ${failed} failure(s) skipped.`
  );
};

// Exposed for tests only: the manifest, the walker/planner, the fs-injectable
// executor, and the lstat-based sizer are all unit-testable without a real
// packaged .app bundle.
exports.CRUFT_PRUNE_MANIFEST = CRUFT_PRUNE_MANIFEST;
exports.DEV_DIR_NAMES = DEV_DIR_NAMES;
exports._planCruftPrune = planCruftPrune;
exports._executeCruftPrune = executeCruftPrune;
exports._sizeOfPath = sizeOfPath;
