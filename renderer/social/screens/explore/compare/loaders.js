// screens/explore/compare/loaders.js — S9 · U5, THE COMPARE SEGMENT'S READS.
//
// Every `window.api` call the Compare segment makes lives here, and nothing
// else does: no HTML, no derivation, no wall clock. Each loader is null-honest
// at its own source — it returns its documented `unread` shape rather than
// throwing — so a failed read renders "could not be read", never an empty list
// that would read as "nothing happened" (the posture every family loader in
// screens/explore/families/** already takes).
//
// E-9 · ONE READ, MANY DOORS. Not one line of new derivation opens here.
// Every subject universe and every series Compare draws is ANOTHER DOOR on a
// read model that already powers a shipped screen:
//
//   posts    · the picker rows      → `loadContentVM` (post-history read; the
//                                     same rows Content's Library draws, so a
//                                     caption/thumbnail/figure can never
//                                     disagree between the two surfaces)
//              the panel series     → `v2.cohortTrajectories.load` (the same
//                                     read Investigations' `trajectories`
//                                     family draws, day-0 aligned BY THE READ
//                                     MODEL — this file never computes an age)
//   releases · the picker rows      → `v2.discography.load` (Music › Catalog)
//              the panel series     → `v2.discography.releaseDetail` (Music ›
//                                     Release detail's own chart)
//   hashtags · cohorts + the menu   → `compare.load` split:'hashtag', shaped by
//                                     the surviving `shapeComparePage`
//   comparability · the ledger      → `compare.load` (§2.3: "the ledger renders
//                                     in Compare's evidence rail, same compare
//                                     read")
//
// PERSONA SCOPE (CLAUDE.md, and §2.6's own subject ruling). Posts and hashtags
// are SOCIAL and take `personaId`. Releases are STREAMING and are ARTIST-LEVEL:
// no loader below forwards a persona to a discography read, and there is no
// code path that could. Persona is a SCOPE, never a subject (§2.6d).
//
// Imports: lib.js + two sibling ADAPTERS (content/discography/compare), never a
// view and never handlers.js — the module DAG stays acyclic.

import { loadContentVM } from '../../../adapters/content-adapter.js';
import { loadDiscographyVM, loadReleaseDetailVM } from '../../../adapters/discography-adapter.js';
import { loadDashboardVM } from '../../../adapters/dashboard-adapter.js';
import { shapeComparePage } from '../../../adapters/compare-adapter.js';

/** The frozen "the read did not land" shape, one per loader family. */
const UNREAD_SERIES = Object.freeze({
  unread: true, byPostId: Object.freeze({}), totalEligiblePosts: 0, suppressedCohortCount: 0,
});
const UNREAD_RELEASES = Object.freeze({ unread: true, releases: Object.freeze([]) });
const UNREAD_LEDGER = Object.freeze({ unread: true, ledger: null, generatedAt: null });
const UNREAD_HASHTAGS = Object.freeze({ unread: true, page: null });

function _api() {
  return typeof window !== 'undefined' && window.api ? window.api : null;
}

/**
 * `compare.load` returns `{ ok:true, data: CompareVM }` per the IPC contract,
 * but the read model's own EMPTY_COMPARE is a bare `{ ok:true, … }`. Both
 * shapes are unwrapped HERE — a compatibility decision, and therefore an
 * adapter-layer one, never a view's.
 */
function _unwrapCompare(resp) {
  if (!resp || typeof resp !== 'object') return null;
  if (resp.ok === false) return null;
  if (resp.data && typeof resp.data === 'object') return resp.data;
  return resp;
}

async function _compareLoad(accountId, opts) {
  const api = _api();
  const fn = api && api.compare && api.compare.load;
  if (typeof fn !== 'function') return null;
  try {
    return _unwrapCompare(await fn(accountId, opts || null));
  } catch (_) {
    return null;
  }
}

// ── POSTS · the picker universe ──────────────────────────────────────────────

/**
 * loadComparePostUniverse(accountId, personaId) → the CONTENT VM.
 *
 * Deliberately the whole content VM and not a slimmed copy of it: the shared
 * filter store's own predicates (`passPost`) read `vm.personaOf`, `vm.windows`
 * and `vm.anchor` off exactly this object, so handing Compare anything less
 * would force a SECOND, private projection of the same selections — which is
 * the one thing §2.6a forbids ("the SHARED filter store re-projected — never a
 * private filter set").
 */
export async function loadComparePostUniverse(accountId, personaId) {
  if (!accountId) return null;
  try {
    return await loadContentVM(accountId, { personaId: personaId || null });
  } catch (_) {
    return null;
  }
}

// ── POSTS · the panel series ─────────────────────────────────────────────────

/**
 * loadComparePostSeries(accountId, personaId) →
 *   `{ unread, byPostId: { [postId]: postEntry }, totalEligiblePosts,
 *      suppressedCohortCount }`
 *
 * `postEntry` is the read model's own `_buildPostEntry` shape — `{ postId,
 * platform, basePlatform, caption, publishedAt, pointCount, thin, series }`
 * where every series point carries `{ dayOffset, capturedAt, views, likes,
 * comments, engagementRate }`. **`dayOffset` is the READ MODEL's** (it aligns
 * each capture against that post's own `published_at`); nothing in the renderer
 * subtracts two dates to invent one.
 *
 * A post the read did not surface simply has no entry, and the panel for it
 * states that in its own words. It is NEVER back-filled from the latest-value
 * row — a point is not a trajectory.
 */
export async function loadComparePostSeries(accountId, personaId) {
  if (!accountId) return { ...UNREAD_SERIES, byPostId: {} };
  const api = _api();
  const fn = api && api.v2 && api.v2.cohortTrajectories && api.v2.cohortTrajectories.load;
  if (typeof fn !== 'function') return { ...UNREAD_SERIES, byPostId: {} };
  try {
    const raw = await fn(accountId, { personaId: personaId || null });
    const cohorts = raw && Array.isArray(raw.cohorts) ? raw.cohorts : null;
    if (!cohorts) return { ...UNREAD_SERIES, byPostId: {} };
    const byPostId = {};
    for (const c of cohorts) {
      for (const p of (Array.isArray(c.posts) ? c.posts : [])) {
        if (p && p.postId != null) byPostId[String(p.postId)] = p;
      }
    }
    return {
      unread: false,
      byPostId,
      totalEligiblePosts: Number.isFinite(Number(raw.totalEligiblePosts)) ? Number(raw.totalEligiblePosts) : 0,
      suppressedCohortCount: Number.isFinite(Number(raw.suppressedCohortCount)) ? Number(raw.suppressedCohortCount) : 0,
    };
  } catch (_) {
    return { ...UNREAD_SERIES, byPostId: {} };
  }
}

// ── POSTS · the per-follower denominator ─────────────────────────────────────

/**
 * loadCompareFollowers(accountId) → `{ unread, byPlatformKey: { [pk]:
 *   { followers, source } } }`.
 *
 * The ONLY denominator source for the per-follower normalization chip, and it
 * is the dashboard read's own follower figure with its own provenance
 * (`followersSource`) carried along. A platform whose follower count is `null`
 * (never captured) yields NO entry — the chip refuses for that subject rather
 * than dividing by a number nobody measured. That refusal is the whole point of
 * §2.6b's "never a fabricated denominator".
 */
export async function loadCompareFollowers(accountId) {
  if (!accountId) return { unread: true, byPlatformKey: {} };
  try {
    const vm = await loadDashboardVM(accountId);
    const cards = vm && Array.isArray(vm.platformCards) ? vm.platformCards : null;
    if (!cards) return { unread: true, byPlatformKey: {} };
    const byPlatformKey = {};
    for (const c of cards) {
      if (!c || !c.platformKey) continue;
      if (c.followers == null || !Number.isFinite(Number(c.followers)) || Number(c.followers) <= 0) continue;
      byPlatformKey[String(c.platformKey)] = {
        followers: Number(c.followers),
        source: c.followersSource || null,
      };
    }
    return { unread: false, byPlatformKey };
  } catch (_) {
    return { unread: true, byPlatformKey: {} };
  }
}

// ── RELEASES · the picker universe (ARTIST-LEVEL — no personaId) ─────────────

/**
 * loadCompareReleaseUniverse(accountId) → `{ unread, releases }`.
 *
 * `releases` is the discography adapter's own `mapRelease` shape. Group parents
 * (manual album/EP groupings) are kept: an EP is exactly the kind of thing a
 * release comparison is about, and the release-detail read answers for it.
 */
export async function loadCompareReleaseUniverse(accountId) {
  if (!accountId) return { ...UNREAD_RELEASES, releases: [] };
  try {
    const vm = await loadDiscographyVM(accountId);
    if (!vm || !Array.isArray(vm.releases)) return { ...UNREAD_RELEASES, releases: [] };
    return { unread: false, releases: vm.releases };
  } catch (_) {
    return { ...UNREAD_RELEASES, releases: [] };
  }
}

/**
 * loadCompareReleaseDetail(accountId, releaseId) → the release-detail VM, or
 * `null` when the read did not land. One call per selected release (≤5, the
 * G-6 budget), and the caller caches by id so re-selecting never re-reads.
 */
export async function loadCompareReleaseDetail(accountId, releaseId) {
  if (!accountId || releaseId == null) return null;
  try {
    return await loadReleaseDetailVM(accountId, releaseId);
  } catch (_) {
    return null;
  }
}

// ── HASHTAGS · cohorts, the menu, and the ledger in one read ────────────────

/**
 * loadCompareHashtags(accountId, { personaId, metric, tagA, tagB }) →
 *   `{ unread, page }` where `page` is `shapeComparePage`'s output:
 *   `{ cohortA, cohortB, availableTags, overlapCount, overlapPctA/B, disjoint,
 *      ledger, metric, metricLabel, … }`.
 *
 * `shapeComparePage` is the U1 survivor and is used VERBATIM — the cohort
 * medians, the thin/noData flags and the per-platform partition are its rules,
 * not a second implementation of them.
 */
export async function loadCompareHashtags(accountId, opts = {}) {
  if (!accountId) return { ...UNREAD_HASHTAGS };
  const raw = await _compareLoad(accountId, {
    split: 'hashtag',
    personaId: opts.personaId || null,
    metric: opts.metric || null,
    hashtagA: opts.tagA || null,
    hashtagB: opts.tagB || null,
  });
  if (!raw) return { ...UNREAD_HASHTAGS };
  const page = shapeComparePage(raw, {
    metric: opts.metric || undefined,
    split: 'hashtag',
    platforms: [],
    exclusive: false,
    combinePlatforms: false,
  });
  return { unread: false, page };
}

/**
 * loadCompareLedger(accountId, personaId) → `{ unread, ledger, generatedAt }`.
 *
 * The accuracy ledger, resurrected (§2.3) as Compare's comparability receipt:
 * a TRUE partition of this workspace's social-post universe — how many posts
 * were captured, how many grouped into cross-post events, and how each of the
 * rest was accounted for. It is read for the POSTS and HASHTAGS modes, whose
 * subjects live in that universe. It is deliberately NOT read for RELEASES:
 * a receipt about social posts says nothing about how comparable two releases
 * are, and printing it there would be a fact in the wrong room.
 */
export async function loadCompareLedger(accountId, personaId) {
  if (!accountId) return { ...UNREAD_LEDGER };
  const raw = await _compareLoad(accountId, { personaId: personaId || null });
  if (!raw || !raw.ledger) return { ...UNREAD_LEDGER };
  return { unread: false, ledger: raw.ledger, generatedAt: raw.generatedAt || null };
}
