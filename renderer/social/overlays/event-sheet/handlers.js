// overlays/event-sheet/handlers.js — the event sheet's reads and delegated
// actions (UI-17-BUILD-PLAN §2 U6). ctx === the shared app state.
//
// The sheet lives on `state.eventSheet` (set by whoever opens it: the
// Calendar's event-new / event-open, Today's Next up, a chart marker):
//   { mode: 'new'|'existing', id?, day?, tab?: 'dupe'|'files'|'tasks'|null, edit? }
// This module adds its own working fields to that same object (status, data,
// draft, view, picks, added, …). A new object = a new sheet, so an opener never
// has to know them.
//
// Reads (window.api.v2; nothing throws across IPC): events.get, tasks.forEvent,
// tasks.templates, calendar.listingPages, events.pendingDuplicates,
// calendar.load (±7 days, the Around column), the follower series through the
// Calendar's readTrend (existing trendsHub read; no new collection),
// discography.load (the release picker), events.contacts.
// Writes: events.create/update/hide/restore/cancel/uncancel/merge/unmerge/
// keepBoth/undoKeepBoth/setListing/contactUpsert/link/unlink,
// tasks.applyTemplates/setMeta, journal.create/update/delete (kind 'task').
// Events, tasks and listings are LOCAL_ONLY: every write is allowed on a reader.
import { registerActions } from '../../core/events.js';
import { showToast, confirmModal } from '../../core/toast.js';
import { focusFirstIn, installDialogFocusTrap } from '../../components/dialog-focus.js';
import { readTrend } from '../../screens/event-calendar/handlers.js';
import {
  newDraft, draftFromEvent, draftPayload, draftProblem, isLocked, pairFor, dupeVM, errorCopy, addDays, isDay, shortDay,
} from '../../adapters/event-sheet-adapter.js';
import { contactHitsHtml } from './view.js';

function _api() { return (globalThis.window && globalThis.window.api) || null; }
function _v2() { const a = _api(); return a && a.v2 ? a.v2 : null; }
function _has(ns, fn) { const v = _v2(); return !!(v && v[ns] && typeof v[ns][fn] === 'function'); }
function _call(ns, fn, ...args) {
  if (!_has(ns, fn)) return Promise.resolve(null);
  return Promise.resolve().then(() => _v2()[ns][fn](...args)).catch(() => null);
}
const FILE_TYPE_NAME = { rider: 'Rider', email: 'Email', contract: 'Contract', flyer: 'Flyer', logo: 'Logo', bio: 'Bio', cover: 'Cover', photo: 'Photo', press: 'Press', one_sheet: 'One-sheet', other: 'Other' };
const _ok = (r) => !!r && typeof r === 'object' && r.ok !== false && !r.error;
function _artists(ctx) { return ctx.workspace && Array.isArray(ctx.workspace.artists) ? ctx.workspace.artists : []; }
function _repaint(ctx) { return typeof ctx._render === 'function' ? ctx._render() : undefined; }
function _today() {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (isDay(p)) return p;
  } catch (_) { /* fall through */ }
  return new Date().toISOString().slice(0, 10);
}
/** Refresh what is behind the sheet (the Calendar re-reads its range). */
function _refreshBehind(ctx) {
  if (ctx.route === 'event-calendar' && typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return _repaint(ctx);
}
const _live = (ctx, es) => ctx.eventSheet === es;
const click = (fn) => (t, ctx, type, ev) => (type && type !== 'click' ? undefined : fn(t, ctx, ev));
const change = (fn) => (t, ctx, type, ev) => (type && type !== 'change' ? undefined : fn(t, ctx, ev));

// ── reads ───────────────────────────────────────────────────────────────────
function _scope(type) { return type === 'show' ? 'show' : type === 'release_milestone' ? 'milestone' : null; }

async function _loadTemplates(ctx, es) {
  const d = es.draft;
  const scope = d ? _scope(d.type) : null;
  if (!scope) { es.data.templates = []; return; }
  const rel = scope === 'milestone' && d.releaseId ? (es.data.releases || []).find((r) => r.id === d.releaseId) : null;
  const args = es.mode === 'new'
    ? { scope, eventDay: isDay(d.day) ? d.day : undefined, releaseDay: rel && rel.day ? rel.day : undefined }
    : { scope, eventId: es.eventId };
  const r = await _call('tasks', 'templates', args);
  if (_live(ctx, es)) es.data.templates = Array.isArray(r) ? r : [];
}
async function _loadTasks(ctx, es) {
  if (!es.eventId) return;
  const r = await _call('tasks', 'forEvent', { eventId: es.eventId });
  if (_live(ctx, es)) es.data.tasks = r && Array.isArray(r.tasks) ? r.tasks : [];
}
async function _loadReleases(ctx, es) {
  const d = es.draft;
  es.data.releases = undefined;
  if (!d || d.type !== 'release_milestone' || !d.accountId) return;
  const r = await _call('discography', 'load', d.accountId);
  const list = r && Array.isArray(r.releases) ? r.releases : [];
  if (!_live(ctx, es)) return;
  es.data.releases = list.filter((x) => x && x.id).map((x) => {
    const day = String(x.releaseDate || x.release_date || x.date || '').slice(0, 10);
    return { id: String(x.id), title: String(x.title || x.name || 'Untitled'), day: isDay(day) ? day : null, dayLabel: isDay(day) ? shortDay(day) : '' };
  }).slice(0, 200);
}
async function _loadAround(ctx, es) {
  const day = es.draft && isDay(es.draft.day) ? es.draft.day : null;
  if (!day) return;
  const [raw] = await Promise.all([_call('calendar', 'load', { from: addDays(day, -7), to: addDays(day, 7) })]);
  if (!_live(ctx, es)) return;
  es.data.around = raw && raw.available !== false ? raw : null;
  const aid = es.draft.accountId;
  if (aid) {
    es.data.trend = undefined;
    readTrend(aid, addDays(day, -7), addDays(day, 7)).then((t) => {
      if (!_live(ctx, es)) return;
      es.data.trend = t || false;
      _repaint(ctx);
    });
  } else es.data.trend = false;
}
async function _loadEvent(ctx, es) {
  const r = await _call('events', 'get', { id: es.id });
  if (!_live(ctx, es)) return false;
  if (!r || r.ok === false || !r.event) {
    es.status = 'error';
    es.error = r && r.code === 'E_NOT_FOUND' ? 'This event is no longer here.' : (r && r.available === false ? 'Events are not set up on this Mac yet.' : errorCopy(r, 'This event could not be read.'));
    return false;
  }
  es.data.event = r.event;
  es.eventId = r.event.groupId || r.event.id;
  return true;
}

/** Start (or restart) a sheet's reads. Called lazily from the overlay render. */
export async function loadSheet(ctx, es) {
  if (!es || es.status) return;
  es.status = 'loading';
  es.data = es.data || {};
  es.added = es.added || {};
  es.picks = es.picks || {};
  es.stack = Array.isArray(es.stack) ? es.stack : [];
  installDialogFocusTrap('.evs-sheet');
  const today = _today();
  if (es.mode === 'new') {
    const artists = _artists(ctx);
    const aid = artists.some((a) => a.id === ctx.activeArtistId) ? ctx.activeArtistId : (artists[0] ? artists[0].id : null);
    es.draft = newDraft({ day: isDay(es.day) ? es.day : today, accountId: aid });
  } else {
    const ok = await _loadEvent(ctx, es);
    if (!ok) { _repaint(ctx); return; }
    es.draft = draftFromEvent(es.data.event);
  }
  const day = es.draft.day || today;
  await Promise.all([
    _loadTemplates(ctx, es),
    _loadTasks(ctx, es),
    _call('calendar', 'listingPages').then((p) => { if (_live(ctx, es)) es.data.pages = p && p.ok !== false ? p : null; }),
    es.mode === 'new' ? null : _call('events', 'pendingDuplicates', { from: addDays(day, -2), to: addDays(day, 2) })
      .then((p) => { if (_live(ctx, es)) es.data.pairs = p && Array.isArray(p.pairs) ? p.pairs : []; }),
    _loadReleases(ctx, es),
    _loadAround(ctx, es),
  ]);
  if (!_live(ctx, es)) return;
  es.status = 'ready';
  if (es.tab === 'dupe' && pairFor(es.data.pairs, es.data.event)) await _openDupe(ctx, es, { paint: false });
  _repaint(ctx);
  focusFirstIn('.evs-sheet', es.mode === 'new' ? '#evs-titlein' : '.evs-cta');
}

async function _reloadEvent(ctx, es) {
  if (!es.id) return;
  const ok = await _loadEvent(ctx, es);
  if (!ok || !_live(ctx, es)) { _repaint(ctx); return; }
  // Keep what he typed; refresh what the row now says.
  if (!es.dirty) es.draft = draftFromEvent(es.data.event);
  await Promise.all([_loadTasks(ctx, es), _loadTemplates(ctx, es)]);
  _repaint(ctx);
}

// ── open / close ────────────────────────────────────────────────────────────
export function closeSheet(ctx) {
  const es = ctx.eventSheet;
  if (!es) return undefined;
  ctx.eventSheet = null;
  if (es.changed) return _refreshBehind(ctx);
  return _repaint(ctx);
}

/** Open an event's sheet from anywhere (Today, a chart marker). */
export function openEventSheet(ctx, { id = null, day = null, mode = null, tab = null } = {}) {
  ctx.eventSheet = { mode: mode || (id ? 'existing' : 'new'), id, day, tab };
  return _repaint(ctx);
}

// ── the duplicate check ─────────────────────────────────────────────────────
async function _openDupe(ctx, es, { paint = true } = {}) {
  const pair = pairFor(es.data.pairs, es.data.event);
  if (!pair) return;
  es.view = 'dupe';
  es.error = '';
  es.dupeExtras = null;
  if (paint) _repaint(ctx);
  const a = pair.mine;
  const b = pair.other;
  const keep = b.source === 'google' && a.source !== 'google' ? b : a;
  const drop = keep === a ? b : a;
  const idOf = (v) => v.groupId || v.id;
  const [fk, fd, tk, td, gk, gd] = await Promise.all([
    _call('files', 'card', { owner: 'event', id: idOf(keep) }), _call('files', 'card', { owner: 'event', id: idOf(drop) }),
    _call('tasks', 'forEvent', { eventId: idOf(keep) }), _call('tasks', 'forEvent', { eventId: idOf(drop) }),
    _call('events', 'get', { id: idOf(keep) }), _call('events', 'get', { id: idOf(drop) }),
  ]);
  if (!_live(ctx, es)) return;
  const n = (c) => (c && c.ok !== false && Number.isInteger(c.count) ? c.count : null);
  const t = (r) => (r && Array.isArray(r.tasks) ? r.tasks.length : null);
  const cs = (g) => (g && g.event && Array.isArray(g.event.contacts) ? g.event.contacts : []);
  const names = fd && fd.byType && typeof fd.byType === 'object' ? Object.keys(fd.byType).slice(0, 3).map((k) => FILE_TYPE_NAME[k] || 'Other').join(', ') : '';
  const prov = gk && gk.event && gk.event.provider ? gk.event.provider : (gd && gd.event && gd.event.provider ? gd.event.provider : null);
  es.dupeExtras = {
    files: { keep: n(fk), drop: n(fd), names }, tasks: { keep: t(tk), drop: t(td) },
    contacts: { keep: cs(gk), drop: cs(gd) }, providerName: prov && prov.calendarName ? prov.calendarName : '',
  };
  if (paint) _repaint(ctx);
}

async function _keepBoth(ctx, es) {
  const pair = pairFor(es.data.pairs, es.data.event);
  if (!pair) return undefined;
  const aId = pair.mine.groupId || pair.mine.id;
  const bId = pair.other.groupId || pair.other.id;
  es.busy = true;
  _repaint(ctx);
  const r = await _call('events', 'keepBoth', { aId, bId });
  es.busy = false;
  if (!_ok(r)) { es.error = errorCopy(r, 'That did not save.'); return _repaint(ctx); }
  es.changed = true;
  es.data.pairs = (es.data.pairs || []).filter((p) => p !== pair && !(p.a && p.b && [p.a.groupId || p.a.id, p.b.groupId || p.b.id].sort().join('|') === [aId, bId].sort().join('|')));
  es.view = 'sheet';
  showToast('success', 'Kept as two events', {
    action: { label: 'Undo', onClick: () => { _call('events', 'undoKeepBoth', { aId, bId }).then(() => _refreshBehind(ctx)); } },
  });
  return _refreshBehind(ctx);
}

// ── save ────────────────────────────────────────────────────────────────────
async function _saveContact(ctx, es, eventId) {
  const d = es.draft;
  const ev = es.data.event;
  const had = ev && Array.isArray(ev.contacts) ? ev.contacts.map((c) => c.id) : [];
  let contactId = d.contact && d.contact.id ? d.contact.id : null;
  if (d.contact && !contactId) {
    const raw = String(d.contact.name || '').trim();
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
    const r = await _call('events', 'contactUpsert', isEmail ? { name: raw.split('@')[0], email: raw } : { name: raw });
    if (_ok(r) && r.contact) contactId = r.contact.id;
  }
  for (const old of had) if (old !== contactId) await _call('events', 'unlink', { eventId, targetType: 'contact', targetId: old });
  if (contactId && !had.includes(contactId)) await _call('events', 'link', { eventId, targetType: 'contact', targetId: contactId });
}

async function _save(ctx, es) {
  const d = es.draft;
  const locked = isLocked(es.data.event);
  const problem = draftProblem(d, { locked });
  if (problem) { es.error = problem; return _repaint(ctx); }
  es.busy = true;
  es.error = '';
  _repaint(ctx);
  if (es.mode === 'new') {
    const r = await _call('events', 'create', draftPayload(d));
    if (!_live(ctx, es)) return undefined;
    if (!_ok(r) || !r.event) { es.busy = false; es.error = errorCopy(r, 'The event was not added.'); return _repaint(ctx); }
    const id = r.event.groupId || r.event.id;
    if (d.picked.length && d.accountId) await _call('tasks', 'applyTemplates', { eventId: id, templateIds: d.picked.slice(0, 50) });
    for (const [site, on] of Object.entries(d.listings || {})) if (on) await _call('events', 'setListing', { eventId: id, site, done: true });
    if (d.contact) await _saveContact(ctx, es, id);
    ctx.eventSheet = null;
    showToast('success', `Added ${d.title.trim()}`);
    return _refreshBehind(ctx);
  }
  if (es.dirty) {
    const r = await _call('events', 'update', { id: es.eventId, ...draftPayload(d, { locked }) });
    if (!_live(ctx, es)) return undefined;
    if (!_ok(r)) { es.busy = false; es.error = errorCopy(r); return _repaint(ctx); }
    es.changed = true;
  }
  if (es.contactDirty) { await _saveContact(ctx, es, es.eventId); es.changed = true; }
  es.busy = false;
  return closeSheet(ctx);
}

// ── tasks ───────────────────────────────────────────────────────────────────
function _accountFor(es) { return (es.data.event && es.data.event.accountId) || es.draft.accountId || null; }

async function _suggest(ctx, es, tplId) {
  const d = es.draft;
  if (!d.accountId) { showToast('warn', 'Pick the artist for this event first'); return undefined; }
  if (es.mode === 'new') {
    if (!d.picked.includes(tplId)) d.picked = d.picked.concat(tplId);
    return _repaint(ctx);
  }
  const r = await _call('tasks', 'applyTemplates', { eventId: es.eventId, templateIds: [tplId] });
  if (!_live(ctx, es)) return undefined;
  if (!_ok(r)) { showToast('warn', errorCopy(r, 'The task was not added.')); return undefined; }
  const created = Array.isArray(r.created) ? r.created : [];
  es.added = { ...es.added, [tplId]: created[0] || null };
  es.changed = true;
  await _loadTasks(ctx, es);
  return _repaint(ctx);
}

async function _undoSuggest(ctx, es, tplId) {
  const d = es.draft;
  if (es.mode === 'new') { d.picked = d.picked.filter((x) => x !== tplId); return _repaint(ctx); }
  const noteId = es.added[tplId];
  if (noteId) {
    const r = await _call('journal', 'delete', _accountFor(es), noteId);
    if (r && r.error) { showToast('warn', String(r.error)); return undefined; }
  }
  const next = { ...es.added };
  delete next[tplId];
  es.added = next;
  await Promise.all([_loadTasks(ctx, es), _loadTemplates(ctx, es)]);
  return _repaint(ctx);
}

async function _addTask(ctx, es, t) {
  const box = t && t.closest ? t.closest('.evs-addtask') : null;
  const body = box ? String((box.querySelector('[name="body"]') || {}).value || '').trim() : '';
  const due = box ? String((box.querySelector('[name="due"]') || {}).value || '') : '';
  const aid = _accountFor(es);
  if (!body) return undefined;
  if (!aid) { showToast('warn', 'Pick the artist for this event first'); return undefined; }
  const r = await _call('journal', 'create', aid, { kind: 'task', body, due: isDay(due) ? due : null });
  const noteId = r && r.note ? r.note.id : null;
  if (!noteId) { showToast('warn', r && r.error ? String(r.error) : 'The task was not added.'); return undefined; }
  const m = await _call('tasks', 'setMeta', { noteId, eventId: es.eventId });
  if (!_ok(m)) showToast('warn', errorCopy(m, 'The task was added to Journal but not tied to this event.'));
  es.adding = false;
  es.changed = true;
  await _loadTasks(ctx, es);
  return _repaint(ctx);
}

// ── actions ─────────────────────────────────────────────────────────────────
const _es = (ctx) => (ctx.eventSheet && ctx.eventSheet.status === 'ready' ? ctx.eventSheet : null);
const REPAINT_FIELDS = new Set(['accountId', 'day', 'time', 'tz', 'releaseId']);
let _contactTimer = null;

export const actions = {
  'event-sheet-close': click((_t, ctx) => closeSheet(ctx)),
  'event-sheet-back': click((_t, ctx) => {
    const es = ctx.eventSheet;
    if (!es) return undefined;
    if (es.view === 'dupe') { es.view = 'sheet'; es.error = ''; return _repaint(ctx); }
    const prev = Array.isArray(es.stack) ? es.stack[es.stack.length - 1] : null;
    if (!prev) return closeSheet(ctx);
    ctx.eventSheet = { mode: 'existing', id: prev.id, stack: es.stack.slice(0, -1), changed: es.changed };
    return _repaint(ctx);
  }),
  // Push another event's sheet (Around list / strip): a back chevron returns.
  'event-sheet-push': click((t, ctx) => {
    const es = ctx.eventSheet;
    const id = t && t.dataset ? String(t.dataset.id || '') : '';
    if (!es || !id) return undefined;
    const title = es.draft && es.draft.title ? es.draft.title : 'Back';
    const stack = (Array.isArray(es.stack) ? es.stack : []).concat(es.mode === 'new' ? [] : [{ id: es.id, title }]).slice(-6);
    ctx.eventSheet = { mode: 'existing', id, stack, changed: es.changed };
    return _repaint(ctx);
  }),
  'event-field': (t, ctx, type) => {
    const es = _es(ctx);
    const f = t && t.dataset ? t.dataset.field : '';
    if (!es || !f || !Object.hasOwn(es.draft, f)) return undefined;
    let v = String(t.value == null ? '' : t.value);
    if (f === 'accountId' || f === 'releaseId') v = v || null;
    // 'input' already stored the value; its 'change' still repaints the parts that follow it.
    if (es.draft[f] !== v) {
      es.draft[f] = v;
      es.dirty = true;
      if (f === 'time') es.draft.allDay = !v;
    }
    if (type !== 'change' || !REPAINT_FIELDS.has(f)) return undefined;
    if (f === 'accountId') {
      Promise.all([_loadReleases(ctx, es), _loadAround(ctx, es), es.mode === 'new' ? _loadTemplates(ctx, es) : null]).then(() => { if (_live(ctx, es)) _repaint(ctx); });
    }
    if (f === 'day' && es.mode === 'new') {
      Promise.all([_loadTemplates(ctx, es), _loadAround(ctx, es)]).then(() => { if (_live(ctx, es)) _repaint(ctx); });
    }
    if (f === 'releaseId') {
      const rel = (es.data.releases || []).find((r) => r.id === v);
      if (rel && rel.day && ['out'].includes(es.draft.milestone) && !es.draft.title) es.draft.title = `${rel.title} out`;
      if (rel && rel.day && es.draft.milestone === 'out' && !isLocked(es.data.event)) es.draft.day = rel.day;
      if (es.mode === 'new') {
        es.draft.picked = [];
        _loadTemplates(ctx, es).then(() => { if (_live(ctx, es)) _repaint(ctx); });
      }
    }
    return _repaint(ctx);
  },
  'event-type': click((t, ctx) => {
    const es = _es(ctx);
    const v = t && t.dataset ? t.dataset.type : '';
    if (!es || !v) return undefined;
    es.draft.type = v;
    es.typeOpen = false;
    es.dirty = true;
    if (es.mode === 'new') es.draft.picked = [];
    if (v === 'release_milestone' && es.mode === 'new') { es.draft.allDay = true; }
    Promise.all([_loadTemplates(ctx, es), _loadReleases(ctx, es)]).then(() => { if (_live(ctx, es)) _repaint(ctx); });
    return _repaint(ctx);
  }),
  'event-type-open': click((_t, ctx) => { const es = _es(ctx); if (!es) return undefined; es.typeOpen = true; return _repaint(ctx); }),
  'event-count': click((_t, ctx) => {
    const es = _es(ctx);
    if (!es || isLocked(es.data.event)) return undefined;
    es.draft.counts = !es.draft.counts;
    es.dirty = true;
    return _repaint(ctx);
  }),
  'event-milestone': click((t, ctx) => {
    const es = _es(ctx);
    if (!es) return undefined;
    es.draft.milestone = t.dataset.milestone || 'out';
    es.dirty = true;
    return _repaint(ctx);
  }),
  'event-task-suggest': click((t, ctx) => { const es = _es(ctx); return es ? _suggest(ctx, es, String(t.dataset.templateId || '')) : undefined; }),
  'event-task-undo': click((t, ctx) => { const es = _es(ctx); return es ? _undoSuggest(ctx, es, String(t.dataset.templateId || '')) : undefined; }),
  'event-task-done': change(async (t, ctx) => {
    const es = _es(ctx);
    const id = t.dataset.noteId;
    if (!es || !id) return undefined;
    const r = await _call('journal', 'update', _accountFor(es), id, { done: !!t.checked });
    if (r && r.error) showToast('warn', String(r.error));
    es.changed = true;
    await _loadTasks(ctx, es);
    return _repaint(ctx);
  }),
  'event-task-due': change(async (t, ctx) => {
    const es = _es(ctx);
    const id = t.dataset.noteId;
    if (!es || !id || !isDay(t.value)) return undefined;
    const r = await _call('journal', 'update', _accountFor(es), id, { due: t.value });
    if (r && r.error) showToast('warn', String(r.error));
    es.changed = true;
    await _loadTasks(ctx, es);
    return _repaint(ctx);
  }),
  'event-task-add-open': click((_t, ctx) => { const es = _es(ctx); if (!es) return undefined; es.adding = true; const r = _repaint(ctx); focusFirstIn('.evs-addtask'); return r; }),
  'event-task-add-cancel': click((_t, ctx) => { const es = _es(ctx); if (!es) return undefined; es.adding = false; return _repaint(ctx); }),
  'event-task-add': click((t, ctx) => { const es = _es(ctx); return es ? _addTask(ctx, es, t) : undefined; }),
  'event-listing': change(async (t, ctx) => {
    const es = _es(ctx);
    const site = t.dataset.site;
    if (!es || !site) return undefined;
    if (es.mode === 'new') { es.draft.listings = { ...es.draft.listings, [site]: !!t.checked }; return _repaint(ctx); }
    const r = await _call('events', 'setListing', { eventId: es.eventId, site, done: !!t.checked });
    if (!_ok(r)) showToast('warn', errorCopy(r));
    es.changed = true;
    return _reloadEvent(ctx, es);
  }),
  'event-listing-open': click((t) => {
    const url = String(t.dataset.url || '');
    const a = _api();
    if (/^https:\/\//.test(url) && a && a.shell && a.shell.openExternal) a.shell.openExternal(url).catch(() => {});
  }),
  'event-listing-pages': click((_t, ctx) => {
    ctx.eventSheet = null;
    ctx.settingsSectionId = 'calendars';
    if (typeof ctx._navigate === 'function') return ctx._navigate('settings', { section: 'calendars' });
    return _repaint(ctx);
  }),
  'event-contact-q': (t, ctx, type) => {
    const es = _es(ctx);
    if (!es || (type && type !== 'input')) return undefined;
    const q = String(t.value || '');
    es.draft.contactQuery = q;
    clearTimeout(_contactTimer);
    const slot = t.closest ? t.closest('.evs-combo') : null;
    const draw = () => { const s = slot && slot.querySelector('.evs-hits-slot'); if (s) s.innerHTML = contactHitsHtml(es.draft.contactQuery, es.contactHits); };
    if (!q.trim()) { es.contactHits = []; draw(); return undefined; }
    _contactTimer = setTimeout(() => {
      _call('events', 'contacts', { q: q.trim().slice(0, 200), limit: 5 }).then((r) => {
        if (!_live(ctx, es) || es.draft.contactQuery !== q) return;
        es.contactHits = r && Array.isArray(r.contacts) ? r.contacts : [];
        draw();
      });
    }, 140);
    draw();
    return undefined;
  },
  'event-contact-pick': click((t, ctx) => {
    const es = _es(ctx);
    const h = es && Array.isArray(es.contactHits) ? es.contactHits.find((x) => x.id === t.dataset.id) : null;
    if (!h) return undefined;
    es.draft.contact = { id: h.id, name: h.name, email: h.email || '', org: h.org || '' };
    es.draft.contactQuery = '';
    es.contactDirty = true;
    return _repaint(ctx);
  }),
  'event-contact-new': click((_t, ctx) => {
    const es = _es(ctx);
    const q = es ? String(es.draft.contactQuery || '').trim() : '';
    if (!q) return undefined;
    es.draft.contact = { id: null, name: q, email: /@/.test(q) ? q : '', org: '' };
    es.draft.contactQuery = '';
    es.contactDirty = true;
    return _repaint(ctx);
  }),
  'event-contact-clear': click((_t, ctx) => { const es = _es(ctx); if (!es) return undefined; es.draft.contact = null; es.contactDirty = true; return _repaint(ctx); }),
  'event-contact-mail': click((t) => {
    const email = String(t.dataset.email || '');
    const a = _api();
    if (/^[^\s@]+@[^\s@]+$/.test(email) && a && a.shell && a.shell.openMail) a.shell.openMail(`mailto:${encodeURIComponent(email).replace('%40', '@')}`).catch(() => {});
  }),
  'event-menu': click((_t, ctx) => { const es = _es(ctx); if (!es) return undefined; es.menuOpen = !es.menuOpen; return _repaint(ctx); }),
  'event-open-google': click((_t, ctx) => {
    const es = _es(ctx);
    const ev = es && es.data.event;
    const p = ev && (ev.provider || (Array.isArray(ev.providers) ? ev.providers[0] : null));
    const a = _api();
    if (es) es.menuOpen = false;
    if (p && /^https:\/\//.test(String(p.htmlLink || '')) && a && a.shell && a.shell.openExternal) a.shell.openExternal(p.htmlLink).catch(() => {});
    return _repaint(ctx);
  }),
  'event-hide': click(async (_t, ctx) => {
    const es = _es(ctx);
    if (!es) return undefined;
    const id = es.eventId;
    const r = await _call('events', 'hide', { id });
    if (!_ok(r)) { es.menuOpen = false; es.error = errorCopy(r); return _repaint(ctx); }
    ctx.eventSheet = null;
    showToast('success', 'Hidden in the app', { action: { label: 'Undo', onClick: () => { _call('events', 'restore', { id }).then(() => _refreshBehind(ctx)); } } });
    return _refreshBehind(ctx);
  }),
  'event-unmerge': click(async (t, ctx) => {
    const es = _es(ctx);
    const dropId = String(t.dataset.id || '');
    if (!es || !dropId) return undefined;
    es.menuOpen = false;
    _repaint(ctx);
    const yes = await confirmModal({ title: 'Split back into two?', message: 'The merged copy becomes its own event again, with its own notes, files and tasks.', confirmLabel: 'Split off' });
    if (!yes || !_live(ctx, es)) return undefined;
    const r = await _call('events', 'unmerge', { dropId });
    if (!_ok(r)) {
      const members = es.data.event && Array.isArray(es.data.event.members) ? es.data.event.members : [];
      const first = r && r.undoFirst ? members.find((m) => m.id === r.undoFirst) : null;
      es.error = errorCopy({ ...(r || {}), undoFirstTitle: first ? `“${first.title}”` : '' });
      return _repaint(ctx);
    }
    es.changed = true;
    showToast('success', 'Split into two events');
    return _reloadEvent(ctx, es);
  }),
  'event-cancel': click(async (_t, ctx) => {
    const es = _es(ctx);
    if (!es) return undefined;
    es.menuOpen = false;
    const r = await _call('events', 'cancel', { id: es.eventId });
    if (!_ok(r)) { es.error = errorCopy(r); return _repaint(ctx); }
    es.changed = true;
    return _reloadEvent(ctx, es);
  }),
  'event-uncancel': click(async (_t, ctx) => {
    const es = _es(ctx);
    if (!es) return undefined;
    es.menuOpen = false;
    const r = await _call('events', 'uncancel', { id: es.eventId });
    if (!_ok(r)) { es.error = errorCopy(r); return _repaint(ctx); }
    es.changed = true;
    return _reloadEvent(ctx, es);
  }),
  'event-save': click((_t, ctx) => { const es = _es(ctx); return es && !es.busy ? _save(ctx, es) : undefined; }),
  'event-dupe-compare': click((_t, ctx) => { const es = _es(ctx); return es ? _openDupe(ctx, es) : undefined; }),
  'event-dupe-pick': change((t, ctx) => {
    const es = _es(ctx);
    if (!es || !t.dataset.field) return undefined;
    es.picks = { ...es.picks, [t.dataset.field]: t.dataset.side === 'drop' ? 'drop' : 'keep' };
    return _repaint(ctx);
  }),
  'event-dupe-later': click((_t, ctx) => { const es = _es(ctx); if (!es) return undefined; es.view = 'sheet'; es.error = ''; return _repaint(ctx); }),
  'event-dupe-not': click((_t, ctx) => { const es = _es(ctx); return es ? _keepBoth(ctx, es) : undefined; }),
  'event-dupe-keep': click((_t, ctx) => { const es = _es(ctx); return es ? _keepBoth(ctx, es) : undefined; }),
  'event-dupe-merge': click(async (_t, ctx) => {
    const es = _es(ctx);
    if (!es || es.busy) return undefined;
    const vm = dupeVM(pairFor(es.data.pairs, es.data.event), { picks: es.picks, extras: es.dupeExtras || {} });
    if (!vm) return undefined;
    const { keepId, dropId } = vm;
    es.busy = true;
    _repaint(ctx);
    const r = await _call('events', 'merge', { keepId, dropId, picks: vm.picks });
    if (!_live(ctx, es)) return undefined;
    es.busy = false;
    if (!_ok(r)) { es.error = errorCopy(r, 'The two were not merged.'); return _repaint(ctx); }
    // Reopen as the kept event; the toast's Undo splits it back (10 s).
    ctx.eventSheet = { mode: 'existing', id: r.keepId || keepId, changed: true };
    showToast('success', 'Merged into one', {
      duration: 10000,
      action: { label: 'Undo', onClick: () => { _call('events', 'unmerge', { dropId }).then((u) => { if (!_ok(u)) showToast('warn', errorCopy(u)); if (ctx.eventSheet) ctx.eventSheet = { mode: 'existing', id: keepId, changed: true }; _refreshBehind(ctx); }); } },
    });
    return _refreshBehind(ctx);
  }),
};

/** Esc: the menu first, then the merge sheet, then the sheet. */
let _keysBound = false;
export function bindSheetKeys(getState) {
  if (_keysBound || typeof document === 'undefined' || !document.addEventListener) return;
  _keysBound = true;
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const ctx = getState();
    const es = ctx && ctx.eventSheet;
    if (!es || !document.querySelector('.evs-sheet')) return;
    // A confirm (or the artist tools' keep sheet) in the confirm slot owns
    // this Escape: the focus stack closes it. Since 1.9 Task 10 the confirm
    // is the kit modal, so the slot's backdrop is what both still share.
    // A backdrop on its way out (is-out) has given up the key, as in app.js.
    if (document.querySelector('#sa-confirm-root .sa-confirm-backdrop:not(.is-out)')) return;
    ev.stopPropagation();
    if (es.menuOpen) { es.menuOpen = false; _repaint(ctx); return; }
    if (es.view === 'dupe') { es.view = 'sheet'; _repaint(ctx); return; }
    closeSheet(ctx);
  }, true);
}

registerActions(actions);
