// screens/roster/handlers.js — Roster route loader and delegated actions
// (DESIGN-1.6 §5.10; optimize-16 wave 2b-1, unit 2.10, 2026-09-25).
//
// ctx === state (the shared app state object passed by app.js's dispatch).
//
// load(state): the roster block (workspace channel, memoised in main), then
// the collection status (writer line + pitching sentence) and the owner's
// hidden spans (sparklines) in parallel, then warms the top-post covers
// through the same media:cover proxy every screen uses (display only; it
// reads nothing new from any platform). Every read resolves; a failed block
// read leaves `state.rosterData.status = 'error'` and the view offers Retry.
//
// Cells open their homes through the global `open-artist-at` action (switch
// artist, then navigate), so this file only owns:
//   roster-retry    reload the roster
//   roster-present  "Present both artists": Present in roster mode when that
//                   screen is registered (its own enterPresent, which goes
//                   through the router's navigateTo); otherwise Reports with
//                   the composer's weekly preset seeded. Both are
//                   feature-detected, never assumed, and both navigate
//                   through navigateTo (history push, state clear, the
//                   retired-route guard): no route is ever written by hand.
//   roster-jump     a size flag's door: opens (or closes) the shared jump
//                   card under the artist's row (§4.5) and reads that
//                   account's posts for it (v2:postHistory:load, the local
//                   database; no collection request). roster-jump-retry
//                   re-reads them.
//   jump:open-posts the jump card's one door, route-scoped to Roster
//                   (Audience owns its own): switch to that artist, then
//                   Content filtered to the account and the smallest window
//                   that holds the interval.
import { hasScreen } from '../../core/screens.js';
import { patchCoverSlots } from '../../cover-slots.js';
import {
  loadRosterBlock, loadRosterHealth, loadRosterSpans, buildRosterVM, coverUrls,
  findJumpRow, loadJumpPosts, contentWindowFor,
} from './adapter.js';

function _rerenderWithLoad(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

function _warmCovers(state, urls) {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.media || typeof api.media.cover !== 'function') return;
  if (!state.mediaCache || typeof state.mediaCache !== 'object') return;
  for (const url of urls) {
    if (Object.prototype.hasOwnProperty.call(state.mediaCache, url)) continue;
    state.mediaCache[url] = 'pending';
    Promise.resolve(api.media.cover(url))
      .then((res) => { state.mediaCache[url] = (res && (res.coverUrl || res.dataUrl)) || 'error'; })
      .catch(() => { state.mediaCache[url] = 'error'; })
      .finally(() => { patchCoverSlots(url); });
  }
}

/**
 * weeklyReportSeed(slice) → the report composer's state with its weekly
 * preset applied, or null when Reports ships no weekly preset (feature-
 * detected). Mirrors the composer's own preset pick: the preset id, its
 * sections, and its own period.
 */
export async function weeklyReportSeed(slice) {
  try {
    const derive = await import('../explore/report/derive.js');
    if (typeof derive.presetById !== 'function' || !derive.presetById('weekly')) return null;
    const picks = typeof derive.applyPreset === 'function' ? derive.applyPreset('weekly') : null;
    if (!picks) return null;
    const base = typeof derive.ensureReportState === 'function' ? derive.ensureReportState(slice) : { ...(slice || {}) };
    const days = typeof derive.presetWindowDays === 'function' ? derive.presetWindowDays('weekly') : null;
    return { ...base, preset: 'weekly', picks, savedId: null, ...(days ? { windowDays: days } : {}) };
  } catch (_) {
    return null;
  }
}

function _paint(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

// Read the open jump's posts, then warm their covers through media:cover
// and repaint as each lands (display only). A read for a jump that has since
// closed or changed is dropped.
async function _readJump(ctx) {
  const j = ctx.rosterJump;
  if (!j) return;
  const vm = buildRosterVM(ctx.rosterData);
  const found = findJumpRow(vm, j.artistId, j.key);
  if (!found) { ctx.rosterJump = null; _paint(ctx); return; }
  const token = {};
  ctx.rosterJump = { ...j, status: 'loading', posts: [], token };
  _paint(ctx);
  const iv = found.row.jump && found.row.jump.interval;
  const res = await loadJumpPosts(j.artistId, found.row.platformKey, iv ? iv.from : null);
  if (!ctx.rosterJump || ctx.rosterJump.token !== token) return;
  ctx.rosterJump = { ...ctx.rosterJump, status: res.ok ? 'ready' : 'error', posts: res.posts };
  _paint(ctx);
  const ids = new Set(((found.row.jump && found.row.jump.postIds) || []).map(String));
  const urls = res.posts.filter((p) => p && ids.has(String(p.id)) && typeof p.coverUrl === 'string' && /^https?:\/\//.test(p.coverUrl))
    .map((p) => p.coverUrl);
  const api = globalThis.window && globalThis.window.api;
  if (!urls.length || !api || !api.media || typeof api.media.cover !== 'function') return;
  if (!ctx.mediaCache || typeof ctx.mediaCache !== 'object') return;
  for (const url of urls) {
    if (Object.prototype.hasOwnProperty.call(ctx.mediaCache, url) && ctx.mediaCache[url] !== 'pending') continue;
    ctx.mediaCache[url] = 'pending';
    Promise.resolve(api.media.cover(url))
      .then((r) => { ctx.mediaCache[url] = (r && (r.coverUrl || r.dataUrl)) || 'error'; })
      .catch(() => { ctx.mediaCache[url] = 'error'; })
      .finally(() => { if (ctx.rosterJump && ctx.rosterJump.token === token) _paint(ctx); });
  }
}

function _pump(ctx) {
  return () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined);
}

export const actions = {
  'roster-jump': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const d = target && target.dataset ? target.dataset : {};
    if (!d.artistId || !d.key) return undefined;
    const j = ctx.rosterJump;
    if (j && String(j.artistId) === String(d.artistId) && j.key === d.key) {
      ctx.rosterJump = null;
      return _paint(ctx);
    }
    ctx.rosterJump = { artistId: d.artistId, key: d.key, status: 'loading', posts: [] };
    return _readJump(ctx);
  },

  'roster-jump-retry': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    return ctx.rosterJump ? _readJump(ctx) : undefined;
  },

  'roster-retry': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    ctx.rosterData = { ...(ctx.rosterData || {}), status: 'loading' };
    return _rerenderWithLoad(ctx);
  },

  'roster-present': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    if (hasScreen('present')) {
      const present = await import('../present/handlers.js');
      if (typeof present.enterPresent === 'function') {
        return present.enterPresent(ctx, { mode: 'roster', view: 'stage' });
      }
    }
    const seed = await weeklyReportSeed(ctx.exploreRpt);
    const { navigateTo } = await import('../../router/index.js');
    return navigateTo(ctx, 'explore', {
      // Seeded after the route's state clear, so the clear cannot undo it.
      afterClear: (s) => {
        s.exploreSeg = 'report';
        if (seed) s.exploreRpt = seed;
      },
      rerenderWithLoad: _pump(ctx),
    });
  },
};

/** load(state) — see the header. */
export async function load(state) {
  if (!state) return;
  const prev = state.rosterData && typeof state.rosterData === 'object' ? state.rosterData : null;
  const res = await loadRosterBlock();
  if (!res.ok) {
    // Keep the last good block on screen when a refresh fails; say so only
    // when there is nothing to show.
    state.rosterData = prev && prev.block && prev.status === 'ready'
      ? { ...prev, refreshError: res.error }
      : { status: 'error', error: res.error, block: null, health: null, spans: {} };
    return;
  }
  const ids = (res.block.artists || []).map((a) => a.id);
  const [health, spans] = await Promise.all([loadRosterHealth(), loadRosterSpans(ids)]);
  state.rosterData = { status: 'ready', block: res.block, health, spans, error: null, at: Date.now() };
  _warmCovers(state, coverUrls(buildRosterVM(state.rosterData)));
}

/**
 * Route-scoped (core/events.js registerRouteActions): Audience registers its
 * own `jump:open-posts` for Explore; this one is Roster's, where the card
 * belongs to a row's artist rather than the active one.
 */
export const routeActions = {
  'jump:open-posts': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const d = target && target.dataset ? target.dataset : {};
    const row = target && typeof target.closest === 'function' ? target.closest('[data-artist-id]') : null;
    const artistId = row ? row.getAttribute('data-artist-id') : null;
    if (!d.platform || !artistId) return undefined;
    let base = null;
    try {
      const mod = await import('../content/filters.js');
      base = typeof mod.initContentFilters === 'function' ? mod.initContentFilters() : null;
    } catch (_) { base = null; }
    if (!base) return undefined;
    const now = ctx.rosterData && ctx.rosterData.block ? ctx.rosterData.block.now : null;
    ctx.contentFilters = {
      ...base, accts: [d.platform], win: contentWindowFor(d.from || null, now), view: 'posts', page: 1,
    };
    ctx.rosterJump = null;
    // The one "open artist at" door (app.js): switch the artist the same way
    // select-artist does, then navigate. Content's filters survive the switch.
    const w = globalThis.window;
    if (w && typeof w.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      w.dispatchEvent(new globalThis.CustomEvent('sa:open-artist-at', { detail: { artistId, route: 'content' } }));
    }
    return undefined;
  },
};
