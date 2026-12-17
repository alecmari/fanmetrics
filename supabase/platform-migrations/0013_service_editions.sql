-- Team Platform cloud -- migration 0013 (service editions: any streaming-role
-- teammate commits one (artist x service) partition under the capture lease).
--
-- Forward-only on top of 0012_capture_leases.sql. 0001-0012 are untouched.
-- PURE ASCII, same transport rule as 0010-0012. Additive + idempotent:
-- ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE FUNCTION, DROP ... IF EXISTS +
-- ADD for the one constraint. Safe to re-apply.
--
-- Spec: docs/PLAN-TEAM-SYNC.md sections 1.2, 1.6, 1.7, 4.2, unit U3.
--
-- WHAT IT ADDS / CHANGES
--   * Service partitions 'artist:<uuid>:<service>' (service in spotify, apple,
--     amazon, pandora, pitches; owner ruling 2026-10-19: curator pitches are
--     team work under one 'pitches' lease). 0010's shape check already admits
--     the form.
--   * edition_heads.change_id / change_partitions: set ONLY by 0014's
--     bundle_commit (an owner tool's heads, moved together); every ordinary
--     commit (edition_commit, service_edition_commit) clears them. Both
--     edition feeds return them, the partition list cut to what the caller
--     may read (sync_authz.visible_change_partitions).
--   * public.service_edition_commit -- the ONLY way a single service head moves. The
--     0011 commit body (argument, sha, signature, size, manifest, advisory
--     lock, E_EDITION_OBJECT_REUSED) with the writer/admin check REPLACED by:
--       - sync_authz.can_capture_streaming (entitled, streaming role, this
--         install is a live keyed device of the caller -- a revoked device
--         fails here) AND sync_authz.can_see_artist (a viewer sends only
--         for artists granted to it -- it must read the head to catch up);
--       - sync_authz.capture_lease_commit_check (0012): the lease of
--         (org, service) is live, lease_id AND fence match, it is held by this
--         device, and the PARTITION's artist is an artist of the org the
--         holder can see (review N1: a lease locks a service, never an
--         artist, so an owner tool holds one lease per service for a whole
--         multi-artist run);
--       - compare-and-swap: base_seq = coalesce(head.seq, 0) and
--         seq = base_seq + 1, else E_SERVICE_BASE_STALE.
--     An exact replay of the CURRENT head by the same lease, fence and device
--     (a retry whose reply was lost) answers replayed=true and moves nothing,
--     even after the lease has ended. Any other replay is refused.
--     On success: head (writer_device_id = sender, lease_id, fence, and the
--     sender's AUTHORITY SNAPSHOT: sender_device_id, sender_public_key,
--     sender_role -- judged and recorded at commit time), one edition_log row,
--     and the seq appended to the lease's committed_seqs.
--   * Review F2 (2026-10-19): a service head committed while its sender was an
--     authorised, live, keyed streaming member stays valid forever. Receivers
--     verify the signature against the RECORDED sender_public_key and never
--     re-judge the sender's CURRENT status (revoking or demoting a teammate
--     must not strand every Mac that has not applied her last head). A revoked
--     device still cannot COMMIT anything new (can_capture_streaming).
--   * Path pin: a service object is <org>/<artist>/svc-<service>-<seq>.sae.
--     Base objects stay <org>/<org|artist>/<seq>.sae (digits only), so the two
--     can never collide or be confused.
--   * edition_commit (0011 body, re-issued) refuses any partition carrying a
--     ':<suffix>' (E_EDITION_PARTITION_INVALID). Service heads move only under
--     a lease, even for the owner. Org and base partitions are unchanged.
--   * Storage: can_write_edition_object gains a third branch for
--     svc-<service>-<seq>.sae: the caller (user-granular; Storage cannot see
--     the install) holds the LIVE lease for (org, service) (any artist: N1), is
--     an entitled streaming-role member who can see that artist, the object is not already committed
--     (immutable), and <seq> = current service head seq + 1. Deletes stay
--     owner/writer-only (0011 can_delete_edition_object, unchanged), so
--     teammates never delete anything. Reads stay 0010's artist read rule.
--   * edition_heads_since (0011 form, re-issued) adds a filter that hides
--     every suffixed partition: format-1 receivers keep seeing only org and
--     base heads.
--   * public.edition_heads_since_v2 -- the format-2 receiver feed: every head
--     the caller may read (org, base, service), with kind, service, lease_id,
--     fence, sender_public_key and a per-kind writer_active. For a service
--     head both come from the commit-time snapshot (see F2 above).
--   * edition_prune: unchanged. 0011 already ranks per partition_key, so each
--     service partition keeps its newest 3 like a base partition does.
--
-- DEVIATION FROM THE PLAN TEXT (section 4.2): the plan's v1 filter
-- "partition_key !~ ':'" would also hide every base partition
-- ('artist:<uuid>' contains a colon). The filter used here is
-- "partition_key !~ '^artist:[^:]*:'" (a SECOND colon), which hides only
-- suffixed partitions.
--
-- NEW TYPED REFUSALS:
--   E_SERVICE_NOT_PERMITTED  not a streaming-capable live keyed device      42501
--   E_SERVICE_BASE_STALE     base_seq is not the current head seq           P0001
--   (re-raised from 0012's capture_lease_commit_check)
--   E_LEASE_LOST             lease id / fence not the live lease            P0001
--   E_LEASE_NOT_HOLDER       live lease held by another device              42501
--   E_LEASE_ARTIST_FORBIDDEN the holder cannot see the partition's artist   P0001
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Preconditions (fail-closed): 0012 must be applied.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(x.obj, ', ') INTO missing
  FROM unnest(ARRAY['public.edition_heads', 'public.edition_log', 'public.devices',
                    'public.org_members', 'public.artists', 'public.license_seats',
                    'public.capture_leases', 'public.capture_lease_log',
                    'storage.objects']) AS x(obj)
  WHERE to_regclass(x.obj) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0013 precondition failed: % is absent (apply 0012 first)', missing;
  END IF;

  SELECT string_agg(x.fn, ', ') INTO missing
  FROM unnest(ARRAY['sync_authz.user_is_org_admin(uuid,uuid)',
                    'sync_authz.caller_holds_edition_writer(uuid)',
                    'sync_authz.is_entitled(uuid)',
                    'sync_authz.is_evidence_writer(uuid)',
                    'sync_authz.is_org_admin(uuid)',
                    'sync_authz.edition_partition_artist(text)',
                    'sync_authz.edition_manifest_meta_ok(jsonb)',
                    'sync_authz.edition_object_scope(text)',
                    'sync_authz.can_read_edition_scope(uuid,uuid)',
                    'sync_authz.can_see_artist(uuid,uuid)',
                    'sync_authz.can_delete_edition_object(text,text)',
                    'sync_authz.is_streaming_role(public.org_role)',
                    'sync_authz.user_can_capture_streaming(uuid,uuid)',
                    'sync_authz.can_capture_streaming(uuid)',
                    'sync_authz.capture_caller_device(uuid)',
                    'sync_authz.capture_lease_dead_reason(text,uuid,timestamptz,timestamptz,timestamptz)',
                    'sync_authz.capture_lease_commit_check(uuid,text,uuid,uuid,bigint,uuid)',
                    'sync_authz.capture_lease_record_commit(uuid,text,uuid,bigint)',
                    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
                    'public.edition_heads_since(uuid,timestamptz)',
                    'public.edition_prune(uuid,uuid)',
                    'public.capture_lease_acquire(uuid,uuid,text,uuid,text)']) AS x(fn)
  WHERE to_regprocedure(x.fn) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0013 precondition failed: % is absent (apply 0012 first)', missing;
  END IF;
END
$$;

-- ===========================================================================
-- 1. edition_heads: the lease a service head was committed under
-- ===========================================================================
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS lease_id uuid;
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS fence bigint;
-- Review F2: the sender's authority, judged and recorded at COMMIT time. No FK:
-- the snapshot must survive the device row being revoked or deleted.
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS sender_device_id uuid;
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS sender_public_key text;
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS sender_role text;

ALTER TABLE public.edition_heads DROP CONSTRAINT IF EXISTS edition_heads_lease_shape;
-- Review 5 F3: org and base heads carry the same commit-time snapshot (no lease)
-- when edition_commit / bundle_commit wrote them; NULL only on heads written
-- before that rule.
ALTER TABLE public.edition_heads ADD CONSTRAINT edition_heads_lease_shape CHECK (
  (lease_id IS NULL AND fence IS NULL
   AND ((sender_device_id IS NULL AND sender_public_key IS NULL AND sender_role IS NULL)
        OR (sender_device_id IS NOT NULL AND sender_public_key IS NOT NULL AND sender_role IS NOT NULL
            AND (partition_key = 'org' OR partition_key ~ '^artist:[0-9a-f-]{36}$'))))
  OR (lease_id IS NOT NULL AND fence IS NOT NULL
      AND sender_device_id IS NOT NULL AND sender_public_key IS NOT NULL AND sender_role IS NOT NULL
      AND partition_key ~ '^artist:[0-9a-f-]{36}:(spotify|apple|amazon|pandora|pitches)$')
);

-- Bundle commits (0014): an owner tool that changes several partitions moves
-- all their heads in ONE server transaction and tags each with the bundle's
-- change id and its partition list. Every ordinary commit clears both.
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS change_id uuid;
ALTER TABLE public.edition_heads ADD COLUMN IF NOT EXISTS change_partitions text[];
ALTER TABLE public.edition_heads DROP CONSTRAINT IF EXISTS edition_heads_change_shape;
ALTER TABLE public.edition_heads ADD CONSTRAINT edition_heads_change_shape CHECK (
  (change_id IS NULL AND change_partitions IS NULL)
  OR (change_id IS NOT NULL AND change_partitions IS NOT NULL
      AND cardinality(change_partitions) BETWEEN 1 AND 64
      AND partition_key = ANY (change_partitions))
);

COMMENT ON COLUMN public.edition_heads.lease_id IS
  '0013: the capture lease a SERVICE head was committed under (NULL for org and base heads). Receivers compare it with the signed manifest (E_EDITION_HEAD_MISMATCH).';
COMMENT ON COLUMN public.edition_heads.fence IS
  '0013: the lease fence quoted by the service commit (NULL for org and base heads).';
COMMENT ON COLUMN public.edition_heads.sender_device_id IS
  '0013 (review F2; review 5 F3 for org/base): the device that committed this head, recorded at commit time (no FK; survives revoke/delete). NULL only on org/base heads written before review 5.';
COMMENT ON COLUMN public.edition_heads.sender_public_key IS
  '0013 (review F2; review 5 F3 for org/base): the sender device ed25519 public key AS OF COMMIT. Receivers verify the object against this key and do not re-judge the sender''s current status: a revoked or replaced device can commit nothing new, but what it committed while authorised stays valid.';
COMMENT ON COLUMN public.edition_heads.sender_role IS
  '0013 (review F2): the sender''s org role AS OF COMMIT (audit snapshot).';
COMMENT ON COLUMN public.edition_heads.change_id IS
  '0013: the bundle (0014 bundle_commit) this head was committed in, or NULL. Receivers apply every head of one bundle together, in one local transaction.';
COMMENT ON COLUMN public.edition_heads.change_partitions IS
  '0013: every partition the bundle moved (NULL when change_id is NULL). A receiver applies the CURRENT heads of all of them together.';

-- ===========================================================================
-- 2. Helpers (internal; no client grant)
-- ===========================================================================

-- 'artist:<uuid>:<service>' -> service when it is one of the four; else NULL.
CREATE OR REPLACE FUNCTION sync_authz.service_of_partition(p_partition text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_partition ~ '^artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(spotify|apple|amazon|pandora|pitches)$'
      THEN pg_catalog.substr(p_partition, 45)
    ELSE NULL
  END;
$$;

-- Does a partition key carry any ':<suffix>' after the artist uuid?
CREATE OR REPLACE FUNCTION sync_authz.edition_partition_is_suffixed(p_partition text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(p_partition ~ '^artist:[^:]*:', false);
$$;

-- A named user may SEND service editions in p_org_id: active streaming-role
-- member holding a seat. The is_entitled + is_streaming_role rule, for a
-- named user instead of auth.uid(). Review F2: NO LONGER used for the v2
-- feed's writer_active (authority is judged at commit time); kept as an
-- internal helper for status/audit queries.
CREATE OR REPLACE FUNCTION sync_authz.user_is_streaming_sender(p_org_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT sync_authz.user_can_capture_streaming(p_org_id, p_user_id)
     AND EXISTS (
       SELECT 1 FROM public.license_seats s
       WHERE s.org_id = p_org_id AND s.user_id = p_user_id AND s.released_at IS NULL
     );
$$;

-- Storage branch (user-granular): the caller holds the LIVE lease of
-- (p_org_id, p_service) -- any artist, review N1 -- from one of the caller's live devices,
-- is an entitled streaming-role member, and p_seq is the next seq of that
-- service partition. The per-device check is service_edition_commit's.
CREATE OR REPLACE FUNCTION sync_authz.caller_may_write_service_object(
  p_org_id uuid, p_artist_id uuid, p_service text, p_seq bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(sync_authz.is_entitled(p_org_id), false)
     AND sync_authz.user_can_capture_streaming(p_org_id, (SELECT auth.uid()))
     AND coalesce(sync_authz.can_see_artist(p_org_id, p_artist_id), false)
     AND EXISTS (
       SELECT 1
       FROM public.capture_leases l
       JOIN public.devices d ON d.id = l.holder_device_id
       WHERE l.org_id = p_org_id
         AND l.service = p_service
         AND l.holder_user_id = (SELECT auth.uid())
         AND d.user_id = (SELECT auth.uid())
         AND d.revoked_at IS NULL
         AND sync_authz.capture_lease_dead_reason(l.state, l.holder_device_id, l.last_beat_at,
                                                  l.hard_expires_at, pg_catalog.now()) IS NULL
     )
     AND p_seq = coalesce((
       SELECT h.seq FROM public.edition_heads h
       WHERE h.org_id = p_org_id
         AND h.partition_key = 'artist:' || p_artist_id::text || ':' || p_service
     ), 0) + 1;
$$;

-- The partitions of a bundle the CALLER may read (a teammate never learns of a
-- hidden artist's partition). NULL stays NULL.
CREATE OR REPLACE FUNCTION sync_authz.visible_change_partitions(p_org_id uuid, p_partitions text[])
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN p_partitions IS NULL THEN NULL ELSE ARRAY(
    SELECT x FROM unnest(p_partitions) AS x
    WHERE coalesce(sync_authz.can_read_edition_scope(p_org_id, sync_authz.edition_partition_artist(x)), false)
    ORDER BY x) END;
$$;

-- ===========================================================================
-- 3. Storage write rule (third branch for service objects)
-- ===========================================================================
CREATE OR REPLACE FUNCTION sync_authz.can_write_edition_object(p_bucket text, p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_bucket IN ('editions', 'covers')
     AND coalesce((
       SELECT s.ok
          AND (s.artist_id IS NULL OR EXISTS (
                SELECT 1 FROM public.artists a
                WHERE a.id = s.artist_id AND a.org_id = s.org_id))
          AND CASE
                -- 0011 base branch, unchanged: <seq>.sae by the writer's owner.
                WHEN p_bucket = 'editions'
                     AND pg_catalog.split_part(p_name, '/', 3) ~ '^[1-9][0-9]{0,18}\.sae$'
                  THEN NOT EXISTS (
                         SELECT 1 FROM public.edition_log l
                         WHERE l.org_id = s.org_id AND l.object_path = p_name)
                       AND sync_authz.caller_holds_edition_writer(s.org_id)
                -- 0013 service branch: svc-<service>-<seq>.sae by the lease holder.
                WHEN p_bucket = 'editions'
                     AND pg_catalog.split_part(p_name, '/', 3) ~ '^svc-(spotify|apple|amazon|pandora|pitches)-[1-9][0-9]{0,17}\.sae$'
                  THEN s.artist_id IS NOT NULL
                       AND NOT EXISTS (
                         SELECT 1 FROM public.edition_log l
                         WHERE l.org_id = s.org_id AND l.object_path = p_name)
                       AND sync_authz.caller_may_write_service_object(
                             s.org_id, s.artist_id,
                             (pg_catalog.regexp_match(pg_catalog.split_part(p_name, '/', 3),
                                                      '^svc-([a-z]+)-([0-9]+)\.sae$'))[1],
                             (pg_catalog.regexp_match(pg_catalog.split_part(p_name, '/', 3),
                                                      '^svc-([a-z]+)-([0-9]+)\.sae$'))[2]::bigint)
                -- 0011 covers branch, unchanged.
                WHEN p_bucket = 'covers'
                  THEN s.artist_id IS NOT NULL
                       AND pg_catalog.split_part(p_name, '/', 3) ~ '^[0-9a-f]{40}-[0-9a-f]{16}\.(jpg|png)$'
                       AND sync_authz.caller_holds_edition_writer(s.org_id)
                ELSE false
              END
       FROM sync_authz.edition_object_scope(p_name) AS s
     ), false);
$$;

COMMENT ON FUNCTION sync_authz.can_write_edition_object(text, text) IS
  '0013 storage write rule (INSERT/UPDATE): well-formed <org>/<org|artist>/<file>, artist (if any) of the org, and one of: editions <seq>.sae by the owner of the org''s live writer device (0011); editions svc-<service>-<seq>.sae under an artist by the live lease holder of (org, service) (any artist it can see, review N1), seq = service head + 1 (0013); covers <sha1>-<sha256 16>.(jpg|png) under an artist by the writer device''s owner (0011). A committed editions object (edition_log path) is immutable.';

-- ===========================================================================
-- 4. edition_commit (0011 body + one guard: no suffixed partitions)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.edition_commit(
  p_org_id uuid,
  p_install_id uuid,
  p_partition_key text,
  p_seq bigint,
  p_object_path text,
  p_sha256 text,
  p_size_bytes bigint,
  p_signature text,
  p_manifest_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       uuid := (SELECT auth.uid());
  v_artist    uuid;
  v_device    uuid;
  v_head      public.edition_heads%ROWTYPE;
  v_now       timestamptz := pg_catalog.now();
  v_prefix    text;
  v_meta      jsonb := coalesce(p_manifest_meta, '{}'::jsonb);
  v_has_head  boolean;
  v_key       text;
  v_role      text;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'edition_commit refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_partition_key IS NULL OR p_seq IS NULL
     OR p_object_path IS NULL OR p_sha256 IS NULL OR p_size_bytes IS NULL OR p_signature IS NULL THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_BAD_ARGUMENT -- every argument except manifest_meta is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- 0013: service (suffixed) partitions move only through service_edition_commit.
  IF sync_authz.edition_partition_is_suffixed(p_partition_key) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_PARTITION_INVALID -- partition % carries a suffix; service partitions move only through service_edition_commit under a capture lease', p_partition_key
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 0011: the writer device AND a current owner/admin (r2-1).
  IF NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false)
     OR NOT coalesce(sync_authz.is_org_admin(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_NOT_WRITER -- install % is not the evidence writer of org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_artist := sync_authz.edition_partition_artist(p_partition_key);
  IF v_artist IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.artists a WHERE a.id = v_artist AND a.org_id = p_org_id) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_ARTIST_UNKNOWN -- artist % is not an artist of org %', v_artist, p_org_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_seq <= 0 THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_BAD_ARGUMENT -- seq must be positive'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- 0011: the object path is pinned to the seq (r2-2): <org>/<org|artist>/<seq>.sae.
  v_prefix := p_org_id::text || '/' || coalesce(v_artist::text, 'org') || '/';
  IF p_object_path <> v_prefix || p_seq::text || '.sae' THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_PATH_INVALID -- object_path must be %<seq>.sae', v_prefix
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_HASH_INVALID -- sha256 must be 64 lowercase hex characters'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_signature !~ '^[A-Za-z0-9+/]{86}==$' THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_SIGNATURE_INVALID -- signature must be base64 of a 64-byte ed25519 signature'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_size_bytes <= 0 OR p_size_bytes >= 47185920 THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_TOO_LARGE -- size_bytes % is outside 1..47185919 (45 MiB cap)', p_size_bytes
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT sync_authz.edition_manifest_meta_ok(v_meta) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_MANIFEST_INVALID -- manifest_meta may hold only format, writer_head, built_at and as_of{source: timestamp}'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT d.id, d.public_key INTO v_device, v_key
  FROM public.devices d
  WHERE d.org_id = p_org_id AND d.user_id = v_uid
    AND d.install_id = p_install_id AND d.revoked_at IS NULL;
  -- Review 5 F3: the commit-time authority snapshot (all or nothing).
  v_role := sync_authz.member_role(p_org_id)::text;
  IF v_device IS NULL OR v_key IS NULL OR v_role IS NULL THEN
    v_key := NULL;
    v_role := NULL;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('edition_commit|' || p_org_id::text || '|' || p_partition_key, 0));

  SELECT h.* INTO v_head
  FROM public.edition_heads h
  WHERE h.org_id = p_org_id AND h.partition_key = p_partition_key;
  v_has_head := FOUND;

  IF v_has_head THEN
    IF p_seq < v_head.seq THEN
      RAISE EXCEPTION 'edition_commit refused: E_EDITION_SEQ_STALE -- seq % is lower than the current head seq %', p_seq, v_head.seq;
    END IF;
    IF p_seq = v_head.seq THEN
      IF p_sha256 = v_head.sha256 THEN
        RETURN pg_catalog.jsonb_build_object(
          'org_id', p_org_id, 'partition_key', p_partition_key, 'seq', v_head.seq,
          'object_path', v_head.object_path, 'sha256', v_head.sha256,
          'committed_at', v_head.committed_at, 'replayed', true);
      END IF;
      RAISE EXCEPTION 'edition_commit refused: E_EDITION_SEQ_CONFLICT -- seq % is already committed with a different sha256', p_seq;
    END IF;
  END IF;

  -- 0011 (r2-2): an object already committed anywhere in this org at a
  -- different (partition, seq) is never a new edition (rollback / replay).
  IF EXISTS (
    SELECT 1 FROM public.edition_log l
    WHERE l.org_id = p_org_id AND l.sha256 = p_sha256
      AND (l.partition_key, l.seq) IS DISTINCT FROM (p_partition_key, p_seq)
  ) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_OBJECT_REUSED -- sha256 % is already committed at another partition or seq', p_sha256;
  END IF;

  IF v_has_head THEN
    UPDATE public.edition_heads h
       SET seq = p_seq, object_path = p_object_path, sha256 = p_sha256,
           size_bytes = p_size_bytes, signature = p_signature,
           writer_device_id = v_device, manifest_meta = v_meta, committed_at = v_now,
           sender_device_id = CASE WHEN v_key IS NULL THEN NULL ELSE v_device END,
           sender_public_key = v_key, sender_role = v_role,
           change_id = NULL, change_partitions = NULL
     WHERE h.org_id = p_org_id AND h.partition_key = p_partition_key;
  ELSE
    INSERT INTO public.edition_heads (org_id, partition_key, artist_id, seq, object_path, sha256,
                                      size_bytes, signature, writer_device_id, manifest_meta, committed_at,
                                      sender_device_id, sender_public_key, sender_role)
    VALUES (p_org_id, p_partition_key, v_artist, p_seq, p_object_path, p_sha256,
            p_size_bytes, p_signature, v_device, v_meta, v_now,
            CASE WHEN v_key IS NULL THEN NULL ELSE v_device END, v_key, v_role);
  END IF;

  INSERT INTO public.edition_log (org_id, partition_key, seq, object_path, sha256, size_bytes,
                                  signature, writer_device_id, committed_by, committed_at)
  VALUES (p_org_id, p_partition_key, p_seq, p_object_path, p_sha256, p_size_bytes,
          p_signature, v_device, v_uid, v_now);

  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id, 'partition_key', p_partition_key, 'seq', p_seq,
    'object_path', p_object_path, 'sha256', p_sha256,
    'committed_at', v_now, 'replayed', false);
END
$$;

COMMENT ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb) IS
  '0013 (0011 body + one guard): move an org or base partition head. A partition with a '':<suffix>'' is E_EDITION_PARTITION_INVALID (service heads move only through service_edition_commit). Otherwise exactly 0011: sets app.install_id first; refuses unless entitled AND sync_authz.is_evidence_writer AND a current owner/admin (E_EDITION_NOT_WRITER). object_path must be exactly <org>/<org|artist>/<seq>.sae. seq must exceed the head (E_EDITION_SEQ_STALE); equal seq + equal sha256 is an idempotent replay (replayed=true); equal seq + other sha256 is E_EDITION_SEQ_CONFLICT. A sha256 already committed in this org at another (partition, seq) is E_EDITION_OBJECT_REUSED.';

-- ===========================================================================
-- 5. service_edition_commit
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.service_edition_commit(
  p_org_id uuid,
  p_install_id uuid,
  p_partition_key text,
  p_seq bigint,
  p_base_seq bigint,
  p_object_path text,
  p_sha256 text,
  p_size_bytes bigint,
  p_signature text,
  p_manifest_meta jsonb,
  p_lease_id uuid,
  p_fence bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       uuid := (SELECT auth.uid());
  v_artist    uuid;
  v_service   text;
  v_device    uuid;
  v_head      public.edition_heads%ROWTYPE;
  v_now       timestamptz := pg_catalog.now();
  v_meta      jsonb := coalesce(p_manifest_meta, '{}'::jsonb);
  v_has_head  boolean;
  v_token     text;
  v_key       text;
  v_role      text;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_partition_key IS NULL OR p_seq IS NULL
     OR p_base_seq IS NULL OR p_object_path IS NULL OR p_sha256 IS NULL OR p_size_bytes IS NULL
     OR p_signature IS NULL OR p_lease_id IS NULL OR p_fence IS NULL THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_BAD_ARGUMENT -- every argument except manifest_meta is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_service := sync_authz.service_of_partition(p_partition_key);
  IF v_service IS NULL THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_PARTITION_INVALID -- partition must be artist:<uuid>:<spotify|apple|amazon|pandora|pitches>'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_artist := sync_authz.edition_partition_artist(p_partition_key);

  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Replaces 0011's writer/admin rule: streaming role on a live keyed device.
  IF NOT coalesce(sync_authz.can_capture_streaming(p_org_id), false) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_SERVICE_NOT_PERMITTED -- install % may not send service editions in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.artists a WHERE a.id = v_artist AND a.org_id = p_org_id) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_ARTIST_UNKNOWN -- artist % is not an artist of org %', v_artist, p_org_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The sender must be able to read the artist (it catches up from the head
  -- object before it captures). Viewers see only their granted artists.
  IF NOT coalesce(sync_authz.can_see_artist(p_org_id, v_artist), false) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_SERVICE_NOT_PERMITTED -- caller may not see artist % in org %', v_artist, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_seq <= 0 OR p_base_seq < 0 OR p_seq <> p_base_seq + 1 THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_BAD_ARGUMENT -- seq must be base_seq + 1 with base_seq >= 0'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Path pin: <org>/<artist>/svc-<service>-<seq>.sae (never a base <seq>.sae).
  IF p_object_path <> p_org_id::text || '/' || v_artist::text || '/svc-' || v_service || '-' || p_seq::text || '.sae' THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_PATH_INVALID -- object_path must be %/%/svc-%-<seq>.sae', p_org_id, v_artist, v_service
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_HASH_INVALID -- sha256 must be 64 lowercase hex characters'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_signature !~ '^[A-Za-z0-9+/]{86}==$' THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_SIGNATURE_INVALID -- signature must be base64 of a 64-byte ed25519 signature'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_size_bytes <= 0 OR p_size_bytes >= 47185920 THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_TOO_LARGE -- size_bytes % is outside 1..47185919 (45 MiB cap)', p_size_bytes
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT sync_authz.edition_manifest_meta_ok(v_meta) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_MANIFEST_INVALID -- manifest_meta may hold only format, writer_head, built_at and as_of{source: timestamp}'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_device := sync_authz.capture_caller_device(p_org_id);
  -- Review F2: the authority snapshot recorded on the head. can_capture_streaming
  -- above already proved this device live and keyed and the role streaming.
  SELECT d.public_key INTO v_key FROM public.devices d WHERE d.id = v_device AND d.revoked_at IS NULL;
  v_role := sync_authz.member_role(p_org_id)::text;
  IF v_device IS NULL OR v_key IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_SERVICE_NOT_PERMITTED -- install % is not a live keyed device of a member of org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('edition_commit|' || p_org_id::text || '|' || p_partition_key, 0));

  SELECT h.* INTO v_head
  FROM public.edition_heads h
  WHERE h.org_id = p_org_id AND h.partition_key = p_partition_key;
  v_has_head := FOUND;

  -- Exact replay of the CURRENT head by the same lease, fence and device: a
  -- retry whose reply was lost. Moves nothing; answered even after the lease
  -- has ended, so the sender is never told a shared capture was not shared.
  IF v_has_head AND p_seq = v_head.seq AND p_sha256 = v_head.sha256
     AND v_head.lease_id = p_lease_id AND v_head.fence = p_fence
     AND v_head.writer_device_id = v_device THEN
    RETURN pg_catalog.jsonb_build_object(
      'org_id', p_org_id, 'partition_key', p_partition_key, 'service', v_service,
      'seq', v_head.seq, 'base_seq', v_head.seq - 1,
      'object_path', v_head.object_path, 'sha256', v_head.sha256,
      'lease_id', v_head.lease_id, 'fence', v_head.fence,
      'committed_at', v_head.committed_at, 'replayed', true);
  END IF;

  -- The lease (0012): live, lease_id + fence match, this device; the
  -- partition's artist visible to the holder (no artist binding: review N1).
  v_token := sync_authz.capture_lease_commit_check(p_org_id, v_service, v_artist, p_lease_id, p_fence, v_device);
  IF v_token IS NOT NULL THEN
    IF v_token = 'E_LEASE_NOT_HOLDER' THEN
      RAISE EXCEPTION 'service_edition_commit refused: E_LEASE_NOT_HOLDER -- the % lease is held by another device', v_service
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RAISE EXCEPTION 'service_edition_commit refused: % -- lease % (fence %) is not the live % lease (or its holder cannot see this artist)', v_token, p_lease_id, p_fence, v_service;
  END IF;

  -- Compare-and-swap on the head.
  IF p_base_seq <> coalesce(v_head.seq, 0) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_SERVICE_BASE_STALE -- base_seq % is not the current head seq %', p_base_seq, coalesce(v_head.seq, 0);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.edition_log l
    WHERE l.org_id = p_org_id AND l.sha256 = p_sha256
      AND (l.partition_key, l.seq) IS DISTINCT FROM (p_partition_key, p_seq)
  ) THEN
    RAISE EXCEPTION 'service_edition_commit refused: E_EDITION_OBJECT_REUSED -- sha256 % is already committed at another partition or seq', p_sha256;
  END IF;

  IF v_has_head THEN
    UPDATE public.edition_heads h
       SET seq = p_seq, object_path = p_object_path, sha256 = p_sha256,
           size_bytes = p_size_bytes, signature = p_signature,
           writer_device_id = v_device, manifest_meta = v_meta, committed_at = v_now,
           lease_id = p_lease_id, fence = p_fence,
           sender_device_id = v_device, sender_public_key = v_key, sender_role = v_role,
           change_id = NULL, change_partitions = NULL
     WHERE h.org_id = p_org_id AND h.partition_key = p_partition_key;
  ELSE
    INSERT INTO public.edition_heads (org_id, partition_key, artist_id, seq, object_path, sha256,
                                      size_bytes, signature, writer_device_id, manifest_meta,
                                      committed_at, lease_id, fence,
                                      sender_device_id, sender_public_key, sender_role)
    VALUES (p_org_id, p_partition_key, v_artist, p_seq, p_object_path, p_sha256,
            p_size_bytes, p_signature, v_device, v_meta, v_now, p_lease_id, p_fence,
            v_device, v_key, v_role);
  END IF;

  INSERT INTO public.edition_log (org_id, partition_key, seq, object_path, sha256, size_bytes,
                                  signature, writer_device_id, committed_by, committed_at)
  VALUES (p_org_id, p_partition_key, p_seq, p_object_path, p_sha256, p_size_bytes,
          p_signature, v_device, v_uid, v_now);

  PERFORM sync_authz.capture_lease_record_commit(p_org_id, v_service, p_lease_id, p_seq);

  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id, 'partition_key', p_partition_key, 'service', v_service,
    'seq', p_seq, 'base_seq', p_base_seq,
    'object_path', p_object_path, 'sha256', p_sha256,
    'lease_id', p_lease_id, 'fence', p_fence,
    'committed_at', v_now, 'replayed', false);
END
$$;

COMMENT ON FUNCTION public.service_edition_commit(uuid, uuid, text, bigint, bigint, text, text, bigint, text, jsonb, uuid, bigint) IS
  '0013: move a SERVICE partition head (artist:<uuid>:<spotify|apple|amazon|pandora|pitches>) under the capture lease. Needs entitled + can_capture_streaming (E_SERVICE_NOT_PERMITTED; a revoked device fails here), the live lease of (org, service) with matching lease_id and fence, held by this device; the partition''s artist must be visible to the holder (E_LEASE_LOST / E_LEASE_NOT_HOLDER / E_LEASE_ARTIST_FORBIDDEN; review N1: no artist binding), seq = base_seq + 1 and base_seq = current head seq or 0 (E_SERVICE_BASE_STALE). object_path must be exactly <org>/<artist>/svc-<service>-<seq>.sae. An exact replay of the current head by the same lease, fence and device returns replayed=true. Same sha / signature / size / manifest / E_EDITION_OBJECT_REUSED rules as edition_commit. Writes the head (writer_device_id = sender, lease_id, fence, and the commit-time authority snapshot sender_device_id / sender_public_key / sender_role -- review F2), one edition_log row, and appends seq to the lease''s committed_seqs.';

-- ===========================================================================
-- 6. edition_heads_since (0011 form + filter: format-1 never sees a suffix)
-- ===========================================================================
-- The return type gains change_id / change_partitions: dropped and re-created
-- (grants are re-issued in section 8).
DROP FUNCTION IF EXISTS public.edition_heads_since(uuid, timestamptz);
CREATE FUNCTION public.edition_heads_since(
  p_org_id uuid,
  p_since timestamptz DEFAULT NULL
)
RETURNS TABLE (
  partition_key      text,
  artist_id          uuid,
  seq                bigint,
  object_path        text,
  sha256             text,
  size_bytes         bigint,
  signature          text,
  writer_device_id   uuid,
  writer_public_key  text,
  writer_active      boolean,
  manifest_meta      jsonb,
  committed_at       timestamptz,
  change_id          uuid,
  change_partitions  text[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'edition_heads_since refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'edition_heads_since refused: E_EDITION_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_heads_since refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT h.partition_key, h.artist_id, h.seq, h.object_path, h.sha256, h.size_bytes,
         h.signature, h.writer_device_id,
         -- Review 5 F3: a head carrying the commit-time snapshot is judged by it.
         CASE WHEN h.sender_public_key IS NOT NULL THEN h.sender_public_key ELSE d.public_key END,
         CASE WHEN h.sender_public_key IS NOT NULL THEN h.sender_device_id IS NOT NULL
              ELSE (d.id IS NOT NULL AND d.revoked_at IS NULL AND d.evidence_writer_at IS NOT NULL
                    AND sync_authz.user_is_org_admin(d.org_id, d.user_id)) END,
         h.manifest_meta, h.committed_at, h.change_id,
         sync_authz.visible_change_partitions(h.org_id, h.change_partitions)
  FROM public.edition_heads h
  LEFT JOIN public.devices d ON d.id = h.writer_device_id
  WHERE h.org_id = p_org_id
    AND (p_since IS NULL OR h.committed_at > p_since)
    AND NOT sync_authz.edition_partition_is_suffixed(h.partition_key)
    AND sync_authz.can_read_edition_scope(h.org_id, h.artist_id)
  ORDER BY h.committed_at, h.partition_key;
END
$$;

COMMENT ON FUNCTION public.edition_heads_since(uuid, timestamptz) IS
  '0013 (0011 form + filter): org and base heads committed after p_since (all when NULL), filtered by sync_authz.can_read_edition_scope. Suffixed (service) partitions are never returned, so format-1 receivers are unaffected by service editions. Review 5 F3: a head carrying the commit-time snapshot (sender_public_key) reports that key and writer_active = true (judged at commit); an older head without it: device live, still the designated writer, and its user still an active owner/admin.';

-- ===========================================================================
-- 7. edition_heads_since_v2 (format-2 receiver feed)
-- ===========================================================================
DROP FUNCTION IF EXISTS public.edition_heads_since_v2(uuid, timestamptz);
CREATE FUNCTION public.edition_heads_since_v2(
  p_org_id uuid,
  p_since timestamptz DEFAULT NULL
)
RETURNS TABLE (
  partition_key      text,
  artist_id          uuid,
  kind               text,
  service            text,
  seq                bigint,
  object_path        text,
  sha256             text,
  size_bytes         bigint,
  signature          text,
  writer_device_id   uuid,
  writer_public_key  text,
  sender_public_key  text,
  writer_active      boolean,
  lease_id           uuid,
  fence              bigint,
  manifest_meta      jsonb,
  committed_at       timestamptz,
  change_id          uuid,
  change_partitions  text[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'edition_heads_since_v2 refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'edition_heads_since_v2 refused: E_EDITION_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_heads_since_v2 refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT h.partition_key, h.artist_id, k.kind, k.service, h.seq, h.object_path, h.sha256,
         h.size_bytes, h.signature,
         CASE WHEN k.kind = 'service' THEN h.sender_device_id ELSE h.writer_device_id END,
         CASE WHEN k.kind = 'service' OR h.sender_public_key IS NOT NULL THEN h.sender_public_key ELSE d.public_key END,
         CASE WHEN k.kind = 'service' OR h.sender_public_key IS NOT NULL THEN h.sender_public_key ELSE d.public_key END,
         CASE
           -- Review F2 (service) / review 5 F3 (org, base): authority was judged
           -- at COMMIT time and recorded; the sender's CURRENT status (revoked,
           -- demoted, left, replaced) is not re-checked. Heads written before
           -- the snapshot existed fall back to the current-writer rule.
           WHEN k.kind = 'service' OR h.sender_public_key IS NOT NULL THEN
             (h.sender_device_id IS NOT NULL AND h.sender_public_key IS NOT NULL)
           ELSE
             (d.id IS NOT NULL AND d.revoked_at IS NULL AND d.evidence_writer_at IS NOT NULL
              AND sync_authz.user_is_org_admin(d.org_id, d.user_id))
         END,
         h.lease_id, h.fence, h.manifest_meta, h.committed_at, h.change_id,
         sync_authz.visible_change_partitions(h.org_id, h.change_partitions)
  FROM public.edition_heads h
  CROSS JOIN LATERAL (
    SELECT CASE
             WHEN h.partition_key = 'org' THEN 'org'
             WHEN sync_authz.service_of_partition(h.partition_key) IS NOT NULL THEN 'service'
             WHEN NOT sync_authz.edition_partition_is_suffixed(h.partition_key) THEN 'base'
             ELSE 'other'
           END AS kind,
           sync_authz.service_of_partition(h.partition_key) AS service
  ) k
  LEFT JOIN public.devices d ON d.id = h.writer_device_id
  WHERE h.org_id = p_org_id
    AND (p_since IS NULL OR h.committed_at > p_since)
    AND k.kind <> 'other'
    AND sync_authz.can_read_edition_scope(h.org_id, h.artist_id)
  ORDER BY h.committed_at, h.partition_key;
END
$$;

COMMENT ON FUNCTION public.edition_heads_since_v2(uuid, timestamptz) IS
  '0013: the format-2 receiver feed. Every org, base and service head committed after p_since (all when NULL) that the caller may read (sync_authz.can_read_edition_scope), one row per partition (its latest head). kind is org | base | service, service names the streaming service. For org/base heads writer_device_id / writer_public_key / sender_public_key are the writer device and its current key, and writer_active means device live, still the designated writer, user an active owner/admin. For service heads (review F2) writer_device_id is the RECORDED sender_device_id, writer_public_key = sender_public_key is the key RECORDED at commit, and writer_active is true whenever that snapshot exists: a head committed while its sender was authorised stays valid after the sender is revoked or demoted. lease_id and fence are the lease a service head was committed under.';

-- ===========================================================================
-- 8. Grants (REVOKE ... CASCADE then GRANT, the 0004/0006 closure)
-- ===========================================================================
REVOKE ALL ON FUNCTION sync_authz.service_of_partition(text)                         FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.edition_partition_is_suffixed(text)                FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.user_is_streaming_sender(uuid, uuid)               FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.caller_may_write_service_object(uuid, uuid, text, bigint)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_write_edition_object(text, text)               FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.visible_change_partitions(uuid, text[])           FROM PUBLIC, anon, authenticated CASCADE;
-- Evaluated as the querying role by the storage.objects policies.
GRANT EXECUTE ON FUNCTION sync_authz.can_write_edition_object(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.service_edition_commit(uuid, uuid, text, bigint, bigint, text, text, bigint, text, jsonb, uuid, bigint)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_heads_since(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_heads_since_v2(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated CASCADE;
GRANT EXECUTE ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.service_edition_commit(uuid, uuid, text, bigint, bigint, text, text, bigint, text, jsonb, uuid, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_heads_since(uuid, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_heads_since_v2(uuid, timestamptz) TO authenticated;

-- ===========================================================================
-- 9. Fail-closed shape assertions
-- ===========================================================================
DO $$
DECLARE
  f text;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
        AND p.policyname IN ('sa_edition_objects_select', 'sa_edition_objects_insert',
                             'sa_edition_objects_update', 'sa_edition_objects_delete')) <> 4 THEN
    RAISE EXCEPTION '0013 assertion failed: the four sa_edition_objects_* policies are not all present on storage.objects';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                 WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                   AND p.policyname = 'sa_edition_objects_insert'
                   AND p.with_check LIKE '%can_write_edition_object%') THEN
    RAISE EXCEPTION '0013 assertion failed: sa_edition_objects_insert must call sync_authz.can_write_edition_object';
  END IF;
  IF has_table_privilege('authenticated', 'public.edition_heads', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.edition_heads', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION '0013 assertion failed: clients may only SELECT edition_heads (as authenticated, under RLS)';
  END IF;

  FOREACH f IN ARRAY ARRAY[
    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
    'public.service_edition_commit(uuid,uuid,text,bigint,bigint,text,text,bigint,text,jsonb,uuid,bigint)',
    'public.edition_heads_since(uuid,timestamptz)',
    'public.edition_heads_since_v2(uuid,timestamptz)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure(f) AND p.prosecdef
        AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION '0013 assertion failed: % must be SECURITY DEFINER with search_path pinned to empty', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0013 assertion failed: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'sync_authz.service_of_partition(text)',
    'sync_authz.edition_partition_is_suffixed(text)',
    'sync_authz.user_is_streaming_sender(uuid,uuid)',
    'sync_authz.caller_may_write_service_object(uuid,uuid,text,bigint)',
    'sync_authz.visible_change_partitions(uuid,text[])'
  ] LOOP
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0013 assertion failed: internal helper % must not be executable by clients', f;
    END IF;
  END LOOP;
END
$$;
