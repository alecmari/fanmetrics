'use strict';

// tests/today-absence-anchor.test.js — Wave-4 live-qa, bug 7.
//
// THE FINDING (live-measured): on the Today board, the Alerts card's first
// line of copy began 122px below the card's top edge and Posts' began at 96px,
// against the 58px (whead + wrule) every card with DATA shares. Two absence
// cards, two different offsets, neither matching the board's rhythm.
//
// THE CAUSE: 20-today.css centred any `.wbody` whose only child is an absence
// block inside the fixed 168px row. Copy length then decided the offset, which
// is why the two cards disagreed with each other as well as with the board.
//
// This is the same defect U4.2 already ruled on for `.board-empty` in the same
// file ("centred copy in a tall card is what produced the measured dead
// space"); that pass stopped at the empty BOARD and left the empty CARD
// centred. Both now share one top-aligned rhythm.
//
// WHAT THIS PINS: the absence rule does not vertically centre, and the two
// widgets the live pass named still route their empty states through the
// shared absence family (so the rule above is the one that governs them, and
// a widget cannot quietly grow its own anchoring dialect instead).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

const TODAY_CSS = stripCss(read('renderer/social/styles/20-today.css'));
const BUNDLE = stripCss(read('renderer/social/styles.css'));

const ABSENCE_BODY_RULE = /\.board\s+\.wcard\s+\.wbody:has\(>\s*\.nodata:only-child\)[\s\S]{0,160}?\{([^}]*)\}/;

for (const [label, css] of [['partial', TODAY_CSS], ['bundle', BUNDLE]]) {
  test(`an absence-only widget body is TOP-aligned, not centred (${label})`, () => {
    const m = ABSENCE_BODY_RULE.exec(css);
    assert.ok(m, 'the absence-only .wbody rule is gone — bug 7 has no anchor to pin');
    const body = m[1];
    assert.doesNotMatch(body, /justify-content\s*:\s*center/,
      'centring an absence block in a 168px row is what put the Alerts copy 122px down '
      + 'and the Posts copy 96px down, against the board\'s 58px rhythm');
    assert.match(body, /justify-content\s*:\s*flex-start/,
      'the anchor must be stated, not left to a default a later edit could change');
  });
}

test('no widget body anywhere in the Today partials re-centres an absence block', () => {
  for (const file of fs.readdirSync(path.join(ROOT, 'renderer/social/styles'))) {
    if (!/^\d\d-today/.test(file) && !/today-w\d/.test(file)) continue;
    const css = stripCss(read(`renderer/social/styles/${file}`));
    const re = /\.wbody[^{}]*(?:nodata|absence)[^{}]*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(css))) {
      assert.doesNotMatch(m[1], /justify-content\s*:\s*center|align-content\s*:\s*center/,
        `${file} re-centres an absence body: ${m[0]}`);
    }
  }
});

// The two widgets the live pass measured must keep routing their empty states
// through components/absence.js, so the shared rule above actually governs
// them. A widget that hand-rolls its own empty markup escapes the rhythm.
for (const [label, file] of [
  // 2026-09-30 optimize-16 cleanup: the Alerts widget was cut and deleted.
  ['Posts', 'renderer/social/screens/today/widgets/latest-posts.js'],
]) {
  test(`${label} renders its empty state through the shared absence family`, () => {
    const src = read(file);
    assert.match(src, /from '\.\.\/\.\.\/\.\.\/components\/absence\.js'/,
      `${label} no longer imports the shared absence family`);
    assert.match(src, /\babsentHere\(|\bnoData\(/,
      `${label} must emit a .nodata/.absence block, or the shared anchor cannot reach it`);
  });
}
