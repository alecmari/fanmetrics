# FROZEN LEGACY — do not apply

The SQL files in this directory (`0001_mesh_coordination.sql`,
`0002_mesh_security_hardening.sql`) are frozen-legacy artifacts of the
retired zero-knowledge mesh relay. That project was deleted 2026-07-09.

- **Never apply these to `sa-staging` or `sa-prod`.** They belong to a
  disjoint, decommissioned schema and are never referenced by FK from the
  live platform schema.
- The live migration stream is `supabase/platform-migrations/` — see its
  README for the applied workflow and ledger.
- **Do not modify the `.sql` files in this directory.** Eventual cleanup of
  these artifacts is owned by U5.1.
