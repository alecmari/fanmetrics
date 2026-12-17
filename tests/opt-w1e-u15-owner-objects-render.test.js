// 2026-09-25 optimize-16 w1e (unit 1.5): the owner objects, renderer side —
// the Accounts & history sheet, the removal counts, the G-FB chart helper,
// pins + the board snapshot, the where-this-lives chip, the goal editor and
// the release window. Figures are Elias Thorne's, read from the clone on
// 2026-09-25 (accounts:history-summary / accounts:removal-preview).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const url = (p) => pathToFileURL(path.join(ROOT, 'renderer/social', p)).href;
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const acct = (over) => ({
  platformKey: 'facebook', basePlatform: 'facebook', handle: 'eliasthornemusic', enabled: true,
  personaId: 'p1', personaName: 'Elias Thorne III', history: { firstDay: '2025-04-11', lastDay: '2026-09-21', importedFrom: '2025-04-11', importedThrough: '2026-05-18', importWords: ['team spreadsheet'], firstLiveDay: '2026-04-21' },
  readings: 118, posts: 274, postsNoun: 'posts', collectedBy: { lane: 'auto', method: 'browser', words: 'Automatic (sign-in)' }, flags: [], ...over,
});
const COPIED = { code: 'copied_history', platformKey: 'facebook_2', addedOn: '2026-04-21', matchesPlatformKey: 'facebook', matchesHandle: 'eliasthornemusic', sameDates: 27, sharedDates: 53, span: { fromDay: '2025-04-11', toDay: '2026-04-20' }, hiddenSpanId: null };
function history(extra = {}) {
  return {
    ok: true, accountId: MAX, name: 'Elias Thorne',
    history: { firstDay: '2024-01-01', firstImported: true, firstLiveDay: '2026-04-19', lastDay: '2026-09-21' },
    personas: [{ id: 'p1', name: 'Elias Thorne III', isPrimary: true }, { id: 'p2', name: 'MrSynthman', isPrimary: false }],
    accounts: [
      acct(),
      acct({ platformKey: 'spotify', basePlatform: 'spotify', handle: 'Elias Thorne III', readings: 908, posts: 10, postsNoun: 'tracks', collectedBy: { words: 'Team captures' } }),
      acct({ platformKey: 'youtubemusic', basePlatform: 'youtubemusic', handle: 'music.youtube.com/channel/UC0UonqKOEZ_ctegvDces44J?si=x', flags: [{ code: 'identity_unverified', platformKey: 'youtubemusic', since: '2026-08-24', line: 'Channel identity unverified since Aug 24.' }] }),
      acct({ platformKey: 'facebook_2', handle: 'elias.thorne.50999', personaId: 'p2', personaName: 'MrSynthman', readings: 117, posts: 175, flags: [COPIED] }),
      acct({ platformKey: 'instagram_2', basePlatform: 'instagram', handle: '<img src=x onerror=alert(1)>', personaId: 'p2', posts: 0, collectedBy: { words: null } }),
    ],
    wholeArtist: [{ platformKey: 'applemusic', basePlatform: 'apple', history: { firstDay: '2025-04-28', lastDay: '2026-05-25', importedThrough: '2026-05-25', importWords: ['team spreadsheet'] }, readings: 54, importedReadings: 54, collectedBy: { words: 'Imported' } }],
    hiddenSpans: [], flags: [COPIED], ...extra,
  };
}
function drawer(extra = {}) {
  const platforms = { facebook: { enabled: true, username: 'eliasthornemusic', url: '' }, facebook_2: { enabled: true, username: 'elias.thorne.50999', url: '' } };
  return {
    mode: 'edit', accountId: MAX, existing: { id: MAX, name: 'Elias Thorne', platforms },
    draft: { name: 'Elias Thorne', platforms: JSON.parse(JSON.stringify(platforms)) },
    busy: false, error: null, confirmRemove: false, sessionState: {}, autoScrapeEnabled: true,
    tab: 'accounts', history: { status: 'ready', data: history() }, schedule: { master: true }, ...extra,
  };
}

test('the sheet: honest header, tabs, one scroller, column heads, persona groups, counts, flags, escaped', async () => {
  const { renderAccountsHistorySheet } = await import(url('overlays/accounts-history.js'));
  const html = renderAccountsHistorySheet(drawer());
  const t = text(html);
  assert.match(t, /Accounts & history · history from Jan 1, 2024 \(imported\) · on this Mac since Apr 19, 2026/);
  assert.match(html, /role="tablist"/);
  assert.equal((html.match(/role="tab"/g) || []).length, 3);
  assert.match(t, /Include in scheduled collection/);
  assert.match(t, /Included\. Automatic collection is on/);
  for (const h of ['Account', 'History on this Mac', 'Readings', 'Posts', 'Collected by']) assert.ok(t.includes(h), h);
  assert.match(t, /Elias Thorne III · 3 accounts · primary/);
  assert.match(t, /MrSynthman · 2 accounts/);
  assert.match(t, /imported to May 18 · team spreadsheet/);
  assert.match(t, /908 .*10 tracks/);
  assert.match(t, /channel UC0Uon…44J/, 'a channel URL reads as its channel id');
  assert.match(t, /Looks copied\. Before Apr 21 this history matches Facebook · eliasthornemusic exactly on 27 of 53 dates\./);
  assert.match(html, /data-action="ah-hide-span" data-platform="facebook_2"[^>]*data-from="2025-04-11" data-to="2026-04-20"/);
  assert.match(t, /Hide Apr 11, 2025\s?–\s?Apr 20(, 2026)? on charts/);
  assert.match(t, /every reading stays on this Mac/);
  assert.match(t, /Channel identity unverified since Aug 24/);
  assert.match(t, /Whole-artist services/);
  assert.match(t, /imported history only/);
  assert.doesNotMatch(html, /<img src=x/, 'handles are escaped');
  assert.match(html, /&lt;img src=x/);
  // one scroller, the sheet itself carries no action (a click inside never closes it)
  assert.equal((html.match(/class="ah-body"/g) || []).length, 1);
  assert.doesNotMatch(html.match(/<div class="am-modal[^>]*>/)[0], /data-action/);
  // absent is never zero: 0 posts recorded → "—"; unread Collected by → "—"
  const row = html.slice(html.indexOf('data-account-row="instagram_2"'));
  assert.match(row.slice(0, 4000), /None recorded on this Mac/);
  assert.match(row.slice(0, 4000), /title="Not recorded">—/);
  assert.match(t, /Remove Elias Thorne…/);
});

test('the sheet: hidden state, loading, error, tabs and the growth attributes', async () => {
  const { renderAccountsHistorySheet } = await import(url('overlays/accounts-history.js'));
  const hidden = history({ flags: [{ ...COPIED, hiddenSpanId: '11111111-2222-4333-8444-555555555555' }] });
  hidden.accounts[3] = { ...hidden.accounts[3], flags: [{ ...COPIED, hiddenSpanId: '11111111-2222-4333-8444-555555555555' }] };
  const t = text(renderAccountsHistorySheet(drawer({ history: { status: 'ready', data: hidden } })));
  assert.match(t, /Hidden on charts Show again/);
  assert.match(t, /Charts leave those days out/);
  assert.match(t, /On this Mac/);
  assert.match(text(renderAccountsHistorySheet(drawer({ history: { status: 'loading' } }))), /reading what this Mac holds/);
  const err = renderAccountsHistorySheet(drawer({ history: { status: 'error' } }));
  assert.match(text(err), /Couldn’t read this artist’s history\. Nothing has changed\./);
  assert.match(err, /data-action="ah-history-retry"/);
  const personas = text(renderAccountsHistorySheet(drawer({ tab: 'personas' })));
  assert.match(personas, /A persona is a name an artist posts under/);
  assert.match(personas, /New name…/);
  const signins = text(renderAccountsHistorySheet(drawer({ tab: 'signins', sessionState: { facebook: { checked: true, valid: false } } })));
  assert.match(signins, /Sign-ins are shared by every artist on this Mac/);
  assert.match(signins, /Not signed in/);
  assert.match(signins, /Sign out \(all artists\)/);
  // growth: only inside the first ~640ms, continuing (negative delay), from the control's centre
  const opened = drawer({ openedAt: 1000, origin: { x: 200, y: 90 } });
  assert.match(renderAccountsHistorySheet(opened, { now: 1100 }), /data-enter="1" style="--ah-elapsed:-100ms;--ah-ox:200px;--ah-oy:90px;"/);
  assert.doesNotMatch(renderAccountsHistorySheet(opened, { now: 5000 }), /data-enter/);
  // add mode: the name field is focusable by id, no tabs, no removal
  const add = renderAccountsHistorySheet(drawer({ mode: 'add', accountId: null, existing: null, history: null, draft: { name: '', platforms: { instagram: { enabled: true, username: '', url: '' } } } }));
  assert.match(add, /id="artist-drawer-name"/);
  assert.match(add, /data-platform-row="instagram"[\s\S]*data-field="platform-username"/);
  assert.doesNotMatch(add, /role="tablist"|data-action="artist-drawer-remove"/);
});

test('draftIsDirty and the footer grammar: Cancel discards, Done keeps (saving when the draft changed)', async () => {
  const { renderAccountsHistorySheet, draftIsDirty } = await import(url('overlays/accounts-history.js'));
  const d = drawer();
  assert.equal(draftIsDirty(d), false);
  assert.match(renderAccountsHistorySheet(d), /data-action="ah-done"[^>]*>\s*Done/);
  d.draft.platforms.facebook_2.enabled = false;
  assert.equal(draftIsDirty(d), true);
  const html = renderAccountsHistorySheet(d);
  assert.match(html, /data-action="ah-done"[^>]*>\s*Save changes/);
  assert.match(text(html), /Stops when you save · history kept/);
});

test('removalCountRows: every dependent count, zeros out of the short list, null never read as 0', async () => {
  const { removalCountRows } = await import(url('adapters/accounts-adapter.js'));
  const rows = removalCountRows({ tables: { snapshots: 2307, posts: 1282, comments: 14714, releases: 18, pitchSubmissions: 462, goals: 1, notes: 0, audienceGeo: 6659, shazamCounts: null }, summary: { notes: 0 } }, { releaseWindows: 2, hiddenSpans: 1, pins: 0 });
  assert.deepEqual(rows.main.map((r) => `${r.count} ${r.label}`), ['2,307 daily readings', '1,282 post records', '14,714 comments', '18 releases', '462 pitches', '1 goal', '2 release windows']);
  const all = Object.fromEntries(rows.all.map((r) => [r.key, `${r.count} ${r.label}`]));
  assert.equal(all.notes, '0 Journal notes and tasks', 'the full list shows zeros');
  assert.equal(all.audienceGeo, '6,659 audience-geography rows');
  assert.equal(all.shazamCounts, '— Shazam readings (couldn’t count)');
  assert.equal(all.hiddenSpans, '1 spans hidden on charts');
  assert.equal(all.posts, '1,282 post records (including any marked removed)');
  // an older preview with only the summary still lists its counts
  const old = removalCountRows({ summary: { posts: 5, dailyReadings: 9, pitchRows: 2 } });
  assert.deepEqual(old.main.map((r) => r.key), ['snapshots', 'posts', 'pitchSubmissions']);
});

test('G-FB chart helper: drops only the hidden days of that exact account, returns a new array, names the span', async () => {
  const { dropHiddenSpans, hiddenSpanNote } = await import(url('adapters/accounts-adapter.js'));
  const pts = [{ date: '2025-04-10', v: 1 }, { date: '2025-04-11', v: 2 }, { date: '2026-04-20T12:00:00Z', v: 3 }, { date: '2026-04-21', v: 4 }];
  const spans = [{ platformKey: 'facebook_2', fromDay: '2025-04-11', toDay: '2026-04-20', reason: 'copied_history' }];
  const out = dropHiddenSpans(pts, spans, 'facebook_2');
  assert.deepEqual(out.points.map((p) => p.v), [1, 4]);
  assert.equal(out.dropped, 2);
  assert.equal(pts.length, 4, 'input untouched');
  assert.equal(dropHiddenSpans(pts, spans, 'facebook').dropped, 0, 'the source account is never hidden');
  // 2026-09-25 optimize-16 w1e (orchestrator): the default formatter is fmtSpan (both years, the kernel's thin-spaced en dash).
  assert.equal(hiddenSpanNote(spans, 'facebook_2').replace(/\s+/g, ' '), 'Apr 11, 2025 – Apr 20, 2026 hidden on charts (looks copied)');
  assert.equal(hiddenSpanNote(spans, 'facebook'), '');
});

test('schedule sentence states the effective state against the master switch; handles read as people read them', async () => {
  const { scheduleSentence, accountDisplayHandle, historyHeaderLine } = await import(url('adapters/accounts-adapter.js'));
  assert.match(scheduleSentence({ included: true, master: false }), /Included, but automatic collection is off for every artist/);
  assert.match(scheduleSentence({ included: false, master: true }), /Not included\. Automatic collection still runs for the other artists/);
  assert.match(scheduleSentence({ included: true, master: null }), /Couldn’t read/);
  assert.equal(accountDisplayHandle('https://www.facebook.com/eliasthornemusic/'), 'eliasthornemusic');
  assert.equal(historyHeaderLine({ history: null }), 'Accounts & history · no readings on this Mac yet');
  assert.match(historyHeaderLine({ history: { firstDay: '2025-05-01', firstImported: true, firstLiveDay: null } }), /nothing captured on this Mac yet, all imported/);
});

function fakeStorage() {
  const m = new Map();
  return {
    get length() { return m.size; }, key: (i) => Array.from(m.keys())[i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m,
  };
}

test('pins: pin what the screen shows, no duplicates, cleared with the artist; board snapshot carries only allow-listed keys', async () => {
  globalThis.localStorage = fakeStorage();
  try {
    const pins = await import(url('adapters/pins-adapter.js'));
    assert.equal(pins.pinTargetFrom({ activeArtistId: MAX, route: 'today' }), null, 'Today itself is not pinnable');
    const rel = pins.pinTargetFrom({ activeArtistId: MAX, route: 'music', musicSection: 'release', currentReleaseId: 'r1', discography: { releases: [{ id: 'r1', title: 'September' }] } });
    assert.deepEqual([rel.kind, rel.ref, rel.label], ['release', 'r1', 'September']);
    assert.equal(pins.pinTargetFrom({ activeArtistId: MAX, route: 'explore', exploreSeg: 'audience' }).label, 'Audience');
    const a = pins.addPin(rel, { now: '2026-09-25T10:00:00Z' });
    assert.equal(a.created, true);
    assert.equal(pins.addPin(rel).created, false);
    pins.addPin({ ...rel, accountId: 'other', ref: 'r9' });
    assert.equal(pins.pinsForArtist(MAX).length, 1);
    assert.equal(pins.removePinsFor(MAX), 1);
    assert.equal(pins.pinsForArtist(MAX).length, 0);
    localStorage.setItem('today.boards.v1', '{"v":1}');
    localStorage.setItem('sa_route', 'today');
    const snap = pins.boardSnapshot();
    assert.deepEqual(Object.keys(snap.storage).sort(), ['today.boards.v1', 'today.pins.v1']);
    globalThis.localStorage = fakeStorage();
    assert.equal(pins.restoreBoardSnapshot({ storage: { ...snap.storage, sa_secret: 'x' } }), 2);
    assert.equal(localStorage.getItem('sa_secret'), null, 'unknown keys are ignored on import');
  } finally {
    delete globalThis.localStorage;
  }
});

test('where-this-lives: one honest sentence per object; nothing claims to be shared', async () => {
  const w = await import(url('components/where-this-lives.js'));
  assert.equal(w.whereThisLivesWords('goal'), 'On this Mac · not shared with your team · In your export');
  assert.match(w.whereThisLivesSentence('pin'), /Included in your workspace export \(with the Today layout\)/);
  for (const k of Object.keys(w.OBJECT_HOMES)) assert.equal(w.OBJECT_HOMES[k].shared, false, `${k} is local in 1.6`);
  const chip = w.whereThisLives('release-window', { short: true });
  assert.match(chip, /aria-label="Stored on this Mac, not shared with your team\. Included in your workspace export\."/);
  assert.match(text(chip), /On this Mac/);
});

test('goal editor: same payload rules as Today, edit is archive + recreate and says so, type locked, Today keeps its verbs', async () => {
  const ge = await import(url('components/goal-editor.js'));
  assert.equal(ge.buildGoalPayload('metric_target', { title: 'x', target: '5' }).error, 'Pick a platform.');
  assert.deepEqual(ge.buildGoalPayload('content_cadence', { title: ' Post ', target: '3', windowUnit: 'month' }, { today: '2026-09-25' }).payload,
    { type: 'content_cadence', title: 'Post', target: 3, windowUnit: 'month', windowAnchor: '2026-09-25', platform: '', marker: '' });
  const goal = { id: 1, type: 'metric_target', title: '1,000,000 Followers by EOY', target: 1000000, windowUnit: 'deadline', windowAnchor: '2026-12-31', platform: 'tiktok_2', metricKey: 'followers', status: 'no_data' };
  const d = ge.draftFromGoal(goal);
  assert.deepEqual(ge.buildGoalPayload(goal.type, d).payload, { type: 'metric_target', title: goal.title, target: 1000000, windowUnit: 'deadline', windowAnchor: '2026-12-31', platform: 'tiktok_2', metricKey: 'followers' });
  const html = ge.renderGoalEditor({ mode: 'edit', goal, type: goal.type, draft: d, capturable: { followers: [{ platformKey: 'tiktok_2' }] } });
  assert.match(text(html), /Saving starts the edited goal again from today’s reading/);
  assert.match(html, /data-action="goal-editor-archive"/);
  assert.match(html, /data-field="type" name="type" disabled/);
  assert.match(html, /data-action="goal-editor-save"[^>]*>Save changes/);
  assert.match(text(html), /On this Mac · not shared with your team/);
  const today = ge.goalFormHTML({ type: 'content_cadence', draft: {} }, {});
  for (const a of ['goal-form-field', 'goal-form-submit', 'goal-create-cancel']) assert.ok(today.includes(`data-action="${a}"`), a);
  const reexport = await import(url('screens/today/goal-form.js'));
  assert.equal(reexport.goalFormHTML, ge.goalFormHTML, 'Today re-exports the moved form');
  assert.equal(ge.goalDoorAttrs({ type: 'placement_target' }), ' data-action="goal-new" data-goal-type="placement_target"');
  const { hasRegisteredAction } = await import(url('core/events.js'));
  for (const a of ['goal-new', 'goal-edit', 'goal-editor-save', 'goal-editor-archive']) assert.ok(hasRegisteredAction(a), a);
});

test('release window: states, the suggestion is only a suggestion, legacy Campaign offered not converted, recap after the end', async () => {
  const rw = await import(url('components/release-window.js'));
  const ad = await import(url('adapters/release-window-adapter.js'));
  const now = '2026-09-25';
  const running = { id: 'w', state: 'running', dayN: 14, days: 28, startDay: '2026-09-12', endDay: '2026-10-09', hashtag: '#September', releaseFound: true, source: 'owner' };
  let t = text(rw.renderReleaseWindow({ status: 'ready', vm: { window: running } }, { releaseId: 'r', now }));
  assert.match(t, /Day 14 of 28 · Sep 12\s?–\s?Oct 9 · #September/);
  assert.match(t, /Ends on its own after Oct 9/);
  const ended = { ...running, state: 'ended', dayN: null, endDay: '2026-03-26', startDay: '2026-02-27' };
  const endedHtml = rw.renderReleaseWindow({ status: 'ready', vm: { window: ended } }, { releaseId: 'r', now });
  assert.match(text(endedHtml), /Ended Mar 26/);
  assert.match(endedHtml, /data-action="rw-recap"/);
  t = text(rw.renderReleaseWindow({ status: 'ready', vm: { window: null, suggestion: { startDay: '2026-05-08', endDay: '2026-06-04', days: 28 } } }, { releaseId: 'r', now }));
  assert.match(t, /No release window\. Suggested: first 28 days \(May 8\s?–\s?Jun 4\)\. Nothing is saved until you set it\./);
  t = text(rw.renderReleaseWindow({ status: 'ready', vm: { window: null, beforeTracking: true, trackingBegan: { day: '2023-11-12' } } }, { releaseId: 'r', now }));
  assert.match(t, /No release window: came out before tracking began/);
  const legacyHtml = rw.renderReleaseWindow({ status: 'ready', vm: { window: null, legacy: { startDay: '2026-09-01', endDay: '2026-09-21', days: 21, hashtag: '#BlueSkies' } } }, { releaseId: 'r', now });
  assert.match(text(legacyHtml), /Campaign mode ran for this release/);
  assert.match(legacyHtml, /data-action="rw-convert"/);
  assert.match(text(rw.renderReleaseWindow({ status: 'ready', vm: { window: { ...running, releaseFound: false, titleWhenSet: 'Old' } } }, { releaseId: 'r', now })), /no longer in the catalog \(“Old”\)/);
  assert.match(text(rw.renderReleaseWindow({ status: 'error' }, { releaseId: 'r' })), /Couldn’t read the release window/);
  // legacy lens: read, never written
  const lens = { releaseId: 'r', artistId: MAX, startDate: '2026-09-01', lengthDays: 21, marker: '#BlueSkies' };
  assert.deepEqual(ad.legacyCampaignFor('r', MAX, lens), { startDay: '2026-09-01', endDay: '2026-09-21', days: 21, hashtag: '#BlueSkies' });
  assert.equal(ad.legacyCampaignFor('other', MAX, lens), null);
  assert.equal(ad.validateWindowDraft({ startDay: '2026-05-08', endDay: '2026-06-04' }).value.days, 28);
  assert.match(ad.validateWindowDraft({ startDay: '2026-06-04', endDay: '2026-05-08' }).error, /before the first day/);
  const { hasRegisteredAction } = await import(url('core/events.js'));
  for (const a of ['rw-edit', 'rw-save', 'rw-clear', 'rw-convert', 'rw-recap']) assert.ok(hasRegisteredAction(a), a);
});
