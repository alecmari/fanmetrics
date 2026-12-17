'use strict';

// tests/opt-questions-library.test.js — 2026-09-27 optimize-16: the owner-
// approved Questions library (.sa-work/mocks/questions/).
//
//   1 · the twelve stored-data questions, each shaped from the EXISTING read
//       models on the frozen clone fixture (tests/_clone-fixture.cjs
//       CLONE_FIXTURE, copied with VACUUM INTO — never opened for writing).
//       Skips visibly when the fixture is not on this machine.
//   2 · honesty on empty payloads: an empty answer, never a 0.
//   3 · the toolbar's Questions button and the ⌘K palette's last row.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-questions-library-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* best effort */ }

const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');
if (CLONE_FIXTURE_SKIP) process.stderr.write(`[questions library] ${CLONE_FIXTURE_SKIP}\n`);
const skip = CLONE_FIXTURE_SKIP;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';

const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));
const RM = (m) => require(path.resolve(ROOT, 'electron', 'v2', 'read-models', m));

let _src = null;
/** Every source the library reads, from the read models the IPC channels call. */
function fixtureSources() {
  if (_src) return _src;
  const { bootstrap } = require('../electron/v2/db/index');
  const copy = path.join(TEST_BASE, 'clone.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const src = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try { src.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`); } finally { src.close(); }
  bootstrap(copy);
  const D = RM('discography-read-model');
  const A = RM('audience-read-model');
  const P = RM('post-history-read-model');
  const paged = (rangeDays) => {
    const posts = [];
    for (let offset = 0; offset < 3000; offset += 500) {
      const r = P.loadPostHistory(MAX, { rangeDays, limit: 500, offset, sort: 'recent' });
      posts.push(...r.posts);
      if (r.posts.length < 500) break;
    }
    return { posts };
  };
  _src = {
    disco: {
      w7: { releases: D.loadDiscography(MAX, { windowDays: 7 }).releases },
      w28: { releases: D.loadDiscography(MAX, { windowDays: 28 }).releases },
      w56: { releases: D.loadDiscography(MAX, { windowDays: 56 }).releases },
      w90: { releases: D.loadDiscography(MAX, { windowDays: 90 }).releases },
    },
    trends: RM('trends-read-model').loadTrends(MAX, { rangeDays: 90 }),
    audience: {
      geo: A.loadAudienceGeo(MAX, { includeWindows: true, windowLimit: 40 }),
      demographics: A.loadAudienceDemographics(MAX, { includeWindows: true, windowLimit: 40 }),
    },
    posts180: paged(180),
    posts90: paged(90),
    commentsIntel: RM('comment-intel-read-model').loadCommentIntel(MAX, { depth: true }),
    pitchRoi: RM('pitch-roi-read-model').loadPitchRoi(MAX, {}),
    playlisting: RM('playlisting-read-model').loadPlaylisting(MAX, {}),
  };
  return _src;
}
async function answer(id) {
  const { answerQuestion } = await esm('screens', 'explore', 'questions', 'catalog.js');
  const a = answerQuestion(id, fixtureSources());
  assert.equal(a.status, 'ok', `${id} answers on the fixture`);
  assert.ok(a.fig && a.sentence && a.method, `${id} has a figure, a sentence and a method`);
  assert.ok(a.bars.length || (a.series && a.series.length), `${id} has a chart`);
  return a;
}

// ── 1 · the twelve questions on the fixture ──────────────────────────────────

test('Releases · which song gained the most streams: the COMBINED gain across services, with the per-service breakdown', { skip }, async () => {
  const a = await answer('rel-week-top');
  assert.equal(a.fig, '+1,881');
  assert.equal(a.subject, 'Paper Lanterns');
  assert.equal(a.unit, 'streams across 5 of 6 services');
  assert.match(a.win, /^Sep 12 → Sep 21 · over 7–8 days/);
  assert.match(a.sentence, /Spotify \+1,324 \(8 days, through Sep 20\)/);
  assert.match(a.sentence, /YouTube Music \+300/);
  assert.match(a.sentence, /Not counted — SoundCloud: not read in the latest window \(last read May 25\)/);
  assert.equal(a.breakdown.reduce((n, x) => n + x.gain, 0), 1881, 'the breakdown adds up to the headline');
  assert.deepEqual(a.bars.slice(1, 3).map((b) => b.fig), ['+1,452', '+970']);
  assert.ok(!/Spotify only|leading service|never added/.test(a.sentence + a.method));
});

test('Releases · still picking up pace after 90 days: two named 28-day windows, combined across services', { skip }, async () => {
  const a = await answer('rel-still-growing');
  assert.equal(a.fig, '5 of 6');
  assert.match(a.sentence, /Amber Signal leads with 3,436 against 819, combined across 4 of 6 services \(Apple Music, SoundCloud not measured in both windows/);
  assert.match(a.win, /→ .* vs .* → .*· combined across services/);
  assert.match(a.method, /at least 90 days past release/);
  assert.ok(!/because|caused|drove/i.test(a.sentence));
});

test('Releases · share of the lifetime total from the last 90 days: combined across services', { skip }, async () => {
  const a = await answer('rel-share-90');
  // numbers-17: only services read over ~90 days are added (Spotify 91d, YouTube Music, Pandora); 7-day lanes are named, not summed.
  assert.equal(a.fig, '62%');
  assert.equal(a.subject, 'September (feat. Ava Lindqvist)');
  assert.equal(a.unit, 'of September (feat. Ava Lindqvist)’s streams across 3 of 6 services');
  assert.match(a.sentence, /\(14,102 of 22,866\)/);
  assert.match(a.sentence, /Apple Music: read over a shorter window/);
  assert.match(a.sentence, /\d[\d,]* of \d[\d,]*\) across \d+( of \d+)? services/);
  assert.match(a.method, /left out and named/);
  assert.ok(a.breakdown.length >= 1, 'the per-service breakdown is carried');
});

test('Audience · accounts that grew most this month: IG @eliasthornemusic +8,858, per account, YouTube ≈', { skip }, async () => {
  const a = await answer('aud-accounts-month');
  assert.equal(a.fig, '+8,858');
  assert.equal(a.subject, 'Instagram @eliasthornemusic');
  assert.equal(a.approx, false);
  assert.match(a.sentence, /27,944 on Aug 18 to 36,802 on Sep 21 \(\+31\.7%\)/);
  assert.match(a.method, /never added together/);
  assert.match(a.method, /basis changed/, 'Facebook (page likes → followers) is left out and said so');
  assert.ok(a.bars.filter((b) => /^YouTube @/.test(b.label)).every((b) => b.fig.startsWith('≈')), 'rounded YouTube counts carry ≈');
});

test('Audience · where new Spotify listeners come from: US +159 across two named 28-day windows', { skip }, async () => {
  const a = await answer('aud-geo-new');
  assert.equal(a.fig, '+159');
  assert.equal(a.subject, 'US');
  assert.match(a.win, /28-day windows to Aug 17 and Sep 20 · Spotify/);
  assert.match(a.method, /not new people/);
});

test('Audience · new Spotify listeners in the last 28 days: 1,377, with its capture series', { skip }, async () => {
  const a = await answer('aud-new-listeners');
  assert.equal(a.fig, '1,377');
  assert.ok(a.series.length >= 2);
  assert.ok(a.series.every((p) => Number.isFinite(p.v)), 'no absent reading becomes a 0 point');
});

test('Content · post types by platform: Reels median 59,640 views on one account, Facebook 0s excluded', { skip }, async () => {
  const a = await answer('con-post-types');
  assert.equal(a.fig, '59,640');
  assert.match(a.unit, /Reels/);
  assert.match(a.subject, /^Instagram @themrsynthman$/);
  assert.match(a.method, /inside one account only/);
});

test('Content · most comments: 662 on the Instagram Dubré post, one leader per account', { skip }, async () => {
  const a = await answer('con-top-comments');
  assert.equal(a.fig, '662');
  assert.match(a.subject, /^Instagram @eliasthornemusic · Sep 15$/);
  const accounts = a.bars.map((b) => b.sub);
  assert.equal(new Set(accounts).size, accounts.length, 'one row per account, never summed');
});

test('Content · regular commenters: people on 5+ posts, shown as Fan A…, never handles', { skip }, async () => {
  const a = await answer('con-regulars');
  const src = fixtureSources();
  const reg = src.commentsIntel.regulars;
  assert.equal(a.fig, String(reg.rows.length + reg.more));
  assert.match(a.sentence, new RegExp(`commented on ${reg.rows[0].posts}\\.$`));
  assert.equal(a.bars[0].label, 'Fan A');
  for (const r of reg.rows) assert.ok(!JSON.stringify(a).includes(r.author), 'no commenter handle is shown');
});

test('Pitching · song with the most placements: counted from the DEDUPED pitch list', { skip }, async () => {
  const a = await answer('pit-song-placements');
  const pl = fixtureSources().playlisting;
  const accepted = pl.submissions.filter((s) => s.status === 'accepted' && /^middle of nowhere$/i.test(String(s.trackTitle || '').replace(/\s+/g, ' ').trim())).length;
  assert.equal(a.subject, 'Middle of Nowhere');
  assert.equal(a.fig, String(accepted));
  assert.ok(!a.approx, 'deduped counts are exact, so no ≈');
  assert.match(a.method, /duplicate rows are folded/);
});

test('Pitching · which service says yes most often: per service, pending excluded, never pooled', { skip }, async () => {
  const a = await answer('pit-service-rate');
  const per = fixtureSources().pitchRoi.funnel.perPlatform;
  const ranked = per.filter((p) => p.accepted + p.rejected >= 10).map((p) => ({ l: p.label, r: p.accepted / (p.accepted + p.rejected) })).sort((x, y) => y.r - x.r);
  assert.equal(a.subject, ranked[0].l);
  assert.equal(a.fig, `${Math.round(ranked[0].r * 100)}%`);
  assert.match(a.method, /Pending pitches are left out/);
  assert.match(a.method, /never pooled/);
});

test('Pitching · pitches waiting longest: dated ones ranked, undated shown as "date unknown", never 0 days', { skip }, async () => {
  const a = await answer('pit-waiting');
  assert.match(a.fig, /^\d+ days$/);
  assert.ok(!a.bars.some((b) => b.fig === '0 d'));
  const undated = fixtureSources().pitchRoi.aging.filter((x) => x.ageDays == null).length;
  if (undated) assert.ok(a.bars.some((b) => b.fig === 'date unknown'));
});

test('the old "How fast do pitches resolve?" question is gone (date_resolved is mostly the import date)', async () => {
  const { CHIPS } = await esm('screens', 'explore', 'families.js');
  assert.deepEqual([...CHIPS.pitching.view.opts], ['roi', 'concentration']);
  const { QUESTIONS } = await esm('screens', 'explore', 'questions', 'catalog.js');
  assert.ok(!QUESTIONS.some((q) => /resolve/i.test(q.q)));
});

// ── 2 · honesty on empty payloads ────────────────────────────────────────────

test('an artist with no data gets an honest empty state for every question, never a 0 figure', async () => {
  const { QUESTIONS, answerQuestion } = await esm('screens', 'explore', 'questions', 'catalog.js');
  const empty = {
    disco: { w7: { releases: [] }, w28: { releases: [] }, w56: { releases: [] }, w90: { releases: [] } },
    trends: { platforms: [] },
    audience: { geo: { platforms: [] }, demographics: { platforms: [] } },
    posts180: { posts: [] }, posts90: { posts: [] },
    commentsIntel: { regulars: { days: 90, minPosts: 5, from: null, to: null, rows: [], more: 0 } },
    pitchRoi: { funnel: { perPlatform: [] }, aging: [] },
    playlisting: { submissions: [], pitchDedupe: { rawRows: 0, uniqueRows: 0 } },
  };
  for (const q of QUESTIONS) {
    const a = answerQuestion(q.id, empty);
    assert.equal(a.status, 'empty', q.id);
    assert.equal(a.fig, null, `${q.id} prints no figure`);
    assert.ok(a.empty.length > 10, `${q.id} says why`);
  }
  // Not yet read → undefined ("Reading…"); a failed read → 'unread', not empty.
  assert.equal(answerQuestion('rel-week-top', {}), undefined);
  assert.equal(answerQuestion('rel-week-top', { disco: { unread: true } }).status, 'unread');
});

test('a missing view count is left out, never counted as 0 (post types)', async () => {
  const { answerQuestion } = await esm('screens', 'explore', 'questions', 'catalog.js');
  const p = (type, views) => ({ platform: 'instagram', basePlatform: 'instagram', handle: 'x', postType: type, views });
  const posts = [p('reel', 100), p('reel', 120), p('reel', 140), p('video', 50), p('video', 60), p('video', 70), p('video', null), p('video', null)];
  const a = answerQuestion('con-post-types', { posts180: { posts } });
  assert.equal(a.fig, '120');
  assert.equal(a.bars.find((b) => b.label === 'Videos').fig, '60', 'the median ignores the two unreported posts');
});

// ── 3 · library, toolbar and palette ────────────────────────────────────────

test('the library: header, ask field that opens ⌘K, 4 Suggested cards, ONE grid of four groups', async () => {
  await esm('screens', 'explore', 'index.js');
  const { renderQuestionsLibrary } = await esm('screens', 'explore', 'questions', 'library-view.js');
  const html = renderQuestionsLibrary({ families: {}, questions: {} }, {
    activeArtistId: 'a', artistName: 'Elias <Thorne>', exploreReleases: [], exploreSongs: [],
    workspace: { artists: [{ id: 'a', name: 'Elias <Thorne>' }, { id: 'b', name: 'Delia' }] },
  });
  assert.match(html, /<h1 class="qlib-title">Questions<\/h1>/);
  assert.match(html, /data-action="select-artist" data-artist-id="b"/, 'the artist switcher');
  assert.match(html, /class="qlib-ask" data-action="search"/);
  assert.ok(!html.includes('Elias <Thorne>'), 'the artist name is escaped');
  assert.equal((html.match(/class="qlib-card"/g) || []).length, 4);
  assert.equal((html.match(/class="qlib-grid"/g) || []).length, 1);
  assert.deepEqual([...html.matchAll(/<h3 class="qlib-gh">([^<]+)</g)].map((m) => m[1]), ['Releases', 'Audience', 'Content', 'Pitching']);
  assert.ok(!/balanced view|×3|How fast do pitches/.test(html), 'wording fixes');
  assert.match(html, /what happened around then\? <span class="qlib-tag">timing only<\/span>/);
  assert.equal((html.match(/data-action="ask-sheet-question"/g) || []).length, 12 + 4, '12 grid rows + 4 cards open the sheet');
});

test('toolbar: the Questions button sits between Journal and the bell, pressed while the library is open', async () => {
  const { renderShell } = await esm('layout', 'shell.js');
  const args = (extra) => ({
    workspace: { artists: [{ id: 'a', name: 'Elias Thorne' }], user: { name: 'Alec Marinov', role: 'Admin' } },
    route: 'today', activeArtistId: 'a', bodyHtml: '', themeMode: 'dark', theme: { mode: 'dark' }, notice: null, activity: null,
    org: { id: 'o', name: 'Org' }, ...extra,
  });
  const off = renderShell(args());
  const btn = off.match(/<button id="questionsbtn"[^>]*>/)[0];
  assert.match(btn, /data-action="questions-open"/);
  assert.match(btn, /title="Questions ⇧⌘K"/);
  assert.match(btn, /aria-pressed="false"/);
  assert.ok(off.indexOf('id="journalcap"') < off.indexOf('id="questionscap"'));
  assert.ok(off.indexOf('id="questionscap"') < off.indexOf('id="bellcap"'));
  const on = renderShell(args({ route: 'explore', questionsOpen: true }));
  assert.match(on, /<button id="questionsbtn"[^>]*aria-pressed="true"/);
  assert.match(on, /id="questionscap" class="cpill cpill--circ lg tb-nodrag is-selected"/);
  const { hasRegisteredAction } = await esm('core', 'events.js');
  await esm('components', 'answer-sheet.js');
  assert.ok(hasRegisteredAction('questions-open'));
  assert.ok(hasRegisteredAction('ask-sheet-question'));
});

test('⌘K palette: "Browse all questions ›" is the last row and opens the library', async () => {
  const { paletteView, commandPaletteHtml, BROWSE_QUESTIONS_ENTRY } = await esm('components', 'command-palette.js');
  const ctx = { activeArtistId: 'a1', workspace: { artists: [{ id: 'a1', name: 'Elias Thorne' }] }, palette: { open: true, query: '', activeIndex: 0 } };
  const v = paletteView(ctx);
  assert.equal(v.flat[v.flat.length - 1], BROWSE_QUESTIONS_ENTRY);
  assert.equal(BROWSE_QUESTIONS_ENTRY.action, 'questions-open');
  assert.ok(commandPaletteHtml(ctx).includes('Browse all questions ›'));
  const typed = paletteView({ ...ctx, palette: { open: true, query: 'streams', activeIndex: 0 } });
  assert.equal(typed.flat[typed.flat.length - 1].id, 'browse-questions');
});

test('Go › All questions ⇧⌘K and the ⇧⌘K key path', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'app-menu.js'), 'utf8');
  assert.match(src, /id: 'go-questions', label: 'All questions', accelerator: 'Shift\+CmdOrCtrl\+K'/);
  const app = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
  assert.match(app, /event\.shiftKey\) \{\s*event\.preventDefault\(\);[\s\S]{0,120}_dispatchSynthetic\('questions-open'\)/);
  assert.match(app, /if \(cmd === 'questions'\) _dispatchSynthetic\('questions-open'\);/);
});
