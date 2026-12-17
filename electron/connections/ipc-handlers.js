'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// ─────────────────────────────────────────────────────────────────────────────
// connections IPC handlers — WU-B11, TRACK-B §5
// ─────────────────────────────────────────────────────────────────────────────
//
// All handlers return ConnectionStatus DTOs ONLY. The DTO shape:
//   { platform, accountId, connected: bool, expiresAt: number|null,
//     lastError: string|null, scopes: string[], lastPolledAt: number|null }
//
// CRITICAL — §8 shared criterion 9:
//   No raw token (accessToken / refreshToken / systemUserToken / clientSecret)
//   EVER crosses IPC. Masking is enforced by the DTO builder, NOT by a redact
//   allowlist. lastError is ALWAYS a typed code string, never raw provider text
//   (§2.4 S4).
//
// connect / reconnect launch the OS browser OAuth flow where applicable.
// For Meta (D3) the flow is a token-paste handled by connections:meta:save.
// For keyless platforms (Bluesky) connect is a no-op that just confirms status.
// ─────────────────────────────────────────────────────────────────────────────

const {
  validateConnectionsMetaSave,
  validateConnectionsClientSave,
  validateMetaOauthStart,
  validateMetaOauthSave,
  validateTiktokOauthStart,
  validateOauthFlowId,
} = require('../shared/validate');
const { tryDb } = require('../v2/db/helpers/db-safe');
const { getBasePlatform } = require('../v2/db/helpers/platform');

// ── DTO builder ───────────────────────────────────────────────────────────────
/**
 * Build a token-free ConnectionStatus DTO.
 *
 * @param {string} platform
 * @param {string} accountId
 * @param {object} [opts]
 * @param {boolean} [opts.connected]
 * @param {number|null} [opts.expiresAt]
 * @param {string|null} [opts.lastError]   MUST be a typed code, never raw text
 * @param {string[]} [opts.scopes]
 * @param {number|null} [opts.lastPolledAt]
 * @returns {{ platform:string, accountId:string, connected:boolean,
 *             expiresAt:number|null, lastError:string|null,
 *             scopes:string[], lastPolledAt:number|null }}
 */
function buildDto(platform, accountId, opts) {
  return {
    platform: String(platform),
    accountId: String(accountId),
    connected: Boolean(opts && opts.connected),
    expiresAt: (opts && typeof opts.expiresAt === 'number') ? opts.expiresAt : null,
    lastError: (opts && typeof opts.lastError === 'string' && opts.lastError) ? opts.lastError : null,
    scopes: (opts && Array.isArray(opts.scopes)) ? opts.scopes.slice() : [],
    lastPolledAt: (opts && typeof opts.lastPolledAt === 'number') ? opts.lastPolledAt : null,
  };
}

// ── Per-platform DTO derivation ───────────────────────────────────────────────
// Each platform reads its own namespace/entry from the secret store and derives
// a token-free status object. These helpers NEVER return raw tokens.

// CONN-1: infer the Meta sub-platform from the stored credential fields.
// A pageId with NO igUserId → facebook. An igUserId (regardless of pageId)
// → instagram. The caller may also pass an explicit `platform` override for
// cases where the stored entry carries a `platform` field directly.
function _inferMetaPlatform(entry) {
  if (!entry) return 'instagram'; // default: treat unknown as IG
  if (entry.platform === 'facebook' || entry.platform === 'instagram') return entry.platform;
  // Heuristic: FB assets have a pageId but no igUserId; IG assets always have igUserId.
  if (entry.igUserId) return 'instagram';
  if (entry.pageId) return 'facebook';
  return 'instagram'; // safe default
}

function _metaStatusForAsset(secretStore, assetId) {
  try {
    const entry = secretStore.getEntry('meta', assetId);
    // Accept BOTH legacy System-User-token entries AND OAuth (pageAccessToken) entries
    // (build doc §3 + recon finding CONN-1: "must also accept pageAccessToken").
    const hasCredential = entry && (entry.systemUserToken || entry.pageAccessToken);
    if (!hasCredential) {
      const platform = _inferMetaPlatform(entry);
      return buildDto(platform, assetId, { connected: false });
    }
    const platform = _inferMetaPlatform(entry);
    return buildDto(platform, assetId, {
      connected: true,
      // System User tokens never expire; OAuth Page tokens are non-expiring too.
      // The user-access-token expiry (userTokenExpiresAt) drives the amber chip
      // but is not surfaced as a hard expiresAt — surface it as a warning only.
      expiresAt: (entry.source === 'oauth' && typeof entry.userTokenExpiresAt === 'number')
        ? entry.userTokenExpiresAt
        : null,
      scopes: Array.isArray(entry.grantedScopes)
        ? entry.grantedScopes
        : (Array.isArray(entry.scopes) ? entry.scopes : []),
      lastPolledAt: (typeof entry.connectedAt === 'number') ? entry.connectedAt : null,
    });
  } catch (_) {
    return buildDto('instagram', assetId, { connected: false });
  }
}

/**
 * Linked accounts: the open_id whose entry is linked to `accountId` AND tagged
 * with `platformKey` ('tiktok_2', …). null when none or ambiguous. Never throws.
 */
function _tiktokOpenIdForRow(secretStore, accountId, platformKey) {
  try {
    if (!accountId || !platformKey) return null;
    const ns = secretStore.getNamespace('tiktok') || {};
    const hits = Object.keys(ns).filter((k) => {
      if (k === 'client') return false;
      const e = ns[k];
      return e && typeof e === 'object' && e.refreshToken
        && e.accountId === String(accountId) && e.platformKey === platformKey;
    });
    return hits.length === 1 ? hits[0] : null;
  } catch (_) {
    return null;
  }
}

function _tiktokStatusForOpenId(secretStore, openId) {
  try {
    const ns = secretStore.getNamespace('tiktok');
    const entry = (ns[openId] && typeof ns[openId] === 'object') ? ns[openId] : null;
    if (!entry || !entry.refreshToken) {
      return buildDto('tiktok', openId, { connected: false });
    }
    return buildDto('tiktok', openId, {
      connected: true,
      expiresAt: typeof entry.accessExpiresAt === 'number' ? entry.accessExpiresAt : null,
      scopes: Array.isArray(entry.scopes) ? entry.scopes : [],
    });
  } catch (_) {
    return buildDto('tiktok', openId, { connected: false });
  }
}

function _googleStatusForChannel(secretStore, channelId) {
  try {
    const ns = secretStore.getNamespace('google');
    const channels = (ns.channels && typeof ns.channels === 'object') ? ns.channels : {};
    const entry = channels[channelId];
    if (!entry || !entry.refreshToken) {
      return buildDto('youtube', channelId, { connected: false });
    }
    return buildDto('youtube', channelId, {
      connected: true,
      expiresAt: typeof entry.expiresAt === 'number' ? entry.expiresAt : null,
    });
  } catch (_) {
    return buildDto('youtube', channelId, { connected: false });
  }
}

function _soundcloudStatus(secretStore) {
  try {
    const ns = secretStore.getNamespace('soundcloud');
    const client = (ns.client && typeof ns.client === 'object') ? ns.client : {};
    const connected = Boolean(client.clientId && client.clientSecret);
    return buildDto('soundcloud', 'app', { connected });
  } catch (_) {
    return buildDto('soundcloud', 'app', { connected: false });
  }
}

function _spotifyStatus(secretStore) {
  try {
    const ns = secretStore.getNamespace('spotify');
    const client = (ns.client && typeof ns.client === 'object') ? ns.client : {};
    const connected = Boolean(client.clientId && client.clientSecret);
    return buildDto('spotify', 'app', { connected });
  } catch (_) {
    return buildDto('spotify', 'app', { connected: false });
  }
}

// DEEP-031: compound platform_keys (e.g. tiktok_2, youtube_2, instagram_2,
// facebook_2) describe a second loopback-auth account on the same base
// platform. They have NO entry of their own in the secret-store namespaces
// keyed by base platform name (those are looked up by openId/channelId/
// assetId, not by platform_key), so _inferMetaPlatform/listAllStatuses never
// surfaced them — the account_platforms row existed but no DTO was ever
// emitted for it. This derives one DTO per compound platform_key found in
// account_platforms, joining on external_id (fallback: username) to reuse
// the SAME base-platform credential lookup used for the primary account, so
// status mirrors the base-platform logic exactly. Additive only — never
// collapses a compound key into its base DTO.
function _compoundPlatformStatuses(secretStore) {
  const out = [];
  const db = tryDb();
  if (!db) return out;

  let rows;
  try {
    rows = db.prepare(
      'SELECT account_id, platform_key, base_platform, external_id, username FROM account_platforms'
    ).all();
  } catch (_) {
    return out;
  }

  for (const row of rows || []) {
    const platformKey = row && row.platform_key;
    if (typeof platformKey !== 'string' || !platformKey) continue;
    const base = (row.base_platform && typeof row.base_platform === 'string')
      ? row.base_platform
      : getBasePlatform(platformKey);
    // Only compound keys (has a numeric suffix) are handled here — the base
    // platform_key (e.g. "tiktok") is already covered by listAllStatuses'
    // per-namespace loop above.
    if (platformKey === base) continue;

    const lookupId = (row.external_id && String(row.external_id))
      || (row.username && String(row.username))
      || null;

    let dto;
    try {
      switch (base) {
        case 'tiktok': {
          // Linked accounts (2026-09-01): a second persona's entry is TAGGED
          // with the row it was connected from, so find it by (artist, row)
          // first — the row's external_id/username is a handle, never an
          // open_id, and the old lookup could only ever say "not connected".
          const tagged = _tiktokOpenIdForRow(secretStore, row.account_id, platformKey);
          dto = tagged
            ? _tiktokStatusForOpenId(secretStore, tagged)
            : (lookupId
              ? _tiktokStatusForOpenId(secretStore, lookupId)
              : buildDto(platformKey, platformKey, { connected: false }));
          break;
        }
        case 'youtube':
          dto = lookupId
            ? _googleStatusForChannel(secretStore, lookupId)
            : buildDto(platformKey, platformKey, { connected: false });
          break;
        case 'instagram':
        case 'facebook':
          dto = lookupId
            ? _metaStatusForAsset(secretStore, lookupId)
            : buildDto(platformKey, platformKey, { connected: false });
          break;
        default:
          // Other platforms don't currently support compound (_2) accounts.
          dto = buildDto(platformKey, lookupId || platformKey, { connected: false });
      }
    } catch (_) {
      dto = buildDto(platformKey, lookupId || platformKey, { connected: false });
    }

    // The base-platform helpers stamp `platform` with the base name (e.g.
    // 'tiktok') — overwrite with the compound platform_key so the renderer
    // can disambiguate this card from the primary account's card, and keep
    // the underlying accountId (the credential lookup id) for reference.
    out.push(Object.assign({}, dto, {
      platform: platformKey,
      accountId: dto.accountId || lookupId || platformKey,
    }));
  }

  return out;
}

// ── Platform dispatch ─────────────────────────────────────────────────────────

/**
 * Return all ConnectionStatus DTOs from the secret store.
 * @param {object} secretStore
 * @returns {ConnectionStatus[]}
 */
function listAllStatuses(secretStore) {
  const out = [];

  // Meta: one DTO per stored assetId (may be IG or FB assets)
  try {
    const keys = secretStore.listKeys('meta');
    for (const assetId of keys) {
      out.push(_metaStatusForAsset(secretStore, assetId));
    }
  } catch (_) { /* graceful — store may be unavailable */ }

  // TikTok: one DTO per stored openId (excludes 'client')
  try {
    const keys = secretStore.listKeys('tiktok');
    for (const openId of keys) {
      out.push(_tiktokStatusForOpenId(secretStore, openId));
    }
  } catch (_) { /* graceful */ }

  // Google/YouTube: one DTO per stored channelId
  try {
    const ns = secretStore.getNamespace('google');
    const channels = (ns.channels && typeof ns.channels === 'object') ? ns.channels : {};
    for (const channelId of Object.keys(channels)) {
      out.push(_googleStatusForChannel(secretStore, channelId));
    }
  } catch (_) { /* graceful */ }

  // SoundCloud: app-level client
  try {
    out.push(_soundcloudStatus(secretStore));
  } catch (_) { /* graceful */ }

  // Spotify: app-level client
  try {
    out.push(_spotifyStatus(secretStore));
  } catch (_) { /* graceful */ }

  // Bluesky is keyless — always "connected" (no token needed)
  out.push(buildDto('bluesky', 'public', { connected: true }));

  // DEEP-031: compound platform_keys (tiktok_2, youtube_2, instagram_2,
  // facebook_2, ...) from account_platforms — previously-hidden loopback _2
  // accounts. Additive — never replaces/collapses into the base DTOs above.
  try {
    for (const dto of _compoundPlatformStatuses(secretStore)) {
      out.push(dto);
    }
    // Linked accounts (2026-09-01): a TikTok entry tagged for a compound row
    // ('tiktok_2') was ALSO emitted by the base loop above under 'tiktok' —
    // the same open_id would draw two cards. The compound DTO is the one that
    // names the persona's row, so the base duplicate yields to it. An entry
    // whose row no longer exists keeps its base DTO (still disconnectable).
    const claimed = new Set(
      out.filter((d) => d && /^tiktok_\d+$/.test(String(d.platform))).map((d) => d.accountId),
    );
    if (claimed.size) {
      for (let i = out.length - 1; i >= 0; i -= 1) {
        const d = out[i];
        if (d && d.platform === 'tiktok' && claimed.has(d.accountId)) out.splice(i, 1);
      }
    }
  } catch (_) { /* graceful — DB may be unavailable */ }

  // Twitch: clientId/clientSecret live in settings.json (not secret-store);
  // derive configured status from settings if loadSettings is provided.
  // Included as a placeholder DTO so the UI can show it.

  return out;
}

/**
 * Get the ConnectionStatus for a specific (platform, accountId) pair.
 * Returns a not-connected DTO when nothing is stored.
 * @param {object} secretStore
 * @param {string} platform
 * @param {string} accountId
 * @returns {ConnectionStatus}
 */
function getStatus(secretStore, platform, accountId) {
  switch (platform) {
    case 'instagram':
    case 'facebook':
      return _metaStatusForAsset(secretStore, accountId);
    case 'tiktok':
      return _tiktokStatusForOpenId(secretStore, accountId);
    case 'youtube':
      return _googleStatusForChannel(secretStore, accountId);
    case 'soundcloud':
      return _soundcloudStatus(secretStore);
    case 'spotify':
      return _spotifyStatus(secretStore);
    case 'bluesky':
      return buildDto('bluesky', 'public', { connected: true });
    default:
      return buildDto(platform, accountId, { connected: false });
  }
}

/**
 * Handle connections:meta:save — validate payload, write to secret-store,
 * return a token-free ConnectionStatus DTO.
 * @param {object} secretStore
 * @param {object} rawPayload  IPC payload (attacker-controlled → MUST validate)
 * @returns {Promise<ConnectionStatus>}
 */
async function handleMetaSave(secretStore, rawPayload) {
  const clean = validateConnectionsMetaSave(rawPayload);
  // CONN-1: derive and persist the platform field so _inferMetaPlatform is
  // deterministic for this asset on future reads — even before the first token.
  //
  // An EXPLICIT platform from the caller wins (the Connections card sends its
  // own vm.platform). validateConnectionsMetaSave does not return `platform`,
  // so read it off the raw payload and accept only the two known Meta values —
  // anything else falls back to the field heuristic below. Without this, a
  // Facebook save (no igUserId, no pageId) was silently stored as instagram.
  const explicitPlatform =
    rawPayload && (rawPayload.platform === 'facebook' || rawPayload.platform === 'instagram')
      ? rawPayload.platform
      : null;
  // Heuristic fallback: igUserId present → instagram; pageId only → facebook.
  const platform = explicitPlatform
    || (clean.igUserId ? 'instagram' : (clean.pageId ? 'facebook' : 'instagram'));
  const entry = {
    systemUserToken: clean.token,
    igUserId: clean.igUserId,
    pageId: clean.pageId,
    platform,        // CONN-1: persisted for deterministic platform inference
    // WU-B11 completion: optional artist-account linkage (null when the
    // renderer had no active artist) — lets scraper-runner's api-identity
    // resolver scope this asset to one artist's scrapes.
    accountId: clean.accountId || null,
    connectedAt: Date.now(),
  };
  await secretStore.setEntry('meta', clean.assetId, entry);
  return _metaStatusForAsset(secretStore, clean.assetId);
}

/**
 * Handle connections:disconnect — wipe secret-store entry, call client
 * invalidate(), return a disconnected DTO.
 * @param {object} secretStore
 * @param {string} platform
 * @param {string} accountId
 * @returns {Promise<ConnectionStatus>}
 */
async function handleDisconnect(secretStore, platform, accountId) {
  try {
    switch (platform) {
      case 'instagram':
      case 'facebook':
        await secretStore.deleteEntry('meta', accountId);
        try {
          const metaClient = require('../meta/client');
          metaClient.invalidate(accountId);
        } catch (_) { /* client may not be loaded */ }
        break;
      case 'tiktok':
        await secretStore.deleteEntry('tiktok', accountId);
        try {
          const tiktokClient = require('../tiktok/client');
          tiktokClient.invalidate();
        } catch (_) { /* client may not be loaded */ }
        break;
      case 'youtube':
        // deleteEntry on the channelId key inside google.channels
        // We store channels under google namespace as google.channels.<channelId>
        // The disconnect wipes via the store's invalidate hook.
        secretStore.invalidate({ namespace: 'google', key: accountId });
        try {
          const ytClient = require('../youtube/analytics-client');
          ytClient.invalidate(accountId);
        } catch (_) { /* client may not be loaded */ }
        break;
      case 'soundcloud':
        await secretStore.deleteEntry('soundcloud', 'client');
        try {
          const scClient = require('../soundcloud/client');
          scClient.invalidate();
        } catch (_) { /* client may not be loaded */ }
        break;
      case 'spotify':
        await secretStore.deleteEntry('spotify', 'client');
        try {
          const spClient = require('../spotify/client');
          spClient.invalidate();
        } catch (_) { /* client may not be loaded */ }
        break;
      default:
        // Unknown platform — graceful no-op
        break;
    }
  } catch (_) {
    // deleteEntry may fail if encryption is unavailable; return not-connected DTO
  }
  return buildDto(platform, accountId, { connected: false });
}

/**
 * Handle connections:client:save — validate payload, write clientId+clientSecret
 * to secret-store for app-wide platforms (SoundCloud, Spotify). NEVER settings.json.
 * Returns a token-free ConnectionStatus DTO.
 * @param {object} secretStore
 * @param {object} rawPayload  IPC payload (attacker-controlled → MUST validate)
 * @returns {Promise<ConnectionStatus>}
 */
async function handleClientSave(secretStore, rawPayload) {
  const clean = validateConnectionsClientSave(rawPayload);
  await secretStore.setClient(clean.platform, {
    clientId: clean.clientId,
    clientSecret: clean.clientSecret,
  });
  return getStatus(secretStore, clean.platform, 'app');
}

// ── Handler registration ──────────────────────────────────────────────────────

/**
 * Register all connections:* IPC handlers.
 * Called from electron/ipc-handlers.js registerIpcHandlers().
 *
 * @param {{ ipcMain:object, CHANNELS:object, validateSender:function, secretStore:object }} ctx
 */
function registerConnectionsHandlers(ctx) {
  const { ipcMain, CHANNELS, validateSender, secretStore } = ctx;

  // connections:list → ConnectionStatus[]
  ipcMain.handle(CHANNELS.CONNECTIONS.LIST, (event) => {
    validateSender(event);
    return listAllStatuses(secretStore);
  });

  // connections:status (platform, accountId) → ConnectionStatus
  ipcMain.handle(CHANNELS.CONNECTIONS.STATUS, (event, platform, accountId) => {
    validateSender(event);
    if (typeof platform !== 'string' || !platform) return buildDto('', '', { connected: false });
    if (typeof accountId !== 'string' || !accountId) return buildDto(platform, '', { connected: false });
    return getStatus(secretStore, platform, accountId);
  });

  // connections:connect (platform, accountId) → { started: true } | { error }
  // For loopback OAuth platforms (youtube, tiktok), this would launch the OS
  // browser to the auth URL. The full loopback/paste flow is NOT yet wired
  // (WU-B7/B3 is future work). Rather than returning a misleading { started:true }
  // that causes the renderer to show "success" without doing anything, return
  // { error: 'oauth_not_implemented' } so the renderer can display an honest
  // "not available yet" notice. (CONN-2)
  // For Meta (D3) the paste flow goes through connections:meta:save.
  // For Bluesky (keyless) connect confirms status immediately.
  ipcMain.handle(CHANNELS.CONNECTIONS.CONNECT, async (event, platform, accountId) => {
    validateSender(event);
    if (typeof platform !== 'string' || !platform) return { error: 'invalid_platform' };
    if (platform === 'bluesky') {
      return { started: true, status: buildDto('bluesky', 'public', { connected: true }) };
    }
    // Meta uses the token-paste flow (connections:meta:save) — connect is not
    // launched via this channel for Meta assets.
    if (platform === 'instagram' || platform === 'facebook') {
      return { error: 'use_meta_save', message: 'Meta connections use the token-paste flow (connections:meta:save).' };
    }
    // App-level client-credential platforms (spotify, soundcloud) use connections:client:save.
    if (platform === 'spotify' || platform === 'soundcloud') {
      return { error: 'use_client_save', message: 'This platform uses the client-credentials flow (connections:client:save).' };
    }
    // TikTok: OAuth flow now wired via connections:tiktok:oauth:start/complete.
    if (platform === 'tiktok') {
      return { error: 'use_tiktok_oauth', message: 'TikTok uses the OAuth flow (connections:tiktok:oauth:start).' };
    }
    // Loopback OAuth platforms (youtube): OAuth flow not yet wired.
    return { error: 'oauth_not_implemented' };
  });

  // connections:reconnect (platform, accountId) → { started: true } | { error }
  // Same as connect — re-launch the flow (pre-filled for the known accountId).
  ipcMain.handle(CHANNELS.CONNECTIONS.RECONNECT, async (event, platform, accountId) => {
    validateSender(event);
    if (typeof platform !== 'string' || !platform) return { error: 'invalid_platform' };
    if (platform === 'bluesky') {
      return { started: true, status: buildDto('bluesky', 'public', { connected: true }) };
    }
    if (platform === 'instagram' || platform === 'facebook') {
      return { error: 'use_meta_oauth', message: 'Meta connections use the OAuth flow (connections:meta:oauth:start).' };
    }
    if (platform === 'spotify' || platform === 'soundcloud') {
      return { error: 'use_client_save', message: 'This platform uses the client-credentials flow (connections:client:save).' };
    }
    if (platform === 'tiktok') {
      return { error: 'use_tiktok_oauth', message: 'TikTok uses the OAuth flow (connections:tiktok:oauth:start).' };
    }
    return { error: 'oauth_not_implemented' };
  });

  // connections:disconnect (platform, accountId) → ConnectionStatus
  ipcMain.handle(CHANNELS.CONNECTIONS.DISCONNECT, async (event, platform, accountId) => {
    validateSender(event);
    if (typeof platform !== 'string' || !platform) return buildDto('', '', { connected: false });
    const id = (typeof accountId === 'string' && accountId) ? accountId : 'app';
    return handleDisconnect(secretStore, platform, id);
  });

  // connections:meta:save ({ assetId, token, igUserId?, pageId? }) → ConnectionStatus | { error }
  ipcMain.handle(CHANNELS.CONNECTIONS.META_SAVE, async (event, rawPayload) => {
    validateSender(event);
    try {
      return await handleMetaSave(secretStore, rawPayload);
    } catch (err) {
      // validation errors return { error } rather than throwing to the renderer
      return { error: (err && err.message) || 'meta_save_failed' };
    }
  });

  // connections:client:save ({ platform, clientId, clientSecret }) → ConnectionStatus | { error }
  // App-wide client_credentials for SoundCloud/Spotify/Meta/TikTok — ONLY in secret-store.
  ipcMain.handle(CHANNELS.CONNECTIONS.CLIENT_SAVE, async (event, rawPayload) => {
    validateSender(event);
    try {
      return await handleClientSave(secretStore, rawPayload);
    } catch (err) {
      return { error: (err && err.message) || 'client_save_failed' };
    }
  });

  // ── Meta Phase C OAuth channels ─────────────────────────────────────────────

  // connections:meta:oauth:start ({ platform, accountId }) → { flowId } | { error }
  ipcMain.handle(CHANNELS.CONNECTIONS.META_OAUTH_START, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateMetaOauthStart(rawPayload);
      const metaOauth = require('../meta/oauth');
      return await metaOauth.startFlow({ platform: clean.platform, accountId: clean.accountId });
    } catch (err) {
      return { error: (err && err.message) || 'meta_oauth_start_failed' };
    }
  });

  // connections:meta:oauth:pages ({ flowId }) → { pages } | { error }
  ipcMain.handle(CHANNELS.CONNECTIONS.META_OAUTH_PAGES, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateOauthFlowId(rawPayload);
      const metaOauth = require('../meta/oauth');
      return await metaOauth.getPages({ flowId: clean.flowId });
    } catch (err) {
      return { error: (err && err.message) || 'meta_oauth_pages_failed' };
    }
  });

  // connections:meta:oauth:save ({ flowId, pageId, accountId }) → ConnectionStatus | { error }
  ipcMain.handle(CHANNELS.CONNECTIONS.META_OAUTH_SAVE, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateMetaOauthSave(rawPayload);
      const metaOauth = require('../meta/oauth');
      const entry = metaOauth.buildEntry({ flowId: clean.flowId, pageId: clean.pageId });
      if (entry && entry.error) return entry;
      // WU-B11 completion: stamp the artist-account linkage (validated by
      // validateMetaOauthSave) onto the persisted entry so scraper-runner's
      // api-identity resolver can route THIS artist's IG/FB scrapes through
      // the Graph API path. buildEntry stays account-agnostic by design.
      entry.accountId = clean.accountId;
      await secretStore.setEntry('meta', clean.pageId, entry);
      metaOauth.cancelFlow({ flowId: clean.flowId }); // zero the flow record
      return _metaStatusForAsset(secretStore, clean.pageId);
    } catch (err) {
      return { error: (err && err.message) || 'meta_oauth_save_failed' };
    }
  });

  // connections:meta:oauth:cancel ({ flowId }) → { ok: true }
  ipcMain.handle(CHANNELS.CONNECTIONS.META_OAUTH_CANCEL, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateOauthFlowId(rawPayload);
      const metaOauth = require('../meta/oauth');
      return metaOauth.cancelFlow({ flowId: clean.flowId });
    } catch (_) {
      return { ok: true }; // cancel is always idempotent from the renderer's perspective
    }
  });

  // ── TikTok Login Kit OAuth channels ─────────────────────────────────────────

  // connections:tiktok:oauth:start ({ accountId, fixedPort? }) → { flowId } | { error }
  ipcMain.handle(CHANNELS.CONNECTIONS.TIKTOK_OAUTH_START, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateTiktokOauthStart(rawPayload);
      const tiktokOauth = require('../tiktok/oauth');
      return await tiktokOauth.startFlow(clean);
    } catch (err) {
      return { error: (err && err.message) || 'tt_oauth_start_failed' };
    }
  });

  // connections:tiktok:oauth:complete ({ flowId }) → { openId } | { error }
  ipcMain.handle(CHANNELS.CONNECTIONS.TIKTOK_OAUTH_COMPLETE, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateOauthFlowId(rawPayload);
      const tiktokOauth = require('../tiktok/oauth');
      const result = await tiktokOauth.completeFlow({ flowId: clean.flowId });
      if (result && result.error) return result;
      // Return a ConnectionStatus DTO for the new openId
      return _tiktokStatusForOpenId(secretStore, result.openId);
    } catch (err) {
      return { error: (err && err.message) || 'tt_oauth_complete_failed' };
    }
  });

  // connections:tiktok:oauth:cancel ({ flowId }) → { ok: true }
  ipcMain.handle(CHANNELS.CONNECTIONS.TIKTOK_OAUTH_CANCEL, async (event, rawPayload) => {
    validateSender(event);
    try {
      const clean = validateOauthFlowId(rawPayload);
      const tiktokOauth = require('../tiktok/oauth');
      return tiktokOauth.cancelFlow({ flowId: clean.flowId });
    } catch (_) {
      return { ok: true };
    }
  });
}

module.exports = {
  buildDto,
  listAllStatuses,
  getStatus,
  handleMetaSave,
  handleClientSave,
  handleDisconnect,
  registerConnectionsHandlers,
  // Exported for testing (CONN-1)
  _inferMetaPlatform,
  // Exported for testing (DEEP-031)
  _compoundPlatformStatuses,
  // Exported for testing (B7)
  _metaStatusForAsset,
};
