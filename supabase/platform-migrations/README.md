# Platform migrations — deterministic workflow

`supabase/platform-migrations/` is the **ONLY** platform migration stream for
the Team Platform cloud schema (sa-staging / sa-prod). This directory is
binding per docs/team-platform/BUILD-PLAN-AMENDMENTS.md §M.6.

## Rules

1. **Ordered files.** Migrations are numbered `NNNN_*.sql`, applied in
   ascending order. Never renumber or rewrite an already-applied file — add a
   new `NNNN` instead, except for the pre-baseline reset window explicitly
   permitted by §M.4 (staging only, only while every table is empty and zero
   policies exist).
2. **Applied EXCLUSIVELY via the Supabase MCP `apply_migration` tool.** Never
   `supabase` CLI `link`/`push` against this repo's projects — no CLI
   link/push has ever been run here, and none should be.
3. **Test project first, always.** AMENDED 2026-10-27 (owner): the project
   NAMES no longer describe their jobs. **sa-staging (`zzfakestagingrefabcd`)
   is the LIVE project** the team's Macs sync through (owner ruling
   2026-09-30), and **sa-prod (`zzfakeprodrefabcdefg`) is now the TEST
   project**. The rule from 0015 on: a migration is applied to the TEST
   project (sa-prod) first, its check file run there, and only then a
   **byte-identical** copy is applied to the LIVE project (sa-staging) and
   checked again, after the owning unit's acceptance gates pass. Order:
   **sa-prod, then sa-staging.** (0001-0014 went to sa-staging directly, as
   recorded below; sa-prod must be brought up through 0014 before 0015 is
   tried there -- see "Fresh (empty) project".) The ledger does not show
   the rule followed for 0015: it records 0015 applied to sa-staging on
   2026-11-05 and sa-prod as paused and not checked.
4. **Legacy mesh migrations are frozen.** `supabase/migrations/` (the retired
   zero-knowledge mesh relay schema) is a separate, FROZEN-LEGACY stream — see
   `supabase/migrations/LEGACY-FROZEN.md`. It is never applied to
   `sa-staging`/`sa-prod` and never co-mingled with this directory.

## Application ledger

| file | staging applied | prod applied |
| --- | --- | --- |
| 0001_team_platform_foundation.sql | 2026-07-09 (rev 2) | — |
| 0002–0005 (tenant integrity / grants / sync envelope / ingest receipts) | 2026-08-09 (ledger backfill; see EXECUTION-LOG FU-SY-6/7/8) | — |
| 0006–0008 (inapp identity / sync status+closure / invitation lifecycle) | 2026-08-09 (native history) | — |
| 0009_member_revoke_row_count_fix.sql | ~2026-08-10 out-of-band; RECONCILED 2026-08-27 — fix verified live (member_revoke prosrc md5 `61120de5…`, `revoked_at IS NULL` present; device_set_writer/device_enroll likewise), native-history entry backfilled as `ledger_backfill_0009_member_revoke_row_count_fix`. The server's migration history also holds `member_revoke_row_count_fix_0009` (version `20261105152350`, 2026-11-05), seen in a read-only listing during the Plan A review (2026-11-12), so 0009 was applied again on 2026-11-05 | — |
| 0010_editions.sql | 2026-09-30 via MCP `apply_migration` (name `editions_0010`); stored statement md5 `74632d1a87a2735b0dac40be11332fad` = file md5; checks `0010 CHECKS PASSED`, rollback verified clean; advisors: no new finding beyond the house SECURITY DEFINER pattern + intentional no-policy `edition_log` | sa-prod: 0001–0003 applied md5-verified 2026-09-30; 0004 left a comments-only ledger row (interrupted upload, stored md5 `bf793a20…`, no DDL). Owner ruling 2026-09-30: sa-prod abandoned, **sa-staging is the LIVE project** |
| 0011_editions_fixes.sql | 2026-10-26 via MCP `apply_migration` (name `editions_fixes_0011`, version `20261026064351`); checks passed (see "Applied to sa-staging 2026-10-26" below) | -- (not checked; sa-prod is paused) |
| 0012_capture_leases.sql | 2026-10-26 via MCP `apply_migration` (name `capture_leases_0012`, version `20261026064733`); checks passed (see below) | -- (not checked; sa-prod is paused) |
| 0013_service_editions.sql | 2026-10-26 via MCP `apply_migration` (name `service_editions_0013`, version `20261026065201`); checks passed (see below) | -- (not checked; sa-prod is paused) |
| 0014_structural_changes.sql | 2026-10-26 via MCP `apply_migration` (name `structural_changes_0014`, version `20261026065516`); checks passed (see below) | -- (not checked; sa-prod is paused) |
| 0015_sync_safety.sql | LIVE (sa-staging): applied 2026-11-05 (name `sync_safety_0015`, version `20261105152737`); confirmed by a read-only check on 2026-11-12 (five tables and 11 `sync_authz.safety_*` functions present). `0015_sync_safety_checks.sql` was not run in that check | TEST (sa-prod): not checked; the project is paused |

Checks: `../platform-migration-checks/0010_editions_checks.sql` is a self-contained `BEGIN … ROLLBACK`
behavioural script for **staging only** (it inserts throwaway `auth.users`
rows). Run it as postgres after applying 0010; success is the single row
`0010 CHECKS PASSED`. On failure, `ROLLBACK` before anything else.
NOTE: `scripts/platform-migrations-preflight.mjs` treats every entry here that
is not `NNNN_*.sql` / `README.md` / `.gitkeep` as malformed (exit 16), so the
`tests/` folder must be added to its `NON_MIGRATION_ENTRIES` (or the checks
file moved) before that preflight is run again.

### Applied to sa-staging 2026-10-26 (release-18, owner-approved)
| file | MCP name | version | md5 (stored = file) | check |
| --- | --- | --- | --- | --- |
| 0011_editions_fixes.sql | editions_fixes_0011 | 20261026064351 | 23943eae4bcfd71d54bd66e25ad23aaf | 0011 CHECKS PASSED |
| 0012_capture_leases.sql | capture_leases_0012 | 20261026064733 | 26afdaef761d0ed96c3a3238bc00ece2 | 0012 CHECKS PASSED |
| 0013_service_editions.sql | service_editions_0013 | 20261026065201 | 9d6cb40bc1f756521ec9f08134f77e93 | 0013 CHECKS PASSED |
| 0014_structural_changes.sql | structural_changes_0014 | 20261026065516 | 3e0b2a8a2f7c8d615e9caa409283c992 | 0014 CHECKS PASSED |

Row fingerprints of orgs, org_members and devices were identical before and after. Advisors show no new finding outside the house pattern.

## Fresh (empty) project — e.g. sa-prod

sa-prod (`zzfakeprodrefabcdefg`) was empty on 2026-09-30. Staging first, then
the byte-identical files to prod, per Rule 3.

**Prerequisites (dashboard / platform, not SQL in this stream):**

1. A normal Supabase project: roles `anon`, `authenticated`, `service_role`;
   schemas `auth` and `storage` present (every file's precondition aborts
   otherwise; 0010 checks `storage.buckets` / `storage.objects`).
2. `pgcrypto` installed in schema `extensions` (Supabase default). 0008 aborts
   without `extensions.gen_random_bytes(integer)` and `extensions.digest(bytea,text)`.
   If absent: `create extension if not exists pgcrypto with schema extensions;`.
3. Auth: Email provider ON and **Confirm email ON** — 0008 binds invitation
   acceptance to `auth.users.email_confirmed_at`. Consider disabling public
   sign-ups; the bootstrap allowlist (0006) already fail-closes org creation.
4. Data API: `public` exposed (default). `sync_authz` / `sync_ingest` must
   **not** be added to the exposed schemas.
5. Storage: nothing to pre-create. 0010 creates the private `editions` (45 MiB
   cap) and `covers` (2 MiB cap) buckets and the `storage.objects` policies.
   Check the project's global upload limit is ≥ 45 MB (free tier: 50 MB).

**Apply order (Supabase MCP `apply_migration`, one file per call, UTF-8 as-is;
never paste 0001–0009 into the dashboard editor — see
`docs/alpha/verification/inapp-sync/0006-TRANSPORT-ASCII.sql`):**

`0001 → 0002 → 0003 → 0004 → 0005 → 0006 → 0007 → 0008 → 0009 → 0010 → 0011 → 0012 → 0013 → 0014`

Each file's precondition block refuses to run out of order.

**After 0010 (per-project provisioning, not part of this stream):**

1. The owner signs up in the app / Auth and confirms the email.
2. Seed `sync_authz.bootstrap_allowlist` with the **prod** owner's `auth.users.id`.
   Do NOT reuse `supabase/provisioning/staging-owner-allowlist-seed.sql` — its
   UUID is the staging account and its assert will abort on prod. Write a
   prod copy with the prod UUID (owner-reviewed).
3. The app then calls `org_bootstrap` → `device_enroll` (owner's first device
   becomes the evidence writer) → `edition_artist_ensure` per artist →
   uploads + `edition_commit`.
4. Run `get_advisors` (security + performance) and record the result.

## 0011 editions fixes (1.6 break-it sweep, 2026-10-01)

`0011_editions_fixes.sql` is forward-only on top of 0010 and idempotent (it is
replayed twice in `tests/platform-migration-0011.test.js`, which also pins each
defect on a 0001-0010 database and its fix on 0001-0011). It fixes: the second
`edition_prune` raising `E_EDITION_LOG_APPEND_ONLY` (r1-1); deleting an auth
user who committed an edition (r1-2); a demoted writer keeping the designation
(r2-1: an `org_members` trigger clears it, 0007's devices guard now requires
the device's user to be an active owner/admin, and `writer_active` is
role-aware); any admin writing/deleting edition objects (r1-3: storage writes
need the live writer device's owner, filenames are pinned, committed objects
are immutable, the head object cannot be deleted); old or cross-partition
objects committed as new heads (r2-2: `<seq>.sae` path rule and
`E_EDITION_OBJECT_REUSED`); and editions/covers orphaned by deleting an artist
(r2-3: `edition_prune` now offers every commit of a head-less partition and
every editions/covers object under a missing artist, with a `bucket` column the
client honours).

Checks: `../platform-migration-checks/0011_editions_fixes_checks.sql`, same
rules as the 0010 file (staging only, as postgres, one `BEGIN ... ROLLBACK`,
success = `0011 CHECKS PASSED`). Replayed locally on PGlite: passes on
0001-0011 and fails at C01 on 0001-0010. After 0011 the 0010 checks file is
superseded: it commits object paths and hashes that 0011 now refuses.

Client pairing: the publisher's org edition path is `<org>/org/<seq>.sae`
(before this fix it used the org uuid as the folder, which 0010 already
refused, so the org edition never landed on a real project), and the publisher
deletes prune rows from the bucket each row names. Ship that client change
with or before 0011.

**Org teardown runbook (not automated):** deleting an org cascades every
`edition_heads` / `edition_log` row but leaves its Storage objects. Before
deleting an org, remove `editions/<org>/` and `covers/<org>/` in the dashboard
(or as the writer, from the app) -- after the org row is gone no policy reaches
them.

**Open (not in 0011):** server-0010-r1-4, the org partition carries every
artist's roster identity (name, handles) and is readable by viewers and
restricted managers. The server cannot narrow org-scope reads until the roster
moves into the artist partitions (client: `edition-build` / `edition-apply`);
then `can_read_edition_scope` can drop `viewer` and restricted managers from
the org scope in a later migration.

## 0012-0014 checks and the sa-staging apply plan (status 2026-10-26)

Before the apply on 2026-10-26, sa-staging had 0001-0010 applied and
0011-0014 not applied; all four were applied that day (see the ledger
above). Each migration
has a check file in `../platform-migration-checks/`, same rules as the 0010 /
0011 files: staging only, run as postgres via MCP `execute_sql`, ONE
`BEGIN ... ROLLBACK` transaction (nothing is ever committed; part A only reads
the catalog and calls pure helpers, part B seeds a throwaway org with its own
uuids and calls the RPCs as `authenticated`), `lock_timeout` 5 s and
`statement_timeout` 60 s set LOCAL, success = the single row
`NNNN CHECKS PASSED`. On failure, `ROLLBACK` before anything else.

Order (one MCP `apply_migration` call per file, then its check file):

1. `0011_editions_fixes.sql` -> `0011_editions_fixes_checks.sql`
2. `0012_capture_leases.sql` -> `0012_capture_leases_checks.sql`
3. `0013_service_editions.sql` -> `0013_service_editions_checks.sql`
4. `0014_structural_changes.sql` -> `0014_structural_changes_checks.sql`

Stop at the first red check. Each file's precondition block refuses to apply
out of order (0012 without 0011 raises `0012 precondition failed`). The
0010 checks file is superseded by 0011 and the 0011 checks file by 0013 (its
C05 expects `writer_active = false` after a demotion; 0013 judges a
snapshotted head at commit time). The 0012, 0013 and 0014 check files stay
valid on 0001-0014 and may be re-run at any time.

Pinned on PGlite in `tests/platform-migration-checks-chain.test.js`: a fresh
database takes 0001-0014 in this order with every check file green right
after its migration and no rows left behind; 0012 refuses without 0011; every
check file fails closed without its migration; and seeded regressions (viewer
as a streaming role, a 50 minute lease, service heads in the v1 feed, bundles
from a non-writer admin) each turn a check red.

## 0015 sync safety net (2026-10-27)

`0015_sync_safety.sql` is forward-only on top of 0014 and idempotent (applied
twice in `tests/platform-migration-0015.test.js`). It adds five RPC-only
tables (RLS on, no policy, no client grant): `device_health`,
`client_errors` (200 rows per device), `diag_bundles` (owner-gated, 512 KiB,
newest 5 per device), `sync_counts` (per-partition row counts + content /
hold hashes) and `org_sync_flags` (allow-listed org switches), with the RPCs
`device_health_report` / `_list`, `client_errors_report` / `_list`,
`diag_bundle_put` / `_list` / `_get`, `sync_counts_report`,
`sync_crosscheck` and `org_sync_flags_get` / `_set` (EXECUTE to
`authenticated` only). Refusal tokens: `E_HEALTH_*`, `E_DIAG_*`,
`E_XCHECK_*`, `E_FLAGS_*` (the file header lists each).

**Amendment to 0010's "freshness only, no metric values" principle (owner
ruling 2026-10-27).** Devices MAY now post per-table ROW COUNTS, content /
hold HASHES and typed ERROR CODES (plus app version, sync role and integer
event counters) in clear. Still never: metric values, free text, secrets.
Every 0015 RPC refuses keys outside its allow-list; every text column is an
enum or a fixed regex. The one opaque payload is the diagnostic bundle, which
is accepted only while the org's owner/admin has `diag_upload_allowed` on and
is readable only by owner/admin; the client redacts it.

Apply order -- TEST project first (rule 3 as amended):

1. sa-prod (`zzfakeprodrefabcdefg`, TEST): bring it up through 0014 if it is
   not there yet, then MCP `apply_migration` `0015_sync_safety.sql`, then run
   `../platform-migration-checks/0015_sync_safety_checks.sql` (success =
   `0015 CHECKS PASSED`; on failure `ROLLBACK` first).
2. sa-staging (`zzfakestagingrefabcd`, LIVE): the byte-identical file, then
   the same check file.

The 0015 checks insert throwaway `auth.users` rows inside one rolled-back
transaction, like the 0010-0014 checks. Pinned on PGlite in
`tests/platform-migration-checks-chain.test.js`: 0001-0015 green in order;
fails closed (S01) on 0001-0014; removing the 10-minute health throttle turns
C02 red.
