'use strict';

// Coverage gap (logic-audit): the GOALS IPC-boundary validators had zero tests.
// validateGoalPayload enforces type/windowUnit consistency, metric_target needs a
// platform + an allowed metricKey, title cap; validateGoalId parses the int id.

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateGoalPayload, validateGoalId } = require('../electron/shared/validate');

test('validateGoalPayload: valid content_cadence passes + sanitizes', () => {
  const out = validateGoalPayload({ type: 'content_cadence', title: '  Post 3x/wk  ', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15', platform: 'tiktok', marker: '#bts' });
  assert.equal(out.type, 'content_cadence');
  assert.equal(out.title, 'Post 3x/wk', 'title trimmed');
  assert.equal(out.target, 3);
  assert.equal(out.windowUnit, 'week');
  assert.equal(out.platform, 'tiktok');
  assert.equal(out.marker, '#bts');
  assert.equal(out.metricKey, '', 'non-metric goal has empty metricKey');
});

test('validateGoalPayload: type ↔ windowUnit consistency is enforced', () => {
  assert.throws(() => validateGoalPayload({ type: 'content_cadence', title: 'x', target: 3, windowUnit: 'deadline', windowAnchor: '2026-06-15' }), /week or month/);
  assert.throws(() => validateGoalPayload({ type: 'placement_target', title: 'x', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' }), /deadline window/);
  assert.throws(() => validateGoalPayload({ type: 'metric_target', title: 'x', target: 3000, windowUnit: 'month', windowAnchor: '2026-06-15', platform: 'spotify', metricKey: 'followers' }), /deadline window/);
});

test('validateGoalPayload: metric_target requires platform + an allowed metricKey', () => {
  assert.throws(() => validateGoalPayload({ type: 'metric_target', title: 'x', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-09-01', metricKey: 'followers' }), /require a platform/);
  assert.throws(() => validateGoalPayload({ type: 'metric_target', title: 'x', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-09-01', platform: 'spotify', metricKey: 'streams' }), /followers or monthly_listeners/);
  const ok = validateGoalPayload({ type: 'metric_target', title: 'Grow', target: 3000, windowUnit: 'deadline', windowAnchor: '2026-09-01', platform: 'spotify', metricKey: 'monthly_listeners' });
  assert.equal(ok.metricKey, 'monthly_listeners');
  assert.equal(ok.platform, 'spotify');
});

test('validateGoalPayload: rejects bad type / target / anchor / oversized title', () => {
  assert.throws(() => validateGoalPayload({ type: 'wat', title: 'x', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' }), /goal type/);
  assert.throws(() => validateGoalPayload({ type: 'content_cadence', title: 'x', target: 0, windowUnit: 'week', windowAnchor: '2026-06-15' }), /positive integer/);
  assert.throws(() => validateGoalPayload({ type: 'content_cadence', title: 'x', target: 2.5, windowUnit: 'week', windowAnchor: '2026-06-15' }), /positive integer/);
  assert.throws(() => validateGoalPayload({ type: 'content_cadence', title: '', target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' }), /title is required/);
  assert.throws(() => validateGoalPayload({ type: 'content_cadence', title: 'x', target: 3, windowUnit: 'week', windowAnchor: 'nope' }), /YYYY-MM-DD/);
  assert.throws(() => validateGoalPayload({ type: 'content_cadence', title: 'a'.repeat(201), target: 3, windowUnit: 'week', windowAnchor: '2026-06-15' }), /exceeds/);
  assert.throws(() => validateGoalPayload(null), /Invalid goal payload/);
});

test('validateGoalId: accepts positive int or numeric string; rejects junk', () => {
  assert.equal(validateGoalId(7), 7);
  assert.equal(validateGoalId('7'), 7);
  assert.throws(() => validateGoalId(0), /Invalid goal id/);
  assert.throws(() => validateGoalId(-1), /Invalid goal id/);
  assert.throws(() => validateGoalId('abc'), /Invalid goal id/);
  assert.throws(() => validateGoalId(2.5), /Invalid goal id/);
  assert.throws(() => validateGoalId(null), /Invalid goal id/);
});
