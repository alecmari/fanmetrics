'use strict';

// 154-3 (A5) pinning test: mediaNodeCover (src/scrapers/instagram-playwright-
// posts.js) must prefer the LARGEST candidate URL it has in hand across every
// IG response shape, not the smallest. Before this fix, branches 2 and 4
// (thumbnail_src / display_resources[0]) silently picked a 640px-or-smaller
// thumbnail even when a larger variant was sitting right next to it in the
// same node. No new fetch is involved anywhere here — every candidate below
// is data the scraper already has.

const test = require('node:test');
const assert = require('node:assert/strict');

const { __test } = require('../src/scrapers/instagram-playwright-posts');
const { mediaNodeCover } = __test;

test('mediaNodeCover prefers display_url over every other shape', () => {
  const node = {
    display_url: 'https://cdn.example/large.jpg',
    thumbnail_src: 'https://cdn.example/small.jpg',
    image_versions2: { candidates: [{ url: 'https://cdn.example/mobile.jpg', width: 1080 }] },
    display_resources: [{ src: 'https://cdn.example/gql.jpg', config_width: 1080 }],
  };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/large.jpg');
});

test('mediaNodeCover picks the widest image_versions2 candidate regardless of array order', () => {
  const node = {
    image_versions2: {
      candidates: [
        { url: 'https://cdn.example/small.jpg', width: 320 },
        { url: 'https://cdn.example/huge.jpg', width: 1440 },
        { url: 'https://cdn.example/medium.jpg', width: 640 },
      ],
    },
  };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/huge.jpg');
});

test('mediaNodeCover picks the widest display_resources entry regardless of array order', () => {
  const node = {
    display_resources: [
      { src: 'https://cdn.example/medium.jpg', config_width: 640 },
      { src: 'https://cdn.example/small.jpg', config_width: 150 },
      { src: 'https://cdn.example/large.jpg', config_width: 1080 },
    ],
  };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/large.jpg');
});

test('mediaNodeCover falls back to thumbnail_src only when nothing larger is present', () => {
  const node = { thumbnail_src: 'https://cdn.example/only-small.jpg' };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/only-small.jpg');
});

test('mediaNodeCover prefers image_versions2 candidates over thumbnail_src even when thumbnail_src is present', () => {
  const node = {
    thumbnail_src: 'https://cdn.example/small.jpg',
    image_versions2: { candidates: [{ url: 'https://cdn.example/mobile-large.jpg', width: 1080 }] },
  };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/mobile-large.jpg');
});

test('mediaNodeCover prefers display_resources over thumbnail_src even when thumbnail_src is present', () => {
  const node = {
    thumbnail_src: 'https://cdn.example/small.jpg',
    display_resources: [{ src: 'https://cdn.example/gql-large.jpg', config_width: 1080 }],
  };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/gql-large.jpg');
});

test('mediaNodeCover ignores candidates missing a width, treating them as lowest priority', () => {
  const node = {
    image_versions2: {
      candidates: [
        { url: 'https://cdn.example/no-width.jpg' },
        { url: 'https://cdn.example/widthed.jpg', width: 480 },
      ],
    },
  };
  assert.equal(mediaNodeCover(node), 'https://cdn.example/widthed.jpg');
});

test('mediaNodeCover returns empty string when the node carries no cover shape', () => {
  assert.equal(mediaNodeCover({}), '');
  assert.equal(mediaNodeCover(null), '');
});
