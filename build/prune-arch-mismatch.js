'use strict';

const fs = require('fs');
const path = require('path');

/**
 * electron-builder afterPack hook: prune arch-mismatched native trees.
 *
 * PACKAGED-QA BUG (handoff 10.2): the x64 DMG carried ~31.2MB of arm64-only
 * binaries — electron/creative-analysis/llama-server-bins/mac-arm64/ (~26MB)
 * and node_modules/@node-llama-cpp/mac-arm64-metal/ (~5.2MB) — because
 * package.json's `build.files` globs are not arch-aware: electron-builder
 * copies the SAME `files`/`asarUnpack` set into every mac target regardless
 * of which arch is being packaged. beforeBuild.js only fetches the arm64
 * llama-server binary (see fetch-llama-server.js TARGETS — mac-x64 is "not
 * yet shipped"), but a machine that has ever run an arm64 build, or whose
 * `node_modules` was installed with @node-llama-cpp's optional arm64-metal
 * binding present, still has those trees on disk when an x64 target is
 * packaged, and the files/asarUnpack globs stage them unconditionally.
 *
 * This hook runs AFTER packing but BEFORE macOS code signing (afterSign /
 * build/notarize.js), which is the only correct place for this: removing a
 * Mach-O/dylib tree after signing would leave the app's code-signature
 * manifest referencing files that no longer exist and break `codesign
 * --verify --strict`. Running here means the pruned tree is what actually
 * gets signed.
 *
 * FAIL-SAFE BY MANIFEST. This hook does not "clean up anything arm64" by
 * pattern-matching — it removes ONLY the exact relative paths listed in
 * ARCH_PRUNE_MANIFEST below, and only when the path's declared arch does not
 * match the arch being packaged. An unlisted path is never touched, however
 * suspicious its name looks. Extending coverage (e.g. a future x64-only
 * native tree) means adding one manifest entry, not writing new removal
 * logic — the same generic {path, arch} -> prune-if-mismatched rule handles
 * every direction (x64 build drops arm64 trees, arm64 build drops x64
 * trees) without arch-specific branches.
 *
 * Every path is relative to `<AppName>.app/Contents/Resources/`.
 */
const ARCH_PRUNE_MANIFEST = Object.freeze([
  Object.freeze({
    relPath: path.join(
      'app.asar.unpacked', 'electron', 'creative-analysis', 'llama-server-bins', 'mac-arm64'
    ),
    arch: 'arm64',
  }),
  Object.freeze({
    relPath: path.join('app.asar.unpacked', 'node_modules', '@node-llama-cpp', 'mac-arm64-metal'),
    arch: 'arm64',
  }),
]);

/**
 * Map electron-builder's `context.arch` (the packaged TARGET arch, from its
 * Arch enum: 0=ia32, 1=x64, 2=armv7, 3=arm64, 4=universal) to the arch name
 * ARCH_PRUNE_MANIFEST entries use. Mirrors the numeric-arch mapping already
 * used in build/beforeBuild.js's `targetKey` resolution, extended to cover
 * x64 (beforeBuild only needed arm64 there).
 *
 * `universal` and anything unrecognized return null deliberately: pruning
 * would have to guess which arch's binaries a universal (lipo'd) build needs
 * to KEEP, and a manifest entry that just holds a single-arch tree (not a
 * fat binary) cannot be pruned safely for a universal target. Fail-safe means
 * doing nothing when the arch is not one this hook understands, not guessing.
 *
 * @param {number|string|null|undefined} arch
 * @returns {'x64'|'arm64'|null}
 */
function archNameFromBuilderArch(arch) {
  if (arch === 3 || arch === 'arm64') return 'arm64';
  if (arch === 1 || arch === 'x64') return 'x64';
  return null;
}

/**
 * Pure planning step: given the manifest and the arch actually being
 * packaged, decide which entries must be pruned. No filesystem access here —
 * this is the part covered by the node:test pin so the prune DECISION is
 * testable against a fake manifest without touching a real directory tree.
 *
 * An entry is pruned when its declared arch is a known, concrete arch (never
 * 'all'/'universal'/anything else) AND it differs from `buildArchName`. When
 * `buildArchName` itself is unrecognized (see archNameFromBuilderArch), the
 * plan is empty — fail-safe means pruning nothing rather than guessing.
 *
 * @param {{relPath: string, arch: string}[]} manifest
 * @param {'x64'|'arm64'|null} buildArchName
 * @returns {{toPrune: object[], toKeep: object[]}}
 */
function planPrune(manifest, buildArchName) {
  if (!buildArchName) return { toPrune: [], toKeep: manifest.slice() };
  const toPrune = [];
  const toKeep = [];
  for (const entry of manifest) {
    if (entry.arch && entry.arch !== buildArchName) toPrune.push(entry);
    else toKeep.push(entry);
  }
  return { toPrune, toKeep };
}

/**
 * Recursively sum file sizes under `absPath` using an injectable fs-like
 * object, so this is exercisable against a fake in-memory tree in tests.
 * Returns 0 (not an error) for a path that does not exist or is not a
 * directory/file this fsImpl recognizes — sizing is best-effort logging
 * only and must never be the reason a prune fails.
 *
 * Uses `lstatSync`, NOT `statSync` — these llama.cpp trees are full of
 * versioned dylib symlink chains (`libggml.dylib` -> `libggml.0.dylib` ->
 * `libggml.0.10.0.dylib`, three entries for one real file). `statSync`
 * follows a symlink and reports the TARGET's size, so summing it once per
 * symlink AND once for the real file double- and triple-counts the same
 * bytes — a real run of this hook logged 52.2MB removed for a tree `du -sh`
 * reports as 26MB. `lstatSync` reports the link's own (tiny) size instead,
 * so a symlink contributes ~nothing and the real file is counted once,
 * matching what `du -sh` (and a human reading the log) would expect
 * "size removed" to mean.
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
 * Execute a prune plan against `resourcesDir` using an injectable fs-like
 * object (defaults to real `fs`). Only touches paths that are in `plan.toPrune`
 * — nothing else under `resourcesDir` is ever read for removal purposes.
 *
 * Fail-safe per entry: a missing path is logged and skipped (not an error —
 * e.g. an arm64-only manifest entry legitimately does not exist when a
 * machine has never fetched arm64 binaries); a removal failure is caught,
 * logged, and does NOT throw, because a pruning defect must never be the
 * reason a build that would otherwise ship correctly fails outright — the
 * worst case is the app ships a few extra MB, not that it fails to ship.
 *
 * @param {{resourcesDir: string, plan: {toPrune: object[]}, fsImpl?: object, log?: Function}} args
 * @returns {{archName: string|null, removed: {relPath: string, bytes: number}[], skipped: {relPath: string, reason: string}[]}}
 */
function executePrune({ resourcesDir, plan, fsImpl = fs, log = console.log }) {
  const removed = [];
  const skipped = [];
  for (const entry of plan.toPrune) {
    const absPath = path.join(resourcesDir, entry.relPath);
    try {
      if (!fsImpl.existsSync(absPath)) {
        skipped.push({ relPath: entry.relPath, reason: 'not present' });
        continue;
      }
      const bytes = sizeOfPath(fsImpl, absPath);
      fsImpl.rmSync(absPath, { recursive: true, force: true });
      removed.push({ relPath: entry.relPath, bytes });
      log(
        `[prune-arch-mismatch] removed ${entry.relPath} ` +
        `(arch=${entry.arch}, ${(bytes / (1024 * 1024)).toFixed(1)}MB)`
      );
    } catch (err) {
      skipped.push({ relPath: entry.relPath, reason: err && err.message ? err.message : String(err) });
      log(`[prune-arch-mismatch] failed to remove ${entry.relPath}: ${err && err.message}`);
    }
  }
  return { removed, skipped };
}

/**
 * electron-builder afterPack hook.
 *
 * @param {import('electron-builder').AfterPackContext} context
 */
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const buildArchName = archNameFromBuilderArch(context.arch);
  if (!buildArchName) {
    console.warn(
      `[prune-arch-mismatch] Unrecognized/unhandled arch (${context.arch}) — skipping arch prune ` +
      'entirely rather than guessing which trees to remove.'
    );
    return;
  }

  const plan = planPrune(ARCH_PRUNE_MANIFEST, buildArchName);
  if (plan.toPrune.length === 0) {
    console.log(`[prune-arch-mismatch] No arch-mismatched trees to prune for ${buildArchName}.`);
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const resourcesDir = path.join(context.appOutDir, `${appName}.app`, 'Contents', 'Resources');

  console.log(
    `[prune-arch-mismatch] Packaging arch=${buildArchName}; pruning ` +
    `${plan.toPrune.length} arch-mismatched tree(s) from ${resourcesDir}`
  );
  const { removed, skipped } = executePrune({ resourcesDir, plan, log: console.log });
  const totalMB = removed.reduce((sum, r) => sum + r.bytes, 0) / (1024 * 1024);
  console.log(
    `[prune-arch-mismatch] Done — removed ${removed.length} tree(s), ${totalMB.toFixed(1)}MB total. ` +
    `${skipped.length} skipped: ${skipped.map((s) => `${s.relPath} (${s.reason})`).join(', ') || 'none'}.`
  );
};

// Exposed for tests only: the pure manifest→plan decision and the fs-injectable
// executor are unit-testable without a real packaged .app bundle.
exports.ARCH_PRUNE_MANIFEST = ARCH_PRUNE_MANIFEST;
exports._archNameFromBuilderArch = archNameFromBuilderArch;
exports._planPrune = planPrune;
exports._executePrune = executePrune;
exports._sizeOfPath = sizeOfPath;
