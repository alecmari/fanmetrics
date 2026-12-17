'use strict';

// A team server for node tests: the REAL platform migrations 0001-0015 on an
// in-memory PGlite, and one edition-relay per Mac (electron/v2/sync/edition-relay.js
// interface) that answers every relay.rpc as the AUTHENTICATED user of that Mac
// (request.jwt.claims sub), and relay.storage.* against an in-memory object store
// that honours the migrations' own storage.objects policies (the row is written
// and read as that user; the bytes live in a Map beside it).
//
//   const server = await createPgliteServer({ users: [{ id, email, name }] });
//   const org = await server.bootstrapOrg(OWNER_ID, 'Org');
//   await server.enroll(OWNER_ID, INSTALL_OWNER, publicKey);     // -> device id
//   await server.admit(ZOE_ID, 'manager', INSTALL_Z, publicKey);
//   const relay = server.relayFor({ userId: ZOE_ID, installId: INSTALL_Z });
//   await relay.rpc('edition_heads_since_v2', { p_org_id: org, p_since: null });
//
// Every call is serialised (PGlite is one connection: the role and claims of one
// call must never leak into another). Refusals throw like the live adapter:
// E_EDITION_* / E_IDENTITY_* / E_DEVICE_* tokens become err.code; any other
// server refusal is E_RELAY_HTTP with the server's message (and its E_LEASE_* /
// E_SERVICE_* / E_BUNDLE_* / E_HEALTH_* / E_DIAG_* / E_XCHECK_* / E_FLAGS_* token in
// the text, which callers lift themselves).
// A storage object the caller may not see is E_RELAY_NOT_FOUND (status 404).
//
// Test seams: server.failNext(name, err) makes the next rpc `name` throw once
// (a lost reply is { after: true }: the call RUNS, then the reply is lost);
// server.hideObject(path) / unhideObject(path) make an uploaded object briefly
// unavailable (a bundle whose objects are not all downloadable yet).
// failNext(name, { times: n }) fails the next n calls (Infinity: until
// stopFailing(name)). holdBack(name) captures the NEXT call `name` WITHOUT
// running it and answers the caller E_RELAY_TIMEOUT at once (a request still
// on the wire); the handle's land() runs it later, as its caller, and resolves
// { ok, value } | { ok: false, error } (the late request reaching the server).

const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const H = require('./pglite-replay.js');
const { relayError, serverCodeOf } = require('../../electron/v2/sync/edition-relay');

const STREAM = [
  '0001_team_platform_foundation.sql', '0002_tenant_integrity_invitations.sql',
  '0003_grants_policies_role_enforcement.sql', '0004_sync_envelope_observations.sql',
  '0005_ingest_receipts_push.sql', '0006_inapp_identity.sql',
  '0007_sync_identity_status_and_closure.sql', '0008_team_invitation_lifecycle.sql',
  '0009_member_revoke_row_count_fix.sql', '0010_editions.sql', '0011_editions_fixes.sql',
  '0012_capture_leases.sql', '0013_service_editions.sql', '0014_structural_changes.sql',
  '0015_sync_safety.sql',
];

// The staging allowlist seed admits this owner (0006); tests use it as the owner.
const SEED_OWNER = '00000000-0000-4000-8000-00000000a11c';

const STORAGE_STUB = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, UNIQUE(bucket_id,name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT ALL ON storage.objects TO anon, authenticated;
`;

const IDENT = /^[a-z_][a-z0-9_]*$/;

async function createPgliteServer({ users = [], stream = STREAM } = {}) {
  // timestamptz as PostgREST hands it over: the server's own text (microseconds
  // kept), so a cursor sent back as p_since compares exactly.
  const db = await PGlite.create({ extensions: { pgcrypto }, parsers: { 1184: (v) => v, 1114: (v) => v } });
  await db.exec("SET TimeZone = 'UTC'");
  await db.exec('CREATE SCHEMA IF NOT EXISTS auth; CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);');
  await db.exec(H.SUPABASE_ROLE_STUB);
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;');
  const all = [{ id: SEED_OWNER, email: 'owner@example.invalid', name: 'Alec' }, ...users.filter((u) => u.id !== SEED_OWNER)];
  for (const u of all) await db.query('INSERT INTO auth.users (id,email,email_confirmed_at) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING', [u.id, u.email || `${u.id.slice(0, 8)}@example.invalid`]);
  await db.exec(STORAGE_STUB);
  for (const f of stream) {
    await db.exec(H.readPlatformMigration(f));
    if (f === '0002_tenant_integrity_invitations.sql') await db.exec(H.SUPABASE_DEFAULT_GRANTS);
    if (f === '0006_inapp_identity.sql') {
      await db.exec(fs.readFileSync(path.join(H.REPO_ROOT, 'supabase/provisioning/staging-owner-allowlist-seed.sql'), 'utf8'));
    }
  }

  // ---- one call at a time ----------------------------------------------------
  let chain = Promise.resolve();
  function serial(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function asUser(userId, fn) {
    await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', JSON.stringify({ sub: userId, role: 'authenticated' })]);
    await db.exec('SET ROLE authenticated');
    try {
      return await fn();
    } finally {
      await db.exec('RESET ROLE');
      await db.query('SELECT set_config($1,$2,false)', ['request.jwt.claims', '']);
      await db.query("SELECT set_config('app.install_id','',false)");
    }
  }

  /** Raw SQL as a user -> rows (throws the server error). */
  function sqlAs(userId, sql, params = []) {
    return serial(() => asUser(userId, async () => (await db.query(sql, params)).rows));
  }
  /** Raw SQL as the superuser (fixtures only) -> rows. */
  function sql(text, params = []) {
    return serial(async () => (await db.query(text, params)).rows);
  }

  // ---- rpc ---------------------------------------------------------------------
  const sigCache = new Map();
  async function signature(name) {
    if (sigCache.has(name)) return sigCache.get(name);
    const r = await db.query(`SELECT p.proretset, pg_catalog.format_type(p.prorettype, NULL) AS ret,
        p.proargnames AS names, p.proargmodes AS modes,
        ARRAY(SELECT pg_catalog.format_type(t, NULL) FROM unnest(p.proargtypes) AS t) AS types
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = $1`, [name]);
    if (!r.rows.length) {
      const e = relayError('E_RELAY_HTTP', `PGRST202: could not find the function public.${name}`, { status: 404 });
      throw e;
    }
    if (r.rows.length > 1) throw new Error(`pglite-relay: public.${name} is overloaded`);
    const row = r.rows[0];
    const modes = row.modes || [];
    const inNames = [];
    (row.names || []).forEach((n, i) => { if (!modes[i] || modes[i] === 'i' || modes[i] === 'b') inNames.push(n); });
    const out = { setof: row.proretset, ret: row.ret, args: inNames.map((n, i) => ({ name: n, type: row.types[i] })) };
    sigCache.set(name, out);
    return out;
  }

  function toParam(value, type) {
    if (value === undefined || value === null) return { expr: 'NULL', value: undefined };
    if (/\[\]$/.test(type)) {
      return { expr: (i) => `ARRAY(SELECT pg_catalog.jsonb_array_elements_text($${i}::jsonb))::${type}`, value: JSON.stringify(value) };
    }
    if (type === 'jsonb' || type === 'json') return { expr: (i) => `$${i}::${type}`, value: typeof value === 'string' ? value : JSON.stringify(value) };
    return { expr: (i) => `$${i}::${type}`, value: typeof value === 'object' ? JSON.stringify(value) : String(value) };
  }

  const fails = new Map();
  function failNext(name, err = {}) { fails.set(name, { ...err, left: Number.isFinite(err.times) || err.times === Infinity ? err.times : 1 }); }
  function stopFailing(name) { fails.delete(name); }
  function spend(name, fail) {
    fail.left -= 1;
    if (!(fail.left > 0)) fails.delete(name);
  }
  const holds = new Map(); // name -> { resolve } waiting for the call
  function holdBack(name) {
    let captured;
    const got = new Promise((resolve) => { captured = resolve; });
    holds.set(name, { capture: captured });
    return {
      captured: () => got.then(() => true),
      land: async () => {
        const run = await got;
        try { return { ok: true, value: await run() }; } catch (error) { return { ok: false, error }; }
      },
    };
  }

  function toRelayError(e) {
    const msg = String((e && e.message) || e);
    const code = serverCodeOf(msg);
    if (code) return relayError(code, msg, { status: 400 });
    return relayError('E_RELAY_HTTP', `relay answered HTTP 400: ${msg}`, { status: 400 });
  }

  function rpcAs(userId, name, params = {}) {
    if (!IDENT.test(String(name))) return Promise.reject(new Error(`pglite-relay: bad rpc name ${name}`));
    const hold = holds.get(name);
    if (hold) {
      holds.delete(name);
      hold.capture(() => execute(userId, name, params));
      return Promise.reject(relayError('E_RELAY_TIMEOUT', 'no answer in time (test: request held back)'));
    }
    const fail = fails.get(name);
    if (fail && !fail.after) {
      spend(name, fail);
      return Promise.reject(relayError(fail.code || 'E_RELAY_OFFLINE', fail.message || 'relay unreachable (test)'));
    }
    return execute(userId, name, params).then((out) => {
      if (fail && fail.after) {
        spend(name, fail);
        throw relayError(fail.code || 'E_RELAY_OFFLINE', fail.message || 'reply lost (test)');
      }
      return out;
    });
  }

  function execute(userId, name, params = {}) {
    return serial(async () => {
      const sig = await signature(name);
      const given = params && typeof params === 'object' ? params : {};
      for (const k of Object.keys(given)) {
        if (!sig.args.some((a) => a.name === k)) throw relayError('E_RELAY_HTTP', `PGRST202: public.${name} has no argument ${k}`, { status: 404 });
      }
      const parts = [];
      const values = [];
      for (const a of sig.args) {
        if (!Object.hasOwn(given, a.name)) continue;
        const p = toParam(given[a.name], a.type);
        if (p.value === undefined) { parts.push(`${a.name} => NULL::${a.type}`); continue; }
        values.push(p.value);
        parts.push(`${a.name} => ${p.expr(values.length)}`);
      }
      const call = `public.${name}(${parts.join(', ')})`;
      const text = sig.setof ? `SELECT * FROM ${call}` : `SELECT ${call} AS r`;
      let rows;
      try {
        rows = await asUser(userId, async () => (await db.query(text, values)).rows);
      } catch (e) {
        throw toRelayError(e);
      }
      return sig.setof ? rows.map(plain) : plain(rows[0] ? rows[0].r : null);
    });
  }

  // timestamps and bigints the way PostgREST hands them over (JSON).
  function plain(v) {
    if (v == null) return v;
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'bigint') return Number(v);
    if (Array.isArray(v)) return v.map(plain);
    if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = plain(x); return o; }
    return v;
  }

  // ---- storage -------------------------------------------------------------------
  const objects = new Map(); // `${bucket}/${name}` -> Buffer
  const hidden = new Set();
  const key = (b, n) => `${b}/${n}`;

  function storageFor(userId) {
    return Object.freeze({
      upload: (bucket, name, bytes, { upsert = true } = {}) => serial(() => asUser(userId, async () => {
        try {
          const exists = (await db.query('SELECT 1 FROM storage.objects WHERE bucket_id = $1 AND name = $2', [bucket, name])).rows.length > 0;
          if (exists && !upsert) throw new Error('The resource already exists (409)');
          if (exists) await db.query('UPDATE storage.objects SET owner = $3 WHERE bucket_id = $1 AND name = $2', [bucket, name, userId]);
          else await db.query('INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, $3)', [bucket, name, userId]);
          const n = (await db.query('SELECT 1 FROM storage.objects WHERE bucket_id = $1 AND name = $2', [bucket, name])).rows.length;
          if (exists && !n) throw new Error('new row violates row-level security policy');
        } catch (e) {
          throw relayError('E_RELAY_HTTP', `relay answered HTTP 403: ${e.message}`, { status: 403 });
        }
        objects.set(key(bucket, name), Buffer.from(bytes));
        return { Key: key(bucket, name) };
      })),
      download: (bucket, name) => serial(() => asUser(userId, async () => {
        const seen = (await db.query('SELECT 1 FROM storage.objects WHERE bucket_id = $1 AND name = $2', [bucket, name])).rows.length > 0;
        const bytes = objects.get(key(bucket, name));
        if (!seen || !bytes || hidden.has(name)) throw relayError('E_RELAY_NOT_FOUND', 'not found', { status: 404 });
        return Buffer.from(bytes);
      })),
      list: (bucket, prefix) => serial(() => asUser(userId, async () => {
        const p = String(prefix).replace(/\/+$/, '');
        const rows = (await db.query('SELECT name FROM storage.objects WHERE bucket_id = $1 AND name LIKE $2 ORDER BY name', [bucket, `${p}/%`])).rows;
        return rows.map((r) => ({ name: r.name.slice(p.length + 1) })).filter((r) => !r.name.includes('/'));
      })),
      remove: (bucket, names) => serial(() => asUser(userId, async () => {
        const out = [];
        for (const n of names || []) {
          const r = (await db.query('DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2 RETURNING name', [bucket, n])).rows;
          if (r.length) { objects.delete(key(bucket, n)); out.push({ name: n }); }
        }
        return out;
      })),
    });
  }

  function relayFor({ userId, installId = null } = {}) {
    if (!userId) throw new Error('pglite-relay: userId is required');
    return Object.freeze({
      userId,
      installId,
      rpc: (name, params) => rpcAs(userId, name, params),
      storage: storageFor(userId),
    });
  }

  // ---- fixtures ------------------------------------------------------------------
  let orgId = null;
  const one = (rows) => rows[0] && rows[0].r;
  async function bootstrapOrg(ownerId = SEED_OWNER, name = 'Org') {
    orgId = one(await sqlAs(ownerId, 'SELECT public.org_bootstrap($1,$2) AS r', [name, null])).org_id;
    return orgId;
  }
  async function enroll(userId, installId, publicKey, label = null) {
    const r = one(await sqlAs(userId, 'SELECT public.device_enroll($1,$2,$3,NULL,NULL,$4) AS r', [orgId, installId, label || `Mac of ${userId.slice(0, 4)}`, publicKey]));
    const rows = await sql('SELECT id FROM public.devices WHERE org_id = $1 AND install_id = $2', [orgId, installId]);
    return { result: r, deviceId: rows[0] ? rows[0].id : null };
  }
  async function admit(ownerId, userId, email, role, installId, publicKey) {
    const inv = one(await sqlAs(ownerId, 'SELECT public.invitation_issue($1,$2,$3::public.org_role,$4::interval) AS r', [orgId, email, role, '7 days']));
    one(await sqlAs(userId, 'SELECT public.invitation_accept($1) AS r', [inv.token]));
    return enroll(userId, installId, publicKey);
  }
  async function profile(userId, displayName) {
    await sql('INSERT INTO public.profiles (user_id, display_name) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name', [userId, displayName]);
  }
  /** Hide an artist from a member (artist_access 'restrict'). */
  async function restrict(userId, artistId) {
    await sql("INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES ($1,$2,$3,'restrict')", [orgId, userId, artistId]);
  }

  return {
    db,
    SEED_OWNER,
    get orgId() { return orgId; },
    relayFor,
    sql,
    sqlAs,
    failNext,
    stopFailing,
    holdBack,
    hideObject: (name) => hidden.add(name),
    unhideObject: (name) => hidden.delete(name),
    objectNames: () => [...objects.keys()],
    bootstrapOrg,
    enroll,
    admit,
    profile,
    restrict,
    // r10: close() waits for every queued call (the same serial queue): closing
    // PGlite under a query still in flight left its wasm loop spinning at 100% CPU.
    close: () => serial(() => db.close()),
  };
}

module.exports = { createPgliteServer, SEED_OWNER, STREAM };
