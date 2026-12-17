-- Team Platform cloud foundation — migration 0002 (tenant integrity + invitations).
--
-- Scope (U1.1b, per docs/team-platform/BUILD-PLAN-AMENDMENTS.md §N.2): repair the
-- cross-org foreign-key holes left by 0001 and add the `invitations` table. An FK
-- that validates only an id can point ACROSS orgs (a row in org A referencing a
-- parent in org B); every repair below re-expresses such an FK as a COMPOSITE key
-- that carries org_id through the reference, backed by a UNIQUE (id, org_id) on the
-- parent.
--
-- LOCAL CANDIDATE. Never applied to any live project by this unit. Forward-only:
-- 0001_team_platform_foundation.sql is untouched (not one byte), per the
-- never-rewrite-an-applied-file rule in this directory's README.
--
-- Same disjoint-stream rule as 0001: this file is never co-applied with
-- supabase/legacy-mesh-migrations/** and never references it by FK.
--
-- Additive + idempotent (Law 3): every statement is safe to re-run. `ADD
-- CONSTRAINT` has no IF NOT EXISTS, so each constraint is named explicitly and
-- guarded by a pg_constraint existence check.
--
-- RLS: `invitations` is created with row-level security ENABLED and ZERO policies
-- (default-deny, Law 4 — docs/team-platform/BUILD-PLAN.md:44-46). No policies, no
-- functions, no auth hook, no extensions, no grants/revokes, no triggers, no seed
-- data are added by this file; those remain U1.2+ (0003) scope.
--
-- POSTGRES FLOOR: PostgreSQL 15+, for the column-list form
-- `ON DELETE SET NULL (col)`. It is required where a composite FK replaces the
-- reach of a nullable single-column FK that already carries ON DELETE SET NULL:
-- the bare form would try to null the NOT NULL org_id half and abort the parent
-- delete.
--
-- ON DELETE choices. The line drawn here is CONTENT vs ACCESS, and it is drawn
-- from measured behaviour, not preference (every claim below is pinned by a
-- test that deletes the parent row):
--   * journal_notes -> org_members : NO ACTION. journal_notes is CONTENT. A hard
--     `DELETE FROM org_members` must not silently destroy a member's notes, so
--     it is refused while their notes exist. Membership revocation in this
--     schema is a soft state (org_members.status / revoked_at) and never needs
--     the row deleted; deleting the auth.users row still removes the notes
--     through 0001's author_user_id CASCADE, and deleting the org still tears
--     everything down. Both paths are tested.
--   * journal_note_shares / journal_note_mentions -> org_members : CASCADE.
--     These are ACCESS/ATTACHMENT rows whose lifetime is their note's, exactly
--     like the artist_access and devices composite FKs 0001 already cascades
--     from org_members. NO ACTION here was tried and REJECTED because it breaks
--     tenant teardown: with it, `DELETE FROM public.orgs` fails with
--     `journal_note_shares_org_recipient_fkey` (the org -> org_members cascade
--     runs before the share rows are reached).
--   * -> artists / devices : the composite mirrors the ON DELETE action already
--     declared on the single-column FK it hardens (CASCADE for artist_access,
--     SET NULL for journal_notes.artist_id and error_reports.device_id).
--
-- The pre-existing single-column FKs from 0001 are LEFT IN PLACE. §N.2 says these
-- tables "gain" a composite FK; dropping a constraint created by 0001 is a
-- subtractive change that §N.2 does not authorize, so the single-column FKs
-- remain as (now redundant) subsets of the composite ones.

-- ---------------------------------------------------------------------------
-- 1. artists UNIQUE (id, org_id) + artist_access composite FK
--    (§N.2 bullet 1)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'artists_id_org_uniq' AND conrelid = 'public.artists'::regclass
  ) THEN
    ALTER TABLE public.artists
      ADD CONSTRAINT artists_id_org_uniq UNIQUE (id, org_id);
  END IF;
END
$$;

COMMENT ON CONSTRAINT artists_id_org_uniq ON public.artists IS
  'Composite-FK target: lets referencing tables carry org_id through the reference so an artist cannot be borrowed across orgs.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'artist_access_artist_org_fkey' AND conrelid = 'public.artist_access'::regclass
  ) THEN
    ALTER TABLE public.artist_access
      ADD CONSTRAINT artist_access_artist_org_fkey
      FOREIGN KEY (artist_id, org_id) REFERENCES public.artists (id, org_id) ON DELETE CASCADE;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. journal_notes composite FKs — artist and author both pinned to the note's org
--    (§N.2 bullet 2). artist_id stays nullable: MATCH SIMPLE means a NULL
--    artist_id satisfies the composite FK regardless of org_id, which is the
--    "nullable artist tolerated" requirement.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_notes_artist_org_fkey' AND conrelid = 'public.journal_notes'::regclass
  ) THEN
    ALTER TABLE public.journal_notes
      ADD CONSTRAINT journal_notes_artist_org_fkey
      FOREIGN KEY (artist_id, org_id) REFERENCES public.artists (id, org_id)
      ON DELETE SET NULL (artist_id);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_notes_org_author_fkey' AND conrelid = 'public.journal_notes'::regclass
  ) THEN
    ALTER TABLE public.journal_notes
      ADD CONSTRAINT journal_notes_org_author_fkey
      FOREIGN KEY (org_id, author_user_id) REFERENCES public.org_members (org_id, user_id)
      ON DELETE NO ACTION;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 3. journal_notes UNIQUE (id, org_id)
--    Not spelled out in §N.2, but STRUCTURALLY REQUIRED by its own bullets 3
--    and 4: a composite FK "(note_id, org_id) -> journal_notes(id, org_id)"
--    cannot exist without a unique constraint on that exact column pair.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_notes_id_org_uniq' AND conrelid = 'public.journal_notes'::regclass
  ) THEN
    ALTER TABLE public.journal_notes
      ADD CONSTRAINT journal_notes_id_org_uniq UNIQUE (id, org_id);
  END IF;
END
$$;

COMMENT ON CONSTRAINT journal_notes_id_org_uniq ON public.journal_notes IS
  'Composite-FK target for journal_note_shares and journal_note_mentions org linkage (§N.2 bullets 3-4).';

-- ---------------------------------------------------------------------------
-- 4. journal_note_shares gains org_id + two composite FKs (§N.2 bullet 3)
--    The backfill is written even though the table is empty on staging: this
--    file must be correct on any tree that already holds rows.
--
--    "ACTIVE member cannot be an FK" — org_members.status is mutable, so the FK
--    can only prove MEMBERSHIP EXISTS in the note's org, never that it is
--    currently active. The active-status requirement is 0003 (U1.2) policy/RPC
--    scope and is deliberately NOT attempted here.
-- ---------------------------------------------------------------------------
ALTER TABLE public.journal_note_shares ADD COLUMN IF NOT EXISTS org_id uuid;

UPDATE public.journal_note_shares s
SET org_id = n.org_id
FROM public.journal_notes n
WHERE n.id = s.note_id
  AND s.org_id IS DISTINCT FROM n.org_id;

ALTER TABLE public.journal_note_shares ALTER COLUMN org_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_note_shares_note_org_fkey' AND conrelid = 'public.journal_note_shares'::regclass
  ) THEN
    ALTER TABLE public.journal_note_shares
      ADD CONSTRAINT journal_note_shares_note_org_fkey
      FOREIGN KEY (note_id, org_id) REFERENCES public.journal_notes (id, org_id) ON DELETE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_note_shares_org_recipient_fkey' AND conrelid = 'public.journal_note_shares'::regclass
  ) THEN
    ALTER TABLE public.journal_note_shares
      ADD CONSTRAINT journal_note_shares_org_recipient_fkey
      FOREIGN KEY (org_id, recipient_user_id) REFERENCES public.org_members (org_id, user_id) ON DELETE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS journal_note_shares_org_idx ON public.journal_note_shares (org_id);

COMMENT ON COLUMN public.journal_note_shares.org_id IS
  'Denormalized from the parent note so recipient membership can be proven in the SAME org by FK. Active-member status is NOT provable here (mutable) — 0003 policy scope.';

-- ---------------------------------------------------------------------------
-- 5. journal_note_mentions gains the same org linkage, for mentioned_user_id
--    (§N.2 bullet 4). "The same org linkage" is read as the same pair of
--    composite FKs bullet 3 gives journal_note_shares, with mentioned_user_id
--    in recipient_user_id's role: without (note_id, org_id) the new org_id
--    column could disagree with its own note's org and the hole would remain.
-- ---------------------------------------------------------------------------
ALTER TABLE public.journal_note_mentions ADD COLUMN IF NOT EXISTS org_id uuid;

UPDATE public.journal_note_mentions m
SET org_id = n.org_id
FROM public.journal_notes n
WHERE n.id = m.note_id
  AND m.org_id IS DISTINCT FROM n.org_id;

ALTER TABLE public.journal_note_mentions ALTER COLUMN org_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_note_mentions_note_org_fkey' AND conrelid = 'public.journal_note_mentions'::regclass
  ) THEN
    ALTER TABLE public.journal_note_mentions
      ADD CONSTRAINT journal_note_mentions_note_org_fkey
      FOREIGN KEY (note_id, org_id) REFERENCES public.journal_notes (id, org_id) ON DELETE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'journal_note_mentions_org_mentioned_fkey' AND conrelid = 'public.journal_note_mentions'::regclass
  ) THEN
    ALTER TABLE public.journal_note_mentions
      ADD CONSTRAINT journal_note_mentions_org_mentioned_fkey
      FOREIGN KEY (org_id, mentioned_user_id) REFERENCES public.org_members (org_id, user_id) ON DELETE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS journal_note_mentions_org_idx ON public.journal_note_mentions (org_id);

COMMENT ON COLUMN public.journal_note_mentions.org_id IS
  'Denormalized from the parent note so the mentioned user is provably a member of the SAME org.';

-- ---------------------------------------------------------------------------
-- 6. devices UNIQUE (id, org_id) + error_reports composite FK (§N.2 bullet 5)
--    error_reports.device_id is nullable with ON DELETE SET NULL in 0001; the
--    composite keeps that behaviour with the column-list form so org_id (NOT
--    NULL) is never targeted by the null-out.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'devices_id_org_uniq' AND conrelid = 'public.devices'::regclass
  ) THEN
    ALTER TABLE public.devices
      ADD CONSTRAINT devices_id_org_uniq UNIQUE (id, org_id);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'error_reports_device_org_fkey' AND conrelid = 'public.error_reports'::regclass
  ) THEN
    ALTER TABLE public.error_reports
      ADD CONSTRAINT error_reports_device_org_fkey
      FOREIGN KEY (device_id, org_id) REFERENCES public.devices (id, org_id)
      ON DELETE SET NULL (device_id);
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 7. invitations (§N.2 bullet 6) — NEW TABLE.
--
-- Column set is §N.2's, plus id/created_at per this stream's conventions.
--
-- DELIBERATE ADDITIONS beyond the literal §N.2 column list, both inside the
-- table §N.2 asks for:
--   * email normalization CHECK (§N.2 wording "email"; the brief's "email
--     (normalized)"). lower()/btrim() are IMMUTABLE, so the check is legal and
--     the partial unique index below compares already-normalized values.
--   * UNIQUE (token_hash). The token hash is the lookup key for the accept path
--     (0003); two invitations resolvable by one token would be a defect.
--
-- NOT ATTEMPTED, deliberately: an FK proving the invitee/inviter is an ACTIVE
-- member. org_members.status is mutable, so no FK can express it — 0003 policy
-- and RPC scope. `invited_by` therefore references auth.users, matching 0001's
-- org_members.invited_by.
--
-- PARTIAL UNIQUE + FINDING S2-P2-F1 (expiry). "Active" is expressed as
-- accepted_at IS NULL AND revoked_at IS NULL. Expiry CANNOT enter the predicate:
-- a partial index predicate must be IMMUTABLE and now() is STABLE. Consequence,
-- pinned by test: an invitation past expires_at that has NOT been revoked STILL
-- blocks a new invitation to the same (org_id, email). Resolution belongs to
-- 0003: the invite RPC revokes (or the expiry sweep stamps revoked_at on) the
-- stale row inside the same transaction that issues the new one. Do not "fix"
-- this by putting now() in the predicate — Postgres rejects it.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email <> '' AND email = lower(btrim(email))),
  role public.org_role NOT NULL DEFAULT 'viewer',
  token_hash text NOT NULL UNIQUE,
  invited_by uuid REFERENCES auth.users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invitations_active_uniq
  ON public.invitations (org_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS invitations_org_idx ON public.invitations (org_id);
CREATE INDEX IF NOT EXISTS invitations_email_idx ON public.invitations (email);

COMMENT ON TABLE public.invitations IS
  'Pending org invitations. At most one ACTIVE (not accepted, not revoked) invitation per (org_id, email); expiry is not part of the partial-unique predicate because index predicates must be IMMUTABLE — see FINDING S2-P2-F1.';
COMMENT ON COLUMN public.invitations.email IS 'Stored normalized (lower + trimmed), enforced by CHECK.';
COMMENT ON COLUMN public.invitations.token_hash IS 'Hash of the invitation token; the raw token is never stored.';

-- ---------------------------------------------------------------------------
-- RLS on the one new table. ZERO policies — default-deny until 0003 (Law 4).
-- ---------------------------------------------------------------------------
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
