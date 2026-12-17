'use strict';

// TEST-ONLY stand-in for the retired snapshot transport (FU-SY-4).
//
// electron/mesh/** and electron/team/snapshot-sync.js were deleted with the
// legacy device-mesh engine (owner ruling UF-OD-3/SD-56). No production code
// path can supply a transport any more, so electron/team/controller.js refuses
// terminally with E_SYNC_LEGACY_PROTOCOL on every real install.
//
// What SURVIVES the excision is the controller's ORCHESTRATION of a sync cycle:
// syncNow() coalescing, the ambient watchdog, abandonment fencing, and the FIFO
// settings commit tail. That is live code a replacement v2 client will reuse, and
// W1 committed a large body of truthfulness evidence about it. This fixture
// reproduces ONLY the two call shapes that orchestration drives, in the same
// order, including the `dekLookup` mutation fence the controller relies on to
// abandon a pull between download and ack.
//
// It merges nothing and it is not a replacement engine: no allowlist, no
// snapshot construction, no record application. Nothing in electron/** or src/**
// may require it — tests/fu-sy-4-mesh-excision-gate.test.js enforces that the
// deleted engine never reappears in the product tree.

const { encryptBlob, decryptBlob } = require('../../electron/shared/device-crypto');

async function toBuffer(data) {
  if (data == null) throw new Error('snapshot blob is empty');
  if (Buffer.isBuffer(data)) return data;
  if (typeof data.arrayBuffer === 'function') return Buffer.from(await data.arrayBuffer());
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  throw new Error('snapshot blob is not a Buffer/Blob');
}

// Optional `hooks` let a test observe the work a gated cycle must NEVER do:
// { onBuildSnapshot, onSerialize, onEncrypt } fire in the same order the retired
// engine performed them.
function createLegacySyncTransport(hooks = {}) {
  const call = (name, ...args) => {
    if (typeof hooks[name] === 'function') hooks[name](...args);
  };

  return {
    async pushSnapshot(db, {
      relay, dek, orgId, peerId, epoch, expectedAckCount = 0, nowIso = null,
    } = {}) {
      if (!db) throw new Error('pushSnapshot requires a db');
      if (!relay) throw new Error('pushSnapshot requires a relay client');
      if (!Buffer.isBuffer(dek)) throw new Error('pushSnapshot requires a Buffer DEK');
      if (!orgId || !peerId) throw new Error('pushSnapshot requires orgId + peerId');
      const safeEpoch = Number(epoch) || 1;

      call('onBuildSnapshot');
      const records = [];
      call('onSerialize');
      const plaintext = Buffer.from(JSON.stringify(records), 'utf8');
      call('onEncrypt');
      const ciphertext = encryptBlob(plaintext, dek, safeEpoch, {
        orgId,
        producerPeerId: peerId,
        blobKind: 'snapshot',
        producedAt: nowIso || new Date().toISOString(),
      });
      const published = await relay.publishDelta({
        sealed: { ciphertext, envelope: { epoch: safeEpoch } },
        orgId,
        peerId,
        expectedAckCount: Number(expectedAckCount) || 0,
        rowCount: records.length,
      });
      return { ...published, rowCount: records.length, byteSize: ciphertext.length };
    },

    async pullAndMerge(db, { relay, dekLookup, orgId, peerId } = {}) {
      if (!db) throw new Error('pullAndMerge requires a db');
      if (!relay) throw new Error('pullAndMerge requires a relay client');
      if (!dekLookup) throw new Error('pullAndMerge requires a dekLookup');
      if (!orgId || !peerId) throw new Error('pullAndMerge requires orgId + peerId');

      const pending = (await relay.listPendingDeltas({ orgId, peerId })) || [];
      const summary = { pulled: 0, applied: 0, inserted: 0, updated: 0, skipped: 0, errors: [] };

      for (const row of pending) {
        summary.pulled += 1;
        const deltaId = row.id || row.deltaId;
        const storagePath = row.storage_path || row.storagePath;
        try {
          const buf = await toBuffer(await relay.downloadDelta(storagePath));
          // THE MUTATION FENCE. decryptBlob resolved the DEK through this same
          // callback, synchronously, after the awaited download and immediately
          // before anything could be applied or acked. An attempt abandoned
          // mid-download throws from here, which is exactly the seam the
          // controller's `_throwIfSyncAttemptAborted` fence relies on.
          decryptBlob(buf, dekLookup, orgId, null);
          summary.applied += 1;
          await relay.ackDelta({ deltaId, peerId });
        } catch (err) {
          summary.errors.push({
            deltaId,
            code: (err && err.code) || 'E_MESH_APPLY_FAILED',
            message: String((err && err.message) || err),
          });
          // Intentionally NOT acked, mirroring the retired helper.
        }
      }
      return summary;
    },
  };
}

module.exports = { createLegacySyncTransport, toBuffer };
