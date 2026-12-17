-- Team Platform cloud -- migration 0011 (editions fixes after the 1.6 break-it sweep).
--
-- Forward-only on top of 0010_editions.sql (already applied to sa-staging on
-- 2026-09-30). 0001-0010 are untouched. PURE ASCII, same transport rule as
-- 0010. Additive + idempotent: CREATE OR REPLACE FUNCTION, DROP ... IF EXISTS
-- + CREATE for triggers and policies, CREATE INDEX IF NOT EXISTS, and one
-- self-limiting backfill UPDATE. Safe to re-apply.
--
-- FIXES (ids from the 2026-10-01 adversarial sweep):
--
--   server-0010-r1-1  edition_prune raised E_EDITION_LOG_APPEND_ONLY on every
--     call after the first one that pruned anything: it re-stamped rows that
--     were already stamped (coalesce(pruned_at, now()) is still an UPDATE the
--     guard refuses). Now only unstamped rows are UPDATEd; already-stamped rows
--     still inside the 7-day retry window are re-offered by a plain read.
--
--   server-0010-r1-2  deleting an auth user who ever committed an edition
--     failed: edition_log.committed_by ON DELETE SET NULL tripped the guard.
--     The guard now admits writer_device_id and/or committed_by going to NULL
--     (their FKs' SET NULL) with every other column unchanged.
--
--   server-0010-r2-1  a writer demoted to manager/viewer/artist kept the
--     designation. Three layers:
--       * org_members trigger: when a member stops being an ACTIVE owner/admin
--         (role change through invitation_accept's upsert, suspension,
--         revocation), every evidence-writer designation on that member's
--         devices in that org is cleared.
--       * 0007's devices guard (replaced here, body otherwise identical):
--         (a) clearing the designation of a device whose user is no longer an
--         active owner/admin is admitted for any caller -- it is the
--         fail-closed direction and cannot unseat a legitimate writer; this is
--         what lets the trigger above run inside a teammate's
--         invitation_accept; (b) a device may only BECOME the writer when its
--         user is an active owner/admin of the org (E_WRITER_ROLE), so
--         device_set_writer can no longer designate a viewer's Mac.
--       * edition_commit / edition_prune additionally require is_org_admin,
--         and edition_heads_since reports writer_active = false when the
--         writer's user is no longer an active owner/admin.
--     A one-time backfill clears any designation already held by a
--     non-owner/admin (none expected on staging).
--
--   server-0010-r1-3  any owner/admin USER could insert, overwrite or delete
--     edition objects and covers. Storage writes now also require that the
--     caller owns the org's live writer device, and filenames are pinned per
--     bucket (editions: <seq>.sae; covers: <sha1>-<sha256/16>.(jpg|png) under
--     an artist). A committed edition object (any path in edition_log) is
--     immutable, and the current head object of a partition cannot be deleted.
--
--   server-0010-r2-2  edition_commit accepted an old or another partition's
--     object (sha256 + signature) as a new head. object_path must now be
--     exactly <org>/<org|artist>/<seq>.sae, and a sha256 already logged in
--     this org at a different (partition, seq) is refused
--     (E_EDITION_OBJECT_REUSED). Every real edition embeds its partition and
--     seq in its signed manifest, so legitimate bytes never repeat.
--
--   server-0010-r2-3  deleting an artist orphaned its editions and covers.
--     edition_prune now treats every log row of a partition that has no head
--     (the head cascades away with the artist) as doomed, and also returns
--     editions/covers objects in Storage that sit under an artist id that is
--     no longer an artist of the org (at most 1000 per call). The delete
--     policy no longer requires the path's artist to exist, so the writer can
--     remove them. Org teardown still needs manual Storage cleanup (README).
--
-- NOT FIXED HERE: server-0010-r1-4 (org roster exposure to scoped viewers).
-- Tightening the org scope on the server alone would leave viewers with no
-- roster at all; the roster has to move into the artist partitions first
-- (client: edition-build / edition-apply). See README.
--
-- NEW TYPED REFUSALS:
--   E_EDITION_OBJECT_REUSED  sha256 already committed at another (partition, seq) P0001
--   E_WRITER_ROLE            designating a device whose user is not an active
--                            owner/admin of the org                         42501
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Preconditions (fail-closed): 0010 must be applied.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(x.obj, ', ') INTO missing
  FROM unnest(ARRAY['public.edition_heads', 'public.edition_log', 'public.devices',
                    'public.org_members', 'public.artists', 'storage.objects']) AS x(obj)
  WHERE to_regclass(x.obj) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0011 precondition failed: % is absent (apply 0010 first)', missing;
  END IF;

  SELECT string_agg(x.fn, ', ') INTO missing
  FROM unnest(ARRAY['sync_authz.edition_log_guard()',
                    'sync_authz.devices_writer_designation_guard()',
                    'sync_authz.is_org_owner(uuid)',
                    'sync_authz.is_org_admin(uuid)',
                    'sync_authz.is_entitled(uuid)',
                    'sync_authz.is_evidence_writer(uuid)',
                    'sync_authz.edition_object_scope(text)',
                    'sync_authz.edition_partition_artist(text)',
                    'sync_authz.edition_manifest_meta_ok(jsonb)',
                    'sync_authz.can_read_edition_scope(uuid,uuid)',
                    'sync_authz.can_write_edition_object(text,text)',
                    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
                    'public.edition_heads_since(uuid,timestamptz)',
                    'public.edition_prune(uuid,uuid)']) AS x(fn)
  WHERE to_regprocedure(x.fn) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0011 precondition failed: % is absent (apply 0010 first)', missing;
  END IF;
END
$$;

-- ===========================================================================
-- 1. edition_log guard (r1-2): FK SET NULL on writer_device_id and/or
--    committed_by is admitted; nothing else changes.
-- ===========================================================================
CREATE OR REPLACE FUNCTION sync_authz.edition_log_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Stamp pruned_at once (edition_prune).
  IF OLD.pruned_at IS NULL
     AND NEW.pruned_at IS NOT NULL
     AND (NEW.id, NEW.org_id, NEW.partition_key, NEW.seq, NEW.object_path, NEW.sha256,
          NEW.size_bytes, NEW.signature, NEW.committed_by, NEW.committed_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.org_id, OLD.partition_key, OLD.seq, OLD.object_path, OLD.sha256,
          OLD.size_bytes, OLD.signature, OLD.committed_by, OLD.committed_at)
  THEN
    RETURN NEW;
  END IF;

  -- writer_device_id (devices FK) and committed_by (auth.users FK) may each be
  -- nulled by their ON DELETE SET NULL. Admit exactly that and nothing else.
  IF (NEW.id, NEW.org_id, NEW.partition_key, NEW.seq, NEW.object_path, NEW.sha256,
      NEW.size_bytes, NEW.signature, NEW.committed_at, NEW.pruned_at)
     IS NOT DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.partition_key, OLD.seq, OLD.object_path, OLD.sha256,
      OLD.size_bytes, OLD.signature, OLD.committed_at, OLD.pruned_at)
     AND (NEW.writer_device_id IS NOT DISTINCT FROM OLD.writer_device_id OR NEW.writer_device_id IS NULL)
     AND (NEW.committed_by IS NOT DISTINCT FROM OLD.committed_by OR NEW.committed_by IS NULL)
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'edition_log write refused: E_EDITION_LOG_APPEND_ONLY -- only pruned_at may be stamped, once'
    USING ERRCODE = 'insufficient_privilege';
END
$$;

-- Lookup for the r2-2 reuse check.
CREATE INDEX IF NOT EXISTS edition_log_org_sha_idx
  ON public.edition_log (org_id, sha256);
-- Lookup for the storage immutability rule (a committed object path).
CREATE INDEX IF NOT EXISTS edition_log_org_path_idx
  ON public.edition_log (org_id, object_path);

-- ===========================================================================
-- 2. Writer role (r2-1)
-- ===========================================================================

-- Is p_user_id an ACTIVE, non-revoked owner/admin of p_org_id? Same rule as
-- sync_authz.is_org_admin, for a named user instead of auth.uid(). Internal.
CREATE OR REPLACE FUNCTION sync_authz.user_is_org_admin(p_org_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.org_members m
    WHERE m.org_id = p_org_id
      AND m.user_id = p_user_id
      AND m.status = 'active'
      AND m.revoked_at IS NULL
      AND m.role IN ('owner', 'admin')
  );
$$;

-- 0007's SD-60 guard, re-issued with two 0011 branches (marked). Everything
-- else is byte-for-byte the 0007 logic.
CREATE OR REPLACE FUNCTION sync_authz.devices_writer_designation_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_designation_changed boolean;
  v_becomes_live_writer boolean;
  v_was_live_writer     boolean;
  v_other_writer        uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_was_live_writer     := false;
    v_designation_changed := NEW.evidence_writer_at IS NOT NULL;
  ELSE
    v_was_live_writer     := OLD.revoked_at IS NULL AND OLD.evidence_writer_at IS NOT NULL;
    v_designation_changed := NEW.evidence_writer_at IS DISTINCT FROM OLD.evidence_writer_at;
  END IF;

  v_becomes_live_writer := NEW.revoked_at IS NULL AND NEW.evidence_writer_at IS NOT NULL;

  IF NOT v_designation_changed AND NOT (v_becomes_live_writer AND NOT v_was_live_writer) THEN
    RETURN NEW;
  END IF;

  -- 0011 (a): CLEARING the designation of a device whose user is no longer an
  -- active owner/admin of the org is admitted for any caller. It only ever
  -- moves toward "no writer", and it cannot unseat a legitimate (owner/admin)
  -- writer. This is the path the org_members demotion trigger below takes,
  -- including inside a teammate's own invitation_accept.
  IF TG_OP = 'UPDATE'
     AND OLD.evidence_writer_at IS NOT NULL
     AND NEW.evidence_writer_at IS NULL
     AND NOT sync_authz.user_is_org_admin(NEW.org_id, NEW.user_id)
  THEN
    RETURN NEW;
  END IF;

  IF NOT sync_authz.is_org_owner(NEW.org_id) THEN
    RAISE EXCEPTION
      'devices write refused: E_WRITER_NOT_OWNER -- only the OWNER of this org may change evidence-writer designation (SD-60, ratified 2026-08-09)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- 0011 (b): only an active owner/admin's device may hold the designation.
  -- Every edition write rule (0010) is owner/admin; a viewer's Mac must never
  -- move the team's heads.
  IF NEW.evidence_writer_at IS NOT NULL
     AND (v_designation_changed OR (v_becomes_live_writer AND NOT v_was_live_writer))
     AND NOT sync_authz.user_is_org_admin(NEW.org_id, NEW.user_id)
  THEN
    RAISE EXCEPTION
      'devices write refused: E_WRITER_ROLE -- the evidence writer must be a device of an active owner or admin of this org'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_becomes_live_writer AND NOT v_was_live_writer THEN
    SELECT d.id INTO v_other_writer
    FROM public.devices d
    WHERE d.org_id = NEW.org_id
      AND d.revoked_at IS NULL
      AND d.evidence_writer_at IS NOT NULL
      AND (TG_OP = 'INSERT' OR d.id <> NEW.id)
    LIMIT 1;

    IF v_other_writer IS NOT NULL THEN
      RAISE EXCEPTION
        'devices write refused: E_WRITER_ALREADY_DESIGNATED -- org % already has a live evidence writer (device %); clear it in the same transaction to hand the designation over',
        NEW.org_id, v_other_writer;
    END IF;
  END IF;

  RETURN NEW;
END
$$;

COMMENT ON FUNCTION sync_authz.devices_writer_designation_guard() IS
  'SD-60 row-level binding (0007) plus 0011: designating requires the org OWNER as caller AND an active owner/admin as the device''s user (E_WRITER_ROLE); clearing the designation of a device whose user is no longer an active owner/admin is admitted for any caller (fail-closed direction; used by the org_members demotion trigger). Runs for every write path including SECURITY DEFINER bodies.';

-- When a member stops being an active owner/admin, clear their designation.
CREATE OR REPLACE FUNCTION sync_authz.org_members_writer_demotion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT (NEW.status = 'active' AND NEW.revoked_at IS NULL AND NEW.role IN ('owner', 'admin')) THEN
    UPDATE public.devices d
       SET evidence_writer_at = NULL
     WHERE d.org_id = NEW.org_id
       AND d.user_id = NEW.user_id
       AND d.evidence_writer_at IS NOT NULL;
  END IF;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS org_members_writer_demotion ON public.org_members;
CREATE TRIGGER org_members_writer_demotion
  AFTER UPDATE OF role, status, revoked_at ON public.org_members
  FOR EACH ROW EXECUTE FUNCTION sync_authz.org_members_writer_demotion();

-- One-time backfill: any designation already held by a non-owner/admin.
-- auth.uid() is NULL here; guard branch (a) admits it.
UPDATE public.devices d
   SET evidence_writer_at = NULL
 WHERE d.evidence_writer_at IS NOT NULL
   AND NOT sync_authz.user_is_org_admin(d.org_id, d.user_id);

-- ===========================================================================
-- 3. Storage write/delete rules (r1-3, r2-3)
-- ===========================================================================

-- The caller (auth.uid()) holds the org's live evidence-writer device AND is
-- an entitled, active owner/admin. Storage cannot see app.install_id, so this
-- is user-granular: the writer device's owner.
CREATE OR REPLACE FUNCTION sync_authz.caller_holds_edition_writer(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(sync_authz.is_entitled(p_org_id), false)
     AND coalesce(sync_authz.is_org_admin(p_org_id), false)
     AND EXISTS (
       SELECT 1 FROM public.devices d
       WHERE d.org_id = p_org_id
         AND d.user_id = (SELECT auth.uid())
         AND d.revoked_at IS NULL
         AND d.evidence_writer_at IS NOT NULL
     );
$$;

-- INSERT / UPDATE (covers upload with upsert).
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
          AND CASE p_bucket
                WHEN 'editions'
                  THEN pg_catalog.split_part(p_name, '/', 3) ~ '^[1-9][0-9]{0,18}\.sae$'
                       AND NOT EXISTS (
                         SELECT 1 FROM public.edition_log l
                         WHERE l.org_id = s.org_id AND l.object_path = p_name)
                ELSE s.artist_id IS NOT NULL
                     AND pg_catalog.split_part(p_name, '/', 3) ~ '^[0-9a-f]{40}-[0-9a-f]{16}\.(jpg|png)$'
              END
          AND sync_authz.caller_holds_edition_writer(s.org_id)
          AND (s.artist_id IS NULL OR EXISTS (
                SELECT 1 FROM public.artists a
                WHERE a.id = s.artist_id AND a.org_id = s.org_id))
       FROM sync_authz.edition_object_scope(p_name) AS s
     ), false);
$$;

COMMENT ON FUNCTION sync_authz.can_write_edition_object(text, text) IS
  '0011 storage write rule (INSERT/UPDATE): well-formed <org>/<org|artist>/<file>; editions file is <seq>.sae and not already a committed object (edition_log path => immutable); covers file is <sha1>-<sha256 16>.(jpg|png) under an artist; caller is an entitled owner/admin who owns the org''s live writer device; artist (if any) belongs to the org.';

-- DELETE: the writer's owner, any well-formed path of the org EXCEPT a current
-- head object. The path's artist need not exist (orphan cleanup after an
-- artist is deleted, r2-3).
CREATE OR REPLACE FUNCTION sync_authz.can_delete_edition_object(p_bucket text, p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_bucket IN ('editions', 'covers')
     AND coalesce((
       SELECT s.ok
          AND sync_authz.caller_holds_edition_writer(s.org_id)
          AND (p_bucket <> 'editions' OR NOT EXISTS (
                SELECT 1 FROM public.edition_heads h
                WHERE h.org_id = s.org_id AND h.object_path = p_name))
       FROM sync_authz.edition_object_scope(p_name) AS s
     ), false);
$$;

COMMENT ON FUNCTION sync_authz.can_delete_edition_object(text, text) IS
  '0011 storage delete rule: well-formed <org>/<org|artist>/<file>; caller is an entitled owner/admin who owns the org''s live writer device; never the current head object of a partition. The artist need not exist, so orphans of a deleted artist can be removed.';

-- SELECT: 0010's read rule, OR the delete rule. Storage deletes through
-- DELETE ... RETURNING, so an object the writer may delete must also be
-- visible to it -- including an orphan whose artist no longer exists, which
-- can_see_artist (and so the 0010 read rule) no longer reaches.
DROP POLICY IF EXISTS sa_edition_objects_select ON storage.objects;
CREATE POLICY sa_edition_objects_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id IN ('editions', 'covers')
         AND (sync_authz.can_read_edition_object(bucket_id, name)
              OR sync_authz.can_delete_edition_object(bucket_id, name)));

DROP POLICY IF EXISTS sa_edition_objects_insert ON storage.objects;
CREATE POLICY sa_edition_objects_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id IN ('editions', 'covers')
              AND sync_authz.can_write_edition_object(bucket_id, name));

DROP POLICY IF EXISTS sa_edition_objects_update ON storage.objects;
CREATE POLICY sa_edition_objects_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id IN ('editions', 'covers')
         AND sync_authz.can_write_edition_object(bucket_id, name))
  WITH CHECK (bucket_id IN ('editions', 'covers')
              AND sync_authz.can_write_edition_object(bucket_id, name));

DROP POLICY IF EXISTS sa_edition_objects_delete ON storage.objects;
CREATE POLICY sa_edition_objects_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id IN ('editions', 'covers')
         AND sync_authz.can_delete_edition_object(bucket_id, name));

-- ===========================================================================
-- 4. edition_commit (r2-1 role, r2-2 path + reuse)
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

  SELECT d.id INTO v_device
  FROM public.devices d
  WHERE d.org_id = p_org_id AND d.user_id = v_uid
    AND d.install_id = p_install_id AND d.revoked_at IS NULL;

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
           writer_device_id = v_device, manifest_meta = v_meta, committed_at = v_now
     WHERE h.org_id = p_org_id AND h.partition_key = p_partition_key;
  ELSE
    INSERT INTO public.edition_heads (org_id, partition_key, artist_id, seq, object_path, sha256,
                                      size_bytes, signature, writer_device_id, manifest_meta, committed_at)
    VALUES (p_org_id, p_partition_key, v_artist, p_seq, p_object_path, p_sha256,
            p_size_bytes, p_signature, v_device, v_meta, v_now);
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
  '0011: move a partition head. Sets app.install_id first; refuses unless entitled AND sync_authz.is_evidence_writer AND a current owner/admin (E_EDITION_NOT_WRITER). object_path must be exactly <org>/<org|artist>/<seq>.sae. seq must exceed the head (E_EDITION_SEQ_STALE); equal seq + equal sha256 is an idempotent replay (replayed=true); equal seq + other sha256 is E_EDITION_SEQ_CONFLICT. A sha256 already committed in this org at another (partition, seq) is E_EDITION_OBJECT_REUSED. Validates sha256, signature shape, the 45 MiB cap and a freshness-only manifest_meta. Appends one edition_log row per accepted commit.';

-- ===========================================================================
-- 5. edition_heads_since (r2-1: writer_active is role-aware)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.edition_heads_since(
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
  committed_at       timestamptz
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
         h.signature, h.writer_device_id, d.public_key,
         (d.id IS NOT NULL AND d.revoked_at IS NULL AND d.evidence_writer_at IS NOT NULL
          AND sync_authz.user_is_org_admin(d.org_id, d.user_id)),
         h.manifest_meta, h.committed_at
  FROM public.edition_heads h
  LEFT JOIN public.devices d ON d.id = h.writer_device_id
  WHERE h.org_id = p_org_id
    AND (p_since IS NULL OR h.committed_at > p_since)
    AND sync_authz.can_read_edition_scope(h.org_id, h.artist_id)
  ORDER BY h.committed_at, h.partition_key;
END
$$;

COMMENT ON FUNCTION public.edition_heads_since(uuid, timestamptz) IS
  '0011: heads committed after p_since (all when NULL), filtered by sync_authz.can_read_edition_scope. Returns the writer device public key and writer_active (device live, still the designated writer, and its user still an active owner/admin).';

-- ===========================================================================
-- 6. edition_prune (r1-1 no re-stamp, r2-3 head-less partitions + orphans)
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.edition_prune(p_org_id uuid, p_install_id uuid)
RETURNS TABLE (
  bucket        text,
  object_path   text,
  partition_key text,
  seq           bigint
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'edition_prune refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL THEN
    RAISE EXCEPTION 'edition_prune refused: E_EDITION_BAD_ARGUMENT -- p_org_id and p_install_id are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_prune refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false)
     OR NOT coalesce(sync_authz.is_org_admin(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_prune refused: E_EDITION_NOT_WRITER -- install % is not the evidence writer of org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('edition_prune|' || p_org_id::text, 0));

  RETURN QUERY
  WITH live AS (
    SELECT h.partition_key, h.object_path FROM public.edition_heads h WHERE h.org_id = p_org_id
  ),
  ranked AS (
    SELECT l.id, l.partition_key, l.seq, l.object_path, l.pruned_at,
           row_number() OVER (PARTITION BY l.partition_key ORDER BY l.seq DESC) AS rn,
           EXISTS (SELECT 1 FROM live v WHERE v.partition_key = l.partition_key) AS has_head
    FROM public.edition_log l
    WHERE l.org_id = p_org_id
  ),
  kept_paths AS (
    SELECT r.object_path FROM ranked r WHERE r.rn <= 3 AND r.has_head
    UNION
    SELECT v.object_path FROM live v
  ),
  doomed AS (
    SELECT r.id, r.partition_key, r.seq, r.object_path, r.pruned_at FROM ranked r
    WHERE (r.rn > 3 OR NOT r.has_head)
      AND (r.pruned_at IS NULL OR r.pruned_at > pg_catalog.now() - interval '7 days')
      AND r.object_path NOT IN (SELECT k.object_path FROM kept_paths k)
  ),
  stamped AS (
    UPDATE public.edition_log l
       SET pruned_at = pg_catalog.now()
      FROM doomed x
     WHERE l.id = x.id
       AND l.pruned_at IS NULL
    RETURNING l.object_path, l.partition_key, l.seq
  ),
  orphans AS (
    SELECT o.bucket_id::text AS bucket, o.name::text AS object_path,
           'artist:' || s.artist_id::text AS partition_key, NULL::bigint AS seq
    FROM storage.objects o
    CROSS JOIN LATERAL sync_authz.edition_object_scope(o.name) AS s
    WHERE o.bucket_id IN ('editions', 'covers')
      AND o.name LIKE p_org_id::text || '/%'
      AND s.ok AND s.org_id = p_org_id AND s.artist_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.artists a
                      WHERE a.id = s.artist_id AND a.org_id = p_org_id)
    ORDER BY o.name
    LIMIT 1000
  ),
  offered AS (
    SELECT 'editions'::text AS bucket, st.object_path, st.partition_key, st.seq FROM stamped st
    UNION ALL
    SELECT 'editions'::text, d.object_path, d.partition_key, d.seq FROM doomed d WHERE d.pruned_at IS NOT NULL
    UNION ALL
    SELECT o.bucket, o.object_path, o.partition_key, o.seq FROM orphans o
  )
  SELECT DISTINCT ON (u.bucket, u.object_path) u.bucket, u.object_path, u.partition_key, u.seq
  FROM offered u
  ORDER BY u.bucket, u.object_path, u.seq NULLS LAST;
END
$$;

COMMENT ON FUNCTION public.edition_prune(uuid, uuid) IS
  '0011: keep the newest 3 commits per partition that still has a head; every commit of a head-less partition (its artist was deleted) is doomed. Writer-gated like edition_commit. Stamps edition_log.pruned_at only on unstamped rows (re-offering already-stamped rows for 7 days by a plain read, so a failed client delete is retried and the append-only guard is never re-tripped). Also returns editions/covers objects stored under an artist id that is no longer an artist of the org (<= 1000 per call). Never returns a path a kept commit or a current head still uses. Rows: {bucket, object_path, partition_key, seq}; the client deletes each path from its bucket.';

-- ===========================================================================
-- 7. Grants (0004/0006 closure on every function this file creates/replaces)
-- ===========================================================================
REVOKE ALL ON FUNCTION sync_authz.edition_log_guard()                     FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.devices_writer_designation_guard()      FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.org_members_writer_demotion()           FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.user_is_org_admin(uuid, uuid)           FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.caller_holds_edition_writer(uuid)       FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_write_edition_object(text, text)    FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_delete_edition_object(text, text)   FROM PUBLIC, anon, authenticated CASCADE;

-- Evaluated as the querying role by the storage.objects policies.
GRANT EXECUTE ON FUNCTION sync_authz.can_write_edition_object(text, text)  TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.can_delete_edition_object(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_heads_since(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_prune(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;
GRANT EXECUTE ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_heads_since(uuid, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_prune(uuid, uuid) TO authenticated;

-- ===========================================================================
-- 8. Fail-closed shape assertions
-- ===========================================================================
DO $$
DECLARE
  f text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                 WHERE t.tgrelid = 'public.org_members'::regclass
                   AND t.tgname = 'org_members_writer_demotion' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION '0011 assertion failed: trigger org_members_writer_demotion is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                 WHERE t.tgrelid = 'public.devices'::regclass
                   AND t.tgname = 'devices_writer_designation_guard' AND NOT t.tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                    WHERE t.tgrelid = 'public.edition_log'::regclass
                      AND t.tgname = 'edition_log_guard' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION '0011 assertion failed: the devices / edition_log guards must still be attached';
  END IF;

  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
        AND p.policyname IN ('sa_edition_objects_select', 'sa_edition_objects_insert',
                             'sa_edition_objects_update', 'sa_edition_objects_delete')) <> 4 THEN
    RAISE EXCEPTION '0011 assertion failed: the four sa_edition_objects_* policies are not all present on storage.objects';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
                 WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
                   AND p.policyname = 'sa_edition_objects_delete'
                   AND p.qual LIKE '%can_delete_edition_object%') THEN
    RAISE EXCEPTION '0011 assertion failed: sa_edition_objects_delete must call sync_authz.can_delete_edition_object';
  END IF;

  FOREACH f IN ARRAY ARRAY[
    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
    'public.edition_heads_since(uuid,timestamptz)',
    'public.edition_prune(uuid,uuid)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure(f) AND p.prosecdef
        AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION '0011 assertion failed: % must be SECURITY DEFINER with search_path pinned to empty', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0011 assertion failed: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;

  IF has_function_privilege('authenticated', 'sync_authz.user_is_org_admin(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'sync_authz.caller_holds_edition_writer(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0011 assertion failed: internal 0011 helpers must not be executable by authenticated';
  END IF;

  IF EXISTS (SELECT 1 FROM public.devices d
             WHERE d.evidence_writer_at IS NOT NULL
               AND NOT sync_authz.user_is_org_admin(d.org_id, d.user_id)) THEN
    RAISE EXCEPTION '0011 assertion failed: a device of a non-owner/admin still carries the evidence-writer designation';
  END IF;
END
$$;
