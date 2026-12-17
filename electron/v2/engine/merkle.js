'use strict';

const { createHash } = require('node:crypto');

/**
 * Domain-separated Merkle SET roots (spec §4 R13).
 *
 * WHY A TREE AND NOT THE XOR FOLD
 * -------------------------------
 * `canonical.js` already offers `multisetHash`, an XOR fold over row ids. That
 * fold is addition in GF(2)^256, where every element is its own inverse, so any
 * even-multiplicity member cancels and two genuinely different sets can share a
 * digest whenever their symmetric difference XORs to zero. R13 keeps the fold
 * as a cheap incremental PREFILTER and forbids it as the equality gate for
 * exactly that reason. This module is the gate: a binary hash tree over the
 * sorted member list, which is collision-resistant in the ordinary sense and,
 * unlike the fold, localises a mismatch — R18 Merkle descent walks the same
 * tree shape to find the missing members.
 *
 * THE THREE THINGS THAT MAKE THE ROOT A FUNCTION OF THE SET ALONE
 * ---------------------------------------------------------------
 *   1. SORTED, UNIQUE INPUT. A hash tree is order-sensitive by construction, so
 *      a canonical member order is what turns it from a digest of a LIST into a
 *      digest of a SET. This function does not sort for you and does not
 *      deduplicate for you: it REJECTS input that is not strictly ascending.
 *      Sorting silently would hide the caller's real defect (a namespace that
 *      accumulates members in arrival order), and deduplicating silently would
 *      hide a double insert. Both are the kind of thing that shows up later as
 *      an unexplained root mismatch between two devices.
 *   2. DOMAIN SEPARATION AT EVERY HASH. The tag is folded into leaves AND into
 *      internal nodes AND into the empty root. Without it, the `assertions`
 *      root and the `aliases` root of the same id set would be equal, and a
 *      member could be moved between namespaces without changing the root
 *      vector — precisely the substitution R13's per-namespace roots exist to
 *      catch.
 *   3. LEAF/NODE SEPARATION. Leaves are hashed under prefix 0x00 and internal
 *      nodes under 0x01 (the RFC 6962 discipline). This is what makes it
 *      impossible to present an internal node's digest as if it were a member,
 *      which matters here because an odd node is PROMOTED unchanged to the next
 *      level rather than duplicated. Duplicating the last node (the Bitcoin
 *      construction) makes the trees for [a, b, c] and [a, b, c, c] identical —
 *      CVE-2012-2459 — and while the sorted-unique rule above already excludes
 *      the duplicate list, defending the property in two independent places is
 *      cheaper than reasoning about whether one of them can be bypassed.
 *
 * The cardinality is returned alongside the root because R13 specifies the pair.
 * Two peers whose roots match but whose counts differ have a defect somewhere in
 * their own accounting, and the check costs nothing.
 */

/** Typed rejection. `code` is stable and machine-readable. */
class MerkleError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'MerkleError';
    this.code = code;
  }
}

const MERKLE_ERROR_CODES = Object.freeze({
  TAG: 'E_TAG',
  LEAF: 'E_LEAF',
  ORDER: 'E_ORDER',
});

const HEX_ID = /^[0-9a-f]{64}$/;

/**
 * Every tag is hashed under this namespace before use, so a tag string can
 * never be confused with an arbitrary byte string a caller controls, and the
 * tag contributes a fixed 32 bytes to each hash input (no length-prefix
 * ambiguity between the tag and what follows it).
 */
const TAG_NAMESPACE = 'saengine:merkle:v1:';

const LEAF_PREFIX = Buffer.from([0x00]);
const NODE_PREFIX = Buffer.from([0x01]);
const EMPTY_PREFIX = Buffer.from([0x02]);
const EMPTY_MARKER = Buffer.from('empty', 'utf8');

function sha256(...parts) {
  const h = createHash('sha256');
  for (let i = 0; i < parts.length; i += 1) h.update(parts[i]);
  return h.digest();
}

function tagDigest(domainTag) {
  if (typeof domainTag !== 'string' || domainTag.length === 0) {
    throw new MerkleError(
      MERKLE_ERROR_CODES.TAG,
      'domainTag must be a non-empty string; an untagged root is substitutable between namespaces'
    );
  }
  // NFC for the same reason canonical.js normalises every string: two spellings
  // of one visible tag must not produce two roots.
  return sha256(Buffer.from(TAG_NAMESPACE + domainTag.normalize('NFC'), 'utf8'));
}

/**
 * Merkle set root over an ALREADY SORTED, STRICTLY ASCENDING list of 64-hex ids.
 *
 * @param {string[]} sortedLeafHexIds 64-character lowercase hex, strictly ascending
 * @param {string} domainTag namespace tag, e.g. 'saengine:v1:raw_rows'
 * @returns {{root: string, count: number}} frozen; root is 64-character lowercase hex
 * @throws {MerkleError} E_TAG, E_LEAF (bad member), E_ORDER (unsorted or duplicated)
 */
function merkleSetRoot(sortedLeafHexIds, domainTag) {
  const tag = tagDigest(domainTag);

  if (!Array.isArray(sortedLeafHexIds)) {
    throw new MerkleError(MERKLE_ERROR_CODES.LEAF, 'sortedLeafHexIds must be an array');
  }

  for (let i = 0; i < sortedLeafHexIds.length; i += 1) {
    const id = sortedLeafHexIds[i];
    if (typeof id !== 'string' || !HEX_ID.test(id)) {
      throw new MerkleError(
        MERKLE_ERROR_CODES.LEAF,
        `leaf ${i} is not a 64-character lowercase hex digest`
      );
    }
    if (i > 0) {
      const prev = sortedLeafHexIds[i - 1];
      // Bytewise comparison: these are equal-length lowercase ASCII, so the
      // string relational operators ARE the byte order. No collation involved.
      if (prev >= id) {
        throw new MerkleError(
          MERKLE_ERROR_CODES.ORDER,
          prev === id
            ? `leaf ${i} duplicates leaf ${i - 1}; a set root takes unique members`
            : `leaf ${i} is out of order; members must be strictly ascending`
        );
      }
    }
  }

  if (sortedLeafHexIds.length === 0) {
    // A namespace that holds nothing still has to have a root, and it has to be
    // a DIFFERENT root per namespace — otherwise every empty namespace matches
    // every other one and the root vector loses its discrimination exactly when
    // a device is at cold start.
    return Object.freeze({
      root: sha256(tag, EMPTY_PREFIX, EMPTY_MARKER).toString('hex'),
      count: 0,
    });
  }

  let level = new Array(sortedLeafHexIds.length);
  for (let i = 0; i < sortedLeafHexIds.length; i += 1) {
    level[i] = sha256(tag, LEAF_PREFIX, Buffer.from(sortedLeafHexIds[i], 'hex'));
  }

  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) {
        // Odd node: promote unchanged. See the header note on why this is not
        // "duplicate the last node".
        next.push(level[i]);
      } else {
        next.push(sha256(tag, NODE_PREFIX, level[i], level[i + 1]));
      }
    }
    level = next;
  }

  return Object.freeze({ root: level[0].toString('hex'), count: sortedLeafHexIds.length });
}

module.exports = {
  MerkleError,
  MERKLE_ERROR_CODES,
  merkleSetRoot,
};
