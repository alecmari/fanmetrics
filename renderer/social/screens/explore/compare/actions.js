// screens/explore/compare/actions.js — S9 · U5, THE COMPARE SEGMENT'S VERBS
// AND ITS PAYLOAD ORCHESTRATION.
//
// Thirteen delegated `x-cmp-*` actions, registered ROUTE-SCOPED by
// screens/explore/index.js alongside the ten chassis verbs. The `x-cmp-`
// prefix is deliberate and load-bearing: the shell already owns a GLOBAL
// `compare-toggle` / `compare-unpin` / `compare-clear` set
// (components/compare-tray.js, the universal COMPARE verb from W-INT-4) and a
// route-scoped `compare-pin` on Music and Timeline. A bare `compare-clear`
// here would have collided with the tray's own, silently clearing the reader's
// pinned entities from a screen that has nothing to do with them.
//
// State mutation is immutable-style throughout: `ctx.exploreCmp = { ...c, … }`,
// never a field written in place, and never a `push`/`splice` on the subject
// arrays (derive.js's `toggleSubject` returns a NEW list).
//
// A CHIP REPAINTS; A SUBJECT LOADS. Metric / alignment / normalization change
// nothing about WHAT was fetched — every panel is re-derived from the payload
// already in hand, so those verbs call `_render()` and never re-read. Picking a
// subject or switching mode can need a series that was never fetched, so those
// call `ensureComparePayload`, which fetches ONLY the gap and repaints when it
// lands. That is the same "one read per question, no chip costs a fetch" rule
// handlers.js states for the families.

import {
  loadComparePostUniverse, loadComparePostSeries, loadCompareFollowers,
  loadCompareReleaseUniverse, loadCompareReleaseDetail,
  loadCompareHashtags, loadCompareLedger,
} from './loaders.js';
import {
  COMPARE_MODES, POST_METRICS, POST_ALIGNMENTS, RELEASE_ALIGNMENTS, NORMALIZATIONS,
  MAX_HASHTAGS, ensureCompareState, subjectCap, toggleSubject,
} from './derive.js';

function _render(ctx) { if (typeof ctx._render === 'function') ctx._render(); }

/** Read-repair-write the slice in one place, so no verb can leave a half-shape. */
function _slice(ctx) {
  const c = ensureCompareState(ctx.exploreCmp);
  ctx.exploreCmp = c;
  return c;
}

function _set(ctx, patch) {
  ctx.exploreCmp = { ...ensureCompareState(ctx.exploreCmp), ...patch };
  return ctx.exploreCmp;
}

function _setSubjects(ctx, mode, list) {
  const c = ensureCompareState(ctx.exploreCmp);
  ctx.exploreCmp = { ...c, subjects: { ...c.subjects, [mode]: list } };
  return ctx.exploreCmp;
}

function _hashtagKey(c) {
  return [c.subjects.hashtags[0] || '', c.subjects.hashtags[1] || '', c.metric.hashtags].join('|');
}

// ── THE PAYLOAD ─────────────────────────────────────────────────────────────

/**
 * ensureComparePayload(state) → Promise<void>
 *
 * Fetches ONLY what the current mode and selection need and do not already
 * have, onto `state.exploreCompare`. Re-entrant: a second call with nothing
 * new selected does no I/O at all.
 *
 * The two artist guards make an artist switch mid-flight DROP the result rather
 * than write it onto the next artist's payload — the same guard
 * `ensureFamilyPayload` uses, and for the same reason.
 */
export async function ensureComparePayload(state) {
  if (!state) return;
  const accountId = state.activeArtistId;
  if (!accountId) { state.exploreCompare = null; return; }
  const c = ensureCompareState(state.exploreCmp);
  state.exploreCmp = c;
  // 2026-09-24 optimize-16 fix D — the payload is stamped with its artist and
  // discarded whole when read for another one (post/release universes, the
  // ledger, hashtags and per-release details are all one artist's data).
  const prev = state.exploreCompare && typeof state.exploreCompare === 'object'
    ? state.exploreCompare
    : null;
  const cur = (prev && prev.accountId === accountId)
    ? prev
    : { accountId, unread: false, releaseDetails: {} };
  if (cur !== prev) state.exploreCompare = cur;
  // Persona scopes SOCIAL subjects only. Releases are artist-level and no
  // release loader below is even given the value (CLAUDE.md; §2.6).
  const personaId = state.selectedPersonaId || null;

  const jobs = [];
  if (c.mode === 'posts') {
    if (!cur.postUniverse) jobs.push(loadComparePostUniverse(accountId, personaId).then((v) => ['postUniverse', v]));
    if (!cur.postSeries) jobs.push(loadComparePostSeries(accountId, personaId).then((v) => ['postSeries', v]));
    if (!cur.followers) jobs.push(loadCompareFollowers(accountId).then((v) => ['followers', v]));
    if (!cur.ledger) jobs.push(loadCompareLedger(accountId, personaId).then((v) => ['ledger', v]));
  } else if (c.mode === 'releases') {
    if (!cur.releaseUniverse) jobs.push(loadCompareReleaseUniverse(accountId).then((v) => ['releaseUniverse', v]));
  } else {
    if (!cur.ledger) jobs.push(loadCompareLedger(accountId, personaId).then((v) => ['ledger', v]));
    const key = _hashtagKey(c);
    if (cur.hashtagsKey !== key) {
      jobs.push(loadCompareHashtags(accountId, {
        personaId,
        metric: c.metric.hashtags,
        tagA: c.subjects.hashtags[0] || null,
        tagB: c.subjects.hashtags[1] || null,
      }).then((v) => ['hashtags', v, key]));
    }
  }

  if (jobs.length) {
    const done = await Promise.all(jobs);
    if (state.activeArtistId !== accountId) return;
    if (!state.exploreCompare || state.exploreCompare.accountId !== accountId) return;
    const next = { ...(state.exploreCompare || {}) };
    for (const [k, v, key] of done) {
      next[k] = v;
      if (k === 'hashtags') next.hashtagsKey = key;
    }
    state.exploreCompare = next;
  }

  // Release details are per-subject: ≤5 reads, cached by id, never re-read.
  if (c.mode === 'releases') {
    const have = (state.exploreCompare && state.exploreCompare.releaseDetails) || {};
    const missing = c.subjects.releases.map(String).filter((id) => !Object.prototype.hasOwnProperty.call(have, id));
    if (missing.length) {
      const fetched = await Promise.all(
        missing.map((id) => loadCompareReleaseDetail(accountId, id).then((d) => [id, d])),
      );
      if (state.activeArtistId !== accountId) return;
      if (!state.exploreCompare || state.exploreCompare.accountId !== accountId) return;
      const details = { ...((state.exploreCompare && state.exploreCompare.releaseDetails) || {}) };
      for (const [id, d] of fetched) details[id] = d;
      state.exploreCompare = { ...(state.exploreCompare || {}), releaseDetails: details };
    }
  }
}

function _loadThenRender(ctx) {
  ensureComparePayload(ctx)
    .then(() => _render(ctx))
    .catch(() => { /* every loader is null-honest; the panels state their own absence */ });
}

// ── THE VERBS ───────────────────────────────────────────────────────────────

export const compareActions = {
  // U17 (optimize-16, 2026-09-24) — a "Start from a suggestion" card: set the
  // mode and its subjects in one step, then read. Ids arrive as a JSON array
  // (compare/starters.js); anything else is ignored rather than guessed at.
  'x-cmp-suggest': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const ds = (target && target.dataset) || {};
    const mode = ds.mode;
    if (mode !== 'posts' && mode !== 'releases') return;
    let ids = [];
    try { ids = JSON.parse(ds.ids || '[]'); } catch (_) { ids = []; }
    if (!Array.isArray(ids)) return;
    const list = ids.filter((x) => typeof x === 'string' && x).slice(0, subjectCap(mode));
    if (list.length < 2) return;
    const c = _slice(ctx);
    ctx.exploreCmp = {
      ...c, mode, subjects: { ...c.subjects, [mode]: list },
      pickerOpen: false, modePop: false, query: '', expanded: [],
    };
    _loadThenRender(ctx);
    _render(ctx);
  },

  // 1 · the subject word in the compare SENTENCE (posts · releases · hashtags).
  // Owner ruling 10.6a item 1 retired the pill-stack this verb used to live on;
  // the verb is unchanged — it is dispatched from an option row in the word's
  // own popover now instead of from a segment tab.
  'x-cmp-mode': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (COMPARE_MODES.indexOf(v) < 0) return;
    const c = _slice(ctx);
    // Re-picking the word that is already selected CLOSES the popover rather
    // than doing nothing: a chosen option that leaves the menu open reads as a
    // control that failed.
    if (c.mode === v) { _set(ctx, { modePop: false }); _render(ctx); return; }
    // The search box belongs to the picker, and a caption query means nothing
    // over a release catalog — it is cleared with the mode rather than carried
    // across and silently hiding rows in the new universe. Group expansions go
    // with it: they are ids from the release universe and mean nothing over a
    // post list.
    _set(ctx, { mode: v, query: '', pickerOpen: false, modePop: false, expanded: [] });
    _loadThenRender(ctx);
    _render(ctx);
  },

  // 1b · the sentence word's option popover.
  'x-cmp-modepop': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const c = _slice(ctx);
    _set(ctx, { modePop: !c.modePop });
    _render(ctx);
  },

  // 1c · a manual album/EP group's member disclosure in the release picker
  // (10.6c.6(b)). Expanding is a VIEW state and costs no read: the members
  // ride on the group row the discography VM already returned.
  'x-cmp-expand': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const c = _slice(ctx);
    const key = String(id);
    const next = c.expanded.indexOf(key) >= 0
      ? c.expanded.filter((x) => x !== key)
      : c.expanded.concat([key]);
    _set(ctx, { expanded: next });
    _render(ctx);
  },

  // 2 · the slide-over picker (in-chassis, no route change — I-7).
  'x-cmp-picker-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { pickerOpen: true });
    _render(ctx);
  },
  'x-cmp-picker-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _set(ctx, { pickerOpen: false });
    _render(ctx);
  },

  // 3 · caption/title search. `input`, not `change`, so the list narrows as the
  // reader types; the value is re-rendered from state, never read back off the
  // DOM.
  'x-cmp-search': (target, ctx, eventType) => {
    if (eventType !== 'input' && eventType !== 'change') return;
    const v = target && typeof target.value === 'string' ? target.value : '';
    _set(ctx, { query: v });
    _render(ctx);
  },

  // 4 · pick / drop / clear. `toggleSubject` enforces the budget: a tap past
  // the cap returns the list UNCHANGED (no swap-the-oldest), and the picker row
  // that would exceed it renders inert with the reason attached.
  'x-cmp-pick': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const c = _slice(ctx);
    if (c.mode === 'hashtags') return;
    const list = c.subjects[c.mode];
    const next = toggleSubject(list, id, subjectCap(c.mode));
    if (next === list) return;
    _setSubjects(ctx, c.mode, next);
    _loadThenRender(ctx);
    _render(ctx);
  },
  'x-cmp-drop': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset ? target.dataset.id : null;
    if (!id) return;
    const c = _slice(ctx);
    if (c.mode === 'hashtags') return;
    _setSubjects(ctx, c.mode, c.subjects[c.mode].filter((x) => String(x) !== String(id)));
    _render(ctx);
  },
  'x-cmp-clear': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const c = _slice(ctx);
    if (c.mode === 'hashtags') return;
    _setSubjects(ctx, c.mode, []);
    _render(ctx);
  },

  // 5 · the hashtag cohort pair. Two is the comparison — the read builds
  // cohortA, cohortB and the overlap between them, so a third tap is refused by
  // the chip itself rather than silently replacing one.
  'x-cmp-tag': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (!v) return;
    const c = _slice(ctx);
    const next = toggleSubject(c.subjects.hashtags, v, MAX_HASHTAGS);
    if (next === c.subjects.hashtags) return;
    _setSubjects(ctx, 'hashtags', next);
    _loadThenRender(ctx);
    _render(ctx);
  },

  // 6 · metric / aligned / shown-as. PURE REPAINTS — see this file's header.
  'x-cmp-metric': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    const c = _slice(ctx);
    if (c.mode === 'posts') {
      if (!POST_METRICS.some((m) => m.key === v)) return;
      _set(ctx, { metric: { ...c.metric, posts: v } });
      _render(ctx);
      return;
    }
    if (c.mode === 'hashtags') {
      if (!v) return;
      _set(ctx, { metric: { ...c.metric, hashtags: v } });
      // The hashtag metric IS a read parameter (the cohort medians are computed
      // server-side per metric), so this one alone re-reads.
      _loadThenRender(ctx);
      _render(ctx);
    }
  },
  'x-cmp-align': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    const c = _slice(ctx);
    if (c.mode === 'posts') {
      if (POST_ALIGNMENTS.indexOf(v) < 0) return;
      _set(ctx, { align: { ...c.align, posts: v } });
    } else if (c.mode === 'releases') {
      if (RELEASE_ALIGNMENTS.indexOf(String(v)) < 0) return;
      _set(ctx, { align: { ...c.align, releases: String(v) } });
    } else return;
    _render(ctx);
  },
  'x-cmp-norm': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const v = target && target.dataset ? target.dataset.v : null;
    if (NORMALIZATIONS.indexOf(v) < 0) return;
    _set(ctx, { norm: v });
    _render(ctx);
  },
};

/** Escape closes the picker before anything else on this segment — and, when no
 *  picker is open, the sentence word's option popover. Returns true when it
 *  actually closed one, so the caller can consume the keystroke; false leaves
 *  the keystroke for whatever owns it next. */
export function closeComparePicker(state) {
  if (!state || !state.exploreCmp) return false;
  if (state.exploreCmp.pickerOpen === true) {
    state.exploreCmp = { ...state.exploreCmp, pickerOpen: false };
    return true;
  }
  if (state.exploreCmp.modePop === true) {
    state.exploreCmp = { ...state.exploreCmp, modePop: false };
    return true;
  }
  return false;
}
