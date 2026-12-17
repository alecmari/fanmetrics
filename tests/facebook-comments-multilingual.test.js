'use strict';

// Verifies that the "view more comments" pattern set in facebook-comments.js
// _tryLoadMoreComments covers multilingual Facebook UIs, not just English.
//
// Before the fix: only English regex patterns were present, so a Spanish/French/
// German/Portuguese Facebook UI would silently fail to load additional comments.
//
// After the fix: es/fr/de/pt equivalents are included alongside the English set,
// exported via __test.LOAD_MORE_COMMENT_PATTERNS so tests don't need a browser.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Stub electron so the module loads without a live app context.
if (!require.cache[require.resolve('electron')]) {
  require.cache[require.resolve('electron')] = {
    id: require.resolve('electron'),
    filename: require.resolve('electron'),
    loaded: true,
    exports: { app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } },
  };
}

// Also stub out the Playwright browser import so the module loads in Node.
const fbBrowserPath = path.resolve(__dirname, '..', 'electron', 'facebook-browser.js');
if (!require.cache[fbBrowserPath]) {
  require.cache[fbBrowserPath] = {
    id: fbBrowserPath,
    filename: fbBrowserPath,
    loaded: true,
    exports: { createContext: async () => ({ context: {}, page: {} }) },
  };
}

const { __test } = require('../src/scrapers/facebook-comments');
const patterns = __test.LOAD_MORE_COMMENT_PATTERNS;

function anyMatches(text) {
  return patterns.some(p => p.test(text));
}

// ── English (must still work) ────────────────────────────────────────────────

test('English: "View more comments" matches', () => {
  assert.ok(anyMatches('View more comments'), '"View more comments" must match');
});

test('English: "See more comments" matches', () => {
  assert.ok(anyMatches('See more comments'), '"See more comments" must match');
});

test('English: "View 10 more comments" matches', () => {
  assert.ok(anyMatches('View 10 more comments'), '"View 10 more comments" must match');
});

test('English: "More comments" matches', () => {
  assert.ok(anyMatches('More comments'), '"More comments" must match');
});

// ── Spanish (es) ─────────────────────────────────────────────────────────────

test('Spanish: "Ver más comentarios" matches', () => {
  assert.ok(anyMatches('Ver más comentarios'), 'Spanish "Ver más comentarios" must match');
});

test('Spanish: "ver mas comentarios" (unaccented) matches', () => {
  assert.ok(anyMatches('ver mas comentarios'), 'Unaccented Spanish must match');
});

test('Spanish: "Más comentarios" matches', () => {
  assert.ok(anyMatches('Más comentarios'), 'Spanish "Más comentarios" must match');
});

test('Spanish: "mas comentarios" (unaccented) matches', () => {
  assert.ok(anyMatches('mas comentarios'), 'Unaccented "mas comentarios" must match');
});

// ── French (fr) ──────────────────────────────────────────────────────────────

test('French: "Voir plus de commentaires" matches', () => {
  assert.ok(anyMatches('Voir plus de commentaires'), 'French "Voir plus de commentaires" must match');
});

test('French: "Afficher plus de commentaires" matches', () => {
  assert.ok(anyMatches('Afficher plus de commentaires'), 'French "Afficher plus de commentaires" must match');
});

test('French: "12 commentaires de plus" matches', () => {
  assert.ok(anyMatches('12 commentaires de plus'), 'French count form must match');
});

// ── German (de) ──────────────────────────────────────────────────────────────

test('German: "Mehr Kommentare anzeigen" matches', () => {
  assert.ok(anyMatches('Mehr Kommentare anzeigen'), 'German "Mehr Kommentare anzeigen" must match');
});

test('German: "3 weitere Kommentare" matches', () => {
  assert.ok(anyMatches('3 weitere Kommentare'), 'German count form must match');
});

test('German: "Weitere Kommentare" matches', () => {
  assert.ok(anyMatches('Weitere Kommentare'), 'German "Weitere Kommentare" must match');
});

// ── Portuguese (pt) ──────────────────────────────────────────────────────────

test('Portuguese: "Ver mais comentarios" matches', () => {
  assert.ok(anyMatches('Ver mais comentarios'), 'Portuguese "Ver mais comentarios" must match');
});

test('Portuguese: "mais comentarios" matches', () => {
  assert.ok(anyMatches('mais comentarios'), 'Portuguese "mais comentarios" must match');
});

// ── Non-matching strings ──────────────────────────────────────────────────────

test('Random non-comment button text does not match', () => {
  assert.ok(!anyMatches('Like'), '"Like" must not match');
  assert.ok(!anyMatches('Share'), '"Share" must not match');
  assert.ok(!anyMatches('Reply'), '"Reply" must not match');
  assert.ok(!anyMatches('Report post'), '"Report post" must not match');
});

test('Patterns array has entries covering all four non-EN locales', () => {
  const src = patterns.map(p => p.toString()).join('\n');
  assert.ok(src.includes('ver') || src.includes('mas'), 'Spanish patterns must be present');
  assert.ok(src.includes('voir') || src.includes('afficher') || src.includes('commentaire'),
    'French patterns must be present');
  assert.ok(src.includes('kommentare'), 'German patterns must be present');
  assert.ok(src.includes('mais') || src.includes('coment'), 'Portuguese patterns must be present');
});
