'use strict';

// NUL separator — matches post-index-store.js KEY_SEP so JSON and SQLite keys
// are always identical. Never valid in platform names or post IDs.
const KEY_SEP = '\u0000';

function buildCanonicalKey(platformKey, postId) {
  return `${platformKey}${KEY_SEP}${postId}`;
}

module.exports = { KEY_SEP, buildCanonicalKey };
