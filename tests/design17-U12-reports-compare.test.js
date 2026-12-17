'use strict';
// design-17 U12 — Reports rail panels / Compare control panel (source-level).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const view = read('renderer/social/screens/explore/report/view.js');
const cmp = read('renderer/social/screens/explore/compare/view.js');
const doc = read('renderer/social/screens/explore/report/document.js');

test('rail groups are panels, aligned with the preset bar inside one stage', () => {
  for (const id of ['present', 'share', 'pinned', 'sections', 'saved', 'recent']) {
    assert.ok(view.includes("id: 'xrpt-p-" + id + "'"), id);
  }
  assert.ok(view.indexOf("'<div class=\"xrpt-main\">'") < view.indexOf('renderRail(slice, payload)\n    + \'</div>'));
});

test('edited state is a chip, page count is not on the pill, group notes sit behind info', () => {
  assert.match(view, /xrpt-edited pa-chip/);
  assert.doesNotMatch(view, /xrpt-seg-pages">/);
  assert.match(view, /tip: 'Presents this week/);
  assert.doesNotMatch(view, /Prints what this report is scoped to\.<\/span>/);
});

test('catalog group labels are sentence case', () => {
  assert.match(view, /sentenceCap\(/);
});

test('cover caveats collapse to one paragraph', () => {
  assert.match(doc, /lines\.map\(\(n\) => escapeHtml\(n\.trim\(\)\)\)\.join\(' '\)/);
});

test('compare controls live in one panel', () => {
  assert.match(cmp, /pa-panel xc-controls/);
});

test('round 2: preset bar has one fixed trailing slot; preset labels never shrink (r18 qf-reports)', () => {
  assert.match(view, /class="xrpt-slot">' \+ weeklyToggle \+ edited/);
  const css = read('renderer/social/styles/22-explore-rpt.css');
  // the bar wraps rather than squeezing the segmented control
  assert.match(css, /\.xrpt-bar \{[^}]*flex-wrap: wrap/);
  // the group and its segments keep their natural width; no clipping of labels
  assert.match(css, /\.xrpt-seg \{[^}]*flex: 0 0 auto/);
  assert.doesNotMatch(css, /\.xrpt-seg \{[^}]*overflow: hidden/);
  assert.match(css, /\.xrpt-seg-btn \{[^}]*flex: 0 0 auto/);
  assert.doesNotMatch(css, /\.xrpt-seg-btn \{[^}]*min-width: 0/);
});

test('r18 qf-reports: summary service sub-line is styled on screen, not only in the export', () => {
  const css = read('renderer/social/styles/22-explore-rpt.css');
  assert.match(css, /\.rsum-sub \{[^}]*display: block/);
});

test('round 2: compare starters and evidence rail use panel()', () => {
  for (const id of ['xc-p-starters', 'xc-p-comparability', 'xc-p-calc', 'xc-p-limits']) {
    assert.ok(cmp.includes("id: '" + id + "'"), id);
  }
  assert.doesNotMatch(cmp, /sect\('Comparability'\)/);
});

test('round 2: cover notes fold on screen, stay plain text in export', () => {
  assert.match(doc, /rpt-cover-fold/);
  assert.match(doc, /screen: editable/);
});

test('round 2: Meeting mode panel does not repeat the Present button label', () => {
  assert.match(view, /title: 'Meeting mode'/);
});
