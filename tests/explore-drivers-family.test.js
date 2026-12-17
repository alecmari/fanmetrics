'use strict';

// explore-drivers-family.test.js — the REBUILT `timing` family
// (renderer/social/screens/explore/families/timing.js), owner directive §10.6h.
//
// The question changed direction:
//   OLD  "Did Spotify listeners move within {lag} of {top|outlier} posts?"
//   NEW  "What might explain a rise in {listeners|streams}? Show me {sensitivity}."
//
// Pinned here:
//   · REGISTRY INTEGRATION — the new chips, the new question template, and the
//     deep-link patch that must not still name chips the family stopped reading.
//   · COPY LAW — 'preceded' / 'co-occurred' reach the canvas; no causal verb does.
//   · LAG RANGE — the canvas never prints a single-number lag.
//   · REFUSAL STATES — every typed refusal from the read model becomes a
//     sentence that names what is missing, not a shrug.
//   · MISSING EVIDENCE IS VISIBLE — a candidate that lost a facet says so.
//   · ESCAPING — hostile post captions and release titles never reach the canvas
//     as markup.
//   · BACK-COMPAT — a saved investigation carrying the OLD {lag, src} params
//     still renders instead of throwing.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXPLORE = path.resolve(ROOT, 'renderer', 'social', 'screens', 'explore');
const imp = (rel) => import('file://' + path.resolve(EXPLORE, rel));

const XSS = '<img src=x onerror="alert(1)">';
const CAUSAL_VERBS = ['caused', 'drove', 'triggered', 'led to', 'responsible for', 'because of'];

// A minimal but realistic drivers read, in the exact shape the read model emits.
function riseFixture(over = {}) {
  return {
    windowStart: '2026-05-12',
    windowEnd: '2026-05-20',
    windowStartMs: Date.parse('2026-05-12T00:00:00Z'),
    windowEndMs: Date.parse('2026-05-20T00:00:00Z'),
    days: 8,
    delta: 866,
    ratePerDay: 108.25,
    residual: 1.61,
    censored: true,
    baseline: {
      gapBucket: '8-14d', comparableIntervals: 17, required: 8,
      median: 0.4, spread: 0.2, unavailable: null,
    },
    corroboration: { services: ['pandora'], count: 1, checked: 4, unavailable: null },
    candidates: [],
    borderline: [],
    measurementContext: [],
    candidatesConsidered: 0,
    lookbackDays: 14,
    ...over,
  };
}

function candidateFixture(over = {}) {
  return {
    kind: 'post',
    id: 42,
    title: 'Ireland so far',
    platform: 'facebook',
    basePlatform: 'facebook',
    postType: 'post',
    releaseType: null,
    at: '2026-05-11',
    coverUrl: null,
    url: null,
    views: 1200,
    causalEligible: true,
    relation: 'preceded',
    possibleLagDays: [1, 9],
    confidence: 0.45,
    confidenceTier: 'moderate',
    evidence: {
      proximity: { value: 0.893, tauDays: 7 },
      riseMagnitude: { residual: 1.61, gapBucket: '8-14d', comparableIntervals: 17, unavailable: null },
      recurrence: {
        rate: 0.154, hits: 19, comparableEvents: 123, expectedRate: 0.107, lift: 1.441,
        windowDays: 14, required: 5, unavailable: null,
      },
      releaseRelatedness: null,
      crossServiceCorroboration: { services: ['pandora'], count: 1, checked: 4, unavailable: null },
      missingFacets: ['releaseRelatedness'],
      weights: {
        proximity: 0.35, riseMagnitude: 0.25, recurrence: 0.2,
        releaseRelatedness: 0.1, crossServiceCorroboration: 0.1,
      },
    },
    ...over,
  };
}

function readFixture(rises, over = {}) {
  const slice = { rises, intervalsExamined: 74, unavailable: null, timeBasis: {} };
  return {
    unread: false,
    byMetric: {
      listeners: {
        metricKey: 'monthlyListeners',
        platform: 'spotify',
        profile: null,
        profiles: {
          strict: { id: 'strict', minConfidence: 0.38, borderlineFloor: 0.25 },
          balanced: { id: 'balanced', minConfidence: 0.3, borderlineFloor: 0.18 },
          exploratory: { id: 'exploratory', minConfidence: 0.15, borderlineFloor: 0.05 },
        },
        byProfile: { strict: slice, balanced: slice, exploratory: slice },
        ...over,
      },
      streams: null,
    },
  };
}

const P = (over = {}) => ({ timing: { metric: 'listeners', sens: 'balanced', ...over } });

// ── 1 · REGISTRY INTEGRATION ────────────────────────────────────────────────

test('the rebuilt family is registered with its new chips and its new question', async () => {
  const fam = await imp('families.js');
  const entry = fam.INV.find((i) => i.id === 'timing');
  assert.ok(entry, 'the family id stays `timing` so saved investigations keep resolving');
  assert.equal(entry.group, 'cross');
  assert.deepEqual(Object.keys(fam.CHIPS.timing), ['metric', 'sens']);
  assert.deepEqual(fam.DEFAULT_PARAMS.timing, { metric: 'listeners', sens: 'balanced' });

  const tpl = entry.tpl.map((t) => (typeof t === 'string' ? t : `{${t.p}}`)).join('');
  assert.match(tpl, /What might explain a rise in \{metric\}\?/);
  assert.match(tpl, /\{sens\}/, 'the sensitivity is a VISIBLE chip in the question, not a hidden threshold');
  assert.doesNotMatch(tpl, /Did Spotify listeners move within/);

  // The sensitivity options are exactly the read model's three profiles.
  assert.deepEqual([...fam.CHIPS.timing.sens.opts], ['strict', 'balanced', 'exploratory']);
});

test('the "ask why" deep link patches chips this family actually reads', async () => {
  const fam = await imp('families.js');
  const patch = fam.ASKWHY.followers.patch;
  assert.equal(fam.ASKWHY.followers.inv, 'timing');
  for (const key of Object.keys(patch)) {
    assert.ok(Object.keys(fam.CHIPS.timing).includes(key),
      `the patch sets "${key}", which the family no longer reads — a dead deep link that still looks live`);
  }
});

test('the family menu still renders the timing row from the registry alone', async () => {
  const { renderFamilyMenu } = await imp('question-bar.js');
  const { defaultParams } = await imp('families.js');
  const html = renderFamilyMenu('growth', defaultParams(), { open: true });
  assert.match(html, /data-id="timing"/);
});

// ── 2 · COPY LAW ────────────────────────────────────────────────────────────

test('COPY LAW: the canvas prints "preceded"/"co-occurred" and no causal verb', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({
    candidates: [
      candidateFixture(),
      candidateFixture({ id: 43, relation: 'co-occurred', at: '2026-05-15', possibleLagDays: [0, 5] }),
    ],
    candidatesConsidered: 11,
  });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });

  assert.match(html, /preceded/);
  assert.match(html, /co-occurred/);
  for (const verb of CAUSAL_VERBS) {
    assert.doesNotMatch(html.toLowerCase(), new RegExp(verb),
      `causal verb "${verb}" reached the canvas`);
  }
  assert.match(html, /is a claim about cause/i,
    'the disclaimer is stated positively so the word "caused" never appears at all');
});

test('a lag is always a RANGE on the canvas — never a single number', async () => {
  const { renderTimingBody, lagPhrase } = await imp('families/timing.js');
  assert.equal(lagPhrase([1, 9]), '1–9 days later');
  assert.equal(lagPhrase([3, 3]), '3 days later', 'a genuinely known single day is allowed to say so');
  assert.equal(lagPhrase([1, 1]), '1 day later');
  assert.equal(lagPhrase(null), 'lag unknown');

  const rise = riseFixture({ candidates: [candidateFixture()], candidatesConsidered: 5 });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.match(html, /1–9 days later/);
});

test('the rise is stated as a WINDOW, never as a day', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({ candidates: [candidateFixture()], candidatesConsidered: 5 });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.match(html, /somewhere between/i);
  assert.match(html, /May 12/);
  assert.match(html, /May 20/);
  assert.match(html, /observed over/i, 'the observation duration is on the face');
});

// ── 3 · EVIDENCE IS VISIBLE, INCLUDING WHAT IS MISSING ──────────────────────

test('a candidate that lost a facet SAYS so, on the row', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({ candidates: [candidateFixture()], candidatesConsidered: 5 });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.match(html, /missing evidence lowered this: releaseRelatedness/);
  assert.match(html, /release link: none found/);
  assert.match(html, /1\.441× as often as chance/);
  assert.match(html, /closeness 0\.893/);
});

test('an unavailable recurrence prints its shortfall, not a fabricated rate', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const c = candidateFixture({
    evidence: {
      ...candidateFixture().evidence,
      recurrence: {
        rate: null, hits: null, comparableEvents: 3, expectedRate: null, lift: null,
        windowDays: 14, required: 5, unavailable: 'too-few-comparable-events',
      },
      missingFacets: ['recurrence', 'releaseRelatedness'],
    },
  });
  const rise = riseFixture({ candidates: [c], candidatesConsidered: 5 });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.match(html, /recurrence n\/a \(3 comparable\)/);
});

test('an import is drawn as measurement context and labelled as never-ranked', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({
    candidates: [candidateFixture()],
    candidatesConsidered: 5,
    measurementContext: [{
      kind: 'import', id: 'i1', title: 'spotify import · export.csv',
      service: 'spotify', rowCount: 42, at: '2026-05-17T09:00:00.000Z',
      causalEligible: false,
      why: 'An import is when DATA arrived, not when something happened.',
    }],
  });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.match(html, /measurement context · never ranked as a candidate/);
  assert.match(html, /when DATA arrived/);
});

test('borderline candidates are drawn in their own browsable lane', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({
    candidates: [candidateFixture()],
    borderline: [candidateFixture({ id: 99, title: 'Just under the bar', confidence: 0.21, confidenceTier: 'weak' })],
    candidatesConsidered: 12,
  });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.match(html, /just under the bar · 1 more, shown so you can judge/);
  assert.match(html, /Just under the bar/);
});

// ── 4 · REFUSAL STATES ──────────────────────────────────────────────────────

test('every typed refusal becomes a sentence that names what is missing', async () => {
  const { timingAnswer } = await imp('families/timing.js');

  const cases = {
    'no-metric-data': /No Spotify monthly listeners have been captured/,
    'insufficient-interval-history': /not been captured enough times/,
    'no-comparable-baseline-for-any-interval': /same-length neighbours/,
    'no-rise-cleared-this-sensitivity': /No rise in Spotify monthly listeners cleared this sensitivity/,
    'unknown-account': /No artist is selected/,
  };
  for (const [reason, re] of Object.entries(cases)) {
    const raw = readFixture([], { byProfile: null, unavailable: { reason } });
    const ans = timingAnswer(raw, P());
    assert.equal(ans.kind, 'unanswerable', `${reason} must refuse`);
    assert.match(ans.sentence, re, `${reason} → "${ans.sentence}"`);
    assert.ok(ans.why && ans.why.length > 30, `${reason} states WHY, it does not shrug`);
  }
});

test('N3: "no rise cleared" copy comes from refusalCopy, and the dead zero-rises guard is gone', async () => {
  const { timingAnswer } = await imp('families/timing.js');

  // The read model (drivers-read-model.js `runProfile`) NEVER returns an empty
  // `rises` array without also setting `unavailable: { reason:
  // 'no-rise-cleared-this-sensitivity' }` on that same slice — see its
  // `if (!detected.rises.length)` branch. So the ONLY reachable "no rise"
  // state is this one, and it must produce refusalCopy's sentence, never
  // throw, and never require a `topRise`.
  const raw = readFixture([], { byProfile: null, unavailable: { reason: 'no-rise-cleared-this-sensitivity' } });
  const ans = timingAnswer(raw, P());
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /No rise in Spotify monthly listeners cleared this sensitivity/);
  assert.match(ans.why, /Widening the sensitivity will show more candidates/);
  // The removed branch's body text must not appear — confirms the dead
  // `if (!v.rises.length)` guard (which quoted `intervalsExamined`) is gone,
  // not merely unreachable.
  assert.doesNotMatch(ans.why, /stood out from the others of its own length/);
});

test('an unread read is distinguished from an empty one', async () => {
  const { timingAnswer, renderTimingBody } = await imp('families/timing.js');
  const ans = timingAnswer({ unread: true, byMetric: {} }, P());
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /could not be read/);
  assert.match(ans.why, /unreadable read, not an empty one/);

  // And an absent route payload is a THIRD, earlier state.
  const absent = renderTimingBody({ families: {} }, { exploreParams: P() });
  assert.match(absent, /have not been read for this screen yet/);
});

test('a rise with no candidate above the bar refuses honestly rather than promoting one', async () => {
  const { timingAnswer } = await imp('families/timing.js');
  const rise = riseFixture({ candidates: [], borderline: [candidateFixture({ confidence: 0.2 })], candidatesConsidered: 9 });
  const ans = timingAnswer(readFixture([rise]), P());
  assert.equal(ans.kind, 'unanswerable');
  assert.match(ans.sentence, /has no candidate above this bar/);
  assert.match(ans.why, /9 events were.*enumerated/s);
  assert.match(ans.why, /The rise is real/);
});

// ── 5 · THE ANSWER REGISTER ─────────────────────────────────────────────────

test('the register headlines the RISE and counts candidates — never a confidence as a percent', async () => {
  const { timingAnswer } = await imp('families/timing.js');
  const rise = riseFixture({
    candidates: [candidateFixture(), candidateFixture({ id: 43 })],
    candidatesConsidered: 11,
  });
  const ans = timingAnswer(readFixture([rise]), P());
  assert.equal(ans.kind, 'value');
  assert.equal(ans.val, 2);
  assert.equal(ans.unit, 'candidates');
  assert.match(ans.sentence, /2 events preceded a rise of 866 listeners/);
  assert.match(ans.prov, /every lag below is a range/);
  assert.match(ans.prov, /None of this is a claim about cause/);
  for (const verb of CAUSAL_VERBS) {
    assert.doesNotMatch(`${ans.sentence} ${ans.prov}`.toLowerCase(), new RegExp(verb));
  }
  assert.doesNotMatch(ans.sentence, /%/, 'a confidence is not a percentage of anything');
});

// ── 6 · ESCAPING ────────────────────────────────────────────────────────────

test('ESCAPING: a hostile caption never reaches the canvas as markup', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({
    candidates: [candidateFixture({ title: XSS })],
    borderline: [candidateFixture({ id: 98, title: `borderline ${XSS}` })],
    measurementContext: [{
      kind: 'import', id: 'i1', title: XSS, service: XSS, rowCount: 1,
      at: '2026-05-17T09:00:00.000Z', causalEligible: false, why: XSS,
    }],
    candidatesConsidered: 3,
  });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.doesNotMatch(html, /<img/i, 'no tag is produced from the caption');
  assert.doesNotMatch(html, /<[^>]*\son[a-z]+\s*=/i,
    'the escaped text may CONTAIN the characters "onerror=", but never inside a tag');
  assert.match(html, /&lt;img src=x/, 'it lands as visible text, which is the point');
});

test('ESCAPING: a hostile release-relatedness basis is escaped inside the evidence line', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const c = candidateFixture({
    evidence: {
      ...candidateFixture().evidence,
      releaseRelatedness: { releaseId: 'r1', releaseTitle: XSS, basis: XSS, confidence: XSS },
      missingFacets: [],
    },
  });
  const rise = riseFixture({ candidates: [c], candidatesConsidered: 1 });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.doesNotMatch(html, /<img/i);
  // attribute VALUES (the escaped ⓘ text) are inert; only a real attribute counts
  assert.doesNotMatch(html.replace(/="[^"]*"/g, '=""'), /<[^>]*\son[a-z]+\s*=/i);
});

test('no inline on* handler is emitted anywhere in the body', async () => {
  const { renderTimingBody } = await imp('families/timing.js');
  const rise = riseFixture({ candidates: [candidateFixture()], candidatesConsidered: 3 });
  const html = renderTimingBody({ families: { timing: readFixture([rise]) } }, { exploreParams: P() });
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'interactions are delegated data-action only');
  assert.match(html, /data-action="pop"/, 'the ⓘ triggers are delegated');
});

// ── 7 · BACK-COMPAT ─────────────────────────────────────────────────────────

test('a saved investigation carrying the OLD {lag, src} params degrades instead of breaking', async () => {
  const { renderTimingBody, timingVM } = await imp('families/timing.js');
  const rise = riseFixture({ candidates: [candidateFixture()], candidatesConsidered: 3 });
  const raw = readFixture([rise]);
  const stale = { timing: { lag: '7', src: 'top' } };

  const vm = timingVM(raw, stale);
  assert.equal(vm.metric, 'listeners', 'an unreadable chip falls through to the default');
  assert.equal(vm.sens, 'balanced');
  assert.doesNotThrow(() => renderTimingBody({ families: { timing: raw } }, { exploreParams: stale }));
});

test('investigationAnswer still dispatches the family through answer.js', async () => {
  const { investigationAnswer } = await imp('answer.js');
  const rise = riseFixture({ candidates: [candidateFixture()], candidatesConsidered: 3 });
  const ans = investigationAnswer('timing', readFixture([rise]), P());
  assert.equal(ans.kind, 'value');
  assert.match(ans.sentence, /preceded a rise/);
});

// ── 8 · THE EVIDENCE RAIL ───────────────────────────────────────────────────

test('the evidence rail states the scope, the exclusions, and the calculation', async () => {
  await imp('index.js');             // self-registers every family + rail
  const { registeredBodies, renderExploreView } = await imp('view.js');
  assert.ok(registeredBodies().evidence.includes('timing'),
    'the rail registers under the family id');
  const rise = riseFixture({
    candidates: [candidateFixture()],
    borderline: [candidateFixture({ id: 97, confidence: 0.2 })],
    measurementContext: [{
      kind: 'import', id: 'i1', title: 'spotify import', service: 'spotify',
      rowCount: 1, at: '2026-05-17T09:00:00.000Z', causalEligible: false, why: 'context',
    }],
    candidatesConsidered: 12,
  });
  // The rail is only reachable through the route render, which is the honest
  // way to exercise it anyway — it must survive the same ctx the screen passes.
  const html = renderExploreView({ families: { timing: readFixture([rise]) } }, {
    exploreSeg: 'investigations',
    exploreFamily: 'timing',
    exploreParams: P(),
    exploreEv: {},
    // 2026-09-24 optimize-16 (U17): the seat opens on the Ask landing; the
    // rail (now the answer's ⓘ method disclosure) renders on the ANSWER view.
    exploreAsk: { view: 'answer', family: 'timing' },
  }) || '';
  assert.match(html, /No causal claim/);
  assert.match(html, /PRECEDED or CO-OCCURRED/);
  assert.match(html, /every lag is a range/);
  assert.match(html, /never ranked/);
  assert.match(html, /listed separately rather than dropped/);


  // The calculation prose lives behind the rail's ⓘ (owner ruling 2026-08-20
  // item 5 moved it off the rail face), so it is read through the popover
  // resolver rather than off the rendered rail.
  const { popContent } = await imp('../../components/popover-content.js');
  const { evPopKey } = await imp('evidence.js');
  const calc = popContent(evPopKey('calc', 'timing')) || '';
  assert.match(calc, /Evidence that could not be computed scores zero/);
  assert.match(calc, /other capture intervals of similar length/);
});
