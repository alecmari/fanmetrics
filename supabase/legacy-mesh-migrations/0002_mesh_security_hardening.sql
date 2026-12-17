-- Hardening follow-up for the mesh coordination relay.
--
-- Keeps SECURITY DEFINER helpers out of the exposed public API schema, enables
-- RLS on the global heartbeat singleton, narrows overlapping policies, and adds
-- FK indexes surfaced by Supabase advisors.
--
-- Supabase currently installs pg_net with extension metadata in public on this
-- project, but the extension is non-relocatable. The live migration probe fails
-- with "extension pg_net does not support SET SCHEMA", so we leave that managed
-- extension in place and harden the application-owned relay objects here.

CREATE SCHEMA IF NOT EXISTS mesh_private;
REVOKE ALL ON SCHEMA mesh_private FROM PUBLIC;
GRANT USAGE ON SCHEMA mesh_private TO anon, authenticated;

CREATE OR REPLACE FUNCTION mesh_private.is_org_member(p_org uuid)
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
       AND m.user_id = (SELECT auth.uid())
       AND m.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION mesh_private.is_org_owner(p_org uuid)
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
       AND o.owner_uid = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION mesh_private.mesh_is_active_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT mesh_private.is_org_member(p_org);
$$;

CREATE OR REPLACE FUNCTION mesh_private.claim_invite(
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
  IF (SELECT auth.uid()) IS NULL THEN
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
    (SELECT auth.uid()),
    p_requester_pubkey,
    p_device_label,
    'pending'
  )
  RETURNING id INTO v_join_request_id;

  RETURN QUERY SELECT v_join_request_id, v_org_id;
END;
$$;

CREATE OR REPLACE FUNCTION mesh_private.request_prune_deltas()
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

CREATE OR REPLACE FUNCTION public.is_org_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = ''
AS $$
  SELECT mesh_private.is_org_member(p_org);
$$;

CREATE OR REPLACE FUNCTION public.is_org_owner(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = ''
AS $$
  SELECT mesh_private.is_org_owner(p_org);
$$;

CREATE OR REPLACE FUNCTION public.mesh_is_active_member(p_org uuid)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = ''
AS $$
  SELECT mesh_private.mesh_is_active_member(p_org);
$$;

CREATE OR REPLACE FUNCTION public.claim_invite(
  p_invite_id uuid,
  p_invite_secret text,
  p_requester_pubkey text,
  p_device_label text
)
RETURNS TABLE (join_request_id uuid, org_id uuid)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT * FROM mesh_private.claim_invite(
    p_invite_id,
    p_invite_secret,
    p_requester_pubkey,
    p_device_label
  );
$$;

CREATE OR REPLACE FUNCTION public.request_prune_deltas()
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT mesh_private.request_prune_deltas();
$$;

REVOKE EXECUTE ON FUNCTION public.is_org_member(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_org_owner(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mesh_is_active_member(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.request_prune_deltas() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_invite(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_invite(uuid, text, text, text) TO authenticated;

GRANT EXECUTE ON FUNCTION mesh_private.is_org_member(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION mesh_private.is_org_owner(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION mesh_private.mesh_is_active_member(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION mesh_private.claim_invite(uuid, text, text, text) TO authenticated;

ALTER TABLE public.relay_system_heartbeat ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS relay_system_heartbeat_read ON public.relay_system_heartbeat;
DROP POLICY IF EXISTS relay_system_heartbeat_update ON public.relay_system_heartbeat;

CREATE POLICY relay_system_heartbeat_read
  ON public.relay_system_heartbeat FOR SELECT
  TO authenticated
  USING (id = 1);

CREATE POLICY relay_system_heartbeat_update
  ON public.relay_system_heartbeat FOR UPDATE
  TO authenticated
  USING (id = 1)
  WITH CHECK (id = 1);

ALTER POLICY orgs_read
  ON public.orgs
  USING (mesh_private.is_org_member(id));

ALTER POLICY orgs_insert_self
  ON public.orgs
  WITH CHECK (owner_uid = (SELECT auth.uid()));

ALTER POLICY orgs_owner_update
  ON public.orgs
  USING (owner_uid = (SELECT auth.uid()))
  WITH CHECK (owner_uid = (SELECT auth.uid()));

ALTER POLICY members_read
  ON public.org_members
  USING (mesh_private.is_org_member(org_id));

DROP POLICY IF EXISTS members_owner_admin ON public.org_members;

CREATE POLICY members_owner_insert
  ON public.org_members FOR INSERT
  WITH CHECK (mesh_private.is_org_owner(org_id));

CREATE POLICY members_owner_update
  ON public.org_members FOR UPDATE
  USING (mesh_private.is_org_owner(org_id))
  WITH CHECK (mesh_private.is_org_owner(org_id));

CREATE POLICY members_owner_delete
  ON public.org_members FOR DELETE
  USING (mesh_private.is_org_owner(org_id));

ALTER POLICY peers_read
  ON public.org_peers
  USING (mesh_private.is_org_member(org_id));

ALTER POLICY peers_self_insert
  ON public.org_peers
  WITH CHECK (mesh_private.is_org_member(org_id) AND user_id = (SELECT auth.uid()));

ALTER POLICY peers_self_update
  ON public.org_peers
  USING (mesh_private.is_org_member(org_id) AND user_id = (SELECT auth.uid()))
  WITH CHECK (mesh_private.is_org_member(org_id) AND user_id = (SELECT auth.uid()));

ALTER POLICY invites_owner_admin
  ON public.org_invites
  USING (mesh_private.is_org_owner(org_id))
  WITH CHECK (mesh_private.is_org_owner(org_id));

ALTER POLICY join_requests_self_insert
  ON public.org_join_requests
  WITH CHECK (requester_uid = (SELECT auth.uid()));

ALTER POLICY join_requests_self_read
  ON public.org_join_requests
  USING (requester_uid = (SELECT auth.uid()) OR mesh_private.is_org_owner(org_id));

ALTER POLICY join_requests_owner_update
  ON public.org_join_requests
  USING (mesh_private.is_org_owner(org_id))
  WITH CHECK (mesh_private.is_org_owner(org_id));

ALTER POLICY key_envelopes_recipient_read
  ON public.org_key_envelopes
  USING (recipient_user_id = (SELECT auth.uid()) OR mesh_private.is_org_owner(org_id));

DROP POLICY IF EXISTS key_envelopes_owner_admin ON public.org_key_envelopes;

CREATE POLICY key_envelopes_owner_insert
  ON public.org_key_envelopes FOR INSERT
  WITH CHECK (mesh_private.is_org_owner(org_id));

CREATE POLICY key_envelopes_owner_update
  ON public.org_key_envelopes FOR UPDATE
  USING (mesh_private.is_org_owner(org_id))
  WITH CHECK (mesh_private.is_org_owner(org_id));

CREATE POLICY key_envelopes_owner_delete
  ON public.org_key_envelopes FOR DELETE
  USING (mesh_private.is_org_owner(org_id));

ALTER POLICY freshness_read
  ON public.conn_freshness
  USING (mesh_private.is_org_member(org_id));

ALTER POLICY freshness_member_write
  ON public.conn_freshness
  WITH CHECK (
    mesh_private.is_org_member(org_id)
    AND last_peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = conn_freshness.org_id
         AND p.retired_at IS NULL
    )
  );

ALTER POLICY freshness_member_update
  ON public.conn_freshness
  USING (mesh_private.is_org_member(org_id))
  WITH CHECK (
    mesh_private.is_org_member(org_id)
    AND last_peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = conn_freshness.org_id
         AND p.retired_at IS NULL
    )
  );

ALTER POLICY deltas_read
  ON public.sync_deltas
  USING (mesh_private.is_org_member(org_id));

ALTER POLICY deltas_insert_own_peer
  ON public.sync_deltas
  WITH CHECK (
    mesh_private.is_org_member(org_id)
    AND origin_peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = sync_deltas.org_id
         AND p.retired_at IS NULL
    )
  );

ALTER POLICY acks_read
  ON public.sync_acks
  USING (
    EXISTS (
      SELECT 1 FROM public.sync_deltas d
       WHERE d.id = delta_id
         AND mesh_private.is_org_member(d.org_id)
    )
  );

ALTER POLICY acks_insert_own_peer
  ON public.sync_acks
  WITH CHECK (
    peer_id IN (
      SELECT p.id
        FROM public.org_peers p
        JOIN public.sync_deltas d ON d.id = sync_acks.delta_id
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = d.org_id
         AND p.retired_at IS NULL
    )
  );

ALTER POLICY locks_read
  ON public.scrape_locks
  USING (mesh_private.is_org_member(org_id));

DROP POLICY IF EXISTS locks_member_write ON public.scrape_locks;

CREATE POLICY locks_member_insert
  ON public.scrape_locks FOR INSERT
  WITH CHECK (
    mesh_private.is_org_member(org_id)
    AND peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = scrape_locks.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY locks_member_update
  ON public.scrape_locks FOR UPDATE
  USING (mesh_private.is_org_member(org_id))
  WITH CHECK (
    mesh_private.is_org_member(org_id)
    AND peer_id IN (
      SELECT p.id FROM public.org_peers p
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = scrape_locks.org_id
         AND p.retired_at IS NULL
    )
  );

CREATE POLICY locks_member_delete
  ON public.scrape_locks FOR DELETE
  USING (mesh_private.is_org_member(org_id));

ALTER POLICY heartbeat_read
  ON public.org_heartbeat
  USING (mesh_private.is_org_member(org_id));

DROP POLICY IF EXISTS heartbeat_member_write ON public.org_heartbeat;

CREATE POLICY heartbeat_member_insert
  ON public.org_heartbeat FOR INSERT
  WITH CHECK (mesh_private.is_org_member(org_id));

CREATE POLICY heartbeat_member_update
  ON public.org_heartbeat FOR UPDATE
  USING (mesh_private.is_org_member(org_id))
  WITH CHECK (mesh_private.is_org_member(org_id));

CREATE POLICY heartbeat_member_delete
  ON public.org_heartbeat FOR DELETE
  USING (mesh_private.is_org_member(org_id));

ALTER POLICY mesh_storage_read
  ON storage.objects
  USING (bucket_id = 'mesh' AND mesh_private.is_org_member(public.mesh_path_org(name)));

ALTER POLICY mesh_storage_insert
  ON storage.objects
  WITH CHECK (bucket_id = 'mesh' AND mesh_private.is_org_member(public.mesh_path_org(name)));

ALTER POLICY mesh_storage_update
  ON storage.objects
  USING (bucket_id = 'mesh' AND mesh_private.is_org_member(public.mesh_path_org(name)))
  WITH CHECK (bucket_id = 'mesh' AND mesh_private.is_org_member(public.mesh_path_org(name)));

ALTER POLICY mesh_storage_delete_own_delta
  ON storage.objects
  USING (
    bucket_id = 'mesh'
    AND mesh_private.is_org_member(public.mesh_path_org(name))
    AND EXISTS (
      SELECT 1
        FROM public.org_peers p
       WHERE p.user_id = (SELECT auth.uid())
         AND p.org_id = public.mesh_path_org(name)
         AND p.retired_at IS NULL
         AND name LIKE ('org/' || p.org_id::text || '/delta/' || p.id::text || '/%')
    )
  );

CREATE INDEX IF NOT EXISTS conn_freshness_last_peer_idx
  ON public.conn_freshness (last_peer_id)
  WHERE last_peer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS org_heartbeat_beat_by_idx
  ON public.org_heartbeat (beat_by)
  WHERE beat_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS org_invites_created_by_idx
  ON public.org_invites (created_by);

CREATE INDEX IF NOT EXISTS org_join_requests_org_idx
  ON public.org_join_requests (org_id);

CREATE INDEX IF NOT EXISTS org_join_requests_requester_idx
  ON public.org_join_requests (requester_uid);

CREATE INDEX IF NOT EXISTS org_key_envelopes_owner_peer_idx
  ON public.org_key_envelopes (owner_peer_id)
  WHERE owner_peer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS org_key_envelopes_recipient_peer_idx
  ON public.org_key_envelopes (recipient_peer_id)
  WHERE recipient_peer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS org_key_envelopes_recipient_user_idx
  ON public.org_key_envelopes (recipient_user_id);

CREATE INDEX IF NOT EXISTS org_members_user_idx
  ON public.org_members (user_id);

CREATE INDEX IF NOT EXISTS org_peers_user_idx
  ON public.org_peers (user_id);

CREATE INDEX IF NOT EXISTS orgs_owner_idx
  ON public.orgs (owner_uid);

CREATE INDEX IF NOT EXISTS scrape_locks_peer_idx
  ON public.scrape_locks (peer_id);

CREATE INDEX IF NOT EXISTS sync_acks_peer_idx
  ON public.sync_acks (peer_id);

CREATE INDEX IF NOT EXISTS sync_deltas_origin_peer_idx
  ON public.sync_deltas (origin_peer_id);
