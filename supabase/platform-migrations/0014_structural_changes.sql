-- Team Platform cloud -- migration 0014 (bundle commits: an owner tool that
-- changes several partitions moves ALL their heads at once, or none).
--
-- Forward-only on top of 0013_service_editions.sql. 0001-0013 are untouched.
-- PURE ASCII, same transport rule as 0010-0013. Additive + idempotent:
-- CREATE TABLE IF NOT EXISTS, CREATE OR REPLACE FUNCTION. Safe to re-apply.
--
-- Spec: docs/PLAN-TEAM-SYNC.md section 5.3b (atomic bundle commit).
--
-- WHY
--   Merge artists, move an account, move pitches to another artist and the
--   Undo of those change the owner's BASE partitions (release / account
--   ownership) and several SERVICE partitions in one local transaction. Four
--   reviews found that publishing them as separate commits always leaves an
--   intermediate state some receiver can see (a dip, a double count, a base
--   that can never apply over a stale service ref, a pause nobody can lift).
--   0014 replaces the multi-commit protocol with ONE server transaction:
--
-- WHAT IT ADDS
--   * public.bundle_commit(org, install, change_id, tool, label, heads jsonb)
--     The owner's device (the evidence writer, an entitled owner/admin) sends
--     every head of the change: base heads 'artist:<uuid>' and service heads
--     'artist:<uuid>:<service>'. In ONE transaction it checks every head
--     (base: compare-and-swap on the current head; service: the live lease of
--     that service held by this device with its fence, the 0013 rules, and the
--     same compare-and-swap) and then moves them all, each tagged with the
--     change id and the bundle's partition list (edition_heads.change_id /
--     change_partitions, 0013). Any refusal raises, so NOTHING moves.
--     Idempotent: the same change id with the same heads answers
--     replayed=true; the same change id with other heads is E_BUNDLE_CONFLICT.
--   * public.bundle_commit_status(org, install, change_id): 'committed' (with
--     its heads), 'cancelled' or 'missing' -- the owner's "did my lost commit
--     land?" check. 'missing' is NOT final: a request still on the wire may
--     land after it (review 5 F1).
--   * public.bundle_cancel(org, install, change_id): the ONLY final answer to
--     "may I undo it on my Mac?". In the same lock as bundle_commit it answers
--     'committed' (with its heads) when the change already landed, else it
--     records a cancel tombstone and answers 'cancelled': any later
--     bundle_commit of that change id is refused (E_BUNDLE_CANCELLED). The
--     owner's Mac rolls a sent bundle back only after 'cancelled'.
--   * public.bundle_commits: one row per committed change (audit + replay).
--   * public.bundle_cancels: one row per cancelled change id (the tombstone).
--   Review 5 F3: every head bundle_commit writes (base heads too) carries the
--   commit-time authority snapshot (sender_device_id / sender_public_key /
--   sender_role), so a bundle committed before its device was revoked or
--   replaced stays valid for receivers that had not applied it yet.
--   There is NO server pause: the leases are the pause, and they expire on
--   their own (5 min without a heartbeat) when the owner's Mac goes away, so
--   a bundle that never committed leaves nothing behind.
--
-- NEW TYPED REFUSALS:
--   E_BUNDLE_NOT_WRITER   caller is not the evidence writer owner/admin device 42501
--   E_BUNDLE_BAD_ARGUMENT malformed arguments                                 22023
--   E_BUNDLE_STALE        a head moved since the owner caught up (CAS)        P0001
--   E_BUNDLE_CONFLICT     the change id was committed with other heads        P0001
--   E_BUNDLE_CANCELLED    the change id was cancelled (bundle_cancel)         P0001
--   (re-raised per head) E_LEASE_LOST / E_LEASE_NOT_HOLDER /
--   E_LEASE_ARTIST_FORBIDDEN / E_LEASE_NOT_PERMITTED, and the 0011/0013
--   E_EDITION_* shape refusals.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Preconditions (fail-closed): 0013 must be applied.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(x.obj, ', ') INTO missing
  FROM unnest(ARRAY['public.edition_heads', 'public.edition_log', 'public.devices', 'public.artists',
                    'public.capture_leases']) AS x(obj)
  WHERE to_regclass(x.obj) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0014 precondition failed: % is absent (apply 0013 first)', missing;
  END IF;
  SELECT string_agg(x.fn, ', ') INTO missing
  FROM unnest(ARRAY['sync_authz.service_of_partition(text)',
                    'sync_authz.edition_partition_is_suffixed(text)',
                    'sync_authz.edition_partition_artist(text)',
                    'sync_authz.edition_manifest_meta_ok(jsonb)',
                    'sync_authz.capture_caller_device(uuid)',
                    'sync_authz.capture_lease_commit_check(uuid,text,uuid,uuid,bigint,uuid)',
                    'sync_authz.capture_lease_record_commit(uuid,text,uuid,bigint)',
                    'sync_authz.can_capture_streaming(uuid)',
                    'sync_authz.is_entitled(uuid)',
                    'sync_authz.is_org_admin(uuid)',
                    'sync_authz.can_see_artist(uuid,uuid)',
                    'sync_authz.visible_change_partitions(uuid,text[])',
                    'public.service_edition_commit(uuid,uuid,text,bigint,bigint,text,text,bigint,text,jsonb,uuid,bigint)']) AS x(fn)
  WHERE to_regprocedure(x.fn) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0014 precondition failed: % is absent (apply 0013 first)', missing;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'edition_heads' AND column_name = 'change_id') THEN
    RAISE EXCEPTION '0014 precondition failed: edition_heads.change_id is absent (apply 0013 first)';
  END IF;
END
$$;

-- ===========================================================================
-- 1. Table (RLS on, NO client grants: every read and write is an RPC)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.bundle_commits (
  change_id     uuid        PRIMARY KEY,
  org_id        uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  committed_by  uuid        NOT NULL,
  device_id     uuid        REFERENCES public.devices(id) ON DELETE SET NULL,
  tool          text        NOT NULL CHECK (tool ~ '^[a-z_]{1,32}$'),
  label         text        NOT NULL CHECK (char_length(label) BETWEEN 1 AND 160),
  partitions    text[]      NOT NULL CHECK (cardinality(partitions) BETWEEN 1 AND 64),
  heads         jsonb       NOT NULL,
  committed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bundle_commits_org_idx ON public.bundle_commits (org_id, committed_at DESC);

COMMENT ON TABLE public.bundle_commits IS
  '0014: one row per committed bundle (an owner tool moving several partitions at once). heads = [{partition_key, seq, sha256}] ordered by partition_key; the replay check compares it. Written ONLY by public.bundle_commit.';

ALTER TABLE public.bundle_commits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bundle_commits FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.bundle_cancels (
  change_id     uuid        PRIMARY KEY,
  org_id        uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  cancelled_by  uuid        NOT NULL,
  device_id     uuid        REFERENCES public.devices(id) ON DELETE SET NULL,
  cancelled_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.bundle_cancels IS
  '0014 (review 5 F1): one row per cancelled bundle change id. bundle_commit refuses a cancelled change id (E_BUNDLE_CANCELLED), so a request still on the wire can never land after the owner''s Mac undid the change. Written ONLY by public.bundle_cancel.';

ALTER TABLE public.bundle_cancels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bundle_cancels FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 2. Helpers (internal; no client grant)
-- ===========================================================================

-- The caller's device (app.install_id) when it is the org's evidence writer
-- and the caller is an entitled owner/admin; else NULL.
CREATE OR REPLACE FUNCTION sync_authz.bundle_writer_device(p_org_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.id FROM public.devices d
  WHERE d.id = sync_authz.capture_caller_device(p_org_id)
    AND d.evidence_writer_at IS NOT NULL
    AND d.public_key IS NOT NULL
    AND coalesce(sync_authz.is_entitled(p_org_id), false)
    AND coalesce(sync_authz.is_org_admin(p_org_id), false);
$$;

-- [{partition_key, seq, sha256}] of p_heads, ordered by partition_key.
CREATE OR REPLACE FUNCTION sync_authz.bundle_summary(p_heads jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'partition_key', e ->> 'partition_key',
           'seq', (e ->> 'seq')::bigint,
           'sha256', e ->> 'sha256') ORDER BY e ->> 'partition_key'), '[]'::jsonb)
  FROM pg_catalog.jsonb_array_elements(p_heads) AS e;
$$;

-- ===========================================================================
-- 3. RPCs
-- ===========================================================================

-- Move every head of one owner change in ONE transaction, or none.
-- p_heads: [{ partition_key, seq, base_seq, object_path, sha256, size_bytes,
--             signature, manifest_meta, lease_id?, fence? }]
--   base head    'artist:<uuid>'            seq > base_seq, path <org>/<artist>/<seq>.sae
--   service head 'artist:<uuid>:<service>'  seq = base_seq + 1, path
--                <org>/<artist>/svc-<service>-<seq>.sae, lease_id + fence of the
--                live lease of that service held by this device
--   every head   base_seq = the current head seq (0 when none), else E_BUNDLE_STALE
CREATE OR REPLACE FUNCTION public.bundle_commit(
  p_org_id uuid, p_install_id uuid, p_change_id uuid, p_tool text, p_label text, p_heads jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := (SELECT auth.uid());
  v_now     timestamptz := pg_catalog.now();
  v_device  uuid;
  v_key     text;
  v_role    text;
  v_parts   text[];
  v_summary jsonb;
  v_prev    public.bundle_commits%ROWTYPE;
  v_h       jsonb;
  v_pk      text;
  v_svc     text;
  v_artist  uuid;
  v_seq     bigint;
  v_base    bigint;
  v_path    text;
  v_sha     text;
  v_size    bigint;
  v_sig     text;
  v_meta    jsonb;
  v_lease   uuid;
  v_fence   bigint;
  v_token   text;
  v_cur     public.edition_heads%ROWTYPE;
  v_has     boolean;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'bundle_commit refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_change_id IS NULL OR p_tool IS NULL OR p_label IS NULL
     OR p_heads IS NULL OR pg_catalog.jsonb_typeof(p_heads) <> 'array'
     OR pg_catalog.jsonb_array_length(p_heads) NOT BETWEEN 1 AND 64
     OR p_tool !~ '^[a-z_]{1,32}$' OR char_length(p_label) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- org, install, change id, tool, label and 1..64 heads are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_heads) AS e
             WHERE pg_catalog.jsonb_typeof(e) <> 'object'
                OR pg_catalog.jsonb_typeof(e -> 'partition_key') IS DISTINCT FROM 'string'
                OR pg_catalog.jsonb_typeof(e -> 'seq') IS DISTINCT FROM 'number'
                OR pg_catalog.jsonb_typeof(e -> 'base_seq') IS DISTINCT FROM 'number'
                OR pg_catalog.jsonb_typeof(e -> 'size_bytes') IS DISTINCT FROM 'number'
                OR pg_catalog.jsonb_typeof(e -> 'object_path') IS DISTINCT FROM 'string'
                OR pg_catalog.jsonb_typeof(e -> 'sha256') IS DISTINCT FROM 'string'
                OR pg_catalog.jsonb_typeof(e -> 'signature') IS DISTINCT FROM 'string'
                OR (e ? 'manifest_meta' AND pg_catalog.jsonb_typeof(e -> 'manifest_meta') NOT IN ('object', 'null'))
                OR (e ->> 'seq') !~ '^[0-9]{1,18}$' OR (e ->> 'base_seq') !~ '^[0-9]{1,18}$'
                OR (e ->> 'size_bytes') !~ '^[0-9]{1,18}$') THEN
    RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- every head needs partition_key, seq, base_seq, object_path, sha256, size_bytes and signature'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT ARRAY(SELECT e ->> 'partition_key' FROM pg_catalog.jsonb_array_elements(p_heads) AS e ORDER BY 1) INTO v_parts;
  IF (SELECT count(DISTINCT x) FROM unnest(v_parts) AS x) <> cardinality(v_parts) THEN
    RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- a partition appears twice'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_entitled(p_org_id), false) THEN
    RAISE EXCEPTION 'bundle_commit refused: E_EDITION_NOT_ENTITLED -- caller is not an entitled member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.bundle_writer_device(p_org_id);
  IF v_device IS NULL THEN
    RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_NOT_WRITER -- only the team''s main computer (the evidence writer, an owner or admin) may reorganise artists'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT d.public_key INTO v_key FROM public.devices d WHERE d.id = v_device;
  v_role := sync_authz.member_role(p_org_id)::text;
  v_summary := sync_authz.bundle_summary(p_heads);

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('bundle|' || p_org_id::text, 0));

  -- Replay: a retry whose answer was lost.
  SELECT b.* INTO v_prev FROM public.bundle_commits b WHERE b.change_id = p_change_id;
  IF FOUND THEN
    IF v_prev.org_id <> p_org_id OR v_prev.heads <> v_summary THEN
      RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_CONFLICT -- change % was committed with other heads', p_change_id;
    END IF;
    RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'replayed', true,
      'committed_at', v_prev.committed_at, 'heads', v_prev.heads);
  END IF;
  -- Review 5 F1: the owner's Mac gave this change up (bundle_cancel) and may
  -- already have undone it: a late request never lands.
  IF EXISTS (SELECT 1 FROM public.bundle_cancels c WHERE c.change_id = p_change_id) THEN
    RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_CANCELLED -- change % was cancelled', p_change_id;
  END IF;

  -- The per-partition locks the single commits take, in one fixed order.
  FOREACH v_pk IN ARRAY v_parts LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('edition_commit|' || p_org_id::text || '|' || v_pk, 0));
  END LOOP;

  -- Check EVERY head before moving any.
  FOR v_h IN SELECT e FROM pg_catalog.jsonb_array_elements(p_heads) AS e ORDER BY e ->> 'partition_key' LOOP
    v_pk := v_h ->> 'partition_key';
    v_seq := (v_h ->> 'seq')::bigint;
    v_base := (v_h ->> 'base_seq')::bigint;
    v_path := v_h ->> 'object_path';
    v_sha := v_h ->> 'sha256';
    v_size := (v_h ->> 'size_bytes')::bigint;
    v_sig := v_h ->> 'signature';
    v_meta := coalesce(NULLIF(v_h -> 'manifest_meta', 'null'::jsonb), '{}'::jsonb);
    v_svc := sync_authz.service_of_partition(v_pk);
    v_artist := sync_authz.edition_partition_artist(v_pk);
    IF v_pk = 'org' OR v_artist IS NULL
       OR (v_svc IS NULL AND sync_authz.edition_partition_is_suffixed(v_pk)) THEN
      RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- % is not an artist base or service partition', v_pk
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.artists a WHERE a.id = v_artist AND a.org_id = p_org_id) THEN
      RAISE EXCEPTION 'bundle_commit refused: E_EDITION_ARTIST_UNKNOWN -- artist % is not an artist of org %', v_artist, p_org_id
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_svc IS NULL THEN
      IF v_seq <= v_base THEN
        RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- base head % needs seq above base_seq', v_pk
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      IF v_path <> p_org_id::text || '/' || v_artist::text || '/' || v_seq::text || '.sae' THEN
        RAISE EXCEPTION 'bundle_commit refused: E_EDITION_PATH_INVALID -- object_path of % must be %/%/<seq>.sae', v_pk, p_org_id, v_artist
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    ELSE
      IF v_seq <> v_base + 1 THEN
        RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- service head % needs seq = base_seq + 1', v_pk
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      IF v_path <> p_org_id::text || '/' || v_artist::text || '/svc-' || v_svc || '-' || v_seq::text || '.sae' THEN
        RAISE EXCEPTION 'bundle_commit refused: E_EDITION_PATH_INVALID -- object_path of % must be %/%/svc-%-<seq>.sae', v_pk, p_org_id, v_artist, v_svc
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      IF NOT coalesce(sync_authz.can_capture_streaming(p_org_id), false)
         OR NOT coalesce(sync_authz.can_see_artist(p_org_id, v_artist), false) THEN
        RAISE EXCEPTION 'bundle_commit refused: E_SERVICE_NOT_PERMITTED -- install % may not send % in org %', p_install_id, v_pk, p_org_id
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF (v_h ->> 'lease_id') IS NULL OR (v_h ->> 'lease_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         OR (v_h ->> 'fence') IS NULL OR (v_h ->> 'fence') !~ '^[0-9]{1,18}$' THEN
        RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_BAD_ARGUMENT -- service head % needs lease_id and fence', v_pk
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      v_lease := (v_h ->> 'lease_id')::uuid;
      v_fence := (v_h ->> 'fence')::bigint;
      v_token := sync_authz.capture_lease_commit_check(p_org_id, v_svc, v_artist, v_lease, v_fence, v_device);
      IF v_token IS NOT NULL THEN
        RAISE EXCEPTION 'bundle_commit refused: % -- lease % (fence %) is not this device''s live % lease', v_token, v_lease, v_fence, v_svc;
      END IF;
    END IF;
    IF v_sha !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'bundle_commit refused: E_EDITION_HASH_INVALID -- sha256 of % must be 64 lowercase hex characters', v_pk
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_sig !~ '^[A-Za-z0-9+/]{86}==$' THEN
      RAISE EXCEPTION 'bundle_commit refused: E_EDITION_SIGNATURE_INVALID -- signature of % must be base64 of a 64-byte ed25519 signature', v_pk
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_size <= 0 OR v_size >= 47185920 THEN
      RAISE EXCEPTION 'bundle_commit refused: E_EDITION_TOO_LARGE -- size_bytes of % is outside 1..47185919 (45 MiB cap)', v_pk
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF NOT sync_authz.edition_manifest_meta_ok(v_meta) THEN
      RAISE EXCEPTION 'bundle_commit refused: E_EDITION_MANIFEST_INVALID -- manifest_meta of % may hold only format, writer_head, built_at and as_of{source: timestamp}', v_pk
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    SELECT h.* INTO v_cur FROM public.edition_heads h WHERE h.org_id = p_org_id AND h.partition_key = v_pk;
    v_has := FOUND;
    IF v_base <> (CASE WHEN v_has THEN v_cur.seq ELSE 0 END) THEN
      RAISE EXCEPTION 'bundle_commit refused: E_BUNDLE_STALE -- % moved: base_seq % is not the current head seq %', v_pk, v_base, (CASE WHEN v_has THEN v_cur.seq ELSE 0 END);
    END IF;
    IF EXISTS (SELECT 1 FROM public.edition_log l
               WHERE l.org_id = p_org_id AND l.sha256 = v_sha
                 AND (l.partition_key, l.seq) IS DISTINCT FROM (v_pk, v_seq)) THEN
      RAISE EXCEPTION 'bundle_commit refused: E_EDITION_OBJECT_REUSED -- sha256 % is already committed at another partition or seq', v_sha;
    END IF;
  END LOOP;

  -- Every head checked: move them all, tagged with the change.
  FOR v_h IN SELECT e FROM pg_catalog.jsonb_array_elements(p_heads) AS e ORDER BY e ->> 'partition_key' LOOP
    v_pk := v_h ->> 'partition_key';
    v_seq := (v_h ->> 'seq')::bigint;
    v_path := v_h ->> 'object_path';
    v_sha := v_h ->> 'sha256';
    v_size := (v_h ->> 'size_bytes')::bigint;
    v_sig := v_h ->> 'signature';
    v_meta := coalesce(NULLIF(v_h -> 'manifest_meta', 'null'::jsonb), '{}'::jsonb);
    v_svc := sync_authz.service_of_partition(v_pk);
    v_artist := sync_authz.edition_partition_artist(v_pk);
    v_lease := CASE WHEN v_svc IS NULL THEN NULL ELSE (v_h ->> 'lease_id')::uuid END;
    v_fence := CASE WHEN v_svc IS NULL THEN NULL ELSE (v_h ->> 'fence')::bigint END;
    INSERT INTO public.edition_heads (org_id, partition_key, artist_id, seq, object_path, sha256,
                                      size_bytes, signature, writer_device_id, manifest_meta, committed_at,
                                      lease_id, fence, sender_device_id, sender_public_key, sender_role,
                                      change_id, change_partitions)
    VALUES (p_org_id, v_pk, v_artist, v_seq, v_path, v_sha, v_size, v_sig, v_device, v_meta, v_now,
            v_lease, v_fence,
            -- Review 5 F3: the commit-time snapshot on every head, base too.
            v_device, v_key, v_role,
            p_change_id, v_parts)
    ON CONFLICT (org_id, partition_key) DO UPDATE
      SET seq = EXCLUDED.seq, object_path = EXCLUDED.object_path, sha256 = EXCLUDED.sha256,
          size_bytes = EXCLUDED.size_bytes, signature = EXCLUDED.signature,
          writer_device_id = EXCLUDED.writer_device_id, manifest_meta = EXCLUDED.manifest_meta,
          committed_at = EXCLUDED.committed_at, lease_id = EXCLUDED.lease_id, fence = EXCLUDED.fence,
          sender_device_id = EXCLUDED.sender_device_id, sender_public_key = EXCLUDED.sender_public_key,
          sender_role = EXCLUDED.sender_role, change_id = EXCLUDED.change_id,
          change_partitions = EXCLUDED.change_partitions;
    INSERT INTO public.edition_log (org_id, partition_key, seq, object_path, sha256, size_bytes,
                                    signature, writer_device_id, committed_by, committed_at)
    VALUES (p_org_id, v_pk, v_seq, v_path, v_sha, v_size, v_sig, v_device, v_uid, v_now);
    IF v_svc IS NOT NULL THEN
      PERFORM sync_authz.capture_lease_record_commit(p_org_id, v_svc, v_lease, v_seq);
    END IF;
  END LOOP;

  INSERT INTO public.bundle_commits (change_id, org_id, committed_by, device_id, tool, label, partitions, heads, committed_at)
  VALUES (p_change_id, p_org_id, v_uid, v_device, p_tool, p_label, v_parts, v_summary, v_now);

  RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'replayed', false,
    'committed_at', v_now, 'heads', v_summary);
END
$$;

COMMENT ON FUNCTION public.bundle_commit(uuid, uuid, uuid, text, text, jsonb) IS
  '0014: move every head of one owner change (base artist:<uuid> and service artist:<uuid>:<service> partitions) in ONE transaction, or none. Caller: the evidence-writer device of an entitled owner/admin (E_BUNDLE_NOT_WRITER). Per head: the 0011/0013 shape rules (path pin, sha, signature, 45 MiB, manifest_meta, E_EDITION_OBJECT_REUSED), base seq > base_seq, service seq = base_seq + 1 under this device''s live lease of that service (E_LEASE_*), and base_seq = the current head seq (E_BUNDLE_STALE). Heads are tagged change_id + change_partitions; edition_log gets one row each; service seqs are recorded on their leases. Same change id + same heads -> replayed=true; other heads -> E_BUNDLE_CONFLICT.';

-- Did change p_change_id commit? -> {state: 'committed', heads, committed_at} | {state: 'missing'}.
-- The owner's device (or any owner/admin of the org) asks after a lost answer.
CREATE OR REPLACE FUNCTION public.bundle_commit_status(p_org_id uuid, p_install_id uuid, p_change_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.bundle_commits%ROWTYPE;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'bundle_commit_status refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_change_id IS NULL THEN
    RAISE EXCEPTION 'bundle_commit_status refused: E_BUNDLE_BAD_ARGUMENT -- org and change id are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT (coalesce(sync_authz.is_entitled(p_org_id), false) AND coalesce(sync_authz.is_org_admin(p_org_id), false)) THEN
    RAISE EXCEPTION 'bundle_commit_status refused: E_BUNDLE_NOT_WRITER -- only an owner or admin may ask'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b.* INTO v_row FROM public.bundle_commits b WHERE b.change_id = p_change_id AND b.org_id = p_org_id;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.bundle_cancels c WHERE c.change_id = p_change_id AND c.org_id = p_org_id) THEN
      RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'state', 'cancelled');
    END IF;
    RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'state', 'missing');
  END IF;
  RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'state', 'committed',
    'heads', v_row.heads, 'committed_at', v_row.committed_at);
END
$$;

-- Review 5 F1: give change p_change_id up, atomically with bundle_commit (the
-- same per-org lock). -> {state: 'committed', heads, committed_at} when it
-- already landed (nothing is recorded), else the cancel tombstone is recorded
-- and {state: 'cancelled'}: every later bundle_commit of p_change_id is refused
-- E_BUNDLE_CANCELLED. Idempotent. Any owner/admin of the org may ask (the
-- owner's Mac, even after its device was revoked: it can only stop a change).
CREATE OR REPLACE FUNCTION public.bundle_cancel(p_org_id uuid, p_install_id uuid, p_change_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_row public.bundle_commits%ROWTYPE;
  v_other uuid;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'bundle_cancel refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_change_id IS NULL THEN
    RAISE EXCEPTION 'bundle_cancel refused: E_BUNDLE_BAD_ARGUMENT -- org and change id are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT (coalesce(sync_authz.is_entitled(p_org_id), false) AND coalesce(sync_authz.is_org_admin(p_org_id), false)) THEN
    RAISE EXCEPTION 'bundle_cancel refused: E_BUNDLE_NOT_WRITER -- only an owner or admin may cancel'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('bundle|' || p_org_id::text, 0));
  SELECT b.* INTO v_row FROM public.bundle_commits b WHERE b.change_id = p_change_id;
  IF FOUND THEN
    IF v_row.org_id <> p_org_id THEN
      RAISE EXCEPTION 'bundle_cancel refused: E_BUNDLE_CONFLICT -- change % belongs to another org', p_change_id;
    END IF;
    RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'state', 'committed',
      'heads', v_row.heads, 'committed_at', v_row.committed_at);
  END IF;
  SELECT c.org_id INTO v_other FROM public.bundle_cancels c WHERE c.change_id = p_change_id;
  IF FOUND AND v_other <> p_org_id THEN
    RAISE EXCEPTION 'bundle_cancel refused: E_BUNDLE_CONFLICT -- change % belongs to another org', p_change_id;
  END IF;
  INSERT INTO public.bundle_cancels (change_id, org_id, cancelled_by, device_id)
  VALUES (p_change_id, p_org_id, v_uid, sync_authz.capture_caller_device(p_org_id))
  ON CONFLICT (change_id) DO NOTHING;
  RETURN pg_catalog.jsonb_build_object('change_id', p_change_id, 'state', 'cancelled');
END
$$;

COMMENT ON FUNCTION public.bundle_cancel(uuid, uuid, uuid) IS
  '0014 (review 5 F1): the final answer for a bundle whose bundle_commit outcome is unknown. Under the per-org bundle lock: committed -> {state: committed, heads} (nothing recorded); otherwise a cancel tombstone (public.bundle_cancels) is recorded and {state: cancelled} returned, and bundle_commit refuses that change id from then on (E_BUNDLE_CANCELLED). Idempotent. Caller: an entitled owner/admin of the org.';

-- ===========================================================================
-- 4. Grants: REVOKE ... CASCADE, then GRANT the RPCs to authenticated only
-- ===========================================================================
REVOKE ALL ON FUNCTION sync_authz.bundle_writer_device(uuid)                                 FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.bundle_summary(jsonb)                                      FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.bundle_commit(uuid, uuid, uuid, text, text, jsonb)             FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.bundle_commit_status(uuid, uuid, uuid)                         FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.bundle_cancel(uuid, uuid, uuid)                                FROM PUBLIC, anon, authenticated CASCADE;
GRANT EXECUTE ON FUNCTION public.bundle_commit(uuid, uuid, uuid, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bundle_commit_status(uuid, uuid, uuid)             TO authenticated;
GRANT EXECUTE ON FUNCTION public.bundle_cancel(uuid, uuid, uuid)                    TO authenticated;

-- ===========================================================================
-- 5. Fail-closed shape assertions
-- ===========================================================================
DO $$
DECLARE
  f text;
BEGIN
  IF has_table_privilege('authenticated', 'public.bundle_commits', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.bundle_commits', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.bundle_cancels', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.bundle_cancels', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION '0014 assertion failed: clients must not touch bundle_commits or bundle_cancels directly';
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'public.bundle_commit(uuid,uuid,uuid,text,text,jsonb)',
    'public.bundle_commit_status(uuid,uuid,uuid)',
    'public.bundle_cancel(uuid,uuid,uuid)'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                   WHERE p.oid = to_regprocedure(f) AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION '0014 assertion failed: % must be SECURITY DEFINER with search_path pinned to empty', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0014 assertion failed: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'sync_authz.bundle_writer_device(uuid)',
    'sync_authz.bundle_summary(jsonb)'
  ] LOOP
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0014 assertion failed: internal helper % must not be executable by clients', f;
    END IF;
  END LOOP;
END
$$;
