'use strict';

// 1.9 Plan A (R12, part 1): the post drawer could never open — state.postDetail
// started null and every setter spread an existing value or wrote null — so it
// was removed. These guards keep it from coming back.
//
// The `postDetail` alternative is narrowed to the dead state key: a bare
// `postDetail` also matches live, non-drawer code (the post page's
// postDetailPage/Sort keys are excluded by the word boundary, but
// `window.api?.v2?.postDetail?.refresh` in screens/content/post/adapter.js and
// the `v2:postDetail:load` IPC channel named in comments are not).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { grepRepo } = require('./helpers/grep-repo.js');

const ROOT = path.join(__dirname, '..');

test('the post drawer is gone', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'renderer/social/layout/post-drawer.js')), false);
  const hits = grepRepo(/renderPostDrawer|layout\/post-drawer|state\.postDetail\b|\bpostDetail: |post-drawer-root/, ['renderer/social'], ['.js']);
  assert.deepEqual(hits, []);
});

test('no .post-drawer rule is left in any partial', () => {
  assert.deepEqual(grepRepo(/\.post-drawer/, ['renderer/social/styles'], ['.css']), []);
});

// R12, part 2: the chart lanes strip had no caller, and the war room and
// Meeting Mode were retired long ago but left names behind.
test('chart lanes are gone', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'renderer/social/components/chart-lanes.js')), false);
  assert.deepEqual(grepRepo(/chart-lanes|eventLanes/, ['renderer/social'], ['.js']), []);
});

test('no war room wording is left in the renderer', () => {
  assert.deepEqual(grepRepo(/war.?room/i, ['renderer/social'], ['.js', '.css']), []);
});

test('no meeting overlay slot is left in app.js', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'renderer/social/app.js'), 'utf8'), /meetingHtmlStr/);
});

test('grepRepo finds every match with a g-flagged regex', () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-grep-'));
  try {
    fs.writeFileSync(path.join(dir, 'f.js'), 'needle\nneedle\n');
    const rel = path.relative(ROOT, dir).split(path.sep).join('/');
    assert.deepEqual(grepRepo(/needle/g, [rel], ['.js']), [`${rel}/f.js:1`, `${rel}/f.js:2`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
