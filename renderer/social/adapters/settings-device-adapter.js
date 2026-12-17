// adapters/settings-device-adapter.js — U-72: the read side of SETTINGS §4-6
// (Team & devices · Sync · Collector node).
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     DEVICES        :601      — the 3-device ledger
//     secTeam()      :606-641  — Paired devices · Identity & enrolment
//     secSync()      :644-682  — Replication, 6 rows
//     SESSIONS       :690-697  — the 6-row platform-sessions table
//     FOR_ARTISTS    :701-711  — the 9 human-driven portals
//     secCapture()   :713-800  — 5 panels
//
// ADAPTER LAW (CLAUDE.md · renderer rules): the ONLY async boundary, the ONLY
// place `window.api.*` is touched for these three sections, and it imports no
// view and no screen. Every shaping decision below happens HERE so the three
// section files stay pure string functions.
//
// ── WHY THIS FILE DOES NOT IMPORT `screens/data/team/adapter.js` ───────────
// That module already composes a Team & Devices VM from the same channels, but
// it is a SCREEN module (it reads `localStorage`, carries a session-scoped
// conflict-dismissal set, and shapes a roster for a different surface). An
// adapter that imports a screen inverts the module DAG the renderer rules pin.
// So the three loaders below call `window.api.team.*` directly and shape for
// THIS surface. Nothing is duplicated except the channel names themselves.
//
// ── NO WALL CLOCK, NO DEFAULTS (L2) ───────────────────────────────────────
// There is no `Date.now()` and no zero-argument `new Date()` in this file. Every
// count, date and boolean below is `null` when the payload did not carry it —
// there is no `|| 0`, no `|| false` and no invented default anywhere. A caller
// that receives `null` renders a typed absent state; a caller that receives `0`
// received a real zero.

import {
  ARTIST_SURFACES,
  PITCH_SURFACES,
  CONNECTION_NAMES,
} from './connections-adapter.js';
import { toIsoDate } from './_shared/dataset-clock.js';

/** The one door to the bridge. `null` when the renderer has no preload. */
function _api() {
  return (typeof window !== 'undefined' && window.api) ? window.api : null;
}

function _obj(v) {
  return v && typeof v === 'object' ? v : {};
}

function _str(v) {
  return (typeof v === 'string' && v.trim() !== '') ? v.trim() : null;
}

function _int(v) {
  return Number.isFinite(v) ? v : null;
}

/**
 * `toIsoDate()` (U-08's only door into the clock) takes a STRING by contract —
 * it refuses a number rather than guessing whether it is seconds or
 * milliseconds. The device registry stamps `lastSeen` as epoch MILLISECONDS
 * (`screens/data/team/adapter.js` treats it as `Date.now()`-scale throughout),
 * so a number is converted to an instant HERE, at the one place that knows the
 * unit, and handed to the clock as a string. A number that is not a finite
 * epoch, and any other type, resolves to `null` rather than to a wrong day.
 */
function _iso(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    try {
      return toIsoDate(new Date(v).toISOString());
    } catch (_e) {
      return null;
    }
  }
  return toIsoDate(v);
}

/**
 * THE ABSENT-STATE PROSE FOR §4-6, named once.
 *
 * Same posture as `SETTINGS_GAPS` in `settings-adapter.js`: three sections must
 * not drift into three different sentences about the same missing record. Each
 * one is a DESCRIPTION OF ABSENCE. Nothing here is ever rendered as a value.
 */
export const DEVICE_GAPS = Object.freeze({
  // RUL-10 · nothing in this build records WHICH device holds the collector
  // role, so the roster cannot label one and the selector cannot set one.
  collectorDesignation: Object.freeze({
    id: 'D-U72-1',
    statement: 'Which device is the currently designated writer is not on the record.',
    explanation: 'Exactly one device holds the collector role at a time, by deliberate assignment. '
      + 'No channel in this build stores that assignment or changes it, so no device is labelled as '
      + 'the collector and no control here claims to move the role.',
  }),
  // The mesh publishes no engine-build hash or findings-hash agreement per
  // device, so the roster's third column has no reading.
  findingsHash: Object.freeze({
    id: 'D-U72-2',
    statement: 'Findings-hash agreement is not published per device.',
    explanation: 'Whether two devices re-derived the same findings from the same admitted state is '
      + 'not carried by the device registry this screen can read. The roster states liveness, which '
      + 'it does know, and says nothing about agreement, which it does not.',
  }),
  // Relay auto-pause has no observation channel on this device.
  relayPause: Object.freeze({
    id: 'D-U72-3',
    statement: 'Relay auto-pause has never been recorded on this device.',
    explanation: 'If the hosted project auto-pauses, sync surfaces it as a banner rather than '
      + 'failing quietly. Nothing has recorded that state here, and "never recorded" is not the '
      + 'same claim as "confirmed running".',
  }),
  // O5 · the ACTIVE window is a proposal, not a stored setting.
  activeWindow: Object.freeze({
    id: 'O5',
    statement: 'The ACTIVE window has not been ruled.',
    explanation: 'A device counts as ACTIVE if its latest heartbeat sits within this window — '
      + 'measured in dataset time, never wall-clock, boundary inclusive, and retired devices are '
      + 'never ACTIVE regardless of heartbeats. The width of the window is proposed at 14 '
      + 'dataset-days and is not decided, so nothing is stored and no control is offered.',
  }),
  // RUL-11 · the recovery phrase is delivered as a downloaded file. No flow
  // tonight — and a button that opens nothing is worse than no button.
  recoveryPhrase: Object.freeze({
    id: 'RUL-11',
    statement: 'Recovery-phrase delivery is not in this build.',
    explanation: 'The phrase is a 6-word sequence drawn from the bundled 2,048-word list — the same '
      + 'list the pairing comparison uses — and it is delivered as a downloaded file, never printed '
      + 'to a screen and never written to a log. That delivery is not built here, so nothing offers '
      + 'to reveal it.',
  }),
});

/** RUL-10's wording, carried as data so no view can paraphrase it away. */
export const DESIGNATED_WRITER = 'the currently designated writer';

/* ── §4 · DEVICES ─────────────────────────────────────────────────────────── */

/**
 * loadSettingsDevicesVM() → the paired-device ledger and the identity facts.
 *
 * {
 *   available:   boolean          — the team bridge exists at all
 *   read:        boolean          — status() answered
 *   paired:      boolean|null
 *   signedOut:   boolean|null
 *   orgName:     string|null
 *   encryptionAvailable: boolean|null
 *   selfDeviceId: string|null
 *   devices:     [{ id, name, memberLabel, isSelf, online, revoked,
 *                   lastSeenIso, appVersion }] | null
 *   counts:      { total, online, revoked } | null
 *   collectorDeviceId: null       — ALWAYS null, see DEVICE_GAPS
 *   errors:      string[]
 * }
 *
 * `devices: null` and `devices: []` are DIFFERENT: `null` is "the roster was not
 * readable", `[]` is "the roster answered and holds no device". A section that
 * conflates them tells the user a mesh is empty when it is unreachable.
 */
export async function loadSettingsDevicesVM() {
  const api = _api();
  const errors = [];

  if (!api || !api.team || typeof api.team.status !== 'function') {
    return {
      available: false,
      read: false,
      paired: null,
      signedOut: null,
      orgName: null,
      encryptionAvailable: null,
      selfDeviceId: null,
      devices: null,
      counts: null,
      collectorDeviceId: null,
      errors: ['team-bridge'],
    };
  }

  let status = null;
  try {
    const res = await api.team.status();
    const r = _obj(res);
    status = _obj(r.status && typeof r.status === 'object' ? r.status : r);
  } catch (_e) {
    errors.push('status');
  }

  const read = status != null;
  const selfDeviceId = read ? _str(status.deviceId) : null;

  let rawMembers = (read && Array.isArray(status.members)) ? status.members : null;
  if (api.team.members && typeof api.team.members.list === 'function') {
    try {
      const res = await api.team.members.list();
      const list = _obj(res).members;
      if (Array.isArray(list)) rawMembers = list;
    } catch (_e) {
      errors.push('members');
    }
  }

  let devices = null;
  if (Array.isArray(rawMembers)) {
    devices = rawMembers.map((raw) => {
      const m = _obj(raw);
      const id = _str(m.deviceId);
      const name = _str(m.deviceLabel) || _str(m.label);
      // 'this device' comes only from a deviceId match (xss-b-r2-3): a roster
      // row can carry any label, and a self-asserted isSelf is not evidence.
      const isSelf = !!selfDeviceId && id === selfDeviceId;
      return {
        id,
        name,
        memberLabel: _str(m.memberLabel) || _str(m.email),
        isSelf: !!isSelf,
        // `online` is a THREE-valued field: true / false / null (the roster row
        // carried no liveness at all). Coercing null to false would print a
        // device as offline on the strength of a missing field.
        online: typeof m.online === 'boolean' ? m.online : null,
        revoked: typeof m.revoked === 'boolean' ? m.revoked : null,
        lastSeenIso: _iso(m.lastSeen != null ? m.lastSeen : m.lastSeenAt),
        appVersion: _str(m.appVersion) || _str(m.schemaVersion),
      };
    });
  }

  const counts = devices
    ? {
      total: devices.length,
      online: devices.filter((d) => d.online === true).length,
      revoked: devices.filter((d) => d.revoked === true).length,
    }
    : null;

  return {
    available: true,
    read,
    paired: read ? !!status.paired : null,
    signedOut: read ? status.authState === 'signed-out' : null,
    orgName: read ? _str(status.orgName) : null,
    encryptionAvailable: read
      ? (typeof status.encryptionAvailable === 'boolean' ? status.encryptionAvailable : null)
      : null,
    selfDeviceId,
    devices,
    counts,
    // NEVER inferred. See DEVICE_GAPS.collectorDesignation — no channel in this
    // build records the assignment, and guessing "the offline one" or "the one
    // that published last" would be exactly the fabricated fact L2 forbids.
    collectorDeviceId: null,
    errors,
  };
}

/* ── §5 · SYNC ────────────────────────────────────────────────────────────── */

// ── THE SYNC-NOW CHANNEL (live-QA send-back: "Sync now" always failed) ──────
//
// `window.api.team.syncNow` is NOT the working channel. Its main-process
// implementation (`electron/team/controller.js`'s `_syncNowInner`) opens with
// an unconditional `E_SYNC_LEGACY_PROTOCOL` throw in any real Electron
// install, so probing for that method produced a button that was guaranteed to
// fail the moment it was pressed — the dead affordance O18 forbids, wearing a
// live channel's clothes.
//
// The channel that runs a cycle is `window.api.v2.syncEngine.runOnce`
// (`v2:sync:runOnce`, electron/preload.js's `syncEngine` block). Both the
// PROBE and the CALL move onto it together: a probe that reads one channel
// while the click writes another is how the first defect was possible at all.
//
// ── SECOND LIVE-QA SEND-BACK: the bridge PATH, not the channel string ───────
//
// The fix above named the right ipcMain channel (`v2:sync:runOnce`) but the
// wrong BRIDGE PATH. `window.api.v2.sync` (preload.js's `sync` block) carries
// only `load` — the per-platform stream_imports status read. The engine
// control surface lives at `window.api.v2.syncEngine` ({ status, runOnce }).
// So `_syncEngine()` never matched, `canSyncNow` was permanently false, the
// button never rendered, and the row printed "This build carries no sync
// channel" — a FALSE claim about a build that carries it.
//
// It shipped green because the unit test stubbed the path the adapter
// probed (`{ v2: { sync: { runOnce } } }`) instead of the path the preload
// actually exposes. tests/settings-live-qa-doorways.test.js now derives the
// probed path out of THIS function's source and asserts it against
// electron/preload.js's real api shape, so a renamed bridge fails loudly.
function _syncEngine() {
  const api = _api();
  return (api && api.v2 && api.v2.syncEngine && typeof api.v2.syncEngine.runOnce === 'function')
    ? api.v2.syncEngine
    : null;
}

/** Whether a cycle can be started from this build. */
function _syncNowAvailable() {
  return !!_syncEngine();
}

// The skip codes the driver reports, in the words the owner reads. Own-property
// lookup only — a bare `MAP[code]` answers a truthy FUNCTION for a code named
// `constructor`, and an unknown code must read as unknown.
const SYNC_NOW_SKIP_COPY = Object.freeze({
  E_SYNC_NO_SESSION: 'this Mac is not signed in',
  E_SYNC_ORG_UNRESOLVED: 'the organization is not resolved yet',
  E_SYNC_INSTALL_UNRESOLVED: 'this Mac is not registered yet',
  E_SYNC_DEVICE_PULL_ONLY: 'this device receives updates only',
  E_SYNC_CONFIG_REFUSED: 'cloud sync is not configured for this build',
});

function _skipReason(code) {
  if (typeof code !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(SYNC_NOW_SKIP_COPY, code)) return null;
  return SYNC_NOW_SKIP_COPY[code];
}

/**
 * Read one half (`push` / `pull`) of a runOnce summary into an outcome word.
 *
 * Deliberately conservative in the same direction `screens/data/sync`'s own
 * shaper is: a half whose `outcome` this build does not recognise is
 * `'unknown'`, never `'ok'`. "It ran" is a claim, and a claim needs a shape it
 * can be read off.
 *
 * @returns {{ outcome: 'ok'|'skipped'|'failed'|'unknown', reason: string|null }}
 */
function _readHalf(half) {
  if (!half || typeof half !== 'object') return { outcome: 'unknown', reason: null };
  if (half.outcome === 'skipped') {
    const code = _str(half.skipped);
    return { outcome: 'skipped', reason: _skipReason(code) || _str(half.detail) || code };
  }
  if (half.outcome === 'failed') {
    return { outcome: 'failed', reason: _str(half.detail) || _str(half.failed) };
  }
  if (half.outcome !== undefined && half.outcome !== null) {
    return { outcome: 'unknown', reason: _str(half.outcome) };
  }
  return { outcome: 'ok', reason: null };
}

/**
 * runSettingsSyncNow() — fire ONE `v2:sync:runOnce` cycle for the Sync section.
 *
 * Never throws. Returns a typed outcome the row can state without inventing a
 * verdict it did not read:
 *
 * {
 *   outcome: 'ok' | 'skipped' | 'failed' | 'unavailable',
 *   message: string|null    — why, for the two outcomes that owe a why
 * }
 *
 * `'skipped'` is its OWN outcome and not folded into either of the others,
 * because "nothing was sent because this Mac is not signed in" is neither a
 * completed sync nor a broken one, and reporting it as "Sync complete" is the
 * same dishonesty as the button that always failed, pointing the other way.
 */
export async function runSettingsSyncNow() {
  const engine = _syncEngine();
  if (!engine) {
    return { outcome: 'unavailable', message: 'This build carries no sync channel.' };
  }

  let raw = null;
  try {
    raw = await engine.runOnce();
  } catch (err) {
    return { outcome: 'failed', message: (err && err.message) ? String(err.message) : 'the sync channel did not answer.' };
  }

  if (!raw || typeof raw !== 'object') {
    return { outcome: 'failed', message: 'the sync channel returned nothing this app can read.' };
  }
  // The handler's own refusal envelope: `{ error }`, either a string or the
  // driver's typed `{ code, detail }`.
  if (raw.error) {
    const asString = _str(raw.error);
    const message = asString
      || (typeof raw.error === 'object'
        ? (_str(raw.error.detail) || _str(raw.error.message) || _str(raw.error.code))
        : null);
    return { outcome: 'failed', message: message || 'the relay refused the request.' };
  }

  const push = _readHalf(raw.push);
  const pull = _readHalf(raw.pull);

  const failed = [push, pull].filter((h) => h.outcome === 'failed');
  if (failed.length) {
    const reason = [...new Set(failed.map((h) => h.reason).filter(Boolean))].join(' · ');
    return { outcome: 'failed', message: reason || 'one half of the cycle failed.' };
  }
  // Fail closed on ANY unrecognized half, before the skipped/ok evaluation.
  // A half this adapter cannot read is a version-skew or degraded response, and
  // "one half completed, the other said something we don't understand" must
  // never round up to "Sync complete" — that is a false success. 'failed', not
  // 'unavailable': the channel answered, its answer just isn't a completed sync.
  const unknown = [push, pull].filter((h) => h.outcome === 'unknown');
  if (unknown.length) {
    return { outcome: 'failed', message: 'part of the cycle reported something this app can not read.' };
  }
  const skipped = [push, pull].filter((h) => h.outcome === 'skipped');
  if (skipped.length === 2 || (skipped.length === 1 && [push, pull].every((h) => h.outcome !== 'ok'))) {
    const reason = [...new Set(skipped.map((h) => h.reason).filter(Boolean))].join(' · ');
    return { outcome: 'skipped', message: reason || 'the driver skipped this cycle.' };
  }
  return { outcome: 'ok', message: null };
}

/**
 * loadSettingsSyncVM(accountId) → the replication facts.
 *
 * {
 *   available:   boolean
 *   attempted:   boolean         — `sync.load` was actually called (see below)
 *   lastSyncedIso: string|null
 *   totalImports:  number|null
 *   syncedCount:   number|null
 *   platformCount: number|null
 *   relay:       { checked, online, configured } | null
 *   canSyncNow:  boolean          — the v2 sync engine channel exists
 *   errors:      string[]
 * }
 *
 * `relay` is `null` when the mesh health call did not answer — NOT
 * `{ online: false }`. "The relay is down" and "we could not ask" are different
 * claims and only one of them is about the relay.
 *
 * B5 (live-QA send-back) — `accountId` is OPTIONAL on this function's own
 * signature, but `v2:sync:load`'s main-process handler
 * (`electron/ipc-handlers.js` SYNC_STATUS_LOAD) calls `validateAccountId`,
 * which REQUIRES a real UUID and THROWS on anything else, `null` included —
 * unlike coverage/health, sync has no workspace-wide read to fall back to
 * (`loadSyncStatus` queries `accounts WHERE id = ?`; there is no "every
 * account" variant). A caller with no account to scope this read to (no
 * artist selected, or a workspace-level pane like the Connections right rail)
 * used to call this with `accountId || null` anyway, which placed an IPC call
 * this build can never answer — a deterministic main-process throw on every
 * such route, swallowed by the try/catch below into `errors: ['sync']` and
 * rendered as if it were a genuine "never synced" reading.
 *
 * The fix is upstream of the try/catch: when there is no real account id,
 * the call is never placed at all. `attempted: false` tells every caller this
 * was a SKIPPED read, not a failed one — distinct from `errors.includes
 * ('sync')` (attempted and the call itself threw) and distinct from
 * `available && lastSyncedIso === null` (attempted, answered, and this
 * account genuinely has never synced). Three different facts; three
 * different `read` states downstream (see `buildConnectionsIntegrityVM`).
 */
export async function loadSettingsSyncVM(accountId) {
  const api = _api();
  const errors = [];
  const canSyncNow = _syncNowAvailable();

  if (!api || !api.v2 || !api.v2.sync || typeof api.v2.sync.load !== 'function') {
    return {
      available: false,
      attempted: false,
      lastSyncedIso: null,
      totalImports: null,
      syncedCount: null,
      platformCount: null,
      relay: null,
      canSyncNow,
      errors: ['sync-bridge'],
    };
  }

  const cleanAccountId = _str(accountId);
  let raw = null;
  let attempted = false;
  if (cleanAccountId) {
    attempted = true;
    try {
      raw = _obj(await api.v2.sync.load(cleanAccountId));
    } catch (_e) {
      errors.push('sync');
    }
  }

  let relay = null;
  if (api.team && typeof api.team.health === 'function') {
    try {
      const h = _obj(await api.team.health());
      const r = _obj(h.relay && typeof h.relay === 'object' ? h.relay : h);
      relay = {
        checked: true,
        online: typeof r.online === 'boolean' ? r.online : null,
        configured: typeof r.configured === 'boolean' ? r.configured : null,
      };
    } catch (_e) {
      errors.push('mesh-health');
    }
  }

  const platforms = (raw && Array.isArray(raw.platforms)) ? raw.platforms : null;

  return {
    available: raw != null,
    attempted,
    lastSyncedIso: raw ? _iso(raw.lastSyncedAt) : null,
    totalImports: raw ? _int(raw.totalImports) : null,
    syncedCount: raw ? _int(raw.syncedCount) : null,
    platformCount: platforms ? platforms.length : null,
    relay,
    canSyncNow,
    errors,
  };
}

/* ── §6 · COLLECTOR NODE ──────────────────────────────────────────────────── */

/**
 * THE NINE HUMAN-DRIVEN PORTALS, derived — not retyped.
 *
 * `FOR_ARTISTS :701-711` in the artifact lists nine portals; U-60 already
 * landed the same nine as `ARTIST_SURFACES` (6) + `PITCH_SURFACES` (3) in
 * `connections-adapter.js`, keyed on the platform keys the store actually uses.
 * Re-declaring the list here would be the per-surface reimplementation the
 * register forbids AND would let the two drift — a tenth portal added to one
 * and not the other is precisely how a ceiling stops being a ceiling.
 *
 * The ORDER is the artifact's: the six artist dashboards, then the three
 * pitching surfaces.
 */
export const FOR_ARTISTS_PORTALS = Object.freeze(
  Object.keys(ARTIST_SURFACES).map((key) => Object.freeze({
    key,
    name: ARTIST_SURFACES[key].name,
    host: ARTIST_SURFACES[key].host,
    lane: 'artists',
  })).concat(Object.keys(PITCH_SURFACES).map((key) => Object.freeze({
    key,
    name: PITCH_SURFACES[key].name,
    host: PITCH_SURFACES[key].host,
    lane: 'pitch',
  }))),
);

/** The count the artifact's own footnote calls the ceiling. Derived, not typed. */
export const FOR_ARTISTS_CEILING = FOR_ARTISTS_PORTALS.length;

/**
 * loadSettingsCollectorVM() → the platform-session table and its broken count.
 *
 * {
 *   sessions: [{ key, label, kind, handles: string[], tone, statusText,
 *                code }] | null
 *   brokenCount:  number|null
 *   checkedIso:   string|null
 *   errors:       string[]
 * }
 *
 * `kind` is `'session'` (a saved browser session on the collector) or
 * `'connection'` (an API credential managed in Connections). `tone` is one of
 * the six glyph keys — `'on' | 'bad' | 'na' | 'unset'` in practice.
 *
 * ── ONE ROW PER PLATFORM, NOT PER HANDLE ──────────────────────────────────
 * The artifact draws `@eliasthornemusic` and `@themrsynthman` as two Instagram
 * rows with DIFFERENT states (one valid, one `auth required · 28d`). Under this
 * tree's session model that distinction does not exist: `sessions:list` returns
 * exactly one entry per platform and the main process uses a single shared
 * per-platform storage path (`adapters/sessions-adapter.js`'s own header). Two
 * rows with independent states would assert two independent sessions, which is
 * a claim about storage that is not true here. So the handles are listed inside
 * the platform's own row and the state is stated once, where it is real.
 * Recorded deviation D-U72-4.
 */
export async function loadSettingsCollectorVM() {
  const api = _api();
  const errors = [];

  // (1) the saved browser sessions — one entry per login-based platform.
  let inventory = null;
  if (api && api.sessions && typeof api.sessions.list === 'function') {
    try {
      const res = _obj(await api.sessions.list());
      inventory = Array.isArray(res.sessions) ? res.sessions : [];
    } catch (_e) {
      errors.push('sessions');
    }
  } else {
    errors.push('sessions-bridge');
  }

  // (2) the session PROBE — the only thing that knows a session is broken.
  let probes = null;
  let checkedIso = null;
  if (api && api.v2 && api.v2.health && typeof api.v2.health.load === 'function') {
    try {
      const h = _obj(await api.v2.health.load());
      const s = _obj(h.sessions);
      if (Array.isArray(s.platforms)) {
        probes = new Map(s.platforms.map((p) => [String(_obj(p).platform || ''), _obj(p)]));
      }
      checkedIso = _iso(s.checkedAt);
    } catch (_e) {
      errors.push('health');
    }
  }

  // (3) the API-credential platforms — managed in Connections, read-only here.
  let connections = null;
  if (api && api.connections && typeof api.connections.list === 'function') {
    try {
      const res = await api.connections.list();
      connections = Array.isArray(res) ? res : (Array.isArray(_obj(res).connections) ? _obj(res).connections : []);
    } catch (_e) {
      errors.push('connections');
    }
  }

  if (inventory == null && connections == null) {
    return { sessions: null, brokenCount: null, checkedIso, errors };
  }

  const rows = [];

  for (const raw of (inventory || [])) {
    const s = _obj(raw);
    const key = _str(s.platform);
    if (!key) continue;
    const probe = probes ? probes.get(key) : null;
    const handles = Array.isArray(s.artists)
      ? s.artists.map((a) => _str(_obj(a).handle)).filter((h) => h != null)
      : [];

    // THREE distinguishable states, and the third is not a failure:
    //   probe says not-ok      → broken, and it is the only red on the screen
    //   probe says ok          → a valid session
    //   no probe ran           → we hold storage (or not) and have not checked
    let tone;
    let statusText;
    if (probe && probe.ok === false) {
      tone = 'bad';
      statusText = 'authentication required';
    } else if (probe && probe.ok === true) {
      tone = 'on';
      statusText = 'session valid';
    } else if (s.hasStorage === true) {
      tone = 'unset';
      statusText = 'saved session · not checked';
    } else {
      tone = 'unset';
      statusText = 'no saved session';
    }

    rows.push({
      key,
      label: CONNECTION_NAMES[key] || key,
      kind: 'session',
      handles,
      tone,
      statusText,
      code: probe ? (_str(probe.code)) : null,
    });
  }

  for (const raw of (connections || [])) {
    const c = _obj(raw);
    const key = _str(c.platform);
    if (!key) continue;
    // A platform that already has a saved browser session above is not repeated
    // here as a credential row — it is one surface, described once.
    if (rows.some((r) => r.key === key)) continue;
    rows.push({
      key,
      label: CONNECTION_NAMES[key] || key,
      kind: 'connection',
      handles: [],
      // `na` — "not applicable here" is exactly right: this row's credential is
      // not managed on this screen, so its state is not this screen's to state.
      tone: 'na',
      statusText: c.connected === true ? 'credential stored' : 'managed in Connections',
      code: null,
    });
  }

  const brokenCount = probes ? rows.filter((r) => r.tone === 'bad').length : null;

  return { sessions: rows, brokenCount, checkedIso, errors };
}
