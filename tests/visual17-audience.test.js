// tests/visual17-audience.test.js — VISUAL-FIRST-17 unit vf-audience.
// Audience > Growing?: logos for services, handle for accounts, a share bar on the
// orientation total, left-out accounts dimmed, a ring on aging/unread rows. Honesty stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderGrowing } from '../renderer/social/screens/explore/audience/growing.js';

const src = readFileSync(new URL('../renderer/social/screens/explore/audience/growing.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../renderer/social/styles/24-vf-audience.css', import.meta.url), 'utf8');

function row(key, platform, handle, n, extra = {}) {
  return {
    platformKey: key, platformName: platform, handle, noun: 'followers', measure: 'followers',
    kind: 'same', jump: false, weeks: [], unreadWeeks: 0, spark: null, window: null,
    passport: { whose: { platform: key, handle }, metric: { noun: 'followers' }, value: { n }, asOf: { grade: 'fresh', dataDate: '2026-09-21' }, exact: null, compare: null },
    ...extra,
  };
}
function model(groups) {
  return {
    state: 'ok', anchor: '2026-09-21', interval: { from: '2026-09-14', to: '2026-09-21' },
    range: { days: 90, label: '90 days', from: '2026-06-23', to: '2026-09-21' },
    counts: { up: 0, down: 0, flat: 0, notComparable: 0, tooNew: 0 }, notComparableNames: [], unusual: [],
    jumps: [], unusualRows: [], calmRows: [], leftOutRows: [], groups,
    rows: groups.flatMap((g) => g.rows),
  };
}
function group(rows, leftOut = []) {
  const members = rows.filter((r) => r.passport.value.n != null).map((r) => ({
    platformKey: r.platformKey, handle: r.handle, platformName: r.platformName, n: r.passport.value.n, noun: 'followers', rounded: false,
  }));
  return {
    key: 'max', name: 'Elias Thorne', kind: 'persona', count: rows.length, rows,
    orientation: { n: members.reduce((a, m) => a + m.n, 0), nouns: ['followers'], members, leftOut, words: 'followers' },
  };
}

test('vf-audience · orientation total carries a share bar, the unchanged figure and the disclosure', () => {
  const g = group([row('instagram', 'Instagram', '@maxc', 3000), row('tiktok', 'TikTok', '@maxc_tt', 1000)]);
  const html = renderGrowing({ growing: model([g]) }, { o: {} });
  assert.match(html, /≈ ?4,000 followers<\/span>/.source ? /≈[\s ]*4,000 followers<\/span>/ : /./);
  assert.match(html, /class="sv-bar aud-orient__bar"/);
  assert.equal((html.match(/class="sv-bar-seg"/g) || []).length, 2, 'one segment per member');
  assert.match(html, /--sv-w:75%/, 'width follows each account\'s own reading');
  assert.match(html, /aria-label="Orientation total, about 4,000 followers, across 2 accounts"/);
  assert.match(html, /an orientation total, not a headcount|An orientation total, not a headcount/, 'the honesty sentence is still rendered');
  assert.ok(!/class="sv-legend"/.test(html), 'no legend: the list is behind the ⓘ');
  assert.ok(!/data-pop="[^"]*About this breakdown/.test(html), 'the bar adds no second ⓘ');
});

test('vf-audience · a left-out account stays drawn as a dimmed logo with its reason', () => {
  const none = row('applemusic', 'Apple Music', '@maxc_am', null);
  none.passport.value = { n: null };
  const g = group([row('instagram', 'Instagram', '@maxc', 3000), row('tiktok', 'TikTok', '@maxc_tt', 1000), none],
    [{ platformKey: 'applemusic', label: '@maxc_am' }]);
  const html = renderGrowing({ growing: model([g]) }, { o: {} });
  assert.match(html, /class="sv-cov"[^>]*aria-label="Accounts in this total: 2 of 3; left out: @maxc_am \(no reading\)"/);
  assert.match(html, /sv-logo sv-logo--dim/);
  assert.match(html, /Left out, with no reading: @maxc_am\./, 'the sentence is in the ⓘ and the disclosure');
  assert.match(html, />2\/3</);
});

test('vf-audience · rows name accounts by handle and services by logo', () => {
  const g = group([row('instagram', 'Instagram', '@maxc', 3000), row('spotify', 'Spotify', null, 500)]);
  const html = renderGrowing({ growing: model([g]) }, { o: {} });
  assert.match(html, /<span class="aud-acct__h">@maxc<\/span>/, 'an account shows its handle');
  assert.match(html, /<span class="aud-acct__h pp-vh">Spotify<\/span>/, 'a bare service keeps its name for assistive tech only');
  assert.ok(!/class="pp-src /.test(html), 'no mono source glyph left');
  assert.match(html, /class="sv-logo"/);
  assert.ok(!/sourceGlyph/.test(src));
});

test('vf-audience · an aging reading rings its logo and the clause moves to the title', () => {
  const aging = row('instagram', 'Instagram', '@maxc', 3000);
  aging.passport.asOf = { grade: 'aging', dataDate: '2026-09-10' };
  const g = group([aging, row('tiktok', 'TikTok', '@maxc_tt', 1000)]);
  const html = renderGrowing({ growing: model([g]) }, { o: {} });
  assert.match(html, /sv-logo sv-logo--behind" title="Instagram · last read Sep 10"/);
  const unread = row('tiktok', 'TikTok', '@t', 10, { weeks: [{ read: false }, { read: true }, { read: true }] });
  const h2 = renderGrowing({ growing: model([group([unread, row('instagram', 'Instagram', '@i', 5)])]) }, { o: {} });
  assert.match(h2, /title="TikTok · 1 of 3 weeks not read"/, 'the wording stays in the title');
  assert.ok(!/sv-logo--behind" title="TikTok · 1 of 3/.test(h2), 'one unread week in the middle is the normal case: no ring');
  const many = row('tiktok', 'TikTok', '@t', 10, { weeks: [{ read: false }, { read: false }, { read: false }, { read: true }] });
  assert.match(renderGrowing({ growing: model([group([many, row('instagram', 'Instagram', '@i', 5)])]) }, { o: {} }), /sv-logo--behind" title="TikTok · 3 of 4 weeks not read"/);
  const latest = row('tiktok', 'TikTok', '@t', 10, { weeks: [{ read: true }, { read: true }, { read: false }] });
  assert.match(renderGrowing({ growing: model([group([latest, row('instagram', 'Instagram', '@i', 5)])]) }, { o: {} }), /sv-logo--behind" title="TikTok · 1 of 3 weeks not read"/);
});

test('vf-audience · a bare service row has no empty name column, and logos name their service', () => {
  const g = group([row('instagram', 'Instagram', '@maxc', 3000), row('spotify', 'Spotify', null, 500)]);
  const html = renderGrowing({ growing: model([g]) }, { o: {} });
  assert.match(src, /aud-srow--bare/);
  assert.match(css, /\.aud-srow--bare \.aud-srow__id \{ grid-column: span 2/);
  assert.match(html, /aria-label="Spotify" class="sv-logo/);
  assert.ok(!/aud-nowage"/.test(html), 'the age stamp is hidden text, not a visible collision');
});

test('vf-audience · the unusual lead leads with the logo, then the handle', () => {
  const m = model([group([row('instagram', 'Instagram', '@maxc', 3000), row('tiktok', 'TikTok', '@t', 10)])]);
  m.counts.up = 1;
  m.unusual = [{ platformKey: 'instagram', handle: '@maxc', platformName: 'Instagram', delta: 120, rounded: false }];
  const html = renderGrowing({ growing: m }, { o: {} });
  assert.match(html, /Unusual: <span class="aud-who"><span role="img" aria-label="Instagram" class="sv-logo"[\s\S]*?<span class="aud-who__h">@maxc<\/span><\/span> \(<span class="n">\+120/);
});

test('vf-audience · partial uses tokens only', () => {
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no raw hex');
  assert.ok(!/font-size:\s*\d+px/.test(css));
});
