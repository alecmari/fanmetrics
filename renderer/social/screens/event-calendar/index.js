// screens/event-calendar/index.js — the 1.7 events Calendar (route 'event-calendar').
//
// UI-17-BUILD-PLAN §2 U5. The sixth sidebar row (under Reports, ⌘6). The route
// id is `event-calendar`, NOT `calendar`: `calendar` stays a REHOMED_ROUTES
// alias onto Content › Library › Calendar (router/index.js), so every existing
// post-calendar link is untouched.
//
// Cross-artist: while this route is open the switcher shows the org state and
// the artist layer toggles filter the page (plan D3).
//
// Files: adapters/event-calendar-adapter.js (pure shaping), handlers.js (load +
// actions), view.js (page), month.js (grid, chip, layer bar; shared with U6
// read-only), week.js, popover.js, fit.js (layout + keyboard pass).
//
// Other screens open a day or an event here by setting `state.calFocus =
// { day?, eventId? }` and routing to 'event-calendar' (Today's Next up, chart
// markers): the loader consumes it once.
//
// State keys this screen owns (seeded at boot, never persisted here except the
// view and layers, per Mac, in handlers.js):
//   calView 'month' | 'week' · calCursor 'YYYY-MM-DD' | null · calLayers
//   calData (the reads) · calPop (the open popover) · calMorning · calFocus · calAnim
import { registerScreen } from '../../core/screens.js';
import { escapeHtml } from '../../lib.js';
import { load, ensureCalendarState } from './handlers.js';
import { renderCalendar } from './view.js';
import { initCalendarFit } from './fit.js';
import {
  centralToday, centralMinutes, rangeFor, gridVM, figuresVM, toggleStates, readStatusVM, artistIndex,
  nextReleaseVM, comingUpVM, perArtistVM, windowTimelineVM, dayListVM, shortDay, addDays,
  popoverNumbersVM, followerAccounts, dailyValues, weekStripVM,
} from '../../adapters/event-calendar-adapter.js';

const PLATFORM_NAMES = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', twitter: 'X', x: 'X', threads: 'Threads' };
const POST_PLATFORMS = ['instagram', 'tiktok', 'youtube', 'facebook'];

// The U0 stub, kept for its pinned test (tests/v17-shell.test.js): a quiet
// header + one-line empty state. The route itself renders the real page.
export function renderEventCalendarStub() {
  return `<div class="evc-page" data-screen="event-calendar"><div class="evc-wrap">`
    + `<header class="evc-head"><h1 class="evc-h1">${escapeHtml('Calendar')}</h1></header>`
    + `<div class="evc-body" aria-label="Calendar"><p class="evc-empty">${escapeHtml('No events yet.')}</p></div>`
    + `</div></div>`;
}

function _postsByPlatform(recent, artists, layers) {
  if (!recent) return null;
  const on = artists.filter((a) => (layers.artists || {})[a.id] !== false);
  const tracked = new Set();
  for (const a of on) for (const p of a.enabledPlatforms || []) tracked.add(String(p).replace(/_\d+$/, ''));
  const list = POST_PLATFORMS.map((key) => ({ key, name: PLATFORM_NAMES[key], tracked: tracked.has(key), n: recent.counts[key] || 0 }));
  // A post on a platform outside the four still counts on its own tile.
  for (const [key, n] of Object.entries(recent.counts)) if (!POST_PLATFORMS.includes(key)) list.push({ key, name: PLATFORM_NAMES[key] || key, tracked: true, n });
  return { platforms: list.some((x) => x.tracked) ? list : [] };
}

// One strip per artist switched on (that artist's first social account), plus
// every tracked account for the wide "This week by account" card. Never summed.
function _weekStrips(trends, artists, layers, range, today, byId) {
  if (!trends) return null;
  const main = [];
  const all = [];
  for (const a of artists) {
    if ((layers.artists || {})[a.id] === false || !(a.id in trends)) continue;
    const accts = followerAccounts(trends[a.id]);
    accts.forEach((acct, i) => {
      const row = { ...weekStripVM(acct, dailyValues(acct, range.from, range.to, today), { today }), artist: byId[a.id] || null };
      if (i === 0) main.push(row);
      all.push(row);
    });
  }
  return { main, all };
}

/** state -> view model (pure apart from the clock read). */
export function buildCalendarVM(state, { nowMs = Date.now() } = {}) {
  ensureCalendarState(state);
  const today = centralToday(nowMs);
  const artists = state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [];
  const org = state.organization || state.org || null;
  const orgName = org && typeof org.name === 'string' ? org.name : '';
  const d = state.calData || {};
  const raw = d.raw || null;
  const range = rangeFor(state.calView, state.calCursor);
  const L = state.calLayers;
  const byId = artistIndex(artists);
  const grid = gridVM(raw, range, { today, artists, layers: L, popId: state.calPop && state.calPop.kind === 'event' ? state.calPop.id : null });
  const status = d.status || null;
  const read = readStatusVM(status, { nowMs, reading: d.reading === true });
  let pop = state.calPop || null;
  if (pop && pop.kind === 'day') pop = { ...pop, dayVM: dayListVM(raw, pop.day, { today, artists, layers: L }) };
  // undefined = still reading (the block keeps its height quietly); false / no account = left out.
  if (pop && pop.kind === 'event') pop = { ...pop, numbers: pop.trend === undefined ? (pop.chip && pop.chip.artist ? 'loading' : null) : popoverNumbersVM(pop.trend || null, pop.chip, { today }) };
  const dupes = Array.isArray(d.dupes) ? d.dupes : [];
  const firstDupe = dupes[0] && dupes[0].a ? dupes[0].a.id || null : null;
  const span = [addDays(range.from, -7), addDays(range.to, 14)];
  return {
    view: state.calView, range, today, orgName,
    loading: d.loading === true, hasData: !!raw, error: d.error || '',
    layers: L, artists: artists.map((a) => byId[a.id]).filter(Boolean),
    toggles: toggleStates(raw, status && status.kindsTicked),
    figures: figuresVM(raw, { calendarConnected: !!(status && status.connected) }),
    read, grid, pop,
    dupes: dupes.length, dupeId: firstDupe,
    nowMin: centralMinutes(nowMs), morning: state.calMorning === true,
    weekPosts: d.weekPosts || null,
    weekStrips: state.calView === 'week' ? _weekStrips(d.weekTrends, artists, L, range, today, byId) : null,
    fromTop: state.calAnim ? state.calAnim.fromTop : null, fromBot: state.calAnim ? state.calAnim.fromBot : null,
    nextRelease: nextReleaseVM(d.ahead || raw, { today, artists }),
    comingUp: comingUpVM(d.ahead || raw, { today, artists, startNextWeek: state.calView === 'week' }),
    perArtist: perArtistVM(raw, range, { artists, layers: L }),
    timeline: windowTimelineVM(raw, { today, artists, span: raw ? null : span }),
    postsByPlatform: _postsByPlatform(d.recent, artists, L),
    postsWindow: d.recent ? `${shortDay(d.recent.from)} – today` : 'last 7 days',
  };
}

registerScreen('event-calendar', {
  render: (state) => {
    initCalendarFit();
    const html = renderCalendar(buildCalendarVM(state));
    // The week grows out of its month row once, when its data has landed.
    if (state.calData && !state.calData.loading) state.calAnim = null;
    return html;
  },
  load,
  ctxKeys: [],
  // calData / calPop / calMorning / calFocus / calAnim are created lazily
  // (undefined reads as "not yet"); the three seeded keys are U0's contract.
  stateInit: {
    calView: 'month',
    calCursor: null,
    calLayers: null,
  },
});

export { load };
