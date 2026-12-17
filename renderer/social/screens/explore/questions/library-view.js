// screens/explore/questions/library-view.js — THE QUESTIONS LIBRARY (owner-
// approved design, 2026-09-27; .sa-work/mocks/questions/). Replaces the old
// "Ask about {artist}" landing.
//
//   L0  Questions · artist switcher · an ask field that opens ⌘K
//   L1  Suggested for {artist}: four answer cards, figure and mini chart first
//   L1  All questions: ONE grid, Releases · Audience · Content · Pitching,
//       every row with its preview figure. There is no second list.
//
// Every card and row opens the shared answer sheet (components/answer-sheet.js):
// a stored-data question by `ask-sheet-question`, a family question by
// `ask-sheet-ask`. PURE HTML STRINGS: no DOM, no `window.api`, every store
// string through escapeHtml, delegated data-action only.

import { escapeHtml } from '../../../lib.js';
import { icon } from '../../../icons.js';
import { thirdPerson, teaserText } from '../ask-sheet-model.js';
import { investigationAnswer } from '../answer.js';
import { browseGroups } from '../ask.js';
import {
  QUESTIONS, QUESTION_GROUPS, SUGGESTED_IDS, answerQuestion, previewText,
} from './catalog.js';

/** Where each existing Ask catalog group lands in the library's four columns. */
const FAMILY_GROUP = Object.freeze({ growth: 'releases', geography: 'audience', audience: 'audience', content: 'content', pitching: 'pitching' });

function artistOf(ctx) {
  const scope = ctx && ctx.exploreScope;
  return (scope && scope.artistName) || (ctx && ctx.artistName) || null;
}

/** A tiny bar or line mini chart (decorative; the figure beside it carries the value). */
export function miniChart(ans, { w = 64, h = 24 } = {}) {
  if (!ans || ans.status !== 'ok') return '';
  const vals = (ans.series && ans.series.length >= 2 ? ans.series.map((p) => p.v) : (ans.bars || []).map((b) => b.v))
    .filter((v) => Number.isFinite(v) && v >= 0).slice(0, 8);
  if (vals.length < 2) return '';
  const max = Math.max(...vals) || 1;
  if (ans.series && ans.series.length >= 2) {
    const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ');
    return `<svg class="qlib-mini qlib-mini--line" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true" focusable="false"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }
  const bw = (w - (vals.length - 1) * 3) / vals.length;
  const bars = vals.map((v, i) => {
    const bh = Math.max(2, (v / max) * (h - 2));
    return `<rect x="${(i * (bw + 3)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"${i === 0 ? ' class="is-lead"' : ''}/>`;
  }).join('');
  return `<svg class="qlib-mini" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true" focusable="false">${bars}</svg>`;
}

function _pageAnswer(vm, family, params) {
  const raw = vm && vm.families ? vm.families[family] : undefined;
  if (raw === undefined || raw === null) return null;
  try { return investigationAnswer(family, raw, params); } catch (_) { return null; }
}

/**
 * libraryRows(vm, ctx) → `{ [groupId]: [row] }` — the ONE grid's rows. A row is
 * `{ key, kind: 'q'|'family', q, preview, ans?, family?, params?, tag?, isNew, suggested }`.
 * Exported for tests.
 */
export function libraryRows(vm, ctx) {
  const src = (vm && vm.questions) || {};
  const out = {};
  for (const g of QUESTION_GROUPS) out[g.id] = [];
  const fams = browseGroups({
    releases: Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [],
    songs: Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [],
  });
  for (const g of fams) {
    for (const i of g.items) {
      const col = i.family === 'timing' && i.params && i.params.metric === 'listeners' ? 'audience' : (FAMILY_GROUP[i.group] || 'releases');
      const ans = _pageAnswer(vm, i.family, i.params);
      out[col].push({
        key: i.id, kind: 'family', q: i.q, family: i.family, params: i.params,
        preview: ans ? teaserText(ans, i.family) : '',
        tag: i.family === 'timing' ? 'timing only' : '', isNew: false, suggested: false,
      });
    }
  }
  for (const q of QUESTIONS) {
    const ans = answerQuestion(q.id, src);
    out[q.group].push({
      key: q.id, kind: 'q', q: q.q, ans, preview: previewText(ans), tag: '', isNew: true,
      suggested: SUGGESTED_IDS.indexOf(q.id) >= 0,
    });
  }
  return out;
}

function openAttrs(row, artist) {
  if (row.kind === 'q') return ` data-action="ask-sheet-question" data-qid="${escapeHtml(row.key)}"`;
  return ' data-action="ask-sheet-ask" data-family="' + escapeHtml(row.family) + '"'
    + ' data-params="' + escapeHtml(JSON.stringify(row.params || {})) + '"'
    + ' data-q="' + escapeHtml(thirdPerson(row.q, artist)) + '"';
}

function renderSwitcher(ctx) {
  const name = artistOf(ctx);
  const list = ctx && ctx.workspace && Array.isArray(ctx.workspace.artists) ? ctx.workspace.artists.filter((a) => a && a.id != null) : [];
  const face = `<span class="qlib-artist__n">${escapeHtml(name || 'No artist selected')}</span>`;
  if (list.length < 2) return `<span class="qlib-artist">${face}</span>`;
  const rows = list.map((a) => {
    const on = String(a.id) === String(ctx.activeArtistId);
    return `<button type="button" class="aud-menu__item${on ? ' is-on' : ''}" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}"`
      + ` data-action="select-artist" data-artist-id="${escapeHtml(String(a.id))}"><span class="aud-menu__check" aria-hidden="true"></span>`
      + `<span class="aud-menu__t">${escapeHtml(String(a.name || ''))}</span></button>`;
  }).join('');
  return `<details class="aud-menu qlib-artist-menu"><summary class="qlib-artist" aria-haspopup="menu" aria-label="${escapeHtml(`Artist: ${name || ''}`)}">${face}${icon('chevron-down', { size: 12 })}</summary>`
    + `<div class="aud-menu__list" role="menu" aria-label="Artist">${rows}</div></details>`;
}

function groupLabel(id) { const g = QUESTION_GROUPS.find((x) => x.id === id); return g ? g.label : ''; }

function renderSuggested(rows, ctx, artist) {
  const all = [].concat(...QUESTION_GROUPS.map((g) => rows[g.id]));
  const cards = SUGGESTED_IDS.map((id) => all.find((r) => r.key === id)).filter(Boolean);
  const head = `<h2 class="qlib-h">Suggested for ${escapeHtml(artist || 'this artist')}</h2>`;
  if (!ctx.activeArtistId) return `<section class="qlib-sect" aria-label="Suggested">${head}<p class="qlib-wait">Pick an artist to see their answers.</p></section>`;
  return `<section class="qlib-sect" aria-label="Suggested">${head}<div class="qlib-cards">`
    + cards.map((r) => {
      const a = r.ans;
      let figure;
      if (a === undefined) figure = '<span class="qlib-card-wait" role="status">Reading…</span>';
      else if (!a || a.status !== 'ok') figure = `<span class="qlib-card-none">${escapeHtml(a && a.status === 'empty' ? 'No data yet' : 'Couldn’t read')}</span>`;
      else figure = `<span class="qlib-card-fig n">${a.approx ? '≈&#8201;' : ''}${escapeHtml(a.fig)}</span><span class="qlib-card-u">${escapeHtml(a.unit)}</span>`;
      return `<button type="button" class="qlib-card"${openAttrs(r, artist)}>`
        + `<span class="qlib-chip">${escapeHtml(groupLabel(QUESTIONS.find((q) => q.id === r.key).group))}</span>`
        + `<span class="qlib-card-top">${figure}${a && a.status === 'ok' ? miniChart(a, { w: 96, h: 32 }) : ''}</span>`
        + `<span class="qlib-card-q">${escapeHtml(thirdPerson(r.q, artist))}</span>`
        + `<span class="qlib-card-see">See answer ${icon('chevron-right', { size: 11 })}</span>`
        + '</button>';
    }).join('') + '</div></section>';
}

function renderGrid(rows, artist) {
  // U13: "All questions" is ONE titled panel (SCREEN-ANATOMY-17 §3). Every row
  // has the same anatomy: question left, then a fixed figure + chart slot on
  // the right (the slot is always drawn so rows align whether or not a chart
  // exists), no leading dot.
  return '<section class="qlib-sect qlib-panel" aria-labelledby="qlib-all-t"><h2 class="qlib-h" id="qlib-all-t">All questions</h2><div class="qlib-grid">'
    + QUESTION_GROUPS.map((g) => `<div class="qlib-col" role="group" aria-label="${escapeHtml(g.label)}"><h3 class="qlib-gh">${escapeHtml(g.label)}</h3><ul class="qlib-list">`
      + rows[g.id].map((r) => {
        const pv = r.kind === 'q' && r.ans === undefined ? 'Reading…' : r.preview;
        const chart = r.kind === 'q' ? miniChart(r.ans) : '';
        return `<li><button type="button" class="qlib-row${r.suggested ? ' is-suggested' : ''}"${openAttrs(r, artist)}>`
          + `<span class="qlib-row-q">${escapeHtml(thirdPerson(r.q, artist))}`
          + (r.tag ? ` <span class="qlib-tag">${escapeHtml(r.tag)}</span>` : '')
          + (r.suggested ? '<span class="qlib-sr"> (suggested)</span>' : '') + '</span>'
          + `<span class="qlib-row-f"><span class="qlib-row-p">${pv ? escapeHtml(pv) : ''}</span><span class="qlib-row-c">${chart}</span></span>`
          + '</button></li>';
      }).join('') + '</ul></div>').join('')
    + '</div></section>';
}

/** renderQuestionsLibrary(vm, ctx) → the library page (HTML string). */
export function renderQuestionsLibrary(vm, ctx, { after = '' } = {}) {
  const artist = artistOf(ctx);
  const rows = libraryRows(vm, ctx);
  const count = QUESTION_GROUPS.reduce((n, g) => n + rows[g.id].length, 0);
  return '<div class="qlib" data-questions-library>'
    + '<header class="qlib-head">'
    + '<h1 class="qlib-title">Questions</h1>'
    + `<div class="qlib-ctx">${renderSwitcher(ctx)}<span class="qlib-line">${escapeHtml(`${count} questions · read on this Mac`)}</span></div>`
    + '</header>'
    + '<button type="button" class="qlib-ask" data-action="search" aria-label="Ask a question (⌘K)" aria-keyshortcuts="Meta+K">'
    + icon('sparkles', { size: 15, className: 'qlib-ask-spark' })
    + `<span class="qlib-ask-ph">${escapeHtml(`Ask anything about ${artist || 'this artist'}…`)}</span><kbd class="kbd" aria-hidden="true">⌘K</kbd></button>`
    + renderSuggested(rows, ctx, artist)
    + renderGrid(rows, artist)
    + after
    + '</div>';
}
