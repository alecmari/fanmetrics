// screens/music/pitching/digest.js — pure "approval digest" text builder
// (Pitch Desk §9). Builds a plain-text weekly artist-update draft CLIENT-SIDE
// from the accepted-in-current-week subset of the loaded playlisting VM, with
// playlistSaves as the follower figure. NULL ≠ 0: rows with no captured
// follower count are skipped from the aligned table and counted in an honest
// footnote ("N placements omitted: follower count not captured").
//
// No DOM, no IPC — a deterministic string builder so it can be unit-tested for
// table alignment, week windowing, and the omitted-rows footnote. Consumes
// MAPPED submission rows (adapter.mapSubmission shape): { track, playlist,
// curator, playlistUrl, playlistSaves, statusKey, dateResolved, datePitched }.
import { shownCuratorName } from './adapter.js';
import { isoDatePrefix, toLocalYmd } from './compute.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SIGNATURE = '— Fanmetrics · Pitch Desk';

// Parse an ISO-ish instant/date to its YYYY-MM-DD prefix (UTC-stable). Returns
// null when unparseable.
function dateStr(value) {
  if (value == null) return null;
  const s = String(value);
  const pre = isoDatePrefix(s);
  if (pre) return pre;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

// Format a YYYY-MM-DD string as "Jul 13" (UTC-stable, no locale drift).
function monthDay(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
  if (!m) return ymd || '';
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
}

// Add `days` to a YYYY-MM-DD string, return YYYY-MM-DD (UTC).
function addDays(ymd, days) {
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

// Compute the Monday-start week window containing `nowYmd` (inclusive
// YYYY-MM-DD bounds).
export function weekWindow(nowYmd) {
  const base = new Date(`${nowYmd}T00:00:00Z`);
  const dow = base.getUTCDay();              // 0=Sun … 6=Sat
  const offsetToMonday = (dow + 6) % 7;      // days back to Monday
  const start = addDays(nowYmd, -offsetToMonday);
  const end = addDays(start, 6);
  return { start, end };
}

// Effective outcome date for a row: the resolved date when the platform gave a
// real one, else the pitched date. Daily Playlists stores the pitch date in
// the resolved slot (2026-09-25 optimize-16 w2b1: every DP row on the clone),
// so the two are the same day there. Returns a YYYY-MM-DD string or null.
function effectiveDate(row) {
  return dateStr(row.dateResolved) || dateStr(row.datePitched);
}

// The curator as it may be printed: tier line dropped, an email-like handle
// withheld (DESIGN-1.6 §5.4).
function curatorText(raw) {
  return shownCuratorName(raw === '—' ? '' : raw) || '(curator not recorded)';
}

// The digest is artist-facing text sent under the owner's name: a name or URL
// must never forge a line (newline), reorder text (bidi controls) or widen the
// table without bound (xss-a-r2-3).
const NAME_MAX = 60;
function oneLine(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}
function _cpHead(t, n) {
  let out = t.slice(0, n);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}
function clipName(s) {
  const t = oneLine(s);
  return t.length > NAME_MAX ? `${_cpHead(t, NAME_MAX - 1).trimEnd()}…` : t;
}

// A link is printed only as the parsed, canonical https URL (no whitespace,
// no credentials); anything else is dropped rather than printed.
function safeHttpsHref(u) {
  if (typeof u !== 'string' || /\s/.test(u) || !u.startsWith('https://')) return null;
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch (_) {
    return null;
  }
}

// Left-pad / right-pad to width with spaces.
function padEnd(s, w) { s = String(s); return s + ' '.repeat(Math.max(0, w - s.length)); }
function padStart(s, w) { s = String(s); return ' '.repeat(Math.max(0, w - s.length)) + s; }

// Build a fixed-width, space-aligned text table. `rows` is an array of
// [track, playlist, curator, followers] string tuples. Header included.
function alignTable(rows) {
  const header = ['Track', 'Playlist', 'Curator', 'Followers'];
  const all = [header, ...rows];
  const widths = [0, 1, 2, 3].map((c) => Math.max(...all.map((r) => String(r[c]).length)));
  const line = (r) =>
    `${padEnd(r[0], widths[0])}  ${padEnd(r[1], widths[1])}  ${padEnd(r[2], widths[2])}  ${padStart(r[3], widths[3])}`;
  return all.map(line).join('\n');
}

// buildApprovalDigest(vm, opts) → {
//   subject, body, weekLabel, weekStart, weekEnd,
//   placementCount, omittedCount, totalFollowers, capturedLabel, links: [{label,url}]
// }
// opts: { now?: ISO string (default: real clock), artistName?: string }.
export function buildApprovalDigest(vm, opts = {}) {
  const artist = (opts.artistName && oneLine(opts.artistName)) || 'this artist';
  // PD-25: the fallback "now" is the LOCAL calendar day. It was
  // `new Date().toISOString().slice(0, 10)`, i.e. UTC, so west of Greenwich the
  // digest's week window and its "captured" label rolled over to tomorrow every
  // evening — and the digest is artist-facing text.
  const nowYmd = dateStr(opts.now) || toLocalYmd();
  const { start, end } = weekWindow(nowYmd);
  const weekLabel = `${monthDay(start)}–${monthDay(end)}`;
  const capturedLabel = monthDay(nowYmd);

  const submissions = (vm && Array.isArray(vm.submissions)) ? vm.submissions : [];
  const acceptedThisWeek = submissions.filter((r) => {
    if ((r.statusKey || '') !== 'accepted') return false;
    const d = effectiveDate(r);
    return d != null && d >= start && d <= end;
  });

  const withFollowers = acceptedThisWeek.filter((r) => r.playlistSaves != null);
  const omittedCount = acceptedThisWeek.length - withFollowers.length;
  const totalFollowers = withFollowers.reduce((sum, r) => sum + Number(r.playlistSaves || 0), 0);

  const links = withFollowers
    .map((r) => ({
      label: clipName((r.playlist && r.playlist !== '—') ? r.playlist : (r.track || 'Playlist')) || 'Playlist',
      url: safeHttpsHref(r.playlistUrl),
    }))
    .filter((l) => l.url);

  const subject = `${artist} — playlist adds, week of ${weekLabel}`;

  const lines = ['Hi,', ''];
  if (!acceptedThisWeek.length) {
    lines.push('No new playlist acceptances landed this week.');
    lines.push('');
    lines.push(SIGNATURE);
    return {
      subject, body: lines.join('\n'), weekLabel, weekStart: start, weekEnd: end,
      placementCount: 0, omittedCount: 0, totalFollowers: 0, capturedLabel, links: [],
    };
  }

  const count = acceptedThisWeek.length;
  lines.push(`${count} playlist approval${count === 1 ? '' : 's'} dated in the week of ${weekLabel} (the pitch date where the platform gives no decision date):`);
  lines.push('');

  if (withFollowers.length) {
    const tableRows = withFollowers.map((r) => [
      clipName((r.track && r.track !== '—') ? r.track : '') || '(untitled)',
      clipName((r.playlist && r.playlist !== '—') ? r.playlist : '') || '(unknown playlist)',
      clipName(curatorText(r.curator)) || '(curator not recorded)',
      Number(r.playlistSaves || 0).toLocaleString('en-US'),
    ]);
    lines.push(alignTable(tableRows));
    lines.push('');
    // Never a combined reach (w2b1): followers are each playlist's own count,
    // and one listener can follow several playlists.
    lines.push('Followers are each playlist’s own count as the platform last showed it; they are not added up.');
  } else {
    lines.push('(No follower counts were captured for this week’s acceptances.)');
  }

  if (omittedCount > 0) {
    lines.push('');
    lines.push(`${omittedCount} placement${omittedCount === 1 ? '' : 's'} omitted: follower count not captured.`);
  }

  if (links.length) {
    lines.push('');
    lines.push('Links:');
    for (const l of links) lines.push(`${l.label}: ${l.url}`);
  }

  lines.push('');
  lines.push(SIGNATURE);

  return {
    subject,
    body: lines.join('\n'),
    weekLabel,
    weekStart: start,
    weekEnd: end,
    placementCount: count,
    omittedCount,
    totalFollowers,
    capturedLabel,
    links,
  };
}

// Build a mailto: URL from a digest (subject + body URL-encoded). No recipient
// (the artist-facing recipient field is out of scope this pass — Pitch Desk §9
// wiring map). Mirrors the house open-external pattern: the caller dispatches
// this URL through the global open-link / mailto affordance.
export function buildDigestMailto(digest) {
  const subject = encodeURIComponent(digest.subject || '');
  const body = encodeURIComponent(digest.body || '');
  return `mailto:?subject=${subject}&body=${body}`;
}
