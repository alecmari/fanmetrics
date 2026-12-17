'use strict';

const { scrubString } = require('../shared/log-redactor');

// ─────────────────────────────────────────────────────────────────────────────
// cdp-observer — passive network observation for the Capture Window (3.6).
//
// Attaches webContents.debugger (protocol 1.3), enables the Network domain and
// watches Network.requestWillBeSent / responseReceived / loadingFinished. For
// URLs the active shaper claims (shaper.matches(url) !== null) it calls
// Network.getResponseBody, JSON-parses it, and hands
//   { url, method, json, postData }
// to the supplied onEvent callback.
//
// PASSIVE ONLY: the observer never issues Network.* commands that initiate
// requests, never calls the Page/Runtime/Input domains, and never replays a
// request. It reads what the page's own session already fetched. The complete
// command surface is exactly two reads: `Network.enable` and
// `Network.getResponseBody`. Nothing else is ever sent.
//
// WS LANE (spec §5, additive — the HTTP path above is unchanged). SubmitHub is
// a Meteor/DDP app: its real data never crosses the HTTP surface, it arrives as
// SockJS frames the page's own socket already received. The observer watches
// three Network-domain EVENTS that ride the already-enabled domain — no extra
// command is issued to turn them on:
//   Network.webSocketCreated        → start tracking a socket the shaper claims
//   Network.webSocketFrameReceived  → the ONLY data path (inbound frames)
//   Network.webSocketClosed / webSocketFrameError → evict the socket
// `Network.webSocketFrameSent` is deliberately NOT handled: the observer never
// sends a frame, and recording what the page sent buys nothing while risking
// credentials. It is an explicit no-op.
//
// The core is dependency-injected (any object with attach/detach/sendCommand/
// on semantics) so tests can drive it without Electron.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_TRACKED_REQUESTS = 500;

// WS caps (spec §5). Bounded so a chatty socket can never grow memory without
// limit, and so an absurd frame is dropped WHOLE rather than truncated —
// truncating a JSON frame and parsing the stump is a silent corruption vector.
const MAX_TRACKED_SOCKETS = 8;
const MAX_FRAME_BYTES = 256 * 1024;
const MAX_FRAMES_PER_SOCKET = 5000;

/**
 * Create an observer around a webContents.debugger-compatible object.
 *
 * @param {object} opts
 * @param {object} opts.dbg               - webContents.debugger-like: { attach, detach, sendCommand, on, isAttached? }
 * @param {(url: string, method: string) => string|null} opts.matches - shaper URL classifier
 * @param {(evt: {url: string, method: string, json: any, postData: string|null}) => void} opts.onEvent
 * @param {(url: string, method: string) => void} [opts.onUnmatched] - diagnostic hook: called
 *        for request URLs the shaper does NOT claim. Pure observation (no extra CDP
 *        commands are issued for unmatched requests) — used to discover real endpoint
 *        URLs when a shaper's matchers were written from unverified references.
 * @param {(url: string) => boolean} [opts.matchesSocket] - shaper WS-socket classifier.
 *        Sockets it rejects are never tracked and their frames are never decoded.
 *        Default: () => false (no shaper opts in ⇒ no WS lane at all).
 * @param {(frame: {socketUrl: string, payloadData: string}) => void} [opts.onWsFrame] -
 *        called once per INBOUND frame on a claimed socket, within the caps below.
 * @param {(reason: 'oversize'|'frame-cap'|'socket-cap', info: object) => void} [opts.onWsDrop] -
 *        called when a frame or socket is refused, so the run can record a
 *        `degraded` reason instead of silently under-collecting.
 * @param {(msg: string) => void} [opts.log]
 */
function createCdpObserver({ dbg, matches, onEvent, onUnmatched, matchesSocket, onWsFrame, onWsDrop, log }) {
  const _log = typeof log === 'function' ? log : () => {};
  const _matchesSocket = typeof matchesSocket === 'function' ? matchesSocket : () => false;
  const _onWsDrop = typeof onWsDrop === 'function' ? onWsDrop : () => {};
  // requestId → { url, method, postData, ok }
  const tracked = new Map();
  // requestId → { url, frames } for WS sockets the shaper claimed.
  const sockets = new Map();
  const wsStats = { framesSeen: 0, framesDelivered: 0, framesOversize: 0, framesCapped: 0, socketsRefused: 0 };
  let attached = false;

  function _trim() {
    while (tracked.size > MAX_TRACKED_REQUESTS) {
      const firstKey = tracked.keys().next().value;
      tracked.delete(firstKey);
    }
  }

  function _trimSockets() {
    while (sockets.size > MAX_TRACKED_SOCKETS) {
      const firstKey = sockets.keys().next().value;
      sockets.delete(firstKey);
      wsStats.socketsRefused++;
      _onWsDrop('socket-cap', { tracked: sockets.size });
    }
  }

  /**
   * WS event handling. Read-only end to end: every branch either records
   * bookkeeping or hands an already-received inbound frame to the shaper.
   * No branch sends anything.
   * @returns {boolean} true when the method was a WS event (handled or ignored).
   */
  function _handleWsMessage(method, params) {
    if (method === 'Network.webSocketCreated') {
      const url = params && params.url;
      if (!url || typeof onWsFrame !== 'function') return true;
      let claimed = false;
      try { claimed = !!_matchesSocket(url); } catch (_) { claimed = false; }
      if (!claimed) return true;
      sockets.set(params.requestId, { url, frames: 0 });
      _trimSockets();
      return true;
    }

    if (method === 'Network.webSocketFrameReceived') {
      const sock = sockets.get(params && params.requestId);
      if (!sock) return true;
      const payload = params.response && params.response.payloadData;
      if (typeof payload !== 'string' || payload.length === 0) return true;
      wsStats.framesSeen++;
      // Cap FIRST on raw size: an oversized frame is dropped whole and counted.
      // It is never truncated and never parsed.
      const bytes = Buffer.byteLength(payload, 'utf8');
      if (bytes > MAX_FRAME_BYTES) {
        wsStats.framesOversize++;
        _onWsDrop('oversize', { bytes, limit: MAX_FRAME_BYTES });
        return true;
      }
      if (sock.frames >= MAX_FRAMES_PER_SOCKET) {
        wsStats.framesCapped++;
        _onWsDrop('frame-cap', { limit: MAX_FRAMES_PER_SOCKET });
        return true;
      }
      sock.frames++;
      wsStats.framesDelivered++;
      // Raw frame text goes to the shaper and NOWHERE else: it is never logged,
      // never written to disk, never placed in the status DTO.
      try {
        onWsFrame({ socketUrl: sock.url, payloadData: payload });
      } catch (err) {
        _log(`[capture/cdp] onWsFrame threw: ${err && err.message}`);
      }
      return true;
    }

    if (method === 'Network.webSocketFrameSent') {
      // EXPLICIT NO-OP (spec §5). Outbound frames may carry credentials and the
      // lane is observe-only, so they are neither recorded nor forwarded.
      return true;
    }

    if (method === 'Network.webSocketClosed' || method === 'Network.webSocketFrameError') {
      if (params && sockets.has(params.requestId)) sockets.delete(params.requestId);
      return true;
    }

    return false;
  }

  function handleMessage(method, params) {
    try {
      // WS lane first — these events ride the same already-enabled Network
      // domain, so no additional command is issued to receive them.
      if (typeof method === 'string' && method.startsWith('Network.webSocket')) {
        _handleWsMessage(method, params);
        return;
      }

      if (method === 'Network.requestWillBeSent') {
        const req = params && params.request;
        if (!req || !req.url) return;
        if (matches(req.url, req.method || 'GET') == null) {
          // Diagnostic only — no response body is ever fetched for unmatched URLs.
          // Scrub URL tokens (X-Amz-Signature, access_token, etc.) before logging
          // so diagnostics never carry credentials into the log transport.
          if (typeof onUnmatched === 'function') {
            try { onUnmatched(scrubString(req.url), req.method || 'GET'); } catch (_) { /* never break observation */ }
          }
          return;
        }
        tracked.set(params.requestId, {
          url: req.url,
          method: req.method || 'GET',
          postData: typeof req.postData === 'string' ? req.postData : null,
          ok: false,
        });
        _trim();
        return;
      }

      if (method === 'Network.responseReceived') {
        const t = tracked.get(params && params.requestId);
        if (!t) return;
        const status = params.response && params.response.status;
        t.ok = typeof status === 'number' && status >= 200 && status < 300;
        return;
      }

      if (method === 'Network.loadingFinished') {
        const requestId = params && params.requestId;
        const t = tracked.get(requestId);
        if (!t) return;
        tracked.delete(requestId);
        if (!t.ok) return;
        // getResponseBody is a READ of an already-completed response — passive.
        Promise.resolve(dbg.sendCommand('Network.getResponseBody', { requestId }))
          .then((res) => {
            if (!res || typeof res.body !== 'string') return;
            const raw = res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body;
            let json = null;
            try { json = JSON.parse(raw); } catch (_) { return; } // non-JSON: ignore
            try {
              onEvent({ url: t.url, method: t.method, json, postData: t.postData });
            } catch (err) {
              _log(`[capture/cdp] onEvent threw: ${err && err.message}`);
            }
          })
          .catch(() => { /* body evicted from the network cache — skip */ });
        return;
      }
    } catch (err) {
      _log(`[capture/cdp] message handling failed: ${err && err.message}`);
    }
  }

  function attach() {
    if (attached) return;
    dbg.attach('1.3');
    attached = true;
    dbg.on('message', (_event, method, params) => handleMessage(method, params));
    dbg.on('detach', () => { attached = false; tracked.clear(); sockets.clear(); });
    return Promise.resolve(dbg.sendCommand('Network.enable')).catch((err) => {
      _log(`[capture/cdp] Network.enable failed: ${err && err.message}`);
    });
  }

  function detach() {
    tracked.clear();
    sockets.clear();
    if (!attached) return;
    attached = false;
    try { dbg.detach(); } catch (_) { /* already detached / wc destroyed */ }
  }

  return {
    attach,
    detach,
    handleMessage, // exposed for tests
    get attached() { return attached; },
    get trackedCount() { return tracked.size; },
    get socketCount() { return sockets.size; },
    // Counts only — never frame text. Safe to log and safe to surface.
    getWsStats() { return { ...wsStats, sockets: sockets.size }; },
  };
}

/**
 * Convenience: attach an observer to a live Electron webContents. Detaches
 * cleanly when the contents are destroyed.
 *
 * @param {Electron.WebContents} wc
 * @param {{ matches: Function, onEvent: Function, log?: Function }} opts
 */
function attachToWebContents(wc, opts) {
  const observer = createCdpObserver({ dbg: wc.debugger, ...opts });
  observer.attach();
  wc.once('destroyed', () => observer.detach());
  return observer;
}

module.exports = {
  createCdpObserver,
  attachToWebContents,
  MAX_TRACKED_REQUESTS,
  MAX_TRACKED_SOCKETS,
  MAX_FRAME_BYTES,
  MAX_FRAMES_PER_SOCKET,
};
