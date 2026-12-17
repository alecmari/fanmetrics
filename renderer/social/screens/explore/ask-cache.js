// screens/explore/ask-cache.js — ASK AS AN ACTION: the reads.
// (unit 2.7, optimize-16 w2c, 2026-09-27.)
//
// The palette's question rows and the answer sheet work from ANY screen, so
// they cannot lean on Explore's route state (`state.explore` is rebuilt on
// every Explore load and absent elsewhere). They read through the SAME loader
// map Explore and Today's pin card use (rerun.js FAMILY_LOADERS — one
// definition of "which read answers which family, and which take a persona")
// into one small cache on the shared state object:
//
//   state.askCache = { accountId, personaId, status: 'loading'|'ready',
//                      families: { [id]: raw }, pending: { [id]: true },
//                      findings, releases, songs, answers: { key: ans } }
//
// Reads are LOCAL (the renderer's existing read-model channels, nothing over
// the network) and happen only on a gesture: opening ⌘K warms the five
// families whose answers are the teasers, and opening a question reads that
// one family if it is not already here. No polling. An artist or persona
// switch drops the whole cache (a stale answer must never be painted under a
// new artist's name).
//
// Explore's own family reads are reused when they are already on the page, so
// opening ⌘K on Ask costs nothing.

import { FAMILY_LOADERS } from './rerun.js';
import { investigationAnswer } from './answer.js';
import { cleanParams } from './ask.js';
import { loadFindingsVM } from '../../adapters/findings-adapter.js';
import { loadExploreReleasesVM, loadExploreSongsVM } from '../../adapters/explore-adapter.js';

/** The families whose answers are the palette's teasers (the Ask landing's own set). */
export const TEASER_FAMILIES = Object.freeze(['growth', 'timing', 'outliers', 'pitching', 'geo']);

function _fresh(state) {
  return {
    accountId: state.activeArtistId || null,
    personaId: state.selectedPersonaId || null,
    status: null,
    families: {},
    pending: {},
    findings: null,
    releases: [],
    songs: [],
    answers: {},
  };
}

/** askCacheOf(state) → the cache for the CURRENT artist and persona (reset when either moved). */
export function askCacheOf(state) {
  if (!state || typeof state !== 'object') return null;
  const c = state.askCache;
  if (!c || c.accountId !== (state.activeArtistId || null) || c.personaId !== (state.selectedPersonaId || null)) {
    state.askCache = _fresh(state);
  }
  // Explore's own reads for this artist, when they are on the page already.
  const ex = state.explore && state.explore.families;
  if (ex && state.exploreLoadedFor === state.activeArtistId) {
    for (const id of Object.keys(ex)) {
      if (state.askCache.families[id] === undefined && ex[id] !== undefined && ex[id] !== null) {
        state.askCache.families[id] = ex[id];
      }
    }
  }
  return state.askCache;
}

/** The family's raw payload, or `undefined` while it has not been read. */
export function cachedFamily(state, family) {
  const c = askCacheOf(state);
  if (!c) return undefined;
  return Object.prototype.hasOwnProperty.call(c.families, family) ? c.families[family] : undefined;
}

/**
 * cachedAnswer(state, family, params) → the family's answer, memoised per
 * (family, chips), or `undefined` while the payload has not been read.
 */
export function cachedAnswer(state, family, params) {
  const c = askCacheOf(state);
  if (!c) return undefined;
  const raw = cachedFamily(state, family);
  if (raw === undefined) return undefined;
  const key = family + '|' + JSON.stringify(cleanParams(family, params || {}));
  if (!Object.prototype.hasOwnProperty.call(c.answers, key)) {
    c.answers[key] = investigationAnswer(family, raw, params);
  }
  return c.answers[key];
}

/**
 * ensureAskFamily(state, family) → Promise<boolean> (true when a read landed
 * for the artist that asked). A second call while the read is in flight does
 * not start another one.
 */
export async function ensureAskFamily(state, family) {
  const c = askCacheOf(state);
  const fn = FAMILY_LOADERS[family];
  if (!c || !fn || !c.accountId) return false;
  if (c.families[family] !== undefined || c.pending[family]) return false;
  c.pending[family] = true;
  const accountId = c.accountId;
  const raw = await Promise.resolve(fn(accountId, c.personaId))
    .catch(() => ({ unread: true }));
  const now = askCacheOf(state);
  if (!now || now !== c || now.accountId !== accountId) return false;
  delete c.pending[family];
  c.families[family] = raw;
  return true;
}

/**
 * ensureAskCache(state) → Promise<void>. The warm read ⌘K fires: the teaser
 * families, the findings roster (for "why did X rise" questions) and the
 * release and song lists the question text is matched against.
 */
export async function ensureAskCache(state) {
  const c = askCacheOf(state);
  if (!c || !c.accountId) return;
  if (c.status === 'loading' || c.status === 'ready') return;
  c.status = 'loading';
  const accountId = c.accountId;
  const jobs = TEASER_FAMILIES.map((f) => ensureAskFamily(state, f).catch(() => false));
  jobs.push(loadFindingsVM(accountId).then((vm) => { if (state.askCache === c) c.findings = vm; }).catch(() => {}));
  jobs.push(loadExploreReleasesVM(accountId).then((r) => { if (state.askCache === c) c.releases = Array.isArray(r) ? r : []; }).catch(() => {}));
  jobs.push(loadExploreSongsVM(accountId).then((s) => { if (state.askCache === c) c.songs = Array.isArray(s) ? s : []; }).catch(() => {}));
  await Promise.all(jobs);
  if (state.askCache === c) c.status = 'ready';
}

/** The release and song lists a typed question is matched against (Explore's, when loaded). */
export function askLists(state) {
  const c = askCacheOf(state) || {};
  const rel = Array.isArray(state && state.exploreReleases) && state.exploreReleases.length ? state.exploreReleases : (c.releases || []);
  const songs = Array.isArray(state && state.exploreSongs) && state.exploreSongs.length ? state.exploreSongs : (c.songs || []);
  return { releases: rel, songs };
}
