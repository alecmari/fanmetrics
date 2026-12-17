-- Team Platform cloud -- migration 0012 (capture leases: one live streaming
-- capture per SERVICE per org).
--
-- Forward-only on top of 0011_editions_fixes.sql. 0001-0011 are untouched.
-- PURE ASCII, same transport rule as 0010/0011. Additive + idempotent:
-- CREATE TABLE / INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION,
-- DROP ... IF EXISTS + CREATE for triggers. Safe to re-apply.
--
-- Spec: docs/PLAN-TEAM-SYNC.md sections 3 (lease semantics) and 4.1, unit U2.
--
-- WHAT IT ADDS
--   * public.capture_leases     one row per (org, service). The team shares one
--                               portal login per service (R4), so the lock is
--                               per service, NOT per artist. 'pitches'
--                               (owner ruling 2026-10-19) is the one lock
--                               for all curator-pitch work (portals + manual).
--   * public.capture_lease_log  append-only history of every ended lease (who,
--                               which artist, when, why, committed seqs).
--   * RPCs: capture_lease_acquire / _heartbeat / _release / _force_expire and
--     capture_leases_status. Both tables have RLS on and NO client grants;
--     every read and write goes through these SECURITY DEFINER functions.
--
-- CLOCK: every decision uses the SERVER clock (pg_catalog.now()). No RPC takes
-- a client timestamp. Replies carry server_now for countdown display only.
--
-- LIVENESS (section 3.1). A lease is live when all hold:
--   state = 'live'; its holder device still exists;
--   now() - last_beat_at < 5 minutes;
--   now() < hard_expires_at = acquired_at + 45 minutes.
-- The client cap is 40 minutes (R5); the server refuses heartbeats from
-- acquired_at + 40 minutes on (E_LEASE_CAP) but keeps the lease live until 45
-- minutes as commit grace, so an import in flight at 40:00 can still commit
-- and nobody else can acquire inside that window. Dead leases are expired
-- LAZILY: the next acquire (or holder release) closes the row into the log
-- with end_reason no_heartbeat / hard_cap. No cron job.
--
-- FENCE (section 3.2). capture_leases.fence grows by exactly one on every
-- successful acquire for an (org, service) and is never reset. Heartbeats and
-- commits must quote the live lease_id (and may quote the fence); a device that
-- wakes up holding an old lease is refused with E_LEASE_LOST even when the
-- newer lease has itself ended. sync_authz.capture_lease_commit_check is the
-- predicate 0013's service_edition_commit calls.
--
-- NO ARTIST BINDING (review N1, owner ruling: one shared portal login per
-- service). A lease locks a SERVICE, never an artist: acquire's p_artist_id is
-- optional and informational (status shows "capturing <artist>" when the client
-- sets it); a seed lease still names its artist. An owner tool that changes
-- several artists' partitions holds each service lease ONCE for the whole run
-- (never release-and-reacquire per artist, which let a teammate slip in).
-- capture_lease_commit_check judges the COMMITTED partition's artist at commit
-- time: an artist of the org the holder can see (E_LEASE_ARTIST_FORBIDDEN).
--
-- ROLES (owner ruling 2026-09-01: owner/admin/manager = writer, artist/viewer
-- = reader): only owner, admin and manager may capture streaming; viewer and
-- artist are refused (E_LEASE_NOT_PERMITTED). Stated once in
-- sync_authz.is_streaming_role. The caller must also be able to SEE the artist
-- (sync_authz.can_see_artist, so a manager's restrict row applies), the same
-- rule 0013 applies to commits and storage. A holder whose role drops out of
-- the streaming roles mid-lease loses the lease at once (end_reason revoked,
-- org_members trigger), and its heartbeats are refused (E_LEASE_NOT_PERMITTED).
--
-- TYPED REFUSALS:
--   E_IDENTITY_NO_SESSION      no authenticated user                     42501
--   E_LEASE_BAD_ARGUMENT       missing / malformed argument              22023
--   E_LEASE_NOT_PERMITTED      not entitled, role not streaming, or this
--                              install is not a live keyed device of the
--                              caller in the org                          42501
--   E_LEASE_NOT_ADMIN          force-expire by a non owner/admin         42501
--   E_LEASE_ARTIST_UNKNOWN     artist is not an artist of the org        22023
--   E_LEASE_ARTIST_FORBIDDEN   caller cannot see the artist (acquire, or
--                              the committed partition's artist)          42501
--   E_LEASE_SEED_REFUSED       seed lease without writer, or a service
--                              head already exists for the artist        42501
--   E_LEASE_HELD               a live lease exists (DETAIL is a json
--                              object with the holder labels and times)  P0001
--   E_LEASE_LOST               lease id / fence is not the live lease    P0001
--   E_LEASE_CAP                heartbeat at or past the 40 minute cap    P0001
--   E_LEASE_NOT_HOLDER         heartbeat / release from another device   42501
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Preconditions (fail-closed): 0011 must be applied.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(x.obj, ', ') INTO missing
  FROM unnest(ARRAY['public.edition_heads', 'public.edition_log', 'public.devices',
                    'public.org_members', 'public.artists', 'public.orgs',
                    'public.profiles']) AS x(obj)
  WHERE to_regclass(x.obj) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0012 precondition failed: % is absent (apply 0011 first)', missing;
  END IF;

  SELECT string_agg(x.fn, ', ') INTO missing
  FROM unnest(ARRAY['sync_authz.user_is_org_admin(uuid,uuid)',
                    'sync_authz.caller_holds_edition_writer(uuid)',
                    'sync_authz.org_members_writer_demotion()',
                    'sync_authz.is_entitled(uuid)',
                    'sync_authz.is_org_admin(uuid)',
                    'sync_authz.can_see_artist(uuid,uuid)',
                    'sync_authz.member_role(uuid)',
                    'sync_authz.is_evidence_writer(uuid)',
                    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
                    'public.edition_heads_since(uuid,timestamptz)']) AS x(fn)
  WHERE to_regprocedure(x.fn) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0012 precondition failed: % is absent (apply 0011 first)', missing;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                 WHERE t.tgrelid = 'public.org_members'::regclass
                   AND t.tgname = 'org_members_writer_demotion' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION '0012 precondition failed: trigger org_members_writer_demotion is absent (apply 0011 first)';
  END IF;
END
$$;

-- ===========================================================================
-- 1. Tables
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.capture_leases (
  org_id           uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  service          text        NOT NULL CHECK (service IN ('spotify', 'apple', 'amazon', 'pandora', 'pitches')),
  fence            bigint      NOT NULL DEFAULT 0 CHECK (fence >= 0),
  lease_id         uuid,
  kind             text        CHECK (kind IN ('capture', 'seed', 'reorganise')),
  state            text        NOT NULL DEFAULT 'idle'
                               CHECK (state IN ('idle', 'live', 'released', 'expired')),
  holder_device_id uuid        REFERENCES public.devices(id) ON DELETE SET NULL,
  holder_user_id   uuid,
  artist_id        uuid        REFERENCES public.artists(id) ON DELETE SET NULL,
  acquired_at      timestamptz,
  last_beat_at     timestamptz,
  hard_expires_at  timestamptz,
  committed_seqs   bigint[]    NOT NULL DEFAULT '{}',
  PRIMARY KEY (org_id, service),
  CONSTRAINT capture_leases_live_shape CHECK (
    state <> 'live'
    OR (lease_id IS NOT NULL AND kind IS NOT NULL AND holder_user_id IS NOT NULL
        AND acquired_at IS NOT NULL AND last_beat_at IS NOT NULL AND hard_expires_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS capture_leases_lease_id_idx
  ON public.capture_leases (lease_id) WHERE lease_id IS NOT NULL;

COMMENT ON TABLE public.capture_leases IS
  '0012: the streaming capture lock, one row per (org, service). Written ONLY by the capture_lease_* RPCs and the revocation triggers. fence +1 on every acquire. committed_seqs collects the service-edition seqs committed under the live lease (0013) and is copied into capture_lease_log at close.';

CREATE TABLE IF NOT EXISTS public.capture_lease_log (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id           uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  service          text        NOT NULL,
  lease_id         uuid        NOT NULL,
  fence            bigint      NOT NULL,
  kind             text        NOT NULL,
  holder_device_id uuid,
  holder_user_id   uuid,
  artist_id        uuid,
  acquired_at      timestamptz NOT NULL,
  ended_at         timestamptz,
  end_reason       text        CHECK (end_reason IN ('released', 'idle', 'cap', 'no_heartbeat', 'hard_cap',
                                                     'lost', 'force_expired', 'revoked')),
  committed_seqs   bigint[]    NOT NULL DEFAULT '{}',
  ended_by         uuid,
  UNIQUE (lease_id)
);

CREATE INDEX IF NOT EXISTS capture_lease_log_org_service_idx
  ON public.capture_lease_log (org_id, service, ended_at DESC);

COMMENT ON TABLE public.capture_lease_log IS
  '0012: append-only history, one row per ended lease. No UPDATE is ever admitted (sync_authz.capture_lease_log_guard). DELETE is denied at the privilege layer (no client grant) so the ON DELETE CASCADE from orgs still works.';

ALTER TABLE public.capture_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.capture_lease_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.capture_leases FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.capture_lease_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.capture_lease_log_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION sync_authz.capture_lease_log_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION
    'capture_lease_log write refused: E_LEASE_LOG_APPEND_ONLY -- the lease log is append-only'
    USING ERRCODE = 'insufficient_privilege';
END
$$;

DROP TRIGGER IF EXISTS capture_lease_log_guard ON public.capture_lease_log;
CREATE TRIGGER capture_lease_log_guard
  BEFORE UPDATE ON public.capture_lease_log
  FOR EACH ROW EXECUTE FUNCTION sync_authz.capture_lease_log_guard();

-- ===========================================================================
-- 2. Helpers (internal; no client grant)
-- ===========================================================================

-- The streaming (writer) roles, stated once (owner ruling 2026-09-01).
CREATE OR REPLACE FUNCTION sync_authz.is_streaming_role(p_role public.org_role)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(p_role IN ('owner', 'admin', 'manager'), false);
$$;

-- Is p_user_id an active, non-revoked member of p_org_id in a streaming role?
CREATE OR REPLACE FUNCTION sync_authz.user_can_capture_streaming(p_org_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.org_members m
    WHERE m.org_id = p_org_id AND m.user_id = p_user_id
      AND m.status = 'active' AND m.revoked_at IS NULL
      AND sync_authz.is_streaming_role(m.role)
  );
$$;

-- Review N1: sync_authz.can_see_artist (0003) for an EXPLICIT user (the lease
-- holder), so the commit check judges the committed partition's artist the
-- same way whoever calls it: owner/admin every org artist, a manager all
-- minus its restrict rows, artist/viewer only their grant rows.
CREATE OR REPLACE FUNCTION sync_authz.user_can_see_artist(p_org_id uuid, p_user_id uuid, p_artist_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members m
    JOIN public.artists a ON a.id = p_artist_id AND a.org_id = m.org_id
    WHERE m.org_id = p_org_id
      AND m.user_id = p_user_id
      AND m.status = 'active'
      AND m.revoked_at IS NULL
      AND CASE
            WHEN m.role IN ('artist', 'viewer') THEN EXISTS (
              SELECT 1 FROM public.artist_access g
              WHERE g.org_id = p_org_id AND g.subject_user_id = m.user_id
                AND g.artist_id = p_artist_id AND g.mode = 'grant')
            WHEN m.role IN ('owner', 'admin') THEN true
            ELSE NOT EXISTS (
              SELECT 1 FROM public.artist_access r
              WHERE r.org_id = p_org_id AND r.subject_user_id = m.user_id
                AND r.artist_id = p_artist_id AND r.mode = 'restrict')
          END
  );
$$;

-- The caller (auth.uid() on install app.install_id) may hold a streaming
-- capture lease in p_org_id: entitled (active member + seat), streaming role,
-- and the install is a live device of the caller in the org with a public key.
CREATE OR REPLACE FUNCTION sync_authz.can_capture_streaming(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(sync_authz.is_entitled(p_org_id), false)
     AND sync_authz.is_streaming_role(sync_authz.member_role(p_org_id))
     AND EXISTS (
       SELECT 1 FROM public.devices d
       WHERE d.org_id = p_org_id
         AND d.user_id = (SELECT auth.uid())
         AND d.revoked_at IS NULL
         AND d.public_key IS NOT NULL
         AND d.install_id = NULLIF(pg_catalog.current_setting('app.install_id', true), '')::uuid
     );
$$;

-- The live device id of the caller on app.install_id in p_org_id (NULL if none).
CREATE OR REPLACE FUNCTION sync_authz.capture_caller_device(p_org_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.id FROM public.devices d
  WHERE d.org_id = p_org_id
    AND d.user_id = (SELECT auth.uid())
    AND d.revoked_at IS NULL
    AND d.install_id = NULLIF(pg_catalog.current_setting('app.install_id', true), '')::uuid;
$$;

-- Why a lease row is not live at p_now, or NULL when it is live.
--   non-live states return themselves ('idle', 'released', 'expired');
--   a live row whose holder device vanished -> 'revoked';
--   otherwise whichever deadline came first: 'no_heartbeat' (last beat + 5 min)
--   or 'hard_cap' (hard_expires_at).
CREATE OR REPLACE FUNCTION sync_authz.capture_lease_dead_reason(
  p_state text, p_holder_device uuid, p_last_beat timestamptz, p_hard timestamptz, p_now timestamptz)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_state IS DISTINCT FROM 'live' THEN coalesce(p_state, 'idle')
    WHEN p_holder_device IS NULL THEN 'revoked'
    WHEN p_now >= LEAST(p_hard, p_last_beat + interval '5 minutes')
      THEN CASE WHEN p_last_beat + interval '5 minutes' < p_hard THEN 'no_heartbeat' ELSE 'hard_cap' END
    ELSE NULL
  END;
$$;

-- When a dead live row died (for the log's ended_at).
CREATE OR REPLACE FUNCTION sync_authz.capture_lease_died_at(
  p_reason text, p_last_beat timestamptz, p_hard timestamptz, p_now timestamptz)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_reason
    WHEN 'no_heartbeat' THEN p_last_beat + interval '5 minutes'
    WHEN 'hard_cap' THEN p_hard
    ELSE p_now
  END;
$$;

-- Close the live row of (org, service) into the log. Caller holds the row lock
-- (or is inside a trigger that UPDATEs it). No-op when the row is not 'live'.
CREATE OR REPLACE FUNCTION sync_authz.capture_lease_close(
  p_org_id uuid, p_service text, p_reason text, p_ended_at timestamptz, p_ended_by uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.capture_leases%ROWTYPE;
BEGIN
  SELECT l.* INTO v_row FROM public.capture_leases l
  WHERE l.org_id = p_org_id AND l.service = p_service AND l.state = 'live'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.capture_lease_log (org_id, service, lease_id, fence, kind, holder_device_id,
                                        holder_user_id, artist_id, acquired_at, ended_at, end_reason,
                                        committed_seqs, ended_by)
  VALUES (v_row.org_id, v_row.service, v_row.lease_id, v_row.fence, v_row.kind, v_row.holder_device_id,
          v_row.holder_user_id, v_row.artist_id, v_row.acquired_at, p_ended_at, p_reason,
          v_row.committed_seqs, p_ended_by)
  ON CONFLICT (lease_id) DO NOTHING;

  UPDATE public.capture_leases l
     SET state = CASE WHEN p_reason IN ('released', 'idle', 'cap', 'lost') THEN 'released' ELSE 'expired' END
   WHERE l.org_id = p_org_id AND l.service = p_service;
  RETURN true;
END
$$;

-- The predicate 0013's service_edition_commit (and storage) uses. Returns NULL
-- when (lease_id, fence) is the LIVE lease of (org, service), held by
-- p_device_id, and p_artist_id (the COMMITTED partition's artist, not the
-- lease's: review N1) is an artist of the org the holder can see; otherwise
-- the refusal token. Commit grace runs
-- to hard_expires_at (45 min); heartbeats stop at 40 min. Reads with FOR
-- SHARE so a concurrent acquire cannot slip between the check and the commit.
CREATE OR REPLACE FUNCTION sync_authz.capture_lease_commit_check(
  p_org_id uuid, p_service text, p_artist_id uuid, p_lease_id uuid, p_fence bigint, p_device_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.capture_leases%ROWTYPE;
BEGIN
  IF p_org_id IS NULL OR p_service IS NULL OR p_artist_id IS NULL OR p_lease_id IS NULL
     OR p_fence IS NULL OR p_device_id IS NULL THEN
    RETURN 'E_LEASE_BAD_ARGUMENT';
  END IF;
  SELECT l.* INTO v_row FROM public.capture_leases l
  WHERE l.org_id = p_org_id AND l.service = p_service
  FOR SHARE;
  IF NOT FOUND OR v_row.lease_id IS DISTINCT FROM p_lease_id OR v_row.fence IS DISTINCT FROM p_fence
     OR sync_authz.capture_lease_dead_reason(v_row.state, v_row.holder_device_id, v_row.last_beat_at,
                                             v_row.hard_expires_at, pg_catalog.now()) IS NOT NULL THEN
    RETURN 'E_LEASE_LOST';
  END IF;
  IF v_row.holder_device_id IS DISTINCT FROM p_device_id THEN
    RETURN 'E_LEASE_NOT_HOLDER';
  END IF;
  -- Belt and braces: the org_members trigger already ends the lease of a
  -- holder whose role left the streaming roles.
  IF NOT sync_authz.user_can_capture_streaming(p_org_id, v_row.holder_user_id) THEN
    RETURN 'E_LEASE_NOT_PERMITTED';
  END IF;
  -- Review N1: no artist binding. The committed partition's artist must be an
  -- artist of the org the holder can see (judged per partition, at commit).
  IF NOT coalesce(sync_authz.user_can_see_artist(p_org_id, v_row.holder_user_id, p_artist_id), false) THEN
    RETURN 'E_LEASE_ARTIST_FORBIDDEN';
  END IF;
  RETURN NULL;
END
$$;

-- Record a committed seq on the live lease (0013 calls it after the check).
CREATE OR REPLACE FUNCTION sync_authz.capture_lease_record_commit(
  p_org_id uuid, p_service text, p_lease_id uuid, p_seq bigint)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.capture_leases l
     SET committed_seqs = CASE WHEN p_seq = ANY (l.committed_seqs) THEN l.committed_seqs
                               ELSE l.committed_seqs || p_seq END
   WHERE l.org_id = p_org_id AND l.service = p_service AND l.lease_id = p_lease_id
     AND l.state = 'live';
$$;

-- ===========================================================================
-- 3. RPCs
-- ===========================================================================

-- --- 3a. acquire --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.capture_lease_acquire(
  p_org_id uuid,
  p_install_id uuid,
  p_service text,
  p_artist_id uuid DEFAULT NULL,
  p_kind text DEFAULT 'capture'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := (SELECT auth.uid());
  v_now     timestamptz := pg_catalog.now();
  v_kind    text := coalesce(p_kind, 'capture');
  v_device  uuid;
  v_row     public.capture_leases%ROWTYPE;
  v_reason  text;
  v_lease   uuid;
  v_part    text;
  v_head    public.edition_heads%ROWTYPE;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'capture_lease_acquire refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_service IS NULL
     OR (v_kind = 'seed' AND p_artist_id IS NULL)
     OR p_service NOT IN ('spotify', 'apple', 'amazon', 'pandora', 'pitches')
     OR v_kind NOT IN ('capture', 'seed', 'reorganise') THEN
    RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_BAD_ARGUMENT -- org, install and a service in (spotify, apple, amazon, pandora, pitches) are required (a seed also its artist); kind is capture, seed or reorganise'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT sync_authz.can_capture_streaming(p_org_id) THEN
    RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_NOT_PERMITTED -- install % may not capture streaming in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The artist is optional and informational (review N1): checked only when given.
  IF p_artist_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.artists a WHERE a.id = p_artist_id AND a.org_id = p_org_id) THEN
    RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_ARTIST_UNKNOWN -- artist % is not an artist of org %', p_artist_id, p_org_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_artist_id IS NOT NULL AND NOT coalesce(sync_authz.can_see_artist(p_org_id, p_artist_id), false) THEN
    RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_ARTIST_FORBIDDEN -- caller cannot see artist % in org %', p_artist_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_artist_id IS NOT NULL THEN
    v_part := 'artist:' || p_artist_id::text || ':' || p_service;
    SELECT h.* INTO v_head FROM public.edition_heads h
    WHERE h.org_id = p_org_id AND h.partition_key = v_part;
  END IF;

  -- 0014 bundles: an owner tool (merge, move, pitch reassign, their Undo)
  -- holds every lease it needs as kind 'reorganise', so teammates read
  -- "Alec is reorganising Elias" in the status. Only the evidence writer, an
  -- owner/admin, may take one.
  IF v_kind = 'reorganise' AND (NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false)
                                OR NOT coalesce(sync_authz.is_org_admin(p_org_id), false)) THEN
    RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_NOT_PERMITTED -- only the team''s main computer may reorganise artists'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_kind = 'seed' THEN
    IF NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false) OR v_head.seq IS NOT NULL THEN
      RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_SEED_REFUSED -- a seed lease needs the evidence writer and no service head for % yet', v_part
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  v_device := sync_authz.capture_caller_device(p_org_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lease|' || p_org_id::text || '|' || p_service, 0));

  INSERT INTO public.capture_leases (org_id, service) VALUES (p_org_id, p_service)
  ON CONFLICT (org_id, service) DO NOTHING;

  SELECT l.* INTO v_row FROM public.capture_leases l
  WHERE l.org_id = p_org_id AND l.service = p_service
  FOR UPDATE;

  v_reason := sync_authz.capture_lease_dead_reason(v_row.state, v_row.holder_device_id,
                                                   v_row.last_beat_at, v_row.hard_expires_at, v_now);
  IF v_reason IS NULL THEN
    -- Live, including a lease held by this same device: never re-entrant.
    RAISE EXCEPTION 'capture_lease_acquire refused: E_LEASE_HELD -- % is held in org %', p_service, p_org_id
      USING DETAIL = (
        SELECT pg_catalog.jsonb_build_object(
          'service', v_row.service,
          'holder_name', coalesce((SELECT p.display_name FROM public.profiles p WHERE p.user_id = v_row.holder_user_id), 'A teammate'),
          'holder_device_label', (SELECT d.device_label FROM public.devices d WHERE d.id = v_row.holder_device_id),
          'holder_is_me', v_row.holder_user_id = v_uid,
          'artist_name', (SELECT a.display_name FROM public.artists a WHERE a.id = v_row.artist_id),
          'acquired_at', v_row.acquired_at,
          'last_beat_at', v_row.last_beat_at,
          'server_now', v_now)::text);
  END IF;

  IF v_row.state = 'live' THEN
    -- Lazy expiry of a dead lease.
    PERFORM sync_authz.capture_lease_close(
      p_org_id, p_service, v_reason,
      sync_authz.capture_lease_died_at(v_reason, v_row.last_beat_at, v_row.hard_expires_at, v_now), NULL);
  END IF;

  v_lease := pg_catalog.gen_random_uuid();
  UPDATE public.capture_leases l
     SET fence = l.fence + 1,
         lease_id = v_lease,
         kind = v_kind,
         state = 'live',
         holder_device_id = v_device,
         holder_user_id = v_uid,
         artist_id = p_artist_id,
         acquired_at = v_now,
         last_beat_at = v_now,
         hard_expires_at = v_now + interval '45 minutes',
         committed_seqs = '{}'
   WHERE l.org_id = p_org_id AND l.service = p_service
  RETURNING l.* INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'lease_id', v_row.lease_id,
    'fence', v_row.fence,
    'service', v_row.service,
    'artist_id', v_row.artist_id,
    'kind', v_row.kind,
    'acquired_at', v_row.acquired_at,
    'cap_at', v_row.acquired_at + interval '40 minutes',
    'hard_expires_at', v_row.hard_expires_at,
    'server_now', v_now,
    'head_seq', coalesce(v_head.seq, 0),
    'head_sha256', v_head.sha256);
END
$$;

COMMENT ON FUNCTION public.capture_lease_acquire(uuid, uuid, text, uuid, text) IS
  '0012: take the streaming capture lock for (org, service) -- never per artist (review N1). Needs sync_authz.can_capture_streaming (owner/admin/manager). p_artist_id is optional and informational (shown by capture_leases_status); when given it must be an artist of the org the caller can see (E_LEASE_ARTIST_UNKNOWN / E_LEASE_ARTIST_FORBIDDEN); kind=seed also needs the evidence writer and no service head yet; kind=reorganise (0014 bundles) needs the evidence writer and an owner/admin. Serialised by an advisory lock on lease|org|service plus FOR UPDATE. A live lease (any holder, including this device) is E_LEASE_HELD with a json DETAIL. A dead one is closed into capture_lease_log (no_heartbeat / hard_cap / revoked) first. fence += 1, new lease_id, all times from the server clock. Returns {lease_id, fence, service, artist_id, kind, acquired_at, cap_at, hard_expires_at, server_now, head_seq, head_sha256}.';

-- --- 3b. heartbeat ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.capture_lease_heartbeat(
  p_org_id uuid,
  p_install_id uuid,
  p_lease_id uuid,
  p_fence bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    uuid := (SELECT auth.uid());
  v_now    timestamptz := pg_catalog.now();
  v_device uuid;
  v_row    public.capture_leases%ROWTYPE;
  v_reason text;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_lease_id IS NULL THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_LEASE_BAD_ARGUMENT -- org, install and lease_id are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT sync_authz.can_capture_streaming(p_org_id) THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_LEASE_NOT_PERMITTED -- install % may not capture streaming in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.capture_caller_device(p_org_id);

  SELECT l.* INTO v_row FROM public.capture_leases l
  WHERE l.org_id = p_org_id AND l.lease_id = p_lease_id
  FOR UPDATE;
  IF NOT FOUND OR (p_fence IS NOT NULL AND v_row.fence <> p_fence) THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_LEASE_LOST -- superseded: lease % is not the current lease', p_lease_id;
  END IF;
  IF v_row.holder_device_id IS DISTINCT FROM v_device THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_LEASE_NOT_HOLDER -- lease % is not held by install %', p_lease_id, p_install_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_reason := sync_authz.capture_lease_dead_reason(v_row.state, v_row.holder_device_id,
                                                   v_row.last_beat_at, v_row.hard_expires_at, v_now);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_LEASE_LOST -- %: lease % is no longer live', v_reason, p_lease_id;
  END IF;
  IF v_now >= v_row.acquired_at + interval '40 minutes' THEN
    RAISE EXCEPTION 'capture_lease_heartbeat refused: E_LEASE_CAP -- lease % reached the 40 minute cap; commits stay open until %', p_lease_id, v_row.hard_expires_at;
  END IF;

  UPDATE public.capture_leases l
     SET last_beat_at = LEAST(v_now, l.hard_expires_at)
   WHERE l.org_id = v_row.org_id AND l.service = v_row.service
  RETURNING l.* INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'lease_id', v_row.lease_id,
    'fence', v_row.fence,
    'last_beat_at', v_row.last_beat_at,
    'cap_at', v_row.acquired_at + interval '40 minutes',
    'hard_expires_at', v_row.hard_expires_at,
    'server_now', v_now);
END
$$;

COMMENT ON FUNCTION public.capture_lease_heartbeat(uuid, uuid, uuid, bigint) IS
  '0012: extend the live lease held by this install (last_beat_at = server now, never past hard_expires_at). Refusals: E_LEASE_LOST (not the current lease_id / fence, or dead: released, expired, no_heartbeat, hard_cap, revoked), E_LEASE_NOT_HOLDER (another device), E_LEASE_CAP (at or past acquired_at + 40 min; commits stay open to hard_expires_at), E_LEASE_NOT_PERMITTED.';

-- --- 3c. release --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.capture_lease_release(
  p_org_id uuid,
  p_install_id uuid,
  p_lease_id uuid,
  p_reason text DEFAULT 'released'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    uuid := (SELECT auth.uid());
  v_now    timestamptz := pg_catalog.now();
  v_device uuid;
  v_row    public.capture_leases%ROWTYPE;
  v_log    public.capture_lease_log%ROWTYPE;
  v_dead   text;
  v_reason text := coalesce(p_reason, 'released');
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'capture_lease_release refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_lease_id IS NULL
     OR v_reason NOT IN ('released', 'idle', 'cap', 'lost') THEN
    RAISE EXCEPTION 'capture_lease_release refused: E_LEASE_BAD_ARGUMENT -- org, install and lease_id are required; reason is released, idle, cap or lost'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'capture_lease_release refused: E_LEASE_NOT_PERMITTED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.capture_caller_device(p_org_id);

  SELECT l.* INTO v_row FROM public.capture_leases l
  WHERE l.org_id = p_org_id AND l.lease_id = p_lease_id
  FOR UPDATE;

  IF NOT FOUND THEN
    -- Superseded: it may be in the log already.
    SELECT g.* INTO v_log FROM public.capture_lease_log g
    WHERE g.org_id = p_org_id AND g.lease_id = p_lease_id;
    IF FOUND AND v_log.holder_device_id IS DISTINCT FROM v_device THEN
      RAISE EXCEPTION 'capture_lease_release refused: E_LEASE_NOT_HOLDER -- lease % was not held by install %', p_lease_id, p_install_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN pg_catalog.jsonb_build_object('lease_id', p_lease_id, 'already', true,
                                         'end_reason', v_log.end_reason, 'server_now', v_now);
  END IF;

  IF v_row.holder_device_id IS DISTINCT FROM v_device THEN
    RAISE EXCEPTION 'capture_lease_release refused: E_LEASE_NOT_HOLDER -- lease % is not held by install %', p_lease_id, p_install_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_dead := sync_authz.capture_lease_dead_reason(v_row.state, v_row.holder_device_id,
                                                 v_row.last_beat_at, v_row.hard_expires_at, v_now);
  IF v_dead IS NULL THEN
    PERFORM sync_authz.capture_lease_close(p_org_id, v_row.service, v_reason, v_now, v_uid);
    RETURN pg_catalog.jsonb_build_object('lease_id', p_lease_id, 'already', false,
                                         'end_reason', v_reason, 'committed_seqs', v_row.committed_seqs,
                                         'server_now', v_now);
  END IF;

  IF v_row.state = 'live' THEN
    -- Dead but not yet closed: close it with the TRUE reason; still a no-op for the caller.
    PERFORM sync_authz.capture_lease_close(
      p_org_id, v_row.service, v_dead,
      sync_authz.capture_lease_died_at(v_dead, v_row.last_beat_at, v_row.hard_expires_at, v_now), NULL);
  END IF;
  SELECT g.* INTO v_log FROM public.capture_lease_log g
  WHERE g.org_id = p_org_id AND g.lease_id = p_lease_id;
  RETURN pg_catalog.jsonb_build_object('lease_id', p_lease_id, 'already', true,
                                       'end_reason', v_log.end_reason, 'server_now', v_now);
END
$$;

COMMENT ON FUNCTION public.capture_lease_release(uuid, uuid, uuid, text) IS
  '0012: idempotent release by the HOLDER device only (E_LEASE_NOT_HOLDER otherwise). reason in released, idle, cap, lost. A live lease is closed into capture_lease_log with that reason and its committed_seqs; a lease that is already dead or superseded returns {already: true, end_reason} (a dead-but-unclosed row is closed with its true reason).';

-- --- 3d. force expire (owner / admin) -------------------------------------------
CREATE OR REPLACE FUNCTION public.capture_lease_force_expire(
  p_org_id uuid,
  p_service text,
  p_lease_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_now timestamptz := pg_catalog.now();
  v_row public.capture_leases%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'capture_lease_force_expire refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_service IS NULL OR p_lease_id IS NULL THEN
    RAISE EXCEPTION 'capture_lease_force_expire refused: E_LEASE_BAD_ARGUMENT -- org, service and lease_id are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false)
     OR NOT coalesce(sync_authz.is_org_admin(p_org_id), false) THEN
    RAISE EXCEPTION 'capture_lease_force_expire refused: E_LEASE_NOT_ADMIN -- only an owner or admin of org % may end another device''s lease', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lease|' || p_org_id::text || '|' || p_service, 0));
  SELECT l.* INTO v_row FROM public.capture_leases l
  WHERE l.org_id = p_org_id AND l.service = p_service
  FOR UPDATE;

  IF NOT FOUND OR v_row.lease_id IS DISTINCT FROM p_lease_id
     OR sync_authz.capture_lease_dead_reason(v_row.state, v_row.holder_device_id, v_row.last_beat_at,
                                             v_row.hard_expires_at, v_now) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('lease_id', p_lease_id, 'already', true, 'server_now', v_now);
  END IF;

  PERFORM sync_authz.capture_lease_close(p_org_id, p_service, 'force_expired', v_now, v_uid);
  RETURN pg_catalog.jsonb_build_object('lease_id', p_lease_id, 'already', false,
                                       'end_reason', 'force_expired', 'server_now', v_now);
END
$$;

COMMENT ON FUNCTION public.capture_lease_force_expire(uuid, text, uuid) IS
  '0012: an entitled owner/admin ends the LIVE lease p_lease_id of (org, service) as force_expired (ended_by = caller). The fence is not bumped; the holder''s next beat or commit is refused because the lease is no longer live. A non-live or superseded lease returns {already: true}.';

-- --- 3e. status (every entitled member) ----------------------------------------
CREATE OR REPLACE FUNCTION public.capture_leases_status(p_org_id uuid)
RETURNS TABLE (
  service              text,
  held                 boolean,
  kind                 text,
  fence                bigint,
  lease_id             uuid,
  holder_name          text,
  holder_device_label  text,
  holder_is_me         boolean,
  artist_name          text,
  acquired_at          timestamptz,
  last_beat_at         timestamptz,
  cap_at               timestamptz,
  hard_expires_at      timestamptz,
  last_run_name        text,
  last_run_artist_name text,
  last_run_ended_at    timestamptz,
  last_run_end_reason  text,
  server_now           timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid   uuid := (SELECT auth.uid());
  v_now   timestamptz := pg_catalog.now();
  v_admin boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'capture_leases_status refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'capture_leases_status refused: E_LEASE_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'capture_leases_status refused: E_LEASE_NOT_PERMITTED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_admin := coalesce(sync_authz.is_org_admin(p_org_id), false);

  RETURN QUERY
  WITH svc AS (
    SELECT s.service, s.ord
    FROM unnest(ARRAY['spotify', 'apple', 'amazon', 'pandora', 'pitches']) WITH ORDINALITY AS s(service, ord)
  ),
  cur AS (
    SELECT v.service, v.ord, l.kind, l.fence, l.lease_id, l.state, l.holder_device_id,
           l.holder_user_id, l.artist_id, l.acquired_at, l.last_beat_at, l.hard_expires_at,
           l.committed_seqs,
           (l.org_id IS NOT NULL
            AND sync_authz.capture_lease_dead_reason(l.state, l.holder_device_id, l.last_beat_at,
                                                     l.hard_expires_at, v_now) IS NULL) AS is_live
    FROM svc v
    LEFT JOIN public.capture_leases l ON l.org_id = p_org_id AND l.service = v.service
  ),
  runs AS (
    -- Ended runs that committed something, plus a dead-but-unclosed current row.
    SELECT g.service, g.holder_user_id, g.artist_id, g.ended_at, g.end_reason
    FROM public.capture_lease_log g
    WHERE g.org_id = p_org_id AND pg_catalog.cardinality(g.committed_seqs) > 0
    UNION ALL
    SELECT c.service, c.holder_user_id, c.artist_id,
           sync_authz.capture_lease_died_at(
             sync_authz.capture_lease_dead_reason(c.state, c.holder_device_id, c.last_beat_at, c.hard_expires_at, v_now),
             c.last_beat_at, c.hard_expires_at, v_now),
           sync_authz.capture_lease_dead_reason(c.state, c.holder_device_id, c.last_beat_at, c.hard_expires_at, v_now)
    FROM cur c
    WHERE c.state = 'live' AND NOT c.is_live AND pg_catalog.cardinality(c.committed_seqs) > 0
  ),
  last_run AS (
    SELECT DISTINCT ON (r.service) r.service, r.holder_user_id, r.artist_id, r.ended_at, r.end_reason
    FROM runs r
    ORDER BY r.service, r.ended_at DESC NULLS LAST
  )
  SELECT c.service,
         c.is_live,
         CASE WHEN c.is_live THEN c.kind END,
         c.fence,
         CASE WHEN c.is_live AND (v_admin OR c.holder_user_id = v_uid) THEN c.lease_id END,
         CASE WHEN c.is_live THEN coalesce((SELECT p.display_name FROM public.profiles p WHERE p.user_id = c.holder_user_id), 'A teammate') END,
         CASE WHEN c.is_live THEN (SELECT d.device_label FROM public.devices d WHERE d.id = c.holder_device_id) END,
         CASE WHEN c.is_live THEN c.holder_user_id = v_uid END,
         CASE WHEN c.is_live AND coalesce(sync_authz.can_see_artist(p_org_id, c.artist_id), false) THEN (SELECT a.display_name FROM public.artists a WHERE a.id = c.artist_id) END,
         CASE WHEN c.is_live THEN c.acquired_at END,
         CASE WHEN c.is_live THEN c.last_beat_at END,
         CASE WHEN c.is_live THEN c.acquired_at + interval '40 minutes' END,
         CASE WHEN c.is_live THEN c.hard_expires_at END,
         CASE WHEN lr.service IS NOT NULL THEN coalesce((SELECT p.display_name FROM public.profiles p WHERE p.user_id = lr.holder_user_id), 'A teammate') END,
         CASE WHEN coalesce(sync_authz.can_see_artist(p_org_id, lr.artist_id), false) THEN (SELECT a.display_name FROM public.artists a WHERE a.id = lr.artist_id) END,
         lr.ended_at,
         lr.end_reason,
         v_now
  FROM cur c
  LEFT JOIN last_run lr ON lr.service = c.service
  ORDER BY c.ord;
END
$$;

COMMENT ON FUNCTION public.capture_leases_status(uuid) IS
  '0012: one row per streaming service for any entitled member: whether it is held, by whom (display name, device label, holder_is_me), for which artist, since when, the cap and hard expiry, and the last run by anyone that committed something (who, artist, ended_at, reason). Dead leases read as free without a write (STABLE). lease_id is shown only to the holder and to owners/admins (needed for force-expire); no other user''s device ids are returned. artist_name and last_run_artist_name are NULL for an artist the caller cannot see (sync_authz.can_see_artist); the service row and holder stay visible.';

-- ===========================================================================
-- 4. Revocation: a member who stops being an active streaming-role member, or
--    a revoked device, loses every live lease at once (end_reason revoked).
-- ===========================================================================
CREATE OR REPLACE FUNCTION sync_authz.org_members_lease_revocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_service text;
BEGIN
  IF NOT (NEW.status = 'active' AND NEW.revoked_at IS NULL AND sync_authz.is_streaming_role(NEW.role)) THEN
    FOR v_service IN
      SELECT l.service FROM public.capture_leases l
      WHERE l.org_id = NEW.org_id AND l.holder_user_id = NEW.user_id AND l.state = 'live'
    LOOP
      PERFORM sync_authz.capture_lease_close(NEW.org_id, v_service, 'revoked', pg_catalog.now(), (SELECT auth.uid()));
    END LOOP;
  END IF;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS org_members_lease_revocation ON public.org_members;
CREATE TRIGGER org_members_lease_revocation
  AFTER UPDATE OF role, status, revoked_at ON public.org_members
  FOR EACH ROW EXECUTE FUNCTION sync_authz.org_members_lease_revocation();

CREATE OR REPLACE FUNCTION sync_authz.devices_lease_revocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_service text;
BEGIN
  IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
    FOR v_service IN
      SELECT l.service FROM public.capture_leases l
      WHERE l.org_id = NEW.org_id AND l.holder_device_id = NEW.id AND l.state = 'live'
    LOOP
      PERFORM sync_authz.capture_lease_close(NEW.org_id, v_service, 'revoked', pg_catalog.now(), (SELECT auth.uid()));
    END LOOP;
  END IF;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS devices_lease_revocation ON public.devices;
CREATE TRIGGER devices_lease_revocation
  AFTER UPDATE OF revoked_at ON public.devices
  FOR EACH ROW EXECUTE FUNCTION sync_authz.devices_lease_revocation();

-- ===========================================================================
-- 5. Grants (REVOKE ... CASCADE then GRANT, the 0004/0006 closure)
-- ===========================================================================
REVOKE ALL ON FUNCTION sync_authz.capture_lease_log_guard()                         FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.is_streaming_role(public.org_role)                FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.user_can_capture_streaming(uuid, uuid)            FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.user_can_see_artist(uuid, uuid, uuid)             FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_capture_streaming(uuid)                       FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.capture_caller_device(uuid)                       FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.capture_lease_dead_reason(text, uuid, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.capture_lease_died_at(text, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.capture_lease_close(uuid, text, text, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.capture_lease_commit_check(uuid, text, uuid, uuid, bigint, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.capture_lease_record_commit(uuid, text, uuid, bigint)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.org_members_lease_revocation()                    FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.devices_lease_revocation()                        FROM PUBLIC, anon, authenticated CASCADE;

REVOKE ALL ON FUNCTION public.capture_lease_acquire(uuid, uuid, text, uuid, text)   FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.capture_lease_heartbeat(uuid, uuid, uuid, bigint)     FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.capture_lease_release(uuid, uuid, uuid, text)         FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.capture_lease_force_expire(uuid, text, uuid)          FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.capture_leases_status(uuid)                           FROM PUBLIC, anon, authenticated CASCADE;
GRANT EXECUTE ON FUNCTION public.capture_lease_acquire(uuid, uuid, text, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.capture_lease_heartbeat(uuid, uuid, uuid, bigint)   TO authenticated;
GRANT EXECUTE ON FUNCTION public.capture_lease_release(uuid, uuid, uuid, text)       TO authenticated;
GRANT EXECUTE ON FUNCTION public.capture_lease_force_expire(uuid, text, uuid)        TO authenticated;
GRANT EXECUTE ON FUNCTION public.capture_leases_status(uuid)                         TO authenticated;

-- ===========================================================================
-- 6. Fail-closed shape assertions
-- ===========================================================================
DO $$
DECLARE
  f text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                 WHERE c.oid = 'public.capture_leases'::regclass AND c.relrowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                    WHERE c.oid = 'public.capture_lease_log'::regclass AND c.relrowsecurity) THEN
    RAISE EXCEPTION '0012 assertion failed: RLS must be enabled on capture_leases and capture_lease_log';
  END IF;
  IF has_table_privilege('authenticated', 'public.capture_leases', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.capture_leases', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.capture_lease_log', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.capture_lease_log', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION '0012 assertion failed: clients must hold no privilege on the lease tables';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
             WHERE p.schemaname = 'public' AND p.tablename IN ('capture_leases', 'capture_lease_log')) THEN
    RAISE EXCEPTION '0012 assertion failed: the lease tables must carry no RLS policy (RPC-only access)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                 WHERE t.tgrelid = 'public.capture_lease_log'::regclass
                   AND t.tgname = 'capture_lease_log_guard' AND NOT t.tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                    WHERE t.tgrelid = 'public.org_members'::regclass
                      AND t.tgname = 'org_members_lease_revocation' AND NOT t.tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                    WHERE t.tgrelid = 'public.devices'::regclass
                      AND t.tgname = 'devices_lease_revocation' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION '0012 assertion failed: the lease log guard and the two revocation triggers must be attached';
  END IF;

  FOREACH f IN ARRAY ARRAY[
    'public.capture_lease_acquire(uuid,uuid,text,uuid,text)',
    'public.capture_lease_heartbeat(uuid,uuid,uuid,bigint)',
    'public.capture_lease_release(uuid,uuid,uuid,text)',
    'public.capture_lease_force_expire(uuid,text,uuid)',
    'public.capture_leases_status(uuid)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure(f) AND p.prosecdef
        AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION '0012 assertion failed: % must be SECURITY DEFINER with search_path pinned to empty', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0012 assertion failed: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'sync_authz.can_capture_streaming(uuid)',
    'sync_authz.user_can_capture_streaming(uuid,uuid)',
    'sync_authz.capture_caller_device(uuid)',
    'sync_authz.capture_lease_close(uuid,text,text,timestamptz,uuid)',
    'sync_authz.capture_lease_commit_check(uuid,text,uuid,uuid,bigint,uuid)',
    'sync_authz.capture_lease_record_commit(uuid,text,uuid,bigint)'
  ] LOOP
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0012 assertion failed: internal helper % must not be executable by clients', f;
    END IF;
  END LOOP;
END
$$;
