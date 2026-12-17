'use strict';

// Coarse synced clock for mesh coordination.
//
// Primary authority is the Date response header returned by Supabase REST /
// Storage round trips. Realtime frames do not carry a useful Date header. When
// no server header has been observed this process, the clock falls back to the
// local OS clock but keeps the same canonical ISO format and monotonic guard.

let _offsetMs = 0;
let _measured = false;
let _source = 'os-fallback';
let _lastServerDateAtMs = null;
let _lastNowMs = 0;

function _localNowMs() {
  return Date.now();
}

function _headersGet(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name) || headers.get(String(name).toLowerCase());
  const lower = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (String(key).toLowerCase() === lower) return value;
  }
  return null;
}

function observeServerDate(dateHeader, { receivedAtMs = _localNowMs(), source = 'date-header' } = {}) {
  const parsed = Date.parse(String(dateHeader || ''));
  if (!Number.isFinite(parsed)) {
    return { ok: false, measured: _measured, source: _source, offsetMs: _offsetMs };
  }
  const local = Number(receivedAtMs);
  const anchor = Number.isFinite(local) ? local : _localNowMs();
  _offsetMs = parsed - anchor;
  _measured = true;
  _source = source || 'date-header';
  _lastServerDateAtMs = anchor;
  return { ok: true, measured: true, source: _source, offsetMs: _offsetMs };
}

function observeFetchResponse(response, opts = {}) {
  const header = response && response.headers ? _headersGet(response.headers, 'date') : null;
  return observeServerDate(header, opts);
}

function nowMs() {
  const raw = _localNowMs() + _offsetMs;
  const next = raw <= _lastNowMs ? _lastNowMs + 1 : raw;
  _lastNowMs = next;
  return next;
}

function nowIso() {
  return new Date(nowMs()).toISOString();
}

function status() {
  return {
    measured: _measured,
    source: _source,
    offsetMs: _offsetMs,
    lastServerDateAtMs: _lastServerDateAtMs,
  };
}

function resetForTests() {
  _offsetMs = 0;
  _measured = false;
  _source = 'os-fallback';
  _lastServerDateAtMs = null;
  _lastNowMs = 0;
}

module.exports = {
  observeServerDate,
  observeFetchResponse,
  nowMs,
  nowIso,
  status,
  resetForTests,
};
