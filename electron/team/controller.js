'use strict';

const { TEAM_ERROR_CODES, teamError } = require('./error-codes');
const { normalizeDeviceLabel, readActiveEpoch, readDeviceIdentity } = require('./identity');
const { generateDeviceKeys } = require('../shared/device-crypto');
const { describeRelayConfig, RELAY_CONFIG_REASONS } = require('./relay-config');

// FU-SY-4 — the legacy device-mesh engine is GONE from this tree.
//
// `electron/mesh/**` and the team-side ceremony modules it powered
// (snapshot-sync.js, join.js, revoke.js, org-bootstrap.js, pairing.js) were
// excised by owner ruling UF-OD-3/SD-56: wrong engine, retired relay protocol,
// server objects that never existed. Wave W1 had already made every one of those
// call paths fail closed with E_SYNC_LEGACY_PROTOCOL; this unit removes the code
// behind the gate so the refusal is STRUCTURAL rather than conditional.
//
// Every entry point that used to reach that engine — pairing, invites, joins,
// revoke, and the snapshot sync cycle — now raises this one terminal error. The
// code and the copy are W1's committed contract, verbatim: callers, the IPC
// envelope and the renderer see exactly what they saw before. A replacement v2
// sync client lands in a later phase; nothing here is a placeholder for it.
//
// tests/fu-sy-4-mesh-excision-gate.test.js makes the prohibition executable.
const LEGACY_PROTOCOL_CODE = 'E_SYNC_LEGACY_PROTOCOL';
const LEGACY_PROTOCOL_MESSAGE = 'Legacy team sync is unavailable because its retired relay protocol is not supported by this build.';
const LEGACY_TRANSPORT_MESSAGE = 'Legacy team sync is unavailable because its retired transport is not supported by this build.';

function _legacyProtocolError() {
  return teamError(LEGACY_PROTOCOL_CODE, LEGACY_PROTOCOL_MESSAGE);
}

function _safeCall(fn, fallback) {
  try { return fn(); } catch (_) { return fallback; }
}

function _loadSettings(store) {
  return _safeCall(() => store.loadSettings(), {});
}

function _secretStoreAvailable(secretStore) {
  try {
    return !!(secretStore && typeof secretStore.isAvailable === 'function' && secretStore.isAvailable());
  } catch (_) {
    return false;
  }
}

// A configuration fault is NOT an outage. Each relay-config reason maps to its
// own E_TEAM_CONFIG_* code so the user is told what is actually wrong instead of
// "the relay is currently unreachable" (Stage 1.2 step 3,
// docs/alpha/INTERNAL-IMPLEMENTATION-BREAKDOWN-v1.3.md:443-444).
const CONFIG_CODE_BY_REASON = Object.freeze({
  [RELAY_CONFIG_REASONS.MISSING]: TEAM_ERROR_CODES.CONFIG_MISSING,
  [RELAY_CONFIG_REASONS.PLACEHOLDER]: TEAM_ERROR_CODES.CONFIG_MISSING,
  [RELAY_CONFIG_REASONS.MALFORMED]: TEAM_ERROR_CODES.CONFIG_INVALID,
  [RELAY_CONFIG_REASONS.RETIRED_PROJECT]: TEAM_ERROR_CODES.CONFIG_RETIRED_PROJECT,
});

// ── identity-status verdict table (SD-50 / FU-SY-7) ──────────────────────────
//
// GW-2: the table and its own-property guard MOVED to ./identity-state.js,
// unchanged in every entry, because the v2 sync engine
// (electron/v2/sync/sync-driver.js) needs the identical reading of
// `public.sync_identity_status`'s eight states and a second copy of it would be a
// second definition of "removed from the team". Read that module's header for
// the whole vocabulary and for why only `membership_revoked` and
// `device_revoked` may become E_TEAM_REVOKED.
const { identityStateVerdict: _identityStateVerdict } = require('./identity-state');

// ── relay operation error classification (one shared point) ──────────────────
//
// Round-1 review F2: every relay-touching site used to blanket its failures into
// ONE code — signIn/_joinBegin/_joinPoll into E_TEAM_AUTH_FAILED, pairing/revoke/
// register into E_TEAM_OFFLINE — so a dead network on a perfectly good password
// read as "Check your email and password", and a genuinely rejected credential on
// a reachable relay could read as an outage. Both are false statements about the
// user's situation, which is the exact defect this unit exists to remove.
//
// The wire never even opened → E_TEAM_OFFLINE. The relay answered and refused →
// E_TEAM_AUTH_FAILED.

// errno values a failed connect/DNS/socket surfaces as, on the error itself or
// on its `cause` chain (undici wraps the real errno in `TypeError: fetch failed`).
const NETWORK_ERRNOS = Object.freeze(new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN',
  'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE', 'ECONNABORTED', 'UND_ERR_CONNECT_TIMEOUT',
]));

// ── CAUSE-CHAIN TRAVERSAL (round-1 review of C-1-F1, finding F2) ─────────────
//
// Both classification signals — the HTTP status and the transport verdict — can
// sit anywhere on an error's `cause` chain, because every layer between the wire
// and this function wraps: undici wraps the errno in `TypeError: fetch failed`,
// supabase-js wraps that, and any client library between them may wrap once more
// before the controller sees it. (This repo's own wrapper, `relayWrapError`, was
// deleted with the relay helpers it served — FU-SY-4 — but the shapes it produced
// are the same ones supabase-js and undici produce, and are still read here.)
//
// Both walks used to stop after five nodes (`depth > 4` / `depth <= 4`). Five
// wrappers is not exotic, and the cap was silent: a `status: 503` at depth 5 was
// invisible, `_httpStatusOf` returned null, the classifier fell through to the
// transport heuristic and reported E_TEAM_OFFLINE — "the relay is currently
// unreachable" about a relay that had just answered 503. That is the same false
// statement the F2 mapping table below exists to remove, and worse, the
// documented contract said a status wins WHEREVER it sits. The code did not
// implement the claim; the claim is the one that was right.
//
// So the traversal is now the WHOLE chain — bounded, and honestly described as
// bounded rather than called "full":
//
//   * a `visited` set terminates a cyclic chain. `a.cause = b; b.cause = a` is
//     cheap to build by accident the moment a wrapper re-attaches its own cause,
//     and an unbounded walk over one hangs the main process.
//   * MAX_CAUSE_DEPTH caps a chain that is long but acyclic. 64 is far past any
//     wrapper stack this system can produce (the deepest in-repo is four) and
//     small enough that a pathological error costs nothing measurable.
//
// If a signal sits deeper than 64 wrappers, it is not found — that is the honest
// statement of the guarantee, and it is what the ledger and the comments claim.
const MAX_CAUSE_DEPTH = 64;

// Yields each object on the chain, head first, stopping at a repeat or the bound.
function* _causeChain(err) {
  const visited = new Set();
  let node = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (!node || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);
    yield node;
    node = node.cause;
  }
}

// Truthy (and human-readable, for the OFFLINE message) when `err` is a transport
// failure rather than an answer from the relay. Walks the `cause` chain, which is
// where fetch keeps the real errno.
function _networkFailureReason(err) {
  for (const node of _causeChain(err)) {
    const code = typeof node.code === 'string' ? node.code.toUpperCase() : '';
    if (code && NETWORK_ERRNOS.has(code)) return code;

    const name = String(node.name || '');
    // AbortError/TimeoutError: the request was cut off before an answer arrived.
    // AuthRetryableFetchError: supabase-js's OWN class for "the transport failed",
    // and it is RETURNED in `{ error }` rather than thrown — the shape that made
    // the original signIn bug invisible.
    if (name === 'AbortError' || name === 'TimeoutError' || name === 'AuthRetryableFetchError') return name;

    const message = String(node.message || '');
    if (/fetch failed|failed to fetch|network ?(request )?(error|failed)|load failed|socket hang up|getaddrinfo/i.test(message)) {
      return message;
    }
  }
  return null;
}

// The keys an answered status can arrive under. `relayStatus` is this system's
// own (`_relayStatusError`), so a re-wrapped typed error still reports the status
// the relay actually gave instead of degrading to an outage claim.
//
// Read with plain property access ON PURPOSE: `node[key]` resolves OWN and
// INHERITED properties alike, and enumerable and non-enumerable alike. supabase-js
// defines `status` on its error classes; an `Object.assign`-built double defines
// it as an own enumerable; a getter defines it as neither. All three are read the
// same way, so no status is missed for having been declared the other way.
const STATUS_KEYS = Object.freeze(['status', 'statusCode', 'relayStatus']);

// The relay answered with an HTTP status. Walks the whole (bounded, cycle-guarded)
// `cause` chain, because a client library wrapping a Supabase `{ error }` keeps
// the original as `cause` (round-2 F4) and nothing constrains how many times that
// happens.
//
// A status of 0 — supabase-js's marker on its transport error — is NOT an HTTP
// answer and is skipped by the 100..599 range check rather than read as one.
function _httpStatusOf(err) {
  for (const node of _causeChain(err)) {
    for (const key of STATUS_KEYS) {
      const status = Number(node[key]);
      if (Number.isFinite(status) && status >= 100 && status < 600) return status;
    }
  }
  return null;
}

// ── F2 MAPPING TABLE (round-2 review) ────────────────────────────────────────
//
// Round 1 replaced "everything is AUTH_FAILED" with "4xx is AUTH_FAILED", which
// is the same lie with a smaller blast radius: a 402 (billing), a 403 that is an
// org restriction rather than a credential, a 429 (rate limit) and Supabase's
// 540 (project paused) all told the user to check an email and password that
// were never wrong, and left them re-typing a correct password forever. The
// mapping is now explicit and total:
//
// The rows are read IN ORDER, and the order is itself a claim (round-3 F2): an
// explicit HTTP status is direct evidence that the relay answered and therefore
// outranks every transport signal, all of which are inferences from a message,
// an errno or a class name. Transport is consulted last — only when NO status is
// present on the error or anywhere in its cause chain, at ANY depth up to the
// documented MAX_CAUSE_DEPTH bound (see `_causeChain`; the walk used to give up
// after five nodes, which is round-1-of-C-1-F1 finding F2).
//
//   | signal                                                   | code                |
//   |----------------------------------------------------------|---------------------|
//   | AUTH endpoint, 401                                        | E_TEAM_AUTH_FAILED  |
//   | AUTH endpoint, 400 + invalid_credentials / invalid_grant   | E_TEAM_AUTH_FAILED  |
//   | AUTH endpoint, no status + an invalid-credentials body     | E_TEAM_AUTH_FAILED  |
//   | ANY other HTTP status, from ANY endpoint — 400 non-        | E_TEAM_RELAY_ERROR  |
//   |   credential, 402, 403, 404, 409, 422, 429, 5xx, 540       |   (+ relayStatus)   |
//   | NO status anywhere, and the transport never got an answer  | E_TEAM_OFFLINE      |
//   |   (errno / abort / DNS / AuthRetryableFetchError /          |                     |
//   |   "fetch failed")                                           |                     |
//   | nothing classifiable                                       | the site's fallback |
//
// Two invariants hold this shape in place, and both have their own tests:
//   * NO path maps infrastructure or a restriction to AUTH_FAILED. Only the AUTH
//     endpoint can produce a credential verdict, because only the AUTH endpoint
//     is ever handed a credential.
//   * `fallback` defaults to RELAY_ERROR, never AUTH_FAILED. An error the
//     classifier cannot explain is not evidence about the user's password.
//
// A 5xx is RELAY_ERROR rather than OFFLINE deliberately: the relay ANSWERED, so
// "currently unreachable" would be false, and the status number tells the
// operator far more than an outage claim does. E_TEAM_OFFLINE keeps its one
// honest meaning — the wire never opened.
//
// A non-auth 401/403 (PostgREST RLS, an expired JWT on a data call) also lands
// in RELAY_ERROR. That is not a downgrade: the sync lane already resolves an
// expired session through `_relayMembershipState()`'s 'auth-dead' branch, which
// still yields AUTH_FAILED from evidence rather than from a guess about a status
// code that PostgREST also returns for reasons that have nothing to do with the
// user's credentials.
const CREDENTIAL_REJECTION_RE = /invalid[_ -]?(login[_ -]?)?(credentials|grant|password)|bad[_ -]?credentials/i;

// Only the AUTH endpoint (GoTrue: signInWithPassword / refreshSession) can
// return a verdict ON A CREDENTIAL, because it is the only endpoint given one.
function _isCredentialRejection(err, status, endpoint) {
  if (endpoint !== 'auth') return false;
  if (status === 401) return true;
  if (status !== 400 && status !== null) return false;
  // Credential evidence can be wrapped by the same layers as status and
  // transport evidence. Use the shared bounded, cycle-safe traversal so the
  // mapping table does not silently stop recognizing invalid_credentials after
  // five wrappers while the other two signals continue to depth 64.
  for (const node of _causeChain(err)) {
    const code = typeof node.code === 'string' ? node.code : '';
    const message = typeof node.message === 'string' ? node.message : '';
    if (CREDENTIAL_REJECTION_RE.test(code) || CREDENTIAL_REJECTION_RE.test(message)) return true;
  }
  return false;
}

// Status number ONLY — no URL, no host, no response body. `safeMessage()` builds
// the renderer copy from `relayStatus`.
function _relayStatusError(status) {
  return teamError(
    TEAM_ERROR_CODES.RELAY_ERROR,
    `The team relay rejected the request with status ${status}.`,
    { relayStatus: status }
  );
}

function _readTeamSession(secretStore) {
  if (!secretStore || typeof secretStore.getEntry !== 'function') return null;
  return _safeCall(() => secretStore.getEntry('team', 'session'), null);
}

function _isoNow(nowFn) {
  const value = typeof nowFn === 'function' ? nowFn() : Date.now();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
  }
  const ms = Number(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

// FU-SY-4 removed three pairing-era local writers from this module:
//
//   _slugifyOrgName / _insertOrgRows  — seeded organizations + the local
//       migration-040 org_members admin row at the moment _finalizePairing
//       created an org on the retired relay.
//   _upsertRemotePeerRow              — recorded the roster↔relay identity
//       mapping for a member admitted through approveJoin.
//   _markPeerRevokedAndBumpEpoch      — mirrored a completed relay rekey into
//       sync_peers + mesh_org after revokeMember succeeded.
//
// All three were reachable only from ceremonies this unit deleted, and every one
// of them WROTE to the local team tables. Leaving unreachable writers against
// mesh_org / sync_peers / org_members in the tree is exactly the hazard owner
// rulings SD-61/SD-53 forbid, so they went with their callers. Nothing in this
// build creates, mutates or removes those rows any more; the reader below is all
// that is left, and tests/fu-sy-4-legacy-rows-preserved.test.js proves the
// excision ships no destructive step against them.

// Read a roster row's stored relay identity ({ userId, orgPeerId, sealPub }) —
// the mapping recorded by _upsertRemotePeerRow (peer join) or _insertOrgRows
// (self, via the session's own orgPeerId — merged in by the caller).
function _readPeerRelayIdentity(db, deviceId) {
  if (!db || !deviceId) return null;
  return _safeCall(() => {
    const row = db.prepare('SELECT payload_json FROM sync_peers WHERE peer_id = ?').get(deviceId);
    if (!row) return null;
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) { payload = {}; }
    return {
      userId: payload.userId || null,
      orgPeerId: payload.orgPeerId || null,
      sealPub: payload.sealPub || null,
    };
  }, null);
}

function _readMeshOrg(db) {
  if (!db) return null;
  return _safeCall(() => {
    const row = db.prepare('SELECT org_id, owner_peer_id, epoch, payload_json FROM mesh_org LIMIT 1').get();
    if (!row) return null;
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) { payload = {}; }
    return {
      orgId: row.org_id,
      orgName: payload.orgName || payload.name || 'GreenDoorArtists',
      ownerPeerId: row.owner_peer_id || null,
      epoch: Number.isSafeInteger(row.epoch) ? row.epoch : Number(row.epoch || 0),
    };
  }, null);
}

function _readPeers(db, selfPeerId) {
  if (!db) return [];
  return _safeCall(() => {
    const rows = db.prepare(`
      SELECT peer_id, device_label, last_seen_at, is_current_member, revoked_at
        FROM sync_peers
       ORDER BY is_current_member DESC, last_seen_at DESC, device_label COLLATE NOCASE
    `).all();
    return rows.map((row) => {
      const revoked = row.revoked_at != null || Number(row.is_current_member) === 0;
      return {
        deviceId: row.peer_id,
        deviceLabel: normalizeDeviceLabel(row.device_label || row.peer_id),
        isSelf: !!(selfPeerId && row.peer_id === selfPeerId),
        lastSeenAt: row.last_seen_at ? Date.parse(row.last_seen_at) || null : null,
        presence: revoked ? 'offline' : 'offline',
        revoked,
        epoch: 0,
      };
    });
  }, []);
}

function _countPendingDeltas(db) {
  if (!db) return 0;
  return _safeCall(() => {
    const row = db.prepare('SELECT COUNT(*) AS n FROM sync_oplog').get();
    return Number(row && row.n || 0);
  }, 0);
}

function _flattenFreshnessBoard(board) {
  const freshness = [];
  for (const artist of board && board.artists || []) {
    for (const persona of artist.personas || []) {
      for (const conn of persona.connections || []) {
        freshness.push({
          accountId: artist.accountId,
          platformKey: conn.platformKey,
          personaId: persona.personaId || null,
          lane: conn.sourceTier || conn.basePlatform || 'unknown',
          artistName: artist.name || 'Untitled artist',
          personaName: persona.personaId ? persona.label || null : null,
          lastSyncedAt: conn.lastCapturedSyncedAt ? Date.parse(conn.lastCapturedSyncedAt) || null : null,
          syncedByDeviceId: conn.freshestPeerId || null,
          syncedByLabel: conn.freshestPeerLabel || null,
          source: 'syncedClock',
          status: conn.status || 'never',
          rowCount: Number(conn.rowCount || 0),
          captureOutcome: conn.captureOutcome || null,
          // The passive for-Artists lane: an unrostered heartbeat has no live
          // account_platforms row, and a passive capture session is shared per
          // base platform across artists. Both are carried through verbatim —
          // `sharedSession` stays null for rostered/scrape rows.
          rostered: conn.rostered !== false,
          sharedSession: typeof conn.sharedSession === 'boolean' ? conn.sharedSession : null,
        });
      }
    }
  }
  return freshness;
}

function createTeamController({ secretStore = null, app = null, deps = {} } = {}) {
  const listeners = new Set();
  const store = deps.store || require('../store');
  const getDbSafe = deps.getDbSafe || (() => require('../v2/db/helpers/db-safe').getDbSafe());
  const now = deps.now || (() => Date.now());
  const hasDeviceKeyStoreDep = Object.prototype.hasOwnProperty.call(deps, 'deviceKeyStore');
  const deviceKeyStore = hasDeviceKeyStoreDep ? deps.deviceKeyStore : _safeCall(() => {
    const { createDeviceKeyStore } = require('../store/device-key-store');
    if (app && typeof app.getPath === 'function') {
      return createDeviceKeyStore({ userDataDir: app.getPath('userData') });
    }
    return createDeviceKeyStore();
  }, null);

  let lastError = null;
  let pendingSas = null;
  // The LAST OBSERVED answer from `public.sync_identity_status`, or null when
  // this process has never had one (or the most recent probe failed). It is a
  // record of an observation, never a claim about the present: `_statusSnapshot`
  // is synchronous and local, and nothing here may make it perform a network op.
  // Shape: `{ state, deviceId, evidenceWriter }` with `evidenceWriter` true only
  // when the server said `active` AND flagged this device as the writer.
  let lastIdentityStatus = null;
  // FU-SY-6 merge resolution: NEITHER side's cache survives. `pendingJoin` and
  // `_cachedRelay` belonged to the join ceremony and the deleted mesh relay
  // client (FU-SY-4). `_cachedSupabase` was this controller's own client cache,
  // and it is dead now that `_getSupabase()` reads through the shared
  // cloud-session authority below — one writer of ('team','authSession').
  // B12 (DEEP-030): syncNow() coalescing. A manual "Sync now" click and the
  // ambient scheduled tick can both call syncNow() at nearly the same moment,
  // racing two independent push/pull cycles onto the same relay/oplog. This
  // in-flight promise (s3-iso's design, mirrored from connectors/token-cache.js
  // getOrMint) makes a second concurrent call join the FIRST call's promise
  // instead of starting its own cycle — both callers resolve/reject with the
  // exact same result. A call that arrives AFTER the in-flight one has settled
  // (success or failure) always starts a fresh cycle.
  let _syncInFlight = null;

  // The shared Supabase client (auth + relay run on the same client so the relay
  // ops carry the signed-in user's JWT for RLS). Injected in tests; built from
  // the gitignored .env.mesh config otherwise. null when unconfigured.
  // Typed view of the relay configuration. An injected client (tests, and the
  // hermetic in-memory relay) IS the configuration, so it short-circuits to ok.
  function _describeConfig() {
    // Explicit test seam: lets a suite force a reason without depending on which
    // .env.mesh happens to exist on the machine running the tests.
    if (typeof deps.describeRelayConfig === 'function') return deps.describeRelayConfig();
    if (deps.supabase) {
      return { ok: true, reason: RELAY_CONFIG_REASONS.OK, field: null, message: null };
    }
    return describeRelayConfig();
  }

  // The typed configuration error, or null when the config is fine.
  function _configError() {
    const cfg = _describeConfig();
    if (cfg.ok) return null;
    return teamError(
      CONFIG_CODE_BY_REASON[cfg.reason] || TEAM_ERROR_CODES.CONFIG_INVALID,
      cfg.message || 'Team & Devices relay configuration is invalid.'
    );
  }

  // Single place that decides WHY the relay is unusable. E_TEAM_OFFLINE is
  // reserved for a well-configured relay we genuinely could not reach; anything
  // caused by configuration surfaces as its own E_TEAM_CONFIG_* code.
  function _relayUnavailableError(offlineMessage) {
    return _configError() || teamError(TEAM_ERROR_CODES.OFFLINE, offlineMessage);
  }

  // THE single classification point for a relay operation that failed. Every
  // relay-touching catch block funnels through here instead of hard-coding one
  // code, so the causes stay distinguishable — see the F2 MAPPING TABLE above
  // for the exact signal→code rules. Configuration precedence is added by
  // `_relayOpError`: if the relay was never usable as configured, nothing
  // downstream is evidence of anything else.
  //
  // `endpoint` is 'auth' only at the GoTrue call sites; everywhere else it stays
  // 'relay', which makes an AUTH_FAILED verdict structurally impossible there.
  //
  // `fallback` is the code for an error that fits no signature. It defaults to
  // RELAY_ERROR — never AUTH_FAILED. `fallback: null` means "I have no honest
  // classification for this one": the function returns null and the caller keeps
  // its original error.
  //
  // `err` may be a THROWN error or a RETURNED `{ error }` from supabase-js; both
  // shapes carry the same name/status/cause fields, so both classify identically.
  // Used directly (without config precedence) by the one site that already holds
  // a RESOLVED relay object (`_syncNowInner`), where the config cannot be the
  // cause — a relay only resolves when the config was fine or one was injected.
  function _classifyRelayFailure(err, {
    offlineMessage,
    authMessage,
    relayMessage = null,
    endpoint = 'relay',
    fallback = TEAM_ERROR_CODES.RELAY_ERROR,
  } = {}) {
    // PostgREST schema/contract answers are terminal evidence that this client
    // is speaking the retired relay protocol. They are not transport failures:
    // the service answered, and retrying the same request cannot repair a
    // missing table, column, privilege, or schema-cache entry. Read both a
    // wrapper's `relayCode` and the original error's `code` across the bounded
    // cause chain, because either shape can arrive depending on how many client
    // layers wrapped it. Defensive by design: this branch is W1 classification
    // territory and stays even though FU-SY-4 deleted this repo's own wrapper.
    const legacyProtocolCodes = new Set(['PGRST204', 'PGRST205', '42P01', '42501']);
    for (const node of _causeChain(err)) {
      const relayCode = typeof node.relayCode === 'string'
        ? node.relayCode.toUpperCase()
        : (typeof node.code === 'string' ? node.code.toUpperCase() : '');
      if (legacyProtocolCodes.has(relayCode)) {
        return teamError(
          'E_SYNC_LEGACY_PROTOCOL',
          'Legacy team sync is unavailable because its retired relay protocol is not supported by this build.',
          { cause: err },
        );
      }
    }

    // ORDER IS THE CONTRACT (round-3 review F2). An explicit HTTP status wins
    // over every transport heuristic, because a status is DIRECT evidence that
    // the relay answered, while the transport signals are inference from a
    // message string, an errno or a class name — any of which a wrapper can
    // carry alongside a real answer. Read the two rounds together: a supabase-js
    // error whose message is "fetch failed" and whose `status` is 503 used to be
    // classified transport-first and reported as E_TEAM_OFFLINE — "the relay is
    // currently unreachable" about a relay that had just answered 503. That is
    // the same class of false statement this unit exists to remove, only now
    // aimed at the operator instead of the user.
    //
    // So: status (direct) → credential verdict (auth endpoint only) → transport
    // (inference), and transport is consulted ONLY when no status is present
    // anywhere on the error or its cause chain — at any depth the bounded,
    // cycle-guarded `_causeChain` walk reaches, which is up to MAX_CAUSE_DEPTH
    // (64) wrappers, not the five it stopped at before — which is exactly where
    // the wire genuinely never opened.
    const status = _httpStatusOf(err);
    if (_isCredentialRejection(err, status, endpoint)) {
      return teamError(TEAM_ERROR_CODES.AUTH_FAILED, authMessage);
    }
    if (status !== null) return _relayStatusError(status);
    if (_networkFailureReason(err)) {
      return teamError(TEAM_ERROR_CODES.OFFLINE, offlineMessage);
    }
    if (!fallback) return null;
    if (fallback === TEAM_ERROR_CODES.OFFLINE) return teamError(fallback, offlineMessage);
    if (fallback === TEAM_ERROR_CODES.AUTH_FAILED) return teamError(fallback, authMessage);
    return teamError(fallback, relayMessage || 'The team relay could not complete the request.');
  }

  function _relayOpError(err, opts) {
    return _configError() || _classifyRelayFailure(err, opts);
  }

  // FU-SY-6 merge resolution: the lane's `_relayCall` wrapper is NOT grafted.
  // It existed to classify failures escaping the owner pairing/invite/join
  // ceremony call sites, and FU-SY-4 deleted every one of those sites — the
  // ceremony entry points are terminal E_SYNC_LEGACY_PROTOCOL refusals now, so
  // the wrapper would have no caller.

  // The desktop cloud-session authority (breakdown v1.3 §2.4). The memoized
  // client, the session rehydration and the rotated-refresh-token write-back
  // live in electron/cloud/cloud-session.js; the controller is a consumer of
  // them. The module's dependencies are the secret store and the relay-config
  // description only — no controller state, and no client is handed to it that
  // it did not either mint or receive per call.
  //
  // U1 / R7 — THE INSTANCE IS NOW INJECTABLE, AND THE APP INJECTS ONE.
  // `electron/ipc-handlers.js` passes the single shared session so that the sync
  // token supplier and the identity orchestrator read through the SAME client
  // this controller signs in on. That is what lets the sync engine hold a token
  // that is actually current without ever standing up a second authority over
  // `('team','authSession')` — the failure mode that revoked the owner's session
  // family on 2026-07-05. When nothing is injected (every existing test, and any
  // caller building a controller over its own store) the controller mints its own
  // exactly as before: this is a widening, not a behaviour change.
  const cloudSession = deps.cloudSession || require('../cloud/cloud-session').createCloudSession({
    secretStore,
    describeConfig: _describeConfig,
  });

  function _getSupabase() {
    if (deps.supabase) return deps.supabase;
    return cloudSession.getClient();
  }

  function _readAuthSession() {
    if (!secretStore || typeof secretStore.getEntry !== 'function') return null;
    return _safeCall(() => secretStore.getEntry('team', 'authSession'), null);
  }

  // Best-effort: re-hydrate a stored Supabase auth session onto the client so
  // relay ops are authenticated. An expired session just means the user must
  // sign in again — never throw here.
  //
  // IMPORTANT: Supabase ROTATES the refresh token whenever setSession refreshes
  // an expired access token. If the rotated tokens are not persisted back, the
  // next restore reuses the OLD refresh token and GoTrue's reuse detection
  // revokes the entire session family — silently killing the stored sign-in
  // (this is exactly what expired the owner's production session on 2026-07-05).
  // The rotation write-back — response-time AND background — now belongs to the
  // cloud-session authority, which also serializes it and rejects a stale
  // overwrite. This wrapper keeps the controller's own contract: it returns the
  // client it was given, and it never throws.
  async function _restoreSession(sb) {
    await cloudSession.restore(sb);
    return sb;
  }

  // The only caller is `_syncNowInner`, BELOW its terminal legacy gate. There is
  // no longer a relay client to construct: `electron/mesh/relay-supabase.js` was
  // deleted with the engine, so the retired client cannot be required into the
  // process by any path. An injected relay (hermetic tests only) still resolves.
  async function _resolveRelay() {
    if (deps.relay) return deps.relay;
    if (typeof deps.createRelay === 'function') return deps.createRelay();
    return null;
  }

  // Sign in to the relay with the owner-provisioned email + password (Supabase
  // Auth). The session is persisted in the secret store so relay ops authenticate
  // and survive restarts (auto-refreshed).
  async function signIn({ email, password } = {}) {
    _requireEncryption();
    const sb = _getSupabase();
    if (!sb || !sb.auth || typeof sb.auth.signInWithPassword !== 'function') {
      throw _relayUnavailableError('Team relay is not reachable.');
    }
    // The ONE site tagged `endpoint: 'auth'` — the only place a credential is
    // handed to the relay, and therefore the only place a credential verdict can
    // honestly come from. `relayMessage` exists so a non-credential refusal here
    // never borrows the "check your email and password" copy.
    const SIGN_IN_ERRORS = {
      endpoint: 'auth',
      offlineMessage: 'Could not reach the team relay to sign in.',
      authMessage: 'Sign-in failed. Check your email and password.',
      relayMessage: 'The team relay refused the sign-in request for a reason unrelated to your credentials.',
    };
    // THE SESSION GENERATION IS CLAIMED HERE, BEFORE THE RPC (S2-P4-F1,
    // round-3 residual R3-1). Claiming it at persistence — inside `adopt()` —
    // covered a sign-in from the moment it wrote and left the round-trip in
    // front of that write covered by nothing: with `signInWithPassword` in
    // flight, a signOut/unpair completed with nothing queued to order it
    // against, and the sign-in's later adoption opened a NEW generation that no
    // guard could refuse — a desktop that had reported itself signed out held a
    // live refresh token again. `beginSignIn()` binds this attempt to the
    // session it STARTED in, so a sign-out anywhere in the window refuses it.
    const attempt = cloudSession.beginSignIn();
    let result;
    try {
      result = await sb.auth.signInWithPassword({
        email: String(email || '').trim(),
        password: String(password || ''),
      });
    } catch (err) {
      // A dead network here is NOT a wrong password (F2). supabase-js throws on
      // some transport failures and returns AuthRetryableFetchError in `error`
      // on others, so both arms classify through the same point.
      throw _relayOpError(err, SIGN_IN_ERRORS);
    }
    if (!result || result.error || !result.data || !result.data.session) {
      throw _relayOpError(result && result.error, SIGN_IN_ERRORS);
    }
    const { session, user } = result.data;
    // Persisting the new session goes through the cloud-session authority, NOT
    // straight to the secret store (S2-P4 round-2 review F1). A direct
    // `setEntry` here is outside the serialized write chain that owns this
    // entry, and both directions of that boundary were reproducible against this
    // controller: a sign-in whose keychain write was blocked completed AFTER a
    // signOut/unpair and put the session back (the desktop said signed out and
    // was signed in), and a background rotation of the PREVIOUS session, blocked
    // mid-write, landed after this sign-in and overwrote the new user's entry
    // with the old user's identity. `adopt()` joins the same chain and opens a
    // new session generation, so the older writes are ordered behind it and
    // refused rather than applied to a session they never belonged to.
    //
    // A REFUSED adoption is not an error to raise: it means the user ended this
    // session themselves while the sign-in was in flight, and the honest report
    // is the state that actually resulted. `_statusSnapshot()` reads the store,
    // so a refused adoption reports signed-out — never a session that is not
    // there.
    await attempt.adopt({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      email: (user && user.email) || email || null,
      userId: (user && user.id) || null,
      signedInAt: _isoNow(now),
    });
    lastError = null;
    const next = _statusSnapshot();
    _emit({ type: 'status', status: next });
    return next;
  }

  async function signOut() {
    const sb = _getSupabase();
    try { if (sb && sb.auth && typeof sb.auth.signOut === 'function') await sb.auth.signOut(); } catch (_) { /* best-effort */ }
    // Clearing goes through the cloud-session authority, NOT straight to the
    // secret store (S2-P4 round-1 review F3). A direct `deleteEntry` here is
    // outside the serialized write chain that owns this entry, so a rotation
    // write already in flight — a background TOKEN_REFRESHED whose `setEntry`
    // is blocked in the keychain — completed AFTER the delete and put the
    // session back: the user pressed sign out, the desktop said signed out, and
    // then it was signed in again with a live refresh token. `clear()` joins the
    // same chain, so it is ordered after the pending rotation and deletes what
    // that rotation wrote, and any rotation arriving afterwards finds no session
    // to rotate and is refused.
    await cloudSession.clear().catch(() => false);
    // The identity observation was made AS the account that just signed out, so
    // it dies with the session. Without this, the very next emitted status pairs
    // authState:'signed-out' with identityState:'active' and evidenceWriter:true
    // — a signed-out device still claiming to be the org's live evidence writer.
    // Placed before the snapshot for the same reason `unpair()` places it before
    // its own: the emitted status must already be the truthful one.
    lastIdentityStatus = null;
    const next = _statusSnapshot();
    _emit({ type: 'status', status: next });
    return next;
  }

  async function _ensureIdentity(label = null) {
    const current = readDeviceIdentity(deviceKeyStore);
    const normalizedLabel = normalizeDeviceLabel(label || (current && current.deviceLabel) || undefined);
    if (current && current.deviceId && current.signPub && current.sealPub) {
      if (label && deviceKeyStore && typeof deviceKeyStore.setIdentity === 'function') {
        const raw = _safeCall(() => deviceKeyStore.getIdentity(), null);
        if (raw && raw.deviceLabel !== normalizedLabel) {
          await deviceKeyStore.setIdentity({ ...raw, deviceLabel: normalizedLabel });
          return { ...raw, deviceLabel: normalizedLabel };
        }
      }
      return { ...current, deviceLabel: normalizedLabel };
    }
    const identity = generateDeviceKeys(normalizedLabel);
    if (deviceKeyStore && typeof deviceKeyStore.setIdentity === 'function') {
      await deviceKeyStore.setIdentity(identity);
    }
    return identity;
  }

  function _encryptionAvailable() {
    return _secretStoreAvailable(secretStore)
      && (!deviceKeyStore || typeof deviceKeyStore.isAvailable !== 'function' || deviceKeyStore.isAvailable());
  }

  function _requireEncryption() {
    if (!_encryptionAvailable()) {
      throw teamError(
        TEAM_ERROR_CODES.ENCRYPTION_UNAVAILABLE,
        'Team & Devices requires OS-backed encryption before pairing or syncing.'
      );
    }
  }

  function _statusSnapshot() {
    const settings = _loadSettings(store);
    const db = getDbSafe();
    const meshOrg = _readMeshOrg(db);
    const identity = readDeviceIdentity(deviceKeyStore);
    const session = _readTeamSession(secretStore);
    const authSession = _readAuthSession();
    const paired = !!(meshOrg && identity && session);
    // A leave attempt spans four independent stores. The durable marker is set
    // before any destructive step and cleared only after every invariant is
    // verified, so a restart can expose the retry without falsely classifying a
    // normal signed-in-but-not-yet-paired session as partial cleanup.
    const cleanupPending = settings.teamUnpairCleanupPending === true;
    const enabled = !!(!cleanupPending && paired && settings.teamSyncEnabled !== false && settings.teamSyncEnabled);
    const members = _readPeers(db, identity && identity.deviceId);
    const epoch = readActiveEpoch(deviceKeyStore) || (meshOrg && meshOrg.epoch) || 0;
    // Additive fail-loud fields (Stage 1.2 step 3/5): the renderer must be able
    // to tell "unconfigured/misconfigured" from "unreachable". relayConfigError
    // carries the CODE only — never the URL, the key, or any env value.
    const relayConfig = _describeConfig();
    const relayConfigError = relayConfig.ok
      ? null
      : (CONFIG_CODE_BY_REASON[relayConfig.reason] || TEAM_ERROR_CODES.CONFIG_INVALID);

    return {
      enabled,
      paired,
      online: false,
      relayConfigured: relayConfig.ok,
      relayConfigError,
      orgId: meshOrg ? meshOrg.orgId : null,
      orgName: meshOrg ? meshOrg.orgName : null,
      deviceId: identity ? identity.deviceId : null,
      deviceLabel: identity ? identity.deviceLabel : null,
      authState: cleanupPending ? 'cleanup-pending' : (authSession ? 'signed-in' : 'signed-out'),
      cleanupPending,
      relayState: authSession ? 'idle' : 'offline',
      epoch,
      lastSyncAt: typeof settings.teamLastSyncAt === 'number' ? settings.teamLastSyncAt : null,
      lastError,
      members,
      pendingDeltas: _countPendingDeltas(db),
      encryptionAvailable: _encryptionAvailable(),
      clockSynced: false,
      sasPending: pendingSas,
      // FU-SY-7 — the last answer `public.sync_identity_status` gave, carried
      // into the shape the adapters already read. Additive and passive: no UI is
      // invented for it here, and NOTHING in this snapshot performs a network op
      // to populate it. `identityState` is null until a probe has actually run,
      // which is the honest reading of "not observed"; it is never inferred.
      // `evidenceWriter` is true only on an observed `active` whose
      // `evidence_writer` was true — false on every other state, including a
      // never-probed one, because 0007 returns the field on `active` alone.
      identityState: lastIdentityStatus ? lastIdentityStatus.state : null,
      identityDeviceId: lastIdentityStatus ? lastIdentityStatus.deviceId : null,
      evidenceWriter: !!(lastIdentityStatus && lastIdentityStatus.evidenceWriter),
    };
  }

  function _emit(event) {
    const evt = {
      type: event && event.type || 'status',
      at: Date.now(),
      ...(event || {}),
    };
    for (const fn of listeners) {
      try { fn(evt); } catch (_) { /* listener failure must not break IPC */ }
    }
  }

  function _rememberError(err) {
    lastError = err && typeof err.code === 'string' ? err.code : 'team_internal_error';
    _emit({ type: 'error', code: lastError });
  }

  function onEvent(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getStatus() {
    return _statusSnapshot();
  }

  async function enable() {
    _requireEncryption();
    const status = _statusSnapshot();
    if (!status.paired) throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Device is not paired.');
    if (store.savePartialSettings) await store.savePartialSettings({ teamSyncEnabled: true });
    const next = _statusSnapshot();
    _emit({ type: 'status', status: next });
    return next;
  }

  async function disable() {
    if (store.savePartialSettings) await store.savePartialSettings({ teamSyncEnabled: false });
    const next = _statusSnapshot();
    _emit({ type: 'status', status: next });
    return next;
  }

  // ── RETIRED PAIRING CEREMONY ────────────────────────────────────────────
  //
  // pairBegin/pairComplete/confirmSas drove the mesh pairing ceremony: a local
  // SAS challenge for create-org, the relay claim_invite handshake for join-org,
  // and the org bootstrap that wrote the org to the retired relay. Every module
  // behind them (electron/team/pairing.js, join.js, org-bootstrap.js and the
  // SAS/sealed-DEK crypto in electron/mesh/crypto.js) is deleted — owner ruling
  // SD-52: the pairBegin/SAS/encrypted-DEK ceremony dies with the mesh and is
  // never ported. `_requireEncryption()` still runs first so an unencrypted
  // machine keeps hearing about THAT before anything else, exactly as before.
  //
  // CONFIGURATION PRECEDENCE IS PRESERVED. Round-3 F5 (tests/relay-config-fail-
  // loud.test.js) settled the ORDER in which a user learns what is wrong with a
  // relay-touching entry point: a build that was never configured, and a user
  // who never signed in, hear about THAT before anything downstream. Those two
  // faults are still true statements about this build, so the checks stay ahead
  // of the terminal refusal at EVERY entry below — all three pairing entries and
  // every owner entry point further down. `pairComplete` and `confirmSas` are
  // still wired to live IPC channels (electron/team/ipc-handlers.js PAIR_COMPLETE
  // / PAIR_SAS_CONFIRM), so skipping the precedence check there would have been a
  // real regression on a reachable surface, not a theoretical one.
  function _requireRelayReachableAndSignedIn(authMessage) {
    const supabase = _getSupabase();
    if (!supabase) throw _relayUnavailableError('Team relay is not reachable.');
    const auth = _readAuthSession();
    if (!auth || !auth.userId) throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, authMessage);
  }

  async function pairBegin({ mode } = {}) {
    _requireEncryption();
    if ((mode || 'join-org') === 'join-org') {
      _requireRelayReachableAndSignedIn('Sign in to the relay before joining a team.');
    }
    throw _legacyProtocolError();
  }

  // The create-org completion path. _finalizePairing checked the relay client and
  // the auth session before it could bootstrap an org, in that order; those two
  // checks are what round-3 F5 pinned, and they survive the ceremony's deletion.
  async function pairComplete(_payload) {
    _requireEncryption();
    _requireRelayReachableAndSignedIn('Sign in to the relay before creating a team.');
    throw _legacyProtocolError();
  }

  async function confirmSas(_payload) {
    _requireEncryption();
    _requireRelayReachableAndSignedIn('Sign in to the relay before creating a team.');
    throw _legacyProtocolError();
  }

  async function unpair() {
    _requireEncryption();
    let db = null;
    try { db = getDbSafe(); } catch (_) { /* handled by the capability preflight below */ }
    const canDeleteSecrets = !!(secretStore
      && typeof secretStore.deleteEntry === 'function'
      && typeof secretStore.getEntry === 'function');
    const canClearKeys = !!(deviceKeyStore
      && typeof deviceKeyStore.clearAll === 'function'
      && typeof deviceKeyStore.getIdentity === 'function');
    const canClearMesh = !!(db && typeof db.exec === 'function' && typeof db.prepare === 'function');
    const canSaveSettings = !!(store
      && typeof store.savePartialSettings === 'function'
      && typeof store.loadSettings === 'function');
    if (!canDeleteSecrets || !canClearKeys || !canClearMesh || !canSaveSettings) {
      throw teamError(
        'E_TEAM_UNPAIR_UNAVAILABLE',
        'This device cannot leave because required local cleanup is unavailable.'
      );
    }

    const failures = [];
    const attempt = async (target, fn) => {
      try {
        await fn();
      } catch (_) {
        failures.push(target);
      }
    };

    // Make the retry intent durable before touching any other store. If this
    // write cannot be proven, fail closed with the original paired state still
    // intact; destructive cleanup must never begin without a restart-visible
    // route back to the confirmed action.
    try {
      const markerResult = await store.savePartialSettings({ teamUnpairCleanupPending: true });
      if (markerResult && markerResult.success === false) {
        throw new Error('Cleanup marker was not saved.');
      }
    } catch (_) {
      throw teamError(
        'E_TEAM_UNPAIR_PARTIAL',
        'This device could not prepare its local team pairing cleanup.'
      );
    }

    // Full sign-out: drop the paired session AND the relay auth session,
    // matching signOut(). Each entry is independent, so try both even when one
    // fails. Failure detail stays local; the terminal error below is stable and
    // renderer-safe.
    //
    // FU-SY-6 GRAFT. The PAIRING entry ('team','session') is this controller's
    // own and is deleted directly. The AUTH entry is NOT: it belongs to the
    // cloud-session authority that merged in with the sync surface, so it is
    // cleared through `cloudSession.clear()` — the same serialized write chain
    // `signOut()` already uses, and for the identical reason (S2-P4 round-1 F3).
    // A direct `deleteEntry` here sits OUTSIDE that chain, so a background
    // TOKEN_REFRESHED rotation whose keychain write is still blocked completes
    // after the delete and puts the session back: the owner pressed "leave",
    // the desktop said unpaired, and the device was signed in again with a live
    // refresh token. `clear()` is ordered after the pending rotation, deletes
    // what that rotation wrote, and refuses any rotation arriving later.
    //
    // The cleanup-verification pass below still reads the store directly, so
    // this is a change of ROUTE, not of proof: an auth entry that survives is
    // caught exactly as before.
    // The last identity observation described a device that is now leaving. It
    // is in-memory only, so it has no cleanup step of its own — but it must not
    // outlive the pairing it describes, or `getStatus()` would keep reporting an
    // `active`/writer identity for a device that just left.
    lastIdentityStatus = null;

    await attempt('session-secret', () => secretStore.deleteEntry('team', 'session'));
    await attempt('auth-secret', async () => {
      const cleared = await cloudSession.clear();
      if (cleared === false) throw new Error('The relay auth session was not cleared.');
    });

    // Wipe the real device identity + per-epoch DEKs so a re-pair cannot reuse
    // them. A failure here must not prevent the SQLite/settings attempts.
    await attempt('device-keys', () => deviceKeyStore.clearAll());

    // The three mesh tables are one local identity unit: either all deletes
    // commit or none do. Exercise every statement before deciding to roll back,
    // so one rejected table does not hide a second cleanup fault.
    let transactionOpen = false;
    let meshFailed = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionOpen = true;
      for (const table of ['sync_local_identity', 'sync_peers', 'mesh_org']) {
        try {
          const exists = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
          if (exists) db.prepare(`DELETE FROM ${table}`).run();
        } catch (_) {
          meshFailed = true;
        }
      }
      if (meshFailed) {
        db.exec('ROLLBACK');
        transactionOpen = false;
        failures.push('mesh-database');
      } else {
        db.exec('COMMIT');
        transactionOpen = false;
      }
    } catch (_) {
      if (transactionOpen) {
        try { db.exec('ROLLBACK'); } catch (_) { /* the terminal remains a cleanup failure */ }
      }
      failures.push('mesh-database');
    }

    await attempt('settings', async () => {
      const result = await store.savePartialSettings({
        teamSyncEnabled: false,
        teamAutoSyncEnabled: false,
        teamLastSyncAt: null,
        teamUnpairCleanupPending: true,
      });
      if (result && result.success === false) {
        throw new Error('Settings cleanup was not saved.');
      }
    });

    // Verify every local cleanup invariant directly. The status `paired` bit is
    // intentionally insufficient: losing one of three pairing inputs can make
    // it false while a secret, key, mesh row, or enabled setting remains.
    let residualCleanup = false;
    try {
      const sessionStillPresent = !!secretStore.getEntry('team', 'session');
      const authStillPresent = !!secretStore.getEntry('team', 'authSession');
      const identityStillPresent = !!deviceKeyStore.getIdentity();
      const meshRows = ['sync_local_identity', 'sync_peers', 'mesh_org']
        .reduce((total, table) => {
          const exists = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
          if (!exists) return total;
          return total + Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n || 0);
        }, 0);
      const savedSettings = store.loadSettings() || {};
      residualCleanup = sessionStillPresent
        || authStillPresent
        || identityStillPresent
        || meshRows > 0
        || savedSettings.teamSyncEnabled === true
        || savedSettings.teamAutoSyncEnabled === true;
    } catch (_) {
      residualCleanup = true;
    }
    if (residualCleanup && failures.length === 0) failures.push('cleanup-verification');

    // Only a verified clean state may remove the durable retry marker. A failed
    // clear is itself a partial terminal and intentionally leaves the action
    // reachable after restart.
    if (failures.length === 0 && !residualCleanup) {
      await attempt('cleanup-marker', async () => {
        const result = await store.savePartialSettings({ teamUnpairCleanupPending: false });
        if (result && result.success === false) {
          throw new Error('Cleanup marker was not cleared.');
        }
      });
    }

    pendingSas = null;
    let verified = null;
    try {
      verified = _statusSnapshot();
    } catch (_) {
      failures.push('status-verification');
    }
    if (failures.length > 0 || residualCleanup || !verified || verified.paired || verified.cleanupPending) {
      throw teamError(
        'E_TEAM_UNPAIR_PARTIAL',
        'This device could not completely clear its local team pairing state.'
      );
    }

    // Clear an earlier partial-attempt error only after every cleanup invariant,
    // the durable marker, and the terminal status have all been verified. The
    // emitted/returned success snapshot must not carry a stale failure verdict.
    lastError = null;
    const next = _statusSnapshot();
    _emit({ type: 'status', status: next });
    return next;
  }

  async function listMembers() {
    const status = _statusSnapshot();
    return status.members;
  }

  // Owner-only: remove a teammate's device and rekey the org so it can no
  // longer decrypt anything published after this point. Real implementation —
  // calls the proven rekeyAfterRevoke (electron/team/revoke.js) with the
  // removed member's relay user_id, resolved from the SAME roster↔relay
  // mapping recorded at approveJoin() time (_upsertRemotePeerRow).
  async function revokeMember(deviceId) {
    _requireEncryption();
    const status = _statusSnapshot();
    if (!status.paired) throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Device is not paired.');
    const targetId = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!targetId) throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'No device selected to remove.');

    const identity = readDeviceIdentity(deviceKeyStore);
    if (identity && identity.deviceId && targetId === identity.deviceId) {
      throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'You cannot remove this device from itself. Use "Leave this device" on Team & Devices instead.');
    }

    const db = getDbSafe();
    if (!db) throw teamError(TEAM_ERROR_CODES.OFFLINE, 'Local database is unavailable.');
    const meshOrg = _readMeshOrg(db);
    if (!meshOrg || !meshOrg.orgId) throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Missing org identity.');

    // Only the owner may revoke (rekeyAfterRevoke reseals the DEK, which
    // requires the OWNER's signing key to author the new envelopes).
    if (meshOrg.ownerPeerId && identity && identity.deviceId && meshOrg.ownerPeerId !== identity.deviceId) {
      throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'Only the team owner can remove a device.');
    }

    // The relay owner is refused a self-revoke by device-identity above already
    // covers the common case; also refuse if the target IS the recorded owner
    // (e.g. an owner row synced from another device).
    if (meshOrg.ownerPeerId && targetId === meshOrg.ownerPeerId) {
      throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'The team owner cannot be removed.');
    }

    const rosterRow = (_readPeers(db, identity && identity.deviceId) || []).find((p) => p.deviceId === targetId);
    if (!rosterRow) throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'That device is not a member of this team.');
    if (rosterRow.revoked) throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'That device has already been removed.');

    const relayIdentity = _readPeerRelayIdentity(db, targetId);
    if (!relayIdentity || !relayIdentity.userId) {
      // No stored roster↔relay mapping for this device (e.g. it joined before
      // this mapping was recorded). Refuse cleanly rather than rekey against a
      // guess — a stale/incorrect user_id would rekey the WRONG member out.
      throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'Cannot resolve this device’s team identity. Ask them to rejoin, then remove again.');
    }

    // Every local precondition above still holds and still refuses first: they
    // are facts about THIS device's roster, not about a relay. The rekey itself
    // is gone. electron/team/revoke.js sealed a fresh DEK to the remaining peers
    // through the retired relay protocol whose server objects never existed, and
    // it was deleted with the engine (FU-SY-4). Configuration/auth precedence is
    // preserved by _requireOwnerRelay() before the terminal refusal, and NOTHING
    // local is mutated: the roster row, the epoch and the device key store are
    // left exactly as they were, so no half-revoked state can be stranded.
    _requireOwnerRelay();
    throw _legacyProtocolError();
  }

  function _throwIfSyncAttemptAborted(opts) {
    if (opts && opts.signal && opts.signal.aborted) {
      throw _abortedSyncAttemptError();
    }
  }

  async function _syncNowInner(opts = null) {
    _throwIfSyncAttemptAborted(opts);
    _requireEncryption();
    const status = _statusSnapshot();
    if (!status.paired) throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Device is not paired.');

    // The retired relay is available only to hermetic controller tests that
    // explicitly inject it. Real Electron startup passes `app`, and browser
    // process execution is independently fail-closed even under injection.
    //
    // FU-SY-4 strengthened this gate from conditional to structural. The engine
    // it used to guard — electron/team/snapshot-sync.js over electron/mesh/
    // merge.js — is DELETED, so a transport must now be handed in as well, and
    // no production code path can supply one: nothing in electron/** or src/**
    // implements pushSnapshot/pullAndMerge any more, and no module may reference
    // a mesh/ path again (tests/fu-sy-4-mesh-excision-gate.test.js enforces it).
    // The seam exists only so hermetic tests can keep exercising the
    // orchestration that SURVIVES around a cycle — coalescing, the ambient
    // watchdog, abandonment fencing, the FIFO settings tail — which is live code
    // a replacement v2 client will reuse. Real installs always land in the
    // terminal refusal below, with W1's committed code and copy unchanged.
    const legacyTransport = deps.legacySyncTransport || null;
    const legacyTransportAvailable = process.type !== 'browser'
      && app == null
      && Object.prototype.hasOwnProperty.call(deps, 'relay')
      && !!legacyTransport
      && typeof legacyTransport.pushSnapshot === 'function'
      && typeof legacyTransport.pullAndMerge === 'function';
    if (!legacyTransportAvailable) {
      throw teamError(LEGACY_PROTOCOL_CODE, LEGACY_TRANSPORT_MESSAGE);
    }
    const db = getDbSafe();
    if (!db) throw teamError(TEAM_ERROR_CODES.OFFLINE, 'Local database is unavailable.');
    const relay = await _resolveRelay();
    _throwIfSyncAttemptAborted(opts);
    if (!relay) throw _relayUnavailableError('Team relay is not reachable.');

    const identity = readDeviceIdentity(deviceKeyStore);
    const meshOrg = _readMeshOrg(db);
    if (!identity || !identity.deviceId || !meshOrg || !meshOrg.orgId) {
      throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Missing org identity.');
    }
    const epoch = readActiveEpoch(deviceKeyStore) || meshOrg.epoch || 1;
    const dek = deviceKeyStore && typeof deviceKeyStore.getDek === 'function' ? deviceKeyStore.getDek(epoch) : null;
    if (!Buffer.isBuffer(dek)) throw teamError(TEAM_ERROR_CODES.EPOCH_STALE, 'No encryption key for the active epoch.');

    // The relay keys deltas/acks by org_peers.id (a Supabase row UUID), set at
    // bootstrap/join — NOT the local mesh deviceId. Fall back to the deviceId only
    // for the hermetic/in-memory case where a relay mock ignores the distinction.
    const session = _readTeamSession(secretStore);
    const orgId = (session && session.orgId) || meshOrg.orgId;
    const peerId = (session && session.orgPeerId) || identity.deviceId;
    const nowIso = _isoNow(now);
    const memberCount = (status.members || []).filter((m) => !m.revoked).length;
    const dekLookup = (e) => {
      // pullAndMerge calls the DEK lookup synchronously after each awaited
      // download and immediately before decrypt/apply. This is the controller-
      // owned mutation fence: an attempt abandoned during list/download throws
      // here, so the helper records the row error without applying or acking it.
      _throwIfSyncAttemptAborted(opts);
      return deviceKeyStore && typeof deviceKeyStore.getDek === 'function'
        ? deviceKeyStore.getDek(e)
        : null;
    };

    let pushed, pulled;
    try {
      pushed = await legacyTransport.pushSnapshot(db, {
        relay, dek, orgId, peerId, epoch,
        expectedAckCount: Math.max(0, memberCount - 1),
        nowIso, signal: opts && opts.signal,
      });
      // A watchdog may have invalidated this generation while publishDelta was
      // pending. Stop before pullAndMerge can download/apply/ack remote rows.
      _throwIfSyncAttemptAborted(opts);
      pulled = await legacyTransport.pullAndMerge(db, {
        relay, dekLookup, orgId, peerId, syncedClock: nowIso,
        signal: opts && opts.signal,
      });
      _throwIfSyncAttemptAborted(opts);
    } catch (err) {
      // An abandoned raw attempt is observed by the coalescing wrapper, but it
      // must not perform a membership probe or publish a terminal outcome.
      _throwIfSyncAttemptAborted(opts);
      const code = err && typeof err.code === 'string' ? err.code : '';
      // A revoked device's relay ops fail with generic (non-E_TEAM_) errors —
      // RLS simply denies the reads/writes. Before surfacing a raw internal
      // code, ask the relay whether this device's membership is still active
      // so the user gets honest "access revoked" copy instead. An expired
      // session produces the SAME generic RLS denials — that must surface the
      // sign-in path, never "revoked" (renderer maps AUTH_FAILED to
      // "Sign in first.").
      if (!code.startsWith('E_TEAM_')) {
        const membership = await _relayMembershipState(orgId);
        if (membership === 'revoked') {
          throw teamError(TEAM_ERROR_CODES.REVOKED, 'This device has been removed from the team.');
        }
        if (membership === 'identity-unresolved') {
          throw teamError(
            'E_TEAM_IDENTITY_UNRESOLVED',
            'This device is not linked to a current cloud organization. Reconnect it from Settings.',
            { cause: err },
          );
        }
        if (membership === 'auth-dead') {
          throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'Your team session has expired. Sign in to the relay again.');
        }
        // Membership is 'unknown' or 'member': the probe could not explain the
        // failure, so classify the ORIGINAL error (F2) rather than letting a
        // transport failure fall through as a bare internal error. No config
        // precedence here — `relay` above already resolved, so the configuration
        // is provably not the cause, and an error that fits no signature keeps
        // its original identity (`fallback: null`).
        const classified = _classifyRelayFailure(err, {
          offlineMessage: `Could not reach the team relay to sync: ${(err && err.message) || err}`,
          authMessage: `The relay refused this sync: ${(err && err.message) || err}`,
          relayMessage: 'The team relay refused this sync.',
          fallback: null,
        });
        if (classified) throw classified;
      }
      throw err;
    }

    _throwIfSyncAttemptAborted(opts);
    try {
      if (typeof relay.heartbeat === 'function') await relay.heartbeat({ orgId, peerId, beatAt: nowIso });
    } catch (_) {
      // Heartbeat is best-effort keepalive; never fail the sync on it.
    }
    _throwIfSyncAttemptAborted(opts);
    if (opts && typeof opts.onTransportComplete === 'function') {
      // Ambient deadlines own relay work only. Once push/pull and the
      // best-effort heartbeat are finished, transfer ownership to the FIFO
      // settings commit tail so it cannot be abandoned halfway through.
      const accepted = opts.onTransportComplete();
      if (accepted === false) throw _abortedSyncAttemptError();
    }
    if (store.savePartialSettings) await store.savePartialSettings({ teamLastSyncAt: Date.now() });
    _throwIfSyncAttemptAborted(opts);

    lastError = null;
    const next = _statusSnapshot();
    _emit({ type: 'sync', status: next, pushed, pulled });
    return { pushed, pulled };
  }

  function _abortedSyncAttemptError() {
    const err = new Error('The bounded automatic sync attempt was stopped.');
    err.code = 'E_TEAM_SYNC_ATTEMPT_ABORTED';
    Object.defineProperty(err, 'syncAttemptAborted', { value: true });
    return err;
  }

  function _detachSyncAttemptSignals(attempt) {
    for (const detach of attempt.detachSignals) detach();
    attempt.detachSignals.clear();
  }

  function _attachSyncAttemptOwner(attempt, opts) {
    const onTransportComplete = opts && opts.onTransportComplete;
    if (typeof onTransportComplete === 'function') {
      if (attempt.transportComplete) onTransportComplete();
      else attempt.transportCallbacks.add(onTransportComplete);
    }

    const signal = opts && opts.signal;
    if (!signal || typeof signal.addEventListener !== 'function' || attempt.transportComplete) return;
    const abortAttempt = () => {
      if (!attempt.transportComplete) attempt.abortController.abort();
    };
    if (signal.aborted) {
      abortAttempt();
      return;
    }
    signal.addEventListener('abort', abortAttempt, { once: true });
    attempt.detachSignals.add(() => signal.removeEventListener('abort', abortAttempt));
  }

  function _markSyncTransportComplete(attempt) {
    if (attempt.abortController.signal.aborted) return false;
    attempt.transportComplete = true;
    _detachSyncAttemptSignals(attempt);
    const callbacks = [...attempt.transportCallbacks];
    attempt.transportCallbacks.clear();
    for (const callback of callbacks) {
      if (callback() === false) {
        attempt.abortController.abort();
        return false;
      }
    }
    return true;
  }

  function _withSyncAttemptSignal(raw, attempt) {
    const signal = attempt.abortController.signal;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', handleAbort);
        _detachSyncAttemptSignals(attempt);
        attempt.transportCallbacks.clear();
        fn(value);
      };
      const handleAbort = () => {
        if (_syncInFlight === attempt) _syncInFlight = null;
        finish(reject, _abortedSyncAttemptError());
      };
      if (signal.aborted) {
        handleAbort();
        return;
      }
      signal.addEventListener('abort', handleAbort, { once: true });
      // Both outcomes stay observed even after abort wins. A stale raw failure
      // therefore cannot become an unhandled rejection or reach _rememberError.
      raw.then(
        (value) => finish(resolve, value),
        (err) => finish(reject, err),
      );
    });
  }

  // Coalescing wrapper: a second syncNow() call while one is already running
  // returns the SAME in-flight promise as the first (join, don't re-run). Every
  // attempt owns an internal liveness signal, so a bounded automatic caller can
  // join manual-first work and still invalidate that shared raw cycle. Joining
  // callers also attach their transport-complete callback dynamically; if the
  // attempt is already in its commit tail, the callback runs immediately.
  function syncNow(opts) {
    if (_syncInFlight) {
      const existing = _syncInFlight;
      _attachSyncAttemptOwner(existing, opts);
      return existing.promise;
    }
    const externalSignal = opts && opts.signal;
    if (externalSignal && externalSignal.aborted) return Promise.reject(_abortedSyncAttemptError());
    const abortController = new globalThis.AbortController();
    const attempt = {
      promise: null,
      abortController,
      transportComplete: false,
      transportCallbacks: new Set(),
      detachSignals: new Set(),
    };
    const innerOpts = {
      ...(opts && typeof opts === 'object' ? opts : {}),
      signal: abortController.signal,
      onTransportComplete: () => _markSyncTransportComplete(attempt),
    };
    const raw = _syncNowInner(innerOpts);
    const p = _withSyncAttemptSignal(raw, attempt);
    attempt.promise = p;
    _syncInFlight = attempt;
    _attachSyncAttemptOwner(attempt, opts);
    // p.finally() returns a NEW derived promise that also rejects when p does —
    // if left dangling (no handler), THAT promise (not p) trips Node's
    // unhandledRejection detector even though every caller of syncNow() awaits/
    // catches p itself. Attach a no-op catch to the derived promise only; p is
    // untouched and still rejects normally for every real caller.
    p.finally(() => {
      if (_syncInFlight === attempt) _syncInFlight = null;
      _detachSyncAttemptSignals(attempt);
      attempt.transportCallbacks.clear();
    }).catch(() => {});
    return p;
  }

  async function loadFreshness(opts = null) {
    let board = null;
    try {
      const { computeFreshnessBoard } = require('../v2/read-models/freshness-board-read-model');
      board = computeFreshnessBoard(opts && opts.accountId || null);
    } catch (_) {
      board = { artists: [], generatedSyncedAt: new Date(0).toISOString(), basis: 'calendar' };
    }
    return {
      freshness: _flattenFreshnessBoard(board),
      generatedAt: board.generatedSyncedAt ? Date.parse(board.generatedSyncedAt) || null : null,
      conflicts: [],
      // R17: the board's own word for what its ages are measured against.
      basis: board.basis,
    };
  }

  // Real relay reachability/liveness probe. A lightweight AUTHENTICATED,
  // read-only query against the paired org's own row — reuses the same
  // supabase client + session every other relay op uses (no new transport,
  // no new IPC). Never throws: an unreachable/misconfigured/unpaired relay is
  // reported as { online:false, ... }, matching the pre-existing contract.
  // ── FC-9: the arguments for `public.sync_identity_status` ──────────────────
  //
  // The RPC answers about `(p_org_id, p_install_id)`. Those two values already
  // have exactly ONE derivation in this app — `resolveSyncWiring`, in
  // electron/v2/sync/sync-identity.js — and this reuses it rather than growing a
  // second one. The three inputs it needs are all things the controller was
  // already handed at construction (`store`, `secretStore`, `deviceKeyStore`), so
  // there is NO new IPC channel, no new store, and no new dep: the same impure
  // gather `ipc-handlers.js#_resolveSyncIdentity` performs, performed against
  // this controller's own injected handles so a test seam still reaches it.
  //
  // The org id comes from ('team','cloudIdentity') and NOT from the `orgId`
  // argument `_relayMembershipState` receives: that one is read from
  // ('team','session'), the RETIRED relay entry whose `orgId` names an
  // `org_peers` row in a project that no longer exists (ipc-handlers.js R6). It
  // would be the wrong key for `public.org_members`, and a wrong key answers
  // `not_member` — which is precisely the fabricated-removal reading this whole
  // unit exists to prevent.
  //
  // BOTH or NEITHER. The server needs both non-null to leave the
  // `identity_unresolved` branch, so a half-resolved wiring is reported as the
  // fallback rather than sent as a question it cannot answer.
  function _resolveIdentityRpcArgs() {
    return _safeCall(() => {
      const { resolveSyncWiring } = require('../v2/sync/sync-identity');
      const { IDENTITY_NAMESPACE, IDENTITY_ENTRY } = require('../identity/identity-store');
      const settings = _loadSettings(store);
      const session = _safeCall(() => (
        secretStore && typeof secretStore.getEntry === 'function'
          ? secretStore.getEntry(IDENTITY_NAMESPACE, IDENTITY_ENTRY)
          : null
      ), null);
      const identity = readDeviceIdentity(deviceKeyStore);
      const wiring = resolveSyncWiring({ settings, session, identity }) || {};
      const orgId = typeof wiring.orgId === 'string' && wiring.orgId ? wiring.orgId : null;
      const installId = typeof wiring.installId === 'string' && wiring.installId ? wiring.installId : null;
      if (!orgId || !installId) return null;
      return { p_org_id: orgId, p_install_id: installId };
    }, null);
  }

  // Record what the server just said. `evidence_writer` is only meaningful on
  // `active` — 0007 returns the field on that state and on no other — so it is
  // read as FALSE everywhere else rather than as absent-and-therefore-unknown.
  function _recordIdentityStatus(payload) {
    if (!payload || typeof payload !== 'object' || typeof payload.state !== 'string') {
      lastIdentityStatus = null;
      return;
    }
    const active = payload.state === 'active';
    lastIdentityStatus = {
      state: payload.state,
      deviceId: active && typeof payload.device_id === 'string' ? payload.device_id : null,
      evidenceWriter: active && payload.evidence_writer === true,
    };
  }

  // Ground-truth membership check for honest sync-failure copy. The old orgs
  // visibility probe is deliberately gone: RLS makes the same [] result cover
  // stale org ids, missing/inactive memberships, missing seats, unenrolled
  // devices, revoked devices, and policy denial. Only an explicit status
  // response may produce `revoked`.
  //
  // BUT zero rows is only proof when the query actually ran as the signed-in
  // user. An expired/unrefreshable stored session leaves the client ANONYMOUS,
  // and RLS then hides the org row for AUTH reasons — proven live 2026-07-05:
  // an anon client gets { error: null, rows: 0 } from this exact query, which
  // is byte-identical to the revoked signature. So verify the client holds a
  // live session for the stored user FIRST (getSession is local — no network
  // flake can fake a dead session), and report a tri-state:
  //   'revoked'   — explicit membership_revoked/device_revoked server state
  //   'identity-unresolved' — authenticated identity is absent or ambiguous
  //   'auth-dead' — no live session for the stored user → needs sign-in
  //   'unknown'   — unconfigured / transport / query error → keep original error
  async function _relayMembershipState(orgId) {
    try {
      if (!orgId) return 'unknown';
      const authSession = _readAuthSession();
      if (!authSession || !authSession.userId) return 'unknown';
      const supabase = _getSupabase();
      if (!supabase) return 'unknown';
      await _restoreSession(supabase);
      if (!supabase.auth || typeof supabase.auth.getSession !== 'function') return 'unknown';
      const live = await supabase.auth.getSession();
      const liveUser = live && live.data && live.data.session && live.data.session.user;
      if (!liveUser || !liveUser.id || liveUser.id !== authSession.userId) return 'auth-dead';

      if (typeof supabase.rpc !== 'function') return 'unknown';
      // FC-9: ask about a NAMED identity when this device has one. `{}` (the
      // resolved-nothing fallback) is byte-identical to the zero-argument call
      // supabase-js already made — `rpc(fn)` defaults its args to `{}` — so the
      // fallback path is exactly the previously shipped request, and 0007's
      // DEFAULT NULL parameters answer it with `identity_unresolved` instead of
      // the PGRST202 the pre-0007 signature would have raised.
      const statusRes = await supabase.rpc('sync_identity_status', _resolveIdentityRpcArgs() || {});
      if (!statusRes || statusRes.error) {
        _recordIdentityStatus(null);
        return 'identity-unresolved';
      }
      const payload = Array.isArray(statusRes.data) ? statusRes.data[0] : statusRes.data;
      const state = payload && typeof payload.state === 'string' ? payload.state : null;
      _recordIdentityStatus(payload);
      return _identityStateVerdict(state);
    } catch (_) {
      // A probe that THREW (ECONNRESET mid-request, an abort, a client that blew
      // up before it could ask) is a failed probe exactly as much as an
      // `{ error }` response is, and the two arrive by different paths: the
      // response branch above never runs for a throw. Clearing here is what makes
      // "or the most recent probe failed" — the standing claim on
      // `lastIdentityStatus` — true for BOTH failure shapes rather than one.
      // Fail-closed: an unverifiable writer claim is dropped, not carried.
      _recordIdentityStatus(null);
      return 'unknown';
    }
  }

  async function _probeRelay() {
    // The probe reports the TRUE reason too: a config defect is never allowed to
    // read as a reachable-but-down relay.
    const relayConfig = _describeConfig();
    const configError = relayConfig.ok
      ? null
      : (CONFIG_CODE_BY_REASON[relayConfig.reason] || TEAM_ERROR_CODES.CONFIG_INVALID);
    const configured = relayConfig.ok && !!_getSupabase();
    const fallback = {
      online: false, lastReachableSyncedAt: null, pausedSuspected: false, budget: null,
      configured, configError,
    };
    const session = _readTeamSession(secretStore);
    const authSession = _readAuthSession();
    if (!session || !session.orgId || !authSession || !authSession.userId) return fallback;
    const supabase = _getSupabase();
    if (!supabase) return fallback;
    try {
      await _restoreSession(supabase);
      const startedAt = _isoNow(now);
      const res = await supabase.from('orgs').select('id, key_epoch').eq('id', session.orgId).limit(1);
      if (res && res.error) return fallback;
      return {
        online: true, lastReachableSyncedAt: startedAt, pausedSuspected: false, budget: null,
        configured: true, configError: null,
      };
    } catch (_) {
      return fallback;
    }
  }

  async function loadHealth() {
    const relay = await _probeRelay();
    try {
      const { loadMeshHealth } = require('../v2/read-models/mesh-health-read-model');
      return loadMeshHealth({ relay, nowSyncedIso: _isoNow(now) });
    } catch (_) {
      return {
        relay,
        peers: [],
        localErrors: [],
        generatedSyncedAt: new Date(0).toISOString(),
      };
    }
  }

  // ── OWNER PRECONDITION GATE ─────────────────────────────────────────────
  //
  // Was the owner-ceremony context factory: it resolved and RETURNED the session,
  // auth, supabase client, owner keys and epoch for createInvite/listJoinRequests/
  // approveJoin/revokeMember. Those callers no longer perform a relay op — the
  // ceremony is deleted (FU-SY-4) — so nothing is handed back. What survives is
  // the ORDER in which a user learns what is wrong, which round-3 F5 settled and
  // tests/relay-config-fail-loud.test.js pins: configuration, then not-paired,
  // then sign-in, then a missing device identity. It throws or it returns void.
  function _requireOwnerRelay() {
    const session = _readTeamSession(secretStore);
    const auth = _readAuthSession();
    // F5 (sixth site): the CONFIG check runs FIRST. The old order asked an
    // unconfigured build's user to "Sign in to the relay first" — advice that
    // cannot be followed, because there is no relay to sign in to. Configuration
    // is the more fundamental fault, so it is the one reported.
    const supabase = _getSupabase();
    if (!supabase) throw _relayUnavailableError('Team relay is not reachable.');
    if (!session || !session.orgId) throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Create a team before inviting devices.');
    if (!auth || !auth.userId) throw teamError(TEAM_ERROR_CODES.AUTH_FAILED, 'Sign in to the relay first.');
    const ownerKeys = _safeCall(() => deviceKeyStore && typeof deviceKeyStore.getIdentity === 'function' && deviceKeyStore.getIdentity(), null);
    if (!ownerKeys) throw teamError(TEAM_ERROR_CODES.NOT_PAIRED, 'Missing device identity.');
  }

  // ── RETIRED OWNER/JOINER CEREMONY ───────────────────────────────────────
  //
  // createInvite / listJoinRequests / approveJoin and the joiner's poll all ran
  // through electron/team/join.js against relay tables (org_invites,
  // org_join_requests, org_key_envelopes) whose server objects never existed —
  // the reason W1's classifier already turned every one of their answers into
  // terminal E_SYNC_LEGACY_PROTOCOL. FU-SY-4 deletes join.js and the sealed-DEK
  // crypto beneath it, so the refusal no longer depends on what a relay says.
  //
  // `_requireOwnerRelay()` still runs FIRST at each owner entry: round-3 F5
  // fixed that ordering (configuration, then not-paired, then sign-in), and each
  // of those is still a true and more fundamental statement about this build
  // than the terminal code is.
  async function createInvite() {
    _requireEncryption();
    _requireOwnerRelay();
    throw _legacyProtocolError();
  }

  async function listJoinRequests() {
    _requireEncryption();
    _requireOwnerRelay();
    throw _legacyProtocolError();
  }

  async function approveJoin() {
    _requireEncryption();
    _requireOwnerRelay();
    throw _legacyProtocolError();
  }

  // A join can no longer be started (pairBegin is terminal), so there is never a
  // pending join to poll. This returns exactly what it always returned in that
  // state — the current status, not waiting — rather than inventing a failure
  // for a renderer poll loop that has nothing outstanding.
  async function pollJoin() {
    _requireEncryption();
    const status = _statusSnapshot();
    return { paired: status.paired, waiting: false, status };
  }

  return {
    onEvent,
    getStatus,
    enable: () => enable().catch((err) => { _rememberError(err); throw err; }),
    disable: () => disable().catch((err) => { _rememberError(err); throw err; }),
    pairBegin: (payload) => pairBegin(payload).catch((err) => { _rememberError(err); throw err; }),
    pairComplete: (payload) => pairComplete(payload).catch((err) => { _rememberError(err); throw err; }),
    confirmSas: (payload) => confirmSas(payload).catch((err) => { _rememberError(err); throw err; }),
    unpair: () => unpair().catch((err) => { _rememberError(err); throw err; }),
    listMembers,
    revokeMember: (deviceId) => revokeMember(deviceId).catch((err) => { _rememberError(err); throw err; }),
    syncNow: (opts) => syncNow(opts).catch((err) => {
      // Internal watchdog invalidation is control flow, not a user-facing sync
      // outcome. The stale raw promise remains observed inside syncNow().
      if (!err || err.syncAttemptAborted !== true) _rememberError(err);
      throw err;
    }),
    signIn: (payload) => signIn(payload).catch((err) => { _rememberError(err); throw err; }),
    signOut: () => signOut().catch((err) => { _rememberError(err); throw err; }),
    createInvite: () => createInvite().catch((err) => { _rememberError(err); throw err; }),
    listJoinRequests: () => listJoinRequests().catch((err) => { _rememberError(err); throw err; }),
    approveJoin: (payload) => approveJoin(payload).catch((err) => { _rememberError(err); throw err; }),
    pollJoin: () => pollJoin().catch((err) => { _rememberError(err); throw err; }),
    loadFreshness,
    loadHealth,
  };
}

module.exports = { createTeamController };
