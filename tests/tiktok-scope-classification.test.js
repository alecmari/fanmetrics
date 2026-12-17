'use strict';

// Stage 0.3 / 0.4 — TikTok scope classification and refresh scheduling.
//
// Two live defects this file pins:
//
//   1. The client requested follower_count / following_count / video_count from
//      /v2/user/info/ while TT_SCOPE asked only for `user.info.basic,video.list`.
//      TikTok denies that field set, and the denial did not match any revocation
//      code, so it fell through to the generic `tt_api_error` — which reads as
//      "TikTok is broken" and gives the user nothing to act on. The remedy is a
//      re-authorization to GRANT a permission, which is a different action from
//      replacing a revoked credential, so it needs its own typed error.
//
//   2. refresh-job.js:_isDue read `entry.expiresAt`, but every TikTok write path
//      stores `accessExpiresAt`, and nothing ever wrote `lastRefreshedAt`. Both
//      reads were therefore permanently undefined and the staleness scheduling
//      was inert.
//
// ALL tests are OFFLINE — no network, no secrets.

const test = require('node:test');
const assert = require('node:assert/strict');

const oauth = require('../electron/tiktok/oauth');
const client = require('../electron/tiktok/client');
const refreshJob = require('../electron/connections/refresh-job');

// ─────────────────────────────────────────────────────────────────────────────
// Scope set
// ─────────────────────────────────────────────────────────────────────────────

test('TT_SCOPE requests every scope the client actually uses', () => {
  const requested = oauth.parseScopes(oauth.TT_SCOPE);
  for (const required of ['user.info.basic', 'user.info.stats', 'video.list']) {
    assert.ok(requested.includes(required), `TT_SCOPE must request ${required}`);
  }
  // user.info.stats is the one that was missing; without it the stats fields
  // requested at client.js /v2/user/info/ are denied.
  assert.ok(
    oauth.TT_SCOPE.includes('user.info.stats'),
    'user.info.stats is required for follower_count/following_count/video_count',
  );
});

test('granted scopes are compared as a SET, not as a string', () => {
  // TikTok does not promise an order and may use commas or spaces.
  assert.ok(oauth.hasRequiredScopes('video.list,user.info.stats,user.info.basic'));
  assert.ok(oauth.hasRequiredScopes('user.info.basic user.info.stats video.list'));
  assert.ok(oauth.hasRequiredScopes(['video.list', 'user.info.basic', 'user.info.stats']));
  // Reordering must not change the verdict — a string compare would fail here.
  assert.deepEqual(oauth.missingRequiredScopes('video.list,user.info.basic,user.info.stats'), []);
});

test('missingRequiredScopes names exactly what is absent', () => {
  assert.deepEqual(oauth.missingRequiredScopes('user.info.basic,video.list'), ['user.info.stats']);
  assert.deepEqual(oauth.missingRequiredScopes(''), ['user.info.basic', 'user.info.stats', 'video.list']);
  assert.deepEqual(oauth.missingRequiredScopes(null), ['user.info.basic', 'user.info.stats', 'video.list']);
  assert.strictEqual(oauth.hasRequiredScopes('user.info.basic,video.list'), false);
});

// ─────────────────────────────────────────────────────────────────────────────
// Error classification — the three outcomes must stay distinct
// ─────────────────────────────────────────────────────────────────────────────

const scopeDenial = (code) => ({ status: 403, ok: false, json: { data: {}, error: { code, message: 'x', log_id: '1' } } });
const revocation = (code) => ({ status: 401, ok: false, json: { data: {}, error: { code, message: 'x', log_id: '1' } } });

test('a scope denial classifies as a scope problem, not a token problem', () => {
  for (const code of ['scope_not_authorized', 'scope_permission_missing', 'insufficient_scope']) {
    assert.strictEqual(client._isScopeError(scopeDenial(code)), true, `${code} must read as a scope error`);
  }
  // Forward-compatible: an unknown code that names a scope still counts.
  assert.strictEqual(client._isScopeError(scopeDenial('scope_something_new')), true);
});

test('a revoked or invalid token is NOT reclassified as a scope problem', () => {
  // This is the regression that matters: the scope check runs first, so it must
  // not swallow the revocation cases the previous behaviour got right.
  for (const code of ['access_token_invalid', 'access_token_expired', 'token_revoked', 'unauthorized']) {
    assert.strictEqual(client._isScopeError(revocation(code)), false, `${code} is a token problem`);
    assert.strictEqual(client._isRevocationStatus(revocation(code)), true, `${code} must still be revocation`);
  }
});

test('a 401/403 with no error code stays revocation, not scope', () => {
  // _isRevocationStatus treats a bodyless 401/403 as revocation. The scope check
  // runs first, so it must decline this case or that behaviour is lost.
  const bare = { status: 401, ok: false, json: {} };
  assert.strictEqual(client._isScopeError(bare), false);
  assert.strictEqual(client._isRevocationStatus(bare), true);
});

test('a code naming both a token and a scope is treated as a token problem', () => {
  // Ambiguity resolves toward the credential: re-authorizing fixes both, but
  // telling a user to "grant a permission" when their token died is misleading.
  assert.strictEqual(client._isScopeError(scopeDenial('access_token_scope_invalid')), false);
});

test('non-auth statuses are neither scope nor revocation', () => {
  for (const status of [400, 404, 429, 500, 503]) {
    assert.strictEqual(client._isScopeError({ status, ok: false, json: { error: { code: 'scope_not_authorized' } } }), false,
      `${status} is not an authorization status`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Classification THROUGH the public call sites.
//
// Testing _isScopeError() alone proves the predicate works, not that anything
// consults it: deleting both call-site branches left the direct-predicate tests
// green while live scope denials regressed to tt_api_error. These drive the
// actual exported functions with a scope-denial response.
// ─────────────────────────────────────────────────────────────────────────────

function _clientDeps({ status, code }) {
  return {
    secretStore: {
      getNamespace: () => ({
        openid1: {
          accessToken: 'at', refreshToken: 'rt',
          accessExpiresAt: Date.now() + 3600_000,
          refreshExpiresAt: Date.now() + 30 * 24 * 3600_000,
        },
      }),
      setEntry: async () => {},
    },
    fetchImpl: async () => ({
      ok: false,
      status,
      json: { data: {}, error: { code, message: 'denied', log_id: 'x' } },
    }),
  };
}

test('getUserStats returns tt_scope_required for a scope denial, not tt_api_error', async () => {
  client._tokenCache.clear();
  const res = await client.getUserStats('openid1', _clientDeps({ status: 403, code: 'scope_not_authorized' }));
  assert.strictEqual(res.error, 'tt_scope_required',
    'the stats call must tell the user to grant a permission, not report a generic API failure');
});

test('getVideoList returns tt_scope_required for a scope denial', async () => {
  client._tokenCache.clear();
  const res = await client.getVideoList('openid1', undefined, _clientDeps({ status: 403, code: 'scope_not_authorized' }));
  assert.strictEqual(res.error, 'tt_scope_required', 'the second call site must classify it too');
});

test('the call sites still return tt_auth_required for a revoked token', async () => {
  // The regression guard: the scope branch runs first, so it must not swallow
  // revocation at either call site.
  client._tokenCache.clear();
  const stats = await client.getUserStats('openid1', _clientDeps({ status: 401, code: 'access_token_invalid' }));
  assert.strictEqual(stats.error, 'tt_auth_required');
  client._tokenCache.clear();
  const videos = await client.getVideoList('openid1', undefined, _clientDeps({ status: 401, code: 'access_token_invalid' }));
  assert.strictEqual(videos.error, 'tt_auth_required');
});

test('an unrelated provider failure still returns tt_api_error', async () => {
  client._tokenCache.clear();
  const res = await client.getUserStats('openid1', _clientDeps({ status: 400, code: 'something_else' }));
  assert.strictEqual(res.error, 'tt_api_error', 'only scope and auth are reclassified');
});

// ─────────────────────────────────────────────────────────────────────────────
// Refresh scheduling — the field-name mismatch
// ─────────────────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
// Use the PRODUCTION skew. An earlier version of this file used 5 minutes,
// which quietly changed the answers: production is 24h (refresh-job
// DEFAULT_SKEW_MS) and TikTok issues ~24h access tokens, so the expiry branch
// behaves completely differently from what a small skew suggests.
const SKEW = refreshJob.DEFAULT_SKEW_MS;
const NOW = 1_800_000_000_000;

test('the skew this file tests with IS the production skew', () => {
  assert.strictEqual(SKEW, 24 * 60 * 60 * 1000, 'guard: these expectations assume the 24h production skew');
});

test('_isDue reads accessExpiresAt, which is the field TikTok actually writes', () => {
  // THE defect: a TikTok entry well inside its validity window was read through
  // `expiresAt` (never written by TikTok), so _isDue took its missing-value
  // branch and reported the entry due on every tick.
  const fresh = { accessExpiresAt: NOW + 10 * DAY, lastRefreshedAt: NOW - 1000 };
  assert.strictEqual(refreshJob._isDue(fresh, NOW, SKEW, 7), false, 'a fresh TikTok entry is not due');

  const expiring = { accessExpiresAt: NOW + 60 * 1000, lastRefreshedAt: NOW - 1000 };
  assert.strictEqual(refreshJob._isDue(expiring, NOW, SKEW, 7), true, 'inside the skew window it is due');
});

// ─────────────────────────────────────────────────────────────────────────────
// TikTok refresh cadence — owner ruling 2026-07-30: renew every 20 hours,
// per-provider, transitional.
//
// The direction here is the whole point and is easy to invert: _isDue fires when
// `expiresAt - skewMs <= nowMs`, so the skew is HOW LONG BEFORE EXPIRY a token
// becomes due, not the interval. A ~24h token renewed at 20h of age needs a
// FOUR-hour skew. A 20-hour skew would make tokens due at 4 hours old — six
// times the churn.
// ─────────────────────────────────────────────────────────────────────────────

const H = 60 * 60 * 1000;
const ttEntry = (ageH) => ({ accessExpiresAt: NOW + DAY - ageH * H, lastRefreshedAt: NOW - ageH * H });

test('TIKTOK_SKEW_MS is 4h, which is the 20h cadence — not 20h, which would be 4h', () => {
  assert.strictEqual(refreshJob.TIKTOK_SKEW_MS, 4 * H, 'a 20h cadence on a 24h token is a 4h skew');
  assert.notStrictEqual(refreshJob.TIKTOK_SKEW_MS, 20 * H, 'the inverted reading would be 6x the churn');
});

test('a TikTok token is NOT due at 19h and IS due at 20h', () => {
  const skew = refreshJob.TIKTOK_SKEW_MS;
  for (const ageH of [0, 1, 12, 19, 19.9]) {
    assert.strictEqual(
      refreshJob._isDue(ttEntry(ageH), NOW, skew, 7), false,
      `a ${ageH}h-old token must not be due`,
    );
  }
  for (const ageH of [20, 20.1, 23, 25]) {
    assert.strictEqual(
      refreshJob._isDue(ttEntry(ageH), NOW, skew, 7), true,
      `a ${ageH}h-old token must be due`,
    );
  }
});

test('the shared DEFAULT_SKEW_MS is unchanged, and TikTok does not inherit it', () => {
  assert.strictEqual(refreshJob.DEFAULT_SKEW_MS, 24 * H, 'other providers keep the 24h default');
  assert.notStrictEqual(refreshJob.TIKTOK_SKEW_MS, refreshJob.DEFAULT_SKEW_MS);
  // A 20h-old TikTok token is due under the TikTok skew but the SAME entry under
  // the shared default is also due — the default is wider than the token's life,
  // which is exactly why TikTok needed its own.
  assert.strictEqual(refreshJob._isDue(ttEntry(20), NOW, refreshJob.TIKTOK_SKEW_MS, 7), true);
  // And a long-lived non-TikTok token is still governed by the default.
  const longLived = { accessExpiresAt: NOW + 10 * DAY, lastRefreshedAt: NOW };
  assert.strictEqual(refreshJob._isDue(longLived, NOW, refreshJob.DEFAULT_SKEW_MS, 7), false);
});

test('runOnce applies the TikTok skew to TikTok and the shared default to Google', async () => {
  // The constants existing is not the same as them being wired. Drive runOnce.
  const now = NOW;
  const seen = [];
  const ns = {
    tiktok: { oid: { refreshToken: 'rt', accessExpiresAt: now + 5 * H, lastRefreshedAt: now } },
    google: { channels: { ch: { refreshToken: 'rt', accessExpiresAt: now + 5 * H, lastRefreshedAt: now } } },
  };
  await refreshJob.runOnce({
    now: () => now,
    secretStore: { getNamespace: (k) => ns[k] || {} },
    tiktokClient: { getAccessToken: async (id, d) => { seen.push(['tiktok', d && d.minRemainingMs]); return { accessToken: 'x' }; } },
    youtubeClient: { getAccessToken: async () => { seen.push(['google', null]); return { accessToken: 'x' }; } },
    logger: { info() {}, warn() {}, error() {} },
  });
  // A token with 5h left: due under the shared 24h default (Google), NOT due
  // under TikTok's 4h skew. So Google refreshes and TikTok does not.
  assert.deepEqual(seen, [['google', null]], 'TikTok must use its own skew, Google the default');
});

test('a caller-supplied skewMs retunes the SHARED default and never TikTok', async () => {
  // The isolation contract, exercised rather than assumed: without passing
  // deps.skewMs, mutating tiktokSkewMs to fall back to it stays green. Here a
  // 1h shared skew would leave a 3h-remaining TikTok token NOT due, while its
  // own 4h skew says it IS — so the two answers differ and the test can tell
  // which one was used.
  const now = NOW;
  const seen = [];
  const ns = {
    tiktok: { oid: { refreshToken: 'rt', accessExpiresAt: now + 3 * H, lastRefreshedAt: now } },
    google: {},
  };
  await refreshJob.runOnce({
    now: () => now,
    skewMs: 1 * H, // deliberately narrower than TIKTOK_SKEW_MS
    secretStore: { getNamespace: (k) => ns[k] || {} },
    tiktokClient: { getAccessToken: async () => { seen.push('tiktok'); return { accessToken: 'x' }; } },
    youtubeClient: null,
    logger: { info() {}, warn() {}, error() {} },
  });
  assert.deepEqual(seen, ['tiktok'],
    'TikTok must stay on its own 4h skew even when the shared default is retuned');
});

test('the scheduler tells the client what fresh means, so a due verdict is not inert', async () => {
  // THE defect this closes. _isDue saying "due" does nothing on its own:
  // getAccessToken short-circuits on its own 60s skew, so a token with 4h left
  // is handed back unchanged and no renewal happens at 20h. Proven by counting
  // network calls, not by reading code.
  const now = NOW;
  let passedMin = null;
  const ns = { tiktok: { oid: { refreshToken: 'rt', accessExpiresAt: now + 3 * H, lastRefreshedAt: now } }, google: {} };
  await refreshJob.runOnce({
    now: () => now,
    secretStore: { getNamespace: (k) => ns[k] || {} },
    tiktokClient: { getAccessToken: async (id, d) => { passedMin = d && d.minRemainingMs; return { accessToken: 'x' }; } },
    youtubeClient: null,
    logger: { info() {}, warn() {}, error() {} },
  });
  assert.strictEqual(
    passedMin, refreshJob.TIKTOK_SKEW_MS,
    'the job must pass its skew down, or the client will short-circuit and the cadence never happens',
  );
});

test('_isDue still honours the legacy expiresAt field', () => {
  const legacy = { expiresAt: NOW + 10 * DAY, lastRefreshedAt: NOW - 1000 };
  assert.strictEqual(refreshJob._isDue(legacy, NOW, SKEW, 7), false, 'read both, so other providers keep working');
});

test('_isDue prefers accessExpiresAt when both are present', () => {
  const both = { accessExpiresAt: NOW + 10 * DAY, expiresAt: NOW - DAY, lastRefreshedAt: NOW - 1000 };
  assert.strictEqual(refreshJob._isDue(both, NOW, SKEW, 7), false, 'the canonical field wins');
});

test('a missing expiry is still due, and staleness still applies', () => {
  assert.strictEqual(refreshJob._isDue({ lastRefreshedAt: NOW }, NOW, SKEW, 7), true, 'no expiry at all is due');
  assert.strictEqual(
    refreshJob._isDue({ accessExpiresAt: NOW + 30 * DAY }, NOW, SKEW, 7), true,
    'no lastRefreshedAt is due',
  );
  assert.strictEqual(
    refreshJob._isDue({ accessExpiresAt: NOW + 30 * DAY, lastRefreshedAt: NOW - 8 * DAY }, NOW, SKEW, 7), true,
    'past staleAfterDays is due even with a valid token',
  );
  assert.strictEqual(
    refreshJob._isDue({ accessExpiresAt: NOW + 30 * DAY, lastRefreshedAt: NOW - 6 * DAY }, NOW, SKEW, 7), false,
    'inside staleAfterDays with a valid token is not due',
  );
});

test('getAccessToken honours minRemainingMs, so the renewal actually lands at 20h', async () => {
  // Counted network calls, not inspected code. Before minRemainingMs existed,
  // EVERY one of these was 0 until the token had already expired: the scheduler
  // was decorative and TikTok refreshed lazily, after death.
  const DAYMS = 24 * H;
  const base = Date.now();
  let fetches = 0;
  const deps = (ageH, min) => ({
    minRemainingMs: min,
    secretStore: {
      getNamespace: () => ({
        client: { clientId: 'cid', clientSecret: 'cs' },
        oid: {
          accessToken: 'at', refreshToken: 'rt',
          accessExpiresAt: base + DAYMS - ageH * H,
          refreshExpiresAt: base + 365 * DAYMS,
        },
      }),
      setEntry: async () => {},
    },
    fetchImpl: async () => {
      fetches += 1;
      return { ok: true, status: 200, json: { access_token: 'new', expires_in: 86400, refresh_token: 'rt2' } };
    },
  });

  for (const ageH of [1, 12, 19, 19.9]) {
    client._tokenCache.clear(); fetches = 0;
    await client.getAccessToken('oid', deps(ageH, refreshJob.TIKTOK_SKEW_MS));
    assert.strictEqual(fetches, 0, `a ${ageH}h-old token must not be renewed yet`);
  }
  for (const ageH of [20, 21, 23]) {
    client._tokenCache.clear(); fetches = 0;
    await client.getAccessToken('oid', deps(ageH, refreshJob.TIKTOK_SKEW_MS));
    assert.strictEqual(fetches, 1, `a ${ageH}h-old token must be renewed`);
  }

  // An ad-hoc caller passes nothing and keeps the original 60s behaviour — a
  // caller may raise the freshness bar, never lower it for everyone else.
  for (const ageH of [1, 20, 23]) {
    client._tokenCache.clear(); fetches = 0;
    await client.getAccessToken('oid', deps(ageH, undefined));
    assert.strictEqual(fetches, 0, `ad-hoc callers must be unaffected at ${ageH}h`);
  }

  // And a caller cannot use minRemainingMs to get a STALER token than the 60s floor.
  client._tokenCache.clear(); fetches = 0;
  await client.getAccessToken('oid', deps(23.999, 1));
  assert.strictEqual(fetches, 1, 'the 60s floor still forces a refresh near expiry');
});

test('the WARM-CACHE path honours minRemainingMs too', async () => {
  // Every case above clears _tokenCache first, which means none of them
  // exercise the in-memory branch — reverting that predicate to the bare 60s
  // skew left the suite green while the cadence went inert whenever a token was
  // already cached, which is the normal steady state.
  const DAYMS = 24 * H;
  const base = Date.now();
  let fetches = 0;
  const cred = {
    accessToken: 'at', refreshToken: 'rt',
    accessExpiresAt: base + 3 * H, // 3h left: fresh for 60s, STALE for a 4h minimum
    refreshExpiresAt: base + 365 * DAYMS,
  };
  const deps = {
    minRemainingMs: refreshJob.TIKTOK_SKEW_MS,
    secretStore: {
      getNamespace: () => ({ client: { clientId: 'cid', clientSecret: 'cs' }, oid: cred }),
      setEntry: async () => {},
    },
    fetchImpl: async () => {
      fetches += 1;
      return { ok: true, status: 200, json: { access_token: 'new', expires_in: 86400, refresh_token: 'rt' } };
    },
  };

  // Pre-populate the cache exactly as a previous ad-hoc call would have.
  client._tokenCache.clear();
  client._tokenCache.set(client._makeTokenCacheKey('oid', 'rt'), {
    accessToken: 'cached-at', expiresAt: cred.accessExpiresAt,
  });

  await client.getAccessToken('oid', deps);
  assert.strictEqual(fetches, 1, 'a warm cache entry with 3h left must NOT satisfy a 4h minimum');
});

test('an infeasible minRemainingMs cannot cause a refresh storm', async () => {
  // A minimum at or above the token's lifetime can never be satisfied, so every
  // call refreshes and every refresh is immediately stale again — a loop that
  // repeatedly exercises the lost-response window this path exists to avoid.
  const DAYMS = 24 * H;
  const base = Date.now();
  for (const bad of [Infinity, Number.NaN, 999 * H, -1, 0, '4h', null]) {
    let fetches = 0;
    const cred = {
      accessToken: 'at', refreshToken: 'rt',
      accessExpiresAt: base + 20 * H, // 20h left — plenty by any sane measure
      refreshExpiresAt: base + 365 * DAYMS,
    };
    client._tokenCache.clear();
    await client.getAccessToken('oid', {
      minRemainingMs: bad,
      secretStore: {
        getNamespace: () => ({ client: { clientId: 'cid', clientSecret: 'cs' }, oid: cred }),
        setEntry: async () => {},
      },
      fetchImpl: async () => { fetches += 1; return { ok: true, status: 200, json: { access_token: 'n', expires_in: 86400, refresh_token: 'rt' } }; },
    });
    assert.strictEqual(fetches, 0, `an infeasible minimum (${String(bad)}) must fall back to the 60s floor, not refresh`);
  }
});

test('the lastRefreshedAt stamp is what keeps the staleness branch reachable', () => {
  // What the stamp actually buys, stated precisely rather than optimistically:
  // it is the staleness branch's only input. Without it that branch returns
  // "due" unconditionally, so for any token long-lived enough to clear the skew
  // the entry would still be refreshed every tick.
  const longLived = NOW + 10 * DAY;
  assert.strictEqual(
    refreshJob._isDue({ accessExpiresAt: longLived }, NOW, SKEW, 7), true,
    'no stamp: staleness cannot be evaluated, so it is always due',
  );
  assert.strictEqual(
    refreshJob._isDue({ accessExpiresAt: longLived, lastRefreshedAt: NOW }, NOW, SKEW, 7), false,
    'with a stamp: fresh, so not due',
  );
  assert.strictEqual(
    refreshJob._isDue({ accessExpiresAt: longLived, lastRefreshedAt: NOW - 8 * DAY }, NOW, SKEW, 7), true,
    'with a stamp: genuinely stale, so due',
  );
});
