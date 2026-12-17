'use strict';

// U1.2 / audit finding F-01 — runtime identity.
//
// A 1.0.2 checkout and a 1.5 checkout are the same Electron app by package
// name, so they share a userData profile, a singleton lock and a store. These
// tests pin the three behaviours that fix that:
//
//   (a) a NON-PACKAGED launch derives a distinct app id + userData profile
//       deterministically from its checkout path, and never lands on the
//       packaged default;
//   (b) losing the singleton lock reports a VISIBLE dialog naming the other
//       running build, instead of the historical silent exit;
//   (c) PACKAGED behaviour is unchanged — real appId, shared default profile,
//       plain window title, silent exit, no marker file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ri = require('../electron/runtime-identity');

const DEFAULT_USER_DATA = '/Users/someone/Library/Application Support/fanmetrics';

function dev(checkoutPath, over) {
  return ri.deriveRuntimeIdentity(Object.assign({
    packaged: false,
    checkoutPath,
    envUserDataDir: null,
    defaultUserDataDir: DEFAULT_USER_DATA,
    appName: 'fanmetrics',
    version: '1.5.0',
  }, over || {}));
}

function packaged(over) {
  return ri.deriveRuntimeIdentity(Object.assign({
    packaged: true,
    checkoutPath: '/Applications/Fanmetrics.app/Contents/Resources/app',
    envUserDataDir: null,
    defaultUserDataDir: DEFAULT_USER_DATA,
    appName: 'fanmetrics',
    version: '1.5.0',
  }, over || {}));
}

// ── (a) dev derivation ──────────────────────────────────────────────────────

test('F-01 (a): the dev profile is deterministic per checkout path', () => {
  const first = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  const second = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  assert.equal(first.fingerprint, second.fingerprint);
  assert.equal(first.userDataDir, second.userDataDir);
  assert.equal(first.appId, second.appId);
  // Trailing-slash / non-normalised spellings of the SAME checkout must not
  // fork the profile — otherwise a launch from a different shell splits the store.
  assert.equal(dev('/Users/someone/Desktop/Fanmetrics Alpha/').fingerprint, first.fingerprint);
  assert.equal(dev('/Users/someone/Desktop/Fanmetrics Alpha/./').fingerprint, first.fingerprint);
});

test('F-01 (a): two checkouts derive DIFFERENT profiles and app ids', () => {
  const v15 = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  const v102 = dev('/Users/someone/Desktop/Fanmetrics 1.0.2');
  assert.notEqual(v15.fingerprint, v102.fingerprint);
  assert.notEqual(v15.userDataDir, v102.userDataDir);
  assert.notEqual(v15.appId, v102.appId);
});

test('F-01 (a): the dev profile is never the packaged default profile', () => {
  const d = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  assert.notEqual(d.userDataDir, DEFAULT_USER_DATA);
  assert.notEqual(d.appId, ri.PACKAGED_APP_ID);
  assert.notEqual(d.appName, 'fanmetrics');
  // …but it stays a SIBLING of the default, not some arbitrary temp location.
  assert.equal(path.dirname(d.userDataDir), path.dirname(DEFAULT_USER_DATA));
  assert.equal(d.profileSource, 'derived');
});

test('F-01 (a): SA_USER_DATA_DIR still wins over the derived profile', () => {
  const d = dev('/Users/someone/Desktop/Fanmetrics Alpha', {
    envUserDataDir: '/tmp/sa-isolated-profile',
  });
  assert.equal(d.userDataDir, '/tmp/sa-isolated-profile');
  assert.equal(d.profileSource, 'env');
  // The env var isolates the PROFILE; the identity is still the dev identity.
  assert.equal(d.appId, `${ri.DEV_APP_ID_PREFIX}.${d.fingerprint}`);
});

test('F-01 (a): the dev window title carries the design generation tag', () => {
  const d = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  assert.equal(d.generation, 'V5 Signal');
  assert.match(d.windowTitle, /^Fanmetrics — V5 Signal \(dev [0-9a-f]{8}\)$/);
});

// ── (b) singleton-loss dialog ───────────────────────────────────────────────

test('F-01 (b): a dev build that loses the lock shows a dialog naming the other build', () => {
  const calls = [];
  const identity = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  const res = ri.reportSingletonLoss({
    identity,
    userDataDir: identity.userDataDir,
    shortSha: 'abc1234',
    readMarker: () => ({
      version: '1.0.2',
      generation: 'V5 Signal',
      shortSha: 'deadbee',
      checkoutPath: '/Users/someone/Desktop/Fanmetrics 1.0.2',
      packaged: false,
    }),
    showErrorBox: (title, message) => calls.push({ title, message }),
  });

  assert.equal(res.shown, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].title, ri.SINGLETON_DIALOG_TITLE);
  // Names the OTHER build…
  assert.match(calls[0].message, /version 1\.0\.2/);
  assert.match(calls[0].message, /deadbee/);
  assert.match(calls[0].message, /Fanmetrics 1\.0\.2/);
  // …this one…
  assert.match(calls[0].message, /version 1\.5\.0/);
  assert.match(calls[0].message, /abc1234/);
  // …and the profile they are contending for.
  assert.ok(calls[0].message.includes(identity.userDataDir));
});

test('F-01 (b): with no marker to read, the dialog still appears and says so', () => {
  const calls = [];
  const identity = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  const res = ri.reportSingletonLoss({
    identity,
    userDataDir: identity.userDataDir,
    shortSha: null,
    readMarker: () => null,
    showErrorBox: (title, message) => calls.push({ title, message }),
  });
  assert.equal(res.shown, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].message, /did not report its identity/);
  // Never fabricates a SHA for the absent side.
  assert.ok(!/null/.test(calls[0].message));
});

test('F-01 (b): a throwing marker reader cannot keep the dialog from appearing', () => {
  const calls = [];
  const identity = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  const res = ri.reportSingletonLoss({
    identity,
    userDataDir: identity.userDataDir,
    readMarker: () => { throw new Error('EACCES'); },
    showErrorBox: (title, message) => calls.push({ title, message }),
  });
  assert.equal(res.shown, true);
  assert.equal(calls.length, 1);
});

test('F-01 (b): the running-build marker round-trips through a real profile dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-runtime-identity-'));
  try {
    const identity = dev('/Users/someone/Desktop/Fanmetrics Alpha');
    assert.equal(ri.writeRunningBuildMarker(dir, identity, { shortSha: 'feed123' }), true);
    const back = ri.readRunningBuildMarker(dir);
    assert.equal(back.version, '1.5.0');
    assert.equal(back.generation, 'V5 Signal');
    assert.equal(back.shortSha, 'feed123');
    assert.equal(back.packaged, false);
    // An unreadable/absent profile is a null, never a throw.
    assert.equal(ri.readRunningBuildMarker(path.join(dir, 'nope')), null);
    assert.equal(ri.readRunningBuildMarker(null), null);
    assert.equal(ri.writeRunningBuildMarker(null, identity), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── first-launch profile notice ─────────────────────────────────────────────

test('F-01: the first dev launch off the shared profile says where the old one is', () => {
  const support = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-support-'));
  try {
    const legacy = path.join(support, 'fanmetrics');
    fs.mkdirSync(legacy);
    const id = dev('/Users/someone/Desktop/Fanmetrics Alpha', {
      defaultUserDataDir: legacy,
    });
    const notice = ri.legacyProfileNotice(id);
    assert.ok(notice, 'a first launch with a populated legacy profile must say so');
    assert.ok(notice.includes(legacy));
    assert.ok(notice.includes(id.userDataDir));
    assert.match(notice, /SA_USER_DATA_DIR/);
    // Nothing is copied, moved or deleted by the notice.
    assert.ok(fs.existsSync(legacy));
    assert.ok(!fs.existsSync(id.userDataDir));

    // Once the derived profile exists, the notice stops.
    fs.mkdirSync(id.userDataDir, { recursive: true });
    assert.equal(ri.legacyProfileNotice(id), null);
    fs.rmSync(id.userDataDir, { recursive: true, force: true });

    // Packaged and env-pinned launches never get it.
    assert.equal(ri.legacyProfileNotice(packaged({ defaultUserDataDir: legacy })), null);
    assert.equal(ri.legacyProfileNotice(dev('/x', {
      defaultUserDataDir: legacy, envUserDataDir: '/tmp/sa-forced',
    })), null);
    assert.equal(ri.legacyProfileNotice(null), null);
  } finally {
    fs.rmSync(support, { recursive: true, force: true });
  }
});

// ── (c) packaged regression pin ─────────────────────────────────────────────

test('F-01 (c): packaged keeps the real identity, the shared profile and the plain title', () => {
  const p = packaged();
  assert.equal(p.packaged, true);
  assert.equal(p.appId, 'com.fanmetrics.desktop');
  assert.equal(p.appName, 'fanmetrics');
  // null userDataDir === "leave Electron's default alone" — main.js only calls
  // app.setPath('userData', …) when this is truthy.
  assert.equal(p.userDataDir, null);
  assert.equal(p.profileSource, 'packaged-default');
  assert.equal(p.windowTitle, 'Fanmetrics');
  assert.equal(p.fingerprint, null);
});

test('F-01 (c): packaged loses the lock SILENTLY, exactly as it does today', () => {
  const calls = [];
  const res = ri.reportSingletonLoss({
    identity: packaged(),
    userDataDir: DEFAULT_USER_DATA,
    shortSha: 'abc1234',
    readMarker: () => ({ version: '1.0.2' }),
    showErrorBox: (title, message) => calls.push({ title, message }),
  });
  assert.equal(res.shown, false);
  assert.equal(res.message, null);
  assert.equal(calls.length, 0);
});

test('F-01 (c): the packaged escape hatch still honours SA_USER_DATA_DIR', () => {
  const p = packaged({ envUserDataDir: '/tmp/sa-forced' });
  assert.equal(p.userDataDir, '/tmp/sa-forced');
  assert.equal(p.profileSource, 'env');
  assert.equal(p.appId, 'com.fanmetrics.desktop');
  assert.equal(p.windowTitle, 'Fanmetrics');
});

// ── short SHA: honest absence, never a fabricated string ────────────────────

test('F-01: readShortSha returns null (not a made-up string) with no .git', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-no-git-'));
  try {
    assert.equal(ri.readShortSha(dir, { noCache: true }), null);
    assert.equal(ri.readShortSha(null, { noCache: true }), null);
    assert.equal(ri.readShortSha('', { noCache: true }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F-01: readShortSha on this checkout is a short hex sha or null', () => {
  const sha = ri.readShortSha(path.join(__dirname, '..'), { noCache: true });
  if (sha !== null) assert.match(sha, /^[0-9a-f]{4,40}$/);
});

// ── main.js wiring (source pin — main.js cannot be required without electron) ─

test('F-01: main.js applies the derived identity before anything reads userData', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const derive = src.indexOf('deriveRuntimeIdentity(');
  const setPath = src.indexOf("app.setPath('userData'");
  assert.ok(derive > -1, 'main.js must derive the runtime identity');
  assert.ok(setPath > derive, 'userData must be set from the derived identity');
  assert.ok(src.includes('if (RUNTIME_IDENTITY.userDataDir) {'),
    'a null userDataDir (the packaged case) must leave the default path untouched');
  // The window title comes from the identity, not a literal.
  assert.ok(src.includes('mainWindow.setTitle(RUNTIME_IDENTITY.windowTitle)'));
  assert.ok(!src.includes("mainWindow.setTitle('Fanmetrics')"));
  // The singleton-loss path reports before quitting.
  assert.ok(src.includes('reportSingletonLoss('));
});

// ── osAppName: the keychain / safeStorage identity follows the PROFILE ──────
//
// 2026-09-01 incident: a dev launch pointed at the shared profile via
// SA_USER_DATA_DIR was renamed to `fanmetrics-dev-<fp>`, so Electron
// keyed a NEW "<name> Safe Storage" keychain item that could not decrypt the
// profile's existing secrets.enc — every credential read as "not connected"
// and every save failed E_SECRETS_CORRUPT. The name app.setName() receives
// must be the profile's, not the checkout's.

test('osAppName: an env-selected profile keeps the BASE name so its secrets.enc stays decryptable', () => {
  const d = dev('/Users/someone/Desktop/Fanmetrics Alpha', {
    envUserDataDir: DEFAULT_USER_DATA,
  });
  assert.equal(d.profileSource, 'env');
  assert.equal(d.osAppName, 'fanmetrics');
  // The dev DISPLAY identity is unchanged — only the OS-level name follows the profile.
  assert.notEqual(d.appName, 'fanmetrics');
  assert.equal(d.appId, `${ri.DEV_APP_ID_PREFIX}.${d.fingerprint}`);
});

test('osAppName: the derived, checkout-private profile keeps the fingerprinted name (two dev builds never share a keychain item)', () => {
  const d = dev('/Users/someone/Desktop/Fanmetrics Alpha');
  assert.equal(d.profileSource, 'derived');
  assert.equal(d.osAppName, d.appName);
  assert.match(d.osAppName, /^fanmetrics-dev-[0-9a-f]{8}$/);
});

test('osAppName: packaged never renames, with or without the env escape hatch', () => {
  assert.equal(packaged().osAppName, 'fanmetrics');
  assert.equal(packaged({ envUserDataDir: '/tmp/sa-forced' }).osAppName, 'fanmetrics');
});

test('main.js hands app.setName the profile-following osAppName, never the display appName', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /app\.setName\(RUNTIME_IDENTITY\.osAppName\)/, 'main.js must rename to osAppName');
  assert.doesNotMatch(src, /app\.setName\(RUNTIME_IDENTITY\.appName\)/, 'renaming to appName re-opens the wrong-key incident');
});
