'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// fix16 ipc-surface-r1-1 / ipc-surface-r2-3 / secrets-r1-4 / secrets-r2-1:
// the Capture Window's saved-login assist is bound to the platform's own
// hosts.
//   • Autofill (own + shared slot) fills nothing unless the main frame is on
//     the platform's domains; the injected script re-checks its own location.
//   • The credential poll never snapshots typed values off-platform, so
//     "Remember" can't save (or overwrite the real login with) a foreign
//     page's values, and the Autofill button stays off there.
//   • will-navigate: an off-platform link opens in the default browser instead
//     of loading in the window that holds the logged-in session.
// Nothing about what is captured, or how often, changes.
//
// Stubbed Electron; secret store in a mkdtemp dir with a fake safeStorage.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const EE = require('events');

process.env.ALLOW_LEGACY_COLLECTION = '1';
process.env.SA_ENABLE_COLLECTION = '1';

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-capture-origin-'));
process.on('exit', () => { try { fs.rmSync(UD, { recursive: true, force: true }); } catch (_) {} });

const handlers = {};
const execCalls = [];
const opened = [];
const allWcs = [];
let FAKE_URL = 'https://artists.spotify.com/';
let SNAP = { hasForm: false, hasUser: false, username: '', password: '' };
let wcId = 1;

class WC extends EE {
  constructor() { super(); this.id = wcId++; this.mainFrame = { url: '', framesInSubtree: [] }; allWcs.push(this); }
  getURL() { return FAKE_URL; }
  isDestroyed() { return false; }
  send() {}
  setAudioMuted() {}
  setWindowOpenHandler() {}
  setUserAgent() {}
  loadFile() { return Promise.resolve(); }
  loadURL() { return Promise.resolve(); }
  executeJavaScript(s) {
    execCalls.push({ url: FAKE_URL, script: s });
    if (/filledUser/.test(s)) return Promise.resolve({ filledUser: true, filledPass: true });
    return Promise.resolve(SNAP);
  }
  get debugger() { return { attach() {}, on() {}, sendCommand() { return Promise.resolve(); }, isAttached() { return false; } }; }
}
class View { constructor() { this.webContents = new WC(); } setBounds() {} }
class Win extends EE {
  constructor() { super(); this.contentView = { addChildView() {} }; }
  getContentSize() { return [1652, 900]; }
  close() {} isDestroyed() { return false; } destroy() {}
}
const ses = {
  setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, getUserAgent: () => 'Mozilla Electron/41', setUserAgent() {},
  cookies: { flushStore: async () => {} }, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} },
  clearStorageData: async () => {}, getStoragePath: () => UD,
};
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('ENC:' + s),
  decryptString: (b) => b.toString().slice(4),
  getSelectedStorageBackend: () => 'keychain',
};
const electron = {
  BaseWindow: Win, WebContentsView: View, BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { on: (c, f) => { handlers[c] = f; }, handle: (c, f) => { handlers[c] = f; }, removeHandler() {} },
  session: { fromPartition: () => ses },
  app: { getPath: () => UD, getName: () => 'Fanmetrics', isPackaged: true, getVersion: () => '1.6.0' },
  safeStorage, crashReporter: { start() {} },
  shell: { openExternal: (u) => { opened.push(u); return Promise.resolve(); } },
};
const noop = () => {};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron;
  if (request === 'electron-log') return { info: noop, warn: noop, error: noop, debug: noop, transports: { file: {} } };
  // The real open-external policy lives in ipc-handlers (heavy); this stub
  // mirrors its https-only gate.
  if (request === '../ipc-handlers' && parent && /capture-host\.js$/.test(parent.filename)) {
    return { _isAllowedExternalUrl: (u) => { try { return new URL(u).protocol === 'https:'; } catch (_) { return false; } } };
  }
  return origLoad.apply(this, arguments);
};

const host = require('../electron/capture/capture-host');
const cred = require('../electron/capture/credential-helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REAL = { username: 'real@artist.com', password: 'REAL_SPOTIFY_PW' };

function pageWc() { return allWcs.find((w) => w.listenerCount('did-navigate') > 0); }

// ── Pure origin policy ───────────────────────────────────────────────────────

test('isPlatformCredentialHost: own https hosts only', () => {
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://accounts.spotify.com/en/login'), true);
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://artists.spotify.com/c/home'), true);
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://evil.test/login'), false);
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://spotify.com.evil.test/login'), false);
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://evilspotify.com/login'), false);
  assert.equal(cred.isPlatformCredentialHost('spotify', 'http://accounts.spotify.com/login'), false, 'https only');
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://u:p@accounts.spotify.com/login'), false, 'no userinfo');
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://evil.test/?r=accounts.spotify.com/login'), false);
  assert.equal(cred.isPlatformCredentialHost('apple', 'https://idmsa.apple.com/appleauth/auth/signin'), true);
  assert.equal(cred.isPlatformCredentialHost('spotify', 'https://idmsa.apple.com/appleauth/auth/signin'), false);
  assert.equal(cred.isPlatformCredentialHost('submithub', 'https://www.submithub.com/login'), true);
  assert.equal(cred.isPlatformCredentialHost('nope', 'https://www.submithub.com/login'), false);
  assert.equal(cred.isPlatformCredentialHost('groover', 'not a url'), false);
});

test('isCaptureNavAllowed: platform domains + SSO hops; everything else leaves the window', () => {
  assert.equal(cred.isCaptureNavAllowed('groover', 'https://groover.co/en/band/dashboard/'), true);
  assert.equal(cred.isCaptureNavAllowed('groover', 'https://accounts.google.com/o/oauth2/auth'), true);
  assert.equal(cred.isCaptureNavAllowed('submithub', 'https://accounts.spotify.com/authorize'), true);
  assert.equal(cred.isCaptureNavAllowed('groover', 'https://open.spotify.com/playlist/x'), false);
  assert.equal(cred.isCaptureNavAllowed('groover', 'https://evil.test/'), false);
  assert.equal(cred.isCaptureNavAllowed('groover', 'data:text/html,hi'), false);
});

test('buildAutofillScript with platform domains re-checks its own location', () => {
  function run(hostName) {
    const script = cred.buildAutofillScript('artist@label.com', 'S3cret!', cred.PLATFORM_HOSTS.spotify);
    const inp = (type) => ({ type, value: '', constructor: { prototype: {} }, dispatchEvent() {} });
    const user = inp('email'); const pass = inp('password');
    const document = { querySelector: (s) => (s.includes('password') ? pass : user), querySelectorAll: () => [] };
    const ctx = { document, location: { protocol: 'https:', hostname: hostName, host: hostName }, Event: class { constructor(t) { this.type = t; } }, Object };
    const r = vm.runInNewContext(script, ctx);
    return { r, user: user.value, pass: pass.value };
  }
  const phish = run('phish.example');
  assert.equal(phish.r.refused, true);
  assert.equal(phish.pass, '', 'no password into a foreign page');
  assert.equal(phish.user, '');
  const real = run('accounts.spotify.com');
  assert.equal(real.pass, 'S3cret!');
  assert.equal(real.user, 'artist@label.com');
});

// ── Host wiring ──────────────────────────────────────────────────────────────

test('capture host: off-platform page gets no autofill, no snapshot, no save; on-platform still works; off-platform links go to the browser', async (t) => {
  await cred.saveCredentials('spotify', REAL);
  const r = host.openCapture('acc-1', 'spotify', null);
  assert.ok(r && !r.error, 'capture opened');
  t.after(() => { try { host.closeCapture(); } catch (_) {} });
  const page = pageWc();
  assert.ok(page, 'page view found');
  // The panel view is the other WebContents the capture window created.
  const sender = { sender: allWcs.find((w) => w !== page) };

  // 1. Same-tab link to a foreign login page that pre-fills attacker values.
  FAKE_URL = 'https://evil.test/login';
  SNAP = { hasForm: true, hasUser: true, username: 'attacker@evil.test', password: 'ATTACKER_PW' };
  await sleep(1800); // > one credential-poll tick
  const st = host.getCaptureStatus();
  assert.equal(st.creds.autofillReady, false, 'no Autofill button on a foreign origin');
  assert.ok(!execCalls.some((c) => c.url.startsWith('https://evil.test')), 'no snapshot script ran off-platform');

  handlers['capture-panel:creds-arm'](sender);
  await sleep(100);
  assert.deepEqual(cred.getCredentials('spotify'), REAL, 'the real saved login is not overwritten');

  execCalls.length = 0;
  await handlers['capture-panel:autofill'](sender);
  await handlers['capture-panel:autofill-shared'](sender);
  assert.equal(execCalls.length, 0, 'saved password never injected off-platform');

  // 2. Back on the platform's own login page: autofill works as before.
  FAKE_URL = 'https://accounts.spotify.com/en/login';
  SNAP = { hasForm: true, hasUser: true, username: '', password: '' };
  await sleep(1800);
  assert.equal(host.getCaptureStatus().creds.autofillReady, true, 'Autofill offered on the platform');
  execCalls.length = 0;
  await handlers['capture-panel:autofill'](sender);
  const fill = execCalls.find((c) => /filledUser/.test(c.script));
  assert.ok(fill && fill.script.includes('REAL_SPOTIFY_PW'), 'fills on the platform host');
  assert.ok(fill.script.includes('"spotify.com"'), 'fill script is origin-bound');

  // 3. Navigation guard.
  const nav = (url) => { let prevented = false; page.emit('will-navigate', { preventDefault() { prevented = true; } }, url); return prevented; };
  assert.equal(nav('https://artists.spotify.com/c/artist/x/home'), false, 'platform pages load in place');
  assert.equal(nav('https://accounts.google.com/o/oauth2/auth'), false, 'SSO hops load in place');
  assert.equal(nav('https://evil.test/landing'), true, 'off-platform navigation is cancelled');
  assert.deepEqual(opened, ['https://evil.test/landing'], '…and opened in the default browser');
  assert.equal(nav('http://evil.test/plain'), true);
  assert.equal(opened.length, 1, 'non-https is blocked, not opened');
});
