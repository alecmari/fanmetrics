'use strict';

// tests/music-compact-track-sharing.test.js — Wave-4 live-qa send-back, bug 2.
//
// THE FINDING (live-measured, browse mode, 492px centre pane): the compact
// catalog's column header stood ~65px to the right of the data it named.
//
//     head tracks  22 / 130 / 88 / 92 / 96 /  46 / 18
//     row  tracks  22 /  65 / 88 / 92 / 96 / 111 / 18
//
// `.mus-clist-head` and `.mus-crow` share ONE CSS declaration but are SEPARATE
// grid containers (the rows live inside `.mus-clist-rows`). A content-sized
// track — the sixth was `auto` — therefore resolves per container: to the word
// "Sources" in the head, to six 16px platform glyphs in a row. The single
// `minmax(0, 1fr)` title track absorbed the difference in opposite directions.
//
// WHAT THIS PINS, and why a "same rule" check is not enough on its own:
//   1. The head and row track lists are IDENTICAL at source level — in the
//      browse rule and in the `.is-selecting` 8-track variant.
//   2. NEITHER list contains a content-sized track (`auto`, `min-content`,
//      `max-content`, `fit-content()`). This is the load-bearing half: two
//      containers can share a byte-identical track list and still resolve it
//      differently, which is exactly how this bug shipped. With every track
//      but one fixed, the lone `1fr` is `width - sum(fixed) - gaps`, which is
//      equal in two containers of equal width.
//   3. The select variant is the browse list plus ONE leading fixed track, so
//      the two modes cannot drift apart column by column.
//   4. `.mus-csrc` can be narrower than its content, so a seventh streaming
//      source clips instead of pushing its (now fixed) track back open.
//
// Both the partial and the built bundle are checked, so a stale styles.css
// cannot ship the old track list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-music.css'), 'utf8');
const BUNDLE = fs.readFileSync(path.join(ROOT, 'renderer/social/styles.css'), 'utf8');

const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
const SOURCES = [['partial', stripCss(PARTIAL)], ['bundle', stripCss(BUNDLE)]];

// Every rule whose selector list mentions `sel` as a whole compound, with the
// track list it declares. Returns [{ selectors, tracks }].
function trackRules(css, sel) {
  const out = [];
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const selectors = m[1].trim();
    if (!selectors.includes(sel)) continue;
    const t = /grid-template-columns\s*:([^;]+);/.exec(m[2]);
    if (!t) continue;
    out.push({ selectors, tracks: t[1].trim() });
  }
  return out;
}

function splitTracks(list) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const CONTENT_SIZED = /^(auto|min-content|max-content|fit-content\()/;

for (const [label, css] of SOURCES) {
  test(`compact catalog (${label}): head and rows declare the SAME tracks in both modes`, () => {
    const headRules = trackRules(css, '.mus-clist-head');
    const rowRules = trackRules(css, '.mus-crow');
    assert.ok(headRules.length >= 2, `expected browse + select head rules, got ${headRules.length}`);

    // Every rule that sizes the head must size the rows in the very same
    // declaration — one grid definition, never two that have to be kept in
    // sync by hand.
    for (const r of headRules) {
      assert.ok(
        r.selectors.includes('.mus-crow'),
        `a rule sizes .mus-clist-head without sizing .mus-crow in the same declaration: ${r.selectors}`,
      );
    }
    for (const r of rowRules) {
      assert.ok(
        r.selectors.includes('.mus-clist-head'),
        `a rule sizes .mus-crow without sizing .mus-clist-head in the same declaration: ${r.selectors}`,
      );
    }
  });

  test(`compact catalog (${label}): NO content-sized track — the head cannot resolve differently from a row`, () => {
    const rules = trackRules(css, '.mus-clist-head');
    assert.ok(rules.length, 'no .mus-clist-head grid-template-columns found at all');
    for (const r of rules) {
      const tracks = splitTracks(r.tracks);
      const offenders = tracks.filter((t) => CONTENT_SIZED.test(t));
      assert.deepEqual(
        offenders, [],
        'A content-sized track resolves against each grid container\'s OWN children, so the '
        + 'header and the rows size it differently even though they share one declaration — '
        + `the Wave-4 misalignment. Rule \`${r.selectors}\` declares: ${r.tracks}`,
      );
      const flexible = tracks.filter((t) => /fr\b/.test(t));
      assert.equal(
        flexible.length, 1,
        'exactly ONE flexible track may remain; with the rest fixed it resolves to the same '
        + `width in both containers. Rule \`${r.selectors}\` declares: ${r.tracks}`,
      );
    }
  });

  test(`compact catalog (${label}): the select variant is the browse list plus one leading fixed track`, () => {
    const rules = trackRules(css, '.mus-clist-head');
    const browse = rules.find((r) => !r.selectors.includes('is-selecting'));
    const select = rules.find((r) => r.selectors.includes('is-selecting'));
    assert.ok(browse, 'no browse-mode track list');
    assert.ok(select, 'no .is-selecting track list');

    const b = splitTracks(browse.tracks);
    const s = splitTracks(select.tracks);
    assert.equal(s.length, b.length + 1,
      `select mode must add exactly one track (checkbox slot): ${b.length} → ${s.length}`);
    assert.deepEqual(s.slice(1), b,
      'after the leading checkbox track, select mode must repeat the browse tracks verbatim');
    assert.match(s[0], /^\d+(\.\d+)?px$/, 'the checkbox track must be a fixed length');
  });
}


// ── the WIDTH BUDGET (Wave-4 gate follow-up) ────────────────────────────────
//
// The alignment fix above left the fixed tracks at the widths they had while
// the header's phantom `auto` was donating 65px to the title, so the title
// track resolved to 64px at the 590px pane the gate measures and 7 of 7 real
// titles ellipsised. Each fixed track is now sized to the WIDEST STRING it can
// be asked to hold, measured in the shipped fonts through the shipped classes.
// These numbers are the pin: a future edit that grows a fixed track has to
// justify it against the same measurement, and the title floor makes the cost
// visible instead of silently eating the title column.
// 2026-09-25 optimize-16 w2a1 (u24): the Table view reads the Catalog report's
// numbers — 7 days · 7 days before · all time · a usual week (Spotify's own
// figures, catalog-compact.js) — so the tracks were re-measured (Chrome, the
// shipped Hanken stack, 14px tabular numerals / 12px heads).
const BROWSE_TRACKS = ['28px', 'minmax(200px,1fr)', '104px', '108px', '120px', '136px', '18px'];

// Measured max-content widths, Electron, light mode, the shipped font stack.
const WIDEST = {
  num: 68.69,        // "1,845,868" via .mus-cnum (Delia Marsh's largest all-time)
  part: 48.42,       // "11 of 12"  via .mus-cpart
  // design-17 U2: the head labels no longer wrap, so each track holds its whole
  // one-line label ("Streams gained", "Total streams", "Spotify’s 7 days",
  // "Spotify’s usual week" at 12px/500).
  head7: 92, headBefore: 82, headAll: 96, headUsual: 124,
};

function browseTracks() {
  const rules = trackRules(stripCss(PARTIAL), '.mus-clist-head');
  const browse = rules.find((r) => !r.selectors.includes('is-selecting'));
  assert.ok(browse, 'no browse-mode track list');
  return splitTracks(browse.tracks);
}

test('the track list is the measured budget, in order', () => {
  assert.deepEqual(
    browseTracks().map((t) => t.replace(/\s+/g, '')),
    BROWSE_TRACKS,
    'the compact listing\'s track budget changed — every number in it is a measured '
    + 'widest-string width (see the block comment in 20-music.css), so a change here '
    + 'needs a new measurement, not a new guess',
  );
});

test('the title track has a real floor, so it can never silently collapse again', () => {
  const title = browseTracks()[1];
  const floor = Number(/^minmax\(\s*([\d.]+)px/.exec(title)?.[1]);
  assert.ok(Number.isFinite(floor), `the title track must declare a px floor, got \`${title}\``);
  assert.ok(floor >= 160, `title floor ${floor}px is under the 160px this listing was ruled to`);
  assert.match(title, /1fr\s*\)$/, 'the title track must still be the one flexible track');
});

for (const [i, name, needs] of [
  [2, '7 days', Math.max(WIDEST.num, WIDEST.part, WIDEST.head7)],
  [3, '7 days before', Math.max(WIDEST.num, WIDEST.headBefore)],
  [4, 'all time', Math.max(WIDEST.num, WIDEST.headAll)],
  [5, 'a usual week', Math.max(WIDEST.num, WIDEST.headUsual)],
]) {
  test(`the ${name} track still holds its widest measured string (${needs}px)`, () => {
    const t = browseTracks()[i];
    const px = Number(/^([\d.]+)px$/.exec(t)?.[1]);
    assert.ok(Number.isFinite(px), `the ${name} track must be a fixed length, got \`${t}\``);
    assert.ok(px >= needs, `${name} track ${px}px is under its widest measured content (${needs}px)`);
  });
}

test('the emitters agree with the two tracks that are sized to what they draw', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/music/catalog-compact.js'), 'utf8');
  // 2026-09-25 optimize-16 w2a1 (u24): the sparkline and source glyphs are
  // retired from the Table view; the four figure cells are the only emitters.
  assert.equal((src.match(/class="mus-cnum/g) || []).length, 4, 'four figure cells, one per fixed track');
  assert.ok(!/sparkline\(|platformBrandGlyph\(/.test(src), 'no sparkline or brand glyph in the Table view');
});
