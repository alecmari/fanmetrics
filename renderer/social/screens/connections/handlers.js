// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// screens/connections/handlers.js — Connections delegated actions + route loader.
//
// Per-screen handler module (mirrors screens/data/sync/handlers.js pattern).
// Delegated data-action keys:
//
//   connections-connect      — launch OAuth loopback flow or confirm active
//   connections-disconnect   — wipe token from secret-store
//   connections-meta-save    — write Meta System-User-token (D3 paste path)
//   connections-client-save  — write SoundCloud/Spotify clientId+clientSecret
//   connections-open-capture — open the capture window for a capture-section platform
//
// All IPC calls return ConnectionStatus DTOs only (no raw tokens). On success
// or failure, state.connections is reloaded and the screen re-renders.
//
// ctx === state. _render / _rerenderWithLoad are attached to state by app.js.
import { loadConnectionsVM } from '../../adapters/connections-adapter.js';

import { showToast } from '../../core/toast.js';
import { manualCaptureWindowAvailableFrom } from '../../components/collection-moved.js';
function _rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  if (typeof ctx._render === 'function') return ctx._render();
}

// Theme tokens snapshotted (RESOLVED values, never recomputed) for the capture
// companion panel so it matches the live app theme. CLOSED allowlist —
// lockstep with electron/shared/validate.js CAPTURE_THEME_KEYS.
const CAPTURE_THEME_TOKENS = [
  '--bg', '--bg-2', '--bg-3', '--surface', '--surface-2',
  '--border', '--border-2', '--text', '--text-2', '--text-3',
  '--accent', '--accent-2', '--accent-tint', '--accent-tint-2', '--accent-ink',
  '--good', '--good-ink', '--warn', '--warn-ink', '--bad', '--bad-ink',
  '--info', '--info-ink', '--card-bg', '--card-border', '--scrim',
];

// 1.9 F1 retired four of those names as CSS tokens. The payload KEYS above
// stay (they are the message contract with validate.js and the panel); only
// where each value is read from moves to the successor token. Every other key
// reads its own name.
const CAPTURE_THEME_SOURCE = Object.freeze({
  '--surface': '--sf-raised',
  '--surface-2': '--sf-raised-2',
  '--border': '--rule',
  '--border-2': '--rule-strong',
});

// Snapshot the resolved theme custom properties off :root. Returns null in
// non-DOM contexts (tests) or on any failure — the panel then falls back to
// its static dark ladder, so this is always best-effort.
export function snapshotCaptureTheme() {
  try {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null;
    const styles = getComputedStyle(document.documentElement);
    const out = {};
    for (const name of CAPTURE_THEME_TOKENS) {
      const value = styles.getPropertyValue(CAPTURE_THEME_SOURCE[name] || name).trim();
      if (value) out[name] = value;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch (_) {
    return null;
  }
}

// ── IPC guard ─────────────────────────────────────────────────────────────────

function _api() {
  return (typeof window !== 'undefined' && window.api && window.api.connections)
    ? window.api.connections
    : null;
}

function _captureApi() {
  return (typeof window !== 'undefined' && window.api && window.api.capture)
    ? window.api.capture
    : null;
}

// ── Field readers ─────────────────────────────────────────────────────────────

function _readField(platform, accountId, fieldName) {
  if (typeof document === 'undefined') return '';
  const card = document.querySelector(
    `.conn-card[data-platform="${CSS.escape(platform)}"][data-account-id="${CSS.escape(accountId)}"]`
  );
  if (!card) return '';
  const input = card.querySelector(`[data-conn-field="${CSS.escape(fieldName)}"]`);
  return input ? String(input.value || '').trim() : '';
}

// FIX 1: the CARD's own platform (e.g. 'tiktok_2' for a linked/suffixed
// account) is what _readField needs to locate the right .conn-card — it is
// NOT necessarily the same as the platform a credential save is stored under
// (TikTok/Meta client credentials are canonical/app-wide regardless of which
// suffixed card's panel the user typed them into). Deriving it from the
// clicked element's closest .conn-card, rather than trusting a literal
// data-platform on the button, keeps field-reads correct for every card
// while leaving the canonical save platform untouched.
function _cardPlatform(target) {
  if (!target || typeof target.closest !== 'function') return '';
  const card = target.closest('.conn-card');
  return (card && card.dataset && card.dataset.platform) || '';
}

// ── Reload helper ─────────────────────────────────────────────────────────────

async function _reload(ctx) {
  ctx.connections = await loadConnectionsVM(ctx.activeArtistId || null);
  _rerender(ctx);
}

// ── Actions ────────────────────────────────────────────────────────────────────

export const actions = {
  // Trigger connect / OAuth loopback flow for a platform+accountId.
  'connections-connect': async (target, ctx) => {
    const api = _api();
    if (!api) return;
    const platform = target && target.dataset.platform;
    const accountId = target && target.dataset.accountId;
    if (!platform || !accountId) return;
    try {
      const result = await api.connect(platform, accountId);
      if (result && result.error) {
        if (result.error === 'oauth_not_implemented') {
          showToast('info', 'OAuth connect for this platform is not available yet.');
        } else if (
          result.error !== 'use_meta_save' &&
          result.error !== 'use_meta_oauth' &&
          result.error !== 'use_client_save' &&
          result.error !== 'use_tiktok_oauth'
        ) {
          showToast('error', `Connect failed: ${result.error}`);
        }
        // use_meta_oauth / use_tiktok_oauth / use_client_save handled by their own panel buttons
      }
    } catch (err) {
      showToast('error', `Connect failed: ${(err && err.message) || String(err)}`);
    }
    await _reload(ctx);
  },

  // Meta OAuth start: opens the system browser → awaits getPages → shows page picker.
  'connections-meta-oauth-start': async (target, ctx) => {
    const api = _api();
    if (!api || typeof api.metaOauthStart !== 'function') return;
    const platform = target && target.dataset.platform;
    const accountId = target && target.dataset.accountId;
    if (!platform || !accountId) return;

    // WU-B11: the OAuth flow's accountId is the ARTIST linkage persisted on
    // the credential entry (scraper-runner resolves the Graph path by it).
    // Placeholder cards carry accountId='app' (workspace-level), so prefer the
    // active artist — connections made while artist X is active belong to X.
    const linkAccountId = ctx.activeArtistId || accountId;

    // Persist app credentials first (if fields are filled; no-op if empty).
    const clientId = _readField(platform, accountId, 'clientId');
    const clientSecret = _readField(platform, accountId, 'clientSecret');
    if (clientId && clientSecret) {
      try {
        const saveResult = await api.clientSave({ platform, clientId, clientSecret });
        if (saveResult && saveResult.error) {
          // CONN-4: a rejected app-credential save used to be swallowed here,
          // then the flow failed later with an opaque 'meta_oauth_no_client'.
          // Surface the REAL reason in-card and stop.
          ctx.connectionsMetaOauth = {
            platform, accountId, flowId: null, loading: false, pages: null,
            error: `App credentials not saved: ${saveResult.error}`,
          };
          _rerender(ctx);
          return;
        }
      } catch (err) {
        ctx.connectionsMetaOauth = {
          platform, accountId, flowId: null, loading: false, pages: null,
          error: `App credentials not saved: ${(err && err.message) || String(err)}`,
        };
        _rerender(ctx);
        return;
      }
    }

    let flowId;
    try {
      const startResult = await api.metaOauthStart({ platform, accountId: linkAccountId });
      if (!startResult || startResult.error) {
        // IN-CARD error (not ctx.notice): the global notice renders at the top
        // of the settings page, off-viewport when the user is scrolled to this
        // card — it read as "nothing happens". The panel's errorHtml slot shows
        // it right under the button they clicked.
        ctx.connectionsMetaOauth = {
          platform, accountId, flowId: null, loading: false, pages: null,
          error: (startResult && startResult.error) || 'unknown',
        };
        _rerender(ctx);
        return;
      }
      flowId = startResult.flowId;
    } catch (err) {
      ctx.connectionsMetaOauth = {
        platform, accountId, flowId: null, loading: false, pages: null,
        error: (err && err.message) || String(err),
      };
      _rerender(ctx);
      return;
    }

    ctx.connectionsMetaOauth = { platform, accountId, linkAccountId, flowId, loading: true, pages: null, error: null };
    _rerender(ctx);

    try {
      const pagesResult = await api.metaOauthPages({ flowId });
      if (!pagesResult || pagesResult.error) {
        ctx.connectionsMetaOauth = {
          platform, accountId, flowId,
          loading: false, pages: null,
          error: (pagesResult && pagesResult.error) || 'meta_oauth_failed',
        };
        _rerender(ctx);
        return;
      }
      ctx.connectionsMetaOauth = { platform, accountId, linkAccountId, flowId, loading: false, pages: pagesResult.pages, error: null };
      _rerender(ctx);
    } catch (err) {
      ctx.connectionsMetaOauth = {
        platform, accountId, flowId,
        loading: false, pages: null,
        error: (err && err.message) || 'meta_oauth_failed',
      };
      _rerender(ctx);
    }
  },

  // Meta OAuth save: user chose a page → persist → reload.
  'connections-meta-oauth-save': async (target, ctx) => {
    const api = _api();
    if (!api || typeof api.metaOauthSave !== 'function') return;
    const platform = target && target.dataset.platform;
    const accountId = target && target.dataset.accountId;
    if (!platform || !accountId) return;

    const oauthState = ctx.connectionsMetaOauth;
    const flowId = oauthState && oauthState.flowId;
    if (!flowId) return;

    const pageId = _readField(platform, accountId, 'pageId');
    if (!pageId) {
      showToast('error', 'Select a page to connect.');
      _rerender(ctx);
      return;
    }

    try {
      // WU-B11: persist the ARTIST linkage captured at flow start (falls back
      // to the card accountId for older in-flight flows).
      const result = await api.metaOauthSave({
        flowId, pageId,
        accountId: (oauthState && oauthState.linkAccountId) || accountId,
      });
      ctx.connectionsMetaOauth = null;
      if (result && result.error) {
        showToast('error', `Save failed: ${result.error}`);
      } else {
        showToast('success', `${platform === 'instagram' ? 'Instagram' : 'Facebook'} connected via OAuth.`);
      }
    } catch (err) {
      ctx.connectionsMetaOauth = null;
      showToast('error', `Save failed: ${(err && err.message) || String(err)}`);
    }
    await _reload(ctx);
  },

  // Meta OAuth cancel: zero the in-memory flow.
  'connections-meta-oauth-cancel': async (target, ctx) => {
    const api = _api();
    const oauthState = ctx.connectionsMetaOauth;
    const flowId = oauthState && oauthState.flowId;
    ctx.connectionsMetaOauth = null;
    if (api && typeof api.metaOauthCancel === 'function' && flowId) {
      try { await api.metaOauthCancel({ flowId }); } catch (_) { /* graceful */ }
    }
    _rerender(ctx);
  },

  // TikTok OAuth start: opens system browser → awaits completion → reload.
  'connections-tiktok-oauth-start': async (target, ctx) => {
    const api = _api();
    if (!api || typeof api.tiktokOauthStart !== 'function') return;
    const accountId = target && (target.dataset.accountId || '');
    // FIX 1: scope field reads to the CLICKED card's own platform (may be a
    // suffixed key like 'tiktok_2' for a linked account) — the card wrapper's
    // data-platform, not the hardcoded literal 'tiktok'. The credential SAVE
    // below still targets the canonical 'tiktok' namespace (one client
    // credential app-wide, regardless of which suffixed card saves it).
    const cardPlatform = _cardPlatform(target) || 'tiktok';

    // WU-B11: like the Meta flow, the persisted entry's accountId is the
    // ARTIST linkage — prefer the active artist over the card's 'app'/openId.
    const linkAccountId = ctx.activeArtistId || accountId;

    // Persist client credentials first if fields are filled.
    const clientId = _readField(cardPlatform, accountId, 'clientId');
    const clientSecret = _readField(cardPlatform, accountId, 'clientSecret');
    if (clientId && clientSecret) {
      try {
        const saveResult = await api.clientSave({ platform: 'tiktok', clientId, clientSecret });
        if (saveResult && saveResult.error) {
          // CONN-4: surface a rejected credential save instead of failing
          // later with an opaque 'tt_oauth_no_client'.
          ctx.connectionsTiktokOauth = {
            accountId, flowId: null, loading: false,
            error: `App credentials not saved: ${saveResult.error}`,
          };
          _rerender(ctx);
          return;
        }
      } catch (err) {
        ctx.connectionsTiktokOauth = {
          accountId, flowId: null, loading: false,
          error: `App credentials not saved: ${(err && err.message) || String(err)}`,
        };
        _rerender(ctx);
        return;
      }
    }

    // Optional fixed port.
    const portRaw = _readField(cardPlatform, accountId, 'fixedPort');
    const fixedPort = portRaw ? parseInt(portRaw, 10) : undefined;
    const startPayload = { accountId: linkAccountId };
    if (fixedPort && fixedPort > 0) startPayload.fixedPort = fixedPort;
    // Linked accounts (2026-09-01): tell the backend WHICH of this artist's
    // TikTok rows is being connected ('tiktok' or 'tiktok_2'…). Without it two
    // personas on one artist both resolve to the same artist id and the
    // scraper's identity resolver refuses to pick — neither gets the API.
    if (/^tiktok(_\d+)?$/.test(cardPlatform)) startPayload.platformKey = cardPlatform;

    let flowId;
    try {
      const startResult = await api.tiktokOauthStart(startPayload);
      if (!startResult || startResult.error) {
        // IN-CARD error, not ctx.notice — the top-of-page notice is off-viewport
        // at this scroll depth and reads as "nothing happens" (same fix as the
        // meta start path above).
        ctx.connectionsTiktokOauth = {
          accountId, flowId: null, loading: false,
          error: (startResult && startResult.error) || 'unknown',
        };
        _rerender(ctx);
        return;
      }
      flowId = startResult.flowId;
    } catch (err) {
      ctx.connectionsTiktokOauth = {
        accountId, flowId: null, loading: false,
        error: (err && err.message) || String(err),
      };
      _rerender(ctx);
      return;
    }

    ctx.connectionsTiktokOauth = { accountId, flowId, loading: true, error: null };
    _rerender(ctx);

    try {
      const result = await api.tiktokOauthComplete({ flowId });
      if (result && result.error) {
        ctx.connectionsTiktokOauth = { accountId, flowId: null, loading: false, error: result.error };
      } else {
        ctx.connectionsTiktokOauth = null;
        showToast('success', 'TikTok connected.');
      }
    } catch (err) {
      ctx.connectionsTiktokOauth = { accountId, flowId: null, loading: false, error: (err && err.message) || String(err) };
    }
    await _reload(ctx);
  },

  // TikTok OAuth cancel.
  'connections-tiktok-oauth-cancel': async (target, ctx) => {
    const api = _api();
    const oauthState = ctx.connectionsTiktokOauth;
    const flowId = oauthState && oauthState.flowId;
    ctx.connectionsTiktokOauth = null;
    if (api && typeof api.tiktokOauthCancel === 'function' && flowId) {
      try { await api.tiktokOauthCancel({ flowId }); } catch (_) { /* graceful */ }
    }
    _rerender(ctx);
  },

  // Disconnect: wipe the secret-store entry and call client invalidate().
  'connections-disconnect': async (target, ctx) => {
    const api = _api();
    if (!api) return;
    const platform = target && target.dataset.platform;
    const accountId = target && target.dataset.accountId;
    if (!platform || !accountId) return;
    try {
      await api.disconnect(platform, accountId);
    } catch (err) {
      showToast('error', `Disconnect failed: ${(err && err.message) || String(err)}`);
    }
    await _reload(ctx);
  },

  // Meta System-User-token paste (D3).
  'connections-meta-save': async (target, ctx) => {
    const api = _api();
    if (!api) return;
    const platform = target && target.dataset.platform;
    const accountId = target && target.dataset.accountId;
    if (!platform || !accountId) return;

    const assetId = _readField(platform, accountId, 'assetId');
    const igUserId = _readField(platform, accountId, 'igUserId') || null;
    const token = _readField(platform, accountId, 'token');

    if (!assetId || !token) {
      showToast('error', 'Asset ID and token are required.');
      _rerender(ctx);
      return;
    }

    try {
      // CONN-1: send the card's platform explicitly so a Facebook save is
      // stored as platform=facebook. Without it, handleMetaSave's heuristic
      // (igUserId → instagram, else default instagram) mis-stored every Meta
      // save lacking an igUserId as instagram. The handler honors an explicit
      // facebook/instagram platform over the heuristic.
      // WU-B11: include the active artist as the entry's account linkage so
      // scraper-runner can resolve this asset for that artist's scrapes.
      const result = await api.metaSave({
        platform, assetId, igUserId, token,
        ...(ctx.activeArtistId ? { accountId: ctx.activeArtistId } : {}),
      });
      if (result && result.error) {
        showToast('error', `Save failed: ${result.error}`);
      } else {
        showToast('success', `${platform === 'instagram' ? 'Instagram' : 'Facebook'} connected.`);
      }
    } catch (err) {
      showToast('error', `Save failed: ${(err && err.message) || String(err)}`);
    }
    await _reload(ctx);
  },

  // Client-credentials save for SoundCloud / Spotify / Meta / TikTok.
  'connections-client-save': async (target, ctx) => {
    const api = _api();
    if (!api) return;
    // `platform` is the CANONICAL save target (e.g. the TikTok oauth panel's
    // Save-credentials button hardcodes 'tiktok' — one client credential
    // app-wide regardless of which suffixed card's panel it was typed into).
    // FIX 1: field reads must be scoped to the CLICKED card's own platform
    // (which may be a suffixed key like 'tiktok_2'), not the canonical save
    // platform — otherwise the field lookup misses the card entirely and
    // silently reads ''.
    const platform = target && target.dataset.platform;
    const accountId = target && target.dataset.accountId;
    if (!platform || !accountId) return;
    const cardPlatform = _cardPlatform(target) || platform;

    const clientId = _readField(cardPlatform, accountId, 'clientId');
    const clientSecret = _readField(cardPlatform, accountId, 'clientSecret');

    if (!clientId || !clientSecret) {
      showToast('error', 'Client ID and Client Secret are required.');
      _rerender(ctx);
      return;
    }

    try {
      const result = await api.clientSave({ platform, clientId, clientSecret });
      if (result && result.error) {
        showToast('error', `Save failed: ${result.error}`);
      } else {
        showToast('success', 'Credentials saved.');
      }
    } catch (err) {
      showToast('error', `Save failed: ${(err && err.message) || String(err)}`);
    }
    await _reload(ctx);
  },

  // Open the capture window for a capture-section platform.
  // CONN-3: captureApi.open() may return { error: '...' } without throwing;
  // propagate that error to a notice so the user sees it instead of a silent no-op.
  // Mirrors the pattern in renderer/social/screens/data/sync/handlers.js capture-open action.
  'connections-open-capture': async (target, ctx) => {
    if (!manualCaptureWindowAvailableFrom(ctx)) return;
    const captureApi = _captureApi();
    if (!captureApi || typeof captureApi.open !== 'function') return;
    const platform = target && target.dataset.platform;
    if (!platform) return;
    const accountId = ctx.activeArtistId;
    if (!accountId) {
      // ONB guard: capture needs an active artist. Before any artist is added
      // activeArtistId is null, so this used to be a silent no-op — toast guidance
      // instead so the click isn't a dead end.
      showToast('info', 'Select an artist first.');
      _rerender(ctx);
      return;
    }
    try {
      const res = await captureApi.open(accountId, platform, snapshotCaptureTheme());
      if (res && res.error) {
        showToast('error', `Could not open capture window: ${res.error}`);
        _rerender(ctx);
      }
    } catch (err) {
      showToast('error', `Could not open capture: ${(err && err.message) || String(err)}`);
      _rerender(ctx);
    }
  },
};

// Route loader. Populates state.connections.
// The screen requires an active artist for capture-sync status.
export async function load(state) {
  // DEEP-015: drop a slow load for the prior artist scope rather than
  // overwrite the newly-switched-to scope's Connections VM.
  const loadArtist = state.activeArtistId || null;
  const vm = await loadConnectionsVM(loadArtist);
  if ((state.activeArtistId || null) !== loadArtist) return;
  state.connections = vm;
}

// ═════════════════════════════════════════════════════════════════════════════
// U-60 · THE PORT — the capture-surface board's route loader + delegated actions
// ═════════════════════════════════════════════════════════════════════════════
//
// CONTRACT: CONNECTIONS-REFINED.html's own dispatcher at :1601-1629 — six
// `data-action` values, and only six: lane · att · how · step · stepnav ·
// capture.
//
// Everything ABOVE this banner is the LEGACY Connections handler set (the
// Settings sub-section's `actions` + `load`, imported by
// screens/settings/handlers.js). It is left BYTE-IDENTICAL: the port is
// ADDITIVE and shares no export name with it — the same posture this unit's
// adapter stage took in adapters/connections-adapter.js.
//
// REGISTRATION IS ROUTE-SCOPED (screens/connections/index.js calls
// registerRouteActions('connections', boardActions)). All six names are
// generic English words that another screen could legitimately want; a flat
// global registration would make whichever screen's index.js imported LAST win
// for every one of them, which is the exact class of bug W-INTERACT-FIX-2
// closed for `compare-pin`.
//
// ── RECORDED DEVIATION (L1) ─────────────────────────────────────────────────
//   D-U60V-1 · A231 FIX (2026-08-18, FR-9). The element stays a REAL
//   `<a href="#/..." data-action="capture">` anchor — no hashchange navigation
//   exists in this renderer, so this handler is the whole navigation
//   behaviour, not an interception of one — but its href previously named
//   `#/sync` (**Data ▸ Sync**, router/index.js:115/:143) while this handler
//   opens a capture WINDOW and never visits that screen. Because dispatch()
//   (app.js:2425-2427) never falls through to `handleAction` for a REGISTERED
//   action — the only place `data-route`/`data-section` are read
//   (app.js:1375/:1417) — nothing ever called `event.preventDefault()`, so the
//   browser's own default anchor navigation still fired unopposed on every
//   click: `location.hash` was permanently rewritten to `#/sync`, a route the
//   app never actually visited, and stayed there across later navigation and
//   into the next boot (`_applyHashParams()` reads it back at boot and
//   overrides the persisted route). See card.js's `renderCaptureActions` for
//   the href fix (now `#/connections`, the screen this handler actually
//   leaves the user on). This handler calls `event.preventDefault()` as its
//   first line, belt-and-suspenders: whatever the href names, the browser's
//   own navigation must never be left to rewrite `location.hash` behind the
//   app's own router's back.

import {
  loadConnectionsBoardVM,
  emptyConnectionsBoardVM,
  CAPTURE_PLATFORMS,
} from '../../adapters/connections-adapter.js';
import { basePlatform } from '../../lib.js';
import { loadConnectionsIntegrity } from './right-pane.js';
// W1c stack FIX (finding 3) — cross-screen installer boot, per the preamble's
// "Cross-screen installers" ruling. This screen emits `data-action="pop"` from
// card.js:109 and view.js and registers seven `conn:*` keys in pop-keys.js, but
// `initPopover()` was called from Music's, Today's, Content's and Explore's own
// mounts and never from this one — so routing to Connections FIRST left all
// seven ⓘ inert, including the coverage-vocabulary and freshness-gate doors
// that exist ONLY inside those popovers. Idempotent by the engine's own
// contract, guarded so a missing popover degrades the ⓘ rather than taking the
// route down.
import { initPopover } from '../../components/popover.js';

// F-35: the closed 7-platform capture set (electron/shared/validate.js
// CAPTURE_PLATFORMS, mirrored additively here via the adapter's own export —
// nothing here widens or narrows that set). The board draws a card, and this
// screen's `capture` <a>, for EVERY roster row regardless of platform
// (card.js's `renderCaptureActions` — out of this unit's writable scope, and
// pinned unconditional by tests/connections-board.test.js's frozen U-60 (a)
// clause), so a row for a platform that will never have a capture family
// (SoundCloud, YouTube Music — both explicitly barred from ever joining the
// closed set) still renders the CTA. Rather than let that click reach the
// backend and come back as the generic, unhelpful "Invalid capture platform"
// string, this pre-flight names the REASON before the IPC round-trip: still
// visible (never a silent no-op), but honest about WHY, per platform family.
const _CAPTURE_ELIGIBLE = new Set(CAPTURE_PLATFORMS.map((cp) => cp.key));
const _CAPTURE_INELIGIBLE_REASONS = {
  soundcloud: 'SoundCloud connects through client-credential API access, not a hand-run capture — there is no capture window for it.',
  youtubemusic: 'YouTube Music has no capture family — nothing here reads a dashboard page for it.',
  youtube: 'YouTube has no capture family — nothing here reads a dashboard page for it.',
};
function _captureIneligibleReason(platform) {
  const base = basePlatform(String(platform || '')) || String(platform || '');
  if (_CAPTURE_ELIGIBLE.has(base)) return null;
  return _CAPTURE_INELIGIBLE_REASONS[base]
    || `${base || 'This platform'} is not one of the platforms the capture window supports.`;
}

function _u60Rerender(ctx) {
  if (typeof ctx._render === 'function') return ctx._render();
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  return undefined;
}

/**
 * The procedure guide for a uid, or null. U-63 owns the guides themselves
 * (SPOTIFY_STEPS is the ONE place an authored capture procedure is correct);
 * this reads whatever that unit has published on ctx and refuses to invent one
 * (A24). `null` means the stepper does not exist for this card, and both
 * `step` and `stepnav` no-op exactly as the artifact's own dispatcher does.
 */
function _u60Guide(ctx, uid) {
  const map = (ctx && ctx.connProcedures) || null;
  if (!map || !uid) return null;
  const g = map[uid];
  return (g && Array.isArray(g.steps) && g.steps.length) ? g : null;
}

export const boardActions = {
  // LANE — the four-lane switch (:941). Opening a different lane closes any
  // open procedure, because the card that owned it may no longer be drawn.
  lane: (target, ctx) => {
    const id = target && target.dataset && target.dataset.id;
    if (!id) return;
    ctx.connLane = String(id);
    ctx.connHow = null;
    ctx.connStep = 0;
    _u60Rerender(ctx);
  },

  // ATT — the attention filter. It keeps health === 'error' and nothing else:
  // it does not include warn, and it does not include the connections this
  // ledger never graded. The tallies beside it keep both sets visible.
  att: (target, ctx) => {
    const v = target && target.dataset && target.dataset.v;
    ctx.connAtt = String(v) === '1';
    ctx.connHow = null;
    ctx.connStep = 0;
    _u60Rerender(ctx);
  },

  // HOW — open/close one card's capture procedure. Toggling to a different
  // card resets the step, exactly as the artifact does.
  how: (target, ctx) => {
    const uid = target && target.dataset && target.dataset.uid;
    if (!uid) return;
    ctx.connHow = ctx.connHow === uid ? null : String(uid);
    ctx.connStep = 0;
    // optimize-16 · item 56 — the procedure lives in the row's details, so
    // opening it opens that row.
    if (ctx.connHow) ctx.connOpen = ctx.connHow;
    _u60Rerender(ctx);
  },

  // ROW — optimize-16 · U6 · item 56. Open/close one status-table row's
  // details (the connection's full card). One row open at a time; closing a
  // row also closes a procedure that was open inside it.
  row: (target, ctx) => {
    const uid = target && target.dataset && target.dataset.uid;
    if (!uid) return;
    const closing = ctx.connOpen === uid;
    ctx.connOpen = closing ? null : String(uid);
    if (closing && ctx.connHow === uid) { ctx.connHow = null; ctx.connStep = 0; }
    _u60Rerender(ctx);
  },

  // STEP — jump to a step by index. Clamped to the guide that exists; with no
  // guide there is nothing to step through and the click is a no-op.
  step: (target, ctx) => {
    const uid = target && target.dataset && target.dataset.uid;
    const guide = _u60Guide(ctx, uid);
    if (!guide) return;
    const i = Number(target.dataset.i);
    if (!Number.isFinite(i)) return;
    ctx.connStep = Math.max(0, Math.min(guide.steps.length - 1, i));
    _u60Rerender(ctx);
  },

  // STEPNAV — back / next, clamped at both ends.
  stepnav: (target, ctx) => {
    const uid = target && target.dataset && target.dataset.uid;
    const guide = _u60Guide(ctx, uid);
    if (!guide) return;
    const d = Number(target.dataset.d);
    if (!Number.isFinite(d)) return;
    const at = Number.isFinite(Number(ctx.connStep)) ? Number(ctx.connStep) : 0;
    ctx.connStep = Math.max(0, Math.min(guide.steps.length - 1, at + d));
    _u60Rerender(ctx);
  },

  // CAPTURE — D-U60V-1, A231 fix. The element is a real `<a href="#/connections">`
  // and THIS handler is its navigation behaviour: it opens the capture window
  // for THIS card's platform on THIS card's account, staying on this screen —
  // which is exactly what the href now names. It configures nothing and it
  // fetches nothing: the capture surface reads only the page a person
  // navigates to. `event.preventDefault()` runs first regardless of what the
  // href says: dispatch() never reaches `handleAction` for this (registered)
  // action, so nothing else would ever stop the browser's own default anchor
  // navigation from silently rewriting `location.hash` out from under the
  // app's own router.
  capture: async (target, ctx, _eventType, event) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const ds = (target && target.dataset) || {};
    const platform = ds.platform || null;
    const accountId = ds.accountId || ctx.activeArtistId || null;
    if (!platform) return;
    // Owner WIP (collection-moved.js): a build that explicitly withholds the
    // manual capture window says so instead of opening one.
    if (!manualCaptureWindowAvailableFrom(ctx)) {
      showToast('info', 'The capture window is not available in this build.');
      return;
    }
    // F-35 pre-flight: name the reason before the round-trip, for a platform
    // that will never join the closed capture set (see _captureIneligibleReason
    // above) — visible and platform-specific, not the backend's generic
    // "Invalid capture platform" string.
    const ineligibleReason = _captureIneligibleReason(platform);
    if (ineligibleReason) {
      showToast('info', ineligibleReason);
      return;
    }
    if (!accountId) {
      showToast('info', 'Select an artist first.');
      return;
    }
    const captureApi = _captureApi();
    if (!captureApi || typeof captureApi.open !== 'function') {
      showToast('error', 'The capture window is not available in this build.');
      return;
    }
    try {
      const res = await captureApi.open(accountId, platform, snapshotCaptureTheme());
      if (res && res.error) showToast('error', `Could not open capture window: ${res.error}`);
    } catch (err) {
      showToast('error', `Could not open capture: ${(err && err.message) || String(err)}`);
    }
  },
};

/**
 * loadConnectionsBoard(state) — the route loader for the ported board.
 *
 * Populates `state.connectionsBoard`. A stale scope's slow load is dropped
 * rather than allowed to overwrite the scope the user has already switched to
 * (the DEEP-015 guard the legacy loader above uses, for the same reason).
 * The adapter never throws; a thrown load here would still leave the screen
 * with the typed-absent board rather than nothing.
 */
export async function loadConnectionsBoard(state) {
  // The ⓘ engine, booted from this screen's own mount (finding 3). Before any
  // early return below, so a dropped stale load still leaves the doors live.
  try { initPopover(); } catch (_) { /* non-fatal: ⓘ stay closed */ }

  const loadArtist = state.activeArtistId || null;

  // TWO INDEPENDENT LEGS, each with its OWN guard. The board is the capture
  // ledger; the integrity record is the device roster + sync identity the right
  // pane and the collector-node panel read. A single try around both would let
  // one failure erase the other's typed absent reason, which is the merge this
  // codebase has been bitten by before.
  let vm;
  try {
    vm = await loadConnectionsBoardVM({ accountId: loadArtist });
  } catch (err) {
    vm = emptyConnectionsBoardVM(
      `The connections board did not load: ${(err && err.message) || String(err)}`
    );
  }

  let integrity = null;
  try {
    // Never throws by its own contract; a failed read narrows the pane to its
    // typed absent states. Guarded anyway — a null record is what every block
    // in that pane already knows how to say out loud.
    //
    // B5 (live-QA send-back) — `loadArtist` (the active artist, already
    // computed above for the board read) is threaded through so the pane's
    // sync read is scoped to a real account when one is selected, rather than
    // the hardcoded `null` that used to deterministically throw in the main
    // process on every visit to this screen.
    integrity = await loadConnectionsIntegrity(loadArtist);
  } catch (_err) {
    integrity = null;
  }

  if ((state.activeArtistId || null) !== loadArtist) return;
  state.connectionsBoard = vm;
  state.connIntegrity = integrity;
}
