'use strict';

// The U1 live-acceptance harness, unit-tested where it can be.
//
// The live run itself needs staging, a confirmed user and an APPLIED 0006, none
// of which a suite may reach — so what is pinned here is the part that decides
// PASS from FAIL. That judgement is the whole acceptance: `sync-driver.js` turns
// a missing identity into a typed SKIP rather than a throw, so a harness that
// only checked "runOnce did not throw" would report green on a completely
// unwired device, which is the single most likely way this unit gets declared
// done while being entirely broken.
//
// Also pinned: the injected `safeStorage` really encrypts. A harness that wrote
// plaintext credentials to disk while claiming to exercise the real secret store
// would be worse than one that skipped the store entirely.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const harness = require('../scripts/two-instance/run-inapp-identity.cjs');
const { createSecretStore } = require('../electron/store/secret-store');

const BASE_ARGS = ['--user-data', '/tmp/x', '--email', 'owner@example.test', '--org-name', 'Green Door Artists'];

// ---------------------------------------------------------------------------
// The verdict
// ---------------------------------------------------------------------------

// GREEN-ASSERTION EDIT (2026-08-10, GW-2). This pin previously named R15's
// THREE codes and asserted the set equalled them exactly. Its purpose is to
// catch a SILENT widening of the disqualifying set, and it did exactly that —
// it failed the moment E_SYNC_IDENTITY_REVOKED was added, which is the test
// working, not the test being wrong.
//
// The fourth code is added deliberately: GW-2 taught the v2 driver to consult
// sync_identity_status, so a cycle can now be skipped because the identity was
// REVOKED. That is the same category as R15's three — "the identity did not
// resolve" — and it must not be able to buy a green migration proof. The
// completion floor already denies it (a revoked cycle skips both halves and so
// reaches no floor), which is why the adversarial verification rated this
// defence in depth rather than a live hole; naming it here makes the rule
// explicit instead of arithmetic.
//
// The EXACTNESS property is preserved on purpose: a fifth code still fails this
// test, so the next widening is as visible as this one was.
test('the typed skips that disqualify a green proof are the R15 three plus the GW-2 revocation, exactly', () => {
  assert.deepEqual(harness.DISQUALIFYING_SKIPS.slice().sort(), [
    'E_SYNC_CONFIG_REFUSED',
    'E_SYNC_IDENTITY_REVOKED',
    'E_SYNC_INSTALL_UNRESOLVED',
    'E_SYNC_ORG_UNRESOLVED',
  ]);
});

test('MUTANT (a): an unset identity makes the harness go RED, not quietly green', () => {
  // Exactly what `sync-driver.js` returns on a device with no identity: two
  // typed SKIPS and no throw anywhere.
  const unwired = {
    role: 'pull-only',
    push: { outcome: 'skipped', skipped: 'E_SYNC_ORG_UNRESOLVED', detail: 'no orgId is configured' },
    pull: { outcome: 'skipped', skipped: 'E_SYNC_ORG_UNRESOLVED', detail: 'no orgId is configured' },
  };
  const verdict = harness.judge(unwired);
  assert.equal(verdict.green, false);
  assert.ok(verdict.reasons.some((r) => /E_SYNC_ORG_UNRESOLVED/.test(r)));
  assert.ok(verdict.reasons.some((r) => /FAILURE/.test(r)));
});

test('an install id that never resolved is a FAILURE even though the pull half worked', () => {
  const verdict = harness.judge({
    role: 'admin-writer',
    push: { outcome: 'skipped', skipped: 'E_SYNC_INSTALL_UNRESOLVED' },
    pull: { outcome: 'ran', received: 4, applied: 4 },
  });
  assert.equal(verdict.green, false, 'a completed pull must not paper over an unresolved install id');
});

test('a refused config is a FAILURE, not a soft skip', () => {
  const verdict = harness.judge({
    role: 'pull-only',
    push: { outcome: 'skipped', skipped: 'E_SYNC_CONFIG_REFUSED' },
    pull: { outcome: 'skipped', skipped: 'E_SYNC_CONFIG_REFUSED' },
  });
  assert.equal(verdict.green, false);
});

test('the WRITER is accepted only on an acked push', () => {
  assert.equal(harness.judge({
    role: 'admin-writer',
    push: { outcome: 'ran', acked: 1, sent: 1 },
    pull: { outcome: 'ran', received: 0, applied: 0 },
  }).green, true);

  const nothingAcked = harness.judge({
    role: 'admin-writer',
    push: { outcome: 'ran', acked: 0, sent: 0 },
    pull: { outcome: 'ran', received: 9, applied: 9 },
  });
  assert.equal(nothingAcked.green, false, 'an empty outbox is not an acceptance, however busy the pull was');
  assert.ok(nothingAcked.reasons.some((r) => /acked >= 1/.test(r)));
});

test('a PULL-ONLY device is accepted on applied or received, and E_SYNC_DEVICE_PULL_ONLY is NOT disqualifying', () => {
  // Mutant (b): the pull-only skip is the §D role model working, not a defect.
  const verdict = harness.judge({
    role: 'pull-only',
    push: { outcome: 'skipped', skipped: 'E_SYNC_DEVICE_PULL_ONLY' },
    pull: { outcome: 'ran', received: 2, applied: 2 },
  });
  assert.equal(verdict.green, true);
  assert.deepEqual(verdict.reasons, []);

  assert.equal(harness.judge({
    role: 'pull-only',
    push: { outcome: 'skipped', skipped: 'E_SYNC_DEVICE_PULL_ONLY' },
    pull: { outcome: 'ran', received: 0, applied: 0 },
  }).green, false, 'a pull that applied and received nothing proves nothing');
});

test('a FAILED half is a failure whatever the other half did', () => {
  const verdict = harness.judge({
    role: 'admin-writer',
    push: { outcome: 'ran', acked: 3 },
    pull: { outcome: 'failed', failed: 'E_SYNC_PULL_FAILED', detail: 'HTTP 401' },
  });
  assert.equal(verdict.green, false);
  assert.ok(verdict.reasons.some((r) => /pull FAILED/.test(r)));
});

test('an ABSENT half never counts as completed', () => {
  assert.equal(harness.halfOutcome(undefined).completed, 0);
  assert.equal(harness.halfOutcome(null).outcome, 'absent');
  assert.equal(harness.judge({ role: 'admin-writer' }).green, false);
});

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

test('the harness refuses to run without a user-data dir, an email, and an org', () => {
  for (const argv of [
    [],
    ['--user-data', '/tmp/x'],
    ['--user-data', '/tmp/x', '--email', 'owner@example.test'],
  ]) {
    assert.throws(() => harness.parseArgs(argv), /E_INAPP_USAGE|required/);
  }
  assert.ok(harness.parseArgs(BASE_ARGS).userData);
});

test('seeding without a marker is refused — an unattributable fixture row is not evidence', () => {
  assert.throws(() => harness.parseArgs([...BASE_ARGS, '--seed-observation']), /--marker/);
  assert.ok(harness.parseArgs([...BASE_ARGS, '--seed-observation', '--marker', 'u1']).marker);
});

test('the password is never an argument — there is no flag that could carry one', () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'scripts', 'two-instance', 'run-inapp-identity.cjs'), 'utf8');
  assert.throws(() => harness.parseArgs([...BASE_ARGS, '--password', 'hunter2']), /unknown flag/);
  assert.ok(!/case '--password'/.test(src));
});

// ---------------------------------------------------------------------------
// The injected safeStorage
// ---------------------------------------------------------------------------

test('the injected safeStorage really encrypts — the store never lands plaintext on disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u1-harness-'));
  try {
    const safeStorage = harness.makeEphemeralSafeStorage();
    const store = createSecretStore({ safeStorage, userDataDir: dir });
    assert.equal(store.isAvailable(), true);

    await store.setEntry('team', 'cloudIdentity', {
      schemaVersion: 1, orgId: 'org-1', uid: 'uid-1', email: 'owner@example.test',
      installId: 'install-1', deviceRowId: 'row-1', signedInAt: '2026-08-05T12:00:00.000Z',
    });

    const roundTripped = store.getEntry('team', 'cloudIdentity');
    assert.equal(roundTripped.orgId, 'org-1');

    const onDisk = fs.readFileSync(path.join(dir, 'secrets.enc'));
    const asText = onDisk.toString('utf8');
    for (const needle of ['org-1', 'uid-1', 'owner@example.test', 'cloudIdentity']) {
      assert.ok(!asText.includes(needle), `"${needle}" must not be readable in the blob`);
    }
    // And the file carries the app's own 0600 posture.
    assert.equal(fs.statSync(path.join(dir, 'secrets.enc')).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two ephemeral safeStorages cannot read each other — the key really is per-process', () => {
  const a = harness.makeEphemeralSafeStorage();
  const b = harness.makeEphemeralSafeStorage();
  const blob = a.encryptString('secret payload');
  assert.equal(a.decryptString(blob), 'secret payload');
  assert.throws(() => b.decryptString(blob));
});

test('the harness settings store shallow-merges and bumps a revision, like the real one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u1-settings-'));
  try {
    const settings = harness.makeFileSettingsStore(dir);
    assert.deepEqual(settings.loadSettings(), {});
    await settings.savePartialSettings({ syncInstallId: 'i-1' });
    await settings.savePartialSettings({ syncAdminWriterDeviceId: 'd-1' });
    const merged = settings.loadSettings();
    assert.equal(merged.syncInstallId, 'i-1');
    assert.equal(merged.syncAdminWriterDeviceId, 'd-1');
    assert.equal(merged._revision, 2);
    assert.equal(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Standing claims about the harness's own shape
// ---------------------------------------------------------------------------

test('the harness never writes the auth entry directly and never clears mesh keys', () => {
  // LINE comments are stripped FIRST, then block comments. The other order is a
  // real bug and it bit this test: prose containing a glob like
  // `electron/identity/**` opens a block comment that then swallows the file up
  // to the next `*/`, and every "must contain" assertion below silently passes
  // for the wrong reason.
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'scripts', 'two-instance', 'run-inapp-identity.cjs'), 'utf8')
    .split('\n').map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  assert.ok(!/setEntry\(\s*['"]team['"]/.test(src),
    'the harness must reach the auth entry only through cloudSession.beginSignIn().adopt()');
  assert.ok(src.includes('beginSignIn()'), 'and it must actually use that chain');
  assert.ok(!/\bclearAll\s*\(/.test(src));
});

test('the harness derives its wiring through the app\'s own functions, not a lookalike', () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'scripts', 'two-instance', 'run-inapp-identity.cjs'), 'utf8');
  assert.ok(src.includes("require('../../electron/v2/sync/sync-identity')"));
  assert.ok(src.includes('resolveSyncWiring({'));
  assert.ok(src.includes("require('../../electron/v2/sync/sync-driver')"));
  assert.ok(src.includes("require('../../electron/identity/orchestrator')"),
    'the acceptance must run the REAL orchestration, or it accepts something else');
});
