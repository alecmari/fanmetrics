'use strict';

// WU-B0f / S3 — process-global token cache for client_credentials platforms.
// TRACK-B §1.1: N concurrent artist scrapes trigger AT MOST ONE mint; rotating
// any credential changes the key (new mint); a token inside the skew window is
// re-minted; invalidate drops entries.

const test = require('node:test');
const assert = require('node:assert/strict');

const cache = require('../electron/connectors/token-cache');

test('N=8 concurrent getOrMint with the same key triggers exactly one mint', async () => {
  cache._clearAll();
  const key = cache.makeKey('soundcloud', ['client-id-A', 'client-secret-A']);

  let mintCount = 0;
  const mintFn = async () => {
    mintCount += 1;
    // Simulate network latency so all 8 callers overlap the in-flight promise.
    await new Promise((r) => setTimeout(r, 25));
    return { accessToken: `tok-${mintCount}`, expiresAt: Date.now() + 3600_000 };
  };

  const results = await Promise.all(
    Array.from({ length: 8 }, () => cache.getOrMint(key, mintFn))
  );

  assert.equal(mintCount, 1, `expected exactly 1 mint, got ${mintCount}`);
  // All callers got the SAME token.
  for (const r of results) {
    assert.equal(r.error, undefined);
    assert.equal(r.accessToken, 'tok-1');
  }
});

test('a cached token is reused on the next call (no second mint)', async () => {
  cache._clearAll();
  const key = cache.makeKey('spotify', ['cid', 'csecret']);
  let mintCount = 0;
  const mintFn = async () => {
    mintCount += 1;
    return { accessToken: `t${mintCount}`, expiresAt: Date.now() + 3600_000 };
  };

  const a = await cache.getOrMint(key, mintFn);
  const b = await cache.getOrMint(key, mintFn);
  assert.equal(mintCount, 1);
  assert.equal(a.accessToken, 't1');
  assert.equal(b.accessToken, 't1');
});

test('a token inside the skew window is re-minted', async () => {
  cache._clearAll();
  const key = cache.makeKey('soundcloud', ['cid', 'csecret']);
  let mintCount = 0;

  // First mint expires in 30s; with a 60s skew it is already "stale".
  const mintShort = async () => {
    mintCount += 1;
    return { accessToken: `s${mintCount}`, expiresAt: Date.now() + 30_000 };
  };
  const first = await cache.getOrMint(key, mintShort, 60_000);
  assert.equal(first.accessToken, 's1');

  // Next call sees expiresAt - skew < now → re-mint.
  const mintLong = async () => {
    mintCount += 1;
    return { accessToken: `s${mintCount}`, expiresAt: Date.now() + 3600_000 };
  };
  const second = await cache.getOrMint(key, mintLong, 60_000);
  assert.equal(mintCount, 2);
  assert.equal(second.accessToken, 's2');

  // Now well outside the skew window → reused.
  const third = await cache.getOrMint(key, mintLong, 60_000);
  assert.equal(mintCount, 2);
  assert.equal(third.accessToken, 's2');
});

test('rotating any credential changes the key → new mint', async () => {
  cache._clearAll();
  const keyA = cache.makeKey('soundcloud', ['cid', 'secret-OLD']);
  const keyB = cache.makeKey('soundcloud', ['cid', 'secret-NEW']);
  assert.notEqual(keyA, keyB, 'rotated secret must produce a different key');

  let mintCount = 0;
  const mintFn = async () => {
    mintCount += 1;
    return { accessToken: `k${mintCount}`, expiresAt: Date.now() + 3600_000 };
  };

  const a = await cache.getOrMint(keyA, mintFn);
  const b = await cache.getOrMint(keyB, mintFn);
  assert.equal(mintCount, 2, 'rotated credential must mint anew');
  assert.equal(a.accessToken, 'k1');
  assert.equal(b.accessToken, 'k2');
});

test('a failed mint is not cached and is not thrown', async () => {
  cache._clearAll();
  const key = cache.makeKey('spotify', ['cid', 'csecret']);
  let calls = 0;
  const failingThenOk = async () => {
    calls += 1;
    if (calls === 1) return { error: 'sc_token_expired' };
    return { accessToken: 'good', expiresAt: Date.now() + 3600_000 };
  };

  const first = await cache.getOrMint(key, failingThenOk);
  assert.equal(first.error, 'sc_token_expired');
  // Not cached → second call retries and succeeds.
  const second = await cache.getOrMint(key, failingThenOk);
  assert.equal(second.error, undefined);
  assert.equal(second.accessToken, 'good');
  assert.equal(calls, 2);
});

test('invalidate(key) drops a single entry', async () => {
  cache._clearAll();
  const key = cache.makeKey('twitch', ['cid', 'csecret']);
  let mintCount = 0;
  const mintFn = async () => {
    mintCount += 1;
    return { accessToken: `v${mintCount}`, expiresAt: Date.now() + 3600_000 };
  };
  await cache.getOrMint(key, mintFn);
  assert.equal(cache.invalidate(key), true);
  assert.equal(cache.invalidate(key), false, 'second invalidate finds nothing');
  // After invalidation a fresh mint happens.
  await cache.getOrMint(key, mintFn);
  assert.equal(mintCount, 2);
});

test('invalidatePlatform drops every entry for a platform only', async () => {
  cache._clearAll();
  const scKeyA = cache.makeKey('soundcloud', ['a', '1']);
  const scKeyB = cache.makeKey('soundcloud', ['b', '2']);
  const spKey = cache.makeKey('spotify', ['c', '3']);
  const mk = (label) => async () => ({
    accessToken: label,
    expiresAt: Date.now() + 3600_000,
  });
  await cache.getOrMint(scKeyA, mk('scA'));
  await cache.getOrMint(scKeyB, mk('scB'));
  await cache.getOrMint(spKey, mk('sp'));

  const dropped = cache.invalidatePlatform('soundcloud');
  assert.equal(dropped, 2);

  // soundcloud keys re-mint; spotify untouched.
  let scMints = 0;
  await cache.getOrMint(scKeyA, async () => {
    scMints += 1;
    return { accessToken: 'scA2', expiresAt: Date.now() + 3600_000 };
  });
  assert.equal(scMints, 1, 'soundcloud entry was dropped → re-mint');

  let spMints = 0;
  const sp = await cache.getOrMint(spKey, async () => {
    spMints += 1;
    return { accessToken: 'sp2', expiresAt: Date.now() + 3600_000 };
  });
  assert.equal(spMints, 0, 'spotify entry survived');
  assert.equal(sp.accessToken, 'sp');
});

test('a mintFn that throws yields a typed error, not a throw', async () => {
  cache._clearAll();
  const key = cache.makeKey('spotify', ['x', 'y']);
  const boom = async () => {
    throw new Error('unexpected');
  };
  const r = await cache.getOrMint(key, boom);
  assert.equal(r.error, 'mint_failed');
});
