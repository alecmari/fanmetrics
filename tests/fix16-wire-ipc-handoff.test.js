'use strict';

// fix16 w-ipc (critic F2): IDENTITY.WRITER_SET returns the hand-off publish
// outcome. The move is never blocked by it, but a failed, thrown or hung
// publish is reported (handoffPublish) and logged, never swallowed.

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

async function moveWith(hooks) {
  const warned = [];
  const { orchestrator, order } = harness((order) => ({ writerHookTimeoutMs: 50, log: { warn: (m) => warned.push(m) }, ...hooks(order) }));
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  const res = await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });
  return { res, order, warned };
}

test('a publish that answers status error: the move happens, handoffPublish says error, a warning is logged', async () => {
  const { res, order, warned } = await moveWith(() => ({ beforeWriterChange: async () => ({ status: 'error', code: 'E_EDITION_PUBLISH' }) }));
  assert.deepEqual(order, [['set', 'device-row-2']]);
  assert.deepEqual(res.handoffPublish, { status: 'error', code: 'E_EDITION_PUBLISH' });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /publish before hand-off error \(E_EDITION_PUBLISH\)/);
});

test('a publish that throws: reported as error with its code', async () => {
  const { res, order } = await moveWith(() => ({ beforeWriterChange: async () => { throw Object.assign(new Error('relay down'), { code: 'E_RELAY' }); } }));
  assert.deepEqual(order, [['set', 'device-row-2']]);
  assert.deepEqual(res.handoffPublish, { status: 'error', code: 'E_RELAY' });
});

test('a publish that hangs: reported as timeout, the move went ahead', async () => {
  const { res, order } = await moveWith(() => ({ beforeWriterChange: () => new Promise(() => {}) }));
  assert.deepEqual(order, [['set', 'device-row-2']]);
  assert.deepEqual(res.handoffPublish, { status: 'timeout' });
});

test('a good publish: status ok, nothing logged; no hook: the result is unchanged', async () => {
  const ok = await moveWith(() => ({ beforeWriterChange: async () => ({ status: 'published' }) }));
  assert.deepEqual(ok.res.handoffPublish, { status: 'ok' });
  assert.equal(ok.warned.length, 0);
  const { orchestrator } = harness(null);
  await orchestrator.establishIdentity({ deviceLabel: 'Mac A' });
  const res = await orchestrator.setWriterDevice({ deviceRowId: 'device-row-2' });
  assert.equal('handoffPublish' in res, false);
});
