'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSender, setRendererUrl } = require('../electron/shared/validate');

// Helper to build a minimal IPC event mock.
function makeEvent({ url, isMainFrame = true } = {}) {
  return {
    senderFrame: {
      url,
      isMainFrame,
    },
  };
}

// Reset the expected renderer URL before each group of tests so module-level
// state from one test does not bleed into another.

// 1. Non-main frame is rejected even with a valid file:// URL.
test('validateSender rejects non-main frame', () => {
  setRendererUrl(null);
  const event = makeEvent({ url: 'file:///app/renderer/index.html', isMainFrame: false });
  assert.throws(
    () => validateSender(event),
    /non-main frame/
  );
});

// 2. Wrong URL is rejected when _expectedRendererUrl is set.
test('validateSender rejects wrong renderer URL when expected URL is set', () => {
  setRendererUrl('file:///app/renderer/index.html');
  const event = makeEvent({ url: 'file:///other/path/index.html', isMainFrame: true });
  assert.throws(
    () => validateSender(event),
    /unexpected renderer URL/
  );
  setRendererUrl(null); // clean up
});

// 3. Correct URL + main frame passes when expected URL matches.
test('validateSender passes with correct URL and main frame', () => {
  const expectedUrl = 'file:///app/renderer/index.html';
  setRendererUrl(expectedUrl);
  const event = makeEvent({ url: expectedUrl, isMainFrame: true });
  assert.doesNotThrow(() => validateSender(event));
  setRendererUrl(null); // clean up
});

// 4. No senderFrame at all throws.
test('validateSender rejects event with no senderFrame', () => {
  setRendererUrl(null);
  assert.throws(
    () => validateSender({}),
    /non-file origin/
  );
});

// 5. Null event throws.
test('validateSender rejects null event', () => {
  setRendererUrl(null);
  assert.throws(
    () => validateSender(null),
    /non-file origin/
  );
});

// 6. Non-file URL (https) is rejected.
test('validateSender rejects https:// origin', () => {
  setRendererUrl(null);
  const event = makeEvent({ url: 'https://example.com', isMainFrame: true });
  assert.throws(
    () => validateSender(event),
    /non-file origin/
  );
});

// 7. When no expected URL is set, any valid file:// main-frame passes.
test('validateSender passes any file:// main frame when no expected URL is set', () => {
  setRendererUrl(null);
  const event = makeEvent({ url: 'file:///some/path/index.html', isMainFrame: true });
  assert.doesNotThrow(() => validateSender(event));
});

// 8. A sender URL that passes the startsWith('file://') guard but is unparseable
// by `new URL()` must fail CLOSED, not fall through. This guards against the
// fail-open regression where an unparseable sender ("file://%", "file://[") was
// silently accepted instead of being rejected as not-the-trusted-renderer.
test('validateSender rejects malformed file:// sender URLs when expected URL is set', () => {
  setRendererUrl('file:///app/renderer/index.html');
  for (const url of ['file://%', 'file://[']) {
    const event = makeEvent({ url, isMainFrame: true });
    assert.throws(
      () => validateSender(event),
      /unexpected renderer URL/,
      `expected ${url} to be rejected`
    );
  }
  setRendererUrl(null); // clean up
});
