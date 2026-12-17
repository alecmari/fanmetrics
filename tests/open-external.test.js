'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// _isAllowedExternalUrl is a pure function extracted from the handler for
// testability. ipc-handlers.js exports it alongside registerIpcHandlers.
// NOTE: ipc-handlers.js requires 'electron' at the module level, but in the
// test environment Electron is not available. We stub the minimum surface
// needed to allow the require to succeed without loading Electron's native
// bindings.
const Module = require('module');
const originalLoad = Module._load;
Module._load = function stubElectron(request, ...rest) {
  if (request === 'electron') {
    return {
      ipcMain: { handle: () => {} },
      BrowserWindow: {},
      shell: { openExternal: async () => {} },
      app: { getVersion: () => '0.0.0', getPath: () => '/tmp' },
      dialog: {},
    };
  }
  if (request === 'electron-log') {
    return { warn: () => {}, info: () => {}, error: () => {} };
  }
  return originalLoad.call(this, request, ...rest);
};

let _isAllowedExternalUrl;
let _redactSettingsForRenderer;
try {
  ({ _isAllowedExternalUrl, _redactSettingsForRenderer } = require('../electron/ipc-handlers'));
} finally {
  // Restore original loader so other requires in this process are unaffected.
  Module._load = originalLoad;
}

// 1. http:// is rejected (only https allowed).
test('_isAllowedExternalUrl rejects http://', () => {
  assert.equal(_isAllowedExternalUrl('http://example.com'), false);
});

// 2. https:// with a normal hostname is allowed.
test('_isAllowedExternalUrl allows https://', () => {
  assert.equal(_isAllowedExternalUrl('https://example.com'), true);
});

// 3. Credentials embedded in URL are rejected.
test('_isAllowedExternalUrl rejects URL with credentials', () => {
  assert.equal(_isAllowedExternalUrl('https://user:pass@example.com'), false);
});

// 4. localhost is rejected.
test('_isAllowedExternalUrl rejects localhost', () => {
  assert.equal(_isAllowedExternalUrl('https://localhost/foo'), false);
});

// 5. 127.x.x.x loopback is rejected.
test('_isAllowedExternalUrl rejects 127.0.0.1', () => {
  assert.equal(_isAllowedExternalUrl('https://127.0.0.1/foo'), false);
});

// 6. IPv6 loopback ::1 is rejected.
test('_isAllowedExternalUrl rejects ::1', () => {
  assert.equal(_isAllowedExternalUrl('https://[::1]/foo'), false);
});

// 7. .local mDNS hostname is rejected.
test('_isAllowedExternalUrl rejects .local hostname', () => {
  assert.equal(_isAllowedExternalUrl('https://foo.local/bar'), false);
});

// 8. Non-URL string is rejected.
test('_isAllowedExternalUrl rejects non-URL string', () => {
  assert.equal(_isAllowedExternalUrl('not-a-url'), false);
});

// 9. javascript: scheme is rejected.
test('_isAllowedExternalUrl rejects javascript: scheme', () => {
  assert.equal(_isAllowedExternalUrl('javascript:alert(1)'), false);
});

// 10. 0.0.0.0 is rejected.
test('_isAllowedExternalUrl rejects 0.0.0.0', () => {
  assert.equal(_isAllowedExternalUrl('https://0.0.0.0/foo'), false);
});

// 11. Non-string input is rejected.
test('_isAllowedExternalUrl rejects non-string input', () => {
  assert.equal(_isAllowedExternalUrl(null), false);
  assert.equal(_isAllowedExternalUrl(42), false);
  assert.equal(_isAllowedExternalUrl(undefined), false);
});

// 12. ftp:// scheme is rejected.
test('_isAllowedExternalUrl rejects ftp:// scheme', () => {
  assert.equal(_isAllowedExternalUrl('ftp://example.com/file'), false);
});

// 13. URL with username only (no password) is still rejected.
test('_isAllowedExternalUrl rejects URL with username only', () => {
  assert.equal(_isAllowedExternalUrl('https://user@example.com'), false);
});

// 14. RFC 1918 — 10/8.
test('_isAllowedExternalUrl rejects RFC1918 10/8', () => {
  assert.equal(_isAllowedExternalUrl('https://10.0.0.1/'), false);
  assert.equal(_isAllowedExternalUrl('https://10.255.255.255/'), false);
});

// 15. RFC 1918 — 172.16/12.
test('_isAllowedExternalUrl rejects RFC1918 172.16/12', () => {
  assert.equal(_isAllowedExternalUrl('https://172.16.0.1/'), false);
  assert.equal(_isAllowedExternalUrl('https://172.31.255.255/'), false);
  assert.equal(_isAllowedExternalUrl('https://172.15.0.1/'), true);
  assert.equal(_isAllowedExternalUrl('https://172.32.0.1/'), true);
});

// 16. RFC 1918 — 192.168/16.
test('_isAllowedExternalUrl rejects RFC1918 192.168/16', () => {
  assert.equal(_isAllowedExternalUrl('https://192.168.1.1/'), false);
});

// 17. Link-local IPv4 169.254/16 (includes cloud metadata endpoint).
test('_isAllowedExternalUrl rejects link-local 169.254/16', () => {
  assert.equal(_isAllowedExternalUrl('https://169.254.169.254/'), false);
  assert.equal(_isAllowedExternalUrl('https://169.254.0.1/'), false);
});

// 18. 0/8 whole block (not just 0.0.0.0).
test('_isAllowedExternalUrl rejects 0/8 block', () => {
  assert.equal(_isAllowedExternalUrl('https://0.1.2.3/'), false);
  assert.equal(_isAllowedExternalUrl('https://0.255.255.255/'), false);
});

// 19. IPv6 link-local fe80::/10 (fe80–febf).
test('_isAllowedExternalUrl rejects IPv6 link-local fe80::/10', () => {
  assert.equal(_isAllowedExternalUrl('https://[fe80::1]/'), false);
  assert.equal(_isAllowedExternalUrl('https://[fe90::1]/'), false);
  assert.equal(_isAllowedExternalUrl('https://[fea0::1]/'), false);
  assert.equal(_isAllowedExternalUrl('https://[febf::1]/'), false);
});

// 20. IPv6 ULA fc00::/7 (fc00–fdff).
test('_isAllowedExternalUrl rejects IPv6 ULA fc00::/7', () => {
  assert.equal(_isAllowedExternalUrl('https://[fc00::1]/'), false);
  assert.equal(_isAllowedExternalUrl('https://[fd12::1]/'), false);
});

// 21. IPv6 unspecified address [::].
test('_isAllowedExternalUrl rejects IPv6 unspecified [::]', () => {
  assert.equal(_isAllowedExternalUrl('https://[::]/'), false);
});

// 22. IPv4-mapped IPv6 — WHATWG canonicalizes to hex groups.
//   [::ffff:7f00:1]   = 127.0.0.1
//   [::ffff:a9fe:a9fe] = 169.254.169.254
test('_isAllowedExternalUrl rejects IPv4-mapped IPv6', () => {
  assert.equal(_isAllowedExternalUrl('https://[::ffff:7f00:1]/'), false);
  assert.equal(_isAllowedExternalUrl('https://[::ffff:a9fe:a9fe]/'), false);
});

test('_redactSettingsForRenderer exposes suffixes for stored integration keys without raw secrets', () => {
  const safe = _redactSettingsForRenderer({
    apifyToken: 'apify-token-abcd',
    youtubeApiKey: 'youtube-key-wxyz',
    facebookAccessToken: 'facebook-token-1234',
    twitchClientId: 'abcdefghijklmnopqrstuvwxyz0123',
    twitchClientSecret: 'twitch-secret-5678',
    harmless: 'visible',
  });
  assert.equal(safe.hasApifyToken, true);
  assert.equal(safe.apifyTokenSuffix, 'abcd');
  assert.equal(safe.hasYoutubeApiKey, true);
  assert.equal(safe.youtubeApiKeySuffix, 'wxyz');
  assert.equal(safe.hasFacebookAccessToken, true);
  assert.equal(safe.facebookAccessTokenSuffix, '1234');
  // Twitch: Client ID is non-secret and stays readable; Client Secret is
  // redacted to has* + *Suffix like the other secrets.
  assert.equal(safe.twitchClientId, 'abcdefghijklmnopqrstuvwxyz0123');
  assert.equal(safe.hasTwitchClientSecret, true);
  assert.equal(safe.twitchClientSecretSuffix, '5678');
  assert.equal(Object.prototype.hasOwnProperty.call(safe, 'twitchClientSecret'), false);
  assert.equal(safe.harmless, 'visible');
  assert.equal(Object.prototype.hasOwnProperty.call(safe, 'apifyToken'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(safe, 'youtubeApiKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(safe, 'facebookAccessToken'), false);
});
