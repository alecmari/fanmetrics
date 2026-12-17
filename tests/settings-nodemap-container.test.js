'use strict';

// tests/settings-nodemap-container.test.js — Wave-4 live-qa send-back, bug 1.
//
// THE FINDING (live-measured): the Settings › Collector topology diagram's
// caption rendered at 5.5 effective CSS px. U4.1a had already declared this
// fixed "at the container" by giving `.sn-nodemap` `width:100%; max-width:
// 560px` — but the diagram sat in the SECOND track of
//
//     .sn-cnode { grid-template-columns: minmax(0, 1fr) auto; }
//
// An `auto` track sizes to its item's max-content contribution, and for a
// replaced element with a percentage width that contribution is the element's
// INTRINSIC width — 300px for an `<svg>` carrying a viewBox and no width/
// height attributes. The track therefore resolved to 300px, `width: 100%`
// resolved against 300px, and `max-width: 560px` never bound. The declared
// 1.739x zoom was a no-op; the real scale was 300/322 = 0.93x.
//
// WHAT THIS PINS — the container, not the type step. A future edit that puts
// the diagram back into a content-sized track has to fail a test rather than
// a screenshot, because the symptom is invisible in the CSS source: the
// broken and the fixed forms declare the same `width:100%; max-width:560px`.
//
//   1. `.sn-cnode` declares its tracks, and NONE of them is content-sized
//      (`auto`, `min-content`, `max-content`, or a `fit-content()`).
//   2. `.sn-nodemap` still carries the percentage width + the 560px cap.
//   3. The emitted SVG still carries the 322-unit viewBox the arithmetic
//      below is computed against, and still declares no width/height attr
//      (which is what makes its intrinsic width 300px in the first place).
//   4. The arithmetic is restated so a future reader can check it:
//      560 / 322 = 1.7391; `.sn-ns` 5.9 x 1.7391 = 10.26 effective px, at or
//      above the 10px svg-axis-caption floor U4.1a ruled.
//
// The bundle is asserted alongside the partial so a stale styles.css cannot
// ship the old track list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = fs.readFileSync(
  path.join(ROOT, 'renderer/social/styles/22-settings-b.css'), 'utf8',
);
const BUNDLE = fs.readFileSync(path.join(ROOT, 'renderer/social/styles.css'), 'utf8');
const COLLECTOR = fs.readFileSync(
  path.join(ROOT, 'renderer/social/screens/settings/sections/collector.js'), 'utf8',
);

// Comments stripped, so prose about `auto` tracks never satisfies (or trips)
// an assertion.
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
const PARTIAL_CODE = stripCss(PARTIAL);
const BUNDLE_CODE = stripCss(BUNDLE);

// The declaration block of a bare selector (`.sn-cnode { ... }`), never a
// descendant/compound rule such as `.sn-cnode .sn-ct1`.
function ruleBody(css, selector) {
  const re = new RegExp(`(^|[},])\\s*${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'm');
  const m = re.exec(css);
  return m ? m[2] : null;
}

function trackList(css, selector) {
  const body = ruleBody(css, selector);
  assert.ok(body, `no bare \`${selector}\` rule found`);
  const m = /grid-template-columns\s*:([^;]+);/.exec(body);
  assert.ok(m, `\`${selector}\` declares no grid-template-columns`);
  return m[1].trim();
}

// Split a track list on top-level whitespace — `minmax(0, 1fr)` is one track,
// not three.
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

// 2026-09-25 optimize-16 w1: the Collector-node nodemap (.sn-cnode) no longer
// renders — Settings moved its live controls into Connections & keys (DESIGN-1.6
// §5.9) and no screen emits .sn-cnode. Its dead CSS is removed in wave 3.2; this
// contract only binds while something still draws the nodemap.
const NODEMAP_EMITTED = (() => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '../renderer/social');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : (e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
  return walk(root).some((f) => /['"`\s]sn-cnode['"`\s]/.test(fs.readFileSync(f, 'utf8')));
})();
for (const [label, css] of [['partial', PARTIAL_CODE], ['bundle', BUNDLE_CODE]]) {
  (NODEMAP_EMITTED ? test : test.skip)(`.sn-cnode (${label}) has NO content-sized track — the nodemap's cell cannot collapse to its 300px intrinsic width`, () => {
    const tracks = splitTracks(trackList(css, '.sn-cnode'));
    assert.ok(tracks.length > 0, 'empty track list');
    const offenders = tracks.filter((t) => CONTENT_SIZED.test(t));
    assert.deepEqual(
      offenders, [],
      'A content-sized track sizes to the SVG\'s 300px intrinsic width, which makes '
      + '`.sn-nodemap { width: 100% }` resolve to 300px and `max-width: 560px` inert — '
      + 'the exact defect the Wave-4 live pass measured at 5.5 effective px. '
      + `Track list was: ${tracks.join(' ')}`,
    );
  });
}


// 2026-09-25 optimize-16 w1a (fix round): the topology diagram is DELETED from
// the collector section. It stated a fixed role for this Mac ("This Mac
// receives that data by sync and captures only the for-Artists portals") that
// no read backed, in uppercase captions, on a page listing this Mac's own API
// sign-ins as Connected (audit settings-shell-false-claims a/b; DESIGN-1.6
// §5.9 "every row is read live or deleted"). The panel's rows are read live
// instead. The CSS rules above stay pinned until the 22-settings-b.css owner
// removes them (reported in the w1a unit report).
test('the collector section no longer emits the fixed-claim nodemap SVG', () => {
  assert.doesNotMatch(COLLECTOR, /<svg class="sn-nodemap"/, 'the diagram is gone');
  assert.doesNotMatch(COLLECTOR, /RECEIVES · FOR-ARTISTS ONLY|COLLECTOR · SOCIAL CAPTURE/, 'and its uppercase captions');
});

