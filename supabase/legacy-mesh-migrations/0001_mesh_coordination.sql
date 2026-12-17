-- Fanmetrics Team & Devices relay coordination schema.
--
-- Supabase stores coordination metadata only: org membership, device roster,
-- encrypted blob manifests, ACKs, HMAC'd freshness/lock identifiers, and
-- heartbeat rows. Analytics payloads live in encrypted Storage objects; raw
-- platform handles and plaintext analytics values must never be inserted here.

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

INSERT INTO storage.buckets (id, name, public)
VALUES ('mesh', 'mesh', false)
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE TABLE public.orgs (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  name text NOT NULL,
  owner_uid uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  key_epoch integer NOT NULL DEFAULT 1,
  conn_hmac_salt text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.org_members (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'peer' CHECK (role IN ('owner', 'peer')),
  sealed_dek text NOT NULL,
  sealed_epoch integer NOT NULL,
  member_pubkey text NOT NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE public.org_peers (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_label text NOT NULL,
  app_version text,
  last_seen_at timestamptz,
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX org_peers_org_user_idx
  ON public.org_peers (org_id, user_id)
  WHERE retired_at IS NULL;

CREATE TABLE public.org_invites (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  invite_hash text NOT NULL,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX org_invites_open_hash_idx
  ON public.org_invites (org_id, invite_hash)
  WHERE consumed_at IS NULL;

CREATE TABLE public.org_join_requests (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  requester_uid uuid NOT NULL REFERENCES auth.users(id),
  requester_pubkey text NOT NULL,
  device_label text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.org_key_envelopes (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recipient_peer_id uuid REFERENCES public.org_peers(id) ON DELETE CASCADE,
  epoch integer NOT NULL,
  sealed_dek text NOT NULL,
  envelope_sig text NOT NULL,
  owner_peer_id uuid REFERENCES public.org_peers(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, recipient_user_id, epoch),
  UNIQUE (org_id, recipient_peer_id, epoch)
);

CREATE TABLE public.conn_freshness (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  conn_hmac text NOT NULL,
  last_synced_at timestamptz NOT NULL,
  last_peer_id uuid REFERENCES public.org_peers(id) ON DELETE SET NULL,
  source_kind text NOT NULL DEFAULT 'manual',
  PRIMARY KEY (org_id, conn_hmac)
);

CREATE TABLE public.sync_deltas (
  id text PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  origin_peer_id uuid NOT NULL REFERENCES public.org_peers(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size >= 0),
  sha256 text NOT NULL,
  epoch integer NOT NULL,
  expected_ack_count integer NOT NULL CHECK (expected_ack_count >= 0),
  row_count integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  pruned_at timestamptz
);

CREATE INDEX sync_deltas_org_created_idx
  ON public.sync_deltas (org_id, created_at);

CREATE INDEX sync_deltas_unpruned_idx
  ON public.sync_deltas (org_id)
  WHERE pruned_at IS NULL;

CREATE TABLE public.sync_acks (
  delta_id text NOT NULL REFERENCES public.sync_deltas(id) ON DELETE CASCADE,
  peer_id uuid NOT NULL REFERENCES public.org_peers(id) ON DELETE CASCADE,
  acked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (delta_id, peer_id)
);

CREATE TABLE public.scrape_locks (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  conn_hmac text NOT NULL,
  peer_id uuid NOT NULL REFERENCES public.org_peers(id) ON DELETE CASCADE,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, conn_hmac)
);

CREATE TABLE public.relay_system_heartbeat (
  id integer PRIMARY KEY DEFAULT 1,
  beat_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT relay_system_heartbeat_singleton CHECK (id = 1)
);

INSERT INTO public.relay_system_heartbeat (id, beat_at)
VALUES (1, now())
ON CONFLICT (id) DO NOTHING;

CREATE TABLE public.org_heartbeat (
  org_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  beat_at timestamptz NOT NULL DEFAULT now(),
  beat_by uuid REFERENCES public.org_peers(id) ON DELETE SET NULL
);

CREATE OR REPLACE FUNCTION public.is_org_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.org_members m
     WHERE m.org_id = p_org
       AND m.user_id = auth.uid()
       AND m.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_owner(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.orgs o
     WHERE o.id = p_org
       AND o.owner_uid = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.mesh_path_org(p_name text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  v := split_part(p_name, '/', 2);
  IF v !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN v::uuid;
END;
$$;

CREATE OR REPLACE FUNCTION public.mesh_is_active_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT public.is_org_member(p_org);
$$;

CREATE OR REPLACE FUNCTION public.claim_invite(
  p_invite_id uuid,
  p_invite_secret text,
  p_requester_pubkey text,
  p_device_label text
)
RETURNS TABLE (join_request_id uuid, org_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hash text;
  v_org_id uuid;
  v_join_request_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'invalid_or_expired_invite';
  END IF;

  v_hash := encode(extensions.digest(convert_to(p_invite_secret, 'UTF8'), 'sha256'), 'hex');

  UPDATE public.org_invites invite
     SET consumed_at = now()
   WHERE invite.id = p_invite_id
     AND invite.invite_hash = v_hash
     AND invite.consumed_at IS NULL
     AND invite.expires_at > now()
   RETURNING invite.org_id INTO v_org_id;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'invalid_or_expired_invite';
  END IF;

  INSERT INTO public.org_join_requests (
    org_id,
    requester_uid,
    requester_pubkey,
    device_label,
    status
  )
  VALUES (
    v_org_id,
    auth.uid(),
    p_requester_pubkey,
    p_device_label,
    'pending'
  )
  RETURNING id INTO v_join_request_id;

  RETURN QUERY SELECT v_join_request_id, v_org_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_prune_deltas()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_url text;
  v_secret text;
BEGIN
  v_url := current_setting('app.mesh_prune_url', true);
  v_secret := current_setting('app.mesh_prune_secret', true);
  IF coalesce(v_url, '') = '' OR coalesce(v_secret, '') = '' THEN
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_secret,
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
END;
$$;

ALTER TABLE public.orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_peers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_join_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_key_envelopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conn_freshness ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_deltas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_acks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scrape_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_heartbeat ENABLE ROW LEVEL SECURITY;

CREATE POLICY orgs_read
  ON public.orgs FOR SELECT
  USING (public.is_org_member(id));

CREATE POLICY orgs_insert_self
  ON public.orgs FOR INSERT
  WITH CHECK (owner_uid = auth.uid());

CREATE POLICY orgs_owner_update
  ON public.orgs FOR UPDATE
  USING (owner_uid = auth.uid())
  WITH CHECK (owner_uid = auth.uid());

CREATE POLICY members_read
  ON public.org_members FOR SELECT
  USING (public.is_org_member(org_id));

CREATE POLICY members_owner_admin
  ON public.org_members FOR ALL
  USING (public.is_org_owner(org_id))
  WITH CHECK (public.is_org_owner(org_id));

CREATE POLICY peers_read
  ON public.org_peers FOR SELECT
  USING (public.is_org_member(org_id));

CREATE POLICY peers_self_insert
  ON public.org_peers FOR INSERT
  WITH CHECK (public.is_org_member(org_id) AND user_id = auth.uid());

CREATE POLICY peers_self_update
  ON public.org_peers FOR UPDATE
  USING (public.is_org_member(org_id) AND user_id = auth.uid())
  WITH CHECK (public.is_org_member(org_id) AND user_id = auth.uid());

CREATE POLICY invites_owner_admin
  ON public.org_invites FOR ALL
  USING (public.is_org_owner(org_id))
  WITH CHECK (public.is_org_owner(org_id));

CREATE POLICY join_requests_self_insert
  ON public.org_join_requests FOR INSERT
  WITH CHECK (requester_uid = auth.uid());

CREATE POLICY join_requests_self_read
  ON public.org_join_requests FOR SELECT
  USING (requester_uid = auth.uid() OR public.is_org_owner(org_id));

CREATE POLICY join_requests_owner_update
  ON public.org_join_requests FOR UPDATE
  USING (public.is_org_owner(org_id))
  WITH CHECK (public.is_org_owner(org_id));

CREATE POLICY key_envelopes_recipient_read
  ON public.org_key_envelopes FOR SELECT
  USING (recipient_user_id = auth.uid() OR public.is_org_owner(org_id));

CREATE POLICY key_envelopes_owner_admin
  ON public.org_key_envelopes FOR ALL
  USING (public.is_org_owner(org_id))
  WITH CHECK (public.is_org_owner(org_id));

CREATE POLICY freshness_read
  ON public.conn_freshness FOR SELECT
  USING (public.is_org_member(org_id));

CREATE POLICY freshness_member_write
  ON public.conn_freshness FOR INSERT
  WITH CHECK (
    public.is_org_member(org_id)
    AND last_peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = auth.uid()
         AND p.org_id = conn_freshness.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY freshness_member_update
  ON public.conn_freshness FOR UPDATE
  USING (public.is_org_member(org_id))
  WITH CHECK (
    public.is_org_member(org_id)
    AND last_peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = auth.uid()
         AND p.org_id = conn_freshness.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY deltas_read
  ON public.sync_deltas FOR SELECT
  USING (public.is_org_member(org_id));

CREATE POLICY deltas_insert_own_peer
  ON public.sync_deltas FOR INSERT
  WITH CHECK (
    public.is_org_member(org_id)
    AND origin_peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = auth.uid()
         AND p.org_id = sync_deltas.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY acks_read
  ON public.sync_acks FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.sync_deltas d
       WHERE d.id = delta_id
         AND public.is_org_member(d.org_id)
    )
  );

CREATE POLICY acks_insert_own_peer
  ON public.sync_acks FOR INSERT
  WITH CHECK (
    peer_id IN (
      SELECT p.id
        FROM public.org_peers p
        JOIN public.sync_deltas d ON d.id = sync_acks.delta_id
       WHERE p.user_id = auth.uid()
         AND p.org_id = d.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY locks_read
  ON public.scrape_locks FOR SELECT
  USING (public.is_org_member(org_id));

CREATE POLICY locks_member_write
  ON public.scrape_locks FOR ALL
  USING (public.is_org_member(org_id))
  WITH CHECK (
    public.is_org_member(org_id)
    AND peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = auth.uid()
         AND p.org_id = scrape_locks.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY heartbeat_read
  ON public.org_heartbeat FOR SELECT
  USING (public.is_org_member(org_id));

CREATE POLICY heartbeat_member_write
  ON public.org_heartbeat FOR ALL
  USING (public.is_org_member(org_id))
  WITH CHECK (public.is_org_member(org_id));

CREATE POLICY mesh_storage_read
  ON storage.objects FOR SELECT
  USING (bucket_id = 'mesh' AND public.is_org_member(public.mesh_path_org(name)));

CREATE POLICY mesh_storage_insert
  ON storage.objects FOR INSERT
  WITH CHECK (bucket_id = 'mesh' AND public.is_org_member(public.mesh_path_org(name)));

CREATE POLICY mesh_storage_update
  ON storage.objects FOR UPDATE
  USING (bucket_id = 'mesh' AND public.is_org_member(public.mesh_path_org(name)))
  WITH CHECK (bucket_id = 'mesh' AND public.is_org_member(public.mesh_path_org(name)));

CREATE POLICY mesh_storage_delete_own_delta
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'mesh'
    AND public.is_org_member(public.mesh_path_org(name))
    AND EXISTS (
      SELECT 1
        FROM public.org_peers p
       WHERE p.user_id = auth.uid()
         AND p.org_id = public.mesh_path_org(name)
         AND p.retired_at IS NULL
         AND name LIKE ('org/' || p.org_id::text || '/delta/' || p.id::text || '/%')
    )
  );

CREATE OR REPLACE VIEW public.relay_budget
WITH (security_invoker = true)
AS
SELECT
  org_id,
  COUNT(*) FILTER (WHERE pruned_at IS NULL) AS unpruned_delta_count,
  COALESCE(SUM(byte_size) FILTER (WHERE pruned_at IS NULL), 0) AS unpruned_delta_bytes,
  COUNT(*) AS total_delta_count
FROM public.sync_deltas
GROUP BY org_id;

DO $mesh_cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mesh-keepalive') THEN
    PERFORM cron.schedule(
      'mesh-keepalive',
      '17 9 * * *',
      $cron$UPDATE public.relay_system_heartbeat SET beat_at = now() WHERE id = 1$cron$
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mesh-prune-deltas') THEN
    PERFORM cron.schedule(
      'mesh-prune-deltas',
      '43 * * * *',
      $cron$SELECT public.request_prune_deltas()$cron$
    );
  END IF;
END;
$mesh_cron$;
