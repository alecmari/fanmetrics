'use strict';

// optimize-16 · wave 1d · integration (u1d) — THE BELL'S WORTH KNOWING
// (2026-09-25). DESIGN-1.6 §5.1: "Worth knowing: notify-lane findings AND
// unusual jumps". The weekly brief (window.api.briefing.weekly, unit 1.9)
// judges the unusual moves; its CARDS feed the bell for both artists, each as
// its kicker plus the brief's own headline sentence, with the card's door as
// the row's target, under the ONE count the badge prints. Also: the findings
// stamp drops the year for the current year (§4.2 fmtDay).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const MAX = { id: 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7', name: 'Elias Thorne' };
const KIT = { id: '5e92973e-6893-41d2-92bf-581659f7343e', name: 'Delia Marsh' };

// A brief shaped exactly like weekly-brief-read-model.js returns (the fields
// the bell reads): week + cards with kicker, headline and door.
const BRIEF = {
  ok: true,
  week: { from: '2026-09-15', to: '2026-09-21', days: 7 },
  cards: [
    { kind: 'audience', kicker: { platformName: 'Instagram', account: '@eliasthornemusic', kind: 'Audience' },
      headline: 'Instagram followers on @eliasthornemusic rose +8,851, from 27,951 on Sep 14 to 36,802 on Sep 21 (+31.7%).',
      door: { route: 'explore', params: { section: 'audience', platform: 'instagram' }, label: 'Open Instagram in Audience' } },
    { kind: 'release', kicker: { platformName: 'Spotify', account: null, kind: 'Release' },
      headline: '"Pantomime" had 598 Spotify plays in the 7 days to Sep 20 (Spotify\'s own figure).',
      door: { route: 'music', params: { section: 'release', releaseId: '97cf33e3-e299-4985-84be-8d0e94d1b2d7' } } },
    { kind: 'post', kicker: { platformName: 'Facebook', account: 'eliasthornemusic', kind: 'New post' },
      headline: 'The video, posted Sep 16, reached 154,657 views by Sep 21, 136× usual.',
      door: { route: 'content', params: { postId: 1648 } } },
    { kind: 'audience', kicker: null, headline: '   ', door: null },
  ],
};

test('briefUnusualRows: every card is an unusual move → kicker + the brief\'s own sentence + its door', async () => {
  const { briefUnusualRows, kickerText } = await import(url('layout/bell-model.js'));
  const rows = briefUnusualRows(BRIEF);
  assert.equal(rows.length, 3, 'a card without a sentence is dropped, never filled');
  assert.equal(rows[0].ttl, BRIEF.cards[0].headline, 'the sentence is the read model\'s, verbatim');
  assert.equal(rows[0].kicker, 'Audience · Instagram · @eliasthornemusic');
  assert.deepEqual(rows[0].target, { route: 'explore', seg: 'audience' });
  assert.deepEqual(rows[1].target, { route: 'music', releaseId: '97cf33e3-e299-4985-84be-8d0e94d1b2d7' });
  assert.deepEqual(rows[2].target, { route: 'content', postId: '1648' });
  for (const r of rows) assert.equal(r.windowEnd, '2026-09-21', 'seen is judged against the brief\'s week end');
  assert.equal(kickerText({ kind: 'Release', platformName: 'Spotify', account: null }), 'Release · Spotify');
  assert.equal(kickerText(null), null);
  assert.equal(briefUnusualRows(null), null, 'no brief → null (absent), never an empty "nothing unusual"');
});

test('readWeeklyBrief: feature-detected, never throws, refuses an error envelope', async () => {
  const { readWeeklyBrief } = await import(url('layout/bell-model.js'));
  assert.equal(await readWeeklyBrief(null, MAX.id), null);
  assert.equal(await readWeeklyBrief({}, MAX.id), null);
  const calls = [];
  const api = { briefing: { weekly: async (id, opts) => { calls.push([id, opts]); return BRIEF; } } };
  assert.equal(await readWeeklyBrief(api, MAX.id, 'writer'), BRIEF);
  assert.equal(await readWeeklyBrief(api, MAX.id, 'reader'), BRIEF);
  assert.deepEqual(calls, [[MAX.id, null], [MAX.id, { role: 'reader' }]], 'preload shape: weekly(accountId, opts)');
  assert.equal(await readWeeklyBrief({ briefing: { weekly: async () => ({ error: 'x', code: 'E' }) } }, MAX.id), null);
  assert.equal(await readWeeklyBrief({ briefing: { weekly: async () => { throw new Error('boom'); } } }, MAX.id), null);
});

test('buildBellModel: unusual moves join Worth knowing for BOTH artists under the ONE count; Mark all seen clears them', async () => {
  const { buildBellModel, bellCount, briefUnusualRows, markAllSeen } = await import(url('layout/bell-model.js'));
  const lanes = {
    [MAX.id]: { rows: [{ ttl: 'Amber Signal crossed 1,000 streams', windowEnd: '2026-08-31', act: { route: 'music' } }], tooSmall: 4, unusual: briefUnusualRows(BRIEF) },
    [KIT.id]: { rows: [], tooSmall: 0, unusual: [{ ttl: 'Delia post 2.9× usual', kicker: 'New post · Facebook', target: { route: 'content', postId: '1655' }, windowEnd: '2026-09-24' }] },
  };
  const m = buildBellModel({ artists: [MAX, KIT], lanes, queue: null, collectRole: 'writer', seen: { at: null, marks: {} } });
  const worth = m.groups.find((g) => g.id === 'worth').rows;
  assert.equal(worth.length, 5, '1 finding + 3 Elias cards + 1 Delia card');
  assert.ok(worth.some((r) => r.artistId === KIT.id), 'both artists');
  const unusual = worth.filter((r) => r.source === 'unusual');
  assert.equal(unusual.length, 4);
  for (const r of unusual) {
    const who = r.artistId === MAX.id ? 'Elias Thorne' : 'Delia Marsh';
    assert.ok(r.sub.startsWith(who + ' · '), `the row names whose it is: ${r.sub}`);
  }
  assert.deepEqual(worth.map((r) => r.artistId), [MAX.id, KIT.id, MAX.id, MAX.id, MAX.id], 'round-robin in roster order');
  assert.equal(m.count, 5, 'every unseen Worth-knowing row counts, findings and unusual moves alike');
  assert.equal(bellCount(m), m.count, 'badge and header print the same number');
  // Mark all seen: findings and brief rows each move their OWN mark
  // (2026-09-25 optimize-16 w1d fix round), so nothing stays "new" and
  // neither mark covers the other.
  const seen = markAllSeen(lanes, '2026-09-25T00:00:00Z');
  assert.equal(seen.marks[MAX.id], '2026-08-31', 'the findings mark is the newest finding window end');
  assert.equal(seen.briefMarks[MAX.id], '2026-09-21', 'the brief mark is the brief week end');
  assert.equal(seen.marks[KIT.id], undefined, 'no findings rows, no findings mark');
  assert.equal(seen.briefMarks[KIT.id], '2026-09-24');
  const after = buildBellModel({ artists: [MAX, KIT], lanes, queue: null, collectRole: 'writer', seen });
  assert.equal(after.count, 0);
  // No brief read for an artist: no unusual rows, and the count is unchanged by absence.
  const noBrief = buildBellModel({ artists: [MAX], lanes: { [MAX.id]: { rows: [], tooSmall: 0, unusual: null } }, queue: null, collectRole: 'writer', seen: { at: null, marks: {} } });
  assert.equal(noBrief.count, 0);
  assert.equal(noBrief.quiet.length, 1, 'a quiet line, never an invented row');
});

test('shell: a brief row carries its door (release / post / segment) to open-artist-at, escaped', async () => {
  const { renderShell } = await import(url('layout/shell.js'));
  const { buildBellModel, briefUnusualRows } = await import(url('layout/bell-model.js'));
  const bell = buildBellModel({ artists: [MAX], lanes: { [MAX.id]: { rows: [], tooSmall: 0, unusual: briefUnusualRows(BRIEF) } }, queue: null, collectRole: 'writer', seen: { at: null, marks: {} } });
  const html = renderShell({
    workspace: { artists: [MAX], user: { name: 'A', role: 'Admin' } }, route: 'today', activeArtistId: MAX.id, bodyHtml: '', themeMode: 'dark',
    theme: { mode: 'dark' }, notice: null, activity: null, org: null, bell, notifMenuOpen: true,
  });
  assert.match(html, /data-action="open-artist-at" data-artist-id="a622d8bb-ad69-45db-a80e-7bb7b7547ce7" data-route="music" data-release-id="97cf33e3-e299-4985-84be-8d0e94d1b2d7"/);
  assert.match(html, /data-route="content" data-post-id="1648"/);
  assert.match(html, /data-route="explore" data-seg="audience"/);
  assert.match(html, /&quot;Pantomime&quot; had 598 Spotify plays/, 'the sentence is escaped');
});

test('app.js: the bell reads each artist\'s brief (cached, not per navigation) and open-artist-at honours the door', () => {
  const app = read('app.js');
  const fn = app.slice(app.indexOf('async function refreshNotifyBell()'), app.indexOf('function _bellModelNow()'));
  assert.match(fn, /readWeeklyBrief\(typeof window !== 'undefined' \? window\.api : null, a\.id, role\)/);
  assert.match(fn, /briefUnusualRows\(brief\)/);
  assert.match(fn, /Date\.now\(\) - hit\.at > BRIEF_BELL_TTL_MS/, 'a heavy read, re-read at most every TTL');
  assert.match(app, /const BRIEF_BELL_TTL_MS = 10 \* 60 \* 1000;/);
  assert.match(app, /releaseId: target\.dataset\.releaseId \|\| null,\s*postId: target\.dataset\.postId \|\| null,/);
  const open = app.slice(app.indexOf('async function openArtistAtTarget('), app.indexOf('function _dispatchSynthetic('));
  assert.match(open, /if \(dest === 'music' && releaseId\) \{[\s\S]*?_dispatchSynthetic\('open-release', \{ releaseId \}\);/);
  assert.match(open, /if \(dest === 'content' && postId\) \{[\s\S]*?_dispatchSynthetic\('open-post', \{ postId \}\);/);
});

test('findings stamp (the bell sub-line): §4.2 fmtDay — no year for this year', async () => {
  const src = read('adapters/findings-adapter.js');
  assert.match(src, /stamp: f\.window \? fmtDay\(f\.window\.end, \{ absent: null \}\) : null,/);
  const { fmtDay } = await import(url('lib/passport-format.js'));
  assert.equal(fmtDay('2026-08-31', { currentYear: 2026 }), 'Aug 31');
  assert.equal(fmtDay('2025-08-31', { currentYear: 2026 }), 'Aug 31, 2025');
  assert.equal(fmtDay(null, { absent: null }), null);
});

test('release page copy no longer promises the retired context strip', () => {
  const h = read('screens/music/release/handlers.js');
  const v = read('screens/music/release/view.js');
  // 2026-09-27 optimize-16 w2c: the release page's Campaign control and its
  // 'campaign-start' action are removed (replaced by the release window), so
  // the toast no longer exists; the copy check below still holds.
  assert.doesNotMatch(h.replace(/\/\/.*$/gm, ''), /'campaign-start'/);
  for (const s of [h, v]) assert.doesNotMatch(s.replace(/\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, ''), /context strip/);
});
