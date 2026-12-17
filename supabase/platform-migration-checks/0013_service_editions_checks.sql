-- ===========================================================================
-- 0013 service editions -- CHECKS (self-contained, ONE transaction, ROLLED BACK)
--
-- Run on sa-STAGING only, after 0013_service_editions.sql is applied, as the
-- SQL editor / postgres role (e.g. Supabase MCP execute_sql). NEVER on
-- sa-prod: although everything is rolled back, part B inserts into auth.users.
--
-- SAFETY: the whole file is ONE transaction that ends in ROLLBACK; nothing is
-- ever committed. Part A (S-checks) only READS the catalog and calls pure
-- (IMMUTABLE) helpers. Part B (C-checks) seeds a throwaway org with its own
-- uuids (prefix 13/23/33/43/53), calls the RPCs and the storage predicates as
-- `authenticated`, and is discarded by the final ROLLBACK. No storage.objects
-- row is written (storage is checked through sync_authz.can_write_edition_object /
-- can_delete_edition_object, the functions the policies call).
-- lock_timeout / statement_timeout are set LOCAL so the script can never
-- queue behind, or hold up, live traffic. Conventions as 0010-0012: identity
-- via request.jwt.claims + SET LOCAL ROLE authenticated, RESET ROLE for
-- seeding; each check a DO block raising 'Snn FAIL' / 'Cnn FAIL'. Success =
-- the final SELECT returns '0013 CHECKS PASSED'. On failure, ROLLBACK before
-- anything else.
--
-- Replayed locally on PGlite (tests/platform-migration-checks-chain.test.js):
-- passes on 0001-0013 and 0001-0014; refuses (S01) on 0001-0012.
--
-- World: ORG owner O (device W = evidence writer), manager M (device MW),
--        viewer V (device VW, no artist grant); artist ART1.
-- ===========================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- PART A -- structure (catalog reads + pure helpers only)
-- ---------------------------------------------------------------------------

-- S01. edition_heads carries the lease, sender snapshot and bundle columns,
-- and the two shape constraints.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(x.col, ', ') INTO missing
  FROM unnest(ARRAY['lease_id', 'fence', 'sender_device_id', 'sender_public_key', 'sender_role',
                    'change_id', 'change_partitions']) AS x(col)
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
                    WHERE c.table_schema = 'public' AND c.table_name = 'edition_heads' AND c.column_name = x.col);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'S01 FAIL: edition_heads lacks % (is 0013 applied?)', missing;
  END IF;
  SELECT string_agg(x.con, ', ') INTO missing
  FROM unnest(ARRAY['edition_heads_lease_shape', 'edition_heads_change_shape']) AS x(con)
  WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                    WHERE k.conrelid = 'public.edition_heads'::regclass AND k.conname = x.con AND k.convalidated);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'S01 FAIL: constraint(s) absent: %', missing; END IF;
END
$$;

-- S02. RLS and privileges: edition_heads / edition_log keep RLS; clients may
-- at most SELECT edition_heads (as authenticated) and never write either.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
             WHERE c.oid IN ('public.edition_heads'::regclass, 'public.edition_log'::regclass)
               AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'S02 FAIL: RLS is off on edition_heads or edition_log';
  END IF;
  IF has_table_privilege('authenticated', 'public.edition_heads', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.edition_heads', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated', 'public.edition_log', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.edition_log', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'S02 FAIL: a client role may write edition_heads / edition_log, or anon may read them';
  END IF;
END
$$;

-- S03. the four storage.objects policies exist, insert/update call
-- can_write_edition_object, delete calls can_delete_edition_object.
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
        AND p.policyname IN ('sa_edition_objects_select', 'sa_edition_objects_insert',
                             'sa_edition_objects_update', 'sa_edition_objects_delete')) <> 4 THEN
    RAISE EXCEPTION 'S03 FAIL: the four sa_edition_objects_* policies are not all on storage.objects';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                 WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                   AND p.policyname = 'sa_edition_objects_insert' AND p.with_check LIKE '%can_write_edition_object%')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                    WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                      AND p.policyname = 'sa_edition_objects_delete' AND p.qual LIKE '%can_delete_edition_object%') THEN
    RAISE EXCEPTION 'S03 FAIL: the insert / delete policies do not call the edition object predicates';
  END IF;
END
$$;

-- S04. RPCs: SECURITY DEFINER, empty search_path, authenticated yes, anon no.
-- can_write_edition_object is executable by authenticated (the storage
-- policies evaluate it as the caller). Internal helpers: no client EXECUTE.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
    'public.service_edition_commit(uuid,uuid,text,bigint,bigint,text,text,bigint,text,jsonb,uuid,bigint)',
    'public.edition_heads_since(uuid,timestamptz)',
    'public.edition_heads_since_v2(uuid,timestamptz)'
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
  IF NOT has_function_privilege('authenticated', 'sync_authz.can_write_edition_object(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'sync_authz.can_write_edition_object(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'S04 FAIL: can_write_edition_object must be executable by authenticated only';
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'sync_authz.service_of_partition(text)',
    'sync_authz.edition_partition_is_suffixed(text)',
    'sync_authz.user_is_streaming_sender(uuid,uuid)',
    'sync_authz.caller_may_write_service_object(uuid,uuid,text,bigint)',
    'sync_authz.visible_change_partitions(uuid,text[])'
  ] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'S04 FAIL: helper % is absent', f; END IF;
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'S04 FAIL: internal helper % is executable by a client role', f;
    END IF;
  END LOOP;
  -- the v1 feed keeps its 0011 shape plus the two bundle columns
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                 WHERE p.oid = to_regprocedure('public.edition_heads_since(uuid,timestamptz)')
                   AND p.proargnames @> ARRAY['change_id', 'change_partitions', 'writer_active']) THEN
    RAISE EXCEPTION 'S04 FAIL: edition_heads_since does not return change_id / change_partitions / writer_active';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                 WHERE p.oid = to_regprocedure('public.edition_heads_since_v2(uuid,timestamptz)')
                   AND p.proargnames @> ARRAY['kind', 'service', 'sender_public_key', 'lease_id', 'fence']) THEN
    RAISE EXCEPTION 'S04 FAIL: edition_heads_since_v2 does not return kind / service / sender_public_key / lease_id / fence';
  END IF;
END
$$;

-- S05. partition parsing (pure): the five services; a base partition is not
-- suffixed; anything else is not a service.
DO $$
DECLARE a text := 'artist:33000000-0000-4000-8000-000000000001';
BEGIN
  IF sync_authz.service_of_partition(a || ':spotify') IS DISTINCT FROM 'spotify'
     OR sync_authz.service_of_partition(a || ':apple') IS DISTINCT FROM 'apple'
     OR sync_authz.service_of_partition(a || ':amazon') IS DISTINCT FROM 'amazon'
     OR sync_authz.service_of_partition(a || ':pandora') IS DISTINCT FROM 'pandora'
     OR sync_authz.service_of_partition(a || ':pitches') IS DISTINCT FROM 'pitches' THEN
    RAISE EXCEPTION 'S05 FAIL: service_of_partition does not parse the five services';
  END IF;
  IF sync_authz.service_of_partition(a) IS NOT NULL
     OR sync_authz.service_of_partition('org') IS NOT NULL
     OR sync_authz.service_of_partition(a || ':groover') IS NOT NULL
     OR sync_authz.service_of_partition(a || ':spotify:x') IS NOT NULL THEN
    RAISE EXCEPTION 'S05 FAIL: service_of_partition accepts a non-service partition';
  END IF;
  IF sync_authz.edition_partition_is_suffixed(a) OR sync_authz.edition_partition_is_suffixed('org')
     OR NOT sync_authz.edition_partition_is_suffixed(a || ':spotify') THEN
    RAISE EXCEPTION 'S05 FAIL: edition_partition_is_suffixed misreads base / org / service partitions';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- PART B -- behaviour on a throwaway org (rolled back with everything else)
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, email_confirmed_at, aud, role) VALUES
  ('13000000-0000-4000-8000-000000000001', 'o-0013@example.invalid', now(), 'authenticated', 'authenticated'),
  ('13000000-0000-4000-8000-000000000002', 'm-0013@example.invalid', now(), 'authenticated', 'authenticated'),
  ('13000000-0000-4000-8000-000000000003', 'v-0013@example.invalid', now(), 'authenticated', 'authenticated');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('23000000-0000-4000-8000-000000000001', '0013 check org', '13000000-0000-4000-8000-000000000001');
INSERT INTO public.licenses (org_id) VALUES ('23000000-0000-4000-8000-000000000001');
INSERT INTO public.org_members (org_id, user_id, role, status, joined_at) VALUES
  ('23000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000001', 'owner',   'active', now()),
  ('23000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000002', 'manager', 'active', now()),
  ('23000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000003', 'viewer',  'active', now());
INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('23000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000001'),
  ('23000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000002'),
  ('23000000-0000-4000-8000-000000000001', '13000000-0000-4000-8000-000000000003');
INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('33000000-0000-4000-8000-000000000001', '23000000-0000-4000-8000-000000000001', '0013 Artist 1');

SELECT set_config('request.jwt.claims', '{"sub":"13000000-0000-4000-8000-000000000001"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('53000000-0000-4000-8000-000000000001', '23000000-0000-4000-8000-000000000001',
   '13000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000001', 'pk-W', 'W writer', now());
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label) VALUES
  ('53000000-0000-4000-8000-000000000002', '23000000-0000-4000-8000-000000000001',
   '13000000-0000-4000-8000-000000000002', '43000000-0000-4000-8000-000000000002', 'pk-MW', 'MW manager'),
  ('53000000-0000-4000-8000-000000000003', '23000000-0000-4000-8000-000000000001',
   '13000000-0000-4000-8000-000000000003', '43000000-0000-4000-8000-000000000003', 'pk-VW', 'VW viewer');

-- C01. the manager takes the spotify lease and commits seq 1 (base 0) at the
-- pinned path. The head records the lease, fence and the sender snapshot;
-- the lease records the committed seq.
SELECT set_config('request.jwt.claims', '{"sub":"13000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE l jsonb; r jsonb;
BEGIN
  l := public.capture_lease_acquire('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
                                    'spotify', '33000000-0000-4000-8000-000000000001', 'capture');
  PERFORM set_config('check0013.lease', l ->> 'lease_id', true);
  PERFORM set_config('check0013.fence', l ->> 'fence', true);
  -- C08 (part). storage, before the commit: the holder may upload svc-spotify-1,
  -- not svc-spotify-2 (not the next seq), not a base <seq>.sae (not the writer).
  IF NOT sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-1.sae') THEN
    RAISE EXCEPTION 'C08 FAIL: the lease holder cannot upload its next service object';
  END IF;
  IF sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae')
     OR sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-apple-1.sae')
     OR sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/1.sae') THEN
    RAISE EXCEPTION 'C08 FAIL: the holder may upload a wrong-seq, unleased-service or base object';
  END IF;

  r := public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
         'artist:33000000-0000-4000-8000-000000000001:spotify', 1, 0,
         '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-1.sae',
         lpad(to_hex(1301), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb,
         (l ->> 'lease_id')::uuid, (l ->> 'fence')::bigint);
  IF (r ->> 'replayed')::boolean OR (r ->> 'seq')::bigint <> 1 THEN RAISE EXCEPTION 'C01 FAIL: commit answered %', r; END IF;
END
$$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.edition_heads h
                 WHERE h.org_id = '23000000-0000-4000-8000-000000000001'
                   AND h.partition_key = 'artist:33000000-0000-4000-8000-000000000001:spotify'
                   AND h.seq = 1 AND h.lease_id = current_setting('check0013.lease')::uuid
                   AND h.fence = current_setting('check0013.fence')::bigint
                   AND h.sender_device_id = '53000000-0000-4000-8000-000000000002'
                   AND h.sender_public_key = 'pk-MW' AND h.sender_role = 'manager'
                   AND h.change_id IS NULL) THEN
    RAISE EXCEPTION 'C01 FAIL: the service head does not record lease, fence and sender snapshot';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.capture_leases l
                 WHERE l.org_id = '23000000-0000-4000-8000-000000000001' AND l.service = 'spotify'
                   AND l.committed_seqs = ARRAY[1::bigint]) THEN
    RAISE EXCEPTION 'C01 FAIL: the lease did not record committed seq 1';
  END IF;
END
$$;

-- C02-C05 as the manager (the holder).
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb; l uuid := current_setting('check0013.lease')::uuid; f bigint := current_setting('check0013.fence')::bigint;
BEGIN
  -- C02. path pin: a base-style or wrong-service path is E_EDITION_PATH_INVALID.
  BEGIN
    PERFORM public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 2, 1,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/2.sae',
      lpad(to_hex(1302), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb, l, f);
    RAISE EXCEPTION 'C02 FAIL: a service head was committed at a base path';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_PATH_INVALID%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 2, 1,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-apple-2.sae',
      lpad(to_hex(1302), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb, l, f);
    RAISE EXCEPTION 'C02 FAIL: a spotify head was committed at an apple path';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_PATH_INVALID%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C03. compare-and-swap: seq 1 again on base 0 with another sha is E_SERVICE_BASE_STALE.
  BEGIN
    PERFORM public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 1, 0,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-1.sae',
      lpad(to_hex(1399), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb, l, f);
    RAISE EXCEPTION 'C03 FAIL: a stale base_seq was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_SERVICE_BASE_STALE%' THEN RAISE EXCEPTION 'C03 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C04. an exact retry of the current head replays and moves nothing.
  r := public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
         'artist:33000000-0000-4000-8000-000000000001:spotify', 1, 0,
         '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-1.sae',
         lpad(to_hex(1301), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb, l, f);
  IF NOT (r ->> 'replayed')::boolean THEN RAISE EXCEPTION 'C04 FAIL: an exact retry did not replay: %', r; END IF;
  -- C05. the fence must match the live lease: E_LEASE_LOST.
  BEGIN
    PERFORM public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 2, 1,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae',
      lpad(to_hex(1302), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb, l, f + 1);
    RAISE EXCEPTION 'C05 FAIL: a wrong fence was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_LOST%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C08 (part). after the commit: svc-spotify-1 is immutable, svc-spotify-2 is next;
  -- teammates never delete.
  IF sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-1.sae')
     OR NOT sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae') THEN
    RAISE EXCEPTION 'C08 FAIL: committed service object writable, or the next one is not';
  END IF;
  IF sync_authz.can_delete_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-1.sae') THEN
    RAISE EXCEPTION 'C08 FAIL: a teammate may delete an edition object';
  END IF;
END
$$;

-- C05 (holder). another device (the owner's) quoting the manager's live lease
-- is E_LEASE_NOT_HOLDER. C06. the owner's edition_commit refuses a suffixed
-- partition (service heads move only under a lease). Then the owner commits
-- a base head for the feed checks.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"13000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000001',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 2, 1,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae',
      lpad(to_hex(1302), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb,
      current_setting('check0013.lease')::uuid, current_setting('check0013.fence')::bigint);
    RAISE EXCEPTION 'C05 FAIL: a non-holder device committed under another device''s lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_NOT_HOLDER%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000001',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 2,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/2.sae',
      lpad(to_hex(1303), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
    RAISE EXCEPTION 'C06 FAIL: edition_commit moved a service partition';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_PARTITION_INVALID%' THEN RAISE EXCEPTION 'C06 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  PERFORM public.edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000001',
    'artist:33000000-0000-4000-8000-000000000001', 1,
    '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/1.sae',
    lpad(to_hex(1304), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);

  -- C09. feeds: v1 shows the base head and never the service head; v2 shows
  -- both, kind base / service, the service head writer_active from its snapshot.
  IF NOT EXISTS (SELECT 1 FROM public.edition_heads_since('23000000-0000-4000-8000-000000000001', NULL) h
                 WHERE h.partition_key = 'artist:33000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'C09 FAIL: the v1 feed does not show the base head';
  END IF;
  IF EXISTS (SELECT 1 FROM public.edition_heads_since('23000000-0000-4000-8000-000000000001', NULL) h
             WHERE h.partition_key LIKE 'artist:%:%') THEN
    RAISE EXCEPTION 'C09 FAIL: the v1 feed shows a service head';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.edition_heads_since_v2('23000000-0000-4000-8000-000000000001', NULL) h
                 WHERE h.partition_key = 'artist:33000000-0000-4000-8000-000000000001:spotify'
                   AND h.kind = 'service' AND h.service = 'spotify' AND h.writer_active
                   AND h.sender_public_key = 'pk-MW' AND h.lease_id = current_setting('check0013.lease')::uuid)
     OR NOT EXISTS (SELECT 1 FROM public.edition_heads_since_v2('23000000-0000-4000-8000-000000000001', NULL) h
                    WHERE h.partition_key = 'artist:33000000-0000-4000-8000-000000000001' AND h.kind = 'base') THEN
    RAISE EXCEPTION 'C09 FAIL: the v2 feed does not list the base and service heads with kind and snapshot';
  END IF;
END
$$;

-- C07. the viewer (no grant on ART1) may not send a service edition and sees
-- no ART1 head in either feed.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"13000000-0000-4000-8000-000000000003"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.service_edition_commit('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000003',
      'artist:33000000-0000-4000-8000-000000000001:spotify', 2, 1,
      '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae',
      lpad(to_hex(1302), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb,
      current_setting('check0013.lease')::uuid, current_setting('check0013.fence')::bigint);
    RAISE EXCEPTION 'C07 FAIL: a viewer committed a service edition';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_SERVICE_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C07 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  IF sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae') THEN
    RAISE EXCEPTION 'C07 FAIL: a viewer may upload a service object';
  END IF;
  IF EXISTS (SELECT 1 FROM public.edition_heads_since_v2('23000000-0000-4000-8000-000000000001', NULL) h
             WHERE h.artist_id = '33000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'C07 FAIL: a viewer without a grant reads ART1 heads';
  END IF;
END
$$;

-- C10. once the lease is released the holder may no longer upload.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"13000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.capture_lease_release('23000000-0000-4000-8000-000000000001', '43000000-0000-4000-8000-000000000002',
                                       current_setting('check0013.lease')::uuid, 'released');
  IF sync_authz.can_write_edition_object('editions',
       '23000000-0000-4000-8000-000000000001/33000000-0000-4000-8000-000000000001/svc-spotify-2.sae') THEN
    RAISE EXCEPTION 'C10 FAIL: a released holder may still upload a service object';
  END IF;
END
$$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.capture_lease_log g
                 WHERE g.lease_id = current_setting('check0013.lease')::uuid
                   AND g.end_reason = 'released' AND g.committed_seqs = ARRAY[1::bigint]) THEN
    RAISE EXCEPTION 'C10 FAIL: the released lease did not carry committed_seqs {1} into the log';
  END IF;
END
$$;

SELECT '0013 CHECKS PASSED' AS result;

ROLLBACK;
