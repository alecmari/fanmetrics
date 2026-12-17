'use strict';

// Stage 3b (3.5): src/scrapers/facebook-og.js — the og:description "exact
// likes" follower proxy for Facebook.
//
// All three exports are pure/injectable, so NO network is touched:
//   - parseLikesFromOgDescription(desc)  — pure string parse
//   - extractOgDescription(html)         — pure HTML scan + entity decode
//   - fetchExactLikes(pageId, { signal, fetchImpl })  — fetch is injected
//
// fetchExactLikes is best-effort + cancellation-aware: any failure / non-200 /
// missing tag / pre-aborted signal resolves to null and never throws.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  fetchExactLikes,
  parseLikesFromOgDescription,
  parseFollowersFromOgDescription,
  extractOgDescription,
  extractOgImage,
} = require('../src/scrapers/facebook-og');
const logger = require('../src/utils/logger');

// Build a fake fetchImpl matching the real call surface: returns an object
// with { ok, status, text: async () => html }.
function makeFetch({ ok = true, status = 200, html = '', onCall } = {}) {
  return async (url, opts) => {
    if (onCall) onCall(url, opts);
    return { ok, status, text: async () => html };
  };
}

function ogHtml(description) {
  return `<!doctype html><html><head>` +
    `<meta property="og:description" content="${description}">` +
    `</head><body></body></html>`;
}

// --- parseLikesFromOgDescription ---

test('parseLikesFromOgDescription: grouped integer with talking-about clause -> 13659', () => {
  const desc = 'Elias Thorne. 13,659 likes · 412 talking about this.';
  assert.equal(parseLikesFromOgDescription(desc), 13659);
});

test('parseLikesFromOgDescription: SI-suffixed "1.2M likes" -> 1200000', () => {
  assert.equal(parseLikesFromOgDescription('1.2M likes'), 1200000);
});

test('parseLikesFromOgDescription: fully grouped "1,234,567 likes" -> 1234567', () => {
  assert.equal(parseLikesFromOgDescription('1,234,567 likes'), 1234567);
});

test('parseLikesFromOgDescription: string with no like count -> null', () => {
  assert.equal(parseLikesFromOgDescription('Just a page with no metrics here.'), null);
});

// A malformed/locale-decimal like "13.6 likes" must return null. An exact like
// count is an INTEGER; the no-suffix branch strips only comma/space/NBSP/
// narrow-NBSP/thin-space as grouping separators and rejects any value where a
// "." survives (it would be a decimal point, not a thousands separator), so
// "13.6" no longer silently reads as 136 and the caller falls back to rounded.
// Dot-grouped European thousands forms ("13.659") also degrade to null — an
// accepted tradeoff documented in facebook-og.js.
test('"13.6 likes" returns null (locale-decimal is rejected, not read as 136)', () => {
  assert.equal(parseLikesFromOgDescription('13.6 likes'), null);
});

test('parseLikesFromOgDescription: non-string input -> null', () => {
  assert.equal(parseLikesFromOgDescription(null), null);
  assert.equal(parseLikesFromOgDescription(undefined), null);
  assert.equal(parseLikesFromOgDescription(13659), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-1 bonus (same defect class, likes path): parseLikesFromOgDescription's
// MAIN match regex still included a bare ASCII space in its digit-run
// character class — the exact latent shape FB-1 fixed on the follower path.
// A page-name/address prefix ending in a number and separated by ", " (e.g.
// "Suite 4, 13,659 likes") was swallowed into the match because plain " " was
// accepted as if it were legitimate thousands-grouping, producing 413659
// instead of 13659. The fix drops the bare space from the character class
// (mirroring parseFollowersFromOgDescription's own FB-1 fix), leaving only
// comma/dot and the locale NBSP variants (U+00A0/U+202F/U+2009) as accepted
// grouping characters. Same test pattern as the FB-1 follower-path test.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-1 (likes path): address/page-name prefix ending in a digit no longer swallows into the like count', () => {
  assert.equal(parseLikesFromOgDescription('Suite 4, 13,659 likes'), 13659);
  assert.equal(parseLikesFromOgDescription('Level 3, 13,659 likes'), 13659);
  assert.equal(parseLikesFromOgDescription('Studio 54 13,659 likes'), 13659);
});

test('FB-1 (likes path): control cases with a real separator between prefix and count still parse correctly', () => {
  assert.equal(
    parseLikesFromOgDescription('Green Door Artists · 13,659 likes · 412 talking about this'),
    13659,
  );
  assert.equal(parseLikesFromOgDescription('Hangar 18 · 13,659 likes'), 13659);
});

// --- parseFollowersFromOgDescription (A6: the REAL follower count) ---

test('parseFollowersFromOgDescription: "13,910 followers" -> 13910', () => {
  assert.equal(parseFollowersFromOgDescription('Elias Thorne. 13,659 likes · 13,910 followers.'), 13910);
});

test('parseFollowersFromOgDescription: "13,910 people follow this" -> 13910', () => {
  assert.equal(
    parseFollowersFromOgDescription('13,659 likes, 412 talking about this, 13,910 people follow this.'),
    13910,
  );
});

test('parseFollowersFromOgDescription: SI-suffixed "1.2M followers" -> 1200000', () => {
  assert.equal(parseFollowersFromOgDescription('1.2M followers'), 1200000);
});

test('parseFollowersFromOgDescription: likes-only string -> null (no follower clause)', () => {
  assert.equal(parseFollowersFromOgDescription('Elias Thorne. 13,659 likes · 412 talking about this.'), null);
});

test('parseFollowersFromOgDescription: must NOT match "talking about this"', () => {
  // 412 talking about this should never be read as a follower count.
  assert.equal(parseFollowersFromOgDescription('412 talking about this.'), null);
});

test('parseFollowersFromOgDescription: non-string input -> null', () => {
  assert.equal(parseFollowersFromOgDescription(null), null);
  assert.equal(parseFollowersFromOgDescription(13910), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-1 (1.0.2 register): the follower regex had no left anchor, so a digit run
// preceding the real count and separated only by ", " (a page name/address
// ending in a number) was swallowed into the match.
//   "Suite 4, 13,910 followers" used to parse as 413910 (10x+ inflation),
//   stored at top rank as followers_source='exact' — a fabricated value that
//   could never be corrected because 'exact' outranks every other source.
// The fix restricts the digit-run character class to the same set
// parseLikesFromOgDescription already used (comma/dot/NBSP-variants, no bare
// ASCII space), so a preceding number separated by ", " can no longer bridge
// into the real one; the leftmost successful match is the real "13,910".
// ─────────────────────────────────────────────────────────────────────────────
test('FB-1: address/page-name prefix ending in a digit no longer swallows into the follower count', () => {
  assert.equal(parseFollowersFromOgDescription('Suite 4, 13,910 followers'), 13910);
  assert.equal(parseFollowersFromOgDescription('Level 3, 13,910 followers'), 13910);
  assert.equal(parseFollowersFromOgDescription('Studio 54 13,910 followers'), 13910);
});

test('FB-1: control cases with a real separator between prefix and count still parse correctly', () => {
  assert.equal(
    parseFollowersFromOgDescription('Green Door Artists · 13,910 followers · 200 talking about this'),
    13910,
  );
  assert.equal(parseFollowersFromOgDescription('Hangar 18 · 13,910 followers'), 13910);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-2 (1.0.2 register): the SI-suffixed branch stripped a comma before
// parseFloat unconditionally, so a European decimal-comma value like "13,9K"
// (meaning 13,900) was silently read as thousands-grouping and inflated 10x
// to 139,000. Both parseFollowersFromOgDescription's and
// parseLikesFromOgDescription's suffix branches carried the identical flaw.
// Since a suffixed mantissa is always 1-3 significant digits, a comma there
// is inherently ambiguous (decimal vs. grouping) — the fix bails to null
// rather than guessing, matching this module's existing "reject a surviving
// dot" policy in the no-suffix branch.
// ─────────────────────────────────────────────────────────────────────────────
test('FB-2: comma-decimal SI-suffixed follower count is rejected, not inflated 10x', () => {
  assert.equal(parseFollowersFromOgDescription('13,9K followers'), null);
  assert.equal(parseFollowersFromOgDescription('Area 51 13,9K followers'), null);
});

test('FB-2: dot-decimal SI-suffixed follower count still parses correctly (control)', () => {
  assert.equal(parseFollowersFromOgDescription('13.9K followers'), 13900);
});

test('FB-2: comma-decimal SI-suffixed like count is rejected, not inflated 10x (og_likes branch)', () => {
  assert.equal(parseLikesFromOgDescription('13,9K likes'), null);
});

test('FB-2: dot-decimal SI-suffixed like count still parses correctly (control)', () => {
  assert.equal(parseLikesFromOgDescription('13.9K likes'), 13900);
});

// --- extractOgDescription ---

test('extractOgDescription: property-before-content meta tag', () => {
  const html = `<meta property="og:description" content="42 likes here">`;
  assert.equal(extractOgDescription(html), '42 likes here');
});

test('extractOgDescription: content-before-property meta tag', () => {
  const html = `<meta content="99 likes there" property="og:description">`;
  assert.equal(extractOgDescription(html), '99 likes there');
});

test('extractOgDescription: decodes &amp; &#39; &middot; entities', () => {
  const html =
    `<meta property="og:description" content="R&amp;B Page &middot; it&#39;s here">`;
  assert.equal(extractOgDescription(html), "R&B Page · it's here");
});

test('extractOgDescription: no og:description tag -> null', () => {
  const html = `<html><head><meta property="og:title" content="Title"></head></html>`;
  assert.equal(extractOgDescription(html), null);
});

test('extractOgDescription: non-string input -> null', () => {
  assert.equal(extractOgDescription(null), null);
  assert.equal(extractOgDescription(undefined), null);
});

// --- fetchExactLikes (injected fetchImpl, no real network) ---

test('fetchExactLikes: ok 200 with likes-only og:description -> { likes, followers:null, source:og_likes, raw }', async () => {
  const desc = 'Elias Thorne. 13,659 likes · 412 talking about this.';
  const fetchImpl = makeFetch({ ok: true, status: 200, html: ogHtml(desc) });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.deepEqual(result, { likes: 13659, followers: null, source: 'og_likes', image: null, raw: desc });
});

// A6: when the og card exposes a REAL follower count, prefer it and label it
// 'og_followers' (the caller maps that to provenance `exact`).
test('fetchExactLikes: ok 200 with a followers clause -> { followers, source:og_followers }', async () => {
  const desc = 'Elias Thorne. 13,659 likes · 13,910 followers.';
  const fetchImpl = makeFetch({ ok: true, status: 200, html: ogHtml(desc) });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.deepEqual(result, { followers: 13910, likes: 13659, source: 'og_followers', image: null, raw: desc });
});

// og:image is the reliable Facebook avatar source (the DOM header-image scan
// misses on creator profiles). It must be extracted + threaded through.
test('extractOgImage: parses og:image (both attribute orders); null when absent', () => {
  assert.equal(
    extractOgImage('<meta property="og:image" content="https://scontent.xx.fbcdn.net/pic.jpg">'),
    'https://scontent.xx.fbcdn.net/pic.jpg',
  );
  assert.equal(
    extractOgImage('<meta content="https://scontent.xx.fbcdn.net/p2.jpg" property="og:image">'),
    'https://scontent.xx.fbcdn.net/p2.jpg',
  );
  assert.equal(extractOgImage('<html><head></head></html>'), null);
  assert.equal(extractOgImage('<meta property="og:image" content="not-a-url">'), null);
  // Reject Facebook static UI assets (generic logo, not a profile photo).
  assert.equal(extractOgImage('<meta property="og:image" content="https://static.xx.fbcdn.net/rsrc.php/ym/r/4qCdXhjJI4e.webp">'), null);
});

test('fetchExactLikes: surfaces og:image as `image` alongside the follower count', async () => {
  const desc = 'Elias Thorne. 13,659 likes · 13,910 followers.';
  const html = `<!doctype html><html><head>`
    + `<meta property="og:image" content="https://scontent.xx.fbcdn.net/avatar.jpg">`
    + `<meta property="og:description" content="${desc}">`
    + `</head><body></body></html>`;
  const fetchImpl = makeFetch({ ok: true, status: 200, html });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.equal(result.image, 'https://scontent.xx.fbcdn.net/avatar.jpg');
  assert.equal(result.followers, 13910);
});

test('fetchExactLikes: "people follow this" follower clause -> og_followers', async () => {
  const desc = '13,659 likes, 412 talking about this, 13,910 people follow this.';
  const fetchImpl = makeFetch({ ok: true, status: 200, html: ogHtml(desc) });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.equal(result.source, 'og_followers');
  assert.equal(result.followers, 13910);
});

test('fetchExactLikes: non-200 response -> null', async () => {
  const fetchImpl = makeFetch({ ok: false, status: 404, html: ogHtml('13,659 likes') });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.equal(result, null);
});

test('fetchExactLikes: 200 but no og:description tag -> null', async () => {
  const fetchImpl = makeFetch({ ok: true, status: 200, html: '<html><head></head><body>no og card</body></html>' });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.equal(result, null);
});

test('fetchExactLikes: 200 with og:description but no parseable like count -> null', async () => {
  const fetchImpl = makeFetch({ ok: true, status: 200, html: ogHtml('A page with no metrics.') });
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.equal(result, null);
});

test('fetchExactLikes: pre-aborted signal -> null WITHOUT calling fetch', async () => {
  let called = false;
  const fetchImpl = makeFetch({ ok: true, status: 200, html: ogHtml('13,659 likes'), onCall: () => { called = true; } });
  const signal = { aborted: true };
  const result = await fetchExactLikes('eliasthornemusic', { signal, fetchImpl });
  assert.equal(result, null);
  assert.equal(called, false, 'fetchImpl must not be invoked when signal is already aborted');
});

test('fetchExactLikes: invalid pageId -> null without calling fetch', async () => {
  let called = false;
  const fetchImpl = makeFetch({ onCall: () => { called = true; } });
  assert.equal(await fetchExactLikes('', { fetchImpl }), null);
  assert.equal(await fetchExactLikes(null, { fetchImpl }), null);
  assert.equal(called, false);
});

test('fetchExactLikes: a throwing/rejecting fetch degrades to null (never throws)', async () => {
  const fetchImpl = async () => { throw new Error('network down'); };
  const result = await fetchExactLikes('eliasthornemusic', { fetchImpl });
  assert.equal(result, null);
});

test('fetchExactLikes: in-flight abort via a real AbortSignal -> null (never throws)', async () => {
  // Exercises the addEventListener/timeoutController combine path + AbortError
  // catch branch that the pre-aborted case short-circuits before reaching.
  const ctrl = new AbortController();
  const fetchImpl = async (_url, opts) => {
    return new Promise((_resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      // Register the listener FIRST, then trigger the abort, so the event is
      // observed. (Registering after abort() would miss the already-fired event
      // and hang until the implementation's internal timeout.) Also handle the
      // already-aborted race defensively.
      if (opts.signal.aborted) { onAbort(); return; }
      opts.signal.addEventListener('abort', onAbort, { once: true });
      ctrl.abort();
    });
  };
  const result = await fetchExactLikes('eliasthornemusic', { signal: ctrl.signal, fetchImpl });
  assert.equal(result, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// FB-4 (1.0.2 register): a caller cancellation and this module's own
// OG_FETCH_TIMEOUT_MS (8s) firing both surface as AbortError from fetch, but
// they used to be logged identically at `info` ("fetch aborted") — silently
// folding a genuine, diagnosable failure (an otherwise-reachable page whose
// 0.5-5MB og:description body didn't finish downloading inside 8s, silently
// degrading the caller to the rounded DOM value) into the routine-cancellation
// log line. The fix tracks which controller actually fired and logs the
// internal-timeout case at `warn`, while a real caller cancellation stays at
// `info`.
// ─────────────────────────────────────────────────────────────────────────────
function withSpiedLogger(fn) {
  const warnCalls = [];
  const infoCalls = [];
  const origWarn = logger.warn;
  const origInfo = logger.info;
  logger.warn = (msg) => warnCalls.push(msg);
  logger.info = (msg) => infoCalls.push(msg);
  return Promise.resolve()
    .then(() => fn({ warnCalls, infoCalls }))
    .finally(() => {
      logger.warn = origWarn;
      logger.info = origInfo;
    });
}

test('FB-4: internal OG_FETCH_TIMEOUT_MS firing logs a WARN (diagnosable), not just info', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withSpiedLogger(async ({ warnCalls, infoCalls }) => {
    // Never settles on its own; only resolves/rejects when the internal
    // AbortController (driven by OG_FETCH_TIMEOUT_MS) aborts it.
    const fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    });
    const pending = fetchExactLikes('eliasthornemusic', { fetchImpl });
    t.mock.timers.tick(8000); // fires OG_FETCH_TIMEOUT_MS — no caller signal involved
    const result = await pending;

    assert.equal(result, null);
    assert.ok(
      warnCalls.some((m) => /timed out/i.test(m)),
      `expected a WARN mentioning the timeout; got warns=${JSON.stringify(warnCalls)}`,
    );
    assert.ok(
      !infoCalls.some((m) => /aborted/i.test(m)),
      `internal timeout must not also log the ambiguous "aborted" info line; got infos=${JSON.stringify(infoCalls)}`,
    );
  });
});

test('FB-4: a real caller cancellation still logs at info, not warn (unchanged)', async () => {
  await withSpiedLogger(async ({ warnCalls, infoCalls }) => {
    const ctrl = new AbortController();
    const fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (opts.signal.aborted) { onAbort(); return; }
      opts.signal.addEventListener('abort', onAbort, { once: true });
      ctrl.abort();
    });
    const result = await fetchExactLikes('eliasthornemusic', { signal: ctrl.signal, fetchImpl });

    assert.equal(result, null);
    assert.ok(
      infoCalls.some((m) => /caller cancellation/i.test(m)),
      `expected an info log naming the caller cancellation; got infos=${JSON.stringify(infoCalls)}`,
    );
    assert.ok(
      !warnCalls.some((m) => /timed out/i.test(m)),
      `a real caller cancellation must never log the internal-timeout warn; got warns=${JSON.stringify(warnCalls)}`,
    );
  });
});
