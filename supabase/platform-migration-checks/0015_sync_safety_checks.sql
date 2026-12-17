-- ===========================================================================
-- 0015 sync safety net -- CHECKS
-- (self-contained, ONE transaction, ROLLED BACK)
--
-- Run on the TEST project first (sa-prod, zzfakeprodrefabcdefg), then on the
-- LIVE project (sa-staging, zzfakestagingrefabcd), each right after
-- 0015_sync_safety.sql is applied there, as the SQL editor / postgres role
-- (e.g. Supabase MCP execute_sql).
--
-- SAFETY: the whole file is ONE transaction that ends in ROLLBACK; nothing is
-- ever committed. Part A (S-checks) only READS the catalog. Part B (C-checks)
-- seeds a throwaway org with its own uuids (prefix 15/25/35/45/55), calls the
-- RPCs as `authenticated`, and is discarded by the final ROLLBACK.
-- lock_timeout / statement_timeout are set LOCAL so the script can never
-- queue behind, or hold up, live traffic. Conventions as 0010-0014: identity
-- via request.jwt.claims + SET LOCAL ROLE authenticated, RESET ROLE for
-- seeding; each check a DO block raising 'Snn FAIL' / 'Cnn FAIL'. Success =
-- the final SELECT returns '0015 CHECKS PASSED'. On failure, ROLLBACK before
-- anything else.
--
-- Inside one transaction pg_catalog.now() does not move, so a second health
-- report is always inside the 10 minute window: that is what C02 relies on.
--
-- Replayed locally on PGlite (tests/platform-migration-checks-chain.test.js):
-- passes on 0001-0015; refuses (S01) on 0001-0014.
--
-- World: ORG owner O (device W = evidence writer), manager M (device MW),
--        outsider X (no membership, device-less).
-- ===========================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- PART A -- structure (catalog reads only)
-- ---------------------------------------------------------------------------

-- S01. the five tables exist, RLS on, no policy, no client privilege.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['device_health', 'client_errors', 'diag_bundles', 'sync_counts', 'org_sync_flags'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE EXCEPTION 'S01 FAIL: public.% absent (is 0015 applied?)', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = ('public.' || t)::regclass AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'S01 FAIL: RLS is not enabled on public.%', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t) THEN
      RAISE EXCEPTION 'S01 FAIL: public.% carries an RLS policy (must be RPC-only)', t;
    END IF;
    IF has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'S01 FAIL: a client role holds a privilege on public.%', t;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.diag_bundles'::regclass AND k.conname = 'diag_bundles_body_cap') THEN
    RAISE EXCEPTION 'S01 FAIL: diag_bundles_body_cap is absent';
  END IF;
END
$$;

-- S02. RPCs: SECURITY DEFINER, empty search_path, authenticated yes, anon no.
-- Helpers: no client EXECUTE.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.device_health_report(uuid,uuid,jsonb)', 'public.device_health_list(uuid)',
    'public.client_errors_report(uuid,uuid,jsonb)', 'public.client_errors_list(uuid)',
    'public.diag_bundle_put(uuid,uuid,jsonb)', 'public.diag_bundle_list(uuid)', 'public.diag_bundle_get(uuid,uuid)',
    'public.sync_counts_report(uuid,uuid,jsonb,boolean)', 'public.sync_crosscheck(uuid)',
    'public.org_sync_flags_get(uuid)', 'public.org_sync_flags_set(uuid,jsonb)'
  ] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'S02 FAIL: % is absent', f; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                   WHERE p.oid = to_regprocedure(f) AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'S02 FAIL: % is not SECURITY DEFINER with an empty search_path', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'S02 FAIL: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'sync_authz.safety_partition_visible(uuid,text)', 'sync_authz.safety_user_sees_partition(uuid,uuid,text)',
    'sync_authz.safety_flag_on(uuid,text)', 'sync_authz.safety_counter_map_ok(jsonb,text,integer,bigint)',
    'sync_authz.safety_reader_verdict(bigint,text,jsonb,bigint,text,jsonb,text,text)'
  ] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'S02 FAIL: helper % is absent', f; END IF;
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'S02 FAIL: internal helper % is executable by a client role', f;
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- PART B -- behaviour on a throwaway org (rolled back with everything else)
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, email_confirmed_at, aud, role) VALUES
  ('15000000-0000-4000-8000-000000000001', 'o-0015@example.invalid', now(), 'authenticated', 'authenticated'),
  ('15000000-0000-4000-8000-000000000002', 'm-0015@example.invalid', now(), 'authenticated', 'authenticated'),
  ('15000000-0000-4000-8000-000000000003', 'x-0015@example.invalid', now(), 'authenticated', 'authenticated');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('25000000-0000-4000-8000-000000000001', '0015 check org', '15000000-0000-4000-8000-000000000001');
INSERT INTO public.licenses (org_id) VALUES ('25000000-0000-4000-8000-000000000001');
INSERT INTO public.org_members (org_id, user_id, role, status, joined_at) VALUES
  ('25000000-0000-4000-8000-000000000001', '15000000-0000-4000-8000-000000000001', 'owner',   'active', now()),
  ('25000000-0000-4000-8000-000000000001', '15000000-0000-4000-8000-000000000002', 'manager', 'active', now());
INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('25000000-0000-4000-8000-000000000001', '15000000-0000-4000-8000-000000000001'),
  ('25000000-0000-4000-8000-000000000001', '15000000-0000-4000-8000-000000000002');
INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('35000000-0000-4000-8000-000000000001', '25000000-0000-4000-8000-000000000001', '0015 Artist 1');

SELECT set_config('request.jwt.claims', '{"sub":"15000000-0000-4000-8000-000000000001"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('55000000-0000-4000-8000-000000000001', '25000000-0000-4000-8000-000000000001',
   '15000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000001', 'pk-W', 'W writer', now());
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label) VALUES
  ('55000000-0000-4000-8000-000000000002', '25000000-0000-4000-8000-000000000001',
   '15000000-0000-4000-8000-000000000002', '45000000-0000-4000-8000-000000000002', 'pk-MW', 'MW manager');

-- C01. an outsider is refused everywhere; the manager cannot post for W.
SELECT set_config('request.jwt.claims', '{"sub":"15000000-0000-4000-8000-000000000003"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.device_health_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '{"role":"reader"}'::jsonb);
    RAISE EXCEPTION 'C01 FAIL: an outsider reported health';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_HEALTH_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM * FROM public.sync_crosscheck('25000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'C01 FAIL: an outsider read the cross-check';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_XCHECK_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.org_sync_flags_get('25000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'C01 FAIL: an outsider read the org flags';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_FLAGS_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
END
$$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"sub":"15000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  BEGIN
    PERFORM public.device_health_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000001', '{"role":"reader"}'::jsonb);
    RAISE EXCEPTION 'C01 FAIL: the manager reported for the owner''s device';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_HEALTH_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C02. health: allow-listed keys only; a second report inside 10 minutes is
  -- throttled unless it carries a new event.
  BEGIN
    PERFORM public.device_health_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '{"note":"free text"}'::jsonb);
    RAISE EXCEPTION 'C02 FAIL: an unknown report key was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_HEALTH_BAD_ARGUMENT%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  r := public.device_health_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002',
         '{"app_version":"1.8.2","role":"reader","error_counts":{"E_RELAY_OFFLINE":3}}'::jsonb);
  IF (r ->> 'device_id') IS DISTINCT FROM '55000000-0000-4000-8000-000000000002' THEN
    RAISE EXCEPTION 'C02 FAIL: health report answered %', r;
  END IF;
  BEGIN
    PERFORM public.device_health_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '{"app_version":"1.8.3"}'::jsonb);
    RAISE EXCEPTION 'C02 FAIL: a second report inside 10 minutes was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_HEALTH_THROTTLED%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  r := public.device_health_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '{"verify_failures":1}'::jsonb);
  IF NOT (r -> 'event')::boolean THEN RAISE EXCEPTION 'C02 FAIL: a new verify failure was not an event'; END IF;

  -- C03. diagnostic uploads are refused until the owner allows them; flags are owner/admin.
  BEGIN
    PERFORM public.diag_bundle_put('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '{"format":1}'::jsonb);
    RAISE EXCEPTION 'C03 FAIL: a bundle was accepted without diag_upload_allowed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_DIAG_NOT_ALLOWED%' THEN RAISE EXCEPTION 'C03 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.org_sync_flags_set('25000000-0000-4000-8000-000000000001', '{"diag_upload_allowed":true}'::jsonb);
    RAISE EXCEPTION 'C03 FAIL: a manager changed the org flags';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_FLAGS_NOT_ADMIN%' THEN RAISE EXCEPTION 'C03 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C08 (part). no client reads a safety table directly.
  BEGIN
    PERFORM 1 FROM public.device_health;
    RAISE EXCEPTION 'C08 FAIL: authenticated read device_health directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.org_sync_flags (org_id, flags) VALUES ('25000000-0000-4000-8000-000000000001', '{"diag_upload_allowed":true}'::jsonb);
    RAISE EXCEPTION 'C08 FAIL: authenticated wrote org_sync_flags directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
RESET ROLE;

-- C04. the owner sets allow-listed flags; unknown keys are refused.
SELECT set_config('request.jwt.claims', '{"sub":"15000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  BEGIN
    PERFORM public.org_sync_flags_set('25000000-0000-4000-8000-000000000001', '{"secret_mode":true}'::jsonb);
    RAISE EXCEPTION 'C04 FAIL: an unknown flag was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_FLAGS_UNKNOWN_KEY%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  r := public.org_sync_flags_set('25000000-0000-4000-8000-000000000001',
         '{"diag_upload_allowed":true,"verify_mode":"warn","ring":{"early_device_ids":["55000000-0000-4000-8000-000000000002"],"hold_hours":24}}'::jsonb);
  IF (r -> 'flags' ->> 'verify_mode') IS DISTINCT FROM 'warn' THEN RAISE EXCEPTION 'C04 FAIL: flags answered %', r; END IF;
  -- C07 (writer half). the owner's writer report for artist 1.
  PERFORM public.sync_counts_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000001',
    '[{"partition_key":"artist:35000000-0000-4000-8000-000000000001","role":"writer","seq":3,"content_hash":"0000000000000000000000000000000000000000000000000000000000001501","counts":{"posts":10}},
      {"partition_key":"org","role":"writer","seq":2,"content_hash":"0000000000000000000000000000000000000000000000000000000000001502","counts":{"artists":1}}]'::jsonb);
END
$$;
RESET ROLE;

-- C05. the manager uploads a bundle; only owner/admin read bundles.
-- C06. error codes aggregate per (device, code, partition).
-- C07. the manager's reader report: org matches, artist 1 drifts on counts.
SELECT set_config('request.jwt.claims', '{"sub":"15000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  r jsonb;
  v text;
BEGIN
  r := public.diag_bundle_put('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '{"format":1,"codes":["E_RELAY_OFFLINE"]}'::jsonb);
  IF r ->> 'id' IS NULL THEN RAISE EXCEPTION 'C05 FAIL: bundle put answered %', r; END IF;
  BEGIN
    PERFORM * FROM public.diag_bundle_list('25000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'C05 FAIL: a manager listed diagnostic bundles';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_DIAG_NOT_ADMIN%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;

  PERFORM public.client_errors_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002',
    '[{"code":"E_EDITION_SEQ_STALE","partition_key":"org","count":2},{"code":"E_EDITION_SEQ_STALE","partition_key":"org"}]'::jsonb);
  IF (SELECT l.count FROM public.client_errors_list('25000000-0000-4000-8000-000000000001') l
      WHERE l.code = 'E_EDITION_SEQ_STALE' AND l.partition_key = 'org') IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'C06 FAIL: error codes did not aggregate to 3';
  END IF;

  PERFORM public.sync_counts_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002',
    '[{"partition_key":"artist:35000000-0000-4000-8000-000000000001","role":"reader","seq":3,"content_hash":"0000000000000000000000000000000000000000000000000000000000001509","counts":{"posts":9}},
      {"partition_key":"org","role":"reader","seq":2,"content_hash":"0000000000000000000000000000000000000000000000000000000000001502","counts":{"artists":1}}]'::jsonb);
  BEGIN
    PERFORM public.sync_counts_report('25000000-0000-4000-8000-000000000001', '45000000-0000-4000-8000-000000000002', '[]'::jsonb);
    RAISE EXCEPTION 'C07 FAIL: a second unforced count report inside 20 hours was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_XCHECK_THROTTLED%' THEN RAISE EXCEPTION 'C07 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  SELECT x.verdict INTO v FROM public.sync_crosscheck('25000000-0000-4000-8000-000000000001') x WHERE x.partition_key = 'org';
  IF v IS DISTINCT FROM 'match' THEN RAISE EXCEPTION 'C07 FAIL: org verdict is %, expected match', v; END IF;
  SELECT x.verdict INTO v FROM public.sync_crosscheck('25000000-0000-4000-8000-000000000001') x
  WHERE x.partition_key = 'artist:35000000-0000-4000-8000-000000000001';
  IF v IS DISTINCT FROM 'count_drift' THEN RAISE EXCEPTION 'C07 FAIL: artist verdict is %, expected count_drift', v; END IF;
END
$$;
RESET ROLE;

-- C05 (owner half). the owner lists and reads the bundle.
SELECT set_config('request.jwt.claims', '{"sub":"15000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_id uuid;
  r    jsonb;
BEGIN
  SELECT l.id INTO v_id FROM public.diag_bundle_list('25000000-0000-4000-8000-000000000001') l;
  IF v_id IS NULL THEN RAISE EXCEPTION 'C05 FAIL: the owner sees no bundle'; END IF;
  r := public.diag_bundle_get('25000000-0000-4000-8000-000000000001', v_id);
  IF (r -> 'body' ->> 'format') IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'C05 FAIL: bundle body is %', r -> 'body'; END IF;
END
$$;
RESET ROLE;

SELECT '0015 CHECKS PASSED' AS result;

ROLLBACK;
