// Regression guard for the Reconnect signposting (components/run-row.js).
//
// Live-QA send-back (2026-07-05): CRED_PHRASE_RE was written against
// hypothetical phrasings ("session expired", "re-login") and never tested
// against the error copy this app actually emits — "possible session expiry",
// "try reconnecting Facebook" — so the Reconnect chip never fired on real
// failures. These tests pin the REAL production strings so the detector and
// the copy can't drift apart silently again.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

async function loadRunRow() {
  const mod = await import(
    path.join(__dirname, '..', 'renderer', 'social', 'components', 'run-row.js')
  );
  return mod;
}

// Verbatim error copy emitted by the app (comments-runner / scrapers / error-codes).
const REAL_CREDENTIAL_STRINGS = [
  // comments-runner FB guard banner copy (observed live 2026-07-05T23:45:14Z)
  'Facebook comments could not be fetched (possible session expiry or layout change). Existing comments were kept — try reconnecting Facebook and retrying.',
  // FB no-data copy variant
  'Facebook returned no data — the session may have expired. Reconnect Facebook in Settings or try again.',
  // classic phrasings that already matched — keep matching
  'Instagram session expired — log in again',
  'TIKTOK_AUTH_OR_SIGNING',
  'E_SESSION_MISSING',
  'You appear to be logged out of Twitter',
  'CAPTCHA challenge encountered',
];

const NON_CREDENTIAL_STRINGS = [
  'TikTok API error: empty_body Response body is empty [status=200]',
  'Network timeout after 30000ms',
  'TIKTOK_PARTIAL_POST_COLLECTION — Collected 19 of 20 expected recent posts',
  'Disk full while writing snapshot',
];

test('isCredentialError matches the real production error copy', async () => {
  const { isCredentialError } = await loadRunRow();
  for (const s of REAL_CREDENTIAL_STRINGS) {
    assert.equal(isCredentialError(s), true, `should match: ${s}`);
  }
});

test('isCredentialError stays quiet on non-credential failures', async () => {
  const { isCredentialError } = await loadRunRow();
  for (const s of NON_CREDENTIAL_STRINGS) {
    assert.equal(isCredentialError(s), false, `should NOT match: ${s}`);
  }
});

// U3.5: both branches collapse onto the Connections ROUTE. The old return was
// a Settings sub-section id, and neither destination survived as one —
// Connections was promoted to a route and Health retired, so the 'health'
// branch was inert and the click landed on Settings' default section.
test('failedRunRoute sends every failure to the Connections route', async () => {
  const { failedRunRoute } = await loadRunRow();
  for (const raw of [REAL_CREDENTIAL_STRINGS[0], NON_CREDENTIAL_STRINGS[0], null]) {
    const target = failedRunRoute(raw);
    assert.equal(target.route, 'connections');
    assert.equal(target.title, 'Open Connections');
    assert.equal(target.section, undefined, 'the shape is route-shaped now — no sub-section id');
  }
});
