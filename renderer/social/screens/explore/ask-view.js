// screens/explore/ask-view.js — U17 (optimize-16, 2026-09-24): "ASK", the
// render half. See ask.js's header for the why.
//
// PURE HTML-STRING RENDER. No DOM, no `await`, no `window.api`, no wall clock,
// no inline handler. Every control carries a delegated, route-scoped
// `data-action` (handlers.js owns the behaviour); every string that came from
// the store (titles, captions, the typed question) passes through escapeHtml.
//
// TWO VIEWS OF ONE SEAT:
//   home    the free-text box (+ its read-back as editable chips), the
//           suggested questions for THIS artist, Browse all questions, and the
//           saved questions.
//   answer  answer first (the family's own register + chart + ranked evidence),
//           then "what might explain this?", follow-up questions, and the
//           method as an ⓘ disclosure — the evidence rail is no longer a
//           permanent right-hand wall.
//
// LAYOUT: two rows inside the bounded chassis (20-explore.css). Row 1 (`.xask-top`)
// never scrolls, so the question bar's menu and chip popovers can overflow
// over row 2 without being clipped; row 2 (`.xask-scroll`) is the one scroller.
// 2026-09-24 optimize-16 Scroll K: SUPERSEDED — neither row scrolls on its own
// any more; both flow into `main.content`, the one scroll plane.

import { escapeHtml } from '../../lib.js';
import { fmtSigned, fmtDay } from '../../lib/passport-format.js';
import { icon } from '../../icons.js';
import { noData } from '../../components/absence.js';
import { infoTip } from '../../components/figure-kit.js';
import { findingSentence } from '../../adapters/findings-adapter.js';
import { renderQuestionBar, renderScopes } from './question-bar.js';
import { geoVM } from './families/geo.js';
import { familyById, RETIRED_FAMILY_REDIRECTS } from './families.js';
import {
  ASK_GROUPS, browseGroups, buildSuggestions, followUps, explainLink, focusFindingRows,
  normalizeText, risesOverlapping,
} from './ask.js';
import { dspRaw } from '../../adapters/_shared/format.js';
import { ensureSel, ASK_SEL_MIN, ASK_SEL_MAX } from './ask-select.js';
import { savedRow } from './evidence.js';
import { growthVM, windowEndPhrase } from './families/growth.js';
import { timingOwnRise, timingWindowLabel, timingFocusedAnswer } from './families/timing.js';
// 2026-09-27 optimize-16 w2c (unit 2.7, "Ask as an action"): the landing is now
// the gallery of every question (with its computed teaser) plus the answers
// pinned from the answer sheet (components/answer-sheet.js). Questions are
// asked about the artist in the third person (§5.6).
import { thirdPerson, teaserText, pinDiff } from './ask-sheet-model.js';
import { answerPinsFor } from './ask-pins.js';
import { investigationAnswer, paramsForFamily } from './answer.js';
import { renderQuestionsLibrary } from './questions/library-view.js';

// ── shared pieces ───────────────────────────────────────────────────────────

// Resolved at CALL time, not import time: this module sits inside the
// view.js ↔ families ↔ answer.js cycle (see view.js's TDZ note), so a
// top-level read of an ask.js binding can run before ask.js has initialised.
function groupLabel(id) {
  const hit = ASK_GROUPS.filter((g) => g.id === id)[0];
  return hit ? hit.label : '';
}

/** Repair the ask slice (the view never trusts a stored shape). */
export function askSlice(ask) {
  const a = (ask && typeof ask === 'object') ? ask : {};
  return {
    view: a.view === 'answer' ? 'answer' : 'home',
    family: typeof a.family === 'string' ? a.family : null,
    text: typeof a.text === 'string' ? a.text : '',
    interp: a.interp && typeof a.interp === 'object' ? a.interp : null,
    focus: a.focus && typeof a.focus === 'object' && a.focus.title ? a.focus : null,
    sel: ensureSel(a.sel),
    redirectedFrom: typeof a.redirectedFrom === 'string' ? a.redirectedFrom : null,
  };
}

/** The data attributes an "open this question" control carries. */
function openAttrs({ family, params, focus }) {
  return ' data-action="x-ask-open" data-family="' + escapeHtml(family) + '"'
    + ' data-params="' + escapeHtml(JSON.stringify(params || {})) + '"'
    + (focus && focus.title ? ' data-focus="' + escapeHtml(focus.title) + '"' : '');
}

function artistOf(ctx) {
  const scope = ctx && ctx.exploreScope;
  return (scope && scope.artistName) || (ctx && ctx.artistName) || null;
}

// ── HOME ────────────────────────────────────────────────────────────────────

function renderField(ask, ctx) {
  const releases = Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [];
  const eg = releases.filter((r) => r && r.title).slice(0, 2).map((r) => r.title);
  const examples = [
    eg[0] ? `why did ${eg[0]} go up` : 'why did my streams go up',
    'which posts did best',
    eg.length === 2 ? `compare ${eg[0]} and ${eg[1]}` : 'where are my listeners',
  ];
  return '<div class="xask-hero">'
    + '<label class="xask-title" for="xask-input">Ask about '
    + escapeHtml(artistOf(ctx) || 'this artist') + '</label>'
    + '<div class="xask-field">'
    + icon('sparkles', { size: 16, className: 'xask-spark' })
    + '<input id="xask-input" class="xask-input" type="text" data-action="x-ask-text"'
    + ' maxlength="200" autocomplete="off" spellcheck="false"'
    + ' placeholder="Ask a question…" value="' + escapeHtml(ask.text) + '">'
    + '<button type="button" class="xask-go" data-action="x-ask-submit">Ask</button>'
    + '</div>'
    + '<p class="xask-hint">Try “' + examples.map(escapeHtml).join('”, “') + '”. '
    + 'Read on this Mac only — nothing is sent anywhere.</p>'
    + '</div>';
}

function renderInterp(ask, ctx, opts) {
  const it = ask.interp;
  if (!it) return '';
  const said = '<p class="xask-interp-said">You asked: <q>' + escapeHtml(it.text || ask.text) + '</q></p>';
  const clear = '<button type="button" class="xask-link" data-action="x-ask-interp-clear">Clear</button>';
  if (!it.ok) {
    return '<section class="xask-interp xask-interp--miss" aria-label="Your question">'
      + said
      + '<p class="xask-interp-miss">That doesn’t match a question this data can answer yet. '
      + 'Pick a suggestion below, or browse every question.</p>'
      + '<div class="xask-interp-actions">' + clear + '</div>'
      + '</section>';
  }
  const notes = (it.notes || []).map((n) => '<p class="xask-note">' + escapeHtml(n) + '</p>').join('');
  const understood = (it.understood || []).filter((u) => u.k !== 'intent');
  const tokens = understood.length
    ? '<p class="xask-understood">Picked up: ' + understood.map((u) => '<span class="xask-tok">'
      + escapeHtml(u.label) + '</span>').join(' ') + '</p>'
    : '';
  if (it.seg === 'compare') {
    return '<section class="xask-interp" aria-label="How your question was read">'
      + said
      + '<p class="xask-interp-q">Compare ' + escapeHtml(String((it.compare && it.compare.ids || []).length))
      + ' releases side by side, each on its own axis.</p>'
      + tokens + notes
      + '<div class="xask-interp-actions">'
      + '<button type="button" class="xask-primary" data-action="x-ask-answer">Open the comparison</button>'
      + clear + '</div></section>';
  }
  const focus = ask.focus
    ? '<p class="xask-understood">About: <span class="xask-tok xask-tok--focus">' + escapeHtml(ask.focus.title)
      + '<button type="button" class="xask-tok-x" data-action="x-ask-focus-clear" aria-label="'
      + escapeHtml('Stop focusing on ' + ask.focus.title) + '">' + icon('close', { size: 10 }) + '</button></span></p>'
    : '';
  return '<section class="xask-interp" aria-label="How your question was read">'
    + said
    + '<p class="xask-interp-lead">Here’s the question I’ll answer — change any blue word first if it’s not quite right:</p>'
    + renderQuestionBar(opts.cur, opts.params, {
      menuOpen: opts.menuOpen, openParam: opts.openParam, songs: opts.songs, releases: opts.releases,
      artist: artistOf(ctx),
    })
    + focus + tokens + notes
    + '<div class="xask-interp-actions">'
    + '<button type="button" class="xask-primary" data-action="x-ask-answer">Answer this</button>'
    + clear + '</div></section>';
}

function renderSuggestions(vm, ctx) {
  const head = '<h3 class="xask-h">Suggested for ' + escapeHtml(artistOf(ctx) || 'this artist') + '</h3>';
  if (!ctx.activeArtistId) {
    return '<section class="xask-sect">' + head
      + noData('No artist is selected.', 'Suggestions are drawn from one artist’s own captures.') + '</section>';
  }
  const status = vm && vm.askSources;
  const songs = Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [];
  const releases = Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [];
  const cards = buildSuggestions({
    findings: vm && vm.findings, families: (vm && vm.families) || {},
  }, { releases, songs });
  let body;
  if (!cards.length && status !== 'ready') {
    body = '<p class="xask-wait" role="status">Reading this artist’s captures for what stands out…</p>';
  } else if (!cards.length) {
    body = '<p class="xask-wait">Nothing stands out in the captured data right now. Every question below still answers.</p>';
  } else {
    body = '<div class="xask-cards">' + cards.map((c) => (
      '<button type="button" class="xask-card"' + openAttrs(c) + '>'
      + '<span class="xask-card-k">' + escapeHtml(groupLabel(c.group)) + '</span>'
      + '<span class="xask-card-q">' + escapeHtml(thirdPerson(c.q, artistOf(ctx))) + '</span>'
      + (c.teaser ? '<span class="xask-card-t num">' + escapeHtml(c.teaser) + '</span>' : '')
      + '</button>'
    )).join('') + '</div>'
      + (status !== 'ready' ? '<p class="xask-wait" role="status">Still reading — more may appear.</p>' : '');
  }
  return '<section class="xask-sect" aria-label="Suggested questions">' + head + body + '</section>';
}

/** The family's own answer from the payloads already on the page, or null (never guessed). */
function _pageAnswer(vm, family, params) {
  const raw = vm && vm.families ? vm.families[family] : undefined;
  if (raw === undefined || raw === null) return null;
  try { return investigationAnswer(family, raw, params); } catch (_) { return null; }
}

function renderBrowse(vm, ctx) {
  const groups = browseGroups({
    releases: Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [],
    songs: Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [],
  });
  const artist = artistOf(ctx);
  return '<section class="xask-sect" aria-label="All questions">'
    + '<h3 class="xask-h">All questions</h3>'
    + '<p class="xask-hint">Press ⌘K from any screen and type a question to answer it without leaving the screen.</p>'
    + '<div class="xask-browse">'
    + groups.map((g) => '<div class="xask-bgroup"><h4 class="xask-bh">' + escapeHtml(g.label) + '</h4>'
      + '<ul class="xask-blist">' + g.items.map((i) => {
        const ans = _pageAnswer(vm, i.family, i.params);
        const t = ans ? teaserText(ans, i.family) : '';
        return '<li><button type="button" class="xask-bq"' + openAttrs(i) + '>'
          + '<span class="xask-bq-q">' + escapeHtml(thirdPerson(i.q, artist)) + '</span>'
          + (t ? '<span class="xask-bq-t">' + escapeHtml(t) + '</span>' : '')
          + '</button></li>';
      }).join('') + '</ul></div>').join('')
    + '</div></section>';
}

/**
 * Pinned answers (§5.6): each pin keeps the figures it was pinned with; the
 * question is re-run from the payloads on the page and, when the numbers
 * moved, the row says so rather than showing the new figure under the old pin.
 */
function renderPinned(vm, ctx) {
  const pins = answerPinsFor(ctx.activeArtistId);
  if (!pins.length) return '';
  const rows = pins.slice(0, 12).map((p) => {
    let now = null;
    if (p.family === 'timing' && p.focus) {
      const raw = vm && vm.families ? vm.families.timing : undefined;
      if (raw && vm.findings) {
        try { now = timingFocusedAnswer(raw, paramsForFamily('timing', p.params), p.focus, timingOwnRise(p.focus, vm.findings), { artist: artistOf(ctx) }); } catch (_) { now = null; }
      }
    } else {
      now = _pageAnswer(vm, p.family, p.params);
    }
    const moved = now ? pinDiff(p, now) : null;
    return '<li class="xask-pin">'
      + '<button type="button" class="xask-pin-open" data-action="ask-sheet-ask"'
      + ' data-family="' + escapeHtml(p.family) + '" data-params="' + escapeHtml(JSON.stringify(p.params || {})) + '"'
      + ' data-q="' + escapeHtml(p.q) + '">'
      + '<span class="xask-pin-q">' + escapeHtml(p.q) + '</span>'
      + '<span class="xask-pin-a">' + escapeHtml(p.sentence) + '</span>'
      + '<span class="xask-pin-m">' + escapeHtml('Pinned ' + fmtDay(p.pinnedAt) + (p.asOf ? ' · figures as of ' + fmtDay(p.asOf) : '')) + '</span>'
      + (moved ? '<span class="xask-pin-moved">' + escapeHtml(moved) + '</span>' : '')
      + '</button>'
      + '<button type="button" class="xask-link" data-action="ask-pin-remove" data-id="' + escapeHtml(p.id) + '"'
      + ' aria-label="' + escapeHtml('Unpin “' + p.q + '”') + '">Unpin</button>'
      + '</li>';
  }).join('');
  return '<section class="xask-sect" aria-label="Pinned answers">'
    + '<h3 class="xask-h">Pinned answers</h3>'
    + '<p class="xask-hint">Kept with the figures they had when pinned · on this Mac.</p>'
    + '<ul class="xask-pins">' + rows + '</ul></section>';
}

function renderSavedList(ctx) {
  const st = ctx.exploreSavedInv || null;
  const head = '<h3 class="xask-h">Saved questions</h3>';
  let body;
  if (!st || st.loading) body = '<p class="xask-wait" role="status">Reading your saved questions…</p>';
  else if (!st.read) body = '<p class="xask-wait">Saved questions could not be read — this is a failed read, not an empty list.</p>';
  else if (!st.list || !st.list.length) body = '<p class="xask-wait">None yet. Open any answer and use “Save this question” — it keeps the question, and re-runs it fresh each time.</p>';
  else body = '<div class="xask-saved">' + st.list.map(savedRow).join('') + '</div>';
  return '<section class="xask-sect" aria-label="Saved questions">' + head + body
    + (st && st.error ? '<p class="xe-saveerr">' + escapeHtml(st.error) + '</p>' : '') + '</section>';
}

/** renderAskHome(vm, ctx, opts) — `opts` carries the question-bar inputs. */
export function renderAskHome(vm, ctx, opts) {
  // 2026-09-27 optimize-16 (owner-approved Questions library): the landing is
  // the library — one grid, four Suggested answers, the ask field opens ⌘K.
  // Pinned answers and saved questions stay reachable here, below the grid,
  // only when there are any (they are answers and records, not a second list
  // of questions).
  const st = ctx.exploreSavedInv || null;
  const saved = st && st.read && Array.isArray(st.list) && st.list.length ? renderSavedList(ctx) : '';
  return renderQuestionsLibrary(vm, ctx, { after: '<div class="xask-inner">' + renderPinned(vm, ctx) + saved + '</div>' });
}

/** The pre-library landing (kept for reference by the saved/pinned tests). */
export function renderAskHomeLegacy(vm, ctx, opts) {
  const ask = askSlice(ctx.exploreAsk);
  return '<div class="xask xask--home">'
    + '<div class="xask-top">' + renderField(ask, ctx) + renderInterp(ask, ctx, opts) + '</div>'
    + '<div class="xask-scroll">'
    + '<div class="xask-inner">'
    + renderSuggestions(vm, ctx)
    + renderPinned(vm, ctx)
    + renderBrowse(vm, ctx)
    + renderSavedList(ctx)
    + '</div></div></div>';
}

// ── ANSWER ──────────────────────────────────────────────────────────────────

function renderSaveControl(ctx) {
  const st = ctx.exploreSavedInv || null;
  if (!ctx.activeArtistId) return '';
  if (st && st.formOpen) {
    const draft = typeof st.draft === 'string' ? st.draft : '';
    const busy = !!st.busy;
    return '<div class="xask-saveform">'
      + '<input type="text" class="xask-saveinput xe-saveinput" data-action="x-inv-save-name" maxlength="120"'
      + ' placeholder="Name this question" aria-label="Name for this saved question" value="' + escapeHtml(draft) + '">'
      + '<button type="button" class="xask-primary" data-action="x-inv-save-confirm"'
      + (busy || !draft.trim() ? ' disabled aria-disabled="true"' : '') + '>' + (busy ? 'Saving…' : 'Save') + '</button>'
      + '<button type="button" class="xask-link" data-action="x-inv-save-cancel">Cancel</button>'
      + (st.error ? '<span class="xe-saveerr">' + escapeHtml(st.error) + '</span>' : '')
      + '</div>';
  }
  return '<button type="button" class="xask-save" data-action="x-inv-save-open"'
    + ' title="Keeps the question and its scope — the answer is re-run fresh every time.">'
    + icon('pin', { size: 13 }) + ' Save this question</button>'
    + (st && st.error ? '<span class="xe-saveerr">' + escapeHtml(st.error) + '</span>' : '');
}

/**
 * The focus panel — a release the question named. Every line is measured: the
 * release's own row in the growth ranking (when that read has landed) and the
 * findings on record for it (non-causal sentences, findings-adapter.js).
 */
function renderFocus(ask, vm, ctx, cur, params) {
  const f = ask.focus;
  if (!f) return '';
  const lines = [];
  const raw = vm && vm.families ? vm.families.growth : null;
  if (raw && !raw.unread) {
    const p = cur === 'growth' ? params : { growth: { win: '30', rank: 'gained' } };
    const g = growthVM(raw, p);
    const want = normalizeText(f.title);
    const at = g.rows.findIndex((r) => normalizeText(r.title) === want);
    if (at >= 0) {
      const r = g.rows[at];
      // numbers-17 U5: the combined gain across services, with what it covers
      // and the per-service breakdown behind it.
      const by = (r.others || []).map((o) => o.label + ' ' + fmtSigned(o.abs)).join(' · ');
      lines.push(fmtSigned(r.gained) + ' streams' + (r.coverage ? ' ' + r.coverage : '') + (r.span ? ', ' + r.span + ',' : '') + ' in the '
        + g.winLabel + ' ' + windowEndPhrase(r.latestAt) + ' — #' + (at + 1) + ' of ' + g.rows.length
        + ' releases that grew, ranked by their combined gain' + (by ? ' (' + by + ')' : '') + '.');
    } else if (f.kind === 'song') {
      // A track inside an album has no release row of its own: saying "no
      // gain" would be a claim about a row that does not exist.
      lines.push('Release growth is ranked per release — this track’s streams count inside its release, '
        + 'so it has no row of its own there.');
    } else {
      lines.push('No measured gain for it in the ' + g.winLabel + ' window — it is not in this ranking.');
    }
  }
  const found = focusFindingRows(f, vm && vm.findings);
  for (const fr of found) lines.push(findingSentence(fr));
  // "Why did X rise?" is answered by the drivers read over the whole catalog.
  // Fix-loop A (2026-09-24 optimize-16): the answer headline below now leads
  // with the catalog rise overlapping X's own window (or says plainly that
  // none does), and lists its events — this note only states the scope.
  let scopeNote = '';
  if (cur === 'timing') {
    const own = timingOwnRise(f, vm && vm.findings);
    const ov = own && vm && vm.families
      ? risesOverlapping(vm.families.timing, params, { start: own.start, end: own.end }) : null;
    const tie = ov
      ? ' Of the ' + ov.total + ' catalog rises found, ' + (ov.overlapping.length || 'none') + ' '
        + (ov.overlapping.length === 1 ? 'overlaps' : 'overlap') + ' '
        + (own.kind === 'rise' ? 'its own rise' : 'its crossing') + ' ('
        + dspRaw(own.start) + ' – ' + dspRaw(own.end) + ').'
      : '';
    scopeNote = '<p class="xask-note">The drivers below are read for ' + escapeHtml(artistOf(ctx) || 'this artist')
      + '’s whole catalog of streams. ' + escapeHtml(f.title)
      + ' is part of that total, so a rise there may or may not be its rise.' + escapeHtml(tie) + '</p>';
  }
  return '<section class="xask-focus" aria-label="' + escapeHtml('About ' + f.title) + '">'
    + '<div class="xask-focus-h"><span>About <b>' + escapeHtml(f.title) + '</b></span>'
    + '<button type="button" class="xask-tok-x" data-action="x-ask-focus-clear" aria-label="'
    + escapeHtml('Stop focusing on ' + f.title) + '">' + icon('close', { size: 11 }) + '</button></div>'
    + (lines.length
      ? '<ul class="xask-focus-list">' + lines.map((l) => '<li>' + escapeHtml(l) + '</li>').join('') + '</ul>'
      : '<p class="xask-note">Nothing is on record for it beyond the answer below.</p>')
    + scopeNote
    + '</section>';
}

function renderSelBar(ask) {
  const s = ask.sel;
  if (!s.ids.length) return '';
  const n = s.ids.length;
  const names = s.ids.map((id) => s.labels[id] || 'Untitled').map((t) => (t.length > 28 ? t.slice(0, 27) + '…' : t));
  const ready = n >= ASK_SEL_MIN;
  return '<div class="xask-selbar" role="status" aria-live="polite">'
    + '<span class="xask-seln num">' + escapeHtml(n + ' of ' + ASK_SEL_MAX) + '</span>'
    + '<span class="xask-selnames">' + escapeHtml(names.join(' · ')) + '</span>'
    + '<button type="button" class="xask-primary" data-action="x-ask-compare"'
    + (ready ? '' : ' disabled aria-disabled="true" title="Pick at least two to compare."')
    + '>' + icon('compare', { size: 13 }) + ' Compare ' + escapeHtml(s.kind === 'posts' ? 'posts' : 'releases') + '</button>'
    + '<button type="button" class="xask-link" data-action="x-ask-sel-clear">Clear</button>'
    + '</div>';
}

function renderNext(cur, params, ctx, vm) {
  const releases = Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [];
  const songs = Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [];
  let topReleaseId = null;
  if (cur === 'growth' && vm && vm.families && vm.families.growth) {
    const g = growthVM(vm.families.growth, params);
    topReleaseId = g.rows[0] ? g.rows[0].id : null;
  }
  const fu = followUps(cur, (params && params[cur]) || {}, { releases, songs, topReleaseId });
  const ex = explainLink(cur);
  const fam = familyById(cur);
  const merged = fam && fam.retired === 'compare'
    ? '<p class="xask-note">This question now lives in Compare: same-video matchups are offered there as ready-made comparisons. '
      + '<button type="button" class="xask-link" data-action="a-seg" data-v="compare">Open Compare</button></p>'
    : '';
  // U13: the "what might explain a rise" chip is only offered where a rise is
  // what the answer is about (streaming-rise families), never on pitching etc.
  const explain = ex && EXPLAIN_FAMILIES.indexOf(cur) >= 0
    ? '<div class="xask-explain"><h3 class="xask-h">What might explain this?'
      + infoTip(ex.note, { label: 'What might explain this' }) + '</h3>'
      + '<div class="xask-chips"><button type="button" class="xask-chip"' + openAttrs(ex) + '>'
      + escapeHtml(thirdPerson(ex.q, artistOf(ctx))) + '</button></div></div>'
    : '';
  const next = fu.length
    ? '<div class="xask-follow"><h3 class="xask-h">Ask next</h3><div class="xask-chips">'
      + fu.map((f) => '<button type="button" class="xask-chip"' + openAttrs(f) + '>' + escapeHtml(thirdPerson(f.q, artistOf(ctx))) + '</button>').join('')
      + '</div></div>'
    : '';
  if (!merged && !explain && !next) return '';
  return merged + explain + next;
}

// Families whose answer is a rise in streams, where the drivers question applies.
const EXPLAIN_FAMILIES = ['growth', 'lift', 'geo', 'surges'];

/**
 * The follow-up panel: Explain, Ask next and How this was answered live in ONE
 * panel (SCREEN-ANATOMY-17 §3) — the method disclosure is its foot.
 */
function renderFollowPanel(cur, params, ctx, vm, rail) {
  const inner = renderNext(cur, params, ctx, vm);
  return '<section class="xask-next xask-panel" aria-label="Follow-up questions and method">'
    + (inner ? '<div class="xask-panel-body">' + inner + '</div>' : '')
    + '<details class="xask-method">'
    + '<summary class="xask-method-s">' + icon('info', { size: 13 }) + ' How this was answered'
    + '<span class="xask-method-sub">sources, method and limits</span></summary>'
    + '<div class="xask-rail">' + rail + '</div>'
    + '</details>'
    + '</section>';
}

/** The drivers family's window, known only once its read lands (else null). */
function answerPeriod(ask, vm, opts) {
  if (opts.cur !== 'timing') return null;
  const raw = vm && vm.families ? vm.families.timing : null;
  const own = ask.focus ? timingOwnRise(ask.focus, vm && vm.findings) : null;
  return timingWindowLabel(raw, opts.params, own);
}

// Geo's logos name only the platform the window on screen came from.
function answerPlatforms(vm, opts) {
  if (opts.cur !== 'geo') return null;
  const raw = vm && vm.families ? vm.families.geo : null;
  const k = raw ? geoVM(raw, opts.params).platformKey : null;
  return k ? [k === 'apple' ? 'applemusic' : k] : null;
}

/**
 * renderAskAnswer(vm, ctx, opts) — the answer frame around a family body.
 * `opts` = { cur, params, scope, canvas, rail, menuOpen, openParam, songs, releases }.
 */
export function renderAskAnswer(vm, ctx, opts) {
  const ask = askSlice(ctx.exploreAsk);
  const redirect = ask.redirectedFrom && RETIRED_FAMILY_REDIRECTS[ask.redirectedFrom]
    ? '<p class="xask-note xask-note--flag">' + escapeHtml(RETIRED_FAMILY_REDIRECTS[ask.redirectedFrom].why) + '</p>'
    : '';
  // U13: the scope chips are the answer band's head row when the canvas has a
  // band; with no band (an honest "no" sentence) they stay under the question.
  const scopes = renderScopes(opts.cur, opts.params, opts.scope, { period: answerPeriod(ask, vm, opts), platforms: answerPlatforms(vm, opts) });
  const BAND = '<header class="xf-band">';
  const banded = typeof opts.canvas === 'string' && opts.canvas.indexOf(BAND) >= 0;
  const canvas = banded
    ? opts.canvas.replace(BAND, BAND + '<div class="xf-band-scopes">' + scopes + '</div>')
    : opts.canvas;
  return '<div class="xask xask--answer">'
    + '<div class="xask-top">'
    + '<div class="xask-ahead">'
    + '<button type="button" class="xask-back" data-action="x-ask-home">' + icon('back', { size: 13 })
    + ' All questions</button>'
    + '<span class="xask-ahead-sp"></span>'
    + renderSaveControl(ctx)
    + '</div>'
    + '<div class="xq-wrap">'
    + renderQuestionBar(opts.cur, opts.params, {
      menuOpen: opts.menuOpen, openParam: opts.openParam, songs: opts.songs, releases: opts.releases,
      artist: artistOf(ctx),
    })
    + (banded ? '' : scopes)
    + '</div></div>'
    + '<div class="xask-scroll">'
    + '<div class="xask-inner">'
    + redirect
    + renderFocus(ask, vm, ctx, opts.cur, opts.params)
    + '<div class="xcanvas-inner">' + canvas + '</div>'
    + renderSelBar(ask)
    + renderFollowPanel(opts.cur, opts.params, ctx, vm, opts.rail)
    + '</div></div></div>';
}
