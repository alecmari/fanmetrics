'use strict';

/**
 * electron-builder `afterPack` entry point.
 *
 * electron-builder accepts exactly one `afterPack` module, so this file is the
 * chain: it runs each post-pack prune hook in order, on the same context, after
 * packing but BEFORE macOS code signing (afterSign / build/notarize.js). That
 * ordering is load-bearing — removing files after signing would leave the code
 * signature manifest referencing paths that no longer exist and break
 * `codesign --verify --strict`.
 *
 * Order matters only in that the arch prune may delete whole trees the cruft
 * prune would otherwise walk, so it runs first and the cruft prune has less to
 * do. Neither hook throws; each is individually fail-safe.
 */
const HOOKS = [
  require('./prune-arch-mismatch.js'),
  require('./prune-package-cruft.js'),
];

/**
 * @param {import('electron-builder').AfterPackContext} context
 */
exports.default = async function afterPack(context) {
  for (const hook of HOOKS) {
    await hook.default(context);
  }
};

// Exposed for tests only.
exports._HOOKS = HOOKS;
