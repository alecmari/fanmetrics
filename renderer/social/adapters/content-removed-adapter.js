// adapters/content-removed-adapter.js — Content's read of the posts marked
// removed (1.9 Plan D, Content Task 10). Read only.
//
//   loadRemovedPosts(accountId, { limit = 50, offset = 0 } = {})
//     -> Promise<{ posts: [{ id, platform, caption, publishedAt, removedAt }], total } | null>
//
// One call to the existing post-history read (v2:postHistory:load) with
// `removed: true`: the rows whose `deleted_at` is set, newest publish first.
// `removedAt` is when the app marked the post removed. Null (never a count of
// 0) when no artist is chosen, the channel is missing, the read fails or is
// refused, or the answer is not a removed list (an older main process that
// ignores `removed` answers live rows, which carry no removedAt). Nothing is
// written and nothing is captured; there is no restore.
//
// Task 11 (controller note, 2026-11-16): the review counts, the one shape the
// Content review line and Status read.
//
//   contentReviewCounts(accountId)
//     -> Promise<{ removed: number | null, duplicates: number | null } | null>
//
// null with no artist. `removed` is the total of a one-row removed read;
// `duplicates` is the number of groups loadSuggestions answers (read only, from
// the frozen content-adapter; the read model already leaves out grouped and
// "not the same" posts). A field whose read fails or is unavailable is null,
// never 0. loadReviewFacts(accountId) is the same two reads, plus the
// suggestions themselves and their rules version, so the screen's line and the
// list under it come from one call.

import { loadSuggestions } from './content-adapter.js';

const DEFAULT_LIMIT = 50;

function _api() {
  const api = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.postHistory;
  return api && typeof api.load === 'function' ? api : null;
}

function _int(v, fallback, min, max) {
  return Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}

export async function loadRemovedPosts(accountId, { limit = DEFAULT_LIMIT, offset = 0 } = {}) {
  if (!accountId || typeof accountId !== 'string') return null;
  const api = _api();
  if (!api) return null;
  const opts = { removed: true, limit: _int(limit, DEFAULT_LIMIT, 1, 500), offset: _int(offset, 0, 0, Number.MAX_SAFE_INTEGER) };
  let res;
  try {
    res = await api.load(accountId, opts);
  } catch (_) {
    return null;
  }
  if (!res || res.error || !Array.isArray(res.posts)) return null;
  const total = Number(res.total);
  if (typeof res.total !== 'number' || !Number.isFinite(total) || total < 0) return null;
  if (res.posts.some((p) => !p || !Object.prototype.hasOwnProperty.call(p, 'removedAt'))) return null;
  return {
    total,
    posts: res.posts.map((p) => ({
      id: p.id,
      platform: p.platform || null,
      caption: typeof p.caption === 'string' ? p.caption : null,
      publishedAt: p.publishedAt || null,
      removedAt: p.removedAt || null,
    })),
  };
}

export async function loadReviewFacts(accountId) {
  if (!accountId || typeof accountId !== 'string') return null;
  const [rm, sg] = await Promise.all([
    loadRemovedPosts(accountId, { limit: 1, offset: 0 }).catch(() => null),
    loadSuggestions(accountId).catch(() => null),
  ]);
  const ok = !!(sg && sg.ok && Array.isArray(sg.groups));
  return {
    removed: rm ? rm.total : null,
    duplicates: ok ? sg.groups.length : null,
    suggestions: ok ? sg.groups : null,
    rulesVersion: ok && Number.isInteger(sg.rulesVersion) ? sg.rulesVersion : null,
  };
}

export async function contentReviewCounts(accountId) {
  const f = await loadReviewFacts(accountId);
  return f ? { removed: f.removed, duplicates: f.duplicates } : null;
}
