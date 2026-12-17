'use strict';

// opt-perfN-list-containment.test.js — 2026-09-24 optimize-16, unit Perf N.
//
// Pins the long-list rendering decisions measured live on the audit copy:
//   1. Any `content-visibility: auto` in the Perf N partials carries an
//      `auto <length>` intrinsic size in the same rule, and the same file
//      resets it to `visible` under @media print (a skipped subtree must never
//      blank a printed page).
//   2. Audience › Where "Show all" tail rows skip off-screen paint with an
//      EXACT placeholder (`1lh` — valid only because `.xa-gname` is nowrap, so
//      every row is one line).
//   3. The surfaces whose item height depends on window width or on data stay
//      un-skipped. Measured: Content cards are 218px at 1440 but 255px at a
//      1900px window, and a card click re-renders the grid, so a fixed
//      estimate moved the clicked card by 446–818px; report pages run 1123 to
//      1546px (-925px scroll height); release sections 155 to 1912px
//      (-1833px). None showed a main-thread saving worth that.
//   4. Content thumbnails load lazily and decode off the main thread.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const PARTIALS = [
  'renderer/social/styles/20-content.css',
  'renderer/social/styles/22-content-posts.css',
  'renderer/social/styles/22-explore-rpt.css',
  'renderer/social/styles/20-music.css',
  'renderer/social/styles/22-music-pitch.css',
  'renderer/social/styles/22-explore-aud.css',
];

// Top-level and @media-nested rules as { media, selector, body }.
function rules(css) {
  const out = [];
  const walk = (src, media) => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) break;
      const head = src.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < src.length && depth) {
        if (src[j] === '{') depth += 1;
        else if (src[j] === '}') depth -= 1;
        j += 1;
      }
      const body = src.slice(open + 1, j - 1);
      if (head.startsWith('@media')) walk(body, head);
      else if (!head.startsWith('@')) out.push({ media, selector: head, body });
      i = j;
    }
  };
  walk(css, null);
  return out;
}

const norm = (sel) => sel.split(',').map((s) => s.replace(/\s+/g, ' ').trim());

test('every content-visibility:auto has an auto intrinsic size and a print reset', () => {
  for (const file of PARTIALS) {
    const all = rules(stripComments(read(file)));
    const skipped = all.filter((r) => !r.media && /content-visibility\s*:\s*auto/.test(r.body));
    for (const r of skipped) {
      assert.match(r.body, /contain-intrinsic-(block-)?size\s*:\s*auto\s+\S+/,
        `${file} ${r.selector}: an \`auto <length>\` placeholder size is required`);
      const printed = all
        .filter((p) => p.media && /print/.test(p.media) && /content-visibility\s*:\s*visible/.test(p.body))
        .flatMap((p) => norm(p.selector));
      for (const sel of norm(r.selector)) {
        assert.ok(printed.includes(sel), `${file}: "${sel}" must be reset to visible under @media print`);
      }
    }
  }
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-tail content-visibility rows (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js. Where's tail rows now sit in a closed <details> table and are not painted until opened.
//   was: test('Audience Where tail rows skip off-screen paint with an exact one-line placeholder')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-tail content-visibility rows (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js. Where's tail rows now sit in a closed <details> table and are not painted until opened.
//   was: test('the tail rows are still the native <details> the rule targets')

test('width- or data-dependent items are not skipped (measured estimate drift)', () => {
  const guarded = ['.thumb', '.rpt-page', '.sg-sec', '.mrl-row'];
  for (const file of PARTIALS) {
    for (const r of rules(stripComments(read(file)))) {
      if (!/content-visibility\s*:\s*auto/.test(r.body)) continue;
      for (const g of guarded) {
        assert.ok(!r.selector.includes(g),
          `${file}: "${r.selector}" skips ${g}, whose height is not a fixed placeholder (see header)`);
      }
    }
  }
});

test('content thumbnails load lazily and decode async', () => {
  const dir = 'renderer/social/screens/content';
  const files = fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js'));
  let seen = 0;
  for (const f of files) {
    const code = read(`${dir}/${f}`).split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    for (const m of code.matchAll(/<img\b[^>]*>/g)) {
      seen += 1;
      assert.match(m[0], /loading="lazy"/, `${f}: ${m[0]}`);
      assert.match(m[0], /decoding="async"/, `${f}: ${m[0]}`);
    }
  }
  assert.ok(seen >= 3, 'the grid, hero and calendar thumbnails are all checked');
});
