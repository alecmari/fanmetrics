// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// renderer/social/adapters/connections-adapter.js — WU-B11, TRACK-B §5.2
//
// Maps ConnectionStatus DTOs (OAuth/API platforms) and capture-sync data
// (streaming + pitching platforms) into a unified card list for the
// Connections screen.
//
// Section architecture:
//   OFFICIAL API  — platforms connected via OAuth / System-User-token / API keys.
//                   Statuses come from window.api.connections.list() (token-free DTOs).
//   CAPTURE-SYNC  — platforms synced via the Electron capture window.
//                   Streaming (spotify, apple, amazon, pandora) and pitching
//                   (groover, submithub, dailyplaylists) statuses are derived
//                   from the v2:sync:load read model (stream_imports + pitch_submissions).
//
// NOTE: Spotify appears in BOTH sections:
//   - Official API card: Spotify client-credentials OAuth connector status
//   - Capture card:  Spotify for Artists capture-window sync status
//   These are different data sources and both are shown.
//
// ConnectionCardVM (view-model for one card row):
//   {
//     platform:      string   — canonical platform key
//     accountId:     string   — 'app' for workspace-level, assetId for per-artist
//     displayName:   string   — human-readable label
//     section:       'api' | 'capture'
//     authModel:     'meta'|'loopback'|'client_cred'|'twitch'|'keyless'|'frozen'|'capture'
//     captureKind:   'streaming' | 'pitching' | null  — for capture section only
//     connected:     boolean
//     expired:       boolean
//     freshness:     string   — human label ("Synced via capture · 2h ago", etc.)
//     lastError:     string|null
//     scopes:        string[]
//     prereqBlocked: boolean
//     prereqNote:    string
//     rowCount:      number|null  — for capture platforms
//   }

import { relativeLabel, basePlatform as baseOf } from '../lib.js';
import {
  toIsoDate, daysBetween, addDays, newestDate, observeWorkspaceCaptureDate, observeCaptureDateForArtist,
  claimDatasetClockForPage,
} from './_shared/dataset-clock.js';
import {
  newestCaptureDate, regradeAgainstCadence, kindFreshness, audienceLoadKindRows, staleKinds,
  formatStaleKindsNote,
} from './_shared/freshness.js';
import { dspRaw } from './_shared/format.js';

// ── Platform metadata ──────────────────────────────────────────────────────────

const PLATFORM_META = {
  instagram:  { displayName: 'Instagram',   authModel: 'meta_oauth',    prereqBlocked: false, prereqNote: '' },
  facebook:   { displayName: 'Facebook',    authModel: 'meta_oauth',    prereqBlocked: false, prereqNote: '' },
  tiktok:     { displayName: 'TikTok',      authModel: 'tiktok_oauth',  prereqBlocked: false, prereqNote: 'Register your sandbox redirect URI: http://127.0.0.1:<port>/callback in the TikTok developer app.' },
  youtube:    { displayName: 'YouTube',     authModel: 'loopback',    prereqBlocked: false, prereqNote: '' },
  twitch:     { displayName: 'Twitch',      authModel: 'twitch',      prereqBlocked: false, prereqNote: '' },
  soundcloud: { displayName: 'SoundCloud',  authModel: 'client_cred', prereqBlocked: false, prereqNote: '' },
  spotify:    { displayName: 'Spotify',     authModel: 'client_cred', prereqBlocked: false, prereqNote: '' },
  bluesky:    { displayName: 'Bluesky',     authModel: 'keyless',     prereqBlocked: false, prereqNote: '' },
  twitter:    { displayName: 'X (Twitter)', authModel: 'frozen',      prereqBlocked: true,  prereqNote: 'Coverage paused — historical data preserved. Re-adding X is a future project.' },
};

// Capture-window platforms. Order = display order in the capture section.
// These are grouped: streaming first, pitching second.
const CAPTURE_PLATFORMS = [
  { key: 'spotify',        displayName: 'Spotify for Artists',      kind: 'streaming' },
  { key: 'apple',          displayName: 'Apple Music for Artists',   kind: 'streaming' },
  { key: 'amazon',         displayName: 'Amazon Music for Artists',  kind: 'streaming' },
  { key: 'pandora',        displayName: 'Pandora AMP',               kind: 'streaming' },
  { key: 'groover',        displayName: 'Groover',                   kind: 'pitching' },
  { key: 'submithub',      displayName: 'SubmitHub',                 kind: 'pitching' },
  { key: 'dailyplaylists', displayName: 'Daily Playlists',           kind: 'pitching' },
];

// Apple CSV data may land as 'applemusic' — alias to 'apple' for lookup.
const CAPTURE_KEY_ALIASES = {
  apple: ['apple', 'applemusic'],
};

// Platforms whose API connector is blocked (status frozen).
const BLOCKED_PLATFORMS = new Set(['twitter']);

// ── Freshness helpers ─────────────────────────────────────────────────────────

// DEEP-033: the local `_relativeLabel` (which returned null on empty input and
// leaked "undefined"/"null" into any unguarded interpolation downstream) is
// gone; we use the consolidated `relativeLabel` from lib.js (accepts ms|ISO|
// null, never throws). Both call sites here intentionally branch on "no
// timestamp" to substitute their own connected-but-undated copy, so they pass
// `null` as the emptyLabel to keep that branch detectable rather than printing
// a bare "—".

function _relativeFromIso(isoOrNull) {
  if (!isoOrNull) return null;
  return relativeLabel(isoOrNull, null);
}

function _freshnessLabel(dto) {
  if (!dto.connected) return dto.lastError ? 'Reconnect needed' : 'Not connected';
  if (dto.expiresAt != null && dto.expiresAt < Date.now()) return 'Expired — reconnect';
  const ago = relativeLabel(dto.lastPolledAt, null);
  if (ago) return `Last synced ${ago}`;
  return 'Connected';
}

function _captureFreshnessLabel(lastSyncedAt, status, rowCount, hasCatalog) {
  // Truly-never: no sync history at all.
  // SPS-1: a platform can be synced (status !== 'never' OR rowCount > 0) yet
  // carry a null lastSyncedAt — e.g. SubmitHub, whose pitch rows store a
  // non-ISO date that the read model suppresses (ACC-2). In that case we must
  // NOT print "Never synced" beside a green "Synced" chip. Show a connected-
  // but-undated label instead.
  const isSynced = status !== 'never' || (typeof rowCount === 'number' && rowCount > 0);
  if (!isSynced) {
    // SYNC-YT-1 / TAX-2 used to return 'In catalog' here. That is a fact about
    // the CATALOG, not about this row's sync freshness, and returning it in the
    // freshness slot made the row print the same two words twice once the
    // status column adopted them too (PX-empty-13/14). The catalog fact is now
    // carried by the view's own `_catalogNoteLine`, keyed off the `inCatalog`
    // flag this same builder already sets — nothing is lost, and the freshness
    // slot goes back to answering only "when did this last sync?".
    void hasCatalog;
    return 'Never synced';
  }
  const ago = _relativeFromIso(lastSyncedAt);
  if (ago) return `Synced via capture · ${ago}`;
  return 'Synced via capture';
}

function _isExpired(dto) {
  return dto.connected && dto.expiresAt != null && dto.expiresAt < Date.now();
}

// ── Token-state derivation (P4-2) ─────────────────────────────────────────────
//
// The secret-store DTO alone (connected / expiresAt) cannot distinguish a
// live token from one Meta has silently revoked (Graph code 190) or one that
// is merely being rate-limited (Graph codes 4/17/32) — the store still holds
// the same credential in both cases, and `connections:list` never persists a
// `lastError` from a live Graph call (see electron/meta/client.js's
// _classifyGraphError → 'meta_token_invalid' | 'meta_rate_limited' |
// 'meta_transient'). That signal is real, though: src/scrapers/instagram.js
// and facebook.js re-throw it verbatim into the run's `error_message`
// ("INSTAGRAM_AUTH_REQUIRED — Meta token invalid…", "…API_ERROR:
// meta_rate_limited"), which IS queryable today via window.api.activity.load
// (no new IPC channel). This derivation is a best-effort read of the most
// recent Instagram/Facebook run's error text — never a hard source of truth,
// always additional context layered over the authoritative connected/expired
// DTO fields.
//
// Window is deliberately short (recent few runs only): a throttle from two
// days ago is stale news once the next successful run supersedes it.
const TOKEN_INVALID_RE = /meta_token_invalid|Meta token invalid/i;
const TOKEN_RATE_LIMIT_RE = /meta_rate_limited/i;

/**
 * Scan recent activity runs for the most recent Instagram/Facebook run whose
 * error text signals a Graph revocation or throttle. Returns null when no
 * matching run is found (the DTO's own connected/expired fields are then the
 * only signal — the honest default).
 *
 * @param {object[]} recentRuns  ActivityRun[] (already unscoped/all-artists)
 * @param {string} platform      'instagram' | 'facebook'
 * @returns {{ kind: 'revoked'|'throttled', at: string|null }|null}
 */
function _latestMetaRunSignal(recentRuns, platform) {
  if (!Array.isArray(recentRuns)) return null;
  // Runs are returned newest-first by the read model; still guard order
  // defensively by comparing startedAt rather than assuming array order.
  let best = null;
  for (const run of recentRuns) {
    if (!run || run.status !== 'failed') continue;
    const base = run.basePlatform || run.platformKey || '';
    if (base !== platform) continue;
    const msg = String(run.errorMessage || '');
    let kind = null;
    if (TOKEN_INVALID_RE.test(msg)) kind = 'revoked';
    else if (TOKEN_RATE_LIMIT_RE.test(msg)) kind = 'throttled';
    if (!kind) continue;
    const at = run.startedAt || null;
    if (!best || (at && (!best.at || at > best.at))) best = { kind, at };
  }
  return best;
}

/**
 * Forward-looking countdown label ("in 5 days" / "in 18 hours" / "in a few
 * minutes"). Distinct from lib.js relativeLabel, which is PAST-facing only
 * (a future timestamp there falls through to "just now" — wrong here). Absent
 * or already-past timestamps return null so the caller can fall back to its
 * own honest copy instead of printing a negative countdown.
 *
 * @param {number|null} expiresAt  epoch ms
 * @returns {string|null}
 */
function _expiryCountdownLabel(expiresAt) {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
  const diffMs = expiresAt - Date.now();
  if (diffMs <= 0) return null;
  const hours = Math.ceil(diffMs / (60 * 60 * 1000));
  if (hours < 1) return 'in less than an hour';
  if (hours < 24) return `in ${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.ceil(hours / 24);
  return `in ${days} day${days === 1 ? '' : 's'}`;
}

// "Expiring soon" window mirrors electron/meta/oauth.js USER_TOKEN_EXPIRY_WINDOW_MS
// (7 days) — the amber reconnect surface should agree with the backend's own
// silent-refresh cutoff rather than inventing a second threshold.
const META_EXPIRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Derive the 4-state Meta token-state VM for one Instagram/Facebook card.
 * Pure function of the DTO + (optional) recent-runs signal — never makes an
 * IPC call itself.
 *
 * @param {object} dto         ConnectionStatus (token-free)
 * @param {object[]} recentRuns  ActivityRun[] (unscoped), or null/omitted
 * @returns {{
 *   state: 'connected'|'expiring'|'revoked'|'throttled'|'not_connected',
 *   expiresAt: number|null,
 *   expiresInLabel: string|null,
 *   signalAt: string|null,
 * }}
 */
export function deriveMetaTokenState(dto, recentRuns) {
  const platform = dto && (dto.platform === 'facebook' ? 'facebook' : 'instagram');
  const signal = _latestMetaRunSignal(recentRuns, platform);

  if (!dto || !dto.connected) {
    return { state: 'not_connected', expiresAt: null, expiresInLabel: null, signalAt: null };
  }

  // Revocation is authoritative the moment it's seen — Meta doesn't "un-revoke"
  // a token; the credential must be re-pasted/re-authorized regardless of what
  // the (now-stale) stored expiresAt says.
  if (signal && signal.kind === 'revoked') {
    return { state: 'revoked', expiresAt: dto.expiresAt ?? null, expiresInLabel: null, signalAt: signal.at };
  }

  // Throttle is transient — the credential itself is fine, so this NEVER
  // downgrades a connected card to "reconnect needed". It only adds a calm
  // "retries automatically" note; the state itself stays 'throttled' so the
  // view can pick distinct (non-error) copy and colors.
  if (signal && signal.kind === 'throttled') {
    return { state: 'throttled', expiresAt: dto.expiresAt ?? null, expiresInLabel: null, signalAt: signal.at };
  }

  const expiresAt = typeof dto.expiresAt === 'number' ? dto.expiresAt : null;
  if (expiresAt != null) {
    if (expiresAt < Date.now()) {
      // A hard-expired user token behaves like a revocation from the user's
      // point of view (silentRefreshPageToken would have already tried and
      // fallen through to the dialog server-side) — same state, no signal.
      return { state: 'revoked', expiresAt, expiresInLabel: null, signalAt: null };
    }
    if (expiresAt - Date.now() <= META_EXPIRY_WINDOW_MS) {
      return { state: 'expiring', expiresAt, expiresInLabel: _expiryCountdownLabel(expiresAt), signalAt: null };
    }
  }

  return { state: 'connected', expiresAt, expiresInLabel: null, signalAt: null };
}

/**
 * Derive the TikTok credential-state VM. TikTok has no persisted revoked/
 * throttled signal today (unlike Meta, the scraper's TIKTOK_AUTH_REQUIRED
 * path doesn't distinguish rotation from a first-time missing key) — the
 * honest binary is exactly what the stored DTO already says: connected
 * (a real refresh token is stored) or not (the app owner's actual current
 * state: TikTok developer-app keys were rotated and nobody has re-entered
 * them yet, so this reads "key required — re-enter after rotation" rather
 * than a generic "not connected").
 *
 * @param {object} dto  ConnectionStatus for the tiktok platform
 * @returns {{ state: 'connected'|'key_required' }}
 */
export function deriveTiktokKeyState(dto) {
  if (dto && dto.connected) return { state: 'connected' };
  return { state: 'key_required' };
}

// ── DTO → API card view-model ─────────────────────────────────────────────────

/**
 * Map a single ConnectionStatus DTO to a card view-model.
 * @param {object} dto  ConnectionStatus (token-free from IPC)
 * @returns {ConnectionCardVM}
 */
export function dtoToCardVM(dto) {
  const platform = String(dto.platform || '');
  const accountId = String(dto.accountId || '');
  // DEEP-053: a compound key like "instagram_2" (a second linked account) must
  // resolve its meta/label via the stripped base key — mirroring lib.js
  // getPlatformMeta — instead of falling through to the Unknown/blocked
  // fallback. This is the connections-local PLATFORM_META catalog (a different
  // shape than lib.js's), so we strip the key here rather than import lib's map.
  const basePlatform = platform.replace(/_\d+$/, '');
  const meta = PLATFORM_META[platform] || PLATFORM_META[basePlatform] || {
    displayName: platform || 'Unknown',
    authModel: 'blocked',
    prereqBlocked: true,
    prereqNote: 'Unknown platform',
  };

  // Blocked/frozen status keys off the base platform too, so "twitter_2" is
  // treated as the same frozen connector as "twitter".
  const isBlocked = BLOCKED_PLATFORMS.has(platform) || BLOCKED_PLATFORMS.has(basePlatform);
  const expired = _isExpired(dto);

  return {
    platform,
    accountId,
    displayName: meta.displayName,
    section: 'api',
    authModel: isBlocked ? 'frozen' : meta.authModel,
    captureKind: null,
    connected: Boolean(dto.connected),
    expired,
    // Raw epoch-ms expiry (token-free — the DTO builder never carries a raw
    // token here, only the numeric expiresAt) so P4-2's token-state derivation
    // can compute an "expiring soon" countdown without a second IPC round-trip.
    // null when the DTO has none (never-expiring Page token / not connected).
    expiresAt: (typeof dto.expiresAt === 'number') ? dto.expiresAt : null,
    freshness: _freshnessLabel(dto),
    lastError: dto.lastError || null,
    scopes: Array.isArray(dto.scopes) ? dto.scopes.slice() : [],
    prereqBlocked: isBlocked || Boolean(meta.prereqBlocked),
    prereqNote: meta.prereqNote || '',
    rowCount: null,
  };
}

/**
 * Map an array of ConnectionStatus DTOs to API card view-models.
 * Injects placeholder entries for platforms that are configured but have no
 * stored credential yet.
 *
 * @param {object[]} dtos  ConnectionStatus[] from IPC
 * @returns {ConnectionCardVM[]}
 */
export function dtosToCardVMs(dtos) {
  const seen = new Set();
  const vms = [];

  for (const dto of (dtos || [])) {
    const key = `${dto.platform}:${dto.accountId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    vms.push(dtoToCardVM(dto));
  }

  // Inject never-connected placeholders for platforms not yet in the list.
  // Order: IG, FB, TikTok, YouTube, Twitch, SoundCloud, Spotify, Bluesky, Twitter.
  const PLATFORM_ORDER = [
    'instagram', 'facebook', 'tiktok', 'youtube',
    'twitch', 'soundcloud', 'spotify', 'bluesky', 'twitter',
  ];

  // App-level platforms get exactly ONE card each regardless of accountId.
  const APP_LEVEL = new Set(['soundcloud', 'spotify', 'twitch', 'bluesky', 'twitter']);
  // DEEP-031: presence is keyed by BOTH the exact platform AND its stripped
  // base key. A real second-account card like "tiktok_2" (which S4 will start
  // emitting; rendered defensively here via DEEP-053) therefore marks the base
  // "tiktok" as present, so the loop below does NOT also inject a confusing
  // empty "tiktok" placeholder beside it. The compound card itself is a
  // legitimate second-account card and is never replaced by a placeholder
  // (placeholders are only appended for fully-absent base platforms).
  const platformsPresent = new Set();
  for (const v of vms) {
    platformsPresent.add(v.platform);
    platformsPresent.add(v.platform.replace(/_\d+$/, ''));
  }

  for (const platform of PLATFORM_ORDER) {
    if (platformsPresent.has(platform)) continue;
    platformsPresent.add(platform);
    vms.push(dtoToCardVM({
      platform,
      accountId: 'app',
      connected: false,
      expiresAt: null,
      lastError: null,
      scopes: [],
      lastPolledAt: null,
    }));
  }

  return vms;
}

// ── Capture platform → capture card view-model ───────────────────────────────

/**
 * Map a capture platform entry (from sync read model) to a capture card VM.
 * @param {object} cp  CAPTURE_PLATFORMS entry { key, displayName, kind }
 * @param {object|null} row  sync read model platform row (streaming) or pitch row
 * @returns {ConnectionCardVM}
 */
function _captureToVM(cp, row) {
  const status = row && row.status !== 'never' ? row.status : 'never';
  const lastSyncedAt = row ? row.lastSyncedAt : null;
  const rowCount = row && typeof row.rowCount === 'number' ? row.rowCount : null;
  // SYNC-YT-1: catalog awareness only applies to streaming services (pitch rows
  // never carry it). A connected platform doesn't need the neutral catalog state.
  const connected = status !== 'never' || (typeof rowCount === 'number' && rowCount > 0);
  const hasCatalog = !!(row && row.hasCatalog) && cp.kind === 'streaming';
  const inCatalog = !connected && hasCatalog;

  return {
    platform: cp.key,
    accountId: 'app',
    displayName: cp.displayName,
    section: 'capture',
    authModel: 'capture',
    captureKind: cp.kind,
    connected,
    // SYNC-YT-1 / TAX-2: a neutral "in catalog" state — there's real catalog
    // data for this service but no capture/CSV sync. The view renders a neutral
    // "In catalog" chip (NOT a green "Synced", NOT a muted "Not synced").
    inCatalog,
    expired: false,
    freshness: _captureFreshnessLabel(lastSyncedAt, status, rowCount, hasCatalog),
    lastError: null,
    scopes: [],
    prereqBlocked: false,
    prereqNote: '',
    rowCount,
  };
}

/**
 * Build the capture section card array from sync read model data.
 * Always returns all 7 capture platform cards; status reflects actual sync history.
 *
 * @param {object} syncRaw  result of window.api.v2.sync.load(accountId)
 * @returns {ConnectionCardVM[]}
 */
export function buildCaptureVMs(syncRaw) {
  // Index streaming platforms by their key (with alias support for apple).
  const streamByKey = new Map();
  for (const p of (syncRaw && Array.isArray(syncRaw.platforms) ? syncRaw.platforms : [])) {
    if (p && p.platformKey) streamByKey.set(String(p.platformKey), p);
  }

  // Index pitching platforms by key.
  const pitchByKey = new Map();
  for (const p of (syncRaw && Array.isArray(syncRaw.pitchPlatforms) ? syncRaw.pitchPlatforms : [])) {
    if (p && p.platformKey) pitchByKey.set(String(p.platformKey), p);
  }

  return CAPTURE_PLATFORMS.map((cp) => {
    let row = null;
    if (cp.kind === 'streaming') {
      const aliases = CAPTURE_KEY_ALIASES[cp.key] || [cp.key];
      for (const alias of aliases) {
        const candidate = streamByKey.get(alias);
        if (!candidate) continue;
        if (!row || String(candidate.lastSyncedAt || '') > String(row.lastSyncedAt || '')) {
          row = candidate;
        }
      }
    } else {
      row = pitchByKey.get(cp.key) || null;
    }
    return _captureToVM(cp, row);
  });
}

// ── Top-level VM loader ──────────────────────────────────────────────────────

/**
 * Load the full Connections screen view-model.
 * @param {string|null} accountId  active artist account ID (for capture status)
 * @returns {{ apiVMs: ConnectionCardVM[], captureVMs: ConnectionCardVM[] }}
 */
export async function loadConnectionsVM(accountId) {
  let apiDtos = [];
  let syncRaw = null;
  let recentRuns = [];
  // W6-FIX B-7: `apiDtos` used to collapse THREE distinct states into the
  // same `[]` — the API missing, the call throwing, and a genuine successful
  // read that happens to return zero rows — so the view could never tell "the
  // catalogue did not answer" apart from "this workspace really has none".
  // `apiCatalogueOk` is true ONLY when the call actually resolved to a real
  // array; the view branches its empty state on this, not on `apiVMs.length`.
  let apiCatalogueOk = false;

  // API connections (OAuth / System-User / client-creds).
  try {
    if (
      typeof window !== 'undefined' &&
      window.api &&
      window.api.connections &&
      typeof window.api.connections.list === 'function'
    ) {
      const result = await window.api.connections.list();
      if (Array.isArray(result)) {
        apiDtos = result;
        apiCatalogueOk = true;
      }
    }
  } catch (_) {
    apiDtos = [];
  }

  // P4-2: recent activity runs, UNSCOPED (no accountId) — Connections is a
  // workspace-level screen covering every artist's assets, so the Meta
  // token-state derivation below must see failures across all artists, not
  // just the active one. Best-effort only: on any failure the token-state
  // cards fall back to the DTO's own connected/expiresAt fields (never a hard
  // dependency, never blocks the rest of the screen).
  try {
    if (
      typeof window !== 'undefined' &&
      window.api &&
      window.api.activity &&
      typeof window.api.activity.load === 'function'
    ) {
      const activityRaw = await window.api.activity.load({ limit: 40 });
      recentRuns = Array.isArray(activityRaw && activityRaw.runs) ? activityRaw.runs : [];
    }
  } catch (_) {
    recentRuns = [];
  }

  // Capture sync status (stream_imports + pitch_submissions via sync read model).
  if (
    accountId &&
    typeof window !== 'undefined' &&
    window.api &&
    window.api.v2 &&
    window.api.v2.sync &&
    typeof window.api.v2.sync.load === 'function'
  ) {
    try {
      syncRaw = await window.api.v2.sync.load(accountId);
    } catch (_) {
      syncRaw = null;
    }
  }

  const apiVMs = dtosToCardVMs(Array.isArray(apiDtos) ? apiDtos : []);
  const captureVMs = buildCaptureVMs(syncRaw);

  // PROV-3: annotate API-section cards for platforms that also have active
  // capture-sync data. This cross-section linkage prevents the misleading
  // "Spotify API — Not connected" label when streams are in fact collected
  // via the Capture Sync path. The annotation is non-destructive: connected
  // status is NOT changed, only a captureNote string is added.
  const connectedCaptureKeys = new Set(
    captureVMs
      .filter((cv) => cv.connected)
      .map((cv) => cv.platform)
  );

  // SYNC-YT-1 / TAX-2: base streaming services that carry catalog streams
  // (release_metric_points) per the sync read model. YouTube has no capture
  // card here (it's an API/loopback platform), so without this its API card
  // reads a false "Not connected"/"Never" despite 26K+ catalog streams. Flag
  // such API cards as inCatalog so the view shows a neutral "In catalog" state.
  const catalogBaseKeys = new Set();
  for (const p of (syncRaw && Array.isArray(syncRaw.platforms) ? syncRaw.platforms : [])) {
    if (p && p.hasCatalog && p.platformKey) catalogBaseKeys.add(String(p.platformKey));
  }

  for (const vm of apiVMs) {
    if (connectedCaptureKeys.has(vm.platform)) {
      vm.captureNote = 'Data collected via Capture Sync';
    }
    // Catalog-only annotation: only when there's no capture-sync data (the
    // captureNote wins) and the API card is not itself connected. The read
    // model already folds youtubemusic→youtube / applemusic→apple, so the base
    // platform key matches the API card platform.
    if (
      !vm.captureNote &&
      !vm.connected &&
      catalogBaseKeys.has(vm.platform)
    ) {
      // Flag only. The freshness label is NOT overwritten any more: it kept
      // this row's honest "Not connected" from ever being readable and made the
      // status column and the freshness line print identical words
      // (PX-empty-13/14). The view renders the catalog fact as its own
      // disclosure line off this flag.
      vm.inCatalog = true;
    }
  }

  // P4-2: token-state cards. Keyed off the base platform (a compound key like
  // "instagram_2" gets its OWN token-state card, derived from ITS OWN DTO —
  // never folded into the primary account's card).
  for (const vm of apiVMs) {
    const base = vm.platform.replace(/_\d+$/, '');
    if (base === 'instagram' || base === 'facebook') {
      vm.tokenState = deriveMetaTokenState(
        { platform: base, connected: vm.connected, expiresAt: vm.expiresAt },
        recentRuns,
      );
    } else if (base === 'tiktok') {
      vm.tiktokKeyState = deriveTiktokKeyState({ connected: vm.connected });
    }
  }

  // W6-FIX B-7: named per the real cause, not inferred by the view from
  // `apiVMs.length` (which cannot tell "did not answer" from "answered zero").
  return { apiVMs, captureVMs, apiCatalogueUnavailable: !apiCatalogueOk };
}

// Re-export for backwards compatibility (handlers.js uses loadConnectionsVM
// and the old vm shape was { vms: [...] }; handlers were updated when the
// view was redesigned — this export is the new canonical form).
export { CAPTURE_PLATFORMS };

// ── Row summary (2026-09-24 optimize-16 · Creds T) ──────────────────────────
//
// Settings › API connections draws ONE compact row per service with ONE plain
// sentence answering "do I need to do anything?". Deciding those words from
// the card VM is display shaping, so it lives here, not in the view.
//
// Every branch reads only fields the VM already carries — nothing here claims
// a connection or data state the VM does not support:
//   connected / expired / lastError / tokenState / tiktokKeyState  (the DTO)
//   captureNote / inCatalog                                        (sync read)
//   authModel / section                                            (catalogue)
// A service that by design needs no key is never toned as a problem (absent
// is not zero, and "not connected" is not a fault for it).
//
// Shape:
//   { tone: 'good'|'warn'|'bad'|'muted',
//     sentence: string,            the one status line
//     detail: string,              an optional secondary fact ('' for none)
//     group: 'setup'|'none',       'none' = the "No setup needed" group
//     verb: string|null }          trailing disclosure button words, or null
//                                  when the row has nothing to open

// Services this app reads only from an owner-exported CSV (no capture family,
// no key the app needs). Keyed off the base platform.
export const CSV_ONLY_PLATFORMS = Object.freeze(['soundcloud', 'youtubemusic']);

const _OAUTH_MODELS = new Set(['meta', 'meta_oauth', 'tiktok_oauth', 'loopback']);

export function connectionRowSummary(vm, remedy = null) {
  const v = vm || {};
  const base = String(v.platform || '').replace(/_\d+$/, '');
  const model = v.authModel;
  const oauth = _OAUTH_MODELS.has(model);
  const fresh = String(v.freshness || '').trim();
  // A freshness label only adds a fact when it carries a WHEN.
  const freshDetail = /\bago\b|synced/i.test(fresh) && !/never/i.test(fresh) ? fresh : '';
  const catalogDetail = v.inCatalog ? 'Catalog streams already collected for this service' : '';

  if (model === 'frozen') {
    return { tone: 'muted', sentence: 'Paused — nothing to set up', detail: v.prereqNote || '', group: 'none', verb: null };
  }
  if (model === 'blocked') {
    return { tone: 'muted', sentence: 'Not supported in this app', detail: '', group: 'none', verb: null };
  }
  if (v.section === 'capture') {
    return v.connected
      ? { tone: 'good', sentence: 'Collected by capture', detail: freshDetail, group: 'none', verb: 'Details…' }
      : { tone: 'muted', sentence: 'Collected by capture — not captured yet', detail: '', group: 'none', verb: 'Details…' };
  }
  if (model === 'keyless') {
    return v.connected
      ? { tone: 'good', sentence: 'Public API — no key needed', detail: '', group: 'none', verb: null }
      : { tone: 'muted', sentence: 'Public API — not answering', detail: '', group: 'none', verb: null };
  }
  if (model === 'twitch') {
    return v.connected
      ? { tone: 'good', sentence: 'Connected', detail: freshDetail, group: 'setup', verb: null }
      : { tone: 'muted', sentence: 'Set up under App services, below', detail: '', group: 'setup', verb: null };
  }

  if (v.connected) {
    const verb = model === 'client_cred' ? 'Change key…' : 'Manage…';
    const ts = v.tokenState && v.tokenState.state;
    if (ts === 'revoked') {
      return { tone: 'bad', sentence: 'Access revoked — reconnect to resume', detail: '', group: 'setup', verb };
    }
    if (remedy) {
      return { tone: remedy.tone || 'warn', sentence: remedy.label || 'Needs attention', detail: '', group: 'setup', verb };
    }
    if (v.expired) {
      return { tone: 'warn', sentence: 'Sign-in expired — reconnect', detail: '', group: 'setup', verb };
    }
    if (ts === 'expiring') {
      const when = v.tokenState.expiresInLabel ? ` · expires ${v.tokenState.expiresInLabel}` : ' · expires soon';
      return { tone: 'warn', sentence: `Connected${when}`, detail: freshDetail, group: 'setup', verb };
    }
    if (ts === 'throttled') {
      return { tone: 'good', sentence: 'Connected — Meta is slowing requests, retrying on its own', detail: freshDetail, group: 'setup', verb };
    }
    return {
      tone: 'good',
      sentence: model === 'client_cred' ? 'Key saved' : 'Connected',
      detail: freshDetail,
      group: 'setup',
      verb,
    };
  }

  // Not connected.
  if (v.lastError) {
    return { tone: 'warn', sentence: 'Needs reconnecting', detail: '', group: 'setup', verb: 'Set up…' };
  }
  if (v.captureNote) {
    return { tone: 'muted', sentence: 'Collected by capture — no key needed', detail: '', group: 'none', verb: 'Add key…' };
  }
  if (CSV_ONLY_PLATFORMS.includes(base)) {
    return {
      tone: 'muted',
      sentence: v.inCatalog ? 'Imported from CSV — no key needed' : 'CSV import only — no key needed',
      detail: '',
      group: 'none',
      verb: 'Add key…',
    };
  }
  return {
    tone: 'muted',
    sentence: oauth
      ? 'Not connected — sign in to collect automatically'
      : 'Not connected — add a key to collect automatically',
    detail: catalogDetail,
    group: 'setup',
    verb: 'Set up…',
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// U-60 · THE PORT — the capture-surface board behind CONNECTIONS-REFINED.html
// ═════════════════════════════════════════════════════════════════════════════
//
// CONTRACT: CONNECTIONS-REFINED.html (run-start SHA, read-only in the owner's
// checkout). Anchors ported here: CONNS :677 (derived uid) · LANES :941 ·
// view state :947 · passes() :949 · meter() :981 · stampOf()/oldestOf()
// :960-973 · chips() :1098 · cadenceText() :1113 · railFoot() :1064 ·
// WINDOWS :692 · WIN_DAYS = 30 :619 · the absent pitch cards :1259-1266.
//
// Everything above this banner is the LEGACY connections adapter (WU-B11). It
// is pinned by eight test files and is left byte-identical apart from the two
// added imports; the port is ADDITIVE and shares no name with it.
//
// FRAMING (register W5, RUL-10) — carried verbatim into the VM so no view can
// paraphrase it away: capture-first v2. Social scraping runs only on the
// collector node; THIS DEVICE OFFERS ONLY HUMAN-DRIVEN "for Artists" capture.
// The writer is named as "the currently designated writer" — never a machine
// name.
//
// ADAPTER RULES (CLAUDE.md): this is the only async boundary for the
// Connections chassis. It imports lib.js and adapters/_shared/** ONLY. It
// reads NO wall clock (RUL-08): every gap, every window and every rail axis is
// anchored to the newest capture date the workspace actually holds.
//
// ─── RECORDED DEVIATIONS (L1) — data-source translations, logged, not redesigns
//
//   D-U60-1  THE FRESHNESS BOARD ARRIVES FLATTENED, AND THE FLATTENING DROPS
//            FIELDS. The port map's data-source line describes
//            freshness-board-read-model's own per-connection shape
//            ({basePlatform, sourceTier, lastCapturedSyncedAt, lastAttemptError,
//            alsoCapturedBy, lock, …}). What `window.api.team.coordLoad()`
//            actually returns is electron/team/controller.js's
//            _flattenFreshnessBoard() projection: {accountId, platformKey,
//            personaId, lane, artistName, personaName, lastSyncedAt (EPOCH MS,
//            renamed), syncedByDeviceId, syncedByLabel, source, status,
//            rowCount, captureOutcome}. `basePlatform`, `lastAttemptError`,
//            `alsoCapturedBy`, `lock`, `cadenceDaysByBasePlatform` and
//            `coordinationOnline` are NOT reachable through the channel.
//            Consequences, each honest rather than reconstructed:
//              · basePlatform is re-derived with lib.js's own basePlatform()
//                (the same `_\d+$` strip the board uses) — a mechanical
//                re-derivation of a dropped field, not an invented one;
//              · the peer-dedup chip has NO count and renders its absent form
//                (peerRowsDeduped: null). `syncedByLabel` survives, so the
//                chip can still name the peer that won;
//              · coordinationOnline is unreachable, so the D-10 gate is read
//                off the CALL rather than the flag (see D-U60-4).
//
//   D-U60-2  ROW COUNT: `Number(conn.rowCount || 0)` IN THE FLATTENER COERCES
//            A NEVER-CAPTURED null BACK TO 0. freshness-board-read-model.js
//            emits `rowCount: null` for a never-captured connection and its own
//            comment (HARD-023) names that coercion as the S3-owned defect.
//            Electron is out of lane tonight, so the port recovers the
//            distinction from the field that DID survive: `status === 'never'`
//            means not-captured (rowCount forced back to null), and a 0 under
//            any other status is a CAPTURED ZERO. That is exactly the chip's
//            required captured-zero-vs-not-captured split, derived rather than
//            fabricated. Morning item: fix the coercion at controller.js:544.
//
//   D-U60-3  PERSONA COMES FROM THE READ MODEL, NOT FROM A HANDLE REGEX. The
//            artifact derives its persona split from three hardcoded handles
//            (`MRP_HANDLES`, :764). coordLoad carries a real `personaId` /
//            `personaName` per connection and v2.personas.list is one call
//            away. Same ruling as U-30's D-U30-1: deriving what is already
//            recorded would be synthesis (L2).
//
//   D-U60-4  THE D-10 GATE IS READ OFF THE CALL, NOT OFF A FLAG. `team.*` is
//            the only route to freshness (map §4 D-10) and coordLoad does not
//            return `coordinationOnline`. The gate therefore closes when the
//            namespace is absent, the call throws, or it returns an error
//            envelope / no freshness array. A closed gate renders the freshness
//            lane's typed-absent state NAMING THE GATE — never an empty roster
//            and never a zero.
//
//   D-U60-5  RUN ROWS COME FROM `activity.load`, WHICH HAS NO PLATFORM FILTER,
//            NO DATE RANGE AND A HARD 100-ROW CLAMP (map §4 D-05). The rail
//            therefore reports `earlierCount: null` with `horizonExhausted:
//            true` whenever the payload came back at the clamp — the artifact's
//            "◀ N earlier" renders in its COUNT-UNKNOWN form rather than
//            printing a number the horizon cannot support. `error_code` is not
//            on the run row either (only `errorMessage`), so railFoot's code
//            list renders absent rather than classified here.
//
//   D-U60-6  HEALTH IS THE FRESHNESS BOARD'S OWN GRADE, AND IT HAS A FOURTH
//            STATE. The artifact's `health` is graded from gap_days against a
//            per-connection `health_thresholds` pair that does not exist
//            (§4 D-09). What DOES exist per connection is the board's own
//            status — fresh / due-soon / stale / never — graded against that
//            connection's tier cadence by the read model itself. It maps
//            ok / warn / error, and `never` (plus "no freshness row at all")
//            maps to `null` with a stated reason: a card whose health cannot be
//            graded says so instead of showing a green pip. Three pips plus an
//            ungraded state; the contract question is logged, not designed
//            around.
//
//   D-U60-7  MEDIAN CADENCE IS NOT COMPUTABLE FROM ANY EXISTING CHANNEL, SO
//            `◇ no cadence` IS THE HONEST STATE — see CADENCE_ABSENT_REASON and
//            deriveThresholdsFromCadence() below. D-09's ruling is implemented
//            in full (thresholds ARE derived from the connection's own median
//            cadence, no global constant anywhere), and it returns null today
//            because the input is null today.

// ── The contract's own constants ─────────────────────────────────────────────

/** WIN_DAYS :619 — the rail axis is the 30 days ENDING on the anchor date. */
export const CONNECTIONS_WIN_DAYS = 30;

/**
 * WINDOWS :692, ported verbatim. The artifact's own comment is the rule:
 * "Only Spotify publishes a retention window we can state. Everything else
 * renders the honest unknown state rather than a plausible bar."
 *
 * This is NOT coverage-read-model's PLATFORM_RETENTION (spotify '12mo',
 * tiktok '60d'). That is how long the VAULT holds data; this is how long the
 * artist dashboard still OFFERS it. Substituting one for the other would be a
 * different statistic wearing this one's label.
 */
export const CAPTURE_WINDOWS = Object.freeze({
  spotify: Object.freeze({
    days: 28,
    what: 'age, gender, source of streams, and top cities / countries',
  }),
});

/** ARTIST_SURFACE :639 — the human-driven "for Artists" dashboards. */
export const ARTIST_SURFACES = Object.freeze({
  spotify:      Object.freeze({ name: 'Spotify for Artists',      host: 'artists.spotify.com' }),
  apple:        Object.freeze({ name: 'Apple Music for Artists',   host: 'artists.apple.com' }),
  amazon:       Object.freeze({ name: 'Amazon Music for Artists',  host: 'artists.amazonmusic.com' }),
  pandora:      Object.freeze({ name: 'Pandora AMP',               host: 'amp.pandora.com' }),
  youtubemusic: Object.freeze({ name: 'YouTube Studio',            host: 'studio.youtube.com' }),
  soundcloud:   Object.freeze({ name: 'SoundCloud for Artists',    host: 'soundcloud.com/you/insights' }),
});

/** PITCH_SURFACE :647 — the pitching tier, same anatomy. */
export const PITCH_SURFACES = Object.freeze({
  submithub:      Object.freeze({ name: 'SubmitHub',       host: 'submithub.com' }),
  groover:        Object.freeze({ name: 'Groover',         host: 'groover.co' }),
  dailyplaylists: Object.freeze({ name: 'Daily Playlists', host: 'dailyplaylists.com' }),
});

/** SOCIAL_SET :653 — the set the collector node covers. */
export const NODE_SURFACES = Object.freeze(['instagram', 'facebook', 'tiktok', 'youtube', 'twitch']);

/**
 * NAMES :630. `apple` and `applemusic` are two DISTINCT stored keys sharing one
 * mark — the artifact's own comment: "They are never merged here."
 */
export const CONNECTION_NAMES = Object.freeze({
  amazon: 'Amazon Music', apple: 'Apple Music', applemusic: 'Apple Music',
  dailyplaylists: 'Daily Playlists', facebook: 'Facebook', groover: 'Groover',
  instagram: 'Instagram', pandora: 'Pandora', soundcloud: 'SoundCloud',
  spotify: 'Spotify', submithub: 'SubmitHub', tiktok: 'TikTok', twitch: 'Twitch',
  youtube: 'YouTube', youtubemusic: 'YouTube Music',
});

/** LANES :941 — four, in the artifact's order. `test` is pure. */
export const CONNECTION_LANES = Object.freeze([
  Object.freeze({ id: 'all',     label: 'All surfaces',   test: () => true }),
  Object.freeze({ id: 'artists', label: 'For Artists',    test: (c) => c.lane === 'artists' }),
  Object.freeze({ id: 'pitch',   label: 'Pitching',       test: (c) => c.lane === 'pitch' }),
  Object.freeze({ id: 'node',    label: 'Social sweeps',  test: (c) => c.lane === 'node' }),
]);

/** The six `data-action` values the chassis emits (density floor, verified). */
export const CONNECTION_ACTIONS = Object.freeze(['lane', 'att', 'how', 'step', 'stepnav', 'capture']);

/** The three meter states. Collapsing any two of them is a defect (map §1 U-60). */
export const METER_STATES = Object.freeze(['window', 'window-unknown', 'never-captured']);

// ── The absent-state prose. Named, not improvised at the call site. ──────────

/** D-09 · why no card can print `warn ≥Nd · error ≥Nd`. */
export const THRESHOLDS_ABSENT_REASON =
  'This connection carries no recorded warn/error day thresholds. The freshness board grades it against its own '
  + 'cadence but does not expose the two day-counts, and a single number applied to every platform would be a '
  + 'comparison this product forbids. Nothing is claimed about where the lines sit.';

/** D-09 · why `◇ no cadence` is the state, not an estimate. */
export const CADENCE_ABSENT_REASON =
  'No median cadence is computable for this connection: the freshness lane carries one timestamp, not a series, and '
  + 'the coverage lane carries day totals rather than the capture dates a median needs. An average spacing printed '
  + 'under a median’s label would be a different statistic wearing this one’s name.';

/** D-10 · the gate sentence. It names the gate; it never stands in for a roster. */
export const FRESHNESS_GATE_REASON =
  'Freshness is only reachable through the team coordination namespace, and this workspace did not return a '
  + 'freshness board. No capture dates, cadences or peer records can be read — that is a closed gate, not an empty '
  + 'roster and not a zero.';

/** D-U60-1 · why the peer-dedup chip has no count. */
export const PEER_DEDUP_ABSENT_REASON =
  'The number of peer rows that collapsed to this one is not carried by the freshness channel. The peer that won is '
  + 'named where it is known; how many others were folded behind it is not recorded here.';

/** D-U60-5 · why the rail's earlier-runs mark carries no number. */
export const RUN_HORIZON_ABSENT_REASON =
  'Run history is read at a fixed hundred-row horizon with no platform filter and no date range, so how many runs sit '
  + 'before this window is unknown. The mark says there are earlier runs; it does not count them.';

/** RUL-10 · the framing, carried as data so no view can paraphrase it away. */
export const CAPTURE_FIRST_FRAMING = Object.freeze({
  headline: 'you navigate · app reads',
  body: 'Social sweeps run only on the owner’s Mac. This device offers only human-driven "for Artists" capture: '
    + 'you open the platform’s own artist dashboard, the app reads the page you navigated to, and nothing else is '
    + 'fetched.',
  writer: 'the currently designated writer',
});

// ── Pure classifiers ─────────────────────────────────────────────────────────

/** laneOf :657 — artists ▸ pitch ▸ node, keyed on the BASE platform. */
export function laneOfConnection(base) {
  const b = String(base || '');
  if (Object.prototype.hasOwnProperty.call(ARTIST_SURFACES, b)) return 'artists';
  if (Object.prototype.hasOwnProperty.call(PITCH_SURFACES, b)) return 'pitch';
  return 'node';
}

/** surfaceOf :668. `known:false` is what makes an unnamed surface honest. */
export function surfaceOfConnection(base) {
  const b = String(base || '');
  const s = ARTIST_SURFACES[b] || PITCH_SURFACES[b];
  if (s) return { name: s.name, host: s.host, known: true };
  return { name: CONNECTION_NAMES[b] || b || 'Unknown surface', host: 'the owner’s Mac', known: false };
}

/**
 * passes() :949, ported exactly: lane test ∧ (¬attention ∨ health === 'error').
 * A card whose health could not be graded (D-U60-6) therefore does NOT pass the
 * attention filter — an ungraded connection is not evidence of an error.
 */
export function connectionPasses(conn, view) {
  const laneId = (view && view.lane) || 'all';
  const lane = CONNECTION_LANES.find((l) => l.id === laneId) || CONNECTION_LANES[0];
  if (!lane.test(conn)) return false;
  if (view && view.att) return conn.health === 'error';
  return true;
}

/**
 * oldestOf() :960 — the OLDEST contributing capture, never the newest. A
 * group's staleness is stated by its worst-lagging member; the newest reading
 * would be the dishonest one. Connections with no capture date are skipped
 * rather than sorted as an epoch-zero minimum, and `null` means the group has
 * nothing dated to speak for it.
 */
export function oldestConnection(list) {
  let oldest = null;
  for (const c of (Array.isArray(list) ? list : [])) {
    if (!c || !c.lastCaptureDate) continue;
    if (oldest === null || c.lastCaptureDate < oldest.lastCaptureDate) oldest = c;
  }
  return oldest;
}

/**
 * groupPanel()'s `⊘ filtered out` denominator :1219. Returned as data so the
 * state is REACHABLE: with the attention filter on, a group holding a non-error
 * card reports hidden > 0. The artifact's own failure mode was a panel where
 * only two of the three coverage states could ever occur.
 */
export function connectionGroupCounts(all, shown) {
  const total = Array.isArray(all) ? all.length : 0;
  const visible = Array.isArray(shown) ? shown.length : 0;
  return { total, shown: visible, hidden: Math.max(0, total - visible) };
}

/**
 * meter() :981 — three authored states, one geometry, `!==` on all three pairs.
 *
 *   never-captured  no capture has ever landed → ◇ never captured
 *   window-unknown  the app records no retention window for this source
 *   window          a real, stated window with elapsed / left / fraction
 *
 * ASSUMPTION LOGGED: `elapsed` is days since the last capture measured against
 * the ANCHOR (the newest capture date the workspace holds), not against the
 * machine clock. On a workspace whose newest capture is itself old, every
 * meter reads relative to that date and the board says so — the alternative
 * silently re-dates the whole screen to today.
 */
export function meterOfConnection(conn) {
  if (!conn || !conn.lastCaptureDate) {
    return Object.freeze({
      state: 'never-captured',
      days: null, what: null, elapsed: null, left: null, frac: null, closesOn: null,
    });
  }
  const win = CAPTURE_WINDOWS[conn.basePlatform] || null;
  if (!win) {
    return Object.freeze({
      state: 'window-unknown',
      days: null, what: null, elapsed: conn.gapDays, left: null, frac: null, closesOn: null,
    });
  }
  const elapsed = conn.gapDays;
  if (elapsed == null) {
    // A dated capture whose distance to the anchor is unmeasurable is not a
    // window reading. It falls back to the unknown state rather than to 0.
    return Object.freeze({
      state: 'window-unknown',
      days: win.days, what: win.what, elapsed: null, left: null, frac: null, closesOn: null,
    });
  }
  const left = win.days - elapsed;
  return Object.freeze({
    state: 'window',
    days: win.days,
    what: win.what,
    elapsed,
    left,
    frac: Math.max(0, Math.min(1, elapsed / win.days)),
    closesOn: addDays(conn.lastCaptureDate, win.days),
  });
}

/**
 * D-09, implemented in full: warn/error days are derived from THIS connection's
 * OWN median cadence and from nothing else. No global constant is introduced —
 * grep this file for a day-count literal outside CAPTURE_WINDOWS and there is
 * none. The multipliers are the artifact's own observed ratio (warn at 2×
 * cadence, error at 3×, matching e.g. cadence 7 → warn 14 / error 21 and
 * cadence 5 → warn 10 / error 15 in its own connection rows).
 *
 * Returns null when the cadence is null, which is every connection today
 * (D-U60-7) — the caller then renders `◇ no cadence` and the thresholds chip
 * renders THRESHOLDS_ABSENT_REASON. That is the ruled fallback, not a gap.
 */
export function deriveThresholdsFromCadence(cadenceDaysMedian) {
  const c = Number(cadenceDaysMedian);
  if (!Number.isFinite(c) || c <= 0) return null;
  return { warnDays: Math.round(c * 2), errorDays: Math.round(c * 3), source: 'median cadence' };
}

/**
 * 2026-09-24 optimize-16 (item 55, revised U26) · THE GRADING CADENCE, STATED.
 *
 * The freshness board (electron/v2/read-models/freshness-board-read-model.js)
 * grades each connection against its CAPTURE LANE's expected interval — the
 * owner's 2026-09-01 cadence ruling: API collection twice a day (0.5d), the
 * browser collector daily (1d), For-Artists dashboards by hand weekly (7d),
 * pitching weekly (7d) — and calls it stale past 3 missed captures. No
 * connection has a schedule of its own. These mirrors let the card say which
 * default it was checked against; `tests/opt-u6-connections-health.test.js`
 * pins them equal to the read model's own exports, so the two cannot drift.
 * `due soon` begins at 80% of the stale-after (the read model's `* 4 / 5`).
 */
export const EXPECTED_INTERVAL_DAYS_BY_LANE = Object.freeze({
  api: 0.5, browser: 1, 'for-artists': 7, pitching: 7,
});
export const STALE_AFTER_INTERVALS = 3;
/** Stale-after per source tier under that tier's default lane (read-model mirror). */
export const GRADE_CADENCE_DAYS_BY_TIER = Object.freeze({ social: 3, streaming: 21, pitching: 21 });

const _LANE_WORD = Object.freeze({
  api: 'API (twice-daily)',
  browser: 'daily collector',
  'for-artists': 'weekly hand-capture',
  pitching: 'weekly pitching',
});
const _FOR_ARTISTS_BASES = new Set(['spotify', 'apple', 'amazon', 'pandora']);

/**
 * The lane the board graded on. The board's own `cadenceLane` wins when the
 * channel carries it; otherwise it is inferred exactly as the read model does
 * for a heartbeat whose origin is unknown (pitching tier → pitching, the four
 * For-Artists streaming bases → for-artists, anything else → browser).
 */
function _laneFor(sourceTier, hint) {
  const h = hint || {};
  if (h.cadenceLane && Object.prototype.hasOwnProperty.call(EXPECTED_INTERVAL_DAYS_BY_LANE, h.cadenceLane)) {
    return h.cadenceLane;
  }
  if (sourceTier === 'pitching') return 'pitching';
  if (_FOR_ARTISTS_BASES.has(String(h.basePlatform || ''))) return 'for-artists';
  if (sourceTier === 'streaming' && !h.basePlatform) return 'for-artists';
  return 'browser';
}

/**
 * gradeCadenceOf(sourceTier, hint?) → { days, dueSoonDays, tier, lane, label } | null.
 * `hint` = { cadenceLane?, staleAfterDays?, basePlatform? } off the board row.
 * `null` when the tier is unknown — the card then says it cannot state the
 * schedule rather than guessing one.
 */
export function gradeCadenceOf(sourceTier, hint = null) {
  const tier = String(sourceTier || '');
  if (!Object.prototype.hasOwnProperty.call(GRADE_CADENCE_DAYS_BY_TIER, tier)) return null;
  const lane = _laneFor(tier, hint);
  const carried = hint && Number.isFinite(hint.staleAfterDays) ? hint.staleAfterDays : null;
  const days = carried != null ? carried : EXPECTED_INTERVAL_DAYS_BY_LANE[lane] * STALE_AFTER_INTERVALS;
  return Object.freeze({
    days,
    dueSoonDays: Math.round(((days * 4) / 5) * 10) / 10,
    tier,
    lane,
    label: 'no schedule set · checked against the ' + days + '-day ' + _LANE_WORD[lane] + ' default',
  });
}

/**
 * summarizeCommentThreads(snapshot) — item 58, read-side only.
 *
 * A TikTok comment run can report success while the thread stopped paging
 * after the first page (page 2 answers `empty_body`). The run row cannot say
 * so; the stored snapshot can: each post carries the platform's own
 * `commentCount` beside the comments actually kept. A post whose kept thread
 * is SHORTER than its reported count is a partial thread. Nothing is
 * re-scraped and nothing is inferred beyond that comparison.
 *
 * @returns {{ posts, partialPosts, unreadPosts, capturedAt, partial }|null}
 *   `null` when the snapshot is absent or carries no posts — not a zero.
 */
export function summarizeCommentThreads(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.posts)) return null;
  const posts = snapshot.posts.filter((p) => p && typeof p === 'object');
  if (!posts.length) return null;
  let partialPosts = 0;
  let unreadPosts = 0;
  let compared = 0;
  for (const p of posts) {
    const reported = (typeof p.commentCount === 'number' && Number.isFinite(p.commentCount)) ? p.commentCount : null;
    const kept = Array.isArray(p.comments)
      ? p.comments.length
      : ((typeof p.comments === 'number' && Number.isFinite(p.comments)) ? p.comments : null);
    if (reported === null || kept === null) continue;
    compared += 1;
    if (kept < reported) {
      partialPosts += 1;
      if (kept === 0) unreadPosts += 1;
    }
  }
  const capturedAt = toIsoDate(typeof snapshot.saved_at === 'string' ? snapshot.saved_at : snapshot.scraped_at);
  return Object.freeze({
    posts: compared,
    partialPosts,
    unreadPosts,
    capturedAt,
    partial: partialPosts > 0,
  });
}

/** The freshness board's own grade → the artifact's three pips, or ungraded. */
function _healthFromStatus(status) {
  if (status === 'fresh') return 'ok';
  if (status === 'due-soon') return 'warn';
  if (status === 'stale') return 'error';
  return null;
}

/**
 * boardAnchorOf({ generatedAt, newestCapture }) → { anchor, anchorIsGradeClock }
 *
 * Item 55 / r2-freshness — the date every lane age is measured to: the
 * freshness board's own clock (`coordLoad().generatedAt`, epoch ms) when it
 * answered and is not older than the newest capture, else the newest capture
 * date. Never a wall clock: both inputs come off IPC payloads. Shared with
 * Data > Devices so both measure ages to the same date.
 */
export function boardAnchorOf({ generatedAt = null, newestCapture = null } = {}) {
  const ms = (typeof generatedAt === 'number' && Number.isFinite(generatedAt) && generatedAt > 0) ? generatedAt : null;
  const gradedOn = ms !== null ? toIsoDate(new Date(ms).toISOString()) : null;
  const newest = toIsoDate(newestCapture);
  const anchorIsGradeClock = !!(gradedOn && (!newest || gradedOn >= newest));
  return { anchor: anchorIsGradeClock ? gradedOn : newest, anchorIsGradeClock };
}

/**
 * gradeBoardLane({ freshnessDate, snapshotDate, boardStatus, anchor, cadence })
 *   → { date, source, gapDays, health, boardHealth, regraded, provenance }
 *
 * 2026-09-25 optimize-16 w0-2-freshness / r2-freshness — THE ONE LANE GRADE.
 * The Connections board, the Today Collectors widget (same VM) and Data >
 * Devices (screens/data/team/adapter.js) all grade a coordLoad lane here, so
 * they cannot disagree about the same connection.
 *
 *   freshnessDate  the connection_freshness heartbeat (ISO date or instant).
 *   snapshotDate   the coverage lane's `lastSnapshotDate` (daily_snapshots +
 *                  stream_imports + release_metric_points — the API and
 *                  import writes the heartbeat never hears about).
 *   boardStatus    the freshness board's own status ('fresh'|'due-soon'|
 *                  'stale'|'never'), or null when there is no freshness row.
 *   anchor         the date ages are measured to (the board's own clock);
 *                  never a wall clock.
 *   cadence        `gradeCadenceOf(...)` — the default the board states.
 *
 * The capture date is the newest write across both lanes. The board's status
 * was computed from the heartbeat alone, so when the coverage lane is NEWER
 * than a heartbeat that exists, the row is regraded against the same cadence
 * the board states — otherwise the state word ("Stale") and the printed age
 * ("4 days") disagree. Every other case keeps the board's own grade,
 * including a genuine 'never'. `provenance` says which of the two answered, in
 * plain words; null when nothing graded the row.
 */
export function gradeBoardLane({
  freshnessDate = null, snapshotDate = null, boardStatus = null, anchor = null, cadence = null,
} = {}) {
  const fd = toIsoDate(freshnessDate);
  const sd = toIsoDate(snapshotDate);
  const newest = newestCaptureDate({ freshnessDate: fd, snapshotDate: sd });
  const date = newest ? newest.date : null;
  const source = newest ? newest.source : null;
  const gapDays = (date && anchor) ? daysBetween(date, anchor) : null;
  const boardHealth = _healthFromStatus(boardStatus);
  const coverageWon = source === 'daily_snapshots' && fd !== null && sd !== null && sd > fd;
  const regradedTo = coverageWon ? regradeAgainstCadence({ gapDays, cadence }) : null;
  const health = regradedTo !== null ? regradedTo : boardHealth;
  // The grade words are the ones the Collectors legend and the Connections
  // filters print (ok / warn / error), so a tooltip never renames a grade.
  let provenance = null;
  if (regradedTo !== null) {
    provenance = 'graded ' + regradedTo + ' from the newest capture ('
      + dspRaw(sd) + ', daily snapshots) against the ' + cadence.days + '-day default; '
      + 'the freshness board’s own status '
      + (boardHealth ? 'said ' + boardHealth : 'gave no grade')
      + ', from an older heartbeat (' + dspRaw(fd) + ')';
  } else if (health !== null) {
    provenance = 'graded ' + health + ' by the freshness board’s own status';
  }
  return {
    date,
    source,
    gapDays,
    health,
    boardHealth,
    regraded: regradedTo !== null,
    provenance,
  };
}

// ── Loading ──────────────────────────────────────────────────────────────────

// Every read below is best-effort and independent: one dead channel narrows the
// board to what the others honestly carry, and the narrowed part says which
// channel went dark. Nothing here throws into the screen.
async function _call(fn) {
  try {
    if (typeof fn !== 'function') return null;
    const out = await fn();
    return out === undefined ? null : out;
  } catch (_) {
    return null;
  }
}

function _api() {
  return (typeof window !== 'undefined' && window.api) ? window.api : null;
}

/** An IPC error envelope ({ error, message }) is a failure, not a payload. */
function _isErrorEnvelope(v) {
  return !!(v && typeof v === 'object' && typeof v.error === 'string');
}

const _uidKey = (accountId, platformKey) => `${accountId}␟${platformKey}`;

/**
 * loadConnectionsBoardVM({ accountId }) — the capture-surface board.
 *
 * @param {{ accountId?: string|null }} opts
 * @returns {Promise<object>} the VM. Never throws.
 */
export async function loadConnectionsBoardVM(opts = {}) {
  const accountId = (opts && typeof opts.accountId === 'string' && opts.accountId) ? opts.accountId : null;
  const api = _api();
  if (!api) return emptyConnectionsBoardVM('No renderer bridge is present, so nothing was read.');
  // 2026-09-25 optimize-16 w0i: a board scoped to one artist is that
  // artist's page, so it claims the clock's page scope NOW, as it starts —
  // the newest-started load owns it. Its keyed observation below only
  // records the date, so a board read still running when the user switches
  // artists can never scope the new artist's page back to this one.
  if (accountId) claimDatasetClockForPage(accountId);

  const [coordRaw, coverageRaw, workspaceRaw, accountsRaw, activityRaw, personasRaw, healthRaw] = await Promise.all([
    _call(api.team && api.team.coordLoad ? () => api.team.coordLoad(accountId ? { accountId } : null) : null),
    // Coverage carries the accountId scope the board was asked for. Omitted
    // (accountId === null) it stays workspace-wide, which is what the Today
    // widgets read.
    _call(api.v2 && api.v2.coverage && api.v2.coverage.load ? () => api.v2.coverage.load(accountId, null) : null),
    _call(api.v2 && api.v2.workspace && api.v2.workspace.load ? () => api.v2.workspace.load() : null),
    _call(api.accounts && api.accounts.list ? () => api.accounts.list() : null),
    _call(api.activity && api.activity.load ? () => api.activity.load({ limit: 100 }) : null),
    _call(accountId && api.v2 && api.v2.personas && api.v2.personas.list ? () => api.v2.personas.list(accountId) : null),
    _call(api.v2 && api.v2.health && api.v2.health.load ? () => api.v2.health.load(null) : null),
  ]);

  // ---- D-10 · the freshness gate, read off the call (D-U60-4) --------------
  const freshRows = (coordRaw && !_isErrorEnvelope(coordRaw) && Array.isArray(coordRaw.freshness))
    ? coordRaw.freshness
    : null;
  const freshnessGate = Object.freeze({
    open: freshRows !== null,
    reason: freshRows !== null ? null : FRESHNESS_GATE_REASON,
  });

  // ---- Names -------------------------------------------------------------
  const nameById = new Map();
  for (const a of (accountsRaw && Array.isArray(accountsRaw.accounts) ? accountsRaw.accounts : [])) {
    if (a && a.id) nameById.set(String(a.id), a.name || null);
  }
  for (const a of (workspaceRaw && Array.isArray(workspaceRaw.artists) ? workspaceRaw.artists : [])) {
    if (a && a.id && !nameById.get(String(a.id))) nameById.set(String(a.id), a.name || null);
  }

  // enabledPlatforms per artist — the artifact's has_account_platform_row.
  const enabledByAccount = new Map();
  for (const a of (workspaceRaw && Array.isArray(workspaceRaw.artists) ? workspaceRaw.artists : [])) {
    if (!a || !a.id) continue;
    enabledByAccount.set(String(a.id), new Set(
      (Array.isArray(a.enabledPlatforms) ? a.enabledPlatforms : [])
        .map((p) => String(p && p.platformKey ? p.platformKey : p))
    ));
  }

  const personaLabels = new Map();
  for (const p of (personasRaw && Array.isArray(personasRaw.personas) ? personasRaw.personas : [])) {
    if (p && p.id) personaLabels.set(String(p.id), p.name || p.label || null);
  }

  // ---- The roster: one row per (accountId, platformKey) -------------------
  const rows = new Map();
  const ensure = (acctId, platformKey) => {
    const key = _uidKey(acctId, platformKey);
    if (!rows.has(key)) {
      const base = baseOf(platformKey);
      rows.set(key, {
        accountId: acctId,
        platformKey,
        basePlatform: base,
        lane: laneOfConnection(base),
        surface: surfaceOfConnection(base),
        username: null,
        personaId: null,
        personaName: null,
        freshness: null,
        snapshot: null,
        // The passive for-Artists lane. `rostered` defaults to true because a
        // row the coverage lane opened IS a roster row; the freshness lane
        // overwrites it with what the board actually said.
        rostered: true,
        sharedSession: null,
      });
    }
    return rows.get(key);
  };

  // COVERAGE lane — the daily_snapshots capture date, plus the handle.
  for (const acct of (coverageRaw && Array.isArray(coverageRaw.accounts) ? coverageRaw.accounts : [])) {
    if (!acct || !acct.accountId) continue;
    // The board is artist-scoped when an accountId was asked for; a payload
    // that answered wider than the scope never puts a foreign artist's card
    // on this board.
    if (accountId && String(acct.accountId) !== accountId) continue;
    if (acct.name && !nameById.get(String(acct.accountId))) nameById.set(String(acct.accountId), acct.name);
    for (const p of (Array.isArray(acct.platforms) ? acct.platforms : [])) {
      if (!p || !p.platformKey) continue;
      const r = ensure(String(acct.accountId), String(p.platformKey));
      if (p.username) r.username = p.username;
      r.snapshot = {
        lastSnapshotDate: toIsoDate(p.lastSnapshotDate),
        currentGapDays: (typeof p.currentGapDays === 'number') ? p.currentGapDays : null,
        worstGapDays: (typeof p.worstGapDays === 'number') ? p.worstGapDays : null,
        daysWithSnapshots: (typeof p.daysWithSnapshots === 'number') ? p.daysWithSnapshots : null,
        missingDays: (typeof p.missingDays === 'number') ? p.missingDays : null,
      };
    }
  }

  // FRESHNESS lane — the connection_freshness capture date, status, row count.
  for (const f of (freshRows || [])) {
    if (!f || !f.accountId || !f.platformKey) continue;
    // Same scope guard as the coverage lane above — coordLoad already answers
    // scoped when accountId is passed, so this is defence, not a filter.
    if (accountId && String(f.accountId) !== accountId) continue;
    const r = ensure(String(f.accountId), String(f.platformKey));
    if (f.artistName && !nameById.get(String(f.accountId))) nameById.set(String(f.accountId), f.artistName);
    if (f.personaId != null) {
      r.personaId = String(f.personaId);
      r.personaName = f.personaName || personaLabels.get(String(f.personaId)) || null;
    }
    r.rostered = f.rostered !== false;
    r.sharedSession = typeof f.sharedSession === 'boolean' ? f.sharedSession : null;
    const status = typeof f.status === 'string' ? f.status : 'never';
    // D-U60-2: recover the never/zero distinction the flattener coerced away.
    const rawCount = (typeof f.rowCount === 'number' && Number.isFinite(f.rowCount)) ? f.rowCount : null;
    const rowCount = status === 'never' ? null : rawCount;
    let rowCountState;
    if (rowCount === null) rowCountState = 'not-captured';
    else if (rowCount === 0) rowCountState = 'captured-zero';
    else rowCountState = 'counted';
    r.freshness = {
      status,
      syncedAt: (typeof f.lastSyncedAt === 'number' && Number.isFinite(f.lastSyncedAt))
        ? new Date(f.lastSyncedAt).toISOString()
        : null,
      rowCount,
      rowCountState,
      captureOutcome: f.captureOutcome || null,
      peerId: f.syncedByDeviceId || null,
      peerLabel: f.syncedByLabel || null,
      // D-U60-1 — not carried by the channel.
      peerRowsDeduped: null,
      peerRowsDedupedAbsentReason: PEER_DEDUP_ABSENT_REASON,
      sourceTier: f.lane || null,
      // U26 — carried when the channel has them (see the read model); the
      // grading mirror infers them otherwise.
      cadenceLane: typeof f.cadenceLane === 'string' ? f.cadenceLane : null,
      staleAfterDays: (typeof f.staleAfterDays === 'number' && Number.isFinite(f.staleAfterDays))
        ? f.staleAfterDays : null,
    };
  }

  // ---- The anchor ----------------------------------------------------------
  // 2026-09-24 optimize-16 (item 55). The freshness board grades each
  // connection's age against ITS OWN clock (`generatedAt`, carried by
  // coordLoad). Measuring the printed age against a different date — the
  // newest capture this workspace holds — is what let a card read "captured
  // 0d ago" beside a STALE grade three days later. When the board answered
  // with its clock, every gap on this screen is measured against that date,
  // so the age a person reads is the age that was graded. Without it the
  // anchor stays the newest capture date, exactly as before. Still no wall
  // clock is read here: the date comes off the IPC payload.
  const allDates = [];
  for (const r of rows.values()) {
    if (r.freshness && r.freshness.syncedAt) allDates.push(toIsoDate(r.freshness.syncedAt));
    if (r.snapshot && r.snapshot.lastSnapshotDate) allDates.push(r.snapshot.lastSnapshotDate);
  }
  const newestCapture = newestDate(allDates);
  // 2026-09-25 r2-freshness: this board reads EVERY artist's captures, so its
  // newest feeds only the install-wide date (dataset-clock.js state note) —
  // never the date an artist page reads. It used to go through the unkeyed
  // `observeCaptureDate`, which carried Delia Marsh's newest capture onto
  // Elias Thorne's pages.
  if (newestCapture) observeWorkspaceCaptureDate(newestCapture);
  // A board SCOPED to one artist is that artist's page (the Connections
  // screen, the Today Collectors widget): its coverage dates are that
  // artist's own, from the same coverage lane Today's seed reads, so they key
  // the clock to that artist (never to another). Heartbeat dates are left out
  // so this can never move the artist's date past what Today's seed printed.
  if (accountId) {
    const ownSnaps = [];
    for (const r of rows.values()) {
      if (r.accountId === accountId && r.snapshot && r.snapshot.lastSnapshotDate) ownSnaps.push(r.snapshot.lastSnapshotDate);
    }
    // w0i: records this artist's date only — never the scope (claimed above).
    observeCaptureDateForArtist(accountId, newestDate(ownSnaps));
  }
  const { anchor, anchorIsGradeClock } = boardAnchorOf({
    generatedAt: freshRows !== null && coordRaw ? coordRaw.generatedAt : null,
    newestCapture,
  });

  // ---- Runs, bucketed by (accountId, platformKey) -------------------------
  const runList = (activityRaw && Array.isArray(activityRaw.runs)) ? activityRaw.runs : [];
  const runsByConn = new Map();
  for (const run of runList) {
    if (!run || !run.accountId || !run.platformKey) continue;
    const key = _uidKey(String(run.accountId), String(run.platformKey));
    if (!runsByConn.has(key)) runsByConn.set(key, []);
    runsByConn.get(key).push({
      id: run.id,
      startedAt: run.startedAt || null,
      date: toIsoDate(run.startedAt),
      status: run.status || null,
      errorMessage: run.errorMessage || null,
      // D-U60-5 — scrape_runs' error_code is not on the activity row.
      errorCode: null,
    });
  }
  // The 100-row clamp is the horizon; hitting it means "there are earlier runs,
  // and this payload cannot say how many".
  const horizonExhausted = runList.length >= 100;

  const winStart = anchor ? addDays(anchor, -CONNECTIONS_WIN_DAYS) : null;

  // ---- Build the connection VMs ------------------------------------------
  const connections = [];
  let ord = 0;
  for (const r of rows.values()) {
    const accountName = nameById.get(r.accountId) || null;

    // Capture date: 2026-09-25 optimize-16 w0-2-freshness (finding
    // connections-false-overdue-freshness-wins / today-collectors-ignore-api-
    // lane). The freshness lane (connection_freshness) is NOT the only place a
    // capture lands — the server-side bulk API-collection runs (YouTube Music,
    // SoundCloud, Twitch dashboards) write `daily_snapshots` (folded into the
    // coverage lane's `lastSnapshotDate`, which already merges
    // daily_snapshots + stream_imports + release_metric_points — see
    // coverage-read-model.js's header) but never touch connection_freshness.
    // Trusting the freshness lane whenever it existed AT ALL, even weeks
    // stale, is what read "SoundCloud · 38 days ago · Overdue" for data that
    // had landed four days earlier. `newestCaptureDate` (the shared, one
    // definition — adapters/_shared/freshness.js) takes the newer of the two;
    // `captureDateSource` still names which record actually answered.
    const freshDate = (r.freshness && r.freshness.syncedAt) ? toIsoDate(r.freshness.syncedAt) : null;
    const snapDate = (r.snapshot && r.snapshot.lastSnapshotDate) ? r.snapshot.lastSnapshotDate : null;

    // D-09 / D-U60-7 · derived, never constant; null in, null out.
    const cadenceDaysMedian = null;
    const thresholds = deriveThresholdsFromCadence(cadenceDaysMedian);
    // Item 55 — the default the board actually graded against (null where
    // there is no freshness row, because then nothing graded it).
    const gradeCadence = r.freshness
      ? gradeCadenceOf(r.freshness.sourceTier, {
        cadenceLane: r.freshness.cadenceLane,
        staleAfterDays: r.freshness.staleAfterDays,
        basePlatform: r.basePlatform,
      })
      : null;

    // D-U60-6 · health is the board's grade — UNLESS the coverage lane won
    // the capture date (a newer write the board's own status never saw). The
    // whole rule lives in `gradeBoardLane` (below), the one lane grade the
    // Connections board, the Today Collectors widget and Data > Devices share.
    const lane_ = gradeBoardLane({
      freshnessDate: freshDate,
      snapshotDate: snapDate,
      boardStatus: r.freshness ? r.freshness.status : null,
      anchor,
      cadence: gradeCadence,
    });
    const lastCaptureDate = lane_.date;
    const captureDateSource = lane_.source;
    const gapDays = lane_.gapDays;
    const regraded = lane_.regraded ? lane_.health : null;
    const health = lane_.health;
    const healthAbsentReason = health === null
      ? (r.freshness
        ? 'No capture has landed for this connection, so its freshness cannot be graded. That is ◇ not captured, not a passing grade.'
        : 'No freshness row exists for this connection, so nothing grades it. The capture date above, where present, is derived from '
          + (captureDateSource || 'no source at all') + '.')
      : null;

    const runs = (runsByConn.get(_uidKey(r.accountId, r.platformKey)) || [])
      .slice()
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    const inWindow = winStart ? runs.filter((x) => x.date && x.date >= winStart) : [];

    // H-4 fix (cold-audit finding) — 'error' is a STALE-CLOCK grade (this
    // connection's age against the freshness board's own cadence), never a
    // claim that anything failed. `dispositionOf()` (screens/connections/
    // dispositions.js) already proves this in its own generated text: every
    // hand-run branch (For Artists + Pitching, and the applemusic bookkeeping
    // branch) says outright "Nothing on this connection is reported as
    // broken; it is stale", and the one node-lane branch WITHOUT a failed run
    // says "no failing run rows... nothing here is claimed to have broken".
    // The only branch that is a genuine failure is a node-lane connection
    // carrying at least one run row whose OWN stored status is 'failed' — "a
    // run that failed", not a clock reading. `hasRunFailure` mirrors that
    // exact, already-reviewed classification (never a second one) so the
    // card's pip/tint can stop contradicting the disposition text directly
    // beneath it. `health` itself is left untouched — every lane filter, the
    // attention filter, dispositionCounts() and B305's zero-hue rule all key
    // off it and stay exactly as tested.
    const hasRunFailure = r.lane === 'node' && runs.some((x) => x && x.status === 'failed');
    const healthWord = (health === 'error' && !hasRunFailure) ? 'stale' : health;
    // 2026-09-24 optimize-16 — plain words, and the default it was checked
    // against is named when the board carries it.
    const healthWordReason = healthWord === 'stale'
      ? 'Overdue, not broken: no run for this connection has failed. The last capture is older than '
        + (gradeCadence ? 'the ' + gradeCadence.days + '-day default for its lane' : 'its lane’s default schedule')
        + ' (no schedule of its own is set), so it needs capturing again.'
      : null;

    const conn = {
      // CONNS :677 — the derived uid is account name · platform key. The name
      // is the artifact's own key material; the id pair is carried beside it so
      // two artists sharing a display name can never collide.
      // OWNER-CALL: whether the uid should key off the id pair instead of the name.
      uid: `${accountName || r.accountId}·${r.platformKey}`,
      accountId: r.accountId,
      accountName,
      platformKey: r.platformKey,
      basePlatform: r.basePlatform,
      username: r.username,
      hasAccountPlatformRow: (enabledByAccount.get(r.accountId) || new Set()).has(r.platformKey),
      personaId: r.personaId,
      personaName: r.personaName,
      // Whether a live account_platforms row backs this connection, and whether
      // its passive capture session is shared per base platform across artists.
      // `sharedSession` is null wherever the board made no claim.
      rostered: r.rostered !== false,
      sharedSession: r.sharedSession,
      lane: r.lane,
      surface: r.surface,
      lastCaptureDate,
      captureDateSource,
      gapDays,
      cadenceDaysMedian,
      cadenceSource: captureDateSource,
      cadenceAbsentReason: cadenceDaysMedian == null ? CADENCE_ABSENT_REASON : null,
      health,
      // 2026-09-25 optimize-16 w0-2-freshness — names WHICH grade answered:
      // the board's own status normally, or this adapter's own regrade (see
      // `gradeBoardLane`) on the specific rows where the
      // coverage lane's date overrode a stale freshness heartbeat.
      healthSource: health === null ? null : (regraded !== null ? 'regraded against newest capture date' : 'freshness board status'),
      // r2-freshness — the same fact as one plain sentence a tooltip can print
      // (the Today Collectors widget does): WHAT graded this row, against
      // WHICH date. null when nothing graded it (see healthAbsentReason).
      healthProvenance: lane_.provenance,
      healthAbsentReason,
      // H-4 fix — the DISPLAY label/tint. Filters, counts and the disposition
      // gate all still read `health`; only the pip word and the card's edge
      // tint read this.
      healthWord,
      healthWordReason,
      hasRunFailure,
      healthThresholds: thresholds,
      thresholdsAbsentReason: thresholds === null ? THRESHOLDS_ABSENT_REASON : null,
      // Item 55 — `{ days, dueSoonDays, tier, label }` or null.
      gradeCadence,
      // Item 58 — filled below for TikTok keys when the snapshot answers.
      commentThreads: null,
      // 2026-09-25 optimize-16 w0-2-freshness — per-kind "last arrived", filled
      // below for hand-captured (For Artists) connections from the existing
      // audience read model. `kindFreshness` is `{ [dimension]: { date,
      // ageDays } }` or null when the audience read did not answer for this
      // connection; `staleKinds` / `staleKindsNote` name the kinds whose own
      // last arrival is older than this lane's cadence.
      kindFreshness: null,
      staleKinds: [],
      staleKindsNote: null,
      freshness: r.freshness,
      freshnessAbsentReason: r.freshness ? null : (freshnessGate.open
        ? 'No freshness row exists for this connection.'
        : FRESHNESS_GATE_REASON),
      snapshot: r.snapshot,
      runs,
      runsInWindow: inWindow,
      runHorizon: {
        limit: 100,
        exhausted: horizonExhausted,
        earlierCount: null,
        earlierAbsentReason: RUN_HORIZON_ABSENT_REASON,
      },
      window: CAPTURE_WINDOWS[r.basePlatform] || null,
      ord: ord++,
    };
    conn.meter = meterOfConnection(conn);
    connections.push(conn);
  }

  // Stable order: lane, then artist, then platform key.
  const laneRank = { artists: 0, pitch: 1, node: 2 };
  connections.sort((a, b) =>
    (laneRank[a.lane] - laneRank[b.lane])
    || String(a.accountName || '').localeCompare(String(b.accountName || ''))
    || String(a.platformKey).localeCompare(String(b.platformKey)));
  connections.forEach((c, i) => { c.ord = i; });

  // ---- Item 58 · TikTok comment threads, read-side only ---------------------
  // One read of the stored comment snapshot per TikTok key on a SCOPED board
  // (the snapshot is per account). Best-effort: a dead channel leaves
  // `commentThreads: null`, which the view prints as nothing — never "0".
  if (accountId && api.comments && typeof api.comments.loadPlatform === 'function') {
    const tiktoks = connections.filter((c) => c.basePlatform === 'tiktok' && c.accountId === accountId);
    const snaps = await Promise.all(tiktoks.map((c) =>
      _call(() => api.comments.loadPlatform(c.accountId, c.platformKey))));
    tiktoks.forEach((c, k) => { c.commentThreads = summarizeCommentThreads(snaps[k]); });
  }

  // ---- Per-kind "last arrived" for hand captures (w0-2-freshness) ----------
  // 2026-09-25 optimize-16 (AUDIT-PLAN §2.A). A For Artists connection's
  // platform-level date can read "Current" while one KIND of its data stopped
  // arriving: on the clone DB, Apple Music's passive capture is 2026-09-21 but
  // its age/gender demographics last arrived 2026-08-04 (Elias Thorne) and
  // 2026-07-18 (Delia Marsh). The existing audience read model
  // (`v2.audience.load`, with its opt-in `windows[]` series) already returns
  // each captured window's date and dimensions, so this is computed from it —
  // no new channel, one local read per artist that has a For Artists
  // connection on this board. Ages are measured against the board's own
  // anchor (never the wall clock). A dead or empty read leaves the fields at
  // their absent defaults — never "0 days", never a guessed date.
  if (api.v2 && api.v2.audience && typeof api.v2.audience.load === 'function') {
    const handCaptured = connections.filter((c) => c.lane === 'artists');
    const acctIds = Array.from(new Set(handCaptured.map((c) => c.accountId)));
    const audByAcct = new Map();
    await Promise.all(acctIds.map(async (id) => {
      const aud = await _call(() => api.v2.audience.load(id, { includeWindows: true }));
      if (aud && typeof aud === 'object' && !_isErrorEnvelope(aud)) audByAcct.set(id, aud);
    }));
    for (const c of handCaptured) {
      const aud = audByAcct.get(c.accountId);
      if (!aud) continue;
      // r2-freshness (verifier BLOCKER): the REAL handler answers
      // `{ demographics: { available, platforms }, geo: { available, platforms } }`
      // (electron/ipc-handlers.js V2.AUDIENCE_LOAD) — there is no top-level
      // `platforms`, so the first build skipped every artist in the live app.
      // `audienceLoadKindRows` reads both halves: demographic dimensions (age,
      // gender, ...) and geo scopes (country, city) are all kinds.
      const rows = audienceLoadKindRows(aud, c.platformKey);
      if (!rows) continue;
      const kinds = kindFreshness(rows, { now: anchor });
      if (!Object.keys(kinds).length) continue;
      c.kindFreshness = kinds;
      c.staleKinds = staleKinds(kinds, { cadenceDays: c.gradeCadence ? c.gradeCadence.days : null });
      c.staleKindsNote = formatStaleKindsNote(c.staleKinds, { currentYear: anchor ? anchor.slice(0, 4) : null });
    }
  }

  // ---- The absent pitch surfaces (:1259-1266). MANDATORY. -----------------
  // Every pitch-surface platform with NO connection row at all renders its own
  // card. The elevated sketch silently omitted these; the port does not.
  const presentBases = new Set(connections.map((c) => c.basePlatform));
  const absentSurfaces = Object.keys(PITCH_SURFACES)
    .filter((k) => !presentBases.has(k))
    .map((k) => Object.freeze({
      key: k,
      name: PITCH_SURFACES[k].name,
      host: PITCH_SURFACES[k].host,
      lane: 'pitch',
      tag: '◇ no connection row',
      body: 'no freshness row · no cadence · no runs — ◇ not captured, not 0',
    }));

  const attention = (healthRaw && healthRaw.counts && typeof healthRaw.counts.attention === 'number')
    ? healthRaw.counts.attention
    : null;

  return {
    ok: true,
    error: null,
    accountId,
    generatedForDate: anchor,
    anchorSource: anchor
      ? (anchorIsGradeClock
        ? 'today, by the freshness board’s clock'
        : 'the newest capture date this workspace holds')
      : 'no capture date exists in this workspace',
    anchorIsGradeClock,
    winDays: CONNECTIONS_WIN_DAYS,
    winStart,
    winEnd: anchor,
    connections,
    absentSurfaces,
    lanes: CONNECTION_LANES,
    actions: CONNECTION_ACTIONS,
    framing: CAPTURE_FIRST_FRAMING,
    freshnessGate,
    attention,
    channels: {
      freshness: freshRows !== null,
      coverage: !!(coverageRaw && Array.isArray(coverageRaw.accounts)),
      workspace: !!(workspaceRaw && Array.isArray(workspaceRaw.artists)),
      activity: !!(activityRaw && Array.isArray(activityRaw.runs)),
      health: !!(healthRaw && !_isErrorEnvelope(healthRaw)),
    },
  };
}

/**
 * The board's own typed-absent form. Every key the chassis reads is present,
 * so a failed load narrows the screen rather than blanking it — and `error`
 * carries the sentence that says what did not happen.
 */
export function emptyConnectionsBoardVM(reason) {
  return {
    ok: false,
    error: reason || 'The connections board did not load.',
    accountId: null,
    generatedForDate: null,
    anchorSource: 'no capture date exists in this workspace',
    anchorIsGradeClock: false,
    winDays: CONNECTIONS_WIN_DAYS,
    winStart: null,
    winEnd: null,
    connections: [],
    absentSurfaces: [],
    lanes: CONNECTION_LANES,
    actions: CONNECTION_ACTIONS,
    framing: CAPTURE_FIRST_FRAMING,
    freshnessGate: Object.freeze({ open: false, reason: FRESHNESS_GATE_REASON }),
    attention: null,
    channels: { freshness: false, coverage: false, workspace: false, activity: false, health: false },
  };
}
