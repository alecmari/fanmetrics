'use strict';

// 2026-09-27 optimize-16 w2c: growth ranks per service (never a cross-service sum); fixtures carry their one service lane (weekly.perPlatform / services), as the read model supplies it.

// S9 · U3 — the answer register (E-2) and the release-lift family.
//
// Two claims are pinned here, both of which are laws rather than preferences:
//
//   E-2 · ONE-ANSWER REGISTER. Every settled investigation's canvas headline IS
//         `answer.js`'s sentence — the same derivation instance Today's pinned
//         card re-runs, not a parallel string that happens to agree today. The
//         register is also the screen's ONE display-face anchor.
//
//   E-7 · UNANSWERABLE IS AN ANSWER. A `notComputable` result from the impact
//         read model renders as a sentence plus a typed, reader-language reason
//         — never a blank canvas, never a chart, and never a fabricated zero
//         baseline (the B8 defect class the read model exists to refuse).
//
// Plus the family-roster mechanism U2 landed: a family is added by REGISTRY
// ENTRY, and the menu picks it up with zero menu-code edits.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const EXPLORE = path.resolve(ROOT, 'renderer', 'social', 'screens', 'explore');

const imp = (rel) => import('file://' + path.resolve(EXPLORE, rel));

// ── fixtures ────────────────────────────────────────────────────────────────

const RELEASES = [
  { id: 'r1', title: 'The Daydreamer', date: '2026-05-01', type: 'single' },
  { id: 'r2', title: 'Second Wind', date: '2026-02-01', type: 'ep' },
];

function series(startIso, n, value) {
  const out = [];
  const t0 = Date.parse(startIso + 'T00:00:00Z');
  for (let i = 0; i < n; i += 1) {
    out.push({ date: new Date(t0 + i * 86400000).toISOString().slice(0, 10), value });
  }
  return out;
}

/** A settled impact payload: a real lift over a real pre-window pace. */
function settledImpact() {
  const pre = series('2026-04-17', 14, 100);
  const post = series('2026-05-01', 14, 400);
  return {
    anchorDate: '2026-05-01',
    preWindow: pre,
    postWindow: post,
    baseline: { method: 'pre-mean', projected: post.map((p) => ({ date: p.date, value: 100 })) },
    lift: 4200,
    liftPct: 300,
    significance: { method: 'MAD', score: 9.5, significant: true },
    notComputable: null,
  };
}

const THIN = {
  anchorDate: null,
  preWindow: [],
  postWindow: [],
  baseline: null,
  lift: null,
  liftPct: null,
  significance: null,
  notComputable: { reason: 'insufficient-pre-window-capture (2 of 14 days)' },
};

/**
 * The shape `loadLiftFamilyVM` resolves, hand-built (no IPC in a unit test).
 * `byRelease` values are RAW IPC payloads run through the loader's own
 * `normalizeImpact`, so the fixture cannot drift from the shape the derivation
 * actually receives.
 */
function liftRaw({ byRelease, releases = RELEASES, capped = 0, noDate = 0, catalogSize = 2 } = {}) {
  return {
    unread: false, supported: true, releases, catalogSize, capped, noDate, byRelease,
  };
}

let _normalize = null;
function norm(res) {
  return _normalize ? _normalize(res) : res;
}
function bothWindows(res) {
  return { 14: norm(res), 28: norm(res) };
}

const LIFT_PARAMS = (over) => ({ lift: { release: 'r1', win: '14', ...over } });

function headlineOf(html) {
  const m = /<h2 class="xf-headline">([\s\S]*?)<\/h2>/.exec(html);
  return m ? m[1] : null;
}

test('bind the loader\'s own normalizer for every fixture below', async () => {
  const { normalizeImpact } = await imp('families/lift.js');
  _normalize = normalizeImpact;
});

// ── 1 · REGISTRY INTEGRATION — the menu needs no menu edits ─────────────────

test('lift is a registry entry: it appears in INV, in the streaming group, with both chips', async () => {
  const fam = await imp('families.js');
  const hit = fam.INV.filter((i) => i.id === 'lift')[0];
  assert.ok(hit, 'lift is registered in INV');
  assert.equal(hit.group, 'streaming');
  assert.ok(fam.GROUP_ORDER.includes('streaming'));
  assert.deepEqual(Object.keys(fam.CHIPS.lift).sort(), ['release', 'win']);
  assert.deepEqual(fam.DEFAULT_PARAMS.lift, { release: null, win: '14' });
  assert.ok(Array.isArray(fam.FAMILY_PLATFORMS.lift) && fam.FAMILY_PLATFORMS.lift.length);
});

test('the family menu renders lift under the Streaming header — driven by the registry alone', async () => {
  const { renderFamilyMenu } = await imp('question-bar.js');
  const { defaultParams } = await imp('families.js');
  const html = renderFamilyMenu('growth', defaultParams(), {
    open: true,
    releases: RELEASES.map((r) => ({ id: r.id, title: r.title, date: r.date, ok: true })),
  });
  assert.match(html, /data-id="lift"/, 'the lift row is emitted');
  const streamingAt = html.indexOf('>Streaming<');
  const liftAt = html.indexOf('data-id="lift"');
  const socialAt = html.indexOf('>Social<');
  assert.ok(streamingAt >= 0 && liftAt > streamingAt, 'lift sits after the Streaming header');
  assert.ok(socialAt < 0 || liftAt < socialAt, 'lift sits before the next group header');
});

test('askableQuestions is a LIVE claim: lift\'s variants move with the release options', async () => {
  const { askableQuestions, variantCount, INV } = await imp('families.js');
  const inv = INV.filter((i) => i.id === 'lift')[0];
  const none = askableQuestions({ releases: [] });
  const two = askableQuestions({
    releases: [{ id: 'r1', title: 'A', ok: true }, { id: 'r2', title: 'B', ok: true }],
  });
  // 2 releases × 2 windows = 4 askable lift questions; with no options, none.
  assert.equal(variantCount(inv, { releases: [] }), 0);
  assert.equal(variantCount(inv, { releases: [{ id: 'r1', title: 'A', ok: true }, { id: 'r2', title: 'B', ok: true }] }), 4);
  assert.equal(two - none, 4);
});

test('a release with no release date is OFFERED and disabled, carrying its reason', async () => {
  const { paramOptions } = await imp('families.js');
  const opts = paramOptions('lift', 'release', {
    releases: [
      { id: 'r1', title: 'Dated', date: '2026-05-01', ok: true },
      { id: 'r2', title: 'Undated', date: null, ok: false },
    ],
  });
  assert.equal(opts.length, 2);
  const undated = opts.filter((o) => o.v === 'r2')[0];
  assert.equal(undated.disabled, true);
  assert.match(undated.reason.text, /no release date on record/i);
  assert.equal(opts.filter((o) => o.v === 'r1')[0].disabled, false);
});

// ── 2 · E-2 — the canvas headline IS the answer sentence ────────────────────

test('E-2: every family body\'s headline is EXACTLY its own answer derivation\'s sentence', async () => {
  const { escapeHtml } = await import('file://' + path.resolve(ROOT, 'renderer', 'social', 'lib.js'));

  const growth = await imp('families/growth.js');
  const gRaw = {
    unread: false,
    byWindow: { 90: [{ id: 'r1', title: 'The Daydreamer', lifetime: 1000, gained: 100, services: [{ platform: 'spotify', abs: 100, current: 1000, prior: 1000 - 100 }], spark: [1, 2, 3] }] },
  };
  const gParams = { growth: { win: '90', rank: 'gained' } };
  const gHtml = growth.renderGrowthBody({ families: { growth: gRaw } }, { exploreParams: gParams });
  assert.equal(headlineOf(gHtml), escapeHtml(growth.growthAnswer(gRaw, gParams).sentence));

  const lift = await imp('families/lift.js');
  const lRaw = liftRaw({ byRelease: { r1: bothWindows(settledImpact()) } });
  const lParams = LIFT_PARAMS();
  const lHtml = lift.renderLiftBody({ families: { lift: lRaw } }, { exploreParams: lParams });
  assert.equal(headlineOf(lHtml), escapeHtml(lift.liftAnswer(lRaw, lParams).sentence));
});

test('E-2: answer.js aggregates the SAME function the canvas calls — one derivation, two doors', async () => {
  const { investigationAnswer } = await imp('answer.js');
  const lift = await imp('families/lift.js');
  const raw = liftRaw({ byRelease: { r1: bothWindows(settledImpact()) } });
  const viaScreen = lift.liftAnswer(raw, LIFT_PARAMS());
  const viaPin = investigationAnswer('lift', raw, { release: 'r1', win: '14' });
  assert.deepEqual(viaPin, viaScreen);
  assert.equal(viaPin.kind, 'value');
});

test('E-2: the register renders ONE display anchor, and no family body declares a second face', async () => {
  const { renderAnswerRegister } = await imp('answer-register.js');
  const html = renderAnswerRegister({
    kind: 'value', sentence: 'A grew the most', val: 100, signed: true, unit: 'streams', why: null,
  });
  assert.equal((html.match(/xf-headline/g) || []).length, 1);
  assert.match(html, /class="xf-figure-n">\+100</);
  // `--font-display` is declared in the stylesheet on `.xf-headline` and never
  // reached by a family body directly: a second anchor is a source-level fact,
  // so it is checked at source level.
  for (const f of fs.readdirSync(path.join(EXPLORE, 'families'))) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(EXPLORE, 'families', f), 'utf8');
    assert.equal(src.includes('--font-display'), false, `${f} must not declare a display face`);
  }
});

test('the register prints a signed figure and drops the line rather than printing NaN', async () => {
  const { renderAnswerRegister, answerFigureText } = await imp('answer-register.js');
  assert.equal(answerFigureText({ kind: 'value', val: -5, signed: true }), '−5');
  assert.equal(answerFigureText({ kind: 'value', val: 0, signed: true }), '±0');
  assert.equal(answerFigureText({ kind: 'value', val: null, signed: true }), null);
  const html = renderAnswerRegister({ kind: 'value', sentence: 'S', val: null, unit: 'u' });
  assert.match(html, /xf-headline/);
  assert.equal(html.includes('xf-figure'), false, 'no figure line for a figure that does not exist');
});

// ── 3 · E-7 — notComputable is an ANSWER, not an empty canvas ───────────────

test('E-7: a thin pre-window renders the answer register\'s "no" with a reader-language why', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({ byRelease: { r1: bothWindows(THIN) } });
  const ans = lift.liftAnswer(raw, LIFT_PARAMS());
  assert.equal(ans.kind, 'unanswerable');
  assert.ok(ans.why, 'an unanswerable answer always carries its reason');
  assert.match(ans.why, /Only 2 of the 14 days/);
  assert.match(ans.why, /baseline of zero/);
  // E-7 bans engineering vocabulary from the surface.
  assert.equal(/insufficient-pre-window-capture/.test(ans.why), false);
  assert.equal(/notComputable|read model|metricKey|build/i.test(ans.why), false);

  const html = lift.renderLiftBody({ families: { lift: raw } }, { exploreParams: LIFT_PARAMS() });
  assert.match(html, /xf-headline/, 'the "no" keeps the answer register');
  assert.match(html, /xf-subline--why/);
  assert.equal(html.includes('<svg'), false, 'no chart is drawn for a window that was refused');
  assert.equal(/\bchart-empty\b/.test(html), false);
});

test('E-7: every typed refusal the read model can emit is worded, never passed through raw', async () => {
  const { liftWhy } = await imp('families/lift.js');
  const reasons = [
    'insufficient-pre-window-capture (0 of 28 days)',
    'no-post-window-capture',
    'no-metric-data',
    'event-date-not-resolvable',
    'no-database-or-account',
    'unknown-metric-key',
    'something-nobody-anticipated',
  ];
  for (const r of reasons) {
    const why = liftWhy(r, 'The Daydreamer', '14 days');
    assert.ok(why && why.length > 20, `${r} produces a real sentence`);
    assert.equal(why.includes(r.split(' ')[0]), false, `${r} is not echoed as jargon`);
    assert.equal(/-/.test(why.split(' ')[0]), false);
  }
});

test('an unread envelope and a notComputable result are DIFFERENT facts, and print differently', async () => {
  const lift = await imp('families/lift.js');
  // A null/`{error}` envelope IS the unread case as the loader sees it — the
  // normalizer, not the fixture, decides what that becomes.
  const unread = liftRaw({ byRelease: { r1: bothWindows(null) } });
  const thin = liftRaw({ byRelease: { r1: bothWindows(THIN) } });
  const a = lift.liftAnswer(unread, LIFT_PARAMS());
  const b = lift.liftAnswer(thin, LIFT_PARAMS());
  assert.equal(a.kind, 'unanswerable');
  assert.equal(b.kind, 'unanswerable');
  assert.notEqual(a.sentence, b.sentence);
  assert.notEqual(a.why, b.why);
});

test('no release selected is answered, never silently substituted with one', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({ byRelease: { r1: bothWindows(settledImpact()) } });
  const ans = lift.liftAnswer(raw, { lift: { release: null, win: '14' } });
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /Pick a release/i);
  assert.match(ans.why, /never chosen for you/i);
});

test('the settled answer states a co-occurrence, never a cause (V-1)', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({ byRelease: { r1: bothWindows(settledImpact()) } });
  const ans = lift.liftAnswer(raw, LIFT_PARAMS());
  assert.equal(ans.kind, 'value');
  assert.equal(ans.val, 4200);
  assert.match(ans.sentence, /was followed by/);
  assert.equal(/caused|drove|because of|thanks to/i.test(ans.sentence + ' ' + ans.prov), false);
  assert.match(ans.prov, /event study, not a cause/i);
});

test('an insignificant lift is not dressed up as a finding', async () => {
  const lift = await imp('families/lift.js');
  const flat = settledImpact();
  flat.lift = 12;
  flat.liftPct = 0.9;
  flat.significance = { method: 'MAD', score: 0.2, significant: false };
  const ans = lift.liftAnswer(liftRaw({ byRelease: { r1: bothWindows(flat) } }), LIFT_PARAMS());
  assert.equal(ans.kind, 'value');
  assert.match(ans.sentence, /inside the everyday spread/i);
  assert.match(ans.prov, /inside the pace’s own variation/);
});

test('the counted limits are real counts, not decoration', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({
    byRelease: { r1: bothWindows(settledImpact()), r2: bothWindows(THIN) },
    capped: 3,
    noDate: 2,
    catalogSize: 7,
  });
  const v = lift.liftVM(raw, LIFT_PARAMS());
  assert.equal(v.thin, 1, 'one measured release was refused at this window');
  assert.equal(v.capped, 3);
  assert.equal(v.noDate, 2);
  assert.equal(v.offered, 2);
  const html = lift.renderLiftBody({ families: { lift: raw } }, { exploreParams: LIFT_PARAMS() });
  assert.match(html, /1 release is\s*\n?\s*not measurable|1 release is not measurable/);
  assert.match(html, /3 older releases are/);
});

// ── 4 · SAVED-INVESTIGATION ROUND TRIP ──────────────────────────────────────

test('a saved lift question reproduces: the seed carries its chips and its scope', async () => {
  const { investigationSeed, investigationAnswer } = await imp('answer.js');
  const lift = await imp('families/lift.js');
  const rec = {
    id: 'inv-1',
    name: 'Did Daydreamer lift streams?',
    family: 'lift',
    segment: 'investigations',
    params: { release: 'r1', win: '28' },
    personaId: null,
    hiddenPlatforms: [],
  };
  const seed = investigationSeed(rec);
  assert.ok(seed, 'the seed resolves for a family this build has');
  assert.equal(seed.exploreFamily, 'lift');
  assert.deepEqual(seed.exploreParams.lift, { release: 'r1', win: '28' });
  // Streams are ARTIST-LEVEL: a lift record never carries a persona scope.
  assert.equal(seed.selectedPersonaId, null);

  const raw = liftRaw({ byRelease: { r1: bothWindows(settledImpact()) } });
  const reRun = investigationAnswer('lift', raw, rec.params);
  const onCanvas = lift.liftAnswer(raw, seed.exploreParams);
  assert.deepEqual(reRun, onCanvas, 'the pinned card and the canvas cannot disagree');
});

test('a saved lift question reads back in the grammar\'s own words', async () => {
  const { chipSentence, questionSentence } = await imp('answer.js');
  const releases = RELEASES.map((r) => ({ ...r, ok: true }));
  assert.equal(
    chipSentence('lift', { release: 'r1', win: '28' }, { releases }),
    'The Daydreamer · 28 days',
  );
  assert.match(questionSentence('lift', { release: 'r1', win: '14' }, { releases }), /^Did The Daydreamer lift my streams within 14 days of release\?$/);
});

test('the answer is RE-RUN, never stored: the same chips over the same payload are identical', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({ byRelease: { r1: bothWindows(settledImpact()) } });
  assert.deepEqual(lift.liftAnswer(raw, LIFT_PARAMS()), lift.liftAnswer(raw, LIFT_PARAMS()));
  // ...and a different window is a different answer to a question that looks
  // the same, so the two must not be interchangeable.
  const w28 = { 14: norm(settledImpact()), 28: norm(THIN) };
  const a = lift.liftAnswer(liftRaw({ byRelease: { r1: w28 } }), LIFT_PARAMS());
  const b = lift.liftAnswer(liftRaw({ byRelease: { r1: w28 } }), LIFT_PARAMS({ win: '28' }));
  assert.equal(a.kind, 'value');
  assert.equal(b.kind, 'unanswerable');
});

// ── 5 · ESCAPING ────────────────────────────────────────────────────────────

// `onerror=` survives escaping as `onerror=&quot;…` — the ATTRIBUTE VALUE is
// what neutralises it, so the assertions below test for the tag and the intact
// handler pair, never for the bare substring.
const XSS = '<img src=x onerror="alert(1)">';

test('a hostile release title never reaches the canvas as markup', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({
    releases: [{ id: 'r1', title: XSS, date: '2026-05-01', type: 'single' }],
    byRelease: { r1: bothWindows(settledImpact()) },
  });
  const html = lift.renderLiftBody({ families: { lift: raw } }, { exploreParams: LIFT_PARAMS() });
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('onerror="alert'), false);
  assert.match(html, /&lt;img/);
});

test('a hostile release title is escaped in the unanswerable branch too', async () => {
  const lift = await imp('families/lift.js');
  const raw = liftRaw({
    releases: [{ id: 'r1', title: XSS, date: '2026-05-01', type: 'single' }],
    byRelease: { r1: bothWindows(THIN) },
  });
  const html = lift.renderLiftBody({ families: { lift: raw } }, { exploreParams: LIFT_PARAMS() });
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('onerror="alert'), false);
});

test('a hostile release title is escaped in the chip popover and the family menu', async () => {
  const { renderChipPop, renderFamilyMenu } = await imp('question-bar.js');
  const { defaultParams } = await imp('families.js');
  const releases = [{ id: 'r1', title: XSS, date: '2026-05-01', ok: true }];
  const pop = renderChipPop('lift', 'release', 'r1', { releases });
  assert.equal(pop.includes('<img'), false);
  assert.equal(pop.includes('onerror="alert'), false);
  const params = defaultParams();
  params.lift = { release: 'r1', win: '14' };
  const menu = renderFamilyMenu('lift', params, { open: true, releases });
  assert.equal(menu.includes('<img'), false);
  assert.equal(menu.includes('onerror="alert'), false);
});

test('the answer register escapes every field it prints', async () => {
  const { renderAnswerRegister } = await imp('answer-register.js');
  const html = renderAnswerRegister({
    kind: 'value', sentence: XSS, val: 1, unit: XSS, signed: false, why: null,
  });
  assert.equal(html.includes('<img'), false);
  const no = renderAnswerRegister({ kind: 'unanswerable', sentence: XSS, why: XSS });
  assert.equal(no.includes('<img'), false);
  assert.match(no, /&lt;img/);
});

// ── 6 · THE LOADER'S CONTRACT (no IPC — a stubbed window.api) ───────────────

test('loadLiftFamilyVM fetches BOTH windows per release in ONE batched call and passes no personaId', async () => {
  const { loadLiftFamilyVM, LIFT_WINDOWS, LIFT_METRIC_KEY } = await imp('families/lift.js');
  const calls = [];
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async () => ({
            releases: [
              { id: 'r1', title: 'A', releaseDate: '2026-05-01', releaseType: 'single' },
              { id: 'r2', title: 'B', releaseDate: null },
            ],
          }),
        },
        correlation: {
          impactWindow: async (accountId, opts) => { calls.push(opts); return { results: opts.batch.map(() => settledImpact()) }; },
        },
      },
    },
  };
  try {
    const vm = await loadLiftFamilyVM('acct-1');
    assert.equal(vm.unread, false);
    assert.equal(vm.supported, true);
    assert.equal(vm.releases.length, 1, 'only the dated release is measurable');
    assert.equal(vm.noDate, 1);
    // 1.6 B6: one batched read, never one call per release × window.
    assert.equal(calls.length, 1);
    const c = calls[0];
    assert.equal(c.metricKey, LIFT_METRIC_KEY);
    assert.equal(Object.prototype.hasOwnProperty.call(c, 'personaId'), false,
      'streams are artist-level — a personaId would state a scoping that does not exist');
    assert.equal(c.batch.length, LIFT_WINDOWS.length);
    for (const it of c.batch) assert.equal(it.event.type, 'release');
    assert.deepEqual(c.batch.map((it) => it.windowDays).sort((a, b) => a - b), [14, 28]);
    assert.equal(vm.byRelease.r1['14'].unread, false);
  } finally {
    delete globalThis.window;
  }
});

test('loadLiftFamilyVM distinguishes "no channel" from "read failed" from "empty catalog"', async () => {
  const { loadLiftFamilyVM } = await imp('families/lift.js');
  globalThis.window = { api: { v2: { discography: { load: async () => ({ releases: [] }) } } } };
  try {
    const noChannel = await loadLiftFamilyVM('acct-1');
    assert.equal(noChannel.unread, false);
    assert.equal(noChannel.supported, false, 'the impact channel is absent — a capability fact');
  } finally { delete globalThis.window; }

  globalThis.window = {
    api: { v2: { discography: { load: async () => { throw new Error('nope'); } }, correlation: { impactWindow: async () => settledImpact() } } },
  };
  try {
    const failed = await loadLiftFamilyVM('acct-1');
    assert.equal(failed.unread, true);
  } finally { delete globalThis.window; }

  assert.equal(await loadLiftFamilyVM(null), null, 'no artist is not a failed read');
});

test('a null lift figure is never coerced into a measured zero', async () => {
  const { loadLiftFamilyVM } = await imp('families/lift.js');
  const nulled = settledImpact();
  nulled.lift = null;
  nulled.liftPct = null;
  globalThis.window = {
    api: {
      v2: {
        discography: { load: async () => ({ releases: [{ id: 'r1', title: 'A', releaseDate: '2026-05-01' }] }) },
        correlation: { impactWindow: async (_a, o) => ({ results: o.batch.map(() => nulled) }) },
      },
    },
  };
  try {
    const vm = await loadLiftFamilyVM('acct-1');
    assert.equal(vm.byRelease.r1['14'].lift, null);
    assert.equal(vm.byRelease.r1['14'].liftPct, null);
  } finally { delete globalThis.window; }
});
