'use strict';

// fix16 sync-role (edition-read-r2-1): a writer move publishes first and asks
// the edition host for this Mac's role right after. The hooks are optional and
// their failure never blocks the move.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createIdentityOrchestrator } = require('../electron/identity/orchestrator');

const ORG = 'aaaa1111-2222-4333-8444-555566667777';

function harness(hooks) {
  const order = [];
  const blob = {};
  const secretStore = {
    isAvailable: () => true,
    getEntry: (ns, key) => (blob[ns] && blob[ns][key] ? JSON.parse(JSON.stringify(blob[ns][key])) : null),
    async setEntry(ns, key, value) { blob[ns] = blob[ns] || {}; blob[ns][key] = JSON.parse(JSON.stringify(value)); },
    async deleteEntry(ns, key) { if (blob[ns]) delete blob[ns][key]; },
  };
  let settings = {};
  const rpc = {
    async listMemberships() { return [{ orgId: ORG, role: 'owner', status: 'active' }]; },
    async callOrgBootstrap() { return { orgId: ORG, name: 'Org', slug: null, seatId: 'seat-1', role: 'owner' }; },
    async callDeviceEnroll({ orgId, installId, deviceLabel }) {
      return { deviceId: 'device-row-1', orgId, installId, deviceLabel, evidenceWriter: true, evidenceWriterAt: '2026-08-05T12:00:01.000Z', created: true };
    },
    async listDevices() {
      return [
        { deviceRowId: 'device-row-1', installId: 'minted-install-1', isWriter: true, revokedAt: null },
        { deviceRowId: 'device-row-2', installId: 'other-install', isWriter: false, revokedAt: null },
      ];
    },
    async callDeviceSetWriter({ deviceRowId }) { order.push(['set', deviceRowId]); return { deviceRowId, evidenceWriter: true, clearedDesignations: 1 }; },
    async clearEvidenceWriter({ deviceRowId }) { order.push(['clear', deviceRowId]); return { deviceRowId, evidenceWriterAt: null }; },
  };
  const orchestrator = createIdentityOrchestrator({
    secretStore,
    settingsStore: { loadSettings: () => ({ ...settings }), async savePartialSettings(p) { settings = { ...settings, ...p }; return { success: true }; } },
    deviceKeyStore: { isAvailable: () => true, getIdentity: () => null, async setIdentity() {}, async clearAll() {} },
    cloudSession: { describe: () => ({ hasSession: true, email: 'o@example.test', userId: 'u1', signedInAt: '2026-08-05T12:00:00.000Z' }), getClient: () => null, restore: async () => false },
    rpc,
    describeConfig: () => ({ ok: true, reason: 'ok', url: 'https://example.supabase.co', anonKey: 'sb_publishable_'.padEnd(40, 'x'), projectRef: 'example' }),
    getAccessToken: async () => 'token',
    randomUUID: (() => { let n = 0; return () => `minted-install-${++n}`; })(),
    generateDeviceKeys: (label) => ({ deviceId: 'g', deviceLabel: label, signPrivPkcs8: 'a', signPub: 'b', sealPrivPkcs8: 'c', sealPub: 'd' }),
    now: () => new Date('2026-08-05T12:00:00.000Z'),
    ...(hooks ? hooks(order) : {}),
  });
  return { orchestrator, order };
}

test('setWriterDevice publishes before the move and refreshes the role after it', async () => {
  const { orchestrator, order } = harness((order) => ({
    beforeWriterChange: async (arg) => { order.push(['before', arg.deviceRowId, arg.on]); },
    afterWriterChange: async () => { order.push(['after']); },
  }));
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });
  assert.deepEqual(order, [['before', 'device-row-2', true], ['set', 'device-row-2'], ['after']]);
});

test('a failing hook never blocks the writer move', async () => {
  const { orchestrator, order } = harness(() => ({
    beforeWriterChange: async () => { throw new Error('offline'); },
    afterWriterChange: async () => { throw new Error('offline'); },
  }));
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });
  assert.deepEqual(order, [['set', 'device-row-2']]);
});

test('without hooks the move behaves as before', async () => {
  const { orchestrator, order } = harness(null);
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });
  assert.deepEqual(order, [['set', 'device-row-2']]);
});

// critic C2: a hung publish never freezes the writer move.
test('a hook that never settles is bounded; the move goes ahead', async () => {
  const { orchestrator, order } = harness((order) => ({
    writerHookTimeoutMs: 50,
    beforeWriterChange: () => new Promise(() => { order.push(['before-hung']); }),
    afterWriterChange: () => new Promise(() => { order.push(['after-hung']); }),
  }));
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  const t0 = Date.now();
  await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });
  assert.ok(Date.now() - t0 < 2000, 'the move did not wait on the hung hooks');
  assert.deepEqual(order, [['before-hung'], ['set', 'device-row-2'], ['after-hung']]);
});
