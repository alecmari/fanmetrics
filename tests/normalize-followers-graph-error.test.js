'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const normalizeResult = require('../src/utils/normalize');

// Pins audit fix [12]: the Facebook Graph token-invalid marker must survive
// normalization so the dashboard can render the "Graph token invalid" follower
// pill. The field is conditionally spread in normalize.js — present only when
// rawResult carries it — so we assert both the present and absent branches.

test('normalizeResult preserves followers_graph_error when present', () => {
  const result = normalizeResult('facebook', {
    followers_graph_error: 'Graph token invalid',
    followers: 1000,
    recent_posts: [],
  });
  assert.equal(result.followers_graph_error, 'Graph token invalid');
});

test('normalizeResult omits followers_graph_error key when absent (conditional spread)', () => {
  const result = normalizeResult('facebook', {
    followers: 1000,
    recent_posts: [],
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(result, 'followers_graph_error'),
    false,
  );
});
