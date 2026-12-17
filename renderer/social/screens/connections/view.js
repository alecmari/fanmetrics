// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// screens/connections/view.js — Connections HTML-string views (no DOM, no API
// calls; every DB-sourced string escaped; delegated data-action events only).
//
// renderConnectionsView: the Settings › API connections body.
//
// 2026-09-24 optimize-16 · Creds T — recomposed in the Settings row grammar
// (Apple System Settings register). The owner found the old surface "old and
// outdated": every service was a big boxed card with its credential form
// always open, stacked status chips that contradicted each other, and
// developer jargon. Now:
//   · ONE compact row per service — full-colour glyph, name, ONE plain
//     sentence that answers "do I need to do anything?". The words come from
//     the adapter's `connectionRowSummary()` (display shaping lives there).
//   · Forms are COLLAPSED by default behind a trailing "Set up…" / "Change
//     key…" / "Manage…" button. The panel stays IN the markup (`hidden`), so
//     every field handlers.js reads (`.conn-card[data-platform]
//     [data-account-id] [data-conn-field]`) is present whether it is open or
//     not. Open/closed is the Settings chassis' own disclosure bit
//     (`data-action="disc"` → `ctx.settingsDisc[id]`, screens/settings/
//     handlers.js) — no new action. The id carries the connected bit, so a
//     save or disconnect that flips the row closes its form on the repaint.
//   · Rows are grouped: services that need a key or a sign-in first, then a
//     quiet "No setup needed" group (capture-only, CSV-only, public, paused).
//     App Services keep their own groups (Social APIs / AI / App services).
//   · Every data-action name, data-conn-field, input id and the OAuth / token
//     / keyless / frozen / loopback / error states are unchanged in behaviour.
//
// renderConnectionsBoardView (below the banner): the capture-surface board.

import { escapeHtml, cleanHandle, looksLikeOpaqueId } from '../../lib.js';
import { deriveConnectionRemedyVM } from '../../adapters/connection-error-adapter.js';
import { connectionRowSummary } from '../../adapters/connections-adapter.js';
import { icon } from '../../icons.js';
import { platformBrandGlyph } from '../../components/platform.js';
import { section } from '../../components/section-grammar.js';
// The shared typed-absence engine, for the "did the platform catalogue
// actually answer" honest refusal below.
import { sectionErrorState, neverConfiguredState, routeAbsence } from '../../components/absence.js';
// For-Artists capture remains a desktop, owner-driven path.
import { manualCaptureWindowDisabledAttrs } from '../../components/collection-moved.js';

// The one privacy line every credential form carries (plain words, no
// storage-internals jargon).
const PRIVACY_LINE = '<p class="conn-privacy">Stored in your Mac’s Keychain.</p>';

/* REDESIGN-SEAM: connection-remedy row — the explanation line and its single
   action button. A reskin may restyle or relocate this block freely; what it
   must keep is the contract, not the markup: the `data-action` names emitted
   here (see connection-error-adapter.js), the `data-platform` / `data-account-id`
   attributes the delegated handler reads off the button, and the rule that the
   words come from the adapter rather than from the view. */
function _remedyLine(vm) {
  const errVM = deriveConnectionRemedyVM(vm);
  if (!errVM) return '';
  const detail = errVM.detail
    ? `<span class="conn-row-remedy-text muted sm">${escapeHtml(errVM.detail)}</span>`
    : '';
  const button = errVM.action
    ? `<button type="button" class="btn btn-sm conn-row-remedy-action"
        data-action="${escapeHtml(errVM.action)}"
        data-platform="${escapeHtml(vm.platform)}"
        data-account-id="${escapeHtml(vm.accountId)}"
      >${escapeHtml(errVM.actionLabel)}</button>`
    : '';
  if (!detail && !button) return '';
  return `<div class="conn-row-remedy">${detail}${button}</div>`;
}

// The status line: a small tone dot + one sentence. Tone is carried by the
// dot; the sentence stays in the readable text register (never red prose).
function _sumLine(tone, sentenceHtml) {
  return `<span class="conn-sum conn-sum-${escapeHtml(tone)}"><span class="conn-dot" aria-hidden="true"></span><span class="conn-sum-text">${sentenceHtml}</span></span>`;
}

function _detailLine(text) {
  const t = String(text || '').trim();
  return t ? `<span class="conn-row-detail">${escapeHtml(t)}</span>` : '';
}

// ── Auth-model panels (inside the collapsed disclosure) ──────────────────────

function _metaPanel(vm) {
  return `
    <div class="conn-panel conn-panel-meta">
      <p class="conn-panel-intro">Paste a System User token from Meta Business Manager for this ${vm.platform === 'facebook' ? 'Page' : 'account'}.</p>
      <div class="conn-field-row">
        <label class="conn-field-label" for="meta-asset-id-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}">${vm.platform === 'facebook' ? 'Page ID' : 'Asset ID (Instagram user ID or Page ID)'}</label>
        <input
          class="conn-field-input"
          id="meta-asset-id-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}"
          type="text"
          placeholder="Numeric ID"
          data-conn-field="assetId"
          data-platform="${escapeHtml(vm.platform)}"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      ${vm.platform !== 'facebook' ? `<div class="conn-field-row">
        <label class="conn-field-label" for="meta-ig-user-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}">Instagram user ID (optional)</label>
        <input
          class="conn-field-input"
          id="meta-ig-user-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}"
          type="text"
          placeholder="Numeric ID"
          data-conn-field="igUserId"
          data-platform="${escapeHtml(vm.platform)}"
          autocomplete="off"
          spellcheck="false"
        />
      </div>` : ''}
      <div class="conn-field-row">
        <label class="conn-field-label" for="meta-token-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}">System User token</label>
        <input
          class="conn-field-input conn-field-secret"
          id="meta-token-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}"
          type="password"
          placeholder="Paste token"
          data-conn-field="token"
          data-platform="${escapeHtml(vm.platform)}"
          autocomplete="new-password"
          spellcheck="false"
        />
      </div>
      <p class="conn-bm-instructions">In Business Manager: System Users → Generate Token, with read access to the Page or Instagram account. The artist must first add your Business Manager as a partner.</p>
      <div class="conn-field-actions">
        <button
          class="btn primary sm"
          data-action="connections-meta-save"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Save token</button>
      </div>
      ${PRIVACY_LINE}
    </div>`;
}

function _loopbackPanel(vm) {
  const isTikTok = vm.platform === 'tiktok';
  const buttonLabel = isTikTok ? 'Connect with TikTok' : 'Connect with Google';
  const prereqNote = isTikTok && vm.prereqNote
    ? `<p class="conn-panel-prereq-note">${escapeHtml(vm.prereqNote)}</p>`
    : '';
  return `
    <div class="conn-panel conn-panel-loopback">
      <p class="conn-panel-intro">Opens your browser to sign in to the artist’s ${escapeHtml(vm.displayName)} account.</p>
      ${prereqNote}
      <div class="conn-field-actions">
        <button
          class="btn primary sm"
          data-action="connections-connect"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >${escapeHtml(buttonLabel)}</button>
      </div>
      ${PRIVACY_LINE}
    </div>`;
}

function _clientCredPanel(vm) {
  return `
    <div class="conn-panel conn-panel-client-cred">
      <p class="conn-panel-intro">Paste the Client ID and Client Secret from your ${escapeHtml(vm.displayName)} developer app. One key covers every artist.</p>
      <div class="conn-field-row">
        <label class="conn-field-label" for="cred-cid-${escapeHtml(vm.platform)}">Client ID</label>
        <input
          class="conn-field-input"
          id="cred-cid-${escapeHtml(vm.platform)}"
          type="text"
          placeholder="Client ID"
          data-conn-field="clientId"
          data-platform="${escapeHtml(vm.platform)}"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="conn-field-row">
        <label class="conn-field-label" for="cred-cs-${escapeHtml(vm.platform)}">Client Secret</label>
        <input
          class="conn-field-input conn-field-secret"
          id="cred-cs-${escapeHtml(vm.platform)}"
          type="password"
          placeholder="Client Secret"
          data-conn-field="clientSecret"
          data-platform="${escapeHtml(vm.platform)}"
          autocomplete="new-password"
          spellcheck="false"
        />
      </div>
      <div class="conn-field-actions">
        <button
          class="btn primary sm"
          data-action="connections-client-save"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Save key</button>
      </div>
      ${PRIVACY_LINE}
    </div>`;
}

function _capturePanel(vm, ctx) {
  const kindLabel = vm.captureKind === 'pitching' ? 'pitching platform' : 'streaming dashboard';
  const rowLine = vm.rowCount != null && vm.rowCount > 0
    ? `<p class="conn-panel-intro">${escapeHtml(String(vm.rowCount))} records imported.</p>`
    : '';
  const manualCaptureWindowAvailable = !ctx || ctx.manualCaptureWindowAvailable !== false;
  const intro = `<p class="conn-panel-intro">
        Data is collected by opening the ${escapeHtml(vm.displayName)}
        ${escapeHtml(kindLabel)} in the in-app capture window. Each collection
        session imports the latest analytics automatically.
      </p>`;
  return `
    <div class="conn-panel conn-panel-capture">
      ${rowLine}
      ${intro}
      <div class="conn-field-actions">
        <button
          class="btn primary sm"
          data-action="connections-open-capture"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        ${manualCaptureWindowDisabledAttrs(manualCaptureWindowAvailable)}>${icon('external-link', { size: 12 })} Open &amp; Collect</button>
      </div>
    </div>`;
}

// Human labels for the raw OAuth error codes — a code like
// "meta_oauth_no_client" under the button is only marginally better than
// silence. Unknown codes pass through verbatim.
function _humanOauthError(code) {
  const MAP = {
    meta_oauth_no_client: 'Save your App ID and App Secret first, then click Connect.',
    tt_oauth_no_client: 'Save your Client Key and Client Secret first, then click Connect.',
    meta_oauth_failed: 'The Facebook sign-in didn’t complete. Try Connect again.',
    tt_oauth_failed: 'The TikTok sign-in didn’t complete. Try Connect again.',
    oauth_cancelled: 'Sign-in was cancelled.',
    oauth_timeout: 'The sign-in timed out — the browser window may have been closed. Try again.',
  };
  return MAP[code] || code;
}

// Whether a Meta / TikTok OAuth flow is in flight (or just failed) for THIS
// card — such a row's panel is forced open so the waiting / page-picker /
// error state is never hidden behind a collapsed button.
function _metaFlowFor(vm, ctx) {
  const s = ctx && ctx.connectionsMetaOauth;
  return (s && s.platform === vm.platform && s.accountId === vm.accountId) ? s : null;
}
function _tiktokFlowFor(vm, ctx) {
  const s = ctx && ctx.connectionsTiktokOauth;
  return (s && s.accountId === vm.accountId) ? s : null;
}

function _metaOauthPanel(vm, ctx) {
  const oauthState = _metaFlowFor(vm, ctx);
  const pages = oauthState && Array.isArray(oauthState.pages) ? oauthState.pages : null;
  const loading = oauthState && oauthState.loading;
  const oauthError = oauthState && oauthState.error ? oauthState.error : null;

  const platformLabel = vm.platform === 'facebook' ? 'Facebook' : 'Instagram';

  // Page picker: shown after getPages resolves.
  const pagePickerHtml = pages ? `
    <div class="conn-panel-page-picker">
      <p class="conn-panel-intro">Choose which Page to connect:</p>
      <div class="conn-field-row">
        <select
          class="conn-field-input"
          aria-label="Page to connect"
          data-conn-field="pageId"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >
          ${pages.map((p) => `<option value="${escapeHtml(p.pageId)}">${escapeHtml(p.name)}${p.hasIg ? ' (+ IG: ' + escapeHtml(p.igUsername || '') + ')' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="conn-field-actions">
        <button
          class="btn primary sm"
          data-action="connections-meta-oauth-save"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Connect this Page</button>
        <button
          class="btn ghost sm"
          data-action="connections-meta-oauth-cancel"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Cancel</button>
      </div>
    </div>` : '';

  // Loading state: browser open, waiting for callback.
  const loadingHtml = loading && !pages ? `
    <p class="conn-panel-intro">Waiting for you to finish signing in in your browser…</p>
    <div class="conn-field-actions">
      <button
        class="btn ghost sm"
        data-action="connections-meta-oauth-cancel"
        data-platform="${escapeHtml(vm.platform)}"
        data-account-id="${escapeHtml(vm.accountId)}"
      >Cancel</button>
    </div>` : '';

  const errorHtml = oauthError
    ? `<p class="conn-panel-error">${icon('alert-triangle', { size: 12 })} ${escapeHtml(_humanOauthError(oauthError))}</p>`
    : '';

  return `
    <div class="conn-panel conn-panel-meta-oauth">
      ${pagePickerHtml || loadingHtml || `
      <p class="conn-panel-intro">
        Sign in with Facebook to connect. One Meta app covers both Facebook and
        Instagram — save its App ID and App Secret once, on either row, then connect.
      </p>
      <div class="conn-field-row">
        <label class="conn-field-label" for="meta-oauth-appid-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}">App ID</label>
        <input
          class="conn-field-input"
          id="meta-oauth-appid-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}"
          type="text"
          placeholder="App ID"
          data-conn-field="clientId"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="conn-field-row">
        <label class="conn-field-label" for="meta-oauth-secret-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}">App Secret</label>
        <input
          class="conn-field-input conn-field-secret"
          id="meta-oauth-secret-${escapeHtml(vm.platform)}-${escapeHtml(vm.accountId)}"
          type="password"
          placeholder="App Secret"
          data-conn-field="clientSecret"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
          autocomplete="new-password"
          spellcheck="false"
        />
      </div>
      <p class="conn-bm-instructions">
        In Meta for Developers, add Facebook Login and the Instagram Graph API to a
        Business app, register the redirect URI <span class="conn-uri">http://127.0.0.1/callback</span>
        (any port), and add yourself as a Tester.
      </p>
      <div class="conn-field-actions">
        <button
          class="btn ghost sm"
          data-action="connections-client-save"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Save app keys</button>
        <button
          class="btn primary sm"
          data-action="connections-meta-oauth-start"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Connect with ${escapeHtml(platformLabel)}</button>
      </div>
      ${PRIVACY_LINE}
      `}
      ${errorHtml}
    </div>`;
}

function _tiktokOauthPanel(vm, ctx) {
  const oauthState = _tiktokFlowFor(vm, ctx);
  const loading = oauthState && oauthState.loading;
  const oauthError = oauthState && oauthState.error ? oauthState.error : null;

  const loadingHtml = loading ? `
    <p class="conn-panel-intro">Waiting for you to finish the TikTok sign-in in your browser…</p>
    <div class="conn-field-actions">
      <button
        class="btn ghost sm"
        data-action="connections-tiktok-oauth-cancel"
        data-account-id="${escapeHtml(vm.accountId)}"
      >Cancel</button>
    </div>` : '';

  const errorHtml = oauthError
    ? `<p class="conn-panel-error">${icon('alert-triangle', { size: 12 })} ${escapeHtml(_humanOauthError(oauthError))}</p>`
    : '';

  return `
    <div class="conn-panel conn-panel-tiktok-oauth">
      ${loadingHtml || `
      <p class="conn-panel-intro">Sign in with TikTok to connect. Save your TikTok app’s Client Key and Client Secret first.</p>
      <div class="conn-field-row">
        <label class="conn-field-label" for="tt-oauth-cid-${escapeHtml(vm.accountId)}">Client Key</label>
        <input
          class="conn-field-input"
          id="tt-oauth-cid-${escapeHtml(vm.accountId)}"
          type="text"
          placeholder="Client Key"
          data-conn-field="clientId"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="conn-field-row">
        <label class="conn-field-label" for="tt-oauth-cs-${escapeHtml(vm.accountId)}">Client Secret</label>
        <input
          class="conn-field-input conn-field-secret"
          id="tt-oauth-cs-${escapeHtml(vm.accountId)}"
          type="password"
          placeholder="Client Secret"
          data-conn-field="clientSecret"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
          autocomplete="new-password"
          spellcheck="false"
        />
      </div>
      <div class="conn-field-row">
        <label class="conn-field-label" for="tt-oauth-port-${escapeHtml(vm.accountId)}">Fixed port (optional)</label>
        <input
          class="conn-field-input"
          id="tt-oauth-port-${escapeHtml(vm.accountId)}"
          type="number"
          min="1024"
          max="65535"
          placeholder="Leave blank unless your app needs one"
          data-conn-field="fixedPort"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
          autocomplete="off"
        />
      </div>
      <p class="conn-bm-instructions">Register <span class="conn-uri">http://127.0.0.1:&lt;port&gt;/callback</span> as the redirect URI in your TikTok developer app. The sandbox needs a fixed port.</p>
      <div class="conn-field-actions">
        <button
          class="btn ghost sm"
          data-action="connections-client-save"
          data-platform="tiktok"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Save keys</button>
        <!-- data-platform stays canonical 'tiktok' here (one client credential
             app-wide) — the handler scopes its field READS to this card's own
             vm.platform (which may be suffixed, e.g. tiktok_2) separately. -->
        <button
          class="btn primary sm"
          data-action="connections-tiktok-oauth-start"
          data-account-id="${escapeHtml(vm.accountId)}"
        >Connect with TikTok</button>
      </div>
      ${PRIVACY_LINE}
      `}
      ${errorHtml}
    </div>`;
}

// Twitch, keyless (Bluesky) and frozen (X) rows carry NO panel any more: the
// row sentence says everything the old panels said ("key lives under App
// services", "public API — no key needed", "paused — history kept"), and a
// disclosure that opens onto one sentence is a dead click.
function _authPanel(vm, ctx) {
  if (vm.section === 'capture') return _capturePanel(vm, ctx);
  switch (vm.authModel) {
    case 'meta':        return _metaPanel(vm);
    case 'meta_oauth':  return _metaOauthPanel(vm, ctx);
    case 'tiktok_oauth': return _tiktokOauthPanel(vm, ctx);
    case 'loopback':    return _loopbackPanel(vm);
    case 'client_cred': return _clientCredPanel(vm);
    default:            return '';
  }
}

// ── Token-state card ─────────────────────────────────────────────────────────
// Meta token lifecycle (vm.tokenState: connected / expiring / revoked /
// throttled) and TikTok key state (vm.tiktokKeyState: connected /
// key_required). Non-alarming; 'throttled' is NEVER an error. Reconnect CTAs
// reuse the existing OAuth data-actions (connections-meta-oauth-start /
// connections-tiktok-oauth-start). Creds T: expiring / revoked stay visible
// on the row (they carry the one action that fixes them); the calm states sit
// inside the row's disclosure.

function _metaTokenStateCard(vm) {
  const ts = vm.tokenState;
  if (!ts) return '';
  const platformLabel = vm.platform.startsWith('facebook') ? 'Facebook' : 'Instagram';

  if (ts.state === 'not_connected') return '';

  if (ts.state === 'connected') {
    return `
      <div class="conn-token-card conn-token-connected">
        ${icon('check', { size: 13 })}
        <span class="conn-token-text">Connected — ${escapeHtml(platformLabel)} token is active.</span>
      </div>`;
  }

  if (ts.state === 'expiring') {
    const countdown = ts.expiresInLabel
      ? ` Expires ${escapeHtml(ts.expiresInLabel)}.`
      : ' Expiring soon.';
    return `
      <div class="conn-token-card conn-token-expiring">
        ${icon('clock', { size: 13 })}
        <span class="conn-token-text">Reconnect soon —${countdown} Your ${escapeHtml(platformLabel)} sign-in will need to be renewed.</span>
        <button class="btn ghost sm" data-action="connections-meta-oauth-start" data-platform="${escapeHtml(vm.platform.replace(/_\d+$/, ''))}" data-account-id="${escapeHtml(vm.accountId)}">Reconnect</button>
      </div>`;
  }

  if (ts.state === 'revoked') {
    return `
      <div class="conn-token-card conn-token-revoked">
        ${icon('alert-triangle', { size: 13 })}
        <span class="conn-token-text">${escapeHtml(platformLabel)} access was revoked — sign-in expired or was removed on Meta's side. Reconnect to resume collecting data.</span>
        <button class="btn primary sm" data-action="connections-meta-oauth-start" data-platform="${escapeHtml(vm.platform.replace(/_\d+$/, ''))}" data-account-id="${escapeHtml(vm.accountId)}">Reconnect</button>
      </div>`;
  }

  if (ts.state === 'throttled') {
    return `
      <div class="conn-token-card conn-token-throttled">
        ${icon('info', { size: 13 })}
        <span class="conn-token-text">Meta is rate-limiting requests right now — this retries automatically. The credential is intact; nothing to do here.</span>
      </div>`;
  }

  return '';
}

function _tiktokKeyStateCard(vm) {
  const ks = vm.tiktokKeyState;
  if (!ks) return '';

  if (ks.state === 'connected') {
    return `
      <div class="conn-token-card conn-token-connected">
        ${icon('check', { size: 13 })}
        <span class="conn-token-text">Connected — the TikTok sign-in is active.</span>
      </div>`;
  }

  // 'key_required' names the actual cause (keys must be re-entered) rather
  // than implying this was never set up.
  return `
    <div class="conn-token-card conn-token-key-required">
      ${icon('key', { size: 13 })}
      <span class="conn-token-text">Key required — the TikTok developer-app keys were rotated. Re-enter the Client Key and Client Secret below, then reconnect.</span>
    </div>`;
}

// Token states that carry the fix on the row itself, never behind a button.
function _tokenCardIsActionable(vm) {
  const ts = vm.tokenState && vm.tokenState.state;
  return ts === 'expiring' || ts === 'revoked';
}

// ── App Services ─────────────────────────────────────────────────────────────
// Same row anatomy as a platform row. `settings` is the REDACTED settings
// bundle (ctx.settings); per-row UI state lives under ctx.integrationsExpanded
// (screens/settings/handlers.js `integrations-key-open` / `-cancel`).

const SECRET_ROWS = [
  {
    id: 'meta',
    name: 'Meta (Facebook & Instagram) — advanced token',
    glyph: 'key',
    desc: 'Optional: paste a Graph System User token for exact follower counts & post insights, instead of using Connect above.',
    settingsKey: 'facebookAccessToken',
    placeholder: 'Graph API access token',
    note: 'Without a Graph token, Facebook follower counts are rounded (e.g. “13K”). A per-account exact override lives in the account drawer.',
  },
  {
    id: 'youtube',
    name: 'YouTube Data API',
    glyph: 'play',
    desc: 'Channel views & subscriber counts.',
    settingsKey: 'youtubeApiKey',
    placeholder: 'YouTube Data API key',
  },
  {
    id: 'apify',
    name: 'Apify',
    glyph: 'zap',
    desc: 'Powers Spotify, X, Bluesky & SoundCloud data collection.',
    settingsKey: 'apifyToken',
    placeholder: 'Apify API token',
  },
];

// Twitch needs TWO fields: a (non-secret) Client ID that ships with a default,
// and a redacted Client Secret handled like the other secrets (has* + *Suffix
// from the IPC boundary; the raw value never reaches the renderer).
const TWITCH_CLIENT_ID_KEY = 'twitchClientId';
const TWITCH_CLIENT_SECRET_KEY = 'twitchClientSecret';
const TWITCH_DEFAULT_CLIENT_ID = ''; // bring your own: dev.twitch.tv/console

// Rows carry FACTS only (state, key-on-file suffix, connection result); a
// row's purpose/methodology sentence lives behind a native `title` hover.
function _hoverAttr(...parts) {
  const text = parts.filter(Boolean).join(' ');
  return text ? ` title="${escapeHtml(text)}"` : '';
}

function _hasKey(settings, settingsKey) {
  const k = `has${settingsKey[0].toUpperCase()}${settingsKey.slice(1)}`;
  return settings[k] === true;
}
function _keySuffix(settings, settingsKey) {
  const v = settings[`${settingsKey}Suffix`];
  return v ? String(v) : '';
}

// "Key saved · ends in ••••ab12" — the suffix is the ONLY part of a secret the
// renderer ever holds (redacted at the IPC boundary), and the only mono text.
function _savedKeySentence(noun, suffix) {
  return suffix
    ? `${escapeHtml(noun)} saved · ends in <span class="key-suffix">••••${escapeHtml(suffix)}</span>`
    : `${escapeHtml(noun)} saved`;
}

function _svcIdentity(glyphHtml, nameHtml, sumHtml, extra = '') {
  return `
      <div class="conn-row-identity">
        <span class="conn-row-glyph" aria-hidden="true">${glyphHtml}</span>
        <div class="conn-row-text">
          ${nameHtml}
          ${sumHtml}
          ${extra}
        </div>
      </div>`;
}

// One secret-backed App Services row.
function _secretSvcRow(row, settings, expandedId, ctx) {
  const connected = _hasKey(settings, row.settingsKey);
  const suffix = connected ? _keySuffix(settings, row.settingsKey) : '';
  const expanded = expandedId === row.id;
  const busy = !!(ctx.settingsBusy && ctx.settingsBusy[row.settingsKey]);
  const sum = connected
    ? _sumLine('good', _savedKeySentence(row.id === 'meta' ? 'Token' : 'Key', suffix))
    : _sumLine('muted', row.id === 'meta' ? 'Optional — not set up' : 'Not set up');

  const inFormKeyHint = connected
    ? '<p class="conn-panel-intro">A key is already saved. Leave this blank to keep it, or paste a new one to replace it.</p>'
    : '';

  const panel = expanded
    ? `<div class="conn-row-panel">
         <div class="conn-panel" data-secret-row="${escapeHtml(row.settingsKey)}">
           ${inFormKeyHint}
           <div class="conn-field-row">
             <label class="conn-field-label" for="svc-key-${escapeHtml(row.settingsKey)}">${escapeHtml(row.placeholder)}</label>
             <input class="conn-field-input conn-field-secret" id="svc-key-${escapeHtml(row.settingsKey)}" type="password" data-field="secret-input" placeholder="${escapeHtml(connected ? 'Paste a new key to replace the saved one' : row.placeholder)}" autocomplete="off" spellcheck="false" />
           </div>
           <div class="conn-field-actions">
             <button class="btn primary sm" data-action="settings-save-secret" data-key="${escapeHtml(row.settingsKey)}" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : (connected ? 'Replace key' : 'Save key')}</button>
             <button class="btn ghost sm" data-action="integrations-key-cancel">Cancel</button>
           </div>
           ${PRIVACY_LINE}
         </div>
       </div>`
    : '';

  // The Meta advanced-token row also points at the primary Connect flow
  // above, so the "Connect"-labelled OAuth button up top and this row's
  // "Paste token…" never compete for the same verb.
  const label = row.id === 'meta'
    ? (connected ? 'Change token…' : 'Paste token…')
    : (connected ? 'Change key…' : 'Set up…');
  const actionBtn = `<button type="button" class="btn ghost sm" data-action="integrations-key-open" data-id="${escapeHtml(row.id)}" aria-expanded="${expanded ? 'true' : 'false'}">${label}</button>`;

  return `
    <div class="conn-row conn-card" data-platform="svc-${escapeHtml(row.id)}" data-account-id="app">
      ${_svcIdentity(icon(row.glyph, { size: 18 }), `<span class="conn-row-name"${_hoverAttr(row.desc, row.note)}>${escapeHtml(row.name)}</span>`, sum)}
      <div class="conn-row-action">${actionBtn}</div>
      ${panel}
    </div>`;
}

// Twitch App Services row — Client ID (readable, defaulted) + redacted Client
// Secret. Kept out of SECRET_ROWS because it carries two fields.
function _twitchSvcRow(settings, expandedId, ctx) {
  // §5.9 "with the account named": the artist's Twitch channel, when stored
  // (w1ai-b 2026-09-25; the row used to read "Twitch" alone).
  const account = accountNameFor('twitch', ctx && ctx.accountHandles);
  const connected = _hasKey(settings, TWITCH_CLIENT_SECRET_KEY);
  const suffix = connected ? _keySuffix(settings, TWITCH_CLIENT_SECRET_KEY) : '';
  const expanded = expandedId === 'twitch';
  const busy = !!(ctx.settingsBusy && ctx.settingsBusy[TWITCH_CLIENT_SECRET_KEY]);
  const clientId = settings[TWITCH_CLIENT_ID_KEY] != null && String(settings[TWITCH_CLIENT_ID_KEY]).length
    ? String(settings[TWITCH_CLIENT_ID_KEY])
    : TWITCH_DEFAULT_CLIENT_ID;
  const sum = connected
    ? _sumLine('good', _savedKeySentence('Client secret', suffix))
    : _sumLine('muted', 'Not set up');

  const secretHint = connected
    ? 'A secret is already saved. Leave this blank to keep it, or paste a new one to replace it.'
    : '';

  const panel = expanded
    ? `<div class="conn-row-panel">
         <div class="conn-panel" data-twitch-card>
           <div class="conn-field-row">
             <label class="conn-field-label" for="svc-twitch-client-id">Client ID</label>
             <input class="conn-field-input" id="svc-twitch-client-id" type="text" data-field="twitch-client-id" value="${escapeHtml(clientId)}" placeholder="Your Twitch app client ID" autocomplete="off" spellcheck="false" />
           </div>
           <div class="conn-field-row">
             <label class="conn-field-label" for="svc-twitch-client-secret">Client secret</label>
             ${secretHint ? `<p class="conn-panel-intro">${escapeHtml(secretHint)}</p>` : ''}
             <input class="conn-field-input conn-field-secret" id="svc-twitch-client-secret" type="password" data-field="twitch-client-secret" placeholder="${escapeHtml(connected ? 'Paste a new secret to replace the saved one' : 'Twitch Client Secret')}" autocomplete="off" spellcheck="false" />
           </div>
           <div class="conn-field-actions">
             <button class="btn primary sm" data-action="settings-save-twitch" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save'}</button>
             <button class="btn ghost sm" data-action="integrations-key-cancel">Cancel</button>
           </div>
           ${PRIVACY_LINE}
         </div>
       </div>`
    : '';

  return `
    <div class="conn-row conn-card" data-platform="svc-twitch" data-account-id="app">
      ${_svcIdentity(platformBrandGlyph('twitch', 22), `<span class="conn-row-name"${_hoverAttr('Followers, stream, and VOD stats from your Twitch channel.')}>Twitch${account ? ` · ${escapeHtml(account)}` : ''}</span>`, sum)}
      <div class="conn-row-action">
        <button type="button" class="btn ghost sm" data-action="integrations-key-open" data-id="twitch" aria-expanded="${expanded ? 'true' : 'false'}">${connected ? 'Change key…' : 'Set up…'}</button>
      </div>
      ${panel}
    </div>`;
}

// Google Sheets App Services row — inline config (service account JSON path +
// spreadsheet ID) + Save / Test.
function _sheetsSvcRow(expandedId, ctx) {
  const sheets = ctx.sheets || {};
  const cfg = sheets.config || {};
  const conn = sheets.connection || null;
  const connected = !!(cfg && cfg.spreadsheetId);
  const expanded = expandedId === 'sheets';
  const busy = ctx.settingsBusy || {};
  const sum = connected
    ? _sumLine('good', `Linked · <span class="key-suffix">${escapeHtml(cfg.spreadsheetId)}</span>`)
    : _sumLine('muted', 'Not set up');

  const connLine = conn
    ? (conn.ok
      ? _detailLine('Connection test passed')
      : `<span class="conn-row-error">${icon('alert-triangle', { size: 12 })} Connection failed: ${escapeHtml(conn.error || 'unknown')}</span>`)
    : '';

  const panel = expanded
    ? `<div class="conn-row-panel">
         <div class="conn-panel" data-sheets-card>
           <div class="conn-field-row">
             <label class="conn-field-label" for="svc-sheets-json-path">Service account JSON file</label>
             <input class="conn-field-input" id="svc-sheets-json-path" data-field="sheets-json-path" value="${escapeHtml(cfg.serviceAccountJsonPath || '')}" placeholder="/path/to/service-account.json" />
           </div>
           <div class="conn-field-row">
             <label class="conn-field-label" for="svc-sheets-spreadsheet-id">Spreadsheet ID</label>
             <input class="conn-field-input" id="svc-sheets-spreadsheet-id" data-field="sheets-spreadsheet-id" value="${escapeHtml(cfg.spreadsheetId || '')}" placeholder="Spreadsheet ID" />
           </div>
           <div class="conn-field-actions">
             <button class="btn primary sm" data-action="sheets-save-config" ${busy.sheetsSave ? 'disabled' : ''}>${busy.sheetsSave ? 'Saving…' : 'Save'}</button>
             <button class="btn ghost sm" data-action="sheets-test" ${busy.sheetsTest ? 'disabled' : ''}>${busy.sheetsTest ? 'Testing…' : 'Test connection'}</button>
             <button class="btn ghost sm" data-action="integrations-key-cancel">Done</button>
           </div>
         </div>
       </div>`
    : '';

  return `
    <div class="conn-row conn-card" data-platform="svc-sheets" data-account-id="app">
      ${_svcIdentity(icon('list-tree', { size: 18 }), `<span class="conn-row-name"${_hoverAttr('Syncs reports and weekly data to your spreadsheet.')}>Google Sheets</span>`, sum, connLine)}
      <div class="conn-row-action">
        <button type="button" class="btn ghost sm" data-action="integrations-key-open" data-id="sheets" aria-expanded="${expanded ? 'true' : 'false'}">${connected ? 'Change…' : 'Set up…'}</button>
      </div>
      ${panel}
    </div>`;
}

// 1.6 SETTINGS IA (2026-09-25 optimize-16 w1a): the "App services" groups are
// gone from this view. Google Sheets lives on Settings › Data & backups beside
// its auto-sync switch (`renderSheetsServiceRow` below), and the two AI switches
// live on Settings › Alerts & insights as ordinary switches. The key rows
// (Meta advanced token, YouTube Data API, Apify, Twitch) fold into the service
// they belong to, in `renderConnectionsView`.

/** Settings › Data & backups: the Google Sheets credentials row. */
export function renderSheetsServiceRow(ctx = {}) {
  const expandedId = ctx.integrationsExpanded != null ? ctx.integrationsExpanded : null;
  return `<div class="conn-table-card">${_sheetsSvcRow(expandedId, ctx)}</div>`;
}

// ── Last error line ────────────────────────────────────────────────────────────

function _errorLine(vm) {
  if (!vm.lastError) return '';
  return `<span class="conn-row-error">${icon('alert-triangle', { size: 12 })} ${escapeHtml(vm.lastError)}</span>`;
}

// ── Per-platform row ───────────────────────────────────────────────────────────

// The disclosure id carries the connected bit: a save or a disconnect that
// flips the row changes the id, so the form closes itself on the repaint.
function _discId(vm) {
  return `api-${vm.platform}-${vm.accountId}-${vm.connected ? 'on' : 'off'}`;
}

function _renderRow(vm, ctx, sum) {
  const glyph = platformBrandGlyph(vm.platform, 24);
  const panel = _authPanel(vm, ctx);
  const remedy = _remedyLine(vm);
  const tokenCard = _metaTokenStateCard(vm) || _tiktokKeyStateCard(vm);
  const tokenOnRow = tokenCard && _tokenCardIsActionable(vm);

  const disc = (ctx && ctx.settingsDisc && typeof ctx.settingsDisc === 'object') ? ctx.settingsDisc : {};
  const discId = _discId(vm);
  const metaFlow = vm.authModel === 'meta_oauth' ? _metaFlowFor(vm, ctx) : null;
  const ttFlow = vm.authModel === 'tiktok_oauth' ? _tiktokFlowFor(vm, ctx) : null;
  const flowOpen = !!(metaFlow && (metaFlow.loading || metaFlow.pages || metaFlow.error))
    || !!(ttFlow && (ttFlow.loading || ttFlow.error));
  const open = !!disc[discId] || flowOpen;

  // Disconnect lives INSIDE the disclosure now — "Remove key" for an app
  // credential, "Disconnect" for a sign-in. Same action, same attributes.
  const disconnect = vm.connected && vm.section !== 'capture' && panel
    ? `<div class="conn-field-actions conn-remove">
        <button
          class="btn ghost sm conn-disconnect-btn"
          data-action="connections-disconnect"
          data-platform="${escapeHtml(vm.platform)}"
          data-account-id="${escapeHtml(vm.accountId)}"
        >${vm.authModel === 'client_cred' ? 'Remove key' : 'Disconnect'}</button>
      </div>`
    : '';

  const inner = (tokenCard && !tokenOnRow ? tokenCard : '') + panel + disconnect;
  const panelId = `conn-p-${vm.platform}-${vm.accountId}`;
  const hasPanel = !!inner.trim() && !!sum.verb;

  // The compact "Open & Collect" on a capture row renders disabled rather than
  // opening a window the backend will refuse; the panel states why.
  const captureBtn = vm.section === 'capture'
    ? `<button
      class="btn ghost sm"
      data-action="connections-open-capture"
      data-platform="${escapeHtml(vm.platform)}"
      data-account-id="${escapeHtml(vm.accountId)}"
    ${manualCaptureWindowDisabledAttrs(!ctx || ctx.manualCaptureWindowAvailable !== false)}>${icon('external-link', { size: 13 })} Open &amp; Collect</button>`
    : '';

  const discBtn = hasPanel
    ? `<button type="button" class="btn ghost sm conn-disc-btn" data-action="disc" data-id="${escapeHtml(discId)}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${escapeHtml(panelId)}">${escapeHtml(open ? 'Done' : sum.verb)}</button>`
    : '';

  return `
    <div class="conn-row conn-card" data-platform="${escapeHtml(vm.platform)}" data-account-id="${escapeHtml(vm.accountId)}">
      <div class="conn-row-identity">
        <span class="conn-row-glyph" aria-hidden="true">${glyph}</span>
        <div class="conn-row-text">
          <span class="conn-row-name">${escapeHtml(vm.displayName)}</span>
          ${_sumLine(sum.tone, escapeHtml(sum.sentence))}
          ${_detailLine(sum.detail)}
          ${_errorLine(vm)}
        </div>
      </div>
      <div class="conn-row-action">${captureBtn}${discBtn}</div>
      ${remedy ? `<div class="conn-row-note">${remedy}</div>` : ''}
      ${tokenOnRow ? `<div class="conn-row-note">${tokenCard}</div>` : ''}
      ${hasPanel ? `<div class="conn-row-panel" id="${escapeHtml(panelId)}"${open ? '' : ' hidden'}>${inner}</div>` : ''}
    </div>`;
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * The three groups a service row can sit in, by what the owner has to do
 * (audit settings-shell-api-connections-contradictions): Needs you (revoked,
 * expired, failing), Working (connected or keyed), Optional (runs without a
 * key, or a key only adds something). Paused and unsupported services fold to
 * one muted line at the foot.
 */
const _GROUPS = Object.freeze([
  Object.freeze({ id: 'needs', title: 'Needs you' }),
  Object.freeze({ id: 'working', title: 'Working' }),
  Object.freeze({ id: 'optional', title: 'Optional' }),
]);

function _groupOf(sum) {
  if (sum.tone === 'bad' || sum.tone === 'warn') return 'needs';
  if (sum.tone === 'good') return 'working';
  return 'optional';
}

// "SoundCloud corrected to 'Public page'" (DESIGN-1.6 §5.9): SoundCloud
// followers come from its public page with no key; a key is optional.
//
// Fix round 2026-09-25 (audit settings-shell-api-connections-contradictions
// (d)): a row that offers "Add key…" never also says "no key needed". Where the
// service runs without a key and the row still opens a key form, the sentence
// says the key is OPTIONAL, so the sentence and the button agree.
function _summaryFor(v) {
  const sum = connectionRowSummary(v, v.connected ? deriveConnectionRemedyVM(v) : null);
  const base = String(v.platform || '').replace(/_\d+$/, '');
  if (base === 'soundcloud' && !v.connected) {
    return { ...sum, tone: 'muted', sentence: 'Public page — a key is optional', detail: '', group: 'none' };
  }
  if (sum.verb && / — no key needed$/.test(String(sum.sentence || ''))) {
    return { ...sum, sentence: String(sum.sentence).replace(/ — no key needed$/, ' — a key is optional') };
  }
  return sum;
}

/**
 * The account a row describes, named (§5.9 "one row per service per artist …
 * with the account named"). `handles` maps a platform key (instagram,
 * instagram_2, …) to that artist's stored username — Settings › Connections &
 * keys reads it from the artist's accounts (pages/connections-keys.js). A
 * username that is a URL or an opaque id is not printed; a second account with
 * no readable name falls back to "account 2", so a Connected row always says
 * WHICH account it describes.
 */
export function accountNameFor(platformKey, handles) {
  const raw = handles && typeof handles === 'object' && Object.prototype.hasOwnProperty.call(handles, platformKey)
    ? handles[platformKey]
    : null;
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const handle = cleanHandle(s);
  if (handle) return handle;
  // A display name ("Elias Thorne III") is a name, not a handle: printed as is,
  // but never a URL or a path.
  if (/^https?:|:\/\/|\//i.test(s) || /^\d+$/.test(s) || looksLikeOpaqueId(s) || s.length > 40) return null;
  return s;
}

function _accountLabelled(v, handles) {
  const key = String(v.platform || '');
  const m = /_(\d+)$/.exec(key);
  const name = accountNameFor(key, handles);
  if (name) return { ...v, displayName: `${v.displayName} · ${name}` };
  return m ? { ...v, displayName: `${v.displayName} · account ${m[1]}` } : v;
}

// The key rows, folded under the service they belong to.
const _KEY_ROW_FOR = Object.freeze({ facebook: 'meta', youtube: 'youtube' });

function _artistName(ctx) {
  const ws = ctx && ctx.workspace;
  const artists = ws && Array.isArray(ws.artists) ? ws.artists : [];
  const a = artists.find((x) => x && x.id === (ctx && ctx.activeArtistId));
  return a && a.name ? String(a.name) : null;
}

export function renderConnectionsView(vm, ctx = {}) {
  const apiVMs = (vm && Array.isArray(vm.apiVMs)) ? vm.apiVMs : [];

  if (apiVMs.length === 0) {
    // `apiCatalogueUnavailable` distinguishes "did not answer" from
    // "answered zero", which `apiVMs.length` alone cannot.
    const unavailable = !vm || vm.apiCatalogueUnavailable;
    const body = unavailable
      ? sectionErrorState({
        statement: 'The platform catalogue did not answer.',
        explanation: 'Every platform card on this screen is built from that read. An empty list here '
          + 'would say this workspace supports no platforms, which is a different claim — nothing is '
          + 'shown in its place.',
        stampIso: null,
      })
      : neverConfiguredState({
        statement: 'This workspace has no platforms in its catalogue.',
        explanation: 'The read for the platform catalogue answered, and it named none.',
        stampIso: null,
      });
    return `
      <div class="page conn-page">
        <!-- U6.4 · absence-plate (11-absence.css). This block is the whole
             screen in this state; with no plate the prose sat directly on the
             animated backdrop. B151's law, applied. -->
        <div class="conn-empty absence-plate">${body}</div>
      </div>`;
  }

  const settings = ctx.settings || null;
  const expandedId = ctx.integrationsExpanded != null ? ctx.integrationsExpanded : null;
  const keyRow = (id) => {
    if (!settings) return '';
    const def = SECRET_ROWS.find((r) => r.id === id);
    return def ? `<div class="conn-subrow">${_secretSvcRow(def, settings, expandedId, ctx)}</div>` : '';
  };

  const groups = { needs: [], working: [], optional: [] };
  const quiet = [];
  const usedKeys = new Set();
  let twitchDrawn = false;
  for (const raw of apiVMs) {
    const v = _accountLabelled(raw, ctx.accountHandles);
    const base = String(v.platform || '').replace(/_\d+$/, '');
    // Twitch is ONE row: its credentials row is the service (there is no
    // separate sign-in to point "below" at).
    if (base === 'twitch' && v.authModel === 'twitch') {
      if (!settings) continue;
      if (twitchDrawn) continue;
      twitchDrawn = true;
      const on = settings.hasTwitchClientSecret === true;
      groups[on ? 'working' : 'optional'].push(_twitchSvcRow(settings, expandedId, ctx));
      continue;
    }
    const sum = _summaryFor(v);
    if (v.authModel === 'frozen' || v.authModel === 'blocked') {
      quiet.push(`${escapeHtml(v.displayName)}: ${escapeHtml(sum.sentence)}`);
      continue;
    }
    let html = _renderRow(v, ctx, sum);
    const keyId = _KEY_ROW_FOR[base];
    if (keyId && !usedKeys.has(keyId) && !/_\d+$/.test(String(v.platform || ''))) {
      usedKeys.add(keyId);
      html += keyRow(keyId);
    }
    groups[_groupOf(sum)].push(html);
  }
  // Apify powers several services at once, so it stands on its own row.
  if (settings) {
    const apify = SECRET_ROWS.find((r) => r.id === 'apify');
    const apifyOn = _hasKey(settings, apify.settingsKey);
    groups[apifyOn ? 'working' : 'optional'].push(_secretSvcRow(apify, settings, expandedId, ctx));
    for (const id of Object.values(_KEY_ROW_FOR)) {
      if (!usedKeys.has(id)) groups.optional.push(keyRow(id));
    }
    // The Twitch credentials are the Twitch service; drawn even when the
    // catalogue carried no Twitch row, so the key always has a home.
    if (!twitchDrawn) {
      const on = settings.hasTwitchClientSecret === true;
      groups[on ? 'working' : 'optional'].push(_twitchSvcRow(settings, expandedId, ctx));
    }
  }

  const body = _GROUPS
    .filter((g) => groups[g.id].length)
    .map((g) => `<p class="conn-subhead">${escapeHtml(g.title)}</p>`
      + `<div class="conn-table-card" data-group="${escapeHtml(g.id)}">${groups[g.id].join('')}</div>`)
    .join('')
    + (quiet.length ? `<p class="conn-quiet">${quiet.join(' · ')}</p>` : '');

  // Inside Settings › Connections & keys the page's own panel carries the
  // heading, question and scope line, so the groups render bare.
  if (ctx.settingsEmbed) return `<div class="conn-page conn-page--embed">${body}</div>`;

  const who = _artistName(ctx);
  const apiSection = section({
    id: 'conn-official-api',
    title: who ? `Sign-ins and keys for ${who}` : 'Sign-ins and keys',
    body,
  });

  return `
    <div class="page conn-page">
      ${apiSection}
    </div>`;
}

// ═════════════════════════════════════════════════════════════════════════════
// THE CAPTURE-SURFACE BOARD
// ═════════════════════════════════════════════════════════════════════════════
//
// Pure string rendering: no DOM, no await, no window.api, no wall clock, no
// inline on*. Every value comes from loadConnectionsBoardVM() or the adapter's
// shared absent vocabulary. A connection the freshness board holds no row for
// is UNGRADED (`◇ not graded`): never folded into `ok`, never counted as an
// error, and filtered OUT by the attention filter. Card blocks from sibling
// modules (rail, dispositions, procedure steps) arrive through card.js's slot
// seam; an unfilled slot renders NOTHING, never a placeholder.

import { setConnectionCardSlots as _u60SetSlots } from './card.js';
import {
  CONNECTION_LANES as _u60Lanes,
  connectionPasses as _u60Passes,
  CONNECTIONS_WIN_DAYS as _u60WinDays,
} from '../../adapters/connections-adapter.js';
import { renderStatusHeadline, renderStatusTable, connectionStateCounts } from './status-table.js';
// Side-effect imports that register card slots at import time — named here,
// in the module the route loads, so the registrations are always reachable
// (never only transitively through another module's imports):
//   ./rail.js          `rail` + `railFoot`
//   ./dispositions.js  `disposition`
//   ./procedure.js     `steps`
import './rail.js';
import './dispositions.js';
import './procedure.js';
// ./pop-keys.js registers the seven `conn:*` ⓘ keys that card.js and this view
// emit (why a number is absent). Nothing imported it, so those ⓘ opened
// nothing on Settings › Connections & keys (found 2026-09-30, reachability audit).
import './pop-keys.js';
import { renderConnectionsRightPane as _u60RightPane } from './right-pane.js';
import { COVERAGE_NEVER_EACH_OTHER as _u60NeverEachOther } from '../../lib/typed-null.js';
import { sectionErrorState as _u60SectionError } from '../../components/absence.js';
import { escapeHtml as _u60Esc } from '../../lib.js';
import { pr as _u60Pr, nw as _u60Nw } from '../../adapters/_shared/format.js';

// Re-exported so sibling modules of this screen can register their blocks.
export { _u60SetSlots as setConnectionCardSlots };

const _U60_ATT_FILTER_STATE = 'error';

/** The `.hz` help idiom, escaped. */
function _u60Hz(title) {
  return title ? ' class="hz" title="' + _u60Esc(String(title)) + '"' : '';
}

/** The ⓘ trigger. */
function _u60Why(popKey, label) {
  if (!popKey) return '';
  return (
    '<button class="whyq" type="button" data-action="pop" data-pop="' + _u60Esc(popKey) + '"'
    + ' aria-expanded="false" aria-label="' + _u60Esc('About ' + (label || 'this')) + '">ⓘ</button>'
  );
}

/** Board view state (lane / attention filter), read off ctx, never module state. */
function _u60View(ctx) {
  return {
    lane: (ctx && ctx.connLane) || 'all',
    att: !!(ctx && ctx.connAtt),
  };
}

// ── the board's as-of stamp ─────────────────────────────────────────────────
// The board's ONLY statement of its anchor date (dated freshness claims must
// state their anchor). It is the right-aligned trailing member of the pinned
// lane bar, so it survives any scroll depth.
function _u60AnchorNote(vm) {
  // When the freshness board answered, the anchor is its grading date; the
  // tooltip names which clock it is.
  const which = vm.anchorIsGradeClock
    ? ' — the date the freshness board graded these connections on, so every age here is the age that was graded.'
    : ' — the newest capture date this workspace holds (the freshness board did not state its own date).';
  return vm.generatedForDate
    ? '<div class="anchornote hz" title="' + _u60Esc(
      'Every age, window and timeline on this page is measured against ' + vm.generatedForDate + which)
      + '">as of <b>' + _u60Nw(vm.generatedForDate) + '</b> · ' + _u60Pr(String(vm.anchorSource || '')) + '</div>'
    : '<div class="anchornote hz" title="' + _u60Esc(
      'No capture date exists in this workspace, so there is no date to measure an age against. Ages are left '
      + 'blank rather than counted from this machine’s clock.')
      + '">◇ ' + _u60Pr(String(vm.anchorSource || 'no capture date exists in this workspace')) + '</div>';
}

// ── the filter bar — lanes, the attention filter, the tallies ──────────────
//
// One vocabulary with the status table and Today's Collectors widget: failing
// (a run failed) · overdue (older than its lane's schedule, nothing broken) ·
// due soon · current · not graded. The attention filter keeps raw
// `health === 'error'`, which is exactly failing + overdue.

function _u60Bar(vm, ctx) {
  const view = _u60View(ctx);
  const all = Array.isArray(vm.connections) ? vm.connections : [];
  const counts = connectionStateCounts(all);
  const attN = all.filter((c) => c && c.health === 'error').length;

  // A lane whose count is 0 is present-and-disabled with its reason, never a
  // live control that returns an empty board.
  const lanes = _u60Lanes.map((l) => {
    const on = view.lane === l.id;
    const n = all.filter((c) => l.test(c)).length;
    const dead = !on && n === 0;
    const face = _u60Esc(l.label) + '<b>' + _u60Nw(String(n)) + '</b>';
    if (dead) {
      return (
        '<button type="button" class="off" aria-disabled="true" title="' + _u60Esc(
          'No connection is in the ' + l.label + ' lane — a counted 0, not a missing reading — so there is '
          + 'nothing to filter to.') + '">' + face + '</button>'
      );
    }
    return (
      '<button type="button" class="' + (on ? 'on' + (l.id === 'node' ? ' nodeon' : '') : '') + '"'
      + ' data-action="lane" data-id="' + _u60Esc(l.id) + '"'
      + ' aria-pressed="' + (on ? 'true' : 'false') + '">'
      + face + '</button>'
    );
  }).join('');

  const attTip = 'Shows only the ' + attN + ' connections that are failing (' + counts.error + ') or overdue ('
    + counts.stale + '). Due soon, current and not-graded connections are left out until the filter is cleared.';

  // 1.9 Task 21 (F7): this filter counts CONNECTIONS (failing or overdue),
  // and its label's noun says so. "Failing" is a failed run, not only
  // a sign-in, so one label names both causes; the tallies beside it split them.
  const errDead = !view.att && attN === 0;
  const health =
    '<button type="button" class="' + (view.att ? '' : 'on') + '" data-action="att" data-v="0"'
    + ' aria-pressed="' + (view.att ? 'false' : 'true') + '">All<b>' + _u60Nw(String(all.length)) + '</b></button>'
    + (errDead
      ? '<button type="button" class="off" aria-disabled="true" title="' + _u60Esc(
        'Nothing is failing or overdue — a counted 0, not a missing grade — so there is nothing to filter to.')
        + '">Connections failing or overdue<b>' + _u60Nw(String(attN)) + '</b></button>'
      : '<button type="button" class="' + (view.att ? 'on' : '') + '" data-action="att" data-v="1"'
        + ' aria-pressed="' + (view.att ? 'true' : 'false') + '" title="' + _u60Esc(attTip) + '">'
        + 'Connections failing or overdue<b>' + _u60Nw(String(attN)) + '</b></button>');

  const tally = (kind, label, n) =>
    '<span class="tally"><span class="pip ' + kind + '" aria-hidden="true"></span>' + label
    + ' <b>' + _u60Nw(String(n)) + '</b></span>';

  // A status hue is never spent on a count of zero; zeroes are stated once, in
  // one neutral clause.
  const kinds = [['error', 'failing'], ['stale', 'overdue'], ['warn', 'due soon'], ['ok', 'current'], ['ungraded', 'not graded']];
  const zeroKinds = kinds.filter(([k]) => counts[k] === 0);
  const zeroClause = zeroKinds.length
    ? '<span class="tally zeroes hz" title="' + _u60Esc(
      'Counted zeroes, drawn without a status colour: ' + zeroKinds.map(([, w]) => 'nothing is ' + w).join(', ')
      + '. That is a count of 0 this board actually took, not a reading it is missing.')
      + '">' + zeroKinds.map(([, label]) => label + ' <b>' + _u60Nw('0') + '</b>').join(' · ') + '</span>'
    : '';

  const shown = all.filter((c) => _u60Passes(c, view));
  const hidden = all.length - shown.length;

  return (
    '<div id="fwrap" class="cnx-fwrap">'
    + '<div id="fbar" class="cnx-fbar">'
    + '<div class="seg">' + lanes + '</div>'
    + '<div class="seg">' + health + '</div>'
    + kinds.filter(([k]) => counts[k] > 0).map(([k, w]) => tally(k, w, counts[k])).join('')
    + zeroClause
    + _u60AnchorNote(vm)
    + '</div>'
    + '</div>'
    + '<div id="fnote" class="cnx-fnote">'
    + '<span' + _u60Hz('For Artists and Pitching are captured by hand on this device. Social platforms are '
      + 'swept on the owner’s Mac and arrive here by sync. A connection with no schedule of its own is '
      + 'checked against its lane’s default.')
    + '>you capture For Artists and Pitching here · the owner’s Mac sweeps the rest · '
    + (hidden
      ? '⊘ <b>' + _u60Nw(String(hidden)) + '</b> filtered out'
      : 'all <b>' + _u60Nw(String(all.length)) + '</b> shown')
    + '</span>'
    + '</div>'
  );
}

// ── the board body ───────────────────────────────────────────────────────────
// ONE status table (status-table.js): a row per connection, its card in a
// per-row expander, plus the whole-board-empty block and the legend line.

function _u60Legend() {
  return '<div class="legendnote">'
    + '<b>0</b> captured zero · <b>◇</b> not captured · <b>⊘</b> filtered out '
    + '<span' + _u60Hz(_u60NeverEachOther) + '>— never rendered as each other</span>'
    + _u60Why('conn:coverage', 'the three coverage glyphs') + '</div>';
}

function _u60Canvas(vm, ctx) {
  const view = _u60View(ctx);
  const all = Array.isArray(vm.connections) ? vm.connections : [];

  // When a filter empties the WHOLE board, one block says so.
  const boardShown = all.filter((c) => _u60Passes(c, view));
  if (all.length > 0 && boardShown.length === 0) {
    const clear = view.att
      ? '<button type="button" class="beclear" data-action="att" data-v="0">Clear the filter</button>'
      : (view.lane !== 'all'
        ? '<button type="button" class="beclear" data-action="lane" data-id="all">Show all surfaces</button>'
        : '');
    return (
      '<div class="boardempty absence-plate">'
      + '<div class="beline">' + _u60Pr(
        'Every connection is hidden by the current filter. Nothing is missing — clear the filter to see them.')
      + '</div>'
      + '<div class="bemeta hz" title="' + _u60Esc(
        'Filtered out of the current view — hidden, not missing, and not zero. Clear the filter to bring them '
        + 'back.') + '"><span class="gl" aria-hidden="true">⊘</span> <b>'
      + _u60Nw(String(all.length)) + '</b> filtered out of <b>' + _u60Nw(String(all.length)) + '</b></div>'
      + clear
      + '</div>'
      + _u60Legend()
    );
  }

  return renderStatusHeadline(vm) + renderStatusTable(vm, ctx) + _u60Legend();
}

// ── THE BOARD ───────────────────────────────────────────────────────────────

/**
 * renderConnectionsBoardView(vm, ctx) → the whole capture-surface board.
 *
 * `vm` is loadConnectionsBoardVM()'s return, or emptyConnectionsBoardVM()'s
 * typed-absent form. A failed load NARROWS the board (its `error` sentence says
 * what did not happen) rather than blanking it.
 */
export function renderConnectionsBoardView(vm, ctx = {}) {
  if (!vm) {
    return '<div class="page cnxb">'
      + routeAbsence(_u60SectionError({
        what: 'connections',
        statement: 'The connections board has not loaded yet.',
        explanation: 'No capture-surface data has been read for this workspace in this session.',
      }))
      + '</div>';
  }

  // The variant switcher: `Connections / Status`, shared by both render paths.
  // No disabled segments for views that do not exist.
  const switcher =
    '<div id="vswitch" class="cnx-vswitch">'
    + '<span class="vk">Connections</span>'
    + '<span class="von" aria-current="true">Status</span>'
    + '</div>';

  if (vm.ok === false) {
    return '<div class="page cnxb">' + '<div class="cnx-topband">' + switcher + '</div>'
      + routeAbsence(_u60SectionError({
        what: 'connections',
        statement: 'The connections board could not be read.',
        explanation: String(vm.error || 'The connections board did not load.'),
      }))
      + '</div>';
  }

  // A closed freshness gate is named in words ABOVE the lanes — never an empty
  // roster or a zero. The lanes still draw what other channels carry.
  const gate = (vm.freshnessGate && vm.freshnessGate.open === false)
    ? '<div class="gatenote hz" title="' + _u60Esc(String(vm.freshnessGate.reason || '')) + '">'
      + '<span class="gl" aria-hidden="true">◇</span> ' + _u60Pr('freshness lane closed')
      + _u60Why('conn:freshness-gate', 'the freshness lane') + '</div>'
    : '';

  // `.cnx-topband` is a bare grouping wrapper; the lane/health control group
  // inside it is sticky in the shell's shared scroller, so filters stay
  // reachable at any scroll depth (see 20-connections.css).
  const topband = '<div class="cnx-topband">' + switcher + _u60Bar(vm, ctx) + '</div>';

  return (
    '<div class="page cnxb" data-conn-win-days="' + _u60Esc(String(vm.winDays || _u60WinDays)) + '">'
    + topband
    + gate
    // Two-column body: board canvas + 340px right pane (`.cnx-cols`).
    + '<div class="cnx-cols">'
    + '<div class="inner">' + _u60Canvas(vm, ctx) + '</div>'
    + _u60RightPane(vm, ctx)
    + '</div>'
    + '</div>'
  );
}

/** The attention filter's one kept state, exported so a test names it once. */
export { _U60_ATT_FILTER_STATE as CONNECTIONS_ATTENTION_STATE };
