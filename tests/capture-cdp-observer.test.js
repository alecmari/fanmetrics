'use strict';

// Capture Window (3.6) — cdp-observer tests with a fake webContents.debugger.
// Verifies: passive-only command surface (Network.enable + getResponseBody),
// URL filtering through the shaper matcher, postData forwarding, non-2xx and
// non-JSON skipping, clean detach.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCdpObserver } = require('../electron/capture/cdp-observer');

function makeFakeDbg() {
  const sent = [];
  const handlers = {};
  const bodies = new Map(); // requestId → { body, base64Encoded }
  return {
    sent,
    bodies,
    attach(version) { sent.push(['attach', version]); },
    detach() { sent.push(['detach']); },
    on(eventName, fn) { handlers[eventName] = fn; },
    emit(method, params) { if (handlers.message) handlers.message({}, method, params); },
    emitDetach() { if (handlers.detach) handlers.detach(); },
    sendCommand(cmd, params) {
      sent.push([cmd, params]);
      if (cmd === 'Network.getResponseBody') {
        const b = bodies.get(params.requestId);
        return b ? Promise.resolve(b) : Promise.reject(new Error('No data'));
      }
      return Promise.resolve({});
    },
  };
}

function tick() { return new Promise((r) => setImmediate(r)); }

test('observer: matched 200 JSON response is decoded and delivered with postData', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({
    dbg,
    matches: (url) => (url.includes('/report/') ? 'report' : null),
    onEvent: (e) => events.push(e),
  });
  await obs.attach();
  assert.deepEqual(dbg.sent[0], ['attach', '1.3'], 'protocol 1.3');
  assert.equal(dbg.sent[1][0], 'Network.enable');

  dbg.bodies.set('req-1', { body: JSON.stringify({ trackStreamsInfo: { totalCount: 9 } }), base64Encoded: false });
  dbg.emit('Network.requestWillBeSent', {
    requestId: 'req-1',
    request: { url: 'https://reporting.artists.amazon.com/V1/web/report/-', method: 'POST', postData: '{"artistAsin":"B0X"}' },
  });
  dbg.emit('Network.responseReceived', { requestId: 'req-1', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'req-1' });
  await tick();

  assert.equal(events.length, 1);
  assert.equal(events[0].method, 'POST');
  assert.equal(events[0].postData, '{"artistAsin":"B0X"}');
  assert.equal(events[0].json.trackStreamsInfo.totalCount, 9);
});

test('observer: base64 bodies are decoded before JSON.parse', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({ dbg, matches: () => 'x', onEvent: (e) => events.push(e) });
  await obs.attach();
  dbg.bodies.set('r', { body: Buffer.from('{"a":1}', 'utf8').toString('base64'), base64Encoded: true });
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://x/y', method: 'GET' } });
  dbg.emit('Network.responseReceived', { requestId: 'r', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r' });
  await tick();
  assert.equal(events[0].json.a, 1);
});

test('observer: unmatched URLs are never tracked or fetched', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({ dbg, matches: () => null, onEvent: (e) => events.push(e) });
  await obs.attach();
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://tracker.ads/x', method: 'GET' } });
  dbg.emit('Network.responseReceived', { requestId: 'r', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r' });
  await tick();
  assert.equal(events.length, 0);
  assert.ok(!dbg.sent.some(([cmd]) => cmd === 'Network.getResponseBody'), 'no body fetch for unmatched URL');
});

test('observer: non-2xx responses are skipped (no body fetch)', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({ dbg, matches: () => 'x', onEvent: (e) => events.push(e) });
  await obs.attach();
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://x/y', method: 'GET' } });
  dbg.emit('Network.responseReceived', { requestId: 'r', response: { status: 401 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r' });
  await tick();
  assert.equal(events.length, 0);
  assert.ok(!dbg.sent.some(([cmd]) => cmd === 'Network.getResponseBody'));
});

test('observer: non-JSON bodies are silently ignored', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({ dbg, matches: () => 'x', onEvent: (e) => events.push(e) });
  await obs.attach();
  dbg.bodies.set('r', { body: '<html>login</html>', base64Encoded: false });
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://x/y', method: 'GET' } });
  dbg.emit('Network.responseReceived', { requestId: 'r', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r' });
  await tick();
  assert.equal(events.length, 0);
});

test('observer: PASSIVE surface — only Network.enable + getResponseBody are ever sent', async () => {
  const dbg = makeFakeDbg();
  const obs = createCdpObserver({ dbg, matches: () => 'x', onEvent: () => {} });
  await obs.attach();
  dbg.bodies.set('r', { body: '{}', base64Encoded: false });
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://x/y', method: 'GET' } });
  dbg.emit('Network.responseReceived', { requestId: 'r', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r' });
  await tick();
  const cmds = new Set(dbg.sent.filter(([c]) => typeof c === 'string' && c.includes('.')).map(([c]) => c));
  assert.deepEqual([...cmds].sort(), ['Network.enable', 'Network.getResponseBody'],
    'no app-initiated fetches, no Page/Runtime/Input commands');
});

test('observer: detach clears tracking; double attach is a no-op', async () => {
  const dbg = makeFakeDbg();
  const obs = createCdpObserver({ dbg, matches: () => 'x', onEvent: () => {} });
  await obs.attach();
  await obs.attach(); // no-op
  assert.equal(dbg.sent.filter(([c]) => c === 'attach').length, 1);
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://x/y', method: 'GET' } });
  assert.equal(obs.trackedCount, 1);
  obs.detach();
  assert.equal(obs.trackedCount, 0);
  assert.equal(obs.attached, false);
  assert.ok(dbg.sent.some(([c]) => c === 'detach'));
});

test('observer: onUnmatched diagnostic fires for unclaimed URLs, never for claimed ones, and stays passive', async () => {
  const dbg = makeFakeDbg();
  const unmatched = [];
  const obs = createCdpObserver({
    dbg,
    matches: (url) => (url.includes('/claimed') ? 'x' : null),
    onEvent: () => {},
    onUnmatched: (url, method) => unmatched.push(`${method} ${url}`),
  });
  await obs.attach();
  dbg.emit('Network.requestWillBeSent', { requestId: 'a', request: { url: 'https://x/claimed', method: 'GET' } });
  dbg.emit('Network.requestWillBeSent', { requestId: 'b', request: { url: 'https://x/other-api', method: 'POST' } });
  await tick();
  assert.deepEqual(unmatched, ['POST https://x/other-api'], 'only the unclaimed URL is reported');
  assert.equal(obs.trackedCount, 1, 'unmatched request is NOT tracked');
  // Passivity: no getResponseBody for the unmatched request (nothing finished yet).
  const cmds = dbg.sent.filter(([c]) => c === 'Network.getResponseBody');
  assert.equal(cmds.length, 0, 'no body fetch for unmatched URLs');
});

test('observer: a throwing onUnmatched hook never breaks observation', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({
    dbg,
    matches: (url) => (url.includes('/claimed') ? 'x' : null),
    onEvent: (e) => events.push(e),
    onUnmatched: () => { throw new Error('diagnostic boom'); },
  });
  await obs.attach();
  dbg.bodies.set('r', { body: '{"ok":1}', base64Encoded: false });
  dbg.emit('Network.requestWillBeSent', { requestId: 'z', request: { url: 'https://x/noise', method: 'GET' } });
  dbg.emit('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://x/claimed', method: 'GET' } });
  dbg.emit('Network.responseReceived', { requestId: 'r', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r' });
  await tick();
  assert.equal(events.length, 1, 'claimed event still delivered despite the throwing hook');
});
