'use strict';

// tests/opt-w1c-u21a-weekly-brief-clone.test.js — optimize-16 wave 1c, unit
// 2.1a (2026-09-25). The weekly brief read model on the owner's cloned
// profile (READ-ONLY: node:sqlite readOnly). Reproduces the facts DESIGN-1.6
// §5.2 and the unit brief pin, and checks every Today mock defect listed in
// DESIGN-1.6 §9 is absent from the output. Skips when the clone is not on this
// machine; tests/opt-w1c-u21a-weekly-brief-hermetic.test.js pins the rules on
// a seeded in-memory DB everywhere.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const T = require('../electron/v2/read-models/presentation/timing-context.js');
const { parsePitchDate } = require('../electron/v2/read-models/_pitch-date.js');

const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP, CLONE_PROFILE_DIR } = require('./_clone-fixture.cjs');
const PROFILE = process.env.SA_U21A_CLONE_PROFILE || CLONE_PROFILE_DIR;
// 2026-09-27 optimize-16 held-writes: read the frozen fixture, not the live
// clone (which has since applied data changes 060-063 and would drift these
// pinned facts out from under the test).
const CLONE = CLONE_FIXTURE;
const skip = CLONE_FIXTURE_SKIP;
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';
const NOW = '2026-09-25T15:00:00Z';

const cache = new Map();
function brief(accountId, extra = {}) {
  const key = accountId + JSON.stringify(extra);
  if (cache.has(key)) return cache.get(key);
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const b = B.loadWeeklyBrief(db, { accountId, now: NOW, ...extra });
    cache.set(key, b);
    return b;
  } finally { db.close(); }
}
function withClone(fn) {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try { return fn(db); } finally { db.close(); }
}
const everyMove = (b) => b.cards.concat(b.alsoUnusual, b.moreUnusualList);

// Every prose string the renderer will print (captions, titles and playlist
// names are data and are checked separately).
const PROSE_KEYS = new Set(['text', 'headline', 'line', 'sentence', 'lead', 'usualLine', 'ladder', 'leadText',
  'readerText', 'endLabel', 'label', 'sub', 'words', 'captureNextReader', 'noMeasurableChangeText', 'tooNewText',
  'first', 'more', 'baseRateText', 'sameTime', 'caveat', 'noJumpText', 'shareText', 'head', 'meta', 'ageText',
  'dateText', 'latestText', 'vsText', 'asOfText', 'endsOnNote', 'basisLabel', 'firstRun', 'display',
  // 2026-09-25 optimize-16 w1c fix round: new prose fields are linted too.
  'alsoOnText', 'metricLabel', 'sourceText', 'sampleText', 'bestText']);
const DATA_PARENTS = new Set(['unseen', 'titles', 'context', 'postsInInterval']);
function prose(obj, out = [], parent = null) {
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (DATA_PARENTS.has(k)) continue;
    if (typeof v === 'string' && PROSE_KEYS.has(k)) out.push({ key: k, parent, v });
    else if (v && typeof v === 'object') prose(v, out, k);
  }
  return out;
}

test('CLONE Elias: the Instagram +8,851 card (Sep 14 → Sep 21, usual about +18) with the Voice reel folded in', { skip }, () => {
  const b = brief(MAX);
  const ig = b.cards.find((c) => c.id === 'audience:instagram');
  assert.ok(ig, 'Instagram is one of the four cards');
  assert.equal(ig.kind, 'audience');
  assert.equal(ig.jump, true);
  assert.equal(ig.change.value, 8851);
  assert.deepEqual([ig.readings.base.date, ig.readings.base.value, ig.readings.new.date, ig.readings.new.value],
    ['2026-09-14', 27951, '2026-09-21', 36802]);
  assert.equal(ig.readings.text, 'Sep 14 → Sep 21 · 7 days');
  assert.equal(ig.headline, 'Instagram followers on @eliasthornemusic rose +8,851, from 27,951 on Sep 14 to 36,802 on Sep 21 (+31.7%).');
  assert.equal(ig.usualLine, 'A usual week is about +18 (the last 8 weeks ran −7 to +68)');
  assert.equal(ig.jumpWords.headline, 'Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)');
  assert.equal(ig.jumpWords.share, '96%');
  assert.equal(ig.tone, 'good');
  // The Voice reel (IG 1651, Sep 15) is named in the timing note and folded in.
  assert.deepEqual(ig.timing.posts.map((p) => p.id), [1651, 1650]);
  assert.ok(ig.folded, 'a post is folded into the jump card');
  assert.equal(ig.folded.postId, 1651);
  assert.equal(ig.folded.label, 'around the same time');
  assert.equal(ig.folded.figure.value, 4221780);
  assert.equal(ig.folded.basis, 'ages_differ');
  assert.equal(ig.folded.agesDiffer, true);
  assert.match(ig.folded.words, /ages differ/, 'an ages-differ multiple always says so (mock defect "217×")');
  // Folded posts never also stand as their own card.
  assert.ok(!everyMove(b).some((c) => c.id === 'post:1651'));
  // Its passport names the account and person.
  assert.equal(ig.folded.passport.whose.handle, 'eliasthornemusic');
  assert.equal(ig.passport.compare.usual.k, 8);
  assert.equal(ig.passport.compare.jump, true);
  // One drill-down that keeps artist, metric and window.
  assert.deepEqual(ig.door.params, { section: 'audience', platform: 'instagram', metric: 'followers', from: '2026-09-14', to: '2026-09-21' });
  assert.equal(ig.evidence.ref.platformKey, 'instagram');
  assert.deepEqual(ig.evidence.marks.jump, { from: '2026-09-14', to: '2026-09-21' });
});

test('CLONE Elias: Spotify monthly listeners +362 is a gauge move, never growth and never tinted', { skip }, () => {
  const b = brief(MAX);
  const g = everyMove(b).find((c) => c.id === 'gauge:spotify_ml');
  assert.ok(g, 'the +362 move is unusual (larger than the ±85 swing), so it is listed');
  assert.equal(g.kind, 'listener_gauge');
  const card = b.cards.find((c) => c.id === 'gauge:spotify_ml') || null;
  const text = card ? card.headline : g.sentence;
  assert.equal(text, 'Spotify monthly listeners were 2,558 as of Sep 20, vs 2,196 on Sep 12 (+16.5%).');
  assert.doesNotMatch(text, /\b(rose|grew|gained|growth|turned up)\b/);
  assert.doesNotMatch(text, /28/, '§10: the window is never stored for Spotify monthly listeners, so no "28 days"');
  if (card) {
    assert.equal(card.tone, null, 'rolling metrics are never tinted');
    assert.equal(card.ladder, 'larger than a usual week’s swing (±85)');
  }
  assert.equal(g.passport.metric.kind, 'monthly_listeners');
  assert.equal(g.passport.period.recorded, false);
  assert.equal(g.passport.compare.jump, false, 'a gauge never "jumps"');
  // Its ledger row stays neutral: "vs 2,196 · Sep 12", no signed change.
  const row = b.ledger.find((r) => r.key === 'spotify_ml');
  assert.equal(row.latestText, '2,558');
  assert.equal(row.vsText, 'vs 2,196 · Sep 12');
});

test('CLONE Delia: YouTube Music is NOT a card (step-aware: "+1,809" holds 9 exact plays)', { skip }, () => {
  const b = brief(DELIA);
  assert.ok(!everyMove(b).some((c) => c.platform === 'youtubemusic'), 'no YouTube Music move anywhere in What changed');
  const ytm = b.steady.items.find((i) => i.key === 'streams:youtubemusic');
  assert.ok(ytm, 'it is listed as steady, with its metric named');
  assert.match(ytm.label, /^YouTube Music plays a week \(81 songs\)$/);
  const row = b.ledger.find((r) => r.key === 'youtubemusic_plays_week');
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) added a Sep 25 reading (same cumulative total as Sep 24,
  // 490,742); the read model's streams series is capped at the brief's
  // clock (now, Sep 25 here — weekly-brief-read-model.js's _streamService
  // "readings after the brief's clock are ignored" cap), so the basis
  // extends by one more day to Sep 14 → Sep 25 (11 days, past the 10-day
  // gap threshold); recomputed by SQL against release_metric_points
  // (488,933 on Sep 14 → 490,742 on Sep 25, 1,809/11*7 ≈ 1,151 a week).
  // numbers-17: the ledger has ONE YouTube Music week number (the cumulative
  // row over the service's own window); the artist-wide-hop rate row is retired.
  assert.equal(row, undefined, 'youtubemusic_plays_week is retired from the ledger');
  assert.ok(b.ledger.find((r) => r.key === 'cumulative:youtubemusic'));
  // "Steady week; …3×" (mock defect) — the headline only exists with zero cards.
  if (b.cards.length) assert.equal(b.steady.headline, null);
});

test('CLONE Delia: Pitches waiting in age bands from the pitch date to today; Groover set aside and flagged', { skip }, () => {
  const b = brief(DELIA);
  const pw = b.needsYou.pitchesWaiting;
  // Independent count straight from the table.
  // 2026-09-25 optimize-16 w2pre (u2d5, D5): the brief now folds Daily
  // Playlists re-capture twins (curator with/without the "\nStandard" tier
  // line; accepted > rejected > pending), so the independent count applies
  // the same identity in SQL: a pitch is waiting only when no twin is decided.
  const rows = withClone((db) => db.prepare(`
    SELECT platform_key, min(date_pitched) AS date_pitched FROM (
      SELECT platform_key, date_pitched, status, lower(trim(playlist_name)) AS pl, lower(trim(track_title)) AS tr,
             lower(trim(CASE WHEN instr(curator_name, char(10)) > 0 THEN substr(curator_name, 1, instr(curator_name, char(10)) - 1)
                             ELSE coalesce(curator_name, '') END)) AS ck
        FROM pitch_submissions WHERE account_id = ?)
    GROUP BY platform_key, ck, pl, tr
    HAVING sum(status = 'accepted') = 0 AND sum(status = 'rejected') = 0 AND sum(status = 'pending') > 0`).all(DELIA));
  const expect = { over_90: 0, '60_90': 0, '30_60': 0, under_30: 0, date_unknown: 0 };
  for (const r of rows) {
    if (r.platform_key === 'groover') continue;
    const iso = parsePitchDate(r.date_pitched);
    if (!iso) { expect.date_unknown += 1; continue; }
    const age = Math.round((Date.parse('2026-09-25T00:00:00Z') - Date.parse(iso + 'T00:00:00Z')) / 86400000);
    if (age > 90) expect.over_90 += 1; else if (age >= 60) expect['60_90'] += 1; else if (age >= 30) expect['30_60'] += 1; else expect.under_30 += 1;
  }
  const got = Object.fromEntries(Object.keys(expect).map((k) => [k, (pw.bands.find((x) => x.key === k) || { count: 0 }).count]));
  assert.deepEqual(got, expect);
  // 2026-09-25 optimize-16 w2pre (u2d5, D5): 15/3 = 18 counted re-capture twins; 8/2 = 10 real pitches.
  assert.deepEqual(got, { over_90: 8, '60_90': 2, '30_60': 0, under_30: 0, date_unknown: 0 });
  assert.equal(pw.total, 10);
  assert.equal(pw.bands[0].label, 'Over 90 days');
  assert.match(pw.bands[0].text, /^8 · "Long Way Round", "Quill Of The 44's - Live" \+1$/);
  assert.equal(pw.basis, 'Statuses last checked: Daily Playlists Jul 13 · ages from the pitch date to Sep 25');
  // The Groover filing anomaly is its own caution row, not a pitch or a result.
  const an = b.needsYou.results.anomalies;
  assert.equal(an.length, 1);
  assert.equal(an[0].glyph, 'caution');
  assert.equal(an[0].text, '3 Groover submissions under Delia Marsh name Elias Thorne\'s "Middle of Nowhere"');
  assert.ok(!b.needsYou.results.unseen.some((u) => u.service === 'Groover'));
});

test('CLONE Elias: Pitches waiting — SubmitHub has no pitch date, so it is "Date unknown" with the reason', { skip }, () => {
  const pw = brief(MAX).needsYou.pitchesWaiting;
  const unknown = pw.bands.find((x) => x.key === 'date_unknown');
  // 2026-09-25 optimize-16 w2pre (u2d5 fix round, D5): 12 counted the "Cooler
  // Than Me" SubmitHub song summary three times (legacy id 39 + exact copies
  // 336/337, same release, status and blank day); counted once it is 10.
  assert.equal(unknown.count, 10);
  assert.equal(unknown.label, "Date unknown (SubmitHub doesn't give a pitch date)");
  // 2026-09-25 optimize-16 w2pre (u2d5, D5): 20 counted 8 Daily Playlists rows
  // for 3 real pitches and 12 SubmitHub rows for 10; 3 + 10 = 13 (DESIGN-1.6
  // "13 · 3 Daily Playlists · 10 SubmitHub").
  // 2026-09-27 optimize-16 W2 integrate (D5 slug≡title): Daily Playlists row 23
  // ("Music Victory" / "Music Victory Jazz", pending) is the emoji-stripped
  // spelling of rows 41/539 ("Music Victory 🎶✌" / "… Jazz 🎺", rejected, same
  // song and day); folded, that pitch is declined, so 2 + 10 = 12.
  assert.equal(pw.total, 12);
});

test('CLONE both artists: the Apple age & gender stale line is in Coverage (What\'s missing), said once', { skip }, () => {
  for (const [id, since] of [[MAX, 'Aug 4'], [DELIA, 'Jul 18']]) {
    const b = brief(id);
    const line = b.missing.find((m) => m.kind === 'skipped_step' && m.key === 'apple:demographics');
    assert.ok(line, id);
    assert.equal(line.text, `Apple Music age & gender were skipped on the Sep 21 capture; Audience › Who is still from ${since}.`);
    assert.equal(line.action.label, 'Start');
    const chip = b.coverage.chips.find((c) => c.platform === 'apple' && c.lane === 'team');
    assert.equal(chip.gradeWord, 'Incomplete');
    assert.equal(chip.saidIn, 'missing', 'the chip does not repeat the kind');
    // Needs you never repeats it.
    assert.ok(!b.needsYou.captureNext.some((x) => x.key === 'apple:demographics'));
    // Readers get "How to capture", never Start.
    const r = brief(id, { role: 'reader' });
    assert.equal(r.missing.find((m) => m.key === 'apple:demographics').action.label, 'How to capture');
    assert.equal(r.needsYou.captureNext.length, 0);
    assert.match(r.needsYou.captureNextReader || 'none', /^(Waiting on \d+ team captures?: .+\.|none)$/);
  }
});

test('CLONE: the masthead names the week by its newest capture, with no synthetic start date', { skip }, () => {
  const m = brief(MAX).masthead;
  assert.equal(m.line, 'Week ending Mon Sep 21 · 4 days ago');
  assert.equal(m.endDate, '2026-09-21');
  const k = brief(DELIA).masthead;
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved Delia's newest capture (Instagram) to Sep 27; recomputed
  // by SQL against daily_snapshots (max snapshot_date/scraped_at for Delia
  // is 2026-09-27T16:02:03Z on Instagram). ageDays is now negative (the
  // fixed test clock of Sep 25 predates that capture), and the masthead
  // clamps a non-positive age to "today" (collector-status.js ageWords).
  assert.equal(k.line, 'Week ending Sun Sep 27 · today');
  for (const x of [m, k]) assert.doesNotMatch(x.line, /–|\bsince\b|→/, 'no window start (mock defect: synthetic span)');
  assert.match(m.leadText, /^\d+ unusual moves? · 2 things missing · \d+ captures? to do$/);
});

test('CLONE: the Facebook page-likes → followers switch is said once in What\'s missing, never as growth', { skip }, () => {
  const b = brief(MAX);
  const sw = b.missing.filter((m) => m.kind === 'source_switch');
  assert.equal(sw.length, 1, 'both Facebook accounts in one line');
  assert.equal(sw[0].text, '↻ Facebook (2 accounts) now reports followers instead of page likes (from Sep 21). No change is shown across the switch.');
  assert.ok(!everyMove(b).some((c) => c.platform === 'facebook' && c.kind === 'audience'));
  const row = b.ledger.find((r) => r.key === 'social:facebook');
  assert.match(row.vsText, /^Not comparable: measure changed Sep 21/);
});

test('CLONE: cards are capped at 4 and ranked by distance from usual; the rest are named, never dropped', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const b = brief(id);
    assert.ok(b.cards.length <= 4);
    assert.ok(b.alsoUnusual.length <= 4);
    const all = everyMove(b);
    assert.equal(all.length, b.whatChanged.total);
    const ranks = all.map((c) => c.rank);
    assert.deepEqual(ranks, ranks.slice().sort((x, y) => x - y));
    for (let i = 1; i < b.cards.length; i += 1) assert.ok(b.cards[i - 1].distance >= b.cards[i].distance);
    if (b.cards.length) assert.equal(b.whatChanged.meta, `${b.cards.length} of ${b.whatChanged.total} unusual move${b.whatChanged.total === 1 ? '' : 's'}`);
  }
});

test('CLONE: every card carries a sentence, two readings or a post figure, a passport and one door', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    for (const c of brief(id).cards) {
      assert.ok(c.headline && /\d/.test(c.headline), `${c.id}: the number is inside the sentence`);
      assert.equal(T.causalVerbIn(c.headline), null, c.id);
      if (c.timing) assert.equal(T.causalVerbIn(`${c.timing.lead} ${c.timing.baseRateText}`), null, c.id);
      assert.ok(c.passport && c.passport.metric && c.passport.metric.kind, `${c.id}: metric kind`);
      assert.ok(c.passport.whose.artist, `${c.id}: whose`);
      assert.ok(c.passport.asOf.dataDate, `${c.id}: as of`);
      assert.ok(c.passport.period && c.passport.period.kind, `${c.id}: period`);
      assert.ok(c.passport.exact, `${c.id}: exactness`);
      assert.ok(c.passport.compare, `${c.id}: compared with what`);
      assert.ok(c.door && c.door.route && c.door.params, `${c.id}: one door`);
      if (c.kind === 'post') assert.ok(c.post.figure && c.post.ratio >= 2);
      else assert.ok(c.readings.base.date && c.readings.new.date);
    }
  }
});

test('CLONE: nothing is marked new without a last-seen stamp; with one, only readings after it', { skip }, () => {
  const b = brief(MAX);
  assert.ok(b.cards.every((c) => c.isNew === null), 'mock defect: "New" chips without a stamp');
  assert.equal(b.masthead.sinceLastSeen, null);
  const s = brief(MAX, { lastSeen: '2026-09-18T12:00:00Z' });
  const ig = s.cards.find((c) => c.id === 'audience:instagram');
  assert.equal(ig.isNew, true);
  assert.match(s.masthead.sinceLastSeen.text, /^Since Sep 18: \d+ new captures? · \d+ new changes?$/);
});

test('CLONE: the streams rows are cumulative first; Spotify\'s own 7-day figure is a named cross-check', { skip }, () => {
  const rows = brief(MAX).ledger;
  assert.equal(rows.find((r) => r.key === 'spotify_plays_week'), undefined, 'the Spotify own-7d row is no longer the streams headline');
  const tot = rows.find((r) => r.key === 'streams_total');
  assert.equal(tot.kind, 'streams_total');
  assert.match(tot.lifetime.text, /^[≈\u2009 ]*[\d,]+ streams across \d+ services/);
  assert.match(tot.gain.text, /^[≈+\u2009 ]*\+[\d,]+ streams across (\d+ of )?\d+ services, over \d+(\u2013\d+)? days/);
  assert.ok(tot.breakdown.length >= 2, 'the per-service breakdown always ships with the combined figure');
  const sp = rows.find((r) => r.key === 'spotify_own_7d_check');
  assert.equal(sp.kind, 'crosscheck');
  assert.match(sp.label, /^Spotify's own 7-day figure, cross-check \(10 songs\)$/);
  assert.equal(sp.own.value, 4637, "Spotify's own 7-day figure, through Sep 20");
  // Fixed order.
  const keys = rows.map((r) => r.key);
  assert.deepEqual(keys.slice(0, 3), ['spotify_ml', 'spotify_followers', 'streams_total']);
  assert.ok(keys.indexOf('social:instagram') < keys.indexOf('social:instagram_2'), 'primary persona first');
  // Small accounts are named in the footer, not dropped.
  const foot = rows.find((r) => r.key === 'footer:small');
  assert.ok(foot && /SoundCloud followers/.test(foot.text));
});

test('CLONE: unseen pitch results are real decisions only, "recorded", with the history import counted apart', { skip }, () => {
  const r = brief(MAX).needsYou.results;
  assert.equal(r.unseenCount, 1);
  assert.equal(r.unseen[0].text, '"Paper Lanterns" accepted on Indie Pop Discovery (recorded Jul 16, not yet reviewed)');
  // 2026-09-25 optimize-16 w2pre (u2d5, D5): status events fold per decision too — 183 counted 40 re-capture twins.
  assert.equal(r.olderImported.text, '143 older results came in with the history import');
});

test('CLONE: prose lints — no ISO dates, no causal verbs, no hyphen between dates, no em dash, no uppercase months', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const b = brief(id);
    for (const { key, parent, v } of prose(b)) {
      const where = `${id.slice(0, 4)} ${parent}.${key}: ${v}`;
      assert.doesNotMatch(v, /\b\d{4}-\d{2}-\d{2}\b/, where);
      assert.equal(T.causalVerbIn(v), null, where);
      assert.doesNotMatch(v, /[A-Z][a-z]{2} \d{1,2} ?- ?[A-Z][a-z]{2} \d/, where);
      assert.doesNotMatch(v, /—/, where);
      assert.doesNotMatch(v, /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b/, where);
      assert.doesNotMatch(v, /\bNaN\b|\bundefined\b|\bnull\b/, where);
    }
  }
});

test('CLONE: a missing reading is never a 0 — every ledger figure is a number from the DB or null with no text', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    for (const r of brief(id).ledger) {
      if (r.kind === 'footer') continue;
      if (r.latest == null) assert.equal(r.latestText, null, r.key);
      else assert.equal(typeof r.latest, 'number', r.key);
      if (r.spark) for (const p of r.spark) if (p.value === 0) assert.fail(`${r.key}: a spark point of 0 (${p.weekEnding})`);
    }
  }
});

test('CLONE Delia: a quiet artist still gets a brief; "Steady week" only when there are zero cards', { skip }, () => {
  const b = brief(DELIA);
  assert.equal(b.ok, true);
  assert.equal(b.steady.headline === 'Steady week', b.cards.length === 0);
  assert.ok(b.steady.items.length > 0);
  for (const it of b.steady.items) assert.ok(it.label && it.text.startsWith(it.label), it.key);
  // 2026-09-27 optimize-16: fixture refreshed after reboot (data through
  // Sep 27) moved the anchor to Sep 27; recomputed directly from
  // loadWeeklyBrief on the fixture — Apple Music now has enough readings by
  // that anchor to leave "too new", and Facebook (whose page-likes →
  // followers switch reset its comparison series around Sep 21) is the one
  // series still short of history (k=0 of need=4).
  assert.equal(b.steady.tooNewText, 'Too new to judge: Facebook followers (DeliaMarshMusic) (0 of 4).');
});

test('CLONE: every figure outside the cards carries its passport too (steady, ledger, posted this week)', { skip }, () => {
  for (const id of [MAX, DELIA]) {
    const b = brief(id);
    const figures = []
      .concat(b.steady.items, b.steady.noMeasurableChange, b.steady.tooNew)
      .concat(b.ledger.filter((r) => r.kind !== 'footer'))
      .concat(b.postedThisWeek.items)
      .concat(b.alsoUnusual, b.moreUnusualList);
    assert.ok(figures.length > 10);
    for (const f of figures) {
      const p = f.passport;
      assert.ok(p && p.metric && p.metric.kind, `${f.key || f.id || f.postId}: metric kind`);
      assert.ok(p.whose && p.whose.artist, `${f.key || f.id || f.postId}: whose`);
      assert.ok(p.period && p.period.kind, `${f.key || f.id || f.postId}: period`);
      assert.ok(p.asOf && (p.asOf.dataDate || p.absent), `${f.key || f.id || f.postId}: as of`);
      assert.ok('exact' in p && 'compare' in p, `${f.key || f.id || f.postId}: exactness and comparison fields`);
    }
    // Posted this week: one line, dated, with the figure's own "as of".
    // 2026-09-25 optimize-16 w1c fix round: the line counts creatives (Content's
    // grouping, §5.2 "3 posts: …"), with the upload count when they differ; it
    // was "N uploads:".
    assert.match(b.postedThisWeek.text, /^\d+ posts?( \(\d+ uploads\))?: /);
  }
});
