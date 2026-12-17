// adapters/team-capture-adapter.js — PLAN-TEAM-SYNC U8: who may capture what on
// this Mac (captureScope, §5.4) and "who is running what" (§5.5).
//
// captureScope is one of:
//   'full'      — the owner's device (the org's evidence writer), a solo install,
//                 or any Mac while the team-capture flag is off: everything as
//                 before U8.
//   'streaming' — a teammate whose org role is admin or manager (owner rulings
//                 2026-10-19) on a Mac that is not the writer: streaming
//                 (for-Artists) captures only. Every social sweep, social
//                 refresh, scheduler and API-connections control is REMOVED.
//   'none'      — a reader (artist, viewer, member, signed out of a team Mac, or
//                 a role that cannot be confirmed): no capture surface at all.
//
// The server decides at acquire (can_capture_streaming); this value is advisory
// and fails closed. Flag off ⇒ 'full' for a writer and 'none' for a reader, which
// is exactly the gating the app had before U8 (collectRole decides).
//
// The IPC reads go through the preload teamCapture.status / watch / partitions / onChanged bridge (read-only). Starting a capture
// is CAPTURE.OPEN (window.api.capture.open), which takes the lease in main.

export const STREAMING_SERVICES = Object.freeze(['spotify', 'apple', 'amazon', 'pandora']);
// Owner ruling 2026-10-19: curator pitching is team work under ONE lock
// ('pitches'), taken by any pitching portal capture or manual pitch write.
// It gets a lane of its own; it starts from a pitching portal, not from here.
export const PITCH_SERVICE = 'pitches';
export const LEASE_SERVICES = Object.freeze([...STREAMING_SERVICES, PITCH_SERVICE]);
export const SERVICE_LABELS = Object.freeze({
  spotify: 'Spotify', apple: 'Apple Music', amazon: 'Amazon Music', pandora: 'Pandora',
  pitches: 'Pitching',
});
export const STREAMING_SCOPE_ROLES = Object.freeze(['admin', 'manager']);
export const CAPTURE_SCOPE_KEY = 'sa_capture_scope';

/**
 * Release 18 sync-wire: why no capture can start before the team switches to
 * shared streaming history (TEAM_CAPTURE.STATUS `waiting`: { self, by }).
 * Mirror of electron/capture/team-capture.js preCutoverMessage (pinned by
 * tests/r18-sync-wire-gate.test.js); no trailing period, like every reason.
 */
export function preCutoverReason(service, waiting) {
  if (!waiting || typeof waiting !== 'object') return null;
  const by = typeof waiting.by === 'string' && waiting.by.trim() ? waiting.by.trim().slice(0, 60) : 'the team owner';
  const what = service === 'pitches' ? 'Pitch work shared with the team starts' : 'Streaming captures start';
  if (waiting.self === true) return `${what} after you publish the team’s streaming history (Settings › Team › Streaming history)`;
  return `${what} after ${by} publishes the team’s streaming history`;
}

export const STUCK_WORDS = 'Can’t finish the owner’s reorganisation on this Mac yet. Ask the owner to press Publish now in Settings › Team › Editions.';
export const OFFLINE_REASON = 'Can’t reach the team server — captures need it';

function _norm(role) {
  return typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : null;
}

function _lastScopeOf(v, { account = null, orgId = null } = {}) {
  if (!v || typeof v !== 'object') return null;
  if (v.scope !== 'streaming' && v.scope !== 'none') return null;
  if (account && v.account && v.account !== account) return null;
  if (orgId && v.orgId && v.orgId !== orgId) return null;
  return v.scope;
}

/**
 * deriveCaptureScope(input) → { scope, source, confirmed }
 *   enabled        team-capture flag (TEAM_CAPTURE.STATUS .enabled)
 *   collectRole    'writer' | 'reader' (state/collect-role.js, already the
 *                  membership-derived answer)
 *   editionRole    'writer' | 'reader' | 'off' (the edition service: 'writer' =
 *                  this is the owner's device)
 *   signedIn       cloud sign-in
 *   orgId          the org this Mac is established in, or null
 *   memberships    [{ orgId, role }] when the read answered, else null
 *   lastConfirmed  { scope, account, orgId } remembered from a live answer
 *   account        the signed-in account, or null
 */
export function deriveCaptureScope({
  enabled = false, collectRole = 'writer', editionRole = 'off', signedIn = false,
  orgId = null, memberships = null, lastConfirmed = null, account = null,
} = {}) {
  const reader = collectRole === 'reader';
  if (enabled !== true) return { scope: reader ? 'none' : 'full', source: 'flag-off', confirmed: false };
  if (reader) return { scope: 'none', source: 'collect-role', confirmed: false };
  if (editionRole === 'writer') return { scope: 'full', source: 'writer-device', confirmed: false };
  const last = _lastScopeOf(lastConfirmed, { account, orgId });
  if (!signedIn) {
    // A Mac that was a teammate's stays read-only when signed out; a solo
    // install (never confirmed as a teammate) is the owner's own.
    return last ? { scope: 'none', source: 'signed-out', confirmed: false } : { scope: 'full', source: 'solo', confirmed: false };
  }
  if (editionRole !== 'reader') {
    // Edition sync is not running here: nothing distributes this Mac's numbers
    // to a team yet, so it keeps today's gating.
    return { scope: 'full', source: 'edition-off', confirmed: false };
  }
  if (Array.isArray(memberships)) {
    const mine = memberships.filter((m) => m && (!orgId || m.orgId === orgId));
    const roles = mine.map((m) => _norm(m.role)).filter(Boolean);
    const streaming = !!orgId && roles.some((r) => STREAMING_SCOPE_ROLES.includes(r) || r === 'owner');
    return { scope: streaming ? 'streaming' : 'none', source: 'cloud', confirmed: true };
  }
  // The membership read did not answer: the last confirmed answer, else none.
  return { scope: last === 'streaming' ? 'streaming' : 'none', source: last ? 'last-confirmed' : 'default', confirmed: false };
}

export function loadLastCaptureScope() {
  try {
    const v = globalThis.localStorage && globalThis.localStorage.getItem(CAPTURE_SCOPE_KEY);
    return typeof v === 'string' && v.charAt(0) === '{' ? JSON.parse(v) : null;
  } catch (_) { return null; }
}

export function saveCaptureScope(result, { account = null, orgId = null } = {}) {
  if (!result || !result.confirmed || !orgId) return;
  try {
    if (globalThis.localStorage) {
      globalThis.localStorage.setItem(CAPTURE_SCOPE_KEY, JSON.stringify({ scope: result.scope, account: account || null, orgId }));
    }
  } catch (_) { /* storage unavailable: the scope still applies this session */ }
}

// ── IPC (read-only) ─────────────────────────────────────────────────────────

function _api() {
  const root = typeof window !== 'undefined' ? window.api : null;
  const api = root ? root.teamCapture : null;
  return api && typeof api.status === 'function' ? api : null;
}

/** → the STATUS answer, or { ok:false, enabled:false } with no bridge. Never throws. */
export async function loadTeamCaptureStatus({ refresh = false } = {}) {
  const api = _api();
  if (!api) return { ok: false, enabled: false, available: false };
  try {
    const res = await api.status({ refresh });
    return res && typeof res === 'object' ? res : { ok: false, enabled: false, available: false };
  } catch (_) {
    return { ok: false, enabled: false, available: false };
  }
}

/** U6's per-partition sync state (a stub [] until the receiver is wired). */
export async function loadTeamCapturePartitions() {
  const api = _api();
  if (!api || typeof api.partitions !== 'function') return { ok: false, available: false, partitions: [] };
  try {
    const res = await api.partitions();
    return res && Array.isArray(res.partitions) ? res : { ok: false, available: false, partitions: [] };
  } catch (_) {
    return { ok: false, available: false, partitions: [] };
  }
}

let _watching = false;
/** Watch while a surface is visible (main refreshes every 30 s). Idempotent. */
export function setTeamCaptureWatch(on) {
  const want = on === true;
  if (want === _watching) return;
  _watching = want;
  const api = _api();
  if (api && typeof api.watch === 'function') api.watch(want).catch(() => {});
}

export function onTeamCaptureChanged(cb) {
  const api = _api();
  return api && typeof api.onChanged === 'function' ? api.onChanged(cb) : () => {};
}

// ── what the last capture said (U7 CAPTURE.STATUS team fields) ──────────────

/**
 * A CAPTURE.STATUS push (live, or the 'closed' one) → the lane's notice, or
 * null. U7 puts `team.shareError` ("Couldn’t reach the team server — nothing was
 * saved. Try again.") on a run whose publish failed and was undone and `team.message` (why the run ended: idle,
 * cap, lost …) on the closed push. The share failure wins: it is the one the
 * user can act on. Pure; strings are NOT escaped here (the view escapes).
 * → { service, tone: 'warn' | 'info', text, at } | null
 */
export function teamCaptureNoticeFrom(status, now = Date.now()) {
  const t = status && typeof status === 'object' && status.team && typeof status.team === 'object' ? status.team : null;
  if (!t) return null;
  const service = LEASE_SERVICES.includes(t.service) ? t.service : (STREAMING_SERVICES.includes(status.platform) ? status.platform : null);
  const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 280) : '');
  const share = clean(t.shareError);
  if (share) return { service, tone: 'warn', text: share, at: now };
  const msg = clean(t.message);
  if (msg) return { service, tone: 'info', text: msg, at: now };
  return null;
}

// ── words ───────────────────────────────────────────────────────────────────

const _DAY_MS = 24 * 60 * 60 * 1000;

/** "2:14" today, "Tue 9:40" this week, "Oct 3" before that. */
export function whenWords(ms, now = Date.now()) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  const n = new Date(now);
  const time = `${((d.getHours() + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, '0')}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  if (sameDay) return time;
  if (now - ms < 6 * _DAY_MS && now >= ms) {
    return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${time}`;
  }
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getDate()}`;
}

function _first(name) {
  const s = typeof name === 'string' ? name.trim() : '';
  return s || null;
}

function _possessive(name) {
  const n = _first(name);
  if (!n) return 'the owner’s';
  return /s$/i.test(n) ? `${n}’` : `${n}’s`;
}

function _list(names) {
  const u = [...new Set(names.filter(Boolean))];
  if (u.length <= 2) return u.join(' and ');
  return `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`;
}

/** "Alec is reorganising Elias" (a teammate reads the owner's 'reorganise' lock, §5.3b). */
export function reorganiseWords(by, artist) {
  return `${_first(by) || 'The owner'} is reorganising ${_first(artist) || 'an artist'}`;
}

/** "Waiting for the rest of Alec’s update to Elias" (a head held until its whole bundle arrives). */
export function bundleWaitWords(by, artist) {
  const a = _first(artist);
  return `Waiting for the rest of ${_possessive(by)} update${a ? ` to ${a}` : ''}`;
}

const _BUNDLE_TITLES = Object.freeze({
  sharing: 'Sharing with the team', unknown: 'Couldn’t confirm', shared: 'Shared', not_shared: 'Not shared',
});

/**
 * PARTITIONS `reorganise` (the owner's bundle on this Mac) → one plain row, or
 * null. Words only, no buttons: it settles on its own. Pure; NOT escaped here.
 */
export function buildReorganiseVM(st, { artistNames = {}, now = Date.now() } = {}) {
  if (!st || typeof st !== 'object') return null;
  if (st.corrupt === true) {
    return {
      corrupt: true, state: 'corrupt',
      title: 'A change on this Mac can’t be read',
      line: 'This Mac’s record of a reorganisation can’t be read. Nothing was changed, and the artists it touched stay as they are here until it is repaired. Keep the app’s backups; don’t merge or move artists until then.',
      sub: null,
    };
  }
  if (typeof st.changeId !== 'string' || !st.changeId || !_BUNDLE_TITLES[st.state]) return null;
  const artists = _list((Array.isArray(st.artistIds) ? st.artistIds : []).map((id) => artistNames[id] || null)) || null;
  const label = _first(st.label) || 'A change';
  const at = whenWords(st.since, now);
  const fallback = {
    sharing: `Sharing ${label.toLowerCase()}${artists ? ` (${artists})` : ''}…`,
    unknown: 'Couldn’t confirm — checking when back online',
    shared: 'Shared',
    not_shared: 'Not shared — nothing changed',
  }[st.state];
  return {
    corrupt: false,
    state: st.state,
    title: label,
    line: _first(st.words) || fallback,
    sub: [st.state === 'not_shared' && _first(st.detail) && _first(st.detail) !== _first(st.words) ? _first(st.detail) : null,
      artists ? `${artists}${at ? ` · ${at}` : ''}` : (at || null)].filter(Boolean).join(' · ') || null,
  };
}

/**
 * buildTeamCaptureVM({ status, partitions, scope, artistId, artistName, artistNames, now, captureWindowAvailable, notice })
 * → { enabled, scope, counts:{ running, free }, rows:[…], notice, sync:{ available, rows:[…] }, offline, reorganise }
 *   notice  teamCaptureNoticeFrom(the last capture push): { service, tone, text } | null
 *
 * One row anatomy per service: { service, label, state, line, sub, canStart, reason }.
 *   state 'free' | 'held' | 'mine'
 *   line  the state in words ("Zoe is capturing Spotify for Elias · started 2:14")
 *   sub   the last run ("Last run by Alec, Tue 9:40") or null
 *   reason why Start is unavailable, in words, or null when it is
 * Pure: strings are NOT escaped here (the view escapes).
 */
export function buildTeamCaptureVM({
  status = null, partitions = null, scope = 'full', artistId = null, artistName = null,
  artistNames = {}, now = Date.now(), captureWindowAvailable = true, notice = null,
} = {}) {
  const enabled = !!(status && status.enabled === true);
  const waiting = status && status.waiting && typeof status.waiting === 'object' ? status.waiting : null;
  const offline = !status || status.ok === false || status.available !== true
    || status.error === 'E_LEASE_OFFLINE' || (typeof status.error === 'string' && status.error.length > 0);
  const services = (status && status.services) || {};
  const mine = status && status.mine ? status.mine : null;
  const counts = { running: 0, free: 0 };
  const parts = partitions && Array.isArray(partitions.partitions) ? partitions.partitions : [];
  const rows = LEASE_SERVICES.map((service) => {
    const label = SERVICE_LABELS[service];
    const pitching = service === PITCH_SERVICE;
    const doing = pitching ? 'working on pitches' : `capturing ${label}`;
    const s = services[service] || {};
    const h = s.holder || null;
    const last = s.lastRun || null;
    const isMine = !!(mine && mine.service === service) || !!(h && h.isMe);
    let state = 'free';
    let line;
    if (isMine) {
      state = 'mine';
      const who = (mine && mine.artistId && artistNames[mine.artistId]) || (h && h.artist) || null;
      const at = whenWords((mine && mine.startedAt) || (h && h.startedAt), now);
      line = `You’re ${doing}${who ? ` for ${who}` : ''}${at ? ` · started ${at}` : ''}`;
    } else if (h) {
      state = 'held';
      const who = _first(h.user) || 'A teammate';
      const at = whenWords(h.startedAt, now);
      // §5.3b: the owner moving artists' numbers holds this login for a few minutes.
      line = h.reorganising === true
        ? `${reorganiseWords(h.user, h.artist)}${at ? ` · started ${at}` : ''}`
        : `${who} is ${doing}${h.artist ? ` for ${h.artist}` : ''}${at ? ` · started ${at}` : ''}`;
    } else {
      line = offline ? `${label} · status unknown` : `${label} · free`;
    }
    if (state === 'free') counts.free += offline ? 0 : 1; else counts.running += 1;
    let sub = null;
    if (last && (last.user || last.endedAt)) {
      const at = whenWords(last.endedAt, now);
      sub = `Last run${last.user ? ` by ${last.user}` : ''}${last.artist ? ` (${last.artist})` : ''}${at ? `, ${at}` : ''}`;
    }
    let reason = null;
    if (scope !== 'full' && scope !== 'streaming') reason = 'Your role in this team can’t start captures';
    else if (!captureWindowAvailable) reason = 'Captures aren’t available in this build';
    else if (waiting && state !== 'mine') reason = preCutoverReason(service, waiting);
    else if (state === 'mine') reason = 'Running in the capture window';
    else if (offline) reason = OFFLINE_REASON;
    else if (state === 'held' && h.reorganising === true) reason = `${reorganiseWords(h.user, h.artist)} — a few minutes at most`;
    else if (state === 'held') reason = pitching ? `${_first(h.user) || 'A teammate'} is working on pitches` : `${_first(h.user) || 'A teammate'} is using the ${label} login`;
    else if (mine) reason = `Finish your ${SERVICE_LABELS[mine.service] || 'other'} capture first`;
    else if (pitching) reason = 'Starts from a pitching site or a logged pitch';
    else if (!artistId) reason = 'Pick an artist first';
    return {
      service, label, state, line, sub,
      canStart: reason === null,
      reason,
      startLabel: artistName ? `Capture ${label} for ${artistName}` : `Capture ${label}`,
    };
  });
  const syncRows = [];
  for (const p of parts) {
    if (!p || !LEASE_SERVICES.includes(p.service)) continue;
    const artist = p.artist || artistNames[p.artistId] || 'An artist';
    const at = whenWords(p.at, now);
    const from = _first(p.from);
    // r11: an owner's reorganisation this Mac can't finish until the owner
    // publishes again (service-receiver `stuck`): said, with the real control.
    if (p.stuck === true) {
      syncRows.push({
        key: `${p.artistId}:${p.service}`,
        title: `${artist} · ${SERVICE_LABELS[p.service]}`,
        line: STUCK_WORDS,
        state: 'failed',
        at: p.at || 0,
      });
      continue;
    }
    if (p.wait === 'bundle') {
      syncRows.push({
        key: `${p.artistId}:${p.service}`,
        title: `${artist} · ${SERVICE_LABELS[p.service]}`,
        line: bundleWaitWords(p.waitBy, p.waitArtist || (p.artist || artistNames[p.artistId] || null)),
        state: 'waiting',
        at: p.at || 0,
      });
      continue;
    }
    const words = p.state === 'failed' ? 'couldn’t update'
      : (p.state === 'stale' ? 'waiting for the latest' : (from ? `updated from ${from}’s Mac` : 'updated'));
    syncRows.push({
      key: `${p.artistId}:${p.service}`,
      title: `${artist} · ${SERVICE_LABELS[p.service]}`,
      line: `${words}${at && p.state !== 'stale' ? `, ${at}` : ''}`,
      state: p.state || 'ok',
      at: p.at || 0,
    });
  }
  syncRows.sort((a, b) => (b.at - a.at) || a.title.localeCompare(b.title));
  const n = notice && typeof notice === 'object' && typeof notice.text === 'string' && notice.text ? notice : null;
  return {
    enabled, scope, offline, counts, rows,
    // Release 18 sync-wire: one calm line for the lane while captures wait for the cutover.
    waiting: waiting ? { self: waiting.self === true, by: typeof waiting.by === 'string' ? waiting.by : null, text: `${preCutoverReason('spotify', waiting)}.` } : null,
    notice: n ? { service: n.service || null, tone: n.tone === 'warn' ? 'warn' : 'info', text: n.text } : null,
    sync: { available: !!(partitions && partitions.available), rows: syncRows.slice(0, 24) },
    reorganise: buildReorganiseVM(partitions && partitions.reorganise, { artistNames, now }),
  };
}
