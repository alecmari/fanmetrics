// screens/event-calendar/view.js — the 1.7 Calendar page (UI-17-BUILD-PLAN §2 U5).
//
// Pure: (vm) -> HTML string. index.js builds the vm from state through
// adapters/event-calendar-adapter.js. Layout: header (year kicker, the one
// serif title, prev/Today/next, read status, Week|Month, New event), the
// layer bar with the range in three figures, the connect / sign-in banner,
// then the grid (month or week) beside a side column that only wide windows
// show (container queries on .cal-body: ≥1900 "Coming up", ≥2900 four cards).
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { platformLogo, infoTip, artistAvatar } from '../../components/figure-kit.js';
import { monthGrid, layerBar, rangeFigs, whoMark } from './month.js';
import { weekView } from './week.js';
import { eventPopover, postsPopover, dayPopover } from './popover.js';
import { shortDay } from '../../adapters/event-calendar-adapter.js';

const e = escapeHtml;
// A CSS length in percent, one decimal (positions, not figures).
const _r1 = (n) => Math.round(n * 10) / 10;

function readLine(rs) {
  if (!rs || rs.state === 'none') return '';
  if (rs.state === 'reading') return `<span class="cal-read is-busy" role="status"><span class="cal-spin" aria-hidden="true"></span>${e(rs.label)}</span>`;
  if (rs.state === 'reauth') return `<span class="cal-read is-warn" role="status">${icon('alert-triangle', { size: 13 })}${e(rs.label)}</span>`;
  return `<button type="button" class="cal-read" data-action="calendar-read" title="Read Google Calendar now">${icon('refresh', { size: 13 })}${e(rs.label)}</button>`;
}

function head(vm, figs = '') {
  const seg = `<div class="segmented cal-seg" role="radiogroup" aria-label="View">${['week', 'month'].map((v) => {
    const on = vm.view === v;
    const L = v === 'week' ? 'Week' : 'Month';
    return `<button type="button" role="radio" aria-checked="${on}" class="seg${on ? ' active' : ''}" data-action="cal-view" data-view="${v}" title="${L} view (${L[0]})" aria-keyshortcuts="${L[0]}">${L}</button>`;
  }).join('')}</div>`;
  const dupes = vm.dupes > 0
    ? `<button type="button" class="cal-dupes" data-action="event-open" data-id="${e(vm.dupeId || '')}" data-tab="dupe" title="Two rows may be the same show">${icon('copy', { size: 13 })}${vm.dupes} to check</button>` : '';
  return `<header class="cal-head">`
    + `<div class="cal-ttl"><div class="cal-kicker">${e(vm.range.kicker)}</div><h1 class="cal-h1">${e(vm.range.title)}</h1></div>`
    + `<div class="cal-nav"><button type="button" class="icon-btn" data-action="cal-prev" aria-label="${vm.view === 'week' ? 'Previous week' : 'Previous month'}">${icon('chevron-left')}</button>`
    + `<button type="button" class="btn sm ghost" data-action="cal-today" title="Go to today (T)" aria-keyshortcuts="T">Today</button>`
    + `<button type="button" class="icon-btn" data-action="cal-next" aria-label="${vm.view === 'week' ? 'Next week' : 'Next month'}">${icon('chevron-right')}</button></div>`
    + `<span class="x-sp"></span>${figs}${dupes}${readLine(vm.read)}${seg}`
    + `<button type="button" class="btn primary cal-new" data-action="event-new">${icon('plus', { size: 15 })} New event…</button>`
    + `</header>`;
}

function banner(vm) {
  const rs = vm.read;
  if (rs && rs.state === 'reauth') {
    return `<section class="cal-connect cal-reauth" role="alert" aria-label="Google Calendar needs you to sign in again">`
      + `<span class="cn-warn" aria-hidden="true">${icon('alert-triangle', { size: 22 })}</span>`
      + `<div class="cn-m"><div class="cn-t">Google Calendar needs you to sign in again</div><div class="cn-s">${e(rs.since ? `Showing what was read ${rs.since}` : 'Showing what was read last')}`
      + `${infoTip('Google ended the app’s sign-in, so new or moved shows and press won’t appear until you sign in. Nothing is lost: events, tasks and files stay as they are. The app only reads Google Calendar.')}</div></div>`
      + `<span class="x-sp"></span><button type="button" class="btn primary" data-action="calendar-connect">${icon('calendar', { size: 15 })} Sign in again</button></section>`;
  }
  if (rs && rs.state === 'none' && !vm.bannerHidden) {
    return `<section class="cal-connect" aria-label="Connect a calendar">`
      + `<div class="cn-m"><div class="cn-t">Add shows and press from Google Calendar`
      + `${infoTip('You pick which calendars to show in Settings › Calendars. The app only reads them; it never changes them. Releases and posts below are already in the app.')}</div></div>`
      + `<span class="x-sp"></span><button type="button" class="btn primary" data-action="calendar-connect">${icon('calendar', { size: 15 })} Connect Google Calendar</button></section>`;
  }
  return '';
}

// ── wide side column ────────────────────────────────────────────────────────
function nextRelease(n) {
  if (!n) return '';
  return `<button type="button" class="ag-next" data-action="open-release" data-release-id="${e(n.releaseId || '')}">${icon('disc', { size: 18 })}`
    + `<span class="ag-next-n"><b>${n.days}</b><small>${n.days === 1 ? 'day' : 'days'}</small></span>`
    + `<span class="ag-next-m"><b>${e(n.title)} out</b><small>${e(n.outLabel)}${n.artist ? ` · ${e(n.artist.name)}` : ''}</small></span>${n.artist ? whoMark(n.artist) : ''}</button>`;
}
function comingUp(vm) {
  const cu = vm.comingUp;
  if (vm.read && vm.read.state === 'none' && !cu.total) {
    return (!vm.bannerHidden ? (vm.nextRelease ? '' : '<p class="ag-none">Nothing scheduled yet.</p>') : `<button type="button" class="btn ghost sm ag-cn" data-action="calendar-connect">${icon('calendar', { size: 15 })} Connect Google Calendar</button>`);
  }
  if (!cu.total) return '<p class="ag-none">Nothing coming up in the loaded weeks.</p>';
  const row = (c) => `<button type="button" class="ag-row" data-action="cal-event" data-id="${e(c.id)}" data-day="${e(c.day || '')}">`
    + `<span class="ag-d"><b>${Number(String(c.day).slice(8))}</b><small>${e(c.dow)}</small></span><span class="ag-bar ${e(c.cls)}${c.hold ? ' is-hold' : ''}"></span>`
    + `<span class="ag-m"><span class="ag-t">${e(c.title)}</span><span class="ag-s">${whoMark(c.artist, { orgName: vm.orgName })}${c.hold ? 'Hold · ' : ''}${c.time ? `${e(c.time)} CT` : 'All day'}`
    + `${c.local ? ` <span class="ag-loc">· ${e(c.local)}</span>` : ''}</span></span></button>`;
  return `<div class="ag-list">${cu.groups.map((g) => `<h4 class="ag-g">${e(g.label)}</h4>${g.rows.map(row).join('')}`).join('')}</div>`;
}
function relTimeline(t) {
  if (!t.rows.length) return '<p class="ag-none">No release windows in these weeks.</p>';
  return `<div class="rt">${t.rows.map((r) => `<div class="rt-row"><span class="rt-n">${r.artist ? whoMark(r.artist) : ''}<span>${e(r.title)}<small>${e(r.sub)}</small>`
    + `${r.state ? `<small class="rt-st">${e(r.state)}</small>` : ''}</span></span><div class="rt-track">`
    + `${r.win ? `<span class="rt-win" style="left:${_r1(r.win.left)}%;width:${_r1(r.win.width)}%"></span>` : ''}`
    + `${r.out != null ? `<span class="rt-out" style="left:${_r1(r.out)}%"></span>` : ''}`
    + `${t.now != null ? `<span class="rt-now" style="left:${_r1(t.now)}%"></span>` : ''}</div></div>`).join('')}`
    + `<div class="rt-ax"><span>${e(shortDay(t.from))}</span><span>${e(shortDay(t.mid))}</span><span>${e(shortDay(t.to))}</span></div></div>`;
}
function postsByPlatform(p) {
  if (!p) return '<p class="ag-none">Reading posts…</p>';
  if (!p.platforms.length) return '<p class="ag-none">No platforms tracked for these artists.</p>';
  return `<div class="ag-plats">${p.platforms.map((x) => (x.tracked
    ? `<div class="ag-plat">${platformLogo(x.key, 18)}<b>${x.n}</b><span>${e(x.name)}</span></div>`
    : `<div class="ag-plat is-nt" title="${e(`${x.name} is not tracked`)}">${platformLogo(x.key, 18)}<b aria-label="not tracked">—</b><span>${e(x.name)}</span></div>`)).join('')}</div>`;
}
function perArtist(rows) {
  if (!rows.length) return '<p class="ag-none">No artist switched on.</p>';
  const f = (v, l, sw) => `<span class="pa-f"><span class="lay-sw ${sw}"></span><b>${v == null ? '—' : v}</b><small>${e(l)}</small></span>`;
  return `<div class="pa">${rows.map((r) => `<div class="pa-row">${artistAvatar(r.artist.name, 28)}<span class="pa-n">${e(r.artist.name)}</span>`
    + `${f(r.releases, r.releases === 1 ? 'release' : 'releases', 'sw-rel')}${f(r.shows, r.shows === 1 ? 'show' : 'shows', 'sw-show')}${f(r.press, 'press', 'sw-press')}</div>`).join('')}</div>`;
}
// Wide week: every tracked account, a 7-dot strip, the last value and the
// change since the week's first capture. Never summed.
function weekByAccount(ws) {
  if (!ws) return '<p class="ag-none">Reading this week’s numbers…</p>';
  if (!ws.all.length) return '<p class="ag-none">No follower captures for these artists.</p>';
  return `<div class="wba">${ws.all.map((r) => `<div class="wba-row">${platformLogo(r.platform, 16)}${r.artist ? whoMark(r.artist) : ''}`
    + `<span class="wba-n">${e(r.handle || (r.artist ? r.artist.first || r.artist.name : r.platformLabel))}</span>`
    + `<span class="wba-dots" aria-hidden="true">${r.cells.map((c) => `<i class="${c.state === 'cap' ? 'is-cap' : c.state === 'gap' ? 'is-gap' : 'is-future'}"${c.state === 'pending' ? ' title="Not captured yet"' : ''}></i>`).join('')}</span>`
    + `${r.value ? `<b class="wba-v">${e(r.value)}</b>` : '<b class="wba-v is-none" title="Not captured this week" aria-label="Not captured this week">—</b>'}<small class="wba-ch">${r.since ? e(`${r.since} since ${r.sinceDay}`) : ''}</small></div>`).join('')}</div>`;
}

function side(vm) {
  const week = vm.view === 'week';
  const up = `<section class="cal-card ag ag-up"><h3 class="cal-h3">${week ? 'After this week' : 'Coming up'}</h3>${nextRelease(vm.nextRelease)}${comingUp(vm)}</section>`;
  return `<aside class="cal-side${week ? ' is-week' : ''}" aria-label="${week ? 'More for this week' : 'More for this month'}">`
    + `<div class="side-a">${up}${week ? `<section class="cal-card ag"><h3 class="cal-h3">This week by account ${infoTip('Followers per account for this week. A hollow dot is a day without a capture; an outline is a day still ahead. Accounts are never added together.')}</h3>${weekByAccount(vm.weekStrips)}</section>` : ''}</div>`
    + `<div class="side-b">`
    + `<section class="cal-card ag"><h3 class="cal-h3">Release windows ${infoTip('Each window is the stretch around a release that its page compares.')}</h3>${relTimeline(vm.timeline)}</section>`
    + `<section class="cal-card ag"><h3 class="cal-h3">Posts <span class="ag-win">${e(vm.postsWindow)}</span> ${infoTip('Last 7 days, one number per platform for the artists switched on. Platforms are never added together. A dash means no account on that platform is tracked.')}</h3>${postsByPlatform(vm.postsByPlatform)}</section>`
    + `<section class="cal-card ag ag-grow"><h3 class="cal-h3">Per artist <span class="ag-win">${e(vm.range.label)}</span>${infoTip('Each artist’s own releases, shows and press for the range on screen. Artists are never added together; holds are not counted.')}</h3>${perArtist(vm.perArtist)}</section>`
    + `</div></aside>`;
}

function popoverHtml(vm) {
  const p = vm.pop;
  if (!p) return '';
  if (p.kind === 'event') return eventPopover(p.chip, { today: vm.today, detail: p.detail, orgName: vm.orgName, numbers: p.numbers });
  if (p.kind === 'posts') return postsPopover(p.list || { count: 0, rows: [], more: false }, p.day, { loading: !p.list });
  if (p.kind === 'day') return dayPopover(p.dayVM, { orgName: vm.orgName });
  return '';
}

/** The whole page. */
export function renderCalendar(vm) {
  if (!vm) return '<div class="evc-page cal-page" data-screen="event-calendar"></div>';
  const main = vm.view === 'week'
    ? weekView(vm.grid, { nowMin: vm.nowMin, morning: vm.morning, weekPosts: vm.weekPosts, weekStrips: vm.weekStrips, orgName: vm.orgName, fromTop: vm.fromTop, fromBot: vm.fromBot })
    : monthGrid(vm.grid, { orgName: vm.orgName, postsOpen: vm.pop && vm.pop.kind === 'posts' ? vm.pop.day : null, faint: vm.loading && !vm.hasData });
  const err = vm.error ? `<p class="cal-err" role="status">${icon('alert-triangle', { size: 13 })} ${e(vm.error)} <button type="button" class="btn xs ghost" data-action="cal-retry">Try again</button></p>` : '';
  return `<div class="evc-page cal-page" data-screen="event-calendar" data-view="${e(vm.view)}">`
    + `<div class="cal-band">${head(vm, rangeFigs(vm.figures, { label: vm.range.label }))}`
    + `<div class="cal-bar">${layerBar(vm.layers, { artists: vm.artists, toggles: vm.toggles, orgName: vm.orgName })}</div></div>`
    + banner(vm) + err
    + `<div class="cal-body"><div class="cal-main${vm.loading ? ' is-loading' : ''}" aria-busy="${vm.loading ? 'true' : 'false'}">${main}${popoverHtml(vm)}</div>${side(vm)}</div>`
    + `</div>`;
}

