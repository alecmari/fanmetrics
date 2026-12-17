// adapters/explore-adapter.js — Explore's IPC-facing reads for the question
// chassis.
//
// S9 · U1 (excision), docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3/§2.4: the
// series-builder half of this adapter is DELETED. What lived here and is gone:
// the two normalization modes (indexed-100 / per-follower) and their series
// math, followerLevelSeriesByPlatform, buildSeriesMovement, buildOverlayTrace,
// buildExploreOverlayVM, the correlation SHELF builders
// (distinctCorrelationCandidates / buildCorrelationShelfVM /
// correlationPairKeys) and applyLagShift, buildMultiplesPanels,
// buildRankedDeltaVM, and buildCompareOverlayVm. Every one of them fed a
// canvas that no longer exists (screens/explore/view.js draws the two
// segments and five family bodies — no builder rail, no mode switcher, no
// heat matrix), so each was I/O and math whose output was thrown away: an E-6
// violation, not dead weight to be kept "just in case". The capabilities'
// dispositions are recorded in §2.3 — the heat matrix and lag shift are
// superseded by the timing family's spoken `lag` chip; Compare returns as a
// fresh §2.6 segment, not as a resurrection of this glue.
//
// What SURVIVES, and why each one has a live caller:
//   loadExploreScopeVM            → the chassis scope row (question-bar.js).
//   loadExploreSongsVM            → the geo family's `song` chip option feed.
//   loadExploreReleasesVM         → the lift family's `release` chip option feed.
//
// Put compatibility/shape logic here (adapters), never in the view — CLAUDE.md.
// No view imports, no app.js import: this module's only edges are lib.js and
// two sibling adapters, so the DAG stays acyclic.
import { loadWorkspaceVM } from './workspace-adapter.js';
import { listAccountsRaw, basePlatform as _basePlatform } from './accounts-adapter.js';

// ── U-50 · THE SCOPE ROW ────────────────────────────────────────────────────
// EXPLORE-REFINED.html:596-613 `renderScopes()`. The question-grammar chassis
// itself displays NO measured value; the scope row is its one data read, and
// PORT-MAP §U-50's Data-source line names exactly two calls for it:
// `window.api.v2.workspace.load` (the artist the analysis is scoped to) and
// `window.api.accounts.list` (which platforms this workspace actually has).
//
// WHY accounts.list AND NOT the family's own declared list: the artifact bakes
// a per-family platform-logo row. Ported literally, that row would print a
// TikTok mark for a workspace that has never connected TikTok — a claim about
// a connection that does not exist. The declared list (families.js's
// FAMILY_PLATFORMS) stays the family's own scope declaration; this adapter
// supplies the intersecting set of platforms the workspace really has, and
// question-bar.js intersects them. Nothing is invented and nothing is dropped:
// where the account list cannot be read, `basePlatforms` is `null` (unread) —
// never `[]`, which would read as "connected: none".

/**
 * loadExploreScopeVM(accountId) →
 *   {
 *     artistName: string|null,     // null = no active workspace (typed absent)
 *     basePlatforms: string[]|null // null = the account list could not be read
 *   }
 *
 * `basePlatforms` is de-duplicated and BASE-keyed (`instagram_2` → `instagram`)
 * because the scope row prints one mark per platform, not one per account —
 * the compound keys themselves stay distinct everywhere they matter.
 * Never throws: every failure resolves to a typed-absent shape.
 */
export async function loadExploreScopeVM(accountId) {
  let artistName = null;
  let workspaceHit = null;
  try {
    const ws = await loadWorkspaceVM();
    const artists = (ws && Array.isArray(ws.artists)) ? ws.artists : [];
    const id = accountId || (ws && ws.activeArtistId) || null;
    workspaceHit = artists.filter((a) => a.id === id)[0] || null;
    if (workspaceHit && workspaceHit.name) artistName = workspaceHit.name;
  } catch (_) { /* artistName stays null — the row states the absence */ }

  // A222 FIX — `window.api.accounts.list()` is the LEGACY per-account store;
  // in this (v2-era) workspace it resolves fine and returns an EMPTY
  // snapshot (`{accounts:[], revision:0}`, verified live), which read through
  // the old code below exactly like a genuine unreadable-store failure:
  // `basePlatforms` stayed `null` and the scope row printed "connections
  // unread" on a workspace that plainly has connections — the Evidence rail
  // on the SAME screen lists them, and Connections itself shows 16
  // connections, 12 ok. The workspace VM's own artist object (fetched above,
  // for artistName) already carries the real set on `enabledPlatforms` — no
  // new IPC channel, just reading the field this adapter already read.
  // `listAccountsRaw()` is kept as a fallback for a workspace shape that
  // still relies on the legacy store, so no other caller of this VM regresses.
  let basePlatforms = null;
  if (workspaceHit && Array.isArray(workspaceHit.enabledPlatforms) && workspaceHit.enabledPlatforms.length) {
    const seen = [];
    for (const key of workspaceHit.enabledPlatforms) {
      const base = _basePlatform(key);
      if (base && seen.indexOf(base) < 0) seen.push(base);
    }
    basePlatforms = seen;
  } else {
    try {
      const { accounts } = await listAccountsRaw();
      const hit = (accounts || []).filter((a) => a && a.id === accountId)[0] || null;
      if (hit) {
        const cfg = (hit && hit.platforms) || {};
        const seen = [];
        for (const [key, entry] of Object.entries(cfg)) {
          if (!entry || entry.enabled !== true) continue;
          const base = _basePlatform(key);
          if (base && seen.indexOf(base) < 0) seen.push(base);
        }
        basePlatforms = seen;
      }
    } catch (_) { /* basePlatforms stays null — "connections unread", not "none" */ }
  }

  return { artistName, basePlatforms };
}

// ── U-50 · THE `geo.song` OPTION FEED ───────────────────────────────────────
// §4 D-07's verdict, verbatim: the geo family renders "the awaiting-collector
// typed absent state, with EVERY cfg option disabled carrying its own reason."
// That verdict presumes options EXIST — a chip popover with no rows at all can
// never render the disabled-with-a-reason state the density floor requires,
// and the port shipped exactly that empty list because nothing fed
// `state.exploreSongs`.
//
// The feed is the workspace's OWN release catalog (`window.api.v2.discography.load`,
// the same read model U-51's growth family ranks) — real titles, no synthesis.
//
// S9 · U5 (live-QA verify) — `ok` IS NOW PRESENCE-DERIVED, PER ARTIST.
//
// It used to be a hard-coded `false` on every entry, on the reasoning that no
// PASSIVE collector captures per-song geography. That reasoning is about the
// collector; the chip's question is about the STORE, and the two stopped
// agreeing the moment hand-captured Apple Music windows landed in
// `release_geo` (23 rows across 3 releases on the 2026-08-23 capture day —
// §2.2's "geo GOES LIVE, STATIC"). A hard-coded false told an artist WITH
// captured geography that there was none, which is the same class of untruth
// as inventing one.
//
// The presence signal is `loadReleaseGeoAll` — ONE bulk read
// (`window.api.v2.audience.releaseGeo(accountId, null)`), not one per release,
// and the SAME read the geo family's own body draws from (E-9: one read, many
// doors; the chip and the canvas can never disagree about which songs have
// geography). Every id it names is `ok:true`; every other release stays
// disabled with its own reason.
//
// THREE STATES, NEVER TWO. A geo read that does not land is not "no capture
// yet" — that would merge a failed read with a measured absence. Such an entry
// carries an explicit `why`, which families.js's `note` prints in place of the
// captured/not-captured pair.
//
// Streaming is ARTIST-LEVEL: `personaId` is never passed here (CLAUDE.md), and
// this call is the one place the chassis touches the catalog.

/**
 * loadExploreSongsVM(accountId) → `[{ id, title, ok, why? }] | null`
 *
 * `null` = the catalog could not be read (no channel, no artist, a throw) —
 * never `[]`, which would read as "this workspace has released nothing".
 * An album/EP entity contributes its MEMBER tracks rather than itself: the
 * question is "where did {song}'s streams come from", and an album is not a
 * song. A standalone release contributes itself. Ids are de-duplicated so a
 * track that appears both standalone and as a member cannot list twice.
 */
// perf-17: the songs feed and the releases feed are fired in the same tick by
// Explore's route load and both read the whole catalog. One in-flight read per
// artist serves both; nothing is kept after it settles, so a later call always
// reads the store again (no staleness window).
const _discoInFlight = new Map();
function _discographyShared(accountId) {
  const key = String(accountId);
  const live = _discoInFlight.get(key);
  if (live) return live;
  const p = Promise.resolve().then(() => window.api.v2.discography.load(accountId));
  _discoInFlight.set(key, p);
  const clear = () => { if (_discoInFlight.get(key) === p) _discoInFlight.delete(key); };
  p.then(clear, clear);
  return p;
}

export async function loadExploreSongsVM(accountId) {
  if (!accountId) return null;
  if (!window.api?.v2?.discography?.load) return null;
  let raw = null;
  try {
    raw = await _discographyShared(accountId);
  } catch (_) {
    return null;  // unread — the chip popover states that, it does not guess
  }
  const releases = raw && Array.isArray(raw.releases) ? raw.releases : null;
  if (!releases) return null;

  // The per-song geography PRESENCE set. `null` means the read did not land —
  // distinct from an empty set, which means it landed and found nothing.
  let geoIds = null;
  let geoUnits = new Map();
  if (window.api?.v2?.audience?.releaseGeo) {
    try {
      const all = await window.api.v2.audience.releaseGeo(accountId, null);
      const songs = all && Array.isArray(all.songs) ? all.songs : null;
      if (songs) {
        geoUnits = new Map();
        for (const sg of songs) {
          if (!sg || sg.releaseId == null || !sg.geo || sg.geo.available !== true) continue;
          const ps = (Array.isArray(sg.geo.platforms) ? sg.geo.platforms : []).filter((q) => q && Array.isArray(q.scopes) && q.scopes.length);
          const keys = ps.map((q) => String(q.platformKey || ''));
          // The unit the window's rows hold: Apple stores plays, Spotify streams.
          const key = ['applemusic', 'apple', 'spotify'].find((k) => keys.indexOf(k) >= 0) || keys[0] || '';
          geoUnits.set(String(sg.releaseId), key === 'spotify' ? 'streams' : (key === 'applemusic' || key === 'apple') ? 'plays' : 'listeners');
        }
        geoIds = new Set(
          songs
            .filter((sg) => sg && sg.releaseId != null && sg.geo && sg.geo.available === true)
            .map((sg) => String(sg.releaseId)),
        );
      }
    } catch (_) {
      geoIds = null;  // unread — the entries say so rather than claiming absence
    }
  }

  const out = [];
  const seen = new Set();
  const push = (r) => {
    if (!r) return;
    const id = r.id == null ? null : String(r.id);
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    if (!id || !title || seen.has(id)) return;
    seen.add(id);
    if (geoIds === null) {
      out.push({
        id,
        title,
        ok: false,
        why: 'geography not read',
      });
      return;
    }
    out.push({ id, title, ok: geoIds.has(id), unit: geoUnits.get(id) || null });
  };
  for (const r of releases) {
    if (r && r.isGroup && Array.isArray(r.members) && r.members.length) {
      for (const m of r.members) push(m);
    } else {
      push(r);
    }
  }
  return out;
}


/**
 * loadExploreReleasesVM(accountId) → `[{ id, title, date, ok }] | null`
 *
 * S9 · U3 — the lift family's `release` chip option feed.
 *
 * `null` = the catalog could not be read (no channel, no artist, a throw) —
 * never `[]`, which would read as "this workspace has released nothing".
 *
 * RELEASE-LEVEL, not track-level, and that is the opposite choice from
 * `loadExploreSongsVM` above for a reason: geography answers "where did this
 * SONG's streams come from" (an album is not a song), while lift answers "did
 * this RELEASE move my streams" (an EP is exactly the kind of thing that
 * would). A grouped release contributes ITSELF; its members do not appear
 * separately.
 *
 * `ok` is "a release date is on record" — the anchor a before-and-after window
 * is measured from, and the only thing this list can honestly assert without
 * running the comparison. Whether the window is COMPUTABLE is a different fact
 * discovered by computing it, answered in the answer register with the read
 * model's own typed reason (screens/explore/families/lift.js's header).
 * Newest first, so the chip opens on the releases most likely to be asked
 * about.
 */
export async function loadExploreReleasesVM(accountId) {
  if (!accountId) return null;
  if (!window.api?.v2?.discography?.load) return null;
  let raw = null;
  try {
    raw = await _discographyShared(accountId);
  } catch (_) {
    return null;  // unread — the chip popover states that, it does not guess
  }
  const releases = raw && Array.isArray(raw.releases) ? raw.releases : null;
  if (!releases) return null;
  const out = [];
  const seen = new Set();
  for (const r of releases) {
    const id = r && r.id != null ? String(r.id) : null;
    const title = r && typeof r.title === 'string' ? r.title.trim() : '';
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const date = r.releaseDate == null ? null : String(r.releaseDate).slice(0, 10);
    out.push({ id, title, date, ok: !!date });
  }
  out.sort((a, b) => {
    if (a.date === b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date < b.date ? 1 : -1;
  });
  return out;
}
