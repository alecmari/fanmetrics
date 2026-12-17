// screens/event-calendar/week.js — the Calendar's week view (UI-17-BUILD-PLAN
// §2 U5). Release lanes (the month's helper) and all-day chips on top, an
// hour grid in Central time (noon to midnight unless the week has a morning
// event, or the owner opens the morning) with a red "now" line, then a posts
// row with one platform logo per post. Nothing after today carries a post.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { platformLogo } from '../../components/figure-kit.js';
import { chipHtml, lanesHtml, whoMark } from './month.js';
import { dateNum, dowShort, monthShort } from '../../adapters/event-calendar-adapter.js';

const e = escapeHtml;
const _r2 = (n) => Math.round(n * 100) / 100; // a CSS position in percent
const hourLabel = (h) => (h === 0 || h === 24 ? '12 AM' : h === 12 ? '12 PM' : h > 12 ? `${h - 12} PM` : `${h} AM`);

/**
 * grid = gridVM(...) for a 1-week range. weekPosts = { day: [platformKey] } |
 * null (null = not read yet: the row stays quiet, never "0").
 */
/**
 * The per-account follower strips under the posts row (adapter weekStripVM
 * rows). A filled dot per capture, a hollow dashed dot for a day without one
 * ("Not captured"), nothing after today. The value is written once, at the
 * last capture; the other captures show their change. Rows are never summed.
 */
export function weekStrips(strips) {
  if (!strips) return '';
  if (!strips.main.length) return '';
  const row = (r) => {
    const past = r.cells.map((c, i) => (c.state === 'future' || c.state === 'pending' ? -1 : i)).filter((i) => i >= 0);
    const track = past.length > 1 ? `<span class="wa-track" style="grid-column:${past[0] + 2} / ${past[past.length - 1] + 3};--n:${past[past.length - 1] - past[0] + 1}"></span>` : '';
    const who = r.handle || (r.artist ? r.artist.first || r.artist.name : r.platformLabel);
    const cells = r.cells.map((c, i) => {
      const col = `grid-column:${i + 2}`;
      if (c.state === 'future') return `<div class="wa-c is-future" style="${col}"></div>`;
      // Today before its capture has run: blank like a future day, never "Not captured".
      if (c.state === 'pending') return `<div class="wa-c is-future is-pending" style="${col}" title="Not captured yet"><span class="sr-only">Not captured yet</span></div>`;
      // A run of days without a capture is labelled once, on its first day.
      if (c.state === 'gap') {
        const first = i === 0 || r.cells[i - 1].state !== 'gap';
        let len = 0;
        for (let k = i; k < r.cells.length && r.cells[k].state === 'gap'; k += 1) len += 1;
        const text = !first ? '' : len > 1 ? `Not captured · ${len} days` : 'Not captured';
        return `<div class="wa-c is-gap${first ? ' is-run' : ''}" style="${col}"><i class="wa-dot is-gap" title="Not captured"></i>${text ? `<small>${e(text)}</small>` : ''}</div>`;
      }
      return `<div class="wa-c${c.last ? ' is-last' : ''}" style="${col}"><i class="wa-dot"></i>${c.last ? `<b>${e(c.value)}</b>` : ''}${c.change ? `<small>${e(c.change)}</small>` : ''}</div>`;
    }).join('');
    const label = `${who} ${r.platformLabel} followers`;
    // No capture in this week (yet): the newest value before it, in quiet type,
    // with no change, over the blank days (never an empty, figure-less row).
    let lk = '';
    let sub = 'followers';
    if (r.lastKnown && !r.cells.some((c) => c.state === 'cap')) {
      const from = r.cells.findIndex((c) => c.state === 'future' || c.state === 'pending');
      if (from >= 0) {
        lk = `<div class="wa-lk" style="grid-column:${from + 2} / -1"><b>${e(r.lastKnown.value)}</b><small>last captured ${e(r.lastKnown.day)}</small></div>`;
      } else sub = `${r.lastKnown.value} · last captured ${r.lastKnown.day}`;
    }
    return `<div class="wa-row" role="group" aria-label="${e(label)}"><div class="wa-lab">${platformLogo(r.platform, 14)}${r.artist ? whoMark(r.artist) : ''}`
      + `<span><b${r.handle ? ' class="is-handle"' : ''} title="${e(who)}">${e(who)}</b><small>${e(sub)}</small></span></div>${track}${cells}${lk}</div>`;
  };
  return `<div class="wa">${strips.main.map(row).join('')}</div>`;
}

export function weekView(grid, { nowMin = null, morning = false, weekPosts = null, weekStrips: strips = null, orgName = '', fromTop = null, fromBot = null } = {}) {
  const w = grid.weeks[0];
  if (!w) return '';
  const cells = w.cells;
  const timed = [];
  const allDay = [];
  cells.forEach((c, i) => c.chips.forEach((x) => {
    // A multi-day event sits once, on its first day in this week.
    if (x.day && x.day !== c.day && cells.some((cc) => cc.day === x.day)) return;
    (x.allDay || x.minutes == null ? allDay : timed).push({ ...x, col: i });
  }));
  const hasMorning = timed.some((x) => x.minutes < 12 * 60);
  const H0 = hasMorning || morning ? 8 : 12;
  const H1 = 24;
  const span = (H1 - H0) * 60;
  const head = cells.map((c) => `<div class="wk-dh${c.today ? ' is-today' : ''}"><small>${e(dowShort(c.day))}</small>`
    + `<b>${c.monthMark ? `<span class="cal-mo">${e(monthShort(c.day))}</span>` : ''}<span class="wk-n">${dateNum(c.day)}</span></b></div>`).join('');
  const hours = [];
  for (let h = H0; h < H1; h += 2) hours.push(h);
  const gridHtml = hours.map((h, r) => `<div class="wk-hr" style="grid-row:${r + 1}">${hourLabel(h)}</div>`
    + cells.map((c, i) => `<div class="wk-c${c.weekend ? ' is-wkend' : ''}${c.future ? ' is-future' : ''}" style="grid-row:${r + 1};grid-column:${i + 2}"></div>`).join('')).join('');
  const blocks = timed.map((x) => {
    const top = Math.max(0, ((x.minutes - H0 * 60) / span) * 100);
    const len = Math.max(40, x.durMin || 60);
    const h = Math.min(100 - top, (len / span) * 100);
    return `<button type="button" class="wk-ev ${e(x.cls)}${x.hold ? ' is-hold' : ''}${x.open ? ' is-open' : ''}"${x.open ? ' data-anchor' : ''} data-action="cal-event" data-id="${e(x.id)}" data-day="${e(x.day || '')}"`
      + ` style="grid-column:${x.col + 1} / span 1;top:${_r2(top)}%;height:calc(${_r2(h)}% - 3px)"`
      + ` aria-label="${e(`${x.hold ? 'Hold, not counted' : x.kindLabel}: ${x.title}, ${x.time}`)}">`
      + `${x.showArtist ? whoMark(x.artist, { orgName }) : ''}<span class="wk-evm${len < 90 ? ' is-short' : ''}"><b>${x.hold ? '<span class="ev-hold">Hold</span> ' : ''}${e(x.title)}</b>`
      + `<small>${e(x.time ? `${x.time} CT` : '')}</small></span></button>`;
  }).join('');
  const todayCol = cells.findIndex((c) => c.today);
  const now = todayCol >= 0 && nowMin != null && nowMin >= H0 * 60
    ? `<div class="wk-now" style="top:${_r2(((nowMin - H0 * 60) / span) * 100)}%;grid-column:${todayCol + 1} / span 1" role="img" aria-label="Now"></div>` : '';
  const morningBtn = H0 > 8
    ? `<button type="button" class="wk-morning" data-action="cal-morning" aria-expanded="false">${icon('chevron-up', { size: 13 })}8 AM – noon · nothing this week</button>`
    : morning && !hasMorning ? `<button type="button" class="wk-morning" data-action="cal-morning" aria-expanded="true">${icon('chevron-down', { size: 13 })}Hide the morning</button>` : '';
  const adc = allDay.map((x) => `<div class="wk-adc" style="grid-column:${x.col + 2}">${chipHtml(x, { orgName })}</div>`).join('');
  const lanes = w.lanes.length ? `<div class="cal-bands wk-lanes">${lanesHtml(w.lanes, { showArtist: grid.showArtist })}</div>` : '';
  const allDayRow = lanes || adc ? `<div class="wk-allday"><div class="wk-lab">All day</div>${lanes}${adc}</div>` : '';
  const posts = cells.map((c, i) => {
    if (c.future) return `<div class="wk-pd" style="grid-column:${i + 2}"></div>`;
    const list = weekPosts && Array.isArray(weekPosts[c.day]) ? weekPosts[c.day] : null;
    if (!list) return `<div class="wk-pd" style="grid-column:${i + 2}" aria-label="${c.postCount ? `${c.postCount} posts` : ''}">${c.postCount ? `<button type="button" class="cal-dots" data-action="cal-posts" data-day="${e(c.day)}" aria-label="${e(`${c.postCount} posts`)}"><b>${c.postCount}</b> ${c.postCount === 1 ? 'post' : 'posts'}</button>` : ''}</div>`;
    return `<div class="wk-pd" style="grid-column:${i + 2}">${list.length ? `<button type="button" class="wk-pl" data-action="cal-posts" data-day="${e(c.day)}" aria-label="${e(`${list.length} ${list.length === 1 ? 'post' : 'posts'}`)}">${list.slice(0, 6).map((p) => platformLogo(p, 14)).join('')}${list.length > 6 ? `<span class="wk-pl-more">+${list.length - 6}</span>` : ''}</button>` : ''}</div>`;
  }).join('');
  const style = fromTop != null && fromBot != null ? ` style="--from-top:${fromTop}%;--from-bot:${fromBot}%"` : '';
  return `<div class="wk${style ? ' is-grow' : ''}"${style}>`
    + `<div class="wk-head"><div class="wk-tz">CT</div>${head}</div>${allDayRow}${morningBtn}`
    + `<div class="wk-body"><div class="wk-grid">${gridHtml}</div><div class="wk-evs">${blocks}${now}</div></div>`
    + `<div class="wk-posts"><div class="wk-lab">Posts</div>${posts}</div>`
    + weekStrips(strips)
    + `</div>`;
}
