-- Team Platform cloud -- migration 0010 (published editions, RLS-only).
--
-- Scope: docs/PLAN-SYNC-1.7.md, unit U5, read together with the owner-decision
-- block at the top of that plan (2026-09-30), which OVERRIDES the plan body:
--   * Privacy is private Storage + RLS only. NO end-to-end sealing: no
--     key_grants table, no org/artist keys, no HMAC cover names. Nothing in this
--     file stores or brokers a key.
--   * The writer device's ed25519 SIGNATURE over the uploaded object bytes is
--     kept. The server stores it opaquely; readers verify it against the
--     writer device's devices.public_key, which edition_heads_since returns.
--   * Per-artist partitions are kept, so an artist-only reader later is an RLS
--     change, not a format change.
--   * The old observation push stays switched off for v1 (client-side). This
--     file does not touch observations, ingest_receipts or push_ingest_batch.
--
-- Forward-only: 0001-0009 are untouched. Same disjoint-stream rule as every
-- file here: never co-applied with supabase/legacy-mesh-migrations/**, never
-- referenced by FK.
--
-- This file is PURE ASCII on purpose (see
-- docs/alpha/verification/inapp-sync/0006-TRANSPORT-ASCII.sql for why the
-- dashboard editor corrupts non-ASCII bytes). Apply through the Supabase MCP
-- apply_migration tool per README.md; no transport copy is needed.
--
-- Additive + idempotent (Law 3): CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT
-- EXISTS followed by a fail-closed shape assertion, CREATE OR REPLACE FUNCTION,
-- DROP POLICY/TRIGGER IF EXISTS + CREATE, bucket rows upserted, and the 0004/
-- 0006 REVOKE-with-CASCADE-then-GRANT closure on every function.
--
-- =============================================================================
-- OBJECTS
--   public.artists.local_ref            + partial UNIQUE (org_id, local_ref)
--   public.edition_heads                one row per (org_id, partition_key)
--   public.edition_log                  append-only commit history
--   sync_authz.edition_log_guard()      trigger: only pruned_at NULL -> ts
--   sync_authz.edition_partition_artist(text)       parse 'org' / 'artist:<uuid>[:<src>]'
--   sync_authz.edition_manifest_meta_ok(jsonb)      freshness-only shape check
--   sync_authz.can_read_edition_scope(uuid, uuid)   the ONE read rule
--   sync_authz.can_read_edition_object(text, text)  storage read predicate
--   sync_authz.can_write_edition_object(text, text) storage write predicate
--   storage bucket 'editions' (private, 45 MiB cap)
--   storage bucket 'covers'   (private, 2 MiB cap)
--   storage.objects policies  sa_edition_objects_{select,insert,update,delete}
--   public.edition_artist_ensure(org, install, local_ref, display_name)
--   public.edition_commit(org, install, partition, seq, object_path, sha256,
--                         size, signature, manifest_meta)
--   public.edition_heads_since(org, since)
--   public.edition_prune(org, install)
--
-- THE READ RULE, stated once (sync_authz.can_read_edition_scope):
--   entitled (active membership AND a held seat -- 0003 is_entitled) AND
--     artist partition / artist path -> sync_authz.can_see_artist(org, artist)
--     org partition / org path       -> CURRENT role IN (owner, admin, manager,
--                                       viewer). The 'artist' role never reads
--                                       org-level data (roster/settings sidecar).
--
-- THE WRITE RULE:
--   rows    -- only through the SECURITY DEFINER RPCs below, each of which sets
--              app.install_id as its FIRST ACT (the push_ingest_batch
--              convention, 0005) and refuses unless
--              sync_authz.is_evidence_writer(org). No client role holds INSERT,
--              UPDATE or DELETE on edition_heads / edition_log.
--   objects -- storage.objects INSERT/UPDATE/DELETE for an entitled org
--              owner/admin USER on a well-formed <org>/<scope>/<file> path.
--              Storage cannot see app.install_id, so the device-level check
--              lives in edition_commit (a head only moves for the writer device)
--              and in the signature readers verify.
--
-- TYPED REFUSALS. Stable tokens in the message, the way 0005/0006/0008 spell
-- them, so the client and the checks match tokens, not prose:
--   E_IDENTITY_NO_SESSION        auth.uid() is NULL                      42501
--   E_EDITION_NOT_ENTITLED       not an entitled member of the org       42501
--   E_EDITION_NOT_WRITER         install is not the org's evidence writer 42501
--   E_EDITION_BAD_ARGUMENT       a required argument is NULL/blank       22023
--   E_EDITION_PARTITION_INVALID  partition key is not org|artist:<uuid>[:<src>] 22023
--   E_EDITION_ARTIST_UNKNOWN     partition artist is not an artist of this org 22023
--   E_EDITION_PATH_INVALID       object_path is not <org>/<scope>/<file> 22023
--   E_EDITION_HASH_INVALID       sha256 is not 64 lowercase hex          22023
--   E_EDITION_SIGNATURE_INVALID  signature is not base64 of 64 bytes     22023
--   E_EDITION_TOO_LARGE          size_bytes <= 0 or >= 45 MiB            22023
--   E_EDITION_MANIFEST_INVALID   manifest_meta is not freshness-only     22023
--   E_EDITION_SEQ_STALE          seq lower than the current head         P0001
--   E_EDITION_SEQ_CONFLICT       seq equal to the head, different sha256 P0001
-- An equal seq WITH the equal sha256 is not an error: it is an idempotent
-- replay and returns {"replayed": true} having written nothing.
--
-- DEVIATION (same reasoning as 0008 D-n): edition_commit writes NO
-- activity_log row. Commits run up to every 30 minutes per partition, and
-- edition_log is itself the record. edition_artist_ensure DOES write one when it
-- creates an artist (rare, identity-shaped).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Preconditions (fail-closed)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION
      '0010 precondition failed: roles anon and authenticated must exist (this migration targets a Supabase project)';
  END IF;

  SELECT string_agg(x.obj, ', ') INTO missing
  FROM unnest(ARRAY['public.orgs', 'public.artists', 'public.devices',
                    'public.org_members', 'public.activity_log']) AS x(obj)
  WHERE to_regclass(x.obj) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0010 precondition failed: % is absent (apply 0001 first)', missing;
  END IF;

  SELECT string_agg(x.fn, ', ') INTO missing
  FROM unnest(ARRAY['sync_authz.is_entitled(uuid)',
                    'sync_authz.member_role(uuid)',
                    'sync_authz.is_org_admin(uuid)',
                    'sync_authz.can_see_artist(uuid,uuid)',
                    'sync_authz.is_evidence_writer(uuid)']) AS x(fn)
  WHERE to_regprocedure(x.fn) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0010 precondition failed: % is absent (apply 0003 first)', missing;
  END IF;

  IF to_regprocedure('sync_authz.session_install_id()') IS NULL THEN
    RAISE EXCEPTION '0010 precondition failed: sync_authz.session_install_id() is absent (apply 0004 first)';
  END IF;

  IF to_regclass('public.devices_one_live_writer_per_org') IS NULL THEN
    RAISE EXCEPTION '0010 precondition failed: the 0007 single-live-writer index is absent (apply 0007 first)';
  END IF;

  IF to_regprocedure('public.device_touch(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '0010 precondition failed: public.device_touch is absent (apply 0008 first)';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.artists'::regclass AND conname = 'artists_id_org_uniq'
  ) THEN
    RAISE EXCEPTION '0010 precondition failed: public.artists must carry artists_id_org_uniq (apply 0002 first)';
  END IF;

  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION '0010 precondition failed: Supabase Storage (storage.buckets / storage.objects) is absent';
  END IF;
END
$$;

-- ===========================================================================
-- 1. artists.local_ref -- the writer's local accounts.id, so a partition maps
--    to a server artist row. Nullable (artists that predate editions, or that
--    were never published, have none). Unique per org when present.
-- ===========================================================================
ALTER TABLE public.artists ADD COLUMN IF NOT EXISTS local_ref text;

DO $$
DECLARE
  col record;
BEGIN
  SELECT a.attnotnull AS not_null,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS col_type,
         pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS col_default
    INTO col
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.artists'::regclass
    AND a.attname = 'local_ref' AND a.attnum > 0 AND NOT a.attisdropped;

  IF NOT FOUND OR col.col_type <> 'text' OR col.not_null OR col.col_default IS NOT NULL THEN
    RAISE EXCEPTION
      '0010 precondition failed: public.artists.local_ref must be a nullable text column with no default';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.artists'::regclass AND conname = 'artists_local_ref_shape'
  ) THEN
    ALTER TABLE public.artists ADD CONSTRAINT artists_local_ref_shape
      CHECK (local_ref IS NULL OR (length(local_ref) BETWEEN 1 AND 128 AND local_ref !~ '[[:cntrl:]]'));
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS artists_org_local_ref_uniq
  ON public.artists (org_id, local_ref)
  WHERE local_ref IS NOT NULL;

COMMENT ON COLUMN public.artists.local_ref IS
  '0010: the writer Mac''s local accounts.id for this artist, set only through public.edition_artist_ensure. Unique per org when present (artists_org_local_ref_uniq). Carries no metric value.';

-- ===========================================================================
-- 2. Tables
-- ===========================================================================

-- --- 2a. edition_heads --------------------------------------------------------
-- One row per (org_id, partition_key): where the latest edition object of that
-- partition lives and who signed it. No values, names or capture dates in the
-- clear -- manifest_meta is freshness only (checked by
-- sync_authz.edition_manifest_meta_ok in edition_commit).
CREATE TABLE IF NOT EXISTS public.edition_heads (
  org_id           uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  partition_key    text        NOT NULL,
  artist_id        uuid,
  seq              bigint      NOT NULL,
  object_path      text        NOT NULL,
  sha256           text        NOT NULL,
  size_bytes       bigint      NOT NULL,
  signature        text        NOT NULL,
  writer_device_id uuid        REFERENCES public.devices(id) ON DELETE SET NULL,
  manifest_meta    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  committed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, partition_key),
  FOREIGN KEY (artist_id, org_id) REFERENCES public.artists (id, org_id) ON DELETE CASCADE,
  CONSTRAINT edition_heads_partition_shape CHECK (
    partition_key = 'org'
    OR partition_key ~ '^artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:[a-z0-9_]{1,32})?$'
  ),
  CONSTRAINT edition_heads_partition_artist CHECK (
    (partition_key = 'org' AND artist_id IS NULL)
    OR (partition_key <> 'org' AND artist_id IS NOT NULL
        AND substr(partition_key, 8, 36) = artist_id::text)
  ),
  CONSTRAINT edition_heads_seq_positive CHECK (seq > 0),
  CONSTRAINT edition_heads_sha256_shape CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT edition_heads_size_cap CHECK (size_bytes > 0 AND size_bytes < 47185920),
  CONSTRAINT edition_heads_signature_shape CHECK (signature ~ '^[A-Za-z0-9+/]{86}==$'),
  CONSTRAINT edition_heads_manifest_object CHECK (jsonb_typeof(manifest_meta) = 'object')
);

CREATE INDEX IF NOT EXISTS edition_heads_org_committed_idx
  ON public.edition_heads (org_id, committed_at);

COMMENT ON TABLE public.edition_heads IS
  '0010: the current edition per (org, partition). Written ONLY by public.edition_commit (SECURITY DEFINER, evidence-writer gated). Read via public.edition_heads_since or directly under RLS (sync_authz.can_read_edition_scope). size_bytes < 45 MiB (free-tier upload ceiling is 50 MB).';
COMMENT ON COLUMN public.edition_heads.signature IS
  'Base64 ed25519 signature (64 bytes) by the writer device over the exact object bytes. Stored opaquely; readers verify against devices.public_key of writer_device_id.';
COMMENT ON COLUMN public.edition_heads.manifest_meta IS
  'Freshness only: {format, writer_head, built_at, as_of:{<source>: <timestamp>}}. No metric values; enforced by sync_authz.edition_manifest_meta_ok.';

-- --- 2b. edition_log ------------------------------------------------------------
-- Append-only commit history. Clients hold no privilege on it at all. The only
-- UPDATE the guard admits is stamping pruned_at once (edition_prune). There is
-- deliberately NO delete-blocking trigger: that would also block the ON DELETE
-- CASCADE from orgs; DELETE is denied at the privilege layer instead (no client
-- grant) and no function in this file deletes.
CREATE TABLE IF NOT EXISTS public.edition_log (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id           uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  partition_key    text        NOT NULL,
  seq              bigint      NOT NULL CHECK (seq > 0),
  object_path      text        NOT NULL,
  sha256           text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes       bigint      NOT NULL CHECK (size_bytes > 0 AND size_bytes < 47185920),
  signature        text        NOT NULL,
  writer_device_id uuid        REFERENCES public.devices(id) ON DELETE SET NULL,
  committed_by     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  committed_at     timestamptz NOT NULL DEFAULT now(),
  pruned_at        timestamptz,
  UNIQUE (org_id, partition_key, seq)
);

CREATE INDEX IF NOT EXISTS edition_log_partition_seq_idx
  ON public.edition_log (org_id, partition_key, seq DESC);

COMMENT ON TABLE public.edition_log IS
  '0010: append-only history of edition commits, one row per ACCEPTED (non-replayed) commit. Used by public.edition_prune (keep last 3 per partition) and for audits. Only pruned_at may change, once, NULL -> timestamp (sync_authz.edition_log_guard).';

CREATE OR REPLACE FUNCTION sync_authz.edition_log_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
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

  -- writer_device_id may be nulled by its FK's ON DELETE SET NULL; allow that
  -- one referential change and nothing else.
  IF (NEW.id, NEW.org_id, NEW.partition_key, NEW.seq, NEW.object_path, NEW.sha256,
      NEW.size_bytes, NEW.signature, NEW.committed_by, NEW.committed_at, NEW.pruned_at)
     IS NOT DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.partition_key, OLD.seq, OLD.object_path, OLD.sha256,
      OLD.size_bytes, OLD.signature, OLD.committed_by, OLD.committed_at, OLD.pruned_at)
     AND NEW.writer_device_id IS NULL
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'edition_log write refused: E_EDITION_LOG_APPEND_ONLY -- only pruned_at may be stamped, once'
    USING ERRCODE = 'insufficient_privilege';
END
$$;

DROP TRIGGER IF EXISTS edition_log_guard ON public.edition_log;
CREATE TRIGGER edition_log_guard
  BEFORE UPDATE ON public.edition_log
  FOR EACH ROW EXECUTE FUNCTION sync_authz.edition_log_guard();

ALTER TABLE public.edition_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.edition_log ENABLE ROW LEVEL SECURITY;

-- ===========================================================================
-- 3. Helpers (sync_authz: unexposed; DEFINER; empty search_path)
-- ===========================================================================

-- 'org' -> NULL; 'artist:<uuid>' or 'artist:<uuid>:<source>' -> the uuid;
-- anything else -> RAISE E_EDITION_PARTITION_INVALID. IMMUTABLE: pure parse.
CREATE OR REPLACE FUNCTION sync_authz.edition_partition_artist(p_partition text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_partition = 'org' THEN
    RETURN NULL;
  END IF;
  IF p_partition IS NULL
     OR p_partition !~ '^artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:[a-z0-9_]{1,32})?$' THEN
    RAISE EXCEPTION
      'edition refused: E_EDITION_PARTITION_INVALID -- partition key must be ''org'' or ''artist:<uuid>'' (optionally '':<source>'')'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN substr(p_partition, 8, 36)::uuid;
END
$$;

-- Freshness-only manifest. Allowed top-level keys: format, writer_head,
-- built_at, as_of. as_of is an object of <= 64 source keys, each a timestamp
-- string or null. No numbers anywhere except format / writer_head. Total size
-- <= 8 KiB. Adding a key is a new migration by design: this column is the one
-- place a careless builder could leak a value into the clear.
CREATE OR REPLACE FUNCTION sync_authz.edition_manifest_meta_ok(p_meta jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT p_meta IS NOT NULL
     AND pg_catalog.jsonb_typeof(p_meta) = 'object'
     AND pg_catalog.octet_length(p_meta::text) <= 8192
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_object_keys(p_meta) AS k(key)
       WHERE k.key NOT IN ('format', 'writer_head', 'built_at', 'as_of')
     )
     AND (NOT (p_meta ? 'format')
          OR pg_catalog.jsonb_typeof(p_meta -> 'format') IN ('number', 'string'))
     AND (NOT (p_meta ? 'writer_head')
          OR pg_catalog.jsonb_typeof(p_meta -> 'writer_head') IN ('number', 'string'))
     AND (NOT (p_meta ? 'built_at')
          OR (pg_catalog.jsonb_typeof(p_meta -> 'built_at') = 'string'
              AND (p_meta ->> 'built_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:.]+(Z|[+-][0-9:]+)?$'))
     AND (NOT (p_meta ? 'as_of')
          OR (pg_catalog.jsonb_typeof(p_meta -> 'as_of') = 'object'
              AND (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_meta -> 'as_of')) <= 64
              AND NOT EXISTS (
                SELECT 1 FROM pg_catalog.jsonb_each(p_meta -> 'as_of') AS e(key, value)
                WHERE e.key !~ '^[a-z0-9_.:-]{1,64}$'
                   OR NOT (
                     pg_catalog.jsonb_typeof(e.value) = 'null'
                     OR (pg_catalog.jsonb_typeof(e.value) = 'string'
                         AND (e.value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9:.]+(Z|[+-][0-9:]+)?)?$')
                   )
              )));
$$;

-- THE read rule. One definition, used by the edition_heads policy, by
-- edition_heads_since, and (through the path parser below) by Storage.
CREATE OR REPLACE FUNCTION sync_authz.can_read_edition_scope(p_org_id uuid, p_artist_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(sync_authz.is_entitled(p_org_id), false)
     AND CASE
           WHEN p_artist_id IS NULL
             THEN coalesce(sync_authz.member_role(p_org_id) IN ('owner', 'admin', 'manager', 'viewer'), false)
           ELSE coalesce(sync_authz.can_see_artist(p_org_id, p_artist_id), false)
         END;
$$;

COMMENT ON FUNCTION sync_authz.can_read_edition_scope(uuid, uuid) IS
  '0010 read rule: entitled AND (artist scope -> can_see_artist; org scope -> current role owner/admin/manager/viewer). The artist role never reads org-level editions. Granted to authenticated because RLS and Storage policies evaluate it as the querying role.';

-- Storage path shape: <org uuid>/<'org' | artist uuid>/<file>, file one segment
-- of [A-Za-z0-9._-], not starting with '.', <= 128 chars. Returns NULL when the
-- path is malformed (a policy must answer false, never raise, on a bad name).
CREATE OR REPLACE FUNCTION sync_authz.edition_object_scope(p_name text, OUT org_id uuid, OUT artist_id uuid, OUT ok boolean)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  parts text[];
BEGIN
  ok := false;
  IF p_name IS NULL
     OR p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(org|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$' THEN
    RETURN;
  END IF;
  parts := pg_catalog.string_to_array(p_name, '/');
  org_id := parts[1]::uuid;
  artist_id := CASE WHEN parts[2] = 'org' THEN NULL ELSE parts[2]::uuid END;
  ok := true;
END
$$;

CREATE OR REPLACE FUNCTION sync_authz.can_read_edition_object(p_bucket text, p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_bucket IN ('editions', 'covers')
     AND coalesce((
       SELECT s.ok AND sync_authz.can_read_edition_scope(s.org_id, s.artist_id)
       FROM sync_authz.edition_object_scope(p_name) AS s
     ), false);
$$;

-- Writes: an entitled owner/admin USER, on a well-formed path whose artist (if
-- any) belongs to the path's org. The device-level gate is in edition_commit.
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
          AND coalesce(sync_authz.is_entitled(s.org_id), false)
          AND coalesce(sync_authz.is_org_admin(s.org_id), false)
          AND (s.artist_id IS NULL OR EXISTS (
                SELECT 1 FROM public.artists a
                WHERE a.id = s.artist_id AND a.org_id = s.org_id))
       FROM sync_authz.edition_object_scope(p_name) AS s
     ), false);
$$;

COMMENT ON FUNCTION sync_authz.can_write_edition_object(text, text) IS
  '0010 storage write rule: bucket editions|covers, path <org>/<org|artist>/<file>, caller entitled AND owner/admin in that org, artist (if any) belongs to that org. Storage cannot see app.install_id; the writer-DEVICE gate is edition_commit plus the reader-verified signature.';

-- ===========================================================================
-- 4. Storage buckets (private) and storage.objects policies
--
-- file_size_limit is the enforceable per-object cap (storage.objects metadata
-- is not reliably populated at INSERT time, so a size predicate in a policy
-- would be decorative). editions: 45 MiB. covers: 2 MiB (the small variant is
-- <= 1 MB by construction, electron/cover-protocol.js).
-- ===========================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('editions', 'editions', false, 47185920, NULL),
       ('covers',   'covers',   false, 2097152,  NULL)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit;

DROP POLICY IF EXISTS sa_edition_objects_select ON storage.objects;
CREATE POLICY sa_edition_objects_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id IN ('editions', 'covers')
         AND sync_authz.can_read_edition_object(bucket_id, name));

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
         AND sync_authz.can_write_edition_object(bucket_id, name));

-- ===========================================================================
-- 5. edition_heads read policy (direct SELECT under RLS; the RPC is the
--    primary read path). No write policy: rows move only through the RPC.
-- ===========================================================================
DROP POLICY IF EXISTS edition_heads_select_scoped ON public.edition_heads;
CREATE POLICY edition_heads_select_scoped ON public.edition_heads
  FOR SELECT TO authenticated
  USING (sync_authz.can_read_edition_scope(org_id, artist_id));

-- ===========================================================================
-- 6. RPCs
-- ===========================================================================

-- --- 6a. edition_artist_ensure --------------------------------------------------
-- WHY THIS EXISTS (beyond the plan's list): 0003's artists write policies
-- require sync_authz.is_evidence_writer, which needs app.install_id, which a
-- direct PostgREST write can never set. Without an RPC no client could ever
-- create the server artist a partition names. Writer-gated exactly like
-- edition_commit. Returns the artist id; idempotent on (org, local_ref).
CREATE OR REPLACE FUNCTION public.edition_artist_ensure(
  p_org_id uuid,
  p_install_id uuid,
  p_local_ref text,
  p_display_name text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := (SELECT auth.uid());
  v_id      uuid;
  v_name    text := btrim(coalesce(p_display_name, ''));
  v_created boolean := false;
BEGIN
  -- FIRST ACT: the device session (0005 convention). Transaction-local.
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'edition_artist_ensure refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL
     OR p_local_ref IS NULL OR btrim(p_local_ref) = '' OR v_name = '' THEN
    RAISE EXCEPTION 'edition_artist_ensure refused: E_EDITION_BAD_ARGUMENT -- org, install, local_ref and display_name are all required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_artist_ensure refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_artist_ensure refused: E_EDITION_NOT_WRITER -- install % is not the evidence writer of org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(p_local_ref) > 128 OR p_local_ref ~ '[[:cntrl:]]' OR length(v_name) > 200 THEN
    RAISE EXCEPTION 'edition_artist_ensure refused: E_EDITION_BAD_ARGUMENT -- local_ref <= 128 chars, display_name <= 200 chars, no control characters'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Serialize ensures for this (org, local_ref) so two racing calls cannot
  -- both miss the SELECT and collide on the unique index.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('edition_artist_ensure|' || p_org_id::text || '|' || p_local_ref, 0));

  SELECT a.id INTO v_id
  FROM public.artists a
  WHERE a.org_id = p_org_id AND a.local_ref = p_local_ref;

  IF v_id IS NULL THEN
    INSERT INTO public.artists (org_id, display_name, local_ref)
    VALUES (p_org_id, v_name, p_local_ref)
    RETURNING id INTO v_id;
    v_created := true;

    INSERT INTO public.activity_log (org_id, actor_user_id, action, target_type, target_id, detail)
    VALUES (p_org_id, v_uid, 'edition.artist_created', 'artist', v_id::text,
            pg_catalog.jsonb_build_object('install_id', p_install_id));
  ELSE
    UPDATE public.artists a
       SET display_name = v_name, updated_at = pg_catalog.now()
     WHERE a.id = v_id AND a.display_name IS DISTINCT FROM v_name;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'org_id', p_org_id, 'artist_id', v_id, 'local_ref', p_local_ref,
    'partition_key', 'artist:' || v_id::text, 'created', v_created);
END
$$;

COMMENT ON FUNCTION public.edition_artist_ensure(uuid, uuid, text, text) IS
  '0010: find-or-create the server artist for a writer-local accounts.id (artists.local_ref). Sets app.install_id first, then refuses unless entitled AND sync_authz.is_evidence_writer. Needed because 0003''s artists write policies are unsatisfiable from PostgREST by construction.';

-- --- 6b. edition_commit ---------------------------------------------------------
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
BEGIN
  -- FIRST ACT: the device session (0005 push_ingest_batch convention). `true`
  -- = transaction-local, so it cannot leak on a pooled connection.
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

  -- Authority before shape: a non-writer learns only that it is not the writer.
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_NOT_WRITER -- install % is not the evidence writer of org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Shape.
  v_artist := sync_authz.edition_partition_artist(p_partition_key);  -- raises E_EDITION_PARTITION_INVALID
  IF v_artist IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.artists a WHERE a.id = v_artist AND a.org_id = p_org_id) THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_ARTIST_UNKNOWN -- artist % is not an artist of org %', v_artist, p_org_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_seq <= 0 THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_BAD_ARGUMENT -- seq must be positive'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_prefix := p_org_id::text || '/' || coalesce(v_artist::text, 'org') || '/';
  IF NOT (SELECT s.ok FROM sync_authz.edition_object_scope(p_object_path) AS s)
     OR left(p_object_path, length(v_prefix)) <> v_prefix THEN
    RAISE EXCEPTION 'edition_commit refused: E_EDITION_PATH_INVALID -- object_path must be %<file>', v_prefix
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

  -- Serialize commits per partition (covers the first-insert race too).
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('edition_commit|' || p_org_id::text || '|' || p_partition_key, 0));

  SELECT h.* INTO v_head
  FROM public.edition_heads h
  WHERE h.org_id = p_org_id AND h.partition_key = p_partition_key;

  IF FOUND THEN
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
  '0010: move a partition head. Sets app.install_id first; refuses unless entitled AND sync_authz.is_evidence_writer (E_EDITION_NOT_WRITER). seq must exceed the head (E_EDITION_SEQ_STALE); an equal seq with the equal sha256 is an idempotent no-op returning replayed=true, with a different sha256 it is E_EDITION_SEQ_CONFLICT. Validates path prefix <org>/<org|artist>/, sha256, signature shape, the 45 MiB cap and a freshness-only manifest_meta. Appends one edition_log row per accepted commit. No activity_log row (0008 D-n reasoning).';

-- --- 6c. edition_heads_since ----------------------------------------------------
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
         (d.id IS NOT NULL AND d.revoked_at IS NULL AND d.evidence_writer_at IS NOT NULL),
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
  '0010: heads committed after p_since (all when NULL), filtered by sync_authz.can_read_edition_scope (artist partitions by can_see_artist; the org partition for owner/admin/manager/viewer). Returns the writer device public key so a reader can verify the signature without read access to other members'' device rows, and writer_active (device live and still the designated writer).';

-- --- 6d. edition_prune ----------------------------------------------------------
-- Keeps the newest 3 commits per partition. Returns the object paths the
-- CLIENT must delete (SQL cannot reliably delete Storage objects). Rows are
-- stamped pruned_at, never deleted; a stamped row keeps being returned for 7
-- days so a client whose Storage delete failed retries it on its next prune.
-- A path still used by a kept commit is never returned.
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
  IF NOT coalesce(sync_authz.is_evidence_writer(p_org_id), false) THEN
    RAISE EXCEPTION 'edition_prune refused: E_EDITION_NOT_WRITER -- install % is not the evidence writer of org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('edition_prune|' || p_org_id::text, 0));

  RETURN QUERY
  WITH ranked AS (
    SELECT l.id, l.partition_key, l.seq, l.object_path, l.pruned_at,
           row_number() OVER (PARTITION BY l.partition_key ORDER BY l.seq DESC) AS rn
    FROM public.edition_log l
    WHERE l.org_id = p_org_id
  ),
  kept_paths AS (
    SELECT r.object_path FROM ranked r WHERE r.rn <= 3
    UNION
    SELECT h.object_path FROM public.edition_heads h WHERE h.org_id = p_org_id
  ),
  doomed AS (
    SELECT r.id FROM ranked r
    WHERE r.rn > 3
      AND (r.pruned_at IS NULL OR r.pruned_at > pg_catalog.now() - interval '7 days')
      AND r.object_path NOT IN (SELECT k.object_path FROM kept_paths k)
  ),
  stamped AS (
    UPDATE public.edition_log l
       SET pruned_at = coalesce(l.pruned_at, pg_catalog.now())
      FROM doomed x
     WHERE l.id = x.id
    RETURNING l.object_path, l.partition_key, l.seq
  )
  SELECT DISTINCT ON (s.object_path) 'editions'::text, s.object_path, s.partition_key, s.seq
  FROM stamped s
  ORDER BY s.object_path, s.seq;
END
$$;

COMMENT ON FUNCTION public.edition_prune(uuid, uuid) IS
  '0010: keep the newest 3 commits per partition. Writer-gated like edition_commit. Stamps edition_log.pruned_at (never deletes rows) and returns the editions-bucket object paths the client must delete through Storage; stamped rows are re-offered for 7 days so a failed client delete is retried. Never returns a path a kept commit or a current head still uses.';

-- ===========================================================================
-- 7. Grants -- the 0004/0006 closure: revoke first (CASCADE, so a stray grant
--    option cannot survive a re-apply), then grant exactly what is needed.
-- ===========================================================================
REVOKE ALL ON public.edition_heads FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.edition_log   FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.edition_heads TO authenticated;
-- edition_log: no client privilege at all (audit via service role / SQL editor).

REVOKE ALL ON FUNCTION sync_authz.edition_log_guard()                    FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.edition_partition_artist(text)         FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.edition_manifest_meta_ok(jsonb)        FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_read_edition_scope(uuid, uuid)     FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.edition_object_scope(text)             FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_read_edition_object(text, text)    FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.can_write_edition_object(text, text)   FROM PUBLIC, anon, authenticated CASCADE;

-- Evaluated as the querying role by the edition_heads policy and by Storage.
GRANT EXECUTE ON FUNCTION sync_authz.can_read_edition_scope(uuid, uuid)   TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.edition_object_scope(text)           TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.can_read_edition_object(text, text)  TO authenticated;
GRANT EXECUTE ON FUNCTION sync_authz.can_write_edition_object(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.edition_artist_ensure(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_heads_since(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.edition_prune(uuid, uuid)
  FROM PUBLIC, anon, authenticated CASCADE;

GRANT EXECUTE ON FUNCTION public.edition_artist_ensure(uuid, uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_commit(uuid, uuid, text, bigint, text, text, bigint, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_heads_since(uuid, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.edition_prune(uuid, uuid) TO authenticated;

-- ===========================================================================
-- 8. Fail-closed shape assertions (catalog read-back; no DDL)
-- ===========================================================================
DO $$
DECLARE
  f text;
BEGIN
  -- Buckets private with the caps.
  IF NOT EXISTS (SELECT 1 FROM storage.buckets b
                 WHERE b.id = 'editions' AND b.public = false AND b.file_size_limit = 47185920)
     OR NOT EXISTS (SELECT 1 FROM storage.buckets b
                    WHERE b.id = 'covers' AND b.public = false AND b.file_size_limit = 2097152) THEN
    RAISE EXCEPTION '0010 assertion failed: buckets editions/covers must be private with file_size_limit 47185920 / 2097152';
  END IF;

  -- Four storage policies present.
  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
        AND p.policyname IN ('sa_edition_objects_select', 'sa_edition_objects_insert',
                             'sa_edition_objects_update', 'sa_edition_objects_delete')) <> 4 THEN
    RAISE EXCEPTION '0010 assertion failed: the four sa_edition_objects_* policies are not all present on storage.objects';
  END IF;

  -- RLS on both tables; no client write privilege on either.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.edition_heads'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.edition_log'::regclass) THEN
    RAISE EXCEPTION '0010 assertion failed: RLS must be enabled on edition_heads and edition_log';
  END IF;
  IF has_table_privilege('authenticated', 'public.edition_heads', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated', 'public.edition_log', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.edition_heads', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('anon', 'public.edition_log', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION '0010 assertion failed: a client role holds a privilege on edition_heads/edition_log beyond authenticated SELECT on edition_heads';
  END IF;

  -- RPCs: DEFINER, pinned search_path, authenticated yes, anon no.
  FOREACH f IN ARRAY ARRAY[
    'public.edition_artist_ensure(uuid,uuid,text,text)',
    'public.edition_commit(uuid,uuid,text,bigint,text,text,bigint,text,jsonb)',
    'public.edition_heads_since(uuid,timestamptz)',
    'public.edition_prune(uuid,uuid)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure(f) AND p.prosecdef
        AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION '0010 assertion failed: % must be SECURITY DEFINER with search_path pinned to empty', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0010 assertion failed: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;

  IF has_function_privilege('authenticated', 'sync_authz.edition_manifest_meta_ok(jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'sync_authz.edition_partition_artist(text)', 'EXECUTE') THEN
    RAISE EXCEPTION '0010 assertion failed: internal edition helpers must not be executable by authenticated';
  END IF;
END
$$;
