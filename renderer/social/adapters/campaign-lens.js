// adapters/campaign-lens.js — Campaign mode (LEAN variant), the localStorage
// lens described in docs/handoffs/CAMPAIGN-SPEC.md, reconciled by
// BUILD-PLAN-FABLE.md §1/§2 to the LEAN scope:
//
//   "artist-scoped context strip + Promo Timeline + manual end
//    (auto-suspend-on-switch falls out of artist-scoping for free; the
//    auto-suspend-at-day-N+1 FSM is the CUTTABLE part)"
//
// So this module deliberately does NOT implement:
//   - the peek/"View catalog" toggle (D5's in-memory campaignPeek flag)
//   - the auto-suspend-at-Day-N+1 popover (Extend/End)
//   - a SUSPENDED-but-reopenable tri-state
// It DOES implement the part of D5 that costs nothing extra and that the
// reconciliation explicitly keeps: artist-scoped suspend. A campaign started
// under artist A simply does not show/reframe while a DIFFERENT artist is
// active — comparing `artistId` to the live `activeArtistId` at read time,
// with zero extra state and zero event on the artist-switch path (exactly
// the mechanism CAMPAIGN-SPEC §1.6 describes for the FSM's "artist-switch
// suspend", reused here as the WHOLE story instead of one branch of one).
//
// Storage: five flat localStorage scalars (NOT a JSON blob — mirrors the
// existing sa_route/sa_artist/sa_persona convention so a partial/corrupt
// value never breaks JSON.parse), NOT a `campaigns` table (no migration —
// BUILD-PLAN §2 "Campaign storage = localStorage lens", CLAUDE.md "no new
// tables"). Keys are GLOBAL scalars (matches CAMPAIGN-SPEC §1.1 — "exactly
// ONE active campaign per workspace at a time"); the artist id is stored
// alongside them so a render-time comparison against the active artist is
// the entire "does this artist currently see the campaign" rule.
//
// Derived fields (dayN / isActive) are NEVER stored — they are wall-clock-
// derived and must be recomputed on every read (the ctx-rebuilt-each-render
// rule: a value frozen at load would show "Day 4" forever).

export const CAMPAIGN_RELEASE_KEY = 'sa_campaign_release_id';
export const CAMPAIGN_ARTIST_KEY = 'sa_campaign_artist_id';
export const CAMPAIGN_START_KEY = 'sa_campaign_start';
export const CAMPAIGN_LENGTH_KEY = 'sa_campaign_length';
export const CAMPAIGN_MARKER_KEY = 'sa_campaign_marker';

export const DEFAULT_CAMPAIGN_LENGTH_DAYS = 21;

// Routes where the campaign context strip + per-screen reframe apply (D14 —
// DATA SCREENS ONLY). Settings/Connections/Health/Sync/Scrapers/Export/Team/
// Roster/Compare/Live/post-detail are deliberately excluded — the strip is a
// data-screen affordance, not a global mode banner.
// S4-U2: 'dashboard' → 'today' (THE HOME SWAP — Today is Dashboard's direct
// successor and carries the same class of artist-scoped metrics content).
// 'trends'/'calendar' predate this swap (retired at S2-X4/S3-T4 respectively)
// and are left as-is, out of this brief's scope (same posture the S4-U2
// comment above already established for stale pre-swap route names in this
// Set — harmless no-ops since state.route is never those values again).
// S5-M4: 'discography'/'release-detail'/'playlisting' are retired the same
// way — 'music' replaces all three (added below) so the campaign strip keeps
// rendering on the Streaming lane's one remaining surface.
export const CAMPAIGN_DATA_ROUTES = new Set([
  'today', 'trends', 'discography', 'release-detail', 'posts', 'calendar', 'playlisting', 'music',
]);

// Today, as a local 'YYYY-MM-DD' string — NEVER `new Date(epochMs)` math, which
// is the TZ-off-by-one class of bug this codebase has already hit once (held
// defect G19, formatDateLabel). Computed from local Y/M/D parts so "today" is
// the user's calendar day, not a UTC-shifted one.
export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Day N = 1 on the start date, incrementing once per local calendar day.
// Both sides are parsed as UTC-midnight instants of the SAME 'YYYY-MM-DD'
// convention, so the subtraction is a pure calendar-day count immune to DST.
function _daysBetweenIso(startIso, endIso) {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  const end = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.round((end - start) / 86400000);
}

/**
 * campaignDayN(campaign) → integer Day N (1-based), or null if the campaign
 * lacks a valid startDate.
 */
export function campaignDayN(campaign) {
  if (!campaign || !campaign.startDate) return null;
  const diff = _daysBetweenIso(campaign.startDate, todayISO());
  if (diff == null) return null;
  return diff + 1;
}

/**
 * loadCampaignLens() → { releaseId, artistId, startDate, lengthDays, marker } | null
 *
 * Reads the five flat scalars. A campaign missing releaseId/startDate/
 * lengthDays is corrupt (partial write, manually-edited localStorage) and is
 * treated as none — never a half-populated object that renders garbage.
 */
export function loadCampaignLens() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const releaseId = localStorage.getItem(CAMPAIGN_RELEASE_KEY);
    if (!releaseId) return null;
    const startDate = localStorage.getItem(CAMPAIGN_START_KEY) || null;
    const lengthDays = Number(localStorage.getItem(CAMPAIGN_LENGTH_KEY)) || 0;
    if (!startDate || !lengthDays) return null; // corrupt/partial → treat as none
    return {
      releaseId,
      artistId: localStorage.getItem(CAMPAIGN_ARTIST_KEY) || null,
      startDate,
      lengthDays,
      marker: localStorage.getItem(CAMPAIGN_MARKER_KEY) || '',
    };
  } catch (_) {
    return null;
  }
}

/**
 * startCampaign({ releaseId, artistId, lengthDays, marker }) → the new lens
 * object, ALSO persisted to localStorage. Written eagerly (atomic with the
 * user action), mirroring the existing PERSONA_KEY inline-write pattern
 * rather than folding into a generic persistState() tick.
 */
export function startCampaign({ releaseId, artistId, lengthDays, marker }) {
  const lens = {
    releaseId: String(releaseId),
    artistId: artistId != null ? String(artistId) : null,
    startDate: todayISO(),
    lengthDays: Number.isInteger(lengthDays) && lengthDays > 0 ? lengthDays : DEFAULT_CAMPAIGN_LENGTH_DAYS,
    marker: marker ? String(marker) : '',
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CAMPAIGN_RELEASE_KEY, lens.releaseId);
      if (lens.artistId) localStorage.setItem(CAMPAIGN_ARTIST_KEY, lens.artistId);
      else localStorage.removeItem(CAMPAIGN_ARTIST_KEY);
      localStorage.setItem(CAMPAIGN_START_KEY, lens.startDate);
      localStorage.setItem(CAMPAIGN_LENGTH_KEY, String(lens.lengthDays));
      if (lens.marker) localStorage.setItem(CAMPAIGN_MARKER_KEY, lens.marker);
      else localStorage.removeItem(CAMPAIGN_MARKER_KEY);
    }
  } catch (_) { /* ignore local storage write failures — in-memory lens still applies this render */ }
  return lens;
}

/**
 * endCampaign() — clears all five keys. Manual-end only in the LEAN scope
 * (no auto-suspend timer); the caller (handlers.js) gates this behind a
 * confirm so an accidental click can't wipe the lens.
 */
export function endCampaign() {
  try {
    if (typeof localStorage === 'undefined') return;
    for (const k of [CAMPAIGN_RELEASE_KEY, CAMPAIGN_ARTIST_KEY, CAMPAIGN_START_KEY, CAMPAIGN_LENGTH_KEY, CAMPAIGN_MARKER_KEY]) {
      localStorage.removeItem(k);
    }
  } catch (_) { /* ignore */ }
}

/**
 * isCampaignActiveForArtist(campaign, activeArtistId) → boolean.
 *
 * The WHOLE artist-scoping mechanism (LEAN's replacement for the FSM's
 * SUSPENDED state): a campaign started under a different artist simply
 * reads as inactive for the current one. No event, no extra state — just
 * this comparison, re-evaluated every render.
 */
export function isCampaignActiveForArtist(campaign, activeArtistId) {
  if (!campaign) return false;
  if (!campaign.artistId || !activeArtistId) return false;
  return String(campaign.artistId) === String(activeArtistId);
}

/**
 * nearestExportWindow(spanDays, windows) → the EXPORT_WINDOWS entry whose
 * `.days` is closest to spanDays (ties broken toward the smaller window).
 * `windows` is passed in (rather than imported) so this module has no
 * dependency on screens/export/** — the caller (app.js's recap→export
 * handler) already imports EXPORT_WINDOWS for its own use and passes it
 * through, keeping this module's only concern the campaign lens itself.
 */
export function nearestExportWindow(spanDays, windows) {
  const list = Array.isArray(windows) && windows.length ? windows : [{ days: 7 }];
  let best = list[0];
  let bestDiff = Math.abs(spanDays - best.days);
  for (const w of list) {
    const diff = Math.abs(spanDays - w.days);
    if (diff < bestDiff) { best = w; bestDiff = diff; }
  }
  return best;
}

/**
 * buildCampaignReframe(campaign, activeArtistId) → the ctx.campaign object
 * every data-screen adapter/view can read (releaseId/marker/startDate/dayN/
 * lengthDays), or null when there's no campaign, it belongs to a different
 * artist, or the lens is corrupt. This is the ONE composite key threaded
 * into the ctx builder (app.js) — screens that don't consult it render
 * exactly as they do today (purely additive).
 */
export function buildCampaignReframe(campaign, activeArtistId) {
  if (!isCampaignActiveForArtist(campaign, activeArtistId)) return null;
  const dayN = campaignDayN(campaign);
  if (dayN == null) return null;
  return {
    releaseId: campaign.releaseId,
    marker: campaign.marker || '',
    startDate: campaign.startDate,
    dayN,
    lengthDays: campaign.lengthDays,
  };
}
