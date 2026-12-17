-- ===========================================================================
-- 0011 editions fixes -- BEHAVIOURAL CHECKS (self-contained, rolled back)
--
-- Run on sa-STAGING only, after 0011_editions_fixes.sql is applied, as the SQL
-- editor / postgres role. NEVER on sa-prod: although everything is rolled
-- back, it inserts into auth.users. Same conventions as
-- 0010_editions_checks.sql: ONE transaction ending in ROLLBACK, identity
-- switched with request.jwt.claims + SET LOCAL ROLE authenticated, each check
-- a DO block raising 'Cnn FAIL: ...'. Success = the final SELECT returns
-- '0011 CHECKS PASSED'. On failure, ROLLBACK before anything else.
--
-- NOTE: after 0011, re-running 0010_editions_checks.sql is not meaningful: it
-- commits the same sha256 into two partitions (now E_EDITION_OBJECT_REUSED).
-- This file supersedes it for a project on 0011.
--
-- Storage policies are checked through the predicate functions they call
-- (can_write_edition_object / can_delete_edition_object); no storage.objects
-- row is written.
--
-- World: ORG owner O (device W = writer), admin AD (device AW), viewer V
--        (device VW); artists ART1, ART2 (ART2 is deleted in C06).
-- ===========================================================================

BEGIN;

INSERT INTO auth.users (id, email, email_confirmed_at, aud, role) VALUES
  ('11000000-0000-4000-8000-000000000001', 'o-0011@example.invalid',  now(), 'authenticated', 'authenticated'),
  ('11000000-0000-4000-8000-000000000002', 'ad-0011@example.invalid', now(), 'authenticated', 'authenticated'),
  ('11000000-0000-4000-8000-000000000003', 'v-0011@example.invalid',  now(), 'authenticated', 'authenticated');

INSERT INTO public.orgs (id, name, owner_user_id) VALUES
  ('21000000-0000-4000-8000-000000000001', '0011 check org', '11000000-0000-4000-8000-000000000001');
INSERT INTO public.licenses (org_id) VALUES ('21000000-0000-4000-8000-000000000001');
INSERT INTO public.org_members (org_id, user_id, role, status, joined_at) VALUES
  ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000001', 'owner',  'active', now()),
  ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000002', 'admin',  'active', now()),
  ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000003', 'viewer', 'active', now());
INSERT INTO public.license_seats (org_id, user_id) VALUES
  ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000001'),
  ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000002'),
  ('21000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000003');
INSERT INTO public.artists (id, org_id, display_name) VALUES
  ('31000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001', '0011 Artist 1'),
  ('31000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000001', '0011 Artist 2');

SELECT set_config('request.jwt.claims', '{"sub":"11000000-0000-4000-8000-000000000001"}', true);
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label, evidence_writer_at) VALUES
  ('51000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000001',
   '11000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001', 'pk-W', 'W writer', now());
INSERT INTO public.devices (id, org_id, user_id, install_id, public_key, device_label) VALUES
  ('51000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000001',
   '11000000-0000-4000-8000-000000000002', '41000000-0000-4000-8000-000000000002', 'pk-AW', 'AW admin'),
  ('51000000-0000-4000-8000-000000000003', '21000000-0000-4000-8000-000000000001',
   '11000000-0000-4000-8000-000000000003', '41000000-0000-4000-8000-000000000003', 'pk-VW', 'VW viewer');

SET LOCAL ROLE authenticated;

-- C01. prune, commit, prune (r1-1): the second prune succeeds and re-offers.
DO $$
DECLARE n integer; s integer;
BEGIN
  FOR s IN 1..5 LOOP
    PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001',
      'org', s, '21000000-0000-4000-8000-000000000001/org/' || s || '.sae',
      lpad(to_hex(100 + s), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  END LOOP;
  SELECT count(*) INTO n FROM public.edition_prune('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001');
  IF n <> 2 THEN RAISE EXCEPTION 'C01 FAIL: first prune offered % paths, expected 2', n; END IF;
  PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001',
    'org', 6, '21000000-0000-4000-8000-000000000001/org/6.sae',
    lpad(to_hex(106), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
  SELECT count(*) INTO n FROM public.edition_prune('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001');
  IF n <> 3 THEN RAISE EXCEPTION 'C01 FAIL: second prune offered % paths, expected 3 (1, 2 re-offered + 3)', n; END IF;
END
$$;

-- C02. replay of an old object / wrong path (r2-2).
DO $$
BEGIN
  BEGIN
    PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001',
      'org', 7, '21000000-0000-4000-8000-000000000001/org/7.sae',
      lpad(to_hex(101), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
    RAISE EXCEPTION 'C02 FAIL: an old sha256 was accepted as a new head';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_OBJECT_REUSED%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001',
      'org', 7, '21000000-0000-4000-8000-000000000001/org/1.sae',
      lpad(to_hex(107), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
    RAISE EXCEPTION 'C02 FAIL: seq 7 committed at an old object path';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_PATH_INVALID%' THEN RAISE EXCEPTION 'C02 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
END
$$;

-- C03. storage predicates (r1-3): writer owner yes; admin AD (not the writer)
-- no; junk names no; committed object immutable; head never deletable.
DO $$
BEGIN
  IF NOT sync_authz.can_write_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/8.sae') THEN
    RAISE EXCEPTION 'C03 FAIL: the writer owner cannot upload the next edition';
  END IF;
  IF sync_authz.can_write_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/junk.bin')
     OR sync_authz.can_write_edition_object('covers', '21000000-0000-4000-8000-000000000001/31000000-0000-4000-8000-000000000001/junk.jpg')
     OR sync_authz.can_write_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/6.sae') THEN
    RAISE EXCEPTION 'C03 FAIL: a junk name or a committed edition object is writable';
  END IF;
  IF NOT sync_authz.can_write_edition_object('covers',
       '21000000-0000-4000-8000-000000000001/31000000-0000-4000-8000-000000000001/' || repeat('c', 40) || '-' || repeat('d', 16) || '.jpg') THEN
    RAISE EXCEPTION 'C03 FAIL: the writer owner cannot upload a well-formed cover';
  END IF;
  IF sync_authz.can_delete_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/6.sae') THEN
    RAISE EXCEPTION 'C03 FAIL: the current head object is deletable';
  END IF;
  IF NOT sync_authz.can_delete_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/1.sae') THEN
    RAISE EXCEPTION 'C03 FAIL: the writer owner cannot delete a pruned object';
  END IF;
END
$$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"11000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF sync_authz.can_write_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/8.sae')
     OR sync_authz.can_delete_edition_object('editions', '21000000-0000-4000-8000-000000000001/org/1.sae') THEN
    RAISE EXCEPTION 'C03 FAIL: an admin who does not hold the writer device can write or delete edition objects';
  END IF;
END
$$;

-- C04. designation is owner/admin-only (r2-1): the owner cannot designate the viewer's device.
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"11000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.device_set_writer('21000000-0000-4000-8000-000000000001', '51000000-0000-4000-8000-000000000003');
    RAISE EXCEPTION 'C04 FAIL: a viewer''s device was designated evidence writer';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_WRITER_ROLE%' THEN RAISE EXCEPTION 'C04 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  -- hand the designation to the admin's device, and have it commit once
  PERFORM public.device_set_writer('21000000-0000-4000-8000-000000000001', '51000000-0000-4000-8000-000000000002');
END
$$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"11000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000002',
    'org', 7, '21000000-0000-4000-8000-000000000001/org/7.sae',
    lpad(to_hex(107), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
END
$$;

-- C05. demoting the writer (role -> viewer) clears the designation and every
-- writer power; writer_active reads false.
RESET ROLE;
UPDATE public.org_members SET role = 'viewer'
 WHERE org_id = '21000000-0000-4000-8000-000000000001' AND user_id = '11000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.devices WHERE id = '51000000-0000-4000-8000-000000000002' AND evidence_writer_at IS NOT NULL) THEN
    RAISE EXCEPTION 'C05 FAIL: demoted writer still carries evidence_writer_at';
  END IF;
END
$$;
SELECT set_config('request.jwt.claims', '{"sub":"11000000-0000-4000-8000-000000000002"}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE v boolean;
BEGIN
  BEGIN
    PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000002',
      'org', 8, '21000000-0000-4000-8000-000000000001/org/8.sae',
      lpad(to_hex(108), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
    RAISE EXCEPTION 'C05 FAIL: demoted writer committed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%E_EDITION_NOT_WRITER%' THEN RAISE EXCEPTION 'C05 FAIL: wrong refusal: %', SQLERRM; END IF;
  END;
  SELECT h.writer_active INTO v FROM public.edition_heads_since('21000000-0000-4000-8000-000000000001', NULL) h
   WHERE h.partition_key = 'org';
  IF v IS DISTINCT FROM false THEN RAISE EXCEPTION 'C05 FAIL: writer_active is % after demotion', v; END IF;
END
$$;

-- C06. head-less partition (artist deleted) is wholly offered by prune (r2-3).
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"11000000-0000-4000-8000-000000000001"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.device_set_writer('21000000-0000-4000-8000-000000000001', '51000000-0000-4000-8000-000000000001');
  PERFORM public.edition_commit('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001',
    'artist:31000000-0000-4000-8000-000000000002', 1,
    '21000000-0000-4000-8000-000000000001/31000000-0000-4000-8000-000000000002/1.sae',
    lpad(to_hex(201), 64, '0'), 1000, repeat('A', 86) || '==', '{}'::jsonb);
END
$$;
RESET ROLE;
DELETE FROM public.artists WHERE id = '31000000-0000-4000-8000-000000000002';
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.edition_prune('21000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000001') p
    WHERE p.object_path = '21000000-0000-4000-8000-000000000001/31000000-0000-4000-8000-000000000002/1.sae') THEN
    RAISE EXCEPTION 'C06 FAIL: a deleted artist''s only edition is not offered by prune';
  END IF;
END
$$;

-- C07. deleting an auth user who committed an edition (r1-2).
-- The committing device is deleted first ONLY because this script runs in one
-- transaction: for an edition_log row inserted by the SAME transaction,
-- Postgres re-checks every FK on any update, so the two cascaded SET NULLs of
-- one statement (device + user) would trip each other. Across transactions --
-- every real deletion -- the single DELETE FROM auth.users succeeds (proved in
-- tests/platform-migration-0011.test.js).
RESET ROLE;
DELETE FROM public.devices WHERE id = '51000000-0000-4000-8000-000000000002';
DELETE FROM auth.users WHERE id = '11000000-0000-4000-8000-000000000002';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.edition_log
                 WHERE org_id = '21000000-0000-4000-8000-000000000001' AND seq = 7
                   AND partition_key = 'org' AND committed_by IS NULL) THEN
    RAISE EXCEPTION 'C07 FAIL: committed_by was not nulled by the user delete';
  END IF;
END
$$;

SELECT '0011 CHECKS PASSED' AS result;

ROLLBACK;
