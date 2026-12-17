'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// credential-helper — per-platform login assist for the Capture Window (3.6).
//
// Responsibilities:
//   • detect login URLs per platform (matcher list below)
//   • build the read-only field-snapshot script (used to capture the typed
//     email/password just before a login navigation, so the panel can offer
//     "Remember email & password for this Mac?")
//   • build the autofill script: sets the input values and dispatches input/
//     change events. It NEVER auto-submits — the user clicks the button.
//   • persist credentials via electron/store/secret-store.js under the
//     `capture:<platform>` namespace (safeStorage-encrypted; never logged —
//     the log-redactor masks password/token keys, and this module never
//     stringifies a credential into a log line).
//
// Pure parts (matchers + script builders) have no Electron imports so tests
// run offline; the store functions take an injected secret-store (defaulting
// to the real one lazily).
// ─────────────────────────────────────────────────────────────────────────────

const crypto = require('crypto');

const CREDS_KEY = 'login';

/**
 * One-way fingerprint of a { username, password } pair. Used to recognise
 * values the app itself just filled from the SHARED slot, so they are never
 * offered for saving into an artist slot. Held in memory only; never logged.
 */
function fillFingerprint(username, password) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([String(username || ''), String(password || '')]))
    .digest('hex');
}

// Login-page URL matchers per platform. Live-verified hosts where known;
// pattern-based fallbacks elsewhere (see docs/release-3.6/CAPTURE-WINDOW.md
// LIVE-VERIFY list).
const LOGIN_MATCHERS = Object.freeze({
  spotify: [
    /accounts\.spotify\.com\/.*\/login/i,
    /accounts\.spotify\.com\/login/i,
  ],
  apple: [
    /idmsa\.apple\.com/i,
    /appleid\.apple\.com/i,
  ],
  amazon: [
    /amazon\.com\/ap\/signin/i,
  ],
  pandora: [
    /pandora\.com\/account\/sign-?in/i,
    /amp\.pandora\.com\/.*(login|sign-?in)/i,
  ],
  groover: [
    /groover\.co\/.*(login|signin|sign-in)/i,
  ],
  submithub: [
    /submithub\.com\/(login|signin|sign-in)/i,
  ],
  dailyplaylists: [
    /dailyplaylists\.com\/.*(login|signin|sign-in)/i,
    /dailyplaylists\.com\/?$/i, // root hosts the login form when logged out
  ],
});

/**
 * Is this URL a login page for the platform?
 */
function isLoginUrl(platform, url) {
  const list = LOGIN_MATCHERS[String(platform || '').toLowerCase()];
  if (!list) return false;
  const u = String(url || '');
  return list.some((re) => re.test(u));
}

// ── Origin policy (fix16 secrets) ─────────────────────────────────────────────
//
// A saved platform password may only be read from, or written into, a page
// that belongs to that platform. The capture window can be navigated by the
// platform's own links, so the main frame's host is checked at every snapshot
// and fill — the login-URL matchers above are a UI hint, not an origin check.
// Registrable domains per capture platform (startUrl + login hosts).
const PLATFORM_HOSTS = Object.freeze({
  spotify: ['spotify.com'],
  apple: ['apple.com'],
  amazon: ['amazon.com'],
  pandora: ['pandora.com'],
  groover: ['groover.co'],
  submithub: ['submithub.com'],
  dailyplaylists: ['dailyplaylists.com'],
});

// Third-party sign-in hops ("Continue with Google / Apple / Facebook /
// Spotify"). NAVIGATION ONLY: the capture window may load them so SSO keeps
// working, but credentials are never snapshotted or filled there.
const SSO_NAV_HOSTS = Object.freeze([
  'accounts.google.com',
  'accounts.youtube.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'facebook.com',
  'accounts.spotify.com',
  'challenge.spotify.com',
]);

function _hostMatches(hostname, domain) {
  return hostname === domain || hostname.endsWith('.' + domain);
}

function _parseWebUrl(url, protocols) {
  try {
    const u = new URL(String(url || ''));
    if (!protocols.includes(u.protocol)) return null;
    if (u.username || u.password) return null;
    return u;
  } catch (_) {
    return null;
  }
}

/**
 * May this URL's page receive (or have snapshotted) the platform's saved
 * login? https only, no userinfo, host on the platform's own domains.
 */
function isPlatformCredentialHost(platform, url) {
  const domains = PLATFORM_HOSTS[String(platform || '').toLowerCase()];
  if (!domains) return false;
  const u = _parseWebUrl(url, ['https:']);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  return domains.some((d) => _hostMatches(host, d));
}

/**
 * May the capture window navigate its main frame to this URL? The platform's
 * own domains plus the shared SSO hops. Anything else is handed to the
 * default browser so the logged-in capture session never hosts it.
 */
function isCaptureNavAllowed(platform, url) {
  const domains = PLATFORM_HOSTS[String(platform || '').toLowerCase()];
  if (!domains) return false;
  const u = _parseWebUrl(url, ['https:', 'http:']);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  return domains.some((d) => _hostMatches(host, d))
    || SSO_NAV_HOSTS.some((d) => _hostMatches(host, d));
}

// ── Page scripts (executeJavaScript payloads; READ-ONLY or fill-only) ─────────

/**
 * Read-only snapshot of the login form's current values. Returns
 * { username, password, hasForm, hasUser } from the page. Never mutates anything.
 * Uses deepQuery to walk open shadow roots (Apple ID uses shadow-DOM/web-component
 * fields); closed shadow roots remain unreachable — best-effort.
 */
function buildSnapshotScript() {
  return `(() => {
    'use strict';
    function deepQuery(selector, root) {
      const r = root || document;
      const direct = r.querySelector(selector);
      if (direct) return direct;
      const all = r.querySelectorAll('*');
      for (const el of all) { if (el.shadowRoot) { const f = deepQuery(selector, el.shadowRoot); if (f) return f; } }
      return null;
    }
    const userSel = 'input[type="email"], input[autocomplete="username"], input[name*="user" i], input[name*="email" i], input[id*="email" i], input[id*="account" i], input[type="text"]';
    const passSel = 'input[type="password"]';
    const userEl = deepQuery(userSel);
    const passEl = deepQuery(passSel);
    return {
      hasForm: !!passEl,
      hasUser: !!userEl,
      username: userEl && typeof userEl.value === 'string' ? userEl.value : '',
      password: passEl && typeof passEl.value === 'string' ? passEl.value : '',
    };
  })()`;
}

/**
 * Merge per-frame snapshot results from _execAcrossAuthFrames into a single
 * best snapshot. Pure reducer — no Electron, fully unit-testable.
 *
 * Prefers frames that have a password field (hasForm), falling back to frames
 * with a username field (hasUser), then the first non-null result. Fields from
 * the best username-frame and the best password-frame are combined so a two-step
 * login's email-frame + password-frame both contribute to a single snapshot.
 *
 * @param {Array<object|null>} snaps  results array from _execAcrossAuthFrames
 * @returns {{ hasForm:boolean, hasUser:boolean, username:string, password:string }|null}
 */
function pickBestSnapshot(snaps) {
  const list = Array.isArray(snaps) ? snaps.filter(Boolean) : [];
  const withForm = list.find((s) => s && s.hasForm);
  const withUser = list.find((s) => s && s.hasUser);
  const best = withForm || withUser || list[0] || null;
  if (!best) return null;
  return {
    hasForm: list.some((s) => s && s.hasForm),
    hasUser: list.some((s) => s && s.hasUser),
    username: (withUser && withUser.username) || best.username || '',
    password: (withForm && withForm.password) || best.password || '',
  };
}

// ── Pure login-flow decision logic (no Electron; unit-tested) ─────────────────
// These make the credential assist work "regardless of anything": they tolerate
// two-step logins (email page → password page never share a DOM) and SPA logins
// that swap the form in place without a navigation event.

/**
 * Merge a fresh read-only snapshot into the accumulated pending credentials.
 * Each field is "sticky" — once a non-empty value is seen it persists across
 * steps, so a two-step login (username on page 1, password on page 2) still
 * yields a complete credential. A different non-empty value overwrites the
 * field (the user switched accounts).
 *
 * @param {{username?:string,password?:string}|null} prev accumulated so far
 * @param {{username?:string,password?:string}|null} snap latest snapshot read
 * @returns {{ username:string, password:string, changed:boolean }}
 */
function mergePendingCreds(prev, snap) {
  let username = (prev && typeof prev.username === 'string' && prev.username) || '';
  let password = (prev && typeof prev.password === 'string' && prev.password) || '';
  let changed = false;
  const sU = snap && typeof snap.username === 'string' ? snap.username : '';
  const sP = snap && typeof snap.password === 'string' ? snap.password : '';
  if (sU && sU !== username) { username = sU; changed = true; }
  if (sP && sP !== password) { password = sP; changed = true; }
  return { username, password, changed };
}

/**
 * Should the panel surface the "Remember email & password?" offer?
 *
 * Fires once BOTH fields have been accumulated (even across two-step pages) and
 * have been stable for at least one extra poll (a light debounce so we don't
 * offer mid-typing). It does NOT require navigating away from the login page —
 * that is the bug that hid the offer on in-place SPA logins. Suppressed when
 * the OS secure store is unavailable, when something is already saved, or when
 * the user dismissed the offer for this session.
 *
 * @param {{ pending?:{username?:string,password?:string}|null,
 *           savedStatus?:{available?:boolean,saved?:boolean},
 *           dismissed?:boolean, stableTicks?:number }} args
 * @returns {boolean}
 */
function shouldOfferSave({ pending, savedStatus, dismissed, stableTicks, sharedFillHash } = {}) {
  if (dismissed) return false;
  if (!pending || !pending.username || !pending.password) return false;
  if (!savedStatus || savedStatus.available === false || savedStatus.saved) return false;
  // An unreadable store can't be written without losing every other saved
  // secret — never offer a save that is certain to be refused.
  if (savedStatus.unreadable === 'store') return false;
  // The fields still hold exactly what "Use saved sign-in" filled from the
  // shared slot: offering to save them would copy the shared password into
  // this artist's slot. Any edit changes the fingerprint and resumes normally.
  if (sharedFillHash && fillFingerprint(pending.username, pending.password) === sharedFillHash) return false;
  return Number(stableTicks || 0) >= 1;
}

/**
 * Build the autofill script. Sets values via the native value setter (so
 * React/Vue-controlled inputs see the change) and dispatches input + change
 * events. DOES NOT submit, click, or press Enter — the user does that.
 *
 * Values are embedded via JSON.stringify so quotes/backslashes cannot break
 * out of the string literal.
 */
function buildAutofillScript(username, password, allowedDomains) {
  const u = JSON.stringify(String(username == null ? '' : username));
  const p = JSON.stringify(String(password == null ? '' : password));
  // Optional origin binding (fix16 secrets): when the caller passes the
  // platform's domains, the script itself re-checks the frame it runs in and
  // fills nothing elsewhere — closes the gap between the main-process URL
  // check and execution (the page may navigate in between).
  const domains = Array.isArray(allowedDomains)
    ? allowedDomains.map((d) => String(d || '').toLowerCase()).filter(Boolean)
    : null;
  const guard = domains ? `
    const ALLOWED = ${JSON.stringify(domains)};
    const host = String((location && location.hostname) || '').toLowerCase();
    const onHost = location && location.protocol === 'https:'
      && ALLOWED.some((d) => host === d || host.endsWith('.' + d));
    if (!onHost) return { filledUser: false, filledPass: false, refused: true };` : '';
  return `(() => {
    'use strict';${guard}
    const USERNAME = ${u};
    const PASSWORD = ${p};
    function setValue(el, value) {
      if (!el) return false;
      try {
        const proto = el.constructor && el.constructor.prototype;
        const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
        if (desc && desc.set) desc.set.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch (_) { return false; }
    }
    function deepQuery(selector, root) {
      const r = root || document;
      const direct = r.querySelector(selector);
      if (direct) return direct;
      const all = r.querySelectorAll('*');
      for (const el of all) { if (el.shadowRoot) { const f = deepQuery(selector, el.shadowRoot); if (f) return f; } }
      return null;
    }
    const userSel = 'input[type="email"], input[autocomplete="username"], input[name*="user" i], input[name*="email" i], input[id*="email" i], input[id*="account" i], input[type="text"]';
    const passSel = 'input[type="password"]';
    const userEl = deepQuery(userSel);
    const passEl = deepQuery(passSel);
    const filledUser = USERNAME ? setValue(userEl, USERNAME) : false;
    const filledPass = PASSWORD ? setValue(passEl, PASSWORD) : false;
    return { filledUser, filledPass };
  })()`;
}

// ── Secret-store integration ──────────────────────────────────────────────────

// Credential namespace. `scopeId` is the per-artist scope segment (the
// sanitized accountId) when the capture session scope is 'artist' — each
// artist then owns an independent saved-login slot, mirroring the per-artist
// cookie partition. Null/'' = the shared slot (legacy key, so existing saved
// logins keep working for shared-scope sessions).
function _ns(platform, scopeId) {
  const base = `capture:${String(platform || '').toLowerCase()}`;
  return scopeId ? `${base}:${String(scopeId)}` : base;
}

function _defaultStore() {
  // Lazy so requiring this module in plain node:test never pulls electron.
  // eslint-disable-next-line global-require
  return require('../store/secret-store');
}

/**
 * Persist { username, password } for a platform. Throws E_SECRETS_* when the
 * OS secure store is unavailable (no plaintext fallback — see secret-store).
 */
function saveCredentials(platform, creds, store, scopeId) {
  const s = store || _defaultStore();
  const username = String((creds && creds.username) || '').trim();
  const password = String((creds && creds.password) || '');
  if (!username || !password) {
    return Promise.reject(new Error('username and password are both required'));
  }
  return s.setEntry(_ns(platform, scopeId), CREDS_KEY, {
    username,
    password,
    savedAt: new Date().toISOString(),
  });
}

/**
 * Status DTO for the renderer/panel. NEVER includes the password.
 */
//
// `unreadable` is the honest "something is saved but this Mac can't read it"
// state, so the panel can say so instead of silently rendering nothing:
//   'store' — secrets.enc exists but cannot be decrypted/parsed
//             (E_SECRETS_CORRUPT: different app identity/keychain key, or a
//             corrupt file). No slot can be read.
//   'entry' — the store reads fine but this slot holds a malformed entry
//             (missing/non-string email or password).
function getCredentialsStatus(platform, store, scopeId) {
  const s = store || _defaultStore();
  const none = { available: true, saved: false, username: null, unreadable: null };
  try {
    if (typeof s.isAvailable === 'function' && !s.isAvailable()) {
      return { available: false, saved: false, username: null, unreadable: null };
    }
    const entry = s.getEntry(_ns(platform, scopeId), CREDS_KEY);
    if (!entry) return none;
    const okUser = typeof entry.username === 'string' && entry.username.trim() !== '';
    const okPass = typeof entry.password === 'string' && entry.password !== '';
    if (!okUser || !okPass) return { ...none, unreadable: 'entry' };
    return { available: true, saved: true, username: entry.username, unreadable: null };
  } catch (err) {
    if (err && err.code === 'E_SECRETS_CORRUPT') return { ...none, unreadable: 'store' };
    return { available: false, saved: false, username: null, unreadable: null };
  }
}

/**
 * Retired 2026-09-28 (owner report): an artist-scope session has its OWN
 * sign-in, so it is never offered the shared slot's login. The shared Spotify
 * slot held Elias's personal login and the panel offered it on Delia's separate
 * account. An empty artist slot now shows the ordinary "save a login" state.
 * Kept as an export so the panel DTO and the AUTOFILL_SHARED re-check (both in
 * capture-host.js) stay wired and simply never fire.
 * @returns {null}
 */
function getSharedFallback(_platform, _store, _scopeId) {
  return null;
}

/**
 * Full credentials for the autofill path (main process only — never crosses
 * IPC to any renderer). Returns null when absent/unavailable.
 */
function getCredentials(platform, store, scopeId) {
  const s = store || _defaultStore();
  try {
    const entry = s.getEntry(_ns(platform, scopeId), CREDS_KEY);
    if (!entry || !entry.username || !entry.password) return null;
    return { username: String(entry.username), password: String(entry.password) };
  } catch (_) {
    return null;
  }
}

function clearCredentials(platform, store, scopeId) {
  const s = store || _defaultStore();
  return s.deleteEntry(_ns(platform, scopeId), CREDS_KEY);
}

module.exports = {
  LOGIN_MATCHERS,
  CREDS_KEY,
  isLoginUrl,
  PLATFORM_HOSTS,
  isPlatformCredentialHost,
  isCaptureNavAllowed,
  buildSnapshotScript,
  buildAutofillScript,
  pickBestSnapshot,
  mergePendingCreds,
  shouldOfferSave,
  fillFingerprint,
  saveCredentials,
  getCredentialsStatus,
  getSharedFallback,
  getCredentials,
  clearCredentials,
};
