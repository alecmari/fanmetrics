'use strict';

// 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum); fixtures carry their one service lane (weekly.perPlatform / services), as the read model supplies it.

// Saved investigations — REPRODUCE FIDELITY and EMPTY-STATE HONESTY.
//
// The store test (tests/saved-investigations-store.test.js) proves the record
// survives the round trip. This one proves the record is ENOUGH: that the saved
// params fully determine the reopened investigation, and that a workspace with
// nothing saved gets an honest empty rather than an error or a fabricated row.
//
// THE DEFECT THIS EXISTS TO PREVENT. The old app's saved views stored the
// visible knobs and dropped the hidden ones — muted platforms, persona scope —
// so reopening a saved view silently answered a DIFFERENT question under the
// same name. The assertions below are written against that failure mode
// specifically: the seed carries the scope, and the answer moves when (and only
// when) a saved chip moves.
//
// Pure renderer modules under test — no Electron, no DOM beyond a stubbed
// `window.api` for the one loader path:
//   screens/explore/answer.js   investigationSeed / investigationAnswer /
//                               paramsForFamily / chipSentence
//   screens/today/widgets/explore-pin.js   the FR-7 load() + render() branches

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, ...p));

const loadAnswer = () => esm('renderer', 'social', 'screens', 'explore', 'answer.js');

// ── fixtures ────────────────────────────────────────────────────────────────

function savedRecord(over = {}) {
  return {
    id: 'inv-1',
    accountId: 'acct-1',
    name: 'Winter growth',
    family: 'growth',
    params: { win: '365', rank: 'pct' },
    segment: 'investigations',
    personaId: 'persona-9',
    personaName: 'Night Shift',
    personaMissing: false,
    hiddenPlatforms: ['spotify', 'amazon'],
    question: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

// One release whose gain differs per window, so a wrong `win` produces a
// visibly wrong answer rather than coincidentally the right one.
function discographyStub() {
  const byWindow = {
    30: [{ id: 'r1', title: 'Short Window', releaseDate: '2026-01-01', total: 1000, weekAbs: 10, weekly: { perPlatform: [{ platform: 'spotify', abs: 10, current: 1000, prior: 1000 - 10 }] }, weekAnchorDate: '2025-12-01', spark: [] }],
    90: [{ id: 'r1', title: 'Short Window', releaseDate: '2026-01-01', total: 1000, weekAbs: 100, weekly: { perPlatform: [{ platform: 'spotify', abs: 100, current: 1000, prior: 1000 - 100 }] }, weekAnchorDate: '2025-12-01', spark: [] }],
    180: [{ id: 'r1', title: 'Short Window', releaseDate: '2026-01-01', total: 1000, weekAbs: 200, weekly: { perPlatform: [{ platform: 'spotify', abs: 200, current: 1000, prior: 1000 - 200 }] }, weekAnchorDate: '2025-12-01', spark: [] }],
    365: [{ id: 'r1', title: 'Short Window', releaseDate: '2026-01-01', total: 1000, weekAbs: 400, weekly: { perPlatform: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }] }, weekAnchorDate: '2025-12-01', spark: [] }],
  };
  return async (accountId, opts) => ({ releases: byWindow[String(opts.windowDays)] || [] });
}

function withWindowApi(api, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api };
  return Promise.resolve()
    .then(fn)
    .finally(() => { if (had) globalThis.window = prev; else delete globalThis.window; });
}

// ── 1 · investigationSeed — the record IS the reproduction ──────────────────

test('investigationSeed carries every input the answer depends on, including the SCOPE', async () => {
  const { investigationSeed } = await loadAnswer();
  const seed = investigationSeed(savedRecord());

  assert.strictEqual(seed.exploreFamily, 'growth');
  assert.strictEqual(seed.exploreSeg, 'investigations');
  // The chips.
  assert.deepStrictEqual(seed.exploreParams.growth, { win: '365', rank: 'pct' });
  // The two the old defect dropped.
  assert.deepStrictEqual(seed.exploreHiddenPlatforms, ['spotify', 'amazon']);
  assert.strictEqual(seed.selectedPersonaId, 'persona-9');
});

test('investigationSeed is a pure function of the record — same record, same seed', async () => {
  const { investigationSeed } = await loadAnswer();
  assert.deepStrictEqual(investigationSeed(savedRecord()), investigationSeed(savedRecord()));
});

test('investigationSeed does not alias the record: mutating the seed cannot corrupt the store copy', async () => {
  const { investigationSeed } = await loadAnswer();
  const rec = savedRecord();
  const seed = investigationSeed(rec);
  seed.exploreHiddenPlatforms.push('tiktok');
  seed.exploreParams.growth.win = '30';
  assert.deepStrictEqual(rec.hiddenPlatforms, ['spotify', 'amazon']);
  assert.deepStrictEqual(rec.params, { win: '365', rank: 'pct' });
});

test('investigationSeed leaves the other four families on their defaults, not on the saved family\'s values', async () => {
  const { investigationSeed } = await loadAnswer();
  const seed = investigationSeed(savedRecord());
  assert.deepStrictEqual(seed.exploreParams.outliers, { thr: '3', dir: 'above' });
  assert.deepStrictEqual(seed.exploreParams.crossplat, { metric: 'views' });
});

test('investigationSeed ignores a stored chip key the grammar no longer declares', async () => {
  const { investigationSeed } = await loadAnswer();
  const seed = investigationSeed(savedRecord({ params: { win: '30', retired_chip: 'boom' } }));
  assert.deepStrictEqual(seed.exploreParams.growth, { win: '30', rank: 'gained' });
  assert.ok(!('retired_chip' in seed.exploreParams.growth));
});

test('investigationSeed returns null for a family this build no longer has', async () => {
  const { investigationSeed } = await loadAnswer();
  assert.strictEqual(investigationSeed(savedRecord({ family: 'sentiment' })), null);
  assert.strictEqual(investigationSeed(null), null);
});

test('a record whose persona was deleted seeds ARTIST scope — never the dangling id', async () => {
  const { investigationSeed } = await loadAnswer();
  const seed = investigationSeed(savedRecord({ personaMissing: true }));
  assert.strictEqual(seed.selectedPersonaId, null);
});

// ── 2 · investigationAnswer — deterministic, and moved only by the chips ────

test('the same payload and the same saved chips return the identical answer', async () => {
  const { investigationAnswer } = await loadAnswer();
  const raw = { unread: false, byWindow: { 90: [{ id: 'r1', title: 'A', lifetime: 1000, gained: 100, services: [{ platform: 'spotify', abs: 100, current: 1000, prior: 1000 - 100 }], spark: [] }] } };
  const a = investigationAnswer('growth', raw, { win: '90', rank: 'gained' });
  const b = investigationAnswer('growth', raw, { win: '90', rank: 'gained' });
  assert.deepStrictEqual(a, b);
  assert.strictEqual(a.kind, 'value');
  assert.strictEqual(a.val, 100);
});

test('a DIFFERENT saved window is a different answer over the same payload', async () => {
  const { investigationAnswer } = await loadAnswer();
  const raw = {
    unread: false,
    byWindow: {
      30: [{ id: 'r1', title: 'A', lifetime: 1000, gained: 10, services: [{ platform: 'spotify', abs: 10, current: 1000, prior: 1000 - 10 }], spark: [] }],
      365: [{ id: 'r1', title: 'A', lifetime: 1000, gained: 400, services: [{ platform: 'spotify', abs: 400, current: 1000, prior: 1000 - 400 }], spark: [] }],
    },
  };
  const short = investigationAnswer('growth', raw, { win: '30', rank: 'gained' });
  const long = investigationAnswer('growth', raw, { win: '365', rank: 'gained' });
  assert.strictEqual(short.val, 10);
  assert.strictEqual(long.val, 400);
  assert.notStrictEqual(short.sentence, long.sentence);
});

test('a DIFFERENT saved rank changes the figure and its unit line', async () => {
  const { investigationAnswer } = await loadAnswer();
  const raw = { unread: false, byWindow: { 90: [{ id: 'r1', title: 'A', lifetime: 1000, gained: 100, services: [{ platform: 'spotify', abs: 100, current: 1000, prior: 1000 - 100 }], spark: [] }] } };
  const gained = investigationAnswer('growth', raw, { win: '90', rank: 'gained' });
  const pct = investigationAnswer('growth', raw, { win: '90', rank: 'pct' });
  assert.strictEqual(gained.val, 100);
  // numbers-17 U5 (owner ruling 2026-10-12): the unit names the COMBINED gain across services.
  // An old-shape row carries no coverage, so the unit says so rather than claiming 'all services'.
  assert.match(gained.unit, /^streams · services not stated/);
  // 100 gained on a prior total of 900 ≈ 11%.
  assert.strictEqual(pct.val, 11);
  assert.match(pct.unit, /% growth/);
});

test('an unreadable payload is "could not be read", never an empty result', async () => {
  const { investigationAnswer } = await loadAnswer();
  const a = investigationAnswer('growth', { unread: true }, { win: '90', rank: 'gained' });
  assert.strictEqual(a.kind, 'unanswerable');
  assert.match(a.sentence, /could not be read/i);
  assert.ok(a.why, 'an unanswerable answer must always carry its reason');
});

test('an empty-but-read payload states the recorded absence, and says it is not a zero', async () => {
  const { investigationAnswer } = await loadAnswer();
  const a = investigationAnswer('growth', { unread: false, byWindow: { 90: [] } }, { win: '90', rank: 'gained' });
  assert.strictEqual(a.kind, 'unanswerable');
  assert.match(a.why, /not a zero/i);
});

test('a family this build no longer has is stated, never silently answered by another family', async () => {
  const { investigationAnswer } = await loadAnswer();
  const a = investigationAnswer('sentiment', { unread: false }, {});
  assert.strictEqual(a.kind, 'unanswerable');
  assert.match(a.why, /sentiment/);
});

test('a measured zero IS an answer for outliers — stated as a sentence, not printed as absence', async () => {
  const { investigationAnswer } = await loadAnswer();
  const raw = {
    unread: false,
    posts: [
      { platformKey: 'tiktok', basePlatform: 'tiktok', views: 100, likes: 1, publishedAt: '2026-01-01' },
      { platformKey: 'tiktok', basePlatform: 'tiktok', views: 100, likes: 1, publishedAt: '2026-01-02' },
      { platformKey: 'tiktok', basePlatform: 'tiktok', views: 100, likes: 1, publishedAt: '2026-01-03' },
      { platformKey: 'tiktok', basePlatform: 'tiktok', views: 100, likes: 1, publishedAt: '2026-01-04' },
      { platformKey: 'tiktok', basePlatform: 'tiktok', views: 100, likes: 1, publishedAt: '2026-01-05' },
    ],
  };
  const a = investigationAnswer('outliers', raw, { thr: '5', dir: 'above' });
  assert.strictEqual(a.kind, 'value');
  assert.strictEqual(a.val, 0);
  assert.match(a.sentence, /No post ran ×5/);
});

// ── 3 · chipSentence — the saved chips read back in the grammar's own words ──

test('chipSentence renders the SAVED values, in the registry\'s display words', async () => {
  const { chipSentence } = await loadAnswer();
  assert.strictEqual(chipSentence('growth', { win: '365', rank: 'pct' }), '12 months · % growth');
  assert.strictEqual(chipSentence('growth', { win: '30', rank: 'gained' }), '30 days · streams gained');
});

test('chipSentence states a gap rather than printing a raw registry key', async () => {
  const { chipSentence } = await loadAnswer();
  assert.match(chipSentence('geo', { song: null }), /not selectable/);
});

// ── 4 · end to end through the real loader: the record determines the read ──

test('a saved record drives the loader AND the derivation — the pinned answer is the saved question', async () => {
  const { investigationAnswer } = await loadAnswer();
  const { rerunInvestigation } = await esm('renderer', 'social', 'screens', 'explore', 'rerun.js');
  const load = discographyStub();
  await withWindowApi({ v2: { discography: { load } } }, async () => {
    const short = await rerunInvestigation('acct-1', savedRecord({ params: { win: '30', rank: 'gained' } }));
    const long = await rerunInvestigation('acct-1', savedRecord({ params: { win: '365', rank: 'gained' } }));
    assert.strictEqual(short.val, 10);
    assert.strictEqual(long.val, 400);
    // And the re-run agrees with the pure derivation over the same payload, so
    // a card and the Explore canvas can never disagree.
    const raw = { unread: false, byWindow: { 30: [{ id: 'r1', title: 'Short Window', lifetime: 1000, gained: 10, services: [{ platform: 'spotify', abs: 10, current: 1000, prior: 1000 - 10 }], spark: [] }] } };
    assert.strictEqual(investigationAnswer('growth', raw, { win: '30', rank: 'gained' }).val, short.val);
  });
});

test('a STREAMING family is re-run with no personaId even when the record carries one', async () => {
  const { rerunInvestigation } = await esm('renderer', 'social', 'screens', 'explore', 'rerun.js');
  const seen = [];
  const load = async (accountId, opts) => { seen.push({ accountId, opts }); return { releases: [] }; };
  await withWindowApi({ v2: { discography: { load } } }, async () => {
    await rerunInvestigation('acct-1', savedRecord({ personaId: 'persona-9' }));
  });
  assert.ok(seen.length > 0, 'the loader should have been called');
  for (const call of seen) {
    assert.ok(!('personaId' in call.opts), 'streaming is artist-level — a personaId here would be a false scoping claim');
  }
});

test('a SOCIAL family is re-run under the RECORD\'S persona, not the screen\'s', async () => {
  const { rerunInvestigation } = await esm('renderer', 'social', 'screens', 'explore', 'rerun.js');
  let seenPersona = 'unset';
  const api = {
    v2: {
      postHistory: { load: async () => ({ posts: [] }) },
      posts: { load: async () => ({ posts: [] }) },
    },
  };
  // Rather than guess the outliers loader's channel, drive its documented
  // persona seam through the shared FAMILY_LOADERS map directly.
  const { FAMILY_LOADERS } = await esm('renderer', 'social', 'screens', 'explore', 'rerun.js');
  const original = FAMILY_LOADERS.outliers;
  FAMILY_LOADERS.outliers = async (accountId, personaId) => { seenPersona = personaId; return { unread: true }; };
  try {
    await withWindowApi(api, async () => {
      await rerunInvestigation('acct-1', savedRecord({ family: 'outliers', params: { thr: '3', dir: 'above' }, personaId: 'persona-9' }));
    });
    assert.strictEqual(seenPersona, 'persona-9');
    await withWindowApi(api, async () => {
      await rerunInvestigation('acct-1', savedRecord({ family: 'outliers', personaId: 'persona-9', personaMissing: true }));
    });
    // A deleted persona re-runs at artist scope — stated on the surface, never
    // re-run against a dangling id.
    assert.strictEqual(seenPersona, null);
  } finally {
    FAMILY_LOADERS.outliers = original;
  }
});

test('a failed family read reaches the derivation as "unread", never as an empty result', async () => {
  const { rerunInvestigation } = await esm('renderer', 'social', 'screens', 'explore', 'rerun.js');
  const load = async () => { throw new Error('channel exploded'); };
  await withWindowApi({ v2: { discography: { load } } }, async () => {
    const a = await rerunInvestigation('acct-1', savedRecord());
    assert.strictEqual(a.kind, 'unanswerable');
    assert.match(a.sentence, /could not be read/i);
  });
});

// ── 5 · the Today card's empty-state honesty ────────────────────────────────

async function pinDef() {
  const board = await esm('renderer', 'social', 'screens', 'today', 'board.js');
  await esm('renderer', 'social', 'screens', 'today', 'widgets', 'explore-pin.js');
  return board.getWidget('explore-pin');
}

/* At this card's one-row size absence.js prints the STATEMENT only and moves the
   explanation to the stamp's ⓘ (its own B-budget rule). So the face assertions
   below are about the statement, and the fuller reason is asserted on `note()` —
   which is where a reader actually finds it. */

test('explore-pin: zero saved questions renders the honest empty, not an error', async () => {
  const def = await pinDef();
  const html = def.render({ investigation: null }, { size: '2x1' }, { read: true, count: 0, id: null, answer: null });
  assert.ok(typeof html === 'string' && html.length > 0);
  assert.match(html, /No saved Explore questions/i);
  // An empty state is not an error state, and it is not an unread state.
  assert.ok(!/could not be drawn/i.test(html));
  assert.ok(!/could not be read/i.test(html));
});

test('explore-pin: an UNREAD store gets a DIFFERENT face statement from an empty one', async () => {
  const def = await pinDef();
  const unread = def.render({ investigation: null }, { size: '2x1' }, { read: false, count: 0, id: null, answer: null });
  const empty = def.render({ investigation: null }, { size: '2x1' }, { read: true, count: 0, id: null, answer: null });
  assert.match(unread, /could not be read/i);
  assert.ok(!/No saved Explore questions/i.test(unread), 'an unread store must never print as an empty one');
  assert.notStrictEqual(unread, empty);
});

test('explore-pin: saved questions exist but none is picked — the card says to pick one', async () => {
  const def = await pinDef();
  const html = def.render({ investigation: null }, { size: '2x1' }, { read: true, count: 3, id: null, answer: null });
  assert.match(html, /No investigation is selected/i);
});

test('explore-pin: an unanswerable re-run prints its REASON, not a bare shrug', async () => {
  const def = await pinDef();
  const answer = {
    kind: 'unanswerable',
    sentence: 'No release gained streams in the last 90 days.',
    why: 'The catalog was read and none has a measured gain in this window.',
    val: null, signed: false, unit: '', asOf: null, series: [], prov: '',
  };
  const html = def.render({ investigation: 'inv-1' }, { size: '2x1' }, { read: true, count: 1, id: 'inv-1', answer });
  assert.match(html, /measured gain in this window/);
});

test('explore-pin: an answered question prints its figure and unit, and the title IS the answer', async () => {
  const def = await pinDef();
  const answer = {
    kind: 'value',
    sentence: 'Daydreamer grew the most over the last 90 days',
    why: null, val: 1234, signed: true, unit: 'streams gained · Daydreamer',
    asOf: '2026-08-01', series: [], prov: 'Ranked across 12 releases.',
  };
  const html = def.render({ investigation: 'inv-1' }, { size: '2x1' }, { read: true, count: 1, id: 'inv-1', answer });
  assert.match(html, /\+1,234/);
  assert.match(html, /streams gained/);
});

test('explore-pin: the knob shows a DISABLED option carrying its reason when nothing is saved', async () => {
  const def = await pinDef();
  const knob = def.cfgSchema.find((k) => k.key === 'investigation');
  const opts = knob.options();
  assert.strictEqual(opts.length, 1);
  assert.strictEqual(opts[0].disabled, true);
  assert.ok(opts[0].reason, 'a disabled option must always carry its reason');
});

test('explore-pin: load() re-runs the record the cfg names, and caches it for the sync members', async () => {
  const def = await pinDef();
  const rec = savedRecord({ params: { win: '365', rank: 'gained' }, personaId: null, personaName: '' });
  const api = {
    v2: {
      investigations: {
        list: async () => ({ investigations: [rec], generatedAt: '2026-08-01T00:00:00.000Z' }),
      },
      discography: { load: discographyStub() },
    },
  };
  await withWindowApi(api, async () => {
    const data = await def.load({ investigation: 'inv-1' }, { accountId: 'acct-1' });
    assert.strictEqual(data.read, true);
    assert.strictEqual(data.count, 1);
    assert.strictEqual(data.id, 'inv-1');
    assert.strictEqual(data.answer.val, 400, 'the pinned figure must come from the SAVED window');
    // The synchronous members read the module cache load() just filled.
    assert.strictEqual(def.title({ investigation: 'inv-1' }), data.answer.sentence);
    assert.match(def.note({ investigation: 'inv-1' }), /RE-RUN, never stored/);
    // The scope the question was saved under is carried into the ⓘ.
    assert.match(def.note({ investigation: 'inv-1' }), /all personas/i);
  });
});

test('explore-pin: a load that finds nothing saved leaves title on the widget noun, not a stale answer', async () => {
  const def = await pinDef();
  const api = {
    v2: { investigations: { list: async () => ({ investigations: [], generatedAt: '2026-08-01T00:00:00.000Z' }) } },
  };
  await withWindowApi(api, async () => {
    const data = await def.load({ investigation: 'inv-1' }, { accountId: 'acct-2' });
    assert.strictEqual(data.count, 0);
    assert.strictEqual(data.answer, null);
    assert.strictEqual(def.title({ investigation: 'inv-1' }), 'Explore pin');
  });
});
