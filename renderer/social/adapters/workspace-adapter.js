import { deriveArtistHue, getInitials, scrapeStatus, getPlatformMeta, formatFullNumber } from '../lib.js';
import { dspRaw } from './_shared/format.js';

// ── Per-account audience, never totalled (optimize-16 w0-3 repair, 2026-09-25)
//
// Owner decision 10 retired the cross-platform "reach" sum: Elias Thorne's
// 1,392,377 added Instagram followers to YouTube subscribers to Spotify monthly
// listeners, a number that measures nothing. What replaces it on the roster
// card, the Roster compare panel and anything else that used to print
// "N reach" is this summary: the '—' of the missing total WITH its reason, and
// the per-account readings themselves, each with its named measure and the
// date of its reading.
//
// summarizeAudience(audience, { limit }) → {
//   count,                 accounts holding a usable reading
//   accounts: [ { platformKey, label, measure, noun, value, valueText, date,
//                 dateLabel, ownDate } ]  — sorted by value, largest first
//   shown:    the first `limit` of those
//   more:     accounts not shown
//   asOf, asOfLabel:       the newest reading date (ISO / display)
//   nouns:    the distinct measures, in fixed order
//   totalLabel: '—'        the total is ABSENT, never 0 and never a sum
//   reason:   why there is no total (or that nothing is captured yet)
//   text:     the shown readings as one plain line, for aria/tooltip/tests
// }
// `ownDate` is true when a shown reading is older than `asOf`; that reading
// then carries its own date, so no number is stated under a date it is not
// from. A missing reading is left out — never counted as 0.
const MEASURE_NOUN = Object.freeze({
  followers: 'followers',
  subscribers: 'subscribers',
  monthly_listeners: 'monthly listeners',
  listeners: 'listeners',
});
const NOUN_ORDER = ['followers', 'subscribers', 'monthly listeners', 'listeners'];
const ORDINAL = ['', '', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];

export function audienceAccountLabel(platformKey) {
  const key = String(platformKey || '');
  const name = key ? getPlatformMeta(key).name : 'Unnamed account';
  const m = /_(\d+)$/.exec(key);
  if (!m) return name;
  const n = Number(m[1]);
  return name + ' (' + (ORDINAL[n] || (n + 'th')) + ' account)';
}

function _isoDay(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}

function _listJoin(words) {
  if (words.length <= 1) return words.join('');
  if (words.length === 2) return words[0] + ' and ' + words[1];
  return words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}

export function summarizeAudience(audience, { limit = 3 } = {}) {
  const rows = [];
  for (const r of (Array.isArray(audience) ? audience : [])) {
    if (!r || !r.platformKey || !MEASURE_NOUN[r.measure]) continue;
    if (r.value == null || r.value === '') continue;
    const value = Number(r.value);
    if (!Number.isFinite(value)) continue;
    rows.push({
      platformKey: String(r.platformKey),
      label: audienceAccountLabel(r.platformKey),
      measure: r.measure,
      noun: MEASURE_NOUN[r.measure],
      value,
      valueText: formatFullNumber(value),
      date: _isoDay(r.date),
    });
  }
  rows.sort((a, b) => b.value - a.value || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  let asOf = null;
  for (const r of rows) if (r.date && (!asOf || r.date > asOf)) asOf = r.date;
  for (const r of rows) {
    r.dateLabel = r.date ? dspRaw(r.date) : null;
    r.ownDate = !!(r.date && asOf && r.date !== asOf);
  }
  const nouns = NOUN_ORDER.filter((n) => rows.some((r) => r.noun === n));
  const lim = Math.max(0, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 3);
  const shown = rows.slice(0, lim);
  const more = rows.length - shown.length;
  let reason;
  if (!rows.length) reason = 'no audience reading captured yet';
  else if (rows.length === 1) reason = 'one account, shown on its own';
  else if (nouns.length > 1) reason = 'not added up: ' + rows.length + ' accounts count ' + _listJoin(nouns);
  else reason = 'not added up across ' + rows.length + ' accounts';
  const asOfLabel = asOf ? dspRaw(asOf) : null;
  const parts = shown.map((r) => r.valueText + ' ' + r.label + ' ' + r.noun + (r.ownDate ? ' (' + r.dateLabel + ')' : ''));
  if (more > 0) parts.push(more + ' more account' + (more === 1 ? '' : 's'));
  if (asOfLabel && shown.length) parts.push('as of ' + asOfLabel);
  return {
    count: rows.length,
    accounts: rows,
    shown,
    more,
    asOf,
    asOfLabel,
    nouns,
    totalLabel: '—',
    reason,
    text: parts.join(' · '),
  };
}

export async function loadWorkspaceVM() {
  const api = globalThis.window?.api;
  if (!api?.v2?.workspace?.load) {
    return {
      artists: [],
      activeArtistId: null,
      user: { name: 'User', role: 'Admin' },
      orgMode: false,
      aiEnabled: false,
      name: null,
      timezone: null,
      // S8 D1: machine-readable local role ('admin'|'member'), distinct from
      // the display-only user.role string above. Defaults to 'admin' in the
      // no-API fallback branch, matching resolveLocalRole(null)'s own
      // documented single-user-safe default (electron/v2/read-models/
      // _org-role.js) — this branch only fires when window.api.v2.workspace
      // isn't wired at all (a dev/test shell), never in the real app.
      role: 'admin',
    };
  }

  const vm = await api.v2.workspace.load();
  const artists = (vm.artists || []).map((artist) => {
    const platforms = artist.enabledPlatforms || [];
    return {
      id: artist.id,
      name: artist.name || 'Untitled artist',
      initials: getInitials(artist.name),
      platformCount: artist.platformCount ?? platforms.length,
      enabledPlatforms: platforms,
      // optimize-16 w0-3 (2026-09-25), owner decision 10: no cross-platform
      // reach total. The read model lists each account's latest reading with
      // its named measure and capture date (`audience[]`); nothing is summed,
      // and no `totalReach` key is sent on — coercing the now-absent total
      // to a number printed "0 reach" for every artist.
      audience: Array.isArray(artist.audience) ? artist.audience : [],
      audienceSummary: summarizeAudience(artist.audience),
      hasAudienceData: artist.hasAudienceData === true
        || (Array.isArray(artist.audience) && artist.audience.length > 0),
      postCount: Number(artist.postCount || 0),
      lastScrapedAt: artist.lastScrapedAt || null,
      status: scrapeStatus(artist.lastScrapedAt),
      hue: deriveArtistHue(platforms, artist.id),
    };
  });

  return {
    artists,
    activeArtistId: vm.activeArtistId || artists[0]?.id || null,
    user: vm.user || { name: 'User', role: 'Admin' },
    orgMode: vm.orgMode === true,
    aiEnabled: vm.aiEnabled === true,
    // W1: forward the editable workspace name + IANA timezone from the read
    // model so Settings → Workspace reflects the saved value on re-render. The
    // read model emits null when unset; the view falls back to "Workspace" /
    // host-local time. Without this passthrough the rename/tz round-trip is dead.
    name: vm.name ?? null,
    timezone: vm.timezone ?? null,
    // S8 D1: loadWorkspace() (electron/v2/read-models/workspace-read-model.js)
    // gained a machine-readable `role: resolveLocalRole(db)` on every return
    // branch (tests/settings-screen.test.js's D1 suite pins this server-side).
    // This adapter previously dropped it on the floor — Settings → Organization
    // (S8-B2) needs it for the admin-gated edit UX (advisory only; the real
    // enforcement is server-side _requireAdminOrForbidden on every mutating
    // org:* IPC handler). Default 'admin' mirrors resolveLocalRole(null)'s
    // documented single-user-safe fallback if the read model ever omits it.
    role: vm.role === 'member' ? 'member' : 'admin',
  };
}
