// adapters/status-adapter.js — "Is everything working?" (1.6 B5, 2026-09-30).
//
// The ONLY renderer caller of window.api.status.*. It turns the machine-form
// rows that `status:load` returns (electron/v2/read-models/status-read-model.js)
// plus the Team sync hook (adapters/status-sync-adapter.js) into ONE view model
// that screens/status/view.js draws. Every rendering decision lives here or in
// the view: which words, which dot, which single fix button. The main process
// sends codes and figures, never sentences.
//
// ROW CONTRACT (each row): a dot (ok · warn · bad · off · unknown) + one
// compact figure + a when-column + EXACTLY ONE fix.
//
// MISSING IS NEVER ZERO. An unreadable row is `unknown`: the figure is "—" and
// the reason travels in `fig.reason` (the view puts it behind the ⓘ).
//
// READERS. A reader Mac (`collectRole === 'reader'`) has no capture and no
// schedule, so those two rows are not built at all (removed, not disabled).
//
// Pure except `loadStatusRaw` / the action helpers (they call window.api and
// never throw).

import {
  checkEditionNow, publishEditionNow, loadEditionStatus, editionRoleOf, editionAttentionFrom,
  releaseDemotionHold, resetPartitionFromTeam,
} from './edition-sync-adapter.js';
import { describeUpdateCheck } from './update-check-result.js';
import { capFirst } from '../lib/text-case.js';
import { fmtRelative, JUST_NOW } from '../lib/passport-format.js';

// ── small formatters ────────────────────────────────────────────────────────

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

function _ms(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
}

/** "just now", "12 minutes ago", "3 hours ago", "2 days ago" (release-18: the
 *  shared Intl ladder, lib/passport-format.js fmtRelative); '—' when the
 *  instant is unknown. A future instant reads "just now". */
export function ago(iso, nowMs) {
  const t = _ms(iso);
  const now = _ms(nowMs);
  if (t === null || now === null) return '—';
  return fmtRelative(new Date(Math.min(t, now)).toISOString(), { now, maxDays: Infinity }) || JUST_NOW;
}

/** Minutes after midnight → "HH:MM". */
export function clock24(minutes) {
  if (!Number.isFinite(minutes)) return '—';
  const m = Math.max(0, Math.min(1439, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "14 GB", "820 MB"; '—' when unknown. Never 0 for an unread size. */
export function sizeLabel(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= GB) return `${bytes >= 100 * GB ? Math.round(bytes / GB) : (Math.round((bytes / GB) * 10) / 10)} GB`;
  return `${Math.max(1, Math.round(bytes / MB))} MB`;
}

/** "today 09:00", "tomorrow 09:00", "Mon 09:00" for a future reminder; null when unknown. */
export function reminderLabel(iso, nowMs) {
  const t = _ms(iso);
  const now = _ms(nowMs);
  if (t === null || now === null) return null;
  const d = new Date(t);
  const n = new Date(now);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((dayStart(d) - dayStart(n)) / 86400000);
  if (diff <= 0) return `today ${hhmm}`;
  if (diff === 1) return `tomorrow ${hhmm}`;
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${hhmm}`;
}

/** "14:05" (local); null when unknown. */
export function clockLabel(iso) {
  const t = _ms(iso);
  if (t === null) return null;
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ── states and words ────────────────────────────────────────────────────────

export const DOT_LABELS = Object.freeze({
  ok: 'Working',
  warn: 'Needs a look',
  bad: 'Not working',
  off: 'Off',
  unknown: 'Could not be read',
});

const STATES = new Set(['ok', 'warn', 'bad', 'off', 'unknown']);
const stateOf = (s) => (STATES.has(s) ? s : 'unknown');

const UNKNOWN_REASON = Object.freeze({
  unreadable: 'This could not be read just now. Check again in a moment.',
  no_accounts: 'No account is connected yet, so there is nothing to check.',
  never_synced: 'Nothing has been sent to the Google Sheet yet.',
  updater_unreadable: 'The update check could not be read.',
});

function unknownFig(reason) {
  return { kind: 'dash', reason: UNKNOWN_REASON[reason] || UNKNOWN_REASON.unreadable };
}

// ── fixes ───────────────────────────────────────────────────────────────────
// { label, tone?, route?, section? }  → a navigation (the global open-artist-at)
// { label, tone?, run }               → an in-place action (status-run)

// `anchor` (optional) names one block in that section (core/settings-anchor.js).
const goSettings = (label, section, tone, anchor) => ({ label, tone: tone || null, route: 'settings', section, ...(anchor ? { anchor } : {}) });
// The Schedule block on Settings › Connections & keys (settings/sections/collector.js).
const SCHEDULE_ANCHOR = 'cn-schedule';
// The Collector Mac block above it (settings/sections/collector-mode.js, 1.8.4).
const COLLECTOR_ANCHOR = 'cn-collector';

// ── rows ────────────────────────────────────────────────────────────────────

const ROW_META = Object.freeze({
  captures: { iconName: 'link', tip: 'The bar is every account by state: red has stopped collecting, amber needs a sign-in or is overdue, grey is off, green is working. Show lists them by what they need.' },
  schedule: { iconName: 'clock', tip: 'When this Mac collects on its own. A filled dot already ran today; the hollow dot is next.' },
  sync: { iconName: 'users', tip: 'Sharing this Mac’s numbers with the other Macs on your team. It is not set up on this Mac yet.' },
  sheets: { iconName: 'grid', tip: 'A copy of the daily numbers in your Google Sheet, updated after each collection.' },
  calendar: { iconName: 'calendar', tip: 'Your Google Calendar, read-only. Events show on the Calendar; nothing is ever written back to Google.' },
  backups: { iconName: 'shield', tip: 'A copy of all your data is saved on this Mac every night, and the newest 14 are kept. Copies are also made before updates that change the database and when you choose Back up now. Restore brings any copy back.' },
  disk: { iconName: 'monitor', tip: 'Free space on this Mac. Amber under 20 GB and red under 5 GB, when captures and backups start to fail.' },
  app: { iconName: 'download', tip: 'Updates download by themselves. A restart puts the new version in place; nothing is lost.' },
});

// Platform names for the account chips (the usual.js table plus the pitching
// services Connections also lists). Unknown keys read as their own name.
const PLATFORM_NAMES = Object.freeze({
  instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube',
  youtubemusic: 'YouTube Music', spotify: 'Spotify', applemusic: 'Apple Music', apple: 'Apple Music',
  amazon: 'Amazon Music', amazonmusic: 'Amazon Music', pandora: 'Pandora', soundcloud: 'SoundCloud', twitch: 'Twitch',
  x: 'X', twitter: 'X', threads: 'Threads', bandcamp: 'Bandcamp', deezer: 'Deezer', tidal: 'Tidal', shazam: 'Shazam',
  groover: 'Groover', dailyplaylists: 'Daily Playlists', submithub: 'SubmitHub', playlistpush: 'Playlist Push',
});

/** "youtube_music_2" → "YouTube Music". */
export function platformTitle(key) {
  const k = String(key == null ? '' : key).toLowerCase().replace(/_\d+$/, '').replace(/[\s_-]+/g, '');
  if (PLATFORM_NAMES[k]) return PLATFORM_NAMES[k];
  const raw = String(key == null ? '' : key).replace(/_\d+$/, '').replace(/_/g, ' ').trim();
  return raw ? capFirst(raw) : 'Account';
}

/**
 * The handle as shown: "@max" for a real handle; a display name ("Delia
 * Marsh", anything with a space) is printed as it is, never with an "@".
 */
export function shownHandle(h) {
  const v = typeof h === 'string' ? h.trim() : '';
  if (!v) return '';
  if (v.startsWith('@')) return v;
  return /\s/.test(v) ? v : `@${v}`;
}

// The capture states, in the order the detail lists them (what needs you first).
export const CAPTURE_GROUPS = Object.freeze([
  { key: 'stopped', label: 'Stopped', tip: 'Nothing has been collected for longer than this account usually waits, or nothing ever was.' },
  { key: 'signin', label: 'Sign-in expired', tip: 'The last capture was turned away at sign-in. Sign in again in Connections.' },
  { key: 'due', label: 'Overdue', tip: 'Collected before, but later than usual, or one of the parts it needs is missing.' },
  { key: 'off', label: 'Off', tip: 'These accounts are not graded right now.' },
]);

function _captureGroup(c) {
  if (c.state === 'bad') return 'stopped';
  if (c.state === 'warn') return c.signIn === true ? 'signin' : 'due';
  if (c.state === 'ok') return 'ok';
  return 'off';
}

const _plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function capturesRow(r, { nowMs }) {
  const accounts = Array.isArray(r.accounts) ? r.accounts : [];
  // ONE flat list of accounts, grouped by what they need (2026-10-01 redesign:
  // "status looks sloppy"). A chip is the platform logo plus its name, or the
  // handle ONLY when that artist holds 2+ accounts on the platform (owner rule);
  // the artist rides along as an avatar when there is more than one artist.
  const items = [];
  for (const a of accounts) {
    const baseCount = new Map();
    for (const c of Array.isArray(a.connections) ? a.connections : []) baseCount.set(c.base, (baseCount.get(c.base) || 0) + 1);
    for (const c of Array.isArray(a.connections) ? a.connections : []) {
      const platformKey = c.base || c.platformKey;
      const handle = shownHandle(c.handle);
      const shared = (baseCount.get(c.base) || 0) > 1;
      // 'team:' keys are captured by hand (for-Artists dashboards, pitching
      // portals); the schedule never runs them. Everything else is scheduled.
      const manual = String(c.key || '').startsWith('team:');
      const showHandle = shared && !manual && !!handle;
      // Two accounts on one platform must read differently: the hand-captured
      // one is the platform's "for Artists" dashboard (rev1 L4).
      const label = showHandle ? handle
        : (shared && manual ? `${platformTitle(platformKey)} for Artists` : platformTitle(platformKey));
      const persona = c.persona && !c.persona.primary && c.persona.name ? String(c.persona.name) : null;
      items.push({
        platformKey,
        platform: platformTitle(platformKey),
        handle: handle || null,
        showHandle,
        manual,
        label,
        artist: String(a.name || ''),
        persona,
        state: stateOf(c.state),
        signIn: c.signIn === true,
        group: _captureGroup({ state: stateOf(c.state), signIn: c.signIn === true }),
      });
    }
  }
  const groups = CAPTURE_GROUPS
    .map((g) => ({ ...g, items: items.filter((it) => it.group === g.key) }))
    .filter((g) => g.items.length);
  const ok = items.filter((it) => it.group === 'ok');
  const counts = { stopped: 0, signin: 0, due: 0, off: 0, ok: ok.length };
  for (const it of items) if (it.group !== 'ok') counts[it.group] += 1;
  const state = stateOf(r.state);
  const parts = [];
  if (counts.stopped) parts.push(`${counts.stopped} stopped`);
  if (counts.signin) parts.push(`${counts.signin} sign-in${counts.signin === 1 ? '' : 's'} expired`);
  if (counts.due) parts.push(`${counts.due} overdue`);
  if (r.siteChangeCount > 0) parts.push(r.siteChangeCount === 1 ? '1 site changed' : `${r.siteChangeCount} sites changed`);
  if (state === 'ok') parts.push(`All ${_plural(items.length, 'account', 'accounts')} working`);
  const when = r.lastRunAt ? `last collected ${ago(r.lastRunAt, nowMs)}` : '';
  return {
    fig: state === 'unknown' ? unknownFig(r.reason) : {
      kind: 'accounts',
      total: items.length,
      counts,
      groups,
      okCount: ok.length,
      multiArtist: accounts.length > 1,
      // Lead with what needs action: the detail starts open when an account
      // has stopped or its sign-in expired (the viewer's choice wins after).
      defaultOpen: counts.stopped > 0 || counts.signin > 0,
      cause: null,
    },
    note: state === 'ok' || state === 'unknown' ? '' : parts.filter((p) => !p.startsWith('All ')).join(' · '),
    line: state === 'unknown' ? '' : [...parts, when].filter(Boolean).join(' · '),
    when: when || '—',
    lastRunAt: r.lastRunAt || null,
    fix: { label: 'Open Connections', route: 'connections', section: null },
  };
}

// 1.8.4 collector mode: the schedule row's words on the collector Mac and on
// every other Mac (electron/v2/read-models/status-read-model.js reasons).
export const COLLECTOR_STATUS_WORDS = Object.freeze({
  not_collector: 'Sweeps run on the team’s collector Mac',
  restart_pending: 'The Collector Mac switch changes after Fanmetrics restarts',
  collector_not_writer: 'This Mac is the collector, but not the team’s writer, so no sweep runs. The owner makes it the writer in Settings › Team',
  collector_switch_off: 'Automatic collection is off on this collector Mac, so no sweeps run. Turn it on in Settings › Connections & keys › Schedule',
  collector_manual: 'The schedule on this collector Mac is set to manual, so no sweeps run on their own. Choose daily or weekly in Settings › Connections & keys › Schedule',
  collector_role_stale: 'This Mac has not heard from the team for over 10 days, so no sweep runs. Connect it to the internet and check Settings › Team',
  waiting_offline: 'A sweep is waiting for this Mac to be back online',
  failed: 'Today’s sweep did not finish',
  missed: 'A scheduled sweep did not run',
  artist_excluded: 'Some artists are left out of the sweep',
  owed: 'Some artists were not fully swept this period',
  period_stale: 'The schedule may have skipped a sweep. Check the schedule and the time zone in Settings, then use Run sweep now if an artist is out of date',
  period_unconfirmed: 'No sweep is recorded on this Mac for this period, so it may have been skipped. Check that the Mac’s date and time are set automatically. The next scheduled sweep runs as usual',
});
// The fix offered next to a missed / failed / owed sweep on a running collector,
// only when main says "Run sweep now" would be allowed (same IPC as Settings).
export const SWEEP_NOW_FIX = Object.freeze({ label: 'Run sweep now', run: 'sweep-now' });
const SWEEP_NOW_REASONS = Object.freeze(['missed', 'failed', 'owed', 'partial', 'waiting_offline']);
// Why a sweep did not run, from the scheduler's last skip (plain causes).
export const SWEEP_SKIP_WORDS = Object.freeze({
  offline: 'this Mac was offline',
  busy: 'another collection was running',
  restoring: 'a backup was being restored',
  not_writer: 'this Mac is not the team’s writer',
  other: 'the sweep was held back',
});

/** The per-artist lines for the ⓘ: "Delia Marsh: last swept 2 hours ago". */
export function collectorArtistLines(c, nowMs) {
  const list = c && Array.isArray(c.artists) ? c.artists : [];
  return list.map((a) => {
    if (a.included === false) return `${a.name}: left out of the sweep (turn it on in Settings › Connections & keys › Schedule)`;
    return a.lastOkAt ? `${a.name}: last swept ${ago(a.lastOkAt, nowMs)}` : `${a.name}: not swept yet`;
  });
}

function _collectorNote(r) {
  const c = r.collector && typeof r.collector === 'object' ? r.collector : null;
  const base = COLLECTOR_STATUS_WORDS[r.reason] || '';
  if (!c) return base;
  if (r.reason === 'missed' && c.skipCause) return `${base}: ${SWEEP_SKIP_WORDS[c.skipCause] || SWEEP_SKIP_WORDS.other}`;
  if (r.reason === 'failed' && c.lastFailure && c.lastFailure.network) return `${base}: the network was down`;
  if (r.reason === 'owed' && c.sweepNow && c.sweepNow.owed.length) {
    // Round 4: an artist swept minutes before this period began (its sweep
    // straddled the start) is not failing; say so instead of "Reconnect".
    const early = new Set(Array.isArray(c.sweepNow.owedJustBefore) ? c.sweepNow.owedJustBefore : []);
    const e = c.sweepNow.owed.filter((x) => early.has(x));
    const n = c.sweepNow.owed.filter((x) => !early.has(x));
    const parts = [];
    if (n.length) parts.push(`${n.join(', ')} ${n.length === 1 ? 'was' : 'were'} not fully swept this period. Reconnect in Connections, then Run sweep now`);
    if (e.length) parts.push(`${e.join(', ')} ${e.length === 1 ? 'was' : 'were'} swept just before this period began, so that sweep counts for the previous period. ${e.length === 1 ? 'It is' : 'They are'} swept again at the next scheduled time, or use Run sweep now`);
    return parts.join('. ');
  }
  if (r.reason === 'artist_excluded') {
    const out = (c.artists || []).filter((a) => a.included === false).map((a) => a.name);
    if (out.length) return `${out.join(', ')} ${out.length === 1 ? 'is' : 'are'} left out of the sweep`;
  }
  return base;
}

function scheduleRow(r, { nowMs }) {
  const state = stateOf(r.state);
  const pos = (m) => Math.max(0, Math.min(100, (m / 1440) * 100));
  const c = r.collector && typeof r.collector === 'object' ? r.collector : null;
  if (c && (r.reason === 'not_collector' || r.reason === 'restart_pending')) {
    // Calm on every Mac that is not the collector: nothing to fix here.
    const note = _collectorNote(r);
    return {
      fig: { kind: 'text', text: r.reason === 'not_collector' ? 'On the collector Mac' : 'Restart to apply' },
      note,
      when: '',
      fix: goSettings('Collector Mac…', 'connections-keys', null, COLLECTOR_ANCHOR),
    };
  }
  let fig;
  let when = '—';
  if (state === 'unknown') fig = unknownFig(r.reason);
  else if (r.enabled !== true) fig = { kind: 'text', text: 'Off' };
  else {
    fig = {
      kind: 'day',
      runs: (Array.isArray(r.runs) ? r.runs : []).map((x) => ({ pos: pos(x.minutes), ok: x.ok !== false })),
      nowPos: Number.isFinite(r.nowMinutes) ? pos(r.nowMinutes) : null,
      nextPos: r.nextIsToday && Number.isFinite(r.nextMinutes) ? pos(r.nextMinutes) : null,
    };
    if (r.nextAt) when = r.nextIsToday && Number.isFinite(r.nextMinutes) ? `next ${clock24(r.nextMinutes)}` : 'next tomorrow';
  }
  if (c) {
    const note = _collectorNote(r) || ({ late: 'Today’s run has not started', partial: 'Some of today’s run failed' }[r.reason] || '');
    const lines = collectorArtistLines(c, nowMs);
    const tip = lines.length ? `Sweeps run here, one artist at a time. ${lines.join('. ')}.` : null;
    const canSweep = c.source !== 'off' && c.sweepNow && c.sweepNow.allowed === true && SWEEP_NOW_REASONS.includes(r.reason);
    const fix = canSweep
      ? { ...SWEEP_NOW_FIX }
      : (r.reason === 'collector_not_writer' || r.reason === 'collector_role_stale')
        ? goSettings('Team settings…', 'team', null)
        : (r.reason === 'artist_excluded' ? goSettings('Choose artists', 'connections-keys', null, SCHEDULE_ANCHOR) : goSettings('Change times', 'connections-keys', null, SCHEDULE_ANCHOR));
    return { fig, note, when, fix, ...(tip ? { tip } : {}) };
  }
  const note = { late: 'Today’s run has not started', partial: 'Some of today’s run failed', failed: 'Today’s run failed' }[r.reason] || '';
  return { fig, note, when, fix: goSettings('Change times', 'connections-keys', null, SCHEDULE_ANCHOR) };
}

// Team sync (PLAN-SYNC-1.7). One row for every state the sync adapter can answer:
//   not_set_up · waiting · ok · stale · paused · offline · compat (+ writer_old, errors)
// The figure is the arrow between the two Macs; the when-column is "received 2 h ago"
// (reader) or "sent 2 h ago" (writer); the single button follows `fixAction`.
export const SYNC_NOTES = Object.freeze({
  waiting_first: 'Waiting for the first update',
  never_published: 'Nothing has been sent yet',
  stale: 'No new data for over a week',
  relay_paused: 'The team connection is paused',
  source_lag: 'One source has not been captured for over a week',
  signed_out: 'Signed out. Sign in again to reconnect',
  not_member: 'Ask the owner to add this Mac to the team again',
  relay_offline: 'Can’t reach the team connection',
  relay_error: 'Couldn’t confirm this Mac’s place on the team',
  update_app: 'Update this app to read the new data',
  writer_app_old: 'The owner’s Mac needs updating',
  publish_error: 'The last send did not finish',
  // FU-BOOT: the relay refused this Mac's publish. It says so when another Mac
  // is the writer, but also when this account is no longer an owner or admin
  // (0011_editions_fixes.sql), so the words name only what is certain.
  E_EDITION_NOT_WRITER: 'Not the writer. This Mac can no longer send the team’s data',
});

// Set up, but this Mac has no confirmed role right now (asleep / offline / refused / signed out).
const NO_STANDING_FIG = Object.freeze({ relay_paused: 'Relay asleep', relay_offline: 'Can’t reach the team', signed_out: 'Signed out', not_member: 'Not on the team', relay_error: 'Not confirmed' });

function syncFix(s) {
  const send = s.direction === 'send';
  switch (s.fixAction) {
    case 'check_now': return { label: 'Check now', run: 'edition-check' };
    case 'publish_now': return { label: 'Publish now', run: 'edition-publish' };
    // A paused relay wakes on the next heartbeat; the press is the role's own action.
    case 'wake_relay': return send ? { label: 'Publish now', run: 'edition-publish' } : { label: 'Check now', run: 'edition-check' };
    case 'update_app': return { label: 'Update app', run: 'check-update' };
    default: return goSettings('Open Settings', 'team');
  }
}

function syncRow(sync, nowMs = Date.now()) {
  const s = sync && typeof sync === 'object' ? sync : { state: 'unknown' };
  if (s.state === 'not_set_up') {
    return {
      state: 'off',
      fig: { kind: 'text', text: 'Not set up yet' },
      note: '',
      when: '—',
      fix: goSettings('Set up', 'team'),
    };
  }
  const state = stateOf(s.state);
  const send = s.direction === 'send';
  const peer = s.peerLabel || 'Other Mac';
  const at = send ? (s.lastSentAt || s.lastAt) : (s.lastReceivedAt || s.lastAt);
  const base = (typeof s.reason === 'string' && SYNC_NOTES[s.reason]) || '';
  // fix16 w-ui: the publisher's next try, said quietly beside any note.
  const retry = send && clockLabel(s.retryAt) ? `Retrying at ${clockLabel(s.retryAt)}` : '';
  const note = base && retry ? `${base} · ${retry}` : (base || retry);
  return {
    state,
    fig: s.direction === 'send' || s.direction === 'receive'
      ? { kind: 'link', from: send ? 'This Mac' : peer, to: send ? peer : 'This Mac' }
      : (NO_STANDING_FIG[s.reason] ? { kind: 'text', text: NO_STANDING_FIG[s.reason] } : unknownFig('unreadable')),
    note,
    when: at ? `${send ? 'sent' : 'received'} ${ago(at, nowMs)}` : '—',
    fix: syncFix(s),
  };
}

function sheetsRow(r, { nowMs }) {
  const state = stateOf(r.state);
  const last = r.last && typeof r.last === 'object' ? r.last : null;
  let fig;
  let fix;
  if (r.reason === 'not_connected') {
    fig = { kind: 'text', text: 'Not connected' };
    fix = goSettings('Set up', 'data');
  } else if (state === 'unknown') {
    fig = unknownFig(r.reason);
    fix = { label: 'Sync now', run: 'sheets-sync' };
  } else {
    fig = { kind: 'result', ok: !!(last && last.ok), text: last && last.ok ? 'Updated' : 'Stopped' };
    fix = state === 'bad' ? goSettings('Reconnect', 'data', 'bad') : { label: 'Sync now', run: 'sheets-sync' };
  }
  let note = '';
  if (state === 'bad') note = last && last.failedCount > 1 ? `${last.failedCount} failed` : 'Last update failed';
  else if (r.reason === 'stale') note = 'Not updated for a week';
  return { fig, note, when: last ? ago(last.at, nowMs) : '—', fix };
}

const BACKUP_NOTES = Object.freeze({
  nightly_failed: 'Last night’s backup failed',
  nightly_old: 'No nightly copy for over 4 days',
  nightly_late: 'Last night’s backup did not run',
  low_disk: 'Skipped: not enough free disk',
  nightly_pending: 'The first nightly copy is on its way',
  nightly_off: 'Nightly backups are off',
});

// FU-BOOT rev1 (critic C1): read-only kinds where Restore and Back up now
// cannot run (both first write a verified copy of the current data). The row
// offers the data folder instead, where the backups are. Every other
// read-only kind drops Back up now too (rev2, N1) but keeps Restore.
const NO_RESTORE_KINDS = Object.freeze(['damaged', 'open', 'disk']);

function backupsRow(r, { nowMs, dbReadOnlyKind = null }) {
  const state = stateOf(r.state);
  const n = r.newest && typeof r.newest === 'object' ? r.newest : null;
  const ni = r.nightly && typeof r.nightly === 'object' ? r.nightly : null;
  let fig;
  if (state === 'unknown') fig = unknownFig(r.reason);
  else if (ni && ni.enabled && ni.count > 0) fig = { kind: 'text', text: `${ni.count} kept · ${sizeLabel(ni.totalBytes)}` };
  else if (!n) fig = { kind: 'text', text: 'No backup yet' };
  else fig = { kind: 'text', text: `Newest copy · ${sizeLabel(n.bytes)}` };
  let note = BACKUP_NOTES[r.reason] || '';
  if (!note && n && ni && ni.lastAt && n.at !== ni.lastAt) note = `Newest copy ${ago(n.at, nowMs)}`;
  let when = '—';
  if (ni && ni.lastAt) when = `nightly ${ago(ni.lastAt, nowMs)}`;
  else if (n) when = ago(n.at, nowMs);
  // Restore… only when there is a copy to bring back (2026-10-01): with no
  // backup on this Mac the sheet could only say so.
  const hasCopy = !!n || !!(ni && ni.count > 0);
  // The line: what is kept, a warning if there is one, and when (the "newest
  // copy" aside stays in the note, not the line, so the line stays one line).
  const line = [fig.kind === 'text' ? fig.text : '', BACKUP_NOTES[r.reason] || '', when !== '—' ? when : ''].filter(Boolean).join(' · ');
  const restore = hasCopy ? { label: 'Restore…', action: 'status-backups-open' } : null;
  return {
    fig,
    note,
    line,
    when,
    ...(NO_RESTORE_KINDS.includes(dbReadOnlyKind)
      ? {
        fix: { label: 'Show data folder', run: 'show-storage' },
        secondary: null,
        tip: 'A copy of all your data is saved on this Mac every night, and the newest 14 are kept in the backups folder inside the data folder. While your data can’t be read, copies can’t be made or brought back here.',
      }
      : dbReadOnlyKind
        // FU-BOOT rev2 (critic N1): read-only for a failed migration or a
        // settings refusal. The handle is query_only, so Back up now (VACUUM
        // INTO) always fails; Restore's safety copy uses the backup API and
        // still runs, so Restore stays.
        ? {
          fix: { label: 'Show data folder', run: 'show-storage' },
          secondary: restore,
          tip: 'A copy of all your data is saved on this Mac every night, and the newest 14 are kept in the backups folder inside the data folder. While your data is read-only, a new copy can’t be made, but Restore can still bring an earlier one back.',
        }
        : { fix: { label: 'Back up now', run: 'backup-now' }, secondary: restore }),
  };
}

function diskRow(r) {
  const state = stateOf(r.state);
  const free = Number.isFinite(r.freeBytes) ? r.freeBytes : null;
  const total = Number.isFinite(r.totalBytes) && r.totalBytes > 0 ? r.totalBytes : null;
  const app = Number.isFinite(r.appDataBytes) ? r.appDataBytes : null;
  let fig;
  let when = '—';
  if (state === 'unknown' || free === null) fig = unknownFig(r.reason);
  else {
    const freePct = total ? Math.round((free / total) * 100) : null;
    const appPct = total && app !== null ? Math.max(1, Math.min(100, (app / total) * 100)) : null;
    const otherPct = total ? Math.max(0, 100 - (free / total) * 100 - (appPct || 0)) : null;
    fig = {
      kind: 'disk',
      appPct, otherPct,
      // A size walk that hit its budget is a floor, so the figure reads ≈.
      appLabel: app === null ? '—' : `${r.appDataTruncated === true ? '≈' : ''}${sizeLabel(app)}`,
      freeLabel: `${sizeLabel(free)} free`,
    };
    // One figure only (the legend's "71.8 GB free"): no percentage beside it.
    void freePct;
    when = '';
  }
  const note = { low: 'Getting low', very_low: 'Almost full' }[r.reason] || '';
  // The free space is the line; the bar's legend names the app's own share.
  const line = fig.kind === 'disk' ? [fig.freeLabel, note].filter(Boolean).join(' · ') : note;
  return { fig, note, line, when, fix: { label: 'Show storage', run: 'show-storage' } };
}

function calendarRow(r, { nowMs }) {
  const state = stateOf(r.state);
  const n = Number.isFinite(r.calendars) ? r.calendars : 0;
  const read = r.lastReadAt ? ago(r.lastReadAt, nowMs) : '';
  let fig;
  if (state === 'unknown') fig = unknownFig(r.reason);
  else if (r.reason === 'needs_reauth') fig = { kind: 'text', text: read ? `Read ${read}` : 'Not read yet' };
  else if (r.reason === 'none_ticked') fig = { kind: 'text', text: 'None ticked' };
  else if (r.reason === 'read_failed') fig = { kind: 'text', text: 'Read failed' };
  else if (r.lastReadAt) fig = { kind: 'text', text: n > 1 ? `${n} calendars` : 'Connected' };
  else fig = { kind: 'text', text: 'Connected' };
  const note = {
    needs_reauth: 'Google Calendar needs you to sign in again',
    not_read_yet: 'Not read yet',
    none_ticked: 'No calendars ticked',
    read_failed: 'Couldn\u2019t read Google Calendar',
    stale: read ? `Last read ${read}` : 'Not read lately',
  }[r.reason] || '';
  // Settings only draws a sign-in button when the build has Google client credentials.
  const fix = r.reason === 'needs_reauth'
    ? (r.configured === false
      ? { label: 'Open Calendar settings', route: 'settings', section: 'calendars' }
      : { label: 'Sign in again', tone: 'primary', route: 'settings', section: 'calendars' })
    : r.reason === 'none_ticked'
      ? { label: 'Choose calendars', route: 'settings', section: 'calendars' }
      : { label: 'Open Calendar', route: 'event-calendar', section: null };
  // One short line; the age is said once.
  const line = {
    needs_reauth: `Needs you to sign in again${read ? ` \u00b7 read ${read}` : ''}`,
    not_read_yet: 'Not read yet',
    none_ticked: 'No calendars ticked',
    read_failed: `Couldn\u2019t read${read ? ` \u00b7 ${read}` : ''}`,
    stale: read ? `Last read ${read}` : 'Not read lately',
  }[r.reason] || (read ? `Read ${read}` : 'Connected');
  return { fig, note, line: state === 'unknown' ? '' : line, when: read || '\u2014', fix };
}

function appRow(r) {
  const state = stateOf(r.state);
  let fig;
  if (!r.version) fig = unknownFig(r.reason);
  else {
    const newer = r.latestVersion && r.latestVersion !== r.version ? r.latestVersion : null;
    fig = {
      kind: 'version', current: r.version,
      latest: (r.reason === 'update_ready' || r.reason === 'update_available') && newer ? newer : null,
      latestLabel: r.reason === 'update_ready' ? 'ready' : 'available',
    };
  }
  let fix = { label: 'Check', run: 'check-update' };
  if (r.reason === 'update_ready') fix = { label: 'Restart to update', run: 'install-update', tone: 'primary' };
  else if (r.reason === 'updates_off') fix = goSettings('Open Settings', 'advanced');
  const note = {
    update_ready: r.latestVersion ? `${r.latestVersion} is ready` : 'An update is ready',
    update_available: 'An update is available',
    check_failed: 'The last check failed',
    downloading: 'Downloading an update',
    updates_off: 'Automatic updates are off',
  }[r.reason] || '';
  const line = note || (state === 'ok' && r.version ? 'Up to date' : '');
  return { state, fig, note, line, when: '—', fix };
}

const BUILDERS = Object.freeze({
  captures: capturesRow, schedule: scheduleRow, sheets: sheetsRow, calendar: calendarRow, backups: backupsRow, disk: diskRow, app: appRow,
});

// ── Team sync notices (fix16 w-ui) ──────────────────────────────────────────
// Above the rows, one card per thing the person must choose or know about:
// a demotion hold, a partition the team's update could not land in, or a
// database that opened read-only. Figure first, one line, details behind ⓘ,
// at most one action (a choice that replaces data asks once more first).

const HOLD_LINES = Object.freeze({
  demotion: 'This Mac’s own changes are kept, so the team’s updates for them wait.',
  rejoin: 'Changes made here while away are kept, so the team’s updates for them wait.',
  org_switch: 'The previous team’s data is kept, so the new team’s updates wait.',
});

const PROBLEM_LINES = Object.freeze({
  E_EDITION_COLLISION: 'This Mac’s copy clashes with the team’s, so it can’t be updated.',
  E_EDITION_SIDECAR: 'The team’s update arrived incomplete.',
  E_EDITION_APPLY: 'The team’s update couldn’t be saved here.',
  E_EDITION_FK: 'The team’s update needs data this Mac doesn’t have yet.',
  E_EDITION_ORG_PENDING: 'Waiting for the team’s own update to arrive first.',
});

const PROBLEM_TIPS = Object.freeze({
  E_EDITION_COLLISION: 'Rows made on this Mac use the same names as the team’s. Replacing this Mac’s copy with the team’s keeps a backup of this Mac’s data first.',
  E_EDITION_SIDECAR: 'Part of the update was missing or did not match, so nothing from it was saved. It is tried again at the next check.',
  E_EDITION_APPLY: 'Nothing from the update was saved, so this Mac still shows the last update it received. It is tried again at the next check.',
  E_EDITION_FK: 'The update points at a release or account this Mac has not received yet. It usually lands once the team update arrives, and is tried again at the next check.',
  E_EDITION_ORG_PENDING: 'Artist updates land after the team’s own update, which names them.',
});

// Main's first step comes first on every kind: quit and reopen (FU-BOOT).
// Only a failed migration offers Restore — it needs the database open and
// takes a verified copy of it first, so it can't run on a file that would not
// open or is damaged (electron/main.js decideDbBootFailure).
const DB_READ_ONLY_LINES = Object.freeze({
  migration: 'The last update didn’t finish, so quit and reopen to retry it, or restore the copy made before it.',
  settings: 'A sync setting couldn’t be read, so quit and reopen; your data doesn’t need restoring.',
  damaged: 'Your data file is damaged, so quit and reopen, then put back a backup by hand if it stays damaged.',
  disk: 'The disk is full or couldn’t be written, so free some space, then quit and reopen.',
  open: 'Your data couldn’t be opened, so quit and reopen to try again.',
});

const DB_READ_ONLY_TIPS = Object.freeze({
  migration: 'Reopening tries the update again. If it fails again, Restore puts back the copy made just before the update.',
  settings: 'The settings file couldn’t be read, so your data was not updated. If reopening doesn’t help, the settings file needs repair.',
  damaged: 'Restore inside the app can’t fix this, because it first copies your current data and a damaged file can’t be copied. Quit, then move the damaged data file aside together with any files beside it with the same name ending in -wal or -shm. Copy the newest file from the backups folder into the data folder and give it the data file’s name.',
  disk: 'Restore and Back up now first save a copy of your current data, so they can’t help until there is free space.',
  open: 'If it still can’t open, check that the disk has free space and the data folder is still there. Restore inside the app needs your data open, so it can’t help here.',
});

function _partitionName(localPartition, names) {
  if (localPartition === 'org') return 'Team';
  const m = /^artist:(.+)$/.exec(String(localPartition || ''));
  return (m && names.get(m[1])) || 'An artist';
}

/**
 * syncNoticesFrom({ edition, raw, artists, confirm, busy }) → [notice]
 *   edition — normalized edition status (adapters/edition-sync-adapter.js) or null
 *   raw     — the status:load payload (its dbReadOnly) or null
 *   artists — [{ id, name }] to name artist partitions
 *   confirm — 'hold' | 'reset:<partition>' | null (the choice being confirmed)
 *   busy    — the same key while its call runs
 *   now     — ms clock for the one-week fade of dated notices (default Date.now())
 * notice: { key, tone, figure, line, tip, action|null, confirm|null, busy }
 *   action:  { action, label, partition? } | { run, label }
 *   confirm: { text, label, action, partition? }
 */
export function syncNoticesFrom({ edition = null, raw = null, artists = [], confirm = null, busy = null, now = Date.now() } = {}) {
  const names = new Map((Array.isArray(artists) ? artists : []).map((a) => [String(a && a.id), a && typeof a.name === 'string' ? a.name : null]));
  const out = [];
  const ro = raw && raw.dbReadOnly && typeof raw.dbReadOnly === 'object' ? raw.dbReadOnly : null;
  if (ro) {
    const kind = DB_READ_ONLY_LINES[ro.kind] ? ro.kind : 'open';
    out.push({
      key: 'db-read-only',
      tone: 'bad',
      figure: 'Read-only',
      line: DB_READ_ONLY_LINES[kind],
      tip: `${DB_READ_ONLY_TIPS[kind]} Nothing can be changed on this Mac until this is fixed${ro.code ? ` (${ro.code})` : ''}.`,
      action: kind === 'migration' ? { action: 'status-backups-open', label: 'Restore…' }
        : (kind === 'damaged' ? { run: 'show-storage', label: 'Show data folder' } : null),
      confirm: null,
      busy: false,
    });
  }
  const att = editionAttentionFrom(edition, { now });
  if (att.hold) {
    const h = att.hold;
    const n = h.artists.length;
    const figure = n > 0 ? `${n} artist${n === 1 ? '' : 's'} held` : (h.org ? 'Team data held' : 'Changes held');
    // Who is held, named (WUI-6): the artists, then the team's own data.
    const held = h.artists.map((p) => _partitionName(p, names)).concat(h.org ? ['team data'] : []);
    const heldLine = held.length ? `Held: ${held.join(', ')}. ` : '';
    // The service always keeps a copy before it replaces anything, and refuses
    // when it can't (E_BACKUP) — so the words never promise a loss (WUI-3).
    const tip = heldLine + (h.backupPath
      ? `Using the team’s data replaces the held changes. A copy of this Mac’s data was saved first: ${h.backupPath}`
      : `Using the team’s data replaces the held changes. A copy of this Mac’s data is saved first.${h.backupError ? ` (Last try: ${h.backupError})` : ''}`);
    const useLabel = h.kind === 'org_switch' ? 'Use the new team’s data' : 'Use the team’s data';
    out.push({
      key: 'hold',
      tone: 'warn',
      figure,
      line: HOLD_LINES[h.kind] || HOLD_LINES.demotion,
      tip,
      action: { action: 'status-sync-release', label: useLabel },
      confirm: confirm === 'hold' ? {
        text: h.backupPath
          ? `Replace the held changes with the ${h.kind === 'org_switch' ? 'new ' : ''}team’s data? A copy of this Mac’s data is kept.`
          : `Replace the held changes with the ${h.kind === 'org_switch' ? 'new ' : ''}team’s data? A copy of this Mac’s data is saved first.`,
        label: useLabel,
        action: 'status-sync-release-confirm',
      } : null,
      busy: busy === 'hold',
    });
  }
  for (const p of att.problems) {
    const name = _partitionName(p.localPartition, names);
    // FU-APPLY critic M1: rows only another artist's older team copy holds are
    // nothing of this Mac's: no reset (it would delete that artist's team rows).
    const waitingFor = p.code === 'E_EDITION_COLLISION' && Array.isArray(p.waitingFor) && p.waitingFor.length ? p.waitingFor : null;
    if (waitingFor) {
      const holders = waitingFor.map((lp) => _partitionName(lp, names)).join(', ');
      out.push({
        key: `problem:${p.partition}`,
        tone: 'warn',
        figure: name,
        line: `Waiting for ${holders}’s next team update.`,
        tip: `The team moved data from ${holders} to ${name}. It lands here once ${holders}’s own update arrives; nothing on this Mac needs replacing.`,
        action: { run: 'edition-check', label: 'Check now' },
        confirm: null,
        busy: false,
      });
      continue;
    }
    const collision = p.code === 'E_EDITION_COLLISION';
    const key = `reset:${p.partition}`;
    // While a hold waits the service refuses a reset (E_EDITION_HELD), so the
    // card points at the hold choice instead of offering a sure refusal (WUI-5).
    const offerReset = collision && !att.hold;
    const clashCount = collision && p.rows ? ` ${p.rows.toLocaleString('en-US')} ${p.rows === 1 ? 'row clashes' : 'rows clash'}.` : '';
    out.push({
      key: `problem:${p.partition}`,
      tone: collision ? 'bad' : 'warn',
      figure: name,
      line: PROBLEM_LINES[p.code],
      tip: collision && att.hold
        ? `${PROBLEM_TIPS[p.code]}${clashCount} Choose what to do with the held changes above first.`
        : `${PROBLEM_TIPS[p.code]}${clashCount}`,
      action: offerReset
        ? { action: 'status-sync-reset', label: 'Replace this Mac’s copy with the team’s', partition: p.partition }
        : (collision || p.code === 'E_EDITION_ORG_PENDING' ? null : { run: 'edition-check', label: 'Check now' }),
      confirm: offerReset && confirm === key ? {
        text: `Replace ${name} on this Mac with the team’s copy? A backup of this Mac’s data is kept first.`,
        label: 'Replace',
        action: 'status-sync-reset-confirm',
        partition: p.partition,
      } : null,
      busy: busy === key,
    });
  }
  // fix16 mop-up (edition-read-r1-5): a team update replaced rows this Mac
  // held on its own (a reader's Mac only shows the team's copy). Said, never
  // silent; a backup made before then may still hold them.
  for (const r of att.replaced) {
    const name = _partitionName(r.localPartition, names);
    out.push({
      key: `replaced:${r.partition}`,
      tone: 'warn',
      figure: name,
      line: `${r.rows} row${r.rows === 1 ? '' : 's'} made on this Mac ${r.rows === 1 ? 'was' : 'were'} replaced by the team’s copy.`,
      tip: 'This Mac shows the team’s data for this artist, so its own captures or edits were not kept. A backup made before then may still have them.',
      action: { action: 'status-backups-open', label: 'Backups…' },
      confirm: null,
      busy: false,
    });
  }
  // FU-BOOT: things to know, never to fix (tone 'info': no action, and they
  // don't turn the sync row amber). Retired artists, artists kept on this Mac
  // only, and the team this Mac left.
  if (att.retired.length) {
    const n = att.retired.length;
    const retiredNamed = att.retired.map((p) => { const m = /^artist:(.+)$/.exec(p); return (m && names.get(m[1])) || null; }).filter(Boolean);
    out.push({
      key: 'retired',
      tone: 'info',
      figure: `${n} artist${n === 1 ? '' : 's'} removed`,
      line: `The team removed ${n === 1 ? 'this artist' : 'these artists'}, so ${n === 1 ? 'its' : 'their'} team data left this Mac.`,
      // FU-BOOT rev1 (critic C4): the org apply has already removed their rows
      // (edition-apply.js removeArtistPartition); reader-local rows stay. The
      // roster no longer names them, so names are said only when still known.
      tip: `${retiredNamed.length ? `Removed: ${retiredNamed.join(', ')}. ` : ''}Notes and anything else made on this Mac for ${n === 1 ? 'it' : 'them'} were kept.`,
      action: null,
      confirm: null,
      busy: false,
    });
  }
  if (att.localOnly > 0) {
    const n = att.localOnly;
    out.push({
      key: 'local-only',
      tone: 'info',
      figure: `${n} artist${n === 1 ? '' : 's'} on this Mac only`,
      line: `The team’s list doesn’t name ${n === 1 ? 'this artist' : 'these artists'}, so team updates leave ${n === 1 ? 'it' : 'them'} as ${n === 1 ? 'it is' : 'they are'}.`,
      tip: 'They were added on this Mac, before it joined or while it was the owner’s Mac. They stay here and are not shared with the team.',
      action: null,
      confirm: null,
      busy: false,
    });
  }
  if (att.previousOrg) {
    const p = att.previousOrg;
    out.push({
      key: 'previous-org',
      tone: 'info',
      figure: 'Switched team',
      line: p.artists
        ? `${p.artists} artist${p.artists === 1 ? '' : 's'} from the previous team left this Mac.`
        : 'This Mac now follows the new team’s data.',
      tip: `The previous team’s data was removed when this Mac joined the new team.${p.keptRows ? ` ${p.keptRows.toLocaleString('en-US')} ${p.keptRows === 1 ? 'row' : 'rows'} made on this Mac for those artists ${p.keptRows === 1 ? 'was' : 'were'} kept.` : ''}`,
      action: null,
      confirm: null,
      busy: false,
    });
  }
  return out;
}

/**
 * The ONE test for "this team-sync card needs the person": drawn with a warn/bad
 * dot, never an info card, never the read-only database (not a sync matter).
 * Status's Team sync row, the topbar dot's tone and count, and statusCards read it.
 */
export const syncCardNeedsYou = (n) => !!n && n.key !== 'db-read-only' && n.tone !== 'info';

/**
 * editionCardsFrom(edition, { now }) → the edition cards Status draws that need
 * the person (a hold, a refused partition, rows a team update replaced).
 * Exactly syncNoticesFrom's cards that pass syncCardNeedsYou. Pure.
 */
export function editionCardsFrom(edition, { now = Date.now() } = {}) {
  return syncNoticesFrom({ edition, now }).filter(syncCardNeedsYou);
}

/** The toast line for a recovery call's answer. */
export function recoveryMessage(kind, res) {
  const r = res && typeof res === 'object' ? res : {};
  if (r.ok) {
    if (kind === 'hold') return r.backupPath ? 'Using the team’s data. A copy of this Mac’s data was kept.' : 'Using the team’s data.';
    // Only claim a backup the service says it made (WUI-4).
    return r.backupPath ? 'Replaced with the team’s copy. A backup of this Mac’s data was kept.' : 'Replaced with the team’s copy.';
  }
  if (r.error === 'E_BACKUP') return 'No backup could be made, so nothing was changed.';
  if (r.error === 'E_SYNC_BUSY' || r.error === 'E_EDITION_BUSY') return 'A capture or an update is running. Try again when it finishes.';
  if (r.error === 'E_DB_READ_ONLY') return 'This Mac’s data is read-only right now. Nothing was changed.';
  if (r.error === 'E_EDITION_HELD') return 'Choose what to do with the held changes first.';
  // FU-ROLE rev 2: more artists changed after the list was shown; they are on it now.
  if (r.error === 'E_HOLD_CHANGED') return 'More artists changed on this Mac. They are on the list now. Nothing was changed.';
  return 'That didn’t finish. Nothing was changed.';
}

/** "Use the team's data" → { ok, error, backupPath }. Never throws. */
export function runReleaseHold() { return releaseDemotionHold(); }
/** "Replace this Mac's copy with the team's" → { ok, error, backupPath }. Never throws. */
export function runResetPartition(partition) { return resetPartitionFromTeam(partition); }

// ── one status line per row (2026-10-01) ───────────────────────────────────
// A row is a state tile, its name, ONE short line and one action. Text figures
// ("Not connected", "No backup yet") are the line itself; the note and the
// when-column join it. Nothing is a "—" placeholder: an unknown row says so.

const LINE_FIGS = new Set(['text', 'result']);

function sentenceCase(s) {
  const v = typeof s === 'string' ? s.trim() : '';
  return capFirst(v);
}

function rowLine(built) {
  const f = built.fig && typeof built.fig === 'object' ? built.fig : null;
  const when = built.when && built.when !== '—' ? built.when : '';
  const parts = [];
  if (f && f.kind === 'result') parts.push(when ? `${f.text} ${when}` : f.text);
  else if (f && LINE_FIGS.has(f.kind)) parts.push(f.text);
  if (built.note) parts.push(built.note);
  if (when && !(f && f.kind === 'result')) parts.push(when);
  // One thing said once ("Not read yet · Not read yet" never happens).
  return [...new Set(parts.filter(Boolean))].join(' · ');
}

/** True when a row's figure is drawn in the figure column (not folded into the line). */
export function figDrawn(fig) {
  return !!(fig && typeof fig === 'object' && !LINE_FIGS.has(fig.kind));
}

// When the schedule is off and the captures are stale, say the cause once, on
// both rows, and offer the fix (2026-10-01: "Schedule shows Off as neutral
// while captures are 4 days stale").
const STALE_CAUSE_MS = 36 * 3600 * 1000;
function linkScheduleCause(rows, schedRaw, nowMs, scheduleRunsHere = true) {
  const cap = rows.find((r) => r.key === 'captures');
  const sched = rows.find((r) => r.key === 'schedule');
  if (!cap || !sched || !schedRaw || schedRaw.enabled !== false || sched.state === 'unknown') return;
  // 1.8.4: on a Mac that is not the collector the schedule is not the cause —
  // the collector Mac sweeps — so the row stays calm.
  if (schedRaw.reason === 'not_collector' || schedRaw.reason === 'restart_pending') return;
  if (cap.state !== 'bad' && cap.state !== 'warn') return;
  const last = _ms(cap._lastRunAt);
  const now = _ms(nowMs);
  if (last !== null && now !== null && now - last < STALE_CAUSE_MS) return;
  // Only accounts the schedule actually runs are blamed on it (rev1 M3):
  // hand-captured ones (for-Artists dashboards, pitching portals) are named
  // behind the ⓘ instead.
  const behind = cap.fig && cap.fig.kind === 'accounts'
    ? cap.fig.groups.filter((g) => g.key === 'stopped' || g.key === 'due').flatMap((g) => g.items) : [];
  const scheduled = behind.filter((it) => !it.manual);
  if (!scheduled.length) return;
  const byHand = [...new Set(behind.filter((it) => it.manual).map((it) => it.label))];
  const text = `Schedule is off, so ${_plural(scheduled.length, 'scheduled account is', 'scheduled accounts are')} behind`;
  const tip = byHand.length
    ? `${_listWords(byHand)} ${byHand.length === 1 ? 'is' : 'are'} captured by hand, so the schedule does not run ${byHand.length === 1 ? 'it' : 'them'}. Turning it on catches up the rest.`
    : 'Turning the schedule on collects these accounts on their own again.';
  const fix = { label: 'Schedule settings…', route: 'settings', section: 'connections-keys', anchor: SCHEDULE_ANCHOR };
  cap.fig = { ...cap.fig, cause: { text, tip, fix } };
  sched.state = 'warn';
  sched.note = 'Off, so nothing runs on its own';
  sched.line = sched.note;
  // "Turn on…" only where there is a switch to turn on: a build that does not
  // run the schedule shows "Not run by this app" there (rev1 L2).
  sched.fix = { ...sched.fix, label: scheduleRunsHere ? 'Turn on…' : 'Schedule settings…' };
}

function _listWords(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

const SUMMARY_WORDS = Object.freeze([
  ['bad', (n) => (n === 1 ? 'needs you' : 'need you')], ['warn', 'to check'], ['ok', 'working'], ['off', 'off'], ['unknown', 'unknown'],
]);

/** [{ tone, n, words }] — the header line "2 need you · 1 to check · 3 working · 4 off". */
function summaryParts(counts) {
  return SUMMARY_WORDS.filter(([k]) => counts[k] > 0).map(([k, words]) => ({ tone: k, n: counts[k], words: typeof words === 'function' ? words(counts[k]) : words }));
}

/** syncTone (sync-safety-adapter.js) → the Team sync row's state; 'offline' keeps the row's own. */
const SYNC_TONE_ROW = Object.freeze({ bad: 'bad', held: 'warn', sending: 'ok', ok: 'ok' });

/** Row keys a reader Mac does not have. */
export const READER_HIDDEN = Object.freeze(['captures', 'schedule']);

/**
 * buildStatusVM({ raw, sync, role, nowMs, orgName, keep, busy, scheduleRunsHere })
 *   raw   — the status:load payload ({ rows, notify, generatedAt }) or null
 *   sync  — adapters/status-sync-adapter.js answer
 *   keep  — adapters/app-presence-adapter.js loadKeepRunning() answer or null
 *   busy  — the row key whose fix is running
 *   scheduleRunsHere — false when this build does not run the schedule
 *                      (no switch on Settings to turn it on)
 *   syncTone — syncTone() of the same sync input the topbar dot reads (computed by
 *              the caller: this module never imports sync-safety-adapter.js), or null
 * → { ok, verdict, rows, side, role } ; { ok:false } when raw is missing.
 */
export function buildStatusVM({ raw, sync = { state: 'not_set_up' }, role = 'writer', nowMs = Date.now(), orgName = '', keep = null, busy = null, edition = null, artists = [], syncConfirm = null, syncBusy = null, scheduleRunsHere = true, extraNotices = [], syncTone = null } = {}) {
  const reader = role === 'reader';
  const src = raw && Array.isArray(raw.rows) ? raw : null;
  if (!src) return { ok: false, role: reader ? 'reader' : 'writer' };
  // 1.8.3: the safety-net cards come in already built (adapters/sync-safety-adapter.js),
  // so this module never imports it (no cycle).
  const notices = syncNoticesFrom({ edition, raw: src, artists, confirm: syncConfirm, busy: syncBusy, now: nowMs })
    .concat(Array.isArray(extraNotices) ? extraNotices : []);
  const syncNoticed = notices.some(syncCardNeedsYou);
  const byKey = new Map(src.rows.map((r) => [r.key, r]));
  const order = ['captures', 'schedule', 'sync', 'sheets', 'calendar', 'backups', 'disk', 'app'];
  const rows = [];
  for (const key of order) {
    if (reader && READER_HIDDEN.includes(key)) continue;
    // The Calendar row exists only when the read model sent one (a calendar is connected).
    if (key === 'calendar' && !byKey.has('calendar')) continue;
    const meta = ROW_META[key];
    const name = { captures: 'Captures & sign-ins', schedule: 'Schedule', sync: 'Team sync', sheets: 'Google Sheets', calendar: 'Google Calendar', backups: 'Backups', disk: 'Disk', app: 'App version' }[key];
    let built;
    let state;
    if (key === 'sync') {
      built = syncRow(sync, nowMs);
      // The topbar dot's tone decides the row, so the two always say the same thing.
      // A card that needs the person already makes the tone 'held' (syncTone), so the
      // raise below runs only where the tone keeps the row's own state: 'offline',
      // or a caller that passes no tone.
      const fromTone = SYNC_TONE_ROW[syncTone];
      state = fromTone || built.state;
      // A hold or a refused partition is something to look at, even when the link itself is fine.
      if (!fromTone && syncNoticed && (state === 'ok' || state === 'unknown')) state = 'warn';
    } else {
      const r = byKey.get(key) || { key, state: 'unknown', reason: 'unreadable' };
      built = BUILDERS[key](r, { nowMs, dbReadOnlyKind: src.dbReadOnly && typeof src.dbReadOnly === 'object' ? (DB_READ_ONLY_LINES[src.dbReadOnly.kind] ? src.dbReadOnly.kind : 'open') : null });
      state = built.state ? built.state : stateOf(r.state);
    }
    rows.push({
      key,
      state,
      dotLabel: DOT_LABELS[state],
      iconName: meta.iconName,
      name,
      tip: built.tip || meta.tip,
      note: built.note || '',
      line: typeof built.line === 'string' ? built.line : rowLine(built),
      fig: built.fig,
      when: built.when === '' ? '' : (built.when || '—'),
      fix: { ...built.fix, busy: busy === key || (built.fix.run && busy === built.fix.run) },
      secondary: built.secondary || null,
      _lastRunAt: built.lastRunAt || null,
    });
  }
  linkScheduleCause(rows, byKey.get('schedule'), nowMs, scheduleRunsHere !== false);
  for (const r of rows) {
    r.dotLabel = DOT_LABELS[r.state];
    if (!r.line) r.line = DOT_LABELS[r.state] || DOT_LABELS.unknown;
    r.line = sentenceCase(r.line);
    delete r._lastRunAt;
  }
  const counts = { bad: 0, warn: 0, ok: 0, other: 0, off: 0, unknown: 0 };
  for (const r of rows) {
    if (r.state === 'bad') counts.bad += 1;
    else if (r.state === 'warn') counts.warn += 1;
    else if (r.state === 'ok') counts.ok += 1;
    else {
      counts.other += 1;
      if (r.state === 'unknown') counts.unknown += 1; else counts.off += 1;
    }
  }
  // A database that opened read-only is a red thing even though no row says so.
  if (notices.some((n) => n.key === 'db-read-only')) counts.bad += 1;
  const unknown = rows.filter((r) => r.state === 'unknown').length;
  const plural = (n) => `${n} thing${n === 1 ? '' : 's'}`;
  let verdict;
  if (counts.bad > 0) verdict = { tone: 'bad', title: `${plural(counts.bad)} ${counts.bad === 1 ? 'needs' : 'need'} you` };
  else if (counts.warn > 0) verdict = { tone: 'warn', title: `${plural(counts.warn)} to look at` };
  else if (unknown > 0) verdict = { tone: 'unknown', title: 'Nothing needs you', sub: `${unknown} could not be read` };
  else verdict = { tone: 'ok', title: 'Everything is working' };
  verdict.kicker = 'Is everything working?';
  verdict.counts = counts;
  verdict.summary = summaryParts(counts);
  verdict.syncTone = typeof syncTone === 'string' ? syncTone : null;

  const notify = src.notify && typeof src.notify === 'object' ? src.notify : {};
  const firstProblem = src.rows.filter((r) => r && r.state === 'bad' && r.problem && !(reader && READER_HIDDEN.includes(r.key)))[0];
  const k = keep && typeof keep === 'object' ? keep : null;
  return {
    ok: true,
    role: reader ? 'reader' : 'writer',
    verdict,
    notices,
    rows,
    side: {
      roleLine: reader ? 'Receives data' : 'Captures on this Mac',
      orgName: typeof orgName === 'string' ? orgName.trim() : '',
      // null = unknown: drawn as a hollow dot with "—", never as off-by-default.
      loginItem: k && k.known !== false && k.loginItem ? { supported: k.loginItem.supported !== false, enabled: k.loginItem.enabled === true } : null,
      keepAwake: k && k.known !== false && k.keepAwake ? { supported: k.keepAwake.supported !== false, enabled: k.keepAwake.enabled === true } : null,
      notify: {
        enabled: notify.enabled !== false,
        preview: firstProblem ? firstProblem.problem.line : null,
        nextReminder: notify.enabled !== false ? reminderLabel(notify.nextReminderAt, nowMs) : null,
      },
      showConnections: !reader,
    },
  };
}

/** True when any visible row is red: the sidebar's dot. Unknown is never red. */
export function statusIsRed(raw, role = 'writer') {
  const rows = raw && Array.isArray(raw.rows) ? raw.rows : [];
  return rows.some((r) => r && r.state === 'bad' && !(role === 'reader' && READER_HIDDEN.includes(r.key)));
}

// ── IPC (never throws) ──────────────────────────────────────────────────────

function _api() {
  const api = (typeof window !== 'undefined' && window && window.api) ? window.api : null;
  return api || null;
}

/** → { ok:true, raw } | { ok:false, error }. `light` skips the app-data size walk (the sidebar dot). */
export async function loadStatusRaw(role = 'writer', { light = false } = {}) {
  const api = _api();
  if (!api || !api.status || typeof api.status.load !== 'function') return { ok: false, error: 'Not available here.' };
  try {
    const raw = await api.status.load({ role: role === 'reader' ? 'reader' : 'writer', ...(light ? { light: true } : {}) });
    if (!raw || raw.error || !Array.isArray(raw.rows)) return { ok: false, error: (raw && raw.error) || 'Could not read the status of this Mac.' };
    return { ok: true, raw };
  } catch (_) {
    return { ok: false, error: 'Could not read the status of this Mac.' };
  }
}

async function _call(fn, fallback) {
  try {
    const res = await fn();
    return res && typeof res === 'object' ? res : { ok: false, error: fallback };
  } catch (_) {
    return { ok: false, error: fallback };
  }
}

/**
 * runStatusFix(run) → { ok, message } for the in-place fixes. `message` is the
 * one line to toast.
 */
export async function runStatusFix(run) {
  const api = _api();
  if (!api) return { ok: false, message: 'Not available here.' };
  if (run === 'backup-now') {
    if (!api.status || typeof api.status.backupNow !== 'function') return { ok: false, message: 'Not available here.' };
    const res = await _call(() => api.status.backupNow(), 'The backup did not finish.');
    return res.ok === true ? { ok: true, message: 'Backup saved.' } : { ok: false, message: 'The backup did not finish.' };
  }
  if (run === 'sweep-now') {
    // 1.8.4: the same IPC as Settings › Collector Mac; main decides and refuses.
    if (!api.scrape || typeof api.scrape.runSweepNow !== 'function') return { ok: false, message: 'Not available here.' };
    const res = await _call(() => api.scrape.runSweepNow(), 'The sweep could not start.');
    return res && res.ok === true
      ? { ok: true, message: 'Sweep started. Artists are swept one at a time.' }
      : { ok: false, message: (res && typeof res.error === 'string' && res.error) || 'The sweep could not start.' };
  }
  if (run === 'show-storage') {
    if (!api.status || typeof api.status.showStorage !== 'function') return { ok: false, message: 'Not available here.' };
    const res = await _call(() => api.status.showStorage(), 'Could not open the folder.');
    return res.ok === true ? { ok: true, message: '' } : { ok: false, message: res.error || 'Could not open the folder.' };
  }
  if (run === 'sheets-sync') {
    if (!api.sheets || typeof api.sheets.sync !== 'function') return { ok: false, message: 'Not available here.' };
    const res = await _call(() => api.sheets.sync(null), 'The Google Sheet did not update.');
    return res.ok === true && !res.error ? { ok: true, message: 'Google Sheet updated.' } : { ok: false, message: 'The Google Sheet did not update.' };
  }
  if (run === 'edition-check' || run === 'edition-publish') {
    const r = run === 'edition-check' ? await checkEditionNow() : await publishEditionNow();
    if (r.ok) return { ok: true, message: run === 'edition-check' ? 'Checked for new data.' : 'Published.' };
    if (r.status === 'skipped') {
      // The service skips for different reasons; only is_writer means "not a receiving Mac".
      if (r.reason === 'role_unknown') return { ok: false, message: 'The team relay hasn’t answered yet. Try again in a minute.' };
      if (r.reason === 'signed_out') return { ok: false, message: 'Sign in to the team first.' };
      // fix16 w-ui: the reader holds its own changes (Status shows the choice).
      if (r.reason === 'unpublished_local_changes' || r.reason === 'local_edits_over_team_data' || r.reason === 'org_switch_over_local_data') {
        return { ok: false, message: 'The team’s updates wait while this Mac holds its own changes.' };
      }
      if (r.reason === 'org_switch_failed') return { ok: false, message: 'Couldn’t switch to the new team’s data. This Mac’s data was kept.' };
      // not_writer while the service has no standing yet (role off) is "unconfirmed", not "not the capture Mac".
      if (r.reason === 'not_writer' && run === 'edition-publish' && editionRoleOf(await loadEditionStatus()) === 'off') return { ok: false, message: 'The team relay hasn’t confirmed this Mac yet. Try again in a minute.' };
      if (r.reason === 'is_writer' || r.reason === 'not_writer') return { ok: false, message: run === 'edition-check' ? 'This Mac does not receive data from the team.' : 'Only the owner’s Mac publishes the team’s numbers.' };
      return { ok: false, message: run === 'edition-check' ? 'Couldn’t check the team connection just now.' : 'Couldn’t publish just now.' };
    }
    // FU-BOOT: the relay's own refusal, in plain words.
    if (r.code === 'E_EDITION_NOT_WRITER') return { ok: false, message: 'Not the writer. This Mac can no longer send the team’s data.' };
    return { ok: false, message: run === 'edition-check' ? 'Couldn’t check the team connection.' : 'Couldn’t publish just now.' };
  }
  if (run === 'check-update') {
    if (!api.app || typeof api.app.checkUpdate !== 'function') return { ok: false, message: 'Not available here.' };
    // _call turns a throw into { ok:false, error } — describeUpdateCheck reads that as "couldn't check".
    const res = await _call(() => api.app.checkUpdate(), 'Could not check for updates.');
    const d = describeUpdateCheck(res);
    return { ok: d.ok, message: d.message };
  }
  if (run === 'install-update') {
    if (!api.app || typeof api.app.installUpdate !== 'function') return { ok: false, message: 'Not available here.' };
    const res = await _call(() => api.app.installUpdate(), 'Could not restart to update.');
    return res.ok === true ? { ok: true, message: 'Restarting to update.' } : { ok: false, message: 'Could not restart to update.' };
  }
  return { ok: false, message: 'Not available here.' };
}

export const STATUS_RUNS = Object.freeze(['backup-now', 'show-storage', 'sheets-sync', 'check-update', 'install-update', 'edition-check', 'edition-publish', 'sweep-now']);

/** Flip the Mac-notification switch (settings key statusNotifyEnabled). → boolean ok */
export async function setStatusNotify(enabled) {
  const api = _api();
  if (!api || !api.settings || typeof api.settings.patch !== 'function') return false;
  try {
    const res = await api.settings.patch({ statusNotifyEnabled: enabled === true });
    return !(res && res.success === false);
  } catch (_) {
    return false;
  }
}

// ── Backups sheet (1.6 B5, owner 2026-09-30: nightly keep-14 + Restore) ──────

const KIND_LABELS = Object.freeze({
  nightly: 'Nightly',
  manual: 'Back up now',
  'pre-migration': 'Before an update',
  'pre-restore': 'Before a restore',
  'pre-fix': 'Before a repair',
  // fix16 w-ui: copies the team sync keeps before it replaces local data.
  demotion: 'Before receiving the team’s data',
  rejoin: 'Before re-joining the team',
  // 1.8.3: the copy the safety net takes just before a team update is applied.
  'pre-apply': 'Before team update',
  // 1.8.4: the copy the collector Mac takes just before a scheduled sweep.
  'pre-sweep': 'Before a sweep',
});
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Tue 29 Sep, 03:00" (local); null when unknown. */
export function backupDateLabel(iso) {
  const t = _ms(iso);
  if (t === null) return null;
  const d = new Date(t);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "29 Sep" (local); null when unknown. */
function _dayLabel(iso) {
  const t = _ms(iso);
  if (t === null) return null;
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** The plain-English confirmation for restoring the copy from `dateLabel`. */
export function restoreConfirmText(dateLabel) {
  return `This replaces everything in Fanmetrics on this Mac with the copy from ${dateLabel || 'that date'}. A copy of how things are now is saved first.`;
}

/**
 * backupSheetVM(sheet) — the Backups sheet's view model.
 *   sheet: { open, loading, error, list, confirm (name|null), restoring, done, busyToggle }
 * → { open, loading, error, nightlyEnabled, rows:[{ name, date, kind, size, through, note, newer, damaged }],
 *     confirm:{ name, date, text }|null, restoring, done, checking }
 */
export function backupSheetVM(sheet) {
  const s = sheet && typeof sheet === 'object' ? sheet : {};
  const list = s.list && s.list.ok === true && Array.isArray(s.list.backups) ? s.list : null;
  const rows = list ? list.backups.map((b) => ({
    name: String(b.name || ''),
    date: backupDateLabel(b.at) || '—',
    kind: KIND_LABELS[b.kind] || 'Copy',
    size: sizeLabel(b.bytes),
    through: b.dataThrough ? `Includes data through ${_dayLabel(b.dataThrough)}` : null,
    // A safety copy is the way to undo a restore: say so in plain words.
    note: b.kind === 'pre-restore' && backupDateLabel(b.at) ? `Your data just before the restore on ${backupDateLabel(b.at)}` : null,
    newer: b.newer === true,
    // A copy that failed its read-only check can never be restored: shown as
    // damaged, never confirmable (fix16 backup-migrate-r1-3 / r2-6).
    damaged: b.damaged === true,
  })) : [];
  const picked = s.confirm ? rows.find((r) => r.name === s.confirm && !r.damaged && !r.newer) || null : null;
  return {
    open: s.open === true,
    loading: s.loading === true,
    error: s.error || (s.list && s.list.ok === false ? (s.list.error || 'The backups could not be read.') : ''),
    nightlyEnabled: !list || !list.nightly || list.nightly.enabled !== false,
    rows,
    confirm: picked ? { name: picked.name, date: picked.date, text: restoreConfirmText(picked.date) } : null,
    restoring: s.restoring === true,
    done: s.done === true,
    // The background integrity pass is still reading copies.
    checking: !!(list && list.checking === true),
  };
}

/** → { ok:true, …list } | { ok:false, error } — never throws. */
export async function loadBackupList() {
  const api = _api();
  if (!api || !api.backup || typeof api.backup.list !== 'function') return { ok: false, error: 'Not available here.' };
  const res = await _call(() => api.backup.list(), 'The backups could not be read.');
  return res.ok === true ? res : { ok: false, error: res.error || 'The backups could not be read.' };
}

/** Restore one copy by its file name. → { ok, message, relaunching } — never throws. */
export async function restoreBackup(name) {
  const api = _api();
  if (!api || !api.backup || typeof api.backup.restore !== 'function') return { ok: false, message: 'Not available here.' };
  const res = await _call(() => api.backup.restore({ name: String(name || ''), confirm: true }), 'The restore did not finish.');
  if (res.ok === true) return { ok: true, message: 'Restoring. Fanmetrics will restart in a moment.', relaunching: true };
  return { ok: false, message: res.error || 'The restore did not finish.', relaunching: res.relaunching === true };
}

/** Flip the nightly-backup switch (settings key nightlyBackups). → boolean ok */
export async function setNightlyBackups(enabled) {
  const api = _api();
  if (!api || !api.settings || typeof api.settings.patch !== 'function') return false;
  try {
    const res = await api.settings.patch({ nightlyBackups: enabled === true });
    return !(res && res.success === false);
  } catch (_) {
    return false;
  }
}
