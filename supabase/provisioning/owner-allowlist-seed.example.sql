-- Template: allow ONE Supabase Auth user to create the team's organization.
--
-- Run once, as postgres, after platform migration 0006 is applied and after the
-- owner has signed up and confirmed their email. Replace the UUID below (three
-- places) with the owner's id from Authentication > Users in the dashboard.
-- Until this row exists, the app's "create organization" step is refused with
-- E_ORG_BOOTSTRAP_FORBIDDEN.

INSERT INTO sync_authz.bootstrap_allowlist (user_id, note)
SELECT '00000000-0000-0000-0000-000000000000'::uuid, 'team owner'
WHERE EXISTS (
  SELECT 1 FROM auth.users u WHERE u.id = '00000000-0000-0000-0000-000000000000'::uuid
)
AND NOT EXISTS (
  SELECT 1 FROM sync_authz.bootstrap_allowlist a
  WHERE a.user_id = '00000000-0000-0000-0000-000000000000'::uuid
);

-- Confirm it landed (expect one row):
-- SELECT user_id, note FROM sync_authz.bootstrap_allowlist;
