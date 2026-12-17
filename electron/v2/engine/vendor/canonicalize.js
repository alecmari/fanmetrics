'use strict';

/*
 * VENDORED THIRD-PARTY SOURCE — DO NOT EDIT THE ALGORITHM.
 *
 * Upstream package: canonicalize
 * Upstream version: 4.0.0
 * Upstream file:    lib/canonicalize.js  (74 lines, ESM, `export default`)
 * Upstream repo:    https://github.com/erdtman/canonicalize
 * Upstream license: Apache License 2.0
 * Source SHA-256:   4a909b5c7574ee55c37e372d47b54a37f9e36e217fc20b4d6451f5dc78cb87c1
 *                   (of ops/explore-engine-lab/node_modules/canonicalize/lib/canonicalize.js
 *                   as copied; pinned and re-checked by
 *                   tests/engine-lab-equivalence.test.js so a silent upstream
 *                   change in the lab fails loudly instead of drifting)
 *
 * Implements RFC 8785 JSON Canonicalization Scheme (JCS).
 *
 * Copyright 2018 Samuel Erdtman
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * ---------------------------------------------------------------------------
 * WHY VENDORED RATHER THAN DEPENDED ON
 *
 * 1. R16 auditability. A drift between the lab engine and the shipped engine
 *    presents in the field as a peer integrity incident, not a bug report. The
 *    canonical serializer is the single most load-bearing byte-producer in the
 *    consensus path, so its bytes must be hash-pinnable in-repo rather than
 *    resolved through a lockfile that can move underneath a release.
 * 2. The upstream package is ESM-only (`"exports": {".": {"import": ...}}`),
 *    and the packaged engine is CommonJS inside an asar. Vendoring converts the
 *    module format once, in reviewable source, instead of adding an ESM-only
 *    runtime dependency to the app bundle.
 * 3. Supply-chain minimalism: 74 lines of arithmetic-free string assembly,
 *    reviewable in full, is a smaller attack surface than an installed package
 *    for a consensus-critical serializer.
 *
 * The ONLY edits to upstream are module-format edits:
 *   `export default function canonicalize (...)` -> `function canonicalize (...)`
 *   plus the terminal `module.exports = canonicalize;`.
 * The algorithm, the identifiers, and the whitespace are byte-for-byte upstream.
 * ---------------------------------------------------------------------------
 */

function hasLoneSurrogate (value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);

    if (code >= 0xD800 && code <= 0xDBFF) {
      if (i === value.length - 1) {
        return true;
      }
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) {
        return true;
      }
      i++;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
  }

  return false;
}

function canonicalize (object, seen = new Set()) {
  if (typeof object === 'number' && isNaN(object)) {
    throw new Error('NaN is not allowed');
  }

  if (typeof object === 'number' && !isFinite(object)) {
    throw new Error('Infinity is not allowed');
  }

  if (typeof object === 'string' && hasLoneSurrogate(object)) {
    throw new Error('Lone surrogate is not allowed');
  }

  if (object === null || typeof object !== 'object') {
    return JSON.stringify(object);
  }

  if (typeof object.toJSON === 'function') {
    if (seen.has(object)) {
      throw new Error('Circular reference detected');
    }
    seen.add(object);
    const result = canonicalize(object.toJSON(), seen);
    seen.delete(object);
    return result;
  }

  if (seen.has(object)) {
    throw new Error('Circular reference detected');
  }
  seen.add(object);

  let result;
  if (Array.isArray(object)) {
    const values = object.map((cv) => {
      const value = cv === undefined || typeof cv === 'symbol' ? null : cv;
      return canonicalize(value, seen);
    });
    result = `[${values.join(',')}]`;
  } else {
    const parts = [];
    for (const key of Object.keys(object).sort()) {
      if (object[key] === undefined || typeof object[key] === 'symbol') {
        continue;
      }
      parts.push(`${canonicalize(key)}:${canonicalize(object[key], seen)}`);
    }
    result = `{${parts.join(',')}}`;
  }

  seen.delete(object);
  return result;
}

module.exports = canonicalize;
