'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Stage 1.3 local prep — ONE authoritative, test-pinned source for the values
// the owner types into the TikTok developer console.
//
// SATISFIES NO EXTERNAL STEP. Registering a redirect URI and enabling scopes
// happens in TikTok's console, by the owner, in a browser. This file only makes
// the values the owner must type traceable to code, so a provider/console drift
// shows up as a red test instead of a silent auth failure.
//
// DIRECTOR RULING (2026-08-01, provisional): the unit-map claim of a fixed
// console redirect `http://127.0.0.1:8765/callback` is NOT derivable from code
// and must not be pinned as such. This file pins what the code actually
// guarantees and carries the console-step correction as owner-facing text.
//
// 1.3-S2 CONSOLE-STEP CORRECTION (verbatim, owner-facing):
//   "1.3-S2 console-step correction: the desktop connector has no default fixed
//   port. The console-registered redirect URI must be
//   http://127.0.0.1:<port>/callback where <port> is the Fixed port value
//   entered in the TikTok connector settings on each machine. Recommended
//   convention: 8765 on all three machines (matches the UI placeholder).
//   Leaving Fixed port blank yields an ephemeral port and a guaranteed
//   redirect_uri mismatch against any console-registered URI."
//
// PRECISION NOTE on that quote's last sentence: "guaranteed" overstates the
// code. Blank Fixed port makes loopback-oauth.js request port 0 — an
// OS-assigned ephemeral port. Nothing retains the previous port, and nothing
// checks for or excludes a registered one, so the OS MAY hand back the same
// port twice. The accurate claim is weaker and still decisive: the redirect
// URI MAY DIFFER between runs and is therefore not dependable for a fixed
// console registration.
//
// TWO console values are in scope:
//
//   (a) The loopback redirect URI the desktop connector presents.
//       PINNED HERE: scheme `http`, host `127.0.0.1`, path `/callback`, and the
//       full derivation `http://127.0.0.1:<port>/callback` for an explicitly
//       supplied port (exercised with the recommended sample port 8765).
//       NOT PINNED HERE: a DEFAULT port. There is no fixed-port constant
//       anywhere in the product code. `electron/connectors/loopback-oauth.js`
//       binds `opts.port` when the caller supplies one and otherwise binds port
//       0 (an OS-assigned ephemeral port) — test 4 proves that binding is
//       genuinely ephemeral and not a fixed default; `electron/tiktok/oauth.js` startFlow
//       only forwards `args.fixedPort`, which originates from an owner-typed
//       field in `renderer/social/screens/connections/view.js`
//       (`data-conn-field="fixedPort"`). The `8765` in the docs is the HTML
//       *placeholder* of that field, not a value the code produces. Test 3
//       pins the ephemeral fallback — that is the mismatch hazard the
//       correction documents — so if a fixed-port default is ever introduced,
//       this file goes red and the console value gets a real single source.
//
//   (b) The three OAuth scopes, which ARE code constants and are pinned exactly.
//
// REFERENCE — expected TikTok scope names as of 2026-08-01
//   Source: TikTok for Developers, "Scopes" reference for Login Kit / Display
//   API (developers.tiktok.com → Login Kit → Scopes). Consulted 2026-08-01.
//     user.info.basic  — open_id / display name / avatar
//     user.info.stats  — follower_count, following_count, video_count
//     video.list       — the creator's own public video list
//   These are the exact strings the owner enables in the console. If TikTok
//   renames, splits, or deprecates one, this test must be edited DELIBERATELY
//   together with `TT_SCOPE` — provider drift is never an implicit pass.
//
// OFFLINE. The only sockets opened are 127.0.0.1 loopback binds by the real
// connector (mirrors tests/tiktok-fixed-port-threading.test.js). No egress.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');

const oauth = require('../electron/tiktok/oauth');
const { createTiktokOauth } = require('../electron/tiktok/oauth');

// Expected console values, restated here so a drop in either direction is red.
const EXPECTED_TT_SCOPE_STRING = 'user.info.basic,user.info.stats,video.list';
const EXPECTED_TT_SCOPES = ['user.info.basic', 'user.info.stats', 'video.list'];
const EXPECTED_REDIRECT_HOST = '127.0.0.1';
const EXPECTED_REDIRECT_PROTOCOL = 'http:';
const EXPECTED_REDIRECT_PATH = '/callback';

// The recommended per-machine convention from the 1.3-S2 correction, and the
// placeholder shown in the connector settings field. It is a SAMPLE for the
// derivation, never a code default — see test 3.
const SAMPLE_FIXED_PORT = 8765;

const GOOD_TT_CLIENT = { clientId: 'client-key-123', clientSecret: 'client-secret-456' };

function makeTiktokStore() {
  const data = { tiktok: { client: GOOD_TT_CLIENT } };
  return {
    isAvailable: () => true,
    getNamespace(ns) { return JSON.parse(JSON.stringify(data[ns] || {})); },
    async setEntry(ns, key, entry) { if (!data[ns]) data[ns] = {}; data[ns][key] = entry; },
  };
}

// An OS-assigned free port released immediately — stands in for the owner's
// chosen registered port without hardcoding one that may be busy.
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

// True when `port` can be bound on loopback right now. Used only to keep the
// sample-port test from failing for an unrelated reason on a machine where
// something else already holds 8765; the derivation asserted is identical
// either way.
function portIsFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

function hitCallback(redirectUri, query) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  return new Promise((resolve, reject) => {
    const req = http.get(u.toString(), (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
  });
}

// Drive the REAL loopback connector once and report the redirect_uri it
// presented in the authorize URL and echoed in the token exchange.
async function captureRedirectUris({ fixedPort } = {}) {
  let authRedirect = null;
  let exchangeRedirect = null;

  const tt = createTiktokOauth({
    secretStore: makeTiktokStore(),
    openBrowser: async (authUrl) => {
      const u = new URL(authUrl);
      authRedirect = u.searchParams.get('redirect_uri');
      await hitCallback(authRedirect, {
        code: 'AUTH_CODE',
        state: u.searchParams.get('state'),
      });
    },
    fetchImpl: async (url, options) => {
      exchangeRedirect = new URLSearchParams(options.body).get('redirect_uri');
      return {
        ok: true,
        status: 200,
        json: { access_token: 'AT', refresh_token: 'RT', open_id: 'oid-console' },
      };
    },
  });

  const args = { accountId: 'acc-console-values' };
  if (fixedPort !== undefined) args.fixedPort = fixedPort;
  const started = await tt.startFlow(args);
  assert.ok(started.flowId, `startFlow must succeed: ${JSON.stringify(started)}`);
  const completed = await tt.completeFlow({ flowId: started.flowId });
  assert.deepEqual(
    completed, { openId: 'oid-console' },
    `flow must complete end-to-end: ${JSON.stringify(completed)}`,
  );

  return { authRedirect, exchangeRedirect };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Scopes — the exact strings the owner enables in the TikTok console
// ─────────────────────────────────────────────────────────────────────────────

test('CONSOLE VALUE (scopes): TT_SCOPE is exactly the three-scope comma string sent to TikTok', () => {
  assert.equal(
    oauth.TT_SCOPE, EXPECTED_TT_SCOPE_STRING,
    'TT_SCOPE is the literal `scope` parameter TikTok receives; the console must enable exactly these three scopes and no others',
  );
});

test('CONSOLE VALUE (scopes): TT_REQUIRED_SCOPES is the same three scope names, compared as a SET', () => {
  assert.ok(Array.isArray(oauth.TT_REQUIRED_SCOPES), 'TT_REQUIRED_SCOPES must be an array');
  assert.ok(Object.isFrozen(oauth.TT_REQUIRED_SCOPES), 'TT_REQUIRED_SCOPES must stay frozen — it is a contract, not a scratch list');
  assert.deepEqual(
    [...oauth.TT_REQUIRED_SCOPES].sort(), [...EXPECTED_TT_SCOPES].sort(),
    'TT_REQUIRED_SCOPES must name exactly user.info.basic, user.info.stats and video.list (order-insensitive)',
  );
});

test('CONSOLE VALUE (scopes): the requested scope string and the required-scope set cannot drift apart', () => {
  assert.deepEqual(
    oauth.parseScopes(oauth.TT_SCOPE).sort(), [...oauth.TT_REQUIRED_SCOPES].sort(),
    'requesting a scope set that differs from the required set means a grant can satisfy one check and fail the other',
  );
  assert.deepEqual(
    oauth.missingRequiredScopes(EXPECTED_TT_SCOPE_STRING), [],
    'a grant of exactly the three console scopes must report nothing missing',
  );
  assert.equal(
    oauth.hasRequiredScopes('user.info.basic video.list'), false,
    'dropping user.info.stats must be detected — it is what unlocks follower_count/following_count/video_count',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Redirect URI — scheme, host and path are code-determined and pinned
// ─────────────────────────────────────────────────────────────────────────────

test('CONSOLE VALUE (redirect URI): with an owner-supplied fixed port the connector presents exactly http://127.0.0.1:<port>/callback', async () => {
  const port = (await portIsFree(SAMPLE_FIXED_PORT)) ? SAMPLE_FIXED_PORT : await getFreePort();
  const { authRedirect, exchangeRedirect } = await captureRedirectUris({ fixedPort: port });

  assert.equal(
    authRedirect, `http://${EXPECTED_REDIRECT_HOST}:${port}${EXPECTED_REDIRECT_PATH}`,
    'the redirect URI registered in the TikTok console must match this string byte for byte',
  );
  assert.equal(
    exchangeRedirect, authRedirect,
    'TikTok requires the authorize redirect_uri and the token-exchange redirect_uri to be identical',
  );

  const u = new URL(authRedirect);
  assert.equal(u.protocol, EXPECTED_REDIRECT_PROTOCOL, 'loopback redirect is plain HTTP — the console app platform must accept it');
  assert.equal(u.hostname, EXPECTED_REDIRECT_HOST, 'must be the loopback literal 127.0.0.1, never localhost and never 0.0.0.0');
  assert.equal(u.pathname, EXPECTED_REDIRECT_PATH, 'callback path is /callback');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. There is NO default port — pinning the ephemeral-fallback hazard
// ─────────────────────────────────────────────────────────────────────────────

test('CONSOLE VALUE (redirect URI): there is no default port — with no fixedPort the connector goes ephemeral, the documented mismatch hazard', async () => {
  let capturedOpts = null;
  const tt = createTiktokOauth({
    secretStore: makeTiktokStore(),
    runLoopbackFlowImpl: async (opts) => { capturedOpts = opts; return { error: 'tt_oauth_canceled' }; },
  });
  const started = await tt.startFlow({ accountId: 'acc-no-port' });
  assert.ok(started.flowId);
  tt.cancelFlow({ flowId: started.flowId });

  assert.equal(
    capturedOpts && capturedOpts.callbackPath, EXPECTED_REDIRECT_PATH,
    'the callback path IS code-determined and must stay /callback',
  );
  assert.equal(
    capturedOpts && capturedOpts.scope, EXPECTED_TT_SCOPE_STRING,
    'startFlow must hand the loopback connector exactly the three console scopes',
  );
  assert.equal(
    capturedOpts && 'port' in capturedOpts, false,
    'REGRESSION GUARD: startFlow must NOT invent a default port. If this goes red, a fixed port constant was introduced — update the TikTok console redirect URI and this test together.',
  );

  const { authRedirect } = await captureRedirectUris();
  const ephemeral = Number(new URL(authRedirect).port);
  assert.ok(ephemeral > 0, 'without a fixed port the OS assigns one; the code neither retains nor pins it, so it may differ between runs and is not dependable as a console registration');
  assert.equal(
    authRedirect, `http://${EXPECTED_REDIRECT_HOST}:${ephemeral}${EXPECTED_REDIRECT_PATH}`,
    'the shape is identical; only the port is unpinned — leaving Fixed port blank makes the redirect_uri liable to differ between runs and therefore not dependable against a console-registered URI',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. The no-default-port claim, proven against the REAL connector
// ─────────────────────────────────────────────────────────────────────────────
//
// Test 3 only inspects the opts `electron/tiktok/oauth.js` hands down; a fixed
// default introduced INSIDE `electron/connectors/loopback-oauth.js` (i.e.
// `listenPort … : 8765` instead of `: 0`) survives it, because a single flow
// then still yields a well-shaped `http://127.0.0.1:8765/callback`.
//
// The deterministic discriminator is CONCURRENCY, not run-to-run variation
// (which the OS does not promise): two loopback servers bound at the SAME time
// cannot hold one port. So two overlapping no-fixedPort flows must both bind
// and must report DIFFERENT ports. With any fixed default, the second listen
// gets EADDRINUSE and the connector settles `tt_loopback_listen_failed`.

// Start a no-fixedPort flow and hold its socket open: `openBrowser` records the
// redirect URI and never drives the callback, so the server stays listening
// until the caller cancels. Races the flow outcome so a failed bind is reported
// instead of hanging.
async function bindEphemeralAndHold(accountId) {
  let settleOpened;
  const opened = new Promise((resolve) => { settleOpened = resolve; });

  const tt = createTiktokOauth({
    secretStore: makeTiktokStore(),
    openBrowser: (authUrl) => {
      settleOpened(new URL(authUrl).searchParams.get('redirect_uri'));
    },
  });

  const started = await tt.startFlow({ accountId });
  assert.ok(started.flowId, `startFlow must succeed: ${JSON.stringify(started)}`);

  const settled = tt.completeFlow({ flowId: started.flowId });
  const outcome = await Promise.race([
    opened.then((redirectUri) => ({ redirectUri })),
    settled.then((failure) => ({ failure })),
  ]);

  return {
    outcome,
    async release() {
      tt.cancelFlow({ flowId: started.flowId });
      await settled;
    },
  };
}

test('CONSOLE VALUE (redirect URI): REGRESSION GUARD — two overlapping no-fixedPort flows bind two different ports, which no fixed default could do', async () => {
  const first = await bindEphemeralAndHold('acc-ephemeral-a');
  const second = await bindEphemeralAndHold('acc-ephemeral-b');

  try {
    assert.ok(
      first.outcome.redirectUri,
      `the first no-fixedPort flow must bind loopback: ${JSON.stringify(first.outcome)}`,
    );
    assert.ok(
      second.outcome.redirectUri,
      `REGRESSION GUARD: a second SIMULTANEOUS no-fixedPort flow failed to bind (${JSON.stringify(second.outcome)}). Port 0 never collides, so this means a fixed default port was introduced in electron/connectors/loopback-oauth.js — update the TikTok console redirect URI and this file together.`,
    );

    const firstPort = Number(new URL(first.outcome.redirectUri).port);
    const secondPort = Number(new URL(second.outcome.redirectUri).port);
    assert.ok(firstPort > 0 && secondPort > 0, 'both flows must report a real bound port');
    assert.notEqual(
      firstPort, secondPort,
      'REGRESSION GUARD: two concurrently-listening no-fixedPort flows reported the SAME port, which is impossible for OS-assigned port 0 — a fixed default port was introduced in electron/connectors/loopback-oauth.js.',
    );

    for (const port of [firstPort, secondPort]) {
      assert.equal(
        new URL(`http://${EXPECTED_REDIRECT_HOST}:${port}${EXPECTED_REDIRECT_PATH}`).pathname,
        EXPECTED_REDIRECT_PATH,
        'scheme/host/path stay code-determined even while the port is unpinned',
      );
    }
  } finally {
    await first.release();
    await second.release();
  }
});
