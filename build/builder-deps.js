'use strict';

/**
 * Resolve electron-builder's own transitive packages (app-builder-lib,
 * @electron/fuses, builder-util) through electron-builder itself.
 *
 * They are not declared in package.json on purpose: their versions must be
 * the ones electron-builder actually uses, or the sign hook and the hardening
 * check would read a different fuse layout or signer than the build ran with.
 * Resolving from electron-builder's directory keeps that true under any
 * hoisting or lockfile change, and returns the same module instance the build
 * uses (tests stub it in place).
 */

const path = require('path');

function builderDir() {
  return path.dirname(require.resolve('electron-builder/package.json'));
}

function appBuilderLibDir() {
  return path.dirname(require.resolve('app-builder-lib/package.json', { paths: [builderDir()] }));
}

/** require() a module as electron-builder's app-builder-lib sees it. */
function builderRequire(id) {
  const from = id === 'app-builder-lib' || id.startsWith('app-builder-lib/') ? builderDir() : appBuilderLibDir();
  return require(require.resolve(id, { paths: [from] }));
}

module.exports = { builderRequire };
