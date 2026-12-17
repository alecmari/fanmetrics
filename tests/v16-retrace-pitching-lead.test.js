'use strict';

// tests/v16-retrace-pitching-lead.test.js — 2026-10-01 RT-FIX content-5
// (docs/RETRACE-1.6.md). Pitching's "Oldest waiting" skipped every pending
// pitch with no pitch date before the oldest test ran, then labelled the
// oldest DATED one "Oldest waiting" with nothing beside it — a floor shown as
// a fact while undated pitches (age unknown, maybe far older) were waiting.
//
// A SYNTHETIC database built by the real migration runner (bootstrap), read
// through the real playlisting read model + adapter + compute + view. Rows are
// test fixtures ("Artist One", round dates); nothing here is a product value.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v16-retrace-pitch-'));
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

const ONE = 'acc-one';
const R = (rel) => import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel));

let _vm = null;
async function vm() {
  if (_vm) return _vm;
  const { bootstrap } = require('../electron/v2/db/index');
  const db = bootstrap(path.join(TEST_BASE, 'synthetic.sqlite'));
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ONE, 'Artist One', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z');
  const ins = db.prepare('INSERT INTO pitch_submissions (account_id, platform_key, curator_name, playlist_name, track_title, status, date_pitched) VALUES (?,?,?,?,?,?,?)');
  // Two dated pending pitches (Jul 10 is the oldest DATED one), three pending
  // with no pitch date, and decided pitches that set the dataset clock.
  ins.run(ONE, 'dailyplaylists', 'Curator A', 'List A', 'Song One', 'pending', '2026-07-10');
  ins.run(ONE, 'dailyplaylists', 'Curator B', 'List B', 'Song One', 'pending', '2026-07-12');
  ins.run(ONE, 'submithub', 'Curator C', 'List C', 'Song Two', 'pending', null);
  ins.run(ONE, 'submithub', 'Curator D', 'List D', 'Song Two', 'pending', null);
  // RTC-3: SubmitHub stores some pending pitches' age only as relative text
  // in date_resolved (playlisting-read-model.js → relativeAge).
  db.prepare("UPDATE pitch_submissions SET date_resolved = 'a year ago' WHERE curator_name = 'Curator C'").run();
  db.prepare("UPDATE pitch_submissions SET date_resolved = '4 months ago' WHERE curator_name = 'Curator D'").run();
  ins.run(ONE, 'submithub', 'Curator E', 'List E', 'Song Two', 'pending', '');
  ins.run(ONE, 'submithub', 'Curator F', 'List F', 'Song Two', 'accepted', null);
  ins.run(ONE, 'dailyplaylists', 'Curator G', 'List G', 'Song One', 'accepted', '2026-07-16');
  ins.run(ONE, 'dailyplaylists', 'Curator H', 'List H', 'Song One', 'rejected', '2026-07-14');
  const RM = require('../electron/v2/read-models/playlisting-read-model');
  globalThis.window = { api: { v2: { playlisting: { load: async (id) => RM.loadPlaylisting(id) } } } };
  const A = await R('screens/music/pitching/adapter.js');
  _vm = await A.loadPlaylistingVM(ONE);
  return _vm;
}

test('content-5 · pitchLead counts the waiting pitches with no date; oldest is the oldest DATED one', async () => {
  const v = await vm();
  const C = await R('screens/music/pitching/compute.js');
  const I = await R('adapters/curator-identity.js');
  const rows = v.submissions;
  const undatedPending = rows.filter((r) => r.statusKey !== 'accepted' && r.statusKey !== 'rejected' && !I.parsePitchDate(r.datePitched)).length;
  assert.equal(undatedPending, 3, 'the synthetic DB reproduces undated waiting pitches');
  const lead = C.pitchLead(rows, { clock: v.pitchesClock || null });
  assert.equal(lead.ok, true);
  assert.equal(lead.undatedPending, 3);
  assert.equal(lead.undated, 4, 'undated still counts every undated pitch (the accepted one too)');
  assert.equal(lead.oldest.datePitched, '2026-07-10');
});

test('content-5 · the lead card says the figure is the oldest DATED wait and how many wait with no date', async () => {
  const v = await vm();
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const html = renderPitchLead(C.pitchLead(v.submissions, { clock: v.pitchesClock || null }));
  assert.match(html, /<span class="ptc-lead__lab">Oldest dated waiting<\/span>/);
  assert.doesNotMatch(html, />Oldest waiting</, 'never an unqualified "Oldest waiting" over a floor');
  assert.match(html, /\+3 waiting with no date/);
  assert.match(html, /3 more waiting pitches have no pitch date/);
});

test('content-5 · with no undated waiting pitch the label stays "Oldest waiting"; with only undated ones it says so', async () => {
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const row = (id, d, s) => ({ id, datePitched: d, statusKey: s, curator: `C${id}`, curatorShown: `C${id}`, playlist: `P${id}`, playlistUrl: '', platformName: 'SubmitHub' });
  const clock = { clock: { newestCapture: '2026-09-15', basis: 'capture' } };
  const dated = C.pitchLead([row(1, '2026-09-01', 'pending'), row(2, '—', 'accepted')], clock);
  assert.equal(dated.undatedPending, 0);
  const h1 = renderPitchLead(dated);
  assert.match(h1, /<span class="ptc-lead__lab">Oldest waiting<\/span>/);
  assert.doesNotMatch(h1, /waiting with no date/);
  const onlyUndated = C.pitchLead([row(1, '2026-09-01', 'accepted'), row(2, '—', 'pending')], clock);
  assert.equal(onlyUndated.oldest, null);
  assert.equal(onlyUndated.undatedPending, 1);
  const h2 = renderPitchLead(onlyUndated);
  // 1.9 Plan D Task 11: the missing figure is the kit's gap mark.
  assert.match(h2, /<span class="ptc-lead__big n"><span class="kit-gap" role="img" aria-label="No pitch date">—<\/span><\/span>/);
  assert.match(h2, /\+1 waiting with no date/);
});

test('content-5 · RTC-3: the oldest stored relative age of the undated waiting pitches is named, never called unknown', async () => {
  const v = await vm();
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const lead = C.pitchLead(v.submissions, { clock: v.pitchesClock || null });
  assert.deepEqual(lead.undatedPendingAges.map((a) => a.text).sort(), ['4 months ago', 'a year ago']);
  const html = renderPitchLead(lead, { truth: v.truth || null });
  // RTC2-1: Curator E waits with no date AND no relative age, so the note is
  // "oldest known" and says one has no age (it could be older still).
  assert.match(html, /\+3 waiting with no date \(oldest known ≈ a year ago · 1 with no age\)/);
  assert.match(html, /2 of them carry the site(&#39;|&#x27;|')s own relative age; the oldest site-given age reads &quot;a year ago&quot; on SubmitHub/);
  assert.match(html, /not a pitch date\. 1 has no age at all, so its age is unknown and could be older/);
  assert.doesNotMatch(html, /The oldest of them/, 'never "oldest of them" over a subset');
});

// Rows shaped like the adapter's submissions, for the compute → view checks.
const sub = (id, d, s, rel, pk) => ({ id, datePitched: d, statusKey: s, relativeAge: rel || null, platformKey: pk || 'submithub', curator: `C${id}`, curatorShown: `C${id}`, playlist: `P${id}`, playlistUrl: '', platformName: 'SubmitHub' });
const CLOCK = { clock: { newestCapture: '2026-09-15', basis: 'capture' } };

test('content-5 · RTC2-1 critic repro: 1 aged + 5 unaged undated waiting pitches never read as "oldest ≈ 2 days ago"', async () => {
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const rows = [sub(1, '2026-09-01', 'pending'), sub(2, '—', 'pending', '2 days ago')];
  for (let i = 3; i < 8; i++) rows.push(sub(i, '—', 'pending'));
  const html = renderPitchLead(C.pitchLead(rows, CLOCK));
  assert.match(html, /\+6 waiting with no date \(oldest known ≈ 2 days ago · 5 with no age\)/);
  assert.doesNotMatch(html, /\(oldest ≈/, 'an unqualified "oldest" over a subset is the content-5 defect again');
  assert.match(html, /1 of them carries the site(&#39;|&#x27;|')s own relative age/);
  assert.match(html, /5 have no age at all, so their age is unknown and could be older/);
});

test('content-5 · RTC2-1: when every undated waiting pitch has an age, the note says plain "oldest" with no unknown count', async () => {
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const html = renderPitchLead(C.pitchLead([sub(1, '2026-09-01', 'pending'), sub(2, '—', 'pending', '3 weeks ago'), sub(3, '—', 'pending', 'a week ago')], CLOCK));
  assert.match(html, /\+2 waiting with no date \(oldest ≈ 3 weeks ago\)/);
  assert.match(html, /The oldest site-given age among them reads &quot;3 weeks ago&quot;/);
  assert.doesNotMatch(html, /no age at all|age is unknown/);
});

test('content-5 · RTC2-2: ages from different captures rank by their anchor, and the card names the capture day', async () => {
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const lead = C.pitchLead([sub(1, '2026-09-01', 'pending'), sub(2, '—', 'pending', '5 months ago', 'submithub'), sub(3, '—', 'pending', '4 months ago', 'groover')], CLOCK);
  // 5 months before Sep 15 is April; 4 months before Jan 1 is September of
  // the year before — the smaller day count is the OLDER pitch.
  const truth = { submithub: { capturedAt: '2026-09-15T12:00:00Z' }, groover: { capturedAt: '2026-01-01T12:00:00Z' } };
  const html = renderPitchLead(lead, { truth, now: new Date('2026-09-20T12:00:00Z') });
  assert.match(html, /\(oldest ≈ 4 months before Jan 1\)/);
  assert.match(html, /reads &quot;4 months ago&quot; on Groover \(about 4 months before Jan 1\)/);
  // Without capture dates the ages cannot be anchored: rank by age, show the site's text.
  assert.match(renderPitchLead(lead), /\(oldest ≈ 5 months ago\)/);
});

test('content-5 · RTC-3: with no relative age on file the tooltip still says the age is unknown', async () => {
  const C = await R('screens/music/pitching/compute.js');
  const { renderPitchLead } = await R('screens/music/pitching/view.js');
  const row = (id, d, s, rel) => ({ id, datePitched: d, statusKey: s, relativeAge: rel || null, platformKey: 'submithub', curator: `C${id}`, curatorShown: `C${id}`, playlist: `P${id}`, playlistUrl: '', platformName: 'SubmitHub' });
  const clock = { clock: { newestCapture: '2026-09-15', basis: 'capture' } };
  const lead = C.pitchLead([row(1, '2026-09-01', 'pending'), row(2, '—', 'pending'), row(3, '—', 'pending', 'not an age')], clock);
  assert.equal(lead.undatedPending, 2);
  const html = renderPitchLead(lead);
  assert.match(html, /\+2 waiting with no date</);
  assert.match(html, /age is unknown and could be older/);
});
