'use strict';

/**
 * tests/log-redactor.test.js
 *
 * Unit tests for electron/shared/log-redactor.js.
 * All tests run fully offline — no network, no Electron, no electron-log runtime.
 * The hook function and scrubValue are imported and exercised directly.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  makeRedactHook,
  scrubValue,
  isSecretKey,
  REDACTED,
} = require('../electron/shared/log-redactor');

// ---------------------------------------------------------------------------
// isSecretKey — key detection
// ---------------------------------------------------------------------------
describe('isSecretKey', () => {
  it('matches SECRET_KEY_PATTERN keys (token/secret/password/apikey/api_key)', () => {
    assert.equal(isSecretKey('token'), true);
    assert.equal(isSecretKey('accesstoken'), true);
    assert.equal(isSecretKey('myToken'), true);
    assert.equal(isSecretKey('clientSecret'), true);
    assert.equal(isSecretKey('password'), true);
    assert.equal(isSecretKey('apiKey'), true);
    assert.equal(isSecretKey('api_key'), true);
    assert.equal(isSecretKey('APIKEY'), true);
  });

  it('matches explicit secret-store field names', () => {
    assert.equal(isSecretKey('systemUserToken'), true);
    assert.equal(isSecretKey('accessToken'), true);
    assert.equal(isSecretKey('refreshToken'), true);
    assert.equal(isSecretKey('clientSecret'), true);
    assert.equal(isSecretKey('code_verifier'), true);
    assert.equal(isSecretKey('x25519PrivateKeySecret'), true);
    assert.equal(isSecretKey('dekSecret'), true);
    assert.equal(isSecretKey('signPrivPkcs8'), true);
    assert.equal(isSecretKey('sealPrivPkcs8'), true);
  });

  it('does NOT match normal non-secret keys', () => {
    assert.equal(isSecretKey('platform'), false);
    assert.equal(isSecretKey('followers'), false);
    assert.equal(isSecretKey('accountId'), false);
    assert.equal(isSecretKey('url'), false);
    assert.equal(isSecretKey('status'), false);
    assert.equal(isSecretKey('connected'), false);
  });
});

// ---------------------------------------------------------------------------
// scrubValue — each named secret key
// ---------------------------------------------------------------------------
describe('scrubValue — named secret keys', () => {
  it('redacts systemUserToken', () => {
    const result = scrubValue({ systemUserToken: 'super-secret-meta-token' });
    assert.equal(result.systemUserToken, REDACTED);
  });

  it('redacts accessToken', () => {
    const result = scrubValue({ accessToken: 'acc-abc123' });
    assert.equal(result.accessToken, REDACTED);
  });

  it('redacts refreshToken', () => {
    const result = scrubValue({ refreshToken: 'ref-xyz' });
    assert.equal(result.refreshToken, REDACTED);
  });

  it('redacts clientSecret', () => {
    const result = scrubValue({ clientSecret: 'cs-456' });
    assert.equal(result.clientSecret, REDACTED);
  });

  it('redacts code_verifier', () => {
    const result = scrubValue({ code_verifier: 'pkce-verifier-string' });
    assert.equal(result.code_verifier, REDACTED);
  });

  it('redacts SECRET_KEY_PATTERN match: token', () => {
    const result = scrubValue({ token: 'tok-111' });
    assert.equal(result.token, REDACTED);
  });

  it('redacts SECRET_KEY_PATTERN match: password', () => {
    const result = scrubValue({ password: 'hunter2' });
    assert.equal(result.password, REDACTED);
  });

  it('redacts SECRET_KEY_PATTERN match: apiKey', () => {
    const result = scrubValue({ apiKey: 'key-abc' });
    assert.equal(result.apiKey, REDACTED);
  });

  it('redacts SECRET_KEY_PATTERN match: api_key', () => {
    const result = scrubValue({ api_key: 'key-def' });
    assert.equal(result.api_key, REDACTED);
  });

  it('does not redact non-secret keys', () => {
    const result = scrubValue({ platform: 'spotify', followers: 1234 });
    assert.equal(result.platform, 'spotify');
    assert.equal(result.followers, 1234);
  });
});

// ---------------------------------------------------------------------------
// scrubValue — nested objects
// ---------------------------------------------------------------------------
describe('scrubValue — nested objects', () => {
  it('recursively redacts secret keys at depth', () => {
    const obj = {
      meta: {
        assetId: 'artist-1',
        systemUserToken: 'deep-token',
        nested: {
          clientSecret: 'deep-secret',
          label: 'visible',
        },
      },
    };
    const result = scrubValue(obj);
    assert.equal(result.meta.assetId, 'artist-1');
    assert.equal(result.meta.systemUserToken, REDACTED);
    assert.equal(result.meta.nested.clientSecret, REDACTED);
    assert.equal(result.meta.nested.label, 'visible');
  });

  it('preserves non-secret values at every level', () => {
    const obj = { a: { b: { c: 'safe', d: 42 } } };
    const result = scrubValue(obj);
    assert.equal(result.a.b.c, 'safe');
    assert.equal(result.a.b.d, 42);
  });
});

// ---------------------------------------------------------------------------
// scrubValue — arrays
// ---------------------------------------------------------------------------
describe('scrubValue — arrays', () => {
  it('scrubs secret keys inside objects inside arrays', () => {
    const arr = [
      { platform: 'tiktok', accessToken: 'tok-1' },
      { platform: 'spotify', clientSecret: 'sec-2', followers: 500 },
    ];
    const result = scrubValue(arr);
    assert.equal(result[0].platform, 'tiktok');
    assert.equal(result[0].accessToken, REDACTED);
    assert.equal(result[1].platform, 'spotify');
    assert.equal(result[1].clientSecret, REDACTED);
    assert.equal(result[1].followers, 500);
  });

  it('passes through primitive array elements unchanged', () => {
    const result = scrubValue([1, 'hello', true, null]);
    assert.deepEqual(result, [1, 'hello', true, null]);
  });

  it('handles nested arrays', () => {
    const result = scrubValue([[{ accessToken: 'inner' }]]);
    assert.equal(result[0][0].accessToken, REDACTED);
  });
});

// ---------------------------------------------------------------------------
// scrubValue — circular references (must not hang or throw)
// ---------------------------------------------------------------------------
describe('scrubValue — circular references', () => {
  it('handles an object that references itself', () => {
    const obj = { platform: 'twitch', accessToken: 'tok-circ' };
    obj.self = obj; // circular
    let result;
    // Should complete without hanging or throwing.
    assert.doesNotThrow(() => {
      result = scrubValue(obj);
    });
    assert.equal(result.platform, 'twitch');
    assert.equal(result.accessToken, REDACTED);
    // The circular reference slot is replaced with the '[circular]' placeholder.
    assert.equal(result.self, '[circular]');
  });

  it('handles a mutually-referencing pair of objects', () => {
    const a = { label: 'a', password: 'pass-a' };
    const b = { label: 'b', ref: a };
    a.ref = b; // mutual cycle
    let result;
    assert.doesNotThrow(() => {
      result = scrubValue(a);
    });
    assert.equal(result.label, 'a');
    assert.equal(result.password, REDACTED);
    // b is included before the cycle closes
    assert.equal(result.ref.label, 'b');
    // a was already seen, so a.ref.ref is '[circular]'
    assert.equal(result.ref.ref, '[circular]');
  });
});

// ---------------------------------------------------------------------------
// scrubValue — Error objects
// ---------------------------------------------------------------------------
describe('scrubValue — Error objects', () => {
  it('redacts a bearer token from an Error message', () => {
    const err = new Error('Request failed: Authorization: Bearer abc123xyz');
    const result = scrubValue(err);
    assert.ok(result instanceof Error);
    assert.ok(!result.message.includes('abc123xyz'), 'bearer token should be scrubbed from error message');
    assert.ok(result.message.includes('Bearer [redacted]'));
  });

  it('preserves Error name and stack (non-secret)', () => {
    const err = new TypeError('bad type');
    const result = scrubValue(err);
    assert.equal(result.name, 'TypeError');
    assert.ok(typeof result.stack === 'string');
  });
});

// ---------------------------------------------------------------------------
// scrubValue — plain strings with Bearer tokens
// ---------------------------------------------------------------------------
describe('scrubValue — Bearer token scrubbing in strings', () => {
  it('replaces "Bearer <value>" in a plain string', () => {
    const result = scrubValue('Authorization: Bearer abc123def456');
    assert.equal(result, 'Authorization: Bearer [redacted]');
  });

  it('replaces multiple Bearer occurrences', () => {
    // Note: \S+ is greedy and includes punctuation like commas.
    // The pattern scrubs each "Bearer <non-whitespace>" span, so the comma
    // attached to tokenA becomes part of the matched span and is consumed.
    const result = scrubValue('first=Bearer tokenA second=Bearer tokenB');
    assert.equal(result, 'first=Bearer [redacted] second=Bearer [redacted]');
  });

  it('passes through strings without secrets unchanged', () => {
    const result = scrubValue('platform=spotify followers=1000');
    assert.equal(result, 'platform=spotify followers=1000');
  });

  it('passes through an empty string', () => {
    assert.equal(scrubValue(''), '');
  });
});

// ---------------------------------------------------------------------------
// scrubValue — sensitive URL/cookie token scrubbing (DEEP-022) + Error.stack (DEEP-021)
// ---------------------------------------------------------------------------
describe('scrubValue — URL/cookie token + Error.stack scrubbing', () => {
  it('redacts a token value in a URL query string but keeps other params', () => {
    const result = scrubValue('GET https://api/x?access_token=URLSECRET&page=2');
    assert.ok(!result.includes('URLSECRET'), 'access_token value must be redacted');
    assert.ok(result.includes('access_token=[redacted]'));
    assert.ok(result.includes('page=2'), 'non-secret params must be preserved');
  });

  it('redacts a sp_dc token in a cookie-style (semicolon-separated) string', () => {
    const result = scrubValue('Cookie: sp_dc=COOKIESECRET; theme=dark');
    assert.ok(!result.includes('COOKIESECRET'), 'cookie token value must be redacted');
    assert.ok(result.includes('sp_dc=[redacted]'));
    assert.ok(result.includes('theme=dark'));
  });

  it('redacts a bare name=value token with no delimiter prefix', () => {
    assert.equal(scrubValue('refresh_token=BARESECRET'), 'refresh_token=[redacted]');
  });

  it('scrubs Bearer + URL tokens embedded in an Error stack frame (DEEP-021)', () => {
    const err = new Error('network down');
    err.stack = 'Error: network down\n    at fetch (https://h/cb?access_token=STACKSECRET:1:1)\n    Bearer STACKBEARER';
    const result = scrubValue(err);
    assert.ok(result instanceof Error);
    assert.ok(!result.stack.includes('STACKSECRET'), 'URL token in stack must be scrubbed');
    assert.ok(!result.stack.includes('STACKBEARER'), 'Bearer token in stack must be scrubbed');
  });

  it('leaves a non-string stack untouched (no throw)', () => {
    const err = new Error('x');
    err.stack = undefined;
    const result = scrubValue(err);
    assert.equal(result.stack, undefined);
  });
});

// ---------------------------------------------------------------------------
// scrubValue — primitives and null/undefined pass through
// ---------------------------------------------------------------------------
describe('scrubValue — primitive pass-through', () => {
  it('passes numbers through unchanged', () => {
    assert.equal(scrubValue(42), 42);
    assert.equal(scrubValue(0), 0);
  });

  it('passes booleans through unchanged', () => {
    assert.equal(scrubValue(true), true);
    assert.equal(scrubValue(false), false);
  });

  it('passes null through unchanged', () => {
    assert.equal(scrubValue(null), null);
  });

  it('passes undefined through unchanged', () => {
    assert.equal(scrubValue(undefined), undefined);
  });
});

// ---------------------------------------------------------------------------
// makeRedactHook — electron-log hook behaviour
// ---------------------------------------------------------------------------
describe('makeRedactHook', () => {
  /**
   * Helper: simulate an electron-log message object.
   */
  function makeMessage(data) {
    return { data: Array.isArray(data) ? data : [data] };
  }

  it('returns the message object (not false)', () => {
    const hook = makeRedactHook();
    const msg = makeMessage({ platform: 'spotify' });
    const result = hook(msg);
    assert.ok(result !== false);
    assert.equal(result, msg);
  });

  it('scrubs a secret key in a logged object argument', () => {
    const hook = makeRedactHook();
    const msg = makeMessage({ accountId: 'a1', accessToken: 'tok-live' });
    hook(msg);
    assert.equal(msg.data[0].accessToken, REDACTED);
    assert.equal(msg.data[0].accountId, 'a1');
  });

  it('scrubs a bearer string among multiple log arguments', () => {
    const hook = makeRedactHook();
    const msg = makeMessage(['Fetching', 'Bearer supersecret']);
    hook(msg);
    assert.equal(msg.data[1], 'Bearer [redacted]');
    assert.equal(msg.data[0], 'Fetching');
  });

  it('scrubs ALL named explicit secret keys in one object', () => {
    const hook = makeRedactHook();
    const msg = makeMessage({
      systemUserToken: 'sut',
      accessToken: 'at',
      refreshToken: 'rt',
      clientSecret: 'cs',
      code_verifier: 'cv',
      platform: 'meta',
    });
    hook(msg);
    const d = msg.data[0];
    assert.equal(d.systemUserToken, REDACTED);
    assert.equal(d.accessToken, REDACTED);
    assert.equal(d.refreshToken, REDACTED);
    assert.equal(d.clientSecret, REDACTED);
    assert.equal(d.code_verifier, REDACTED);
    assert.equal(d.platform, 'meta'); // non-secret stays
  });

  it('does not throw when message.data is missing', () => {
    const hook = makeRedactHook();
    assert.doesNotThrow(() => hook({}));
    assert.doesNotThrow(() => hook(null));
    assert.doesNotThrow(() => hook(undefined));
  });

  it('handles a circular ref in logged data without hanging', function () {
    const hook = makeRedactHook();
    const obj = { label: 'circular-test', token: 'tok-circ' };
    obj.self = obj;
    const msg = makeMessage(obj);
    assert.doesNotThrow(() => hook(msg));
    assert.equal(msg.data[0].token, REDACTED);
  });
});
