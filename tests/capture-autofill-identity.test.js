'use strict';
// Single-user behaviour under test: pin the team-sync flags off so an ambient
// SA_TEAM_CAPTURE/SA_SERVICE_EDITIONS run (review F3: on + no lock = refused) cannot leak in.
delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;

// Capture Window — autofill discoverability, stable browser identity, and
// login persistence (owner option A, 2026-09-27).
//
//   A. captureUserAgent (pure): strips the Electron token and every app-name/
//      version token; the result is the plain Chromium UA — nothing invented.
//   B. credential-helper: honest `unreadable` status ('store' / 'entry'),
//      "Save again" replaces ONLY its own slot, a corrupt store is never
//      overwritten, and the shared-slot fallback copies nothing.
//   C. panel cards: unreadable / shared fallback / quiet offer render, and
//      nothing in them submits or signs in.
//   D. host wiring (stubbed Electron, temp-dir secret store, fake safeStorage):
//      the capture session's UA is cleaned, "Use saved sign-in" fills from the
//      shared slot without copying, and closing flushes the partition's cookie
//      store while nothing anywhere clears persist:capture storage.
//
// Never touches a real profile or secrets.enc: every store lives in a mkdtemp
// dir with a fake safeStorage.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');
const { captureUserAgent } = require('../electron/capture/capture-ua');
const secretStoreMod = require('../electron/store/secret-store');
const helper = require('../electron/capture/credential-helper');

function fakeSafeStorage() {
  const TAG = 'ENC:';
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(TAG + s, 'utf8'),
    decryptString: (buf) => {
      const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      if (!s.startsWith(TAG)) throw new Error('bad ciphertext');
      return s.slice(TAG.length);
    },
  };
}
function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-autofill-'));
  return { dir, store: secretStoreMod.createSecretStore({ safeStorage: fakeSafeStorage(), userDataDir: dir }) };
}

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.7339.41 Safari/537.36';

// ── A. captureUserAgent ──────────────────────────────────────────────────────

test('UA: dev fingerprinted name + Electron token are stripped', () => {
  const dev = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) fanmetrics-dev-1a2b3c4d/1.6.0 Chrome/140.0.7339.41 Electron/38.1.2 Safari/537.36';
  assert.equal(captureUserAgent(dev, ['fanmetrics-dev-1a2b3c4d']), CHROME);
  // Even without the name passed in, the dev variant of the product name goes.
  assert.equal(captureUserAgent(dev, []), CHROME);
});

test('UA: packaged product name with a space is stripped', () => {
  const pkg = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Fanmetrics/1.6.0 Chrome/140.0.7339.41 Electron/38.1.2 Safari/537.36';
  assert.equal(captureUserAgent(pkg, ['Fanmetrics']), CHROME);
  const pre = pkg.replace('1.6.0', '1.6.0-beta.2');
  assert.equal(captureUserAgent(pre, ['Fanmetrics']), CHROME, 'prerelease versions too');
});

test('UA: any app name from app.getName() is stripped, regex-escaped', () => {
  const odd = CHROME.replace('Chrome/', 'My.App (x)/2.0.0 Chrome/');
  assert.equal(captureUserAgent(odd, ['My.App (x)']), CHROME);
  // A dot in the name must not act as a wildcard.
  const other = CHROME.replace('Chrome/', 'MyXApp/2.0.0 Chrome/');
  assert.equal(captureUserAgent(other, ['My.App']), other);
});

test('UA: an already-clean UA is unchanged (idempotent); Chrome version never altered', () => {
  assert.equal(captureUserAgent(CHROME, ['Fanmetrics', 'fanmetrics-dev-1a2b3c4d']), CHROME);
  const once = captureUserAgent(CHROME.replace('Chrome/', 'Fanmetrics/1.6.0 Chrome/'), ['Fanmetrics']);
  assert.equal(captureUserAgent(once, ['Fanmetrics']), once);
  assert.match(once, /Chrome\/140\.0\.7339\.41 Safari\/537\.36$/);
  assert.equal(captureUserAgent('', ['x']), '');
});

test('UA: the release version change does not change the result', () => {
  const a = captureUserAgent(CHROME.replace('Chrome/', 'Fanmetrics/1.5.4 Chrome/') + ' Electron/38.1.2', ['Fanmetrics']);
  const b = captureUserAgent(CHROME.replace('Chrome/', 'Fanmetrics/1.6.0 Chrome/') + ' Electron/38.1.2', ['Fanmetrics']);
  assert.equal(a, b);
});

test('UA: the space-removed form of app.getName() is stripped ("Foo Bar" → FooBar/1.2.3)', () => {
  const ua = CHROME.replace('Chrome/', 'FooBar/1.2.3 Chrome/') + ' Electron/38.1.2';
  assert.equal(captureUserAgent(ua, ['Foo Bar']), CHROME);
  const spaced = CHROME.replace('Chrome/', 'Foo Bar/1.2.3 Chrome/');
  assert.equal(captureUserAgent(spaced, ['Foo Bar']), CHROME, 'spaced form still stripped');
});

test('offer: unreadable store never offers a save (it would be refused)', () => {
  const pending = { username: 'a@b.co', password: 'pw' };
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: { available: true, saved: false, unreadable: 'store' }, stableTicks: 3 }), false);
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: { available: true, saved: false, unreadable: 'entry' }, stableTicks: 3 }), true,
    'a damaged single entry can still be replaced');
});

test('offer: values filled from the shared slot are never offered; an edit resumes normal behaviour', () => {
  const shared = { username: 'shared@x.co', password: 'shared-pw' };
  const savedStatus = { available: true, saved: false, unreadable: null };
  const sharedFillHash = helper.fillFingerprint(shared.username, shared.password);
  assert.doesNotMatch(sharedFillHash, /shared-pw/);
  assert.equal(helper.shouldOfferSave({ pending: shared, savedStatus, stableTicks: 5, sharedFillHash }), false);
  assert.equal(helper.shouldOfferSave({ pending: { ...shared, password: 'own-pw' }, savedStatus, stableTicks: 5, sharedFillHash }), true);
  assert.equal(helper.shouldOfferSave({ pending: { ...shared, username: 'me@x.co' }, savedStatus, stableTicks: 5, sharedFillHash }), true);
});

// ── B. credential-helper honesty ─────────────────────────────────────────────

test('status: undecryptable secrets.enc → unreadable "store"; a save refuses and leaves the file byte-identical', async () => {
  const { dir, store } = freshStore();
  const file = path.join(dir, 'secrets.enc');
  fs.writeFileSync(file, Buffer.from('written-under-another-keychain-key'));
  const before = fs.readFileSync(file);
  assert.deepEqual(helper.getCredentialsStatus('apple', store),
    { available: true, saved: false, username: null, unreadable: 'store' });
  await assert.rejects(
    () => helper.saveCredentials('apple', { username: 'a@b.co', password: 'p' }, store),
    (err) => err && err.code === 'E_SECRETS_CORRUPT');
  assert.deepEqual(fs.readFileSync(file), before, 'no other saved secret is ever overwritten');
});

test('status: malformed slot entry → unreadable "entry"; Save again replaces that slot only', async () => {
  const { store } = freshStore();
  const ARTIST = '5e92973e-6893-41d2-92bf-581659f7343e';
  await store.setEntry('capture:apple', 'login', { username: 'shared@x.co', password: 'p0' });
  await store.setEntry('capture:spotify', 'login', { username: 'sp@x.co', password: 'p1' });
  await store.setEntry('meta', 'asset', { accessToken: 't' });
  await store.setEntry(`capture:apple:${ARTIST}`, 'login', { username: 'k@x.co' }); // no password
  const st = helper.getCredentialsStatus('apple', store, ARTIST);
  assert.equal(st.unreadable, 'entry');
  assert.equal(st.saved, false);
  assert.equal(helper.getSharedFallback('apple', store, ARTIST), null, 'no shared fallback over an unreadable slot');

  const othersBefore = JSON.stringify([
    store.getNamespace('capture:apple'), store.getNamespace('capture:spotify'), store.getNamespace('meta'),
  ]);
  await helper.saveCredentials('apple', { username: 'k@x.co', password: 'new' }, store, ARTIST);
  assert.deepEqual(helper.getCredentials('apple', store, ARTIST), { username: 'k@x.co', password: 'new' });
  assert.equal(JSON.stringify([
    store.getNamespace('capture:apple'), store.getNamespace('capture:spotify'), store.getNamespace('meta'),
  ]), othersBefore, 'every other slot and namespace untouched');
});

test('shared fallback retired: an artist-scope session is never offered the shared login', async () => {
  const { store } = freshStore();
  const ARTIST = '11111111-2222-3333-4444-555555555555';
  await helper.saveCredentials('spotify', { username: 'max@x.co', password: 'sp' }, store);
  assert.equal(helper.getSharedFallback('spotify', store, ARTIST), null, 'another login is never offered on a separate sign-in');
  assert.equal(helper.getSharedFallback('spotify', store, null), null);
  assert.equal(helper.getCredentials('spotify', store, ARTIST), null, 'artist slot still empty, nothing copied');
  assert.deepEqual(helper.getCredentialsStatus('spotify', store, null).username, 'max@x.co', 'shared-scope sessions keep their own saved login');
});

// ── C. panel cards ───────────────────────────────────────────────────────────

const PANEL_JS_SRC = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'capture-panel', 'panel.js'), 'utf8');
const SANDBOX = vm.createContext({ URL, console });
vm.runInContext(`${PANEL_JS_SRC}\n;globalThis.__p = { renderCreds, structureKey };`, SANDBOX, { filename: 'panel.js' });
const PNL = SANDBOX.__p;

test('panel: unreadable entry shows "can\'t be read · Save again"', () => {
  const html = PNL.renderCreds({ available: true, saved: false, unreadable: 'entry' });
  assert.match(html, /Saved sign-in can't be read/);
  assert.match(html, /data-action="creds-arm"[^>]*>Save again</);
});

test('panel: unreadable store states the truth and offers no save that cannot work', () => {
  const html = PNL.renderCreds({ available: true, saved: false, unreadable: 'store', offerPending: false });
  assert.match(html, /Saved sign-ins on this Mac can't be read \(the app's keychain entry changed\)\./);
  assert.match(html, /Autofill is off until they're reset\./);
  assert.doesNotMatch(html, /data-action=/);
});

test('panel: nothing saved → quiet "Save sign-in for autofill" (feature always visible)', () => {
  const html = PNL.renderCreds({ available: true, saved: false, unreadable: null });
  assert.match(html, /data-action="creds-arm"[^>]*>Save sign-in for autofill</);
  assert.match(html, /gcreds quiet/);
  const armed = PNL.renderCreds({ available: true, saved: false, armed: true });
  assert.doesNotMatch(armed, /data-action=/);
  assert.match(armed, /offer to remember/);
  assert.match(PNL.renderCreds({ available: false }), /keychain/);
  assert.equal(PNL.renderCreds({}), '', 'no status yet → nothing claimed');
});

test('panel: artist slot empty + shared login → "Use saved sign-in" (fill only)', () => {
  const ready = PNL.renderCreds({ available: true, sharedUsername: 'shared@x.co', sharedAutofillReady: true });
  assert.match(ready, /shared@x\.co/);
  assert.match(ready, /data-action="autofill-shared">Use saved sign-in</);
  assert.match(ready, /isn't saved for this artist/);
  const notReady = PNL.renderCreds({ available: true, sharedUsername: 'shared@x.co', sharedAutofillReady: false });
  assert.match(notReady, /data-action="autofill-shared" disabled/);
  assert.match(PNL.renderCreds({ available: true, sharedUsername: '<b>x</b>' }), /&lt;b&gt;/);
});

test('panel: card shape changes rebuild; handlers route to the bridge', () => {
  const base = { state: 'running', steps: [], creds: { available: true } };
  const k1 = PNL.structureKey(base);
  const k2 = PNL.structureKey({ ...base, creds: { available: true, unreadable: 'store' } });
  const k3 = PNL.structureKey({ ...base, creds: { available: true, sharedUsername: 's' } });
  const k4 = PNL.structureKey({ ...base, creds: { available: true, armed: true } });
  assert.equal(new Set([k1, k2, k3, k4]).size, 4);
  assert.match(PANEL_JS_SRC, /action === 'autofill-shared'\) window\.capturePanel\.autofillShared\(\)/);
  assert.match(PANEL_JS_SRC, /action === 'creds-arm'\) window\.capturePanel\.credsArm\(\)/);
});

test('fill-only: the autofill script never submits, clicks, or presses Enter', () => {
  const s = helper.buildAutofillScript('a@b.co', 'pw');
  assert.doesNotMatch(s, /\.submit\s*\(|requestSubmit|\.click\s*\(|KeyboardEvent|'Enter'/);
});

test('preload mirrors the new panel channels exactly', () => {
  const pre = fs.readFileSync(path.join(ROOT, 'electron', 'capture', 'panel-preload.js'), 'utf8');
  const host = fs.readFileSync(path.join(ROOT, 'electron', 'capture', 'capture-host.js'), 'utf8');
  for (const [k, v] of [['AUTOFILL_SHARED', 'capture-panel:autofill-shared'], ['CREDS_ARM', 'capture-panel:creds-arm']]) {
    const re = new RegExp(`${k}:\\s*'${v}'`);
    assert.match(pre, re); assert.match(host, re);
  }
});

// ── D. host wiring ───────────────────────────────────────────────────────────

test('persistence: nothing in electron/ or src/ clears capture session storage', () => {
  const hits = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!/\.(c|m)?js$/.test(e.name)) continue;
      const src = fs.readFileSync(p, 'latin1');
      if (/\.(clearStorageData|clearData|clearCache|clearAuthCache|clearCodeCaches)\s*\(|cookies\.remove\s*\(/.test(src)) hits.push(path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, 'electron'));
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(hits, [], 'a storage/cookie clear would log the owner out of every capture platform');
});

test('host: artist-scope window — clean UA, no shared fill, flushStore on close, no clears', async () => {
  const { store } = freshStore();
  const ACCOUNT = 'aaaaaaaa-1111-2222-3333-444444444444';
  await helper.saveCredentials('spotify', { username: 'shared@x.co', password: 'shared-pw' }, store);

  // Route the real credential-helper's lazy default store to the temp store.
  for (const k of Object.keys(store)) secretStoreMod[k] = store[k];

  const sessions = new Map();
  const calls = [];
  const DEV_UA = CHROME.replace('Chrome/', 'fanmetrics-dev-1a2b3c4d/1.6.0 Chrome/') + ' Electron/38.1.2';
  function sessionFor(partition) {
    if (sessions.has(partition)) return sessions.get(partition);
    const state = { ua: DEV_UA };
    const target = {
      getUserAgent: () => state.ua,
      setUserAgent: (u) => { state.ua = u; },
      setPermissionRequestHandler: () => {},
      setPermissionCheckHandler: () => {},
      cookies: { flushStore: () => { calls.push(['flushStore', partition]); return Promise.resolve(); } },
    };
    const ses = new Proxy(target, {
      get(t, prop) {
        if (typeof prop === 'string' && /^clear/i.test(prop)) {
          return () => { calls.push([prop, partition]); return Promise.resolve(); };
        }
        return t[prop];
      },
    });
    sessions.set(partition, ses);
    return ses;
  }
  const handlers = {};
  const scripts = [];
  // The page's form: empty until a fill script writes into it.
  const form = { username: '', password: '' };
  const electronStub = {
    BaseWindow: class { constructor() { this.contentView = { addChildView: () => {} }; } on() {} getContentSize() { return [1280, 880]; } isDestroyed() { return false; } destroy() {} },
    WebContentsView: class {
      constructor() {
        this.webContents = {
          id: 7, isDestroyed: () => false, send: () => {}, loadFile: () => {}, loadURL: () => Promise.resolve(),
          on: () => {}, setWindowOpenHandler: () => {}, close: () => {}, setAudioMuted: () => {},
          executeJavaScript: (s) => {
            scripts.push(s);
            const m = /const USERNAME = ("(?:[^"\\]|\\.)*");\s*const PASSWORD = ("(?:[^"\\]|\\.)*");/.exec(s);
            if (m) { form.username = JSON.parse(m[1]); form.password = JSON.parse(m[2]); return Promise.resolve({ filledUser: true, filledPass: true }); }
            return Promise.resolve({ hasForm: true, hasUser: true, username: form.username, password: form.password });
          },
          mainFrame: { framesInSubtree: [] },
          debugger: { attach: () => {}, on: () => {} }, getURL: () => '',
        };
      }
      setBounds() {}
    },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { on: (ch, fn) => { handlers[ch] = fn; }, handle: () => {} },
    session: { fromPartition: sessionFor },
    app: { getAppPath: () => ROOT, getName: () => 'fanmetrics-dev-1a2b3c4d' },
  };

  const stub = (rel, exportsObj) => {
    const p = require.resolve(rel);
    require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
  };
  stub('../electron/capture/cdp-observer', { createCdpObserver: () => ({ attach: () => {}, detach: () => {} }) });
  stub('../electron/capture/capture-history-context', { historyContext: () => null, nextCaptureFor: () => null });
  stub('../electron/store/settings-store', { loadSettings: () => ({ captureSessionScopes: { [`${ACCOUNT}:spotify`]: 'artist' } }) });
  stub('../electron/v2/db/helpers/db-safe', { getDbSafe: () => null });

  const realLoad = Module._load;
  Module._load = function (id, parent, isMain) {
    if (id === 'electron') return electronStub;
    if (id === 'electron-log') return { info: () => {}, warn: () => {}, error: () => {} };
    return realLoad.call(this, id, parent, isMain);
  };
  try {
    delete require.cache[require.resolve('../electron/capture/capture-host')];
    const host = require('../electron/capture/capture-host');
    const res = host.openCapture(ACCOUNT, 'spotify');
    assert.equal(res.sessionScope, 'artist');
    const partition = `persist:capture:${ACCOUNT}`;
    assert.equal(sessions.get(partition).getUserAgent(), CHROME, 'plain Chromium UA, no app/Electron token');

    // Let one credential poll tick mark the login field present.
    await new Promise((r) => setTimeout(r, 1700));
    const dto = host.getCaptureStatus();
    assert.equal(dto.creds.saved, false);
    // 2026-09-28: a separate (artist) sign-in is never offered the shared login.
    assert.equal(dto.creds.sharedUsername, null);
    assert.equal(dto.creds.sharedAutofillReady, false);
    assert.ok(!JSON.stringify(dto).includes('shared-pw'), 'password never in the status DTO');

    const ev = { sender: { id: 7 } };
    scripts.length = 0;
    await handlers['capture-panel:autofill-shared'](ev);
    assert.ok(!scripts.some((s) => s.includes('"shared-pw"')), 'shared login is NOT filled into an artist sign-in');
    assert.equal(helper.getCredentials('spotify', store, ACCOUNT), null, 'nothing copied into the artist slot');

    // The poll now reads the shared values back from the page; no save offer
    // may appear for them, and a stray save command writes nothing.
    await new Promise((r) => setTimeout(r, 3400));
    assert.equal(host.getCaptureStatus().creds.offerPending, false, 'no "Remember?" for shared-filled values');
    handlers['capture-panel:creds-save'](ev);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(helper.getCredentials('spotify', store, ACCOUNT), null, 'shared password never saved to the artist slot');

    // "Save sign-in for autofill" with nothing typed only arms the offer.
    handlers['capture-panel:creds-arm'](ev);
    assert.equal(host.getCaptureStatus().creds.armed, true);
    assert.equal(helper.getCredentials('spotify', store, ACCOUNT), null);

    host.closeCapture();
    assert.deepEqual(calls.filter((c) => c[0] === 'flushStore'), [['flushStore', partition]]);
    assert.deepEqual(calls.filter((c) => c[0] !== 'flushStore'), [], 'no session clear* call on close');
  } finally {
    // Always tear down so a failed assertion can't leave the poll timer running.
    try { require('../electron/capture/capture-host').closeCapture(); } catch (_) {}
    Module._load = realLoad;
  }
});
