'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('stale cursor aborts loop', () => {
  const MAX_ITERATIONS = 100;
  let cursor = 'page1';
  let prevCursor = null;
  let iterations = 0;
  const visited = [];

  while (iterations++ < MAX_ITERATIONS && cursor && cursor !== prevCursor) {
    prevCursor = cursor;
    visited.push(cursor);
    // Simulate stale cursor (no progress) — cursor stays 'page1'
  }

  assert.equal(visited.length, 1, 'should abort after one iteration with stale cursor');
});

test('null cursor aborts loop immediately', () => {
  const MAX_ITERATIONS = 100;
  let cursor = null;
  let prevCursor = null;
  let iterations = 0;
  const visited = [];

  while (iterations++ < MAX_ITERATIONS && cursor && cursor !== prevCursor) {
    prevCursor = cursor;
    visited.push(cursor);
  }

  assert.equal(visited.length, 0, 'null cursor should not enter loop');
});

test('MAX_ITERATIONS cap respected', () => {
  let cursor = 'start';
  let prevCursor = null;
  let iterations = 0;
  const MAX_ITERATIONS = 5;
  const visited = [];

  while (iterations++ < MAX_ITERATIONS && cursor && cursor !== prevCursor) {
    prevCursor = cursor;
    visited.push(cursor);
    cursor = `page${iterations}`; // always advancing
  }

  assert.equal(visited.length, MAX_ITERATIONS, 'should stop at MAX_ITERATIONS');
});

test('loop completes naturally before MAX_ITERATIONS when cursor becomes null', () => {
  const MAX_ITERATIONS = 100;
  const pages = ['page1', 'page2', 'page3'];
  let cursor = pages[0];
  let prevCursor = null;
  let iterations = 0;
  const visited = [];

  while (iterations++ < MAX_ITERATIONS && cursor && cursor !== prevCursor) {
    prevCursor = cursor;
    visited.push(cursor);
    const nextIdx = pages.indexOf(cursor) + 1;
    cursor = nextIdx < pages.length ? pages[nextIdx] : null;
  }

  assert.equal(visited.length, 3, 'should visit all pages then stop on null cursor');
});

test('empty string cursor aborts loop', () => {
  const MAX_ITERATIONS = 100;
  let cursor = '';
  let prevCursor = null;
  let iterations = 0;
  const visited = [];

  while (iterations++ < MAX_ITERATIONS && cursor && cursor !== prevCursor) {
    prevCursor = cursor;
    visited.push(cursor);
  }

  assert.equal(visited.length, 0, 'empty string cursor should not enter loop');
});
