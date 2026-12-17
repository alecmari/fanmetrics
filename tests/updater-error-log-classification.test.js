'use strict';
// Perf 3.6a — pins the classifier that keeps the expected-404 update-check
// outcome (app already current, or the private/unconfigured releases feed
// 404s) OUT of the error-level log as a header/cookie dump, while a
// genuinely unexpected updater error still logs in full at error level.
//
// electron-updater's HttpError (builder-util-runtime/out/httpExecutor.js)
// bakes the full response headers into `.message`/`.stack` for every http
// error, and for a 404 specifically appends a fixed "double check your
// authentication token" line. That fingerprint is what
// updaterLogic.isNoUpdateFeed404 / classifyUpdaterError key off of — see
// electron/updater-logic.js and the wiring in electron/main.js's
// setupAutoUpdater (the `autoUpdater.logger` wrapper) and the
// `autoUpdater.on('error', ...)` handler, both of which call this same
// kernel so neither electron-updater's own internal error listener nor ours
// can re-introduce the dump.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  isNoUpdateFeed404,
  classifyUpdaterError,
  sanitizeUpdaterErrorMessage,
  NO_UPDATE_FEED_QUIET_MESSAGE,
  NO_UPDATE_FEED_404_FINGERPRINT,
  createUpdaterEntryPoints,
} = require('../electron/updater-logic');

// A realistic HttpError as builder-util-runtime's httpExecutor.js actually
// constructs it for a 404 from the releases feed (see createHttpError +
// the response.statusCode === 404 branch): statusCode/code set, and the
// message carries the full "Headers: {...}" dump plus the auth-token line.
function makeHttpError404({ withStructuredFields = true } = {}) {
  const message =
    '404 Not Found\n' +
    '"method: GET url: https://api.github.com/repos/owner/repo/releases/latest\\n\\nPlease double check that your authentication token is correct. Due to security reasons, actual status maybe not reported, but 404.\\n"\n' +
    'Headers: {"content-type":"application/json","set-cookie":["_gh_sess=abc123; Path=/; HttpOnly; Secure"],"x-ratelimit-remaining":"59"}';
  const err = new Error(message);
  err.name = 'HttpError';
  if (withStructuredFields) {
    err.statusCode = 404;
    err.code = 'HTTP_ERROR_404';
  }
  return err;
}

function makeUnexpectedError() {
  return new Error('getaddrinfo ENOTFOUND api.github.com');
}

// ── isNoUpdateFeed404 — 404-shaped error → quiet path ───────────────────────

test('404-shaped HttpError with structured statusCode/code classifies as quiet', () => {
  assert.equal(isNoUpdateFeed404(makeHttpError404()), true);
});

test('404 classification also works from statusCode/code alone (no message needed)', () => {
  assert.equal(isNoUpdateFeed404({ statusCode: 404 }), true);
  assert.equal(isNoUpdateFeed404({ code: 'HTTP_ERROR_404' }), true);
});

test('404 classification falls back to the fingerprint text once the Error has been flattened to a plain log string', () => {
  // This is the shape electron-updater's own internal `AppUpdater` constructor
  // listener produces: `this._logger.error(`Error: ${error.stack || error.message}`)`
  // — by the time our logger wrapper sees it, it is a string, not an Error.
  const flattened = `Error: ${makeHttpError404().stack}`;
  assert.equal(isNoUpdateFeed404(flattened), true);
});

test('the fingerprint constant is present in a realistic 404 message', () => {
  assert.ok(makeHttpError404().message.includes(NO_UPDATE_FEED_404_FINGERPRINT));
});

test('null/undefined input classifies as not-404 rather than throwing', () => {
  assert.equal(isNoUpdateFeed404(null), false);
  assert.equal(isNoUpdateFeed404(undefined), false);
});

// ── isNoUpdateFeed404 — other errors → error path ───────────────────────────

test('a network error with no 404 shape does NOT classify as the quiet case', () => {
  assert.equal(isNoUpdateFeed404(makeUnexpectedError()), false);
});

test('a 500-class HttpError does NOT classify as the quiet case', () => {
  const err = new Error('500 Internal Server Error\nHeaders: {}');
  err.statusCode = 500;
  err.code = 'HTTP_ERROR_500';
  assert.equal(isNoUpdateFeed404(err), false);
});

test('a plain string with no fingerprint does NOT classify as the quiet case', () => {
  assert.equal(isNoUpdateFeed404('some unrelated error text'), false);
});

// ── classifyUpdaterError — the seam both call sites use ─────────────────────

test('classifyUpdaterError: 404-shaped error → quiet info line, no header/cookie text', () => {
  const classified = classifyUpdaterError(makeHttpError404());
  assert.equal(classified.quiet, true);
  assert.equal(classified.level, 'info');
  assert.equal(classified.message, NO_UPDATE_FEED_QUIET_MESSAGE);
  // The whole point: none of the response headers/cookies/set-cookie leak
  // into the message that actually gets logged.
  assert.ok(!classified.message.includes('set-cookie'));
  assert.ok(!classified.message.includes('Headers:'));
});

test('classifyUpdaterError: unexpected error → error level, full detail preserved', () => {
  const err = makeUnexpectedError();
  const classified = classifyUpdaterError(err);
  assert.equal(classified.quiet, false);
  assert.equal(classified.level, 'error');
  assert.ok(classified.message.includes('ENOTFOUND'));
});

test('classifyUpdaterError: unexpected error message still surfaces via .message when present', () => {
  const err = new Error('disk full while writing update cache');
  const classified = classifyUpdaterError(err);
  assert.equal(classified.quiet, false);
  assert.ok(classified.message.includes('disk full while writing update cache'));
});

// ── live-qa bug 1+2 (packaged-build follow-up to perf 3.6a) ─────────────────
//
// Live-qa on the packaged build found the 404-quieting incomplete in two ways:
//
//  BUG 1: checkNow's own `.catch()` (electron/updater-logic.js, the promise
//         chain built in `checkNow`) is a THIRD log site that reaches the raw
//         Error directly — it was never routed through classifyUpdaterError,
//         so every packaged launch still wrote the full header/cookie dump to
//         main.log from this call site, even though the `autoUpdater.logger`
//         wrapper and the `autoUpdater.on('error', ...)` handler in main.js
//         were already classified by perf 3.6a.
//
//  BUG 2: the quiet line printed TWICE per check — once from
//         electron-updater's own internal AppUpdater constructor listener
//         (`this.on('error', (error) => this._logger.error(...))`, which
//         routes through the `autoUpdater.logger` wrapper), and once more
//         from main.js's own explicit `autoUpdater.on('error', ...)` handler,
//         because checkForUpdates() synchronously emits 'error' (firing BOTH
//         listeners) before rethrowing to checkNow's `.catch()` — see
//         node_modules/electron-updater/out/AppUpdater.js checkForUpdates().
//
// The fix makes the `autoUpdater.logger` wrapper the SOLE emitter of the
// quiet line: it fires first (electron-updater's own internal listener runs
// before main.js's explicit one), so both the explicit `on('error')` handler
// and checkNow's `.catch()` here now skip logging on the quiet path entirely
// — they rely on the wrapper having already said it. Neither one dedupes real
// (non-404) errors: those still log at every site they logged at before this
// fix, checked below.

function makeHttpError404Full() {
  const err = new Error(
    '404 Not Found\n' +
    '"method: GET url: https://api.github.com/repos/owner/repo/releases/latest\\n\\n' +
    'Please double check that your authentication token is correct. Due to security ' +
    'reasons, actual status maybe not reported, but 404.\\n"\n' +
    'Headers: {"content-type":"application/json",' +
    '"set-cookie":["_gh_sess=abc123; Path=/; HttpOnly; Secure","_octo=xyz789; Path=/"],' +
    '"x-ratelimit-remaining":"59"}'
  );
  err.name = 'HttpError';
  err.statusCode = 404;
  err.code = 'HTTP_ERROR_404';
  return err;
}

function loggingHarness() {
  const logs = [];
  const log = {
    info:  (...a) => logs.push(['info', a.join(' ')]),
    warn:  (...a) => logs.push(['warn', a.join(' ')]),
    error: (...a) => logs.push(['error', a.join(' ')]),
  };
  return { logs, log };
}

test('bug 1 — checkNow (electron/updater-logic.js ~:343) never lets a 404 HttpError\'s header/cookie dump reach the logger', async () => {
  const { logs, log } = loggingHarness();
  const autoUpdater = { checkForUpdates: () => Promise.reject(makeHttpError404Full()) };
  const entry = createUpdaterEntryPoints({ autoUpdater, env: {}, log, onWarn: () => {} });

  const res = await entry.checkNow({ mode: 'signed-auto' });

  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.checked, true);
  assert.strictEqual(res.code, 'UPDATE_CHECK_FAILED');

  const allLogText = logs.map((l) => l[1]).join('\n');
  for (const forbidden of ['set-cookie', '_gh_sess', '_octo', 'Headers:']) {
    assert.ok(!allLogText.includes(forbidden),
      `checkNow's logger must never see "${forbidden}" from a 404 HttpError — got: ${JSON.stringify(logs)}`);
  }
  // checkNow itself must not log the quiet path — that responsibility belongs
  // solely to the `autoUpdater.logger` wrapper in main.js (electron-updater's
  // own internal listener fires first and already said it). checkNow logging
  // here too would reintroduce a duplicate quiet line (bug 2).
  assert.deepStrictEqual(logs, [], 'checkNow must stay silent on the quiet (expected-404) path');
});

test('bug 1 — checkNow still logs a genuinely unexpected error in full, unchanged', async () => {
  const { logs, log } = loggingHarness();
  const autoUpdater = { checkForUpdates: () => Promise.reject(new Error('ECONNRESET api.github.com')) };
  const entry = createUpdaterEntryPoints({ autoUpdater, env: {}, log, onWarn: () => {} });

  const res = await entry.checkNow({ mode: 'signed-auto' });

  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'UPDATE_CHECK_FAILED');
  assert.ok(res.message.includes('ECONNRESET'), 'the real reason survives in the returned status');

  const errorLogs = logs.filter((l) => l[0] === 'error');
  assert.strictEqual(errorLogs.length, 1, 'a real error must still reach log.error exactly once from checkNow');
  assert.ok(errorLogs[0][1].includes('Update check failed:'));
  assert.ok(errorLogs[0][1].includes('ECONNRESET'), 'full detail must still be logged for real errors');
});

// bug 2 — exactly-once semantics for the quiet line, simulated end-to-end.
//
// electron/main.js cannot be require()'d directly in a plain-node test (it
// calls into `electron` at module scope), so this simulates its exact wiring
// shape using the SAME exported kernel (classifyUpdaterError) both real call
// sites use, with the same "who logs, who stays silent" contract this fix
// establishes: the `autoUpdater.logger` wrapper is the sole emitter of the
// quiet line; the explicit `on('error')` handler and checkNow both skip it.
function simulateFullUpdaterErrorPath({ error, log }) {
  // Mirrors electron/main.js:561-576 (`autoUpdater.logger = { error: ... }`).
  function loggerWrapperError(...args) {
    const classified = classifyUpdaterError(args.length === 1 ? args[0] : args.join(' '));
    if (classified.quiet) {
      log.info(`[updater] ${classified.message}`);
      return;
    }
    log.error(...args);
  }

  // Mirrors electron-updater's own AppUpdater constructor listener
  // (`this.on('error', (error) => this._logger.error(...))`), which fires
  // FIRST because it is registered in the constructor, before main.js adds
  // its own explicit listener.
  loggerWrapperError(`Error: ${error.stack || error.message}`);

  // Mirrors electron/main.js:638-652 (`autoUpdater.on('error', (err) => ...`),
  // fixed to skip its own quiet-path log now that the wrapper already said it.
  const classified = classifyUpdaterError(error);
  if (!classified.quiet) {
    log.error('Auto-updater error:', error && error.message ? error.message : String(error));
  }
}

test('bug 2 — the quiet line is emitted exactly once across the full simulated wrapper + on(error) + checkNow chain', async () => {
  const { logs, log } = loggingHarness();
  const error404 = makeHttpError404Full();

  // 1) electron-updater's internal listener + main.js's explicit on('error')
  //    handler, exactly as they fire for one failed check (both synchronous,
  //    both before checkForUpdates() rethrows).
  simulateFullUpdaterErrorPath({ error: error404, log });

  // 2) checkNow's own `.catch()`, which receives the SAME rethrown error.
  const autoUpdater = { checkForUpdates: () => Promise.reject(error404) };
  const entry = createUpdaterEntryPoints({ autoUpdater, env: {}, log, onWarn: () => {} });
  await entry.checkNow({ mode: 'signed-auto' });

  const quietLines = logs.filter((l) => l[1].includes(NO_UPDATE_FEED_QUIET_MESSAGE));
  assert.strictEqual(quietLines.length, 1,
    `the quiet 404 line must appear exactly once per check, got: ${JSON.stringify(logs)}`);
  assert.strictEqual(quietLines[0][0], 'info', 'the quiet line logs at info level, not error');

  const allLogText = logs.map((l) => l[1]).join('\n');
  for (const forbidden of ['set-cookie', '_gh_sess', '_octo', 'Headers:']) {
    assert.ok(!allLogText.includes(forbidden), `no log line may ever contain "${forbidden}"`);
  }
});

test('bug 2 — a real (non-404) error still reaches log.error from every site that logged before this fix', async () => {
  const { logs, log } = loggingHarness();
  const realError = new Error('getaddrinfo ENOTFOUND api.github.com');

  simulateFullUpdaterErrorPath({ error: realError, log });

  const autoUpdater = { checkForUpdates: () => Promise.reject(realError) };
  const entry = createUpdaterEntryPoints({ autoUpdater, env: {}, log, onWarn: () => {} });
  await entry.checkNow({ mode: 'signed-auto' });

  const errorLogs = logs.filter((l) => l[0] === 'error');
  // Wrapper (relaying the internal AppUpdater listener) + the explicit
  // on('error') handler + checkNow's own catch — three real-error log calls,
  // none suppressed by the quiet-path dedup. This is the "matching
  // pre-campaign log volume for real errors" the fix must preserve.
  assert.strictEqual(errorLogs.length, 3,
    `a real error must still log from every site, got: ${JSON.stringify(logs)}`);
  for (const [, text] of errorLogs) {
    assert.ok(text.includes('ENOTFOUND'), 'full detail must survive at every real-error log site');
  }
});

// ── static pin: the fix must live in the source, not just in this harness ──
//
// The behavioral tests above simulate main.js's wiring rather than requiring
// main.js (which calls into `electron` at module scope). These static checks
// pin that the actual guard shape landed in both real files, so a future edit
// that reverts the guard — while leaving this test file's simulation
// untouched — still fails the suite.

const MAIN_SRC = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
const UPDATER_LOGIC_SRC = fs.readFileSync(path.join(__dirname, '..', 'electron', 'updater-logic.js'), 'utf8');

test('static: main.js\'s on(\'error\') handler no longer unconditionally logs the quiet line', () => {
  const start = MAIN_SRC.indexOf("autoUpdater.on('error', (err) => {");
  assert.ok(start > -1, 'the on(\'error\') handler must still exist in main.js');
  const end = MAIN_SRC.indexOf('\n  });', start);
  const body = MAIN_SRC.slice(start, end > -1 ? end : start + 1200);
  assert.ok(!/if\s*\(\s*classified\.quiet\s*\)\s*\{\s*log\.info/.test(body),
    'the handler must not have its own quiet-path log.info branch — the wrapper already emitted the quiet line');
  assert.ok(/if\s*\(\s*!classified\.quiet\s*\)/.test(body),
    'the handler must guard its log.error call behind !classified.quiet so the quiet path stays silent here');
});

test('static: updater-logic.js\'s checkNow catch guards its log.error behind classifyUpdaterError', () => {
  const start = UPDATER_LOGIC_SRC.indexOf('.catch((e) => {');
  assert.ok(start > -1, 'checkNow\'s .catch must still exist in updater-logic.js');
  const end = UPDATER_LOGIC_SRC.indexOf('});', start);
  const body = UPDATER_LOGIC_SRC.slice(start, end > -1 ? end : start + 1500);
  assert.ok(/classifyUpdaterError\(e\)/.test(body),
    'checkNow\'s catch must classify the error before deciding whether to log it');
  assert.ok(/if\s*\(\s*!classified\.quiet\s*\)\s*\{\s*log\.error/.test(body),
    'checkNow must only log.error the full detail when the error is NOT the quiet 404 case');
});

// ── D1 (perf 1.5.2 review, privacy) ─────────────────────────────────────────
// updater-logic.js:363 — checkNow's returned `message` field crosses IPC
// unchanged (see triggerUpdateCheck's doc comment in main.js) and, before
// this fix, forwarded the raw HttpError#message verbatim — headers,
// Set-Cookie, and all — to the renderer even though nothing consumes it
// today. classifyUpdaterError's quiet message was already header-free; the
// gap was the non-quiet branch, which returned `detail` untouched.

function makeHeaderDumpHttpError({ statusCode = 500, urlPath = '/repos/owner/repo/releases/latest' } = {}) {
  const message =
    `${statusCode} Internal Server Error\n` +
    `"method: GET url: https://api.github.com${urlPath}"\n` +
    'Headers: {"content-type":"application/json",' +
    '"set-cookie":["_gh_sess=abc123; Path=/; HttpOnly; Secure","_octo=xyz789; Path=/"],' +
    '"x-ratelimit-remaining":"59"}';
  const err = new Error(message);
  err.name = 'HttpError';
  err.statusCode = statusCode;
  err.code = `HTTP_ERROR_${statusCode}`;
  return err;
}

test('sanitizeUpdaterErrorMessage strips everything from the Headers: dump onward', () => {
  const err = makeHeaderDumpHttpError();
  const sanitized = sanitizeUpdaterErrorMessage(err.message);
  assert.ok(!sanitized.includes('Headers:'));
  assert.ok(!sanitized.includes('set-cookie'));
  assert.ok(!sanitized.includes('_gh_sess'));
  assert.ok(!sanitized.includes('_octo'));
});

test('sanitizeUpdaterErrorMessage leaves an ordinary single-line message untouched', () => {
  assert.equal(
    sanitizeUpdaterErrorMessage('getaddrinfo ENOTFOUND api.github.com'),
    'getaddrinfo ENOTFOUND api.github.com'
  );
});

test('D1 — checkNow never returns a header/cookie dump in its message field on the loud (non-404) path', async () => {
  const { log } = loggingHarness();
  const err = makeHeaderDumpHttpError({ statusCode: 500 });
  const autoUpdater = { checkForUpdates: () => Promise.reject(err) };
  const entry = createUpdaterEntryPoints({ autoUpdater, env: {}, log, onWarn: () => {} });

  const res = await entry.checkNow({ mode: 'signed-auto' });

  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.checked, true);
  for (const forbidden of ['set-cookie', '_gh_sess', '_octo', 'Headers:']) {
    assert.ok(!res.message.includes(forbidden),
      `checkNow's IPC-facing message must never contain "${forbidden}", got: ${res.message}`);
  }
});

test('D1 — checkNow returns the classifier\'s own quiet message (no headers) on the quiet 404 path', async () => {
  const { log } = loggingHarness();
  const err = makeHttpError404Full();
  const autoUpdater = { checkForUpdates: () => Promise.reject(err) };
  const entry = createUpdaterEntryPoints({ autoUpdater, env: {}, log, onWarn: () => {} });

  const res = await entry.checkNow({ mode: 'signed-auto' });

  assert.strictEqual(res.message, NO_UPDATE_FEED_QUIET_MESSAGE);
  for (const forbidden of ['set-cookie', '_gh_sess', '_octo', 'Headers:']) {
    assert.ok(!res.message.includes(forbidden));
  }
});

// electron/main.js cannot be require()'d directly in a plain-node test (it
// calls into `electron` at module scope — same constraint as the bug-2
// simulation above), so this mirrors the fixed shape of the autoUpdater
// on('error') handler's sendUpdaterStatus call using the exported kernel
// (classifyUpdaterError + sanitizeUpdaterErrorMessage) that call site now
// uses, and captures the payload the way sendUpdaterStatus would receive it.
function simulateOnErrorSendUpdaterStatusPayload(err) {
  const classified = classifyUpdaterError(err);
  return {
    message: classified.quiet
      ? classified.message
      : sanitizeUpdaterErrorMessage(err && err.message ? err.message : 'Update error'),
  };
}

test('D1 — main.js\'s autoUpdater on(error) sendUpdaterStatus payload never carries a header/cookie dump (loud path)', () => {
  const payload = simulateOnErrorSendUpdaterStatusPayload(makeHeaderDumpHttpError({ statusCode: 500 }));
  for (const forbidden of ['set-cookie', '_gh_sess', '_octo', 'Headers:']) {
    assert.ok(!payload.message.includes(forbidden),
      `sendUpdaterStatus payload must never contain "${forbidden}", got: ${payload.message}`);
  }
});

test('D1 — main.js\'s autoUpdater on(error) sendUpdaterStatus payload is the quiet message on the 404 path', () => {
  const payload = simulateOnErrorSendUpdaterStatusPayload(makeHttpError404Full());
  assert.equal(payload.message, NO_UPDATE_FEED_QUIET_MESSAGE);
});

test('static: main.js\'s autoUpdater on(error) sendUpdaterStatus call is sanitized, not raw err.message', () => {
  const start = MAIN_SRC.indexOf("autoUpdater.on('error', (err) => {");
  assert.ok(start > -1, 'the on(\'error\') handler must still exist in main.js');
  const end = MAIN_SRC.indexOf('\n  });', start);
  const body = MAIN_SRC.slice(start, end > -1 ? end : start + 1600);
  assert.ok(/sendUpdaterStatus\(\s*'error'/.test(body),
    'the handler must still report the error to the renderer via sendUpdaterStatus');
  assert.ok(!/message:\s*err\s*&&\s*err\.message\s*\?\s*err\.message/.test(body),
    'sendUpdaterStatus must not be given raw err.message directly — it must go through the sanitizer/classifier');
  assert.ok(/updaterLogic\.sanitizeUpdaterErrorMessage/.test(body),
    'the non-quiet branch of the sendUpdaterStatus payload must use updaterLogic.sanitizeUpdaterErrorMessage');
});

test('static: updater-logic.js\'s checkNow return uses the classifier/sanitizer for its message, not raw detail', () => {
  const start = UPDATER_LOGIC_SRC.indexOf('.catch((e) => {');
  assert.ok(start > -1, 'checkNow\'s .catch must still exist in updater-logic.js');
  const end = UPDATER_LOGIC_SRC.indexOf('});', start);
  const body = UPDATER_LOGIC_SRC.slice(start, end > -1 ? end : start + 1500);
  assert.ok(/message:\s*classified\.quiet\s*\?\s*classified\.message\s*:\s*sanitizeUpdaterErrorMessage\(detail\)/.test(body),
    'checkNow\'s returned message must be the classifier\'s quiet message or the sanitized detail, never raw detail');
});

// ── D2 (perf 1.5.2 review, logging) ─────────────────────────────────────────
// updater-logic.js:49 — isNoUpdateFeed404 previously treated ANY 404 from
// ANY electron-updater request (feed check, asset download, blockmap
// download) as the expected "app is current or feed is private" outcome,
// because httpExecutor.js's response.statusCode === 404 branch writes the
// exact same fingerprint text and structured statusCode/code for every 404
// it produces. A missing release asset during download would therefore log
// at info with an affirmatively false "app is current" message.

test('D2 — an asset-download 404 (releases/download/....zip URL) does NOT classify as the quiet feed-check case', () => {
  assert.equal(isNoUpdateFeed404(makeAssetDownload404()), false);
});

test('D2 — an asset-download 404 also stays loud once flattened to a plain log string', () => {
  const flattened = `Error: ${makeAssetDownload404().stack}`;
  assert.equal(isNoUpdateFeed404(flattened), false);
});

test('D2 — classifyUpdaterError logs an asset-download 404 at error level, full detail preserved, not quiet', () => {
  const err = makeAssetDownload404();
  const classified = classifyUpdaterError(err);
  assert.equal(classified.quiet, false);
  assert.equal(classified.level, 'error');
  assert.ok(classified.message.includes('404'));
});

test('D2 — a feed-check 404 (releases/latest URL) still classifies as quiet, unaffected by the narrowing', () => {
  assert.equal(isNoUpdateFeed404(makeHttpError404Full()), true);
  assert.equal(classifyUpdaterError(makeHttpError404Full()).quiet, true);
});

function makeAssetDownload404() {
  const err = new Error(
    '404 Not Found\n' +
    '"method: GET url: https://github.com/owner/repo/releases/download/v1.4.0/App-1.4.0-mac.zip\\n\\n' +
    'Please double check that your authentication token is correct. Due to security ' +
    'reasons, actual status maybe not reported, but 404.\\n"\n' +
    'Headers: {"content-type":"application/octet-stream"}'
  );
  err.name = 'HttpError';
  err.statusCode = 404;
  err.code = 'HTTP_ERROR_404';
  return err;
}
