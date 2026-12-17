'use strict';

// PLAN-SYNC-1.7 U6/U7b: the edition RELAY SEAM.
//
// Every edition module (publisher, receiver, covers, heartbeat) talks to the
// cloud through ONE small interface and nothing else:
//
//   relay.rpc(name, params)                        -> parsed JSON (object or rows)
//   relay.storage.upload(bucket, path, bytes, { upsert })
//   relay.storage.download(bucket, path)           -> Buffer
//   relay.storage.list(bucket, prefix)             -> [{ name }]   (names under prefix/)
//   relay.storage.remove(bucket, paths)            -> [{ name }]
//
// Failures THROW an Error carrying a typed `code`:
//   E_EDITION_* / E_IDENTITY_* / E_DEVICE_*   the server's own refusal token
//                                             (parsed from "... refused: E_X -- ...")
//   E_RELAY_PAUSED    the Supabase project is paused (free tier, ~7 idle days)
//   E_RELAY_OFFLINE   no response at all (DNS, TLS, socket, timeout)
//   E_RELAY_HTTP      any other non-2xx; `status` carries the HTTP code
//   E_RELAY_NOT_FOUND storage object absent (404)
//   E_RELAY_UNREADABLE a 2xx body that is not what the call promises
//   E_RELAY_TIMEOUT   no complete answer within CALL_TIMEOUT_MS (aborted; outcome unknown)
//
// tests/helpers/fake-edition-relay.js implements the same interface in memory
// with 0010's semantics; makeEditionRelay below is the thin live adapter over
// fetch, reusing live-callers' fail-closed config check and secret redaction
// discipline. No module here decides WHEN to call: callers own every timer.

const { resolveLiveConfig } = require('./live-callers');

const RELAY_CODES = Object.freeze({
  PAUSED: 'E_RELAY_PAUSED',
  OFFLINE: 'E_RELAY_OFFLINE',
  HTTP: 'E_RELAY_HTTP',
  NOT_FOUND: 'E_RELAY_NOT_FOUND',
  UNREADABLE: 'E_RELAY_UNREADABLE',
  CONFIG: 'E_RELAY_CONFIG',
  TIMEOUT: 'E_RELAY_TIMEOUT',
});
// r10: no relay call waits longer than this for its whole answer (a stalled
// socket otherwise held an owner tool's locks for as long as it hung).
const CALL_TIMEOUT_MS = 60 * 1000;

const MAX_DETAIL = 400;

function relayError(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

// The server's refusal token inside a PostgREST error body or message.
function serverCodeOf(text) {
  const m = /\b(E_(?:EDITION|IDENTITY|DEVICE|HEALTH|FLAGS|DIAG|XCHECK)_[A-Z_]+)\b/.exec(String(text || ''));
  return m ? m[1] : null;
}

// A paused free-tier project answers differently from an unreachable one: the
// Supabase gateway still answers, with 540 or a body naming the pause.
function isPausedAnswer(status, body) {
  if (status === 540) return true;
  return /project (?:is )?paused|paused project|project has been paused|project is (?:inactive|restoring)/i.test(String(body || ''));
}

// Map a failed HTTP answer to a typed error. Exported for the heartbeat tests.
function classifyHttpFailure(status, body) {
  const detail = String(body || '').slice(0, MAX_DETAIL);
  const server = serverCodeOf(detail);
  if (server) return relayError(server, detail, { status });
  if (isPausedAnswer(status, detail)) return relayError(RELAY_CODES.PAUSED, 'The team relay is paused', { status });
  if (status === 404) return relayError(RELAY_CODES.NOT_FOUND, 'not found', { status });
  return relayError(RELAY_CODES.HTTP, `relay answered HTTP ${status}${detail ? `: ${detail}` : ''}`, { status });
}

function redact(text, secrets) {
  let out = String(text);
  for (const s of secrets) if (typeof s === 'string' && s.length >= 8) out = out.split(s).join('[redacted]');
  return out;
}

function encodePath(p) {
  return String(p).split('/').map(encodeURIComponent).join('/');
}

/**
 * Live adapter. options:
 *   config          a describeRelayConfig() result (default: resolved fail-closed)
 *   getAccessToken  async () => user JWT
 *   fetchImpl       defaults to global fetch
 */
function makeEditionRelay(options = {}) {
  const cfg = options.config ? resolveLiveConfig({ describeConfig: () => options.config }) : resolveLiveConfig({});
  if (typeof options.getAccessToken !== 'function') throw relayError(RELAY_CODES.CONFIG, 'getAccessToken is required');
  const doFetch = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch.bind(globalThis);
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : CALL_TIMEOUT_MS;

  async function call(method, route, opts = {}) {
    const ac = new AbortController();
    let timedOut = false;
    let timer = null;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        try { ac.abort(); } catch (_) { /* ignore */ }
        reject(relayError(RELAY_CODES.TIMEOUT, `the team relay did not answer within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    expired.catch(() => {});
    try {
      return await Promise.race([callOnce(method, route, opts, ac.signal), expired]);
    } catch (e) {
      if (timedOut) throw relayError(RELAY_CODES.TIMEOUT, `the team relay did not answer within ${Math.round(timeoutMs / 1000)} s`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function callOnce(method, route, { json, bytes, headers = {}, want = 'json' } = {}, signal) {
    let token;
    try { token = await options.getAccessToken(); } catch (e) { throw relayError('E_IDENTITY_NO_SESSION', 'no signed-in session'); }
    if (typeof token !== 'string' || !token) throw relayError('E_IDENTITY_NO_SESSION', 'no signed-in session');
    const secrets = [cfg.anonKey, token];
    const h = { apikey: cfg.anonKey, Authorization: `Bearer ${token}`, ...headers };
    let body;
    if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (bytes) { h['Content-Type'] = 'application/octet-stream'; body = bytes; }
    let res;
    try {
      res = await doFetch(`${cfg.url}${route}`, { method, headers: h, body, signal });
    } catch (e) {
      throw relayError(RELAY_CODES.OFFLINE, `relay unreachable: ${redact(e && e.message, secrets)}`);
    }
    const status = res && Number.isInteger(res.status) ? res.status : 0;
    if (status < 200 || status >= 300) {
      let text = '';
      try { text = await res.text(); } catch (_) { text = ''; }
      throw classifyHttpFailure(status, redact(text, secrets));
    }
    try {
      if (want === 'bytes') return Buffer.from(await res.arrayBuffer());
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch (e) {
      throw relayError(RELAY_CODES.UNREADABLE, `relay answer unreadable: ${redact(e && e.message, secrets)}`);
    }
  }

  return Object.freeze({
    rpc: (name, params) => call('POST', `/rest/v1/rpc/${encodeURIComponent(name)}`, { json: params || {} }),
    storage: Object.freeze({
      upload: (bucket, p, bytes, { upsert = true } = {}) => call('POST', `/storage/v1/object/${encodeURIComponent(bucket)}/${encodePath(p)}`,
        { bytes, headers: { 'x-upsert': upsert ? 'true' : 'false' } }),
      download: (bucket, p) => call('GET', `/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${encodePath(p)}`, { want: 'bytes' }),
      list: async (bucket, prefix) => {
        const out = [];
        for (let offset = 0; ; offset += 1000) {
          const page = await call('POST', `/storage/v1/object/list/${encodeURIComponent(bucket)}`,
            { json: { prefix: String(prefix).replace(/\/+$/, ''), limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } } });
          const rows = Array.isArray(page) ? page : [];
          for (const r of rows) if (r && typeof r.name === 'string' && r.id !== null) out.push({ name: r.name });
          if (rows.length < 1000) return out;
        }
      },
      remove: (bucket, paths) => call('DELETE', `/storage/v1/object/${encodeURIComponent(bucket)}`, { json: { prefixes: paths } }),
    }),
  });
}

module.exports = { RELAY_CODES, relayError, serverCodeOf, isPausedAnswer, classifyHttpFailure, makeEditionRelay };
