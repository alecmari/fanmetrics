-- ===========================================================================
-- 0014 structural changes (bundle commits) -- CHECKS
-- (self-contained, ONE transaction, ROLLED BACK)
--
-- Run on sa-STAGING only, after 0014_structural_changes.sql is applied, as the
-- SQL editor / postgres role (e.g. Supabase MCP execute_sql). NEVER on
-- sa-prod: although everything is rolled back, part B inserts into auth.users.
--
-- SAFETY: the whole file is ONE transaction that ends in ROLLBACK; nothing is
-- ever committed. Part A (S-checks) only READS the catalog. Part B (C-checks)
-- seeds a throwaway org with its own uuids (prefix 14/24/34/44/54/64), calls
-- the RPCs as `authenticated`, and is discarded by the final ROLLBACK.
-- lock_timeout / statement_timeout are set LOCAL so the script can never
-- queue behind, or hold up, live traffic. Conventions as 0010-0013: identity
-- via request.jwt.claims + SET LOCAL ROLE authenticated, RESET ROLE for
-- seeding; each check a DO block raising 'Snn FAIL' / 'Cnn FAIL'. Success =
-- the final SELECT returns '0014 CHECKS PASSED'. On failure, ROLLBACK before
-- anything else.
--
-- A refused bundle_commit is caught inside a DO block (a savepoint), so
-- "nothing moved" is shown here for the statement as a whole; that every head
-- is checked BEFORE any moves is pinned in tests/platform-migration-0014.test.js.
--
-- Replayed locally on PGlite (tests/platform-migration-checks-chain.test.js):
-- passes on 0001-0014; refuses (S01) on 0001-0013.
--
-- World: ORG owner O (device W = evidence writer), admin AD (device AW, NOT
--        the writer), manager M (device MW); artists ART1, ART2.
-- ===========================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- PART A -- structure (catalog reads only)
-- ---------------------------------------------------------------------------

-- S01. bundle_commits / bundle_cancels exist with their columns, RLS on, no
-- policy, no client privilege.
DO $$
DECLARE missing text;
BEGIN
  IF to_regclass('public.bundle_commits') IS NULL OR to_regclass('public.bundle_cancels') IS NULL THEN
    RAISE EXCEPTION 'S01 FAIL: bundle_commits / bundle_cancels absent (is 0014 applied?)';
  END IF;
  SELECT string_agg(x.t || '.' || x.col, ', ') INTO missing
  FROM (VALUES ('bundle_commits', 'change_id'), ('bundle_commits', 'org_id'), ('bundle_commits', 'committed_by'),
               ('bundle_commits', 'device_id'), ('bundle_commits', 'tool'), ('bundle_commits', 'label'),
               ('bundle_commits', 'partitions'), ('bundle_commits', 'heads'), ('bundle_commits', 'committed_at'),
               ('bundle_cancels', 'change_id'), ('bundle_cancels', 'org_id'), ('bundle_cancels', 'cancelled_by'),
               ('bundle_cancels', 'device_id'), ('bundle_cancels', 'cancelled_at')) AS x(t, col)
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
                    WHERE c.table_schema = 'public' AND c.table_name = x.t AND c.column_name = x.col);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'S01 FAIL: missing column(s) %', missing; END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
             WHERE c.oid IN ('public.bundle_commits'::regclass, 'public.bundle_cancels'::regclass)
               AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'S01 FAIL: RLS is not enabled on both bundle tables';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
             WHERE p.schemaname = 'public' AND p.tablename IN ('bundle_commits', 'bundle_cancels')) THEN
    RAISE EXCEPTION 'S01 FAIL: a bundle table carries an RLS policy (must be RPC-only)';
  END IF;
  IF has_table_privilege('authenticated', 'public.bundle_commits', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.bundle_commits', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated', 'public.bundle_cancels', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.bundle_cancels', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'S01 FAIL: a client role holds a privilege on a bundle table';
  END IF;
END
$$;

-- S02. RPCs: SECURITY DEFINER, empty search_path, authenticated yes, anon no.
-- Helpers: no client EXECUTE.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.bundle_commit(uuid,uuid,uuid,text,text,jsonb)',
    'public.bundle_commit_status(uuid,uuid,uuid)',
    'public.bundle_cancel(uuid,uuid,uuid)'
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
  FOREACH f IN ARRAY ARRAY['sync_authz.bundle_writer_device(uuid)', 'sync_authz.bundle_summary(jsonb)'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION 'S02 FAIL: helper % is absent', f; END IF;
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'S02 FAIL: internal helper % is executable by a client role', f;
    END IF;
  END LOOP;
END
$$;

-- S03. the prerequisites 0014 builds on are still in place: 0012's
-- 'reorganise' lease kind and 0013's bundle columns on edition_heads. And no
-- object of the withdrawn pause design (pause tables, structural_change_*
-- RPCs, service_partition_gates) exists.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.capture_leases'::regclass AND k.contype = 'c'
                   AND pg_catalog.pg_get_constraintdef(k.oid) LIKE '%reorganise%') THEN
    RAISE EXCEPTION 'S03 FAIL: capture_leases does not admit kind reorganise';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                 WHERE k.conrelid = 'public.edition_heads'::regclass AND k.conname = 'edition_heads_change_shape') THEN
    RAISE EXCEPTION 'S03 FAIL: edition_heads_change_shape (0013) is absent';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname IN ('public', 'sync_authz')
               AND (c.relname LIKE 'structural_change%' OR c.relname = 'service_partition_gates'))
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname IN ('public', 'sync_authz') AND p.proname LIKE 'structural_change%') THEN
    RAISE EXCEPTION 'S03 FAIL: an object of the withdrawn pause design exists';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- PART B -- behaviour on a throwaway org (rolled back with everything else)
-- ---------------------------------------------------------------------------

INSERT INTO auth.users (id, email, email_confirmed_at, aud, role) VALUES
  ('14000000-0000-4000-8000-000000000001', 'o-0014@example.invalid', now(), 'authenticated', 'authenticated'),
  ('14000000-0000-4000-8000-000000000002', 'm-0014@example.invalid', now(), 'authenticated', 'authenticated'),
  ('14000000-0000-4000-8000-000000000003', 'ad-0014@example.invalid', now(), 'authenticated', 'authenticated');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('24000000-0000-4000-8000-000000000001', '0014 check org', '14000000-0000-4000-8000-000000000001');
INSERT INTO public.licenses (org_id) VALUES ('24000000-0000-4000-8000-000000000001');
INSERT INTO public.org_members (org_id, user_id, role, status, joined_at) VALUES
  ('24000000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000001', 'owner',   'active', now()),
  ('24000000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000002', 'manager', 'active', now()),
  ('24000000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000003', 'admin',   'active', now());
INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('24000000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000001'),
  ('24000000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000002'),
  ('24000000-0000-4000-8000-000000000001', '14000000-0000-4000-8000-000000000003');
INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('34000000-0000-4000-8000-000000000001', '24000000-0000-4000-8000-000000000001', '0014 Artist 1'),
  ('34000000-0000-4000-8000-000000000002', '24000000-0000-4000-8000-000000000001', '0014 Artist 2');

SELECT set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-000000000001"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('54000000-0000-4000-8000-000000000001', '24000000-0000-4000-8000-000000000001',
   '14000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001', 'pk-W', 'W writer', now());
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label) VALUES
  ('54000000-0000-4000-8000-000000000002', '24000000-0000-4000-8000-000000000001',
   '14000000-0000-4000-8000-000000000002', '44000000-0000-4000-8000-000000000002', 'pk-MW', 'MW manager'),
  ('54000000-0000-4000-8000-000000000003', '24000000-0000-4000-8000-000000000001',
   '14000000-0000-4000-8000-000000000003', '44000000-0000-4000-8000-000000000003', 'pk-AW', 'AW admin');

-- C01. a reorganise lease is the evidence-writer owner/admin's only: the
-- manager is refused (E_LEASE_NOT_PERMITTED).
SELECT set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.capture_lease_acquire('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000002',
                                         'apple', NULL, 'reorganise');
    RAISE EXCEPTION 'C01 FAIL: a manager took a reorganise lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C01 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C04. a manager is not the evidence writer: bundle_commit is E_BUNDLE_NOT_WRITER,
  -- bundle_commit_status and bundle_cancel are owner/admin-only.
  BEGIN
    PERFORM public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000002',
      '64000000-0000-4000-8000-000000000009', 'merge_artist', 'manager try',
      '[{"partition_key":"artist:34000000-0000-4000-8000-000000000001","seq":1,"base_seq":0,"object_path":"24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000001/1.sae","sha256":"0000000000000000000000000000000000000000000000000000000000001409","size_bytes":1000,"signature":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="}]'::jsonb);
    RAISE EXCEPTION 'C04 FAIL: a manager committed a bundle';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_NOT_WRITER%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.bundle_commit_status('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000002',
                                        '64000000-0000-4000-8000-000000000009');
    RAISE EXCEPTION 'C04 FAIL: a manager read bundle_commit_status';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_NOT_WRITER%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.bundle_cancel('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000002',
                                 '64000000-0000-4000-8000-000000000009');
    RAISE EXCEPTION 'C04 FAIL: a manager cancelled a bundle';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_NOT_WRITER%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- C07 (part). no client reads the bundle tables directly.
  BEGIN
    PERFORM 1 FROM public.bundle_commits;
    RAISE EXCEPTION 'C07 FAIL: authenticated can SELECT bundle_commits';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM public.bundle_cancels;
    RAISE EXCEPTION 'C07 FAIL: authenticated can SELECT bundle_cancels';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

-- C04 (admin). an owner/admin whose device is NOT the evidence writer may
-- neither take a reorganise lease nor commit a bundle; it may still ask
-- bundle_commit_status (owner/admin).
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-000000000003"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.capture_lease_acquire('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000003',
                                         'apple', NULL, 'reorganise');
    RAISE EXCEPTION 'C04 FAIL: a non-writer admin took a reorganise lease';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_LEASE_NOT_PERMITTED%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000003',
      '64000000-0000-4000-8000-000000000008', 'merge_artist', 'admin try',
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'partition_key', 'artist:34000000-0000-4000-8000-000000000001', 'seq', 1, 'base_seq', 0,
        'object_path', '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000001/1.sae',
        'sha256', lpad(to_hex(1408), 64, '0'), 'size_bytes', 1000, 'signature', repeat('A', 86) || '==')));
    RAISE EXCEPTION 'C04 FAIL: a non-writer admin committed a bundle';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_NOT_WRITER%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  IF public.bundle_commit_status('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000003',
       '64000000-0000-4000-8000-000000000008') ->> 'state' <> 'missing' THEN
    RAISE EXCEPTION 'C04 FAIL: an admin cannot read bundle_commit_status';
  END IF;
END
$$;

-- C02. the owner takes the spotify lease as reorganise and commits ONE bundle:
-- a base head (ART1) and a service head (ART2 spotify). Both move, both are
-- tagged with the change id and the partition list; the bundle is recorded;
-- the lease records the service seq. A retry replays; other heads conflict.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE l jsonb; h jsonb; r jsonb;
BEGIN
  l := public.capture_lease_acquire('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
                                    'spotify', NULL, 'reorganise');
  IF l ->> 'kind' <> 'reorganise' THEN RAISE EXCEPTION 'C02 FAIL: the lease kind is %', l ->> 'kind'; END IF;
  PERFORM set_config('check0014.lease', l ->> 'lease_id', true);
  PERFORM set_config('check0014.fence', l ->> 'fence', true);
  h := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'partition_key', 'artist:34000000-0000-4000-8000-000000000001', 'seq', 1, 'base_seq', 0,
      'object_path', '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000001/1.sae',
      'sha256', lpad(to_hex(1401), 64, '0'), 'size_bytes', 1000, 'signature', repeat('A', 86) || '==',
      'manifest_meta', '{}'::jsonb),
    pg_catalog.jsonb_build_object(
      'partition_key', 'artist:34000000-0000-4000-8000-000000000002:spotify', 'seq', 1, 'base_seq', 0,
      'object_path', '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000002/svc-spotify-1.sae',
      'sha256', lpad(to_hex(1402), 64, '0'), 'size_bytes', 1000, 'signature', repeat('A', 86) || '==',
      'lease_id', l ->> 'lease_id', 'fence', (l ->> 'fence')::bigint));
  r := public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
                            '64000000-0000-4000-8000-000000000001', 'merge_artist', 'Merge check', h);
  IF (r ->> 'replayed')::boolean OR pg_catalog.jsonb_array_length(r -> 'heads') <> 2 THEN
    RAISE EXCEPTION 'C02 FAIL: bundle_commit answered %', r;
  END IF;
  r := public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
                            '64000000-0000-4000-8000-000000000001', 'merge_artist', 'Merge check', h);
  IF NOT (r ->> 'replayed')::boolean THEN RAISE EXCEPTION 'C02 FAIL: a retry of the same bundle did not replay: %', r; END IF;
  BEGIN
    PERFORM public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
      '64000000-0000-4000-8000-000000000001', 'merge_artist', 'Merge check',
      pg_catalog.jsonb_build_array(h -> 0));
    RAISE EXCEPTION 'C02 FAIL: the same change id with other heads was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_CONFLICT%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;

  -- C02 (feed). the v2 feed shows both heads tagged with the change.
  IF (SELECT count(*) FROM public.edition_heads_since_v2('24000000-0000-4000-8000-000000000001', NULL) f
      WHERE f.change_id = '64000000-0000-4000-8000-000000000001' AND cardinality(f.change_partitions) = 2) <> 2 THEN
    RAISE EXCEPTION 'C02 FAIL: the v2 feed does not show both bundle heads with the change tag';
  END IF;

  -- C03. all or nothing: a fresh base head plus a STALE service head
  -- (base_seq 5, the head is at 1) is refused E_BUNDLE_STALE.
  BEGIN
    PERFORM public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
      '64000000-0000-4000-8000-000000000002', 'merge_artist', 'Stale check',
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'partition_key', 'artist:34000000-0000-4000-8000-000000000002', 'seq', 1, 'base_seq', 0,
          'object_path', '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000002/1.sae',
          'sha256', lpad(to_hex(1403), 64, '0'), 'size_bytes', 1000, 'signature', repeat('A', 86) || '=='),
        pg_catalog.jsonb_build_object(
          'partition_key', 'artist:34000000-0000-4000-8000-000000000002:spotify', 'seq', 6, 'base_seq', 5,
          'object_path', '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000002/svc-spotify-6.sae',
          'sha256', lpad(to_hex(1404), 64, '0'), 'size_bytes', 1000, 'signature', repeat('A', 86) || '==',
          'lease_id', l ->> 'lease_id', 'fence', (l ->> 'fence')::bigint)));
    RAISE EXCEPTION 'C03 FAIL: a bundle with a stale head was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_STALE%' THEN RAISE EXCEPTION 'C03 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;

  -- C05. status / cancel: committed for the landed change, missing for an
  -- unknown one; cancelling an unknown change records a tombstone, after which
  -- its bundle_commit is E_BUNDLE_CANCELLED and its status reads cancelled;
  -- cancelling a landed change answers committed and records nothing.
  IF public.bundle_commit_status('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
       '64000000-0000-4000-8000-000000000001') ->> 'state' <> 'committed'
     OR public.bundle_commit_status('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
       '64000000-0000-4000-8000-000000000003') ->> 'state' <> 'missing' THEN
    RAISE EXCEPTION 'C05 FAIL: bundle_commit_status does not answer committed / missing';
  END IF;
  IF public.bundle_cancel('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
       '64000000-0000-4000-8000-000000000001') ->> 'state' <> 'committed' THEN
    RAISE EXCEPTION 'C05 FAIL: cancelling a landed change did not answer committed';
  END IF;
  IF public.bundle_cancel('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
       '64000000-0000-4000-8000-000000000003') ->> 'state' <> 'cancelled' THEN
    RAISE EXCEPTION 'C05 FAIL: cancelling an unknown change did not answer cancelled';
  END IF;
  BEGIN
    PERFORM public.bundle_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
      '64000000-0000-4000-8000-000000000003', 'merge_artist', 'Late check',
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'partition_key', 'artist:34000000-0000-4000-8000-000000000002', 'seq', 1, 'base_seq', 0,
        'object_path', '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000002/1.sae',
        'sha256', lpad(to_hex(1405), 64, '0'), 'size_bytes', 1000, 'signature', repeat('A', 86) || '==')));
    RAISE EXCEPTION 'C05 FAIL: a cancelled change id was committed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_BUNDLE_CANCELLED%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  IF public.bundle_commit_status('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
       '64000000-0000-4000-8000-000000000003') ->> 'state' <> 'cancelled' THEN
    RAISE EXCEPTION 'C05 FAIL: a cancelled change does not read cancelled';
  END IF;

  -- C06. an ordinary service commit after the bundle clears the change tag.
  r := public.service_edition_commit('24000000-0000-4000-8000-000000000001', '44000000-0000-4000-8000-000000000001',
         'artist:34000000-0000-4000-8000-000000000002:spotify', 2, 1,
         '24000000-0000-4000-8000-000000000001/34000000-0000-4000-8000-000000000002/svc-spotify-2.sae',
         lpad(to_hex(1406), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb,
         (l ->> 'lease_id')::uuid, (l ->> 'fence')::bigint);
END
$$;

RESET ROLE;
DO $$
BEGIN
  -- C02 (rows). both heads tagged, with the commit-time sender snapshot; the
  -- bundle row; the lease's committed seqs.
  IF NOT EXISTS (SELECT 1 FROM public.edition_heads h
                 WHERE h.org_id = '24000000-0000-4000-8000-000000000001'
                   AND h.partition_key = 'artist:34000000-0000-4000-8000-000000000001'
                   AND h.seq = 1 AND h.change_id = '64000000-0000-4000-8000-000000000001'
                   AND h.change_partitions = ARRAY['artist:34000000-0000-4000-8000-000000000001',
                                                   'artist:34000000-0000-4000-8000-000000000002:spotify']
                   AND h.sender_device_id = '54000000-0000-4000-8000-000000000001' AND h.sender_public_key = 'pk-W'
                   AND h.lease_id IS NULL) THEN
    RAISE EXCEPTION 'C02 FAIL: the base head is not tagged with the change and the sender snapshot';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bundle_commits b
                 WHERE b.change_id = '64000000-0000-4000-8000-000000000001'
                   AND b.org_id = '24000000-0000-4000-8000-000000000001'
                   AND b.device_id = '54000000-0000-4000-8000-000000000001'
                   AND cardinality(b.partitions) = 2) THEN
    RAISE EXCEPTION 'C02 FAIL: bundle_commits has no row for the change';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.capture_leases l
                 WHERE l.org_id = '24000000-0000-4000-8000-000000000001' AND l.service = 'spotify'
                   AND l.committed_seqs = ARRAY[1::bigint, 2::bigint]) THEN
    RAISE EXCEPTION 'C02 FAIL: the reorganise lease did not record seqs {1,2}';
  END IF;
  -- C03 (rows). the refused bundle moved nothing: ART2 has no base head.
  IF EXISTS (SELECT 1 FROM public.edition_heads h
             WHERE h.org_id = '24000000-0000-4000-8000-000000000001'
               AND h.partition_key = 'artist:34000000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION 'C03 FAIL: a refused bundle moved a head';
  END IF;
  -- C05 (rows). the tombstone exists; the landed change has none.
  IF NOT EXISTS (SELECT 1 FROM public.bundle_cancels c WHERE c.change_id = '64000000-0000-4000-8000-000000000003')
     OR EXISTS (SELECT 1 FROM public.bundle_cancels c WHERE c.change_id = '64000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'C05 FAIL: bundle_cancels does not hold exactly the cancelled change';
  END IF;
  -- C06 (rows). the ordinary commit cleared the tag on the service head only.
  IF NOT EXISTS (SELECT 1 FROM public.edition_heads h
                 WHERE h.org_id = '24000000-0000-4000-8000-000000000001'
                   AND h.partition_key = 'artist:34000000-0000-4000-8000-000000000002:spotify'
                   AND h.seq = 2 AND h.change_id IS NULL AND h.change_partitions IS NULL) THEN
    RAISE EXCEPTION 'C06 FAIL: an ordinary commit did not clear the change tag';
  END IF;
END
$$;

SELECT '0014 CHECKS PASSED' AS result;

ROLLBACK;
