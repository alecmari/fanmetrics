// Shared filesystem safety helpers for the main process.
const path = require('path');

/**
 * Returns true iff `candidate` resolves to a path that is under at least
 * one of the given `roots` (string or string[]). Resolves both candidate
 * and roots via path.resolve before comparing so relative paths, symlinks
 * to resolved paths, and trailing-slash variants all work correctly.
 *
 * IMPORTANT: this does NOT resolve symlinks — call fs.realpathSync on the
 * candidate before passing it here if symlink safety matters.
 */
function pathIsUnder(roots, candidate) {
  const rootList = Array.isArray(roots) ? roots : [roots];
  const resolved = path.resolve(candidate);
  return rootList.some((r) => {
    const root = path.resolve(r);
    return resolved === root || resolved.startsWith(root + path.sep);
  });
}

module.exports = { pathIsUnder };
