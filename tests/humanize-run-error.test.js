'use strict';

// tests/humanize-run-error.test.js — DESIGN-V2 §9 error-copy mapping table.
//
// humanizeRunError(raw, platformName?) turns a raw scraper-runner error string
// (often a SCREAMING_SNAKE code like FACEBOOK_AUTH_REQUIRED) into a short,
// human sentence for the renderer surfaces (activity-panel row error, scrapers
// Recent-activity badge, export-sync lastSync errors). The caller keeps the full
// raw string in a title= attribute; this function only produces the visible copy.
//
// ESM module under test → dynamic import via file:// URL (matches the
// chart-tooltip / renderer-social-xss test pattern). No DOM required.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function loadLib() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'lib.js'));
}

test('humanizeRunError: _NOT_CONFIGURED → setup sentence; platform derived from the code prefix', async () => {
  const { humanizeRunError } = await loadLib();
  // TWITCH_NOT_CONFIGURED is a real backend code; the prefix resolves to "Twitch".
  assert.equal(
    humanizeRunError('TWITCH_NOT_CONFIGURED'),
    "Twitch isn't set up yet — set it up in Connections.",
  );
});

test('humanizeRunError: explicit platformName wins over the code prefix', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(
    humanizeRunError('SOMETHING_NOT_CONFIGURED', 'Apify'),
    "Apify isn't set up yet — set it up in Connections.",
  );
});

test('humanizeRunError: _AUTH_REQUIRED → re-login sentence', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(
    humanizeRunError('FACEBOOK_AUTH_REQUIRED'),
    'Facebook needs a re-login — reconnect it in Connections.',
  );
  assert.equal(
    humanizeRunError('INSTAGRAM_AUTH_REQUIRED'),
    'Instagram needs a re-login — reconnect it in Connections.',
  );
});

test('humanizeRunError: THROTTLED / CHALLENGED / 429 → rate-limit sentence', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(
    humanizeRunError('TIKTOK_THROTTLED_OR_CHALLENGED'),
    'TikTok is rate-limiting — will retry on the next sweep.',
  );
  // A bare 429 with an explicit platform name.
  assert.equal(
    humanizeRunError('Request failed with status 429', 'Spotify'),
    'Spotify is rate-limiting — will retry on the next sweep.',
  );
});

test('humanizeRunError: 404 / NO_DATA → no-data sentence', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(
    humanizeRunError('FACEBOOK_NO_DATA'),
    'Facebook returned no data this run.',
  );
  assert.equal(
    humanizeRunError('HTTP 404 Not Found', 'YouTube'),
    'YouTube returned no data this run.',
  );
});

test('humanizeRunError: fallback uses the first sentence of the raw message', async () => {
  const { humanizeRunError } = await loadLib();
  // The old fixture here was "Network timeout while loading the profile page.
  // Retrying did not help." — which PX-mid-17 gave a real branch to, so it no
  // longer reaches the fallback. Replaced with a message that genuinely matches
  // no branch, which is what this test is about; the timeout case is covered by
  // its own test below.
  const raw = 'Selector .profile-header never resolved on this page. Retrying did not help.';
  assert.equal(humanizeRunError(raw), 'Selector .profile-header never resolved on this page.');
});

// ── PX-mid-17: the three failure shapes that had no branch ──────────────────
// Data → Collect surfaced the engine's own words in a --bad-tinted lozenge —
// "Navigation timeout of 60000 ms exceeded" — with no condition, no consequence
// and no action, next to an unlabelled "x" as the only adjacent control. These
// three cover the shapes that actually reach that pill in the wild.

test('humanizeRunError: a navigation timeout reads as condition + consequence + next step', async () => {
  const { humanizeRunError } = await loadLib();
  const out = humanizeRunError('Navigation timeout of 60000 ms exceeded', 'Instagram');
  assert.equal(out, "Instagram didn't respond in time — nothing was collected; the next sweep retries.");
  assert.ok(!/60000|Navigation timeout/.test(out), 'the raw engine string must not survive into the pill');
});

test('humanizeRunError: an unreachable host reads as condition + consequence + next step', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(
    humanizeRunError('net::ERR_NAME_NOT_RESOLVED', 'TikTok'),
    'TikTok was unreachable — nothing was collected; the next sweep retries.',
  );
});

test('humanizeRunError: a 5xx reads as condition + consequence + next step', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(
    humanizeRunError('Request failed with status 503 Service Unavailable', 'Spotify'),
    'Spotify returned a server error — nothing was collected; the next sweep retries.',
  );
});

test('humanizeRunError: fallback clamps a single long sentence to 90 chars with an ellipsis', async () => {
  const { humanizeRunError } = await loadLib();
  const raw = 'x'.repeat(200); // one long "sentence", no terminator
  const out = humanizeRunError(raw);
  assert.ok(out.length <= 90, `clamped to <=90 chars (got ${out.length})`);
  assert.ok(out.endsWith('…'), 'ends with an ellipsis when clamped');
});

test('humanizeRunError: the 90-char clamp trims at a word boundary, never mid-word', async () => {
  const { humanizeRunError } = await loadLib();
  // A long multi-word sentence with no terminator: the clamp must end on a
  // whole word + ellipsis, not slice through one ("…could not be fetched (p…").
  const raw = 'Facebook comments could not be fetched because the permanent session cookie expired unexpectedly during pagination';
  const out = humanizeRunError(raw);
  assert.ok(out.length <= 90, `clamped to <=90 chars (got ${out.length})`);
  assert.ok(out.endsWith('…'), 'ends with an ellipsis when clamped');
  const visible = out.slice(0, -1); // drop the ellipsis
  assert.ok(raw.startsWith(visible), 'clamped text is a prefix of the raw message');
  const nextChar = raw[visible.length];
  assert.equal(nextChar, ' ', 'cut lands on a word boundary (next raw char is a space)');
});

test('humanizeRunError: empty / null raw → generic failed sentence (never empty)', async () => {
  const { humanizeRunError } = await loadLib();
  assert.equal(humanizeRunError(''), 'This platform failed this run.');
  assert.equal(humanizeRunError(null), 'This platform failed this run.');
  assert.equal(humanizeRunError(undefined, 'TikTok'), 'TikTok failed this run.');
});

test('humanizeRunError: an unknown code prefix is NOT treated as a platform name', async () => {
  const { humanizeRunError } = await loadLib();
  // SOMEPLATFORM is not a known platform → falls back to "This platform", not
  // the raw lowercase prefix.
  assert.equal(
    humanizeRunError('SOMEPLATFORM_AUTH_REQUIRED'),
    'This platform needs a re-login — reconnect it in Connections.',
  );
});

test('humanizeRunError: returns a plain string (escaping is the caller\'s job)', async () => {
  const { humanizeRunError } = await loadLib();
  // The function does NOT escape — the renderer sinks pass the result through
  // escapeHtml. A raw message with markup is returned verbatim (clamped/first
  // sentence), so the caller MUST escape it (asserted in the screen XSS tests).
  const out = humanizeRunError('<b>boom</b> happened here.');
  assert.equal(typeof out, 'string');
  assert.ok(out.includes('<b>'), 'unescaped markup is preserved for the caller to escape');
});
