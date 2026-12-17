'use strict';

// In-memory FAKE of the edition relay (electron/v2/sync/edition-relay.js
// interface) with the semantics of supabase/platform-migrations/0010_editions.sql
// as amended by 0011_editions_fixes.sql, and 0008's device_touch. No network.
//
//   const relay = createFakeEditionRelay({ orgId, writerInstallId, devices });
//   relay.rpc(name, params) / relay.storage.{upload,download,list,remove}
//
// Modelled:
//   edition_artist_ensure  writer gate; find-or-create by (org, local_ref)
//   edition_commit         writer gate; seq must exceed the head (E_EDITION_SEQ_STALE);
//                          equal seq + equal sha -> replayed:true; equal seq + other
//                          sha -> E_EDITION_SEQ_CONFLICT; path exactly
//                          <org>/<org|artist>/<seq>.sae (0011); a sha256 already
//                          logged at another (partition, seq) ->
//                          E_EDITION_OBJECT_REUSED (0011); sha/signature shape;
//                          45 MiB cap; freshness-only manifest_meta keys
//   edition_heads_since    committed_at > since; writer_public_key + writer_active
//   edition_prune          keep the newest 3 commits per partition that still has a
//                          head (and every head path); a head-less partition (its
//                          artist deleted) is wholly doomed. Stamps unstamped rows
//                          and RE-OFFERS rows stamped in the last 7 days (0011:
//                          the old fake skipped them, which hid the 0010 re-stamp
//                          bug). Also offers editions/covers objects stored under
//                          an artist that no longer exists.
//                          returns { bucket, object_path, partition_key, seq }
//   device_touch           { evidence_writer, last_seen_at }
//   0015 sync safety net (supabase/platform-migrations/0015_sync_safety.sql), same
//   rules as the SQL; refusals arrive the way the live adapter classifies a 400
//   whose body names the token (classifyHttpFailure from edition-relay.js):
//     device_health_report / device_health_list
//     client_errors_report / client_errors_list (200 rows per device)
//     diag_bundle_put (org flag diag_upload_allowed) / diag_bundle_list / diag_bundle_get
//     sync_counts_report (600 rows, 20 h unless p_force) / sync_crosscheck
//     org_sync_flags_get / org_sync_flags_set (allow-listed keys)
//   Caller identity: an rpc with p_install_id acts as that device (it must be
//   in `devices` and not revoked); devices[i].role is its org role (default
//   'owner' for the writer, 'manager' otherwise). Calls without an install act
//   as relay.callerRole (default 'owner'); relay.notMember = true refuses every
//   0015 rpc as a non-member. State: relay.safety.{health, errors, diag, counts, flags}.
// Test knobs: relay.deleteArtist(artistId) (server-side artist delete: its head
// cascades away, its log rows and objects stay), relay.paused = true (every call -> E_RELAY_PAUSED), relay.offline = true
// (E_RELAY_OFFLINE), relay.failNext(op, code) (one injected failure), relay.calls log,
// relay.clock (ms, advanced by every commit so committed_at is strictly ordered; the
// 0015 throttles read it too, so advancing it by hand opens the 10 min / 20 h windows).

const crypto = require('crypto');
const { classifyHttpFailure } = require('../../electron/v2/sync/edition-relay');

const MAX_BYTES = 47185919;
const PART_RE = /^(org|artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

function err(code, message) {
  const e = new Error(`${code} -- ${message || code}`);
  e.code = code;
  return e;
}

function createFakeEditionRelay(opts = {}) {
  const orgId = opts.orgId || crypto.randomUUID();
  // devices: installId -> { id, publicKey, writer: bool, revoked: bool }
  const devices = new Map(Object.entries(opts.devices || {}));
  const objects = new Map(); // `${bucket}/${path}` -> Buffer
  const artists = new Map(); // local_ref -> uuid
  const heads = new Map(); // partition_key -> head
  const log = []; // edition_log rows
  const calls = [];
  const failures = [];
  const relay = {
    orgId,
    devices,
    objects,
    heads,
    log,
    calls,
    paused: false,
    offline: false,
    clock: Date.parse(opts.startAt || '2026-09-30T12:00:00.000Z'),
    failNext(op, code) { failures.push({ op, code }); },
  };

  function gate(op) {
    calls.push(op);
    if (relay.offline) throw err('E_RELAY_OFFLINE', 'relay unreachable');
    if (relay.paused) throw err('E_RELAY_PAUSED', 'The team relay is paused');
    const i = failures.findIndex((f) => f.op === op);
    if (i >= 0) { const f = failures.splice(i, 1)[0]; throw err(f.code, `injected ${op} failure`); }
  }

  function writerDevice(installId) {
    const d = devices.get(installId);
    if (!d || d.revoked) throw err('E_EDITION_NOT_ENTITLED', 'not an entitled device');
    if (!d.writer) throw err('E_EDITION_NOT_WRITER', `install ${installId} is not the evidence writer`);
    return d;
  }

  function checkOrg(p) {
    if (p.p_org_id !== orgId) throw err('E_EDITION_NOT_ENTITLED', 'not a member of that org');
  }

  const rpcs = {
    edition_artist_ensure(p) {
      checkOrg(p);
      writerDevice(p.p_install_id);
      if (!p.p_local_ref || !p.p_display_name) throw err('E_EDITION_BAD_ARGUMENT', 'missing argument');
      let id = artists.get(p.p_local_ref);
      const created = !id;
      if (!id) { id = crypto.randomUUID(); artists.set(p.p_local_ref, id); }
      return { org_id: orgId, artist_id: id, local_ref: p.p_local_ref, partition_key: `artist:${id}`, created };
    },
    edition_commit(p) {
      checkOrg(p);
      const dev = writerDevice(p.p_install_id);
      const pk = p.p_partition_key;
      if (!PART_RE.test(pk)) throw err('E_EDITION_PARTITION_INVALID', pk);
      const artistId = pk === 'org' ? null : pk.slice(7);
      if (artistId && ![...artists.values()].includes(artistId)) throw err('E_EDITION_ARTIST_UNKNOWN', artistId);
      if (!(Number.isInteger(p.p_seq) && p.p_seq > 0)) throw err('E_EDITION_BAD_ARGUMENT', 'seq must be positive');
      const prefix = `${orgId}/${artistId || 'org'}/`;
      if (p.p_object_path !== `${prefix}${p.p_seq}.sae`) {
        throw err('E_EDITION_PATH_INVALID', `object_path must be ${prefix}<seq>.sae`);
      }
      if (!/^[0-9a-f]{64}$/.test(String(p.p_sha256))) throw err('E_EDITION_HASH_INVALID', 'sha256');
      const sig = Buffer.from(String(p.p_signature || ''), 'base64');
      if (sig.length !== 64) throw err('E_EDITION_SIGNATURE_INVALID', 'signature');
      if (!(p.p_size_bytes >= 1 && p.p_size_bytes <= MAX_BYTES)) throw err('E_EDITION_TOO_LARGE', 'size');
      const meta = p.p_manifest_meta || {};
      if (Object.keys(meta).some((k) => !['format', 'writer_head', 'built_at', 'as_of'].includes(k))) {
        throw err('E_EDITION_MANIFEST_INVALID', 'manifest_meta keys');
      }
      const head = heads.get(pk);
      if (head) {
        if (p.p_seq < head.seq) throw err('E_EDITION_SEQ_STALE', `seq ${p.p_seq} < ${head.seq}`);
        if (p.p_seq === head.seq) {
          if (p.p_sha256 === head.sha256) return { partition_key: pk, seq: head.seq, object_path: head.object_path, sha256: head.sha256, committed_at: head.committed_at, replayed: true };
          throw err('E_EDITION_SEQ_CONFLICT', `seq ${p.p_seq} already committed with a different sha256`);
        }
      }
      if (log.some((l) => l.sha256 === p.p_sha256 && !(l.partition_key === pk && l.seq === p.p_seq))) {
        throw err('E_EDITION_OBJECT_REUSED', `sha256 ${p.p_sha256} is already committed at another partition or seq`);
      }
      relay.clock += 1000;
      const committedAt = new Date(relay.clock).toISOString();
      const row = {
        partition_key: pk, artist_id: artistId, seq: p.p_seq, object_path: p.p_object_path, sha256: p.p_sha256,
        size_bytes: p.p_size_bytes, signature: p.p_signature, writer_device_id: dev.id, manifest_meta: meta, committed_at: committedAt,
      };
      heads.set(pk, row);
      log.push({ ...row, pruned_at: null });
      return { partition_key: pk, seq: p.p_seq, object_path: p.p_object_path, sha256: p.p_sha256, committed_at: committedAt, replayed: false };
    },
    edition_heads_since(p) {
      checkOrg(p);
      const since = p.p_since ? Date.parse(p.p_since) : null;
      return [...heads.values()]
        .filter((h) => since === null || Date.parse(h.committed_at) > since)
        .sort((a, b) => a.committed_at.localeCompare(b.committed_at) || a.partition_key.localeCompare(b.partition_key))
        .map((h) => {
          const d = [...devices.values()].find((x) => x.id === h.writer_device_id) || null;
          return { ...h, writer_public_key: d ? d.publicKey : null, writer_active: !!(d && !d.revoked && d.writer) };
        });
    },
    edition_prune(p) {
      checkOrg(p);
      writerDevice(p.p_install_id);
      const byPart = new Map();
      for (const l of log) { if (!byPart.has(l.partition_key)) byPart.set(l.partition_key, []); byPart.get(l.partition_key).push(l); }
      const kept = new Set([...heads.values()].map((h) => h.object_path));
      for (const [pk, list] of byPart) {
        list.sort((a, b) => b.seq - a.seq);
        if (heads.has(pk)) list.slice(0, 3).forEach((l) => kept.add(l.object_path));
      }
      const nowIso = new Date(relay.clock).toISOString();
      const retryFrom = relay.clock - 7 * 86400000;
      const out = [];
      for (const [pk, list] of byPart) {
        for (const l of heads.has(pk) ? list.slice(3) : list) {
          if (kept.has(l.object_path)) continue;
          if (l.pruned_at && Date.parse(l.pruned_at) <= retryFrom) continue;
          if (!l.pruned_at) l.pruned_at = nowIso;
          out.push({ bucket: 'editions', object_path: l.object_path, partition_key: l.partition_key, seq: l.seq });
        }
      }
      const liveArtists = new Set(artists.values());
      for (const key of [...objects.keys()].sort()) {
        const [bucket, org, scope] = key.split('/');
        if (!['editions', 'covers'].includes(bucket) || org !== orgId || scope === 'org' || liveArtists.has(scope)) continue;
        const objectPath = key.slice(bucket.length + 1);
        if (!out.some((o) => o.bucket === bucket && o.object_path === objectPath)) {
          out.push({ bucket, object_path: objectPath, partition_key: `artist:${scope}`, seq: null });
        }
      }
      // Server order: ORDER BY bucket, object_path.
      return out.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.object_path.localeCompare(b.object_path));
    },
    device_touch(p) {
      if (p.p_org_id !== orgId) throw err('E_DEVICE_NOT_ENTITLED', 'not entitled');
      const d = devices.get(p.p_install_id);
      if (!d || d.revoked) throw err('E_DEVICE_NOT_ACTIVE', 'not an active device');
      d.lastSeenAt = new Date(relay.clock).toISOString();
      return { org_id: orgId, device_id: d.id, install_id: p.p_install_id, last_seen_at: d.lastSeenAt, evidence_writer: !!d.writer };
    },
  };

  Object.assign(rpcs, safetyRpcs(relay, { orgId, devices }));

  relay.deleteArtist = (artistId) => {
    for (const [ref, id] of artists) if (id === artistId) artists.delete(ref);
    heads.delete(`artist:${artistId}`);
  };

  relay.rpc = async (name, params) => {
    gate(`rpc:${name}`);
    if (!rpcs[name]) throw err('E_RELAY_HTTP', `no such rpc ${name}`);
    return JSON.parse(JSON.stringify(rpcs[name](params || {})));
  };

  relay.storage = {
    async upload(bucket, p, bytes, { upsert = true } = {}) {
      gate(`upload:${bucket}`);
      const key = `${bucket}/${p}`;
      if (!upsert && objects.has(key)) throw err('E_RELAY_HTTP', 'object exists');
      objects.set(key, Buffer.from(bytes));
      return { Key: key };
    },
    async download(bucket, p) {
      gate(`download:${bucket}`);
      const key = `${bucket}/${p}`;
      if (!objects.has(key)) throw err('E_RELAY_NOT_FOUND', key);
      return Buffer.from(objects.get(key));
    },
    async list(bucket, prefix) {
      gate(`list:${bucket}`);
      const pre = `${bucket}/${String(prefix).replace(/\/+$/, '')}/`;
      return [...objects.keys()].filter((k) => k.startsWith(pre)).map((k) => ({ name: k.slice(pre.length) })).filter((o) => !o.name.includes('/'));
    },
    async remove(bucket, paths) {
      gate(`remove:${bucket}`);
      const out = [];
      for (const p of paths) if (objects.delete(`${bucket}/${p}`)) out.push({ name: p });
      return out;
    },
  };

  return relay;
}

// ---- 0015 sync safety net ------------------------------------------------------
const CODE_RE = /^E_[A-Z0-9_]{1,60}$/;
const SAFETY_PART_RE = /^(org|artist:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:(spotify|apple|amazon|pandora|pitches))?)$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,62}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TS_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?$/;
const HEALTH_KEYS = ['app_version', 'role', 'last_publish_ok_at', 'last_receive_ok_at', 'error_counts',
  'shrink_blocks', 'shrink_warnings', 'verify_failures', 'hold_kind', 'flags_seen_at'];
const BOOL_FLAGS = ['publish_paused', 'receive_paused', 'service_capture_paused', 'auto_update_paused', 'diag_upload_allowed'];
const FLAG_KEYS = [...BOOL_FLAGS, 'verify_mode', 'shrink_mode', 'min_app_version', 'ring'];
const RANK = { count_drift: 6, hash_drift: 5, missing: 4, behind: 3, local_change: 2, match: 1 };
const MIN10 = 10 * 60 * 1000;
const H20 = 20 * 3600 * 1000;

function refusal(rpc, token, detail) {
  return classifyHttpFailure(400, JSON.stringify({ message: `${rpc} refused: ${token} -- ${detail || token}` }));
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const counterMap = (v, keyRe, maxKeys, max) => isObj(v) && Object.keys(v).length <= maxKeys
  && Object.entries(v).every(([k, n]) => keyRe.test(k) && intIn(n, 0, max));
const sameJson = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v) {
  if (!isObj(v)) return v;
  const o = {};
  for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]);
  return o;
}

function readerVerdict(w, r) {
  if (!w || r.seq == null) return 'missing';
  if (r.seq !== w.seq) return 'behind';
  if (sameJson(r.counts, w.counts) && (r.content_hash || null) === (w.content_hash || null)) return 'match';
  if ((r.hold_at_apply || null) !== (r.hold_now || null)) return 'local_change';
  if (!sameJson(r.counts, w.counts)) return 'count_drift';
  return 'hash_drift';
}

function safetyRpcs(relay, { orgId, devices }) {
  const S = { health: new Map(), errors: new Map(), diag: [], counts: new Map(), flags: { flags: {}, updated_at: null, updated_by: null } };
  relay.safety = S;
  if (!relay.callerRole) relay.callerRole = 'owner';
  let diagOrd = 0;
  const now = () => relay.clock;
  const iso = (ms) => new Date(ms).toISOString();
  const deviceById = (id) => [...devices.values()].find((d) => d.id === id) || null;
  const roleOf = (d) => (d && d.role) || (d && d.writer ? 'owner' : 'manager');
  const live = (id) => { const d = deviceById(id); return d && !d.revoked; };
  const label = (d) => (d && (d.label || d.name)) || null;

  function member(rpc, token, p) {
    if (relay.notMember || p.p_org_id !== orgId) throw refusal(rpc, token, `caller is not an active member of org ${p.p_org_id}`);
  }
  function own(rpc, token, p) {
    member(rpc, token, p);
    const d = devices.get(p.p_install_id);
    if (!d || d.revoked) throw refusal(rpc, token, `install ${p.p_install_id} is not a live device of the caller in org ${orgId}`);
    return d;
  }
  function admin(rpc, token, p) {
    member(rpc, token.replace('_NOT_ADMIN', '_NOT_PERMITTED'), p);
    if (!['owner', 'admin'].includes(relay.callerRole)) throw refusal(rpc, token, `only an owner or admin of org ${orgId} may do this`);
  }

  return {
    device_health_report(p) {
      const rpc = 'device_health_report';
      if (!isObj(p.p_report)) throw refusal(rpc, 'E_HEALTH_BAD_ARGUMENT', 'org, install and a report object are required');
      const d = own(rpc, 'E_HEALTH_NOT_PERMITTED', p);
      const rep = p.p_report;
      const bad = (msg) => refusal(rpc, 'E_HEALTH_BAD_ARGUMENT', msg);
      for (const k of Object.keys(rep)) if (!HEALTH_KEYS.includes(k)) throw bad(`unknown report key ${k.slice(0, 60)}`);
      const old = S.health.get(d.id) || null;
      const next = { ...(old || { app_version: null, role: null, last_publish_ok_at: null, last_receive_ok_at: null, error_counts: {}, shrink_blocks: 0, shrink_warnings: 0, verify_failures: 0, hold_kind: null, flags_seen_at: null }) };
      if ('app_version' in rep) { if (rep.app_version !== null && !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(String(rep.app_version))) throw bad('app_version'); next.app_version = rep.app_version; }
      if ('role' in rep) { if (rep.role !== null && !['writer', 'reader', 'service_writer', 'none'].includes(rep.role)) throw bad('role'); next.role = rep.role; }
      for (const k of ['last_publish_ok_at', 'last_receive_ok_at', 'flags_seen_at']) {
        if (!(k in rep)) continue;
        if (rep[k] !== null && !(typeof rep[k] === 'string' && TS_RE.test(rep[k]) && !Number.isNaN(Date.parse(rep[k])))) throw bad(`${k} is not a timestamp`);
        next[k] = rep[k] === null ? null : new Date(rep[k]).toISOString();
      }
      if ('error_counts' in rep) { if (!counterMap(rep.error_counts, CODE_RE, 64, 1e9)) throw bad('error_counts'); next.error_counts = rep.error_counts; }
      for (const k of ['shrink_blocks', 'shrink_warnings', 'verify_failures']) {
        if (!(k in rep)) continue;
        if (!intIn(rep[k], 0, 1e9)) throw bad(`${k} is an integer >= 0`);
        next[k] = rep[k];
      }
      if ('hold_kind' in rep) { if (rep.hold_kind !== null && !/^[a-z][a-z0-9_]{0,39}$/.test(String(rep.hold_kind))) throw bad('hold_kind'); next.hold_kind = rep.hold_kind; }
      let event;
      if (old) {
        event = next.shrink_blocks > old.shrink_blocks || next.shrink_warnings > old.shrink_warnings
          || next.verify_failures > old.verify_failures || next.hold_kind !== old.hold_kind;
        if (!event && old.updated_ms > now() - MIN10) throw refusal(rpc, 'E_HEALTH_THROTTLED', `next report after ${iso(old.updated_ms + MIN10)}`);
      } else {
        event = next.shrink_blocks > 0 || next.shrink_warnings > 0 || next.verify_failures > 0 || next.hold_kind !== null;
      }
      next.updated_ms = now();
      next.updated_at = iso(now());
      S.health.set(d.id, next);
      return { device_id: d.id, updated_at: next.updated_at, event, next_report_after: iso(now() + MIN10), server_now: iso(now()) };
    },
    device_health_list(p) {
      member('device_health_list', 'E_HEALTH_NOT_PERMITTED', p);
      return [...S.health.entries()].filter(([id]) => live(id))
        .map(([id, h]) => {
          const d = deviceById(id);
          const { updated_ms, ...row } = h;
          return { device_id: id, device_label: label(d), member_name: (d && d.name) || null, is_me: false, ...row, server_now: iso(now()), _ms: updated_ms };
        })
        .sort((a, b) => b._ms - a._ms || a.device_id.localeCompare(b.device_id))
        .map(({ _ms, ...row }) => row);
    },
    client_errors_report(p) {
      const rpc = 'client_errors_report';
      const bad = (msg) => refusal(rpc, 'E_HEALTH_BAD_ARGUMENT', msg);
      if (!Array.isArray(p.p_errors) || p.p_errors.length < 1 || p.p_errors.length > 50) throw bad('an array of 1..50 errors is required');
      const d = own(rpc, 'E_HEALTH_NOT_PERMITTED', p);
      for (const e of p.p_errors) {
        if (!isObj(e)) throw bad('each error is an object');
        for (const k of Object.keys(e)) if (!['code', 'partition_key', 'count', 'seq'].includes(k)) throw bad(`unknown error key ${k.slice(0, 60)}`);
        if (!CODE_RE.test(String(e.code || ''))
          || (e.partition_key && !SAFETY_PART_RE.test(String(e.partition_key)))
          || ('count' in e && !intIn(e.count, 1, 1e6))
          || ('seq' in e && e.seq !== null && !intIn(e.seq, 0, 1e15))) throw bad('malformed error');
      }
      const t = now();
      for (const e of p.p_errors) {
        const pk = e.partition_key || '';
        const key = `${d.id}|${e.code}|${pk}`;
        const cur = S.errors.get(key);
        if (cur) {
          cur.count += e.count || 1;
          cur.last_ms = t;
          if (e.seq != null) cur.seq = e.seq;
        } else {
          S.errors.set(key, { device_id: d.id, code: e.code, partition_key: pk, count: e.count || 1, first_ms: t, last_ms: t, seq: e.seq == null ? null : e.seq });
        }
      }
      const mine = [...S.errors.entries()].filter(([, r]) => r.device_id === d.id)
        .sort(([, a], [, b]) => b.last_ms - a.last_ms || b.count - a.count || a.code.localeCompare(b.code) || a.partition_key.localeCompare(b.partition_key));
      let pruned = 0;
      for (const [key] of mine.slice(200)) { S.errors.delete(key); pruned += 1; }
      return { device_id: d.id, accepted: p.p_errors.length, pruned, server_now: iso(t) };
    },
    client_errors_list(p) {
      member('client_errors_list', 'E_HEALTH_NOT_PERMITTED', p);
      return [...S.errors.values()].filter((r) => live(r.device_id))
        .sort((a, b) => b.last_ms - a.last_ms || a.device_id.localeCompare(b.device_id) || a.code.localeCompare(b.code))
        .map((r) => ({ device_id: r.device_id, device_label: label(deviceById(r.device_id)), is_me: false, code: r.code, partition_key: r.partition_key,
          count: r.count, first_at: iso(r.first_ms), last_at: iso(r.last_ms), seq: r.seq }));
    },
    diag_bundle_put(p) {
      const rpc = 'diag_bundle_put';
      if (!isObj(p.p_body)) throw refusal(rpc, 'E_DIAG_BAD_ARGUMENT', 'org, install and a body object are required');
      const d = own(rpc, 'E_DIAG_NOT_PERMITTED', p);
      if (S.flags.flags.diag_upload_allowed !== true) throw refusal(rpc, 'E_DIAG_NOT_ALLOWED', `the owner has not allowed diagnostic uploads for org ${orgId}`);
      const size = Buffer.byteLength(JSON.stringify(p.p_body));
      if (size > 524288) throw refusal(rpc, 'E_DIAG_TOO_LARGE', `body is ${size} bytes, the cap is 524288`);
      const row = { id: crypto.randomUUID(), ord: ++diagOrd, device_id: d.id, body: JSON.parse(JSON.stringify(p.p_body)), size_bytes: size, created_ms: now() };
      S.diag.push(row);
      const mine = S.diag.filter((b) => b.device_id === d.id).sort((a, b) => b.created_ms - a.created_ms || b.ord - a.ord);
      const gone = new Set(mine.slice(5).map((b) => b.id));
      S.diag = S.diag.filter((b) => !gone.has(b.id));
      return { id: row.id, device_id: d.id, size_bytes: size, created_at: iso(row.created_ms), pruned: gone.size };
    },
    diag_bundle_list(p) {
      admin('diag_bundle_list', 'E_DIAG_NOT_ADMIN', p);
      return [...S.diag].sort((a, b) => b.created_ms - a.created_ms || b.ord - a.ord)
        .map((b) => { const d = deviceById(b.device_id); return { id: b.id, device_id: b.device_id, device_label: label(d), member_name: (d && d.name) || null, size_bytes: b.size_bytes, created_at: iso(b.created_ms) }; });
    },
    diag_bundle_get(p) {
      admin('diag_bundle_get', 'E_DIAG_NOT_ADMIN', p);
      const b = S.diag.find((x) => x.id === p.p_id);
      if (!b) throw refusal('diag_bundle_get', 'E_DIAG_NOT_FOUND', `no bundle ${p.p_id} in org ${orgId}`);
      return { id: b.id, device_id: b.device_id, size_bytes: b.size_bytes, created_at: iso(b.created_ms), body: b.body };
    },
    sync_counts_report(p) {
      const rpc = 'sync_counts_report';
      const bad = (msg) => refusal(rpc, 'E_XCHECK_BAD_ARGUMENT', msg);
      if (!Array.isArray(p.p_rows)) throw bad('org, install and an array of rows are required');
      const d = own(rpc, 'E_XCHECK_NOT_PERMITTED', p);
      if (p.p_rows.length > 600) throw refusal(rpc, 'E_XCHECK_TOO_MANY', `${p.p_rows.length} rows, the cap is 600`);
      const seen = new Set();
      for (const r of p.p_rows) {
        if (!isObj(r)) throw bad('each row is an object');
        for (const k of Object.keys(r)) if (!['partition_key', 'role', 'seq', 'content_hash', 'hold_at_apply', 'hold_now', 'counts'].includes(k)) throw bad(`unknown row key ${k.slice(0, 60)}`);
        if (!SAFETY_PART_RE.test(String(r.partition_key || '')) || !['writer', 'reader', 'service_writer'].includes(r.role)
          || !intIn(r.seq, 0, 1e15)
          || ['content_hash', 'hold_at_apply', 'hold_now'].some((k) => r[k] != null && !HASH_RE.test(String(r[k])))
          || !counterMap(r.counts == null ? {} : r.counts, TABLE_RE, 64, 1e12)) throw bad(`row ${String(r.partition_key || '?').slice(0, 60)} is malformed`);
        if (seen.has(r.partition_key)) throw bad('a partition_key appears twice');
        seen.add(r.partition_key);
      }
      const mine = [...S.counts.values()].filter((c) => c.device_id === d.id);
      const last = mine.reduce((m, c) => Math.max(m, c.computed_ms), -Infinity);
      if (!p.p_force && mine.length && last > now() - H20) throw refusal(rpc, 'E_XCHECK_THROTTLED', `next report after ${iso(last + H20)}`);
      let removed = 0;
      for (const c of mine) if (!seen.has(c.partition_key)) { S.counts.delete(`${d.id}|${c.partition_key}`); removed += 1; }
      for (const r of p.p_rows) {
        S.counts.set(`${d.id}|${r.partition_key}`, {
          device_id: d.id, partition_key: r.partition_key, role: r.role, seq: r.seq, content_hash: r.content_hash || null,
          hold_at_apply: r.hold_at_apply || null, hold_now: r.hold_now || null, counts: r.counts || {}, computed_ms: now(),
        });
      }
      return { device_id: d.id, accepted: p.p_rows.length, removed, computed_at: iso(now()), next_report_after: iso(now() + H20) };
    },
    sync_crosscheck(p) {
      member('sync_crosscheck', 'E_XCHECK_NOT_PERMITTED', p);
      const rows = [...S.counts.values()].filter((c) => live(c.device_id));
      const parts = new Set([...rows.map((c) => c.partition_key), ...[...relay.heads.keys()]]);
      const readerDevices = new Set(rows.filter((c) => c.role === 'reader').map((c) => c.device_id));
      const out = [];
      for (const pk of [...parts].sort()) {
        const here = rows.filter((c) => c.partition_key === pk);
        const w = here.filter((c) => c.role === 'writer' || c.role === 'service_writer')
          .sort((a, b) => {
            const pa = a.role === 'writer' && deviceById(a.device_id).writer ? 0 : 1;
            const pb = b.role === 'writer' && deviceById(b.device_id).writer ? 0 : 1;
            return pa - pb || b.seq - a.seq || b.computed_ms - a.computed_ms || a.device_id.localeCompare(b.device_id);
          })[0] || null;
        const readers = here.filter((c) => c.role === 'reader' && (!w || c.device_id !== w.device_id))
          .sort((a, b) => a.device_id.localeCompare(b.device_id))
          .map((c) => ({ device_id: c.device_id, device_label: label(deviceById(c.device_id)), seq: c.seq, counts: c.counts, computed_at: iso(c.computed_ms), verdict: readerVerdict(w, c) }));
        const missing = [...readerDevices].filter((id) => !here.some((c) => c.device_id === id)).sort()
          .map((id) => ({ device_id: id, device_label: label(deviceById(id)), seq: null, counts: null, computed_at: null, verdict: 'missing' }));
        const all = [...readers, ...missing];
        const verdict = !w ? 'missing' : all.reduce((v, e) => (RANK[e.verdict] > RANK[v] ? e.verdict : v), 'match');
        const head = relay.heads.get(pk);
        out.push({
          partition_key: pk,
          verdict,
          writer: w ? { device_id: w.device_id, device_label: label(deviceById(w.device_id)), role: w.role, seq: w.seq, head_seq: head ? head.seq : null,
            content_hash: w.content_hash, counts: w.counts, computed_at: iso(w.computed_ms) } : null,
          readers: all,
        });
      }
      return out;
    },
    org_sync_flags_get(p) {
      member('org_sync_flags_get', 'E_FLAGS_NOT_PERMITTED', p);
      return { org_id: orgId, flags: S.flags.flags, updated_at: S.flags.updated_at, server_now: iso(now()) };
    },
    org_sync_flags_set(p) {
      const rpc = 'org_sync_flags_set';
      const bad = (msg) => refusal(rpc, 'E_FLAGS_BAD_ARGUMENT', msg);
      if (!isObj(p.p_flags)) throw bad('org and a flags object are required');
      admin(rpc, 'E_FLAGS_NOT_ADMIN', p);
      const next = { ...S.flags.flags };
      for (const k of Object.keys(p.p_flags).sort()) {
        const v = p.p_flags[k];
        if (!FLAG_KEYS.includes(k)) throw refusal(rpc, 'E_FLAGS_UNKNOWN_KEY', `${k.slice(0, 60)} is not a sync flag`);
        if (v === null) { delete next[k]; continue; }
        if (BOOL_FLAGS.includes(k)) { if (typeof v !== 'boolean') throw bad(`${k} is true or false`); }
        else if (k === 'verify_mode' || k === 'shrink_mode') { if (!['enforce', 'warn'].includes(v)) throw bad(`${k} is enforce or warn`); }
        else if (k === 'min_app_version') { if (typeof v !== 'string' || !/^[0-9]{1,4}(\.[0-9]{1,4}){0,3}$/.test(v)) throw bad('min_app_version'); }
        else {
          if (!isObj(v)) throw bad('ring is an object');
          for (const rk of Object.keys(v)) if (!['early_device_ids', 'hold_hours'].includes(rk)) throw refusal(rpc, 'E_FLAGS_UNKNOWN_KEY', `ring.${rk.slice(0, 60)} is not a sync flag`);
          if ('hold_hours' in v && !intIn(v.hold_hours, 0, 720)) throw bad('ring.hold_hours is an integer 0..720');
          if ('early_device_ids' in v) {
            const ids = v.early_device_ids;
            if (!Array.isArray(ids) || ids.length > 50) throw bad('ring.early_device_ids');
            if (ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id) || !live(id))) throw bad(`ring.early_device_ids holds something that is not a live device of org ${orgId}`);
            if (new Set(ids).size !== ids.length) throw bad('ring.early_device_ids repeats a device');
          }
        }
        next[k] = JSON.parse(JSON.stringify(v));
      }
      S.flags = { flags: next, updated_at: iso(now()), updated_by: relay.callerUserId || null };
      return { org_id: orgId, flags: next, updated_at: S.flags.updated_at, server_now: iso(now()) };
    },
  };
}

module.exports = { createFakeEditionRelay };
