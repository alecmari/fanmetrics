// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// Typed connection-error → view model.
//
// Why this is an adapter and not a branch in the view: the view's job is to
// render a view model and dispatch delegated events. Deciding what a provider's
// error code MEANS — whether it is the user's problem, whether there is an
// action, and which action — is data shaping, so it lives here (CLAUDE.md:
// "Put compatibility logic in renderer/social/adapters/**").
//
// The distinction this exists to carry: a token that was REVOKED and a scope
// that was never GRANTED both surface as a 401/403 from the provider, but they
// need different words and the same button means different things. Before
// electron/tiktok/client.js grew `tt_scope_required`, a scope denial fell
// through to the generic `tt_api_error`, which reads as "TikTok is broken" and
// gives the user nothing to do. This maps the typed code to the honest remedy.

/**
 * @typedef {object} ConnectionErrorVM
 * @property {string}  code        the typed provider code this was derived from
 * @property {'warn'|'bad'|'muted'} tone
 * @property {string}  label       status-chip words
 * @property {string}  detail      one line of explanation, or '' for none
 * @property {string}  action      delegated data-action name, or '' when there is nothing to do
 * @property {string}  actionLabel button words, or ''
 */

// Scopes a connected account must hold for its platform's collection to work.
// Mirrors electron/tiktok/oauth.js TT_REQUIRED_SCOPES — the renderer cannot
// import from electron/**, so this is a deliberate copy and the test asserts the
// two stay in step rather than trusting a comment to keep them aligned.
const REQUIRED_SCOPES = Object.freeze({
  tiktok: Object.freeze(['user.info.basic', 'user.info.stats', 'video.list']),
});

// Which delegated action re-authorizes a given platform. TikTok does NOT go
// through connections:connect — that handler returns a `use_tiktok_oauth`
// sentinel and does nothing — so the button must dispatch the platform's own
// existing OAuth-start action. Getting this wrong produces a button that looks
// right, reports nothing, and changes nothing.
// Placeholder written into the table; _withAction swaps it for the platform's
// real entry point. A VM must never ship with this value — a test asserts it.
const REAUTH_PLACEHOLDER = '__reauth__';

const REAUTH_ACTION = Object.freeze({
  tiktok: 'connections-tiktok-oauth-start',
});

function _basePlatform(platform) {
  // A linked account is a suffixed key like `tiktok_2`; it is the same connector.
  return String(platform || '').replace(/_\d+$/, '');
}

/**
 * Scopes this platform requires but the connection was never granted.
 *
 * This is the PROACTIVE signal and the one that actually fires in practice: an
 * account authorized before `user.info.stats` was requested holds only the old
 * scope set, and that is visible the moment the row renders — no failed API call
 * required. Relying on a runtime denial instead would mean the UI stays silent
 * until a collection happens to fail.
 *
 * @param {string} platform
 * @param {string[]} granted
 * @returns {string[]}
 */
export function missingScopesFor(platform, granted) {
  const required = REQUIRED_SCOPES[_basePlatform(platform)];
  if (!required) return [];
  // An empty/absent scope list means "we do not know", NOT "nothing granted" —
  // claiming a permission problem on missing data would cry wolf on every
  // connector that does not report scopes.
  if (!Array.isArray(granted) || granted.length === 0) return [];
  const have = new Set(granted);
  return required.filter((s) => !have.has(s));
}

// Codes we can speak to. Anything else is deliberately NOT given invented copy —
// see deriveConnectionErrorVM's fallback.
const ERROR_VMS = Object.freeze({
  tt_scope_required: {
    tone: 'warn',
    label: 'Permission needed',
    // The exact copy specified by breakdown 0.3 step 6.
    detail: 'Re-authorize to grant new permissions.',
    action: REAUTH_PLACEHOLDER,
    actionLabel: 'Re-authorize',
  },
  tt_auth_required: {
    tone: 'warn',
    label: 'Reconnect needed',
    detail: 'This connection was revoked or expired.',
    action: REAUTH_PLACEHOLDER,
    actionLabel: 'Reconnect',
  },
  tt_not_configured: {
    tone: 'muted',
    label: 'Key required',
    detail: 'TikTok developer keys are missing — enter them to connect.',
    action: '',
    actionLabel: '',
  },
  // An honest "we could not reach them" — no action, because retrying is the
  // scheduler's job, not a button the user should be told to press.
  tt_token_temporarily_unavailable: {
    tone: 'muted',
    label: 'Temporarily unavailable',
    detail: 'TikTok did not respond. This retries on its own.',
    action: '',
    actionLabel: '',
  },
});

/**
 * Derive a view model from a connection's typed `lastError`.
 *
 * Returns null when there is nothing to say — no error, or an error this
 * adapter has no honest words for. A null result means the caller renders its
 * ordinary connected/expired state; it must NOT invent copy for an unknown
 * code, because a wrong explanation is worse than none.
 *
 * @param {string|null|undefined} lastError
 * @returns {ConnectionErrorVM|null}
 */
export function deriveConnectionErrorVM(lastError, platform) {
  const raw = typeof lastError === 'string' ? lastError.trim() : '';
  if (!raw) return null;

  // `lastError` is a typed code today, but it has historically also carried
  // free-text from provider responses, so match a known code appearing anywhere
  // rather than requiring exact equality. Longest code first, so
  // `tt_auth_required` cannot shadow a longer code that contains it.
  const codes = Object.keys(ERROR_VMS).sort((a, b) => b.length - a.length);
  const code = codes.find((c) => raw === c || raw.includes(c));
  if (!code) return null;

  return _withAction({ code, ...ERROR_VMS[code] }, platform);
}

// Resolve the placeholder action to the platform's real re-authorization entry
// point. A VM that names no action keeps naming none.
function _withAction(vm, platform) {
  if (!vm.action) return vm;
  const real = REAUTH_ACTION[_basePlatform(platform)];
  // No known entry point for this platform → render NO button. Shipping the
  // placeholder would produce a control that dispatches an action nothing
  // handles: it looks like a fix, reports nothing, and changes nothing. A row
  // with an explanation and no button is honest; a dead button is not.
  if (!real) return { ...vm, action: '', actionLabel: '' };
  return { ...vm, action: real };
}

/**
 * The remedy view model for a connection row, from ALL available signals.
 *
 * Order matters: a missing scope is checked first because it is knowable up
 * front and is the case that actually occurs — connections authorized before a
 * scope was added hold the old set. A runtime `lastError` is the fallback for
 * everything a scope list cannot describe.
 *
 * @param {{platform?:string, scopes?:string[], lastError?:string|null, connected?:boolean}} vm
 * @returns {ConnectionErrorVM|null}
 */
export function deriveConnectionRemedyVM(vm) {
  if (!vm || !vm.connected) return null; // a disconnected row already says so

  const missing = missingScopesFor(vm.platform, vm.scopes);
  if (missing.length) {
    const base = ERROR_VMS.tt_scope_required;
    return _withAction({ code: 'scope_missing', ...base }, vm.platform);
  }

  return deriveConnectionErrorVM(vm.lastError, vm.platform);
}

/**
 * Does this connection need the user to do something before data can flow?
 * @param {string|null|undefined} lastError
 * @param {string} [platform]
 * @returns {boolean}
 */
export function connectionNeedsUserAction(lastError, platform) {
  const vm = deriveConnectionErrorVM(lastError, platform);
  return Boolean(vm && vm.action);
}
