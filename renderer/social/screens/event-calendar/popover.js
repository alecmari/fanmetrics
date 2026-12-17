// screens/event-calendar/popover.js — the Calendar's three in-grid popovers
// (UI-17-BUILD-PLAN §2 U5): an event, a day's posts, a day list. HTML strings
// only. They are drawn inside `.cal-main`; fit.js places them (right, left,
// below, above; never over a release-day pill when any placement avoids it)
// and points the caret at the anchor. Only these use the transient (glass) plane.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { platformLogo, infoTip } from '../../components/figure-kit.js';
import { whoMark, lockIcon } from './month.js';
import { shortDay, dowShort, relDays } from '../../adapters/event-calendar-adapter.js';

const e = escapeHtml;
const SOURCE = { google: 'From Google Calendar', manual: 'Added here', email: 'From a booking email' };
/** 'Google · Shows' when the calendar's name is known (events:get), else the plain source. */
export function sourceLine(source, calendar = '') {
  if (source === 'google' && calendar) return `Google · ${calendar}`;
  return SOURCE[source] || 'In the app';
}

/**
 * The event popover. c = chipVM; detail = { files: n|null, tasks: {done,total}|null,
 * contact: '', calendar: '' } (null / '' = not read yet / not available: the
 * pill or line is left out, never "0").
 */
const _pts = (seg) => seg.map(([x, y]) => `${x},${y}`).join(' ');

/**
 * The popover's numbers: one account's followers around the event (adapter
 * popoverNumbersVM). The line breaks at a day without a capture; the days
 * after today are an empty "ahead" zone; the show date is a tick. 'loading'
 * keeps a quiet placeholder; null leaves the block out.
 */
export function popoverNumbers(n) {
  if (!n) return '';
  if (n === 'loading') return '<div class="pop-num is-loading" aria-hidden="true"><span class="pop-num-ph"></span></div>';
  const tip = infoTip(`One account at a time, never added together. The number is shown next to the event, not caused by it. A day without a capture is left blank, never 0.`);
  const head = `<div class="pn-h">${platformLogo(n.platform, 14)}<span>${e(n.handle ? `${n.handle} followers` : `${n.platformLabel} followers`)} · ${e(n.range)}</span><span class="x-sp"></span>${tip}</div>`;
  if (!n.value) {
    // Captures paused before this window: the newest one, quiet, with no change figure.
    const lk = n.lastKnown ? `<div class="pn-fig is-last"><b class="pn-n">${e(n.lastKnown.value)}</b><small>${e(`last captured ${n.lastKnown.day}`)}</small></div>` : '';
    return `<div class="pop-num">${head}${lk}<p class="pn-none">Not captured in these days</p></div>`;
  }
  const fig = `<div class="pn-fig"><b class="pn-n">${e(n.value)}</b><small>${e(n.valueDay)}</small><span class="x-sp"></span>`
    + `${n.change ? `<span class="pn-ch">${e(n.change)}</span>` : ''}${n.pct ? `<span class="pn-pct">${e(n.pct)}</span>` : ''}</div>`;
  const svg = `<svg class="pn-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">`
    + (n.futX != null ? `<rect class="pn-ahead" x="${n.futX}" y="0" width="${Math.max(0, 100 - n.futX)}" height="100"/>` : '')
    + (n.base != null ? `<line class="pn-base" x1="0" x2="100" y1="${n.base}" y2="${n.base}"/>` : '')
    + n.gaps.map(([a, b]) => `<line class="pn-gap" x1="${a}" x2="${b}" y1="96" y2="96"/>`).join('')
    + n.segs.filter((sg) => sg.length > 1).map((sg) => `<polyline class="pn-line" points="${_pts(sg)}"/>`).join('')
    + (n.markX != null ? `<line class="pn-mark" x1="${n.markX}" x2="${n.markX}" y1="0" y2="100"/>` : '')
    + `</svg>`;
  // Dots are HTML (round at any aspect ratio).
  const dots = n.dots.map(([x, y]) => `<i class="pn-dot" style="left:${x}%;top:${y}%"></i>`).join('')
    + (n.end ? `<i class="pn-dot is-end" style="left:${n.end[0]}%;top:${n.end[1]}%"></i>` : '');
  const ax = `<div class="pn-ax"><span style="left:0">${e(n.fromLabel)}</span>`
    + `${n.todayX != null && n.todayX > 12 ? `<span style="left:${n.todayX}%" class="is-c">Today</span>` : ''}`
    + `${n.markX != null && n.markLabel && Math.abs(n.markX - (n.todayX ?? -50)) > 12 ? `<span style="left:${n.markX}%" class="is-c">${e(n.markLabel)}</span>` : ''}</div>`;
  const legend = `<div class="pn-lg">${n.missing ? `<span><i class="lg-gap"></i>${n.missing} ${n.missing === 1 ? 'day' : 'days'} not captured</span>` : ''}`
    + `${n.ahead ? '<span><i class="lg-ahead"></i>Not captured yet</span>' : ''}${n.markX != null ? `<span><i class="lg-mark"></i>${e(n.markLegend || 'Event date')}</span>` : ''}</div>`;
  return `<div class="pop-num">${head}${fig}<div class="pn-plot">${svg}${dots}</div>${ax}${legend}</div>`;
}

export function eventPopover(c, { today, detail = null, orgName = '', numbers = null } = {}) {
  if (!c) return '';
  const d = detail || {};
  const who = c.artist ? c.artist.name : `${orgName || 'All artists'} · all artists`;
  const when = c.allDay ? `${dowShort(c.day)} ${shortDay(c.day)} · All day` : `${dowShort(c.day)} ${shortDay(c.day)} · ${c.whenCT || c.timeLabel || c.time}`;
  const place = [c.venue, c.city].filter(Boolean).join(' · ');
  const files = Number.isInteger(d.files) && d.files > 0
    ? `<button type="button" class="x-pill" data-action="event-open" data-id="${e(c.id)}" data-tab="files">${icon('file', { size: 13 })} ${d.files} ${d.files === 1 ? 'file' : 'files'}</button>` : '';
  const t = d.tasks && Number.isInteger(d.tasks.total) && d.tasks.total > 0 ? d.tasks : null;
  const tasks = t
    ? `<button type="button" class="x-pill${t.done < t.total ? ' x-pill--warn' : ' x-pill--good'}" data-action="event-open" data-id="${e(c.id)}" data-tab="tasks">${icon('check', { size: 13 })} ${t.done} of ${t.total} tasks done</button>` : '';
  const flags = `${c.hold ? '<span class="ev-hold">Hold · not counted</span>' : ''}${c.personal ? `<span class="pop-priv">${lockIcon(12)} Only on this Mac</span>` : ''}`;
  return `<div class="cal-pop cal-pop--event ${e(c.cls)}" data-pop-for="event" data-pop-id="${e(c.id)}" role="dialog" tabindex="-1" aria-label="${e(`${c.title}, ${c.kindLabel}`)}">`
    + `<div class="pop-h"><span class="pop-type">${icon(c.icon, { size: 13 })} ${e(c.kindLabel)}</span>${whoMark(c.artist, { orgName })}<span class="pop-art">${e(who)}</span>`
    + `<span class="x-sp"></span><span class="pop-when">${e(relDays(c.day, today))}</span>`
    + `<button type="button" class="icon-btn pop-x" data-action="cal-pop-close" aria-label="Close">${icon('x', { size: 14 })}</button></div>`
    + `<div class="pop-t">${e(c.title)}</div>`
    + (flags ? `<div class="pop-flags">${flags}</div>` : '')
    + `<div class="pop-l">${icon('clock', { size: 14 })}<span>${e(when)}${c.local ? ` <span class="pop-loc">· ${e(c.local)}</span>` : ''}</span></div>`
    + (place ? `<div class="pop-l">${icon('pin', { size: 14 })}<span>${e(place)}</span></div>` : '')
    + (d.contact ? `<div class="pop-l">${icon('user', { size: 14 })}<span>${e(d.contact)}</span></div>` : '')
    + (files || tasks ? `<div class="pop-row">${files}${tasks}</div>` : '')
    + popoverNumbers(numbers)
    + `<div class="pop-f"><span class="pop-src">${icon('calendar', { size: 13 })} ${e(sourceLine(c.source, d.calendar))}</span><span class="x-sp"></span>`
    + `<button type="button" class="btn sm ghost" data-action="event-open" data-id="${e(c.id)}" data-edit="1">Edit…</button>`
    + `<button type="button" class="btn sm primary" data-action="event-open" data-id="${e(c.id)}">Open</button></div>`
    + `</div>`;
}

/** The posts popover (calendar:day-posts). Click a row to open the post. */
export function postsPopover(list, day, { loading = false } = {}) {
  const head = `<div class="pp-h"><b class="pp-n">${loading ? '…' : list.count}</b><span>${loading ? 'posts' : list.count === 1 ? 'post' : 'posts'} · ${e(`${dowShort(day)} ${shortDay(day)}`)}</span>`
    + `<span class="x-sp"></span><button type="button" class="icon-btn pop-x" data-action="cal-pop-close" aria-label="Close">${icon('x', { size: 14 })}</button></div>`;
  const rows = loading ? '' : list.rows.map((p) => {
    // Only an already-local cover (the app's own cache): a remote CDN URL would be
    // a new network request, so it is never drawn here.
    const img = /^(sa-cover:|data:image\/)/.test(p.cover) ? p.cover : '';
    const thumb = img ? `<img src="${e(img)}" alt="" loading="lazy" decoding="async">` : `<span class="pp-ph">${platformLogo(p.platform, 18)}</span>`;
    return `<button type="button" class="pp-row" data-action="open-post-detail" data-post-id="${e(p.id)}">`
      + `<span class="pp-th">${thumb}</span><span class="pp-m"><span class="pp-t">${e(p.line || 'No caption')}</span>`
      + `<span class="pp-s">${platformLogo(p.platform, 14)}${whoMark(p.artist)}<span>${p.handle ? `<span class="pp-hd">${e(p.handle)}</span> · ` : ''}${e(p.time)}</span></span></span></button>`;
  }).join('');
  const more = !loading && list.more ? '<p class="pp-more">More posts on this day than shown here.</p>' : '';
  return `<div class="cal-pop cal-pop--posts" data-pop-for="posts" data-for-day="${e(day)}" data-prefer="is-below" role="dialog" tabindex="-1"`
    + ` aria-label="${e(`Posts on ${shortDay(day)}`)}">${head}${rows}${more}</div>`;
}

/** The day list: releases first, events by time, then the day's posts. */
export function dayPopover(vm, { orgName = '' } = {}) {
  const rel = (r) => `<button type="button" class="dp-row" data-action="open-release" data-release-id="${e(r.releaseId || '')}">`
    + `<span class="dp-rel${r.out ? ' is-out' : ''}">${r.out ? icon('disc', { size: 12 }) : ''}</span>`
    + `<span class="dp-m"><b>${e(r.title)}</b><small>${r.artist ? whoMark(r.artist) : ''}${e(r.state)}</small></span></button>`;
  const ev = (c) => `<button type="button" class="dp-row" data-action="cal-event" data-id="${e(c.id)}" data-day="${e(c.day || '')}">`
    + `<span class="ag-bar ${e(c.cls)}${c.hold ? ' is-hold' : ''}"></span><span class="dp-m"><b>${c.hold ? '<span class="ev-hold">Hold</span> ' : ''}${e(c.title)}</b>`
    + `<small>${whoMark(c.artist, { orgName })}${c.time ? `${e(c.time)} CT` : 'All day'}${c.local ? ` · ${e(c.local)}` : ''}</small></span></button>`;
  const posts = vm.posts ? `<button type="button" class="dp-row" data-action="cal-posts" data-day="${e(vm.day)}"><span class="dp-pd">${'<i></i>'.repeat(Math.min(3, vm.posts))}</span>`
    + `<span class="dp-m"><b>${vm.posts} ${vm.posts === 1 ? 'post' : 'posts'}</b><small>Show the list</small></span></button>` : '';
  const empty = !vm.rels.length && !vm.chips.length && !vm.posts ? '<p class="pp-more">Nothing on this day.</p>' : '';
  return `<div class="cal-pop cal-pop--day" data-pop-for="day" data-for-day="${e(vm.day)}" role="dialog" tabindex="-1" aria-label="${e(vm.label)}">`
    + `<div class="pp-h"><b class="pp-n">${vm.num}</b><span>${e(vm.title)}</span><span class="x-sp"></span>`
    + `<button type="button" class="icon-btn pop-x" data-action="cal-day-close" aria-label="Close">${icon('x', { size: 14 })}</button></div>`
    + `${vm.rels.map(rel).join('')}${vm.chips.map(ev).join('')}${posts}${empty}</div>`;
}

