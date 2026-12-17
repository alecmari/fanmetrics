// screens/today/widgets/desk-next.js — 1.9 Plan D, Today Task 10: Next up
// (template `desk-next`).
//
// Up to three upcoming calendar items for the board's artist, each a K19 date
// block, the name the owner typed (a quote) and one line under it. The show
// echo (the next show's standing line, adapters/today-next-adapter.js) rides
// on its own show's row: its text as given takes that row's second line and
// the held-here words follow in mono. When the echoed show is not among the
// three it takes the third slot and the head says "Calendar · 1 more ›". No
// echo answer draws no echo line. Nothing coming up is one line and one
// action to Calendar; a failed calendar read is the broken banner in words.
//
// The tile reads the calendar and the echo in its own load(); both are local
// reads on existing channels. Nothing here starts a capture, a sync or a
// network read; every action only navigates.

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { escapeHtml } from '../../../lib.js';
import { centralToday, monthLong } from '../../../adapters/event-calendar-adapter.js';
import { loadNextUp, NEXT_CARD_ID } from '../../../adapters/today-next-adapter.js';
import { deskContext, setDeskSourceCard } from '../desk-context.js';
import { activeWorkspaceId, activeWorkspaceName, workspaces } from '../workspace.js';

export const NEXT_ID = 'desk-next';
// Says how far the read looked (I-N1): the end of next month.
const emptyLine = (through) => (through ? 'Nothing on the calendar through ' + monthLong(through) + '.' : 'Nothing coming up on the calendar.');
const BROKEN = 'Couldn’t read the calendar.';

// Live look: the calendar's route is the sidebar's (`event-calendar`); `calendar`
// is a rehomed alias that opens Content.
const calendarAction = (label) => ({ label, action: 'route', dataAttrs: { route: 'event-calendar' } });

function subLine(r) {
  const parts = [r.kindLabel, r.whenCT, r.city].filter((x) => x && String(x).trim());
  if (r.hold) parts.push('Hold');
  return parts.join(' · ');
}

// Live look 2: the echo's sentence opens with "<name>, <day>" (the read
// model's own words). Beside the row's date tile and its quoted title that
// says the event twice, so that opening is left off when it is the row's own
// title (a city name is kept, without the day). What is left is the standing.
export function echoRest(text, title) {
  const parts = String(text || '').split(' · ');
  const first = parts[0] || '';
  const comma = first.lastIndexOf(', ');
  const name = comma > 0 ? first.slice(0, comma) : first;
  const rest = parts.slice(1);
  if (comma > 0 && name.trim() === String(title || '').trim()) return rest.join(' · ');
  if (comma > 0) return [name].concat(rest).join(' · ');
  return parts.join(' · ');
}

function rowHTML(r, echo, i) {
  const rest = r.echo && echo ? echoRest(echo.text, r.title) : '';
  const second = r.echo && echo
    ? (rest ? '<span class="dk-next__echo">' + escapeHtml(rest) + '</span>'
      : (subLine(r) ? '<span class="dk-next__sub">' + escapeHtml(subLine(r)) + '</span>' : ''))
      + (echo.heldText ? '<span class="dk-next__held mono">' + escapeHtml(echo.heldText) + '</span>' : '')
      + (echo.card ? '<span class="dk-next__src">' + kit.sourceTrigger({ id: NEXT_CARD_ID, label: 'Source' }) + '</span>' : '')
    : (subLine(r) ? '<span class="dk-next__sub">' + escapeHtml(subLine(r)) + '</span>' : '');
  return '<li class="dk-next__row" data-row tabindex="' + (i === 0 ? '0' : '-1') + '" data-event="' + escapeHtml(r.eventId) + '">'
    + kit.dateBlock(r.day)
    + '<span class="dk-next__words"><span class="dk-next__name">' + escapeHtml(r.untitled ? r.title : '“' + r.title + '”') + '</span>'
    + second + '</span></li>';
}

/** deskNextBody(vm, { artistName, allArtists }) -> the tile's body. */
export function deskNextBody(vm, { artistName = null, allArtists = false } = {}) {
  const m = vm && typeof vm === 'object' ? vm : null;
  const scopeNote = allArtists && artistName ? '<p class="dk-next__for">' + escapeHtml('For ' + artistName + '.') + '</p>' : '';
  if (!m) {
    return '<div class="wload" data-absence="loading" role="status"><span class="kit-vh">Loading</span>'
      + kit.skeleton({ kind: 'rows', rows: 3 }) + '</div>';
  }
  if (m.error) {
    return '<div class="wfail-face" data-absence="section-error">'
      + kit.banner({ tone: 'broken', live: true, text: BROKEN }) + '</div>';
  }
  const items = Array.isArray(m.items) ? m.items : [];
  if (!items.length) {
    return '<div class="dk-next dk-next--none">' + scopeNote
      + kit.emptyState({ line: emptyLine(m.through), action: calendarAction('Open Calendar') }) + '</div>';
  }
  return '<div class="dk-next">' + scopeNote
    + '<ul class="dk-next__list" data-list-keys aria-label="Next up">'
    + items.map((r, i) => rowHTML(r, m.echo, i)).join('')
    + '</ul></div>';
}

/** deskNextHead(vm) -> "Calendar ›", or "Calendar · 1 more ›" when a row gave way to the echo. */
export function deskNextHead(vm) {
  const n = vm && Number(vm.dropped) > 0 ? Number(vm.dropped) : 0;
  return kit.button({
    label: n ? 'Calendar · ' + n + ' more ›' : 'Calendar ›', kind: 'plain', size: 'sm', action: 'route',
    dataAttrs: { route: 'event-calendar' },
  });
}

function scope(accountId) {
  const ws = workspaces().filter((w) => String(w.id) === String(accountId))[0];
  return {
    artistName: ws ? ws.name : activeWorkspaceName(),
    allArtists: deskContext().activeArtistId === null && workspaces().length > 1,
  };
}

registerWidget(NEXT_ID, {
  title: 'Next up',
  sub: 'The next three things on the calendar, with the next show’s standing.',
  cat: 'Actions',
  sizes: ['1x1', '1x2', '2x1'],
  defaultSize: '2x1',
  multi: false,
  quiet: false,
  headActions(cfg, item, data) { return data && !data.error ? deskNextHead(data) : ''; },
  async load(cfg, api) {
    const accountId = api && api.accountId ? String(api.accountId) : activeWorkspaceId();
    const vm = await loadNextUp(accountId, { today: centralToday(), artists: workspaces() });
    return { ...vm, accountId };
  },
  render(cfg, item, data) {
    const d = data && typeof data === 'object' ? data : null;
    setDeskSourceCard(NEXT_CARD_ID, d && d.echo && d.echo.card ? d.echo.card : null);
    return deskNextBody(d, d ? scope(d.accountId) : {});
  },
});

/** deskNextRender(vm, { size }) -> the framed tile (a test and kit-page seam). */
export function deskNextRender(vm, { size = '2x1' } = {}) {
  const item = { iid: NEXT_ID + '#1', tpl: NEXT_ID, size, cfg: {} };
  const entry = { phase: 'ready', value: vm, error: null };
  return widgetHTML(item, { c: 0, r: 0, w: size === '2x1' ? 2 : 1, h: size === '1x2' ? 2 : 1 }, { data: { [item.iid]: entry } },
    deskNextBody(vm));
}
