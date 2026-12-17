'use strict';

// In-memory FAKE of the team relay for PLAN-TEAM-SYNC U6 tests: the edition
// relay of fake-edition-relay.js (0010/0011) plus 0012 capture leases and 0013
// service editions. No network.
//
//   const relay = createFakeServiceRelay({ orgId, devices });
//   devices: installId -> { id, publicKey, writer, revoked, streaming (default true) }
//
// Added RPCs:
//   capture_lease_acquire / _heartbeat / _release / capture_leases_status (0012, simplified:
//     one lease per (org, service), fence bumps on every acquire; knob relay.expireLease(service))
//   service_edition_commit  0013 rules: partition artist:<uuid>:<svc>, path
//     <org>/<artist>/svc-<svc>-<seq>.sae, exact replay -> replayed:true, live lease of
//     this device with matching lease_id + fence (any artist: review N1; knob
//     relay.hiddenArtists = Set of artist ids the holder cannot see), base_seq = head seq.
//   edition_heads_since_v2  every head with kind / service / sender_public_key / lease_id / fence;
//                           service heads carry the key + device RECORDED at commit (review F2)
//   edition_heads_since     (0013 form) never returns a suffixed head
//   0014 structural changes (docs/PLAN-TEAM-SYNC.md §5.3b), the same rules as the SQL:
//     structural_change_open / _set_base / _complete / _abandon, structural_changes_status,
//     service_partition_gates; service_edition_commit of a partition an open change holds is
//     refused E_SERVICE_PAUSED for any other device and E_STRUCTURAL_BASE_FIRST for the owner
//     until the base generation is recorded; every service head gets a gate (seq,
//     requires_base = the partition's floor, change_id). Names: devices[i].name (default
//     'Alec' for the writer, 'A teammate' otherwise); artist names from edition_artist_ensure.
//     relay.noStructural = true answers like a server without 0014 (missing RPC, 404).
// Lease/service refusals arrive the way edition-relay surfaces them: E_RELAY_HTTP
// with the token inside the message.

const crypto = require('crypto');
const { createFakeEditionRelay } = require('./fake-edition-relay');

const SVC_RE = /^artist:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(spotify|apple|amazon|pandora|pitches)$/;

function httpRefusal(rpc, token, detail) {
  const e = new Error(`relay answered HTTP 400: {"message":"${rpc} refused: ${token} -- ${detail || token}"}`);
  e.code = 'E_RELAY_HTTP';
  e.status = 400;
  return e;
}
function editionErr(code, message) {
  const e = new Error(`${code} -- ${message || code}`);
  e.code = code;
  return e;
}

function createFakeServiceRelay(opts = {}) {
  const relay = createFakeEditionRelay(opts);
  const baseRpc = relay.rpc;
  const leases = new Map(); // service -> { lease_id, fence, install, artist_id, live }
  let fence = 0;
  relay.leases = leases;
  relay.expireLease = (service) => { const l = leases.get(service); if (l) l.live = false; };

  const deviceOf = (installId) => relay.devices.get(installId) || null;
  const deviceById = (id) => [...relay.devices.values()].find((d) => d.id === id) || null;
  const tick = () => { relay.clock += 1000; return new Date(relay.clock).toISOString(); };

  // ---- 0014 state ----
  const changes = new Map(); // change_id -> change
  const floors = new Map(); // partition_key -> { requires, change_id }
  const gates = new Map(); // partition_key -> { seq, requires_base, change_id }
  relay.changes = changes;
  relay.floors = floors;
  relay.gates = gates;
  relay.artistNames = new Map(); // artist uuid -> display name
  const nameOfDevice = (d) => (d && d.name) || (d && d.writer ? 'Alec' : 'A teammate');
  const ownerNameOf = (c) => (c ? c.ownerName : null);
  const artistName = (id) => relay.artistNames.get(id) || 'this artist';
  const openChangeFor = (pk) => [...changes.values()].find((c) => c.state === 'open' && c.partitions.includes(pk)) || null;
  const leaseLive = (svc, install) => { const l = leases.get(svc); return !!(l && l.live && l.install === install); };
  const ownedChange = (rpc, p) => {
    const d = deviceOf(p.p_install_id);
    if (!d || d.revoked || !d.writer) throw httpRefusal(rpc, 'E_STRUCTURAL_NOT_WRITER');
    const c = changes.get(p.p_change_id);
    if (!c) throw httpRefusal(rpc, 'E_STRUCTURAL_NOT_FOUND');
    if (c.ownerDeviceId !== d.id) throw httpRefusal(rpc, 'E_STRUCTURAL_NOT_WRITER');
    return c;
  };
  const mergeMax = (a, b) => {
    const out = { ...(a || {}) };
    for (const [k, v] of Object.entries(b || {})) out[k] = Math.max(Number(out[k] || 0), Number(v));
    return out;
  };

  const extra = {
    capture_lease_acquire(p) {
      const d = deviceOf(p.p_install_id);
      if (!d || d.revoked || d.streaming === false) throw httpRefusal('capture_lease_acquire', 'E_LEASE_NOT_PERMITTED');
      const cur = leases.get(p.p_service);
      if (cur && cur.live && cur.install !== p.p_install_id) throw httpRefusal('capture_lease_acquire', 'E_LEASE_HELD');
      fence += 1;
      const head = relay.heads.get(`artist:${p.p_artist_id}:${p.p_service}`) || null;
      const row = { lease_id: crypto.randomUUID(), fence, install: p.p_install_id, artist_id: p.p_artist_id, live: true, committed: [] };
      leases.set(p.p_service, row);
      return { lease_id: row.lease_id, fence, server_now: new Date(relay.clock).toISOString(), hard_expires_at: new Date(relay.clock + 45 * 60000).toISOString(), head_seq: head ? head.seq : 0, head_sha256: head ? head.sha256 : null };
    },
    capture_lease_heartbeat(p) {
      const l = [...leases.values()].find((x) => x.lease_id === p.p_lease_id);
      if (!l || !l.live || l.fence !== p.p_fence) throw httpRefusal('capture_lease_heartbeat', 'E_LEASE_LOST', 'expired: no_heartbeat');
      return { ok: true, lease_id: l.lease_id, fence: l.fence, server_now: new Date(relay.clock).toISOString() };
    },
    capture_lease_release(p) {
      const l = [...leases.values()].find((x) => x.lease_id === p.p_lease_id);
      if (!l || !l.live) return { already: true, end_reason: 'no_heartbeat' };
      l.live = false;
      l.endedAt = tick();
      return { already: false, end_reason: p.p_reason };
    },
    capture_leases_status() { return []; },
    service_edition_commit(p) {
      if (p.p_org_id !== relay.orgId) throw editionErr('E_EDITION_NOT_ENTITLED', 'org');
      const d = deviceOf(p.p_install_id);
      if (!d || d.revoked || d.streaming === false) throw httpRefusal('service_edition_commit', 'E_SERVICE_NOT_PERMITTED');
      const m = SVC_RE.exec(String(p.p_partition_key));
      if (!m) throw editionErr('E_EDITION_PARTITION_INVALID', p.p_partition_key);
      const [, artistId, service] = m;
      if (!(p.p_seq === p.p_base_seq + 1 && p.p_base_seq >= 0)) throw editionErr('E_EDITION_BAD_ARGUMENT', 'seq');
      if (p.p_object_path !== `${relay.orgId}/${artistId}/svc-${service}-${p.p_seq}.sae`) throw editionErr('E_EDITION_PATH_INVALID', 'path');
      if (!/^[0-9a-f]{64}$/.test(String(p.p_sha256))) throw editionErr('E_EDITION_HASH_INVALID', 'sha');
      if (Buffer.from(String(p.p_signature || ''), 'base64').length !== 64) throw editionErr('E_EDITION_SIGNATURE_INVALID', 'sig');
      const meta = p.p_manifest_meta || {};
      if (Object.keys(meta).some((k) => !['format', 'writer_head', 'built_at', 'as_of'].includes(k))) throw editionErr('E_EDITION_MANIFEST_INVALID', 'meta');
      const head = relay.heads.get(p.p_partition_key) || null;
      if (head && p.p_seq === head.seq && p.p_sha256 === head.sha256 && head.lease_id === p.p_lease_id && head.fence === p.p_fence && head.writer_device_id === d.id) {
        return { partition_key: p.p_partition_key, seq: head.seq, sha256: head.sha256, committed_at: head.committed_at, replayed: true };
      }
      const l = leases.get(service);
      if (!l || l.lease_id !== p.p_lease_id || l.fence !== p.p_fence || !l.live) throw httpRefusal('service_edition_commit', 'E_LEASE_LOST');
      if (l.install !== p.p_install_id) throw httpRefusal('service_edition_commit', 'E_LEASE_NOT_HOLDER');
      // Review N1: no artist binding; the partition's artist must be visible to the holder.
      if (relay.hiddenArtists && relay.hiddenArtists.has(artistId)) throw httpRefusal('service_edition_commit', 'E_LEASE_ARTIST_FORBIDDEN');
      if (p.p_base_seq !== (head ? head.seq : 0)) throw httpRefusal('service_edition_commit', 'E_SERVICE_BASE_STALE', `base_seq ${p.p_base_seq} is not the current head seq ${head ? head.seq : 0}`);
      if (relay.log.some((x) => x.sha256 === p.p_sha256 && !(x.partition_key === p.p_partition_key && x.seq === p.p_seq))) throw editionErr('E_EDITION_OBJECT_REUSED', 'sha');
      // 0014: the trigger on edition_heads.
      const change = openChangeFor(p.p_partition_key);
      if (change) {
        if (change.ownerDeviceId !== d.id) {
          const a = artistName(artistId);
          throw httpRefusal('service_edition_commit', 'E_SERVICE_PAUSED', `${change.ownerName} is reorganising ${a}; captures for ${a} are paused until it finishes`);
        }
        if (!change.baseRequires) throw httpRefusal('service_edition_commit', 'E_STRUCTURAL_BASE_FIRST');
      }
      const floor = floors.get(p.p_partition_key);
      gates.set(p.p_partition_key, { seq: p.p_seq, requires_base: { ...((floor && floor.requires) || {}) }, change_id: change ? change.id : null });
      const committedAt = tick();
      const row = {
        partition_key: p.p_partition_key, artist_id: artistId, seq: p.p_seq, object_path: p.p_object_path, sha256: p.p_sha256,
        size_bytes: p.p_size_bytes, signature: p.p_signature, writer_device_id: d.id, manifest_meta: meta, committed_at: committedAt,
        lease_id: p.p_lease_id, fence: p.p_fence,
        // Review F2: the sender's authority snapshot, recorded at commit time.
        sender_device_id: d.id, sender_public_key: d.publicKey, sender_role: d.role || (d.writer ? 'owner' : 'manager'),
      };
      relay.heads.set(p.p_partition_key, row);
      relay.log.push({ ...row, pruned_at: null });
      l.committed.push(p.p_seq);
      return { partition_key: p.p_partition_key, seq: p.p_seq, base_seq: p.p_base_seq, sha256: p.p_sha256, committed_at: committedAt, replayed: false };
    },
    structural_change_open(p) {
      const d = deviceOf(p.p_install_id);
      if (!d || d.revoked || !d.writer) throw httpRefusal('structural_change_open', 'E_STRUCTURAL_NOT_WRITER');
      const parts = [...new Set(p.p_partitions || [])].sort();
      if (!p.p_change_id || !parts.length || !/^[a-z_]{1,32}$/.test(String(p.p_tool || '')) || !p.p_label) throw httpRefusal('structural_change_open', 'E_STRUCTURAL_BAD_ARGUMENT');
      const prev = changes.get(p.p_change_id);
      if (prev) {
        if (prev.ownerDeviceId !== d.id) throw httpRefusal('structural_change_open', 'E_STRUCTURAL_BAD_ARGUMENT');
        if (prev.state !== 'open') throw httpRefusal('structural_change_open', 'E_STRUCTURAL_CLOSED');
        return { change_id: prev.id, state: prev.state, start_heads: prev.startHeads, opened_at: prev.openedAt, replayed: true };
      }
      if ([...changes.values()].some((c) => c.state === 'open')) throw httpRefusal('structural_change_open', 'E_STRUCTURAL_BUSY');
      const startHeads = {};
      for (const pk of parts) {
        const m = SVC_RE.exec(pk);
        if (!m) throw httpRefusal('structural_change_open', 'E_STRUCTURAL_BAD_ARGUMENT', `${pk} is not a service partition`);
        if (!leaseLive(m[2], p.p_install_id)) throw httpRefusal('structural_change_open', 'E_STRUCTURAL_LEASES', `the ${m[2]} lease is not held by this device`);
        const h = relay.heads.get(pk);
        startHeads[pk] = h ? h.seq : 0;
      }
      const c = {
        id: p.p_change_id, ownerDeviceId: d.id, ownerName: nameOfDevice(d), tool: p.p_tool, label: p.p_label,
        partitions: parts, artistIds: [...new Set(parts.map((x) => SVC_RE.exec(x)[1]))], startHeads, baseRequires: null,
        state: 'open', openedAt: tick(),
      };
      changes.set(c.id, c);
      return { change_id: c.id, state: 'open', start_heads: startHeads, opened_at: c.openedAt, replayed: false };
    },
    structural_change_set_base(p) {
      const c = ownedChange('structural_change_set_base', p);
      if (c.state !== 'open') throw httpRefusal('structural_change_set_base', 'E_STRUCTURAL_CLOSED');
      const req = p.p_requires && typeof p.p_requires === 'object' ? p.p_requires : null;
      if (!req) throw httpRefusal('structural_change_set_base', 'E_STRUCTURAL_BAD_ARGUMENT');
      for (const [k, v] of Object.entries(req)) {
        if (!/^artist:[0-9a-f-]{36}$/.test(k) || !Number.isInteger(v) || v < 0) throw httpRefusal('structural_change_set_base', 'E_STRUCTURAL_BAD_ARGUMENT');
        const h = relay.heads.get(k);
        if ((h ? h.seq : 0) < v) throw httpRefusal('structural_change_set_base', 'E_STRUCTURAL_BASE_MISSING');
      }
      c.baseRequires = mergeMax(c.baseRequires, req);
      for (const pk of c.partitions) {
        const f = floors.get(pk);
        floors.set(pk, { requires: mergeMax(f && f.requires, c.baseRequires), change_id: c.id });
      }
      return { change_id: c.id, base_requires: c.baseRequires };
    },
    structural_change_complete(p) {
      const c = ownedChange('structural_change_complete', p);
      if (c.state === 'completed') return { change_id: c.id, state: 'completed', replayed: true };
      if (c.state !== 'open') throw httpRefusal('structural_change_complete', 'E_STRUCTURAL_CLOSED');
      if (!c.baseRequires) throw httpRefusal('structural_change_complete', 'E_STRUCTURAL_BASE_FIRST');
      c.state = 'completed';
      c.endedAt = tick();
      return { change_id: c.id, state: 'completed', replayed: false };
    },
    structural_change_abandon(p) {
      const d = deviceOf(p.p_install_id);
      if (!d || d.revoked || !(d.writer || d.admin)) throw httpRefusal('structural_change_abandon', 'E_STRUCTURAL_NOT_WRITER');
      const c = changes.get(p.p_change_id);
      if (!c) return { change_id: p.p_change_id, state: 'missing' };
      if (c.state === 'abandoned') return { change_id: c.id, state: 'abandoned', replayed: true };
      if (c.state !== 'open') throw httpRefusal('structural_change_abandon', 'E_STRUCTURAL_CLOSED');
      const moved = c.partitions.filter((pk) => { const h = relay.heads.get(pk); return h && h.seq > (c.startHeads[pk] || 0); });
      if (moved.length) throw httpRefusal('structural_change_abandon', 'E_STRUCTURAL_ADVANCED', `${moved.join(', ')} already moved; the change can only be finished`);
      c.state = 'abandoned';
      c.endedAt = tick();
      return { change_id: c.id, state: 'abandoned', replayed: false, by_owner_device: c.ownerDeviceId === d.id };
    },
    structural_changes_status(p) {
      if (p.p_org_id !== relay.orgId) throw editionErr('E_EDITION_NOT_ENTITLED', 'org');
      return [...changes.values()].filter((c) => c.state === 'open').map((c) => ({
        change_id: c.id, state: c.state, owner_name: c.ownerName, owner_is_me: false, tool: c.tool, label: c.label,
        artist_names: c.artistIds.map(artistName).sort(), partitions: c.partitions.slice(), base_recorded: !!c.baseRequires,
        opened_at: c.openedAt, server_now: new Date(relay.clock).toISOString(),
      }));
    },
    service_partition_gates(p) {
      if (p.p_org_id !== relay.orgId) throw editionErr('E_EDITION_NOT_ENTITLED', 'org');
      const me = deviceOf(p.p_install_id);
      const keys = new Set([...gates.keys()]);
      for (const c of changes.values()) if (c.state === 'open') for (const pk of c.partitions) keys.add(pk);
      return [...keys].sort().map((pk) => {
        const g = gates.get(pk) || null;
        const o = openChangeFor(pk);
        const f = floors.get(pk) || null;
        const gc = g && g.change_id ? changes.get(g.change_id) : null;
        const fc = f && f.change_id ? changes.get(f.change_id) : null;
        return {
          partition_key: pk, seq: g ? g.seq : null, requires_base: g ? { ...g.requires_base } : null,
          change_id: g ? g.change_id : null, change_state: gc ? gc.state : null,
          paused: !!o, paused_by_me: !!(o && me && o.ownerDeviceId === me.id), owner_name: o ? o.ownerName : null,
          artist_name: artistName(SVC_RE.exec(pk)[1]), update_owner: ownerNameOf(gc || fc),
        };
      });
    },
    edition_heads_since_v2(p) {
      if (p.p_org_id !== relay.orgId) throw editionErr('E_EDITION_NOT_ENTITLED', 'org');
      const since = p.p_since ? Date.parse(p.p_since) : null;
      return [...relay.heads.values()]
        .filter((h) => since === null || Date.parse(h.committed_at) > since)
        .sort((a, b) => a.committed_at.localeCompare(b.committed_at) || a.partition_key.localeCompare(b.partition_key))
        .map((h) => {
          const m = SVC_RE.exec(h.partition_key);
          const kind = h.partition_key === 'org' ? 'org' : m ? 'service' : 'base';
          const d = deviceById(h.writer_device_id);
          // Review F2: a service head is judged by its commit-time snapshot,
          // never by the sender device's CURRENT status or key.
          if (kind === 'service') {
            return {
              ...h, kind, service: m[2], writer_device_id: h.sender_device_id || null,
              writer_public_key: h.sender_public_key || null, sender_public_key: h.sender_public_key || null,
              writer_active: !!(h.sender_device_id && h.sender_public_key),
            };
          }
          return {
            lease_id: null, fence: null, ...h, kind, service: null,
            writer_public_key: d ? d.publicKey : null, sender_public_key: d ? d.publicKey : null, writer_active: !!(d && !d.revoked && d.writer),
          };
        });
    },
  };

  const STRUCTURAL_RPCS = new Set(['structural_change_open', 'structural_change_set_base', 'structural_change_complete',
    'structural_change_abandon', 'structural_changes_status', 'service_partition_gates']);
  relay.rpc = async (name, params) => {
    if (name === 'edition_artist_ensure') {
      const r = await baseRpc(name, params);
      if (r && r.artist_id && params && params.p_display_name) relay.artistNames.set(r.artist_id, String(params.p_display_name));
      return r;
    }
    if (relay.noStructural && STRUCTURAL_RPCS.has(name)) {
      relay.calls.push(`rpc:${name}`);
      const e = new Error('relay answered HTTP 404: {"code":"PGRST202","message":"Could not find the function"}');
      e.code = 'E_RELAY_HTTP'; e.status = 404;
      throw e;
    }
    if (name === 'edition_heads_since') {
      const rows = await baseRpc(name, params);
      return rows.filter((h) => !String(h.partition_key).includes(':') || /^artist:[^:]+$/.test(h.partition_key));
    }
    if (!extra[name]) return baseRpc(name, params);
    relay.calls.push(`rpc:${name}`);
    if (relay.offline) { const e = new Error('E_RELAY_OFFLINE -- relay unreachable'); e.code = 'E_RELAY_OFFLINE'; throw e; }
    if (relay.failOnce && relay.failOnce[name]) { const code = relay.failOnce[name]; delete relay.failOnce[name]; const e = new Error(`${code} -- injected`); e.code = code; throw e; }
    const out = JSON.parse(JSON.stringify(extra[name](params || {})));
    // relay.dropReplyOnce = name: the call LANDS, its answer is lost.
    if (relay.dropReplyOnce === name) { relay.dropReplyOnce = null; const e = new Error('E_RELAY_OFFLINE -- reply lost'); e.code = 'E_RELAY_OFFLINE'; throw e; }
    return out;
  };
  return relay;
}

module.exports = { createFakeServiceRelay };
