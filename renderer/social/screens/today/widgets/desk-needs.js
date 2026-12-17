// screens/today/widgets/desk-needs.js — 1.9 Plan D, Today Task 6: Needs you
// (template `desk-needs`).
//
// The brief's needsYou groups (today-brief-adapter.js), each as ONE counted
// row with ONE button: pitches waiting (Review, to Pitching), results you
// haven't seen (Open, to Pitching), goals off pace (Open, to Releases), open
// tasks (Open, to the Journal), then Task 6a's held team sync (Open, to
// Status) and posts hidden from totals (Review, to Content). Captures to do are not here: they are the
// capture tile's (Task 5). With one artist chosen in the shell, every row
// counts that artist only; with All artists a row counts the workspace.
//
// The pitch row says when its counts were read: the read model's own basis
// line ("Statuses last checked: …"), once, or per artist where it differs.
// The owner's own words are quotes: a single goal off pace names its title in
// curly quotes. The list is one Tab stop (`data-list-keys`, rows `data-row`).
// A writer gets one quiet footer row: + Note and + Task (the Journal door)
// and + Goal. At 1x1 and 1x2 at most six rows are drawn and the rest are
// counted in plain words; at 2x2 every row is drawn. The head counts every
// row ("4 things").
//
// The tile has no `load()`: it shows the brief already read on this Mac.
// No DOM, no window.api.

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { escapeHtml } from '../../../lib.js';
import { exact } from '../../../adapters/_shared/format.js';
import { workArtistId } from '../../../layout/bell-model.js';
import { deskContext } from '../desk-context.js';
import { failedInScope, joinNames } from './desk-capture.js';

export const NEEDS_ID = 'desk-needs';
// Live look 2026-11-17: a 1x1 tile leaves about 112px inside its card, which
// holds one row, the "and N more" line and the add buttons.
export const NEEDS_ROW_CAPS = Object.freeze({ '1x1': 1, '1x2': 6, '2x2': Infinity });
const EMPTY_LINE = 'Nothing needs you right now.';

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const arr = (v) => (Array.isArray(v) ? v : []);
const mine = (rows, artistId) => (artistId == null ? rows : rows.filter((r) => r && String(r.artistId) === String(artistId)));
const quote = (t) => '“' + String(t) + '”';

/**
 * needsRowsModel(needsYou, { artistId }) -> [{ key, words, quote, button: { label, action, dataAttrs } }].
 * Groups with nothing in them are left out. Task 6a's rows are appended by
 * `qualityRows` (held team sync, hidden posts).
 */
export function needsRowsModel(needs, { artistId = null } = {}) {
  const ny = needs && typeof needs === 'object' ? needs : {};
  const rows = [];
  const pitchList = mine(arr(ny.pitchesWaiting), artistId).filter((p) => p && Number(p.total) > 0);
  const pitches = pitchList.reduce((n, p) => n + (Number(p && p.total) || 0), 0);
  if (pitches > 0) {
    // T11: the age bands (one artist) or the per-artist split (All artists),
    // as the brief band said them; counts only, the titles stay in Pitching.
    const split = artistId != null
      ? { sub: bandWords(pitchList[0] && pitchList[0].bands) }
      : perArtist(pitchList, (p) => p.artistName + ': ' + exactCount(p.total) + (bandWords(p.bands) ? ' · ' + bandWords(p.bands) : ''));
    rows.push({ key: 'pitches', words: plural(pitches, 'pitch waiting', 'pitches waiting'), ...split, basis: basisLines(pitchList),
      button: { label: 'Review', action: 'route', dataAttrs: { route: 'music', section: 'pitching' } } });
  }
  const resultList = mine(arr(ny.results), artistId).filter((r) => r && Number(r.unseenCount) > 0);
  const results = resultList.reduce((n, r) => n + (Number(r && r.unseenCount) || 0), 0);
  if (results > 0) {
    const split = artistId != null ? {} : perArtist(resultList, (r) => r.artistName + ': ' + exactCount(r.unseenCount));
    rows.push({ key: 'results', words: plural(results, 'result you haven’t seen', 'results you haven’t seen'), ...split,
      button: { label: 'Open', action: 'route', dataAttrs: { route: 'music', section: 'pitching' } } });
  }
  const goals = mine(arr(ny.goalsOffPace), artistId).filter(Boolean);
  if (goals.length) {
    const t = goals.length === 1 ? (goals[0].title || goals[0].text || '') : '';
    rows.push({ key: 'goals', words: plural(goals.length, 'goal off pace', 'goals off pace'), quote: t ? quote(t) : '',
      button: { label: 'Open', action: 'route', dataAttrs: { route: 'music' } } });
  }
  const tasks = mine(arr(ny.openTasks), artistId).filter(Boolean);
  if (tasks.length) {
    rows.push({ key: 'tasks', words: plural(tasks.length, 'open task', 'open tasks'),
      // Live look 2: the Journal is a shell zone, not a route. It opens the
      // way ⌘K's task entries open it: the dock, filtered to tasks.
      button: { label: 'Open', action: 'today-journal-tasks' } });
  }
  return rows.concat(qualityRows(ny, { artistId }));
}

// The brief's pitch age bands, youngest first, as "Under 30 days: 2 · Over 90
// days: 1" (the band's own labels and counts; no titles).
const BAND_ORDER = ['under_30', '30_60', '60_90', 'over_90', 'future', 'date_unknown'];
const exactCount = (n) => exact(Number(n));
function bandWords(bands) {
  return arr(bands).filter((b) => b && Number(b.count) > 0 && b.label)
    .map((b, i) => ({ b, i, o: BAND_ORDER.indexOf(b.key) < 0 ? BAND_ORDER.length : BAND_ORDER.indexOf(b.key) }))
    .sort((x, y) => x.o - y.o || x.i - y.i)
    .map(({ b }) => String(b.label) + ': ' + exactCount(b.count)).join(' · ');
}

// When the counts were read (Today WB I-3): the read model's per-artist
// `basis` ("Statuses last checked: … · ages from the pitch date to …"), as
// it says it. One artist, or every artist with the same words: one line.
// Artists whose words differ: one line each, named, for the artists drawn.
// No basis from the read model: no line.
function basisLines(list) {
  const withBasis = list.filter((p) => p && typeof p.basis === 'string' && p.basis.trim());
  const distinct = Array.from(new Set(withBasis.map((p) => p.basis.trim())));
  if (distinct.length <= 1) return distinct;
  return withBasis.filter((p) => p.artistName).slice(0, LINE_CAP).map((p) => p.artistName + ': ' + p.basis.trim());
}

// Under All artists: one line per artist that has some, up to three, then
// "and N more" (opens the artist switch).
const LINE_CAP = 3;
function perArtist(list, line) {
  const named = list.filter((x) => x && x.artistName);
  if (!named.length) return {};
  return { lines: named.slice(0, LINE_CAP).map(line), more: Math.max(0, named.length - LINE_CAP) };
}

/**
 * qualityRows(needsYou, { artistId }) -> Task 6a's data-quality rows, after
 * the four groups. Held team sync opens Status (it performs no sync, on a
 * reader Mac too, since Status is readable there). Posts hidden from totals
 * open Content, one row per artist, the artist named when none is chosen.
 * The words say what is true now, never why.
 */
export function qualityRows(needs, { artistId = null } = {}) {
  const ny = needs && typeof needs === 'object' ? needs : {};
  const rows = [];
  const held = ny.syncHeld && Number(ny.syncHeld.count) > 0 ? Number(ny.syncHeld.count) : 0;
  if (held) {
    rows.push({ key: 'sync', words: 'Team sync is held \u00b7 ' + plural(held, 'card', 'cards') + ' on Status',
      button: { label: 'Open', action: 'route', dataAttrs: { route: 'status' } } });
  }
  for (const h of mine(arr(ny.hiddenPosts), artistId)) {
    const n = Number(h && h.n);
    if (!(n > 0)) continue;
    const what = plural(n, 'post', 'posts') + ' hidden from totals';
    rows.push({ key: 'hidden:' + h.artistId, words: artistId == null && h.artistName ? h.artistName + ': ' + what : what,
      button: { label: 'Review', action: 'route', dataAttrs: { route: 'content' } } });
  }
  return rows;
}

const subLine = (t) => '<span class="dk-need__sub">' + escapeHtml(t) + '</span>';

// Live look 2026-11-17: the read model's basis sentence wrapped over three
// lines. The row shows one quiet short line ("Statuses never checked",
// "Statuses checked Groover Nov 12"); the full sentence stays on the row's
// title and as words a screen reader reads.
const BASIS_RE = /^(?:(.+?):\s)?Statuses last checked:\s*(.+?)\s*·\s*ages from the pitch date to .+$/;
export function basisShort(line) {
  const t = String(line || '').trim();
  const m = BASIS_RE.exec(t);
  if (!m) return t;
  const who = m[1] ? m[1] + ': ' : '';
  return who + (m[2] === 'never' ? 'Statuses never checked' : 'Statuses checked ' + m[2]);
}
const basisLine = (t) => '<span class="dk-need__sub dk-need__basis" aria-hidden="true">' + escapeHtml(basisShort(t)) + '</span>'
  + '<span class="kit-vh">' + escapeHtml(t) + '</span>';

function rowHTML(r) {
  const full = arr(r.basis);
  const basis = full.map(basisLine).join('');
  const hasLines = !!(r.lines && r.lines.length);
  const sub = (r.sub ? subLine(r.sub) : '') + (hasLines ? '' : basis);
  const lines = hasLines
    ? '<span class="dk-need__lines">' + r.lines.map(subLine).join('')
      + (r.more > 0 ? kit.button({ label: 'and ' + r.more + ' more', kind: 'plain', size: 'sm', action: 'chrome-wsmenu' }) : '')
      + basis + '</span>'
    : '';
  return '<li class="dk-need" data-row tabindex="-1"' + (full.length ? ' title="' + escapeHtml(full.join('\n')) + '"' : '') + '>'
    + '<span class="dk-need__words">' + escapeHtml(r.words)
    + (r.quote ? '<span class="dk-need__quote">: ' + escapeHtml(r.quote) + '</span>' : '') + sub + lines + '</span>'
    + kit.button({ label: r.button.label, kind: 'plain', size: 'sm', action: r.button.action, dataAttrs: r.button.dataAttrs })
    + '</li>';
}

const NOTE = { label: '+ Note', kind: 'quiet', size: 'sm', action: 'journal-open-for', dataAttrs: { 'journal-scope': 'artist', 'journal-kind': 'note' } };
const TASK = { label: '+ Task', kind: 'quiet', size: 'sm', action: 'journal-open-for', dataAttrs: { 'journal-scope': 'artist', 'journal-kind': 'task' } };
const GOAL = { label: '+ Goal', kind: 'quiet', size: 'sm', action: 'goal-create-open' };

/** deskNeedsBody(needsYou, { role, artistId, size }) -> the tile's body. */
export function deskNeedsBody(needs, { role = 'writer', artistId = null, size = '1x2', errors = null } = {}) {
  const writer = role !== 'reader';
  const rows = needsRowsModel(needs, { artistId });
  // Review I3: an artist in scope whose brief could not be read is a gap with
  // words, never "nothing needs you".
  const failed = failedInScope(errors, artistId);
  const gap = failed.length
    ? '<p class="dk-needs__gap">' + escapeHtml('Couldn’t read what needs you for ' + joinNames(failed) + '.') + '</p>'
    : '';
  if (!rows.length && gap) {
    return '<div class="dk-needs dk-needs--gap">' + gap
      + (writer ? '<div class="dk-needs__foot" role="group" aria-label="Add">' + [NOTE, TASK, GOAL].map((b) => kit.button(b)).join('') + '</div>' : '')
      + '</div>';
  }
  if (!rows.length) {
    return '<div class="dk-needs dk-needs--none">'
      + kit.emptyState({ line: EMPTY_LINE, action: writer ? { label: TASK.label, action: TASK.action, dataAttrs: TASK.dataAttrs } : null })
      + '</div>';
  }
  const cap = NEEDS_ROW_CAPS[size] || NEEDS_ROW_CAPS['1x2'];
  const shown = rows.slice(0, cap);
  const rest = rows.length - shown.length;
  return '<div class="dk-needs">'
    + '<ul class="dk-needs__list" data-list-keys aria-label="Needs you">' + shown.map(rowHTML).join('') + '</ul>'
    + (rest > 0 ? '<p class="dk-needs__more">and ' + rest + ' more</p>' : '')
    + gap
    + (writer ? '<div class="dk-needs__foot" role="group" aria-label="Add">' + [NOTE, TASK, GOAL].map((b) => kit.button(b)).join('') + '</div>' : '')
    + '</div>';
}

/** deskNeedsHead(needsYou, { artistId }) -> the head-right count ("4 things"), or ''. */
export function deskNeedsHead(needs, { artistId = null } = {}) {
  const n = needsRowsModel(needs, { artistId }).length;
  return n ? '<span class="dk-needs__n mono">' + escapeHtml(plural(n, 'thing', 'things')) + '</span>' : '';
}

function briefNeeds() {
  const b = deskContext().brief;
  return b && !b.error ? (b.needsYou || {}) : null;
}

registerWidget(NEEDS_ID, {
  title: 'Needs you',
  sub: 'What is waiting on you, one row each.',
  cat: 'Actions',
  sizes: ['1x1', '1x2', '2x2'],
  defaultSize: '1x2',
  multi: false,
  quiet: false,
  headActions() {
    const ny = briefNeeds();
    return ny ? deskNeedsHead(ny, { artistId: workArtistId({ activeArtistId: deskContext().activeArtistId }) }) : '';
  },
  render(cfg, item) {
    const ctx = deskContext();
    const b = ctx.brief;
    if (b === undefined || b === null) {
      return '<div class="wload" data-absence="loading" role="status"><span class="kit-vh">Loading</span>'
        + kit.skeleton({ kind: 'rows' }) + '</div>';
    }
    if (b.error) {
      return '<div class="wfail-face" data-absence="section-error">'
        + kit.banner({ tone: 'broken', live: true, text: 'Couldn’t read what needs you.' }) + '</div>';
    }
    return deskNeedsBody(b.needsYou || {}, {
      role: ctx.collectRole, artistId: workArtistId({ activeArtistId: ctx.activeArtistId }), size: (item && item.size) || '1x2',
      errors: b.errors || null,
    });
  },
});

/** deskNeedsRender(needsYou, opts) -> the framed tile (a test and kit-page seam). */
export function deskNeedsRender(needs, opts = {}) {
  const size = opts.size || '1x2';
  const item = { iid: NEEDS_ID + '#1', tpl: NEEDS_ID, size, cfg: {} };
  return widgetHTML(item, { c: 0, r: 0, w: size === '2x2' ? 2 : 1, h: size === '1x1' ? 1 : 2 }, {}, deskNeedsBody(needs, { ...opts, size }));
}
