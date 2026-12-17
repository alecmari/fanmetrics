'use strict';

// The persisted cloud identity: `('team','cloudIdentity')` (U1 / R3 / R6).
//
// WHY A NEW ENTRY RATHER THAN A NEW NAMESPACE. `electron/store/secret-store.js`
// validates only the NAMESPACE against its frozen allowlist; the entry KEY is
// free-form (it is guarded against the prototype-pollution family and nothing
// else). So a new entry under the EXISTING `team` namespace needs no edit to
// that security-reviewed module and leaves its tripwire suite untouched. The
// file stays hands-off.
//
// WHY NOT REUSE `('team','session')`. That entry carries the RETIRED relay
// schema's payload — `authState`, `sessionId`, `orgPeerId`, `relayState` — and
// its `orgId` names an `org_peers` row in a project that no longer exists. Two
// writers still produce it (`_finalizePairing` and `_joinPoll`), so overwriting
// it in place would let a legacy pairing silently reinstate itself over a valid
// cloud identity. A distinct key makes that impossible instead of unlikely.
//
// ── THE SHAPE IS IDENTITY ONLY. NO TOKENS. EVER. (R3) ────────────────────────
//
// `{ schemaVersion, orgId, uid, email, installId, deviceRowId, signedInAt }`.
//
// Tokens live in `('team','authSession')` under the cloud session's single-writer
// ownership and nowhere else. A copy here would be a second place a refresh
// token can go stale, a second thing to clear on sign-out, and a second thing to
// leak. `assertNoTokens` is not decoration: it runs on every write, so a future
// caller that widens the payload fails loudly at the store boundary rather than
// quietly persisting a credential.

const IDENTITY_NAMESPACE = 'team';
const IDENTITY_ENTRY = 'cloudIdentity';

// Bumped only when the shape changes in a way a reader must notice. The
// discriminator is what makes the launch-time migration a strict no-op on an
// already-migrated profile (R6/C5) instead of a re-derivation every boot.
const IDENTITY_SCHEMA_VERSION = 1;

const IDENTITY_FIELDS = Object.freeze([
  'schemaVersion', 'orgId', 'uid', 'email', 'installId', 'deviceRowId', 'signedInAt',
]);

// Anything whose NAME looks like a credential. Checked by key, recursively, so
// `{ session: { access_token } }` is caught as surely as a top-level one.
const TOKEN_KEY_RE = /token|secret|password|apikey|api_key|jwt|credential/i;

/**
 * Refuse a payload that carries anything token-shaped (R3).
 * @param {object} record
 * @throws {Error} E_IDENTITY_TOKEN_LEAK
 */
function assertNoTokens(record, path = 'cloudIdentity') {
  if (!record || typeof record !== 'object') return;
  for (const [key, value] of Object.entries(record)) {
    if (TOKEN_KEY_RE.test(key)) {
      const err = new Error(
        `the cloud identity entry may never carry credentials; refused key "${path}.${key}" (R3: tokens live only in ('team','authSession'))`,
      );
      err.code = 'E_IDENTITY_TOKEN_LEAK';
      throw err;
    }
    if (value && typeof value === 'object') assertNoTokens(value, `${path}.${key}`);
  }
}

/**
 * Normalize a candidate identity into exactly the R3 shape — no extra keys
 * survive, so a caller cannot smuggle a field in by spelling it innocently.
 */
function shapeIdentity(input) {
  const src = (input && typeof input === 'object') ? input : {};
  // THE INPUT IS CHECKED FIRST, not only the result. Normalizing to the R3 field
  // list would silently DROP a credential a caller passed in, which is safe on
  // disk and dishonest at the boundary: the caller would go on believing the
  // token was persisted somewhere. Refusing loudly here is what turns "we strip
  // it" into "you may not send it".
  assertNoTokens(src, 'cloudIdentity(input)');
  const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
  const record = {
    schemaVersion: IDENTITY_SCHEMA_VERSION,
    orgId: str(src.orgId),
    uid: str(src.uid),
    email: str(src.email),
    installId: str(src.installId),
    deviceRowId: str(src.deviceRowId),
    signedInAt: str(src.signedInAt),
  };
  assertNoTokens(record);
  return record;
}

/** Is this a complete, usable identity? Missing anything → the app is not wired. */
function isComplete(record) {
  return !!(record
    && record.schemaVersion === IDENTITY_SCHEMA_VERSION
    && record.orgId
    && record.uid
    && record.installId
    && record.deviceRowId);
}

/**
 * Read the entry. NEVER THROWS: an unreadable store means "no identity", which
 * is sign-in, not a crash — the same doctrine `_resolveSyncIdentity` applies to
 * all three of its reads.
 */
function readIdentity(secretStore) {
  if (!secretStore || typeof secretStore.getEntry !== 'function') return null;
  try {
    const raw = secretStore.getEntry(IDENTITY_NAMESPACE, IDENTITY_ENTRY);
    if (!raw || typeof raw !== 'object') return null;
    return raw;
  } catch (_) {
    return null;
  }
}

/**
 * Write the entry. Throws on a store failure — the caller asked to establish an
 * identity and has to learn that it did not persist.
 */
async function writeIdentity(secretStore, input) {
  if (!secretStore || typeof secretStore.setEntry !== 'function') {
    const err = new Error('the secret store is unavailable; the cloud identity cannot be persisted');
    err.code = 'E_IDENTITY_STORE_UNAVAILABLE';
    throw err;
  }
  const record = shapeIdentity(input);
  await secretStore.setEntry(IDENTITY_NAMESPACE, IDENTITY_ENTRY, record);
  return record;
}

/** Delete the entry (sign-out). Best-effort: an absent entry is already the goal. */
async function clearIdentity(secretStore) {
  if (!secretStore || typeof secretStore.deleteEntry !== 'function') return false;
  try {
    await secretStore.deleteEntry(IDENTITY_NAMESPACE, IDENTITY_ENTRY);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Are two identities the same in every field that matters? Used by the launch
 * migration to decide "strict no-op" without comparing objects by eye.
 */
function sameIdentity(a, b) {
  if (!a || !b) return false;
  return IDENTITY_FIELDS.every((f) => (a[f] ?? null) === (b[f] ?? null));
}

module.exports = {
  IDENTITY_NAMESPACE,
  IDENTITY_ENTRY,
  IDENTITY_SCHEMA_VERSION,
  IDENTITY_FIELDS,
  assertNoTokens,
  shapeIdentity,
  isComplete,
  readIdentity,
  writeIdentity,
  clearIdentity,
  sameIdentity,
};
