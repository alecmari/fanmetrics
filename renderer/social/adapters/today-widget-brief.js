// adapters/today-widget-brief.js — 2026-09-27 optimize-16 widgets.
//
// The Streams and Release widgets read the SAME per-artist weekly brief the
// page's brief sections read (`window.api.briefing.weekly`, weekly-brief-read-
// model.js). No new IPC: this is a single-flight memo over the existing
// channel, keyed by account, so two widgets on the band pay for one read.
//
// Never throws: a missing bridge or a failed read resolves to `null`, and the
// widget says which absence it is holding.

import { createMemo, bridgeKey } from '../core/vm-cache.js';

// perf U2 — THE ONE weekly-brief read. Today's brief sections
// (today-brief-adapter.js), these widgets and the bell (layout/bell-model.js)
// all ask `briefing.weekly(accountId, opts)`; for the writer all three pass
// the SAME arguments, so one memo keyed by (account, role, lastSeen) answers
// them all: single-flight while a read is out, then the last good result while
// the data epoch has not moved and it is younger than the TTL
// (core/vm-cache.js). The raw response is memoized — each caller keeps its own
// acceptance test. A failed/refused read is never kept.
const _briefMemo = createMemo({ accept: (r) => !!(r && typeof r === 'object' && r.ok !== false && !r.error) });

function _briefOpts(opts) {
  const role = opts && opts.role === 'reader' ? 'reader' : null;
  const lastSeen = opts && typeof opts.lastSeen === 'string' && opts.lastSeen ? opts.lastSeen : null;
  if (!role && !lastSeen) return null;
  const o = {};
  if (role) o.role = role;
  if (lastSeen) o.lastSeen = lastSeen;
  return o;
}

/**
 * readWeeklyBriefShared(api, accountId, opts) → Promise<raw response>. Rejects
 * exactly when the channel call rejects (callers keep their own catch).
 * `null`/absent opts and `{ role: 'writer' }` are the same question.
 */
export function readWeeklyBriefShared(api, accountId, opts) {
  const id = String(accountId);
  const o = _briefOpts(opts);
  const key = JSON.stringify([bridgeKey(api.briefing), id, o ? o.role || '' : '', o ? o.lastSeen || '' : '']);
  return _briefMemo.get(key, () => api.briefing.weekly(id, o));
}

/** loadWidgetBrief(accountId) → Promise<brief | null>. */
export function loadWidgetBrief(accountId) {
  if (!accountId) return Promise.resolve(null);
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.briefing || typeof api.briefing.weekly !== 'function') return Promise.resolve(null);
  return readWeeklyBriefShared(api, accountId, null)
    .then((r) => (r && r.ok !== false && !r.error ? r : null))
    .catch(() => null);
}

/** Drop the memo (a board refresh or a test). */
export function resetWidgetBrief() { _briefMemo.clear(); }

/** ledgerRow(brief, key) → the brief's ledger row with that key, or null. */
export function ledgerRow(brief, key) {
  const rows = brief && Array.isArray(brief.ledger) ? brief.ledger : [];
  return rows.find((r) => r && r.key === key) || null;
}

/** releaseRows(brief) → the ledger's release rows (Spotify's own 7-day figure per new release). */
export function releaseRows(brief) {
  const rows = brief && Array.isArray(brief.ledger) ? brief.ledger : [];
  return rows.filter((r) => r && r.kind === 'release');
}

/**
 * hopsToPoints(spark) → cumulative-shaped points `[{ date, value }]` rebuilt
 * from the ledger's per-week hops (`{ from, to, perWeek }`), for the chart
 * kernel's weeklyChange(). Only a CONTIGUOUS chain is rebuilt (each hop starts
 * where the previous ended), newest back; a break stops the chain rather than
 * bridging a gap. The level is relative (it starts at 0): only differences are
 * ever drawn from it, never the level itself.
 */
export function hopsToPoints(spark) {
  const hops = Array.isArray(spark) ? spark.filter((h) => h && h.from && h.to && Number.isFinite(Number(h.perWeek))) : [];
  if (!hops.length) return [];
  const chain = [hops[hops.length - 1]];
  for (let i = hops.length - 2; i >= 0; i -= 1) {
    if (hops[i].to !== chain[0].from) break;
    chain.unshift(hops[i]);
  }
  const day = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
  const pts = [{ date: chain[0].from, value: 0 }];
  let level = 0;
  for (const h of chain) {
    const days = day(h.to) - day(h.from);
    if (!(days > 0)) return [];
    level += Number(h.perWeek) * days / 7;
    pts.push({ date: h.to, value: Math.round(level) });
  }
  return pts;
}
