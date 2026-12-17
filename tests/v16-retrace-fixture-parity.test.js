'use strict';

// tests/v16-retrace-fixture-parity.test.js — 2026-10-01 RT-FIX rev1. The 1.6
// data re-trace (docs/RETRACE-1.6.md) found Today's numbers drifting from the
// read models they are built on. The synthetic tests in
// v16-retrace-today-releases.test.js pin the rules; this one pins them
// against the real data SHAPES of the local test fixture, so a future
// read-model change that breaks parity fails loudly:
//   · Today "captures to do" === the workspace capture queue (accountId null)
//   · each artist's Coverage row counts === that artist's coverage summary
//   · Needs-you rows are one per capture and "+N more" = total − rows shown
//
// The fixture (.sa-work/fixtures/test-fixture-clone.sqlite) is opened
// READ-ONLY in place through an `immutable=1` URI (RT-FIX rev2, RTC2-4): no
// copy, nothing written, and no -shm/-wal side files touched on the shared
// file. It is a local working file, not in git: when it is absent the test
// skips AND says so on stderr, so a skip is never read as a pass.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const FIXTURE = path.resolve(__dirname, '..', '.sa-work', 'fixtures', 'test-fixture-clone.sqlite');
const HAVE = fs.existsSync(FIXTURE);
if (!HAVE) process.stderr.write(`v16-retrace-fixture-parity: SKIPPED — fixture parity NOT checked (no ${FIXTURE})\n`);
// immutable=1 is safe only while the fixture has no pending WAL frames (it
// would read past them); the fixture is checkpointed, so its -wal is empty.
function fixtureUri() {
  const u = new URL('file://' + FIXTURE);
  u.searchParams.set('mode', 'ro');
  u.searchParams.set('immutable', '1');
  return u;
}
// The clock the re-trace was pinned to.
const NOW = '2026-09-27T16:05:00Z';

const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));

test('fixture parity · Today captures, Coverage rows and Needs-you agree with the read models', { skip: HAVE ? false : 'no local fixture (.sa-work/fixtures/test-fixture-clone.sqlite)' }, async () => {
  const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
  const Q = require('../electron/v2/read-models/presentation/collection/capture-queue.js');
  // With WAL frames pending an immutable read would miss them: fall back to
  // a plain read-only open (still writes nothing to the database) and say so.
  const wal = FIXTURE + '-wal';
  const walEmpty = !fs.existsSync(wal) || fs.statSync(wal).size === 0;
  if (!walEmpty) process.stderr.write('v16-retrace-fixture-parity: fixture WAL not empty — reading it read-only, not immutable\n');
  const db = new DatabaseSync(walEmpty ? fixtureUri() : FIXTURE, { readOnly: true });
  const prev = globalThis.window;
  try {
    const artists = db.prepare('SELECT id, name FROM accounts WHERE archived_at IS NULL ORDER BY name').all()
      .map((a) => ({ id: a.id, name: a.name }));
    assert.ok(artists.length >= 1);
    globalThis.window = {
      api: {
        v2: { workspace: { load: async () => ({ roster: { now: NOW, artists } }) } },
        briefing: { weekly: async (accountId, o) => B.loadWeeklyBrief(db, { accountId, now: NOW, ...(o || {}) }) },
      },
    };
    const { loadTodayBriefVM } = await R('adapters/today-brief-adapter.js');
    // Task 13: the brief band is gone; the desk tiles carry these counts.
    await R('screens/today/widgets/index.js');
    const { coverageGrid } = await R('screens/today/widgets/desk-coverage.js');
    const { deskCaptureBody } = await R('screens/today/widgets/desk-capture.js');
    const artistCoverageCounts = (chips) => coverageGrid({ coverageByArtist: [{ artistId: 'x', artistName: 'x', chips }], missing: [] }).rows[0].counts;
    const vm = await loadTodayBriefVM({ role: 'writer' });
    const ws = Q.loadCaptureQueue({ db, now: NOW });

    assert.equal(vm.needsYou.captureTotal, ws.items.length, 'Today captures to do = workspace queue');

    for (const entry of vm.coverageByArtist) {
      const brief = B.loadWeeklyBrief(db, { accountId: entry.artistId, now: NOW });
      const s = brief.coverage.summary;
      const c = artistCoverageCounts(entry.chips);
      assert.deepEqual([c.current, c.needs, c.stopped], [s.current, s.needCapture, s.stopped], `${entry.artistName} row = its ⓘ summary`);
    }

    const keys = vm.needsYou.captureNext.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length, 'one Needs-you row per capture');
    if (keys.length) {
      const html = deskCaptureBody(vm.needsYou.captureQueue, { artistId: null, role: 'writer' });
      assert.match(html, new RegExp('data-num-value="' + ws.items.length + '"'));
    }
  } finally {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
    db.close();
  }
});
