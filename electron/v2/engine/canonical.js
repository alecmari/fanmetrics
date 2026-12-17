'use strict';

const { createHash } = require('node:crypto');
const canonicalize = require('./vendor/canonicalize.js');

/**
 * Canonical serialization and content hashing.
 *
 * DETERMINISM CONTRACT
 * --------------------
 * Two machines must derive the same row identity from the same row. The
 * standard object serializer does not provide that: its output depends on
 * property INSERTION ORDER, which depends on the order a parser or a query
 * happened to produce fields in. RFC 8785 (JSON Canonicalization Scheme) fixes
 * that by sorting object keys and pinning primitive rendering, and the
 * `canonicalize` package implements it. This module is the house wrapper around
 * it, and it adds a validation pass that runs BEFORE serialization.
 *
 * Validating first, rather than serializing and hoping, matters because RFC
 * 8785 inherits ECMAScript number rendering: it is well defined for doubles,
 * but "well defined" is not the same as "safe". 0.1 + 0.2 renders as
 * 0.30000000000000004; a count that has passed through a double loses
 * information above 2^53; a value that arrives as NaN becomes null and stops
 * being distinguishable from a genuine null. Each of those is a silent
 * divergence, so each is rejected loudly instead.
 *
 * THE HOUSE RULES
 *   1. NO FLOATS. Every number must be an integer. Fractional quantities are
 *      carried as scaled integers ("micros") the way src/stats.js expects them.
 *   2. NO UNSAFE INTEGERS. |v| must be <= Number.MAX_SAFE_INTEGER, because
 *      above that a double no longer represents every integer and two distinct
 *      counts can collapse onto one value.
 *   3. NO NaN AND NO INFINITY, at any depth.
 *   4. NO BigInt. This is the i64-as-string rule: 64-bit quantities cross the
 *      wire and enter the hash as DECIMAL STRINGS, never as BigInt and never as
 *      Number. A BigInt reaching this function means a caller skipped the
 *      conversion, so it is an error rather than a silent coercion.
 *   5. NO undefined. It is not a JSON value; serializers drop it from objects
 *      but turn it into null inside arrays, so its meaning depends on where it
 *      sits. Rejected everywhere.
 *   6. NFC EVERYWHERE. Every string, keys included, is normalised to Unicode
 *      NFC. Two systems can hold the same visible text in different
 *      normalisation forms -- macOS filesystem APIs historically hand back NFD,
 *      most web input arrives NFC -- and those forms have different bytes and
 *      therefore different hashes. Normalising is what makes the identity
 *      textual rather than byte-incidental.
 *   7. NO EXOTIC OBJECTS. Only plain objects and arrays. A Date, a Map, a Set,
 *      or a class instance would serialize by accident of its prototype; the
 *      caller must flatten it first.
 */

/**
 * Typed error for every rejection above. `code` is stable and machine-readable;
 * `path` locates the offending value inside the payload.
 */
class CanonicalError extends Error {
  constructor(code, path, message) {
    super(`${code} at ${path}: ${message}`);
    this.name = 'CanonicalError';
    this.code = code;
    this.path = path;
  }
}

const CANONICAL_ERROR_CODES = Object.freeze({
  FLOAT: 'E_FLOAT',
  NON_FINITE: 'E_NON_FINITE',
  NUMBER_RANGE: 'E_NUMBER_RANGE',
  BIGINT: 'E_BIGINT',
  UNDEFINED: 'E_UNDEFINED',
  UNSUPPORTED_TYPE: 'E_UNSUPPORTED_TYPE',
  CYCLE: 'E_CYCLE',
  KEY_COLLISION: 'E_KEY_COLLISION',
  SERIALIZE: 'E_SERIALIZE',
});

const SAFE_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function childPath(path, key) {
  if (typeof key === 'number') return `${path}[${key}]`;
  return SAFE_IDENT.test(key) ? `${path}.${key}` : `${path}["${key}"]`;
}

function describe(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'object') return Array.isArray(value) ? 'array' : 'object';
  return t;
}

/**
 * Validate and rebuild a value as a strictly JSON-shaped, NFC-normalised clone.
 *
 * Rebuilding rather than validating in place is deliberate: the value handed to
 * the serializer is then known to contain nothing but plain objects, arrays,
 * and validated primitives. Anything the host object carried on its prototype
 * -- including a custom toJSON, which the serializer would otherwise call and
 * which could reintroduce a float behind our backs -- cannot survive the copy.
 *
 * @param {unknown} value
 * @param {string} path
 * @param {Set<object>} onPath objects currently being visited, for cycle detection
 * @returns {unknown} validated clone
 */
function normalizeDeep(value, path, onPath) {
  if (value === null) return null;

  const t = typeof value;

  if (t === 'undefined') {
    throw new CanonicalError(
      CANONICAL_ERROR_CODES.UNDEFINED,
      path,
      'undefined is not a JSON value; omit the field or use null'
    );
  }

  if (t === 'bigint') {
    throw new CanonicalError(
      CANONICAL_ERROR_CODES.BIGINT,
      path,
      'BigInt must be pre-converted to a decimal string by the caller (i64-as-string rule)'
    );
  }

  if (t === 'boolean') return value;

  if (t === 'string') return value.normalize('NFC');

  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new CanonicalError(
        CANONICAL_ERROR_CODES.NON_FINITE,
        path,
        'NaN and Infinity have no canonical JSON form'
      );
    }
    if (!Number.isInteger(value)) {
      throw new CanonicalError(
        CANONICAL_ERROR_CODES.FLOAT,
        path,
        'floats are not hashable here; carry the value as a scaled integer'
      );
    }
    if (value > Number.MAX_SAFE_INTEGER || value < -Number.MAX_SAFE_INTEGER) {
      throw new CanonicalError(
        CANONICAL_ERROR_CODES.NUMBER_RANGE,
        path,
        'magnitude exceeds Number.MAX_SAFE_INTEGER; carry the value as a decimal string'
      );
    }
    // Collapse negative zero. It compares equal to 0 but is a distinct value
    // whose rendering has historically differed between serializers.
    return value === 0 ? 0 : value;
  }

  if (t !== 'object') {
    // function, symbol
    throw new CanonicalError(
      CANONICAL_ERROR_CODES.UNSUPPORTED_TYPE,
      path,
      `${t} cannot appear in a canonical payload`
    );
  }

  if (onPath.has(value)) {
    throw new CanonicalError(
      CANONICAL_ERROR_CODES.CYCLE,
      path,
      'payload contains a reference cycle'
    );
  }
  onPath.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        // Holes in a sparse array read as undefined and are rejected by the
        // recursive call, which is the intended behaviour: a hole and an
        // explicit null are different in memory but identical once serialized.
        out[i] = normalizeDeep(value[i], childPath(path, i), onPath);
      }
      return out;
    }

    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new CanonicalError(
        CANONICAL_ERROR_CODES.UNSUPPORTED_TYPE,
        path,
        'only plain objects and arrays are hashable; flatten exotic objects first'
      );
    }

    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new CanonicalError(
        CANONICAL_ERROR_CODES.UNSUPPORTED_TYPE,
        path,
        'symbol-keyed properties would be dropped silently'
      );
    }

    const out = {};
    // getOwnPropertyNames rather than keys: a non-enumerable own property would
    // otherwise vanish from the hash without any signal.
    const names = Object.getOwnPropertyNames(value);
    const seenKeys = new Map();
    for (let i = 0; i < names.length; i += 1) {
      const rawKey = names[i];
      const key = rawKey.normalize('NFC');
      if (seenKeys.has(key)) {
        // Two distinct raw keys collapsing onto one NFC key would make the hash
        // depend on which one happened to be written last.
        throw new CanonicalError(
          CANONICAL_ERROR_CODES.KEY_COLLISION,
          childPath(path, key),
          `keys "${seenKeys.get(key)}" and "${rawKey}" are distinct but NFC-equal`
        );
      }
      seenKeys.set(key, rawKey);
      out[key] = normalizeDeep(value[rawKey], childPath(path, key), onPath);
    }
    return out;
  } finally {
    onPath.delete(value);
  }
}

/**
 * Deep-validate, NFC-normalise, and RFC-8785-canonicalize a payload.
 *
 * @param {unknown} obj
 * @returns {string} the canonical JSON text
 * @throws {CanonicalError} on any house-rule violation, with `.code` and `.path`
 */
function canonicalPayload(obj) {
  const normalized = normalizeDeep(obj, '$', new Set());
  const text = canonicalize(normalized);
  if (typeof text !== 'string') {
    throw new CanonicalError(
      CANONICAL_ERROR_CODES.SERIALIZE,
      '$',
      'canonicalizer produced no output for this payload'
    );
  }
  return text;
}

/**
 * Content identity of a row: SHA-256 of its canonical payload.
 *
 * Two rows carrying the same information produce the same rowId regardless of
 * field order, Unicode normalisation form, or which machine built them.
 *
 * @param {unknown} obj
 * @returns {string} 64-character lowercase hex
 */
function rowId(obj) {
  return createHash('sha256').update(canonicalPayload(obj), 'utf8').digest('hex');
}

const HEX_ID = /^[0-9a-f]{64}$/;
const DIGEST_BYTES = 32;

/**
 * Order-independent digest of a SET of row ids: the XOR-fold of the ids plus
 * the element count.
 *
 * Two peers can compare {xor, count} to decide whether they hold the same rows
 * without transmitting the rows, and without either side having to sort
 * anything -- XOR is commutative and associative, so the fold is a function of
 * the multiset alone. This is what makes it usable as a cheap gossip
 * fingerprint between devices.
 *
 * KNOWN LIMITATION -- GF(2) CANCELLATION
 * --------------------------------------
 * The fold is addition in GF(2)^256, a vector space over a field of
 * characteristic 2, and in characteristic 2 every element is its own additive
 * inverse: h XOR h = 0. Three consequences follow, and none of them are
 * defects to be fixed here:
 *
 *   1. Any id appearing an EVEN number of times contributes nothing. The digest
 *      is therefore a digest of the odd-multiplicity subset, not of the true
 *      multiset. The `count` field is returned alongside precisely because it
 *      does notice repetition; a pair of peers differing by a duplicated row
 *      match on xor but differ on count.
 *   2. Two genuinely different sets can share a digest whenever their symmetric
 *      difference happens to XOR to zero -- for instance when peer A has
 *      {p, q} and peer B has {p, q, r, r}. Adding count catches that particular
 *      example but not every one: any even-sized symmetric difference that
 *      cancels, with equal cardinality on both sides, is invisible.
 *   3. Unlike a Merkle root, a mismatch localises nothing. The digest says
 *      "different" and stops.
 *
 * Because the failure mode is a FALSE MATCH rather than a false mismatch, no
 * amount of care at the comparison site can recover from it, so the repair path
 * does not try. The compensating control lives outside this function: the sync
 * layer runs a SCHEDULED FULL EXCHANGE of the id list on a fixed cadence
 * (and after any digest mismatch), which reconciles state exactly and clears
 * any accumulated cancellation. The digest is an optimisation that lets the
 * cheap check run often between those exchanges -- it is not the correctness
 * mechanism, and it is not treated as one.
 *
 * @param {string[]} hexIds 64-character lowercase hex digests
 * @returns {{xor: string, count: number}}
 */
function multisetHash(hexIds) {
  if (!Array.isArray(hexIds)) throw new TypeError('multisetHash requires an array');
  const acc = Buffer.alloc(DIGEST_BYTES);
  for (let i = 0; i < hexIds.length; i += 1) {
    const id = hexIds[i];
    if (typeof id !== 'string' || !HEX_ID.test(id)) {
      throw new CanonicalError(
        CANONICAL_ERROR_CODES.UNSUPPORTED_TYPE,
        `$[${i}]`,
        'expected a 64-character lowercase hex digest'
      );
    }
    const buf = Buffer.from(id, 'hex');
    for (let b = 0; b < DIGEST_BYTES; b += 1) {
      acc[b] ^= buf[b];
    }
  }
  return { xor: acc.toString('hex'), count: hexIds.length };
}

module.exports = {
  CanonicalError,
  CANONICAL_ERROR_CODES,
  canonicalPayload,
  rowId,
  multisetHash,
};
