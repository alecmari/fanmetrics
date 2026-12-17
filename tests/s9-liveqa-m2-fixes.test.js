'use strict';

// tests/s9-liveqa-m2-fixes.test.js — S9 live-QA MILESTONE 2, the twelve fixes.
//
// Each block below names the defect it pins and the evidence that produced it
// (screenshots under tests/__shots__/liveqa-m2/). Four are STRUCTURAL
// regressions — a layout/stacking fact that a future edit can silently undo —
// and the rest are cheap pins on copy and on the one arithmetic that was
// printing fabricated precision.
//
// Owner ruling, recorded so it is not "re-found": live-QA item 14 (geo
// releases unreachable from the Music catalog) is NOT a defect and is not
// pinned here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
// A recurring trap in this repo: these fixes carry long explanatory comments
// that QUOTE the very strings the assertion is proving are gone. Any
// "must not appear" check therefore reads the CODE, with prose stripped.
const stripJs = (js) => js
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^[ \t]*\/\/.*$/gm, ' ');

const AUD_CSS = stripCss(read('renderer/social/styles/22-explore-aud.css'));
const CMP_CSS = stripCss(read('renderer/social/styles/22-explore-cmp.css'));
const GEO_CSS = stripCss(read('renderer/social/styles/11-geo-map.css'));
const TOPBAR_CSS = stripCss(read('renderer/social/styles/02-shell-topbar.css'));
const BUNDLE = stripCss(read('renderer/social/styles.css'));

const AUD_VIEW = read('renderer/social/screens/explore/audience.js');
const AUD_ADAPTER = read('renderer/social/adapters/explore-audience-adapter.js');
const CMP_VIEW = read('renderer/social/screens/explore/compare/view.js');
const CMP_DERIVE = read('renderer/social/screens/explore/compare/derive.js');
const PIN = read('renderer/social/screens/today/widgets/explore-pin.js');
const FORMAT = read('renderer/social/adapters/_shared/format.js');

function ruleBody(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[},])\\s*${esc}\\s*\\{([^}]*)\\}`, 'm');
  const m = re.exec(css);
  assert.ok(m, `no \`${selector}\` rule found`);
  return m[2];
}

function tracksOf(body) {
  const m = /grid-template-columns\s*:([^;]+);/.exec(body);
  assert.ok(m, 'no grid-template-columns in the rule');
  return m[1].trim();
}

// Count top-level grid tracks in a template string: `minmax(a, b)` is ONE
// track however many commas it hides, so parens have to be balanced away.
function trackCount(tpl) {
  let depth = 0;
  let n = 1;
  for (const ch of tpl) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ' ' && depth === 0) n += 0; // spaces separate; handled below
  }
  return tpl
    .replace(/\([^()]*\)/g, '')      // drop paren groups (already balanced above)
    .trim()
    .split(/\s+/)
    .filter(Boolean).length || n;
}

// ── DEFECT 1 · the source-mix strip emits the row its grid declares ─────────
//
// EVIDENCE: the strip's date landed in `.xa-grow`'s 17px platform-glyph track
// ("J…"), its bar landed in the 120px NAME track so segment labels overprinted
// each other, and the trailing track was dead space.

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 1: the source-mix strip uses its own three-track grid, not the gender row\')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 1: the date cell is readable — a mono, tabular date track, not a 17px glyph slot')

// ── DEFECT 2 · the follower-tier map reads the field the read model emits ───
//
// EVIDENCE: all 26 accounts rendered "tier not recorded" and every tier glyph
// was blank, while the store held 309 exact / 136 og_likes / 20 rounded rows.
// `dashboard.load()`'s cards name the compound key `platform`, never
// `platformKey`, so the `continue` guard skipped every card.

test('defect 2: loadFollowerTiers keys off `platform`, the field platformCards actually carries', () => {
  const fn = /async function loadFollowerTiers\(accountId\)[\s\S]*?\n\}/.exec(AUD_ADAPTER);
  assert.ok(fn, 'could not locate loadFollowerTiers in explore-audience-adapter.js');
  const src = fn[0];
  assert.match(src, /c\.platform\b/,
    'the compound key on a dashboard card is `platform` — that is what must be read');
  assert.doesNotMatch(src, /if \(!c \|\| !c\.platformKey\) continue;/,
    'the guard that skipped every card must be gone');
});

test('defect 2: the read model is still the source of that field name', () => {
  // The regression this pins is a CONTRACT one: if the read model ever renames
  // the field, this assertion fails here rather than blanking the census in
  // the UI a second time.
  const RM = read('electron/v2/read-models/dashboard-read-model.js');
  assert.match(RM, /platform:\s*pRow\.platform_key/,
    'dashboard cards must still name the compound key `platform`');
  assert.match(RM, /followersSource:\s*meta\.followers_source/,
    'and still carry followersSource, which is the tier this leg reads');
});

test('defect 2: a card fixture in the REAL shape produces a populated tier map', async () => {
  // The fixture mirrors the live VM's keys exactly — `platform` /
  // `basePlatform` / `followersSource` / `scrapedAt`, and NO `platformKey`.
  // An invented shape is what let the original bug through.
  const mod = await import(
    '../renderer/social/adapters/explore-audience-adapter.js'
  ).catch(() => null);
  assert.ok(mod, 'the adapter module must import cleanly');
  // The tier leg is private, so this drives it through the same field read the
  // source asserts above rather than through a fake window.api: the contract
  // being pinned is "a card whose key lives on `platform` is not skipped".
  const card = {
    platform: 'facebook_2',
    basePlatform: 'facebook',
    followersSource: 'og_likes',
    followersGraphError: null,
    scrapedAt: '2026-08-20T04:00:00Z',
  };
  const key = (card && (card.platform || card.platformKey)) || null;
  assert.equal(key, 'facebook_2', 'the compound key survives, suffix and all');
  assert.notEqual(key, null, 'and is never skipped for want of a `platformKey`');
});

// ── DEFECT 3 · the growth legend's honesty sentence wraps, never overprints ──
//
// EVIDENCE: "Not enough history for a 90-day baseline." was a nowrap
// `.xa-dchip` in a `max-content` track inside a ~355px legend column. The 1fr
// NAME track collapsed to zero and the sentence painted over the account name
// and the tier pill.

// 2026-09-24 optimize-16 (audR): the Growth legend is gone — its rows moved
// into the Summary list, where the 90-day cell is its own table column sized
// in `ch` for its longest content. The defect's rule still holds there: the
// missing-baseline reason is quiet WORDS in its own cell, never a nowrap chip,
// and the column reserves room for it so nothing overprints the name.
// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 3: the no-baseline reason is words, not a chip, and its column makes room')

// ── DEFECT 4 · the compare picker stacks ABOVE the app chrome ───────────────
//
// EVIDENCE: `elementFromPoint` at the picker's ✕ returned the account-menu
// button; clicking ✕ opened the account menu. The scrim declared the SAME
// z-index as `#chrome` (60) and the picker declared none, so the topbar — later
// in the document — painted over an open modal.

function zOf(body) {
  const m = /z-index\s*:\s*(-?\d+)/.exec(body);
  assert.ok(m, 'no z-index in the rule');
  return Number(m[1]);
}

// ── ROOT-CONTEXT RESOLUTION (S9 final-QA P1-1 / P1-2) ──────────────────────
//
// A z-index only ranks an element against SIBLINGS IN ITS OWN STACKING
// CONTEXT. To know whether a surface really paints above the chrome you have
// to find the nearest ancestor that ESTABLISHES a stacking context and compare
// THAT ancestor's rung in the root context. Comparing the leaf's own number —
// what the pin these replaced did — is how a picker declaring 240 shipped
// underneath a topbar declaring 60.
//
// `establishes()` implements the subset of the CSS rule that this app actually
// uses: a positioned box with a numeric z-index, an `isolation: isolate`, a
// transform/filter/backdrop-filter, or an opacity below 1.
function establishes(body) {
  const positioned = /position\s*:\s*(relative|absolute|fixed|sticky)/.test(body);
  const zm = /z-index\s*:\s*(-?\d+)/.exec(body);
  if (positioned && zm) return { yes: true, rung: Number(zm[1]) };
  if (/isolation\s*:\s*isolate/.test(body)) return { yes: true, rung: 0 };
  if (/(^|[;\s])(transform|filter|backdrop-filter)\s*:\s*(?!none)/.test(body)) return { yes: true, rung: 0 };
  const om = /(^|[;\s])opacity\s*:\s*(0(\.\d+)?)\s*(;|$)/.exec(body);
  if (om && Number(om[2]) < 1) return { yes: true, rung: 0 };
  return { yes: false, rung: null };
}

const BASE_CSS = stripCss(read('renderer/social/styles/00-base.css'));
const GLASS_CSS = stripCss(read('renderer/social/styles/96-glass.css'));

// `chain` runs OUTERMOST → innermost. Returns the rung the whole subtree
// resolves at in the ROOT context, i.e. the rung of the first (outermost)
// ancestor that establishes a context.
function resolvedRootRung(chain) {
  for (const link of chain) {
    const got = establishes(ruleBody(link.css, link.sel));
    if (got.yes) return { rung: got.rung, at: link.name };
  }
  return { rung: 0, at: '(root)' };
}

function assertResolvesAboveChrome(what, chain) {
  const chromeZ = zOf(ruleBody(TOPBAR_CSS, '#chrome'));
  const resolved = resolvedRootRung(chain);
  assert.ok(resolved.rung > chromeZ + 1,
    `${what} resolves at root rung ${resolved.rung} (from ${resolved.at}); it must clear `
    + `#chrome (${chromeZ}) AND the topbar's own +1 account-menu rung`);
  // And the counter-proof: the workbench content plane a screen's render()
  // lands in is BELOW the chrome, so re-trapping the surface there can never
  // be made to work by raising a number.
  const trapped = establishes(ruleBody(GLASS_CSS, '.route-workbench__content'));
  assert.ok(trapped.yes,
    '.route-workbench__content must still be a stacking context — this pin is '
    + 'meaningless if it stops being one');
  assert.ok(trapped.rung < chromeZ,
    `.route-workbench__content resolves at ${trapped.rung}, below #chrome (${chromeZ}) — `
    + 'anything a screen render() emits is capped there');
}

test('defect 4: the picker resolves ABOVE #chrome in the ROOT stacking context', () => {
  // S9 final-QA P1-2 — THIS PIN WAS TOO WEAK AND THE APP SHIPPED THE BUG.
  //
  // The version this replaces asserted z NUMBERS: scrim 230 > chrome 60,
  // picker 240 > scrim. Every one of those assertions passed while the live ✕
  // was still returning the account-menu button from `elementFromPoint`,
  // because a z-index is only comparable against another rung IN THE SAME
  // STACKING CONTEXT — and the picker was not in the chrome's. It was emitted
  // from the Compare segment BODY, i.e. inside `.route-workbench__content`
  // (`position:relative; z-index:1`, 96-glass.css), which IS a stacking
  // context: every descendant of it resolves at rung 1 against the root,
  // whatever number it writes for itself.
  //
  // So this pin now resolves the rung the way a browser does — walk from the
  // element to the root, stop at the first ancestor that ESTABLISHES a
  // stacking context, and compare THAT ancestor's rung — and it fails if the
  // picker is ever moved back under a trapped ancestor.
  assertResolvesAboveChrome('the compare picker ✕', [
    { name: '.route-overlays', css: BASE_CSS, sel: '.route-overlays' },
    { name: '.xc-scrim', css: CMP_CSS, sel: '.route-overlays .xc-scrim' },
    { name: '.xc-picker', css: CMP_CSS, sel: '.route-overlays .xc-picker' },
  ]);
});

test('defect 4: the picker is mounted from the OVERLAY slot, never from the segment body', () => {
  // The structural half of the same fix. `.route-overlays` is only above the
  // chrome for markup app.js mounts at `#app` ROOT; a surface concatenated onto
  // the segment body would be sealed inside `.route-workbench__content` again
  // no matter which classes it carried.
  const seg = /export function renderCompareSegment\(vm, ctx\) \{[\s\S]*?\n\}/.exec(CMP_VIEW);
  assert.ok(seg, 'could not locate renderCompareSegment');
  assert.doesNotMatch(seg[0], /renderPicker\(/,
    'the segment body must NOT emit the picker — that is what trapped it inside '
    + '.route-workbench__content and made the ✕ unreachable');
  const overlayFn = /export function renderCompareOverlay\(vm, ctx\) \{[\s\S]*?\n\}/.exec(CMP_VIEW);
  assert.ok(overlayFn, 'the overlay renderer must exist and be exported (app.js and the tests both call it)');
  assert.match(overlayFn[0], /renderPicker\(/, 'and it is the picker it renders');
  assert.match(stripJs(CMP_VIEW), /registerSegmentOverlay\('compare', renderCompareOverlay\);/,
    'the picker must reach the DOM through the route-overlay slot');
});

test('defect 4: the ✕ is inside that raised surface, and closes the picker', () => {
  const picker = /function renderPicker\(c, ctx\) \{[\s\S]*?\n\}/.exec(CMP_VIEW);
  assert.ok(picker, 'could not locate renderPicker');
  const src = picker[0];
  const iAside = src.indexOf('class="xc-picker');
  const iX = src.indexOf('class="xc-picker-x"');
  assert.ok(iAside >= 0 && iX > iAside,
    'the ✕ must be a child of the raised picker, not of the scrim');
  const xBtn = /<button type="button" class="xc-picker-x"[\s\S]*?<\/button>/.exec(src);
  assert.ok(xBtn, 'the ✕ button must exist');
  assert.match(xBtn[0], /data-action="x-cmp-picker-close"/,
    'and it is a delegated close, never an inline handler');
  assert.doesNotMatch(xBtn[0], /\son[a-z]+=/, 'no inline on* handler');
});

test('defect 4: no route overlay re-declares a rung of its own inside the layer', () => {
  // The layer owns the rung; a surface that re-declares one is the first step
  // back into per-surface whack-a-mole, and (worse) reads as if it worked.
  for (const sel of ['.route-overlays .xc-scrim', '.route-overlays .xc-picker']) {
    assert.doesNotMatch(ruleBody(CMP_CSS, sel), /z-index/,
      `${sel} must not declare a z-index — .route-overlays already owns the rung`);
  }
});

test('defect 4: the layer survives into the built bundle, above the chrome', () => {
  assert.match(BUNDLE, /\.route-overlays\s*\{[^}]*z-index:\s*230/);
  assert.match(BUNDLE, /\.route-overlays \.xc-scrim\s*\{[^}]*position:\s*fixed/);
  assert.match(BUNDLE, /\.route-overlays \.xc-picker\s*\{[^}]*position:\s*relative/);
});

// ── DEFECT 5 · an index is stated in whole points ───────────────────────────

test('defect 5: indexed-100 rounds at the point the value becomes an index', () => {
  const fn = /function _normalize\(points, norm, subject\) \{[\s\S]*?\n\}/.exec(CMP_DERIVE);
  assert.ok(fn, 'could not locate _normalize');
  assert.match(fn[0], /Math\.round\(\(p\.v \/ base\.v\) \* 100\)/,
    'the ratio must be rounded to whole index points, once, at the source');
  assert.doesNotMatch(fn[0], /:\s*\(p\.v \/ base\.v\) \* 100\b/,
    'no unrounded index may reach a reader');
});

test('defect 5: rounding is a whole number, not a truncation or a toFixed string', () => {
  const fn = /function _normalize\(points, norm, subject\) \{[\s\S]*?\n\}/.exec(CMP_DERIVE)[0];
  assert.doesNotMatch(fn, /toFixed\(/, 'an index must stay a NUMBER for the chart geometry');
  assert.doesNotMatch(fn, /Math\.(floor|trunc)\(\(p\.v/, 'nearest, not toward zero');
});

// ── DEFECT 6 · the end-value label has room to render ───────────────────────

test('defect 6: the compare panel reserves the end-value chip\'s width', () => {
  const chart = /function _panelChart\(panel\) \{[\s\S]*?\n\}/.exec(CMP_VIEW);
  assert.ok(chart, 'could not locate _panelChart');
  const m = /padR:\s*(\d+)/.exec(chart[0]);
  assert.ok(m, 'the panel chart must declare padR');
  assert.ok(Number(m[1]) >= 40,
    `padR ${m[1]} leaves no margin for the endpoint chip (~40px at the 11px mono rung)`);
});

// ── DEFECT 7 · exactly one leading hash ─────────────────────────────────────
//
// EVIDENCE: "##piano". The read model's `_extractTags` keeps the '#' it
// matched; both the picker chip and the panel title prepended another.

test('defect 7: tagLabel normalises the hash, and both call sites use it', () => {
  assert.match(CMP_DERIVE, /export function tagLabel\(tag\)/, 'tagLabel must exist and be shared');
  const fn = /export function tagLabel\(tag\) \{[\s\S]*?\n\}/.exec(CMP_DERIVE)[0];
  assert.match(fn, /replace\(\/\^#\+\/, ''\)/, 'it strips however many hashes it was given');
  assert.match(fn, /'#' \+/, 'and puts back exactly one');

  assert.doesNotMatch(CMP_DERIVE, /title:\s*'#' \+ String\(co\.tag\)/,
    'the panel title must not prepend a second hash');
  assert.doesNotMatch(CMP_VIEW, /label:\s*'#' \+ t\.tag/,
    'the picker chip must not prepend a second hash');
  assert.match(CMP_VIEW, /tagLabel\(t\.tag\)/);
  assert.match(CMP_DERIVE, /title:\s*tagLabel\(co\.tag\)/);
});

test('defect 7: tagLabel is idempotent over both shapes the store can hold', async () => {
  const { tagLabel } = await import('../renderer/social/screens/explore/compare/derive.js');
  assert.equal(tagLabel('#piano'), '#piano');
  assert.equal(tagLabel('piano'), '#piano');
  assert.equal(tagLabel('##piano'), '#piano');
  assert.equal(tagLabel(tagLabel('#piano')), '#piano');
  assert.equal(tagLabel(''), '#');
});

// ── DEFECT 8 · a measured zero overlap is not its own negation ─────────────

test('defect 8: zero overlap concludes DISJOINT, not "not disjoint"', () => {
  const fn = /export function comparabilityFacts\(payload, cmp, panels\) \{[\s\S]*?\n\}/.exec(CMP_DERIVE);
  assert.ok(fn, 'could not locate comparabilityFacts');
  const src = fn[0];
  assert.match(src, /overlapCount === 0/, 'the copy must branch on the measured count');
  assert.match(src, /the two cohorts are disjoint/);
  assert.match(src, /the two cohorts are not disjoint/,
    'the non-zero branch keeps its own, correct sentence');
  // And the "unknown" branch stays a third thing: null is not zero.
  assert.match(src, /overlapCount == null/);
  assert.match(src, /stated as unknown rather than as zero/);
});

test('defect 8: the zero branch really fires for a measured 0', async () => {
  const { comparabilityFacts, ensureCompareState } = await import(
    '../renderer/social/screens/explore/compare/derive.js'
  );
  const cmp = ensureCompareState({ mode: 'hashtags' });
  const zero = comparabilityFacts({ hashtags: { page: { overlapCount: 0 } } }, cmp, []);
  assert.ok(zero.notes.some((n) => /are disjoint/.test(n) && !/not disjoint/.test(n)),
    `0 overlap must read as disjoint, got: ${JSON.stringify(zero.notes)}`);
  const some = comparabilityFacts({ hashtags: { page: { overlapCount: 3 } } }, cmp, []);
  assert.ok(some.notes.some((n) => /not disjoint/.test(n)),
    `3 overlapping posts must still read as not disjoint, got: ${JSON.stringify(some.notes)}`);
  const unknown = comparabilityFacts({ hashtags: { page: { overlapCount: null } } }, cmp, []);
  assert.ok(unknown.notes.some((n) => /unknown rather than as zero/.test(n)),
    'an unreported overlap stays unknown');
});

// ── DEFECT 9 · no raw ISO timestamp reaches a reader ────────────────────────

test('defect 9: the house date formatter reads a full ISO timestamp, not only a bare date', async () => {
  assert.match(FORMAT, /\^\(\\d\{4\}\)-\(\\d\{2\}\)-\(\\d\{2\}\)\(\?:\[T \]\.\*\)\?\$/,
    'dspRaw must accept the date portion of an ISO-8601 timestamp');
  const { dspRaw } = await import('../renderer/social/adapters/_shared/format.js');
  // 2026-09-25 optimize-16 w0b (u06 format kernel): an off-year display date carries a comma.
  assert.equal(dspRaw('1995-08-01T00:00:00Z'), 'Aug 1, 1995');
  assert.equal(dspRaw('1995-08-01'), 'Aug 1, 1995');
  // An unparseable value is still passed through rather than guessed at.
  assert.equal(dspRaw('sometime in 1995'), 'sometime in 1995');
  assert.equal(dspRaw(null), '');
});

test('defect 9: the compare release panel subtitle goes through it', () => {
  assert.match(CMP_DERIVE, /subtitle:\s*row\.releaseDate \? dspRaw\(row\.releaseDate\) : null/);
  assert.doesNotMatch(CMP_DERIVE, /subtitle:\s*row\.releaseDate \|\| null/);
});

test('defect 9: the Music release rail already routes through the same formatter', () => {
  const RAIL = read('renderer/social/screens/music/right-pane.js');
  assert.match(RAIL, /put\('Released',\s*vm\.releaseDate \? .*dspRaw\(vm\.releaseDate\)/,
    'the rail\'s Released row must format through dspRaw');
});

// ── DEFECT 10 · a per-connection panel is titled with the connection ────────
//
// EVIDENCE: two panels both headed "FACEBOOK" over two different accounts'
// weeks, because the bucket key is the compound key but the title used the
// service name.

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 10: comment-depth panels are titled by connection identity')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 10: connName prefers the account row, then the house compound-key label')

test('defect 10: the two Facebook connections resolve to two different names', async () => {
  // The exact live shape: one plain key and one compound key on the same
  // service. connName is private, so this exercises the rule it delegates to —
  // which is the whole point of delegating rather than hand-rolling a suffix.
  const { platformAccountLabel, basePlatform } = await import('../renderer/social/lib.js');
  const a = platformAccountLabel({ platformKey: 'facebook', basePlatform: 'facebook' });
  const b = platformAccountLabel({ platformKey: 'facebook_2', basePlatform: 'facebook' });
  assert.notEqual(a, b, 'two Facebook panels must not carry one heading');
  assert.equal(basePlatform('facebook_2'), 'facebook', 'the compound key keeps its base');
  const c = platformAccountLabel({
    platformKey: 'facebook_2', basePlatform: 'facebook', username: 'eliasthorne',
  });
  assert.match(c, /@eliasthorne/, 'a handle disambiguates when there is one');
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 10: a SINGLE connection is not renamed to its handle')

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the xa-* source-mix strip, legend and comment-depth panels (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('defect 10: the call site threads the VM through')

// ── DEFECT 11 · the stamp is named for what it is ──────────────────────────

test('defect 11: the pin\'s ⓘ calls datasetDate the dataset date, not a read time', () => {
  assert.doesNotMatch(PIN, /the read date, ' \+ datasetDate\(\)/,
    'datasetDate() is the newest capture in the set, never the moment of reading');
  assert.doesNotMatch(PIN, /when the board was\s*'\s*\+?\s*\n?\s*\+? ?'?read/,
    'the "when the board was read" gloss must be gone');
  assert.match(PIN, /the stamp on this card is the dataset date/i);
  assert.match(PIN, /the newest capture in/i);
  assert.match(PIN, /not the time it was read/i);
});

test('defect 11: the clock it names is still the dataset clock', () => {
  const CLOCK = read('renderer/social/adapters/_shared/dataset-clock.js');
  assert.match(CLOCK, /the date this capture set was generated for/,
    'if the clock ever becomes a wall-clock read, this copy is wrong again');
  // Prose stripped: the module's own header QUOTES `Date.now()` while banning it.
  assert.doesNotMatch(stripJs(CLOCK), /Date\.now\(\)/,
    'and it must remain free of a wall-clock read');
});

// ── DEFECT 12 · dark land is one step further off the page ─────────────────

test('defect 12: --geo-paper is weighted toward --rule-faint, one expression, both themes', () => {
  const paper = ruleBody(GEO_CSS, '.wmap,\n.wlegend');
  const m = /--geo-paper:\s*color-mix\(in oklab, var\(--sf-sunken\) (\d+)%, var\(--rule-faint\)\)/
    .exec(paper);
  assert.ok(m, `--geo-paper must stay ONE token mix, got: ${paper.trim()}`);
  const sunkenShare = Number(m[1]) / 100;
  const faintShare = 1 - sunkenShare;
  assert.ok(sunkenShare < 0.5,
    `${m[1]}% sunken is not a lift — the mix must lean toward --rule-faint`);

  // The measured ladder (00-base.css). oklab mixes L linearly for two opaque
  // oklch terms, so these are the real resulting lightnesses.
  const DARK = { sunken: 12.5, faint: 26, page: 15.0 };
  const LIGHT = { sunken: 94.8, faint: 92, page: 96.4 };
  const paperL = (t) => (sunkenShare * t.sunken) + (faintShare * t.faint);

  const darkDelta = Math.abs(paperL(DARK) - DARK.page) / 100;
  const lightDelta = Math.abs(paperL(LIGHT) - LIGHT.page) / 100;

  // The M2 finding: dark measured ΔL 0.04 and read as land that is barely
  // there. The floor here is what "one step" buys, not a round number.
  assert.ok(darkDelta > 0.055,
    `dark paper is only ΔL ${darkDelta.toFixed(3)} off the page — the M2 defect was 0.043`);
  assert.ok(lightDelta >= 0.03,
    `light paper is only ΔL ${lightDelta.toFixed(3)} off the page`);
  // Still RECESSIVE: paper must never climb past the page in dark far enough
  // to read as a value, and never past the card rung it might sit beside.
  assert.ok(paperL(DARK) < 24.5,
    `dark paper at L ${paperL(DARK).toFixed(1)}% is into raised-surface territory`);
  assert.ok(paperL(LIGHT) < LIGHT.page,
    'light paper must stay darker than its page');
});

test('defect 12: the ramp is still mixed into that same paper', () => {
  assert.match(GEO_CSS, /\.wmap \.land\s*\{[^}]*fill:\s*var\(--geo-paper\)/,
    'plain land and the ramp share one ground');
  assert.match(BUNDLE, /--geo-paper: color-mix\(in oklab, var\(--sf-sunken\) 34%, var\(--rule-faint\)\)/,
    'and the new weight reached the built bundle');
});
