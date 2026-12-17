'use strict';
// release-18 live fix (2026-10-26): every devices row in sa-staging had
// public_key NULL, so sync_authz.can_capture_streaming refused every capture
// lease ("Publish streaming history" → E_LEASE_NOT_PERMITTED). Enrolment now
// sends the device's signing key, and ensureDeviceRegistration backfills it
// (plus a real computer name) on an already-enrolled Mac.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createIdentityOrchestrator } = require('../electron/identity/orchestrator');
const identityStore = require('../electron/identity/identity-store');

const ORG = 'aaaa1111-2222-4333-8444-555566667777';
const UID = '00000000-0000-4000-8000-00000000a11c';
const INSTALL = '10adb219-95a3-4c2b-9b69-c87a6b3485dc';

function secretStore() {
  const m = new Map();
  return {
    isAvailable: () => true,
    getEntry: (a, b) => (m.has(`${a}/${b}`) ? JSON.parse(JSON.stringify(m.get(`${a}/${b}`))) : null),
    async setEntry(a, b, v) { m.set(`${a}/${b}`, JSON.parse(JSON.stringify(v))); },
    async deleteEntry(a, b) { m.delete(`${a}/${b}`); },
  };
}
function settings(initial = {}) {
  let cur = { ...initial };
  return { loadSettings: () => ({ ...cur }), async savePartialSettings(p) { cur = { ...cur, ...p }; return { success: true }; } };
}
function keys(identity) {
  let cur = identity ? { ...identity } : null;
  return { isAvailable: () => true, getIdentity: () => (cur ? { ...cur } : null), async setIdentity(n) { cur = { ...n }; }, async clearAll() { cur = null; } };
}
function rpc(rows = []) {
  const enrols = [];
  return {
    enrols,
    async listMemberships() { return [{ orgId: ORG, role: 'owner', status: 'active' }]; },
    async callDeviceEnroll(args) { enrols.push(args); return { deviceId: 'row-1', orgId: args.orgId, installId: args.installId, deviceLabel: args.deviceLabel, evidenceWriter: false, created: true }; },
    async listDevices() { return rows; },
  };
}
function build({ ss, st, ks, r, computerName = "Alec's MacBook Pro" }) {
  return createIdentityOrchestrator({
    secretStore: ss, settingsStore: st, deviceKeyStore: ks, rpc: r,
    cloudSession: { describe: () => ({ hasSession: true, email: 'a@x.test', userId: UID, signedInAt: '2026-10-26T00:00:00Z' }), getClient: () => null, restore: async () => false },
    describeConfig: () => ({ ok: true, reason: 'ok', url: 'https://example.supabase.co', anonKey: 'sb_publishable_'.padEnd(40, 'x'), projectRef: 'example' }),
    getAccessToken: async () => 'tok',
    randomUUID: () => INSTALL,
    generateDeviceKeys: (label) => ({ deviceId: 'gen', deviceLabel: label, signPrivPkcs8: 'priv', signPub: 'PUBKEY', sealPrivPkcs8: 's', sealPub: 'sp' }),
    appVersion: '1.8.2',
    computerName,
  });
}

test('a fresh enrolment registers the signing key and a real computer name', async () => {
  const r = rpc();
  const o = build({ ss: secretStore(), st: settings(), ks: keys(null), r });
  await o.establishIdentity({ orgId: ORG });
  const last = r.enrols[r.enrols.length - 1];
  assert.equal(last.publicKey, 'PUBKEY');
  assert.equal(last.deviceLabel, "Alec's MacBook Pro");
  assert.equal(last.installId, INSTALL);
});

async function established(rows, extraSettings = {}) {
  const ss = secretStore();
  await identityStore.writeIdentity(ss, { orgId: ORG, uid: UID, email: 'a@x.test', installId: INSTALL, deviceRowId: 'row-1', signedInAt: '2026-10-26T00:00:00Z' });
  const r = rpc(rows);
  const o = build({ ss, st: settings({ syncInstallId: INSTALL, ...extraSettings }), ks: keys({ deviceId: INSTALL, signPub: 'PUBKEY', signPrivPkcs8: 'p', sealPub: 'x', sealPrivPkcs8: 'y' }), r });
  return { o, r };
}
const row = (over = {}) => ({ deviceRowId: 'row-1', installId: INSTALL, deviceLabel: 'This device', appVersion: '1.0.2', revokedAt: null, hasPublicKey: false, ...over });

test('ensureDeviceRegistration backfills a missing key, the name and the version', async () => {
  const { o, r } = await established([row()]);
  const res = await o.ensureDeviceRegistration();
  assert.equal(res.changed, true);
  assert.equal(res.keyRegistered, true);
  assert.equal(r.enrols.length, 1);
  assert.equal(r.enrols[0].publicKey, 'PUBKEY');
  assert.equal(r.enrols[0].deviceLabel, "Alec's MacBook Pro");
  assert.equal(r.enrols[0].appVersion, '1.8.2');
});

test('ensureDeviceRegistration is a no-op when the row is already right', async () => {
  const { o, r } = await established([row({ hasPublicKey: true, deviceLabel: "Alec's MacBook Pro", appVersion: '1.8.2' })]);
  const res = await o.ensureDeviceRegistration();
  assert.equal(res.changed, false);
  assert.equal(r.enrols.length, 0);
});

test('ensureDeviceRegistration keeps a label someone chose', async () => {
  const { o, r } = await established([row({ deviceLabel: 'Office Mac' })]);
  await o.ensureDeviceRegistration();
  assert.equal(r.enrols[0].deviceLabel, 'Office Mac');
});

test('ensureDeviceRegistration never un-revokes a revoked Mac or invents a row', async () => {
  const a = await established([row({ revokedAt: '2026-10-01T00:00:00Z' })]);
  assert.equal((await a.o.ensureDeviceRegistration()).reason, 'revoked');
  assert.equal(a.r.enrols.length, 0);
  const b = await established([]);
  assert.equal((await b.o.ensureDeviceRegistration()).reason, 'no-device-row');
  assert.equal(b.r.enrols.length, 0);
});
