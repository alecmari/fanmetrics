'use strict';

// log-redactor — URL token scrubbing (B3-playlisting-capture, Item 8).
// Pins that X-Amz-Signature and X-Amz-Security-Token are redacted from URLs
// that appear in diagnostic log output (e.g. cdp-observer onUnmatched path).

const test = require('node:test');
const assert = require('node:assert/strict');

const { scrubString } = require('../electron/shared/log-redactor');

// ── X-Amz-Signature ──────────────────────────────────────────────────────────

test('scrubString: redacts X-Amz-Signature value in a presigned S3 URL', () => {
  const url = 'https://s3.us-east-1.amazonaws.com/bucket/key?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc123deadbeef';
  const scrubbed = scrubString(url);
  assert.ok(!scrubbed.includes('abc123deadbeef'), 'signature value removed');
  assert.ok(scrubbed.includes('X-Amz-Signature='), 'param name preserved');
  assert.ok(scrubbed.includes('[redacted]'), 'placeholder present');
  assert.ok(scrubbed.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'), 'non-secret params preserved');
});

test('scrubString: redacts X-Amz-Signature when it is the only query param', () => {
  const url = 'https://example.com/path?X-Amz-Signature=SECRETVALUE';
  const scrubbed = scrubString(url);
  assert.ok(!scrubbed.includes('SECRETVALUE'), 'value redacted');
  assert.ok(scrubbed.includes('[redacted]'), 'placeholder inserted');
});

// ── X-Amz-Security-Token ─────────────────────────────────────────────────────

test('scrubString: redacts X-Amz-Security-Token value', () => {
  const url = 'https://s3.amazonaws.com/bucket/key?X-Amz-Security-Token=FQoGZXIvYXdz%2FSecret%2F%2F%2F%2F%2FwE%3D&X-Amz-Date=20260701T120000Z';
  const scrubbed = scrubString(url);
  assert.ok(!scrubbed.includes('FQoGZXIvYXdz'), 'token value removed');
  assert.ok(scrubbed.includes('X-Amz-Security-Token='), 'param name preserved');
  assert.ok(scrubbed.includes('[redacted]'), 'placeholder present');
  assert.ok(scrubbed.includes('X-Amz-Date='), 'non-secret date param preserved');
});

// ── Existing tokens still work ────────────────────────────────────────────────

test('scrubString: existing access_token pattern still redacted', () => {
  const url = 'https://api.example.com/data?access_token=secrettoken123&other=value';
  const scrubbed = scrubString(url);
  assert.ok(!scrubbed.includes('secrettoken123'), 'access_token value removed');
  assert.ok(scrubbed.includes('[redacted]'));
});

test('scrubString: Bearer token still redacted', () => {
  const line = 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.payload';
  const scrubbed = scrubString(line);
  assert.ok(!scrubbed.includes('eyJhbGciOiJIUzI1NiJ9'), 'bearer value removed');
  assert.ok(scrubbed.includes('Bearer [redacted]'));
});

// ── Non-secret params are preserved ──────────────────────────────────────────

test('scrubString: non-secret query params are unchanged', () => {
  const url = 'https://example.com/search?q=hello+world&page=2&sort=asc';
  const scrubbed = scrubString(url);
  assert.equal(scrubbed, url, 'non-secret URL unchanged');
});

test('scrubString: full presigned URL: only secret params redacted', () => {
  const url =
    'https://s3.us-east-1.amazonaws.com/bucket/key' +
    '?X-Amz-Algorithm=AWS4-HMAC-SHA256' +
    '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20260701%2Fus-east-1%2Fs3%2Faws4_request' +
    '&X-Amz-Date=20260701T120000Z' +
    '&X-Amz-Expires=3600' +
    '&X-Amz-Security-Token=SESSIONTOKEN' +
    '&X-Amz-Signature=SIGNATUREVALUE';
  const scrubbed = scrubString(url);
  assert.ok(!scrubbed.includes('SESSIONTOKEN'), 'security token value removed');
  assert.ok(!scrubbed.includes('SIGNATUREVALUE'), 'signature value removed');
  assert.ok(scrubbed.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'), 'algorithm preserved');
  assert.ok(scrubbed.includes('X-Amz-Date=20260701T120000Z'), 'date preserved');
  assert.ok(scrubbed.includes('X-Amz-Expires=3600'), 'expires preserved');
});
