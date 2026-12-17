'use strict';

// ---------------------------------------------------------------------------
// Migration 0011 -- editions fixes from the 1.6 break-it sweep (2026-10-01).
//
// Every case builds the SAME world twice on independent PGlite databases:
// 0001->0010 (BEFORE) and 0001->0011 with 0011 applied TWICE (AFTER, which also
// proves the file is idempotent on a project where 0010 is already applied).
// The test pins the defect on BEFORE and the fix on AFTER; the delta is the
// claim. Executed, not read: the RPCs and storage policies are CALLED as the
// authenticated role with a request.jwt.claims sub, the way the 0010 checks do.
//
//   r1-1  prune, commit, prune again (second prune used to raise)
//   r1-2  deleting an auth user who committed an edition
//   r2-1  demoting the writer clears the designation; a viewer's device can't
//         be designated; writer_active goes false
//   r1-3  only the writer device's owner can write/delete edition objects;
//         filenames pinned; committed objects immutable; head never deletable
//   r2-2  replaying an old or cross-partition sha/path is refused
//   r2-3  deleting an artist: prune offers its editions and its orphan covers,
//         and the writer may delete them
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./helpers/pglite-replay.js');

const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed
const ADMIN2 = '11111111-1111-4111-8111-111111111111';
const VIEWER = '22222222-2222-4222-8222-222222222222';
const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_A2 = 'aaaa0001-2ad3-45f9-b50b-a15eaa100001';
const INSTALL_V = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const SIG = 'A'.repeat(86) + '==';
const COVER = `${'c'.repeat(40)}-${'d'.repeat(16)}.jpg`;
const sha = (n) => n.toString(16).padStart(64, '0');

const STREAM_0010 = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql',
];
const STREAM_0011 = [...STREAM_0010, '0011_editions_fixes.sql', '0011_editions_fixes.sql'];

// Minimal storage schema stub (Supabase owns the real one): buckets + objects
// with RLS on, so 0010/0011's storage.objects policies are evaluated for real.
const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;

async function boot(stream) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);');
  await db.exec(H.SUPABASE_ROLE_STUB);
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;');
  for (const [id, e] of [[OWNER, 'owner@example.invalid'], [ADMIN2, 'a2@example.invalid'], [VIEWER, 'v@example.invalid']]) {
    await db.query('INSERT INTO auth.users (id,email,email_confirmed_at) VALUES ($1,$2,now())', [id, e]);
  }
  await db.exec(STORAGE_STUB);
  for (const f of stream) {
    await db.exec(H.readPlatformMigration(f));
    if (f === '0002_tenant_integrity_invitations.sql') await db.exec(H.SUPABASE_DEFAULT_GRANTS);
    if (f === '0006_inapp_identity.sql') {
      await db.exec(fs.readFileSync(path.join(H.REPO_ROOT, 'supabase/provisioning/staging-owner-allowlist-seed.sql'), 'utf8'));
    }
  }
  return db;
}

async function as(db, userId, sql, params = []) {
  await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId })]);
  await db.exec('SET ROLE authenticated');
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows };
  } catch (e) {
    return { ok: false, error: String(e.message) };
  } finally {
    await db.exec('RESET ROLE');
    await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', '']);
  }
}
const one = (r) => { if (!r.ok) throw new Error(r.error); return r.rows[0] && r.rows[0].r; };

// World: OWNER bootstraps the org (its device is the writer); ADMIN2 (admin)
// and VIEWER (viewer) are invited and enrol devices.
async function world(stream) {
  const db = await boot(stream);
  const org = one(await as(db, OWNER, 'SELECT public.org_bootstrap($1,$2) AS r', ['Org', null])).org_id;
  one(await as(db, OWNER, 'SELECT public.device_enroll($1,$2,$3) AS r', [org, INSTALL_OWNER, 'Owner Mac']));
  const admit = async (userId, email, role, installId) => {
    const inv = one(await as(db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [org, email, role, '7 days']));
    one(await as(db, userId, 'SELECT public.invitation_accept($1) AS r', [inv.token]));
    return one(await as(db, userId, 'SELECT public.device_enroll($1,$2,$3) AS r', [org, installId, 'dev'])).device_id;
  };
  const a2dev = await admit(ADMIN2, 'a2@example.invalid', 'admin', INSTALL_A2);
  const vdev = await admit(VIEWER, 'v@example.invalid', 'viewer', INSTALL_V);
  const commit = (user, install, part, seq, scope, digest = sha(seq), file = `${seq}.sae`) => as(db, user,
    'SELECT public.edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r',
    [org, install, part, seq, `${org}/${scope}/${file}`, digest, 1000, SIG, '{}']);
  const prune = (user = OWNER, install = INSTALL_OWNER) => as(db, user,
    'SELECT bucket, object_path, partition_key, seq FROM public.edition_prune($1,$2) ORDER BY bucket, object_path', [org, install]);
  const ensure = async (ref, name) => one(await as(db, OWNER, 'SELECT public.edition_artist_ensure($1,$2,$3,$4) AS r', [org, INSTALL_OWNER, ref, name]));
  return { db, org, a2dev, vdev, commit, prune, ensure };
}

const file = (p) => p.split('/').pop();

test('r1-1: prune, commit, prune again -- the second prune succeeds and re-offers stamped paths', async () => {
  for (const [stream, fixed] of [[STREAM_0010, false], [STREAM_0011, true]]) {
    const w = await world(stream);
    for (let s = 1; s <= 5; s += 1) assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', s, 'org', sha(100 + s))).ok);
    const p1 = await w.prune();
    assert.ok(p1.ok, p1.error);
    assert.deepEqual(p1.rows.map((r) => file(r.object_path)), ['1.sae', '2.sae']);
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', 6, 'org', sha(106))).ok);
    const p2 = await w.prune();
    if (!fixed) {
      assert.equal(p2.ok, false);
      assert.match(p2.error, /E_EDITION_LOG_APPEND_ONLY/);
      continue;
    }
    assert.ok(p2.ok, p2.error);
    assert.deepEqual(p2.rows.map((r) => file(r.object_path)), ['1.sae', '2.sae', '3.sae']);
    assert.ok(p2.rows.every((r) => r.bucket === 'editions'));
    const p3 = await w.prune();
    assert.ok(p3.ok, p3.error);
    assert.equal(p3.rows.length, 3);
    const stamps = await w.db.query('SELECT seq, pruned_at IS NOT NULL AS pruned FROM public.edition_log ORDER BY seq');
    assert.deepEqual(stamps.rows.map((r) => r.pruned), [true, true, true, false, false, false]);
  }
});

test('r1-2: an auth user who committed an edition can be deleted; committed_by goes NULL', async () => {
  for (const [stream, fixed] of [[STREAM_0010, false], [STREAM_0011, true]]) {
    const w = await world(stream);
    one(await as(w.db, OWNER, 'SELECT public.device_set_writer($1,$2) AS r', [w.org, w.a2dev]));
    const c = await w.commit(ADMIN2, INSTALL_A2, 'org', 1, 'org');
    assert.ok(c.ok, c.error);
    let err = null;
    try { await w.db.query('DELETE FROM auth.users WHERE id = $1', [ADMIN2]); } catch (e) { err = e.message; }
    if (!fixed) { assert.match(String(err), /E_EDITION_LOG_APPEND_ONLY/); continue; }
    assert.equal(err, null);
    const row = await w.db.query('SELECT committed_by, writer_device_id, object_path FROM public.edition_log');
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].committed_by, null);
    assert.equal(row.rows[0].writer_device_id, null);
    // The guard still refuses any other rewrite.
    await assert.rejects(w.db.query("UPDATE public.edition_log SET object_path = 'x'"), /E_EDITION_LOG_APPEND_ONLY/);
  }
});

test('r2-1: demoting the writer clears evidence_writer_at and all writer power', async () => {
  for (const [stream, fixed] of [[STREAM_0010, false], [STREAM_0011, true]]) {
    const w = await world(stream);
    one(await as(w.db, OWNER, 'SELECT public.device_set_writer($1,$2) AS r', [w.org, w.a2dev]));
    assert.ok((await w.commit(ADMIN2, INSTALL_A2, 'org', 1, 'org')).ok);
    // The 0008 re-invite is how a role changes.
    const inv = one(await as(w.db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [w.org, 'a2@example.invalid', 'viewer', '7 days']));
    const acc = await as(w.db, ADMIN2, 'SELECT public.invitation_accept($1) AS r', [inv.token]);
    assert.ok(acc.ok, acc.error);
    const state = await w.db.query('SELECT m.role, d.evidence_writer_at IS NOT NULL AS writer FROM public.org_members m JOIN public.devices d ON d.org_id = m.org_id AND d.user_id = m.user_id WHERE m.user_id = $1', [ADMIN2]);
    assert.equal(state.rows[0].role, 'viewer');
    const c2 = await w.commit(ADMIN2, INSTALL_A2, 'org', 2, 'org');
    const pr = await w.prune(ADMIN2, INSTALL_A2);
    const heads = await as(w.db, OWNER, 'SELECT partition_key, writer_active FROM public.edition_heads_since($1,NULL)', [w.org]);
    if (!fixed) {
      assert.equal(state.rows[0].writer, true);
      assert.ok(c2.ok);
      assert.equal(heads.rows[0].writer_active, true);
      continue;
    }
    assert.equal(state.rows[0].writer, false);
    assert.match(c2.error, /E_EDITION_NOT_WRITER/);
    assert.match(pr.error, /E_EDITION_NOT_WRITER/);
    assert.equal(heads.rows[0].writer_active, false);
    // The owner cannot designate a viewer's Mac.
    const sw = await as(w.db, OWNER, 'SELECT public.device_set_writer($1,$2) AS r', [w.org, w.vdev]);
    assert.match(sw.error, /E_WRITER_ROLE/);
    // ...but can still hand it back to its own device.
    const back = await as(w.db, OWNER, 'SELECT public.device_set_writer($1,(SELECT id FROM public.devices WHERE install_id = $2)) AS r', [w.org, INSTALL_OWNER]);
    assert.ok(back.ok, back.error);
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', 3, 'org')).ok);
  }
});

test('r2-1: member_revoke of the writer still elects the owner; a teammate cannot clear an admin writer', async () => {
  const w = await world(STREAM_0011);
  one(await as(w.db, OWNER, 'SELECT public.device_set_writer($1,$2) AS r', [w.org, w.a2dev]));
  // A viewer (non-owner) clearing an ADMIN's designation is still refused (SD-60).
  const tamper = await as(w.db, VIEWER, 'UPDATE public.devices SET evidence_writer_at = NULL WHERE id = $1 RETURNING id', [w.a2dev]);
  assert.ok(!tamper.ok || tamper.rows.length === 0);
  const still = await w.db.query('SELECT evidence_writer_at IS NOT NULL AS w FROM public.devices WHERE id = $1', [w.a2dev]);
  assert.equal(still.rows[0].w, true);
  const rv = await as(w.db, OWNER, 'SELECT public.member_revoke($1,$2) AS r', [w.org, ADMIN2]);
  assert.ok(rv.ok, rv.error);
  const writers = await w.db.query('SELECT install_id FROM public.devices WHERE org_id = $1 AND revoked_at IS NULL AND evidence_writer_at IS NOT NULL', [w.org]);
  assert.deepEqual(writers.rows.map((r) => r.install_id), [INSTALL_OWNER]);
});

test('r1-3: only the writer device owner writes/deletes edition objects; names pinned; heads protected', async () => {
  const ins = (db, user, bucket, name) => as(db, user, 'INSERT INTO storage.objects (bucket_id, name) VALUES ($1,$2) RETURNING name', [bucket, name]);
  const del = (db, user, bucket, name) => as(db, user, 'DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2 RETURNING name', [bucket, name]);
  for (const [stream, fixed] of [[STREAM_0010, false], [STREAM_0011, true]]) {
    const w = await world(stream);
    const art = await w.ensure('acc-1', 'Artist One');
    const ownerUp = await ins(w.db, OWNER, 'editions', `${w.org}/org/1.sae`);
    assert.ok(ownerUp.ok, ownerUp.error);
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', 1, 'org')).ok);
    const a2Up = await ins(w.db, ADMIN2, 'editions', `${w.org}/org/2.sae`);
    const a2Del = await del(w.db, ADMIN2, 'editions', `${w.org}/org/1.sae`);
    if (!fixed) {
      assert.ok(a2Up.ok);
      assert.equal(a2Del.rows.length, 1);
      continue;
    }
    assert.equal(a2Up.ok, false); // admin, but not the writer device's owner
    assert.equal(a2Del.rows.length, 0);
    assert.equal((await ins(w.db, OWNER, 'editions', `${w.org}/org/junk.bin`)).ok, false);
    assert.equal((await ins(w.db, OWNER, 'covers', `${w.org}/${art.artist_id}/junk.jpg`)).ok, false);
    assert.ok((await ins(w.db, OWNER, 'covers', `${w.org}/${art.artist_id}/${COVER}`)).ok);
    assert.ok((await ins(w.db, OWNER, 'editions', `${w.org}/org/2.sae`)).ok);
    // A committed object is immutable: the writer cannot re-insert/overwrite it.
    await w.db.query("DELETE FROM storage.objects WHERE name = $1", [`${w.org}/org/1.sae`]);
    assert.equal((await ins(w.db, OWNER, 'editions', `${w.org}/org/1.sae`)).ok, false);
    await w.db.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('editions', $1)", [`${w.org}/org/1.sae`]);
    // Even the writer cannot delete the current head object...
    assert.equal((await del(w.db, OWNER, 'editions', `${w.org}/org/1.sae`)).rows.length, 0);
    // ...but can delete one that is no longer the head.
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', 2, 'org')).ok);
    assert.equal((await del(w.db, OWNER, 'editions', `${w.org}/org/1.sae`)).rows.length, 1);
    // The viewer can do none of it.
    assert.equal((await ins(w.db, VIEWER, 'editions', `${w.org}/org/3.sae`)).ok, false);
  }
});

test('r2-2: an old or cross-partition object is refused as a new head', async () => {
  for (const [stream, fixed] of [[STREAM_0010, false], [STREAM_0011, true]]) {
    const w = await world(stream);
    const A = await w.ensure('acc-A', 'Artist A');
    const B = await w.ensure('acc-B', 'Artist B');
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, A.partition_key, 1, A.artist_id, 'a'.repeat(64))).ok);
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, A.partition_key, 2, A.artist_id, 'b'.repeat(64))).ok);
    // Rollback: seq 3 pointing at seq 1's object (old path, old sha).
    const rollbackPath = await w.commit(OWNER, INSTALL_OWNER, A.partition_key, 3, A.artist_id, 'a'.repeat(64), '1.sae');
    // Rollback with a fresh path but seq 1's bytes.
    const rollbackSha = await w.commit(OWNER, INSTALL_OWNER, A.partition_key, 4, A.artist_id, 'a'.repeat(64));
    // Cross-partition: B adopts A's current object bytes.
    const cross = await w.commit(OWNER, INSTALL_OWNER, B.partition_key, 1, B.artist_id, 'b'.repeat(64));
    if (!fixed) {
      assert.ok(rollbackPath.ok && rollbackSha.ok && cross.ok);
      continue;
    }
    assert.match(rollbackPath.error, /E_EDITION_PATH_INVALID/);
    assert.match(rollbackSha.error, /E_EDITION_OBJECT_REUSED/);
    assert.match(cross.error, /E_EDITION_OBJECT_REUSED/);
    // Idempotent replay of the current head still works.
    const replay = await w.commit(OWNER, INSTALL_OWNER, A.partition_key, 2, A.artist_id, 'b'.repeat(64));
    assert.equal(one(replay).replayed, true);
    // The org partition's path is <org>/org/<seq>.sae; the org uuid as a folder is refused.
    assert.match((await w.commit(OWNER, INSTALL_OWNER, 'org', 1, w.org)).error, /E_EDITION_PATH_INVALID/);
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', 1, 'org', 'e'.repeat(64))).ok);
  }
});

test('r2-3: deleting an artist -- prune offers all its editions and orphan covers, and the writer can delete them', async () => {
  for (const [stream, fixed] of [[STREAM_0010, false], [STREAM_0011, true]]) {
    const w = await world(stream);
    const B = await w.ensure('acc-B', 'Artist B');
    for (let s = 1; s <= 4; s += 1) {
      await w.db.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('editions', $1)", [`${w.org}/${B.artist_id}/${s}.sae`]);
      assert.ok((await w.commit(OWNER, INSTALL_OWNER, B.partition_key, s, B.artist_id, sha(200 + s))).ok);
    }
    await w.db.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('covers', $1)", [`${w.org}/${B.artist_id}/${COVER}`]);
    await w.db.query('DELETE FROM public.artists WHERE id = $1', [B.artist_id]);
    // something else commits, then the publisher prunes
    assert.ok((await w.commit(OWNER, INSTALL_OWNER, 'org', 1, 'org', sha(300))).ok);
    const p = await w.prune();
    assert.ok(p.ok, p.error);
    const offered = p.rows.map((r) => `${r.bucket}:${file(r.object_path)}`);
    if (!fixed) {
      assert.deepEqual(offered, ['editions:1.sae']); // the newest 3 and every cover stay forever
      continue;
    }
    assert.deepEqual(offered, [`covers:${COVER}`, 'editions:1.sae', 'editions:2.sae', 'editions:3.sae', 'editions:4.sae']);
    for (const r of p.rows) {
      const d = await as(w.db, OWNER, 'DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2 RETURNING name', [r.bucket, r.object_path]);
      assert.equal(d.rows.length, 1, `writer could not delete ${r.bucket}/${r.object_path}`);
    }
    const left = await w.db.query('SELECT count(*)::int AS n FROM storage.objects WHERE name LIKE $1', [`${w.org}/${B.artist_id}/%`]);
    assert.equal(left.rows[0].n, 0);
    // A later prune does not raise and offers nothing new from storage.
    const again = await w.prune();
    assert.ok(again.ok, again.error);
    assert.ok(again.rows.every((r) => r.bucket === 'editions'));
  }
});
