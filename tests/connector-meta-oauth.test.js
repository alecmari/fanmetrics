'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Meta OAuth foundation — Phase A + Phase B (FACEBOOK-GRAPH-OAUTH-BUILD.md §4)
//
// ALL tests OFFLINE: injected fetchImpl + injected runLoopbackFlowImpl +
// injected secretStore + injected openBrowser. No electron runtime, no socket,
// no live Meta call.
//
// Coverage:
//   A. state-mismatch aborts WITHOUT a token exchange
//   A. access_denied maps to meta_oauth_declined
//   A. getPages projection contains NO token field
//   A. short→long exchange + /me/accounts URL builders (query params asserted)
//   A. buildEntry produces the documented shape with REDACTING key names
//   A. startFlow opens the system browser with the correct scope
//   B4. _readCredentials resolves OAuth (pageAccessToken) AND legacy
//       (systemUserToken) entries to the working shape; null when neither
//   B4. existing System-User behavior unchanged (token round-trips through graphGet URL)
//   B5. isAvailable() preflight aborts startFlow with meta_secrets_unavailable
//   B6. isUserTokenExpiringSoon boundary
//   B6. silentRefreshPageToken single-attempt + code-190 fall-through signal
//   redaction. token leaf names match secret-store SECRET_LEAF_RE
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const oauthModule = require('../electron/meta/oauth');
const { createMetaOauth } = oauthModule;
const { createMetaClient, GRAPH_VERSION } = require('../electron/meta/client');
const { redactSecrets } = require('../electron/store/secret-store');

// SECRET_LEAF_RE is not exported; re-derive the same pattern for the redaction
// key-name assertion (kept in lockstep with secret-store.js:55).
const SECRET_LEAF_RE = /token|secret|password|apikey|api_key|refreshtoken|accesstoken|code_verifier/i;

// ── Fakes ───────────────────────────────────────────────────────────────────

// A secret store stub exposing exactly what oauth.js reads/needs.
function makeFakeStore({ client, available = true } = {}) {
  return {
    isAvailable() {
      return available;
    },
    getNamespace(ns) {
      if (ns !== 'meta') return {};
      return client ? { client: JSON.parse(JSON.stringify(client)) } : {};
    },
  };
}

const GOOD_CLIENT = { clientId: 'app-123', clientSecret: 'shh-secret' };

// A queued fetchImpl: each call shifts the next reply; records the URLs hit.
function makeFetch(replies) {
  const calls = [];
  const queue = replies.slice();
  const impl = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    const next = queue.shift();
    if (next === undefined) {
      throw new Error(`unexpected fetch to ${url} (queue empty)`);
    }
    return typeof next === 'function' ? next(String(url), opts) : next;
  };
  impl.calls = calls;
  return impl;
}

const okJson = (json, status = 200) => ({ ok: status >= 200 && status < 300, status, json });

// A loopback impl that resolves to a short-lived user token (success path).
function loopbackOk(shortToken = 'short-user-tok') {
  return async (opts) => {
    // exercise the opener so the startFlow scope/url assertion has something to see
    if (typeof opts.openBrowser === 'function') {
      await Promise.resolve(opts.openBrowser('https://www.facebook.com/x/dialog/oauth?scope=' + opts.scope));
    }
    return { tokens: { access_token: shortToken } };
  };
}

// ── A. startFlow opens the browser with the right scope ──────────────────────

test('A: startFlow opens the system browser with the documented scope', async () => {
  let openedUrl = null;
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: loopbackOk(),
    openBrowser: (url) => { openedUrl = url; },
  });
  const r = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  assert.ok(r.flowId, 'startFlow returns a flowId');
  assert.ok(openedUrl, 'the system browser opener was invoked');
  assert.match(
    openedUrl,
    /pages_show_list,pages_read_engagement,read_insights,instagram_basic,instagram_manage_insights/,
  );
});

test('A: startFlow rejects an unknown platform without opening a browser', async () => {
  let opened = false;
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: loopbackOk(),
    openBrowser: () => { opened = true; },
  });
  const r = await oauth.startFlow({ platform: 'twitter', accountId: 'acc-1' });
  assert.equal(r.error, 'meta_oauth_bad_platform');
  assert.equal(opened, false);
});

// ── A. state mismatch / decline ──────────────────────────────────────────────

test('A: state mismatch aborts WITHOUT a token exchange', async () => {
  // The loopback helper itself enforces the constant-time state check and
  // resolves { error: 'meta_oauth_oauth_state_mismatch' } on mismatch — no code
  // exchange happens inside it. oauth.getPages must surface the typed code and
  // must NOT call fetch (no exchange / no /me/accounts).
  const fetchImpl = makeFetch([]); // empty queue: any fetch throws
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: async () => ({ error: 'meta_oauth_oauth_state_mismatch' }),
    fetchImpl,
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  const r = await oauth.getPages({ flowId });
  assert.equal(r.error, 'meta_oauth_state_mismatch');
  assert.equal(fetchImpl.calls.length, 0, 'no fetch (no exchange) on state mismatch');
});

test('A: access_denied maps to meta_oauth_declined', async () => {
  const fetchImpl = makeFetch([]);
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: async () => ({ error: 'meta_oauth_oauth_denied' }),
    fetchImpl,
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  const r = await oauth.getPages({ flowId });
  assert.equal(r.error, 'meta_oauth_declined');
  assert.equal(fetchImpl.calls.length, 0);
});

// ── A. getPages projection has no token field ────────────────────────────────

test('A: getPages returns a token-FREE page list (explicit allowlist)', async () => {
  const fetchImpl = makeFetch([
    // 1) fb_exchange_token → long-lived user token
    okJson({ access_token: 'long-user-tok', expires_in: 5184000 }),
    // 2) /me/accounts → two pages, one with IG, both carrying access_token
    okJson({
      data: [
        {
          id: '111',
          name: 'Elias Page',
          access_token: 'PAGE-TOKEN-111',
          instagram_business_account: { id: 'ig-1', username: 'maxmusic' },
        },
        { id: '222', name: 'Side Page', access_token: 'PAGE-TOKEN-222' },
      ],
    }),
  ]);
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: loopbackOk(),
    fetchImpl,
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  const r = await oauth.getPages({ flowId });
  assert.ok(Array.isArray(r.pages));
  assert.equal(r.pages.length, 2);

  const serialized = JSON.stringify(r.pages);
  assert.ok(!/access_token/i.test(serialized), 'no access_token key in page list');
  assert.ok(!/PAGE-TOKEN/.test(serialized), 'no raw page token value leaks');
  assert.ok(!/long-user-tok/.test(serialized), 'no user token value leaks');

  assert.deepEqual(r.pages[0], {
    pageId: '111',
    name: 'Elias Page',
    hasIg: true,
    igUsername: 'maxmusic',
  });
  assert.deepEqual(r.pages[1], {
    pageId: '222',
    name: 'Side Page',
    hasIg: false,
    igUsername: null,
  });
});

// ── A. URL builders ──────────────────────────────────────────────────────────

test('A: long-token exchange URL has fb_exchange_token + client creds + version', () => {
  const url = oauthModule._buildLongTokenExchangeUrl({
    appId: 'app-123',
    appSecret: 'shh-secret',
    shortToken: 'short-tok',
  });
  const u = new URL(url);
  assert.ok(u.pathname.includes(`/${GRAPH_VERSION}/oauth/access_token`));
  assert.equal(u.searchParams.get('grant_type'), 'fb_exchange_token');
  assert.equal(u.searchParams.get('client_id'), 'app-123');
  assert.equal(u.searchParams.get('client_secret'), 'shh-secret');
  assert.equal(u.searchParams.get('fb_exchange_token'), 'short-tok');
});

test('A: /me/accounts URL requests the IG-link fields and carries the user token', () => {
  const url = oauthModule._buildMeAccountsUrl('long-user-tok');
  const u = new URL(url);
  assert.ok(u.pathname.endsWith('/me/accounts'));
  assert.equal(
    u.searchParams.get('fields'),
    'id,name,access_token,instagram_business_account{id,username}',
  );
  assert.equal(u.searchParams.get('access_token'), 'long-user-tok');
});

// ── A. buildEntry shape + redacting key names ────────────────────────────────

test('A: buildEntry produces the documented shape with redacting token key names', async () => {
  const fetchImpl = makeFetch([
    okJson({ access_token: 'long-user-tok', expires_in: 5184000 }),
    okJson({
      data: [
        {
          id: '111',
          name: 'Elias Page',
          access_token: 'PAGE-TOKEN-111',
          instagram_business_account: { id: 'ig-1', username: 'maxmusic' },
        },
      ],
    }),
  ]);
  const fixedNow = 1_700_000_000_000;
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: loopbackOk(),
    fetchImpl,
    openBrowser: () => {},
    now: () => fixedNow,
  });
  const { flowId } = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  await oauth.getPages({ flowId });
  const entry = oauth.buildEntry({ flowId, pageId: '111' });

  assert.equal(entry.source, 'oauth');
  assert.equal(entry.pageAccessToken, 'PAGE-TOKEN-111');
  assert.equal(entry.userAccessToken, 'long-user-tok');
  assert.equal(entry.userTokenIssuedAt, fixedNow);
  assert.equal(entry.userTokenExpiresAt, fixedNow + 5184000 * 1000);
  assert.equal(entry.igUserId, 'ig-1');
  assert.equal(entry.pageId, '111');
  assert.equal(entry.platform, 'facebook');
  assert.deepEqual(entry.grantedScopes, [
    'pages_show_list',
    'pages_read_engagement',
    'read_insights',
    'instagram_basic',
    'instagram_manage_insights',
  ]);
  assert.equal(entry.displayName, 'Elias Page');
  assert.equal(entry.connectedAt, fixedNow);

  // Redaction guarantee: every token-bearing leaf name matches SECRET_LEAF_RE.
  assert.ok(SECRET_LEAF_RE.test('pageAccessToken'), 'pageAccessToken matches redaction regex');
  assert.ok(SECRET_LEAF_RE.test('userAccessToken'), 'userAccessToken matches redaction regex');

  // And the store's own redactSecrets actually masks both values.
  const red = redactSecrets(entry);
  assert.equal(red.pageAccessToken, '[redacted]');
  assert.equal(red.userAccessToken, '[redacted]');
  // Non-secret metadata survives redaction (useful for status DTOs).
  assert.equal(red.displayName, 'Elias Page');
  assert.equal(red.pageId, '111');
});

test('A: cancelFlow zeroes the flow so buildEntry no longer resolves', async () => {
  const fetchImpl = makeFetch([
    okJson({ access_token: 'long-user-tok', expires_in: 5184000 }),
    okJson({ data: [{ id: '111', name: 'P', access_token: 'PT' }] }),
  ]);
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT }),
    runLoopbackFlowImpl: loopbackOk(),
    fetchImpl,
    openBrowser: () => {},
  });
  const { flowId } = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  await oauth.getPages({ flowId });
  assert.deepEqual(oauth.cancelFlow({ flowId }), { ok: true });
  const r = oauth.buildEntry({ flowId, pageId: '111' });
  assert.equal(r.error, 'meta_oauth_unknown_flow');
});

// ── B5. isAvailable preflight aborts startFlow ───────────────────────────────

test('B5: startFlow aborts with meta_secrets_unavailable when store cannot persist', async () => {
  let opened = false;
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: GOOD_CLIENT, available: false }),
    runLoopbackFlowImpl: loopbackOk(),
    openBrowser: () => { opened = true; },
  });
  const r = await oauth.startFlow({ platform: 'facebook', accountId: 'acc-1' });
  assert.equal(r.error, 'meta_secrets_unavailable');
  assert.equal(opened, false, 'browser is never opened on the unavailable abort');
});

test('B5: startFlow aborts with meta_oauth_no_client when no app credentials stored', async () => {
  const oauth = createMetaOauth({
    secretStore: makeFakeStore({ client: null }),
    runLoopbackFlowImpl: loopbackOk(),
    openBrowser: () => {},
  });
  const r = await oauth.startFlow({ platform: 'instagram', accountId: 'acc-1' });
  assert.equal(r.error, 'meta_oauth_no_client');
});

// ── B4. dual-source resolver (client.js _readCredentials) ────────────────────

function fakeMetaStore(entries) {
  return {
    getEntry(ns, key) {
      if (ns !== 'meta') throw new Error('unexpected ns');
      return entries[key] || null;
    },
  };
}

test('B4: _readCredentials resolves an OAuth entry (pageAccessToken)', () => {
  const client = createMetaClient({
    store: fakeMetaStore({
      'page-1': { source: 'oauth', pageAccessToken: 'PT-1', igUserId: 'ig-9', pageId: 'page-1' },
    }),
  });
  const creds = client._readCredentials('page-1');
  assert.equal(creds.systemUserToken, 'PT-1', 'page token surfaces as systemUserToken');
  assert.equal(creds.igUserId, 'ig-9');
  assert.equal(creds.pageId, 'page-1');
  assert.equal(client.isConfigured('page-1'), true);
});

test('B4: _readCredentials resolves a legacy entry (systemUserToken) unchanged', () => {
  const client = createMetaClient({
    store: fakeMetaStore({
      'asset-9': { systemUserToken: 'SUT-9', igUserId: 'ig-1', pageId: 'pg-1' },
    }),
  });
  const creds = client._readCredentials('asset-9');
  assert.equal(creds.systemUserToken, 'SUT-9');
  assert.equal(creds.igUserId, 'ig-1');
  assert.equal(creds.pageId, 'pg-1');
  assert.equal(client.isConfigured('asset-9'), true);
});

test('B4: _readCredentials returns null when neither token present', () => {
  const client = createMetaClient({
    store: fakeMetaStore({
      'asset-x': { igUserId: 'ig-1', pageId: 'pg-1' }, // no token at all
    }),
  });
  assert.equal(client._readCredentials('asset-x'), null);
  assert.equal(client.isConfigured('asset-x'), false);
  assert.equal(client.isConfigured('missing'), false);
});

test('B4: OAuth page token round-trips into the graphGet access_token (System-User path unchanged)', async () => {
  // Prove the existing token call path is behaviorally identical: whatever
  // _readCredentials returns as systemUserToken is the access_token graphGet uses.
  let seenUrl = null;
  // graphGet → _fetchWithTimeout → global.fetch, which returns a Response-like
  // object whose .json() is async. Mirror the existing meta test's contract.
  const fetchMock = async (url) => {
    seenUrl = String(url);
    return { ok: true, status: 200, json: async () => ({ id: 'me' }) };
  };
  const client = createMetaClient({
    store: fakeMetaStore({
      'page-1': { source: 'oauth', pageAccessToken: 'PT-RT', pageId: 'page-1' },
    }),
  });
  // Patch global.fetch (graphGet uses the shared _fetchWithTimeout → fetch).
  const orig = global.fetch;
  global.fetch = fetchMock;
  try {
    const res = await client.graphGet('page-1', '/me', {});
    assert.deepEqual(res, { id: 'me' });
    assert.ok(seenUrl.includes('access_token=PT-RT'), 'page token used as the Graph access_token');
  } finally {
    global.fetch = orig;
    client.invalidate();
  }
});

// ── B6. lifecycle helpers ────────────────────────────────────────────────────

test('B6: isUserTokenExpiringSoon boundary (7-day window)', () => {
  const now = 1_700_000_000_000;
  const day = 24 * 60 * 60 * 1000;
  // 8 days out → not soon.
  assert.equal(
    oauthModule.isUserTokenExpiringSoon({ userTokenExpiresAt: now + 8 * day }, now),
    false,
  );
  // Exactly 7 days out → soon (<= window).
  assert.equal(
    oauthModule.isUserTokenExpiringSoon({ userTokenExpiresAt: now + 7 * day }, now),
    true,
  );
  // Already expired → soon.
  assert.equal(
    oauthModule.isUserTokenExpiringSoon({ userTokenExpiresAt: now - day }, now),
    true,
  );
  // No expiry stamp (non-expiring page token only) → not "expiring".
  assert.equal(oauthModule.isUserTokenExpiringSoon({}, now), false);
});

test('B6: silentRefreshPageToken re-mints the page token from a valid user token', async () => {
  const fetchImpl = makeFetch([
    okJson({
      data: [
        {
          id: 'page-1',
          name: 'Renamed Page',
          access_token: 'NEW-PAGE-TOKEN',
          instagram_business_account: { id: 'ig-new', username: 'm' },
        },
      ],
    }),
  ]);
  const entry = {
    source: 'oauth',
    pageAccessToken: 'OLD-PAGE-TOKEN',
    userAccessToken: 'VALID-USER-TOKEN',
    pageId: 'page-1',
    platform: 'facebook',
    displayName: 'Old Name',
  };
  const r = await oauthModule.silentRefreshPageToken(entry, { fetchImpl, now: () => 42 });
  assert.ok(r.entry, 'returns a refreshed entry');
  assert.equal(r.entry.pageAccessToken, 'NEW-PAGE-TOKEN');
  assert.equal(r.entry.igUserId, 'ig-new');
  assert.equal(r.entry.displayName, 'Renamed Page');
  assert.equal(r.entry.connectedAt, 42);
  // Caller persists — the helper itself does not.
  assert.equal(fetchImpl.calls.length, 1, 'single attempt, one /me/accounts call');
});

test('B6: silentRefreshPageToken signals dialog fall-through on a code-190', async () => {
  const fetchImpl = makeFetch([
    okJson({ error: { code: 190, message: 'Token invalid' } }, 400),
  ]);
  const entry = { userAccessToken: 'DEAD-USER-TOKEN', pageId: 'page-1' };
  const r = await oauthModule.silentRefreshPageToken(entry, { fetchImpl });
  assert.equal(r.fallToDialog, true);
  assert.equal(r.error, 'meta_token_invalid');
  assert.equal(fetchImpl.calls.length, 1, 'single attempt — never retries silently');
});

test('B6: silentRefreshPageToken falls through when the page is gone (role loss)', async () => {
  const fetchImpl = makeFetch([okJson({ data: [{ id: 'other', access_token: 'x' }] })]);
  const entry = { userAccessToken: 'VALID', pageId: 'page-1' };
  const r = await oauthModule.silentRefreshPageToken(entry, { fetchImpl });
  assert.equal(r.fallToDialog, true);
  assert.equal(r.error, 'meta_token_invalid');
});

test('B6: silentRefreshPageToken falls through with no user token', async () => {
  const r = await oauthModule.silentRefreshPageToken(
    { pageId: 'page-1' },
    { fetchImpl: () => { throw new Error('should not fetch'); } },
  );
  assert.equal(r.fallToDialog, true);
  assert.equal(r.error, 'meta_oauth_no_user_token');
});
