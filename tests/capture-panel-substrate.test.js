'use strict';
// 2026-09-30 1.6 W3 (B8 "Type and labels"): panel words are sentence case
// (Partial, Needed, Required, Yes, Resume…) — no ALL CAPS; the pins below
// were updated deliberately. Acronym badges (API, WS) stay as typed.

// PORT unit CAP-SUBSTRATE — the capture panel's Signal substrate.
//
// Scope pinned here: the token/font layer (A339/A340/A357 + director ruling
// FR-P1), panel chrome and the live breadcrumb (A350/A338), the completeness
// arc and the two-claims tiles (A351/A332/A334), the five-state role-row system
// (A353/A330/A344), the blocked shelf (A333), the :empty sentinel (A336), the
// counts chips (A345), the designed boot state (A341), the pinned foot (A342),
// the restyled pause gate (A346), the quiet diagnostic control (A343), removal
// of the dead legacy branches (A349) and the CSP constraints (A358).
//
// panel.js is a plain renderer script and must contain no CommonJS export
// marker (tests/renderer-social-xss.test.js forbids one in every
// renderer/social file). So the suite evaluates the real source in a node:vm
// context — with no `document`, so the bootstrap is skipped — and an epilogue
// captures the PURE view-model + markup builders. What is tested is the
// shipped file, byte for byte.
// No DOM, no Electron, no capture session, no collection of any kind.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const PANEL_DIR = path.join(ROOT, 'renderer', 'social', 'capture-panel');
const PANEL_JS_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.js'), 'utf8');

// Evaluate the shipped source with no DOM. The epilogue lives in the same
// script scope, so it can capture the file's lexically-scoped helpers without
// the file itself carrying any export marker.
const SANDBOX = vm.createContext({ URL, console });
vm.runInContext(`${PANEL_JS_SRC}
;globalThis.__panel = {
  escapeHtml, labelSuffix, cleanLabel, countParts, stateClass, hasMeter,
  coveragePct, crumbOf, importLabel, lightnessOf, renderRow, renderHead,
  renderProgress, renderClaims, renderPause, renderCounts, renderFoot,
  renderSkeleton, renderBoot, STATE_LABEL,
};`, SANDBOX, { filename: 'panel.js' });
const P = SANDBOX.__panel;
const PANEL_CSS_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.css'), 'utf8');
const PANEL_HTML_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.html'), 'utf8');

// ── Fixtures: DTO shapes the real capture-session getStatus() emits ──────────

function step(over) {
  return Object.assign({
    role: 'r', label: 'Role', required: true, done: false, hint: 'Go here',
    state: 'missing', observed: null, expected: null, source: null, blocked: null,
    unknownDenominator: false, coverageFraction: 0,
    satisfy: { kind: 'presence', parts: null, denominatorFrom: null },
  }, over);
}

// The main process appends the coverage suffix to `label`; the fixtures carry
// it exactly as the DTO does so the strip logic is exercised for real.
function withSuffix(s) {
  const out = Object.assign({}, s);
  if (s.expected != null && s.observed != null) out.label = `${s.label} — ${s.observed} of ${s.expected}`;
  else if (s.observed != null && s.done) {
    out.label = s.unknownDenominator
      ? `${s.label} — ${s.observed} read (total unknown)`
      : `${s.label} — ${s.observed} row${s.observed !== 1 ? 's' : ''} read`;
  } else if (s.unknownDenominator) out.label = `${s.label} — total unknown`;
  return out;
}

const PARTIAL_CITIES = withSuffix(step({
  role: 'top-cities', label: 'Audience · city geography', done: true, state: 'partial',
  hint: 'Open the Audience tab',
  observed: 25, expected: 100, source: 'api', coverageFraction: 0.25,
  satisfy: { kind: 'denominator', parts: null, denominatorFrom: 'header' },
}));

const GROOVER_FEED = withSuffix(step({
  role: 'responseFeed', label: 'All responses', done: true, state: 'partial',
  observed: 3, expected: 73, source: 'api', coverageFraction: 3 / 73,
  satisfy: { kind: 'denominator', parts: null, denominatorFrom: 'header' },
}));

const BLOCKED_ROLE = step({
  role: 'source-of-streams', label: 'Where streams came from', required: false,
  state: 'blocked', blocked: 'Census proved no endpoint serves this on Spotify for Artists.',
  source: null,
});

const WINDOWS_ROLE = step({
  role: 'kpi-windows', label: 'Headline stats', done: true, state: 'partial',
  observed: 2, expected: 5, coverageFraction: 0.4, source: 'ws',
  satisfy: { kind: 'windows', parts: ['l28', 'l90', 'l365', 'quarter', 'ytd'], denominatorFrom: null },
});

const SATISFIED_ROLE = step({
  role: 'gender', label: 'Audience · gender', done: true, state: 'satisfied',
  source: 'api', coverageFraction: 1, hint: null,
});

const EMPTY_REQUIRED = step({
  role: 'age', label: 'Audience · age', done: 'empty', state: 'partial',
  source: 'api', coverageFraction: 0,
});

const EMPTY_OPTIONAL = step({
  role: 'tourDates', label: 'Tour dates', required: false, done: 'empty',
  state: 'satisfied', source: 'api', coverageFraction: 1, hint: null,
});

function status(over) {
  return Object.assign({
    runId: 'run-1', accountId: 'acct-1', platform: 'spotify',
    platformLabel: 'Spotify for Artists', kind: 'streaming', state: 'capturing',
    startedAt: '2026-08-18T09:00:00.000Z', updatedAt: '2026-08-18T09:41:00.000Z',
    percent: 41, stepsDone: 7, stepsTotal: 17,
    nonBlockedTotal: 17, listedTotal: 19, blockedTotal: 2,
    canImport: true, complete: false,
    completeness: { percent: 71, requiredTotal: 6, requiredSatisfied: 4, requiredPartial: 2 },
    degraded: { is: false, reasons: [], detail: {} },
    partialSteps: [], blockedSteps: [],
    steps: [PARTIAL_CITIES, SATISFIED_ROLE, WINDOWS_ROLE, EMPTY_REQUIRED, BLOCKED_ROLE],
    instruction: 'Open the Audience tab',
    counts: {
      responses: 22, domReads: 0, shaperErrors: 2, wsFrames: 140,
      wsFrameErrors: 0, wsUnclassified: 3, bandNameKnown: null,
    },
    importResult: null, importing: false,
    paused: false, pauseReason: null, targetArtist: null, mismatchArtist: null,
    pageToken: 'https://artists.spotify.com/c/artist/abc/audience',
    diag: false, diagShots: 0,
    creds: { saved: false, offerPending: false, autofillReady: false, onLoginPage: false },
  }, over);
}

// ── A330 · a partially-captured role NEVER reads as captured ────────────────

test('A330: partial role gets the half-ring mark, not a tick, and says PARTIAL', () => {
  const html = P.renderRow(PARTIAL_CITIES, 0);
  assert.match(html, /class="grow s-partial"/, 'row carries the partial state class');
  assert.doesNotMatch(html, /<svg/, 'partial rows never render the tick glyph');
  assert.match(html, /<div class="gstate">Partial<\/div>/, 'right column reads Partial');
  assert.doesNotMatch(html, /s-satisfied|Captured/, 'nothing in a partial row claims capture');
});

test('A330: the count is its own element with a muted "of", not a label suffix', () => {
  const html = P.renderRow(PARTIAL_CITIES, 0);
  assert.match(html, /<div class="gcount">25 <span class="of">of 100<\/span><\/div>/);
  assert.match(html, /<div class="glab">Audience · city geography</, 'label is clean of the DTO suffix');
  assert.equal(P.cleanLabel(PARTIAL_CITIES), 'Audience · city geography');
});

test('A330: Groover 3-of-73 — the named case the redesign exists to retire', () => {
  const html = P.renderRow(GROOVER_FEED, 0);
  assert.match(html, /class="grow s-partial"/);
  assert.match(html, /3 <span class="of">of 73<\/span>/);
  assert.doesNotMatch(html, /Captured/);
  // and its meter reflects the real coverage, not a rounded-up 100
  assert.match(html, /class="meter" data-cov="4"/);
});

test('A330: the meter reads coverageFraction and only turns green at 100%', () => {
  assert.match(P.renderRow(PARTIAL_CITIES, 0), /class="meter" data-cov="25"/);
  const full = withSuffix(step({
    role: 'x', label: 'X', done: true, state: 'satisfied', observed: 10, expected: 10,
    coverageFraction: 1, source: 'api',
  }));
  assert.match(P.renderRow(full, 0), /class="meter full" data-cov="100"/);
});

test('A330/A353: an unknown denominator is striped and never faked to a number', () => {
  const unknown = withSuffix(step({
    role: 'detailRows', label: 'Response detail', done: true, state: 'partial',
    observed: 61, expected: null, unknownDenominator: true, coverageFraction: 0, source: 'dom',
  }));
  const html = P.renderRow(unknown, 0);
  assert.match(html, /<div class="meter unknown"><\/div>/, 'striped meter, no width');
  assert.match(html, /61 <span class="of">read · total unknown<\/span>/);
  assert.doesNotMatch(html, /data-cov/, 'no coverage percentage is invented');
});

// ── A353 · the five-state row system ────────────────────────────────────────

test('A353: every DTO state maps to its own row class and state word', () => {
  const cases = [
    [step({ state: 'missing' }), 's-missing', 'Needed'],
    [PARTIAL_CITIES, 's-partial', 'Partial'],
    [SATISFIED_ROLE, 's-satisfied', 'Captured'],
    [BLOCKED_ROLE, 's-blocked', 'Blocked'],
    [step({ state: 'capturing' }), 's-capturing', 'Capturing'],
  ];
  for (const [s, cls, word] of cases) {
    const html = P.renderRow(s, 0);
    assert.match(html, new RegExp(`class="grow ${cls}`), `${cls} class`);
    assert.match(html, new RegExp(`<div class="gstate">${word}</div>`), `${word} readout`);
  }
  assert.equal(Object.keys(P.STATE_LABEL).length, 5, 'five states, no fewer');
});

test('A353: only the satisfied mark carries the tick; capturing gets the live dot', () => {
  assert.match(P.renderRow(SATISFIED_ROLE, 0), /<span class="gb"><svg[^>]*><path class="tick"/);
  assert.match(P.renderRow(step({ state: 'capturing' }), 0), /<span class="gb"><i><\/i><\/span>/);
  assert.match(P.renderRow(step({ state: 'missing' }), 0), /<span class="gb"><\/span>/);
  assert.match(P.renderRow(BLOCKED_ROLE, 0), /<span class="gb"><\/span>/);
});

test('A353: provenance badge is tinted per lane and falls back safely', () => {
  assert.match(P.renderRow(SATISFIED_ROLE, 0), /<span class="src api">API<\/span>/);
  assert.match(P.renderRow(WINDOWS_ROLE, 0), /<span class="src ws">WS<\/span>/);
  const odd = step({ source: 'weird-lane' });
  assert.match(P.renderRow(odd, 0), /<span class="src">weird-lane<\/span>/, 'unknown lane still prints, untinted');
  assert.doesNotMatch(P.renderRow(step({ source: null }), 0), /class="src/, 'no badge invented when source is null');
});

test('A353: part chips print the role\'s declared window vocabulary', () => {
  const html = P.renderRow(WINDOWS_ROLE, 0);
  for (const p of ['l28', 'l90', 'l365', 'quarter', 'ytd']) {
    assert.match(html, new RegExp(`<span class="part">${p}</span>`), `${p} chip`);
  }
  assert.match(html, /2 <span class="of">of 5<\/span>/, 'the count says how many landed');
});

test('L2: no chip is marked .got — the DTO says HOW MANY landed, not WHICH', () => {
  const html = P.renderRow(WINDOWS_ROLE, 0);
  assert.doesNotMatch(html, /class="part got"/, 'marking the first N would assert specific windows arrived');
  assert.match(html, /Which of these landed is not reported by the run/, 'and the row says so');
});

test('A344: tags render INLINE inside the label, never as a floated column', () => {
  const html = P.renderRow(PARTIAL_CITIES, 0);
  const lab = /<div class="glab">(.*?)<\/div>/.exec(html)[1];
  assert.match(lab, /<span class="tag req">Required<\/span>/, 'tag lives inside the label element');
  assert.match(lab, /<span class="src api">API<\/span>/, 'so does the provenance badge');
  const optional = P.renderRow(step({ required: false }), 0);
  assert.match(optional, /<div class="glab">Role<span class="tag opt">Optional<\/span>/);
  // the right-hand column holds the state readout and nothing else
  assert.match(html, /<div class="gstate">Partial<\/div><\/div>$/);
});

// ── A336 · the :empty sentinel is not "captured" ────────────────────────────

test('A336: an :empty sentinel row explains itself instead of showing a faded tick', () => {
  const req = P.renderRow(EMPTY_REQUIRED, 0);
  assert.match(req, /:empty sentinel\), so nothing was invented to fill it/);
  assert.match(req, /class="grow s-partial"/, 'a REQUIRED empty is partial, never satisfied');
  assert.doesNotMatch(req, /<svg/, 'and it never shows a tick');

  const opt = P.renderRow(EMPTY_OPTIONAL, 0);
  assert.match(opt, /:empty sentinel/, 'the optional case still says why it is checked off');
  assert.match(opt, /class="grow s-satisfied/);
});

test('A349: the legacy tri-state branch is gone — done:"empty" is not a class', () => {
  assert.doesNotMatch(PANEL_JS_SRC, /done === 'empty' \? ' partial'/, 'no legacy tri-state class mapping');
  assert.doesNotMatch(PANEL_JS_SRC, /cp-step|cp-progress|cp-instruction|cp-creds/, 'no old cp-* row grammar left');
  assert.doesNotMatch(PANEL_CSS_SRC, /\.cp-step|\.cp-instruction/, 'and none of its CSS either');
  // A DTO with no `state` field at all must not silently satisfy itself.
  assert.equal(P.stateClass({ done: 'empty' }), 'missing');
  assert.equal(P.stateClass({ done: true }), 'satisfied');
});

// ── A333 · the blocked shelf ────────────────────────────────────────────────

test('A333: blocked roles go to their own shelf with the census reason', () => {
  const html = P.renderSkeleton(status());
  assert.match(html, /<div id="gblock">/, 'the shelf exists');
  assert.match(html, /excluded from completeness/);
  assert.match(html, /Census proved no endpoint serves this on Spotify for Artists\./, 'the reason is printed');
  assert.match(html, /<span class="tag blk">Blocked<\/span>/);
  // and it is NOT sitting in the main checklist as an ordinary optional row
  // 2026-09-24 optimize-16 U13b: the checklist is the walkthrough (#gsteps).
  const checklist = html.slice(html.indexOf('id="gsteps"'), html.indexOf('id="gblock"'));
  assert.ok(html.indexOf('id="gsteps"') > -1);
  assert.doesNotMatch(checklist, /source-of-streams/, 'blocked role is not in the checklist section');
});

test('A333: a blocked row shows no count, no meter and no chips', () => {
  const html = P.renderRow(BLOCKED_ROLE, 0);
  assert.doesNotMatch(html, /class="gcount"/);
  assert.doesNotMatch(html, /class="meter/);
  assert.match(html, /class="gwhy">Census proved no endpoint/, 'the reason is an honesty line');
});

test('A333: with no blocked roles the shelf is absent, not an empty box', () => {
  const html = P.renderSkeleton(status({ steps: [SATISFIED_ROLE], blockedTotal: 0 }));
  assert.doesNotMatch(html, /id="gblock"/);
});

// ── A332 / A351 · the arc reads completeness, never the legacy percent ──────

test('A332/A351: the arc reads completeness.percent and labels the legacy value', () => {
  const html = P.renderProgress(status());
  assert.match(html, /data-ref="arcpct">71%</, 'the headline is completeness.percent');
  assert.match(html, /legacy percent field: 41% — not what this arc reads/, 'the legacy number is labelled, not headlined');
  assert.match(html, /4 of 6<\/b>? ?required roles|4 of 6 required roles/);
  assert.match(html, /2 partial · 2 blocked · as of/, 'partial and blocked counts are stated');
});

test('A351: "as of HH:MM" comes from updatedAt, not a render-time clock', () => {
  const iso = '2026-08-18T09:41:00.000Z';
  const d = new Date(iso);
  const expected = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  assert.match(P.renderProgress(status({ updatedAt: iso })), new RegExp(`as of ${expected}`));
  // twice in a row, same stamp — no Date.now() anywhere in the render path
  assert.doesNotMatch(PANEL_JS_SRC, /Date\.now\(\)/);
});

test('A351: the arc is a typed absence when completeness is not reported', () => {
  const html = P.renderProgress(status({ completeness: null }));
  assert.match(html, /data-ref="arcpct">—</, 'never a fabricated 0%');
  assert.match(html, /not reported/);
  assert.match(html, /class="arc-fg absent"/);
});

test('A351: the complete ceremony class is bound to `complete`, not canImport', () => {
  assert.doesNotMatch(P.renderProgress(status({ canImport: true, complete: false })), /id="gprog" class="complete"/);
  assert.match(
    P.renderProgress(status({ complete: true, completeness: { percent: 100, requiredTotal: 6, requiredSatisfied: 6, requiredPartial: 0 } })),
    /id="gprog" class="complete"/,
  );
});

// ── A334 / A335 · permission vs claim ───────────────────────────────────────

test('A334: canImport and complete render as two separate, labelled tiles', () => {
  const html = P.renderClaims(status({ canImport: true, complete: false }));
  assert.match(html, /<div class="claim yes"><div class="ck2">canImport<\/div><div class="cv">Yes<\/div>/);
  assert.match(html, /Permission: there is enough here to write something\./);
  assert.match(html, /<div class="claim no"><div class="ck2">complete<\/div><div class="cv">No<\/div>/);
  assert.match(html, /Claim: everything asked for actually arrived\./);
});

test('A335: canImport is never dressed up as completion anywhere in the panel', () => {
  const html = P.renderSkeleton(status({ canImport: true, complete: false }));
  assert.doesNotMatch(html, /All required data captured/, 'the dishonest instruction-bar string is gone');
  assert.doesNotMatch(html, /class="cp-instruction/, 'the roaming instruction bar is gone');
  assert.doesNotMatch(PANEL_JS_SRC, /All required data captured/);
  // directions now live on the row they belong to
  assert.match(html, /<div class="gdir">Open the Audience tab<\/div>/);
});

// ── A350 · chrome, breadcrumb, guidance switch ──────────────────────────────

test('A350: the header carries identity in the display face and the host kicker', () => {
  const html = P.renderHead(status());
  assert.match(html, /<span class="gtitle">Spotify for Artists<\/span>/);
  assert.match(html, /<span class="kicker">artists\.spotify\.com<\/span>/);
});

test('A338/A350: the breadcrumb is derived from the sanitized pageToken', () => {
  // JSON-compared: the objects are built inside the vm context, so their
  // prototype is not this realm's Object.prototype.
  const crumb = (token) => JSON.stringify(P.crumbOf({ pageToken: token }));
  assert.equal(crumb('https://artists.spotify.com/c/artist/abc/audience'),
    JSON.stringify({ host: 'artists.spotify.com', crumb: 'c ▸ artist ▸ abc ▸ audience' }));
  assert.equal(crumb('https://artists.spotify.com/'),
    JSON.stringify({ host: 'artists.spotify.com', crumb: 'home' }));
  assert.equal(crumb(null), JSON.stringify({ host: null, crumb: null }));
  assert.equal(crumb('not a url'), JSON.stringify({ host: null, crumb: null }));
});

test('A338: no pageToken renders a typed absence, never a guessed location', () => {
  const html = P.renderHead(status({ pageToken: null }));
  assert.match(html, /<div class="gcrumb absent"><span class="cdot"><\/span><b>page not reported<\/b><\/div>/);
});

// 2026-09-24 optimize-16 U13b: the guidance switch (A350) and its "at a glance"
// mode are retired — the walkthrough shows directions for the current step
// only, so there is nothing left to collapse. What the old glance test
// protected still holds and is pinned here: a role row keeps every claim, and
// the blocked reason / :empty sentinel are always rendered.
test('U13b: the header has no guidance switch; role rows keep every claim and their directions', () => {
  assert.doesNotMatch(P.renderHead(status()), /data-action="guidance"|role="switch"/);
  assert.doesNotMatch(PANEL_JS_SRC, /capture-panel:guidance|GUIDANCE_KEY/);
  const row = P.renderRow(PARTIAL_CITIES, 0);
  for (const frag of ['class="gb"', 'class="glab"', 'class="tag req"', 'class="src api"',
    'class="gcount"', 'class="meter"', 'Observed is not the same as complete',
    '<div class="gdir">Open the Audience tab</div>']) {
    assert.ok(row.includes(frag), `row keeps ${frag}`);
  }
  assert.match(P.renderRow(EMPTY_REQUIRED, 0), /:empty sentinel/);
  assert.match(P.renderRow(BLOCKED_ROLE, 0), /Census proved no endpoint/);
});

// ── A345 · quality counters ─────────────────────────────────────────────────

test('A345: the counts chip row carries the quality trio with warn tinting', () => {
  const html = P.renderCounts(status());
  assert.match(html, /<span class="cchip">roles 1\/19<\/span>/, 'satisfied over the LISTED denominator (A332)');
  assert.match(html, /<span class="cchip">ws frames 140<\/span>/);
  assert.match(html, /<span class="cchip warn">unclassified 3<\/span>/);
  assert.match(html, /<span class="cchip warn">parse errors 2<\/span>/);
  assert.match(html, /<span class="cchip">responses 22<\/span>/);
});

test('A345: zero counters are omitted rather than printed as reassuring zeroes', () => {
  const html = P.renderCounts(status({
    counts: { responses: 4, shaperErrors: 0, wsFrames: 0, wsUnclassified: 0, wsFrameErrors: 0 },
  }));
  assert.doesNotMatch(html, /parse errors|unclassified|ws frames/);
  assert.match(html, /responses 4/);
});

test('A345: pitching runs show page reads; streaming runs do not', () => {
  assert.match(P.renderCounts(status({ kind: 'pitching', counts: { responses: 5, domReads: 31 } })), /page reads 31/);
  assert.doesNotMatch(P.renderCounts(status({ counts: { responses: 5, domReads: 31 } })), /page reads/);
});

// ── A342 · the foot is pinned, the checklist is the scroller ────────────────

test('A342: the import CTA sits OUTSIDE the scroll region', () => {
  const html = P.renderSkeleton(status());
  const scrollStart = html.indexOf('<div id="gscroll">');
  const footStart = html.indexOf('<div id="gfoot">');
  assert.ok(scrollStart > -1 && footStart > scrollStart, 'foot follows the scroller');
  assert.ok(html.indexOf('data-action="import"') > footStart, 'the CTA is inside the pinned foot');
  assert.match(PANEL_CSS_SRC, /#gscroll \{ flex: 1; min-height: 0; overflow-y: auto;/);
  assert.match(PANEL_CSS_SRC, /#gfoot \{ flex: none;/);
});

test('A342: only the header and the foot are pinned — arc, claims and rows scroll', () => {
  const html = P.renderSkeleton(status());
  const scrollStart = html.indexOf('<div id="gscroll">');
  const footStart = html.indexOf('<div id="gfoot">');
  assert.ok(html.indexOf('id="ghead"') < scrollStart, 'the header is pinned above');
  // Pinning the arc + claims too would eat the whole rail at the window's
  // minimum height and leave the checklist with zero visible rows.
  // 2026-09-24 optimize-16 U13b: the checklist is the walkthrough (#gsteps);
  // the arc and claims moved under Run details — still inside the scroller.
  for (const id of ['id="gprog"', 'class="claims"', 'id="gsteps"', 'id="gblock"']) {
    const at = html.indexOf(id);
    assert.ok(at > scrollStart && at < footStart, `${id} scrolls with the checklist`);
  }
});

// ── A341 · the designed boot state ──────────────────────────────────────────

test('A341: the boot rail is designed, structured and reachable in production', () => {
  const boot = P.renderBoot();
  assert.match(boot, /id="ghead"/);
  assert.match(boot, /id="gscroll"/);
  assert.match(boot, /id="gfoot"/);
  assert.match(boot, /class="gskel"/, 'the checklist is skeletonised, not blank');
  // 2026-09-24 optimize-16 U13b: the arc and claim tiles are Run-details
  // diagnostics now, so the boot rail no longer pre-draws them; it never shows
  // a NO/NOT YET before the session reports, and the button reads as nothing
  // to import rather than a verdict.
  assert.doesNotMatch(boot, /Not yet|>No</);
  assert.match(boot, /<button class="fbtn" disabled>Nothing to import yet<\/button>/);
  assert.match(boot, /Waiting for the capture session/);
  assert.doesNotMatch(boot, /Connecting…/, 'the raw top-aligned string is gone');
  // the same state is the FIRST PAINT in the document itself, so it is not
  // reachable only through a JS path that production never takes
  assert.match(PANEL_HTML_SRC, /class="gskel"/);
  assert.match(PANEL_HTML_SRC, /id="gfoot"/);
  assert.doesNotMatch(PANEL_HTML_SRC, /panel-loading/);
});

// ── A346 · the pause gate ───────────────────────────────────────────────────

test('A346: the pause gate uses stroked icons, not typographic glyphs', () => {
  const paused = P.renderPause(status({ paused: true, pauseReason: 'confirm', targetArtist: 'Delia' }));
  assert.match(paused, /<span class="amark"><svg/, 'a drawn mark');
  assert.doesNotMatch(paused, /&#9888;|&#9646;|⚠|▮/, 'no glyph characters');
  assert.match(paused, /class="galert"/);
  assert.match(paused, /No network or page data is accumulated while paused\./);
  assert.match(paused, /data-action="resume"/);
});

test('A346: the mismatch alert keeps its action inside the alert\'s own hue family', () => {
  const html = P.renderPause(status({
    paused: true, pauseReason: 'mismatch', targetArtist: 'Delia', mismatchArtist: 'Someone Else',
  }));
  assert.match(html, /class="galert mismatch"/);
  assert.match(html, /Someone Else/);
  assert.match(html, /<button class="abtn" data-action="resume">Resume<\/button>/, 'no amethyst primary inside a red alert');
  // 2026-09-24 optimize-16 (item 70): --red is the app's --bad now.
  assert.match(PANEL_CSS_SRC, /\.galert\.mismatch \.abtn \{ border-color: var\(--bad\); color: var\(--bad\); \}/);
});

test('A346: no pause state renders no alert at all', () => {
  assert.equal(P.renderPause(status()), '');
});

// ── A343 · the diagnostic control ───────────────────────────────────────────

test('A343: the diagnostic control is quiet, emoji-free and below the checklist', () => {
  const html = P.renderSkeleton(status({ diag: true, diagShots: 3 }));
  assert.match(html, /<button class="cbtn" data-action="screenshot">Save this view \(3 saved\)<\/button>/);
  assert.doesNotMatch(html, /📸/, 'house style has no emoji in UI');
  assert.ok(html.indexOf('data-action="screenshot"') > html.indexOf('id="ghere"'), 'it sits below the checklist');
  assert.ok(html.indexOf('data-action="screenshot"') < html.indexOf('id="gfoot"'), 'and never in the primary CTA slot');
  assert.doesNotMatch(P.renderSkeleton(status()), /data-action="screenshot"/, 'absent unless CAPTURE_DIAG is on');
});

// ── Footer state machine + every existing action hook ───────────────────────

// 2026-09-24 optimize-16 U13b: button labels are sentence case (plain voice).
test('the footer button label follows canImport / importing / imported', () => {
  assert.equal(P.importLabel(status({ canImport: false })), 'Nothing to import yet');
  assert.equal(P.importLabel(status({ canImport: true })), 'Finish & import');
  assert.equal(P.importLabel(status({ importing: true })), 'Importing…');
  assert.equal(P.importLabel(status({ state: 'imported' })), 'Import again');
});

test('the post-import "Close window" CTA is preserved', () => {
  const html = P.renderFoot(status({
    state: 'imported', importResult: { ok: true, imported: 7, updated: 0, skipped: 1 },
  }));
  // 2026-09-24 optimize-16 U13b: sentence-case labels.
  assert.match(html, /<button class="fbtn" data-action="close-panel">Close window<\/button>/);
  assert.match(html, /data-action="import"[^>]*>Import again</);
  assert.match(html, /Done — 7 rows imported \(1 unchanged\)\./);
});

test('a blocked import surfaces its reason and keeps import live', () => {
  const html = P.renderFoot(status({ importResult: { ok: false, error: 'Band name not verified.' } }));
  assert.match(html, /class="gresult error" role="alert">Band name not verified\./);
  assert.match(html, /data-action="import"/);
});

test('every bridge action hook survives the port', () => {
  for (const a of ['import', 'screenshot', 'close-panel', 'autofill', 'creds-save',
    'creds-dismiss', 'creds-forget', 'resume']) {
    assert.match(PANEL_JS_SRC, new RegExp(`action === '${a}'`), `${a} handler`);
    assert.match(PANEL_JS_SRC, new RegExp(`data-action="${a}"`), `${a} affordance`);
  }
  for (const call of ['importNow', 'screenshot', 'closePanel', 'autofill', 'credsSave',
    'credsDismiss', 'credsForget', 'resume']) {
    assert.match(PANEL_JS_SRC, new RegExp(`capturePanel\\.${call}\\(\\)`), `${call} bridge call`);
  }
});

test('the credential assist card keeps all three of its states', () => {
  const offer = P.renderSkeleton(status({ creds: { offerPending: true } }));
  assert.match(offer, /Remember email &amp; password for this Mac\?/);
  assert.match(offer, /data-action="creds-save"/);
  assert.match(offer, /data-action="creds-dismiss"/);

  const saved = P.renderSkeleton(status({ creds: { saved: true, username: 'a@b.co', autofillReady: true } }));
  assert.match(saved, /a@b\.co/);
  assert.match(saved, /data-action="autofill"(?!.*disabled)/);
  assert.match(saved, /data-action="creds-forget"/);

  const notReady = P.renderSkeleton(status({ creds: { saved: true, username: 'a@b.co', autofillReady: false } }));
  assert.match(notReady, /data-action="autofill" disabled/);

  assert.doesNotMatch(P.renderSkeleton(status()), /data-action="creds-save"|data-action="autofill"/);
});

// ── A358 · CSP constraints are law ──────────────────────────────────────────

test('A358: no rendered markup carries an inline style attribute', () => {
  const surfaces = [
    P.renderSkeleton(status()),
    P.renderSkeleton(status({ diag: true, paused: true, pauseReason: 'mismatch', creds: { offerPending: true } })),
    P.renderSkeleton(status({ completeness: null, steps: [], pageToken: null })),
    P.renderBoot(),
    P.renderRow(WINDOWS_ROLE, 3),
  ];
  for (const html of surfaces) {
    assert.doesNotMatch(html, /\sstyle="/, 'inline style attributes are blocked by the panel CSP');
    assert.doesNotMatch(html, /<style/, 'injected <style> elements are blocked too');
    assert.doesNotMatch(html, /\son[a-z]+="/, 'no inline event handlers');
  }
});

test('A358: geometry is applied through CSSOM after insert, never through markup', () => {
  assert.match(PANEL_JS_SRC, /row\.style\.setProperty\('--i'/, 'stagger index via CSSOM');
  assert.match(PANEL_JS_SRC, /fill\.style\.width = `\$\{meter\.getAttribute\('data-cov'\)\}%`/, 'meter width via CSSOM');
  assert.match(PANEL_JS_SRC, /requestAnimationFrame\(\(\) => \{ arc\.setAttribute\('stroke-dashoffset'/, 'arc animates from its previous offset');
});

test('A358: the panel performs no network access of any kind', () => {
  assert.doesNotMatch(PANEL_JS_SRC, /\bfetch\(|XMLHttpRequest|WebSocket|import\(/);
  assert.doesNotMatch(PANEL_CSS_SRC, /url\((?!['"]?\.\.\/fonts\/)/, 'the only url() references are local fonts');
});

test('the panel document declares the strict CSP and loads only local assets', () => {
  assert.match(PANEL_HTML_SRC, /default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self';/);
  assert.match(PANEL_HTML_SRC, /<link rel="stylesheet" href="\.\/panel\.css" \/>/);
  assert.match(PANEL_HTML_SRC, /<script src="\.\/panel\.js"><\/script>/);
});

// ── A339 / A340 / A357 + director ruling FR-P1 · the Signal token layer ─────

// 2026-09-24 optimize-16 (item 70): the panel was brought onto the app's type
// (Hanken Grotesk / JetBrains Mono, no Fraunces) and a token set mirroring the
// app's --sf-* / --text / status tokens. These two tests pinned the old Signal
// dialect and now pin its replacement.
test('optimize-16: the panel uses the app faces only — Hanken Grotesk and JetBrains Mono, no Fraunces', () => {
  assert.doesNotMatch(PANEL_CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, ' '), /Fraunces|--disp\b/);
  assert.match(PANEL_CSS_SRC, /--mono: 'JetBrains Mono', ui-monospace/);
  assert.match(PANEL_CSS_SRC, /--sans: 'Hanken Grotesk'/);
  assert.match(PANEL_CSS_SRC, /JetBrainsMono-Regular\.woff2/);
  assert.match(PANEL_CSS_SRC, /JetBrainsMono-Medium\.woff2/);
});

test('FR-P1: the stale "Bricolage is canon here" claim is gone, face and comment both', () => {
  assert.doesNotMatch(PANEL_CSS_SRC, /Bricolage/, 'no Bricolage face, no stale canon claim');
});

test('A339: the font files the stylesheet asks for actually exist', () => {
  for (const f of ['JetBrainsMono-Regular.woff2', 'JetBrainsMono-Medium.woff2', 'HankenGrotesk[wght].woff2']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'renderer', 'social', 'fonts', f)), `${f} present`);
  }
});

test('optimize-16: app token names, fixed status hues, and colour literals only in ONE :root block', () => {
  for (const name of ['--sf-base', '--sf-raised', '--sf-sunken', '--text', '--text-2', '--text-3',
    '--rule', '--good', '--info', '--warn', '--bad']) {
    assert.match(PANEL_CSS_SRC, new RegExp(`\\${name}: var\\(--l-`), `${name} maps to the light primitives`);
  }
  const stripped = PANEL_CSS_SRC.replace(/\/\*[\s\S]*?\*\//g, ' ');
  assert.deepEqual(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || [], [], 'no hex literal anywhere');
  // every colour literal sits inside the first :root { … } block
  const first = stripped.indexOf(':root {');
  const blockEnd = stripped.indexOf('}', first);
  const outside = stripped.slice(0, first) + stripped.slice(blockEnd + 1);
  assert.doesNotMatch(outside, /oklch\(|rgba?\(/, 'no colour literal outside the token block');
  // the retired private dialect is gone from every rule
  assert.doesNotMatch(stripped, /var\(--(ink|amber|hairline|muted|faint|blue|red)\)/);
});

test('A357: dark is a designed sibling in the app\'s three-state pattern', () => {
  assert.match(PANEL_CSS_SRC, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\)/);
  assert.match(PANEL_CSS_SRC, /:root\[data-theme="dark"\] \{/);
  // no token name exists in dark that does not exist in light
  const names = (block) => new Set((block.match(/--[a-z0-9-]+(?=:)/g) || []));
  const light = PANEL_CSS_SRC.slice(PANEL_CSS_SRC.indexOf(':root {'), PANEL_CSS_SRC.indexOf('@media (prefers-color-scheme: dark)'));
  const dark = PANEL_CSS_SRC.slice(PANEL_CSS_SRC.indexOf(':root[data-theme="dark"] {'));
  const lightNames = names(light);
  for (const n of names(dark.slice(0, dark.indexOf('}')))) {
    assert.ok(lightNames.has(n), `${n} exists in the light ladder too`);
  }
});

// ── A347 · theme push ───────────────────────────────────────────────────────

test('A347: the app theme push no longer overwrites the Signal palette wholesale', () => {
  assert.doesNotMatch(PANEL_JS_SRC, /documentElement\.style\.setProperty\(k, v\)/, 'no blanket token application');
  assert.match(PANEL_JS_SRC, /setAttribute\('data-theme', l < 0\.5 \? 'dark' : 'light'\)/, 'the push decides light vs dark only');
});

test('A347: light/dark is derived from the pushed value in every format the app emits', () => {
  assert.ok(P.lightnessOf('oklch(96.5% 0.0060 250)') > 0.5, 'app light bg');
  assert.ok(P.lightnessOf('oklch(16% 0.008 250)') < 0.5, 'app dark bg');
  assert.ok(P.lightnessOf('#ffffff') > 0.5);
  assert.ok(P.lightnessOf('#14171a') < 0.5);
  assert.ok(P.lightnessOf('rgb(20, 23, 26)') < 0.5);
  assert.equal(P.lightnessOf('var(--nope)'), null, 'unparseable → leave the OS preference in charge');
  assert.equal(P.lightnessOf(undefined), null);
});

// ── Whole-rail reconcile ────────────────────────────────────────────────────

test('the whole rail renders every contracted zone for a realistic run', () => {
  const html = P.renderSkeleton(status());
  // 2026-09-24 optimize-16 U13b: the guidance switch is retired; the steps
  // (#gsteps), the finish card (#gfinish), the tally and Run details are new.
  for (const zone of ['id="ghead"', 'class="gcrumb"', 'id="gprog"', 'id="gsteps"', 'id="gfinish"',
    'class="claims"', 'id="gscroll"', 'id="gdetails"', 'class="grow', 'id="gblock"',
    'id="gfoot"', 'class="ftally"', 'class="counts"', 'class="fnote"']) {
    assert.ok(html.includes(zone), `${zone} present`);
  }
  // every step drew exactly one row, and only the blocked one is on the shelf.
  // 2026-09-24 optimize-16 U27: was a count of `class="grow "` (5); now names
  // the roles, so a dropped-and-duplicated pair can no longer net to 5.
  const steps = status().steps;
  const rowRoles = [...html.matchAll(/class="grow [^"]*"[^>]*data-role="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...rowRoles].sort(), steps.map((s) => s.role).sort(), 'one row per step, none dropped or doubled');
  const shelf = html.slice(html.indexOf('id="gblock"'), html.indexOf('id="gdetails"'));
  assert.deepEqual([...shelf.matchAll(/data-role="([^"]+)"/g)].map((m) => m[1]),
    steps.filter((s) => s.state === 'blocked').map((s) => s.role), 'the shelf holds the blocked roles and nothing else');
});

test('an empty checklist states its absence instead of drawing a blank rail', () => {
  const html = P.renderSkeleton(status({ steps: [], listedTotal: 0, blockedTotal: 0 }));
  assert.match(html, /This platform has no checklist roles to collect\./);
  assert.match(html, /id="gfoot"/);
});

test('nothing in the rail is fabricated when the DTO is minimal', () => {
  const bare = {
    platform: 'spotify', state: 'capturing', steps: [], counts: {}, creds: {},
    canImport: false, complete: false,
  };
  const html = P.renderSkeleton(bare);
  assert.match(html, /data-ref="arcpct">—</);
  assert.match(html, /page not reported/);
  assert.match(html, /Nothing to import yet/);
  assert.doesNotMatch(html, /undefined|NaN|null</);
});
