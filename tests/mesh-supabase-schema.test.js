'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MIGRATION = path.join(__dirname, '..', 'supabase', 'legacy-mesh-migrations', '0001_mesh_coordination.sql');
const HARDENING = path.join(__dirname, '..', 'supabase', 'legacy-mesh-migrations', '0002_mesh_security_hardening.sql');
const PRUNER = path.join(__dirname, '..', 'supabase', 'functions', 'prune-deltas', 'index.ts');
const RENDERER_INDEX = path.join(__dirname, '..', 'renderer', 'index.html');
const MAIN_PROCESS = path.join(__dirname, '..', 'electron', 'main.js');

function sql() {
  return fs.readFileSync(MIGRATION, 'utf8');
}

test('Supabase coordination migration defines the canonical Phase 5 relay tables', () => {
  const text = sql();
  for (const table of [
    'orgs',
    'org_members',
    'org_peers',
    'org_invites',
    'org_join_requests',
    'org_key_envelopes',
    'conn_freshness',
    'sync_deltas',
    'sync_acks',
    'scrape_locks',
    'relay_system_heartbeat',
    'org_heartbeat',
  ]) {
    assert.match(text, new RegExp(`CREATE TABLE public\\.${table}\\b`, 'i'), `${table} should be created`);
  }
  assert.match(text, /conn_hmac text NOT NULL/i);
  assert.doesNotMatch(text, /conn_freshness[\s\S]*platform_key/i, 'relay freshness must not store clear platform keys');
  assert.match(text, /expected_ack_count integer NOT NULL/i, 'delta ACK target must be snapshotted');
});

test('RLS helpers are security-definer with pinned search paths and bootstrap invite RPC exists', () => {
  const text = sql();
  for (const fn of ['is_org_member', 'is_org_owner', 'mesh_path_org', 'mesh_is_active_member', 'claim_invite']) {
    const re = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}[\\s\\S]*?SECURITY DEFINER[\\s\\S]*?SET search_path = ''`, 'i');
    assert.match(text, re, `${fn} should pin an empty search_path`);
  }
  assert.match(text, /UPDATE public\.org_invites invite[\s\S]*invite\.consumed_at IS NULL[\s\S]*RETURNING invite\.org_id INTO v_org_id/i);
  assert.match(text, /RAISE EXCEPTION 'invalid_or_expired_invite'/i, 'claim_invite should avoid invite existence oracles');
});

test('peer-ownership policies bind origin, ACK, freshness, locks, and storage deletes', () => {
  const text = sql();
  assert.match(text, /CREATE POLICY deltas_insert_own_peer[\s\S]*origin_peer_id IN/i);
  assert.match(text, /CREATE POLICY acks_insert_own_peer[\s\S]*peer_id IN/i);
  assert.match(text, /CREATE POLICY freshness_member_write[\s\S]*last_peer_id IN/i);
  assert.match(text, /CREATE POLICY locks_member_write[\s\S]*peer_id IN/i);
  assert.match(text, /CREATE POLICY mesh_storage_delete_own_delta[\s\S]*name LIKE \('org\/' \|\| p\.org_id::text \|\| '\/delta\/' \|\| p\.id::text/i);
});

test('keepalive and prune cron jobs are installed against singleton heartbeat and Edge Function hook', () => {
  const text = sql();
  assert.match(text, /INSERT INTO public\.relay_system_heartbeat \(id, beat_at\)[\s\S]*ON CONFLICT \(id\) DO NOTHING/i);
  assert.match(text, /cron\.schedule\(\s*'mesh-keepalive'/i);
  assert.match(text, /UPDATE public\.relay_system_heartbeat SET beat_at = now\(\) WHERE id = 1/i);
  assert.match(text, /CREATE OR REPLACE FUNCTION public\.request_prune_deltas/i);
  assert.match(text, /net\.http_post/i);
  assert.match(text, /cron\.schedule\(\s*'mesh-prune-deltas'/i);
});

test('Supabase hardening migration moves definer helpers private and closes app-owned advisor findings', () => {
  const text = fs.readFileSync(HARDENING, 'utf8');
  assert.match(text, /CREATE SCHEMA IF NOT EXISTS mesh_private/i);
  assert.match(text, /CREATE OR REPLACE FUNCTION mesh_private\.is_org_member[\s\S]*SECURITY DEFINER/i);
  assert.match(text, /CREATE OR REPLACE FUNCTION public\.is_org_member[\s\S]*SECURITY INVOKER/i);
  assert.match(text, /REVOKE EXECUTE ON FUNCTION public\.is_org_member\(uuid\) FROM PUBLIC, anon, authenticated/i);
  assert.match(text, /GRANT EXECUTE ON FUNCTION public\.claim_invite\(uuid, text, text, text\) TO authenticated/i);
  assert.match(text, /ALTER TABLE public\.relay_system_heartbeat ENABLE ROW LEVEL SECURITY/i);
  assert.match(text, /CREATE POLICY relay_system_heartbeat_update/i);
  assert.match(text, /ALTER POLICY mesh_storage_read[\s\S]*mesh_private\.is_org_member/i);
  assert.match(text, /CREATE INDEX IF NOT EXISTS sync_deltas_origin_peer_idx/i);
});

test('prune-deltas Edge Function is service-role only and reconciles ACKed, dangling, and orphan objects', () => {
  const text = fs.readFileSync(PRUNER, 'utf8');
  assert.match(text, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(text, /secret_not_configured/);
  assert.match(text, /auth !== `Bearer \$\{expectedSecret\}`/);
  assert.match(text, /expected_ack_count/);
  assert.match(text, /storage\.remove/);
  assert.match(text, /sync_deltas"\)\.update\(\{ pruned_at/i);
  assert.match(text, /orphaned/);
  assert.doesNotMatch(text, /SUPABASE_ANON_KEY/, 'pruner must not run with anon key');
});

test('renderer CSP blocks direct network access for the main-process-only relay boundary', () => {
  const text = fs.readFileSync(RENDERER_INDEX, 'utf8');
  const main = fs.readFileSync(MAIN_PROCESS, 'utf8');
  assert.match(text, /Content-Security-Policy/);
  assert.match(text, /connect-src 'none'/);
  assert.match(text, /object-src 'none'/);
  assert.match(text, /base-uri 'none'/);
  assert.doesNotMatch(text, /connect-src[^"]*(https:|wss:|\*)/i);
  assert.doesNotMatch(text, /frame-ancestors/i, 'frame-ancestors must be sent as a header, not a meta directive');
  assert.match(main, /frame-ancestors 'none'/);
});
