'use strict';

// optimize-16 · U5 (2026-09-24) — the Explore › Audience restructure.
//
// Items pinned here:
//   34  summary strip + one coverage line + five section tabs (one panel shown)
//   35  indexed growth chart, change table first
//   36  suppressed demographic buckets are "not disclosed", never an implied 100%
//   37  listener segments + listener movement (count-only) are drawn
//   38  top-10 geo lists with "Show all N", country names, "% active" explained
//   39  partial geo coverage carried through the adapter and stated per platform
//   40  no source-mix capture collapses to one line
//   41  reply stats + "no capture is not no comments"
//   52  the Explore seat control is a horizontal row, not a vertical rail

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, ...p));

async function loadView() {
  const view = await esm('renderer', 'social', 'screens', 'explore', 'view.js');
  await esm('renderer', 'social', 'screens', 'explore', 'audience.js');
  return view;
}

// 2026-09-24 optimize-16 (audR) — only the active tab panel is built now.
// With no explicit `exploreAudTab`, this helper renders each tab and stitches
// the five panels together so the per-panel pins below still find them.
const AUD_TAB_ORDER = ['growth', 'who', 'where', 'arrive', 'say'];
function render(view, aud, ctx) {
  const one = (tab) => view.renderExploreView({ audience: aud },
    { exploreSeg: 'audience', ...(ctx || {}), ...(tab ? { exploreAudTab: tab } : {}) });
  if (ctx && ctx.exploreAudTab) return one();
  const base = one('growth');
  const cut = (h) => {
    const a = h.indexOf('<div class="xa-panel"');
    const z = h.indexOf('<details class="xa-more">');
    return a < 0 || z < 0 ? '' : h.slice(a, z);
  };
  const i = base.indexOf('<details class="xa-more">');
  if (i < 0) return base;
  return base.slice(0, i) + AUD_TAB_ORDER.slice(1).map((t) => cut(one(t))).join('') + base.slice(i);
}
function renderOne(view, aud, ctx) {
  return view.renderExploreView({ audience: aud }, { exploreSeg: 'audience', ...(ctx || {}) });
}

function panel(html, id) {
  const at = html.indexOf(`id="xa-panel-${id}"`);
  assert.ok(at > 0, `panel ${id} is rendered`);
  const open = html.lastIndexOf('<div', at);
  const next = html.indexOf('<div class="xa-panel"', at);
  const end = next > 0 ? next : html.indexOf('<details class="xa-more"', at);
  return { tag: html.slice(open, html.indexOf('>', at) + 1), body: html.slice(open, end) };
}

function acct(over) {
  return {
    platformKey: 'instagram',
    basePlatform: 'instagram',
    label: 'Instagram',
    username: 'eliasthorne',
    who: '@eliasthorne',
    kind: 'followers',
    persona: ' none',
    series: [{ date: '2026-05-01', value: 1000 }, { date: '2026-08-01', value: 1100 }],
    latest: { date: '2026-08-01', value: 1100 },
    delta90: { change: 100, pctChange: 10, fromDate: '2026-05-01' },
    windowChange: { change: 100, pctChange: 10, fromDate: '2026-05-01', toDate: '2026-08-01' },
    ...(over || {}),
  };
}

function geoRows(n, prefix) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ code: null, name: `${prefix} ${i + 1}`, region: null, value: 1000 - i, activePct: null });
  }
  return out;
}

function fixture(over) {
  return {
    unread: false,
    historyUnread: false,
    accounts: [
      acct(),
      acct({
        platformKey: 'spotify', basePlatform: 'spotify', label: 'Spotify', username: null,
        who: 'monthly listeners', kind: 'listeners',
        series: [{ date: '2026-05-01', value: 13581 }, { date: '2026-08-01', value: 12814 }],
        latest: { date: '2026-08-01', value: 12814 },
        delta90: { change: -767, pctChange: -5.6, fromDate: '2026-05-01' },
        windowChange: { change: -767, pctChange: -5.6, fromDate: '2026-05-01', toDate: '2026-08-01' },
      }),
      acct({
        platformKey: 'spotify', basePlatform: 'spotify', label: 'Spotify', username: null, who: 'Spotify',
        series: [{ date: '2026-05-01', value: 400 }, { date: '2026-08-01', value: 420 }],
        latest: { date: '2026-08-01', value: 420 },
      }),
    ],
    personaMap: { byPlatformKey: {}, names: [] },
    demographics: [
      {
        platformKey: 'apple',
        capturedAt: '2026-07-18',
        source: 'extension',
        gender: null,
        age: {
          period: 'l28',
          rows: [
            { label: '<18', pct: null, listeners: null },
            { label: '18-24', pct: 100, listeners: null },
            { label: '25-34', pct: null, listeners: null },
            { label: '35-44', pct: null, listeners: null },
          ],
        },
        segments: null,
        audienceChange: null,
      },
      {
        platformKey: 'spotify',
        capturedAt: '2026-09-20',
        source: 'extension',
        gender: {
          period: 'last_28_days',
          rows: [
            { label: 'male', pct: 55, listeners: null },
            { label: 'female', pct: 35, listeners: null },
            { label: 'nonBinary', pct: null, listeners: null },
          ],
        },
        age: null,
        segments: null,
        audienceChange: {
          period: 'last_28_days',
          rows: [
            { label: 'Reactivated', pct: null, listeners: 575 },
            { label: 'New listeners', pct: null, listeners: 1377 },
          ],
        },
      },
      {
        platformKey: 'amazon',
        capturedAt: '2026-09-20',
        source: 'extension',
        gender: null,
        age: null,
        segments: {
          period: 'last_7_days',
          rows: [
            { label: 'Super fans', pct: 0, listeners: 0 },
            { label: 'Fans (other)', pct: 100, listeners: 109 },
          ],
        },
        audienceChange: null,
      },
    ],
    geo: [{
      platformKey: 'spotify',
      capturedAt: '2026-09-20',
      source: 'extension',
      unitWord: 'listeners',
      countryPartial: false,
      cityPartial: false,
      countries: {
        period: 'last_28_days',
        rows: [{ code: 'US', name: 'United States', region: null, value: 1016, activePct: 0.71 }]
          .concat(geoRows(30, 'Country')),
      },
      cities: { period: 'last_28_days', rows: geoRows(14, 'City') },
      movement: {
        country: { available: false, reason: 'one capture', rows: [], unpaired: [] },
        city: { available: false, reason: 'one capture', rows: [], unpaired: [] },
      },
      windowCount: 1,
    }, {
      platformKey: 'pandora',
      capturedAt: '2026-09-20',
      source: 'extension',
      unitWord: 'streams',
      countryPartial: true,
      cityPartial: true,
      countries: { period: 'l365', rows: [{ code: '327', name: 'ZIP3-327', region: null, value: 4, activePct: null }] },
      cities: { period: null, rows: [] },
      movement: {
        country: { available: false, reason: 'one capture', rows: [], unpaired: [] },
        city: { available: false, reason: 'one capture', rows: [], unpaired: [] },
      },
      windowCount: 1,
    }],
    capability: [
      { platformKey: 'spotify', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'apple', demographics: 'available', geoCountry: 'available', geoCity: 'available' },
      { platformKey: 'amazon', demographics: 'not-provided-by-platform', geoCountry: 'available', geoCity: 'not-captured-yet', geoCityPartial: true },
      { platformKey: 'instagram', demographics: 'not-provided-by-platform', geoCountry: 'not-provided-by-platform', geoCity: 'not-provided-by-platform' },
      { platformKey: 'tiktok', demographics: 'not-captured-yet', geoCountry: 'not-captured-yet', geoCity: 'not-captured-yet' },
    ],
    geoSources: { countries: ['amazon', 'pandora', 'spotify'], cities: ['spotify'] },
    superListeners: { unread: false, connected: true, points: [] },
    twitch: { unread: true },
    sourceMix: { unread: false, platforms: [] },
    comments: {
      unread: false,
      volume: [{ date: '2026-07-01', count: 3 }, { date: '2026-07-02', count: 5 }, { date: '2026-08-20', count: 2 }],
      topComments: [],
      repeatCommenters: [],
      replyStats: { withReplies: 2112, totalWithReplyData: 14824, note: 'Reply counts vary by platform.' },
      totals: { comments: 15000, postsWithComments: 300 },
      depthByPlatform: [],
    },
    tiers: { unread: false, byPlatformKey: { instagram: { source: 'exact' }, spotify: { source: 'exact' } } },
    ...(over || {}),
  };
}

// ── 34 · summary strip, coverage line, tabs ─────────────────────────────────

// 2026-09-24 optimize-16 (audR) — the tile strip became a compact list: one
// row per account series, shared metadata hoisted, only exceptions marked.
// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('34a · a summary ROW per account series, with window change and 90-day change; no lead sentence')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('34a · persona groups count ACCOUNTS, so they agree with the orientation sub-line')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('34c · ONE coverage line names platforms with no audience data, once')

// 2026-09-24 optimize-16 (audR) — only the active panel is IN THE DOM now
// (was: all five rendered, four `hidden`).
// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('34b · five tabs; only the selected panel is built')

// ── 35 · indexed growth chart ───────────────────────────────────────────────

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('35 · the growth chart is indexed to 100 and no longer repeats the account list')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('35 · a series whose first reading is 0 is left off the chart and named')

// ── 36 · not disclosed ─────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('36 · Apple\')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('36 · when the disclosed shares sum under 100, the hatch takes the real remainder')

// ── 37 · segments + listener movement ──────────────────────────────────────

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('37 · Amazon\')

// ── 38 / 39 · Where ─────────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('38 · top 10 rows, then a "Show all N" disclosure; unit and % active are stated')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('39 · partial coverage is stated for the platform in view')

// ── 40 / 41 ────────────────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('40 · no source-mix capture is ONE line, and the tab says so')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('41 · reply stats are stated, and a gap is "no capture", not "no comments"')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U5 summary strip and five tabs (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U5 · every door the restructure adds opens onto a real body')

// ── adapter ────────────────────────────────────────────────────────────────

test('adapter · carries segments, count-only movement, partial flags, sources, units and names', async () => {
  const history = {
    platforms: [{
      platformKey: 'spotify', basePlatform: 'spotify', label: 'Spotify',
      followerSeries: { points: [{ date: '2026-01-01', value: 100 }, { date: '2026-06-01', value: 150 }] },
      listenerSeries: { points: [] },
    }],
  };
  const audience = {
    demographics: {
      platforms: [{
        platformKey: 'amazon', capturedAt: '2026-09-20', source: 'extension',
        dimensions: [
          { dimension: 'segments', period: 'last_7_days', buckets: [{ bucket: 'Fans (other)', pct: 100, listeners: 109 }] },
        ],
      }, {
        platformKey: 'spotify', capturedAt: '2026-09-20', source: 'extension',
        dimensions: [
          { dimension: 'audienceChange', period: 'last_28_days', buckets: [{ bucket: 'New listeners', pct: 12, listeners: 1377 }] },
        ],
      }],
    },
    geo: {
      platforms: [{
        platformKey: 'amazon', capturedAt: '2026-09-20', source: 'extension',
        scopes: [{ scope: 'country', period: 'last_28_days', entries: [{ code: 'US', name: 'US', listeners: 414 }] }],
      }, {
        platformKey: 'applemusic', capturedAt: '2026-09-19', source: 'extension',
        scopes: [{ scope: 'country', period: 'l28', entries: [{ code: 'DEU', name: 'Germany', listeners: 9 }] }],
      }],
    },
    pooled: {
      geo: { countrySources: ['amazon', 'apple'], citySources: ['apple'] },
      capability: { platforms: [
        { platformKey: 'amazon', demographics: 'not-provided-by-platform', geoCountry: 'available', geoCity: 'not-captured-yet', geoCountryPartial: false, geoCityPartial: true },
        { platformKey: 'apple', demographics: 'available', geoCountry: 'available', geoCity: 'available', geoCountryPartial: false, geoCityPartial: false },
      ] },
    },
  };
  globalThis.window = { api: {
    data: { history: async () => history },
    v2: { audience: { load: async () => audience } },
  } };
  try {
    const { loadExploreAudienceVM, geoUnitWord } = await esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
    const vm = await loadExploreAudienceVM('acct-1');
    const amazonDemo = vm.demographics.find((p) => p.platformKey === 'amazon');
    assert.deepEqual(amazonDemo.segments.rows, [{ label: 'Fans (other)', pct: 100, listeners: 109 }]);
    const spotDemo = vm.demographics.find((p) => p.platformKey === 'spotify');
    assert.equal(spotDemo.audienceChange.rows[0].pct, null, 'audienceChange is count-only — pct forced to null');
    assert.equal(spotDemo.audienceChange.rows[0].listeners, 1377);
    const amazonGeo = vm.geo.find((p) => p.platformKey === 'amazon');
    assert.equal(amazonGeo.countries.rows[0].name, 'United States', 'a bare ISO code becomes a country name');
    assert.equal(amazonGeo.countries.rows[0].code, 'US');
    assert.equal(amazonGeo.unitWord, 'listeners');
    assert.equal(amazonGeo.cityPartial, true);
    const appleGeo = vm.geo.find((p) => p.platformKey === 'applemusic');
    assert.equal(appleGeo.unitWord, 'plays', 'Apple writes PLAYS into the geo column');
    assert.equal(appleGeo.countries.rows[0].code, 'DE');
    assert.deepEqual(vm.geoSources, { countries: ['amazon', 'apple'], cities: ['apple'] });
    assert.equal(vm.capability.find((c) => c.platformKey === 'amazon').geoCityPartial, true);
    const acc = vm.accounts.find((a) => a.kind === 'followers');
    assert.deepEqual(acc.windowChange, { change: 50, pctChange: 50, fromDate: '2026-01-01', toDate: '2026-06-01' });
    assert.equal(geoUnitWord('tiktok'), 'value', 'an unknown platform keeps the neutral word');
    assert.equal(geoUnitWord('pandora'), 'streams');
  } finally {
    delete globalThis.window;
  }
});

// ── 52 · the seat control ──────────────────────────────────────────────────

test('52 · the Explore seat control is a horizontal in-flow row with its aria intact', async () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-explore.css'), 'utf8');
  const qb = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/explore/question-bar.js'), 'utf8');
  assert.match(qb, /axis: 'x',/);
  assert.match(css, /\.expl-screen \{[^}]*flex-direction: column/);
  assert.match(css, /\.expl-chassis \.xseg \{[^}]*grid-auto-flow: column/);
  assert.doesNotMatch(css.slice(css.indexOf('.expl-chassis .xseg-wrap > .xcap {')).split('}')[0], /position: fixed/);
  const view = await loadView();
  const html = view.renderExploreView({}, { exploreSeg: 'investigations' });
  // 2026-09-27 optimize-16: the owner-approved nav rebuild (view.js:279-286)
  // RETIRES this in-page seat row — layout/shell.js's sidebar now draws
  // Audience/Reports as top-level doors and Ask/Compare stay reachable via
  // ⌘K, so the in-page rail duplicated the sidebar's own navigation.
  // renderSegments()/question-bar.js still exports the markup (a-seg is
  // still a real action the sidebar dispatches), it is just no longer called
  // from this route's render — so the rail must be ABSENT from the page, not
  // present in-flow.
  assert.doesNotMatch(html, /<nav class="xseg-wrap" aria-label="Explore segments">/,
    'the in-page segment rail is retired, not hidden');
  assert.match(qb, /function renderSegments/, 'renderSegments() itself still exists for the sidebar to dispatch a-seg');
});

test('34b · the Audience tab scalar is seeded on growth and declared in ctxKeys', async () => {
  const { ensureChassisState } = await esm('renderer', 'social', 'screens', 'explore', 'handlers.js');
  const ctx = {};
  ensureChassisState(ctx);
  assert.equal(ctx.exploreAudTab, 'growth');
  const idx = await esm('renderer', 'social', 'screens', 'explore', 'index.js');
  assert.ok(idx, 'the screen module loads with the new ctx key declared');
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/explore/index.js'), 'utf8');
  assert.match(src, /'exploreAudTab'/, 'the view-read key is declared in ctxKeys');
  assert.match(src, /exploreAudTab: 'growth'/, 'and seeded in stateInit');
});
