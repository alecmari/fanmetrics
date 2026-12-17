'use strict';

// fix16 server: the in-memory edition relay must mirror the server (0010 + 0011)
// closely enough that publisher tests cannot pass against behaviour the real
// project refuses. The 2026-10-01 sweep found two places it did not:
//   * edition_prune skipped already-stamped rows, which hid 0010's second-prune
//     failure (server-0010-r1-1);
//   * it accepted <org>/<org uuid>/<seq>.sae for the org partition, a path the
//     server refuses (E_EDITION_PATH_INVALID), so the publisher's org edition
//     never reached a real project while every transport test stayed green.
// The PGlite proof of the server side is tests/platform-migration-0011.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const INSTALL = 'inst-writer';
const SIG = Buffer.alloc(64, 1).toString('base64');
const sha = (n) => n.toString(16).padStart(64, '0');

function relayWithWriter() {
  return createFakeEditionRelay({ devices: { [INSTALL]: { id: crypto.randomUUID(), publicKey: 'pk', writer: true, revoked: false } } });
}
function commit(relay, part, scope, seq, digest = sha(seq), file = `${seq}.sae`) {
  return relay.rpc('edition_commit', {
    p_org_id: relay.orgId, p_install_id: INSTALL, p_partition_key: part, p_seq: seq,
    p_object_path: `${relay.orgId}/${scope}/${file}`, p_sha256: digest, p_size_bytes: 10, p_signature: SIG, p_manifest_meta: {},
  });
}
const prune = (relay) => relay.rpc('edition_prune', { p_org_id: relay.orgId, p_install_id: INSTALL });
const names = (rows) => rows.map((r) => `${r.bucket}:${r.object_path.split('/').slice(1).join('/')}`);

test('org partition path is <org>/org/<seq>.sae, exactly as the server requires', async () => {
  const relay = relayWithWriter();
  await assert.rejects(commit(relay, 'org', relay.orgId, 1), /E_EDITION_PATH_INVALID/);
  await assert.rejects(commit(relay, 'org', 'org', 1, sha(1), 'other.sae'), /E_EDITION_PATH_INVALID/);
  const r = await commit(relay, 'org', 'org', 1);
  assert.equal(r.object_path, `${relay.orgId}/org/1.sae`);
});

test('prune, commit, prune: stamped paths are re-offered (not silently skipped)', async () => {
  const relay = relayWithWriter();
  for (let s = 1; s <= 5; s += 1) await commit(relay, 'org', 'org', s);
  assert.deepEqual(names(await prune(relay)), ['editions:org/1.sae', 'editions:org/2.sae']);
  await commit(relay, 'org', 'org', 6);
  assert.deepEqual(names(await prune(relay)), ['editions:org/1.sae', 'editions:org/2.sae', 'editions:org/3.sae']);
});

test('an old or cross-partition object is refused as a new head', async () => {
  const relay = relayWithWriter();
  const a = await relay.rpc('edition_artist_ensure', { p_org_id: relay.orgId, p_install_id: INSTALL, p_local_ref: 'A', p_display_name: 'A' });
  const b = await relay.rpc('edition_artist_ensure', { p_org_id: relay.orgId, p_install_id: INSTALL, p_local_ref: 'B', p_display_name: 'B' });
  await commit(relay, a.partition_key, a.artist_id, 1, 'a'.repeat(64));
  await commit(relay, a.partition_key, a.artist_id, 2, 'b'.repeat(64));
  await assert.rejects(commit(relay, a.partition_key, a.artist_id, 3, 'a'.repeat(64)), /E_EDITION_OBJECT_REUSED/);
  await assert.rejects(commit(relay, b.partition_key, b.artist_id, 1, 'b'.repeat(64)), /E_EDITION_OBJECT_REUSED/);
  assert.equal((await commit(relay, a.partition_key, a.artist_id, 2, 'b'.repeat(64))).replayed, true);
});

test('a deleted artist: prune offers all its editions and its covers', async () => {
  const relay = relayWithWriter();
  const b = await relay.rpc('edition_artist_ensure', { p_org_id: relay.orgId, p_install_id: INSTALL, p_local_ref: 'B', p_display_name: 'B' });
  for (let s = 1; s <= 4; s += 1) {
    await relay.storage.upload('editions', `${relay.orgId}/${b.artist_id}/${s}.sae`, Buffer.from([s]), { upsert: false });
    await commit(relay, b.partition_key, b.artist_id, s);
  }
  const cover = `${'c'.repeat(40)}-${'d'.repeat(16)}.jpg`;
  await relay.storage.upload('covers', `${relay.orgId}/${b.artist_id}/${cover}`, Buffer.from([9]));
  relay.deleteArtist(b.artist_id);
  await commit(relay, 'org', 'org', 1, sha(99));
  const rows = await prune(relay);
  assert.deepEqual(names(rows).sort(), [
    `covers:${b.artist_id}/${cover}`,
    ...[1, 2, 3, 4].map((s) => `editions:${b.artist_id}/${s}.sae`),
  ].sort());
});
