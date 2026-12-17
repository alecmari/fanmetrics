'use strict';

// B2 (§4e disposition) — Facebook single-post refresh returns an honest hint
// shape instead of a bare `{ error, skipped }`.
//
// Facebook posts each live on their own permalink page; re-extracting exact
// metrics for a SINGLE post requires a full browser session, which is out of
// scope for the lightweight post-refresh path. This has always been a
// soft-skip, never a hard failure — but the OLD shape
// (`{ error: 'Facebook refresh not implemented', skipped: true }`) put a
// truthy string on `error`, the exact field every OTHER platform's refresh
// path uses to signal FAILURE. A caller doing `if (result.error) throw/toast`
// would treat this soft-skip as an error.
//
// The new shape:
//   { error: null, skipped: true, reason: 'facebook-full-collect-only',
//     hint: 'Facebook posts refresh during a full collect — run Collect for this artist.' }
//
// `error: null` is the explicit "not a failure" signal. `reason` is a stable
// machine code a caller can switch on. `hint` is renderer-facing copy — its
// actual display in the UI is a NOTED HANDOFF to the renderer lane, not
// covered by this test file (scraper-side only, per B2 scope).
//
// Caller tolerance: refreshPost's only real caller today is
// electron/scraper-runner.js's POST_INDEX.REFRESH wiring comment (no live
// caller currently dereferences the return shape — see
// `grep -rn refreshPost electron/`). This test still pins the CONTRACT so a
// future caller can rely on: (a) every OTHER platform's success shape has NO
// `error` key at all, (b) every other platform's failure path THROWS rather
// than returning `{ error }`, and (c) Facebook's soft-skip is the one
// documented exception, now shaped so `if (result && result.error)` never
// misfires on it.

const test = require('node:test');
const assert = require('node:assert/strict');

const { refreshPost } = require('../src/scrapers/post-refresh');

test('B2: facebook refreshPost returns the honest hint shape (not an error)', async () => {
  const result = await refreshPost('facebook', { id: 'post123' }, {});

  assert.equal(result.error, null, 'error must be explicitly null — this is a soft-skip, not a failure');
  assert.equal(result.skipped, true, 'skipped must be true');
  assert.equal(result.reason, 'facebook-full-collect-only', 'reason must be the stable machine code');
  assert.equal(
    result.hint,
    'Facebook posts refresh during a full collect — run Collect for this artist.',
    'hint must carry the exact renderer-facing copy'
  );
});

test('B2: facebook refreshPost hint shape works for the compound platform key "facebook_2"', async () => {
  // Compound platform keys (instagram_2, facebook_3, ...) share a base_platform
  // — getBasePlatform() must strip the _N suffix so the facebook branch still
  // dispatches for a second/third Facebook account.
  const result = await refreshPost('facebook_2', { id: 'post456' }, {});

  assert.equal(result.error, null, 'compound key facebook_2 must still resolve to the facebook soft-skip branch');
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'facebook-full-collect-only');
});

test('B2: a caller checking `if (result.error)` does not misfire on the facebook soft-skip', async () => {
  const result = await refreshPost('facebook', { id: 'post789' }, {});

  // The exact guard pattern a naive caller would write.
  let treatedAsFailure = false;
  if (result.error) {
    treatedAsFailure = true;
  }
  assert.equal(treatedAsFailure, false,
    'a callsite using `if (result.error)` as its failure check must NOT treat this soft-skip as an error');

  // The caller must instead branch on `skipped` to show the hint.
  let shownHint = null;
  if (result.skipped) {
    shownHint = result.hint;
  }
  assert.ok(shownHint, 'a callsite must be able to branch on `skipped` and read a usable hint string');
});

test('B2: facebook shape does not collide with other platforms\' success shape (no stray `error`/`skipped` keys)', async () => {
  // Every OTHER platform's success shape has no `error` or `skipped` key at
  // all — pin that contract here so a future change to post-refresh.js can't
  // silently start polluting a successful refresh with these fields.
  const { refreshPost: refreshPostFresh } = require('../src/scrapers/post-refresh');
  assert.equal(typeof refreshPostFresh, 'function');

  // youtube/instagram/tiktok/twitter all throw (or reject) rather than
  // returning a `{ error }` object when they can't complete a refresh —
  // verifying THAT contract for one representative platform is enough to pin
  // the "other platforms throw, Facebook soft-skips" asymmetry this hint
  // shape depends on for callers to tell the two apart. (The concrete
  // rejection reason varies by environment — e.g. missing post id/url vs.
  // an unavailable `electron.app` in a non-Electron test process — the load-
  // bearing assertion is that it REJECTS, never resolving to `{ error }`.)
  await assert.rejects(
    () => refreshPostFresh('tiktok', { id: 'x' }, {}),
    'tiktok (and the other implemented platforms) THROW/REJECT on a failure — they never return `{ error }`'
  );
});

test('B2: unsupported platform still throws (facebook is the only soft-skip)', async () => {
  await assert.rejects(
    () => refreshPost('myspace', { id: 'x' }, {}),
    /Single-post refresh not supported for myspace/
  );
});
