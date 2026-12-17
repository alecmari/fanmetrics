// 2026-09-25 optimize-16 w1b — unit 1.8 FIX ROUND. One regression per finding
// of the independent verifier:
//   1. a caller-supplied absent reason makes a STORED 0 absent (§4.2);
//   2. an unlabelled monthly_listeners reading never claims 28 days (the
//      About card said "28 days" beside "Window not recorded"); the clone DB
//      holds applemusic and soundcloud monthly_listeners with no window_label;
//   3. a [data-pp-block] with a tile row is capped at the width its tiles use,
//      so the head's right slot (scope chip) is not orphaned (§9);
//   4. section h2 = 20/600 with a 48px gap above and a hairline (§4.8);
//   5. the About card header is "@handle · artist", never the persona (§4.7);
//   6. no display string is case-mapped in the passport files (uppercase ban);
//   8. sameSource:false with no reason is "not comparable", never "too new".
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'renderer', 'social');
const imp = (rel) => import(pathToFileURL(path.join(R, rel)).href);
const css = (f) => fs.readFileSync(path.join(R, 'styles', f), 'utf8');

test('1 · the verifier repro: stored 0 + absentReason renders the reason, not "Views 0"', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const C = await imp('components/passport.js');
  const A = await imp('components/about-card.js');
  const p = P.buildPassport({
    kind: 'views', platform: 'facebook', value: 0, absentReason: 'not_for_post_type',
    absentDetail: { platform: 'Facebook', type: 'photo' }, dataDate: '2026-09-21',
  });
  assert.equal(p.value.n, null);
  assert.equal(p.absent.reason, 'not_for_post_type');
  const tile = C.passportTile(p);
  assert.doesNotMatch(tile, />\s*0\s*</);
  assert.match(tile, /Facebook doesn&#39;t report this for photos/);
  assert.doesNotMatch(A.renderAboutCard(p), /pp-about__v">0</);
  // a real 0 with no reason still prints 0
  const real = P.buildPassport({ kind: 'views', platform: 'facebook', value: 0, dataDate: '2026-09-21' });
  assert.equal(real.value.n, 0);
  // an unknown reason key does not swallow a real value
  const bogus = P.buildPassport({ kind: 'views', platform: 'facebook', value: 0, absentReason: 'made_up', dataDate: '2026-09-21' });
  assert.equal(bogus.value.n, 0);
  // the post-type rule only fires on a stored 0 for a photo, never on a real count
  assert.deepEqual(P.storedZeroReason({ kind: 'views', platform: 'facebook', postType: 'photo' }).reason, 'not_for_post_type');
  assert.equal(P.storedZeroReason({ kind: 'views', platform: 'facebook', postType: 'video' }), null);
  assert.equal(P.buildPassport({ kind: 'views', platform: 'facebook', value: 12, postType: 'photo' }).value.n, 12);
});

test('2 · monthly listeners with no stored window: no 28-day claim anywhere', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const A = await imp('components/about-card.js');
  const C = await imp('components/passport.js');
  // clone DB: daily_snapshots applemusic, Elias, 2026-05-25, monthly_listeners 41, payload window_label absent
  for (const platform of ['applemusic', 'soundcloud', 'spotify']) {
    assert.equal(P.metricKindFor({ field: 'monthly_listeners', platform, windowLabel: null }), 'monthly_listeners', platform);
  }
  const p = P.buildPassport({
    field: 'monthly_listeners', platform: 'applemusic', artist: 'Elias Thorne', value: 41, dataDate: '2026-05-25',
  });
  assert.equal(p.metric.label, 'Monthly listeners');
  assert.equal(p.period.kind, 'window');
  assert.equal(p.period.recorded, false);
  assert.equal(p.asOf.basis, 'through');
  const text = (h) => h.replace(/<[^>]*>/g, ' ');
  const card = A.renderAboutCard(p);
  assert.doesNotMatch(text(card), /28/);
  assert.match(card, /Window not recorded/);
  assert.doesNotMatch(text(C.passportTile(p)), /28/);
  assert.doesNotMatch(P.whatText(p), /\d/);
  // a STORED label still carries its days (Spotify last_28_days; Pandora l365; Amazon last_7_days)
  assert.equal(P.metricKindFor({ field: 'monthly_listeners', platform: 'spotify', windowLabel: 'last_28_days' }), 'monthly_listeners_28d');
  const sp = P.buildPassport({ field: 'monthly_listeners', platform: 'spotify', value: 12814, windowLabel: 'last_28_days', dataDate: '2026-09-20' });
  assert.match(P.whatText(sp), /28 days/);
  assert.match(A.renderAboutCard(sp), /Last 28 days/);
  // an explicit windowed kind with no stored window: the sentence drops the day count
  const forced = P.buildPassport({ kind: 'monthly_listeners_28d', platform: 'spotify', value: 1, dataDate: '2026-09-20' });
  assert.doesNotMatch(P.whatText(forced), /28/);
});

test('3 · a tile block is capped at its tiles\' used width (no orphaned scope chip)', () => {
  // 2026-09-25 optimize-16 w1bi: the cap no longer hangs off an unnamed
  // @container that only `main` in the harness satisfied. The block is its own
  // container, and the row/block cap is plain max-width from a :has count
  // (tests/opt-w1bi-u18-fix-round.test.js pins the new rules and renders them).
  const s = css('05-passport.css');
  assert.doesNotMatch(s, /@container \(min-width/, 'no unnamed container query that depends on `main`');
  assert.match(s, /\[data-pp-block\] \{ container: pp-block \/ inline-size; \}/);
  assert.match(s, /\[data-pp-block\]:has\(> \.pp-tiles\)[^{]*\{[^}]*max-width:\s*var\(--pp-row-cap, none\)/);
  for (let n = 1; n <= 6; n += 1) {
    assert.match(s, new RegExp(':last-child:nth-child\\(' + n + '\\)\\)\\s*\\{\\s*--pp-n:\\s*' + n + ';'));
  }
  const t = css('01-tokens.css');
  assert.match(t, /--pp-tile-max:\s*420px/);
  assert.match(t, /--pp-tile-gap:\s*12px/);
});

test('4 · section h2: 20/600, a 48px gap above and a hairline', async () => {
  const C = await imp('components/passport.js');
  assert.match(C.sectionHead({ title: 'Music', level: 2 }), /<header class="pp-head pp-head--h2"><h2 class="pp-head__t">Music<\/h2>/);
  const s = css('05-passport.css');
  const rule = /\.pp-head--h2 \{([^}]*)\}/.exec(s);
  assert.ok(rule);
  assert.match(rule[1], /margin-top:\s*var\(--pp-section-gap\)/);
  assert.match(rule[1], /border-top:\s*1px solid var\(--rule\)/);
  assert.match(s, /\.pp-head--h2 \.pp-head__t \{[^}]*font-size:\s*var\(--pp-section\)[^}]*font-weight:\s*600/);
  const t = css('01-tokens.css');
  assert.match(t, /--pp-section:\s*20px/);
  assert.match(t, /--pp-section-gap:\s*48px/);
});

test('5 · About card header is "@handle · artist" — the persona name is not printed there', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const A = await imp('components/about-card.js');
  const p = P.buildPassport({
    field: 'followers', platform: 'instagram', handle: '@eliasthornemusic', persona: 'Elias Thorne III', artist: 'Elias Thorne',
    value: 36802, dataDate: '2026-09-21',
  });
  const html = A.renderAboutCard(p);
  const head = /<header[\s\S]*?<\/header>/.exec(html);
  assert.ok(head, 'the card has a header');
  assert.match(head[0], /@eliasthornemusic/);
  assert.match(head[0], /Elias Thorne/);
  assert.doesNotMatch(head[0], /Elias Thorne III/);
});

test('6 · passport files hold no case-mapped display strings (no sentence-case exemption)', async () => {
  for (const rel of ['components/about-card.js', 'components/jump-card.js', 'components/passport.js', 'adapters/_shared/passport.js']) {
    const src = fs.readFileSync(path.join(R, rel), 'utf8');
    const hits = src.split('\n').filter((l) => /\.toUpperCase\(\)/.test(l) && !/\/\/\s*upper-ok:/.test(l));
    assert.deepEqual(hits, [], rel);
  }
  const P = await imp('adapters/_shared/passport.js');
  const A = await imp('components/about-card.js');
  const J = await imp('components/jump-card.js');
  const pts = [
    { date: '2026-08-30', value: 4699 }, { date: '2026-09-20', value: 4716 },
  ];
  const p = P.buildPassport({ field: 'followers', platform: 'spotify', value: 4716, dataDate: '2026-09-20', points: pts, compareOpts: { baseDate: '2026-08-30' } });
  const parts = P.changeParts(p);
  assert.equal(parts.over, 'over 21 days (about +6 a week)');
  assert.equal(parts.overLead, 'Over 21 days, about +6 a week');
  assert.match(A.renderAboutCard(p), /Over 21 days, about \+6 a week\./);
  const html = J.renderJumpCard({
    passport: p, interval: { from: '2026-09-14', to: '2026-09-21' },
    posts: [{ id: 1, date: '2026-09-15', typeWord: 'reel' }, { id: 2, date: '2026-09-17', typeWord: 'odd_kind' }],
  });
  assert.match(html, /Reel · Sep 15/);
  assert.match(html, /odd_kind · Sep 17/);
});

test('8 · sameSource:false with no reason code is not comparable, never "Not enough history yet"', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const p = { metric: { kind: 'followers' }, compare: { sameSource: false, reason: null, from: { n: 1, date: '2026-09-14' }, to: { n: 2, date: '2026-09-21' } } };
  assert.equal(P.compareKind(p), 'not_comparable');
  assert.equal(P.compareKind({ compare: { sameSource: true, reason: 'too_little_history' } }), 'too_new');
  assert.equal(P.compareKind({ compare: { sameSource: false, reason: 'too_little_history' } }), 'too_new');
});
