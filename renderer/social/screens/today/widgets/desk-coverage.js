// screens/today/widgets/desk-coverage.js — 1.9 Plan D, Today Task 7: Coverage
// (template `desk-coverage`).
//
// A grid: rows are artists, columns are platforms, one K14 age meter per
// cell. A chip with `ageDays` goes through kit.ageState(ageDays); without one
// its grade maps (current → current, incomplete → due, missing → never). A
// stopped source, or a source the capture queue marks `skipped`, is a CHOICE,
// not a lateness: "Stopped by choice: <the words given>", drawn with its own
// mark, never as a late meter. A platform the artist does not use is an empty
// cell (null), never "never". Imports are left out (categorize.js rule).
//
// Each artist row keeps its own count line in SOURCES (a chip's `accounts`,
// RT-FIX today-2, the same rule as brief-view.js artistCoverageCounts); the
// counts are never totalled across artists. Under the grid, one legend line
// names each meter state with its word (shape before colour), with "Stopped
// by choice" only when such a cell is drawn, and one missing line with its
// one link: "2 sources never captured · Coverage map ›". At 2x1 one artist row
// is drawn, at 2x2 five (COVERAGE_ROW_CAPS); more are counted in the missing
// line's place. The legend keys only the states the drawn cells use.
//
// With one artist chosen in the shell, only that artist's row is drawn. A
// brief that could not be read for an artist in scope (`errors`, the same
// failedInScope rule as This week's capture and Needs you) is a gap with
// words: "Coverage could not be read for <name>.", never "No sources yet."
// and never a silent missing row. A reader gets the same grid and no action. The tile has no `load()`: it
// shows the brief already read on this Mac. It starts no capture.
//
// No DOM, no window.api.

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { escapeHtml } from '../../../lib.js';
import { workArtistId } from '../../../layout/bell-model.js';
import { groupChipsByCategory } from '../brief/categorize.js';
import { deskContext } from '../desk-context.js';
import { failedInScope, captureCounts } from './desk-capture.js';
import { deskPlatformTile, platformWords } from '../platform-mark.js';

export const COVERAGE_ID = 'desk-coverage';
// Live look 2026-11-17: a one-row tile leaves about 112px inside its card.
// The platform heads, one artist row, the legend and the count line with its
// link fill it, so 2x1 draws one artist row; a two-row tile (about 298px)
// draws five. The rest are counted in the count line's place.
export const COVERAGE_ROW_CAPS = Object.freeze({ '2x1': 1, '2x2': 5 });
const LEGEND_STATES = Object.freeze(['current', 'due', 'late', 'never', 'unreadable']);
const GRADE_STATE = Object.freeze({ current: 'current', incomplete: 'due', missing: 'never' });
// Which of several chips on one cell speaks for it: the one that most needs a capture.
const RANK = Object.freeze({ never: 4, late: 3, due: 2, current: 1, unreadable: 0 });
const STOPPED_WORDS = 'Stopped by choice';

const arr = (v) => (Array.isArray(v) ? v : []);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const sourcesOf = (c) => (Number.isFinite(Number(c && c.accounts)) && Number(c.accounts) > 0 ? Number(c.accounts) : 1);
const keyOf = (p) => String(p || '').toLowerCase();

function chipState(c) {
  if (c.grade === 'stopped') return 'stopped';
  if (c.ageDays !== null && c.ageDays !== undefined && c.ageDays !== '' && Number.isFinite(Number(c.ageDays))) {
    return kit.ageState(Number(c.ageDays));
  }
  return GRADE_STATE[c.grade] || 'never';
}

function stoppedWords(words) {
  const w = String(words || '').trim();
  return w ? STOPPED_WORDS + ': ' + w : STOPPED_WORDS + '.';
}

function cellOf(chips, skippedWords) {
  if (skippedWords !== undefined) return { state: 'stopped', words: stoppedWords(skippedWords), sources: chips.reduce((n, c) => n + sourcesOf(c), 0) || 1, never: 0 };
  const states = chips.map((c) => ({ c, s: chipState(c) }));
  const live = states.filter((x) => x.s !== 'stopped');
  if (!live.length) {
    const reason = states.map((x) => x.c.reason).filter(Boolean)[0] || '';
    return { state: 'stopped', words: stoppedWords(reason), sources: chips.reduce((n, c) => n + sourcesOf(c), 0), never: 0 };
  }
  const worst = live.slice().sort((a, b) => RANK[b.s] - RANK[a.s])[0];
  const name = worst.c.name || worst.c.platform;
  const nAcc = live.reduce((n, x) => n + sourcesOf(x.c), 0);
  const words = [name, nAcc > 1 ? nAcc + ' accounts' : null, kit.AGE_LABELS[worst.s], worst.c.dateText || worst.c.ageText]
    .filter(Boolean).join(' · ');
  const never = live.filter((x) => x.s === 'never').reduce((n, x) => n + sourcesOf(x.c), 0);
  return { state: worst.s, words, sources: nAcc, never };
}

// Live look 2026-11-17: the one count rule, shared with This week's capture
// (desk-capture.js captureCounts), so the two tiles never disagree.
const countsOf = (chips) => captureCounts(chips);

/**
 * coverageGrid(vm, { artistId }) -> { platforms: [key], labels: { key: name },
 *   rows: [{ artistId, artistName, counts, never, cells: { [platform]: { state, words } | null } }],
 *   failed: [name], legend: [state], missingLine: { words, more } | null }.
 * `vm` is the Today brief VM (coverageByArtist, missing, coverageSkipped,
 * errors). `failed` names the artists in scope whose brief was not read.
 */
export function coverageGrid(vm, { artistId = null } = {}) {
  const v = vm || {};
  const skipped = new Map();
  for (const s of arr(v.coverageSkipped)) {
    if (s && s.artistId != null && s.platform) skipped.set(String(s.artistId) + '|' + keyOf(s.platform), s.words || '');
  }
  const entries = arr(v.coverageByArtist).filter((e) => e && (artistId == null || String(e.artistId) === String(artistId)));
  const order = { social: [], streaming: [], pitching: [] };
  const labels = {};
  const rows = entries.map((e) => {
    const groups = groupChipsByCategory(arr(e.chips).filter((c) => c && c.platform));
    const byPlat = new Map();
    for (const g of groups) {
      for (const c of g.chips) {
        const k = keyOf(c.platform);
        if (!order[g.category].includes(k)) order[g.category].push(k);
        if (!labels[k]) labels[k] = String(c.name || c.platform);
        if (!byPlat.has(k)) byPlat.set(k, []);
        byPlat.get(k).push(c);
      }
    }
    const chips = groups.flatMap((g) => g.chips);
    return { artistId: e.artistId == null ? null : String(e.artistId), artistName: String(e.artistName || ''), byPlat, counts: countsOf(chips) };
  });
  const platforms = [...order.social, ...order.streaming, ...order.pitching];
  let anyStopped = false;
  const out = rows.map((r) => {
    const cells = {};
    let never = 0;
    for (const p of platforms) {
      const chips = r.byPlat.get(p);
      const sk = skipped.get(String(r.artistId) + '|' + p);
      if (!chips && sk === undefined) { cells[p] = null; continue; }
      const cell = cellOf(chips || [], sk);
      if (cell.state === 'stopped') anyStopped = true;
      never += cell.never;
      cells[p] = { state: cell.state, words: cell.words };
    }
    return { artistId: r.artistId, artistName: r.artistName, counts: r.counts, never, cells };
  });
  const legend = anyStopped ? [...LEGEND_STATES, 'stopped'] : [...LEGEND_STATES];
  // Live look 2 follow-up: an artist's counts line already says "N need a
  // capture". When every source that needs one was never captured, those are
  // the same sources, so the foot does not count them again (it keeps its
  // Coverage map door). When they differ (a stale source captured before),
  // both counts stay.
  const withNever = out.filter((r) => r.never > 0 && r.never !== r.counts.needs);
  let words = null;
  if (withNever.length === 1 && out.length === 1) {
    words = plural(withNever[0].never, 'source', 'sources') + ' never captured';
  } else if (withNever.length) {
    words = withNever.map((r, i) => (i === 0
      ? plural(r.never, 'source', 'sources') + ' never captured for ' + r.artistName
      : r.never + ' for ' + r.artistName)).join(', ');
  }
  // Task 13: the brief's missing lines are counted whenever there are any (the
  // lines themselves are the What's missing block above the board).
  const shownIds = new Set(out.map((r) => String(r.artistId)));
  const lines = arr(v.missing).filter((m) => m && shownIds.has(String(m.artistId)));
  if (lines.length) words = (words ? words + ' · ' : '') + plural(lines.length, 'thing', 'things') + ' missing';
  const failed = failedInScope(v.errors, artistId);
  return { platforms, labels, rows: out, failed, legend, missingLine: words ? { words } : null };
}

const COUNT_WORDS = Object.freeze({
  current: ['source current', 'sources current'],
  needs: ['needs a capture', 'need a capture'],
  stopped: ['stopped', 'stopped'],
});

function countLine(r) {
  const parts = ['current', 'needs', 'stopped']
    .filter((k) => k === 'current' || r.counts[k] > 0)
    .map((k) => r.counts[k] + ' ' + COUNT_WORDS[k][r.counts[k] === 1 ? 0 : 1]);
  const attrs = numAttrs({
    ref: 'today-coverage:' + (r.artistId || 'unknown') + ':sources-current:latest-brief',
    value: r.counts.current,
    label: 'Sources current, ' + r.artistName + ', in the latest brief',
    accountId: r.artistId || null,
  });
  return '<span class="desk-cov-counts"' + attrs + '>' + escapeHtml(parts.join(' · ')) + '</span>';
}

function stopMark(words) {
  return '<span class="desk-cov-stop" role="img" aria-label="' + escapeHtml(words) + '" data-state="stopped">'
    + '<span class="desk-cov-stop__mark" aria-hidden="true"></span></span>';
}

function cellHTML(cell) {
  if (!cell) return '<td class="desk-cov-cell" data-empty="unused"><span class="kit-vh">Not used</span></td>';
  const mark = cell.state === 'stopped' ? stopMark(cell.words) : kit.ageMeter({ state: cell.state, spoken: cell.words });
  return '<td class="desk-cov-cell">' + mark + '</td>';
}

function legendHTML(states) {
  return '<p class="desk-cov-legend">' + states.map((s) => '<span class="desk-cov-legend__i">'
    + (s === 'stopped'
      ? '<span class="desk-cov-stop" aria-hidden="true"><span class="desk-cov-stop__mark"></span></span><span>' + STOPPED_WORDS + '</span>'
      : kit.ageMeter({ state: s }))
    + '</span>').join('<span class="desk-cov-legend__sep" aria-hidden="true"> · </span>') + '</p>';
}

function mapLink() {
  return kit.button({ label: 'Coverage map ›', kind: 'plain', size: 'sm', action: 'route', dataAttrs: { route: 'connections', section: 'map' } });
}

const failedWords = (name) => 'Coverage could not be read for ' + name + '.';

function failedRowHTML(name, span) {
  return '<tr class="desk-cov-row desk-cov-row--failed"><th scope="row" class="desk-cov-who">'
    + kit.artistAvatar({ name }, { size: 20, decorative: true })
    + '<span class="desk-cov-whotxt"><span class="desk-cov-name">' + escapeHtml(name) + '</span></span></th>'
    + '<td class="desk-cov-failed" colspan="' + Math.max(1, span) + '">' + escapeHtml(failedWords(name)) + '</td></tr>';
}

/** deskCoverageBody(grid, { role, size }) -> the tile's body. */
export function deskCoverageBody(grid, { role = 'writer', size = '2x1' } = {}) {
  const g = grid || { platforms: [], rows: [], failed: [], legend: LEGEND_STATES, missingLine: null };
  const failed = Array.isArray(g.failed) ? g.failed : [];
  const writer = role !== 'reader';
  if (!g.rows.length && failed.length) {
    // Nothing read in scope: one sentence per artist, never "No sources yet."
    return '<div class="desk-cov desk-cov--gap">'
      + kit.stat({ label: 'Coverage', value: null })
      + failed.map((n) => '<p class="desk-cov-failed">' + escapeHtml(failedWords(n)) + '</p>').join('')
      + '</div>';
  }
  if (!g.rows.length) return '<div class="desk-cov desk-cov--none">' + kit.emptyState({ line: 'No sources yet.' }) + '</div>';
  // A failed artist's row is always drawn; the rows read share what is left.
  const cap = Math.max(1, (COVERAGE_ROW_CAPS[size] || COVERAGE_ROW_CAPS['2x1']) - failed.length);
  const shown = g.rows.slice(0, cap);
  // The legend keys the states the drawn cells use (stopped last), so it
  // stays one short line; a state no cell draws needs no key.
  const drawn = new Set();
  for (const r of shown) for (const p of g.platforms) if (r.cells[p]) drawn.add(r.cells[p].state);
  const legend = (Array.isArray(g.legend) ? g.legend : LEGEND_STATES).filter((s) => drawn.has(s));
  const rest = g.rows.length - shown.length;
  const head = '<thead><tr><th scope="col"><span class="kit-vh">Artist</span></th>'
    // Live look: each head draws the platform's mark and is named in words.
    + g.platforms.map((p) => '<th scope="col" aria-label="' + escapeHtml(platformWords(p)) + '">' + deskPlatformTile(p, { size: 20 }) + '</th>').join('')
    + '</tr></thead>';
  const body = '<tbody>' + shown.map((r) => '<tr class="desk-cov-row"><th scope="row" class="desk-cov-who">'
    + kit.artistAvatar({ name: r.artistName }, { size: 20, decorative: true })
    + '<span class="desk-cov-whotxt"><span class="desk-cov-name">' + escapeHtml(r.artistName) + '</span>' + countLine(r) + '</span></th>'
    + g.platforms.map((p) => cellHTML(r.cells[p])).join('')
    + '</tr>').join('')
    + failed.map((n) => failedRowHTML(n, g.platforms.length)).join('')
    + '</tbody>';
  let foot = '';
  const words = rest > 0
    ? 'and ' + plural(rest, 'more artist', 'more artists')
    : (g.missingLine ? g.missingLine.words : '');
  if (words || writer) {
    foot = '<p class="desk-cov-missing">'
      + (words ? '<span>' + escapeHtml(words) + (writer ? ' · ' : '') + '</span>' : '')
      + (writer ? mapLink() : '')
      + '</p>';
  }
  return '<div class="desk-cov">'
    + '<table class="desk-cov-grid" aria-label="Coverage by artist and platform">' + head + body + '</table>'
    + (legend.length ? legendHTML(legend) : '')
    + foot
    + '</div>';
}

/** deskCoverageHead({ role }) -> "Open Connections ›" for a writer, '' for a reader. */
export function deskCoverageHead({ role = 'writer' } = {}) {
  if (role === 'reader') return '';
  return kit.button({ label: 'Open Connections ›', kind: 'plain', size: 'sm', action: 'route', dataAttrs: { route: 'connections' } });
}

registerWidget(COVERAGE_ID, {
  title: 'Coverage',
  sub: 'How fresh each source is, artist by platform.',
  cat: 'Accounts',
  sizes: ['2x1', '2x2'],
  defaultSize: '2x1',
  multi: false,
  quiet: false,
  headActions() { return deskCoverageHead({ role: deskContext().collectRole }); },
  render(cfg, item) {
    const ctx = deskContext();
    const b = ctx.brief;
    if (b === undefined || b === null) {
      return '<div class="wload" data-absence="loading" role="status"><span class="kit-vh">Loading</span>'
        + kit.skeleton({ kind: 'tile' }) + '</div>';
    }
    if (b.error) {
      return '<div class="wfail-face" data-absence="section-error">'
        + kit.banner({ tone: 'broken', live: true, text: 'Couldn’t read coverage.' }) + '</div>';
    }
    // coverageGrid reads `b.errors` (failedInScope), so a failed read in scope
    // is said in words.
    const grid = coverageGrid(b, { artistId: workArtistId({ activeArtistId: ctx.activeArtistId }) });
    return deskCoverageBody(grid, { role: ctx.collectRole, size: (item && item.size) || '2x1' });
  },
});

/** deskCoverageRender(grid, opts) -> the framed tile (a test and kit-page seam). */
export function deskCoverageRender(grid, opts = {}) {
  const size = opts.size || '2x1';
  const item = { iid: COVERAGE_ID + '#1', tpl: COVERAGE_ID, size, cfg: {} };
  return widgetHTML(item, { c: 0, r: 0, w: 2, h: size === '2x2' ? 2 : 1 }, {}, deskCoverageBody(grid, { ...opts, size }));
}
