-- Team Platform cloud -- migration 0015 (sync safety net: device health,
-- aggregated error codes, owner-gated diagnostic bundles, per-partition row
-- count cross-check, and org-wide sync flags).
--
-- Forward-only on top of 0014_structural_changes.sql. 0001-0014 are untouched.
-- PURE ASCII, same transport rule as 0010-0014. Additive + idempotent:
-- CREATE TABLE / INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION. Safe to
-- re-apply.
--
-- AMENDMENT TO 0010's "FRESHNESS ONLY, NO METRIC VALUES" PRINCIPLE
-- (owner ruling 2026-10-27). 0010 kept every server-side row free of metric
-- values: the server only ever saw freshness timestamps and opaque signed
-- edition objects. The owner has ruled that devices MAY now post, in clear,
-- to the tables below:
--   * per-table ROW COUNTS of a partition (how many rows, never which rows
--     and never any value inside them),
--   * content and hold HASHES (sha256 hex) of a partition,
--   * typed ERROR CODES (^E_[A-Z0-9_]{1,60}$) and integer event counters,
--   * app version, sync role, and a few server-validated timestamps.
-- Still NEVER: metric values (streams, followers, listeners, money ...),
-- free text (no message, stack, path, name or note column exists; every text
-- column is an allow-listed enum or a fixed regex), or secrets. Every RPC
-- below refuses a key it does not know. The single exception is the
-- diagnostic bundle (section 1c): an opaque JSON object the client redacts,
-- accepted only while the org's owner/admin has switched diag_upload_allowed
-- on, readable only by owner/admin, capped at 512 KiB and 5 per device.
--
-- WHAT IT ADDS (all tables RLS on, NO policy, NO client grant; every read and
-- write goes through the SECURITY DEFINER RPCs in section 3):
--   * public.device_health   one row per (org, device): version, sync role,
--                            last good publish / receive, error counters,
--                            shrink / verify / hold events, flags_seen_at.
--   * public.client_errors   one aggregated row per (org, device, code,
--                            partition_key): count, first_at, last_at, seq.
--                            Capped at 200 rows per device (oldest pruned).
--   * public.diag_bundles    owner-gated diagnostic bodies, newest 5 per
--                            device, 512 KiB each.
--   * public.sync_counts     per (org, device, partition_key): role, seq,
--                            content_hash, hold_at_apply, hold_now and
--                            counts {table: rows}. A report replaces the
--                            device's whole set.
--   * public.org_sync_flags  one row per org: allow-listed switches the
--                            owner/admin flips for every device.
--
-- CLOCK: every stored time that decides anything (updated_at, first_at,
-- last_at, created_at, computed_at) is the SERVER clock (pg_catalog.now()).
-- Client-reported times (last_publish_ok_at, last_receive_ok_at,
-- flags_seen_at) are stored for display only and never gate anything.
--
-- DEVICE RULE: every write RPC takes p_install_id, sets app.install_id first
-- (the 0003 / 0012 convention) and then requires the caller to be an active
-- member (sync_authz.is_active_member, 0003) whose OWN live device in the org
-- is that install (sync_authz.capture_caller_device, 0012). A member cannot
-- post for another member's device.
--
-- THROTTLES (server side, so a looping client cannot flood the table):
--   * device_health_report: one report per device per 10 minutes, EXCEPT a
--     report carrying a new event -- shrink_blocks, shrink_warnings or
--     verify_failures went UP, or hold_kind changed (set or cleared). The
--     event is derived by the server from the stored row; the client cannot
--     claim one.
--   * sync_counts_report: once per device per 20 hours unless p_force (the
--     "check now" button).
--
-- CROSS-CHECK VERDICTS (sync_crosscheck, one row per visible partition):
--   writer  = the partition's writer report: role writer / service_writer;
--             a 'writer' row from the org's current evidence-writer device
--             wins, then the highest seq, then the newest report.
--   reader verdicts against that writer report:
--     missing       no writer report for the partition; or a reporting
--                   reader device that can see the partition has no row
--     behind        reader seq <> writer seq (one side has not caught up)
--     match         same seq, same counts, same content hash
--     local_change  same seq, content differs, and the reader's hold hash
--                   moved since apply (hold_now <> hold_at_apply): the
--                   difference is the reader's own local edit
--     count_drift   same seq, no local change, row counts differ
--     hash_drift    same seq, no local change, counts equal, hash differs
--   partition verdict = the worst reader verdict, in the order
--     count_drift > hash_drift > missing > behind > local_change > match;
--   a partition with a writer report and no reader is 'match'.
--
-- FLAGS (org_sync_flags_set, owner/admin; patch semantics: a key set to JSON
-- null is removed, keys not named are kept). Allow-listed keys only:
--   publish_paused, receive_paused, service_capture_paused,
--   auto_update_paused, diag_upload_allowed        boolean
--   verify_mode, shrink_mode                       'enforce' | 'warn'
--   min_app_version                                dotted numeric, e.g. 1.8.2
--   ring {early_device_ids: [device uuid of the org, <= 50],
--         hold_hours: integer 0..720}              replaced as a whole
--
-- TYPED REFUSALS:
--   E_IDENTITY_NO_SESSION      no authenticated user                     42501
--   E_HEALTH_BAD_ARGUMENT      malformed report / error list             22023
--   E_HEALTH_NOT_PERMITTED     not an active member, or the install is
--                              not the caller's own live device          42501
--   E_HEALTH_THROTTLED         health report within 10 min, no new event P0001
--   E_DIAG_BAD_ARGUMENT        malformed argument                        22023
--   E_DIAG_NOT_PERMITTED       not an active member / not own device     42501
--   E_DIAG_NOT_ALLOWED         diag_upload_allowed is not on for the org 42501
--   E_DIAG_TOO_LARGE           body over 524288 bytes                    54000
--   E_DIAG_NOT_ADMIN           list / get by a non owner/admin           42501
--   E_DIAG_NOT_FOUND           no such bundle in the org                 P0002
--   E_XCHECK_BAD_ARGUMENT      malformed count rows                      22023
--   E_XCHECK_NOT_PERMITTED     not an active member / not own device     42501
--   E_XCHECK_TOO_MANY          more than 600 rows in one report          54000
--   E_XCHECK_THROTTLED         reported within 20 hours, no p_force      P0001
--   E_FLAGS_BAD_ARGUMENT       flags is not an object / bad value        22023
--   E_FLAGS_UNKNOWN_KEY        a key outside the allow-list              22023
--   E_FLAGS_NOT_PERMITTED      not an active member                      42501
--   E_FLAGS_NOT_ADMIN          set by a non owner/admin                  42501
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Preconditions (fail-closed): 0014 must be applied.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(x.obj, ', ') INTO missing
  FROM unnest(ARRAY['public.orgs', 'public.org_members', 'public.devices', 'public.artists',
                    'public.profiles', 'public.edition_heads', 'public.capture_leases',
                    'public.bundle_commits']) AS x(obj)
  WHERE to_regclass(x.obj) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0015 precondition failed: % is absent (apply 0014 first)', missing;
  END IF;

  SELECT string_agg(x.fn, ', ') INTO missing
  FROM unnest(ARRAY['sync_authz.is_active_member(uuid)',
                    'sync_authz.member_role(uuid)',
                    'sync_authz.is_org_admin(uuid)',
                    'sync_authz.can_see_artist(uuid,uuid)',
                    'sync_authz.capture_caller_device(uuid)',
                    'sync_authz.user_can_see_artist(uuid,uuid,uuid)',
                    'public.bundle_commit(uuid,uuid,uuid,text,text,jsonb)']) AS x(fn)
  WHERE to_regprocedure(x.fn) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '0015 precondition failed: % is absent (apply 0014 first)', missing;
  END IF;
END
$$;

-- ===========================================================================
-- 1. Tables
-- ===========================================================================

-- --- 1a. device_health ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_health (
  org_id             uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  device_id          uuid        NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  app_version        text        CHECK (app_version ~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$'),
  role               text        CHECK (role IN ('writer', 'reader', 'service_writer', 'none')),
  last_publish_ok_at timestamptz,
  last_receive_ok_at timestamptz,
  error_counts       jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(error_counts) = 'object'),
  shrink_blocks      integer     NOT NULL DEFAULT 0 CHECK (shrink_blocks >= 0),
  shrink_warnings    integer     NOT NULL DEFAULT 0 CHECK (shrink_warnings >= 0),
  verify_failures    integer     NOT NULL DEFAULT 0 CHECK (verify_failures >= 0),
  hold_kind          text        CHECK (hold_kind ~ '^[a-z][a-z0-9_]{0,39}$'),
  flags_seen_at      timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (org_id, device_id)
);

COMMENT ON TABLE public.device_health IS
  '0015: one health row per (org, device), written ONLY by public.device_health_report (own device, throttled 10 min unless a new shrink / verify / hold event). Counts, codes and enums only: no metric value, no free text (owner ruling 2026-10-27).';

-- --- 1b. client_errors ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_errors (
  org_id        uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  device_id     uuid        NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  code          text        NOT NULL CHECK (code ~ '^E_[A-Z0-9_]{1,60}$'),
  partition_key text        NOT NULL DEFAULT '',
  count         bigint      NOT NULL DEFAULT 1 CHECK (count >= 1),
  first_at      timestamptz NOT NULL DEFAULT pg_catalog.now(),
  last_at       timestamptz NOT NULL DEFAULT pg_catalog.now(),
  seq           bigint      CHECK (seq >= 0),
  PRIMARY KEY (org_id, device_id, code, partition_key)
);

CREATE INDEX IF NOT EXISTS client_errors_device_last_idx
  ON public.client_errors (org_id, device_id, last_at DESC);

COMMENT ON TABLE public.client_errors IS
  '0015: aggregated error codes, one row per (org, device, code, partition_key) (partition_key '''' = not partition-bound). Written ONLY by public.client_errors_report, which prunes each device to its newest 200 rows. No free text.';

-- --- 1c. diag_bundles -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.diag_bundles (
  id         uuid        PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  ord        bigint      GENERATED ALWAYS AS IDENTITY,
  org_id     uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  device_id  uuid        NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  body       jsonb       NOT NULL CHECK (pg_catalog.jsonb_typeof(body) = 'object'),
  size_bytes integer     NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT diag_bundles_body_cap CHECK (pg_catalog.octet_length(body::text) <= 524288)
);

CREATE INDEX IF NOT EXISTS diag_bundles_device_idx
  ON public.diag_bundles (org_id, device_id, created_at DESC, ord DESC);

COMMENT ON TABLE public.diag_bundles IS
  '0015: owner-gated diagnostic bundles (org flag diag_upload_allowed). Written ONLY by public.diag_bundle_put (own device, <= 524288 bytes, newest 5 kept per device); read ONLY by owner/admin through diag_bundle_list / diag_bundle_get. The client redacts the body.';

-- --- 1d. sync_counts --------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sync_counts (
  org_id        uuid        NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  device_id     uuid        NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  partition_key text        NOT NULL,
  role          text        NOT NULL CHECK (role IN ('writer', 'reader', 'service_writer')),
  seq           bigint      NOT NULL CHECK (seq >= 0),
  content_hash  text        CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  hold_at_apply text        CHECK (hold_at_apply ~ '^[0-9a-f]{64}$'),
  hold_now      text        CHECK (hold_now ~ '^[0-9a-f]{64}$'),
  counts        jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(counts) = 'object'),
  computed_at   timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (org_id, device_id, partition_key)
);

CREATE INDEX IF NOT EXISTS sync_counts_partition_idx
  ON public.sync_counts (org_id, partition_key);

COMMENT ON TABLE public.sync_counts IS
  '0015: per-partition row counts and content / hold hashes, one row per (org, device, partition). Written ONLY by public.sync_counts_report (a report replaces the device''s whole set; once per 20 h unless forced); compared by public.sync_crosscheck. Counts and hashes only, never values.';

-- --- 1e. org_sync_flags -----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_sync_flags (
  org_id     uuid        PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  flags      jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(flags) = 'object'),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

COMMENT ON TABLE public.org_sync_flags IS
  '0015: org-wide sync switches. Written ONLY by public.org_sync_flags_set (owner/admin, allow-listed keys); read by every active member through public.org_sync_flags_get.';

ALTER TABLE public.device_health  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_errors  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diag_bundles   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_counts    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_sync_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.device_health  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.client_errors  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.diag_bundles   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.sync_counts    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.org_sync_flags FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.diag_bundles_ord_seq FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 2. Helpers (internal; no client grant)
-- ===========================================================================

-- A typed error code.
CREATE OR REPLACE FUNCTION sync_authz.safety_code_ok(p_code text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(p_code ~ '^E_[A-Z0-9_]{1,60}$', false);
$$;

-- A partition key: 'org', 'artist:<uuid>' or 'artist:<uuid>:<service>'.
CREATE OR REPLACE FUNCTION sync_authz.safety_partition_ok(p_key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(p_key ~ '^(org|artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:(spotify|apple|amazon|pandora|pitches))?)$', false);
$$;

-- A lowercase sha256 hex digest.
CREATE OR REPLACE FUNCTION sync_authz.safety_hash_ok(p_hash text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT coalesce(p_hash ~ '^[0-9a-f]{64}$', false);
$$;

-- A JSON integer in [p_min, p_max], or NULL when it is anything else.
CREATE OR REPLACE FUNCTION sync_authz.safety_int(p_val jsonb, p_min bigint, p_max bigint)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  n numeric;
BEGIN
  IF p_val IS NULL OR pg_catalog.jsonb_typeof(p_val) <> 'number' THEN
    RETURN NULL;
  END IF;
  n := (p_val #>> '{}')::numeric;
  IF n <> pg_catalog.trunc(n) OR n < p_min OR n > p_max THEN
    RETURN NULL;
  END IF;
  RETURN n::bigint;
END
$$;

-- An ISO-8601 timestamp string, or NULL when it is anything else.
CREATE OR REPLACE FUNCTION sync_authz.safety_ts(p_val jsonb)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  s text;
BEGIN
  IF p_val IS NULL OR pg_catalog.jsonb_typeof(p_val) <> 'string' THEN
    RETURN NULL;
  END IF;
  s := p_val #>> '{}';
  IF s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?$' THEN
    RETURN NULL;
  END IF;
  RETURN s::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END
$$;

-- An org-scoped counter map: an object of at most p_max_keys keys, each
-- matching p_key_re, each value an integer in [0, p_max].
CREATE OR REPLACE FUNCTION sync_authz.safety_counter_map_ok(p_val jsonb, p_key_re text, p_max_keys integer, p_max bigint)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  r record;
  n integer := 0;
BEGIN
  IF p_val IS NULL OR pg_catalog.jsonb_typeof(p_val) <> 'object' THEN
    RETURN false;
  END IF;
  FOR r IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(p_val) AS e LOOP
    n := n + 1;
    IF n > p_max_keys OR r.key !~ p_key_re
       OR sync_authz.safety_int(r.value, 0, p_max) IS NULL THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$$;

-- The caller (auth.uid()) may see partition p_key of p_org_id: 'org' for
-- every active member, an artist partition by sync_authz.can_see_artist.
CREATE OR REPLACE FUNCTION sync_authz.safety_partition_visible(p_org_id uuid, p_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_key IS NULL OR p_key = '' OR p_key = 'org' THEN
    RETURN coalesce(sync_authz.is_active_member(p_org_id), false);
  END IF;
  IF NOT sync_authz.safety_partition_ok(p_key) THEN
    RETURN false;
  END IF;
  RETURN coalesce(sync_authz.can_see_artist(p_org_id, pg_catalog.substr(p_key, 8, 36)::uuid), false);
END
$$;

-- A named user may see partition p_key (for the cross-check's 'missing' readers).
CREATE OR REPLACE FUNCTION sync_authz.safety_user_sees_partition(p_org_id uuid, p_user_id uuid, p_key text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_key = 'org' THEN
    RETURN EXISTS (SELECT 1 FROM public.org_members m
                   WHERE m.org_id = p_org_id AND m.user_id = p_user_id
                     AND m.status = 'active' AND m.revoked_at IS NULL);
  END IF;
  IF NOT sync_authz.safety_partition_ok(p_key) THEN
    RETURN false;
  END IF;
  RETURN coalesce(sync_authz.user_can_see_artist(p_org_id, p_user_id, pg_catalog.substr(p_key, 8, 36)::uuid), false);
END
$$;

-- One reader's verdict against the writer report (see the header).
CREATE OR REPLACE FUNCTION sync_authz.safety_reader_verdict(
  p_w_seq bigint, p_w_hash text, p_w_counts jsonb,
  p_r_seq bigint, p_r_hash text, p_r_counts jsonb, p_r_hold_apply text, p_r_hold_now text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_w_seq IS NULL OR p_r_seq IS NULL THEN 'missing'
    WHEN p_r_seq <> p_w_seq THEN 'behind'
    WHEN p_r_counts IS NOT DISTINCT FROM p_w_counts AND p_r_hash IS NOT DISTINCT FROM p_w_hash THEN 'match'
    WHEN p_r_hold_apply IS DISTINCT FROM p_r_hold_now THEN 'local_change'
    WHEN p_r_counts IS DISTINCT FROM p_w_counts THEN 'count_drift'
    ELSE 'hash_drift'
  END;
$$;

-- Severity rank of a verdict (higher is worse).
CREATE OR REPLACE FUNCTION sync_authz.safety_verdict_rank(p_verdict text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_verdict
    WHEN 'count_drift' THEN 6 WHEN 'hash_drift' THEN 5 WHEN 'missing' THEN 4
    WHEN 'behind' THEN 3 WHEN 'local_change' THEN 2 WHEN 'match' THEN 1 ELSE 0
  END;
$$;

-- Is boolean flag p_key on for p_org_id?
CREATE OR REPLACE FUNCTION sync_authz.safety_flag_on(p_org_id uuid, p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce((SELECT f.flags -> p_key = 'true'::jsonb FROM public.org_sync_flags f WHERE f.org_id = p_org_id), false);
$$;

-- ===========================================================================
-- 3. RPCs
-- ===========================================================================

-- --- 3a. device_health_report ------------------------------------------------
CREATE OR REPLACE FUNCTION public.device_health_report(
  p_org_id uuid,
  p_install_id uuid,
  p_report jsonb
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
  v_device  uuid;
  v_old     public.device_health%ROWTYPE;
  v_found   boolean;
  v_key     text;
  v_app     text;
  v_role    text;
  v_pub     timestamptz;
  v_recv    timestamptz;
  v_seen    timestamptz;
  v_errors  jsonb;
  v_sb      bigint;
  v_sw      bigint;
  v_vf      bigint;
  v_hold    text;
  v_event   boolean := false;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'device_health_report refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_report IS NULL
     OR pg_catalog.jsonb_typeof(p_report) <> 'object' THEN
    RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- org, install and a report object are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'device_health_report refused: E_HEALTH_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.capture_caller_device(p_org_id);
  IF v_device IS NULL THEN
    RAISE EXCEPTION 'device_health_report refused: E_HEALTH_NOT_PERMITTED -- install % is not a live device of the caller in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(p_report) AS k LOOP
    IF v_key NOT IN ('app_version', 'role', 'last_publish_ok_at', 'last_receive_ok_at', 'error_counts',
                     'shrink_blocks', 'shrink_warnings', 'verify_failures', 'hold_kind', 'flags_seen_at') THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- unknown report key %', pg_catalog.left(v_key, 60)
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;

  SELECT h.* INTO v_old FROM public.device_health h
  WHERE h.org_id = p_org_id AND h.device_id = v_device
  FOR UPDATE;
  v_found := FOUND;

  -- Parse: an absent key keeps the stored value; a present key must be valid
  -- (JSON null clears the nullable fields).
  v_app := v_old.app_version;
  IF p_report ? 'app_version' THEN
    v_app := p_report ->> 'app_version';
    IF v_app IS NOT NULL AND v_app !~ '^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$' THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- app_version is malformed'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_role := v_old.role;
  IF p_report ? 'role' THEN
    v_role := p_report ->> 'role';
    IF v_role IS NOT NULL AND v_role NOT IN ('writer', 'reader', 'service_writer', 'none') THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- role is writer, reader, service_writer or none'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_pub := v_old.last_publish_ok_at;
  IF p_report ? 'last_publish_ok_at' THEN
    v_pub := sync_authz.safety_ts(p_report -> 'last_publish_ok_at');
    IF v_pub IS NULL AND pg_catalog.jsonb_typeof(p_report -> 'last_publish_ok_at') <> 'null' THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- last_publish_ok_at is not a timestamp'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_recv := v_old.last_receive_ok_at;
  IF p_report ? 'last_receive_ok_at' THEN
    v_recv := sync_authz.safety_ts(p_report -> 'last_receive_ok_at');
    IF v_recv IS NULL AND pg_catalog.jsonb_typeof(p_report -> 'last_receive_ok_at') <> 'null' THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- last_receive_ok_at is not a timestamp'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_seen := v_old.flags_seen_at;
  IF p_report ? 'flags_seen_at' THEN
    v_seen := sync_authz.safety_ts(p_report -> 'flags_seen_at');
    IF v_seen IS NULL AND pg_catalog.jsonb_typeof(p_report -> 'flags_seen_at') <> 'null' THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- flags_seen_at is not a timestamp'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_errors := coalesce(v_old.error_counts, '{}'::jsonb);
  IF p_report ? 'error_counts' THEN
    v_errors := p_report -> 'error_counts';
    IF NOT sync_authz.safety_counter_map_ok(v_errors, '^E_[A-Z0-9_]{1,60}$', 64, 1000000000) THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- error_counts is {E_CODE: integer >= 0}, at most 64 codes'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  v_sb := coalesce(v_old.shrink_blocks, 0);
  IF p_report ? 'shrink_blocks' THEN
    v_sb := sync_authz.safety_int(p_report -> 'shrink_blocks', 0, 1000000000);
  END IF;
  v_sw := coalesce(v_old.shrink_warnings, 0);
  IF p_report ? 'shrink_warnings' THEN
    v_sw := sync_authz.safety_int(p_report -> 'shrink_warnings', 0, 1000000000);
  END IF;
  v_vf := coalesce(v_old.verify_failures, 0);
  IF p_report ? 'verify_failures' THEN
    v_vf := sync_authz.safety_int(p_report -> 'verify_failures', 0, 1000000000);
  END IF;
  IF v_sb IS NULL OR v_sw IS NULL OR v_vf IS NULL THEN
    RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- shrink_blocks, shrink_warnings and verify_failures are integers >= 0'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_hold := v_old.hold_kind;
  IF p_report ? 'hold_kind' THEN
    v_hold := p_report ->> 'hold_kind';
    IF v_hold IS NOT NULL AND v_hold !~ '^[a-z][a-z0-9_]{0,39}$' THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_BAD_ARGUMENT -- hold_kind is a lowercase token'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  -- Throttle: one report per 10 minutes unless the server sees a new event.
  IF v_found THEN
    v_event := v_sb > v_old.shrink_blocks OR v_sw > v_old.shrink_warnings
            OR v_vf > v_old.verify_failures OR v_hold IS DISTINCT FROM v_old.hold_kind;
    IF NOT v_event AND v_old.updated_at > v_now - interval '10 minutes' THEN
      RAISE EXCEPTION 'device_health_report refused: E_HEALTH_THROTTLED -- next report after %', v_old.updated_at + interval '10 minutes';
    END IF;
  ELSE
    v_event := v_sb > 0 OR v_sw > 0 OR v_vf > 0 OR v_hold IS NOT NULL;
  END IF;

  INSERT INTO public.device_health AS h
    (org_id, device_id, app_version, role, last_publish_ok_at, last_receive_ok_at, error_counts,
     shrink_blocks, shrink_warnings, verify_failures, hold_kind, flags_seen_at, updated_at)
  VALUES (p_org_id, v_device, v_app, v_role, v_pub, v_recv, v_errors,
          v_sb::integer, v_sw::integer, v_vf::integer, v_hold, v_seen, v_now)
  ON CONFLICT (org_id, device_id) DO UPDATE SET
    app_version = EXCLUDED.app_version, role = EXCLUDED.role,
    last_publish_ok_at = EXCLUDED.last_publish_ok_at, last_receive_ok_at = EXCLUDED.last_receive_ok_at,
    error_counts = EXCLUDED.error_counts, shrink_blocks = EXCLUDED.shrink_blocks,
    shrink_warnings = EXCLUDED.shrink_warnings, verify_failures = EXCLUDED.verify_failures,
    hold_kind = EXCLUDED.hold_kind, flags_seen_at = EXCLUDED.flags_seen_at, updated_at = EXCLUDED.updated_at;

  RETURN pg_catalog.jsonb_build_object(
    'device_id', v_device,
    'updated_at', v_now,
    'event', v_event,
    'next_report_after', v_now + interval '10 minutes',
    'server_now', v_now);
END
$$;

COMMENT ON FUNCTION public.device_health_report(uuid, uuid, jsonb) IS
  '0015: upsert the caller''s own device health row. Allow-listed keys only (E_HEALTH_BAD_ARGUMENT); absent keys keep the stored value. Throttled to one report per 10 minutes (E_HEALTH_THROTTLED) unless shrink / verify counters rose or hold_kind changed.';

-- --- 3b. device_health_list ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.device_health_list(p_org_id uuid)
RETURNS TABLE (
  device_id          uuid,
  device_label       text,
  member_name        text,
  is_me              boolean,
  app_version        text,
  role               text,
  last_publish_ok_at timestamptz,
  last_receive_ok_at timestamptz,
  error_counts       jsonb,
  shrink_blocks      integer,
  shrink_warnings    integer,
  verify_failures    integer,
  hold_kind          text,
  flags_seen_at      timestamptz,
  updated_at         timestamptz,
  server_now         timestamptz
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
    RAISE EXCEPTION 'device_health_list refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'device_health_list refused: E_HEALTH_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'device_health_list refused: E_HEALTH_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT h.device_id, d.device_label, p.display_name, (d.user_id = v_uid),
         h.app_version, h.role, h.last_publish_ok_at, h.last_receive_ok_at, h.error_counts,
         h.shrink_blocks, h.shrink_warnings, h.verify_failures, h.hold_kind, h.flags_seen_at,
         h.updated_at, pg_catalog.now()
  FROM public.device_health h
  JOIN public.devices d ON d.id = h.device_id AND d.org_id = h.org_id AND d.revoked_at IS NULL
  LEFT JOIN public.profiles p ON p.user_id = d.user_id
  WHERE h.org_id = p_org_id
  ORDER BY h.updated_at DESC, h.device_id;
END
$$;

COMMENT ON FUNCTION public.device_health_list(uuid) IS
  '0015: every live device''s health row, for any active member. No install id, no public key.';

-- --- 3c. client_errors_report --------------------------------------------------
CREATE OR REPLACE FUNCTION public.client_errors_report(
  p_org_id uuid,
  p_install_id uuid,
  p_errors jsonb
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
  v_e      jsonb;
  v_key    text;
  v_code   text;
  v_part   text;
  v_count  bigint;
  v_seq    bigint;
  v_n      integer := 0;
  v_pruned integer := 0;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'client_errors_report refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_errors IS NULL
     OR pg_catalog.jsonb_typeof(p_errors) <> 'array'
     OR pg_catalog.jsonb_array_length(p_errors) < 1 OR pg_catalog.jsonb_array_length(p_errors) > 50 THEN
    RAISE EXCEPTION 'client_errors_report refused: E_HEALTH_BAD_ARGUMENT -- org, install and an array of 1..50 errors are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'client_errors_report refused: E_HEALTH_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.capture_caller_device(p_org_id);
  IF v_device IS NULL THEN
    RAISE EXCEPTION 'client_errors_report refused: E_HEALTH_NOT_PERMITTED -- install % is not a live device of the caller in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Validate every entry before writing any.
  FOR v_e IN SELECT x FROM pg_catalog.jsonb_array_elements(p_errors) AS x LOOP
    IF pg_catalog.jsonb_typeof(v_e) <> 'object' THEN
      RAISE EXCEPTION 'client_errors_report refused: E_HEALTH_BAD_ARGUMENT -- each error is an object'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(v_e) AS k LOOP
      IF v_key NOT IN ('code', 'partition_key', 'count', 'seq') THEN
        RAISE EXCEPTION 'client_errors_report refused: E_HEALTH_BAD_ARGUMENT -- unknown error key %', pg_catalog.left(v_key, 60)
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    END LOOP;
    IF NOT sync_authz.safety_code_ok(v_e ->> 'code')
       OR (coalesce(v_e ->> 'partition_key', '') <> '' AND NOT sync_authz.safety_partition_ok(v_e ->> 'partition_key'))
       OR (v_e ? 'count' AND sync_authz.safety_int(v_e -> 'count', 1, 1000000) IS NULL)
       OR (v_e ? 'seq' AND pg_catalog.jsonb_typeof(v_e -> 'seq') <> 'null'
           AND sync_authz.safety_int(v_e -> 'seq', 0, 1000000000000000) IS NULL) THEN
      RAISE EXCEPTION 'client_errors_report refused: E_HEALTH_BAD_ARGUMENT -- code ^E_[A-Z0-9_]{1,60}$, partition_key org | artist:<uuid>[:<service>], count 1..1000000, seq >= 0'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;

  FOR v_e IN SELECT x FROM pg_catalog.jsonb_array_elements(p_errors) AS x LOOP
    v_code := v_e ->> 'code';
    v_part := coalesce(v_e ->> 'partition_key', '');
    v_count := coalesce(sync_authz.safety_int(v_e -> 'count', 1, 1000000), 1);
    v_seq := sync_authz.safety_int(v_e -> 'seq', 0, 1000000000000000);
    INSERT INTO public.client_errors AS c (org_id, device_id, code, partition_key, count, first_at, last_at, seq)
    VALUES (p_org_id, v_device, v_code, v_part, v_count, v_now, v_now, v_seq)
    ON CONFLICT (org_id, device_id, code, partition_key) DO UPDATE SET
      count = LEAST(c.count + EXCLUDED.count, 9000000000000000000),
      last_at = EXCLUDED.last_at,
      seq = coalesce(EXCLUDED.seq, c.seq);
    v_n := v_n + 1;
  END LOOP;

  -- Keep the newest 200 rows of this device.
  WITH keep AS (
    SELECT c.code, c.partition_key FROM public.client_errors c
    WHERE c.org_id = p_org_id AND c.device_id = v_device
    ORDER BY c.last_at DESC, c.count DESC, c.code, c.partition_key
    LIMIT 200
  ), gone AS (
    DELETE FROM public.client_errors c
    WHERE c.org_id = p_org_id AND c.device_id = v_device
      AND NOT EXISTS (SELECT 1 FROM keep k WHERE k.code = c.code AND k.partition_key = c.partition_key)
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_pruned FROM gone;

  RETURN pg_catalog.jsonb_build_object('device_id', v_device, 'accepted', v_n, 'pruned', v_pruned, 'server_now', v_now);
END
$$;

COMMENT ON FUNCTION public.client_errors_report(uuid, uuid, jsonb) IS
  '0015: add 1..50 aggregated error codes for the caller''s own device ({code, partition_key?, count?, seq?}); keeps the newest 200 rows per device.';

-- --- 3d. client_errors_list ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.client_errors_list(p_org_id uuid)
RETURNS TABLE (
  device_id     uuid,
  device_label  text,
  is_me         boolean,
  code          text,
  partition_key text,
  count         bigint,
  first_at      timestamptz,
  last_at       timestamptz,
  seq           bigint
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
    RAISE EXCEPTION 'client_errors_list refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'client_errors_list refused: E_HEALTH_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'client_errors_list refused: E_HEALTH_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT c.device_id, d.device_label, (d.user_id = v_uid), c.code, c.partition_key, c.count,
         c.first_at, c.last_at, c.seq
  FROM public.client_errors c
  JOIN public.devices d ON d.id = c.device_id AND d.org_id = c.org_id AND d.revoked_at IS NULL
  WHERE c.org_id = p_org_id
    AND sync_authz.safety_partition_visible(p_org_id, c.partition_key)
  ORDER BY c.last_at DESC, c.device_id, c.code, c.partition_key;
END
$$;

COMMENT ON FUNCTION public.client_errors_list(uuid) IS
  '0015: aggregated error codes of every live device, for any active member; artist partitions the caller cannot see are left out.';

-- --- 3e. diag_bundle_put -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.diag_bundle_put(
  p_org_id uuid,
  p_install_id uuid,
  p_body jsonb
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
  v_size   integer;
  v_id     uuid;
  v_pruned integer := 0;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'diag_bundle_put refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_body IS NULL
     OR pg_catalog.jsonb_typeof(p_body) <> 'object' THEN
    RAISE EXCEPTION 'diag_bundle_put refused: E_DIAG_BAD_ARGUMENT -- org, install and a body object are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'diag_bundle_put refused: E_DIAG_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.capture_caller_device(p_org_id);
  IF v_device IS NULL THEN
    RAISE EXCEPTION 'diag_bundle_put refused: E_DIAG_NOT_PERMITTED -- install % is not a live device of the caller in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT sync_authz.safety_flag_on(p_org_id, 'diag_upload_allowed') THEN
    RAISE EXCEPTION 'diag_bundle_put refused: E_DIAG_NOT_ALLOWED -- the owner has not allowed diagnostic uploads for org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_size := pg_catalog.octet_length(p_body::text);
  IF v_size > 524288 THEN
    RAISE EXCEPTION 'diag_bundle_put refused: E_DIAG_TOO_LARGE -- body is % bytes, the cap is 524288', v_size
      USING ERRCODE = 'program_limit_exceeded';
  END IF;

  INSERT INTO public.diag_bundles (org_id, device_id, body, size_bytes, created_at)
  VALUES (p_org_id, v_device, p_body, v_size, v_now)
  RETURNING id INTO v_id;

  -- Keep the newest 5 bundles of this device.
  WITH keep AS (
    SELECT b.id FROM public.diag_bundles b
    WHERE b.org_id = p_org_id AND b.device_id = v_device
    ORDER BY b.created_at DESC, b.ord DESC
    LIMIT 5
  ), gone AS (
    DELETE FROM public.diag_bundles b
    WHERE b.org_id = p_org_id AND b.device_id = v_device
      AND b.id NOT IN (SELECT k.id FROM keep k)
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_pruned FROM gone;

  RETURN pg_catalog.jsonb_build_object('id', v_id, 'device_id', v_device, 'size_bytes', v_size,
                                       'created_at', v_now, 'pruned', v_pruned);
END
$$;

COMMENT ON FUNCTION public.diag_bundle_put(uuid, uuid, jsonb) IS
  '0015: store one diagnostic bundle for the caller''s own device. Refused unless the org flag diag_upload_allowed is true (E_DIAG_NOT_ALLOWED); <= 524288 bytes (E_DIAG_TOO_LARGE); keeps the newest 5 per device.';

-- --- 3f. diag_bundle_list / diag_bundle_get (owner/admin) ------------------------
CREATE OR REPLACE FUNCTION public.diag_bundle_list(p_org_id uuid)
RETURNS TABLE (
  id           uuid,
  device_id    uuid,
  device_label text,
  member_name  text,
  size_bytes   integer,
  created_at   timestamptz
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
    RAISE EXCEPTION 'diag_bundle_list refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'diag_bundle_list refused: E_DIAG_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_org_admin(p_org_id), false) THEN
    RAISE EXCEPTION 'diag_bundle_list refused: E_DIAG_NOT_ADMIN -- only an owner or admin of org % may read diagnostic bundles', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT b.id, b.device_id, d.device_label, p.display_name, b.size_bytes, b.created_at
  FROM public.diag_bundles b
  LEFT JOIN public.devices d ON d.id = b.device_id
  LEFT JOIN public.profiles p ON p.user_id = d.user_id
  WHERE b.org_id = p_org_id
  ORDER BY b.created_at DESC, b.ord DESC;
END
$$;

CREATE OR REPLACE FUNCTION public.diag_bundle_get(p_org_id uuid, p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_row public.diag_bundles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'diag_bundle_get refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_id IS NULL THEN
    RAISE EXCEPTION 'diag_bundle_get refused: E_DIAG_BAD_ARGUMENT -- p_org_id and p_id are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_org_admin(p_org_id), false) THEN
    RAISE EXCEPTION 'diag_bundle_get refused: E_DIAG_NOT_ADMIN -- only an owner or admin of org % may read diagnostic bundles', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b.* INTO v_row FROM public.diag_bundles b WHERE b.org_id = p_org_id AND b.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'diag_bundle_get refused: E_DIAG_NOT_FOUND -- no bundle % in org %', p_id, p_org_id
      USING ERRCODE = 'no_data_found';
  END IF;
  RETURN pg_catalog.jsonb_build_object('id', v_row.id, 'device_id', v_row.device_id, 'size_bytes', v_row.size_bytes,
                                       'created_at', v_row.created_at, 'body', v_row.body);
END
$$;

COMMENT ON FUNCTION public.diag_bundle_list(uuid) IS
  '0015: the org''s diagnostic bundles (no body), owner/admin only (E_DIAG_NOT_ADMIN).';
COMMENT ON FUNCTION public.diag_bundle_get(uuid, uuid) IS
  '0015: one diagnostic bundle with its body, owner/admin only (E_DIAG_NOT_ADMIN / E_DIAG_NOT_FOUND).';

-- --- 3g. sync_counts_report ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_counts_report(
  p_org_id uuid,
  p_install_id uuid,
  p_rows jsonb,
  p_force boolean DEFAULT false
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
  v_device  uuid;
  v_last    timestamptz;
  v_e       jsonb;
  v_key     text;
  v_n       integer;
  v_removed integer := 0;
BEGIN
  IF p_install_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.install_id', p_install_id::text, true);
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_install_id IS NULL OR p_rows IS NULL
     OR pg_catalog.jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_BAD_ARGUMENT -- org, install and an array of rows are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_device := sync_authz.capture_caller_device(p_org_id);
  IF v_device IS NULL THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_NOT_PERMITTED -- install % is not a live device of the caller in org %', p_install_id, p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF pg_catalog.jsonb_array_length(p_rows) > 600 THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_TOO_MANY -- % rows, the cap is 600', pg_catalog.jsonb_array_length(p_rows)
      USING ERRCODE = 'program_limit_exceeded';
  END IF;

  FOR v_e IN SELECT x FROM pg_catalog.jsonb_array_elements(p_rows) AS x LOOP
    IF pg_catalog.jsonb_typeof(v_e) <> 'object' THEN
      RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_BAD_ARGUMENT -- each row is an object'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(v_e) AS k LOOP
      IF v_key NOT IN ('partition_key', 'role', 'seq', 'content_hash', 'hold_at_apply', 'hold_now', 'counts') THEN
        RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_BAD_ARGUMENT -- unknown row key %', pg_catalog.left(v_key, 60)
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    END LOOP;
    IF NOT sync_authz.safety_partition_ok(v_e ->> 'partition_key')
       OR coalesce(v_e ->> 'role', '') NOT IN ('writer', 'reader', 'service_writer')
       OR sync_authz.safety_int(v_e -> 'seq', 0, 1000000000000000) IS NULL
       OR (v_e ->> 'content_hash' IS NOT NULL AND NOT sync_authz.safety_hash_ok(v_e ->> 'content_hash'))
       OR (v_e ->> 'hold_at_apply' IS NOT NULL AND NOT sync_authz.safety_hash_ok(v_e ->> 'hold_at_apply'))
       OR (v_e ->> 'hold_now' IS NOT NULL AND NOT sync_authz.safety_hash_ok(v_e ->> 'hold_now'))
       OR NOT sync_authz.safety_counter_map_ok(coalesce(v_e -> 'counts', '{}'::jsonb), '^[a-z][a-z0-9_]{0,62}$', 64, 1000000000000) THEN
      RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_BAD_ARGUMENT -- row % is malformed (partition_key, role writer|reader|service_writer, seq >= 0, sha256 hex hashes, counts {table: integer})',
        pg_catalog.left(coalesce(v_e ->> 'partition_key', '?'), 60)
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  SELECT count(*)::integer INTO v_n FROM (
    SELECT x ->> 'partition_key' FROM pg_catalog.jsonb_array_elements(p_rows) AS x
    GROUP BY 1 HAVING count(*) > 1) AS dup;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_BAD_ARGUMENT -- a partition_key appears twice'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Throttle: once per 20 hours per device unless forced.
  SELECT max(c.computed_at) INTO v_last FROM public.sync_counts c
  WHERE c.org_id = p_org_id AND c.device_id = v_device;
  IF NOT coalesce(p_force, false) AND v_last IS NOT NULL AND v_last > v_now - interval '20 hours' THEN
    RAISE EXCEPTION 'sync_counts_report refused: E_XCHECK_THROTTLED -- next report after %', v_last + interval '20 hours';
  END IF;

  -- A report is the device's whole set.
  WITH gone AS (
    DELETE FROM public.sync_counts c
    WHERE c.org_id = p_org_id AND c.device_id = v_device
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_rows) AS x
                      WHERE x ->> 'partition_key' = c.partition_key)
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_removed FROM gone;

  INSERT INTO public.sync_counts AS c
    (org_id, device_id, partition_key, role, seq, content_hash, hold_at_apply, hold_now, counts, computed_at)
  SELECT p_org_id, v_device, x ->> 'partition_key', x ->> 'role',
         sync_authz.safety_int(x -> 'seq', 0, 1000000000000000),
         x ->> 'content_hash', x ->> 'hold_at_apply', x ->> 'hold_now',
         coalesce(x -> 'counts', '{}'::jsonb), v_now
  FROM pg_catalog.jsonb_array_elements(p_rows) AS x
  ON CONFLICT (org_id, device_id, partition_key) DO UPDATE SET
    role = EXCLUDED.role, seq = EXCLUDED.seq, content_hash = EXCLUDED.content_hash,
    hold_at_apply = EXCLUDED.hold_at_apply, hold_now = EXCLUDED.hold_now,
    counts = EXCLUDED.counts, computed_at = EXCLUDED.computed_at;

  RETURN pg_catalog.jsonb_build_object('device_id', v_device, 'accepted', pg_catalog.jsonb_array_length(p_rows),
                                       'removed', v_removed, 'computed_at', v_now,
                                       'next_report_after', v_now + interval '20 hours');
END
$$;

COMMENT ON FUNCTION public.sync_counts_report(uuid, uuid, jsonb, boolean) IS
  '0015: replace the caller''s own device''s per-partition counts / hashes (<= 600 rows, E_XCHECK_TOO_MANY). Once per 20 hours (E_XCHECK_THROTTLED) unless p_force.';

-- --- 3h. sync_crosscheck -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_crosscheck(p_org_id uuid)
RETURNS TABLE (
  partition_key text,
  verdict       text,
  writer        jsonb,
  readers       jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid   uuid := (SELECT auth.uid());
  v_part  text;
  v_w     record;
  v_has_w boolean;
  v_head  bigint;
  v_rd    jsonb;
  v_miss  jsonb;
  v_worst text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sync_crosscheck refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'sync_crosscheck refused: E_XCHECK_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'sync_crosscheck refused: E_XCHECK_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR v_part IN
    SELECT q.pk FROM (
      SELECT c.partition_key AS pk FROM public.sync_counts c
      JOIN public.devices d ON d.id = c.device_id AND d.revoked_at IS NULL
      WHERE c.org_id = p_org_id
      UNION
      SELECT h.partition_key FROM public.edition_heads h WHERE h.org_id = p_org_id
    ) AS q
    WHERE sync_authz.safety_partition_visible(p_org_id, q.pk)
    ORDER BY q.pk
  LOOP
    SELECT h.seq INTO v_head FROM public.edition_heads h
    WHERE h.org_id = p_org_id AND h.partition_key = v_part;
    IF NOT FOUND THEN v_head := NULL; END IF;

    SELECT c.device_id, d.device_label, c.role, c.seq, c.content_hash, c.counts, c.computed_at
    INTO v_w
    FROM public.sync_counts c
    JOIN public.devices d ON d.id = c.device_id AND d.revoked_at IS NULL
    WHERE c.org_id = p_org_id AND c.partition_key = v_part AND c.role IN ('writer', 'service_writer')
    ORDER BY CASE WHEN c.role = 'writer' AND d.evidence_writer_at IS NOT NULL THEN 0 ELSE 1 END,
             c.seq DESC, c.computed_at DESC, c.device_id
    LIMIT 1;
    v_has_w := FOUND;

    -- Readers that reported this partition.
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'device_id', r.device_id, 'device_label', r.device_label, 'seq', r.seq,
             'counts', r.counts, 'computed_at', r.computed_at, 'verdict', r.verdict)
             ORDER BY r.device_id), '[]'::jsonb)
    INTO v_rd
    FROM (
      SELECT c.device_id, d.device_label, c.seq, c.counts, c.computed_at,
             sync_authz.safety_reader_verdict(
               CASE WHEN v_has_w THEN v_w.seq END, CASE WHEN v_has_w THEN v_w.content_hash END,
               CASE WHEN v_has_w THEN v_w.counts END,
               c.seq, c.content_hash, c.counts, c.hold_at_apply, c.hold_now) AS verdict
      FROM public.sync_counts c
      JOIN public.devices d ON d.id = c.device_id AND d.revoked_at IS NULL
      WHERE c.org_id = p_org_id AND c.partition_key = v_part AND c.role = 'reader'
        AND (NOT v_has_w OR c.device_id <> v_w.device_id)
    ) AS r;

    -- Reporting reader devices that can see the partition but have no row for it.
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'device_id', d.id, 'device_label', d.device_label, 'seq', NULL,
             'counts', NULL, 'computed_at', NULL, 'verdict', 'missing') ORDER BY d.id), '[]'::jsonb)
    INTO v_miss
    FROM public.devices d
    WHERE d.org_id = p_org_id AND d.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM public.sync_counts c
                  WHERE c.org_id = p_org_id AND c.device_id = d.id AND c.role = 'reader')
      AND NOT EXISTS (SELECT 1 FROM public.sync_counts c
                      WHERE c.org_id = p_org_id AND c.device_id = d.id AND c.partition_key = v_part)
      AND sync_authz.safety_user_sees_partition(p_org_id, d.user_id, v_part);

    v_rd := v_rd || v_miss;

    IF NOT v_has_w THEN
      v_worst := 'missing';
    ELSE
      SELECT e ->> 'verdict' INTO v_worst
      FROM pg_catalog.jsonb_array_elements(v_rd) AS e
      ORDER BY sync_authz.safety_verdict_rank(e ->> 'verdict') DESC
      LIMIT 1;
      v_worst := coalesce(v_worst, 'match');
    END IF;

    partition_key := v_part;
    verdict := v_worst;
    writer := CASE WHEN v_has_w THEN pg_catalog.jsonb_build_object(
                'device_id', v_w.device_id, 'device_label', v_w.device_label, 'role', v_w.role,
                'seq', v_w.seq, 'head_seq', v_head, 'content_hash', v_w.content_hash,
                'counts', v_w.counts, 'computed_at', v_w.computed_at) END;
    readers := v_rd;
    RETURN NEXT;
  END LOOP;
END
$$;

COMMENT ON FUNCTION public.sync_crosscheck(uuid) IS
  '0015: per visible partition, compare every reader report with the writer report: match | behind | count_drift | hash_drift | local_change | missing (rules in the 0015 header). Any active member.';

-- --- 3i. org_sync_flags_get / org_sync_flags_set --------------------------------
CREATE OR REPLACE FUNCTION public.org_sync_flags_get(p_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_row public.org_sync_flags%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'org_sync_flags_get refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'org_sync_flags_get refused: E_FLAGS_BAD_ARGUMENT -- p_org_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'org_sync_flags_get refused: E_FLAGS_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT f.* INTO v_row FROM public.org_sync_flags f WHERE f.org_id = p_org_id;
  RETURN pg_catalog.jsonb_build_object('org_id', p_org_id, 'flags', coalesce(v_row.flags, '{}'::jsonb),
                                       'updated_at', v_row.updated_at, 'server_now', pg_catalog.now());
END
$$;

CREATE OR REPLACE FUNCTION public.org_sync_flags_set(p_org_id uuid, p_flags jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid  uuid := (SELECT auth.uid());
  v_now  timestamptz := pg_catalog.now();
  v_new  jsonb;
  r      record;
  v_rk   text;
  v_id   jsonb;
  v_n    integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'org_sync_flags_set refused: E_IDENTITY_NO_SESSION -- no authenticated user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_org_id IS NULL OR p_flags IS NULL OR pg_catalog.jsonb_typeof(p_flags) <> 'object' THEN
    RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- org and a flags object are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(sync_authz.is_active_member(p_org_id), false) THEN
    RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_NOT_PERMITTED -- caller is not an active member of org %', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT coalesce(sync_authz.is_org_admin(p_org_id), false) THEN
    RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_NOT_ADMIN -- only an owner or admin of org % may change sync flags', p_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT f.flags INTO v_new FROM public.org_sync_flags f WHERE f.org_id = p_org_id FOR UPDATE;
  v_new := coalesce(v_new, '{}'::jsonb);

  FOR r IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(p_flags) AS e ORDER BY e.key LOOP
    IF r.key NOT IN ('publish_paused', 'receive_paused', 'service_capture_paused', 'auto_update_paused',
                     'diag_upload_allowed', 'verify_mode', 'shrink_mode', 'min_app_version', 'ring') THEN
      RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_UNKNOWN_KEY -- % is not a sync flag', pg_catalog.left(r.key, 60)
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF pg_catalog.jsonb_typeof(r.value) = 'null' THEN
      v_new := v_new - r.key;
      CONTINUE;
    END IF;
    IF r.key IN ('publish_paused', 'receive_paused', 'service_capture_paused', 'auto_update_paused', 'diag_upload_allowed') THEN
      IF pg_catalog.jsonb_typeof(r.value) <> 'boolean' THEN
        RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- % is true or false', r.key
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    ELSIF r.key IN ('verify_mode', 'shrink_mode') THEN
      IF pg_catalog.jsonb_typeof(r.value) <> 'string' OR (r.value #>> '{}') NOT IN ('enforce', 'warn') THEN
        RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- % is enforce or warn', r.key
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    ELSIF r.key = 'min_app_version' THEN
      IF pg_catalog.jsonb_typeof(r.value) <> 'string' OR (r.value #>> '{}') !~ '^[0-9]{1,4}(\.[0-9]{1,4}){0,3}$' THEN
        RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- min_app_version is a dotted version such as 1.8.2'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    ELSE -- ring
      IF pg_catalog.jsonb_typeof(r.value) <> 'object' THEN
        RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- ring is an object {early_device_ids, hold_hours}'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      FOR v_rk IN SELECT k FROM pg_catalog.jsonb_object_keys(r.value) AS k LOOP
        IF v_rk NOT IN ('early_device_ids', 'hold_hours') THEN
          RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_UNKNOWN_KEY -- ring.% is not a sync flag', pg_catalog.left(v_rk, 60)
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
      END LOOP;
      IF r.value ? 'hold_hours' AND sync_authz.safety_int(r.value -> 'hold_hours', 0, 720) IS NULL THEN
        RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- ring.hold_hours is an integer 0..720'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      IF r.value ? 'early_device_ids' THEN
        IF pg_catalog.jsonb_typeof(r.value -> 'early_device_ids') <> 'array'
           OR pg_catalog.jsonb_array_length(r.value -> 'early_device_ids') > 50 THEN
          RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- ring.early_device_ids is an array of at most 50 device ids'
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
        FOR v_id IN SELECT x FROM pg_catalog.jsonb_array_elements(r.value -> 'early_device_ids') AS x LOOP
          IF pg_catalog.jsonb_typeof(v_id) <> 'string'
             OR (v_id #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             OR NOT EXISTS (SELECT 1 FROM public.devices d
                            WHERE d.org_id = p_org_id AND d.id = (v_id #>> '{}')::uuid AND d.revoked_at IS NULL) THEN
            RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- ring.early_device_ids holds something that is not a live device of org %', p_org_id
              USING ERRCODE = 'invalid_parameter_value';
          END IF;
        END LOOP;
        SELECT count(*)::integer INTO v_n FROM (
          SELECT x #>> '{}' FROM pg_catalog.jsonb_array_elements(r.value -> 'early_device_ids') AS x
          GROUP BY 1 HAVING count(*) > 1) AS dup;
        IF v_n > 0 THEN
          RAISE EXCEPTION 'org_sync_flags_set refused: E_FLAGS_BAD_ARGUMENT -- ring.early_device_ids repeats a device'
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
      END IF;
    END IF;
    v_new := pg_catalog.jsonb_set(v_new, ARRAY[r.key], r.value, true);
  END LOOP;

  INSERT INTO public.org_sync_flags AS f (org_id, flags, updated_by, updated_at)
  VALUES (p_org_id, v_new, v_uid, v_now)
  ON CONFLICT (org_id) DO UPDATE SET flags = EXCLUDED.flags, updated_by = EXCLUDED.updated_by,
                                     updated_at = EXCLUDED.updated_at;

  RETURN pg_catalog.jsonb_build_object('org_id', p_org_id, 'flags', v_new, 'updated_at', v_now, 'server_now', v_now);
END
$$;

COMMENT ON FUNCTION public.org_sync_flags_get(uuid) IS
  '0015: the org''s sync flags ({} when never set), any active member.';
COMMENT ON FUNCTION public.org_sync_flags_set(uuid, jsonb) IS
  '0015: patch the org''s sync flags (JSON null removes a key), owner/admin only (E_FLAGS_NOT_ADMIN). Allow-listed keys and values only (E_FLAGS_UNKNOWN_KEY / E_FLAGS_BAD_ARGUMENT).';

-- ===========================================================================
-- 4. Grants (REVOKE ... CASCADE then GRANT, the 0004/0006 closure)
-- ===========================================================================
REVOKE ALL ON FUNCTION sync_authz.safety_code_ok(text)                                FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_partition_ok(text)                           FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_hash_ok(text)                                FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_int(jsonb, bigint, bigint)                   FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_ts(jsonb)                                    FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_counter_map_ok(jsonb, text, integer, bigint) FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_partition_visible(uuid, text)                FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_user_sees_partition(uuid, uuid, text)        FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_reader_verdict(bigint, text, jsonb, bigint, text, jsonb, text, text)
  FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_verdict_rank(text)                           FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION sync_authz.safety_flag_on(uuid, text)                          FROM PUBLIC, anon, authenticated CASCADE;

REVOKE ALL ON FUNCTION public.device_health_report(uuid, uuid, jsonb)        FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.device_health_list(uuid)                       FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.client_errors_report(uuid, uuid, jsonb)        FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.client_errors_list(uuid)                       FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.diag_bundle_put(uuid, uuid, jsonb)             FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.diag_bundle_list(uuid)                         FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.diag_bundle_get(uuid, uuid)                    FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.sync_counts_report(uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.sync_crosscheck(uuid)                          FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.org_sync_flags_get(uuid)                       FROM PUBLIC, anon, authenticated CASCADE;
REVOKE ALL ON FUNCTION public.org_sync_flags_set(uuid, jsonb)                FROM PUBLIC, anon, authenticated CASCADE;
GRANT EXECUTE ON FUNCTION public.device_health_report(uuid, uuid, jsonb)        TO authenticated;
GRANT EXECUTE ON FUNCTION public.device_health_list(uuid)                       TO authenticated;
GRANT EXECUTE ON FUNCTION public.client_errors_report(uuid, uuid, jsonb)        TO authenticated;
GRANT EXECUTE ON FUNCTION public.client_errors_list(uuid)                       TO authenticated;
GRANT EXECUTE ON FUNCTION public.diag_bundle_put(uuid, uuid, jsonb)             TO authenticated;
GRANT EXECUTE ON FUNCTION public.diag_bundle_list(uuid)                         TO authenticated;
GRANT EXECUTE ON FUNCTION public.diag_bundle_get(uuid, uuid)                    TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_counts_report(uuid, uuid, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_crosscheck(uuid)                          TO authenticated;
GRANT EXECUTE ON FUNCTION public.org_sync_flags_get(uuid)                       TO authenticated;
GRANT EXECUTE ON FUNCTION public.org_sync_flags_set(uuid, jsonb)                TO authenticated;

-- ===========================================================================
-- 5. Fail-closed shape assertions
-- ===========================================================================
DO $$
DECLARE
  f text;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['device_health', 'client_errors', 'diag_bundles', 'sync_counts', 'org_sync_flags'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                   WHERE c.oid = ('public.' || t)::regclass AND c.relrowsecurity) THEN
      RAISE EXCEPTION '0015 assertion failed: RLS must be enabled on public.%', t;
    END IF;
    IF has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION '0015 assertion failed: clients must hold no privilege on public.%', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t) THEN
      RAISE EXCEPTION '0015 assertion failed: public.% must carry no RLS policy (RPC-only access)', t;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public.device_health_report(uuid,uuid,jsonb)',
    'public.device_health_list(uuid)',
    'public.client_errors_report(uuid,uuid,jsonb)',
    'public.client_errors_list(uuid)',
    'public.diag_bundle_put(uuid,uuid,jsonb)',
    'public.diag_bundle_list(uuid)',
    'public.diag_bundle_get(uuid,uuid)',
    'public.sync_counts_report(uuid,uuid,jsonb,boolean)',
    'public.sync_crosscheck(uuid)',
    'public.org_sync_flags_get(uuid)',
    'public.org_sync_flags_set(uuid,jsonb)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure(f) AND p.prosecdef
        AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION '0015 assertion failed: % must be SECURITY DEFINER with search_path pinned to empty', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0015 assertion failed: % must be executable by authenticated and not by anon', f;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'sync_authz.safety_partition_visible(uuid,text)',
    'sync_authz.safety_user_sees_partition(uuid,uuid,text)',
    'sync_authz.safety_flag_on(uuid,text)',
    'sync_authz.safety_counter_map_ok(jsonb,text,integer,bigint)',
    'sync_authz.safety_reader_verdict(bigint,text,jsonb,bigint,text,jsonb,text,text)'
  ] LOOP
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '0015 assertion failed: internal helper % must not be executable by clients', f;
    END IF;
  END LOOP;
END
$$;
