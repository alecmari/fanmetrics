// adapters/sync-safety-adapter.js — the 1.8.3 "safety net" screens' shaping and bridge calls.
//
// Pure shaping (the sync dot, the Status warning cards, the "Before team update"
// copy picker) plus thin, never-throwing wrappers around window.api.sync.* and
// window.api.diagnostics.send. No HTML and no DOM here.
//
// Import graph (no cycles): sync-safety-normalize ← edition-sync-adapter ←
// status-adapter ← THIS FILE ← {status screen, settings diagnostics, app.js}.
// status-adapter.js must never import this file.
//
// The plain sentences below mirror electron/v2/sync/sync-words.js (which lives
// in main and cannot be imported here); tests/r183-screens-safety.test.js pins them.
import { ago, clockLabel, backupDateLabel, SYNC_NOTES, editionCardsFrom } from './status-adapter.js';
import { fmtCount, fmtPct } from '../lib/passport-format.js';

const PART_RE = /^(org|artist:[A-Za-z0-9_.-]{1,80}(:[a-z0-9_-]{1,32})?)$/;
const KEY_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

export const isSafePartition = (p) => typeof p === 'string' && PART_RE.test(p);
export const isSafeKey = (k) => typeof k === 'string' && KEY_RE.test(k);

const SERVICE_WORDS = Object.freeze({ spotify: 'Spotify', apple: 'Apple Music', amazon: 'Amazon Music', pandora: 'Pandora', pitches: 'Pitches' });

/** 'org' → 'Team'; 'artist:<id>[:<service>]' → 'Name · Service'; anything else 'An artist'. */
export function partitionLabel(p, names) {
  if (p === 'org') return 'Team';
  const m = /^artist:([^:]+)(?::([a-z0-9_-]+))?$/.exec(String(p || ''));
  if (!m) return 'An artist';
  const base = (names && typeof names.get === 'function' && names.get(m[1])) || 'An artist';
  return m[2] ? `${base} · ${SERVICE_WORDS[m[2]] || m[2]}` : base;
}

const SAFETY_KEY_RE = /^(paused|verify:|shrink-block:|shrink-local:|declined:|shrink-warn:|crosscheck|versions|capture-paused)/;
/** True for a card key this module builds. */
export function isSafetyKey(key) { return SAFETY_KEY_RE.test(String(key || '')); }

const _safety = (edition) => {
  const s = edition && edition.safety && typeof edition.safety === 'object' ? edition.safety : {};
  const a = (v) => (Array.isArray(v) ? v : []);
  return {
    shrinkBlocks: a(s.shrinkBlocks), shrinkWarnings: a(s.shrinkWarnings), verifyFailures: a(s.verifyFailures),
    localShrink: a(s.localShrink), declined: a(s.declined),
  };
};

/** The cross-check partitions that really disagree (count or contents). Lag and own pins never count. */
export function crosscheckDrift(cc) {
  return cc && cc.ok === true && Array.isArray(cc.partitions)
    ? cc.partitions.filter((p) => p && p.agree === false && (p.verdict === 'count_drift' || p.verdict === 'hash_drift'))
    : [];
}

// ── the sync tone ───────────────────────────────────────────────────────────
// ONE answer for "how is team sync?", read by the topbar dot (syncDotFrom) and
// the Status screen (its Team sync row and headline). An update or a number
// waiting for the person's choice is 'held', never 'bad': 'bad' is sync itself
// failing. Edition cards that need the person (a hold, a refused partition,
// replaced rows: status-adapter editionCardsFrom) are held too.

const OFFLINE_REASONS = new Set(['relay_offline', 'signed_out', 'not_member']);

/**
 * syncTone({ sync, edition, flags, crosscheck }) → 'ok' | 'sending' | 'held' | 'offline' | 'bad'.
 * The same input syncDotFrom takes. Pure; never throws ('offline' on error).
 */
export function syncTone({ sync = null, edition = null, flags = null, crosscheck = null } = {}) {
  try {
    const f = flags && flags.ok === true ? flags : null;
    if (f && f.paused && typeof f.paused.code === 'string') return 'held';
    if (!sync || sync.state === 'not_set_up' || sync.state === 'unknown' || OFFLINE_REASONS.has(sync.reason)) return 'offline';
    if (sync.state === 'bad') return 'bad';
    const sf = _safety(edition);
    if (sync.state === 'warn' || sf.shrinkBlocks.length > 0 || sf.verifyFailures.length > 0 || sf.shrinkWarnings.length > 0
      || sf.localShrink.some((s) => s.blocked || !s.acked) || sf.declined.length > 0 || crosscheckDrift(crosscheck).length > 0
      || (f && f.team && f.team.thisMacBehind === true) || editionCardsFrom(edition).length > 0) {
      return 'held';
    }
    if (sync.direction === 'send' && Number(sync.pendingCount) > 0) return 'sending';
    return 'ok';
  } catch (_) {
    return 'offline';
  }
}

// ── the sync dot ────────────────────────────────────────────────────────────

/** → { state: 'ok'|'warn'|'bad'|'off'|'paused', tone (syncTone), label, detail, count }. Pure; never throws. */
export function syncDotFrom({ sync = null, edition = null, flags = null, crosscheck = null } = {}) {
  try {
    const tone = syncTone({ sync, edition, flags, crosscheck });
    const f = flags && flags.ok === true ? flags : null;
    if (f && f.paused && typeof f.paused.code === 'string') {
      return {
        state: 'paused', tone,
        label: f.paused.code === 'E_SYNC_APP_TOO_OLD' ? 'Team sync: paused until this Mac is updated' : 'Team sync: paused by the team owner',
        detail: '', count: 0,
      };
    }
    if (!sync || sync.state === 'not_set_up') return { state: 'off', tone, label: 'Team sync: off', detail: '', count: 0 };
    if (sync.state === 'unknown' && (sync.reason === 'waiting_first' || sync.reason === 'never_published')) {
      return { state: 'off', tone, label: 'Team sync: waiting for the first update', detail: '', count: 0 };
    }
    // Red only when sync itself fails; held and offline are "needs a look". An
    // offline REASON on a link whose state reads fine keeps the dot it had.
    const drawn = tone === 'offline' && sync.state !== 'warn' && sync.state !== 'unknown'
      ? syncTone({ sync: { ...sync, reason: null }, edition, flags, crosscheck }) : tone;
    const state = sync.state === 'bad' ? 'bad' : (drawn === 'ok' || drawn === 'sending' ? 'ok' : 'warn');
    if (state === 'ok') {
      const at = sync.direction === 'send' ? sync.lastSentAt : (sync.lastReceivedAt || sync.lastAt);
      return { state, tone, label: 'Team sync: working', detail: at ? `${sync.direction === 'send' ? 'Sent' : 'Received'} ${ago(at, Date.now())}` : '', count: 0 };
    }
    // Every card Status draws for team sync that needs the person: the safety cards
    // and the edition hold / problem / replaced cards (statusCards on Status).
    const count = safetyNoticesFrom({ edition, flags, crosscheck }).filter((n) => n.tone !== 'info').length
      + editionCardsFrom(edition).length;
    // Count cards, not "things": the Status headline counts rows (all sync cards fold
    // into one Team sync row), so "3 things" here would contradict "2 things" there.
    const detail = count > 0 ? (count === 1 ? '1 card on Status explains what to do' : `${count} cards on Status explain what to do`)
      : ((typeof sync.reason === 'string' && SYNC_NOTES[sync.reason]) || '');
    return { state, tone, label: state === 'bad' ? 'Team sync: not working' : 'Team sync: needs a look', detail, count };
  } catch (_) {
    return { state: 'off', tone: 'offline', label: 'Team sync: off', detail: '', count: 0 };
  }
}

// ── the warning cards ───────────────────────────────────────────────────────

const FEW = 'This Mac’s numbers stay as they are until you choose.';
const KEEP_TIP = (e) => (e.lost != null && e.pct != null ? `${e.lost} rows fewer than this Mac has now (${fmtPct(e.pct)}). ${FEW}` : FEW);
const rows = (n) => fmtCount(n);

/**
 * safetyNoticesFrom({...}) → [notice] in the shape syncNoticesFrom returns, plus
 * `actions: [{ action, label, partition?, primary? }]` (max 2; then `action` is null).
 */
export function safetyNoticesFrom({ edition = null, flags = null, crosscheck = null, artists = [], confirm = null, busy = null, undoPick = null } = {}) {
  const out = [];
  try {
    const names = new Map((Array.isArray(artists) ? artists : []).map((a) => [String(a && a.id), a && typeof a.name === 'string' ? a.name : null]));
    const f = flags && flags.ok === true ? flags : null;
    const sf = _safety(edition);
    const card = (c) => out.push({ action: null, confirm: null, busy: false, ...c });
    const isBusy = (...keys) => busy != null && keys.includes(busy);

    if (f && f.paused) {
      if (f.paused.code === 'E_SYNC_APP_TOO_OLD') {
        card({
          key: 'paused', tone: 'bad', figure: 'Update needed',
          line: `This version is older than the team allows, so sharing waits. Update to ${f.minAppVersion || 'the newest version'} or newer.`,
          tip: 'Your numbers on this Mac are safe and unchanged.',
          action: { run: 'check-update', label: 'Update app' },
        });
      } else {
        card({
          key: 'paused', tone: 'warn', figure: 'Sharing paused',
          line: 'The team owner paused sharing. Nothing is sent or received until it is turned back on.',
          tip: 'Your numbers on this Mac are safe and unchanged.',
        });
      }
    }
    for (const v of sf.verifyFailures) {
      const when = clockLabel(v.at);
      card({
        key: `verify:${v.serverKey}`, tone: 'bad',
        figure: v.kind === 'bundle' ? 'Team reorganization' : partitionLabel(v.partition, names),
        line: 'The team’s update for this artist didn’t check out after saving, so it wasn’t kept.',
        tip: `This Mac kept its own numbers${when ? ` (${when})` : ''}. A newer update from the team is checked the same way. If this keeps happening, send diagnostics from Settings › Advanced › Sync details.`,
        action: { run: 'edition-check', label: 'Check now' },
      });
    }
    for (const b of sf.shrinkBlocks) {
      const p = b.partition;
      const name = partitionLabel(p, names);
      const acceptAsk = confirm === `accept:${p}`;
      const confirmObj = acceptAsk ? {
        text: `Use the team’s smaller update for ${name}? A copy of this Mac’s data is saved first, so you can undo it.`,
        label: 'Use the team’s update', action: 'status-safety-accept-confirm', partition: p,
      } : null;
      const base = { key: `shrink-block:${p}`, figure: name, tip: KEEP_TIP(b), confirm: confirmObj, busy: isBusy(`keep:${p}`, `accept:${p}`) };
      if (!b.kept) {
        card({
          ...base, tone: 'bad',
          line: 'The team’s update would have removed a lot from this Mac, so it was not used yet. Review it first.',
          actions: [
            { action: 'status-safety-keep', label: 'Keep this Mac’s numbers', partition: p },
            { action: 'status-safety-accept', label: 'Use the team’s update…', partition: p, primary: true },
          ],
        });
      } else {
        card({
          ...base, tone: 'info',
          line: 'You kept this Mac’s numbers. The team’s smaller update stays set aside until a newer one arrives.',
          actions: [{ action: 'status-safety-accept', label: 'Use the team’s update…', partition: p }],
        });
      }
    }
    for (const s of sf.localShrink) {
      const p = s.partition;
      const name = partitionLabel(p, names);
      const tip = s.lost != null && s.pct != null ? `${s.lost} rows fewer than the last share (${fmtPct(s.pct)}). Nothing was sent for ${name}.` : `Nothing was sent for ${name}.`;
      if (s.blocked) {
        card({
          key: `shrink-local:${p}`, tone: 'bad', figure: name,
          line: 'This Mac’s numbers got much smaller since the last share, so they were held back. Review them before sharing.',
          tip,
          actions: [{ action: 'status-safety-share', label: 'Share anyway…', partition: p, primary: true }],
          confirm: confirm === `share:${p}` ? {
            text: `Share ${name} with the team even though it is much smaller? Teammates’ Macs save a copy before they take it in.`,
            label: 'Share anyway', action: 'status-safety-share-confirm', partition: p,
          } : null,
          busy: isBusy(`share:${p}`),
        });
      } else if (!s.acked) {
        card({
          key: `shrink-local:${p}`, tone: 'warn', figure: name,
          line: 'This Mac’s numbers got much smaller since the last share, and they were shared anyway. Check them before sharing again.',
          tip,
        });
      }
    }
    for (const d of sf.declined) {
      const name = partitionLabel(d.partition, names);
      card({
        key: `declined:${d.serverKey}`, tone: 'warn', figure: name,
        line: 'This Mac set aside the team’s latest numbers. You can still choose to use them.',
        tip: 'You undid this update by restoring the copy saved before it. It stays set aside until you choose.',
        actions: [{ action: 'status-safety-declined', label: 'Use them now…', partition: d.serverKey, primary: true }],
        confirm: confirm === `declined:${d.serverKey}` ? {
          text: `Use the team’s latest numbers for ${name}? A copy of this Mac’s data is saved first.`,
          label: 'Use them now', action: 'status-safety-declined-confirm', partition: d.serverKey,
        } : null,
        busy: isBusy(`declined:${d.serverKey}`),
      });
    }
    for (const w of sf.shrinkWarnings) {
      const p = w.partition;
      const name = partitionLabel(p, names);
      const when = clockLabel(w.at);
      const confirmObj = confirm === `undo:${p}` && undoPick ? {
        text: `Undo the team update for ${name}? This Mac goes back to the copy saved ${undoPick.date} at ${undoPick.time}, just before it arrived, and Fanmetrics restarts. Anything else that arrived in the same update is set aside too; you can still use it later.`,
        label: 'Undo and restart', action: 'status-safety-undo-confirm', partition: p,
      } : null;
      card({
        key: `shrink-warn:${p}`, tone: 'warn', figure: name,
        line: 'The team’s update was used, but it removed a lot from this Mac. Check it; the copy saved before it can bring it back.',
        tip: `${w.lost != null && w.pct != null ? `${w.lost} rows fewer (${fmtPct(w.pct)})` : 'Fewer rows'}${when ? `, ${when}` : ''}.`,
        actions: [
          { action: 'status-safety-keep', label: 'Looks right', partition: p },
          { action: 'status-safety-undo', label: 'Undo this update…', partition: p, primary: true },
        ],
        confirm: confirmObj,
        busy: isBusy(`keep:${p}`, `undo:${p}`),
      });
    }
    const drift = crosscheckDrift(crosscheck);
    if (drift.length) {
      const n = drift.length;
      const items = drift.slice(0, 5).map((d) => {
        const name = partitionLabel(d.partition, names);
        if (d.verdict === 'count_drift') {
          return `${name}: this Mac ${rows(d.local && d.local.rows)} rows, team ${rows(d.team && d.team.rows)}.`;
        }
        return `${name}: same counts, different contents.`;
      });
      const at = clockLabel(crosscheck.at);
      if (at) items.push(`Checked ${at}.`);
      card({
        key: 'crosscheck', tone: 'warn', figure: n === 1 ? '1 artist differs' : `${n} artists differ`,
        line: 'Today’s count check found numbers on this Mac that differ from the team’s.',
        tip: items.join(' '),
        actions: [{ action: 'status-safety-xcheck', label: 'Compare again', primary: true }],
        busy: isBusy('xcheck'),
      });
    }
    if (f && f.team && f.team.mismatch === true) {
      const behind = f.team.thisMacBehind === true;
      const devs = Array.isArray(f.team.devices) ? f.team.devices : [];
      card({
        key: 'versions', tone: behind ? 'warn' : 'info', figure: 'Different versions',
        line: behind ? 'This Mac runs an older version than another Mac on the team.' : 'Your team’s Macs run different versions of the app.',
        tip: devs.map((d) => `${d && d.isMe ? 'This Mac' : ((d && d.label) || 'A Mac')}: ${(d && d.appVersion) || 'unknown'}`).join(' · '),
        action: behind ? { run: 'check-update', label: 'Update app' } : null,
      });
    }
    if (f && f.capturePaused === true) {
      card({
        key: 'capture-paused', tone: 'info', figure: 'Captures paused',
        line: 'The team owner paused streaming captures for now.',
        tip: 'Your numbers stay as they are. Captures can run again once the owner turns them back on.',
      });
    }
  } catch (_) { /* a malformed answer yields the cards built so far */ }
  return out;
}

// ── undo: which copy to go back to ──────────────────────────────────────────

/** The newest undamaged "Before team update" copy made at or before `atIso` (+60 s). → { name, date, time } | null */
export function pickPreApplyCopy(list, atIso) {
  const at = Date.parse(atIso);
  if (!Number.isFinite(at) || !list || !Array.isArray(list.backups)) return null;
  const hits = list.backups
    .filter((b) => b && b.kind === 'pre-apply' && !b.damaged && !b.newer && typeof b.name === 'string' && Date.parse(b.at) <= at + 60000)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const b = hits[0];
  return b ? { name: b.name, date: backupDateLabel(b.at) || '—', time: clockLabel(b.at) || '—' } : null;
}

// ── toast words ─────────────────────────────────────────────────────────────

/** The one toast line for a safety call's answer. */
export function safetyResultMessage(kind, res, name) {
  const r = res && typeof res === 'object' ? res : {};
  if (r.ok === true) {
    switch (kind) {
      case 'keep': return `Kept this Mac’s numbers for ${name}.`;
      case 'accept': return `Using the team’s update for ${name}. It arrives in a moment.`;
      case 'share': return `Sharing ${name} now.`;
      case 'declined': return `Taking in the team’s latest numbers for ${name}.`;
      case 'xcheck': return r.verdict === 'count_drift' || r.verdict === 'hash_drift'
        ? 'Compared with the team. Some numbers still differ.' : 'Compared with the team. Everything matches.';
      default: return 'Done.';
    }
  }
  switch (r.code) {
    case 'E_DB_READ_ONLY': return 'This Mac’s data is read-only right now. Nothing was changed.';
    case 'E_RESTORE_IN_PROGRESS': return 'A restore is running. Try again when it finishes.';
    case 'E_NOT_FOUND': return 'That choice is no longer waiting. Nothing was changed.';
    case 'E_XCHECK_THROTTLED': return 'The counts were compared with the team recently. They will be compared again later.';
    case 'E_IDENTITY_NO_SESSION': return 'This Mac is not signed in to the team.';
    default: return typeof r.message === 'string' && r.message && r.message.length < 200 ? r.message : 'That didn’t work. Nothing was changed.';
  }
}

// ── bridge ──────────────────────────────────────────────────────────────────

function _syncApi() {
  const api = (typeof window !== 'undefined' && window && window.api) ? window.api : null;
  return api && api.sync ? api.sync : null;
}

async function _call(method, args) {
  const s = _syncApi();
  if (!s || typeof s[method] !== 'function') return { ok: false, code: 'E_NOT_READY' };
  try {
    const res = await s[method](...args);
    return res && typeof res === 'object' ? res : { ok: false, code: 'E_NOT_READY' };
  } catch (_) {
    return { ok: false, code: 'E_FAILED' };
  }
}

async function _orNull(method, args) {
  const s = _syncApi();
  if (!s || typeof s[method] !== 'function') return null;
  try { return await s[method](...args); } catch (_) { return null; }
}

/** Boot / refresh read: flags + the CACHED cross-check (never forces a run). */
export async function loadSyncSafety() {
  const [flags, crosscheck] = await Promise.all([_orNull('flags', []), _orNull('crosscheck', [{ force: false }])]);
  return { flags, crosscheck };
}

/** Settings › Advanced › Sync details read. */
export async function loadSyncDebug() {
  const [snap, flags, cc] = await Promise.all([_orNull('debugSnapshot', []), _orNull('flags', []), _orNull('crosscheck', [{ force: false }])]);
  return { snap, flags, cc };
}

export const runShrinkKeep = (p) => _call('shrinkKeep', [p]);
export const runShrinkAccept = (p) => _call('shrinkAccept', [p]);
export const runPublishAnyway = (p) => _call('publishAnyway', [p]);
/** ONE argument: main ignores a second `seq`. */
export const runApplyDeclined = (key) => _call('applyDeclined', [key]);
export const runCrosscheck = (opts) => _call('crosscheck', [{ force: !!(opts && opts.force) }]);

/** diagnostics.send({ note, upload }) → { ok, fileName?, uploaded, message }. Never throws. */
export async function sendDiagnostics({ note = '', upload = false } = {}) {
  const api = (typeof window !== 'undefined' && window && window.api) ? window.api : null;
  if (!api || !api.diagnostics || typeof api.diagnostics.send !== 'function') {
    return { ok: false, uploaded: false, code: 'E_NOT_READY', message: 'Diagnostics are not available on this Mac.' };
  }
  try {
    const res = await api.diagnostics.send({ note: String(note || ''), upload: upload === true });
    return res && typeof res === 'object' ? res : { ok: false, uploaded: false, code: 'E_FAILED', message: 'That didn’t work. Nothing was changed.' };
  } catch (_) {
    return { ok: false, uploaded: false, code: 'E_FAILED', message: 'That didn’t work. Nothing was changed.' };
  }
}

/** "4 Nov, 14:05" in local time; '' when unknown. */
export function stampLabel(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${mon}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
