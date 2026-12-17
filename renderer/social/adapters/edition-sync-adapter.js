// adapters/edition-sync-adapter.js — the ONE renderer door to published-editions
// sync (PLAN-SYNC-1.7 §9 / U9, 2026-09-30).
//
// Everything the reader UI knows about editions comes through here: the
// freshness strip, the Status "Team sync" row (status-sync-adapter.js), the
// Welcome sync step (welcome-sync-progress.js) and the Settings › Sync
// "Editions" panel. Pure shaping functions plus three thin bridge calls.
//
// BRIDGE (provided by the later wiring unit; every piece may be ABSENT, which
// this adapter treats as "sync off" — never an error, never a blank screen):
//   window.api.sync.editionStatus()  → EditionStatus (service.status() verbatim,
//                                      optionally plus writerLabel/writerName)
//   window.api.sync.publishNow()     → publisher result ({ status, … })
//   window.api.sync.checkNow()       → receiver result ({ status, … })
//   window.api.sync.onEditionChanged(cb) → unsubscribe   (main sends
//                                      'sync:edition-changed' after each apply
//                                      or publish)
//
// No network, no Node, no HTML here.

/**
 * @typedef {Object} EditionError
 * @property {string} code        e.g. 'E_EDITION_COMPAT', 'E_RELAY_PAUSED', 'E_RELAY_OFFLINE'
 * @property {string} [message]
 * @property {number} [seq]
 * @property {string} [at]        ISO
 *
 * @typedef {Object} ReceiverPartition   one applied (or refused) partition on a reader
 * @property {string} [localPartition]   'org' | 'artist:<accountId>'
 * @property {string|null} [artistId]    server artist uuid
 * @property {number} [appliedSeq]
 * @property {string} [sha256]
 * @property {number|null} [sizeBytes]
 * @property {Object<string,string>} [asOf]  platform_key → newest capture ISO (manifest as_of)
 * @property {string|null} [writerHead]
 * @property {string|null} [builtAt]
 * @property {string|null} [committedAt]
 * @property {string|null} [writerDeviceId]
 * @property {string} [appliedAt]        ISO — download/apply time (NEVER shown as "as of")
 * @property {string} [lastCheckAt]
 * @property {EditionError|null} [lastError]
 *
 * @typedef {Object} PublisherPartition
 * @property {number} [seq]
 * @property {string} [sha256]
 * @property {number|null} [sizeBytes]
 * @property {string|null} [committedAt]
 * @property {string} [objectPath]
 * @property {*} [error]
 *
 * @typedef {Object} EditionStatus       createEditionSyncService().status()
 * @property {'writer'|'reader'|'off'} role
 * @property {{ state: 'idle'|'scheduled'|'publishing'|'skipped'|'error', lastPublishAt: string|null,
 *   lastResult: Object|null, lastError: EditionError|null,
 *   partitions: Object<string,PublisherPartition>,
 *   pending: Array<{partition:string, seq:number, uploaded:boolean}> }} publisher
 * @property {{ cursor: string|null, lastCheckAt: string|null, lastError: EditionError|null,
 *   partitions: Object<string,ReceiverPartition> }} receiver
 * @property {{ state: 'idle'|'ok'|'paused'|'offline'|'signed_out'|'not_member'|'error',
 *   at: string|null, lastOkAt: string|null, code: string|null,
 *   evidenceWriter: boolean|null, beats: number }} heartbeat
 * @property {string} [writerLabel]  OPTIONAL (wiring unit): the writer's display name from the
 *                                   org roster / device label, e.g. "Alec". Absent → "the capture Mac".
 * @property {Object<string,string>} [deviceLabels] OPTIONAL: writer_device_id → label
 */

import { fmtRelative, JUST_NOW } from '../lib/passport-format.js';
import { normalizeSafety } from './sync-safety-normalize.js';

export const FALLBACK_WRITER_LABEL = 'the owner’s Mac';
export const STALE_DAYS = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
// Heartbeat answers that mean "this Mac is set up but has no standing right now".
const LOST_STANDING = new Set(['paused', 'offline', 'not_member', 'signed_out', 'error']);

// Sources whose silence means "this collector stopped". Anything else in a manifest
// as_of (pitch stats from SubmitHub / Groover, one-off release tables) is sporadic by
// nature and must never raise the "lagging" warning. Value = days of silence tolerated.
const LAG_DAYS = Object.freeze({
  spotify: 8, spotifyforartists: 8, apple: 8, applemusic: 8, amazon: 8, amazonmusic: 8, pandora: 8,
  tiktok: 8, instagram: 8, facebook: 8, youtube: 8, youtubemusic: 8, twitter: 8, x: 8, threads: 8,
  soundcloud: 8, twitch: 8,
});
function _srcKey(key) { return String(key || '').toLowerCase().replace(/_\d+$/, '').replace(/[^a-z0-9]/g, ''); }

const PLATFORM_WORDS = Object.freeze({
  spotify: 'Spotify', spotify_artists: 'Spotify for Artists', apple: 'Apple Music', apple_music: 'Apple Music',
  amazon: 'Amazon Music', amazon_music: 'Amazon Music', pandora: 'Pandora', tiktok: 'TikTok',
  instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', youtube_music: 'YouTube Music',
  twitter: 'X', x: 'X', threads: 'Threads', soundcloud: 'SoundCloud', twitch: 'Twitch',
  applemusic: 'Apple Music', amazonmusic: 'Amazon Music', youtubemusic: 'YouTube Music', spotifyforartists: 'Spotify for Artists',
  submithub: 'SubmitHub', groover: 'Groover', dailyplaylists: 'Daily Playlists',
});

function _obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function _str(v) { return typeof v === 'string' && v.trim() ? v.trim() : null; }
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A bare calendar day ("2026-09-19") is a local DAY, not a UTC midnight. */
function _isDateOnly(iso) { return typeof iso === 'string' && DATE_ONLY.test(iso); }
function _ms(iso) {
  if (typeof iso !== 'string' || !iso) return null;
  const m = DATE_ONLY.exec(iso);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isFinite(d.getTime()) && d.getMonth() === Number(m[2]) - 1 ? d.getTime() : null;
  }
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function _bridge(api) {
  const a = api !== undefined ? api : (typeof window !== 'undefined' ? window.api : null);
  const s = a && a.sync;
  return s && typeof s === 'object' ? s : null;
}

/** True when the bridge exposes editionStatus (sync wired). */
export function editionBridgeAvailable(api) {
  const s = _bridge(api);
  return !!(s && typeof s.editionStatus === 'function');
}

/**
 * normalizeEditionStatus(raw) → EditionStatus | null. null = sync off / unreadable.
 * Tolerates { ok, status } envelopes and partial objects.
 */
export function normalizeEditionStatus(raw) {
  let r = _obj(raw);
  if (r.status && typeof r.status === 'object' && !r.role) r = _obj(r.status);
  const role = r.role === 'writer' || r.role === 'reader' ? r.role : (r.role === 'off' ? 'off' : null);
  if (!role) return null;
  const pub = _obj(r.publisher);
  const rec = _obj(r.receiver);
  const hb = _obj(r.heartbeat);
  return {
    role,
    publisher: {
      state: _str(pub.state) || 'idle',
      lastPublishAt: _str(pub.lastPublishAt),
      lastResult: pub.lastResult && typeof pub.lastResult === 'object' ? pub.lastResult : null,
      lastError: pub.lastError && typeof pub.lastError === 'object' ? pub.lastError : null,
      partitions: _obj(pub.partitions),
      pending: Array.isArray(pub.pending) ? pub.pending : [],
      // fix16 w-ui: when the publisher will try again after a cycle that left work undone.
      nextRetryAt: _str(pub.nextRetryAt),
    },
    receiver: {
      cursor: _str(rec.cursor),
      lastCheckAt: _str(rec.lastCheckAt),
      lastError: rec.lastError && typeof rec.lastError === 'object' ? rec.lastError : null,
      partitions: _obj(rec.partitions),
      // Artist partitions the team removed (archived or deleted) — local partition names.
      retired: Array.isArray(rec.retired) ? rec.retired.filter((v) => typeof v === 'string') : [],
      // FU-BOOT: the team this Mac left when it switched org (edition-receiver.js).
      previousOrg: _normPreviousOrg(rec.previousOrg),
    },
    // FU-BOOT: the last server-confirmed role main remembers
    // (electron/shared/edition-confirmed-role.js), for when the live role is
    // not known yet (booting, offline, relay asleep).
    confirmedRole: r.confirmedRole === 'reader' || r.confirmedRole === 'writer' ? r.confirmedRole : null,
    demotionHold: _normHold(r.demotionHold),
    heartbeat: {
      state: _str(hb.state) || 'idle',
      at: _str(hb.at),
      lastOkAt: _str(hb.lastOkAt),
      code: _str(hb.code),
      evidenceWriter: typeof hb.evidenceWriter === 'boolean' ? hb.evidenceWriter : null,
      beats: Number.isFinite(hb.beats) ? hb.beats : 0,
    },
    writerLabel: _str(r.writerLabel) || _str(r.writerName),
    deviceLabels: _obj(r.deviceLabels),
    // release-18 insights (fix round 2): what this Mac has APPLIED from the
    // team, as one comparable string — see editionAppliedMark.
    appliedMark: editionAppliedMark(r),
    // 1.8.3 safety net: what the team's updates and this Mac's own sends set aside.
    safety: normalizeSafety(r),
  };
}

/**
 * editionAppliedMark(rawStatus) → a string that changes exactly when a team
 * edition (base or per-service) is applied on this Mac: every receiver
 * partition's applied sequence and hash, sorted. Heartbeats, checks and
 * errors (lastCheckAt, lastError, waiting) never move it, so a caller can
 * re-read its numbers on a real arrival and not on every status poll.
 */
export function editionAppliedMark(raw) {
  const r = _obj(raw);
  const parts = [];
  const add = (prefix, partitions) => {
    const p = _obj(partitions);
    for (const k of Object.keys(p)) {
      const v = _obj(p[k]);
      if (v.appliedSeq == null && v.sha256 == null) continue;
      parts.push(`${prefix}${k}:${v.appliedSeq == null ? '' : String(v.appliedSeq)}:${v.sha256 == null ? '' : String(v.sha256)}`);
    }
  };
  add('b/', _obj(r.receiver).partitions);
  add('s/', _obj(_obj(r.serviceEditions).receiver).partitions);
  return parts.sort().join('|');
}

function _normPreviousOrg(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const dropped = Array.isArray(p.dropped) ? p.dropped.filter((v) => typeof v === 'string') : [];
  const kept = p.keptLocalRows && typeof p.keptLocalRows === 'object' ? p.keptLocalRows : {};
  const keptRows = Object.values(kept).reduce((n, v) => n + (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0), 0);
  return { dropped, keptRows, at: _str(p.at) };
}

// fix16 w-ui: the service's demotion hold (edition-sync-service.js status()):
// the local partitions whose team updates wait because this Mac holds its own
// changes to them (after it stopped being the writer, re-joined, or switched
// team). null when nothing is held.
function _normHold(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return null;
  const parts = Array.isArray(h.partitions) ? h.partitions.filter((v) => typeof v === 'string') : [];
  const kind = h.kind === 'rejoin' || h.kind === 'org_switch' ? h.kind : 'demotion';
  return {
    kind,
    partitions: parts,
    unknown: h.unknown === true,
    at: _str(h.at),
    backupPath: _str(h.backupPath),
    backupError: _str(h.backupError),
  };
}

/** loadEditionStatus(api?) → EditionStatus | null. Never throws. */
export async function loadEditionStatus(api) {
  const s = _bridge(api);
  if (!s || typeof s.editionStatus !== 'function') return null;
  try {
    return normalizeEditionStatus(await s.editionStatus());
  } catch (_) {
    return null;
  }
}

/** The edition role this Mac plays: 'writer' | 'reader' | 'off'. */
export function editionRoleOf(status) {
  return status && (status.role === 'writer' || status.role === 'reader') ? status.role : 'off';
}

/**
 * The role the owner-data gate uses (FU-BOOT): the live role when the service
 * has one, else a CONFIRMED reader that main remembers — so a reader Mac that
 * is booting or offline never shows owner-data controls main would refuse.
 * Only a positive "reader" counts, the same rule as
 * electron/shared/edition-confirmed-role.js isConfirmedReader.
 */
export function editionGateRoleOf(status) {
  const live = editionRoleOf(status);
  if (live !== 'off') return live;
  return status && status.confirmedRole === 'reader' ? 'reader' : 'off';
}

async function _call(api, name) {
  const s = _bridge(api);
  if (!s || typeof s[name] !== 'function') return { ok: false, status: 'unavailable' };
  try {
    const r = _obj(await s[name]());
    const st = _str(r.status) || 'ok';
    return { ok: st === 'ok' || st === 'partial', status: st, code: _str(r.code), reason: _str(r.reason) };
  } catch (e) {
    return { ok: false, status: 'error', code: (e && e.code) || null };
  }
}

/**
 * The machine-local switch behind "Share numbers with the team" (settings.editionSync).
 * Read and written through the ordinary validated settings channel.
 */
export const EDITION_SYNC_SETTING_KEY = 'editionSync';

function _settingsApi(api) {
  const a = api !== undefined ? api : (typeof window !== 'undefined' ? window.api : null);
  return a && a.settings && typeof a.settings === 'object' ? a.settings : null;
}

/** loadEditionSyncEnabled(api?) → boolean. Never throws; unreadable = off. */
export async function loadEditionSyncEnabled(api) {
  const s = _settingsApi(api);
  if (!s || typeof s.load !== 'function') return false;
  try {
    const v = await s.load();
    const raw = v && typeof v === 'object' && v.settings && typeof v.settings === 'object' ? v.settings : v;
    return !!raw && raw[EDITION_SYNC_SETTING_KEY] === true;
  } catch (_) {
    return false;
  }
}

/** setEditionSyncEnabled(on, api?) → { ok, code? }. Strictly boolean; never throws. */
export async function setEditionSyncEnabled(on, api) {
  const s = _settingsApi(api);
  if (!s || typeof s.patch !== 'function') return { ok: false, code: 'E_SETTINGS_API_UNAVAILABLE' };
  try {
    const res = await s.patch({ [EDITION_SYNC_SETTING_KEY]: on === true });
    return res && res.success === true ? { ok: true } : { ok: false, code: (res && res.code) || 'E_SETTINGS_PATCH_FAILED' };
  } catch (e) {
    return { ok: false, code: (e && e.code) || 'E_SETTINGS_PATCH_FAILED' };
  }
}

/** The one short status line beside the switch. Off = no line. */
export function editionSwitchLine(status) {
  const role = editionRoleOf(status);
  if (role === 'writer') return 'Sends after each sweep';
  if (role === 'reader') return `Receives from ${writerLabelOf(status)}`;
  return '';
}

/** "Publish now" (writer). → { ok, status, code?, reason? } */
export function publishEditionNow(api) { return _call(api, 'publishNow'); }
/** "Check now" (reader). → { ok, status, code?, reason? } */
export function checkEditionNow(api) { return _call(api, 'checkNow'); }

// fix16 w-ui: the reader's two recovery choices ('sync:release-demotion-hold',
// 'sync:reset-partition'). Main refuses both while a sweep or an apply runs
// (E_SYNC_BUSY / E_EDITION_BUSY) and keeps a backup first.
async function _recovery(api, name, arg) {
  const s = _bridge(api);
  if (!s || typeof s[name] !== 'function') return { ok: false, error: 'unavailable', backupPath: null };
  try {
    const r = _obj(arg === undefined ? await s[name]() : await s[name](arg));
    return { ok: r.ok === true, error: r.ok === true ? null : (_str(r.code) || _str(r.error) || 'failed'), backupPath: _str(r.backupPath) };
  } catch (e) {
    return { ok: false, error: (e && e.code) || 'failed', backupPath: null };
  }
}
/** "Use the team's data". → { ok, error, backupPath } */
export function releaseDemotionHold(api) { return _recovery(api, 'releaseDemotionHold'); }
/** "Replace this Mac's copy with the team's" for one receiver partition. → { ok, error, backupPath } */
export function resetPartitionFromTeam(partition, api) {
  if (typeof partition !== 'string' || !/^(org|artist:[^\s]+)$/.test(partition)) return Promise.resolve({ ok: false, error: 'E_BAD_PARTITION', backupPath: null });
  return _recovery(api, 'resetPartitionFromTeam', partition);
}

/** Subscribe to 'sync:edition-changed'. → unsubscribe (a no-op when absent). */
export function onEditionChanged(cb, api) {
  const s = _bridge(api);
  if (!s || typeof s.onEditionChanged !== 'function' || typeof cb !== 'function') return () => {};
  try {
    const off = s.onEditionChanged(cb);
    return typeof off === 'function' ? off : () => {};
  } catch (_) {
    return () => {};
  }
}

// ── shaping ─────────────────────────────────────────────────────────────────

/** The writer's display name: status label → device label → "the capture Mac". Never "this Mac". */
export function writerLabelOf(status) {
  const st = status || {};
  const label = _str(st.writerLabel);
  if (label && !/^this (mac|device)$/i.test(label)) return label;
  const labels = _obj(st.deviceLabels);
  const parts = Object.values(_obj(st.receiver && st.receiver.partitions));
  for (const p of parts) {
    const l = p && p.writerDeviceId ? _str(labels[p.writerDeviceId]) : null;
    if (l && !/^this (mac|device)$/i.test(l)) return l;
  }
  return FALLBACK_WRITER_LABEL;
}

/** Applied receiver partitions (appliedSeq known). */
function _applied(status) {
  const parts = _obj(status && status.receiver && status.receiver.partitions);
  return Object.entries(parts).filter(([, p]) => p && Number.isFinite(p.appliedSeq)).map(([k, p]) => ({ key: k, ...p }));
}

const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Every (partition, source) capture time in the applied manifests, clamped so a
 * clock that runs ahead cannot claim a capture from the future. The ceiling is
 * when THIS Mac applied the partition (else now); a clamped entry is flagged.
 */
function _localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function _captureEntries(status, now = Date.now(), artistId = null) {
  const out = [];
  let parts = _applied(status);
  const scoped = artistId != null && artistId !== '' ? parts.filter((p) => p.key === `artist:${artistId}` || p.localPartition === `artist:${artistId}`) : [];
  if (scoped.length) parts = scoped; // the open artist's own captures; no partition for them = the whole roster
  for (const p of parts) {
    // Never later than now: a Mac whose clock ran ahead at apply time cannot vouch for a future capture.
    const ceil = Math.min(_ms(p.appliedAt) != null ? _ms(p.appliedAt) : now, now);
    for (const [k, v] of Object.entries(_obj(p.asOf))) {
      let t = _ms(v);
      if (t == null) continue;
      let at = v; let clamped = false;
      if (_isDateOnly(v)) {
        // A bare day from a writer a few time zones ahead can be "tomorrow" here: a day of
        // slack, shown as today, no flag. Further out is a wrong clock: flagged, still a day.
        if (t > now + DAY_MS) { t = new Date(_ms(_localDay(ceil))).getTime(); at = _localDay(ceil); clamped = true; }
        else if (t > ceil) { t = _ms(_localDay(ceil)); at = _localDay(ceil); }
      } else if (t > ceil + FUTURE_TOLERANCE_MS) { t = ceil; at = new Date(ceil).toISOString(); clamped = true; }
      out.push({ partition: p.key, key: k, t, at, clamped, dataDay: _isDateOnly(v), plat: _platId(k) });
    }
  }
  return _collapsePlatforms(out);
}

/** "instagram_2" → the second account of a platform; the plain key is the first. */
function _platId(key) {
  const k = String(key || '').toLowerCase();
  const n = /_(\d+)$/.exec(k);
  return `${platformWord(k)}${n && n[1] !== '1' ? ` (account ${n[1]})` : ''}`;
}

/**
 * One row per platform per partition. A manifest can carry the same platform under
 * several keys (apple = capture time, applemusic = date of Apple's data): a real
 * capture time always beats a date-only data day, and the newest of each kind wins.
 */
function _collapsePlatforms(entries) {
  const best = new Map();
  for (const e of entries) {
    const id = `${e.partition}\u0000${e.plat}`;
    const b = best.get(id);
    const better = !b || (b.dataDay && !e.dataDay) || (b.dataDay === e.dataDay && e.t > b.t);
    if (better) best.set(id, e);
  }
  return [...best.values()];
}

/**
 * perSourceAsOf(status) → [{ key, label, at, clamped }] newest first — per
 * source, the OLDEST capture time across the applied partitions (the stalest
 * artist for that source), because the freshest one would hide a dead capture.
 */
export function perSourceAsOf(status, { now = Date.now(), artistId = null } = {}) {
  const worst = {};
  for (const e of _captureEntries(status, now, artistId)) {
    const w = worst[e.plat];
    if (!w) worst[e.plat] = { ...e, partitions: new Set([e.partition]) };
    else {
      w.partitions.add(e.partition);
      if (e.clamped) w.clamped = true;
      // A real capture time outranks a date-only data day for the same platform.
      if ((w.dataDay && !e.dataDay) || (w.dataDay === e.dataDay && e.t < w.t)) { w.t = e.t; w.at = e.at; w.dataDay = e.dataDay; w.partition = e.partition; w.key = e.key; }
    }
  }
  return Object.values(worst)
    .sort((x, y) => y.t - x.t || x.plat.localeCompare(y.plat))
    .map((w) => ({ key: w.key, label: w.plat, at: w.at, clamped: w.clamped, dataDay: !!w.dataDay, partition: w.partition, multi: w.partitions.size > 1 }));
}

export function platformWord(key) {
  const k = String(key || '').toLowerCase().replace(/_\d+$/, '');
  return PLATFORM_WORDS[k] || PLATFORM_WORDS[_srcKey(k)] || (k ? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ') : 'Unknown');
}

/** Newest capture ISO across all sources (manifest as_of), or null. */
export function newestCaptureAt(status, { now = Date.now(), artistId = null } = {}) {
  let best = null;
  for (const e of _captureEntries(status, now, artistId)) if (!best || e.t > best.t) best = e;
  return best ? best.at : null;
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

/** "Mon 28 Sep, 10:40" (local time). */
export function fmtCaptureTime(iso) {
  const t = _ms(iso);
  if (t == null) return '';
  const d = new Date(t);
  if (_isDateOnly(iso)) return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}`; // a day, no invented time
  return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "28 Sep" (local). */
export function fmtDay(iso) {
  const t = _ms(iso);
  if (t == null) return '';
  const d = new Date(t);
  return `${d.getDate()} ${MO[d.getMonth()]}`;
}

/** "just now" · "5 minutes ago" · "3 hours ago" · "2 days ago" (release-18:
 *  the shared Intl ladder, fmtRelative). '' when the instant is unknown. */
export function fmtAgo(iso, now) {
  const t = _ms(iso);
  if (t == null) return '';
  const nowMs = Number.isFinite(now) ? now : Date.now();
  return fmtRelative(new Date(Math.min(t, nowMs)).toISOString(), { now: nowMs, maxDays: Infinity }) || JUST_NOW;
}

// Reader partitions refused with a code the reader is told about
// (EDITION_PROBLEM_CODES), as local partition keys; scoped to one artist (and
// the org) when artistId is given. A clash that only waits for another
// artist's update (collision.localRows === 0) is left out.
function _refusedPartitions(status, artistId = null) {
  const out = [];
  for (const [pk, p] of Object.entries(_obj(status && status.receiver && status.receiver.partitions))) {
    const err = p && p.lastError;
    if (!err || !EDITION_PROBLEM_CODES.includes(err.code) || p.retired) continue;
    const clash = err.code === 'E_EDITION_COLLISION' ? _obj(err.collision) : {};
    if (clash.localRows === 0 && Array.isArray(clash.waitingFor) && clash.waitingFor.length) continue;
    const local = _str(p.localPartition) || pk;
    if (artistId != null && artistId !== '' && pk !== 'org' && pk !== `artist:${artistId}` && local !== `artist:${artistId}`) continue;
    out.push(pk === 'org' ? 'org' : local);
  }
  return out;
}

function _errorCodes(status) {
  const codes = [];
  const rec = (status && status.receiver) || {};
  if (rec.lastError && rec.lastError.code) codes.push({ code: rec.lastError.code, message: rec.lastError.message || '' });
  for (const p of Object.values(_obj(rec.partitions))) {
    if (p && p.lastError && p.lastError.code) codes.push({ code: p.lastError.code, message: p.lastError.message || '' });
  }
  return codes;
}

/**
 * deriveFreshness(status, { now }) → the strip model.
 *   { show:false } on a writer Mac, with sync off, or with no status.
 *   { show:true, state, tone, lead, figure, tail, sources:[{label, when}] }
 *     state ∈ ok | lagging | stale | compat | writer_old | paused | offline | not_member |
 *           signed_out | received | waiting | not_updating
 *     tone  ∈ quiet | warn | bad
 *   The figure is ALWAYS the newest capture time from the manifest as_of, never
 *   the download time.
 */
export function deriveFreshness(status, { now = Date.now(), artistId = null, lastConfirmedRole = null, ignoreWriterEvidence = false, artistNames = null } = {}) {
  if (!status) return { show: false };
  const role = editionRoleOf(status);
  if (role === 'writer') return { show: false };
  // Role 'off' on the capture Mac itself (relay asleep after a relaunch) is not a reader waiting
  // on data: a publish on record, or a remembered writer role, says this Mac is the sender.
  if (role === 'off' && !ignoreWriterEvidence && (lastConfirmedRole === 'writer' || (status.publisher && status.publisher.lastPublishAt))) return { show: false };
  const hb = (status.heartbeat && status.heartbeat.state) || 'idle';
  // Role 'off' is "not set up" ONLY while the service is idle. Once the heartbeat has
  // an answer (asleep, offline, refused, signed out) this Mac IS set up and has just
  // lost its standing; saying "not set up" would send the owner to redo setup.
  if (role === 'off' && !LOST_STANDING.has(hb)) return { show: false };
  const name = writerLabelOf(status);
  const newest = newestCaptureAt(status, { now, artistId });
  const figure = newest ? fmtCaptureTime(newest) : '';
  const entries = perSourceAsOf(status, { now, artistId });
  // A bare day is the date of the platform's data, not when a capture ran: never called a capture.
  // `at` and `dataDay` ride along (1.9 Task 20): the top bar's freshness pill
  // counts each source's age in days from them.
  const sources = entries.map((s) => ({ label: s.label, when: s.dataDay ? `data through ${fmtDay(s.at)}` : fmtCaptureTime(s.at), at: s.at || null, dataDay: !!s.dataDay }));
  const clamped = entries.some((s) => s.clamped);
  const checked = status.receiver && status.receiver.lastCheckAt ? fmtAgo(status.receiver.lastCheckAt, now) : '';
  const base = { show: true, sources, figure, writerLabel: name, ...(clamped ? { clamped: true } : {}) };
  const clampNote = clamped ? 'a capture time was ahead of this Mac’s clock' : '';
  // Role 'off' asserts no direction until the role is known: no "waiting for data from X" then.
  const noFigureTail = role === 'off' && lastConfirmedRole !== 'reader' ? 'this Mac’s team role shows once the relay answers' : `waiting for the first data from ${name}`;
  const asOfTail = [figure ? `showing data as of ${figure}` : noFigureTail, clampNote].filter(Boolean).join(' · ');
  const received = _applied(status).length > 0;

  if (role === 'off') {
    if (hb === 'paused') return { ...base, state: 'paused', tone: 'warn', lead: 'Team relay is asleep', tail: asOfTail };
    if (hb === 'offline') return { ...base, state: 'offline', tone: 'quiet', lead: 'Couldn’t reach the team relay', tail: asOfTail };
    if (hb === 'not_member') return { ...base, state: 'not_member', tone: 'warn', lead: 'This Mac is no longer on the team’s list', tail: 'ask the owner to add it again' };
    if (hb === 'error') return { ...base, state: 'unconfirmed', tone: 'warn', lead: 'Couldn’t confirm this Mac’s place on the team', tail: asOfTail };
    return { ...base, state: 'signed_out', tone: 'warn', lead: 'Signed out of the team', tail: 'sign in again to receive data' };
  }

  const errs = _errorCodes(status);
  const compat = errs.find((e) => e.code === 'E_EDITION_COMPAT');
  if (compat) {
    if (/publishing mac/i.test(compat.message)) {
      return { ...base, state: 'writer_old', tone: 'warn', lead: `${_possessive(name)} app needs updating`, tail: asOfTail };
    }
    return { ...base, state: 'compat', tone: 'warn',
      lead: newest ? `Update Fanmetrics to see data newer than ${fmtDay(newest)}` : 'Update Fanmetrics to see your team’s data',
      tail: newest ? asOfTail : '' };
  }
  if (hb === 'paused' || errs.some((e) => e.code === 'E_RELAY_PAUSED')) {
    return { ...base, state: 'paused', tone: 'warn', lead: 'Team relay is asleep', tail: asOfTail };
  }
  if (hb === 'offline' || errs.some((e) => e.code === 'E_RELAY_OFFLINE')) {
    return { ...base, state: 'offline', tone: 'quiet', lead: 'Couldn’t reach the team relay', tail: asOfTail };
  }
  // fix16 roles-welcome-r2-4: an artist this Mac keeps refusing (its own rows in
  // the way, a broken reference, ...) is never hidden behind another artist's
  // fresh capture, or behind "waiting for the first data". A clash that only
  // waits for another artist's next update heals by itself: not counted.
  const stuck = _refusedPartitions(status, artistId);
  if (stuck.length) {
    const one = stuck.length === 1 && /^artist:/.test(stuck[0]) && artistNames ? artistNames[stuck[0].slice(7)] : null;
    const lead = stuck.includes('org') ? 'The team’s artist list isn’t updating'
      : one ? `${one}’s data isn’t updating` : `${stuck.length === 1 ? 'One artist’s' : `${stuck.length} artists’`} data isn’t updating`;
    return { ...base, state: 'not_updating', tone: 'warn', lead, tail: [figure ? asOfTail : '', 'details in Status'].filter(Boolean).join(' · ') };
  }
  if (!newest) {
    // Data arrived but no capture time could be read: never "waiting".
    if (received) {
      return { ...base, state: 'received', tone: 'quiet', lead: `Received data from ${name}`, tail: ['capture time unknown', checked ? `checked ${checked}` : ''].filter(Boolean).join(' · ') };
    }
    return { ...base, state: 'waiting', tone: 'quiet', lead: `Waiting for the first data from ${name}`, tail: checked ? `checked ${checked}` : '' };
  }
  const tailChecked = [checked ? `checked ${checked}` : '', clampNote].filter(Boolean).join(' · ');
  const age = now - _ms(newest);
  if (age > STALE_DAYS * DAY_MS) {
    return { ...base, state: 'stale', tone: 'warn', lead: `No new data from ${name} since ${fmtDay(newest)}`, tail: tailChecked };
  }
  // The newest capture is fresh, but one source (or one artist) may have gone quiet.
  // Only collectors with a steady cadence count; sporadic sources (pitch stats) never do.
  // A date-only value is a data day that trails the capture by design, so it never counts.
  const lagging = entries.filter((s) => !s.dataDay && LAG_DAYS[_srcKey(s.key)] && now - _ms(s.at) > LAG_DAYS[_srcKey(s.key)] * DAY_MS);
  if (lagging.length) {
    const worst = lagging[lagging.length - 1];
    const more = lagging.length > 1 ? ` and ${lagging.length - 1} more` : '';
    // Across the roster the oldest-per-source rule hides WHICH artist is stale: name them.
    const who = worst.multi && artistNames && /^artist:/.test(worst.partition || '') ? artistNames[worst.partition.slice(7)] : null;
    return { ...base, state: 'lagging', tone: 'warn', laggingSources: lagging.map((s) => s.label),
      lead: `${worst.label}${who ? ` for ${who}` : ''}${more} last captured ${fmtDay(worst.at)}`, tail: [asOfTail, checked ? `checked ${checked}` : ''].filter(Boolean).join(' · ') };
  }
  return { ...base, state: 'ok', tone: 'quiet', lead: `As of ${_possessive(name)} capture`, tail: tailChecked };
}

function _possessive(name) {
  const n = String(name || FALLBACK_WRITER_LABEL);
  return /s$/i.test(n) ? `${n}’` : `${n}’s`;
}

/**
 * relabelThisMac(text, ctxOrLabel) — on a reader Mac, a collection surface that
 * says "this Mac" about the COLLECTING device names the writer instead. The
 * data keeps saying "this Mac" (parity); only the words shown change.
 */
export function relabelThisMac(text, { editionRole = 'off', collectRole = 'writer', writerLabel = null } = {}) {
  const s = String(text == null ? '' : text);
  if (editionRole !== 'reader' && collectRole !== 'reader') return s;
  const who = _str(writerLabel) && !/^this (mac|device)$/i.test(writerLabel) ? writerLabel : FALLBACK_WRITER_LABEL;
  return s.replace(/\b(on|from|by) this Mac\b/g, `$1 ${who}`).replace(/\bThis Mac\b/g, who.charAt(0).toUpperCase() + who.slice(1)).replace(/\bthis Mac\b/g, who);
}

/**
 * statusSyncFrom(status, { now }) → the Status "Team sync" row
 * (status-sync-adapter.js shape). Pure; no words except the peer label.
 */
export function statusSyncFrom(status, { now = Date.now() } = {}) {
  const role = editionRoleOf(status);
  if (role === 'off') {
    const f = deriveFreshness(status, { now, ignoreWriterEvidence: true });
    if (!f.show) return { state: 'not_set_up' };
    // Set up, but no standing right now: say what is wrong, never "Not set up yet".
    const m = { paused: ['bad', 'relay_paused', 'check_now'], offline: ['warn', 'relay_offline', 'check_now'],
      unconfirmed: ['warn', 'relay_error', 'check_now'],
      not_member: ['warn', 'not_member', null], signed_out: ['warn', 'signed_out', null] }[f.state] || ['unknown', null, 'check_now'];
    // A publish on record: this is the sending Mac, so the press is Publish, not Check.
    const sender = !!(status.publisher && status.publisher.lastPublishAt);
    return { state: m[0], direction: null, peerLabel: null, lastAt: newestCaptureAt(status, { now }), pendingCount: null,
      reason: m[1], fixAction: sender && m[2] === 'check_now' ? 'publish_now' : m[2], lastReceivedAt: null, lastSentAt: sender ? status.publisher.lastPublishAt : null };
  }
  const hb = (status.heartbeat && status.heartbeat.state) || 'idle';
  const lastReceivedAt = _applied(status).map((p) => p.appliedAt).filter((v) => _ms(v) != null).sort().pop() || null;
  const lastSentAt = status.publisher ? status.publisher.lastPublishAt || null : null;
  const pendingCount = status.publisher && Array.isArray(status.publisher.pending) ? status.publisher.pending.length : null;
  const common = { lastReceivedAt, lastSentAt };
  if (role === 'writer') {
    let state = 'ok'; let reason; let fixAction = null;
    if (hb === 'paused') { state = 'bad'; reason = 'relay_paused'; fixAction = 'wake_relay'; }
    else if (hb === 'offline') { state = 'warn'; reason = 'relay_offline'; fixAction = 'publish_now'; }
    else if (status.publisher.state === 'error') {
      state = 'bad'; reason = (status.publisher.lastError && status.publisher.lastError.code) || 'publish_error';
      // FU-BOOT: another Mac is the writer now; publishing again can't help.
      fixAction = reason === 'E_EDITION_NOT_WRITER' ? null : 'publish_now';
    }
    else if (!lastSentAt) { state = 'unknown'; reason = 'never_published'; fixAction = 'publish_now'; }
    const retryAt = status.publisher && _ms(status.publisher.nextRetryAt) != null ? status.publisher.nextRetryAt : null;
    return { state, direction: 'send', peerLabel: null, lastAt: lastSentAt, pendingCount, ...(reason ? { reason } : {}), fixAction, ...common, ...(retryAt ? { retryAt } : {}) };
  }
  const f = deriveFreshness(status, { now });
  const map = {
    ok: ['ok', null, null], lagging: ['warn', 'source_lag', 'check_now'], received: ['ok', null, null], stale: ['warn', 'stale', 'check_now'], compat: ['warn', 'update_app', 'update_app'],
    writer_old: ['warn', 'writer_app_old', null], paused: ['bad', 'relay_paused', 'wake_relay'],
    offline: ['warn', 'relay_offline', 'check_now'], waiting: ['unknown', 'waiting_first', 'check_now'],
    not_updating: ['warn', null, 'check_now'],
  };
  const [state, reason, fixAction] = map[f.state] || ['unknown', null, 'check_now'];
  const refused = _errorCodes(status).find((e) => e.code && !/^E_RELAY_|^E_EDITION_COMPAT$/.test(e.code));
  const out = { state: refused && state === 'ok' ? 'warn' : state, direction: 'receive', peerLabel: writerLabelOf(status),
    lastAt: newestCaptureAt(status, { now }), pendingCount: null, fixAction: refused && !fixAction ? 'check_now' : fixAction, ...common };
  const why = reason || (refused ? refused.code : null);
  if (why) out.reason = why;
  return out;
}

/** The partition refusals a reader is told about in plain words (fix16 sync-apply). */
export const EDITION_PROBLEM_CODES = Object.freeze([
  'E_EDITION_COLLISION', 'E_EDITION_SIDECAR', 'E_EDITION_APPLY', 'E_EDITION_FK', 'E_EDITION_ORG_PENDING',
]);

/**
 * editionAttentionFrom(status) → what needs the person on the Status screen.
 *   { hold: { kind, artists:[localPartition], org, unknown, backupPath, backupError } | null,
 *     problems: [{ partition, localPartition, code }],   reader partition refusals
 *     replaced: [{ partition, localPartition, rows, at }], reader rows a team update replaced
 *     retryAt: ISO | null,                                writer: the publisher's next try
 *     previousOrg: { artists, keptRows, at } | null,      left another team (shown for REPLACED_NOTE_DAYS)
 *     localOnly: number,                                  reader: artists here the team's list doesn't name
 *     retired: [localPartition] }                         reader: artists the team removed (for REPLACED_NOTE_DAYS after retiredAt)
 * Pure; no words. `partition` is the receiver key ('org' | 'artist:<server uuid>'),
 * exactly what resetPartitionFromTeam takes.
 */
// How long a "this Mac's own rows were replaced" note stays on Status.
export const REPLACED_NOTE_DAYS = 7;

export function editionAttentionFrom(status, { now = Date.now() } = {}) {
  const role = editionRoleOf(status);
  const out = { hold: null, problems: [], replaced: [], retryAt: null, previousOrg: null, localOnly: 0, retired: [] };
  if (!status) return out;
  // FU-BOOT: the team this Mac left, said for a week after the switch.
  const prev = status.receiver && status.receiver.previousOrg;
  const prevAt = prev ? _ms(prev.at) : null;
  if (prev && prevAt != null && now - prevAt <= REPLACED_NOTE_DAYS * 86400000 && (prev.dropped.length || prev.keptRows)) {
    out.previousOrg = { artists: prev.dropped.length, keptRows: prev.keptRows, at: prev.at };
  }
  const h = status.demotionHold;
  if (h && (h.partitions.length || h.unknown)) {
    out.hold = {
      kind: h.kind,
      artists: h.partitions.filter((p) => /^artist:/.test(p)),
      org: h.partitions.includes('org'),
      unknown: h.unknown === true,
      backupPath: h.backupPath || null,
      backupError: h.backupError || null,
    };
  }
  if (role === 'reader') {
    for (const [pk, p] of Object.entries(_obj(status.receiver && status.receiver.partitions))) {
      const code = p && p.lastError && p.lastError.code;
      if (!code || !EDITION_PROBLEM_CODES.includes(code) || (p && p.retired)) continue;
      // fix16 FU-APPLY: a clash names the partition (from the verified edition) and
      // how many of this Mac's rows clash, even before that partition ever applied.
      const clash = code === 'E_EDITION_COLLISION' ? _obj(p.lastError.collision) : {};
      const rows = Number.isInteger(clash.rows) && clash.rows > 0 ? clash.rows : null;
      // FU-APPLY critic M1: every clashing row sits in another artist's older team
      // copy (nothing of this Mac's own): it waits for that artist's update.
      const waitingFor = clash.localRows === 0 && Array.isArray(clash.waitingFor)
        ? clash.waitingFor.map(_str).filter((x) => x && /^artist:/.test(x)) : [];
      out.problems.push({
        partition: pk,
        localPartition: _str(p.localPartition) || (pk === 'org' ? 'org' : null) || (/^artist:/.test(_str(clash.partition) || '') ? _str(clash.partition) : null),
        code,
        ...(rows ? { rows } : {}),
        ...(waitingFor.length ? { waitingFor } : {}),
      });
    }
    out.problems.sort((a, b) => (a.partition === 'org' ? -1 : b.partition === 'org' ? 1 : a.partition.localeCompare(b.partition)));
    // fix16 mop-up (edition-read-r1-5): rows this Mac held on its own that a
    // team update replaced, for REPLACED_NOTE_DAYS after it happened.
    for (const [pk, p] of Object.entries(_obj(status.receiver && status.receiver.partitions))) {
      const counts = _obj(p && p.readerRowsReplaced);
      const rows = Object.values(counts).reduce((n, v) => n + (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0), 0);
      const at = _ms(p && p.readerRowsReplacedAt);
      if (!rows || at == null || now - at > REPLACED_NOTE_DAYS * 86400000 || (p && p.retired)) continue;
      out.replaced.push({ partition: pk, localPartition: _str(p.localPartition), rows, at: p.readerRowsReplacedAt });
    }
    out.replaced.sort((a, b) => a.partition.localeCompare(b.partition));
    // FU-BOOT: artists this Mac holds that the team's list doesn't name
    // (edition-apply.js localOnlyArtists on the org head), and the artists
    // the team removed (edition-receiver.js `retired`).
    const org = _obj(status.receiver && status.receiver.partitions).org;
    const lo = org && Number(org.localOnlyArtists);
    out.localOnly = Number.isInteger(lo) && lo > 0 ? lo : 0;
    // FU-BOOT rev1 (critic C4): said for REPLACED_NOTE_DAYS after the removal
    // (the receiver's retiredAt), never for good; a record with no date is not said.
    const listed = new Set(Array.isArray(status.receiver && status.receiver.retired) ? status.receiver.retired : []);
    const gone = new Set();
    for (const p of Object.values(_obj(status.receiver && status.receiver.partitions))) {
      if (!p || !p.retired || typeof p.localPartition !== 'string' || !listed.has(p.localPartition)) continue;
      const at = _ms(p.retiredAt);
      if (at == null || now - at > REPLACED_NOTE_DAYS * 86400000) continue;
      gone.add(p.localPartition);
    }
    out.retired = [...gone].sort();
  }
  if (role === 'writer' && status.publisher && _ms(status.publisher.nextRetryAt) != null) out.retryAt = status.publisher.nextRetryAt;
  return out;
}

/**
 * editionsPanelFrom(status, { artists }) → the Settings › Sync "Editions" panel.
 *   { role, writerLabel, rows:[{ partition, label, seq, sizeBytes, appliedAt|committedAt, device, error }] }
 *   `artists` ([{id, name}]) names 'artist:<accountId>' partitions.
 */
export function editionsPanelFrom(status, { artists = [] } = {}) {
  const role = editionRoleOf(status);
  if (role === 'off') return { role, rows: [] };
  const names = new Map((Array.isArray(artists) ? artists : []).map((a) => [String(a && a.id), a && a.name]));
  const labelOf = (pk) => {
    if (pk === 'org') return 'Team';
    const m = /^artist:(.+)$/.exec(String(pk));
    if (m && names.get(m[1])) return String(names.get(m[1]));
    return 'Artist';
  };
  const labels = _obj(status.deviceLabels);
  if (role === 'reader') {
    const rows = Object.entries(_obj(status.receiver.partitions)).map(([k, p]) => ({
      partition: k,
      label: labelOf(p.localPartition || k),
      seq: Number.isFinite(p.appliedSeq) ? p.appliedSeq : null,
      sizeBytes: Number.isFinite(p.sizeBytes) ? p.sizeBytes : null,
      at: p.appliedAt || null,
      device: (p.writerDeviceId && _str(labels[p.writerDeviceId])) || writerLabelOf(status),
      // FU-BOOT: an artist the team removed is drawn as removed, not as a
      // partition that never arrived.
      retired: !!(p && p.retired),
      error: p.lastError && p.lastError.code && !(p && p.retired) ? p.lastError.code : null,
    }));
    return { role, writerLabel: writerLabelOf(status), lastCheckAt: status.receiver.lastCheckAt, rows: _sortRows(rows) };
  }
  const rows = Object.entries(_obj(status.publisher.partitions)).map(([k, p]) => ({
    partition: k,
    label: labelOf(k),
    seq: Number.isFinite(p.seq) ? p.seq : null,
    sizeBytes: Number.isFinite(p.sizeBytes) ? p.sizeBytes : null,
    at: p.committedAt || null,
    device: 'This Mac',
    error: p.error ? (typeof p.error === 'string' ? p.error : (p.error.code || 'error')) : null,
  }));
  return { role, writerLabel: 'This Mac', lastPublishAt: status.publisher.lastPublishAt, pendingCount: status.publisher.pending.length, rows: _sortRows(rows) };
}

function _sortRows(rows) {
  return rows.sort((a, b) => (a.partition === 'org' ? -1 : b.partition === 'org' ? 1
    : (!!a.retired - !!b.retired) || a.label.localeCompare(b.label)));
}

/** "1.2 MB" / "840 KB". */
export function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * welcomeProgressFrom(status, { artists }) → per-artist progress for the
 * Welcome sync step: { state:'waiting'|'receiving'|'done', artists:[{ id, name, state }] }.
 *   An artist partition is 'applied' once its appliedSeq is known, 'refused' with
 *   a lastError and no apply, otherwise 'waiting'.
 */
export function welcomeProgressFrom(status, { artists = [] } = {}) {
  if (editionRoleOf(status) !== 'reader') return { state: 'waiting', artists: [] };
  const parts = _obj(status.receiver.partitions);
  const byAccount = new Map();
  for (const [k, p] of Object.entries(parts)) {
    const m = /^artist:(.+)$/.exec(String((p && p.localPartition) || ''));
    if (m) byAccount.set(m[1], { key: k, ...p });
  }
  const list = (Array.isArray(artists) ? artists : []).filter((a) => a && a.id != null);
  const rows = list.map((a) => {
    const p = byAccount.get(String(a.id));
    const state = p && Number.isFinite(p.appliedSeq) ? 'applied' : (p && p.lastError ? 'refused' : 'waiting');
    return { id: String(a.id), name: String(a.name || 'Artist'), state };
  });
  // Partitions for artists this Mac does not know by name yet still count.
  for (const [acc, p] of byAccount) {
    if (!rows.some((r) => r.id === acc)) rows.push({ id: acc, name: 'Artist', state: Number.isFinite(p.appliedSeq) ? 'applied' : (p.lastError ? 'refused' : 'waiting') });
  }
  const anyApplied = _applied(status).length > 0;
  const allDone = rows.length > 0 && rows.every((r) => r.state === 'applied') && Number.isFinite((parts.org || {}).appliedSeq);
  return { state: allDone ? 'done' : (anyApplied ? 'receiving' : 'waiting'), artists: rows };
}
