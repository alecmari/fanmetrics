'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Capture rewrite Wave A — PASSIVE WebSocket observer (spec §5).
//
// The lane exists because SubmitHub is a Meteor/DDP app: its real submission
// data never crosses the HTTP surface, it arrives as SockJS frames the page's
// own socket already received. Consuming those frames adds no request; refusing
// to consume them just means capturing less of what already arrived.
//
// These tests pin the POSTURE LAW, not an implementation shape:
//   • `Network.webSocketFrameSent` is a NO-OP — the observer never records what
//     the page sent (outbound frames may carry credentials).
//   • an oversized frame is DROPPED WHOLE and counted — never truncated and
//     parsed, because parsing a truncated JSON stump is silent corruption.
//   • the socket cap and the per-socket frame cap are enforced.
//   • the observer's entire CDP command surface stays `Network.enable` +
//     `Network.getResponseBody`. No Page/Runtime/Input command anywhere.
// Each assertion fails if the corresponding guarantee is reverted.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  createCdpObserver,
  MAX_TRACKED_SOCKETS,
  MAX_FRAME_BYTES,
  MAX_FRAMES_PER_SOCKET,
} = require('../electron/capture/cdp-observer');

const OBSERVER_SRC_PATH = path.join(__dirname, '..', 'electron', 'capture', 'cdp-observer.js');

function makeFakeDbg() {
  const sent = [];
  const handlers = {};
  return {
    sent,
    attach(version) { sent.push(['attach', version]); },
    detach() { sent.push(['detach']); },
    on(eventName, fn) { handlers[eventName] = fn; },
    emit(method, params) { if (handlers.message) handlers.message({}, method, params); },
    sendCommand(cmd, params) { sent.push([cmd, params]); return Promise.resolve({}); },
  };
}

/** Observer wired to a socket matcher that claims sockjs URLs. */
function makeWsObserver(opts = {}) {
  const dbg = makeFakeDbg();
  const frames = [];
  const drops = [];
  const obs = createCdpObserver({
    dbg,
    matches: () => null, // no HTTP matchers — the WS lane must work standalone
    onEvent: () => { throw new Error('HTTP onEvent must not fire in WS tests'); },
    matchesSocket: opts.matchesSocket || ((url) => /sockjs|websocket/i.test(url)),
    onWsFrame: (f) => frames.push(f),
    onWsDrop: (reason, info) => drops.push({ reason, info }),
  });
  return { dbg, obs, frames, drops };
}

function openSocket(dbg, requestId, url = 'wss://www.submithub.com/sockjs/123/abc/websocket') {
  dbg.emit('Network.webSocketCreated', { requestId, url });
}

function receive(dbg, requestId, payloadData) {
  dbg.emit('Network.webSocketFrameReceived', { requestId, response: { payloadData } });
}

// ── The posture law: nothing is ever sent ────────────────────────────────────

test('WS: webSocketFrameSent is an explicit no-op — no frame delivered, no state change', async () => {
  const { dbg, obs, frames, drops } = makeWsObserver();
  await obs.attach();
  openSocket(dbg, 'ws-1');

  const before = obs.getWsStats();
  dbg.emit('Network.webSocketFrameSent', {
    requestId: 'ws-1',
    response: { payloadData: '["{\\"msg\\":\\"method\\",\\"params\\":[\\"secret-token\\"]}"]' },
  });

  assert.equal(frames.length, 0, 'an outbound frame must never be delivered to a shaper');
  assert.equal(drops.length, 0, 'an outbound frame is not a "drop" — it is simply not observed');
  assert.deepEqual(obs.getWsStats(), before, 'webSocketFrameSent must not move any counter');
  // And the socket is still live for genuine inbound traffic.
  receive(dbg, 'ws-1', 'a["{}"]');
  assert.equal(frames.length, 1, 'the inbound path still works after an ignored outbound frame');
});

test('WS: the observer never issues a command beyond Network.enable / getResponseBody', async () => {
  const { dbg, obs } = makeWsObserver();
  await obs.attach();
  openSocket(dbg, 'ws-1');
  receive(dbg, 'ws-1', 'a["{}"]');
  dbg.emit('Network.webSocketFrameSent', { requestId: 'ws-1', response: { payloadData: 'x' } });
  dbg.emit('Network.webSocketClosed', { requestId: 'ws-1' });

  const commands = dbg.sent.filter((s) => s[0] !== 'attach' && s[0] !== 'detach').map((s) => s[0]);
  assert.deepEqual(commands, ['Network.enable'],
    'the WS lane rides the already-enabled Network domain — it enables nothing new');
  const allowed = new Set(['Network.enable', 'Network.getResponseBody']);
  for (const cmd of commands) assert.ok(allowed.has(cmd), `unexpected CDP command: ${cmd}`);
});

test('WS: no Page.* / Runtime.* / Input.* command appears anywhere in the observer source', () => {
  const src = fs.readFileSync(OBSERVER_SRC_PATH, 'utf8');
  const forbidden = src.match(/\b(?:Page|Runtime|Input)\.[A-Za-z]+/g) || [];
  assert.deepEqual(forbidden, [],
    `observer must never reference a Page/Runtime/Input CDP method; found: ${forbidden.join(', ')}`);

  // Every sendCommand call site must name an allowlisted read command.
  const calls = [...src.matchAll(/sendCommand\(\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(calls.length > 0, 'sanity: the observer does issue commands');
  for (const cmd of calls) {
    assert.ok(['Network.enable', 'Network.getResponseBody'].includes(cmd),
      `sendCommand('${cmd}') is outside the passive read surface`);
  }
  // The write/replay APIs the spec names explicitly must be absent.
  for (const banned of ['replayXHR', 'webSocketFrameSent(', 'Network.emulateNetworkConditions']) {
    assert.ok(!src.includes(`sendCommand('${banned}`), `${banned} must never be sent`);
  }
});

// ── Caps ─────────────────────────────────────────────────────────────────────

test('WS: an oversized frame is dropped WHOLE and counted — never truncated and parsed', async () => {
  const { dbg, obs, frames, drops } = makeWsObserver();
  await obs.attach();
  openSocket(dbg, 'ws-1');

  const oversized = 'a' + 'x'.repeat(MAX_FRAME_BYTES + 1);
  receive(dbg, 'ws-1', oversized);

  assert.equal(frames.length, 0, 'oversized frame must not reach the shaper at all');
  assert.equal(drops.length, 1, 'the drop is counted, not silent');
  assert.equal(drops[0].reason, 'oversize');
  assert.ok(drops[0].info.bytes > MAX_FRAME_BYTES);
  assert.equal(obs.getWsStats().framesOversize, 1);
  assert.equal(obs.getWsStats().framesDelivered, 0);

  // A frame exactly at the limit is still delivered (the cap is a ceiling, not
  // a haircut) — and nothing about the oversized frame leaked into it.
  receive(dbg, 'ws-1', 'y'.repeat(MAX_FRAME_BYTES));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payloadData.length, MAX_FRAME_BYTES, 'delivered frame is intact, not truncated');
});

test('WS: per-socket frame cap stops decoding and reports frame-cap', async () => {
  const { dbg, obs, frames, drops } = makeWsObserver();
  await obs.attach();
  openSocket(dbg, 'ws-1');

  for (let i = 0; i < MAX_FRAMES_PER_SOCKET + 3; i++) receive(dbg, 'ws-1', `a["${i}"]`);

  assert.equal(frames.length, MAX_FRAMES_PER_SOCKET, 'delivery stops exactly at the cap');
  const capDrops = drops.filter((d) => d.reason === 'frame-cap');
  assert.equal(capDrops.length, 3, 'every frame past the cap is counted');
  assert.equal(obs.getWsStats().framesCapped, 3);
});

test('WS: socket map is bounded at MAX_TRACKED_SOCKETS, evicting oldest-first', async () => {
  const { dbg, obs, frames } = makeWsObserver();
  await obs.attach();

  for (let i = 0; i < MAX_TRACKED_SOCKETS + 2; i++) {
    openSocket(dbg, `ws-${i}`, `wss://host/sockjs/${i}/websocket`);
  }
  assert.equal(obs.socketCount, MAX_TRACKED_SOCKETS, 'socket map never exceeds the cap');

  // The two oldest were evicted: their frames are no longer observed.
  receive(dbg, 'ws-0', 'a["stale"]');
  receive(dbg, 'ws-1', 'a["stale"]');
  assert.equal(frames.length, 0, 'evicted sockets deliver nothing');

  // The newest is still tracked.
  receive(dbg, `ws-${MAX_TRACKED_SOCKETS + 1}`, 'a["live"]');
  assert.equal(frames.length, 1, 'the most recent socket is still live');
});

// ── Socket selection + lifecycle ─────────────────────────────────────────────

test('WS: a socket the shaper does not claim is never tracked and its frames never decoded', async () => {
  const { dbg, obs, frames } = makeWsObserver({ matchesSocket: (url) => url.includes('submithub.com') });
  await obs.attach();

  openSocket(dbg, 'other', 'wss://analytics.example.com/track');
  receive(dbg, 'other', 'a["{\\"msg\\":\\"added\\"}"]');
  assert.equal(obs.socketCount, 0, 'unclaimed socket is not tracked');
  assert.equal(frames.length, 0, 'unclaimed socket delivers nothing');

  openSocket(dbg, 'mine', 'wss://www.submithub.com/sockjs/1/a/websocket');
  receive(dbg, 'mine', 'a["{}"]');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].socketUrl, 'wss://www.submithub.com/sockjs/1/a/websocket');
});

test('WS: a frame on an unknown/closed socket is ignored; close and frameError evict', async () => {
  const { dbg, obs, frames } = makeWsObserver();
  await obs.attach();

  receive(dbg, 'never-created', 'a["{}"]');
  assert.equal(frames.length, 0, 'frames arriving before webSocketCreated are ignored');

  openSocket(dbg, 'ws-1');
  dbg.emit('Network.webSocketClosed', { requestId: 'ws-1' });
  assert.equal(obs.socketCount, 0);
  receive(dbg, 'ws-1', 'a["{}"]');
  assert.equal(frames.length, 0, 'a closed socket delivers nothing');

  openSocket(dbg, 'ws-2');
  dbg.emit('Network.webSocketFrameError', { requestId: 'ws-2', errorMessage: 'boom' });
  assert.equal(obs.socketCount, 0, 'frameError evicts the socket too');
});

test('WS: the lane is inert when no shaper opts in (no matchesSocket / onWsFrame)', async () => {
  const dbg = makeFakeDbg();
  const obs = createCdpObserver({ dbg, matches: () => null, onEvent: () => {} });
  await obs.attach();

  openSocket(dbg, 'ws-1');
  receive(dbg, 'ws-1', 'a["{}"]');
  dbg.emit('Network.webSocketFrameSent', { requestId: 'ws-1', response: { payloadData: 'x' } });

  assert.equal(obs.socketCount, 0, 'a shaper that never opts in gets no WS tracking at all');
  assert.deepEqual(dbg.sent.filter((s) => s[0].startsWith('Network')).map((s) => s[0]), ['Network.enable']);
});

test('WS: a throwing shaper callback never breaks observation', async () => {
  const dbg = makeFakeDbg();
  const logs = [];
  let calls = 0;
  const obs = createCdpObserver({
    dbg,
    matches: () => null,
    onEvent: () => {},
    matchesSocket: () => true,
    onWsFrame: () => { calls++; throw new Error('shaper exploded'); },
    log: (m) => logs.push(m),
  });
  await obs.attach();
  openSocket(dbg, 'ws-1');
  receive(dbg, 'ws-1', 'a["{}"]');
  receive(dbg, 'ws-1', 'a["{}"]');

  assert.equal(calls, 2, 'observation continues after a shaper throw');
  assert.equal(logs.length, 2, 'the throw is logged (message only)');
  for (const line of logs) {
    assert.ok(!line.includes('a["{}"]'), 'frame text must never appear in a log line');
  }
});

test('WS: detach clears tracked sockets', async () => {
  const { dbg, obs } = makeWsObserver();
  await obs.attach();
  openSocket(dbg, 'ws-1');
  assert.equal(obs.socketCount, 1);
  obs.detach();
  assert.equal(obs.socketCount, 0);
});

test('WS: HTTP path is unchanged by the WS lane (additive, spec §5)', async () => {
  const dbg = makeFakeDbg();
  const events = [];
  const obs = createCdpObserver({
    dbg,
    matches: (url) => (url.includes('/graphql') ? 'graphql' : null),
    onEvent: (e) => events.push(e),
    matchesSocket: () => true,
    onWsFrame: () => {},
  });
  await obs.attach();

  dbg.sendCommand = (cmd, params) => {
    dbg.sent.push([cmd, params]);
    if (cmd === 'Network.getResponseBody') {
      return Promise.resolve({ body: JSON.stringify({ data: { allArtists: [] } }), base64Encoded: false });
    }
    return Promise.resolve({});
  };
  dbg.emit('Network.requestWillBeSent', {
    requestId: 'r1',
    request: { url: 'https://api.dailyplaylists.com/graphql', method: 'POST', postData: '{"query":"x"}' },
  });
  dbg.emit('Network.responseReceived', { requestId: 'r1', response: { status: 200 } });
  dbg.emit('Network.loadingFinished', { requestId: 'r1' });
  await new Promise((r) => setImmediate(r));

  assert.equal(events.length, 1, 'HTTP observation still works with the WS lane armed');
  assert.equal(events[0].postData, '{"query":"x"}');
});
