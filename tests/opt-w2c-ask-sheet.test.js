'use strict';

// optimize-16 · w2c unit 2.7 (2026-09-27) — ASK AS AN ACTION.
//
// Owner ruling: "Ask becomes an action, not a place." A question typed into
// ⌘K lists the matching questions with their computed teaser; Return opens an
// answer sheet over the current screen. These pin: the palette rows (typed,
// catalog, honest fallback), third-person wording, the sheet's anatomy and
// modality, the fallback that never fabricates, pinned answers keeping their
// figures ("numbers changed since pinned"), and the outliers family refusing a
// claim about zero measured accounts.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, 'renderer', 'social', ...p));

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    key: (i) => Array.from(m.keys())[i] || null,
    get length() { return m.size; },
  };
}

function growthRow(id, title, gained, lifetime, latestAt = '2026-09-21') {
  return {
    // numbers-17 U5: growth ranks by the release's COMBINED gain (each service over its
    // own dates, added by the read model); the row carries its by-service breakdown.
    services: [{ platform: 'spotify', label: 'Spotify', gain: gained, included: true, lifetime, dataThrough: latestAt,
      spanMin: 7, spanMax: 7, perWeek: null, from: '2026-09-14', to: latestAt, why: null }],
    combined: { gain: gained, pct: null, lifetime, coverageN: 1, coverageOf: 1, spanMin: 7, spanMax: 7,
      from: '2026-09-14', to: latestAt, tracksOf: null },
    id, title, type: 'single', date: '2025-01-01', lifetime, gained, youngGuard: false,
    anchorDate: null, spark: [], isGroup: false, artworkUrl: null, latestAt,
  };
}
const growthRaw = (rows) => ({ unread: false, byWindow: { 30: rows, 90: rows, 180: rows, 365: rows } });

function stateWith(families = {}) {
  return {
    activeArtistId: 'acct-1',
    artistName: 'Elias Thorne',
    selectedPersonaId: null,
    askCache: {
      accountId: 'acct-1', personaId: null, status: 'ready', families, pending: {},
      findings: { read: true, findings: [] },
      releases: [{ id: 'a', title: 'Alpha', ok: true }], songs: [], answers: {},
    },
  };
}

test('thirdPerson: questions are asked about the artist, and never name them twice', async () => {
  const { thirdPerson } = await esm('screens', 'explore', 'ask-sheet-model.js');
  assert.equal(thirdPerson('Which curators accepted the most of my pitches?', 'Elias Thorne'),
    'Which curators accepted the most of Elias Thorne’s pitches?');
  assert.equal(thirdPerson('Did my latest release lift my streams?', 'Delia Marsh'),
    'Did Delia Marsh’s latest release lift their streams?');
  assert.equal(thirdPerson('Did my latest release lift my streams?', null), 'Did my latest release lift my streams?',
    'no artist name: unchanged, never guessed');
});

test('questionEntries: a typed question lists its own interpretation first, with the family\'s computed teaser', async () => {
  const { questionEntries } = await esm('screens', 'explore', 'ask-sheet-model.js');
  const { investigationAnswer } = await esm('screens', 'explore', 'answer.js');
  const raw = growthRaw([growthRow('a', 'Alpha', 500, 9000), growthRow('b', 'Beta', 90, 900)]);
  const rows = questionEntries('which releases grew most', {
    releases: [{ id: 'a', title: 'Alpha', ok: true }], songs: [], artist: 'Elias Thorne',
    answerOf: (f, p) => (f === 'growth' ? investigationAnswer(f, raw, p) : null),
  });
  assert.ok(rows.length >= 1);
  assert.equal(rows[0].kind, 'question');
  assert.equal(rows[0].family, 'growth');
  // numbers-17 U5: the combined gain, what it covers, its span and dates.
  assert.match(rows[0].sublabel, /^\+500 streams · across 1 service · Alpha · over 7 days · Sep 14 → Sep 21$/, 'the teaser is the family\'s own figure and unit');
  const unread = questionEntries('did pitching pay off', { artist: 'Elias Thorne', answerOf: () => undefined });
  assert.equal(unread[0].sublabel, 'Reading…', 'a payload in flight says so');
  const none = questionEntries('did pitching pay off', { artist: 'Elias Thorne', answerOf: () => null });
  assert.equal(none[0].sublabel, '', 'a payload ⌘K does not read carries no teaser, never a guessed one');
});

test('questionEntries: an unknown question offers the honest fallback, a non-question offers nothing', async () => {
  const { questionEntries } = await esm('screens', 'explore', 'ask-sheet-model.js');
  const rows = questionEntries('banana smoothie recipe?', { artist: 'Elias Thorne' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].family, null);
  assert.match(rows[0].label, /Ask “banana smoothie recipe\?”/);
  assert.deepEqual(questionEntries('zzzznonexistent', {}), [], 'one unknown word is not a question');
  assert.deepEqual(questionEntries('ab', {}), [], 'too short to match');
});

// 2026-09-27 optimize-16 cmdk: screens are no longer palette rows ("Go to"
// retired — the sidebar is the map); a Settings page named by name still is.
test('palette: a question-shaped query lists question rows FIRST (Return answers it); a named settings page keeps its route first', async () => {
  const { paletteResults } = await esm('components', 'command-palette.js');
  const st = stateWith({ growth: growthRaw([growthRow('a', 'Alpha', 500, 9000)]) });
  st.palette = { open: true, query: 'which releases grew most', activeIndex: 0 };
  const q = paletteResults(st);
  assert.equal(q[0].kind, 'question');
  st.palette = { open: true, query: 'appearance settings', activeIndex: 0 };
  assert.equal(paletteResults(st)[0].kind, 'route');
  const noArtist = { palette: { open: true, query: 'which releases grew most', activeIndex: 0 } };
  assert.ok(!paletteResults(noArtist).some((e) => e.kind === 'question'), 'no artist → no question rows');
});

test('answer sheet: an opaque dialog with the question, answer, evidence table, provenance and the four doors', async () => {
  const { answerSheetHtml, openAnswerSheet } = await esm('components', 'answer-sheet.js');
  const st = stateWith({ growth: growthRaw([growthRow('a', 'Alpha', 500, 9000), growthRow('b', 'Beta', 90, 900)]) });
  openAnswerSheet(st, { family: 'growth', params: { win: '90', rank: 'gained' }, q: 'Which releases grew most in the last 90 days?' });
  const html = answerSheetHtml(st);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="ask-sheet-q"/);
  assert.match(html, /<h2 class="ask-sheet-q" id="ask-sheet-q" tabindex="-1">Which releases grew most in the last 90 days\?<\/h2>/);
  assert.match(html, /Alpha gained the most streams across 1 service in the 90 days to Sep 21/);
  // 2026-09-27 optimize-16 cmdk: FIGURE FIRST — the big number, the window
  // named, then a picture (one bar per release, its service's logo), then the
  // one sentence with the method behind ⓘ.
  assert.ok(!/all platforms|across platforms/.test(html), 'never a vague "all platforms" total');
  assert.match(html, /<span class="ask-hero-n n">\+500<\/span>/);
  assert.match(html, /Streams gained · 90 days/, 'the window is named');
  assert.ok(html.indexOf('ask-hero') < html.indexOf('ask-bars') && html.indexOf('ask-bars') < html.indexOf('ask-sheet-lede'), 'figure → picture → sentence');
  assert.match(html, /each service over its own dates/);
  assert.equal((html.match(/class="ask-bar"/g) || []).length, 2, 'one bar per release');
  // numbers-17 U5: a bar is a release's COMBINED gain, so it has no single service logo.
  assert.match(html, /class="fk-tip" data-pop="fk:[^"]*gain over its own two readings, added/, 'the method sits behind ⓘ');
  for (const a of ['ask-sheet-pin', 'ask-sheet-note', 'ask-sheet-full', 'ask-sheet-close']) {
    assert.match(html, new RegExp(`data-action="${a}"`), a + ' door is present');
  }
  // The scrim is a sibling of the sheet, never an ancestor of the numbers.
  assert.match(html, /<div class="ask-sheet-scrim"[^>]*><\/div><section class="ask-sheet"/);
  assert.ok(!/backdrop-filter|data-glass|class="[^"]*\blg\b/.test(html), 'no glass on the sheet');
});

test('answer sheet: while the family is unread it shows a status line at final geometry, never a figure', async () => {
  const { answerSheetHtml, openAnswerSheet } = await esm('components', 'answer-sheet.js');
  const st = stateWith({});
  openAnswerSheet(st, { family: 'pitching', params: { view: 'roi' } });
  st.askCache.pending = { pitching: true };
  const html = answerSheetHtml(st);
  assert.match(html, /role="status"/);
  assert.match(html, /Reading Elias Thorne’s captures on this Mac/);
  assert.match(html, /data-action="ask-sheet-pin"[^>]*disabled/, 'nothing to pin yet');
});

test('answer sheet: an unknown question lists the nearest families and answers nothing', async () => {
  const { answerSheetHtml, openAnswerSheet } = await esm('components', 'answer-sheet.js');
  const st = stateWith({});
  openAnswerSheet(st, { family: null, text: 'which curators liked it' });
  const html = answerSheetHtml(st);
  assert.match(html, /No question Ask can answer matches “which curators liked it”/);
  assert.match(html, /Nothing is guessed/);
  const firstGroup = /<h3 class="ask-sheet-gh">([^<]+)<\/h3>/.exec(html);
  assert.equal(firstGroup && firstGroup[1], 'Pitching', 'the nearest family leads');
  assert.match(html, /data-action="ask-sheet-ask"/);
  assert.ok(!/ask-sheet-fig/.test(html), 'no figure is printed for a question that was not asked');
});

test('pinned answers keep their figures; the sheet says when the numbers changed since pinned', async () => {
  globalThis.localStorage = memoryStorage();
  const pins = await esm('screens', 'explore', 'ask-pins.js');
  const { pinDiff } = await esm('screens', 'explore', 'ask-sheet-model.js');
  const { answerSheetHtml, openAnswerSheet } = await esm('components', 'answer-sheet.js');
  const res = pins.addAnswerPin({
    accountId: 'acct-1', family: 'growth', params: { win: '90', rank: 'gained' }, q: 'Q',
    sentence: 'Alpha gained the most streams in the 90 days to Sep 14', fig: '+400', unit: 'streams gained · Alpha', asOf: null,
  }, { now: '2026-09-20T12:00:00.000Z' });
  assert.equal(res.created, true);
  assert.equal(pins.addAnswerPin({ accountId: 'acct-1', family: 'growth', params: { win: '90', rank: 'gained' }, q: 'Q' }).created, false,
    'pinning twice keeps the first pin and its figures');
  const st = stateWith({ growth: growthRaw([growthRow('a', 'Alpha', 500, 9000)]) });
  openAnswerSheet(st, { family: 'growth', params: { win: '90', rank: 'gained' }, q: 'Q' });
  const html = answerSheetHtml(st);
  assert.match(html, /Numbers changed since pinned on Sep 20\. Then: Alpha gained the most streams in the 90 days to Sep 14 \(\+400 streams gained · Alpha\)\./);
  assert.match(html, /aria-pressed="true"[^>]*>[\s\S]*?Pinned<\/button>/);
  assert.equal(pinDiff(res.pin, { kind: 'value', sentence: res.pin.sentence, val: 400, signed: true }), null, 'unchanged → no notice');
  assert.equal(pins.removeAnswerPin(res.pin.id), true);
  delete globalThis.localStorage;
});

test('outliers: posts read but no account measurable → an honest refusal, not "No post ran ×3"', async () => {
  const { outliersAnswer } = await esm('screens', 'explore', 'families', 'outliers.js');
  const { defaultParams } = await esm('screens', 'explore', 'families.js');
  const raw = { unread: false, posts: [{ id: 1, platformKey: 'instagram', basePlatform: 'instagram', views: 10 }] };
  const ans = outliersAnswer(raw, defaultParams());
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /No account has enough captured posts/);
});

test('the Ask gallery: every question in the third person with its teaser, and pinned answers above it', async () => {
  globalThis.localStorage = memoryStorage();
  const pins = await esm('screens', 'explore', 'ask-pins.js');
  pins.addAnswerPin({ accountId: 'acct-1', family: 'growth', params: { win: '90', rank: 'gained' }, q: 'Which releases grew most?',
    sentence: 'Alpha gained the most streams across 1 service in the 90 days to Sep 21', fig: '+500', unit: 'streams · across 1 service · Alpha · over 7 days · Sep 14 → Sep 21' },
  { now: '2026-09-21T12:00:00.000Z' });
  await esm('screens', 'explore', 'index.js');
  const { renderExploreView } = await esm('screens', 'explore', 'view.js');
  const html = renderExploreView({ families: { growth: growthRaw([growthRow('a', 'Alpha', 500, 9000)]) } }, {
    activeArtistId: 'acct-1', artistName: 'Elias Thorne', exploreSeg: 'investigations', exploreFamily: 'growth',
    exploreParams: null, exploreReleases: [], exploreSongs: [], exploreSavedInv: { loading: false, read: true, list: [] },
    exploreAsk: { view: 'home', family: 'growth' },
  });
  assert.match(html, /aria-label="Pinned answers"/);
  assert.ok(!/Numbers changed since pinned/.test(html), 'unchanged figures → no notice');
  assert.match(html, /Which curators accepted the most of Elias Thorne’s pitches\?/);
  // 2026-09-27 optimize-16: the Questions library — each row's preview figure,
  // and pinned answers below the one grid.
  assert.match(html, /<span class="qlib-row-p">\+500 streams · across 1 service · Alpha · over 7 days · Sep 14 → Sep 21<\/span>/);
  assert.ok(html.indexOf('Pinned answers') > html.indexOf('All questions'));
  delete globalThis.localStorage;
});

// ── follow-up round (2026-09-27): honesty law, third person, artist switch, export ──

test('growth: ranked by the COMBINED gain; the by-service breakdown rides on every row', async () => {
  const { growthVM, growthAnswer, renderGrowthBody } = await esm('screens', 'explore', 'families', 'growth.js');
  const row = {
    id: 'a', title: 'Blue Fields', type: 'single', date: '2025-01-01', lifetime: 20000, gained: 6000,
    youngGuard: false, spark: [], isGroup: false, artworkUrl: null, latestAt: '2026-09-20',
    combined: { gain: 6000, pct: null, lifetime: 20000, coverageN: 2, coverageOf: 2, spanMin: 8, spanMax: 8,
      from: '2026-09-12', to: '2026-09-20', tracksOf: null },
    services: [
      { platform: 'youtubemusic', label: 'YouTube Music', gain: 1037, included: true, lifetime: 9000, dataThrough: '2026-09-20', spanMin: 8, spanMax: 8, from: '2026-09-12', to: '2026-09-20' },
      { platform: 'spotify', label: 'Spotify', gain: 4963, included: true, lifetime: 11000, dataThrough: '2026-09-20', spanMin: 8, spanMax: 8, from: '2026-09-12', to: '2026-09-20' },
    ],
  };
  const raw = { unread: false, byWindow: { 30: [row], 90: [row], 180: [row], 365: [row] } };
  const p = { growth: { win: '90', rank: 'gained' } };
  const g = growthVM(raw, p);
  assert.equal(g.rows[0].gained, 6000, 'the ranking key is the combined gain');
  assert.equal(g.rows[0].coverage, 'across 2 services');
  assert.deepEqual(g.rows[0].services.map((o) => [o.label, o.gain]), [['Spotify', 4963], ['YouTube Music', 1037]], 'breakdown, largest first');
  assert.deepEqual(g.rows[0].others.map((o) => [o.label, o.abs]), [['Spotify', 4963], ['YouTube Music', 1037]]);
  const ans = growthAnswer(raw, p);
  assert.match(ans.sentence, /^Blue Fields gained the most streams across 2 services/);
  assert.equal(ans.val, 6000);
  const html = renderGrowthBody({ families: { growth: raw } }, { exploreParams: p });
  // U13: the release, coverage, span and dates are printed ONCE, in the figure line.
  assert.match(html, /<span class="xf-figure-u">streams · across 2 services · Blue Fields · over 8 days · Sep 12 → Sep 20<\/span>/);
  assert.doesNotMatch(html, /<p class="xf-band-meta">Blue Fields/);
  assert.match(html, /By service: Spotify \+4,963 over 8 days, through Sep 20 · YouTube Music ≈\u2009\+1,037/);
  assert.ok(!/all platforms/.test(html));
  const noLane = { unread: false, byWindow: { 90: [{ ...row, gained: null, combined: null, services: [], lifetime: null }] } };
  assert.equal(growthVM(noLane, p).rows.length, 0, 'no measured gain: not ranked');
});

test('timing copy names the artist, never "your catalog"', async () => {
  const { timingFocusedAnswer } = await esm('screens', 'explore', 'families', 'timing.js');
  const raw = { unread: false, byMetric: {} };
  const a = timingFocusedAnswer(raw, {}, { title: 'Blue Fields' }, null, { artist: 'Elias Thorne' });
  assert.ok(!/\byour\b/i.test(a.sentence + ' ' + (a.why || '')), a.sentence + ' ' + a.why);
});

test('an artist switch under an open sheet re-reads it for the new artist (never stuck on "Reading…")', async () => {
  const { openAnswerSheet, rearmForArtist, answerSheetHtml } = await esm('components', 'answer-sheet.js');
  const st = stateWith({ growth: growthRaw([growthRow('a', 'Alpha', 500, 9000)]) });
  st.workspace = { artists: [{ id: 'acct-1', name: 'Elias Thorne' }, { id: 'acct-2', name: 'Delia Marsh' }] };
  openAnswerSheet(st, { family: 'growth', params: { win: '90', rank: 'gained' }, focus: { title: 'Alpha' } });
  const seq = st.answerSheet.seq;
  st.activeArtistId = 'acct-2';
  st.artistName = 'Delia Marsh';
  assert.equal(rearmForArtist(st), true);
  assert.equal(st.answerSheet.accountId, 'acct-2');
  assert.ok(st.answerSheet.seq > seq);
  assert.equal(st.answerSheet.focus, null, 'the previous artist\'s release focus is dropped');
  assert.match(answerSheetHtml(st), /Ask · Delia Marsh/);
  st.activeArtistId = null;
  assert.equal(rearmForArtist(st), true);
  assert.equal(st.answerSheet, null, 'no artist left → the sheet closes');
});

test('pinned answers travel in the workspace export (BOARD_KEY_RE, both sides)', async () => {
  const { BOARD_KEY_RE } = await esm('adapters', 'pins-adapter.js');
  assert.ok(BOARD_KEY_RE.test('ask.pins.v1'));
  assert.ok(BOARD_KEY_RE.test('today.pins.v1'));
  assert.ok(!BOARD_KEY_RE.test('ask.pins.v2') && !BOARD_KEY_RE.test('xask.pins.v1'));
});
