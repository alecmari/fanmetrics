'use strict';

// 1.6 B6 #42 (2026-09-30): Pitching leads with the last 90 days vs the
// previous 90 (acceptances + THE one rate, accepted ÷ decided) and the oldest
// waiting pitch (curator, age, link). Counted back from the pitch dataset
// clock, never today. On a VACUUM INTO copy of the frozen clone fixture through
// the real read model + adapter, recomputed independently from the rows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { CLONE_FIXTURE, HAVE_CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-b6-pitch-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const r = require.resolve('electron-log');
  require.cache[r] = { id: r, filename: r, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

process.on('exit', () => {
  try { require('../electron/v2/db/index').closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const skip = HAVE_CLONE_FIXTURE ? false : CLONE_FIXTURE_SKIP;
const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));

function copyFixture() {
  const dest = path.join(TEST_BASE, `fx-${Date.now()}.sqlite`);
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { src.close(); }
  return dest;
}

let _vm = null;
async function maxVm() {
  if (_vm) return _vm;
  const { bootstrap } = require('../electron/v2/db/index');
  bootstrap(copyFixture());
  const RM = require('../electron/v2/read-models/playlisting-read-model');
  globalThis.window = { api: { v2: { playlisting: { load: async (id) => RM.loadPlaylisting(id) } } } };
  const A = await R('screens/music/pitching/adapter.js');
  _vm = await A.loadPlaylistingVM(MAX);
  return _vm;
}

test('#42: 90 vs 90 on the fixture equals an independent recount by pitch date from the dataset clock', { skip }, async () => {
  const vm = await maxVm();
  const C = await R('screens/music/pitching/compute.js');
  const I = await R('adapters/curator-identity.js');
  const rows = vm.submissions;
  assert.ok(rows.length > 20);
  const lead = C.pitchLead(rows, { clock: vm.pitchesClock || null });
  assert.equal(lead.ok, true);
  // The clock is the slice clock filterRows uses for "Last 90 days".
  const slice = C.filterRows(rows, { window: '90d' });
  assert.equal(lead.asOf, slice.datasetClockIso);
  assert.equal(lead.last.pitched, slice.length, 'last 90 days = the Log’s own "Last 90 days" window');
  // Independent recount.
  const cut1 = I.addDaysIso(lead.asOf, -90);
  const cut2 = I.addDaysIso(lead.asOf, -180);
  const cnt = (pred) => {
    const t = { pitched: 0, accepted: 0, rejected: 0 };
    for (const r of rows) {
      const d = I.parsePitchDate(r.datePitched);
      if (!d || !pred(d)) continue;
      t.pitched += 1;
      if (r.statusKey === 'accepted') t.accepted += 1;
      if (r.statusKey === 'rejected') t.rejected += 1;
    }
    return t;
  };
  const L = cnt((d) => d >= cut1 && d <= lead.asOf);
  const P = cnt((d) => d >= cut2 && d < cut1);
  for (const [got, want] of [[lead.last, L], [lead.prev, P]]) {
    assert.equal(got.pitched, want.pitched);
    assert.equal(got.accepted, want.accepted);
    assert.equal(got.rejected, want.rejected);
    const decided = want.accepted + want.rejected;
    assert.equal(got.rate, decided ? Math.round((want.accepted / decided) * 1000) / 10 : null);
  }
  // ONE rate definition: the same as the summary card on the same slice.
  const card = C.computeSummary(slice).find((c) => c.label === 'Acceptance rate');
  assert.equal(card.sub, `${lead.last.accepted}/${lead.last.decided}`);
  const undated = rows.filter((r) => !I.parsePitchDate(r.datePitched)).length;
  assert.equal(lead.undated, undated, 'undated pitches are counted, in neither window');
  // Oldest waiting: the earliest dated pending pitch, its age from the clock.
  const pend = rows.filter((r) => r.statusKey !== 'accepted' && r.statusKey !== 'rejected' && I.parsePitchDate(r.datePitched))
    .map((r) => I.parsePitchDate(r.datePitched)).sort();
  if (pend.length) {
    assert.equal(lead.oldest.datePitched, pend[0]);
    assert.equal(lead.oldest.ageDays, I.daysBetweenIso(pend[0], lead.asOf));
  } else {
    assert.equal(lead.oldest, null);
  }
});

test('#42: synthetic — windows, one rate, oldest waiting with its link; no clock → "—" with its reason', async () => {
  const C = await R('screens/music/pitching/compute.js');
  const row = (id, d, s, extra = {}) => ({ id, datePitched: d, statusKey: s, curator: `C${id}`, curatorShown: `C${id}`, playlist: `P${id}`, playlistUrl: '', platformName: 'SubmitHub', ...extra });
  const rows = [
    row(1, '2026-09-01', 'accepted'), row(2, '2026-08-20', 'rejected'), row(3, '2026-07-10', 'accepted'),
    row(4, '2026-05-01', 'pending', { playlistUrl: 'https://open.spotify.com/playlist/x' }), row(5, '2026-04-20', 'rejected'),
    row(6, '—', 'accepted'), row(7, '2026-09-10', 'pending'),
  ];
  const lead = C.pitchLead(rows, { clock: { newestCapture: '2026-09-15', basis: 'capture' } });
  assert.equal(lead.asOf, '2026-09-15');
  assert.deepEqual([lead.last.pitched, lead.last.accepted, lead.last.decided, lead.last.rate], [4, 2, 3, 66.7]);
  assert.deepEqual([lead.prev.pitched, lead.prev.accepted, lead.prev.decided, lead.prev.rate], [2, 0, 1, 0]);
  assert.equal(lead.undated, 1);
  assert.equal(lead.oldest.id, 4);
  assert.equal(lead.oldest.ageDays, 137);
  assert.equal(lead.oldest.url, 'https://open.spotify.com/playlist/x');
  const V = await R('screens/music/pitching/view.js');
  const html = V.renderPitchLead(lead);
  assert.match(html, /Last 90 days/);
  assert.match(html, /66\.7%/);
  assert.match(html, /Oldest waiting/);
  assert.match(html, /137 d/);
  assert.match(html, /data-action="open-link" data-url="https:\/\/open\.spotify\.com\/playlist\/x"/);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  const none = C.pitchLead([row(1, '—', 'pending')], {});
  assert.equal(none.ok, false);
  const nh = V.renderPitchLead(none);
  assert.match(nh, /—/);
  // 1.9 Plan D Task 11 (S15): the reason is a visible quiet line, not a tip.
  assert.match(nh, /<p class="ptc-lead__fact">No pitch capture or pitch date is on file/);
  // Escaped curator.
  const evil = C.pitchLead([row(9, '2026-09-01', 'pending', { curatorShown: '<img src=x>' })], { clock: { newestCapture: '2026-09-15', basis: 'capture' } });
  assert.ok(!V.renderPitchLead(evil).includes('<img src=x>'));
});

test('#42: the Follow-ups page leads with the figure', { skip }, async () => {
  const vm = await maxVm();
  const V = await R('screens/music/pitching/view.js');
  const html = V.renderPlaylistingView(vm, { activeArtistId: MAX, artistName: 'Elias' }, { now: Date.parse('2026-09-20T12:00:00Z') });
  const i = html.indexOf('class="ptc-lead');
  assert.ok(i > 0);
  assert.ok(i < html.indexOf('class="ptc-body"') + 200, 'first thing in the body');
});
