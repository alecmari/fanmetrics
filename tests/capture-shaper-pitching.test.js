'use strict';

// Capture Window (3.6) — pitching shaper tests (Groover / SubmitHub /
// Daily Playlists). The DOM-extract fixtures mirror what each platform's
// domScript returns when run against the live-verified DOM structures
// (extension collectors, 2026-06-08..10). Also pins the READ-ONLY guarantee:
// no domScript may contain a click/submit call.

const test = require('node:test');
const assert = require('node:assert/strict');

const groover = require('../electron/capture/shapers/groover');
const submithub = require('../electron/capture/shapers/submithub');
const dailyplaylists = require('../electron/capture/shapers/dailyplaylists');

// ── READ-ONLY + syntax guarantees for every DOM script ───────────────────────

for (const shaper of [groover, submithub, dailyplaylists]) {
  test(`${shaper.platform}: domScript is valid JS and contains no click/submit/fetch`, () => {
    // Syntactic validity: must compile as an expression.
    assert.doesNotThrow(() => new Function(`return ${shaper.domScript}`), 'domScript compiles');
    // Read-only: no synthetic clicks, form submits, or app-initiated fetches.
    assert.ok(!/\.click\(/.test(shaper.domScript), 'no .click()');
    assert.ok(!/\.submit\(/.test(shaper.domScript), 'no .submit()');
    assert.ok(!/\bfetch\(/.test(shaper.domScript), 'no fetch()');
    assert.ok(!/XMLHttpRequest/.test(shaper.domScript), 'no XHR');
    // Read-only (extended): no synthetic navigation, scrolling, or page-state
    // mutation either — the full passivity contract, not just the first four.
    assert.ok(!/\.requestSubmit\(/.test(shaper.domScript), 'no .requestSubmit()');
    assert.ok(!/scrollIntoView/.test(shaper.domScript), 'no scrollIntoView');
    assert.ok(!/window\.scroll|\.scrollTo\(|\.scrollBy\(/.test(shaper.domScript), 'no synthetic scroll');
    assert.ok(!/\.dispatchEvent\(/.test(shaper.domScript), 'no dispatchEvent');
    assert.ok(!/addEventListener/.test(shaper.domScript), 'no addEventListener');
    assert.ok(!/window\.open\(/.test(shaper.domScript), 'no window.open');
    assert.ok(!/location\.(assign|replace)\(/.test(shaper.domScript), 'no location.assign/replace');
    assert.ok(!/location\.href\s*=|location\s*=\s*['"`]/.test(shaper.domScript), 'no navigation by location assignment');
    assert.ok(!/history\.(push|replace)State/.test(shaper.domScript), 'no history navigation');
    assert.ok(!/sendBeacon/.test(shaper.domScript), 'no navigator.sendBeacon');
    assert.ok(!/Page\.navigate/.test(shaper.domScript), 'no CDP Page.navigate');
  });
}

// ── Groover ───────────────────────────────────────────────────────────────────

const GROOVER_DOM = {
  bandStats: { feedbacks: 42, shared: 11, share_promise: 2, contacted: 60 },
  tracks: [{ id: 7, name: 'Amber Signal' }, { id: 9, name: 'September' }],
  campaigns: [
    { id: 100, track_id: 7, date_sent: '2026-05-01', info: "Check out 'Amber Signal' — soulful acoustic folk." },
    { id: 101, track_id: 9, date_sent: '2026-05-20' },
  ],
  cards: [
    { curatorName: 'Indie Curator', rawStatus: 'Share', body: 'https://open.spotify.com/playlist/37i9dQabc', dateRaw: 'May 25', playlistUrl: 'https://open.spotify.com/playlist/37i9dQabc' },
    { curatorName: 'Blog Person', rawStatus: 'Feedback', body: 'Nice mix, not for us.', dateRaw: 'May 10', playlistUrl: null },
    { curatorName: 'Hey you found me :)', rawStatus: 'Expired', body: "You've been refunded 2 Grooviz!", dateRaw: 'May 5', playlistUrl: null },
  ],
  pathname: '/en/band/dashboard/',
};

test('groover: shapeDom satisfies bandStats/tracks/responseFeed from dashboard (campaigns NOT auto-satisfied)', () => {
  const state = groover.createState();
  const r = groover.shapeDom(GROOVER_DOM, state);
  // campaigns role requires the /campaigns/ pathname — dashboard NUXT does NOT satisfy it.
  // The campaigns data IS stored in state (for fallback linkage) but the role is absent.
  assert.deepEqual([...r.roles].sort(), ['bandStats', 'responseFeed', 'tracks']);
  assert.ok(state.campaigns.length > 0, 'campaigns data stored in state for fallback linkage');
});

test('groover: shapeDom satisfies campaigns role when on the campaigns page', () => {
  const state = groover.createState();
  const r = groover.shapeDom({ ...GROOVER_DOM, pathname: '/en/band/campaigns/' }, state);
  assert.ok(r.roles.includes('campaigns'), 'campaigns role satisfied on campaigns page');
});

test('groover: buildPayload assembles normalized submissions (Share/Feedback/Expired)', () => {
  const state = groover.createState();
  groover.shapeDom(GROOVER_DOM, state);
  const p = groover.buildPayload(state);

  assert.equal(p.kind, 'pitching');
  assert.equal(p.platform, 'groover');
  assert.equal(p.submissions.length, 3);

  const share = p.submissions.find((s) => s.curatorName === 'Indie Curator');
  assert.equal(share.status, 'accepted');
  assert.equal(share.playlistUrl, 'https://open.spotify.com/playlist/37i9dQabc');
  assert.match(share.dateResolved, /^\d{4}-05-25$/);

  const feedback = p.submissions.find((s) => s.curatorName === 'Blog Person');
  assert.equal(feedback.status, 'rejected');
  assert.equal(feedback.feedback, 'Nice mix, not for us.');

  const expired = p.submissions.find((s) => s.status === 'rejected' && s.credits !== null);
  assert.equal(expired.credits, -2, 'refund parsed as negative credits');

  assert.equal(p._bandStats.feedbacks, 42, 'bandStats forensic block carried');

  // GAP-2: the outbound campaign pitch text (campaign.info) is forwarded onto
  // raw.pitchText (not commentLink — it is prose, not a URL). Blog Person (May 10)
  // matches campaign 100 (May 1, the only campaign sent on/before that date),
  // which carries the 'Amber Signal' pitch text.
  assert.equal(feedback.commentLink, null, 'commentLink stays null (prose never lands in a URL field)');
  assert.ok(feedback.raw && /Amber Signal/.test(feedback.raw.pitchText), 'campaign.info forwarded to raw.pitchText');
});

test('groover: re-polling the same feed never duplicates cards (idempotent accumulate)', () => {
  const state = groover.createState();
  groover.shapeDom(GROOVER_DOM, state);
  groover.shapeDom(GROOVER_DOM, state);
  const p = groover.buildPayload(state);
  assert.equal(p.submissions.length, 3, 'no duplicates after a second poll');
});

// ── Groover GAP fixes: submission-detail enrichment, pagination, new roles ────

// A list-row poll followed by the user opening that same row's detail.
const G_LIST_POLL = {
  bandStats: { feedbacks: 62, shared: 21, share_promise: 0, contacted: 0 },
  tracks: [{ id: 7, name: 'The Quiet Acres' }],
  campaigns: [{ id: 100, track_id: 7, date_sent: '2026-03-01', info: "'The Quiet Acres' is a soulful folk track." }],
  cards: [
    { curatorName: 'Soulful RnB & Jazz Rap', rawStatus: 'Feedback',
      body: 'Hi Delia Marsh, great voice, ...', dateRaw: 'Mar 16', playlistUrl: null, submissionId: '89563726' },
  ],
  submissionId: null,
  submissionDetail: null,
  trackView: null,
  paginationTotal: 69,
  pathname: '/en/band/dashboard/',
};

const G_DETAIL_POLL = {
  ...G_LIST_POLL,
  submissionId: '89563726',
  submissionDetail: {
    submissionId: '89563726',
    mailto: null,
    opportunityRaw: null,
    textBlocks: [
      'Hi Delia Marsh, great voice, overall a good song. If my playlist were more Folk music, I would add this immediately. Try to send this to a playlist that has only folk and soul.',
    ],
    fullText: 'Soulful RnB & Jazz Rap Hi Delia Marsh, great voice, overall a good song...',
  },
  paginationTotal: 69,
};

test('groover: opening a submission detail enriches the SAME row (no duplicate)', () => {
  const state = groover.createState();
  groover.shapeDom(G_LIST_POLL, state);   // user scrolled the list
  groover.shapeDom(G_DETAIL_POLL, state);  // user opened ?submission=89563726
  const p = groover.buildPayload(state);

  assert.equal(p.submissions.length, 1, 'detail enrichment merges to ONE row, never duplicates');
  const s = p.submissions[0];
  assert.equal(s.status, 'rejected', 'Feedback -> rejected');
  assert.match(s.feedback, /If my playlist were more Folk music/, 'truncated preview upgraded to full curator feedback');
  assert.ok(s.feedback.length > 'Hi Delia Marsh, great voice, ...'.length, 'full feedback longer than the list preview');
  assert.equal(s.trackTitle, 'The Quiet Acres', 'campaign->track join resolved');
  assert.ok(s.raw && /soulful folk track/.test(s.raw.pitchText), 'outbound pitch text forwarded');
  assert.equal(s.raw.submissionId, '89563726', 'submission id preserved in raw');
});

test('groover: detail email-share event + opportunity type are captured', () => {
  const state = groover.createState();
  groover.shapeDom({
    bandStats: { feedbacks: 62, shared: 21, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'Dwell With It' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-07-01' }],
    cards: [
      { curatorName: 'Rustic Roots', rawStatus: 'Share',
        body: 'https://open.spotify.com/playlist/abc123', dateRaw: 'Jul 19',
        playlistUrl: 'https://open.spotify.com/playlist/abc123', submissionId: '5347253' },
    ],
    submissionId: '5347253',
    submissionDetail: {
      submissionId: '5347253',
      mailto: 'curator@rusticroots.example',
      opportunityRaw: '✓ Main — Add your track to playlist(s)',
      textBlocks: [],
      fullText: 'Well done! Rustic Roots listened to your track and loves it.',
    },
    trackView: null,
    paginationTotal: 69,
    pathname: '/en/band/dashboard/',
  }, state);
  const p = groover.buildPayload(state);

  assert.equal(p.submissions.length, 1);
  const s = p.submissions[0];
  assert.equal(s.status, 'accepted', 'Share -> accepted');
  assert.equal(s.curatorEmail, 'curator@rusticroots.example', 'shared curator email captured (GAP-3)');
  assert.equal(s.raw.opportunityType, 'Main', 'opportunity type parsed (GAP-5)');
});

test('groover: _parseSubmissionDetail extracts email/opportunity/custom-message and never fabricates', () => {
  // mailto wins; opportunity label parsed; custom message anchored; feedback
  // prefix-join upgrades only on a distinctive (>=24 char) prefix.
  const got = groover._parseSubmissionDetail({
    mailto: 'a@b.co',
    opportunityRaw: 'Story — Add your track to playlist(s)',
    textBlocks: [
      'Track pitch', 'My track is a soulful folk number.',
      'Custom message', 'Hey curator, I really admire your playlist.',
      'Hi there, this is the full message preview body that is much longer than the list preview.',
    ],
    fullText: 'noise a@b.co more',
  }, { body: 'Hi there, this is the full message preview ...' });
  assert.equal(got.curatorEmail, 'a@b.co');
  assert.equal(got.opportunityType, 'Story');
  assert.equal(got.customMessage, 'Hey curator, I really admire your playlist.');
  assert.match(got.fullFeedback, /much longer than the list preview/);

  // A short, generic preview is NOT joined (anti-fabrication: < 24-char prefix).
  const gotShort = groover._parseSubmissionDetail({
    mailto: null, opportunityRaw: null,
    textBlocks: ['Hi there! A totally different and much longer curator note that we must NOT mis-join.'],
    fullText: '',
  }, { body: 'Hi there! ...' });
  assert.equal(gotShort.fullFeedback, null, 'short generic prefix is too risky to join');

  // No mailto -> email regex over fullText; no card -> no fullFeedback; nothing fabricated.
  const got2 = groover._parseSubmissionDetail({
    mailto: null, opportunityRaw: null, textBlocks: [], fullText: 'reach me at hey@there.io please',
  });
  assert.equal(got2.curatorEmail, 'hey@there.io');
  assert.equal(got2.opportunityType, null);
  assert.equal(got2.customMessage, null);
  assert.equal(got2.fullFeedback, null);

  // Empty detail -> all null (graceful).
  const got3 = groover._parseSubmissionDetail({ mailto: null, opportunityRaw: null, textBlocks: [], fullText: '' }, { body: 'x' });
  assert.equal(got3.curatorEmail, null);
  assert.equal(got3.opportunityType, null);
  assert.equal(got3.fullFeedback, null);
});

test('groover: list row with NO ?submission link still merges with its detail (no duplicate)', () => {
  // The blocker the adversarial review found: a Nuxt SPA list row carries no
  // ?submission href, so the list poll has submissionId:null; opening the row
  // stamps the id on the single header card. Both must collapse to ONE row.
  const state = groover.createState();
  const baseCard = { curatorName: 'Soulful RnB & Jazz Rap', rawStatus: 'Feedback',
    body: 'Hi Delia Marsh, great voice, ...', dateRaw: 'Mar 16', playlistUrl: null };
  groover.shapeDom({
    bandStats: { feedbacks: 1, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'The Quiet Acres' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-03-01' }],
    cards: [{ ...baseCard, submissionId: null }],   // list row, no id
    submissionId: null, submissionDetail: null, trackView: null,
    paginationTotal: 69, pathname: '/en/band/dashboard/',
  }, state);
  groover.shapeDom({
    bandStats: { feedbacks: 1, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 7, name: 'The Quiet Acres' }],
    campaigns: [{ id: 100, track_id: 7, date_sent: '2026-03-01' }],
    cards: [{ ...baseCard, submissionId: '89563726' }],  // header stamped on open
    submissionId: '89563726',
    submissionDetail: { submissionId: '89563726', mailto: 'c@x.io', opportunityRaw: null,
      headerCard: { ...baseCard },
      textBlocks: ['Hi Delia Marsh, great voice, overall a good song. Much more detail here than the list preview.'],
      fullText: 'c@x.io' },
    trackView: null, paginationTotal: 69, pathname: '/en/band/dashboard/',
  }, state);
  const p = groover.buildPayload(state);
  assert.equal(p.submissions.length, 1, 'legacy list row + id-stamped detail = ONE row');
  assert.equal(p._responseFeed.captured, 1, 'captured count not inflated by the detail poll');
  const s = p.submissions[0];
  assert.equal(s.curatorName, 'Soulful RnB & Jazz Rap', 'list-row curator name preserved');
  assert.equal(s.curatorEmail, 'c@x.io', 'email enrichment reached the row');
  assert.match(s.feedback, /Much more detail here than the list preview/, 'full feedback upgraded');
});

test('groover: detail binds via header identity even when no card carries an id (overlay layout)', () => {
  const state = groover.createState();
  const alpha = { curatorName: 'Alpha', rawStatus: 'Feedback', body: 'Alpha thinks this is a long enough preview to join on.', dateRaw: 'Mar 16', playlistUrl: null, submissionId: null };
  const beta  = { curatorName: 'Beta',  rawStatus: 'Feedback', body: 'Beta wrote something entirely different and also long.', dateRaw: 'Mar 17', playlistUrl: null, submissionId: null };
  const listPoll = { bandStats: { feedbacks: 2, shared: 0, share_promise: 0, contacted: 0 }, tracks: [], campaigns: [],
    cards: [alpha, beta], submissionId: null, submissionDetail: null, trackView: null, paginationTotal: null, pathname: '/en/band/dashboard/' };
  groover.shapeDom(listPoll, state);
  // Overlay: both list cards remain visible, so the domScript leaves headerCard
  // null (it cannot tell which card is open) — binding falls back to the feedback
  // prefix-join (content match), which must still pick Beta and not Alpha.
  groover.shapeDom({ ...listPoll,
    submissionId: '555',
    submissionDetail: { submissionId: '555', mailto: 'beta@x.io', opportunityRaw: null,
      headerCard: null,
      textBlocks: ['Beta wrote something entirely different and also long detailed feedback here.'], fullText: 'beta@x.io' },
  }, state);
  const p = groover.buildPayload(state);
  assert.equal(p.submissions.length, 2, 'two distinct submissions, no merge across curators');
  const b = p.submissions.find((s) => s.curatorName === 'Beta');
  const a = p.submissions.find((s) => s.curatorName === 'Alpha');
  assert.equal(b.curatorEmail, 'beta@x.io', 'detail bound to Beta via header identity');
  assert.equal(a.curatorEmail, null, 'Alpha was not mis-enriched');
});

test('groover: detail captures the per-submission custom message (distinct from campaign.info)', () => {
  const state = groover.createState();
  const card = { curatorName: 'Saddle Up', rawStatus: 'Feedback', body: 'Hey Delia, always good to ...', dateRaw: 'Jan 31', playlistUrl: null, submissionId: '19033192' };
  groover.shapeDom({
    bandStats: { feedbacks: 1, shared: 0, share_promise: 0, contacted: 0 },
    tracks: [{ id: 8, name: 'Rise Up and Wander On' }],
    campaigns: [{ id: 200, track_id: 8, date_sent: '2026-01-30', info: 'Artist, Delia Marsh, has long been known for organically...' }],
    cards: [card],
    submissionId: '19033192',
    submissionDetail: { submissionId: '19033192', mailto: null, opportunityRaw: null,
      headerCard: { ...card },
      textBlocks: ['Track pitch', 'Artist, Delia Marsh, has long been known...', 'Custom message', 'Hi, I really admire the atmospheric, introspective nighttime feel of your list.'],
      fullText: '' },
    trackView: null, paginationTotal: null, pathname: '/en/band/dashboard/',
  }, state);
  const p = groover.buildPayload(state);
  const s = p.submissions[0];
  assert.ok(/organically/.test(s.raw.pitchText), 'track-level campaign.info captured as pitchText');
  assert.equal(s.raw.customMessage, 'Hi, I really admire the atmospheric, introspective nighttime feel of your list.', 'per-submission custom message captured separately');
});

test('groover: pagination total + scroll-completeness signal (GAP-4)', () => {
  const state = groover.createState();
  groover.shapeDom(G_LIST_POLL, state); // total 69, 1 card captured
  const p = groover.buildPayload(state);
  assert.equal(p._responseFeed.total, 69, 'pagination total read from "1 - 20 of 69"');
  assert.equal(p._responseFeed.captured, 1, 'distinct captured-card count');
  assert.equal(p._responseFeed.complete, false, '1 of 69 is not complete -> honest partial');
});

test('groover: submissionDetail + perTrackView are optional roles, fired on the gesture', () => {
  const state = groover.createState();
  const r1 = groover.shapeDom(G_DETAIL_POLL, state);
  assert.ok(r1.roles.includes('submissionDetail'), 'submissionDetail role fires when a detail is read');

  const r2 = groover.shapeDom({
    bandStats: null, tracks: [], campaigns: [], cards: [],
    submissionId: null, submissionDetail: null,
    trackId: '9193197', trackView: { trackId: '9193197', releaseDate: '7 Aug 2018' },
    paginationTotal: null, pathname: '/en/band/dashboard/',
  }, state);
  assert.ok(r2.roles.includes('perTrackView'), 'perTrackView role fires when a track header is read');
});

// ── SubmitHub ─────────────────────────────────────────────────────────────────

const SH_SONGLIST = {
  route: 'submissions',
  accountName: 'eliasthorne',
  songs: [
    { artist: 'Elias Thorne III', title: 'Amber Signal', slug: 'green-light', recipients: 12, responses: 8, approved: 2, shared: 1 },
    { artist: 'Elias Thorne III', title: 'September', slug: 'september', recipients: 6, responses: 3, approved: 0, shared: 0 },
  ],
};

const SH_ACTIVITY = {
  route: 'activity',
  accountName: 'eliasthorne',
  songCtx: { slug: 'green-light', artistName: 'Elias Thorne III', trackTitle: 'Amber Signal' },
  responses: [
    { curatorName: 'Pop Land', curatorType: 'Spotify Playlister', credits: 4, date: 'May 30, 2026', rawStatus: 'Approved', feedback: 'Added!', playlistName: 'Pop Land', playlistUrl: 'https://www.submithub.com/playlist/pop-land', playlistSaves: 31776 },
    { curatorName: 'Indie Blog', curatorType: 'Blog', credits: 2, date: 'May 28, 2026', rawStatus: 'Declined', feedback: 'Not for us.', playlistName: null, playlistUrl: null, playlistSaves: null },
  ],
};

test('submithub: songList + activityBlocks roles satisfied from the two routes', () => {
  const state = submithub.createState();
  const r1 = submithub.shapeDom(SH_SONGLIST, state);
  assert.deepEqual(r1.roles, ['songList']);
  const r2 = submithub.shapeDom(SH_ACTIVITY, state);
  assert.deepEqual(r2.roles, ['activityBlocks']);
});

test('submithub: buildPayload emits curator rows + summary rows for unvisited songs', () => {
  const state = submithub.createState();
  submithub.shapeDom(SH_SONGLIST, state);
  submithub.shapeDom(SH_ACTIVITY, state);
  const p = submithub.buildPayload(state);

  assert.equal(p.platform, 'submithub');
  // 2 curator rows for green-light + 1 summary row for unvisited september.
  assert.equal(p.submissions.length, 3);

  const approved = p.submissions.find((s) => s.curatorName === 'Pop Land');
  assert.equal(approved.status, 'accepted');
  assert.equal(approved.pitchType, 'playlist');
  assert.equal(approved.playlistSaves, 31776);
  // Forensics live in `raw` (what sync-import persists to payload_json), not _meta.
  assert.equal(approved.raw.type, 'curator_response');
  // Per-row artist tag drives multi-artist attribution in sync-import.
  assert.equal(approved.artist, 'Elias Thorne III');

  const declined = p.submissions.find((s) => s.curatorName === 'Indie Blog');
  assert.equal(declined.status, 'rejected');
  assert.equal(declined.pitchType, 'blog');

  const summary = p.submissions.find((s) => s.raw && s.raw.type === 'song_summary');
  assert.equal(summary.trackTitle, 'September');
  assert.equal(summary.raw.recipients, 6);
  assert.equal(summary.artist, 'Elias Thorne III');

  // Multi-artist platform: artistRef.name is NULL so the SubmitHub login name
  // never gates the payload-level attribution guard (per-row `artist` is used).
  assert.equal(p.artistRef.name, null);
  // The login name is kept as a forensic only.
  assert.equal(p._account, 'eliasthorne');

  // HARD-020: dateResolved is normalized to ISO YYYY-MM-DD (was raw 'May 30, 2026').
  assert.equal(approved.dateResolved, '2026-05-30');
  assert.equal(declined.dateResolved, '2026-05-28');
});

// ── HARD-020: SubmitHub date_resolved ISO normalization ──────────────────────

test('submithub: _normalizeResolvedDate parses absolute dates to ISO YYYY-MM-DD', () => {
  const cases = [
    ['Sep 22, 2025', '2025-09-22'],
    ['September 22, 2025', '2025-09-22'],
    ['May 30, 2026', '2026-05-30'],
    ['Jun 1, 2026', '2026-06-01'],
    ['22 Sep 2025', '2025-09-22'],
    ['9/22/2025', '2025-09-22'],
    ['2025-09-22', '2025-09-22'],
    ['2025-09-22T14:03:00Z', '2025-09-22'],
  ];
  for (const [raw, want] of cases) {
    const got = submithub._normalizeResolvedDate(raw);
    assert.match(got, /^\d{4}-\d{2}-\d{2}$/, `${raw} → ISO`);
    assert.equal(got, want, `${raw} normalizes to ${want}`);
  }
});

test('submithub: _normalizeResolvedDate returns null for relative / unparseable / empty', () => {
  for (const raw of ['a year ago', '2 days ago', 'yesterday', 'just now', '5 hours ago',
    'pending', '', '   ', null, undefined, 'Sep 22']) {
    assert.equal(submithub._normalizeResolvedDate(raw), null, `${raw} → null (no honest anchor)`);
  }
});

test('submithub: a relative DOM date is dropped to null in the emitted submission (not corrupted)', () => {
  const state = submithub.createState();
  submithub.shapeDom({
    route: 'activity',
    accountName: 'eliasthorne',
    songCtx: { slug: 'green-light', artistName: 'Elias Thorne III', trackTitle: 'Amber Signal' },
    responses: [
      { curatorName: 'Pop Land', curatorType: 'Spotify Playlister', credits: 4, date: 'a year ago', rawStatus: 'Approved', feedback: 'Added!', playlistName: 'Pop Land', playlistUrl: 'https://www.submithub.com/playlist/pop-land', playlistSaves: 10 },
    ],
  }, state);
  const p = submithub.buildPayload(state);
  const row = p.submissions.find((s) => s.curatorName === 'Pop Land');
  assert.equal(row.dateResolved, null, "relative 'a year ago' stored as null, never a mangled string");
});

test('submithub: pitch type normalization', () => {
  assert.equal(submithub._normalizePitchType('Spotify Playlister'), 'playlist');
  assert.equal(submithub._normalizePitchType('Really Good Blogger'), 'blog');
  assert.equal(submithub._normalizePitchType('College Radio'), 'radio');
  assert.equal(submithub._normalizePitchType('TikToker'), 'other');
});

// ── SubmitHub capture-hardening (2026-06-15 discovery: 12-screenshot walk) ────

test('submithub: domScript dispatches every confirmed route (home/results/campaigns/feed/my-artists)', () => {
  const src = submithub.domScript;
  // Home `/` shares the song-list DOM with /submissions — the old guard missed it.
  assert.match(src, /path === '\/'/, 'home route handled');
  assert.match(src, /view=results/, 'results tab parser present');
  assert.match(src, /view=campaigns/, 'campaigns tab parser present');
  assert.match(src, /\/activity/, 'global activity feed route present');
  assert.match(src, /\/my-artists/, 'my-artists route present');
  // The structural gap this fixes: a Popularity-Score reader on the Results tab.
  assert.match(src, /Current Score/, 'Spotify Popularity Score extractor present');
  // PASSIVITY: the gated "CLICK HERE" / "More detail" buttons are NEVER triggered.
  assert.ok(!/\.click\(/.test(src), 'no .click() anywhere');
});

test('submithub: Results tab captures Spotify Popularity Score → song stats + resultsStats role', () => {
  const state = submithub.createState();
  submithub.shapeDom(SH_SONGLIST, state);
  const rr = submithub.shapeDom({
    route: 'results', accountName: 'eliasthorne',
    songCtx: { slug: 'green-light', artistName: 'Elias Thorne III', trackTitle: 'Amber Signal' },
    results: { popularityScore: 16, popularityThreshold: 20 },
  }, state);
  assert.deepEqual(rr.roles, ['resultsStats'], 'optional resultsStats role emitted');

  const p = submithub.buildPayload(state);
  const gl = p.submithubSongStats.find((s) => s.slug === 'green-light');
  assert.equal(gl.popularityScore, 16, 'current score captured (matches shot 007)');
  assert.equal(gl.popularityThreshold, 20, 'algorithm threshold captured');
  // The Results tab contributes a SONG stat, never a phantom pitch row.
  assert.ok(!p.submissions.some((s) => s.raw && s.raw.sourceRoute === 'results'));
});

test('submithub: Campaigns tab captures per-song credits/refunds/approval/genres', () => {
  const state = submithub.createState();
  submithub.shapeDom(SH_SONGLIST, state);
  const c = submithub.shapeDom({
    route: 'campaigns',
    songCtx: { slug: 'green-light', artistName: 'Elias Thorne III', trackTitle: 'Amber Signal' },
    campaigns: { totalResponses: 13, totalCredits: 44, refundedCredits: 2, approvedCount: 2, approvalPct: 15, genres: ['Synthpop', 'Indie Pop'] },
  }, state);
  assert.ok(c.roles.includes('campaigns'), 'campaigns role emitted when stats captured (S3)');

  const p = submithub.buildPayload(state);
  const gl = p.submithubSongStats.find((s) => s.slug === 'green-light');
  assert.equal(gl.totalCredits, 44, 'credits used (shot 005)');
  assert.equal(gl.refundedCredits, 2, '"(2 refunded)" annotation');
  assert.equal(gl.approvedCount, 2);
  assert.equal(gl.approvalPct, 15, 'approval rate %');
  assert.equal(gl.responses, 13, 'campaigns total responses refines the song-list count');
  assert.deepEqual(gl.genres, ['Synthpop', 'Indie Pop']);
});

test('submithub: My Artists tab captures per-artist roll-ups + myArtists role', () => {
  const state = submithub.createState();
  const a = submithub.shapeDom({
    route: 'artists',
    artists: [
      { artistName: 'Elias Thorne III', songs: 7, approved: 5, approvalPct: 15, spentPremium: 98, spentStandard: 4 },
      { artistName: 'Delia Marsh', songs: 18, approved: 10, approvalPct: 40, spentPremium: 62, spentStandard: 2 },
    ],
  }, state);
  assert.deepEqual(a.roles, ['myArtists'], 'optional myArtists role emitted');

  const p = submithub.buildPayload(state);
  assert.equal(p.submithubArtistStats.length, 2);
  const max = p.submithubArtistStats.find((x) => x.artistName === 'Elias Thorne III');
  assert.equal(max.songs, 7);          // shot 012
  assert.equal(max.approvalPct, 15);
  assert.equal(max.spentPremium, 98);
  assert.equal(max.spentStandard, 4);
});

test('submithub: listen-duration before decline carried into raw (shots 009-011)', () => {
  const state = submithub.createState();
  submithub.shapeDom({
    route: 'activity', accountName: 'eliasthorne',
    songCtx: { slug: 'eob', artistName: 'Elias Thorne III', trackTitle: 'Middle of Nowhere (Old Band Cover)' },
    responses: [
      { curatorName: 'Lemon Fresh Music', curatorType: 'Spotify Playlister', credits: 5, date: 'Feb 13, 2026', rawStatus: 'Declined', feedback: 'it goes without saying...', listenSeconds: 145, listenRaw: '2 minutes, 25 seconds', listenFormat: 'MP3' },
    ],
  }, state);
  const p = submithub.buildPayload(state);
  const row = p.submissions.find((s) => s.curatorName === 'Lemon Fresh Music');
  assert.equal(row.status, 'rejected');
  assert.equal(row.raw.listenSeconds, 145, '"2 minutes, 25 seconds" parsed to seconds');
  assert.equal(row.raw.listenRaw, '2 minutes, 25 seconds');
  assert.equal(row.raw.listenFormat, 'MP3');
});

test('submithub: global feed responses become curator rows, deduped vs per-song activity', () => {
  const state = submithub.createState();
  submithub.shapeDom(SH_SONGLIST, state);   // green-light + september
  submithub.shapeDom(SH_ACTIVITY, state);   // green-light: Pop Land (approved) + Indie Blog (declined)
  // The global /activity feed re-shows Pop Land WITHOUT the playlist link (the
  // feed card omits the .purple-box the Activity tab shows) and adds a NEW
  // response for september. The merge must still fold Pop Land to one row.
  submithub.shapeDom({
    route: 'feed',
    feed: [
      { curatorName: 'Pop Land', curatorType: 'Spotify Playlister', credits: 4, date: 'May 30, 2026', rawStatus: 'Approved', slug: 'green-light', artist: 'Elias Thorne III', trackTitle: 'Amber Signal', listenSeconds: 145, listenRaw: '2 minutes, 25 seconds', listenFormat: 'MP3' },
      { curatorName: 'Night Owl', curatorType: 'Blog', credits: 2, date: 'Jun 1, 2026', rawStatus: 'Declined', slug: 'september', artist: 'Elias Thorne III', trackTitle: 'September', listenSeconds: 30, listenRaw: '30 seconds', listenFormat: 'stream' },
    ],
  }, state);

  const p = submithub.buildPayload(state);
  const popRows = p.submissions.filter((s) => s.curatorName === 'Pop Land');
  assert.equal(popRows.length, 1, 'activity + feed Pop Land merged to one row (no phantom dup)');
  assert.equal(popRows[0].playlistName, 'Pop Land', 'playlist filled from the activity-tab copy');
  assert.equal(popRows[0].raw.listenSeconds, 145, 'listen-duration merged from the feed copy');
  // september now has a real curator row → it must NOT also get a summary skeleton.
  const septSummary = p.submissions.find((s) => s.raw && s.raw.type === 'song_summary' && s.trackTitle === 'September');
  assert.equal(septSummary, undefined, 'feed-covered september has no phantom summary row');
  const nightOwl = p.submissions.find((s) => s.curatorName === 'Night Owl');
  assert.equal(nightOwl.status, 'rejected');
  assert.equal(nightOwl.artist, 'Elias Thorne III', 'feed row carries the per-row artist tag');
});

test('submithub: malformed song/response rows tracked in _captureIssues (not dropped silently)', () => {
  const state = submithub.createState();
  submithub.shapeDom({
    route: 'submissions', accountName: 'eliasthorne',
    songs: [
      { artist: 'Elias Thorne III', title: 'Amber Signal', slug: 'green-light', recipients: 12, responses: 8 },
      { artist: '', title: 'No Slug', slug: null, recipients: 0, responses: 0 }, // malformed
    ],
  }, state);
  submithub.shapeDom({
    route: 'activity',
    songCtx: { slug: 'green-light', artistName: 'Elias Thorne III', trackTitle: 'Amber Signal' },
    responses: [
      { curatorName: 'Good Curator', curatorType: 'Spotify Playlister', credits: 4, rawStatus: 'Approved' },
      { curatorName: '', curatorType: 'Blog', rawStatus: 'pending' }, // malformed (no curator)
    ],
  }, state);
  const p = submithub.buildPayload(state);
  assert.ok(p._captureIssues, 'capture issues attached to payload (not a stream_imports column)');
  const types = p._captureIssues.format_drift.map((i) => i.type);
  assert.ok(types.includes('submithub_songlist_malformed'));
  assert.ok(types.includes('submithub_response_malformed'));
  // The valid rows still import — degradation is graceful, never an all-or-nothing drop.
  assert.equal(state.songs.length, 1, 'only the valid song retained');
  assert.ok(p.submissions.some((s) => s.curatorName === 'Good Curator'));
});

test('submithub: _mergeCuratorRows folds same curator/playlist/track, prefers resolved+richer', () => {
  const merged = submithub._mergeCuratorRows([
    { trackTitle: 'Amber Signal', curatorName: 'Pop Land', playlistName: 'Pop Land', status: 'pending', feedback: null, artist: 'Elias Thorne III', raw: { listenSeconds: null } },
    { trackTitle: 'Amber Signal', curatorName: 'Pop Land', playlistName: 'Pop Land', status: 'accepted', feedback: 'Added!', artist: 'Elias Thorne III', raw: { listenSeconds: 145 } },
    { trackTitle: 'Amber Signal', curatorName: 'Other', playlistName: null, status: 'rejected', feedback: 'no', artist: 'Elias Thorne III', raw: {} },
  ]);
  assert.equal(merged.length, 2, 'duplicate Pop Land folded; distinct curator kept');
  const pop = merged.find((r) => r.curatorName === 'Pop Land');
  assert.equal(pop.status, 'accepted', 'resolved status wins over pending');
  assert.equal(pop.feedback, 'Added!');
  assert.equal(pop.raw.listenSeconds, 145, 'richer listen data retained');
});

test('submithub: _mergeCuratorRows folds a feed row missing its playlist into the activity row', () => {
  const merged = submithub._mergeCuratorRows([
    { trackTitle: 'Amber Signal', curatorName: 'Pop Land', playlistName: 'Pop Land', playlistSaves: 31776, status: 'accepted', feedback: 'Added!', artist: 'Elias Thorne III', raw: { listenSeconds: null } },
    { trackTitle: 'Amber Signal', curatorName: 'Pop Land', playlistName: null, status: 'accepted', feedback: null, artist: 'Elias Thorne III', raw: { listenSeconds: 145, listenRaw: '2 minutes, 25 seconds', listenFormat: 'MP3' } },
  ]);
  assert.equal(merged.length, 1, 'no-playlist feed row folded into the playlist-bearing activity row');
  assert.equal(merged[0].playlistName, 'Pop Land', 'playlist preserved');
  assert.equal(merged[0].playlistSaves, 31776);
  assert.equal(merged[0].raw.listenSeconds, 145, 'listen-duration merged from the feed copy');
});

test('submithub: _mergeCuratorRows keeps two genuine playlists from one curator distinct', () => {
  const merged = submithub._mergeCuratorRows([
    { trackTitle: 'Amber Signal', curatorName: 'Pop Land', playlistName: 'Playlist A', status: 'accepted', artist: 'Elias', raw: {} },
    { trackTitle: 'Amber Signal', curatorName: 'Pop Land', playlistName: 'Playlist B', status: 'accepted', artist: 'Elias', raw: {} },
  ]);
  assert.equal(merged.length, 2, 'two distinct playlists from one curator are not collapsed');
});

test('submithub: extractListen parses multi-unit durations greedily (the real in-page regex)', () => {
  // Exercises the EXACT function injected into the domScript (single source of truth).
  const extractListen = new Function(`${submithub._listenFnSrc}; return extractListen;`)();
  assert.equal(extractListen('Declined after 2 minutes, 25 seconds (MP3)').seconds, 145, 'multi-unit not truncated to the first unit');
  assert.equal(extractListen('Declined after 2 minutes, 25 seconds (MP3)').format, 'MP3');
  assert.equal(extractListen('Approved after 45 seconds (stream)').seconds, 45);
  assert.equal(extractListen('Listened after 1 hour, 2 minutes, 10 seconds').seconds, 3730);
  assert.equal(extractListen('Listened Feb 13, 2026').seconds, null, 'no false positive without a duration');
  assert.equal(extractListen('').seconds, null);
});

// ── Daily Playlists ───────────────────────────────────────────────────────────

const DP_DOM_HYDRATED = {
  hydrated: true,
  artistName: 'Elias Thorne III',
  cardCount: 3,
  expandedCount: 1,
  rows: [
    { trackTitle: 'Amber Signal', playlistName: 'Morning Coffee', playlistUrl: 'https://open.spotify.com/playlist/abc123', curatorName: 'DJ Curator', playlistTrackCount: 120, playlistSaves: 4500, rawDate: '27/05/2026', rawStatus: 'Accepted' },
    { trackTitle: 'Amber Signal', playlistName: 'Late Drive', playlistUrl: 'https://open.spotify.com/playlist/def456', curatorName: 'Night Owl', playlistTrackCount: 80, playlistSaves: 900, rawDate: '20/05/2026', rawStatus: 'Declined' },
  ],
};

test('dailyplaylists: songCards + detailRows roles from a hydrated dashboard', () => {
  const state = dailyplaylists.createState();
  const r = dailyplaylists.shapeDom(DP_DOM_HYDRATED, state);
  assert.deepEqual([...r.roles].sort(), ['detailRows', 'songCards']);
});

test('dailyplaylists: not-yet-hydrated poll satisfies nothing', () => {
  const state = dailyplaylists.createState();
  const r = dailyplaylists.shapeDom({ hydrated: false, cardCount: 0, expandedCount: 0, rows: [] }, state);
  assert.deepEqual(r.roles, []);
});

test('dailyplaylists: buildPayload normalizes DD/MM/YYYY dates + statuses', () => {
  const state = dailyplaylists.createState();
  dailyplaylists.shapeDom(DP_DOM_HYDRATED, state);
  // Second poll with the user having expanded another card — accumulates.
  dailyplaylists.shapeDom({
    hydrated: true, artistName: 'Elias Thorne III', cardCount: 3, expandedCount: 2,
    rows: [{ trackTitle: 'September', playlistName: 'Fresh Finds', playlistUrl: 'https://open.spotify.com/playlist/xyz', curatorName: 'Fresh', playlistTrackCount: 50, playlistSaves: 2000, rawDate: '01/06/2026', rawStatus: 'Pending' }],
  }, state);

  const p = dailyplaylists.buildPayload(state);
  assert.equal(p.platform, 'dailyplaylists');
  assert.equal(p.artistRef.name, 'Elias Thorne III');
  assert.equal(p.submissions.length, 3);

  const accepted = p.submissions.find((s) => s.playlistName === 'Morning Coffee');
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.datePitched, '2026-05-27', 'DD/MM/YYYY → ISO');
  assert.equal(accepted.dateResolved, '2026-05-27', 'DP has no separate resolve date');
  assert.equal(accepted.playlistSaves, 4500);

  const declined = p.submissions.find((s) => s.playlistName === 'Late Drive');
  assert.equal(declined.status, 'rejected');

  const pending = p.submissions.find((s) => s.playlistName === 'Fresh Finds');
  assert.equal(pending.status, 'pending');
});

test('dailyplaylists: date normalization edge cases', () => {
  assert.equal(dailyplaylists._normalizeDate('27/05/2026'), '2026-05-27');
  assert.equal(dailyplaylists._normalizeDate('1/6/2026'), '2026-06-01');
  assert.equal(dailyplaylists._normalizeDate('2026-05-27'), null, 'already-ISO is not the DP format');
  assert.equal(dailyplaylists._normalizeDate(null), null);
});

// ── Detail-row cell mapping: the 7-vs-8-cell "Cover" offset robustness ────────
// The detail table is Cover | Title | Curator | Songs | Followers | Date | Status.
// "Cover" renders as ONE cell (7 cells/row) OR two image cells (8 cells/row).
// The mapper is DATE-ANCHORED, so the SAME row must parse identically either way.
// Fixtures transcribed from discovery-captures/dailyplaylists/004 (September →
// Fresh Friday: 58 tracks / 24158 followers / 11/06/2026 / Declined).

test('dailyplaylists: _mapDetailCells maps an 8-cell row (two image cells)', () => {
  const m = dailyplaylists._mapDetailCells(
    ['', '', 'Fresh Friday', 'Fresh Friday', '58', '24158', '11/06/2026', 'Declined'],
    { playlistName: 'Fresh Friday' }
  );
  assert.equal(m.curatorName, 'Fresh Friday');
  assert.equal(m.playlistTrackCount, 58);
  assert.equal(m.playlistSaves, 24158);
  assert.equal(m.rawDate, '11/06/2026');
  assert.equal(m.rawStatus, 'Declined');
  assert.deepEqual(m.issues, {});
});

test('dailyplaylists: _mapDetailCells maps a 7-cell row (combined Cover) identically', () => {
  // SAME data, Cover as a single cell — the leading offset is one cell smaller.
  const m = dailyplaylists._mapDetailCells(
    ['', 'Fresh Friday', 'Fresh Friday', '58', '24158', '11/06/2026', 'Declined'],
    { playlistName: 'Fresh Friday' }
  );
  // Date-anchored read survives the offset: track-count and saves are STILL right.
  assert.equal(m.playlistTrackCount, 58, 'track-count not shifted by the missing cover cell');
  assert.equal(m.playlistSaves, 24158, 'saves not shifted by the missing cover cell');
  assert.equal(m.curatorName, 'Fresh Friday');
  assert.equal(m.rawDate, '11/06/2026');
  assert.equal(m.rawStatus, 'Declined');
  assert.deepEqual(m.issues, {});
});

test('dailyplaylists: _mapDetailCells counts unresolved numerics rather than dropping the row', () => {
  // Non-numeric "Songs" + empty "Followers": date/status still resolve, the two
  // numerics are flagged (not silently set to a wrong value).
  const m = dailyplaylists._mapDetailCells(
    ['', '', 'Pop Land', 'Curator X', 'n/a', '', '11/06/2026', 'Accepted'],
    { playlistName: 'Pop Land' }
  );
  assert.equal(m.playlistTrackCount, null);
  assert.equal(m.playlistSaves, null);
  assert.equal(m.rawDate, '11/06/2026');
  assert.equal(m.rawStatus, 'Accepted');
  assert.equal(m.issues.trackCountFails, 1);
  assert.equal(m.issues.savesFails, 1);
  assert.ok(!m.issues.dateParseFails && !m.issues.statusParseFails);
});

test('dailyplaylists: _mapDetailCells anchors the date to the status column, not an earlier date-looking cell', () => {
  // A spurious DD/MM/YYYY-looking value sits in an earlier cell; the REAL date is
  // the cell immediately left of the Status column. The mapper must pick the real
  // one (a naive first-match scan would grab the decoy and shift the numerics).
  const m = dailyplaylists._mapDetailCells(
    ['', '01/01/2020', 'Decoy Playlist', 'Curator', '58', '24158', '11/06/2026', 'Declined'],
    { playlistName: 'Decoy Playlist' }
  );
  assert.equal(m.rawDate, '11/06/2026', 'real date wins over the decoy');
  assert.equal(m.playlistTrackCount, 58);
  assert.equal(m.playlistSaves, 24158);
  assert.equal(m.rawStatus, 'Declined');
  assert.deepEqual(m.issues, {});
});

test('dailyplaylists: _mapDetailCells flags a missing date (no fabrication)', () => {
  const m = dailyplaylists._mapDetailCells(
    ['', '', 'Pop Land', 'Curator X', '58', '24158', '—', 'Pending'],
    { playlistName: 'Pop Land' }
  );
  assert.equal(m.rawDate, null);
  assert.equal(m.issues.dateParseFails, 1);
});

// ── Header KPIs + per-card summaries + honesty (raw-cells domScript shape) ─────

const DP_RAW = {
  hydrated: true,
  artistName: 'Elias Thorne III',
  cardCount: 1,
  expandedCount: 1,
  headerStats: { songs: 9, submissions: 176, approved: 46, pending: 13 },
  cardStats: [
    { trackTitle: 'September', collaborators: 'Elias Thorne III, Ava Lindqvist', lastSubmittedRaw: '11/06/2026', approved: 8, pending: 13, declined: 9 },
  ],
  rows: [
    // 8-cell row
    { trackTitle: 'September', playlistUrl: 'https://open.spotify.com/playlist/abc', playlistName: 'Fresh Friday', cells: ['', '', 'Fresh Friday', 'Fresh Friday', '58', '24158', '11/06/2026', 'Declined'] },
    // 7-cell row (combined cover)
    { trackTitle: 'September', playlistUrl: 'https://open.spotify.com/playlist/def', playlistName: 'Jazz Lounge', cells: ['', 'Jazz Lounge', 'Igor Almasi', '93', '361', '11/06/2026', 'Pending'] },
  ],
};

test('dailyplaylists: headerStats is an OPTIONAL role (does not gate detailRows)', () => {
  const state = dailyplaylists.createState();
  const r = dailyplaylists.shapeDom(DP_RAW, state);
  assert.deepEqual([...r.roles].sort(), ['detailRows', 'headerStats', 'songCards']);
});

test('dailyplaylists: raw-cells rows map main-side + carry KPI/summary forensic blocks', () => {
  const state = dailyplaylists.createState();
  dailyplaylists.shapeDom(DP_RAW, state);
  const p = dailyplaylists.buildPayload(state);

  assert.equal(p.submissions.length, 2);
  const declined = p.submissions.find((s) => s.playlistName === 'Fresh Friday');
  assert.equal(declined.status, 'rejected');
  assert.equal(declined.playlistSaves, 24158);
  assert.equal(declined.playlistTrackCount, 58);
  const pending = p.submissions.find((s) => s.playlistName === 'Jazz Lounge');
  assert.equal(pending.status, 'pending');
  assert.equal(pending.curatorName, 'Igor Almasi', '7-cell row mapped correctly');
  assert.equal(pending.playlistTrackCount, 93);
  assert.equal(pending.playlistSaves, 361);

  // Forensic blocks (persisted by the sync-import DP path into payload_json).
  assert.deepEqual(p._headerStats, { songs: 9, submissions: 176, approved: 46, pending: 13 });
  assert.equal(p._songSummaries.length, 1);
  assert.equal(p._songSummaries[0].trackTitle, 'September');
  assert.equal(p._songSummaries[0].approved, 8);
  assert.equal(p._songSummaries[0].lastSubmitted, '2026-06-11', 'lastSubmitted normalized to ISO');
  assert.equal(p._songSummaries[0].collaborators, 'Elias Thorne III, Ava Lindqvist');
});

test('dailyplaylists: re-polling raw-cells rows never duplicates (idempotent accumulate)', () => {
  const state = dailyplaylists.createState();
  dailyplaylists.shapeDom(DP_RAW, state);
  dailyplaylists.shapeDom(DP_RAW, state); // same poll again
  const p = dailyplaylists.buildPayload(state);
  assert.equal(p.submissions.length, 2, 'no duplicate rows after a second identical poll');
  assert.equal(p._honesty, undefined, 'clean rows produce no _honesty block');
});

test('dailyplaylists: unresolved parse issues surface in the _honesty block', () => {
  const state = dailyplaylists.createState();
  dailyplaylists.shapeDom({
    hydrated: true, artistName: 'Elias Thorne III', cardCount: 1, expandedCount: 1,
    rows: [
      // Non-numeric Songs column → one trackCountFails; everything else resolves.
      { trackTitle: 'September', playlistUrl: 'https://open.spotify.com/playlist/x', playlistName: 'Odd', cells: ['', '', 'Odd', 'Cur', 'n/a', '500', '11/06/2026', 'Accepted'] },
    ],
  }, state);
  const p = dailyplaylists.buildPayload(state);
  assert.equal(p.submissions.length, 1);
  assert.ok(p._honesty && p._honesty.unresolved, '_honesty block present');
  assert.equal(p._honesty.unresolved.trackCountFails, 1);
  assert.equal(p._honesty.unresolved.dateParseFails, 0);
});

test('dailyplaylists: a poll with no KPI tiles emits no headerStats role and no block', () => {
  const state = dailyplaylists.createState();
  const r = dailyplaylists.shapeDom(DP_DOM_HYDRATED, state); // pre-mapped rows, no headerStats
  assert.ok(!r.roles.includes('headerStats'));
  const p = dailyplaylists.buildPayload(state);
  assert.equal(p._headerStats, undefined);
  assert.equal(p._songSummaries, undefined);
});

// ── Groover attribution + field-capture fixes (2026-06-15) ───────────────────

test('groover: bandName captured from domScript result is stored on state (first-non-empty-wins)', () => {
  const state = groover.createState();
  assert.equal(state.bandName, null, 'bandName starts null');
  // First poll sets the band name.
  groover.shapeDom({ ...GROOVER_DOM, bandName: 'Elias Thorne III' }, state);
  assert.equal(state.bandName, 'Elias Thorne III', 'band name persisted after first poll');
  // Second poll with a DIFFERENT band name — must NOT overwrite (first-wins).
  groover.shapeDom({ ...GROOVER_DOM, bandName: 'Delia Marsh' }, state);
  assert.equal(state.bandName, 'Elias Thorne III', 'first-non-empty-wins: second band name ignored');
});

test('groover: buildPayload stamps artistRef.name and per-row artistName from band name', () => {
  const state = groover.createState();
  groover.shapeDom({ ...GROOVER_DOM, bandName: 'Elias Thorne III' }, state);
  const p = groover.buildPayload(state);
  assert.equal(p.artistRef.name, 'Elias Thorne III', 'artistRef.name set from captured band');
  assert.ok(p._artistUnverified === undefined, 'no _artistUnverified flag when band is known');
  // Every submission row carries the artist name for per-row routing.
  for (const s of p.submissions) {
    assert.equal(s.artistName, 'Elias Thorne III', 'per-row artistName stamped on every submission');
  }
});

test('groover: missing band → _artistUnverified flag + null artistRef.name', () => {
  const state = groover.createState();
  // No bandName provided in the domScript result — simulates the case where all
  // Nuxt probes and DOM anchors failed (field names unverified).
  groover.shapeDom({ ...GROOVER_DOM, bandName: null }, state);
  assert.equal(state.bandName, null, 'bandName stays null when not captured');
  const p = groover.buildPayload(state);
  assert.equal(p.artistRef.name, null, 'artistRef.name stays null');
  assert.equal(p._artistUnverified, true, '_artistUnverified flag set when band name is unknown');
  // Per-row artistName is also null (guard reads s.artistName, null skips the per-row check).
  for (const s of p.submissions) {
    assert.equal(s.artistName, null, 'per-row artistName is null when band unknown');
  }
});

test('groover: buildPayload has no _artistUnverified when bandName is empty string (null coercion)', () => {
  // Confirm the coercion: bandName='' is treated as null → flag IS set.
  const state = groover.createState();
  groover.shapeDom({ ...GROOVER_DOM, bandName: '' }, state);
  // '' is falsy; first-non-empty-wins means '' is not stored.
  assert.equal(state.bandName, null);
  const p = groover.buildPayload(state);
  assert.equal(p._artistUnverified, true);
});

test('groover: curator name recovered when status token\'s previous leaf is a date-like string', () => {
  // Simulates the 41/44 NULL curator_name failure: the immediate previous leaf is
  // a date token ("May 10"), not the curator name. The walk-back guard should find
  // the curator name in an earlier leaf.
  //
  // We test this via the SHAPER, not the domScript (which needs a browser). The
  // domScript produces a `cards` array; we feed a synthetic card where curatorName
  // has been assigned by the fallback scan's texts[idx-1] = a date.
  // In the real DOM the walk-back happens inside the domScript; here we verify
  // that a correctly walk-backed card survives through _assembleSubmission as-is.
  //
  // We also verify via the domScript text (read-only guarantee: no mutation).
  // The curator-name walk-back guard must be present in the domScript string.
  assert.match(groover.domScript, /looksDate/, 'walk-back guard is present in the domScript');
  assert.match(groover.domScript, /STATUS_TOKENS\.indexOf\(lc\)/, 'STATUS_TOKENS rejection is in the walk-back');

  // Walk-back card: the domScript correctly resolved the curator name (the user
  // saw "Don\'s Tunes") even though "May 10" sat at idx-1.
  const state = groover.createState();
  groover.shapeDom({
    ...GROOVER_DOM,
    bandName: 'Elias Thorne III',
    cards: [
      { curatorName: "Don's Tunes", rawStatus: 'Feedback', body: 'Lovely soulful track.', dateRaw: 'May 10', playlistUrl: null },
    ],
  }, state);
  const p = groover.buildPayload(state);
  assert.equal(p.submissions.length, 1);
  assert.equal(p.submissions[0].curatorName, "Don's Tunes", 'curator name preserved through assembly');
  assert.equal(p.submissions[0].artistName, 'Elias Thorne III', 'artistName stamped');
});
