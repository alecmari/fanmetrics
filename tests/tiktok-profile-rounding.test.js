// Unit tests for the TikTok profile rounding-source labels — Bug 6.1.
//
// The scraper builds the followers integer from one of several JSON shapes
// (rehydration, SIGI_STATE, /api/user/detail). When the exact `followerCount`
// field is present the value is authoritative; when only the legacy `fans`
// field is available the value may be rounded (e.g. 88_100 instead of 88_143)
// and must be flagged so the UI does not surface a rounded number as exact.

const { test } = require('node:test');
const assert = require('node:assert');

const Module = require('module');
const origResolve = Module._resolve_filename || Module._resolveFilename;
// Stub the playwright + electron deps the file pulls in transitively so the
// import does not require a live browser context. We only exercise the pure
// _buildProfileResult helper which is internal but reachable by re-importing
// the file via a private hook.
const path = require('path');
const profileModulePath = path.resolve(__dirname, '..', 'src', 'scrapers', 'tiktok-profile.js');

// We deliberately reach into the module's internals by requiring the file and
// snapping the helper off via Function constructors. The cleaner path would
// be to export it, but the project policy is to keep helpers private. Exposing
// just the helper for tests via a non-enumerable __test escape hatch matches
// how scraper-runner.js already does it (see __test export there).

// Use a getter that loads the source once and yields the parsed helper.
function loadBuildProfileResult() {
  const fs = require('fs');
  const src = fs.readFileSync(profileModulePath, 'utf8');
  // The helper sits between `function _buildProfileResult` and the next
  // top-level function declaration. Extract it as a standalone CommonJS module
  // body so the test does not have to load all of tiktok-client/electron.
  const start = src.indexOf('function _buildProfileResult');
  assert.ok(start >= 0, 'expected to find _buildProfileResult declaration');
  // Find the matching closing brace by scanning for balanced braces.
  let depth = 0;
  let i = src.indexOf('{', start);
  const declStart = start;
  for (; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        const declEnd = i + 1;
        const body = src.slice(declStart, declEnd);
        // eslint-disable-next-line no-new-func
        const factory = new Function(`${body}; return _buildProfileResult;`);
        return factory();
      }
    }
  }
  throw new Error('_buildProfileResult: unbalanced braces in source');
}

const _buildProfileResult = loadBuildProfileResult();

test('exact followerCount produces followers_source=exact and no displayed field', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 88143, fans: 88100, followingCount: 5, videoCount: 10 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, 88143);
  assert.equal(result.followers_source, 'exact');
  assert.equal(result.followers_displayed, undefined);
  assert.equal(result.following, 5);
  assert.equal(result.totalPosts, 10);
});

test('statsV2.followerCount (exact string) is preferred over a rounded stats.followerCount', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  // TikTok rounds the numeric stats.followerCount to 88_000 but statsV2 carries
  // the exact integer as a string — prefer it and label exact.
  const stats = { followerCount: 88000, fans: 88000, followingCount: 5, videoCount: 10 };
  const statsV2 = { followerCount: '88143', followingCount: '5', videoCount: '10' };
  const result = _buildProfileResult(user, stats, statsV2);
  assert.equal(result.followers, 88143);
  assert.equal(result.followers_source, 'exact');
  assert.equal(result.followers_displayed, undefined);
});

test('a statsV2 value that is ALSO rounded to the thousand stays labeled rounded', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 88000, fans: 88000 };
  const statsV2 = { followerCount: '88000' };
  const result = _buildProfileResult(user, stats, statsV2);
  assert.equal(result.followers, 88000);
  assert.equal(result.followers_source, 'rounded');
  assert.equal(result.followers_displayed, 88000);
});

test('fallback to fans when followerCount is missing produces followers_source=rounded + displayed', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { fans: 88100, followingCount: 5, videoCount: 10 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, 88100);
  assert.equal(result.followers_source, 'rounded');
  assert.equal(result.followers_displayed, 88100);
});

test('user-level followerCount is preferred over stats.fans', () => {
  // Some SIGI_STATE responses have stats={} and the user object carries the
  // exact integer. Make sure we don't slide into the rounded branch in that
  // case.
  const user = { secUid: 'sec-1', id: 'u-1', followerCount: 88143 };
  const stats = { fans: 88100, followingCount: 5, videoCount: 10 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, 88143);
  assert.equal(result.followers_source, 'exact');
  assert.equal(result.followers_displayed, undefined);
});

test('missing both fields yields null with followers_source=unknown (honesty invariant)', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followingCount: 5, videoCount: 10 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, null);
  assert.equal(result.followers_source, 'unknown');
  assert.equal(result.followers_displayed, undefined);
});

test('missing secUid still returns null (existing contract preserved)', () => {
  const result = _buildProfileResult({ id: 'u-1' }, { followerCount: 100 });
  assert.equal(result, null);
});

test('non-finite followerCount is ignored, not coerced to 0', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 'not a number', fans: 88100 };
  const result = _buildProfileResult(user, stats);
  // Should fall through to the rounded `fans` field, not silently produce 0
  // (which would have been the old `Number(x) || 0` behaviour).
  assert.equal(result.followers, 88100);
  assert.equal(result.followers_source, 'rounded');
});

// A5 (3.5): TikTok web rounds large `followerCount` values to the nearest
// thousand (e.g. 88_000 for an 88,143-follower account). Such a value carries
// no sub-thousand precision and must NOT be labelled exact.
test('followerCount rounded to the nearest thousand is labelled rounded, not exact', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 88000, followingCount: 5, videoCount: 10 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, 88000);
  assert.equal(result.followers_source, 'rounded');
  assert.equal(result.followers_displayed, 88000);
});

test('followerCount with genuine sub-thousand precision stays exact', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 88143 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, 88143);
  assert.equal(result.followers_source, 'exact');
  assert.equal(result.followers_displayed, undefined);
});

test('small followerCount divisible by 1000 below the 10k threshold stays exact', () => {
  // A 5,000-follower account where the real count happens to be exactly 5000
  // is plausible and we should not punish it; the heuristic only kicks in at
  // >= 10_000 where thousand-rounding is what TikTok actually does.
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 5000 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers, 5000);
  assert.equal(result.followers_source, 'exact');
});

test('rounded followerCount that ALSO has a fans value still reports rounded', () => {
  const user = { secUid: 'sec-1', id: 'u-1' };
  const stats = { followerCount: 120000, fans: 119000 };
  const result = _buildProfileResult(user, stats);
  assert.equal(result.followers_source, 'rounded');
  assert.equal(result.followers, 120000);
  assert.equal(result.followers_displayed, 120000);
});
