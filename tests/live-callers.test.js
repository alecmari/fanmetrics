'use strict';

// ---------------------------------------------------------------------------
// OS-P4.5 (A) — electron/v2/sync/live-callers.js.
//
// NOTHING here touches a network. `fetchImpl` is an injected recorder, so every
// assertion is about the exact request this module would have made and the
// exact value it hands back to a transport.
//
// Coverage map:
//   URL / header / body shape, both directions
//   the envelope is handed to the push transport UNRESHAPED
//   non-2xx  → a fault the push transport maps to ok:false for EVERY operation
//   network  → the same, never an ack
//   token supplier failure → typed, and no request is made
//   config refusal → typed throw, fail-closed, no default endpoint
//   NO SECRET (anon key or access token) appears in any error this module emits
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CODES,
  PUSH_RPC_NAME,
  LiveCallerError,
  isLiveCallFault,
  resolveLiveConfig,
  makeCallRpc,
  makeCallPull,
} = require('../electron/v2/sync/live-callers');
const { mapRpcOutcomes, PUSH_SCHEMA_VERSION } = require('../electron/v2/sync/push-transport');

const URL_BASE = 'https://abcdefghijklmnopqrst.supabase.co';
// A distinctive, obviously-fake value. Every leakage assertion greps for it.
const ANON_KEY = 'sb_publishable_LEAK_CANARY_ANON_KEY_0123456789';
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.LEAK_CANARY_ACCESS_TOKEN.signature';
const ORG_ID = 'org-green-door-0001';
const INSTALL_ID = '11111111-2222-3333-4444-555555555555';

const OK_CONFIG = Object.freeze({
  ok: true,
  reason: 'ok',
  field: null,
  message: null,
  url: URL_BASE,
  anonKey: ANON_KEY,
  projectRef: 'abcdefghijklmnopqrst',
});

/** A minimal Response-alike. */
function response(status, body, { text } = {}) {
  return {
    status,
    json: async () => {
      if (body === undefined) throw new Error('not json');
      return body;
    },
    text: async () => (typeof text === 'string' ? text : JSON.stringify(body === undefined ? null : body)),
  };
}

/** A fetch recorder. `calls` is the transcript. */
function recorder(answer) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    if (typeof answer === 'function') return answer(url, init);
    return answer;
  };
  impl.calls = calls;
  return impl;
}

const token = async () => TOKEN;

function operations() {
  return [
    { op_id: 'op-1', table: 'observations', op: 'insert', sync_id: 'row-1', payload: { a: 1 } },
    { op_id: 'op-2', table: 'observations', op: 'insert', sync_id: 'row-2', payload: { a: 2 } },
  ];
}

function pushRequest(over = {}) {
  return {
    orgId: ORG_ID,
    installId: INSTALL_ID,
    schemaVersion: PUSH_SCHEMA_VERSION,
    operations: operations(),
    ...over,
  };
}

// ---------------------------------------------------------------------------
// PUSH — request shape
// ---------------------------------------------------------------------------

test('callRpc POSTs the 0005 RPC with apikey + bearer headers and the named-argument body', async () => {
  const fetchImpl = recorder(response(200, { schema_version: 1, org_id: ORG_ID, results: [] }));
  const callRpc = makeCallRpc({ config: OK_CONFIG, getAccessToken: token, fetchImpl });

  await callRpc(pushRequest());

  assert.equal(fetchImpl.calls.length, 1);
  const { url, init } = fetchImpl.calls[0];
  assert.equal(url, `${URL_BASE}/rest/v1/rpc/${PUSH_RPC_NAME}`);
  assert.equal(url, `${URL_BASE}/rest/v1/rpc/push_ingest_batch`);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.apikey, ANON_KEY);
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(init.headers['Content-Type'], 'application/json');

  const body = JSON.parse(init.body);
  assert.deepEqual(Object.keys(body).sort(), ['p_install_id', 'p_ops', 'p_org_id', 'p_schema_version']);
  assert.equal(body.p_org_id, ORG_ID);
  assert.equal(body.p_install_id, INSTALL_ID);
  assert.equal(body.p_schema_version, PUSH_SCHEMA_VERSION);
  assert.equal(body.p_ops.length, 2);
  assert.equal(body.p_ops[0].op_id, 'op-1');
});

test('callRpc hands the cloud envelope to the transport unreshaped', async () => {
  const envelope = {
    schema_version: 1,
    org_id: ORG_ID,
    results: [
      // `result.sync_id` echoes the sync_id each operation carried, exactly as
      // 0005's two adapters do (`jsonb_build_object(..., 'sync_id', v_sync_id)`
      // on insert, `v_local_ref` on update_superseded_by). The push transport
      // requires the echo to match the operation it sent before it will ack or
      // receipt (round-2 finding 3), so a fixture without it was modelling an
      // envelope the migration never emits.
      { op_id: 'op-1', ok: true, replayed: false, result: { server_rev: 7, sync_id: 'row-1' } },
      { op_id: 'op-2', ok: true, replayed: true, result: { server_rev: 8, sync_id: 'row-2' } },
    ],
  };
  const callRpc = makeCallRpc({ config: OK_CONFIG, getAccessToken: token, fetchImpl: recorder(response(200, envelope)) });

  const answer = await callRpc(pushRequest());
  assert.deepEqual(answer, envelope);

  // And the transport accepts it — proving the shape really is the one the
  // envelope checks demand.
  const mapped = mapRpcOutcomes(operations(), answer, { orgId: ORG_ID });
  assert.deepEqual(mapped.map((r) => r.ok), [true, true]);
});

// ---------------------------------------------------------------------------
// PUSH — failure mapping. NEVER a fabricated ack.
// ---------------------------------------------------------------------------

test('callRpc turns a 500 into a fault the push transport maps to ok:false for every operation', async () => {
  const fetchImpl = recorder(response(500, { message: 'internal error' }, { text: '{"message":"internal error"}' }));
  const callRpc = makeCallRpc({ config: OK_CONFIG, getAccessToken: token, fetchImpl });

  const answer = await callRpc(pushRequest());

  assert.ok(isLiveCallFault(answer), 'a non-2xx must produce a live-caller fault');
  assert.equal(answer.code, CODES.HTTP_STATUS);
  assert.equal(answer.status, 500);
  assert.notEqual(answer.ok, true);
  assert.equal(answer.results, undefined, 'a fault must never carry a results array');

  // THE LOAD-BEARING ASSERTION: whatever this module returned, the transport
  // must record every operation as NOT acknowledged.
  const mapped = mapRpcOutcomes(operations(), answer, { orgId: ORG_ID });
  assert.equal(mapped.length, 2);
  for (const result of mapped) {
    assert.equal(result.ok, false, 'a 500 must never ack an operation');
    assert.match(result.error, /^E_PUSH_/);
  }
});

test('callRpc turns a 401 into a typed fault, not an ack', async () => {
  const callRpc = makeCallRpc({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: recorder(response(401, { message: 'JWT expired' }, { text: '{"message":"JWT expired"}' })),
  });
  const answer = await callRpc(pushRequest());
  assert.equal(answer.code, CODES.HTTP_STATUS);
  assert.equal(answer.status, 401);
  assert.match(answer.message, /401/);
  assert.deepEqual(mapRpcOutcomes(operations(), answer, { orgId: ORG_ID }).map((r) => r.ok), [false, false]);
});

test('callRpc turns a network error into a typed fault, not an ack', async () => {
  const callRpc = makeCallRpc({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  const answer = await callRpc(pushRequest());
  assert.ok(isLiveCallFault(answer));
  assert.equal(answer.code, CODES.NETWORK);
  assert.deepEqual(mapRpcOutcomes(operations(), answer, { orgId: ORG_ID }).map((r) => r.ok), [false, false]);
});

test('callRpc turns a 2xx with an unparseable body into a typed fault, not an ack', async () => {
  const callRpc = makeCallRpc({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: recorder(response(200, undefined)),
  });
  const answer = await callRpc(pushRequest());
  assert.equal(answer.code, CODES.RESPONSE_UNREADABLE);
  assert.deepEqual(mapRpcOutcomes(operations(), answer, { orgId: ORG_ID }).map((r) => r.ok), [false, false]);
});

test('callRpc reports a token-supplier failure as typed, and makes no request', async () => {
  const fetchImpl = recorder(response(200, {}));
  const callRpc = makeCallRpc({
    config: OK_CONFIG,
    getAccessToken: async () => { throw new Error('no live cloud session'); },
    fetchImpl,
  });

  const answer = await callRpc(pushRequest());
  assert.equal(answer.code, CODES.TOKEN_UNAVAILABLE);
  assert.match(answer.message, /no live cloud session/);
  assert.equal(fetchImpl.calls.length, 0, 'no request may be made without a token');
});

test('callRpc reports an empty token as typed, and makes no request', async () => {
  const fetchImpl = recorder(response(200, {}));
  const callRpc = makeCallRpc({ config: OK_CONFIG, getAccessToken: async () => '', fetchImpl });
  const answer = await callRpc(pushRequest());
  assert.equal(answer.code, CODES.TOKEN_UNAVAILABLE);
  assert.equal(fetchImpl.calls.length, 0);
});

test('callRpc refuses a request that carries no orgId/installId/operations', async () => {
  const fetchImpl = recorder(response(200, {}));
  const callRpc = makeCallRpc({ config: OK_CONFIG, getAccessToken: token, fetchImpl });
  for (const bad of [{ orgId: '' }, { installId: '' }, { operations: null }, { schemaVersion: 'one' }]) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await callRpc(pushRequest(bad));
    assert.equal(answer.code, CODES.REQUEST_INVALID);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

// ---------------------------------------------------------------------------
// CONFIG — fail-closed, never a default
// ---------------------------------------------------------------------------

test('makeCallRpc/makeCallPull refuse a refused config with a typed error', () => {
  const refused = { ok: false, reason: 'missing', field: 'url', message: 'not configured', url: null, anonKey: null };
  for (const factory of [makeCallRpc, makeCallPull]) {
    assert.throws(
      () => factory({ config: refused, getAccessToken: token }),
      (error) => error instanceof LiveCallerError && error.code === CODES.CONFIG_REFUSED,
    );
  }
});

test('makeCallRpc refuses an absent config rather than defaulting to an endpoint', () => {
  for (const config of [undefined, null, {}, { ok: 'true', url: URL_BASE, anonKey: ANON_KEY }]) {
    assert.throws(
      () => makeCallRpc({ config, getAccessToken: token }),
      (error) => error.code === CODES.CONFIG_REFUSED,
    );
  }
});

test('makeCallRpc refuses an ok config that does not carry both values', () => {
  assert.throws(
    () => makeCallRpc({ config: { ok: true, url: URL_BASE, anonKey: '' }, getAccessToken: token }),
    (error) => error.code === CODES.CONFIG_REFUSED,
  );
});

test('makeCallRpc requires a token supplier', () => {
  assert.throws(
    () => makeCallRpc({ config: OK_CONFIG }),
    (error) => error.code === CODES.TOKEN_SUPPLIER_REQUIRED,
  );
});

test('resolveLiveConfig throws typed on a refused describeRelayConfig result', () => {
  assert.throws(
    () => resolveLiveConfig({ describeConfig: () => ({ ok: false, reason: 'placeholder', field: 'anonKey' }) }),
    (error) => error.code === CODES.CONFIG_REFUSED && /placeholder/.test(error.message),
  );
});

test('resolveLiveConfig returns the two values, trailing slash stripped', () => {
  const cfg = resolveLiveConfig({ describeConfig: () => ({ ...OK_CONFIG, url: `${URL_BASE}/` }) });
  assert.equal(cfg.url, URL_BASE);
  assert.equal(cfg.anonKey, ANON_KEY);
});

// ---------------------------------------------------------------------------
// SECRETS — the assertion that must never be deleted
// ---------------------------------------------------------------------------

test('no error or fault this module emits ever contains the anon key or the access token', async () => {
  // A fetch implementation is entitled to put anything in an error message,
  // including a header dump. This is the adversarial case.
  const leaky = async () => {
    throw new Error(`connect failed for apikey=${ANON_KEY} authorization=Bearer ${TOKEN}`);
  };

  const callRpc = makeCallRpc({ config: OK_CONFIG, getAccessToken: token, fetchImpl: leaky });
  const fault = await callRpc(pushRequest());
  const faultText = `${fault.message}\n${JSON.stringify(fault)}`;
  assert.ok(!faultText.includes(ANON_KEY), 'the anon key leaked into a push fault');
  assert.ok(!faultText.includes(TOKEN), 'the access token leaked into a push fault');
  assert.match(fault.message, /\[redacted\]/);

  const callPull = makeCallPull({ config: OK_CONFIG, getAccessToken: token, fetchImpl: leaky });
  await assert.rejects(
    () => callPull({ orgId: ORG_ID, lastSeenRev: 0, limit: 10 }),
    (error) => {
      const text = `${error.message}\n${JSON.stringify({ code: error.code, message: error.message })}`;
      assert.ok(!text.includes(ANON_KEY), 'the anon key leaked into a pull error');
      assert.ok(!text.includes(TOKEN), 'the access token leaked into a pull error');
      return error.code === CODES.NETWORK;
    },
  );
});

test('a non-2xx body that echoes the key is redacted before it reaches a fault', async () => {
  const body = `{"hint":"check apikey ${ANON_KEY}"}`;
  const callRpc = makeCallRpc({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: recorder(response(403, { hint: 'x' }, { text: body })),
  });
  const fault = await callRpc(pushRequest());
  assert.ok(!fault.message.includes(ANON_KEY));
  assert.match(fault.message, /\[redacted\]/);
});

// ---------------------------------------------------------------------------
// PULL
// ---------------------------------------------------------------------------

test('callPull GETs the cursor-scoped, ordered, limited observations page', async () => {
  const fetchImpl = recorder(response(200, []));
  const callPull = makeCallPull({ config: OK_CONFIG, getAccessToken: token, fetchImpl });

  await callPull({ orgId: ORG_ID, lastSeenRev: 41, limit: 250 });

  const { url, init } = fetchImpl.calls[0];
  assert.ok(url.startsWith(`${URL_BASE}/rest/v1/observations?`), url);
  assert.ok(url.includes('server_rev=gt.41'), url);
  assert.ok(url.includes('order=server_rev.asc'), url);
  assert.ok(url.includes('limit=250'), url);
  assert.ok(url.includes(`org_id=eq.${ORG_ID}`), url);
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.apikey, ANON_KEY);
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
});

test('callPull omits the org filter when no orgId is supplied (RLS is the boundary)', async () => {
  const fetchImpl = recorder(response(200, []));
  const callPull = makeCallPull({ config: OK_CONFIG, getAccessToken: token, fetchImpl });
  await callPull({ lastSeenRev: 0, limit: 10 });
  assert.ok(!fetchImpl.calls[0].url.includes('org_id='), fetchImpl.calls[0].url);
});

test('callPull projects rows onto the columns the pull transport reads', async () => {
  const cloudRow = {
    server_rev: 5,
    sync_id: 'cloud-uuid-1',
    org_id: ORG_ID,
    dedup_key: 'obs1:CELL-A',
    capture_seq: 1,
    subject_kind: 'platform_account',
    subject_ref: 'acct:instagram:user:greendoor',
    metric_key: 'followers',
    captured_at: '2026-08-03T12:00:00Z',
    collector_kind: 'dom_scrape',
    quality_kind: 'exact',
    source_row_ref: 'scrape:profile',
    sync_eligibility: 'eligible',
    // Not part of the row contract — must be dropped.
    inserted_by_device: 'someone-elses-mac',
  };
  const callPull = makeCallPull({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: recorder(response(200, [cloudRow])),
  });

  const rows = await callPull({ orgId: ORG_ID, lastSeenRev: 0, limit: 10 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].server_rev, 5);
  assert.equal(rows[0].subject_ref, 'acct:instagram:user:greendoor');
  assert.equal(rows[0].sync_eligibility, 'eligible');
  assert.equal(rows[0].inserted_by_device, undefined, 'an unexpected column must not be forwarded');
});

test('callPull throws typed on a non-2xx, and on a network error', async () => {
  const notOk = makeCallPull({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: recorder(response(403, { message: 'permission denied' }, { text: 'permission denied' })),
  });
  await assert.rejects(
    () => notOk({ orgId: ORG_ID, lastSeenRev: 3, limit: 10 }),
    (error) => error instanceof LiveCallerError && error.code === CODES.HTTP_STATUS && /403/.test(error.message),
  );

  const down = makeCallPull({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: async () => { throw new Error('ETIMEDOUT'); },
  });
  await assert.rejects(
    () => down({ orgId: ORG_ID, lastSeenRev: 3, limit: 10 }),
    (error) => error.code === CODES.NETWORK,
  );
});

test('callPull throws typed when a 2xx body is not a row array', async () => {
  const callPull = makeCallPull({
    config: OK_CONFIG,
    getAccessToken: token,
    fetchImpl: recorder(response(200, { message: 'not an array' })),
  });
  await assert.rejects(
    () => callPull({ orgId: ORG_ID, lastSeenRev: 0, limit: 10 }),
    (error) => error.code === CODES.RESPONSE_NOT_ROWS,
  );
});

test('callPull throws typed on a token-supplier failure, and makes no request', async () => {
  const fetchImpl = recorder(response(200, []));
  const callPull = makeCallPull({
    config: OK_CONFIG,
    getAccessToken: async () => { throw new Error('signed out'); },
    fetchImpl,
  });
  await assert.rejects(
    () => callPull({ orgId: ORG_ID, lastSeenRev: 0, limit: 10 }),
    (error) => error.code === CODES.TOKEN_UNAVAILABLE,
  );
  assert.equal(fetchImpl.calls.length, 0);
});
