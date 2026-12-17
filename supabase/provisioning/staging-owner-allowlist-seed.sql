-- ============================================================================
-- ONE-TIME PROVISIONING — sa-staging owner bootstrap-allowlist seed
-- ============================================================================
-- Status: PROVISIONING STEP, NOT A PLATFORM MIGRATION. This file is NOT part of
-- the portable supabase/platform-migrations/ stream and must never be applied
-- to a project by replaying that stream. It is applied exactly once, by the
-- directing session, via Supabase MCP execute_sql, to a NAMED project, after
-- 0006_inapp_identity.sql has been applied there.
--
-- Why it exists: SD-21/SD-49 prohibit hard-coding an account id into a portable
-- prod migration. 0006 originally carried this seed inline; it was extracted
-- here on 2026-08-09 (FU-SY-7). The UUID below is the owner account
-- (ava@greendoor.example) ON SA-STAGING (zzfakestagingrefabcd). A different
-- project requires a different, owner-reviewed operator input — do not reuse
-- this file's UUID on sa-prod without the FU-SY-9 step-8 owner ruling and a
-- prod-side identity check.
--
-- Both blocks are verbatim from the extracted 0006 seed (byte-preserved except
-- this header): the idempotent INSERT ... WHERE NOT EXISTS (a re-apply neither
-- errors nor rewrites an operator's later revoked_at), then the loud assert
-- that the seed actually landed (a silent no-op would leave org_bootstrap
-- fail-closed-but-useless).
-- ============================================================================

INSERT INTO sync_authz.bootstrap_allowlist (user_id, note)
SELECT '00000000-0000-4000-8000-00000000a11c'::uuid,
       'U1 seed: the owner account. Alpha bootstraps exactly one real tenant org.'
WHERE EXISTS (
  SELECT 1 FROM auth.users u WHERE u.id = '00000000-0000-4000-8000-00000000a11c'::uuid
)
AND NOT EXISTS (
  SELECT 1 FROM sync_authz.bootstrap_allowlist a
  WHERE a.user_id = '00000000-0000-4000-8000-00000000a11c'::uuid
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM sync_authz.bootstrap_allowlist a
    WHERE a.user_id = '00000000-0000-4000-8000-00000000a11c'::uuid
  ) THEN
    RAISE EXCEPTION
      'provisioning seed failed: auth user 00000000-0000-4000-8000-00000000a11c is absent, so the bootstrap allowlist is empty and public.org_bootstrap would refuse every caller';
  END IF;
END
$$;
