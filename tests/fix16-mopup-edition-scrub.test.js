'use strict';

// fix16 mop-up: what a signed edition carries off this Mac.
//   edition-write-r1-2  a scrape error / health message loses credential-shaped
//                       text, URL queries and every home or volume path
//   edition-write-r2-6  roster platform URLs and the settings sidecar carry no
//                       secret, no script URL and no nested secret or path
// Pure functions; no Electron, no network, no live profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-mopup-scrub-'));
function stub(spec, exports) {
  const r = require.resolve(spec);
  require.cache[r] = { id: r, filename: r, loaded: true, exports };
}
stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });
stub('electron', {
  app: { getPath: () => BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false },
  ipcMain: { handle() {}, on() {} },
  safeStorage: { isEncryptionAvailable: () => false },
});
process.on('exit', () => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) {} });

const { _editionMessage } = require('../electron/v2/read-models/presentation/collection/collector-status');
const { _sanitizePlatforms } = require('../electron/setup-profile');
const wt = require('../electron/workspace-transfer');
const build = require('../electron/v2/sync/edition-build');

test('edition-write-r1-2: credential-shaped error text never leaves the Mac', () => {
  const cases = [
    'Bearer abc123def sessionid=ZZZ9',
    'GET https://x.com/a?access_token=SECRET&b=1 failed',
    'open /home/bob/secret.json failed',
    'open C:\\Users\\bob\\secret.json failed',
    'read /Volumes/Backup/bob/profile failed',
    'cookie: sessionid=abc; csrftoken=def',
    'api_key="k-123" rejected',
  ];
  const out = cases.map(_editionMessage).join('\n');
  for (const leak of ['abc123def', 'ZZZ9', 'SECRET', 'bob', 'Backup', 'sessionid=abc', 'def', 'k-123']) {
    assert.ok(!out.includes(leak), `${leak} leaked: ${out}`);
  }
  // Plain-language messages are untouched.
  assert.equal(_editionMessage('Timeout 30000ms exceeded'), 'Timeout 30000ms exceeded');
  assert.equal(_editionMessage('Spotify needs a token refresh'), 'Spotify needs a token refresh');
  assert.equal(_editionMessage('HTTP 401 from https://api.spotify.com/v1/me'), 'HTTP 401 from https://api.spotify.com/v1/me');
});

test('edition-write-r2-6: roster platform URLs carry no secret query and no script URL', () => {
  const p = _sanitizePlatforms({
    instagram: { enabled: true, url: 'https://instagram.com/a?token=SECRET&igsh=1' },
    evil: { url: 'javascript:alert(1)' },
    file: { url: 'file:///Users/a/x' },
    creds: { url: 'https://u:pw@example.com/p#frag' },
    facebook: { url: 'https://www.facebook.com/profile.php?id=123' },
  });
  assert.equal(p.instagram.url, 'https://instagram.com/a');
  assert.equal(p.evil.url, undefined);
  assert.equal(p.file.url, undefined);
  assert.equal(p.creds.url, 'https://example.com/p');
  assert.equal(p.facebook.url, 'https://www.facebook.com/profile.php?id=123', 'an id parameter is the profile itself');
  const roster = build._internal.buildRosterSidecar({ accounts: [{ id: 'a1', name: 'A', platforms: { instagram: { url: 'https://instagram.com/a?access_token=S' } } }] }, ['a1']);
  assert.ok(!JSON.stringify(roster).includes('access_token'));
});

test('edition-write-r2-6: nested secrets and local paths are stripped from transferable settings', () => {
  const clean = wt._stripSecretKeys(wt._sanitizeSettings({
    workspaceName: { deep: { apiKey: 'sk-1', path: '/Users/a/x', keep: 'ok' } },
    scrapingPreferExact: { token: 't', tiktok: true },
    exportDefaults: { folder: '/Users/alec/Desktop', format: 'pdf' },
  }));
  const s = JSON.stringify(clean);
  for (const leak of ['sk-1', '/Users/', '"token"', 'apiKey']) assert.ok(!s.includes(leak), `${leak} leaked: ${s}`);
  assert.equal(clean.workspaceName.deep.keep, 'ok');
  assert.equal(clean.scrapingPreferExact.tiktok, true);
  assert.equal(clean.exportDefaults.format, 'pdf');

  const side = build._internal.buildSettingsSidecar({
    workspaceName: { deep: { apiKey: 'sk-1' } },
    organizationMode: 'yes',
    workspaceTimezone: 'America/Chicago',
    scrapingPreferExact: { token: 't', youtube: false },
  });
  assert.equal(side.workspaceName, undefined, 'an identity key of the wrong shape is not published');
  assert.equal(side.organizationMode, undefined);
  assert.equal(side.workspaceTimezone, 'America/Chicago');
  assert.deepEqual(side.scrapingPreferExact, { youtube: false });
  assert.deepEqual(build._internal.buildSettingsSidecar({ workspaceName: 'Team', organizationMode: true }), { workspaceName: 'Team', organizationMode: true });
});
