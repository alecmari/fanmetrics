-- ===========================================================================
-- 0010 editions -- BEHAVIOURAL CHECKS (self-contained, rolled back)
--
-- Run on sa-STAGING only, after 0010_editions.sql is applied, as the SQL
-- editor / postgres role (e.g. Supabase MCP execute_sql). NEVER on sa-prod:
-- although everything is rolled back, it inserts into auth.users.
--
-- The whole file is ONE transaction that ends in ROLLBACK. It seeds a
-- throwaway world, then switches identity the way the 0007/0008 probes do:
--     SELECT set_config('request.jwt.claims', '{"sub":"<uuid>"}', true);
--     SET LOCAL ROLE authenticated;
-- and back with RESET ROLE for seeding / log inspection. Every check is a DO
-- block that RAISEs 'Cnn FAIL: ...' on failure, so the first failure aborts
-- the transaction with a message naming the check. Success = the final
-- SELECT returns '0010 CHECKS PASSED' (then ROLLBACK discards everything).
-- On a FAILURE the session is left in an aborted transaction: issue ROLLBACK
-- before anything else (nothing was committed either way).
--
-- Replayed locally 2026-09-30 against 0001-0010 in PGlite (auth/storage/role
-- stubs as in tests/helpers/pglite-replay.js): PASSED, 0010 re-applied twice
-- cleanly, and two deliberate mutations (writer gate removed; C05 token
-- changed) were each caught by C01 / C05.
--
-- A GUC is not a JWT: these checks prove the policies and RPC bodies resolve
-- authority from database state; they cannot prove token issuance. Storage
-- policies are checked through the predicate functions they call
-- (sync_authz.can_read_edition_object / can_write_edition_object) rather than
-- through real uploads; C15 checks that the four policies exist and call them.
--
-- World:
--   ORG1  owner O1 (devices W = evidence writer, N = non-writer),
--         viewer V1 (device VI, no artist grants), artist member A1 (grant ART1)
--         artists ART1, ART2
--   ORG2  owner O2 (device X = evidence writer), artist ART3
-- ===========================================================================

BEGIN;

-- --- seed (postgres) ---------------------------------------------------------
INSERT INTO auth.users (id, email, email_confirmed_at, aud, role) VALUES
  ('10000000-0000-4000-8000-000000000001', 'o1-0010@example.invalid', now(), 'authenticated', 'authenticated'),
  ('10000000-0000-4000-8000-000000000002', 'v1-0010@example.invalid', now(), 'authenticated', 'authenticated'),
  ('10000000-0000-4000-8000-000000000003', 'a1-0010@example.invalid', now(), 'authenticated', 'authenticated'),
  ('10000000-0000-4000-8000-000000000004', 'o2-0010@example.invalid', now(), 'authenticated', 'authenticated');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('20000000-0000-4000-8000-000000000001', '0010 check org 1', '10000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002', '0010 check org 2', '10000000-0000-4000-8000-000000000004');

INSERT INTO public.licenses (org_id) VALUES
  ('20000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002');

INSERT INTO public.org_members (org_id, user_id, role, status, joined_at) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'owner',  'active', now()),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'viewer', 'active', now()),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'artist', 'active', now()),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004', 'owner',  'active', now());

INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000004');

INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Check Artist 1'),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', 'Check Artist 2'),
  ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', 'Check Artist 3');

INSERT INTO public.artist_access (org_id, subject_user_id, artist_id, mode) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003',
   '30000000-0000-4000-8000-000000000001', 'grant');

-- The 0007 SD-60 guard requires the ORG OWNER as auth.uid() to land a writer.
SELECT set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000001"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('50000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'pk-W', 'W writer', now());
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label) VALUES
  ('50000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'pk-N', 'N non-writer'),
  ('50000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000003', 'pk-VI', 'VI viewer');
SELECT set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000004"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('50000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-000000000004', '40000000-0000-4000-8000-000000000004', 'pk-X', 'X writer', now());

-- --- ORG2 gets one head, committed by its own writer ---------------------------
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.edition_commit('20000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000004',
         'artist:30000000-0000-4000-8000-000000000003', 1,
         '20000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000003/1.sae',
         repeat('c', 64), 1000, repeat('A', 86) || '==', '{"format":1}'::jsonb);
  IF (r ->> 'replayed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'C00 FAIL: ORG2 writer commit did not land: %', r;
  END IF;
END
$$;

-- ===========================================================================
-- As O1 from here until noted.
-- ===========================================================================
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;

-- C01. A NON-WRITER DEVICE CANNOT COMMIT -- the org OWNER on install N.
DO $$
BEGIN
  BEGIN
    PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002',
      'org', 1, '20000000-0000-4000-8000-000000000001/org/1.sae',
      repeat('a', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%E_EDITION_NOT_WRITER%' AND SQLSTATE = '42501' THEN RETURN; END IF;
    RAISE EXCEPTION 'C01 FAIL: wrong refusal for non-writer: % (%)', SQLERRM, SQLSTATE;
  END;
  RAISE EXCEPTION 'C01 FAIL: non-writer install committed an edition';
END
$$;

-- C02. WRITER HAPPY PATH -- three partitions land.
DO $$
DECLARE r jsonb;
BEGIN
  r := public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
         'artist:30000000-0000-4000-8000-000000000001', 1,
         '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/1.sae',
         repeat('a', 64), 1000, repeat('A', 86) || '==',
         '{"format":1,"writer_head":"063","built_at":"2026-09-30T10:00:00Z","as_of":{"spotify":"2026-09-30T09:00:00Z","instagram":null}}'::jsonb);
  IF (r ->> 'replayed')::boolean IS DISTINCT FROM false OR (r ->> 'seq')::bigint <> 1 THEN
    RAISE EXCEPTION 'C02 FAIL: ART1 seq 1 did not land: %', r;
  END IF;
  PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
         'artist:30000000-0000-4000-8000-000000000002', 1,
         '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000002/1.sae',
         repeat('d', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
         'org', 1, '20000000-0000-4000-8000-000000000001/org/1.sae',
         repeat('e', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
END
$$;

-- C03. AN EQUAL RETRY IS A NO-OP.
DO $$
DECLARE r jsonb; before_at timestamptz; after_at timestamptz;
BEGIN
  SELECT h.committed_at INTO before_at FROM public.edition_heads h
  WHERE h.org_id = '20000000-0000-4000-8000-000000000001'
    AND h.partition_key = 'artist:30000000-0000-4000-8000-000000000001';
  r := public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
         'artist:30000000-0000-4000-8000-000000000001', 1,
         '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/1.sae',
         repeat('a', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  IF (r ->> 'replayed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'C03 FAIL: equal retry was not reported as replayed: %', r;
  END IF;
  SELECT h.committed_at INTO after_at FROM public.edition_heads h
  WHERE h.org_id = '20000000-0000-4000-8000-000000000001'
    AND h.partition_key = 'artist:30000000-0000-4000-8000-000000000001';
  IF after_at IS DISTINCT FROM before_at THEN
    RAISE EXCEPTION 'C03 FAIL: equal retry rewrote the head (committed_at % -> %)', before_at, after_at;
  END IF;
END
$$;

-- C04. EQUAL SEQ WITH A DIFFERENT SHA IS A CONFLICT, NOT A NO-OP.
DO $$
BEGIN
  BEGIN
    PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
      'artist:30000000-0000-4000-8000-000000000001', 1,
      '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/1b.sae',
      repeat('f', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%E_EDITION_SEQ_CONFLICT%' THEN RETURN; END IF;
    RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM;
  END;
  RAISE EXCEPTION 'C04 FAIL: equal seq with a different sha was accepted';
END
$$;

-- C05. A LOWER SEQ IS REFUSED (after moving the head to 2).
DO $$
BEGIN
  PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
    'artist:30000000-0000-4000-8000-000000000001', 2,
    '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/2.sae',
    repeat('b', 64), 2000, repeat('A', 86) || '==', '{}'::jsonb);
  BEGIN
    PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
      'artist:30000000-0000-4000-8000-000000000001', 1,
      '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/1.sae',
      repeat('a', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%E_EDITION_SEQ_STALE%' THEN RETURN; END IF;
    RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM;
  END;
  RAISE EXCEPTION 'C05 FAIL: a lower seq was accepted';
END
$$;

-- C06. SHAPE REFUSALS (each must carry its own token).
DO $$
DECLARE
  cases text[][] := ARRAY[
    -- partition, path, sha, size, manifest, expected token
    ARRAY['artist:30000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000002/9.sae',
          repeat('a', 64), '1000', '{}', 'E_EDITION_PATH_INVALID'],
    ARRAY['artist:30000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/../x',
          repeat('a', 64), '1000', '{}', 'E_EDITION_PATH_INVALID'],
    ARRAY['artist:30000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/9.sae',
          repeat('a', 64), '1000', '{"streams":123}', 'E_EDITION_MANIFEST_INVALID'],
    ARRAY['artist:30000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/9.sae',
          repeat('a', 64), '1000', '{"as_of":{"spotify":41234}}', 'E_EDITION_MANIFEST_INVALID'],
    ARRAY['artist:30000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/9.sae',
          repeat('a', 64), '47185920', '{}', 'E_EDITION_TOO_LARGE'],
    ARRAY['artist:30000000-0000-4000-8000-000000000001',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/9.sae',
          'ABC', '1000', '{}', 'E_EDITION_HASH_INVALID'],
    ARRAY['artist:30000000-0000-4000-8000-000000000003',
          '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000003/9.sae',
          repeat('a', 64), '1000', '{}', 'E_EDITION_ARTIST_UNKNOWN'],
    ARRAY['artists:bogus',
          '20000000-0000-4000-8000-000000000001/org/9.sae',
          repeat('a', 64), '1000', '{}', 'E_EDITION_PARTITION_INVALID']
  ];
  i int;
  hit boolean;
BEGIN
  FOR i IN 1 .. array_length(cases, 1) LOOP
    hit := false;
    BEGIN
      PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
        cases[i][1], 9, cases[i][2], cases[i][3], cases[i][4]::bigint,
        repeat('A', 86) || '==', cases[i][5]::jsonb);
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE '%' || cases[i][6] || '%' THEN
        RAISE EXCEPTION 'C06 FAIL: case % expected % but got: %', i, cases[i][6], SQLERRM;
      END IF;
      hit := true;
    END;
    IF NOT hit THEN
      RAISE EXCEPTION 'C06 FAIL: case % (expected %) was accepted', i, cases[i][6];
    END IF;
  END LOOP;
  -- bad signature
  BEGIN
    PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
      'org', 9, '20000000-0000-4000-8000-000000000001/org/9.sae', repeat('a', 64), 1000, 'not-a-sig', '{}'::jsonb);
    RAISE EXCEPTION 'C06 FAIL: malformed signature was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_SIGNATURE_INVALID%' THEN
      RAISE EXCEPTION 'C06 FAIL: malformed signature: %', SQLERRM;
    END IF;
  END;
END
$$;

-- C07. DIRECT TABLE WRITES ARE DENIED TO CLIENTS (privilege layer).
DO $$
BEGIN
  BEGIN
    INSERT INTO public.edition_heads (org_id, partition_key, seq, object_path, sha256, size_bytes, signature)
    VALUES ('20000000-0000-4000-8000-000000000001', 'org', 99,
            '20000000-0000-4000-8000-000000000001/org/99.sae', repeat('a', 64), 1, repeat('A', 86) || '==');
    RAISE EXCEPTION 'C07 FAIL: authenticated inserted into edition_heads directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM public.edition_log;
    RAISE EXCEPTION 'C07 FAIL: authenticated can read edition_log';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

-- C08. artist_ensure: writer-only, idempotent on local_ref.
DO $$
DECLARE r1 jsonb; r2 jsonb;
BEGIN
  r1 := public.edition_artist_ensure('20000000-0000-4000-8000-000000000001',
          '40000000-0000-4000-8000-000000000001', 'acct-0010-check', 'Ensured Artist');
  r2 := public.edition_artist_ensure('20000000-0000-4000-8000-000000000001',
          '40000000-0000-4000-8000-000000000001', 'acct-0010-check', 'Ensured Artist Renamed');
  IF (r1 ->> 'created')::boolean IS DISTINCT FROM true
     OR (r2 ->> 'created')::boolean IS DISTINCT FROM false
     OR r1 ->> 'artist_id' IS DISTINCT FROM r2 ->> 'artist_id' THEN
    RAISE EXCEPTION 'C08 FAIL: ensure not idempotent: % / %', r1, r2;
  END IF;
  BEGIN
    PERFORM public.edition_artist_ensure('20000000-0000-4000-8000-000000000001',
      '40000000-0000-4000-8000-000000000002', 'acct-0010-other', 'X');
    RAISE EXCEPTION 'C08 FAIL: non-writer install created an artist';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_NOT_WRITER%' THEN RAISE EXCEPTION 'C08 FAIL: %', SQLERRM; END IF;
  END;
END
$$;

-- C09. STORAGE WRITE PREDICATE: owner yes on own org, no on another org, no on
-- a malformed path, no for an unknown artist.
DO $$
BEGIN
  IF NOT sync_authz.can_write_edition_object('editions',
       '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/3.sae') THEN
    RAISE EXCEPTION 'C09 FAIL: owner cannot write own artist path';
  END IF;
  IF NOT sync_authz.can_write_edition_object('covers',
       '20000000-0000-4000-8000-000000000001/org/abc123.jpg') THEN
    RAISE EXCEPTION 'C09 FAIL: owner cannot write own org cover path';
  END IF;
  IF sync_authz.can_write_edition_object('editions',
       '20000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000003/9.sae') THEN
    RAISE EXCEPTION 'C09 FAIL: O1 may write ORG2 path';
  END IF;
  IF sync_authz.can_write_edition_object('editions', '20000000-0000-4000-8000-000000000001/x/../../y') THEN
    RAISE EXCEPTION 'C09 FAIL: malformed path writable';
  END IF;
  IF sync_authz.can_write_edition_object('editions',
       '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000003/9.sae') THEN
    RAISE EXCEPTION 'C09 FAIL: ORG2 artist under ORG1 prefix writable';
  END IF;
  IF sync_authz.can_write_edition_object('avatars',
       '20000000-0000-4000-8000-000000000001/org/9.sae') THEN
    RAISE EXCEPTION 'C09 FAIL: foreign bucket writable through edition predicate';
  END IF;
END
$$;

-- C10. PRUNE keeps the newest 3 per partition and returns the rest.
DO $$
DECLARE n int; paths text[];
BEGIN
  PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
    'artist:30000000-0000-4000-8000-000000000001', s,
    '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/' || s || '.sae',
    lpad(to_hex(s), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb)
  FROM generate_series(3, 5) AS s;

  SELECT count(*), array_agg(p.object_path ORDER BY p.seq) INTO n, paths
  FROM public.edition_prune('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001') AS p;
  IF n <> 2 OR paths <> ARRAY[
       '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/1.sae',
       '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/2.sae'] THEN
    RAISE EXCEPTION 'C10 FAIL: prune returned % rows: %', n, paths;
  END IF;
  BEGIN
    PERFORM * FROM public.edition_prune('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'C10 FAIL: non-writer install pruned';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_NOT_WRITER%' THEN RAISE EXCEPTION 'C10 FAIL: %', SQLERRM; END IF;
  END;
END
$$;

-- C11. edition_log IS APPEND-ONLY even for the table owner (only pruned_at moves).
RESET ROLE;
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM public.edition_log
  WHERE org_id = '20000000-0000-4000-8000-000000000001'
    AND partition_key = 'artist:30000000-0000-4000-8000-000000000001';
  IF n <> 5 THEN
    RAISE EXCEPTION 'C11 FAIL: expected 5 log rows for ART1 (replay must not append), found %', n;
  END IF;
  BEGIN
    UPDATE public.edition_log SET sha256 = repeat('9', 64)
    WHERE org_id = '20000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'C11 FAIL: edition_log row rewritten';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE '%E_EDITION_LOG_APPEND_ONLY%' THEN RAISE EXCEPTION 'C11 FAIL: %', SQLERRM; END IF;
  END;
END
$$;

-- ===========================================================================
-- As V1 (viewer of ORG1, no artist grants).
-- ===========================================================================
SELECT set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;

-- C12. A VIEWER CANNOT SEE ANOTHER ORG'S HEADS (RPC, table, storage).
DO $$
DECLARE n int;
BEGIN
  BEGIN
    PERFORM * FROM public.edition_heads_since('20000000-0000-4000-8000-000000000002', NULL);
    RAISE EXCEPTION 'C12 FAIL: viewer read ORG2 heads through the RPC';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_NOT_ENTITLED%' THEN RAISE EXCEPTION 'C12 FAIL: %', SQLERRM; END IF;
  END;
  SELECT count(*) INTO n FROM public.edition_heads WHERE org_id = '20000000-0000-4000-8000-000000000002';
  IF n <> 0 THEN
    RAISE EXCEPTION 'C12 FAIL: viewer sees % ORG2 head rows directly', n;
  END IF;
  IF sync_authz.can_read_edition_object('editions',
       '20000000-0000-4000-8000-000000000002/30000000-0000-4000-8000-000000000003/1.sae') THEN
    RAISE EXCEPTION 'C12 FAIL: viewer may read an ORG2 storage object';
  END IF;
  -- Inside their own org, a grant-less viewer sees the org partition only.
  SELECT count(*) INTO n FROM public.edition_heads_since('20000000-0000-4000-8000-000000000001', NULL) h
  WHERE h.partition_key <> 'org';
  IF n <> 0 THEN
    RAISE EXCEPTION 'C12 FAIL: grant-less viewer sees % artist partitions', n;
  END IF;
  SELECT count(*) INTO n FROM public.edition_heads_since('20000000-0000-4000-8000-000000000001', NULL) h
  WHERE h.partition_key = 'org' AND h.writer_public_key = 'pk-W' AND h.writer_active;
  IF n <> 1 THEN
    RAISE EXCEPTION 'C12 FAIL: viewer does not see the org partition with the writer key';
  END IF;
  -- And a viewer device is not a writer.
  BEGIN
    PERFORM public.edition_commit('20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003',
      'org', 50, '20000000-0000-4000-8000-000000000001/org/50.sae',
      repeat('a', 64), 1000, repeat('A', 86) || '==', '{}'::jsonb);
    RAISE EXCEPTION 'C12 FAIL: viewer device committed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_NOT_WRITER%' THEN RAISE EXCEPTION 'C12 FAIL: %', SQLERRM; END IF;
  END;
  IF sync_authz.can_write_edition_object('editions', '20000000-0000-4000-8000-000000000001/org/50.sae') THEN
    RAISE EXCEPTION 'C12 FAIL: viewer may write a storage object';
  END IF;
END
$$;

-- ===========================================================================
-- As A1 (artist member of ORG1, grant on ART1 only).
-- ===========================================================================
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000003"}', true);
SET LOCAL ROLE authenticated;

-- C13. AN ARTIST MEMBER SEES ONLY THEIR ARTIST PARTITION.
DO $$
DECLARE keys text[];
BEGIN
  SELECT array_agg(h.partition_key ORDER BY h.partition_key) INTO keys
  FROM public.edition_heads_since('20000000-0000-4000-8000-000000000001', NULL) h;
  IF keys IS DISTINCT FROM ARRAY['artist:30000000-0000-4000-8000-000000000001'] THEN
    RAISE EXCEPTION 'C13 FAIL: artist member sees partitions %', keys;
  END IF;
  SELECT array_agg(h.partition_key ORDER BY h.partition_key) INTO keys
  FROM public.edition_heads h;
  IF keys IS DISTINCT FROM ARRAY['artist:30000000-0000-4000-8000-000000000001'] THEN
    RAISE EXCEPTION 'C13 FAIL: artist member reads head rows %', keys;
  END IF;
  IF NOT sync_authz.can_read_edition_object('editions',
       '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000001/5.sae') THEN
    RAISE EXCEPTION 'C13 FAIL: artist member cannot read own artist object';
  END IF;
  IF sync_authz.can_read_edition_object('editions',
       '20000000-0000-4000-8000-000000000001/30000000-0000-4000-8000-000000000002/1.sae')
     OR sync_authz.can_read_edition_object('editions', '20000000-0000-4000-8000-000000000001/org/1.sae')
     OR sync_authz.can_read_edition_object('covers', '20000000-0000-4000-8000-000000000001/org/abc.jpg') THEN
    RAISE EXCEPTION 'C13 FAIL: artist member may read another artist or the org-level path';
  END IF;
  -- since filter: nothing newer than far future.
  IF EXISTS (SELECT 1 FROM public.edition_heads_since('20000000-0000-4000-8000-000000000001', now() + interval '1 day')) THEN
    RAISE EXCEPTION 'C13 FAIL: since filter returned rows from the future';
  END IF;
END
$$;

-- ===========================================================================
-- As anon.
-- ===========================================================================
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SET LOCAL ROLE anon;

-- C14. ANON HOLDS NOTHING.
DO $$
BEGIN
  BEGIN
    PERFORM * FROM public.edition_heads_since('20000000-0000-4000-8000-000000000001', NULL);
    RAISE EXCEPTION 'C14 FAIL: anon executed edition_heads_since';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

-- ===========================================================================
-- Catalog (postgres).
-- ===========================================================================
RESET ROLE;

-- C15. BUCKETS PRIVATE + CAPPED; STORAGE POLICIES PRESENT AND ROUTED THROUGH
-- THE PREDICATES.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'editions' AND public = false AND file_size_limit = 47185920)
     OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'covers' AND public = false AND file_size_limit < 47185920) THEN
    RAISE EXCEPTION 'C15 FAIL: bucket shape';
  END IF;
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects'
        AND policyname LIKE 'sa_edition_objects_%'
        AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%edition_object%') <> 4 THEN
    RAISE EXCEPTION 'C15 FAIL: storage policies missing or not routed through the edition predicates';
  END IF;
END
$$;

SELECT '0010 CHECKS PASSED' AS result;

ROLLBACK;
