-- Team Platform cloud foundation — migration 0001 (REV 2).
--
-- Scope (U1.1 only, per docs/team-platform/BUILD-PLAN.md:83-85,
-- OWNER-RULINGS.md, and the §M.4 tightening pass in
-- docs/team-platform/BUILD-PLAN-AMENDMENTS.md): 14 identity/coordination/
-- journal tables in the `public` schema, all with row-level security
-- ENABLED and ZERO policies (default-deny, Law 4 —
-- docs/team-platform/BUILD-PLAN.md:44-46). This is a disjoint stream from
-- supabase/migrations/** (the mesh relay schema, ruling ⑦) — never
-- co-applied, never referenced by FK.
--
-- Rev 2 (§M.4) adds `profiles` and `license_seats`, extends `devices`,
-- `journal_notes`, and `journal_note_shares`, and hardens the reply/mention
-- attachment integrity on `journal_note_replies`/`journal_note_mentions`
-- with composite foreign keys. Rev 1 was reset on sa-staging under the
-- §M.4 pre-baseline reset rule (empty tables, zero policies verified before
-- drop) — this file remains the ONE canonical 0001, never committed as a
-- separate revision file.
--
-- No RLS policies, no functions, no auth hook, no extensions, no grants/
-- revokes, no triggers, no storage buckets, no seed data. Those are later
-- units (U1.2+). Additive + idempotent (Law 3): every statement below is
-- safe to re-run.

-- ---------------------------------------------------------------------------
-- Enum: org_role (idempotent — guarded by a pg_type/pg_namespace check)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'org_role' AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.org_role AS ENUM ('owner', 'admin', 'manager', 'artist', 'viewer');
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 1. orgs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text UNIQUE,
  avatar_url text,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 2. licenses — one row per org; seats/devices per ruling ④ (6 seats / 2 devices)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.licenses (
  org_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'free',
  seats_total integer NOT NULL DEFAULT 6 CHECK (seats_total >= 0),
  devices_per_user integer NOT NULL DEFAULT 2 CHECK (devices_per_user >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 3. license_seats — REV 2 (§M.4): explicit seat-assignment rows, not just a
-- count. A seat is "active" while released_at IS NULL; the partial unique
-- index enforces at most one active seat per (org_id, user_id).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.license_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by uuid REFERENCES auth.users(id),
  released_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS license_seats_active_uniq ON public.license_seats (org_id, user_id) WHERE released_at IS NULL;

COMMENT ON TABLE public.license_seats IS 'Seat check = active rows (released_at IS NULL) vs licenses.seats_total (ceiling stays on licenses).';

CREATE INDEX IF NOT EXISTS license_seats_org_idx ON public.license_seats (org_id);
CREATE INDEX IF NOT EXISTS license_seats_user_idx ON public.license_seats (user_id);

-- ---------------------------------------------------------------------------
-- 4. artists — org-level artist identity (AMENDMENTS §C: the cloud
-- accounts-equivalent, canonical identity target for U4.5). Natural-keyed on
-- a generated id, NOT on platform_key+handle (platform_key has a rename
-- precedent; handles are mutable — AMENDMENTS §C.2).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.artists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS artists_org_idx ON public.artists (org_id);

-- ---------------------------------------------------------------------------
-- 5. org_members
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_members (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.org_role NOT NULL DEFAULT 'viewer',
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended')),
  invited_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz,
  revoked_at timestamptz,
  invited_by uuid REFERENCES auth.users(id),
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS org_members_user_idx ON public.org_members (user_id);

-- ---------------------------------------------------------------------------
-- 6. artist_access — ruling ⑤ semantics: mode='grant' rows enumerate artists
-- an artist/viewer-role member may access; managers get ALL org artists by
-- default (no rows needed); future mode='restrict' rows narrow a manager.
-- U1.2's RLS reads: artist/viewer -> artists with a grant row; manager ->
-- all org artists MINUS restrict rows.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.artist_access (
  org_id uuid NOT NULL,
  subject_user_id uuid NOT NULL,
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'grant' CHECK (mode IN ('grant', 'restrict')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id),
  PRIMARY KEY (org_id, subject_user_id, artist_id),
  FOREIGN KEY (org_id, subject_user_id) REFERENCES public.org_members(org_id, user_id) ON DELETE CASCADE
);

COMMENT ON TABLE public.artist_access IS 'Grant rows enumerate artist/viewer access; managers = ALL org artists by default (no rows); restrict rows narrow a manager (U1.2 RLS reads this).';

-- ---------------------------------------------------------------------------
-- 7. devices — REV 2 (§M.4) adds install_id (opaque per-install identity,
-- minted on-device) and public_key (device keypair public half for
-- enrollment/heartbeat binding). The 2-devices-per-user limit is enforced at
-- enrollment time (U1.3) reading licenses.devices_per_user; deliberately NOT
-- a table CHECK.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  user_id uuid NOT NULL,
  install_id uuid NOT NULL UNIQUE,
  public_key text,
  device_label text NOT NULL,
  platform text,
  app_version text,
  last_seen_at timestamptz,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  FOREIGN KEY (org_id, user_id) REFERENCES public.org_members(org_id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS devices_org_user_active_idx ON public.devices (org_id, user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS devices_user_idx ON public.devices (user_id);

COMMENT ON COLUMN public.devices.install_id IS 'Opaque per-install identity, minted on-device.';
COMMENT ON COLUMN public.devices.public_key IS 'Device keypair public half for enrollment/heartbeat binding.';

-- ---------------------------------------------------------------------------
-- 8. error_reports
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.error_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.devices(id) ON DELETE SET NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  error_code text,
  severity text NOT NULL DEFAULT 'error' CHECK (severity IN ('info', 'warning', 'error', 'fatal')),
  message text,
  detail jsonb,
  app_version text,
  schema_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS error_reports_org_created_idx ON public.error_reports (org_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 9. activity_log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS activity_log_org_created_idx ON public.activity_log (org_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 10. journal_notes — ruling ⑥ (full v1 scope incl. threaded comments).
-- anchor_date is a plain stored column (NOT generated) per AMENDMENTS §B
-- erratum context — no immutable-expression generated columns in this unit.
-- REV 2 (§M.4) adds title and note_type (vocabulary CHECK deferred to U4.1).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journal_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  artist_id uuid REFERENCES public.artists(id) ON DELETE SET NULL,
  title text,
  body text NOT NULL,
  note_type text NOT NULL DEFAULT 'note',
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'org', 'shared')),
  anchor_kind text,
  anchor_entity_ref text,
  anchor_series_key text,
  anchor_metric_key text,
  anchor_date date,
  schema_version text NOT NULL DEFAULT '1',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS journal_notes_org_created_idx ON public.journal_notes (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS journal_notes_artist_idx ON public.journal_notes (artist_id) WHERE artist_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS journal_notes_author_idx ON public.journal_notes (author_user_id);

COMMENT ON COLUMN public.journal_notes.note_type IS 'No CHECK — vocabulary owned by U4.1.';

-- ---------------------------------------------------------------------------
-- 11. journal_note_replies — replies INHERIT the parent note's visibility
-- (ruling ⑥); these are teammate replies, NOT fan comments (ruling ① —
-- scraped fan comments are excluded from cloud sync in v1).
-- REV 2 (§M.4) attachment-integrity hardening: UNIQUE (id, note_id) plus a
-- composite self-referencing FK on parent_reply_id, so a reply's parent is
-- provably attached to the SAME note (replaces the old single-column parent
-- FK, which allowed a parent from a different note).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journal_note_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES public.journal_notes(id) ON DELETE CASCADE,
  parent_reply_id uuid,
  author_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  body text NOT NULL,
  schema_version text NOT NULL DEFAULT '1',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, note_id),
  FOREIGN KEY (parent_reply_id, note_id) REFERENCES public.journal_note_replies (id, note_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS journal_note_replies_note_idx ON public.journal_note_replies (note_id, created_at);
CREATE INDEX IF NOT EXISTS journal_note_replies_parent_idx ON public.journal_note_replies (parent_reply_id) WHERE parent_reply_id IS NOT NULL;

COMMENT ON TABLE public.journal_note_replies IS 'Replies inherit parent note visibility; teammate replies, not fan comments. UNIQUE(id, note_id) backs the composite self-FK and the journal_note_mentions composite FK, proving parent/mention attachment stays within the same note.';

-- ---------------------------------------------------------------------------
-- 12. journal_note_shares — REV 2 (§M.4) adds permission (viewer/commenter/editor).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journal_note_shares (
  note_id uuid NOT NULL REFERENCES public.journal_notes(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  permission text NOT NULL DEFAULT 'viewer' CHECK (permission IN ('viewer', 'commenter', 'editor')),
  shared_at timestamptz NOT NULL DEFAULT now(),
  shared_by uuid REFERENCES auth.users(id),
  PRIMARY KEY (note_id, recipient_user_id)
);

-- ---------------------------------------------------------------------------
-- 13. journal_note_mentions — REV 2 (§M.4) attachment-integrity hardening:
-- reply_id linkage becomes a composite FK to journal_note_replies (id,
-- note_id), so a mention's reply is provably attached to the mention's own
-- note (replaces the old single-column reply FK).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journal_note_mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES public.journal_notes(id) ON DELETE CASCADE,
  reply_id uuid,
  mentioned_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  FOREIGN KEY (reply_id, note_id) REFERENCES public.journal_note_replies (id, note_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS journal_note_mentions_pending_idx ON public.journal_note_mentions (mentioned_user_id) WHERE notified_at IS NULL;
CREATE INDEX IF NOT EXISTS journal_note_mentions_note_idx ON public.journal_note_mentions (note_id);

-- ---------------------------------------------------------------------------
-- 14. profiles — REV 2 (§M.4, new): client-visible identity surface, since
-- auth.users is not client-queryable.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- RLS: enable on all 14 tables. ZERO policies — default-deny (Law 4).
-- Policies are U1.2 scope; creating even one here is out of bounds.
-- ---------------------------------------------------------------------------
ALTER TABLE public.orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_seats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.artists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.artist_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.error_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_note_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_note_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_note_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
