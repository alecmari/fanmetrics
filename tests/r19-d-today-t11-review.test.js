'use strict';

// tests/r19-d-today-t11-review.test.js — 1.9 Plan D, Today T11 commit 3. The
// two sets of facts the brief band carried stay within reach from Today:
//   · "Review N" on Unusual moves opens the tile's own sheet (the one sheet
//     host, a modal layer): the lead post's multiplier with its views and
//     usual line, every move with its Readings or Open post door, every
//     "also unusual" row with its Open action, and the door to What else
//     happened. N is the number of rows listed. No bar is drawn for a row.
//     Escape closes it and focus returns to "Review N".
//   · Needs you's pitch and unseen-results rows say the per-artist split and
//     the age band words: in the sub line with one artist, one line per
//     artist under All artists (up to 3, then "and N more" to the switch).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { KitDocument, mount, install } = require('./helpers/kit-dom');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

let UN; let RV; let NE; let CTX; let WS; let SH; let FL; let EV; let POP;
test.before(async () => {
  await import(url('screens', 'today', 'widgets', 'index.js'));
  UN = await import(url('screens', 'today', 'widgets', 'desk-unusual.js'));
  NE = await import(url('screens', 'today', 'widgets', 'desk-needs.js'));
  RV = await import(url('screens', 'today', 'unusual-review.js'));
  CTX = await import(url('screens', 'today', 'desk-context.js'));
  WS = await import(url('screens', 'today', 'workspace.js'));
  SH = await import(url('components', 'sheet-host.js'));
  FL = await import(url('core', 'focus-layers.js'));
  EV = await import(url('core', 'events.js'));
  POP = await import(url('components', 'popover.js'));
});

const WEEK = { from: '2026-11-09', to: '2026-11-15', days: 7 };
const postCard = {
  id: 'post:77', kind: 'post', distance: 68, platform: 'instagram',
  kicker: { platform: 'instagram', platformName: 'Instagram', account: '@junipervale' },
  headline: 'A post reached 136× its usual views.', change: null, readings: null,
  usualLine: 'Usual: about 40 views by this age',
  post: { postId: 77, typeWord: 'video', caption: 'New single <b>out</b> Friday', publishedText: 'Nov 12',
    figure: { value: 5440, label: 'views', date: '2026-11-15' }, ratio: 136, badge: { text: '136×' } },
  door: { route: 'content', params: { postId: 77 }, label: 'Open this post in Content' },
};
const acctCard = (id, distance, value, level, extra = {}) => ({
  id, kind: 'followers', distance, platform: 'tiktok',
  kicker: { platform: 'tiktok', platformName: 'TikTok', account: '@jv.tt' },
  headline: id + ' rose this week.', change: { value, pct: '+1%', rounded: false },
  readings: { text: 'Nov 8 → Nov 15', base: { date: '2026-11-08', value: level - value }, new: { date: '2026-11-15', value: level } },
  usualLine: 'Usual week: +20 to +60',
  door: { route: 'explore', params: { series: id }, label: 'Open the readings' }, ...extra,
});
const alsoRow = (id, value, extra = {}) => ({
  id, kind: 'followers', rank: 6, platform: 'youtube',
  kicker: { platform: 'youtube', platformName: 'YouTube', account: 'Juniper <Vale>', persona: 'Juniper Vale' },
  change: { value, rounded: false, text: '+' + value }, releaseTitle: null,
  sentence: 'YouTube subscribers rose past their usual range.', sub: 'Nov 8 → Nov 15 · Usual week: +5 to +20',
  door: { route: 'explore', params: { series: id }, label: 'Open' }, ...extra,
});
const BRIEF = () => ({
  briefs: [{ artistId: 'a', artistName: 'Juniper Vale', brief: {
    ok: true, week: WEEK,
    cards: [postCard, acctCard('audience:tiktok', 3.1, 400, 2800), acctCard('audience:ig', 2.2, 90000, 912000), acctCard('streams:spotify', 1.4, 1200, 41000, { kind: 'streams' })],
    alsoUnusual: [alsoRow('audience:youtube', 96), alsoRow('release:x', 30, { kicker: { platform: 'spotify', platformName: 'Spotify' }, releaseTitle: 'Low <Tide>' })],
    moreUnusual: 2, moreUnusualList: [alsoRow('audience:fb', 12, { kicker: { platform: 'facebook', platformName: 'Facebook' } })],
    whatChanged: { total: 9 },
  } }],
  whatChanged: { top: postCard, more: [], also: [] }, errors: [],
});

let doc; let restore;
test.beforeEach(() => {
  doc = new KitDocument();
  restore = install(doc);
  FL.__resetFocusLayersForTest();
  SH.__resetSheetHostsForTest();
  POP.setPopoverContext(null);
  CTX.resetDeskContextForTest();
  WS.setWorkspaces([{ id: 'a', name: 'Juniper Vale' }, { id: 'b', name: 'Other <Artist>' }], 'a');
});
test.afterEach(() => {
  SH.__resetSheetHostsForTest();
  FL.__resetFocusLayersForTest();
  CTX.resetDeskContextForTest();
  WS.resetWorkspacesForTest();
  restore();
});

// ── Unusual moves: the review ────────────────────────────────────────────────

test('the review lists every move and every also-unusual row; N is the rows listed', () => {
  const m = UN.unusualReviewModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale' });
  assert.equal(m.count, 7, '4 cards + 2 also + 1 past rank 8');
  assert.equal(m.notListed, 1, 'moreUnusual 2, one of them listed');
  const vm = UN.unusualModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale' });
  const head = UN.deskUnusualHead(vm);
  assert.match(head, />Review 7 ›</);
  assert.match(head, /data-action="today-unusual-review"/);
  const v = RV.unusualReviewView(m);
  assert.equal((v.body.match(/data-review-row=/g) || []).length, 7, 'N equals the rows listed');
});

test('the lead post: its multiplier, its views and usual line, its caption as a quote, and Open post', () => {
  const v = RV.unusualReviewView(UN.unusualReviewModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale' }));
  const lead = /<article[^>]*data-review-row="post:77"[\s\S]*?<\/article>/.exec(v.body)[0];
  assert.match(lead, /136×/);
  assert.match(lead, /5,440 views/);
  assert.match(lead, /usual about 40 views by this age/);
  assert.match(lead, /“New single &lt;b&gt;out&lt;\/b&gt; Friday”/);
  assert.doesNotMatch(lead, /<b>out/);
  assert.match(lead, /data-action="route"[^>]*data-route="content"[^>]*data-post-id="77"[^>]*>[\s\S]*?Open post ›/);
});

test('every move has its Readings door and its figure keeps source, window and artist', () => {
  const m = UN.unusualReviewModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale' });
  const v = RV.unusualReviewView(m);
  for (const id of ['audience:tiktok', 'audience:ig', 'streams:spotify']) {
    const row = new RegExp('data-review-row="' + id + '"[\\s\\S]*?</(li|article)>').exec(v.body)[0];
    assert.match(row, /Readings ›/, id);
    assert.match(row, /data-route="explore"/, id);
    const src = /data-num-src="([^"]+)"/.exec(row);
    assert.ok(src, id + ' names its source card');
    assert.ok(v.sourceCards.get(src[1]), id + ' card is handed to the sheet host');
    assert.match(row, /data-num-account="a"/);
    // Today WB M-7: the label names the move's own readings window.
    assert.match(row, /data-num-label="[^"]*Juniper Vale, Nov 8 → Nov 15\)"/);
  }
  assert.match(v.body, /data-review-row="audience:ig"[\s\S]*?data-num-value="912000"/, 'the menu carries the level the eye sees');
});

test('every also-unusual row has its Open action; names are escaped; no bar is drawn for any row', () => {
  const v = RV.unusualReviewView(UN.unusualReviewModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale' }));
  for (const id of ['audience:youtube', 'release:x', 'audience:fb']) {
    const row = new RegExp('data-review-row="' + id + '"[\\s\\S]*?</li>').exec(v.body)[0];
    assert.match(row, /data-action="route"[^>]*>[\s\S]*?Open ›/, id);
  }
  assert.match(v.body, /Juniper &lt;Vale&gt;/);
  assert.match(v.body, /“Low &lt;Tide&gt;”/);
  assert.doesNotMatch(v.body, /<Vale>|<Tide>/);
  assert.doesNotMatch(v.body, /--h:|dk-um__bar|kit-xbar|tb-/, 'no bar, and none of the band’s classes');
  assert.match(v.body, /1 more move past its usual range is not listed\./);
});

test('the door to What else happened stays inside the review, for the brief’s week and this artist', () => {
  const v = RV.unusualReviewView(UN.unusualReviewModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale' }));
  assert.match(v.foot, /data-action="what-else-open"[^>]*data-we-from="2026-11-09"[^>]*data-we-to="2026-11-15"[^>]*data-we-account="a"/);
  assert.match(v.foot, /What else happened/);
});

test('under All artists the review names whose moves they are', () => {
  const v = RV.unusualReviewView(UN.unusualReviewModel(BRIEF(), { artistId: 'a', artistName: 'Juniper Vale', allArtists: true }));
  assert.match(v.body, /For Juniper Vale\./);
});

test('Review N opens the sheet through the one sheet host; Escape closes it and focus returns to Review N', async () => {
  CTX.setDeskContext({ brief: BRIEF(), activeArtistId: 'a' });
  const [wrap] = await mount(doc, '<div id="app">' + UN.deskUnusualHead(UN.unusualFromContext()) + '</div>');
  const btn = wrap.querySelector('[data-action="today-unusual-review"]');
  btn.focus();
  const open = EV.getRegisteredAction('today-unusual-review', 'today');
  assert.equal(typeof open, 'function', 'a Today route action');
  open(btn, { activeArtistId: 'a' }, 'click');
  assert.equal(SH.isSheetHostOpen(), true);
  const root = doc.getElementById('today-sheet-root');
  assert.ok(root && root.querySelector('.kit-sheet[role="dialog"][aria-modal="true"]'));
  assert.equal(doc.activeElement.id, 'today-unusual-review-title');
  assert.match(root.textContent, /Open post/);
  const key = { key: 'Escape', target: doc.activeElement, preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} };
  assert.equal(FL.handleLayerKeydown(key), true);
  assert.equal(SH.isSheetHostOpen(), false);
  assert.equal(doc.activeElement, btn, 'focus is back on Review N');
  // the close button's action is registered
  assert.equal(typeof EV.getRegisteredAction('today-unusual-review-close', 'today'), 'function');
});

test('a repaint under the sheet: Escape returns focus to the re-drawn Review N', async () => {
  CTX.setDeskContext({ brief: BRIEF(), activeArtistId: 'a' });
  const paint = () => mount(doc, '<div id="app">' + UN.deskUnusualHead(UN.unusualFromContext()) + '</div>');
  const [w1] = await paint();
  const btn = w1.querySelector('[data-action="today-unusual-review"]'); btn.focus();
  EV.getRegisteredAction('today-unusual-review', 'today')(btn, { activeArtistId: 'a' }, 'click');
  doc.getElementById('app').remove();
  const [w2] = await paint();
  const fresh = w2.querySelector('[data-action="today-unusual-review"]');
  const key = { key: 'Escape', target: doc.activeElement, preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} };
  FL.handleLayerKeydown(key);
  assert.equal(doc.activeElement, fresh);
});

test('the review module reads nothing and the band’s CSS classes do not come back', () => {
  const src = fs.readFileSync(path.join(SOCIAL, 'screens', 'today', 'unusual-review.js'), 'utf8');
  assert.doesNotMatch(src, /window\.api|fetch\(|ipcRenderer/);
  assert.match(src, /openSheetHost/);
  assert.doesNotMatch(src, /['" ]tb-[a-z]/);
  assert.match(fs.readFileSync(path.join(SOCIAL, 'screens', 'today', 'index.js'), 'utf8'), /unusual-review\.js/);
});

// ── Needs you: pitches and results ───────────────────────────────────────────

const NEEDS = {
  pitchesWaiting: [
    { key: 'pitches', total: 3, artistId: 'a', artistName: 'Juniper Vale', bands: [
      { key: 'over_90', label: 'Over 90 days', count: 1, text: '1 · "Old song"' },
      { key: 'under_30', label: 'Under 30 days', count: 2, text: '2 · "Low Tide"' }] },
    { key: 'pitches', total: 1, artistId: 'b', artistName: 'Other <Artist>', bands: [{ key: 'date_unknown', label: 'Date unknown (SubmitHub doesn\'t give a pitch date)', count: 1 }] },
    { key: 'pitches', total: 2, artistId: 'c', artistName: 'Third', bands: [{ key: '30_60', label: '30–60 days', count: 2 }] },
    { key: 'pitches', total: 1, artistId: 'd', artistName: 'Fourth', bands: [{ key: 'under_30', label: 'Under 30 days', count: 1 }] },
  ],
  results: [{ unseenCount: 2, artistId: 'a', artistName: 'Juniper Vale', head: 'Results you haven\'t seen · 2' },
    { unseenCount: 1, artistId: 'b', artistName: 'Other <Artist>', head: 'Results you haven\'t seen · 1' }],
  goalsOffPace: [], openTasks: [],
};

test('one artist chosen: the pitch row’s sub line says the age bands, youngest first, with counts only', () => {
  const html = NE.deskNeedsBody(NEEDS, { artistId: 'a', size: '1x2' });
  const row = /<li class="dk-need"[^>]*>[\s\S]*?3 pitches waiting[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(row, /Under 30 days: 2 · Over 90 days: 1/);
  assert.doesNotMatch(row, /Low Tide|Old song/, 'titles stay with Pitching');
  const res = /<li class="dk-need"[^>]*>[\s\S]*?2 results you haven’t seen[\s\S]*?<\/li>/.exec(html)[0];
  assert.doesNotMatch(res, /Other/);
});

test('All artists: one line per artist, up to three, then "and N more" opening the artist switch', () => {
  const html = NE.deskNeedsBody(NEEDS, { artistId: null, size: '2x2' });
  const row = /<li class="dk-need"[^>]*>[\s\S]*?7 pitches waiting[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(row, /Juniper Vale: 3 · Under 30 days: 2 · Over 90 days: 1/);
  assert.match(row, /Other &lt;Artist&gt;: 1 · Date unknown/);
  assert.match(row, /Third: 2 · 30–60 days: 2/);
  assert.doesNotMatch(row, /Fourth/);
  assert.match(row, /data-action="chrome-wsmenu"[^>]*>[\s\S]*?and 1 more/);
  const res = /<li class="dk-need"[^>]*>[\s\S]*?3 results you haven’t seen[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(res, /Juniper Vale: 2/);
  assert.match(res, /Other &lt;Artist&gt;: 1/);
  assert.doesNotMatch(html, /<Artist>/);
});
