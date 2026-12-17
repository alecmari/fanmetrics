// screens/explore/questions/loaders.js — THE QUESTIONS LIBRARY: the reads.
//
// Every source is an EXISTING read-model channel on `window.api` (no new IPC):
//   disco          v2.discography.load, windowDays 7 / 28 / 56 / 90 (artist-level)
//   trends         data.history, rangeDays 90 (trends read model)
//   audience       v2.audience.load { includeWindows } (demographics + geo, artist-level)
//   posts180/90    v2.postHistory.load, paged (500 a page, the channel's cap)
//   commentsIntel  v2.commentsIntel.load { depth: true } (the regulars block)
//   pitchRoi       v2.pitchRoi.load (deduped funnel + pending aging)
//   playlisting    v2.playlisting.load (the deduped pitch list)
//
// The payloads live on the ONE shared ask cache (`state.askCache.qsrc`,
// ask-cache.js), so the library and the answer sheet read each source once per
// artist, and an artist or persona switch drops them with the rest of the
// cache. Reads happen only on a gesture (opening the library or a question).
// A failed read is stored as `{ unread: true }`, never as an empty payload.

import { askCacheOf } from '../ask-cache.js';
import { questionById, answerQuestion, QUESTIONS } from './catalog.js';

function _api() { return typeof window !== 'undefined' ? window.api : null; }

async function _postsPaged(load, accountId, rangeDays, personaId) {
  const all = [];
  for (let offset = 0; offset < 3000; offset += 500) {
    // eslint-disable-next-line no-await-in-loop
    const r = await load(accountId, personaId ? { rangeDays, limit: 500, offset, sort: 'recent', personaId } : { rangeDays, limit: 500, offset, sort: 'recent' });
    const posts = r && Array.isArray(r.posts) ? r.posts : null;
    if (!posts) return { unread: true };
    all.push(...posts);
    if (posts.length < 500) break;
  }
  return { posts: all };
}

const SOURCES = {
  disco: async (api, id) => {
    const load = api.v2 && api.v2.discography && api.v2.discography.load;
    if (typeof load !== 'function') return { unread: true };
    const out = {};
    for (const w of [7, 28, 56, 90]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await load(id, { windowDays: w });
      if (!r || !Array.isArray(r.releases)) return { unread: true };
      out['w' + w] = { releases: r.releases };
    }
    return out;
  },
  trends: async (api, id, personaId) => {
    const load = api.data && api.data.history;
    if (typeof load !== 'function') return { unread: true };
    const r = await load(id, personaId ? { rangeDays: 90, personaId } : { rangeDays: 90 });
    return r && Array.isArray(r.platforms) ? r : { unread: true };
  },
  audience: async (api, id) => {
    const load = api.v2 && api.v2.audience && api.v2.audience.load;
    if (typeof load !== 'function') return { unread: true };
    const r = await load(id, { includeWindows: true, windowLimit: 40 });
    return r && typeof r === 'object' ? { geo: r.geo || null, demographics: r.demographics || null } : { unread: true };
  },
  posts180: async (api, id, personaId) => {
    const load = api.v2 && api.v2.postHistory && api.v2.postHistory.load;
    return typeof load === 'function' ? _postsPaged(load, id, 180, personaId) : { unread: true };
  },
  posts90: async (api, id, personaId) => {
    const load = api.v2 && api.v2.postHistory && api.v2.postHistory.load;
    return typeof load === 'function' ? _postsPaged(load, id, 90, personaId) : { unread: true };
  },
  commentsIntel: async (api, id) => {
    const load = api.v2 && api.v2.commentsIntel && api.v2.commentsIntel.load;
    if (typeof load !== 'function') return { unread: true };
    const r = await load(id, { depth: true });
    return r && typeof r === 'object' && !r.error ? r : { unread: true };
  },
  pitchRoi: async (api, id) => {
    const load = api.v2 && api.v2.pitchRoi && api.v2.pitchRoi.load;
    if (typeof load !== 'function') return { unread: true };
    const r = await load(id);
    return r && r.funnel ? r : { unread: true };
  },
  playlisting: async (api, id) => {
    const load = api.v2 && api.v2.playlisting && api.v2.playlisting.load;
    if (typeof load !== 'function') return { unread: true };
    const r = await load(id);
    return r && Array.isArray(r.submissions) ? r : { unread: true };
  },
};

function _store(c) {
  if (!c.qsrc) c.qsrc = {};
  if (!c.qpending) c.qpending = {};
  return c;
}

/** The sources read so far for the current artist (each `undefined` until read). */
export function questionSources(state) {
  const c = askCacheOf(state);
  return c ? _store(c).qsrc : {};
}

/** ensureQuestionSource(state, key) → Promise<boolean> (true when a read landed for the artist that asked). */
export async function ensureQuestionSource(state, key) {
  const c = askCacheOf(state);
  const fn = SOURCES[key];
  const api = _api();
  if (!c || !fn || !c.accountId) return false;
  _store(c);
  if (c.qsrc[key] !== undefined || c.qpending[key]) return false;
  if (!api) { c.qsrc[key] = { unread: true }; return true; }
  c.qpending[key] = true;
  const accountId = c.accountId;
  const raw = await Promise.resolve().then(() => fn(api, accountId, c.personaId)).catch(() => ({ unread: true }));
  const now = askCacheOf(state);
  if (!now || now !== c || now.accountId !== accountId) return false;
  delete c.qpending[key];
  c.qsrc[key] = raw;
  return true;
}

/** Read what one question needs. */
export function ensureQuestion(state, id) {
  const q = questionById(id);
  if (!q) return Promise.resolve(false);
  return Promise.all(q.needs.map((k) => ensureQuestionSource(state, k).catch(() => false)));
}

/** Read what every library row needs (the library's own warm read). */
export function ensureAllQuestions(state) {
  const keys = Array.from(new Set(QUESTIONS.flatMap((q) => q.needs)));
  return Promise.all(keys.map((k) => ensureQuestionSource(state, k).catch(() => false)));
}

/** The question's answer from the cache, or `undefined` while its reads are in flight. */
export function cachedQuestion(state, id) {
  return answerQuestion(id, questionSources(state));
}
