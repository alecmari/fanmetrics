// overlays/event-sheet/view.js — the ONE event sheet renderer (UI-17-BUILD-PLAN §2 U6).
//
// renderEventSheet(model, { mode }) draws every frame: new, milestone (a new
// sheet with type Release milestone), pending (an event in a same-show pair),
// existing (app or merged), dupe (the pushed merge sheet) and google. The
// locked parts (date, time, zone, status) come from model.vm.locked, which the
// adapter derives from the source, never from the mode (MI1).
//
// Glass stays on the toolbar: the sheet is solid. The title is the page's one
// serif. HTML strings only; every value escaped (Google titles and notes,
// contact names, file names are untrusted text).
import { escapeHtml } from '../../lib.js';
import { icon } from '../../icons.js';
import { infoTip, artistAvatar, getInitials } from '../../components/figure-kit.js';
import { filesCardSlot } from '../../components/files-card.js';
import { lockIcon } from '../../screens/event-calendar/month.js';
import { SHEET_TYPES, MILESTONES, zoneOptions } from '../../adapters/event-sheet-adapter.js';
import { tasksBlock } from './tasks.js';
import { listingsBlock } from './listings.js';
import { aroundColumn } from './context.js';
import { renderDupe } from './dupe.js';

const e = escapeHtml;
const MORE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
const _fld = (label, inner, { note = '', cls = '', id = '' } = {}) => `<div class="evs-fld${cls ? ` ${cls}` : ''}">`
  + `<label class="evs-lab"${id ? ` for="${e(id)}"` : ''}>${e(label)}</label>${inner}${note ? `<p class="evs-note">${e(note)}</p>` : ''}</div>`;
const _in = (field, value, { ph = '', max = 200, type = 'text', id = '' } = {}) => `<input class="evs-in" type="${type}"${id ? ` id="${e(id)}"` : ''} data-action="event-field" data-field="${e(field)}" value="${e(value || '')}" maxlength="${max}" placeholder="${e(ph)}" autocomplete="off">`;

// ── parts ───────────────────────────────────────────────────────────────────
function _types(vm, open) {
  const cur = vm.draft.type;
  if (!vm.isNew && !open) {
    return `<div class="evs-tline"><button type="button" class="evs-tpill ${e(vm.type.cls)}" data-action="event-type-open" aria-expanded="false">${icon(vm.type.icon, { size: 14 })}<span>${e(vm.type.label)}</span>${icon('chevron-down', { size: 12 })}</button>`
      + `${vm.typeNote ? `<span class="evs-note evs-note--in">${e(vm.typeNote)}</span>` : ''}</div>`;
  }
  return `<div class="evs-types" role="radiogroup" aria-label="Type">${SHEET_TYPES.map((t) => `<button type="button" role="radio" aria-checked="${t.key === cur}" class="evs-type ${e(t.cls)}${t.key === cur ? ' is-on' : ''}" data-action="event-type" data-type="${e(t.key)}">`
    + `<span class="evs-type-i">${icon(t.icon, { size: 16 })}</span><span>${e(t.label)}</span></button>`).join('')}</div>`;
}

function _counts(vm) {
  const c = vm.counts;
  const tip = infoTip(c.locked
    ? 'A calendar decides this for its events. Change the calendar’s kind in Settings › Calendars.'
    : 'A counted event shows as a marker on charts and in reports. Off keeps it on the calendar only.');
  return `<div class="evs-counts"><button type="button" class="evs-cpill${c.on ? ' is-on' : ''}${c.locked ? ' is-locked' : ''}" data-action="event-count" aria-pressed="${c.on}"${c.locked ? ' disabled' : ''}>`
    + `${c.locked ? lockIcon(12) : (c.on ? icon('check', { size: 13 }) : '<i class="evs-cbox"></i>')}<span>Counts in charts and reports</span></button>`
    + `${c.note ? `<span class="evs-note evs-note--in">${e(c.note)}</span>` : ''}${tip}</div>`;
}

function _artistSel(vm, artists) {
  const a = vm.artist;
  const opts = [`<option value=""${!vm.draft.accountId ? ' selected' : ''}>All artists</option>`]
    .concat(artists.map((x) => `<option value="${e(x.id)}"${x.id === vm.draft.accountId ? ' selected' : ''}>${e(x.name)}</option>`)).join('');
  return `<div class="evs-sel">${a ? artistAvatar(a.name, 20) : `<span class="evs-sel-ph">${icon('users', { size: 14 })}</span>`}`
    + `<select class="evs-in evs-in--sel" id="evs-artist" data-action="event-field" data-field="accountId" aria-label="Artist">${opts}</select></div>`;
}

function _clock(vm) {
  const c = vm.clock;
  if (!c) return '';
  const tracks = c.tracks.map((t) => `<div class="evs-clk-r"><span class="evs-clk-l">${e(t.label)}</span>`
    + `<span class="evs-clk-t"><i class="evs-clk-slot${t.local ? ' is-local' : ''}" style="left:${t.at}%"></i></span><span class="evs-clk-v">${e(t.value)}</span></div>`).join('');
  return `<div class="evs-tz"><div class="evs-tz-top"><b class="evs-fig">${e(c.central)}</b><span class="evs-tz-z">Central</span>`
    + `${c.count.label ? `<span class="evs-cd${c.count.tone ? ` is-${e(c.count.tone)}` : ''}">· ${e(c.count.label)}</span>` : ''}<span class="x-sp"></span>`
    + `${c.side ? `<span class="evs-tz-side">${e(c.side)}</span>` : ''}</div>`
    + `<div class="evs-clk" role="img" aria-label="${e(c.same ? `${c.central} Central` : `${c.central} Central, ${c.local} in ${c.place}`)}">${tracks}`
    + `<div class="evs-clk-ax"><span>${icon('moon', { size: 11 })}12 AM</span><span>6</span><span>Noon</span><span>6</span><span>12 AM</span></div></div></div>`;
}

function _summary(vm) {
  const t = vm.dateTile;
  const c = vm.clock;
  const tag = vm.sourceTag
    ? `<button type="button" class="evs-srctag" data-action="event-open-google"${vm.sourceTag.href ? '' : ' disabled'}>${lockIcon(11)}<span>${e(vm.sourceTag.label)}</span>${vm.sourceTag.href ? icon('external-link', { size: 12 }) : ''}</button>` : '';
  const fig = c
    ? `<div class="evs-sum-fig"><b class="evs-fig">${e(c.central)}</b><span class="evs-tz-z">Central</span>${c.count.label ? `<span class="evs-cd${c.count.tone ? ` is-${e(c.count.tone)}` : ''}">· ${e(c.count.label)}</span>` : ''}</div>`
      + (c.side ? `<p class="evs-sum-side">${e(c.side)}</p>` : '')
    : `<div class="evs-sum-fig"><b class="evs-fig evs-fig--sm">${e(vm.allDayLabel || 'All day')}</b></div>`;
  const status = vm.cancelled ? '<span class="evs-tag is-warn">Cancelled in Google</span>' : vm.hold ? '<span class="evs-tag">Hold</span>' : '';
  return `<div class="evs-sum">${t ? `<div class="evs-tile"><small>${e(t.dow)}</small><b>${e(t.num)}</b><small>${e(t.mon)}</small></div>` : ''}`
    + `<div class="evs-sum-m">${fig}<p class="evs-lockl">${lockIcon(11)}<span>Date, time and cancelling follow Google</span>${status}</p></div>${tag}</div>`;
}

function _when(vm) {
  const d = vm.draft;
  const zones = zoneOptions(d.tz).map((z) => `<option value="${e(z.id)}"${z.id === d.tz ? ' selected' : ''}>${e(z.label)}</option>`).join('');
  return `<div class="evs-row3">`
    + _fld('Date', `<input class="evs-in" type="date" id="evs-date" data-action="event-field" data-field="day" value="${e(d.day || '')}">`, { id: 'evs-date' })
    + _fld('Time', `<input class="evs-in" type="time" id="evs-time" data-action="event-field" data-field="time" value="${e(d.allDay ? '' : d.time || '')}">`, { id: 'evs-time', note: d.allDay ? 'All day' : '' })
    + _fld('Time zone', `<select class="evs-in evs-in--sel" id="evs-tz" data-action="event-field" data-field="tz">${zones}</select>`, { id: 'evs-tz' })
    + `</div>${_clock(vm)}`;
}

function _release(vm, releases) {
  const d = vm.draft;
  const list = Array.isArray(releases) ? releases : null;
  const opts = list && list.length
    ? [`<option value=""${!d.releaseId ? ' selected' : ''}>Pick a release</option>`].concat(list.map((r) => `<option value="${e(r.id)}"${r.id === d.releaseId ? ' selected' : ''}>${e(r.title)}${r.day ? ` · ${e(r.dayLabel)}` : ''}</option>`)).join('')
    : `<option value="">${list ? 'No releases for this artist' : (vm.artist ? 'Reading releases…' : 'Pick the artist first')}</option>`;
  const seg = `<div class="evs-seg" role="radiogroup" aria-label="Milestone">${MILESTONES.map((m) => `<button type="button" role="radio" aria-checked="${m.key === d.milestone}" class="evs-seg-b${m.key === d.milestone ? ' is-on' : ''}" data-action="event-milestone" data-milestone="${e(m.key)}">${e(m.label)}</button>`).join('')}</div>`;
  return `<div class="evs-swap evs-stack">${_fld('Release', `<select class="evs-in evs-in--sel" id="evs-rel" data-action="event-field" data-field="releaseId"${list && list.length ? '' : ' disabled'}>${opts}</select>`, { id: 'evs-rel' })}`
    + _fld('Milestone', seg) + '</div>';
}

function _contact(vm, es) {
  const c = vm.draft.contact;
  if (c) {
    const meta = [c.org, c.email].filter(Boolean).join(' · ');
    return _fld('Booked by', `<div class="evs-contact"><span class="evs-av">${e(getInitials(c.name))}</span><span class="evs-contact-t"><b>${e(c.name)}</b>${meta ? `<small>${e(meta)}</small>` : ''}</span>`
      + `${c.email ? `<button type="button" class="evs-link" data-action="event-contact-mail" data-email="${e(c.email)}">Contact</button>` : ''}`
      + `<button type="button" class="evs-x" data-action="event-contact-clear" aria-label="Remove ${e(c.name)}">${icon('close', { size: 13 })}</button></div>`);
  }
  const q = vm.draft.contactQuery || '';
  return _fld('Booked by', `<div class="evs-combo"><input class="evs-in" id="evs-contact" data-action="event-contact-q" value="${e(q)}" maxlength="200" placeholder="Name or email" autocomplete="off" aria-autocomplete="list">`
    + `<div class="evs-hits-slot">${contactHitsHtml(q, es.contactHits)}</div></div>`, { id: 'evs-contact', note: 'Picks from Contacts, or adds a new one' });
}

/** The contact suggestions under "Booked by" (re-drawn in place while typing, so the caret stays). */
export function contactHitsHtml(q, hits) {
  const t = String(q || '').trim();
  if (!t) return '';
  const list = Array.isArray(hits) ? hits : [];
  return `<ul class="evs-hits" role="listbox" aria-label="Contacts">${list.map((h) => `<li><button type="button" role="option" class="evs-hit" data-action="event-contact-pick" data-id="${e(h.id)}">`
      + `<b>${e(h.name)}</b><small>${e([h.org, h.email].filter(Boolean).join(' · '))}</small></button></li>`).join('')}`
    + `<li><button type="button" class="evs-hit evs-hit--new" data-action="event-contact-new">${icon('plus', { size: 13 })}<span>Add “${e(t)}” as a new contact</span></button></li></ul>`;
}

function _files(vm) {
  if (vm.isNew) {
    return `<section class="evs-sec" aria-label="Files"><div class="evs-sec-h"><h3 class="evs-h3">Files</h3></div>`
      + `<div class="evs-well">${icon('upload', { size: 18 })}<b>${e(vm.draft.title ? `Drop files on ${vm.draft.title}` : 'Files for this event')}</b><span>A rider, flyer or booking email, once the event is added</span></div></section>`;
  }
  return filesCardSlot('event', vm.id, {}, { label: vm.draft.title || '', orgName: vm.orgName || '' });
}

function _menu(items) {
  if (!items.length) return '';
  return `<div class="evs-menu" role="menu">${items.map((m) => `${m.sep ? '<hr class="evs-menu-sep">' : ''}<button type="button" role="menuitem" class="evs-mi" data-action="${e(m.action)}"${m.id ? ` data-id="${e(m.id)}"` : ''}${m.disabled ? ' disabled aria-disabled="true"' : ''}>`
    + `<span class="evs-mi-i">${icon(m.icon || 'info', { size: 14 })}</span><span class="evs-mi-t"><b>${e(m.label)}</b>${m.meta ? `<small>${e(m.meta)}</small>` : ''}</span></button>`).join('')}</div>`;
}

function _banner(b) {
  if (!b) return '';
  return `<div class="evs-dban" role="note"><span class="evs-dban-n">2</span><span class="evs-dban-t"><b>${e(b.title)}</b><small>${icon(b.icon, { size: 12 })}${e(b.line)}</small></span><span class="x-sp"></span>`
    + `<button type="button" class="btn sm ghost" data-action="event-dupe-not">Not the same</button>`
    + `<button type="button" class="btn sm" data-action="event-dupe-compare">Compare${icon('chevron-right', { size: 13 })}</button></div>`;
}

function _head(model, { title, subtitle, back = '', tip = '', menu = false }) {
  const vm = model.vm;
  return `<header class="evs-head">${back ? `<button type="button" class="evs-back" data-action="event-sheet-back">${icon('chevron-left', { size: 14 })}<span>${e(back)}</span></button>` : ''}`
    + `<div class="evs-head-t"><h2 class="evs-title" id="evs-title">${e(title)}</h2>`
    + `${subtitle ? `<p class="evs-sub">${vm && vm.artist ? artistAvatar(vm.artist.name, 16) : ''}<span>${e(subtitle)}</span>${tip}</p>` : ''}</div><span class="x-sp"></span>`
    + (menu ? `<div class="evs-more"><button type="button" class="evs-icon" data-action="event-menu" aria-haspopup="menu" aria-expanded="${model.menuOpen ? 'true' : 'false'}" aria-label="More">${MORE}</button>${model.menuOpen ? _menu(model.menu) : ''}</div>` : '')
    + `<button type="button" class="evs-icon" data-action="event-sheet-close" aria-label="Close">${icon('close', { size: 16 })}</button></header>`;
}

function _foot(model) {
  const vm = model.vm;
  const tip = infoTip('Events, tasks and listings stay on this Mac. They are not sent to the other Macs.');
  const err = model.error ? `<p class="evs-err" role="alert">${e(model.error)}</p>` : '';
  const btns = vm.isNew
    ? `<button type="button" class="btn" data-action="event-sheet-close">Cancel</button><button type="button" class="btn primary evs-cta" data-action="event-save"${model.busy ? ' disabled' : ''}>Add event</button>`
    : `<button type="button" class="btn primary evs-cta" data-action="event-save"${model.busy ? ' disabled' : ''}>Done</button>`;
  return `<footer class="evs-foot"><span class="evs-local">${icon('eye', { size: 14 })}Only on this Mac${tip}</span>${err}<span class="x-sp"></span>${btns}</footer>`;
}

// ── the sheet ───────────────────────────────────────────────────────────────
/**
 * model = { vm (sheetVM), tasks (tasksVM), listings (listingsVM|null), menu, banner,
 *           around (aroundVM|null), numbers, aheadNumbers, artists, releases,
 *           typeOpen, adding, menuOpen, busy, error, dupe (dupeVM), back, es }
 * mode = 'sheet' | 'dupe' | 'loading' | 'error'
 */
export function renderEventSheet(model, { mode = 'sheet' } = {}) {
  const m = model || {};
  if (mode === 'loading' || mode === 'error') {
    const body = mode === 'loading'
      ? '<div class="evs-body evs-body--one" data-scroll-preserve="evs-load" aria-busy="true"><div class="evs-skel"></div><div class="evs-skel evs-skel--s"></div></div>'
      : `<div class="evs-body evs-body--one" data-scroll-preserve="evs-err"><p class="evs-err" role="alert">${e(m.error || 'This event could not be read.')}</p></div>`;
    return _wrap(`<header class="evs-head"><div class="evs-head-t"><h2 class="evs-title" id="evs-title">${e(m.title || 'Event')}</h2></div><span class="x-sp"></span>`
      + `<button type="button" class="evs-icon" data-action="event-sheet-close" aria-label="Close">${icon('close', { size: 16 })}</button></header>${body}`, 'evs-sheet--narrow');
  }
  if (mode === 'dupe') {
    const d = renderDupe(m.dupe, { busy: m.busy, error: m.error });
    return _wrap(_head({ vm: null }, { title: 'Same show twice?', subtitle: m.dupe ? m.dupe.subtitle : '', back: m.back || 'Back', tip: d.tip }) + d.body + d.foot, 'evs-sheet--dupe');
  }
  const vm = m.vm;
  const d = vm.draft;
  const artists = Array.isArray(m.artists) ? m.artists : [];
  const left = [];
  if (vm.locked) left.push(_summary(vm));
  if (vm.isNew || m.typeOpen) left.push(_types(vm, true), _counts(vm));
  left.push(vm.isNew
    ? `<div class="evs-row2">${_fld('Artist', _artistSel(vm, artists), { id: 'evs-artist', note: vm.artistNote })}`
      + `${_fld('Billed as', `${_in('billedAs', d.billedAs, { ph: 'Optional', id: 'evs-billed' })}`, { id: 'evs-billed', note: vm.billedNote })}</div>` : '');
  left.push(_fld('Title', _in('title', d.title, { ph: vm.isNew ? 'Frost and Feathers · Dublin' : '', max: 300, id: 'evs-titlein' }), { id: 'evs-titlein', note: vm.titleNote }));
  if (!vm.locked) left.push(_when(vm));
  if (vm.showVenue) {
    left.push(`<div class="evs-row2 evs-swap">${_fld('Venue', _in('venue', d.venue, { id: 'evs-venue' }), { id: 'evs-venue' })}${_fld('City', _in('city', d.city, { max: 120, id: 'evs-city' }), { id: 'evs-city' })}</div>`);
  } else {
    left.push(_release(vm, m.releases));
  }
  if (!vm.isNew) {
    left.push(`<div class="evs-row2">${_fld('Type', _types(vm, false))}${_fld('Artist', _artistSel(vm, artists), { id: 'evs-artist', note: vm.artistNote })}</div>`);
    if (!m.typeOpen) left.push(_counts(vm));
  }
  if (vm.showVenue) left.push(_contact(vm, m.es || {}));
  left.push(_fld('Notes', `<textarea class="evs-in evs-ta" id="evs-notes" data-action="event-field" data-field="notes" maxlength="4000" rows="3" placeholder="${vm.isNew ? 'Set length, load-in, parking…' : ''}">${e(d.notes || '')}</textarea>`, { id: 'evs-notes', note: vm.notesNote }));
  if (!vm.isNew) left.push(_files(vm));
  const right = [tasksBlock(m.tasks, { adding: m.adding, isNew: vm.isNew })];
  if (vm.showListings && m.listings) right.push(listingsBlock(m.listings));
  if (vm.isNew) right.push(_files(vm));
  const ctx = m.around ? aroundColumn(m.around, { numbers: m.numbers, ahead: m.aheadNumbers, orgName: vm.orgName }) : '';
  const body = `<div class="evs-body${ctx ? ' has-ctx' : ''}" data-scroll-preserve="evs-body"><div class="evs-col evs-col--main" data-scroll-preserve="evs-main">${left.join('')}</div>`
    + `<div class="evs-col evs-col--side" data-scroll-preserve="evs-side">${right.join('')}</div>${ctx}</div>`;
  return _wrap(_head(m, { title: vm.heading, subtitle: vm.subtitle, back: m.back || '', menu: !vm.isNew }) + _banner(m.banner) + body + _foot(m), '');
}

function _wrap(inner, cls) {
  return `<div class="evs-overlay" data-event-sheet><div class="evs-backdrop" data-action="event-sheet-close" aria-hidden="true"></div>`
    + `<div class="evs-sheet${cls ? ` ${cls}` : ''}" role="dialog" aria-modal="true" aria-labelledby="evs-title" tabindex="-1">${inner}</div></div>`;
}
