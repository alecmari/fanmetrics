'use strict';

// ---------------------------------------------------------------------------
// Migration 0014 -- bundle commits (docs/PLAN-TEAM-SYNC.md section 5.3b).
// Executed, not read: 0001->0013 then 0014 (applied TWICE, proving
// idempotence) on an in-memory PGlite, RPCs called as the authenticated role
// with a request.jwt.claims sub, like the 0012 and 0013 tests.
//
// Pins:
//   - one bundle moves base + service heads together, tagged with the change
//     id and its partitions; the feeds show the tag (visible partitions only);
//   - any refused head refuses the whole bundle (stale CAS, dead lease, a
//     lease held by another Mac): NOTHING moves, no bundle row;
//   - the same change id + same heads replays; other heads conflict;
//   - only the evidence-writer owner/admin device may bundle; a revoked
//     device may not; status answers committed / missing to an owner/admin;
//   - an ordinary commit after a bundle clears the tag;
//   - a 'reorganise' lease is the owner's only; teammates see its kind;
//   - grants: the table is closed; RPCs authenticated-only; helpers internal.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./helpers/pglite-replay.js');

const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed
const ZOE = '33333333-3333-4333-8333-333333333333';
const VIEW = '22222222-2222-4222-8222-222222222222';
const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_Z = 'cccc0001-2ad3-45f9-b50b-a15ecc100001';
const INSTALL_V = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const ART_MAX = '66666666-6666-4666-8666-666666666661';
const ART_ALIAS = '66666666-6666-4666-8666-666666666662';
const ART_DELIA = '66666666-6666-4666-8666-666666666663';
const PK = 'pk-' + 'k'.repeat(40);
const SIG = 'A'.repeat(86) + '==';
const sha = (n) => n.toString(16).padStart(64, '0');

const MIG_DIR = path.join(H.REPO_ROOT, 'supabase', 'platform-migrations');
const STREAM_0013 = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
  '0012_capture_leases.sql', '0013_service_editions.sql',
];
const STREAM_0014 = [...STREAM_0013, '0014_structural_changes.sql', '0014_structural_changes.sql'];

const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;
const USERS = [[OWNER, 'owner@example.invalid'], [ZOE, 'z@example.invalid'], [VIEW, 'v@example.invalid']];

async function boot(stream) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);');
  await db.exec(H.SUPABASE_ROLE_STUB);
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;');
  for (const [id, e] of USERS) await db.query('INSERT INTO auth.users (id,email,email_confirmed_at) VALUES ($1,$2,now())', [id, e]);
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
    await db.query("SELECT set_config('app.install_id','',false)");
  }
}
const one = (r) => { if (!r.ok) throw new Error(r.error); return r.rows[0] && r.rows[0].r; };

async function world() {
  const db = await boot(STREAM_0014);
  const org = one(await as(db, OWNER, 'SELECT public.org_bootstrap($1,$2) AS r', ['Org', null])).org_id;
  const enroll = (user, install) => as(db, user, 'SELECT public.device_enroll($1,$2,$3,NULL,NULL,$4) AS r', [org, install, 'Mac of ' + user.slice(0, 4), PK]);
  one(await enroll(OWNER, INSTALL_OWNER));
  const admit = async (userId, email, role, installId) => {
    const inv = one(await as(db, OWNER, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [org, email, role, '7 days']));
    one(await as(db, userId, 'SELECT public.invitation_accept($1) AS r', [inv.token]));
    one(await enroll(userId, installId));
  };
  await admit(ZOE, 'z@example.invalid', 'manager', INSTALL_Z);
  await admit(VIEW, 'v@example.invalid', 'manager', INSTALL_V);
  await db.query('INSERT INTO public.artists (id, org_id, display_name) VALUES ($1,$2,$3),($4,$2,$5),($6,$2,$7)',
    [ART_MAX, org, 'Elias', ART_ALIAS, 'Elias (alias)', ART_DELIA, 'Delia']);
  await db.query("INSERT INTO public.profiles (user_id, display_name) VALUES ($1,'Alec'),($2,'Zoe'),($3,'Vic')", [OWNER, ZOE, VIEW]);
  // VIEW (a manager) cannot see the alias.
  await db.query("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')", [org, VIEW, ART_ALIAS]);

  const part = (artist, svc) => `artist:${artist}:${svc}`;
  const acquire = (user, install, service, artist = ART_MAX, kind = 'capture') => as(db, user,
    'SELECT public.capture_lease_acquire($1,$2,$3,$4,$5) AS r', [org, install, service, artist, kind]);
  const release = (user, install, leaseId) => as(db, user, 'SELECT public.capture_lease_release($1,$2,$3) AS r', [org, install, leaseId]);
  let digest = 5000;
  const scommit = (user, install, lease, artist, svc, seq) => as(db, user,
    'SELECT public.service_edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS r',
    [org, install, part(artist, svc), seq, seq - 1, `${org}/${artist}/svc-${svc}-${seq}.sae`, sha(++digest), 1000, SIG, '{}', lease.lease_id, lease.fence]);
  const bcommit = (artist, seq) => as(db, OWNER, 'SELECT public.edition_commit($1,$2,$3,$4,$5,$6,$7,$8,$9) AS r',
    [org, INSTALL_OWNER, `artist:${artist}`, seq, `${org}/${artist}/${seq}.sae`, sha(++digest), 1000, SIG, '{}']);
  const baseHead = (artist, seq, baseSeq) => ({ partition_key: `artist:${artist}`, seq, base_seq: baseSeq,
    object_path: `${org}/${artist}/${seq}.sae`, sha256: sha(++digest), size_bytes: 1000, signature: SIG, manifest_meta: {} });
  const svcHead = (artist, svc, seq, lease) => ({ partition_key: part(artist, svc), seq, base_seq: seq - 1,
    object_path: `${org}/${artist}/svc-${svc}-${seq}.sae`, sha256: sha(++digest), size_bytes: 1000, signature: SIG,
    manifest_meta: {}, lease_id: lease.lease_id, fence: lease.fence });
  const bundle = (id, heads, user = OWNER, install = INSTALL_OWNER) => as(db, user,
    'SELECT public.bundle_commit($1,$2,$3,$4,$5,$6::jsonb) AS r', [org, install, id, 'merge', 'Merge Elias (alias) into Elias', JSON.stringify(heads)]);
  const bstatus = (id, user = OWNER, install = INSTALL_OWNER) => as(db, user,
    'SELECT public.bundle_commit_status($1,$2,$3) AS r', [org, install, id]);
  const heads = async () => (await db.query('SELECT partition_key, seq, change_id, change_partitions FROM public.edition_heads WHERE org_id = $1 ORDER BY partition_key', [org])).rows;
  const feed = (user) => as(db, user, 'SELECT partition_key, seq, change_id, change_partitions FROM public.edition_heads_since_v2($1, NULL) ORDER BY partition_key', [org]);
  return { db, org, part, acquire, release, scommit, bcommit, baseHead, svcHead, bundle, bstatus, heads, feed };
}

test('0014 is pure ASCII and refuses to apply without 0013', async () => {
  const bytes = fs.readFileSync(path.join(MIG_DIR, '0014_structural_changes.sql'));
  const bad = bytes.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09));
  assert.equal(bad, -1, `non-ASCII byte at offset ${bad}`);
  const db = await boot(STREAM_0013.slice(0, 12)); // through 0012 only
  await assert.rejects(db.exec(H.readPlatformMigration('0014_structural_changes.sql')), /0014 precondition failed/);
});

// Elias absorbs the alias: both base partitions and both spotify partitions move.
async function mergeWorld() {
  const w = await world();
  one(await w.bcommit(ART_MAX, 1)); one(await w.bcommit(ART_ALIAS, 1));
  const lz = one(await w.acquire(ZOE, INSTALL_Z, 'spotify'));
  one(await w.scommit(ZOE, INSTALL_Z, lz, ART_MAX, 'spotify', 1));
  one(await w.release(ZOE, INSTALL_Z, lz.lease_id));
  // Leases are per service: one spotify lease covers both spotify partitions.
  const lm = one(await w.acquire(OWNER, INSTALL_OWNER, 'spotify', ART_MAX, 'reorganise'));
  const la = lm;
  const plan = () => [w.baseHead(ART_MAX, 2, 1), w.baseHead(ART_ALIAS, 2, 1),
    w.svcHead(ART_MAX, 'spotify', 2, lm), w.svcHead(ART_ALIAS, 'spotify', 1, la)];
  return { ...w, lm, la, plan };
}

test('bundle: every head moves at once, tagged; the feeds show the tag; a lost reply replays; other heads conflict', async () => {
  const w = await mergeWorld();
  const id = crypto.randomUUID();
  const hs = w.plan();
  const r = one(await w.bundle(id, hs));
  assert.equal(r.replayed, false);
  assert.equal(r.heads.length, 4);
  const after = await w.heads();
  assert.deepEqual(after.map((h) => [h.partition_key, Number(h.seq)]), [
    [`artist:${ART_MAX}`, 2], [w.part(ART_MAX, 'spotify'), 2], [`artist:${ART_ALIAS}`, 2], [w.part(ART_ALIAS, 'spotify'), 1],
  ].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  for (const h of after) {
    assert.equal(h.change_id, id);
    assert.equal(h.change_partitions.length, 4);
  }
  const log = (await w.db.query('SELECT count(*)::int AS n FROM public.edition_log WHERE org_id = $1 AND committed_at = $2', [w.org, r.committed_at])).rows[0].n;
  assert.equal(log, 4, 'one log row per head');
  // Owner feed: the full tag. Vic cannot see the alias: its partitions are hidden from him.
  const of = (await w.feed(OWNER)).rows;
  assert.ok(of.every((h) => h.change_id === id && h.change_partitions.length === 4));
  const vf = (await w.feed(VIEW)).rows;
  assert.ok(vf.length >= 2 && vf.every((h) => !h.partition_key.includes(ART_ALIAS)));
  for (const h of vf) assert.deepEqual(h.change_partitions, [`artist:${ART_MAX}`, w.part(ART_MAX, 'spotify')].sort());
  // Replay: same id + same heads.
  const again = one(await w.bundle(id, hs));
  assert.equal(again.replayed, true);
  assert.deepEqual(again.heads, r.heads);
  // Same id, other heads.
  const other = hs.map((h) => ({ ...h, sha256: sha(9000 + Number(h.seq)) }));
  assert.match((await w.bundle(id, other)).error, /E_BUNDLE_CONFLICT/);
  assert.equal(one(await w.bstatus(id)).state, 'committed');
  assert.equal(one(await w.bstatus(crypto.randomUUID())).state, 'missing');
  // A later ordinary commit clears the tag on that partition only.
  one(await w.bcommit(ART_MAX, 3));
  const max = (await w.heads()).find((h) => h.partition_key === `artist:${ART_MAX}`);
  assert.equal(max.change_id, null); assert.equal(max.change_partitions, null);
  assert.equal((await w.heads()).filter((h) => h.change_id === id).length, 3);
});

test('all or nothing: a stale head, a dead lease or another Mac\'s lease refuses the whole bundle; nothing moves', async () => {
  const w = await mergeWorld();
  const before = await w.heads();
  const count = async () => (await w.db.query('SELECT count(*)::int AS n FROM public.bundle_commits')).rows[0].n;
  // Stale: the plan was built at base 1, but the base moved to 2 in between.
  const stale = w.plan();
  one(await w.bcommit(ART_ALIAS, 2));
  const before2 = await w.heads();
  const r1 = await w.bundle(crypto.randomUUID(), stale);
  assert.match(r1.error, /E_BUNDLE_STALE/);
  assert.match(r1.error, new RegExp(`artist:${ART_ALIAS}`), 'names the partition that moved');
  assert.deepEqual(await w.heads(), before2);
  assert.equal(await count(), 0);
  assert.notDeepEqual(before, before2);
  // Dead lease: the owner's spotify lease stopped beating more than 5 minutes ago.
  await w.db.query("UPDATE public.capture_leases SET last_beat_at = now() - interval '6 minutes' WHERE lease_id = $1", [w.la.lease_id]);
  const fresh = [w.baseHead(ART_MAX, 2, 1), w.baseHead(ART_ALIAS, 3, 2), w.svcHead(ART_MAX, 'spotify', 2, w.lm), w.svcHead(ART_ALIAS, 'spotify', 1, w.la)];
  assert.match((await w.bundle(crypto.randomUUID(), fresh)).error, /E_LEASE_/);
  assert.deepEqual(await w.heads(), before2);
  assert.equal(await count(), 0);
  // After expiry a teammate captures the alias normally.
  const lz = one(await w.acquire(ZOE, INSTALL_Z, 'spotify', ART_ALIAS));
  one(await w.scommit(ZOE, INSTALL_Z, lz, ART_ALIAS, 'spotify', 1));
  // ...and the owner cannot use Zoe's lease for its own bundle.
  const theirs = [w.baseHead(ART_ALIAS, 3, 2), w.svcHead(ART_ALIAS, 'spotify', 2, lz)];
  assert.match((await w.bundle(crypto.randomUUID(), theirs)).error, /E_LEASE_/);
  assert.equal(await count(), 0);
});

test('who may bundle: the evidence-writer owner/admin device only; revoked devices refused; status for owner/admin', async () => {
  const w = await mergeWorld();
  const id = crypto.randomUUID();
  const z = await w.bundle(id, [w.baseHead(ART_MAX, 2, 1)], ZOE, INSTALL_Z);
  assert.match(z.error, /E_BUNDLE_NOT_WRITER/);
  assert.match((await w.bstatus(id, ZOE, INSTALL_Z)).error, /E_BUNDLE_NOT_WRITER/);
  assert.match((await w.bundle(id, [])).error, /E_BUNDLE_BAD_ARGUMENT/);
  const twice = [w.baseHead(ART_MAX, 2, 1), w.baseHead(ART_MAX, 3, 1)];
  assert.match((await w.bundle(id, twice)).error, /E_BUNDLE_BAD_ARGUMENT/);
  assert.match((await w.bundle(id, [{ ...w.baseHead(ART_MAX, 2, 1), partition_key: 'org' }])).error, /E_BUNDLE_BAD_ARGUMENT/);
  // Service head without lease fields.
  const nolease = { ...w.svcHead(ART_MAX, 'spotify', 2, w.lm) }; delete nolease.lease_id;
  assert.match((await w.bundle(id, [nolease])).error, /E_BUNDLE_BAD_ARGUMENT/);
  // The owner's device revoked mid-change: refused, nothing moves.
  await w.db.query('UPDATE public.devices SET revoked_at = now() WHERE install_id = $1', [INSTALL_OWNER]);
  assert.match((await w.bundle(id, w.plan())).error, /E_BUNDLE_NOT_WRITER|E_LEASE_/);
  assert.equal((await w.heads()).filter((h) => h.change_id).length, 0);
  assert.equal((await w.db.query('SELECT count(*)::int AS n FROM public.bundle_commits')).rows[0].n, 0);
});

test('reorganise leases: the owner/admin writer only; teammates see the kind and the holder', async () => {
  const w = await world();
  assert.match((await w.acquire(ZOE, INSTALL_Z, 'apple', ART_DELIA, 'reorganise')).error, /E_LEASE_NOT_PERMITTED/);
  const l = one(await w.acquire(OWNER, INSTALL_OWNER, 'apple', ART_DELIA, 'reorganise'));
  assert.ok(l.lease_id);
  const st = (await as(w.db, ZOE, 'SELECT service, held, kind, holder_name, holder_is_me FROM public.capture_leases_status($1)', [w.org])).rows;
  const apple = st.find((r) => r.service === 'apple' && r.held);
  assert.equal(apple.kind, 'reorganise');
  assert.equal(apple.holder_name, 'Alec');
  assert.equal(apple.holder_is_me, false);
  // A teammate's capture of that service + artist waits (non-blocking refusal naming the holder).
  const z = await w.acquire(ZOE, INSTALL_Z, 'apple', ART_DELIA);
  assert.equal(z.ok ? z.rows[0].r.acquired : false, false);
});

test('grants: bundle_commits is closed; RPCs authenticated-only; helpers internal', async () => {
  const w = await world();
  const r = await as(w.db, OWNER, 'SELECT count(*) FROM public.bundle_commits');
  assert.equal(r.ok, false);
  for (const f of ['sync_authz.bundle_writer_device(uuid)', 'sync_authz.bundle_summary(jsonb)']) {
    const g = (await w.db.query("SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS g", [f])).rows[0].g;
    assert.equal(g, false, f);
  }
  for (const gone of ['public.structural_change_open', 'public.service_partition_gates']) {
    const n = (await w.db.query('SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname || \'.\' || p.proname = $1', [gone])).rows[0].n;
    assert.equal(n, 0, `${gone} is gone`);
  }
});
