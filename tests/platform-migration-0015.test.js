'use strict';

// ---------------------------------------------------------------------------
// Migration 0015 -- sync safety net (device health, aggregated error codes,
// owner-gated diagnostic bundles, row-count cross-check, org sync flags).
// Executed, not read: 0001->0014 then 0015 (applied TWICE, proving
// idempotence) on an in-memory PGlite, RPCs called as the authenticated role
// with a request.jwt.claims sub, like the 0012-0014 tests.
//
// Pins:
//   - every new table: RLS on, no client privilege (direct select / insert
//     refused for authenticated and anon); helpers internal;
//   - non-members refused; a member cannot post for another member's device;
//   - health throttle (10 min) and its event bypass; allow-listed keys/codes;
//   - client_errors aggregate and keep 200 rows per device;
//   - diag bundles: owner flag gate, 512 KiB cap, newest 5 kept, owner/admin reads;
//   - flags: allow-list, value shapes, null removes, owner/admin only;
//   - sync_counts: 600-row cap, 20 h throttle, p_force, whole-set replace;
//   - sync_crosscheck: match, behind, count_drift, hash_drift, local_change,
//     missing (no writer report, and a reader device with no row), worst wins,
//     partitions the caller cannot see are left out.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./helpers/pglite-replay.js');

const OWNER = '00000000-0000-4000-8000-00000000a11c'; // staging allowlist seed
const ZOE = '33333333-3333-4333-8333-333333333333';
const VIEW = '22222222-2222-4222-8222-222222222222';
const OUT = '44444444-4444-4444-8444-444444444444'; // never a member
const INSTALL_OWNER = '27f58af6-a944-4e15-9894-2ab29c68ee43';
const INSTALL_Z = 'cccc0001-2ad3-45f9-b50b-a15ecc100001';
const INSTALL_V = 'bbbb0001-2ad3-45f9-b50b-a15ebb100001';
const INSTALL_OUT = 'dddd0001-2ad3-45f9-b50b-a15edd100001';
const ART_MAX = '66666666-6666-4666-8666-666666666661';
const ART_ALIAS = '66666666-6666-4666-8666-666666666662';
const ART_DELIA = '66666666-6666-4666-8666-666666666663';
const PK = 'pk-' + 'k'.repeat(40);
const sha = (n) => n.toString(16).padStart(64, '0');

const MIG_DIR = path.join(H.REPO_ROOT, 'supabase', 'platform-migrations');
const STREAM_0014 = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
  '0012_capture_leases.sql', '0013_service_editions.sql', '0014_structural_changes.sql',
];
const STREAM_0015 = [...STREAM_0014, '0015_sync_safety.sql', '0015_sync_safety.sql'];

const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;
const USERS = [[OWNER, 'owner@example.invalid'], [ZOE, 'z@example.invalid'], [VIEW, 'v@example.invalid'], [OUT, 'out@example.invalid']];
const TABLES = ['device_health', 'client_errors', 'diag_bundles', 'sync_counts', 'org_sync_flags'];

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

async function as(db, userId, sql, params = [], role = 'authenticated') {
  await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', userId ? JSON.stringify({ sub: userId }) : '']);
  await db.exec(`SET ROLE ${role}`);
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
const refused = (r, re) => { assert.equal(r.ok, false, `expected a refusal matching ${re}`); assert.match(r.error, re); };

let shared = null;
async function world() {
  const db = await boot(STREAM_0015);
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
  const dev = async (install) => (await db.query('SELECT id FROM public.devices WHERE install_id = $1', [install])).rows[0].id;
  const ids = { O: await dev(INSTALL_OWNER), Z: await dev(INSTALL_Z), V: await dev(INSTALL_V) };

  const health = (user, install, report) => as(db, user, 'SELECT public.device_health_report($1,$2,$3::jsonb) AS r', [org, install, JSON.stringify(report)]);
  const errors = (user, install, list) => as(db, user, 'SELECT public.client_errors_report($1,$2,$3::jsonb) AS r', [org, install, JSON.stringify(list)]);
  const diag = (user, install, body) => as(db, user, 'SELECT public.diag_bundle_put($1,$2,$3::jsonb) AS r', [org, install, JSON.stringify(body)]);
  const flags = (user, f) => as(db, user, 'SELECT public.org_sync_flags_set($1,$2::jsonb) AS r', [org, JSON.stringify(f)]);
  const counts = (user, install, rows, force = false) => as(db, user, 'SELECT public.sync_counts_report($1,$2,$3::jsonb,$4) AS r', [org, install, JSON.stringify(rows), force]);
  const xcheck = async (user) => {
    const r = await as(db, user, 'SELECT * FROM public.sync_crosscheck($1)', [org]);
    if (!r.ok) throw new Error(r.error);
    return Object.fromEntries(r.rows.map((x) => [x.partition_key, x]));
  };
  return { db, org, ids, health, errors, diag, flags, counts, xcheck };
}

test('0015 is pure ASCII and refuses to apply without 0014', async () => {
  const bytes = fs.readFileSync(path.join(MIG_DIR, '0015_sync_safety.sql'));
  const bad = bytes.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09));
  assert.equal(bad, -1, `non-ASCII byte at offset ${bad}`);
  const db = await boot(STREAM_0014.slice(0, 13)); // through 0013 only
  await assert.rejects(db.exec(H.readPlatformMigration('0015_sync_safety.sql')), /0015 precondition failed/);
  assert.equal((await db.query("SELECT to_regclass('public.device_health') AS t")).rows[0].t, null);
});

test('grants: every table is closed to clients (RLS on, no privilege); RPCs authenticated-only; helpers internal', async () => {
  const w = await world();
  for (const t of TABLES) {
    refused(await as(w.db, OWNER, `SELECT count(*) FROM public.${t}`), /permission denied/);
    refused(await as(w.db, OWNER, `SELECT count(*) FROM public.${t}`, [], 'anon'), /permission denied/);
    const rls = (await w.db.query('SELECT relrowsecurity AS r FROM pg_class WHERE oid = $1::regclass', [`public.${t}`])).rows[0].r;
    assert.equal(rls, true, `${t} has RLS`);
  }
  refused(await as(w.db, OWNER, 'INSERT INTO public.org_sync_flags (org_id, flags) VALUES ($1, \'{"diag_upload_allowed":true}\')', [w.org]), /permission denied/);
  refused(await as(w.db, OWNER, 'INSERT INTO public.device_health (org_id, device_id) VALUES ($1, $2)', [w.org, w.ids.O]), /permission denied/);
  for (const f of ['public.device_health_report(uuid,uuid,jsonb)', 'public.sync_crosscheck(uuid)', 'public.org_sync_flags_set(uuid,jsonb)', 'public.diag_bundle_get(uuid,uuid)']) {
    const g = (await w.db.query("SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS a, has_function_privilege('anon', $1, 'EXECUTE') AS n", [f])).rows[0];
    assert.equal(g.a, true, f); assert.equal(g.n, false, f);
  }
  for (const f of ['sync_authz.safety_flag_on(uuid,text)', 'sync_authz.safety_partition_visible(uuid,text)', 'sync_authz.safety_reader_verdict(bigint,text,jsonb,bigint,text,jsonb,text,text)']) {
    const g = (await w.db.query("SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS a", [f])).rows[0].a;
    assert.equal(g, false, f);
  }
  // No session at all.
  refused(await as(w.db, null, 'SELECT public.org_sync_flags_get($1) AS r', [w.org]), /E_IDENTITY_NO_SESSION/);
  shared = w;
});

test('device health: own device only, allow-listed keys, 10 minute throttle unless a new event', async () => {
  const w = shared || await world();
  const first = one(await w.health(OWNER, INSTALL_OWNER, {
    app_version: '1.8.2', role: 'writer', last_publish_ok_at: '2026-10-27T10:00:00Z',
    error_counts: { E_EDITION_SEQ_STALE: 2 }, shrink_blocks: 0, hold_kind: null,
  }));
  assert.equal(first.event, false);
  // Non-member, another member's install, unknown key, malformed code / version.
  refused(await w.health(OUT, INSTALL_OUT, { role: 'reader' }), /E_HEALTH_NOT_PERMITTED/);
  refused(await w.health(ZOE, INSTALL_OWNER, { role: 'reader' }), /E_HEALTH_NOT_PERMITTED/);
  refused(await w.health(ZOE, INSTALL_Z, { role: 'reader', note: 'free text' }), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.health(ZOE, INSTALL_Z, { error_counts: { 'not a code': 1 } }), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.health(ZOE, INSTALL_Z, { error_counts: { E_X: -1 } }), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.health(ZOE, INSTALL_Z, { app_version: '1.8 beta <script>' }), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.health(ZOE, INSTALL_Z, { last_receive_ok_at: 'yesterday' }), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.health(ZOE, INSTALL_Z, { hold_kind: 'Free Text!' }), /E_HEALTH_BAD_ARGUMENT/);
  // Throttle: same counters inside 10 minutes.
  refused(await w.health(OWNER, INSTALL_OWNER, { app_version: '1.8.3' }), /E_HEALTH_THROTTLED/);
  // A new event goes through at once: shrink_blocks rose, then a hold was set, then cleared.
  assert.equal(one(await w.health(OWNER, INSTALL_OWNER, { shrink_blocks: 1 })).event, true);
  assert.equal(one(await w.health(OWNER, INSTALL_OWNER, { hold_kind: 'demotion' })).event, true);
  assert.equal(one(await w.health(OWNER, INSTALL_OWNER, { hold_kind: null })).event, true);
  refused(await w.health(OWNER, INSTALL_OWNER, { shrink_blocks: 1, verify_failures: 0 }), /E_HEALTH_THROTTLED/);
  // Ten minutes later an ordinary report is accepted; absent keys are kept.
  await w.db.query("UPDATE public.device_health SET updated_at = now() - interval '11 minutes' WHERE device_id = $1", [w.ids.O]);
  one(await w.health(OWNER, INSTALL_OWNER, { app_version: '1.8.3' }));
  one(await w.health(ZOE, INSTALL_Z, { role: 'reader', app_version: '1.8.2' }));
  // Every active member lists every live device; no install id or key leaks.
  const list = await as(w.db, VIEW, 'SELECT * FROM public.device_health_list($1)', [w.org]);
  assert.equal(list.ok, true, list.error);
  const mine = list.rows.find((r) => r.device_id === w.ids.O);
  assert.equal(mine.app_version, '1.8.3');
  assert.equal(mine.role, 'writer');
  assert.equal(mine.shrink_blocks, 1);
  assert.equal(mine.hold_kind, null);
  assert.deepEqual(mine.error_counts, { E_EDITION_SEQ_STALE: 2 });
  assert.equal(mine.member_name, 'Alec');
  assert.equal(mine.is_me, false);
  assert.ok(!('install_id' in mine) && !('public_key' in mine));
  assert.equal(list.rows.length, 2);
  refused(await as(w.db, OUT, 'SELECT * FROM public.device_health_list($1)', [w.org]), /E_HEALTH_NOT_PERMITTED/);
  // A revoked device cannot report and drops out of the list.
  await w.db.query('UPDATE public.devices SET revoked_at = now() WHERE id = $1', [w.ids.Z]);
  refused(await w.health(ZOE, INSTALL_Z, { role: 'reader' }), /E_HEALTH_NOT_PERMITTED/);
  assert.equal((await as(w.db, VIEW, 'SELECT * FROM public.device_health_list($1)', [w.org])).rows.length, 1);
  await w.db.query('UPDATE public.devices SET revoked_at = NULL WHERE id = $1', [w.ids.Z]);
});

test('client errors: aggregated per (device, code, partition); 200 rows per device; hidden partitions left out', async () => {
  const w = await world();
  const part = `artist:${ART_MAX}`;
  let r = one(await w.errors(ZOE, INSTALL_Z, [{ code: 'E_EDITION_SEQ_STALE', partition_key: part, count: 2, seq: 7 }, { code: 'E_RELAY_OFFLINE' }]));
  assert.equal(r.accepted, 2);
  r = one(await w.errors(ZOE, INSTALL_Z, [{ code: 'E_EDITION_SEQ_STALE', partition_key: part, count: 3 }]));
  const rows = (await w.db.query('SELECT code, partition_key, count, seq FROM public.client_errors WHERE device_id = $1 ORDER BY code', [w.ids.Z])).rows;
  assert.deepEqual(rows.map((x) => [x.code, x.partition_key, Number(x.count), x.seq === null ? null : Number(x.seq)]),
    [['E_EDITION_SEQ_STALE', part, 5, 7], ['E_RELAY_OFFLINE', '', 1, null]]);
  refused(await w.errors(ZOE, INSTALL_Z, [{ code: 'E_X', message: 'stack trace' }]), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.errors(ZOE, INSTALL_Z, [{ code: 'e_lower' }]), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.errors(ZOE, INSTALL_Z, [{ code: 'E_X', partition_key: 'artist:not-a-uuid' }]), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.errors(ZOE, INSTALL_Z, []), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.errors(ZOE, INSTALL_Z, Array.from({ length: 51 }, () => ({ code: 'E_X' }))), /E_HEALTH_BAD_ARGUMENT/);
  refused(await w.errors(OUT, INSTALL_OUT, [{ code: 'E_X' }]), /E_HEALTH_NOT_PERMITTED/);
  refused(await w.errors(VIEW, INSTALL_Z, [{ code: 'E_X' }]), /E_HEALTH_NOT_PERMITTED/);

  // 200-row cap: the oldest rows go first.
  const batch = (b) => Array.from({ length: 50 }, (_, i) => ({ code: `E_CAP_${b}_${i}` }));
  one(await w.errors(OWNER, INSTALL_OWNER, batch(0)));
  await w.db.query("UPDATE public.client_errors SET last_at = now() - interval '1 hour', first_at = now() - interval '1 hour' WHERE device_id = $1", [w.ids.O]);
  for (let b = 1; b <= 3; b += 1) one(await w.errors(OWNER, INSTALL_OWNER, batch(b)));
  const last = one(await w.errors(OWNER, INSTALL_OWNER, batch(4)));
  assert.equal(last.pruned, 50);
  const left = (await w.db.query('SELECT code FROM public.client_errors WHERE device_id = $1', [w.ids.O])).rows.map((x) => x.code);
  assert.equal(left.length, 200);
  assert.ok(!left.some((c) => c.startsWith('E_CAP_0_')), 'the oldest batch was pruned');
  // Zoe's rows are untouched by the owner's prune.
  assert.equal((await w.db.query('SELECT count(*)::int AS n FROM public.client_errors WHERE device_id = $1', [w.ids.Z])).rows[0].n, 2);

  // List: any member; VIEW cannot see the alias, so its errors are left out for VIEW.
  one(await w.errors(ZOE, INSTALL_Z, [{ code: 'E_ALIAS', partition_key: `artist:${ART_ALIAS}` }]));
  const zl = await as(w.db, ZOE, 'SELECT * FROM public.client_errors_list($1)', [w.org]);
  assert.ok(zl.rows.some((x) => x.code === 'E_ALIAS'));
  const vl = await as(w.db, VIEW, 'SELECT * FROM public.client_errors_list($1)', [w.org]);
  assert.equal(vl.ok, true, vl.error);
  assert.ok(!vl.rows.some((x) => x.code === 'E_ALIAS'));
  assert.ok(vl.rows.some((x) => x.code === 'E_RELAY_OFFLINE'));
  refused(await as(w.db, OUT, 'SELECT * FROM public.client_errors_list($1)', [w.org]), /E_HEALTH_NOT_PERMITTED/);
});

test('diag bundles: owner flag gate, 512 KiB cap, newest 5 per device, owner/admin reads only', async () => {
  const w = await world();
  refused(await w.diag(ZOE, INSTALL_Z, { format: 1 }), /E_DIAG_NOT_ALLOWED/);
  one(await w.flags(OWNER, { diag_upload_allowed: true }));
  refused(await w.diag(OUT, INSTALL_OUT, { format: 1 }), /E_DIAG_NOT_PERMITTED/);
  refused(await w.diag(ZOE, INSTALL_OWNER, { format: 1 }), /E_DIAG_NOT_PERMITTED/);
  refused(await as(w.db, ZOE, 'SELECT public.diag_bundle_put($1,$2,$3::jsonb) AS r', [w.org, INSTALL_Z, '[1,2]']), /E_DIAG_BAD_ARGUMENT/);
  refused(await w.diag(ZOE, INSTALL_Z, { pad: 'x'.repeat(524288) }), /E_DIAG_TOO_LARGE/);
  const ids = [];
  for (let i = 0; i < 7; i += 1) ids.push(one(await w.diag(ZOE, INSTALL_Z, { format: 1, n: i })).id);
  assert.equal((await w.db.query('SELECT count(*)::int AS n FROM public.diag_bundles WHERE device_id = $1', [w.ids.Z])).rows[0].n, 5);
  // Reads: owner/admin only.
  refused(await as(w.db, ZOE, 'SELECT * FROM public.diag_bundle_list($1)', [w.org]), /E_DIAG_NOT_ADMIN/);
  refused(await as(w.db, ZOE, 'SELECT public.diag_bundle_get($1,$2) AS r', [w.org, ids[6]]), /E_DIAG_NOT_ADMIN/);
  const list = await as(w.db, OWNER, 'SELECT * FROM public.diag_bundle_list($1)', [w.org]);
  assert.deepEqual(list.rows.map((x) => x.id), ids.slice(2).reverse());
  assert.ok(list.rows.every((x) => !('body' in x)));
  const got = one(await as(w.db, OWNER, 'SELECT public.diag_bundle_get($1,$2) AS r', [w.org, ids[6]]));
  assert.deepEqual(got.body, { format: 1, n: 6 });
  refused(await as(w.db, OWNER, 'SELECT public.diag_bundle_get($1,$2) AS r', [w.org, ids[0]]), /E_DIAG_NOT_FOUND/);
  // Switching the flag off stops uploads again.
  one(await w.flags(OWNER, { diag_upload_allowed: false }));
  refused(await w.diag(ZOE, INSTALL_Z, { format: 1 }), /E_DIAG_NOT_ALLOWED/);
});

test('org sync flags: allow-listed keys and values, null removes, owner/admin set, members read', async () => {
  const w = await world();
  assert.deepEqual(one(await as(w.db, ZOE, 'SELECT public.org_sync_flags_get($1) AS r', [w.org])).flags, {});
  refused(await w.flags(ZOE, { publish_paused: true }), /E_FLAGS_NOT_ADMIN/);
  refused(await w.flags(OUT, { publish_paused: true }), /E_FLAGS_NOT_PERMITTED/);
  refused(await w.flags(OWNER, { publish_paused: true, rm_rf: true }), /E_FLAGS_UNKNOWN_KEY/);
  refused(await w.flags(OWNER, { publish_paused: 'yes' }), /E_FLAGS_BAD_ARGUMENT/);
  refused(await w.flags(OWNER, { verify_mode: 'strict' }), /E_FLAGS_BAD_ARGUMENT/);
  refused(await w.flags(OWNER, { min_app_version: '1.8.2-beta' }), /E_FLAGS_BAD_ARGUMENT/);
  refused(await w.flags(OWNER, { ring: { early_device_ids: [w.ids.Z], hold_hours: 24, extra: 1 } }), /E_FLAGS_UNKNOWN_KEY/);
  refused(await w.flags(OWNER, { ring: { hold_hours: 721 } }), /E_FLAGS_BAD_ARGUMENT/);
  refused(await w.flags(OWNER, { ring: { early_device_ids: ['11111111-1111-4111-8111-111111111111'] } }), /E_FLAGS_BAD_ARGUMENT/);
  refused(await w.flags(OWNER, { ring: { early_device_ids: [w.ids.Z, w.ids.Z] } }), /E_FLAGS_BAD_ARGUMENT/);
  refused(await as(w.db, OWNER, 'SELECT public.org_sync_flags_set($1,$2::jsonb) AS r', [w.org, '[]']), /E_FLAGS_BAD_ARGUMENT/);
  const set = one(await w.flags(OWNER, {
    publish_paused: true, receive_paused: false, service_capture_paused: false, auto_update_paused: true,
    diag_upload_allowed: false, verify_mode: 'warn', shrink_mode: 'enforce', min_app_version: '1.8.2',
    ring: { early_device_ids: [w.ids.Z], hold_hours: 24 },
  }));
  assert.equal(set.flags.verify_mode, 'warn');
  // Patch: only the named keys change; null removes.
  one(await w.flags(OWNER, { publish_paused: null, shrink_mode: 'warn' }));
  const got = one(await as(w.db, VIEW, 'SELECT public.org_sync_flags_get($1) AS r', [w.org]));
  assert.equal('publish_paused' in got.flags, false);
  assert.equal(got.flags.shrink_mode, 'warn');
  assert.equal(got.flags.auto_update_paused, true);
  assert.deepEqual(got.flags.ring, { early_device_ids: [w.ids.Z], hold_hours: 24 });
  const row = (await w.db.query('SELECT updated_by FROM public.org_sync_flags WHERE org_id = $1', [w.org])).rows[0];
  assert.equal(row.updated_by, OWNER);
  refused(await as(w.db, OUT, 'SELECT public.org_sync_flags_get($1) AS r', [w.org]), /E_FLAGS_NOT_PERMITTED/);
});

test('sync counts: own device, 600-row cap, 20 hour throttle unless forced, a report replaces the set', async () => {
  const w = await world();
  const row = (pk, extra = {}) => ({ partition_key: pk, role: 'reader', seq: 1, content_hash: sha(1), hold_at_apply: sha(2), hold_now: sha(2), counts: { posts: 3 }, ...extra });
  refused(await w.counts(OUT, INSTALL_OUT, [row('org')]), /E_XCHECK_NOT_PERMITTED/);
  refused(await w.counts(ZOE, INSTALL_V, [row('org')]), /E_XCHECK_NOT_PERMITTED/);
  const many = Array.from({ length: 601 }, () => row('org'));
  refused(await w.counts(ZOE, INSTALL_Z, many), /E_XCHECK_TOO_MANY/);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org', { content_hash: 'abc' })]), /E_XCHECK_BAD_ARGUMENT/);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org', { role: 'boss' })]), /E_XCHECK_BAD_ARGUMENT/);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org', { counts: { posts: 1.5 } })]), /E_XCHECK_BAD_ARGUMENT/);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org', { counts: { 'Drop Table': 1 } })]), /E_XCHECK_BAD_ARGUMENT/);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org', { value: 12345 })]), /E_XCHECK_BAD_ARGUMENT/);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org'), row('org')]), /E_XCHECK_BAD_ARGUMENT/);
  // 600 distinct partitions is the most one report may carry.
  const big = Array.from({ length: 600 }, (_, i) => row(`artist:${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`));
  assert.equal(one(await w.counts(ZOE, INSTALL_Z, big)).accepted, 600);
  refused(await w.counts(ZOE, INSTALL_Z, [row('org')]), /E_XCHECK_THROTTLED/);
  const r = one(await w.counts(ZOE, INSTALL_Z, [row('org'), row(`artist:${ART_MAX}`)], true));
  assert.equal(r.removed, 600);
  const left = (await w.db.query('SELECT partition_key FROM public.sync_counts WHERE device_id = $1 ORDER BY 1', [w.ids.Z])).rows.map((x) => x.partition_key);
  assert.deepEqual(left, [`artist:${ART_MAX}`, 'org']);
  // 20 hours later an unforced report is accepted.
  await w.db.query("UPDATE public.sync_counts SET computed_at = now() - interval '21 hours' WHERE device_id = $1", [w.ids.Z]);
  one(await w.counts(ZOE, INSTALL_Z, [row('org')]));
});

test('sync_crosscheck: one verdict per visible partition (match, behind, count/hash drift, local change, missing)', async () => {
  const w = await world();
  const K = `artist:${ART_DELIA}`;
  const r = (pk, role, seq, h, counts, extra = {}) => ({ partition_key: pk, role, seq, content_hash: sha(h), hold_at_apply: sha(900), hold_now: sha(900), counts, ...extra });
  // Owner device: base writer (evidence writer), reader of the service partitions.
  one(await w.counts(OWNER, INSTALL_OWNER, [
    r(K, 'writer', 3, 1, { posts: 10 }),
    r(`${K}:apple`, 'reader', 3, 1, { streams_rows: 2 }),
    r('org', 'writer', 2, 1, { artists: 5 }),
    r(`${K}:spotify`, 'reader', 1, 2, { streams_rows: 3 }),
    r(`${K}:amazon`, 'reader', 2, 3, { streams_rows: 2 }, { hold_at_apply: sha(901), hold_now: sha(902) }),
    r(`artist:${ART_MAX}`, 'writer', 1, 1, { posts: 1 }),
  ]));
  // Zoe: service writer, base reader.
  one(await w.counts(ZOE, INSTALL_Z, [
    r(K, 'reader', 3, 1, { posts: 10 }),
    r(`${K}:apple`, 'service_writer', 4, 1, { streams_rows: 2 }),
    r('org', 'reader', 2, 2, { artists: 4 }),
    r(`${K}:spotify`, 'service_writer', 1, 1, { streams_rows: 3 }),
    r(`${K}:amazon`, 'service_writer', 2, 1, { streams_rows: 1 }),
    r(`artist:${ART_MAX}`, 'reader', 1, 1, { posts: 1 }),
    r(`artist:${ART_ALIAS}`, 'reader', 1, 1, { posts: 1 }),
  ]));
  // Vic: reader everywhere he can see, but nothing for Elias yet.
  one(await w.counts(VIEW, INSTALL_V, [
    r(K, 'reader', 3, 1, { posts: 10 }),
    r(`${K}:apple`, 'reader', 4, 1, { streams_rows: 2 }),
    r('org', 'reader', 2, 1, { artists: 5 }),
    r(`${K}:spotify`, 'reader', 1, 1, { streams_rows: 3 }),
    r(`${K}:amazon`, 'reader', 2, 1, { streams_rows: 1 }),
  ]));

  const x = await w.xcheck(ZOE);
  const verdicts = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.verdict]));
  assert.deepEqual(verdicts, {
    [K]: 'match',
    [`${K}:apple`]: 'behind',
    'org': 'count_drift',
    [`${K}:spotify`]: 'hash_drift',
    [`${K}:amazon`]: 'local_change',
    [`artist:${ART_MAX}`]: 'missing',
    [`artist:${ART_ALIAS}`]: 'missing',
  });
  // Writer picks: the evidence writer's base report; the service writer's report.
  assert.equal(x[K].writer.device_id, w.ids.O);
  assert.equal(x[K].writer.role, 'writer');
  assert.equal(x[`${K}:apple`].writer.device_id, w.ids.Z);
  assert.equal(x[`${K}:apple`].writer.seq, 4);
  assert.equal(x[`artist:${ART_ALIAS}`].writer, null);
  // Per-reader verdicts; the worst wins.
  const rv = (pk) => Object.fromEntries(x[pk].readers.map((e) => [e.device_id, e.verdict]));
  assert.deepEqual(rv(`${K}:apple`), { [w.ids.O]: 'behind', [w.ids.V]: 'match' });
  assert.deepEqual(rv('org'), { [w.ids.Z]: 'count_drift', [w.ids.V]: 'match' });
  assert.deepEqual(rv(`${K}:spotify`), { [w.ids.O]: 'hash_drift', [w.ids.V]: 'match' });
  assert.deepEqual(rv(`${K}:amazon`), { [w.ids.O]: 'local_change', [w.ids.V]: 'match' });
  assert.deepEqual(rv(`artist:${ART_MAX}`), { [w.ids.Z]: 'match', [w.ids.V]: 'missing' });
  // The alias has no writer report; Vic cannot see it, so he is not listed as missing.
  assert.ok(!Object.keys(rv(`artist:${ART_ALIAS}`)).includes(w.ids.V));
  assert.equal(rv(`artist:${ART_ALIAS}`)[w.ids.Z], 'missing');
  // Counts travel; values never do (there is no value column).
  assert.deepEqual(x.org.writer.counts, { artists: 5 });

  // Vic does not see the alias partition at all.
  const vx = await w.xcheck(VIEW);
  assert.equal(`artist:${ART_ALIAS}` in vx, false);
  assert.equal(vx[K].verdict, 'match');
  refused(await as(w.db, OUT, 'SELECT * FROM public.sync_crosscheck($1)', [w.org]), /E_XCHECK_NOT_PERMITTED/);

  // Once Vic reports Elias (forced past nothing: 20 h later), Elias matches.
  await w.db.query("UPDATE public.sync_counts SET computed_at = now() - interval '21 hours' WHERE device_id = $1", [w.ids.V]);
  one(await w.counts(VIEW, INSTALL_V, [
    r(K, 'reader', 3, 1, { posts: 10 }), r(`artist:${ART_MAX}`, 'reader', 1, 1, { posts: 1 }),
  ]));
  assert.equal((await w.xcheck(ZOE))[`artist:${ART_MAX}`].verdict, 'match');
});

// The in-memory fake (tests/helpers/fake-edition-relay.js) answers the same
// rules, so client tests that never boot PGlite see the server's behaviour.
test('fake relay mirrors 0015: refusals by token, throttles, caps, flags, cross-check verdicts', async () => {
  const { createFakeEditionRelay } = require('./helpers/fake-edition-relay.js');
  const org = '77777777-7777-4777-8777-777777777777';
  const devices = {
    [INSTALL_OWNER]: { id: '88888888-0000-4000-8000-000000000001', publicKey: PK, writer: true },
    [INSTALL_Z]: { id: '88888888-0000-4000-8000-000000000002', publicKey: PK, writer: false },
    [INSTALL_V]: { id: '88888888-0000-4000-8000-000000000003', publicKey: PK, writer: false },
  };
  const relay = createFakeEditionRelay({ orgId: org, writerInstallId: INSTALL_OWNER, devices });
  const O = devices[INSTALL_OWNER].id; const Z = devices[INSTALL_Z].id; const V = devices[INSTALL_V].id;
  const rejects = async (p, re) => { await assert.rejects(p, (e) => { assert.match(e.message, re); return true; }); };

  await relay.rpc('device_health_report', { p_org_id: org, p_install_id: INSTALL_Z, p_report: { role: 'reader' } });
  await rejects(relay.rpc('device_health_report', { p_org_id: org, p_install_id: INSTALL_Z, p_report: { role: 'reader' } }), /E_HEALTH_THROTTLED/);
  assert.equal((await relay.rpc('device_health_report', { p_org_id: org, p_install_id: INSTALL_Z, p_report: { verify_failures: 1 } })).event, true);
  relay.clock += 11 * 60 * 1000;
  await relay.rpc('device_health_report', { p_org_id: org, p_install_id: INSTALL_Z, p_report: { app_version: '1.8.2' } });
  await rejects(relay.rpc('device_health_report', { p_org_id: org, p_install_id: 'nope', p_report: {} }), /E_HEALTH_NOT_PERMITTED/);
  await rejects(relay.rpc('device_health_report', { p_org_id: org, p_install_id: INSTALL_V, p_report: { note: 'x' } }), /E_HEALTH_BAD_ARGUMENT/);
  assert.equal((await relay.rpc('device_health_list', { p_org_id: org })).length, 1);

  for (let b = 0; b < 5; b += 1) {
    relay.clock += 1000;
    await relay.rpc('client_errors_report', { p_org_id: org, p_install_id: INSTALL_OWNER, p_errors: Array.from({ length: 50 }, (_, i) => ({ code: `E_CAP_${b}_${i}` })) });
  }
  const errs = await relay.rpc('client_errors_list', { p_org_id: org });
  assert.equal(errs.length, 200);
  assert.ok(!errs.some((e) => e.code.startsWith('E_CAP_0_')));

  await rejects(relay.rpc('diag_bundle_put', { p_org_id: org, p_install_id: INSTALL_Z, p_body: { format: 1 } }), /E_DIAG_NOT_ALLOWED/);
  relay.callerRole = 'manager';
  await rejects(relay.rpc('org_sync_flags_set', { p_org_id: org, p_flags: { diag_upload_allowed: true } }), /E_FLAGS_NOT_ADMIN/);
  await rejects(relay.rpc('diag_bundle_list', { p_org_id: org }), /E_DIAG_NOT_ADMIN/);
  relay.callerRole = 'owner';
  await rejects(relay.rpc('org_sync_flags_set', { p_org_id: org, p_flags: { nope: true } }), /E_FLAGS_UNKNOWN_KEY/);
  await relay.rpc('org_sync_flags_set', { p_org_id: org, p_flags: { diag_upload_allowed: true, ring: { early_device_ids: [Z], hold_hours: 24 } } });
  for (let i = 0; i < 7; i += 1) { relay.clock += 1000; await relay.rpc('diag_bundle_put', { p_org_id: org, p_install_id: INSTALL_Z, p_body: { n: i } }); }
  await rejects(relay.rpc('diag_bundle_put', { p_org_id: org, p_install_id: INSTALL_Z, p_body: { pad: 'x'.repeat(524288) } }), /E_DIAG_TOO_LARGE/);
  const bundles = await relay.rpc('diag_bundle_list', { p_org_id: org });
  assert.equal(bundles.length, 5);
  assert.deepEqual((await relay.rpc('diag_bundle_get', { p_org_id: org, p_id: bundles[0].id })).body, { n: 6 });

  // The same cross-check world as the SQL test (Delia partitions, org, Elias, alias).
  const K = `artist:${ART_DELIA}`;
  const r = (pk, role, seq, h, counts, extra = {}) => ({ partition_key: pk, role, seq, content_hash: sha(h), hold_at_apply: sha(900), hold_now: sha(900), counts, ...extra });
  await rejects(relay.rpc('sync_counts_report', { p_org_id: org, p_install_id: INSTALL_Z, p_rows: Array.from({ length: 601 }, () => r('org', 'reader', 1, 1, {})) }), /E_XCHECK_TOO_MANY/);
  await relay.rpc('sync_counts_report', { p_org_id: org, p_install_id: INSTALL_OWNER, p_rows: [
    r(K, 'writer', 3, 1, { posts: 10 }), r(`${K}:apple`, 'reader', 3, 1, { streams_rows: 2 }), r('org', 'writer', 2, 1, { artists: 5 }),
    r(`${K}:spotify`, 'reader', 1, 2, { streams_rows: 3 }),
    r(`${K}:amazon`, 'reader', 2, 3, { streams_rows: 2 }, { hold_at_apply: sha(901), hold_now: sha(902) }),
    r(`artist:${ART_MAX}`, 'writer', 1, 1, { posts: 1 }),
  ] });
  await relay.rpc('sync_counts_report', { p_org_id: org, p_install_id: INSTALL_Z, p_rows: [
    r(K, 'reader', 3, 1, { posts: 10 }), r(`${K}:apple`, 'service_writer', 4, 1, { streams_rows: 2 }), r('org', 'reader', 2, 2, { artists: 4 }),
    r(`${K}:spotify`, 'service_writer', 1, 1, { streams_rows: 3 }), r(`${K}:amazon`, 'service_writer', 2, 1, { streams_rows: 1 }),
    r(`artist:${ART_MAX}`, 'reader', 1, 1, { posts: 1 }), r(`artist:${ART_ALIAS}`, 'reader', 1, 1, { posts: 1 }),
  ] });
  await rejects(relay.rpc('sync_counts_report', { p_org_id: org, p_install_id: INSTALL_Z, p_rows: [] }), /E_XCHECK_THROTTLED/);
  await relay.rpc('sync_counts_report', { p_org_id: org, p_install_id: INSTALL_V, p_rows: [
    r(K, 'reader', 3, 1, { posts: 10 }), r(`${K}:apple`, 'reader', 4, 1, { streams_rows: 2 }), r('org', 'reader', 2, 1, { artists: 5 }),
    r(`${K}:spotify`, 'reader', 1, 1, { streams_rows: 3 }), r(`${K}:amazon`, 'reader', 2, 1, { streams_rows: 1 }),
  ] });
  const x = Object.fromEntries((await relay.rpc('sync_crosscheck', { p_org_id: org })).map((row) => [row.partition_key, row]));
  assert.deepEqual(Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.verdict])), {
    [K]: 'match', [`${K}:apple`]: 'behind', 'org': 'count_drift', [`${K}:spotify`]: 'hash_drift',
    [`${K}:amazon`]: 'local_change', [`artist:${ART_MAX}`]: 'missing', [`artist:${ART_ALIAS}`]: 'missing',
  });
  assert.equal(x[K].writer.device_id, O);
  assert.equal(x[`${K}:apple`].writer.device_id, Z);
  assert.deepEqual(Object.fromEntries(x[`artist:${ART_MAX}`].readers.map((e) => [e.device_id, e.verdict])), { [Z]: 'match', [V]: 'missing' });
  relay.notMember = true;
  await rejects(relay.rpc('sync_crosscheck', { p_org_id: org }), /E_XCHECK_NOT_PERMITTED/);
});
