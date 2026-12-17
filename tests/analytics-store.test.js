'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { choosePreferredEntry } = require('../electron/store/shared/analytics-entry');

test('_choosePreferredEntry keeps fuller existing same-day snapshot', () => {
  const existing = {
    scraped_at: '2026-04-15T12:05:00.000Z',
    recent_posts: Array.from({ length: 20 }, (_, index) => ({ id: String(index) })),
  };
  const incoming = {
    scraped_at: '2026-04-15T12:10:00.000Z',
    recent_posts: Array.from({ length: 8 }, (_, index) => ({ id: String(index) })),
  };

  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('_choosePreferredEntry prefers newer snapshot when counts match', () => {
  const existing = {
    scraped_at: '2026-04-15T12:05:00.000Z',
    recent_posts: Array.from({ length: 20 }, (_, index) => ({ id: String(index) })),
  };
  const incoming = {
    scraped_at: '2026-04-15T12:10:00.000Z',
    recent_posts: Array.from({ length: 20 }, (_, index) => ({ id: String(index) })),
  };

  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('_choosePreferredEntry prefers fuller incoming snapshot even if existing is newer', () => {
  const existing = {
    scraped_at: '2026-04-15T12:10:00.000Z',
    recent_posts: Array.from({ length: 5 }, (_, index) => ({ id: String(index) })),
  };
  const incoming = {
    scraped_at: '2026-04-15T12:09:00.000Z',
    recent_posts: Array.from({ length: 20 }, (_, index) => ({ id: String(index) })),
  };

  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});
