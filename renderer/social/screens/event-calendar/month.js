// screens/event-calendar/month.js — the Calendar's shared drawing parts
// (UI-17-BUILD-PLAN §2 U5): the month grid with release lanes, the event chip,
// the layer bar and the range figures. HTML strings only; every value escaped.
//
// U6 (event sheet) imports monthGrid / layerBar / chipHtml / lanesHtml from
// here READ-ONLY: keep these signatures.
//
// Mark weight is the hierarchy (mocks/17 README, Calendar §1): release day (the
// one solid accent pill) > release window (tinted lane) > event chip (3 px
// kind bar) > post dots. Accent is for releases only.
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { orgAvatar } from '../../components/ui.js';
import { infoTip } from '../../components/figure-kit.js';
import { shortDay, longDay } from '../../adapters/event-calendar-adapter.js';

const e = escapeHtml;

/** The artist mark under 20 px: a dot in the avatar hue; org events get the org mark. */
export function whoMark(artist, { orgName = '' } = {}) {
  if (!artist) return `<span class="evc-org" title="${e(orgName ? `${orgName} · all artists` : 'All artists')}">${orgAvatar(orgName || 'All artists', 14)}</span>`;
  return `<span class="evc-dot" style="--av-h:${Number(artist.hue) || 0}" role="img" aria-label="${e(artist.name)}" title="${e(artist.name)}"></span>`;
}

// A lock in the icon set's 24-grid stroke style (the set has none yet).
export const lockIcon = (s = 12) => `<svg class="evc-lock" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;

/** One event chip (chipVM from the adapter). */
export function chipHtml(c, { orgName = '' } = {}) {
  const lead = c.personal ? `${lockIcon(12)}${whoMark(c.artist, { orgName })}` : c.showArtist ? whoMark(c.artist, { orgName }) : '';
  const who = c.artist ? c.artist.name : `${orgName || 'All artists'}, all artists`;
  const aria = `${c.hold ? 'Hold, not counted' : c.kindLabel}${c.personal ? ' (only on this Mac)' : ''}: ${c.title}${c.time ? `, ${c.time}` : ''}, ${who}`;
  return `<button type="button" class="ev-chip ${e(c.cls)}${c.hold ? ' ev-chip--hold' : ''}${c.open ? ' is-open' : ''}"`
    + `${c.open ? ' data-anchor' : ''} data-action="cal-event" data-id="${e(c.id)}" data-day="${e(c.day || '')}" aria-label="${e(aria)}">`
    + `${lead}${c.hold ? '<span class="ev-hold">Hold</span>' : ''}<span class="ev-t">${e(c.title)}</span>`
    + `${c.time ? `<span class="ev-time">${e(c.time)}</span>` : ''}</button>`;
}

/** The release lanes of one week (weekLanes from the adapter), inside a 7-column grid. */
export function lanesHtml(lanes, { showArtist = true } = {}) {
  let html = '';
  for (const s of lanes) {
    const it = s.item;
    const dot = showArtist && it.artist ? whoMark(it.artist) : '';
    if (s.win) {
      const w = s.win;
      const span = `${shortDay(it.win[0])} – ${shortDay(it.win[1])}`;
      const state = w.state ? `Now ${w.state}.` : '';
      const label = w.label ? `<span class="rel-wl">${dot}${e(it.title)}<span class="rel-wl-s">window</span></span>` : '';
      const tick = w.tick != null ? `<span class="rel-prog" style="left:${w.tick}%" title="${e(`Today · ${w.state}`)}"></span>` : '';
      const caps = `${w.capStart ? `<span class="rel-cap is-s" title="${e(`Window opens ${shortDay(it.win[0])}`)}"></span>` : ''}`
        + `${w.capEnd ? `<span class="rel-cap is-e" title="${e(`Window closes ${shortDay(it.win[1])}`)}"></span>` : ''}`;
      html += `<button type="button" class="rel-win${s.contL ? ' cont-l' : ''}${s.contR ? ' cont-r' : ''}" data-action="open-release"`
        + ` data-release-id="${e(it.releaseId || '')}" style="grid-row:${s.lane};grid-column:${s.c0 + 1} / ${s.c1 + 2};--p:${w.p}%"`
        + ` title="${e(`${it.title} window, ${span}. ${state}`)}" aria-label="${e(`${it.title} release window, ${span}${w.state ? `, ${w.state}` : ''}`)}">`
        + `${caps}${label}${tick}</button>`;
    }
    if (s.outCol >= 0) {
      html += `<button type="button" class="rel-out" data-action="open-release" data-release-id="${e(it.releaseId || '')}"`
        + ` style="grid-row:${s.lane};grid-column:${s.outCol + 1}" aria-label="${e(`${it.title} out ${shortDay(it.out)}${it.artist ? `, ${it.artist.name}` : ''}`)}">`
        + `${icon('disc', { size: 13 })}<span class="rel-out-t">${e(it.title)}</span></button>`;
    }
  }
  return html;
}

function _postDots(cell, openDay) {
  if (!cell.posts) return '';
  const n = cell.postCount;
  const label = `${n} ${n === 1 ? 'post' : 'posts'} on ${shortDay(cell.day)}`;
  const open = openDay === cell.day;
  return `<button type="button" class="cal-dots${open ? ' is-open' : ''}"${open ? ' data-anchor' : ''} data-action="cal-posts" data-day="${e(cell.day)}"`
    + ` title="${e(label)}" aria-label="${e(label)}"><b>${n}</b> ${n === 1 ? 'post' : 'posts'}</button>`;
}

/**
 * The month grid. grid = gridVM(...). Every chip is rendered; fit.js shows as
 * many as fit and writes "+N more", or folds them into kind dots.
 */
export function monthGrid(grid, { orgName = '', postsOpen = null, faint = false } = {}) {
  const head = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow" aria-hidden="true">${d}</div>`).join('');
  let rows = '';
  // One keyboard stop in the grid: today, or (a month without today) the
  // month's 1st, so Tab always reaches the days.
  const cellsAll = grid.weeks.flatMap((w) => w.cells);
  const stop = (cellsAll.find((c) => c.today) || cellsAll.find((c) => !c.out) || cellsAll[0] || {}).day;
  grid.weeks.forEach((w) => {
    let cells = '';
    let heads = '';
    let stacks = '';
    w.cells.forEach((c, i) => {
      const n = c.chips.length;
      const aria = `${longDay(c.day)}${n ? `, ${n} ${n === 1 ? 'event' : 'events'}` : ''}${c.today ? ', today' : ''}`;
      cells += `<div class="cal-cell${c.out ? ' is-out' : ''}${c.today ? ' is-today' : ''}${c.weekend ? ' is-wkend' : ''}" style="grid-column:${i + 1}"`
        + ` role="gridcell" tabindex="${c.day === stop ? 0 : -1}" data-day="${e(c.day)}" aria-label="${e(aria)}"></div>`;
      const num = `<span class="cal-num${c.today ? ' is-today' : ''}">${c.monthMark ? `<span class="cal-mo">${e(c.monthMark)}</span>` : ''}${c.num}</span>`;
      const kd = n ? `<button type="button" class="ev-kd" data-action="cal-day" data-day="${e(c.day)}" hidden`
        + ` aria-label="${e(`${n} ${n === 1 ? 'event' : 'events'} on ${shortDay(c.day)}: ${c.chips.map((x) => x.title).join(', ')}`)}"`
        + ` title="${e(c.chips.map((x) => x.title).join(' · '))}">${c.chips.map((x) => `<i class="${e(x.cls)}"></i>`).join('')}</button>` : '';
      heads += `<div class="cal-dh${c.out ? ' is-out' : ''}" style="grid-column:${i + 1}">${faint ? '' : _postDots(c, postsOpen)}${kd}${num}</div>`;
      stacks += `<div class="cal-stack" style="grid-column:${i + 1}" data-day="${e(c.day)}">${c.chips.map((x) => chipHtml(x, { orgName })).join('')}`
        + `${n ? `<button type="button" class="ev-more" data-action="cal-day" data-day="${e(c.day)}" hidden></button>` : ''}</div>`;
    });
    rows += `<div class="cal-week" role="row">${cells}${heads}<div class="cal-bands">${lanesHtml(w.lanes, { showArtist: grid.showArtist })}</div>${stacks}</div>`;
  });
  return `<div class="cal-grid${faint ? ' is-faint' : ''}" role="grid" aria-label="Calendar" style="--weeks:${grid.weeks.length}">`
    + `<div class="cal-dows" role="row">${head}</div>${rows}</div>`;
}

/**
 * The layer bar, Apple Calendar style: artists (they act like calendars), the
 * always-on org row, then kinds, then Personal apart with a lock.
 * L = layer state; artists = [{id,name,hue}]; toggles = toggleStates(...).
 */
export function layerBar(L, { artists = [], toggles = {}, orgName = '' } = {}) {
  const sw = (on, key, label, { lead = '', nc = false, extra = '' } = {}) => `<button type="button" role="switch" aria-checked="${on && !nc}"`
    + ` class="lay${on && !nc ? ' is-on' : ''}${nc ? ' is-nc' : ''}" data-action="cal-layer" data-layer="${e(key)}"`
    + ` title="${e(`${label} · ⌥-click shows only this`)}">${lead}${e(label)}${nc ? '<span class="lay-n">not connected</span>' : ''}${extra}</button>`;
  const artistRows = artists.length > 1
    ? artists.map((a) => sw((L.artists || {})[a.id] !== false, `artist:${a.id}`, a.first || a.name, { lead: whoMark(a) })).join('')
    : '';
  const org = `<span class="lay lay--org" role="note" aria-label="${e(`${orgName || 'Organization'} · all artists, always shown`)}">${orgAvatar(orgName || 'All artists', 14)}All artists</span>`;
  const sep = '<span class="lay-sep" aria-hidden="true"></span>';
  const kinds = sw(L.show, 'show', 'Shows', { lead: '<span class="lay-sw sw-show"></span>', nc: !!(toggles.show && toggles.show.nc) })
    + sw(L.press, 'press', 'Press, radio, TV', { lead: '<span class="lay-sw sw-press"></span>', nc: !!(toggles.press && toggles.press.nc) })
    + sw(L.releases, 'releases', 'Releases', { lead: '<span class="lay-sw sw-rel"></span>' })
    + sw(L.posts, 'posts', 'Posts', { lead: '<span class="lay-sw sw-post"></span>' })
    + (toggles.travel && toggles.travel.visible ? sw(L.travel, 'travel', 'Travel', { lead: '<span class="lay-sw sw-trav"></span>' }) : '');
  const personal = sw(L.personal, 'personal', 'Personal', { lead: '<span class="lay-sw sw-pers"></span>', extra: `<span class="lay-lock">${lockIcon(13)}</span>` })
    + `<span class="lay-tip">${infoTip(`Events for every artist${orgName ? ` (${orgName})` : ''} always show, whichever artists are switched on. Personal stays on this Mac and never appears in reports, Present, exports or team sync.`)}</span>`;
  return `<div class="cal-layers" role="group" aria-label="Show on the calendar">${artistRows}${org}${sep}${kinds}${sep}${personal}</div>`;
}

/** Figure-first strip: the range on screen in three numbers. Each solos its layer. */
export function rangeFigs(figs, { label = '' } = {}) {
  const sw = { releases: 'sw-rel', shows: 'sw-show', press: 'sw-press' };
  const f = (x) => {
    if (x.nc) return '';
    const n = x.n == null ? '—' : String(x.n);
    const holds = x.holds ? ` ${x.holds} ${x.holds === 1 ? 'hold is' : 'holds are'} not counted.` : '';
    return `<button type="button" class="cal-fig" data-action="cal-solo" data-layer="${e(x.toggle)}" aria-label="${e(`${n} ${x.label}, ${label}. Show only this layer.`)}">`
      + `<span class="lay-sw ${sw[x.key]}"></span><b class="cal-fig-n">${e(n)}</b><span class="cal-fig-l">${e(x.label)}</span></button>`
      + (x.handOnly ? infoTip(`Calendar not connected: this counts events added by hand or from email only.${holds}`) : holds ? infoTip(holds.trim()) : '');
  };
  const body = figs.map(f).join('');
  if (!body) return '';
  return `<div class="cal-figs" role="group" aria-label="${e(label)} at a glance">${body}</div>`;
}
