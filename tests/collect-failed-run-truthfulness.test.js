'use strict';

// Truthfulness of the Collect ledger + the Instagram failure message.
//
// Two lies shipped together and hid a three-week Instagram outage:
//
//   (a) scrapeProfile threw "Session may be invalid." whenever it could not find
//       a user node. The session was valid the whole time (HTTP 200, no
//       login/challenge redirect, live cookies) — and the message routed the run
//       to INSTAGRAM_AUTH_REQUIRED, so Health repeated the wrong diagnosis.
//
//   (b) The Collect row's "Done" badge keys off the persistent scrape clock,
//       which finalizes on POOL EXIT — it knows the platform stopped, not
//       whether it succeeded. A failed run therefore rendered green "Done" over
//       a three-week-old follower count.
//
// Offline: no browser, no network, no DB.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const IG_SRC = path.join(ROOT, 'src', 'scrapers', 'instagram-playwright-posts.js');
const { classifyError } = require('../electron/shared/error-codes');

// ── (a) the message ─────────────────────────────────────────────────────────

test('the Instagram extraction failure no longer asserts an invalid session', () => {
  const src = fs.readFileSync(IG_SRC, 'utf8');
  const thrown = src.slice(src.indexOf('Instagram: no profile data for'));
  assert.ok(thrown.length > 0, 'the honest message must exist');
  const codeLines = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'));
  const liars = codeLines.filter((l) => /Session may be invalid/i.test(l));
  assert.deepEqual(liars, [], 'no code path may claim the session is invalid on an extraction failure');
});

test('the failure message names what was actually searched', () => {
  const src = fs.readFileSync(IG_SRC, 'utf8');
  const block = src.slice(src.indexOf('throw new Error(\n        `Instagram: no profile data'));
  const msg = block.slice(0, block.indexOf('    );'));
  for (const token of ['/api/graphql', '/graphql/query', 'direct profile endpoint', 'meta description']) {
    assert.ok(msg.includes(token), `the message must name the ${token} source it searched`);
  }
  assert.match(msg, /captured API responses/, 'the message must report how many responses were searched');
});

test('the new message classifies as a data failure, not a credential failure', () => {
  const msg =
    'Instagram: no profile data for @themrsynthman in any source this run — E_SCRAPER_NO_DATA. '
    + 'Searched 41 captured API responses (/api/graphql + /graphql/query), the direct profile endpoint, '
    + "and the page's meta description; none carried a follower count. "
    + 'The profile page itself loaded, so this is an extraction failure, not a credential one.';
  assert.equal(
    classifyError(msg, { platformKey: 'instagram_2' }),
    'E_SCRAPER_NO_DATA',
    'must NOT route to INSTAGRAM_AUTH_REQUIRED — the session was never the problem',
  );
});

test('a genuine auth failure still routes to INSTAGRAM_AUTH_REQUIRED', () => {
  // checkAuthRedirect / the missing-cookie guard still throw the bare code.
  assert.equal(classifyError('INSTAGRAM_AUTH_REQUIRED', { platformKey: 'instagram' }), 'INSTAGRAM_AUTH_REQUIRED');
  // And the historical stored messages must keep classifying (14 live rows).
  assert.equal(
    classifyError('Instagram: could not extract profile data for @x. Session may be invalid.', { platformKey: 'instagram' }),
    'INSTAGRAM_AUTH_REQUIRED',
  );
});

test('the new message does not trip the renderer credential detector', async () => {
  const { isCredentialError } = await import(
    'file://' + path.join(ROOT, 'renderer', 'social', 'components', 'run-row.js')
  );
  const msg =
    'Instagram: no profile data for @themrsynthman in any source this run — E_SCRAPER_NO_DATA. '
    + 'The profile page itself loaded, so this is an extraction failure, not a credential one.';
  assert.equal(isCredentialError(msg), false, 'must not offer a "Reconnect" chip for a non-credential failure');
});


// ── (b) the Collect ledger — RETIRED WITH THE TREE (U4.3/U1.1b) ─────────────
//
// The six tests that used to live here (four adapter cases + two view cases)
// exercised screens/data/scrapers/adapter.js's loadScrapersVM and
// screens/data/scrapers/view.js's renderScrapersView — both deleted outright
// by U1.1b (R3; Collect/Scrapers was never one of the KEEP-DORMANT
// sync/team/export trees). The Collect ledger's "Done" badge honesty they
// pinned (a failed newest run must never render green "Done" over a stale
// follower count, a compound sibling must not inherit a failure, a later
// success clears an earlier one) has no surviving host screen to repoint to.
// Part (a) above — the Instagram scraper message itself, classifyError, and
// run-row.js's isCredentialError — is untouched and still fully covers the
// non-screen half of this file's original defect.
