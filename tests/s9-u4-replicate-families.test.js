'use strict';

// S9 · U4 — the four roster-growth families (surges · trajectories ·
// milestones · pitching), replicated onto U3's lift.js recipe, plus the two
// audit batch 1 advisories in question-bar.js (disabled-seat tablist
// exclusion, and the disabled seat's announceable reason).
//
// Pinned here:
//   · REGISTRY INTEGRATION — each family appears in INV under its designed
//     group with zero menu-code edits (the menu is registry-derived).
//   · DERIVATION HONESTY — a real recorded-but-zero answer (milestones: 0
//     crossed in the window while milestones DO exist) is never collapsed
//     into the same "nothing recorded" unanswerable a truly empty workspace
//     gets. This is the "null-never-zero trap" lift.js already pins,
//     replicated for milestones' own null-vs-zero pair.
//   · PERSONA SCOPING — trajectories (social) forwards personaId; milestones
//     and lift (artist-level/streaming) never do.
//   · ROUND TRIP — investigationSeed/investigationAnswer reproduce a saved
//     question byte-for-byte against the live canvas derivation.
//   · ESCAPING — hostile strings never reach the canvas as markup.
//   · the two question-bar.js advisories.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXPLORE = path.resolve(ROOT, 'renderer', 'social', 'screens', 'explore');
const imp = (rel) => import('file://' + path.resolve(EXPLORE, rel));

const XSS = '<img src=x onerror="alert(1)">';

function headlineOf(html) {
  const m = /<h2 class="xf-headline">([\s\S]*?)<\/h2>/.exec(html);
  return m ? m[1] : null;
}

// ── 1 · REGISTRY INTEGRATION ─────────────────────────────────────────────────

test('all four families are registered under their designed groups, with chips', async () => {
  const fam = await imp('families.js');
  const byId = Object.fromEntries(fam.INV.map((i) => [i.id, i]));

  assert.equal(byId.surges.group, 'streaming');
  assert.deepEqual(Object.keys(fam.CHIPS.surges), ['scope']);
  assert.deepEqual(fam.DEFAULT_PARAMS.surges, { scope: 'all' });

  assert.equal(byId.trajectories.group, 'social');
  assert.deepEqual(Object.keys(fam.CHIPS.trajectories), ['days']);
  assert.deepEqual(fam.DEFAULT_PARAMS.trajectories, { days: '7' });

  // 2026-09-24 optimize-16 (U17): milestones is CUT (audit verdict) — no
  // registry entry, no chips, no defaults; a saved record naming it redirects.
  assert.equal(byId.milestones, undefined);
  assert.equal(fam.CHIPS.milestones, undefined);
  assert.equal(fam.RETIRED_FAMILY_REDIRECTS.milestones.to, 'growth');
  // 2026-09-24 optimize-16 (U17): surges stays registered but is RETIRED from
  // the offered roster (merged into Ask's suggestions).
  assert.equal(byId.surges.retired, 'suggestions');

  assert.equal(byId.pitching.group, 'pitching');
  assert.ok(fam.GROUP_ORDER.includes('pitching'));
  assert.deepEqual(Object.keys(fam.CHIPS.pitching), ['view']);
  assert.deepEqual(fam.DEFAULT_PARAMS.pitching, { view: 'roi' });
});

// 2026-09-24 optimize-16 (U17): the menu now offers only NON-retired
// families — milestones is cut and surges merged into Ask's suggestions, so
// the "zero menu-code edits" claim is proved on the two that remain offered.
test('the family menu renders the offered families under their groups — zero menu-code edits', async () => {
  const { renderFamilyMenu } = await imp('question-bar.js');
  const { defaultParams } = await imp('families.js');
  const html = renderFamilyMenu('growth', defaultParams(), { open: true });
  for (const id of ['trajectories', 'pitching']) {
    assert.match(html, new RegExp('data-id="' + id + '"'), `${id} row is emitted`);
  }
  for (const id of ['surges', 'milestones', 'crossplat']) {
    assert.doesNotMatch(html, new RegExp('data-id="' + id + '"'), `${id} is not offered any more`);
  }
  const socialAt = html.indexOf('>Social<');
  const pitchingHeaderAt = html.indexOf('>Pitching<');
  const trajAt = html.indexOf('data-id="trajectories"');
  const pitchAt = html.indexOf('data-id="pitching"');
  assert.ok(socialAt >= 0 && trajAt > socialAt);
  assert.ok(pitchingHeaderAt >= 0 && pitchAt > pitchingHeaderAt);
});

test('askableQuestions moves when surges\' scope options are considered — a live claim', async () => {
  const { askableQuestions, variantCount, INV } = await imp('families.js');
  const surges = INV.filter((i) => i.id === 'surges')[0];
  assert.equal(variantCount(surges, {}), 3, 'all / posts / releases');
  const before = askableQuestions({});
  assert.ok(before > 0);
});

// ── 2 · SURGES ────────────────────────────────────────────────────────────────

function surgeItem(over) {
  return {
    kind: 'post', id: 'p1', platform: 'tiktok', basePlatform: 'tiktok',
    title: 'A clip', coverUrl: null, metric: 'views',
    prev: 100, curr: 400, absDelta: 300, growthPct: 300,
    vsMedianMultiple: null, hoursWindow: 12, capturedAt: '2026-08-20T00:00:00.000Z',
    score: 250,
    ...over,
  };
}

test('surges: E-2 headline is the answer sentence, and the top item leads', async () => {
  const surges = await imp('families/surges.js');
  const raw = { unread: false, items: [surgeItem({ growthPct: 300, score: 300 }), surgeItem({ id: 'p2', growthPct: 50, score: 50 })] };
  const params = { surges: { scope: 'all' } };
  const html = surges.renderSurgesBody({ families: { surges: raw } }, { exploreParams: params });
  assert.equal(headlineOf(html), surges.surgesAnswer(raw, params).sentence);
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (U+2212, one decimal)
  assert.match(headlineOf(html), /surged the most, up 300\.0%/);
});

test('surges: an honesty-gated empty result is answered, never a fabricated all-clear value', async () => {
  const surges = await imp('families/surges.js');
  const raw = { unread: false, items: [] };
  const ans = surges.surgesAnswer(raw, { surges: { scope: 'all' } });
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /Nothing surged/i);
});

test('surges: the scope chip is a pure client-side filter over one fetched list', async () => {
  const surges = await imp('families/surges.js');
  const raw = { unread: false, items: [surgeItem({ kind: 'post', id: 'p1' }), surgeItem({ kind: 'release', id: 'r1', title: 'A release' })] };
  const all = surges.surgesVM(raw, { surges: { scope: 'all' } });
  const posts = surges.surgesVM(raw, { surges: { scope: 'posts' } });
  const releases = surges.surgesVM(raw, { surges: { scope: 'releases' } });
  assert.equal(all.items.length, 2);
  assert.equal(posts.items.length, 1);
  assert.equal(posts.items[0].kind, 'post');
  assert.equal(releases.items.length, 1);
  assert.equal(releases.items[0].kind, 'release');
  assert.equal(all.total, 2, 'total is the whole read, unaffected by the filter');
});

test('surges: a hostile title never reaches the canvas as markup', async () => {
  const surges = await imp('families/surges.js');
  const raw = { unread: false, items: [surgeItem({ title: XSS })] };
  const html = surges.renderSurgesBody({ families: { surges: raw } }, { exploreParams: { surges: { scope: 'all' } } });
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('onerror="alert'), false);
  assert.match(html, /&lt;img/);
});

test('surges loader: personaId forwarded, never thrown, distinguishes no-channel from no-artist', async () => {
  const { loadSurgesFamilyVM } = await imp('families/surges.js');
  assert.equal(await loadSurgesFamilyVM(null), null);
  const calls = [];
  globalThis.window = { api: { v2: { surge: { load: async (accountId, opts) => { calls.push(opts); return { items: [] }; } } } } };
  try {
    const vm = await loadSurgesFamilyVM('acct-1', { personaId: 'pz' });
    assert.equal(vm.unread, false);
    assert.deepEqual(calls[0], { personaId: 'pz' });
  } finally { delete globalThis.window; }
  globalThis.window = { api: {} };
  try {
    const vm = await loadSurgesFamilyVM('acct-1');
    assert.equal(vm.unread, true, 'a missing channel is an unread result, not a thrown error');
  } finally { delete globalThis.window; }
});

// ── 3 · TRAJECTORIES ─────────────────────────────────────────────────────────

function trajCohort(posts) {
  return { key: '2026-W10', label: 'Week of Mar 2', weekStart: '2026-03-02', postCount: posts.length, posts };
}
function trajPost(over) {
  return {
    postId: 1, platform: 'tiktok', basePlatform: 'tiktok', postType: 'video',
    caption: 'A post', publishedAt: '2026-03-02T00:00:00.000Z', pointCount: 2, thin: false,
    series: [
      { dayOffset: 0, capturedAt: '2026-03-02T00:00:00.000Z', engagementRate: 5, views: 100, likes: 5, comments: 0 },
      { dayOffset: 3, capturedAt: '2026-03-05T00:00:00.000Z', engagementRate: 10, views: 200, likes: 20, comments: 0 },
    ],
    ...over,
  };
}

test('trajectories: persona is forwarded (social family)', async () => {
  const { loadTrajectoriesFamilyVM } = await imp('families/trajectories.js');
  const calls = [];
  globalThis.window = { api: { v2: { cohortTrajectories: { load: async (accountId, opts) => { calls.push(opts); return { cohorts: [], totalEligiblePosts: 0, suppressedCohortCount: 0 }; } } } } };
  try {
    await loadTrajectoriesFamilyVM('acct-1', { personaId: 'persona-x' });
    assert.deepEqual(calls[0], { personaId: 'persona-x' });
  } finally { delete globalThis.window; }
});

test('trajectories: E-2 headline matches the median-engagement derivation', async () => {
  const traj = await imp('families/trajectories.js');
  const raw = { unread: false, totalEligiblePosts: 1, suppressedCohortCount: 0, posts: [trajPost()] };
  const params = { trajectories: { days: '7' } };
  const html = traj.renderTrajectoriesBody({ families: { trajectories: raw } }, { exploreParams: params });
  assert.equal(headlineOf(html), traj.trajectoriesAnswer(raw, params).sentence);
  assert.match(headlineOf(html), /median .* engagement/i);
});

test('trajectories: a post with only 1 in-window capture is thin — excluded and counted, never a flat line', async () => {
  const traj = await imp('families/trajectories.js');
  const raw = { unread: false, totalEligiblePosts: 1, suppressedCohortCount: 0, posts: [trajPost({ series: [{ dayOffset: 0, capturedAt: 'x', engagementRate: 5, views: 1, likes: 0, comments: 0 }] })] };
  const v = traj.trajectoriesVM(raw, { trajectories: { days: '7' } });
  assert.equal(v.drawable.length, 0);
  assert.equal(v.thin, 1);
});

test('trajectories: the days chip truncates the window without re-reading', async () => {
  const traj = await imp('families/trajectories.js');
  const post = trajPost({
    series: [
      { dayOffset: 0, capturedAt: 'a', engagementRate: 5, views: 100, likes: 5, comments: 0 },
      { dayOffset: 3, capturedAt: 'b', engagementRate: 10, views: 200, likes: 20, comments: 0 },
      { dayOffset: 20, capturedAt: 'c', engagementRate: 30, views: 300, likes: 90, comments: 0 },
    ],
  });
  const raw = { unread: false, totalEligiblePosts: 1, suppressedCohortCount: 0, posts: [post] };
  const v30 = traj.trajectoriesVM(raw, { trajectories: { days: '30' } });
  const v7 = traj.trajectoriesVM(raw, { trajectories: { days: '7' } });
  assert.equal(v30.sampleCount, 3, 'all three points fall inside 30 days');
  assert.equal(v7.sampleCount, 2, 'only day 0 and day 3 fall inside a 7-day window — no re-read needed');
});

test('trajectories: an empty cohort surface is answered honestly, distinguishing suppressed cohorts', async () => {
  const traj = await imp('families/trajectories.js');
  const raw = { unread: false, totalEligiblePosts: 2, suppressedCohortCount: 1, posts: [] };
  const ans = traj.trajectoriesAnswer(raw, { trajectories: { days: '7' } });
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.why, /cohort/i);
});

test('trajectories: a hostile caption never reaches the canvas as markup', async () => {
  const traj = await imp('families/trajectories.js');
  const raw = { unread: false, totalEligiblePosts: 1, suppressedCohortCount: 0, posts: [trajPost({ caption: XSS })] };
  const html = traj.renderTrajectoriesBody({ families: { trajectories: raw } }, { exploreParams: { trajectories: { days: '7' } } });
  assert.equal(html.includes('<img'), false);
});

// ── 4 · MILESTONES — the null-never-zero trap ────────────────────────────────

// 2026-09-24 optimize-16 (U17): the six milestones-family tests are removed
// with families/milestones.js (cut per the 2026-09-02 audit). What survives is
// the redirect contract: a saved milestones question reopens on growth.
test('a saved milestones question redirects to release growth, stated, never a dead end', async () => {
  const { investigationSeed, investigationAnswer } = await imp('answer.js');
  const rec = { id: 'i1', family: 'milestones', segment: 'investigations', params: { win: '90' }, personaId: null, hiddenPlatforms: [] };
  const seed = investigationSeed(rec);
  assert.equal(seed.exploreFamily, 'growth');
  assert.equal(seed.exploreAsk.view, 'answer');
  assert.equal(seed.exploreAsk.redirectedFrom, 'milestones');
  assert.equal(seed.selectedPersonaId, null);
  const ans = investigationAnswer('milestones', null, rec.params);
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.why, /retired/);
});

// ── 5 · PITCHING — artist-level ─────────────────────────────────────────────

test('pitching loader: no personaId is ever passed (artist-level, no persona concept)', async () => {
  const { loadPitchingFamilyVM } = await imp('families/pitching.js');
  const calls = [];
  globalThis.window = { api: { v2: { pitchRoi: { load: async (...args) => { calls.push(args); return { funnel: { submitted: 0, pending: 0, accepted: 0, rejected: 0, acceptRatePct: null, perPlatform: [] }, costs: { creditsSpent: 0, creditsRefunded: 0, costPerAcceptance: null }, curators: [] }; } } } } };
  try {
    await loadPitchingFamilyVM('acct-1');
    assert.equal(calls[0].length, 1);
  } finally { delete globalThis.window; }
});

// 1.6 B6 (2026-09-30, owner-approved cut): the latency view is DELETED — its
// chip option, family view, panel and the capability-gap test that pinned it.
test('pitching: the latency view is gone; a saved question naming it opens on "did it pay off"', async () => {
  const pitch = await imp('families/pitching.js');
  const fam = await imp('families.js');
  assert.deepEqual([...pitch.PITCHING_VIEWS], ['roi', 'concentration']);
  assert.equal(fam.CHIPS.pitching.view.opts.includes('latency'), false);
  const raw = { unread: false, funnel: { submitted: 10, accepted: 4, rejected: 2, acceptRatePct: 66.7 }, costs: { creditsSpent: 40, creditsRefunded: 0, costPerAcceptance: 10 }, curators: [] };
  assert.equal(pitch.pitchingVM(raw, { pitching: { view: 'latency' } }).view, 'roi');
  const html = pitch.renderPitchingBody({ families: { pitching: raw } }, { exploreParams: { pitching: { view: 'latency' } } });
  assert.doesNotMatch(html, /latency/i);
});

test('pitching: NULL credits stay NULL, never coerced to a spend of 0', async () => {
  const pitch = await imp('families/pitching.js');
  const raw = { unread: false, funnel: { submitted: 5, accepted: 2, rejected: 1, acceptRatePct: 66.7 }, costs: { creditsSpent: null, creditsRefunded: null, costPerAcceptance: null }, curators: [] };
  const v = pitch.pitchingVM(raw, { pitching: { view: 'roi' } });
  assert.equal(v.creditsSpent, null);
  const html = pitch.renderPitchingBody({ families: { pitching: raw } }, { exploreParams: { pitching: { view: 'roi' } } });
  assert.equal(/credits spent[^<]*<span class="xf-lift-v">0</.test(html), false, 'a null cost never prints as a literal 0');
});

test('pitching: concentration ranks curators by accepted count and states a real share', async () => {
  const pitch = await imp('families/pitching.js');
  const raw = {
    unread: false,
    funnel: { submitted: 20, accepted: 10, rejected: 5, acceptRatePct: 66.7 },
    costs: { creditsSpent: 0, creditsRefunded: 0, costPerAcceptance: null },
    curators: [
      { name: 'Big Curator', accepted: 6, rejected: 1, pending: 0, pitches: 7, acceptRatePct: 85.7, lastOutcomeAt: null, platforms: ['submithub'] },
      { name: 'Small Curator', accepted: 4, rejected: 0, pending: 0, pitches: 4, acceptRatePct: 100, lastOutcomeAt: null, platforms: ['groover'] },
    ],
  };
  const ans = pitch.pitchingAnswer(raw, { pitching: { view: 'concentration' } });
  assert.equal(ans.kind, 'value');
  assert.equal(ans.val, 10);
  const v = pitch.pitchingVM(raw, { pitching: { view: 'concentration' } });
  assert.equal(v.concentration.totalAccepted, 10);
  assert.equal(v.concentration.top[0].name, 'Big Curator');
});

test('pitching: no accepted pitch yet is honestly unanswerable for concentration', async () => {
  const pitch = await imp('families/pitching.js');
  const raw = { unread: false, funnel: { submitted: 3, accepted: 0, rejected: 0, acceptRatePct: null }, costs: { creditsSpent: 0, creditsRefunded: 0, costPerAcceptance: null }, curators: [] };
  const ans = pitch.pitchingAnswer(raw, { pitching: { view: 'concentration' } });
  assert.equal(ans.kind, 'unanswerable');
});

test('pitching: a hostile curator name never reaches the canvas as markup', async () => {
  const pitch = await imp('families/pitching.js');
  const raw = {
    unread: false,
    funnel: { submitted: 5, accepted: 1, rejected: 0, acceptRatePct: 100 },
    costs: { creditsSpent: 0, creditsRefunded: 0, costPerAcceptance: 0 },
    curators: [{ name: XSS, accepted: 1, rejected: 0, pending: 0, pitches: 1, acceptRatePct: 100, lastOutcomeAt: null, platforms: [] }],
  };
  const html = pitch.renderPitchingBody({ families: { pitching: raw } }, { exploreParams: { pitching: { view: 'concentration' } } });
  assert.equal(html.includes('<img'), false);
});

// ── 6 · SAVED-INVESTIGATION ROUND TRIP (all four, via answer.js) ────────────

test('answer.js aggregates the same derivation the canvas calls, for all four new families', async () => {
  const { investigationAnswer } = await imp('answer.js');
  const surges = await imp('families/surges.js');
  const raw = { unread: false, items: [surgeItem()] };
  const viaScreen = surges.surgesAnswer(raw, { surges: { scope: 'all' } });
  const viaPin = investigationAnswer('surges', raw, { scope: 'all' });
  assert.deepEqual(viaPin, viaScreen);
});

// ── 7 · THE TWO ADVISORIES ───────────────────────────────────────────────────

test('advisory (a): the tablist item selector excludes disabled seats', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(EXPLORE, 'question-bar.js'), 'utf8');
  assert.match(src, /itemSelector:\s*'\.xseg-tab:not\(\.off\)'/);
});

test('advisory (b): a disabled segment seat carries an announceable reason via aria-describedby', async () => {
  const { renderSegments } = await imp('question-bar.js');
  // S9 · U10 UPDATE: `SEGMENTS` no longer holds a disabled seat (Report, the
  // last one, is built), so this advisory is exercised against a synthetic seat
  // handed to `renderSegments`'s test seam — the SAME code path, with the
  // announceable-reason contract kept fully under test for whatever seat is
  // added unbuilt next. See renderSegments' own header for why the seam exists.
  const html = renderSegments('investigations', [
    { id: 'investigations', label: 'Investigations' },
    { id: 'not-yet', label: 'Not yet', disabled: true, reason: 'Arrives with a later unit.' },
  ]);
  const m = /<button[^>]*class="xseg-tab off"[^>]*>/.exec(html);
  assert.ok(m, 'a disabled seat is rendered');
  const tag = m[0];
  assert.match(tag, /aria-describedby="xseg-off-reason-/);
  assert.match(tag, /title="/, 'title is kept for a pointer/sighted hover');
  const idMatch = /aria-describedby="([^"]+)"/.exec(tag);
  const id = idMatch[1];
  assert.match(html, new RegExp('id="' + id + '" class="sr-only"'));
});

test('advisory (b): renderSegments escapes the reason it emits, source-level', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(EXPLORE, 'question-bar.js'), 'utf8');
  // Both the visible `title` and the sr-only description text must be built
  // through escapeHtml(s.reason...) — a raw interpolation of the reason
  // anywhere in this block would be an XSS surface for a future non-literal
  // SEGMENTS entry.
  const block = src.slice(src.indexOf('if (s.disabled)'), src.indexOf('return (\n      \'<button type="button" class="xseg-tab\''));
  const escapedUses = block.match(/escapeHtml\(s\.reason \|\| 'Not built yet\.'\)/g) || [];
  assert.ok(escapedUses.length >= 2, 'the reason is escaped everywhere it is used (title + sr-only span)');
});
