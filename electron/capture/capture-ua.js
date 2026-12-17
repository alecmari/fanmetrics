'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// capture-ua — the browser identity the Capture Window presents.
//
// Electron's default session UA is the bundled Chromium UA plus two extra
// product tokens: `<appName>/<appVersion>` and `Electron/<x.y.z>`. Both change
// on every app release (and the dev build's name carries a checkout
// fingerprint), so a platform that fingerprints the UA — Apple does — sees a
// "new device" each release and asks for 2FA again.
//
// captureUserAgent() removes ONLY those tokens. What remains is the plain
// Chromium UA of the engine this build ships, which changes only when
// Electron/Chromium is upgraded. Nothing is invented: no Chrome version is
// written, client-hint brands are untouched, and no header is added.
//
// Pure — no Electron import — so it is unit-tested offline.
// ─────────────────────────────────────────────────────────────────────────────

function _escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Product names this app has ever run under: the package name, the packaged
// productName (with a space), and the dev build's fingerprinted variant
// (`<name>-dev-<hex>`, matched by the suffix below).
const KNOWN_APP_NAMES = Object.freeze(['fanmetrics', 'Fanmetrics', 'Fanmetrics']);

// A product token's version: 1.6.0, 1.6.0-beta.2, 41.0.0 … never spans a space.
const VERSION = '[0-9][\\w.+-]*';

/**
 * @param {string} defaultUa  the session's default UA (ses.getUserAgent())
 * @param {string[]} [appNames] extra app names to strip (app.getName(), the
 *   runtime profile name); KNOWN_APP_NAMES are always included.
 * @returns {string} the UA with the Electron and app-name/version tokens removed
 */
function captureUserAgent(defaultUa, appNames) {
  let ua = String(defaultUa || '');
  if (!ua) return ua;
  const names = new Set(KNOWN_APP_NAMES);
  for (const n of Array.isArray(appNames) ? appNames : []) {
    const s = String(n || '').trim();
    if (s) names.add(s);
  }
  // Electron builds the UA token from the app name with spaces removed
  // ("Foo Bar" → "FooBar/1.2.3"), so strip that form of every name too.
  for (const n of [...names]) {
    const compact = n.replace(/\s+/g, '');
    if (compact) names.add(compact);
  }
  // Longest first so "Fanmetrics" is tried before a shorter overlap.
  const sorted = [...names].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    // Optional dev fingerprint suffix: fanmetrics-dev-1a2b3c4d/1.6.0
    const re = new RegExp(`(^|\\s)${_escapeRe(name)}(?:-dev-[0-9a-f]+)?/${VERSION}(?=\\s|$)`, 'gi');
    ua = ua.replace(re, '$1');
  }
  ua = ua.replace(/(^|\s)Electron\/[0-9][\w.+-]*(?=\s|$)/gi, '$1');
  return ua.replace(/\s{2,}/g, ' ').trim();
}

module.exports = { captureUserAgent, KNOWN_APP_NAMES };
