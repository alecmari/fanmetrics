-- ===========================================================================
-- 0012 capture leases -- CHECKS (self-contained, ONE transaction, ROLLED BACK)
--
-- Run on sa-STAGING only, after 0012_capture_leases.sql is applied, as the SQL
-- editor / postgres role (e.g. Supabase MCP execute_sql). NEVER on sa-prod:
-- although everything is rolled back, part B inserts into auth.users.
--
-- SAFETY: the whole file is ONE transaction that ends in ROLLBACK; nothing is
-- ever committed. Part A (S-checks) only READS the catalog and calls pure
-- (IMMUTABLE) helpers. Part B (C-checks) seeds a throwaway org with its own
-- uuids (prefix 12/22/32/42/52), calls the RPCs as `authenticated`, and is
-- discarded by the final ROLLBACK. lock_timeout / statement_timeout are set
-- LOCAL so the script can never queue behind, or hold up, live traffic.
-- Same conventions as 0010/0011: identity switched with
--     SELECT set_config('request.jwt.claims', '{"sub":"<uuid>"}', true);
--     SET LOCAL ROLE authenticated;
-- and back with RESET ROLE for seeding / time travel. Every check is a DO
-- block that RAISEs 'Snn FAIL: ...' / 'Cnn FAIL: ...', so the first failure
-- aborts the transaction with a message naming the check. Success = the final
-- SELECT returns '0012 CHECKS PASSED'. On a FAILURE the session is left in an
-- aborted transaction: issue ROLLBACK before anything else.
--
-- Elapsed time is simulated by backdating the lease row's timestamps as
-- postgres (now() is constant inside one transaction).
--
-- Replayed locally on PGlite (tests/platform-migration-checks-chain.test.js):
-- passes on 0001-0012 and 0001-0014; refuses (S01) on 0001-0011.
--
-- World: ORG owner O (device W = evidence writer), manager M (device MW),
--        viewer V (device VW); artist ART1.
-- ===========================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- PART A -- structure (catalog reads + pure helpers only)
-- ---------------------------------------------------------------------------

-- S01. both tables exist, RLS on, no policy, no client privilege.
DO $$
BEGIN
  IF to_regclass('public.capture_leases') IS NULL OR to_regclass('public.capture_lease_log') IS NULL THEN
    RAISE EXCEPTION 'S01 FAIL: capture_leases / capture_lease_log absent (is 0012 applied?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
             WHERE c.oid IN ('public.capture_leases'::regclass, 'public.capture_lease_log'::regclass)
               AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'S01 FAIL: RLS is not enabled on both lease tables';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
             WHERE p.schemaname = 'public' AND p.tablename IN ('capture_leases', 'capture_lease_log')) THEN
    RAISE EXCEPTION 'S01 FAIL: a lease table carries an RLS policy (must be RPC-only)';
  END IF;
  IF has_table_privilege('authenticated', 'public.capture_leases', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.capture_leases', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated', 'public.capture_lease_log', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.capture_lease_log', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'S01 FAIL: a client role holds a privilege on a lease table';
  END IF;
END
$$;

-- S02. columns and the service / state / kind / end_reason domains.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(x.col, ', ') INTO missing
  FROM unnest(ARRAY['org_id', 'service', 'fence', 'lease_id', 'kind', 'state', 'holder_device_id',
                    'holder_user_id', 'artist_id', 'acquired_at', 'last_beat_at', 'hard_expires_at',
                    'committed_seqs']) AS x(col)
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
                    WHERE c.table_schema = 'public' AND c.table_name = 'capture_leases' AND c.column_name = x.col);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'S02 FAIL: capture_leases lacks %', missing; END IF;
  SELECT string_agg(x.col, ', ') INTO missing
  FROM unnest(ARRAY['id', 'org_id', 'service', 'lease_id', 'fence', 'kind', 'holder_device_id',
                    'holder_user_id', 'artist_id', 'acquired_at', 'ended_at', 'end_reason',
                    'committed_seqs', 'ended_by']) AS x(col)
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
                    WHERE c.table_schema = 'public' AND c.table_name = 'capture_lease_log' AND c.column_name = x.col);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'S02 FAIL: capture_lease_log lacks %', missing; END IF;
  -- PRIMARY KEY (org_id, service): one lock per SERVICE per org, never per artist.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.capture_leases'::regclass AND k.contype = 'p'
                   AND pg_catalog.pg_get_constraintdef(k.oid) = 'PRIMARY KEY (org_id, service)') THEN
    RAISE EXCEPTION 'S02 FAIL: capture_leases primary key is not (org_id, service)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.capture_leases'::regclass AND k.contype = 'c'
                   AND pg_catalog.pg_get_constraintdef(k.oid) LIKE '%spotify%apple%amazon%pandora%pitches%') THEN
    RAISE EXCEPTION 'S02 FAIL: the capture_leases service check does not name the five services';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.capture_leases'::regclass AND k.contype = 'c'
                   AND pg_catalog.pg_get_constraintdef(k.oid) LIKE '%capture%seed%reorganise%') THEN
    RAISE EXCEPTION 'S02 FAIL: the capture_leases kind check does not admit capture, seed and reorganise';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.capture_leases'::regclass
                   AND k.conname = 'capture_leases_live_shape') THEN
    RAISE EXCEPTION 'S02 FAIL: constraint capture_leases_live_shape is absent';
  END IF;
END
$$;

-- S03. triggers: the log guard, both revocation triggers, and 0011's demotion trigger.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(x.rel || '.' || x.tg, ', ') INTO missing
  FROM (VALUES ('public.capture_lease_log', 'capture_lease_log_guard'),
               ('public.org_members', 'org_members_lease_revocation'),
               ('public.devices', 'devices_lease_revocation'),
               ('public.org_members', 'org_members_writer_demotion')) AS x(rel, tg)
  WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                    WHERE t.tgrelid = x.rel::regclass AND t.tgname = x.tg AND NOT t.tgisinternal AND t.tgenabled <> 'D');
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'S03 FAIL: trigger(s) absent or disabled: %', missing; END IF;
END
$$;

-- S04. RPCs: SECURITY DEFINER, search_path pinned empty, authenticated may
-- EXECUTE, anon may not. Internal helpers: no client EXECUTE.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.capture_lease_acquire(uuid,uuid,text,uuid,text)',
    'public.capture_lease_heartbeat(uuid,uuid,uuid,bigint)',
    'public.capture_lease_release(uuid,uuid,uuid,text)',
    'public.capture_lease_force_expire(uuid,text,uuid)',
    'public.capture_leases_status(uuid)'
  ] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'S04 FAIL: % is absent', f; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                   WHERE p.oid = to_regprocedure(f) AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'S04 FAIL: % is not SECURITY DEFINER with an empty search_path', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'S04 FAIL: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'sync_authz.capture_lease_log_guard()',
    'sync_authz.is_streaming_role(public.org_role)',
    'sync_authz.user_can_capture_streaming(uuid,uuid)',
    'sync_authz.user_can_see_artist(uuid,uuid,uuid)',
    'sync_authz.can_capture_streaming(uuid)',
    'sync_authz.capture_caller_device(uuid)',
    'sync_authz.capture_lease_dead_reason(text,uuid,timestamptz,timestamptz,timestamptz)',
    'sync_authz.capture_lease_died_at(text,timestamptz,timestamptz,timestamptz)',
    'sync_authz.capture_lease_close(uuid,text,text,timestamptz,uuid)',
    'sync_authz.capture_lease_commit_check(uuid,text,uuid,uuid,bigint,uuid)',
    'sync_authz.capture_lease_record_commit(uuid,text,uuid,bigint)',
    'sync_authz.org_members_lease_revocation()',
    'sync_authz.devices_lease_revocation()'
  ] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'S04 FAIL: helper % is absent', f; END IF;
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'S04 FAIL: internal helper % is executable by a client role', f;
    END IF;
  END LOOP;
END
$$;

-- S05. is_streaming_role: exactly owner, admin, manager. Viewer and artist
-- (and any role added to the enum later) are excluded; NULL is false.
DO $$
DECLARE r text;
BEGIN
  FOR r IN SELECT e.enumlabel FROM pg_catalog.pg_enum e
           WHERE e.enumtypid = 'public.org_role'::regtype LOOP
    IF sync_authz.is_streaming_role(r::public.org_role) IS DISTINCT FROM (r IN ('owner', 'admin', 'manager')) THEN
      RAISE EXCEPTION 'S05 FAIL: is_streaming_role(%) = %', r, sync_authz.is_streaming_role(r::public.org_role);
    END IF;
  END LOOP;
  IF sync_authz.is_streaming_role('viewer') OR sync_authz.is_streaming_role('artist') THEN
    RAISE EXCEPTION 'S05 FAIL: viewer or artist counts as a streaming role';
  END IF;
  IF sync_authz.is_streaming_role(NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'S05 FAIL: is_streaming_role(NULL) is not false';
  END IF;
END
$$;

-- S06. liveness rule (pure): 5 min without a beat, 45 min hard cap, vanished
-- holder device = revoked, non-live states report themselves.
DO $$
DECLARE
  t  timestamptz := '2026-01-01 12:00:00+00';
  dv uuid := '52000000-0000-4000-8000-0000000000ff';
BEGIN
  IF sync_authz.capture_lease_dead_reason('live', dv, t - interval '4 minutes 59 seconds', t + interval '10 minutes', t) IS NOT NULL THEN
    RAISE EXCEPTION 'S06 FAIL: a lease beaten 4:59 ago is not live';
  END IF;
  IF sync_authz.capture_lease_dead_reason('live', dv, t - interval '5 minutes', t + interval '10 minutes', t) IS DISTINCT FROM 'no_heartbeat' THEN
    RAISE EXCEPTION 'S06 FAIL: a lease beaten 5:00 ago is not no_heartbeat';
  END IF;
  IF sync_authz.capture_lease_dead_reason('live', dv, t - interval '1 minute', t, t) IS DISTINCT FROM 'hard_cap' THEN
    RAISE EXCEPTION 'S06 FAIL: a lease at its hard expiry is not hard_cap';
  END IF;
  IF sync_authz.capture_lease_dead_reason('live', NULL, t, t + interval '10 minutes', t) IS DISTINCT FROM 'revoked' THEN
    RAISE EXCEPTION 'S06 FAIL: a lease whose holder device vanished is not revoked';
  END IF;
  IF sync_authz.capture_lease_dead_reason('released', dv, t, t + interval '10 minutes', t) IS DISTINCT FROM 'released'
     OR sync_authz.capture_lease_dead_reason(NULL, dv, t, t + interval '10 minutes', t) IS DISTINCT FROM 'idle' THEN
    RAISE EXCEPTION 'S06 FAIL: non-live states do not report themselves';
  END IF;
  IF sync_authz.capture_lease_died_at('no_heartbeat', t, t + interval '45 minutes', t + interval '1 hour') <> t + interval '5 minutes'
     OR sync_authz.capture_lease_died_at('hard_cap', t, t + interval '45 minutes', t + interval '1 hour') <> t + interval '45 minutes' THEN
    RAISE EXCEPTION 'S06 FAIL: died_at does not date the death at the deadline';
  END IF;
END
$$;

-- S07. the timing constants in the deployed bodies: 45 min hard expiry set by
-- acquire, 40 min heartbeat cap, 5 min liveness window.
DO $$
BEGIN
  IF (SELECT p.prosrc FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.capture_lease_acquire(uuid,uuid,text,uuid,text)'))
     NOT LIKE '%hard_expires_at = v_now + interval ''45 minutes''%' THEN
    RAISE EXCEPTION 'S07 FAIL: capture_lease_acquire does not set hard_expires_at = now + 45 minutes';
  END IF;
  IF (SELECT p.prosrc FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.capture_lease_heartbeat(uuid,uuid,uuid,bigint)'))
     NOT LIKE '%acquired_at + interval ''40 minutes''%' THEN
    RAISE EXCEPTION 'S07 FAIL: capture_lease_heartbeat does not stop at acquired_at + 40 minutes';
  END IF;
  IF (SELECT p.prosrc FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('sync_authz.capture_lease_dead_reason(text,uuid,timestamptz,timestamptz,timestamptz)'))
     NOT LIKE '%interval ''5 minutes''%' THEN
    RAISE EXCEPTION 'S07 FAIL: capture_lease_dead_reason does not use the 5 minute window';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- PART B -- behaviour on a throwaway org (rolled back with everything else)
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, email_confirmed_at, aud, role) VALUES
  ('12000000-0000-4000-8000-000000000001', 'o-0012@example.invalid', now(), 'authenticated', 'authenticated'),
  ('12000000-0000-4000-8000-000000000002', 'm-0012@example.invalid', now(), 'authenticated', 'authenticated'),
  ('12000000-0000-4000-8000-000000000003', 'v-0012@example.invalid', now(), 'authenticated', 'authenticated');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('22000000-0000-4000-8000-000000000001', '0012 check org', '12000000-0000-4000-8000-000000000001');
INSERT INTO public.licenses (org_id) VALUES ('22000000-0000-4000-8000-000000000001');
INSERT INTO public.org_members (org_id, user_id, role, status, joined_at) VALUES
  ('22000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000001', 'owner',   'active', now()),
  ('22000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000002', 'manager', 'active', now()),
  ('22000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000003', 'viewer',  'active', now());
INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('22000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000001'),
  ('22000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000002'),
  ('22000000-0000-4000-8000-000000000001', '12000000-0000-4000-8000-000000000003');
INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('32000000-0000-4000-8000-000000000001', '22000000-0000-4000-8000-000000000001', '0012 Artist 1');

SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000001"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('52000000-0000-4000-8000-000000000001', '22000000-0000-4000-8000-000000000001',
   '12000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001', 'pk-W', 'W writer', now());
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label) VALUES
  ('52000000-0000-4000-8000-000000000002', '22000000-0000-4000-8000-000000000001',
   '12000000-0000-4000-8000-000000000002', '42000000-0000-4000-8000-000000000002', 'pk-MW', 'MW manager'),
  ('52000000-0000-4000-8000-000000000003', '22000000-0000-4000-8000-000000000001',
   '12000000-0000-4000-8000-000000000003', '42000000-0000-4000-8000-000000000003', 'pk-VW', 'VW viewer');

-- C01. the owner takes spotify: fence 1, hard expiry = acquired + 45 min,
-- cap = acquired + 40 min. A second acquire (another member, or the same
-- device) is E_LEASE_HELD: one live lease per service per org.
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                    'spotify', '32000000-0000-4000-8000-000000000001', 'capture');
  IF (r ->> 'fence')::bigint <> 1 THEN RAISE EXCEPTION 'C01 FAIL: first fence is %, expected 1', r ->> 'fence'; END IF;
  PERFORM set_config('check0012.l1', r ->> 'lease_id', true);
  IF (r ->> 'hard_expires_at')::timestamptz - (r ->> 'acquired_at')::timestamptz <> interval '45 minutes' THEN
    RAISE EXCEPTION 'C01 FAIL: hard expiry is not acquired + 45 minutes (%)', r;
  END IF;
  IF (r ->> 'cap_at')::timestamptz - (r ->> 'acquired_at')::timestamptz <> interval '40 minutes' THEN
    RAISE EXCEPTION 'C01 FAIL: cap is not acquired + 40 minutes (%)', r;
  END IF;
  BEGIN
    PERFORM public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                         'spotify', NULL, 'capture');
    RAISE EXCEPTION 'C01 FAIL: the holder device re-acquired its own live lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_HELD%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
END
$$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                         'spotify', NULL, 'capture');
    RAISE EXCEPTION 'C01 FAIL: a second live spotify lease was granted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_HELD%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C03 (part). the manager's device beating the owner's live lease: E_LEASE_NOT_HOLDER.
  BEGIN
    PERFORM public.capture_lease_heartbeat('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                           current_setting('check0012.l1')::uuid, 1);
    RAISE EXCEPTION 'C03 FAIL: a foreign device beat the owner''s lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_NOT_HOLDER%' THEN RAISE EXCEPTION 'C03 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- the manager is neither holder nor admin: the status hides the lease_id.
  IF (SELECT s.lease_id FROM public.capture_leases_status('22000000-0000-4000-8000-000000000001') s
      WHERE s.service = 'spotify') IS NOT NULL THEN
    RAISE EXCEPTION 'C03 FAIL: the status showed the owner''s lease_id to a manager';
  END IF;
END
$$;

-- C02. the viewer: no lease on any service (is_streaming_role excludes
-- viewer), but the status board is readable (one row per service).
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000003"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE n integer;
BEGIN
  BEGIN
    PERFORM public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000003',
                                         'apple', NULL, 'capture');
    RAISE EXCEPTION 'C02 FAIL: a viewer acquired a streaming lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  SELECT count(*) INTO n FROM public.capture_leases_status('22000000-0000-4000-8000-000000000001');
  IF n <> 5 THEN RAISE EXCEPTION 'C02 FAIL: the viewer''s status shows % services, expected 5', n; END IF;
  IF EXISTS (SELECT 1 FROM public.capture_leases_status('22000000-0000-4000-8000-000000000001') s
             WHERE s.service = 'spotify' AND (NOT s.held OR s.lease_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'C02 FAIL: the viewer does not see spotify held, or sees its lease_id';
  END IF;
  -- C10 (part). no client reads the lease tables directly.
  BEGIN
    PERFORM 1 FROM public.capture_leases;
    RAISE EXCEPTION 'C10 FAIL: authenticated can SELECT capture_leases';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM public.capture_lease_log;
    RAISE EXCEPTION 'C10 FAIL: authenticated can SELECT capture_lease_log';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

-- C03. the holder beats; last_beat_at moves on the server clock.
RESET ROLE;
UPDATE public.capture_leases SET last_beat_at = now() - interval '2 minutes'
 WHERE org_id = '22000000-0000-4000-8000-000000000001' AND service = 'spotify';
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb; l uuid;
BEGIN
  SELECT s.lease_id INTO l FROM public.capture_leases_status('22000000-0000-4000-8000-000000000001') s WHERE s.service = 'spotify';
  IF l IS DISTINCT FROM current_setting('check0012.l1')::uuid THEN RAISE EXCEPTION 'C03 FAIL: the holder''s status does not show its lease_id'; END IF;
  r := public.capture_lease_heartbeat('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001', l, 1);
  IF (r ->> 'last_beat_at')::timestamptz <> now() THEN RAISE EXCEPTION 'C03 FAIL: heartbeat did not move last_beat_at to now (%)', r; END IF;
END
$$;

-- C04. lazy expiry: 5 min without a beat frees the lease; the next acquire
-- closes it into the log as no_heartbeat and bumps the fence by exactly one;
-- the old holder is then E_LEASE_LOST.
RESET ROLE;
UPDATE public.capture_leases SET last_beat_at = now() - interval '5 minutes 1 second'
 WHERE org_id = '22000000-0000-4000-8000-000000000001' AND service = 'spotify';
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                    'spotify', NULL, 'capture');
  IF (r ->> 'fence')::bigint <> 2 THEN RAISE EXCEPTION 'C04 FAIL: fence after expiry is %, expected 2', r ->> 'fence'; END IF;
END
$$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.capture_lease_log g
                 WHERE g.org_id = '22000000-0000-4000-8000-000000000001' AND g.service = 'spotify'
                   AND g.fence = 1 AND g.end_reason = 'no_heartbeat') THEN
    RAISE EXCEPTION 'C04 FAIL: the expired lease was not logged as no_heartbeat';
  END IF;
END
$$;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.capture_lease_heartbeat('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                         current_setting('check0012.l1')::uuid, 1);
  RAISE EXCEPTION 'C04 FAIL: the superseded holder could still beat';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE '%E_LEASE_LOST%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
END
$$;

-- C05. the 40 / 45 minute rule: at 40 min the holder's beat is E_LEASE_CAP
-- but the lease stays live (commit grace: nobody else may acquire); at 45 min
-- it is dead (hard_cap) and the next acquire takes it.
RESET ROLE;
UPDATE public.capture_leases
   SET acquired_at = now() - interval '40 minutes', last_beat_at = now() - interval '1 minute',
       hard_expires_at = now() + interval '5 minutes'
 WHERE org_id = '22000000-0000-4000-8000-000000000001' AND service = 'spotify';
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE l uuid;
BEGIN
  SELECT s.lease_id INTO l FROM public.capture_leases_status('22000000-0000-4000-8000-000000000001') s WHERE s.service = 'spotify';
  IF l IS NULL THEN RAISE EXCEPTION 'C05 FAIL: the holder cannot see its own lease_id'; END IF;
  BEGIN
    PERFORM public.capture_lease_heartbeat('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002', l, 2);
    RAISE EXCEPTION 'C05 FAIL: a heartbeat at 40 minutes was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_CAP%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  IF NOT (SELECT s.held FROM public.capture_leases_status('22000000-0000-4000-8000-000000000001') s WHERE s.service = 'spotify') THEN
    RAISE EXCEPTION 'C05 FAIL: the lease is not live inside the 40-45 minute commit grace';
  END IF;
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                       'spotify', NULL, 'capture');
  RAISE EXCEPTION 'C05 FAIL: a lease inside its commit grace was taken over';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE '%E_LEASE_HELD%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
END
$$;
RESET ROLE;
UPDATE public.capture_leases
   SET acquired_at = now() - interval '45 minutes', last_beat_at = now() - interval '1 minute',
       hard_expires_at = now()
 WHERE org_id = '22000000-0000-4000-8000-000000000001' AND service = 'spotify';
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                    'spotify', NULL, 'capture');
  IF (r ->> 'fence')::bigint <> 3 THEN RAISE EXCEPTION 'C05 FAIL: fence after hard cap is %, expected 3', r ->> 'fence'; END IF;
  PERFORM set_config('check0012.owner_lease', r ->> 'lease_id', true);
END
$$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.capture_lease_log g
                 WHERE g.org_id = '22000000-0000-4000-8000-000000000001' AND g.service = 'spotify'
                   AND g.fence = 2 AND g.end_reason = 'hard_cap') THEN
    RAISE EXCEPTION 'C05 FAIL: the capped lease was not logged as hard_cap';
  END IF;
END
$$;

-- C06. release: holder only (E_LEASE_NOT_HOLDER otherwise), logged as
-- released, and idempotent ({already: true}).
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.capture_lease_release('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                       current_setting('check0012.owner_lease')::uuid, 'released');
  RAISE EXCEPTION 'C06 FAIL: a non-holder released the owner''s lease';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE '%E_LEASE_NOT_HOLDER%' THEN RAISE EXCEPTION 'C06 FAIL: wrong refusal: %', SQLERRM; END IF;
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_release('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                    current_setting('check0012.owner_lease')::uuid, 'released');
  IF (r ->> 'already')::boolean OR r ->> 'end_reason' <> 'released' THEN RAISE EXCEPTION 'C06 FAIL: first release answered %', r; END IF;
  r := public.capture_lease_release('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000001',
                                    current_setting('check0012.owner_lease')::uuid, 'released');
  IF NOT (r ->> 'already')::boolean THEN RAISE EXCEPTION 'C06 FAIL: second release is not {already: true}: %', r; END IF;
END
$$;

-- C07. force expire: owner/admin only. The manager takes apple; the manager
-- cannot force-expire (E_LEASE_NOT_ADMIN); the owner can (force_expired,
-- ended_by = owner); the manager's next beat is E_LEASE_LOST.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                    'apple', NULL, 'capture');
  PERFORM set_config('check0012.apple_lease', r ->> 'lease_id', true);
  BEGIN
    PERFORM public.capture_lease_force_expire('22000000-0000-4000-8000-000000000001', 'apple', (r ->> 'lease_id')::uuid);
    RAISE EXCEPTION 'C07 FAIL: a manager force-expired a lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_NOT_ADMIN%' THEN RAISE EXCEPTION 'C07 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_force_expire('22000000-0000-4000-8000-000000000001', 'apple',
                                         current_setting('check0012.apple_lease')::uuid);
  IF (r ->> 'already')::boolean OR r ->> 'end_reason' <> 'force_expired' THEN RAISE EXCEPTION 'C07 FAIL: force expire answered %', r; END IF;
END
$$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.capture_lease_heartbeat('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                         current_setting('check0012.apple_lease')::uuid, NULL);
  RAISE EXCEPTION 'C07 FAIL: a force-expired holder could still beat';
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE '%E_LEASE_LOST%' THEN RAISE EXCEPTION 'C07 FAIL: wrong refusal: %', SQLERRM; END IF;
END
$$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.capture_lease_log g
                 WHERE g.lease_id = current_setting('check0012.apple_lease')::uuid
                   AND g.end_reason = 'force_expired' AND g.ended_by = '12000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'C07 FAIL: the force expiry was not logged with ended_by = the owner';
  END IF;
END
$$;

-- C08. revocation: a holder demoted to viewer mid-lease loses it at once
-- (org_members trigger, end_reason revoked).
SELECT set_config('request.jwt.claims', '{"sub":"12000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.capture_lease_acquire('22000000-0000-4000-8000-000000000001', '42000000-0000-4000-8000-000000000002',
                                    'amazon', NULL, 'capture');
  PERFORM set_config('check0012.amazon_lease', r ->> 'lease_id', true);
END
$$;
RESET ROLE;
UPDATE public.org_members SET role = 'viewer'
 WHERE org_id = '22000000-0000-4000-8000-000000000001' AND user_id = '12000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.capture_leases l
             WHERE l.org_id = '22000000-0000-4000-8000-000000000001' AND l.service = 'amazon' AND l.state = 'live') THEN
    RAISE EXCEPTION 'C08 FAIL: a holder demoted to viewer still holds a live lease';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.capture_lease_log g
                 WHERE g.lease_id = current_setting('check0012.amazon_lease')::uuid AND g.end_reason = 'revoked') THEN
    RAISE EXCEPTION 'C08 FAIL: the demotion was not logged as revoked';
  END IF;
END
$$;

-- C09. the lease log is append-only, even for postgres (guard trigger).
DO $$
BEGIN
  BEGIN
    UPDATE public.capture_lease_log SET end_reason = 'released'
     WHERE org_id = '22000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'C09 FAIL: capture_lease_log accepted an UPDATE';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_LOG_APPEND_ONLY%' THEN RAISE EXCEPTION 'C09 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
END
$$;

SELECT '0012 CHECKS PASSED' AS result;

ROLLBACK;
