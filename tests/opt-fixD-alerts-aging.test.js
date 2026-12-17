// 2026-09-24 optimize-16 fix D — the notify tier ages out like Signals.
// Live finding: Elias Thorne's Alerts led with "Rooms I Outgrew crossed
// 10,000 streams on Spotify (Aug 6 2025 → Aug 20 2025)" on a Sep 2026 dataset.
// notifyTierRows() is the one shaper the Alerts card, the bell and its badge
// count read, so the rule lives there. Fails on the pre-fix code.
import test from 'node:test';
import assert from 'node:assert/strict';

const A = await import('../renderer/social/adapters/findings-adapter.js');
const clock = await import('../renderer/social/adapters/_shared/dataset-clock.js');

function row(fp, tier, start, end, extra = {}) {
  return {
    identityFp: fp, tier, status: 'open', presentedTier: tier, detectorId: 'milestone-ladder',
    entity: 'Song ' + fp, platform: 'spotify', metric: 'streams:total', direction: 'up',
    window: end ? { start, end } : null, evidence: [], ...extra,
  };
}

function vmOf(rows) {
  return A.normalizeFindingsVM('max', { read: true, accountId: 'max', generation: 3, passRan: true, findings: rows });
}

const ROWS = [
  row('old', 'notify', '2025-08-06', '2025-08-20'),
  row('fresh', 'notify', '2026-09-01', '2026-09-15'),
  row('nowin', 'notify', null, null),
  row('badge', 'badge', '2026-09-10', '2026-09-21'),
];

test('notifyTierRows drops seats whose window closed >30 days before the dataset clock', () => {
  clock.setDatasetDate('2026-09-21');
  try {
    const rows = A.notifyTierRows(vmOf(ROWS));
    assert.deepEqual(rows.map((r) => r.entity).sort(), ['Song fresh', 'Song nowin'].sort());
    assert.equal(A.olderNotifyCount(vmOf(ROWS)), 1);
    assert.equal(A.NOTIFY_MAX_AGE_DAYS, 30);
  } finally {
    clock.resetDatasetClock();
  }
});

test('before the dataset clock is seeded, the roster\'s own latest window end is the clock', () => {
  clock.resetDatasetClock();
  const rows = A.notifyTierRows(vmOf(ROWS));
  assert.ok(!rows.some((r) => r.entity === 'Song old'), 'a year-old seat is not an alert');
  assert.equal(A.olderNotifyCount(vmOf(ROWS)), 1);
});

test('no reading stays null (never an empty tier)', () => {
  assert.equal(A.notifyTierRows(A.normalizeFindingsVM('max', { read: false })), null);
  assert.equal(A.olderNotifyCount(A.normalizeFindingsVM('max', { read: false })), null);
});
