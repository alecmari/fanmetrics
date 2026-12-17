-- Migration 040: org identity columns + org_members roles (DESIGN-SPEC §4.8/§4.9
-- foundation). Renderer/IPC wiring for this is a separate lane (S8) and lands
-- later; this migration ships ONLY the schema + the single-user seed.
--
-- ADDITIVE ONLY: two nullable columns on the existing `organizations` table
-- (001_init.sql) and one new table. Runs exactly once per DB inside
-- migrate.js's own BEGIN/COMMIT (see migrate.js — bare ALTER TABLE ADD COLUMN
-- is safe here because re-application never happens; the new table's create
-- statement still carries an IF NOT EXISTS guard, belt-and-suspenders per
-- house convention).
--
-- Reconciled build note: `organizations` rows are NOT mesh-synced today.
-- 031_mesh_provenance.sql added origin_peer_id/sync_updated_at/sync_synced_at
-- to pitch_submissions, personas, releases, release_tracks, goals, posts, and
-- several other tables, but organizations was never in that list — grepped
-- 031 before writing this file to confirm. So org_members/avatar_path/accent
-- stay LOCAL-ONLY for now (no origin_peer_id / sync_updated_at / sync_synced_at
-- added here). If a future migration makes organizations mesh-synced, it
-- should add those columns to BOTH organizations and org_members in one pass
-- — flagged for whoever picks that up.
--
-- THE SINGLE-USER RULE (read this before touching electron/v2/read-models/
-- _org-role.js, which encodes it in code): an EMPTY org_members table means
-- single-user mode, and every caller reads as 'admin'. This is deliberate —
-- before the mesh (Team/Devices) is initialized, there are no peers to be
-- confused about, and refusing to gate a single, un-mesh-paired user out of
-- their own org would be a self-inflicted lockout with no recovery path (no
-- second device exists yet to grant the role back). Once sync_local_identity
-- gains its singleton 'self' row (mesh init has happened — see
-- 032_mesh_meta.sql), org_members is seeded below so the row that bootstraps
-- the mesh is the one that keeps admin, and every peer added after that via
-- Team/Devices pairing defaults to 'member' (S8's IPC layer decides that, not
-- this migration).

PRAGMA foreign_keys = ON;

ALTER TABLE organizations ADD COLUMN avatar_path TEXT;
ALTER TABLE organizations ADD COLUMN accent TEXT;

CREATE TABLE IF NOT EXISTS org_members (
  org_id     TEXT NOT NULL,
  peer_id    TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  added_at   TEXT NOT NULL,
  PRIMARY KEY (org_id, peer_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_org_role
  ON org_members (org_id, role);

-- Seed: if this device has already bootstrapped mesh identity (sync_local_
-- identity's singleton 'self' row exists — 032_mesh_meta.sql), the owner's
-- device becomes the org's first admin. INSERT OR IGNORE makes this a no-op
-- on any re-run (impossible today since the file runs once, but the
-- (org_id, peer_id) primary key makes it harmless-by-construction anyway, and
-- it means a hand-run of this file for diagnosis can never double-seed).
-- On a pre-032 DB (sync_local_identity doesn't exist yet), or a DB where mesh
-- has never been initialized (no 'self' row yet), this INSERT SELECT simply
-- matches zero rows — org_members stays empty, which is exactly the
-- single-user-mode state _org-role.js treats as 'admin'. No error either way:
-- SQLite resolves `sync_local_identity` at execution time, and by migration
-- 040 the table always exists (introduced in 032, long before 040), so the
-- table-not-found case cannot happen on any DB this file actually runs
-- against; the "matches zero rows" case is what actually occurs pre-mesh-init.
INSERT OR IGNORE INTO org_members (org_id, peer_id, role, added_at)
SELECT si.org_id, si.peer_id, 'admin', si.paired_at
  FROM sync_local_identity si
 WHERE si.id = 'self';
