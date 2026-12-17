'use strict';

// shell-topbar-overflow-css.test.js — regression guard for QA fix-wave cluster
// A (2026-07-25), confirmed findings PX-empty-2 (critical) and PX-empty-4
// (major), TRANSCRIBED at W4 (U-91) onto the island chrome that replaced the
// edge-to-edge topbar (U-03, ELEVATED-APP.html:961-1180, approval register
// S1: "VERY good, i love that look").
//
// THE ORIGINAL DEFECT, for record: `renderer/social/styles/02-shell-topbar.css`
// laid the OLD topbar out as three flex tracks whose every child was
// `flex-shrink: 0` + `white-space: nowrap`, so `min-width: 0` on a track let
// the BOX shrink while the CONTENT kept its intrinsic width and painted over
// the neighbouring cluster.
//
// THE NEW STRUCTURE this file now pins (docs/v5-redesign/PORT-CAMPAIGN/
// U03-PIN-TABLE.md, pins #1-#5): `#chrome` is a CSS GRID (`1fr auto 1fr`), not
// three flex tracks — the centre island is sized to its own content by
// construction, so the old "never shrinks" flex assertion becomes a grid-
// template assertion. There is no `.tb-more-btn` overflow menu any more (the
// island never folds a route; below 560px the rail goes TWO ROWS instead),
// so the old More-menu/route-collapse rungs are replaced by a "nothing is
// ever hidden" assertion. The drag strip is now a dedicated `#dragstrip`
// element (FR-3), not `.tb`/`.tb-routes` on the bar itself. These are
// STRUCTURAL assertions on the partial (and on the generated bundle, which is
// what the app actually loads) — they pin the SHAPE of the fix, not a live
// pixel measurement.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '02-shell-topbar.css');
const BUNDLE = path.join(ROOT, 'renderer', 'social', 'styles.css');

const read = (f) => fs.readFileSync(f, 'utf8');

// CSS comments are stripped the way the spec tokenizer does it (open `/*` to
// the FIRST `*/`) so prose describing the OLD behaviour can never satisfy — or
// trip — an assertion about the LIVE declarations.
function stripComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

// Returns the declaration block text for the LAST rule whose selector list
// matches `selector` exactly (after whitespace normalisation), searching only
// at the top level (i.e. not inside a @media block).
function topLevelRule(css, selector) {
  const rules = splitTopLevelRules(css);
  const want = selector.replace(/\s+/g, ' ').trim();
  const hit = rules.filter((r) => r.selector === want);
  return hit.length ? hit[hit.length - 1].body : null;
}

function splitTopLevelRules(css) {
  const out = [];
  let i = 0;
  let selStart = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '@') {
      // Skip the whole at-rule (prelude + one balanced block).
      const braceAt = css.indexOf('{', i);
      if (braceAt === -1) break;
      let depth = 0;
      let j = braceAt;
      for (; j < css.length; j += 1) {
        if (css[j] === '{') depth += 1;
        else if (css[j] === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      i = j + 1;
      selStart = i;
      continue;
    }
    if (ch === '{') {
      const close = css.indexOf('}', i);
      if (close === -1) break;
      out.push({
        selector: css.slice(selStart, i).replace(/\s+/g, ' ').trim(),
        body: css.slice(i + 1, close),
      });
      i = close + 1;
      selStart = i;
      continue;
    }
    i += 1;
  }
  return out;
}

// Every `@media (max-width: N)` block in source order, with its body.
function mediaBlocks(css) {
  const out = [];
  const re = /@media\s*\(\s*max-width\s*:\s*(\d+)px\s*\)\s*\{/g;
  let m;
  while ((m = re.exec(css))) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let j = start;
    for (; j < css.length; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    out.push({ maxWidth: Number(m[1]), body: css.slice(start + 1, j) });
  }
  return out;
}

const partialRaw = read(PARTIAL);
const partial = stripComments(partialRaw);
const bundle = stripComments(read(BUNDLE));
const media = mediaBlocks(partial);
const at = (px) => media.find((b) => b.maxWidth === px);

// ── The shrink contract (island version) ───────────────────────────────────

test('no #chrome capsule track ever clips — the groups adapt via ellipsis inside a capsule, never a hard clip on the track', () => {
  // Only the TRACK elements themselves (#chrome and the three .cx groups).
  // `overflow:hidden` on a text span inside one (paired with
  // text-overflow:ellipsis) is the sanctioned adaptation, not a clip — that is
  // how a name shortens honestly.
  const TRACK = /^(#chrome|\.cx|\.cx-l|\.cx-c|\.cx-r)$/;
  const tracks = splitTopLevelRules(partial)
    .filter((r) => r.selector.split(',').some((s) => TRACK.test(s.trim())));
  assert.ok(tracks.length >= 4, 'found the track rules to check');
  for (const rule of tracks) {
    assert.doesNotMatch(
      rule.body,
      /overflow(-x)?\s*:\s*(hidden|clip)/,
      `${rule.selector} must not clip — the island degrades by ellipsising a label inside a capsule, `
        + 'not by hiding a whole track'
    );
  }
});

// 2026-09-24 optimize-16 U16: the centre island is retired (primary nav is
// the left sidebar, 03-sidebar.css). The bar is two groups: the left one
// takes the slack (and ellipsises its page title), the right one is floored
// at its own content — so the right group's controls can never be the loser.
test('#chrome grids the two groups so the right-hand controls keep their own width — never the loser', () => {
  const body = topLevelRule(partial, '#chrome');
  assert.ok(body, '#chrome rule exists');
  assert.match(
    body,
    /grid-template-columns\s*:\s*minmax\(0,\s*1fr\)\s+auto/,
    '#chrome must grid minmax(0,1fr) / auto — the right column is sized to its own controls, the left one '
      + 'shrinks first'
  );
  assert.match(body, /pointer-events\s*:\s*none/, 'the rail itself is pointer-events:none so the page can be clicked through the gaps between capsules');
});

test('the side groups float at the far edges of their own 1fr track and never fight the centre for space', () => {
  const left = topLevelRule(partial, '.cx-l');
  const right = topLevelRule(partial, '.cx-r');
  assert.ok(left, '.cx-l rule exists');
  assert.ok(right, '.cx-r rule exists');
  assert.match(left, /justify-content\s*:\s*flex-start/);
  assert.match(right, /justify-content\s*:\s*flex-end/, '.cx-r is floored at its own content, flush to the far edge — the grid equivalent of the old `.tb-zone-right{min-width:min-content}`');
  const cx = topLevelRule(partial, '.cx');
  assert.ok(cx, '.cx rule exists');
  assert.match(cx, /min-width\s*:\s*0/, '.cx must allow its own box to shrink so it can never force the centre column wider than its content');
});

test('the workspace name can actually ellipsis — capped, not left to its nowrap intrinsic width', () => {
  const body = topLevelRule(partial, '#wscap .wsname');
  assert.ok(body, '#wscap .wsname rule exists');
  assert.match(body, /white-space\s*:\s*nowrap/);
  assert.match(body, /overflow\s*:\s*hidden/);
  assert.match(body, /text-overflow\s*:\s*ellipsis/);
  const max = /max-width\s*:\s*(\d+)px/.exec(body);
  assert.ok(max && Number(max[1]) > 0, '#wscap .wsname must declare a px max-width — this is the island\'s equivalent of `.tb-org-name`');
});

test('the workspace avatar is a fixed square that the name\'s ellipsis can never punch out of', () => {
  const body = topLevelRule(partial, '#chrome .wsav');
  assert.ok(body, '#chrome .wsav rule exists');
  assert.match(body, /flex\s*:\s*none/, '.wsav must be flex:none — a shrinkable avatar is the exact collapse the old artist-chip pin existed to prevent');
  assert.match(body, /width\s*:\s*22px/);
  assert.match(body, /height\s*:\s*22px/);
});

// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §1.7 "Toolbar", §5.1): the IDLE /
// activity pill left the toolbar with the gear, palette and doc buttons, so
// the bar has no data-driven width left. INVERTED: nothing in this partial
// re-seats the pill, and the Search capsule is the field-shaped control that
// gives way first (its words hide at the 1120 rung; glyph and ⌘K stay).
test('the activity pill is gone from the bar; the Search capsule is the one control that sheds words', () => {
  assert.equal(topLevelRule(partial, '#utilcap .activity-pill-label'), null, 'no pill is re-seated in the bar');
  assert.equal(topLevelRule(partial, '.activity-pill'), null, 'and 05-signal.css still owns the pill app-wide');
  assert.match(topLevelRule(partial, '#searchcap'), /min-width\s*:\s*260px/, '§2.2: at least 260px');
  // 1.9 Task 20 fix round 1 (R123): the rung moved from 1120 to 1390, measured.
  const rung = at(1390);
  assert.match(rung.body, /#searchcap \.srch-ph\s*\{[^}]*display\s*:\s*none/, 'the placeholder words hide first');
  assert.match(at(1530).body, /#chrome:has\(#capslot \.kit-capsule\) #searchcap \.srch-ph\s*\{[^}]*display\s*:\s*none/, 'and from 1530 while a capsule shows');
});

test('every shared-component override in this partial stays scoped to the chrome', () => {
  const SHARED = /(^|\s)(\.activity-pill|\.avatar-chip|\.notif-|\.kbd\b|\.lg__content)/;
  // The subbar is a first-class topbar-owned material plane, but it is a
  // sibling of #chrome rather than a descendant. Its `.lg__content` rule is
  // therefore an intentional, locally-scoped material override — not a
  // global shared-component restyle.
  const OWN_PREFIX = /^(#chrome|#wscap|#searchcap|#utilcap|#acctbtn|#tabs|#apbtn|#histcap|#dragstrip|#scrimtop|\.tb-subbar-wrap\b|\.cx\b|\.cx-)/;
  for (const rule of splitTopLevelRules(partial)) {
    for (const sel of rule.selector.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!SHARED.test(sel)) continue;
      assert.ok(
        OWN_PREFIX.test(sel),
        `"${sel}" restyles a shared component without a chrome scope — 00-base.css/05-signal.css/`
          + '96-glass.css are app-wide and are not this file\'s to override globally'
      );
    }
  }
});

// ── The breakpoint ladder ──────────────────────────────────────────────────

test('the responsive ladder exists at the ratified widths, in descending source order', () => {
  const widths = media.map((b) => b.maxWidth);
  // A111: the ladder gained two rungs and the two-row rung MOVED (560 → 1180).
  // Measured mechanism: `#chrome` is `1fr auto 1fr`, so both side columns are
  // always equal — `(W - 384 island - gaps - 2×--chrome-x)/2` — and `.cx`'s
  // `min-width:0` lets a column shrink below its content, so `.cx-r`'s
  // flex-end children overflow its START edge onto the centre island. This
  // tree's right group is 357px of real controls (it carries a notification
  // bell, the Journal button and the scrape activity pill that the contract's
  // 3-control group does not), which needs W ≥ 1178; at 1040px `#searchcap`
  // measured at 657-695, directly over the "Connections" tab at 608-707.
  // The remedy is the contract's OWN two-row escape, at the width this rail
  // needs it. New rungs: 1180 two-row · 1120 activity-label clamp · 900
  // Journal-sheet clearance release. The strength of this test is unchanged —
  // the descending-source-order invariant it exists to protect is asserted
  // both as the exact ladder and as a monotonic check below.
  // 2026-09-24 optimize-16 U16: the 1180 two-row rung is retired with the
  // island it protected; the rest of the ladder is unchanged.
  assert.deepEqual(
    widths,
    // 1.9 Task 20 fix round 1 (R123): the search rung moved 1120 -> 1390, and
    // a 1530 rung sheds the words while a running job's capsule shows.
    // Fix round 2 (R129): below 1261 a running job's capsule draws as its ring;
    // fix round 3 (R134) moves that rung to 1299 for headroom, and (R133) two
    // capsules give way further up to 1348.
    // Plan D fix wave S7-F (review I4): each rung has a twin 50 px higher
    // that applies only while a scope is set (the bar's Clear), authored in
    // the same descending order: 1580, 1440, 1398, 1349.
    // SHARED-F (controller's year ruling): the search sheds its words up to
    // 1505 while a dated Custom tab says its years (65 px wider), authored
    // between 1530 and 1440.
    // SHARED-F4: below 1100, while a scope is set, the search folds to its
    // glyph and Journal to its icon (years: 1099 and 1064; dates or a
    // preset: 1071 and 1030), authored between 1299 and 1000.
    [1580, 1530, 1505, 1440, 1398, 1390, 1349, 1348, 1299, 1099, 1071, 1064, 1030, 1000, 900, 780, 620],
    'the six rungs, widest first — a max-width query only wins ties on source order, so a rung authored '
      + 'out of sequence silently loses to a wider one. The island ladder is 1180/1120/1000/900/780/620, '
      + 'not the retired topbar\'s 1460/1360/1180/900.'
  );
  for (let i = 1; i < widths.length; i += 1) {
    assert.ok(widths[i] < widths[i - 1], `rung ${widths[i]}px is authored after a narrower rung — source order is the tiebreak`);
  }
});

test('R129: while a job runs the right group gives way in order: the capsule to its ring, then the search to its glyph; Journal keeps its word', () => {
  const ring = at(1299);
  assert.ok(ring, 'the 1299px rung exists (R134: 16 px to spare with a longer job and 9+)');
  assert.match(ring.body, /#chrome:has\(#capslot \.kit-capsule\) #capslot \.kit-capsule :is\(\.kit-capsule__title, \.kit-capsule__n\) \{ display: none; \}/, 'title and count hide; the name and tip keep the words');
  assert.match(ring.body, /\.kit-capsule__face \{\s*padding-inline-end: calc\(var\(--space-2\) - var\(--space-1\) \/ 4\);/, 'the kit\'s own ring padding (R115)');
  const glyph = partial.match(/@media \(min-width: 1100px\) and \(max-width: 1151px\) \{([\s\S]*?)\n\}/);
  assert.ok(glyph, 'the capsule search-glyph band exists, sidebar open only (the rail starts at 1099)');
  assert.match(glyph[1], /html:not\(\[data-rail="collapsed"\]\) #chrome:has\(#capslot \.kit-capsule\) #searchcap \.kbd \{ display: none; \}/);
  assert.match(glyph[1], /#searchcap \{ width: var\(--pill-h\); \}/, 'a circle like the others; the button stays');
  assert.doesNotMatch(glyph[1], /#searchcap \{ display: none/, 'search is never removed');
  assert.doesNotMatch(partial, /#chrome:has\(#capslot \.kit-capsule\)[^{]*\.tb-textbtn-label/, 'measured: Journal keeps its word while a capsule shows');
});

test('R133: two capsules draw as rings at every width; up to 1348 the search is its glyph and Journal its icon', () => {
  const two = '#chrome:has(#capslot .kit-capsule ~ .kit-capsule)';
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Unconditional (outside any media block): no width keeps two word forms.
  const outside = media.reduce((css, b) => css.replace(b.body, ''), partial);
  assert.match(outside, new RegExp(`${esc(two)} #capslot \\.kit-capsule :is\\(\\.kit-capsule__title, \\.kit-capsule__n\\) \\{ display: none; \\}`));
  const rung = at(1348);
  assert.ok(rung, 'the 1348px rung exists');
  assert.match(rung.body, new RegExp(`${esc(two)} #searchcap :is\\(\\.srch-ph, \\.kbd\\) \\{ display: none; \\}`));
  assert.match(rung.body, new RegExp(`${esc(two)} #searchcap \\{ min-width: 0; width: var\\(--pill-h\\); \\}`), 'search stays, as a circle');
  assert.match(rung.body, new RegExp(`${esc(two)} #utilcap \\.tb-textbtn-label \\{ display: none; \\}`));
  assert.doesNotMatch(rung.body, /#searchcap \{ display: none/, 'search is never removed');
});

test('R130: without a capsule, Journal draws as its icon before the pill would go, then the search as its glyph (sidebar open only)', () => {
  const band = (lo, hi) => partial.match(new RegExp(`@media \\(min-width: ${lo}px\\) and \\(max-width: ${hi}px\\) \\{([\\s\\S]*?)\\n\\}`));
  const journal = band(1100, 1195);
  const search = band(1100, 1141);
  assert.ok(journal && search, 'both bands exist');
  assert.match(journal[1], /html:not\(\[data-rail="collapsed"\]\) #chrome:not\(:has\(#capslot \.kit-capsule\)\) #utilcap \.tb-textbtn-label \{ display: none; \}/);
  assert.match(journal[1], /#journalcap \{ width: var\(--pill-h\); \}/);
  assert.match(search[1], /#chrome:not\(:has\(#capslot \.kit-capsule\)\) #searchcap \.kbd \{ display: none; \}/);
  assert.ok(partial.indexOf('(max-width: 1195px)') < partial.indexOf('(max-width: 1141px)'), 'Journal first, then the search');
  const scope = read(path.join(path.dirname(PARTIAL), '13-shell-scope.css'));
  // Plan D fix wave S7-F: a 1100-1199 band came back in the scope partial,
  // but only for the bar's R140 sideways box while a scope is set; it never
  // hides the pill.
  const band1199 = stripComments(scope).match(/@media \(min-width: 1100px\) and \(max-width: 1199px\) \{([\s\S]*?)\n\}/);
  assert.ok(!band1199 || !/#freshcap/.test(band1199[1]), 'the 1100-1199 pill hide is gone');
  if (band1199) assert.match(band1199[1], /#chrome:has\(#scopecap \.scope-bar__clear\) #scopecap \.scope-bar__tabs \{/);
});

test('the Journal and search buttons carry their names as tips (the icon-only forms still say them)', () => {
  const SHELL = read(path.join(path.dirname(PARTIAL), '..', 'layout', 'shell.js'));
  assert.match(SHELL, /aria-label="Search or jump to \(⌘K\)"[\s\S]{0,160}\$\{tip\('Search or jump to', \{ keys: \['⌘', 'K'\] \}\)\}>/);
  assert.match(SHELL, /aria-label="Journal" aria-expanded="\$\{journalOpen \? 'true' : 'false'\}"\$\{tip\('Journal'\)\}>/);
});

test('1000px sheds the workspace name to an avatar-only circle — the switcher stays reachable, nothing leaves the DOM', () => {
  const rung = at(1000);
  assert.ok(rung, 'the 1000px rung exists');
  assert.match(rung.body, /#wscap \.wsname,[\s\S]*?display\s*:\s*none/, 'the name hides at 1000px; the full name is one click away in its own menu, where it was already legible');
  assert.match(rung.body, /#wscap \.wspill\s*\{[^}]*width\s*:\s*30px/, 'the pill collapses to a 30px avatar-only circle, matching the .iconbtn footprint');
});

// 2026-09-24 optimize-16 U16: the tab-pill paddings left these rungs with the
// island (the sidebar rows are not in the bar); the band still tightens.
test('780px and 620px tighten the chrome band, without ever hiding a control', () => {
  const r780 = at(780);
  assert.ok(r780, 'the 780px rung exists');
  assert.match(r780.body, /#chrome\s*\{[^}]*gap\s*:\s*10px/);
  assert.doesNotMatch(r780.body, /#tabs \.tab/, 'no island pill is re-padded in the bar any more');
  const r620 = at(620);
  assert.ok(r620, 'the 620px rung exists');
  assert.doesNotMatch(r620.body, /#tabs \.tab/);
  // 2026-09-25 optimize-16 w1d: the pill left the bar, so 620 only tightens the band.
  assert.doesNotMatch(r620.body, /activity-pill/, 'no pill is left to tighten');
  assert.match(r620.body, /#chrome\s*\{[^}]*--chrome-x\s*:\s*10px/);
});

test('no rung ever hides a primary route — the island has no fold, unlike the retired topbar\'s More menu', () => {
  for (const block of media) {
    assert.doesNotMatch(
      block.body,
      /#tabs\s+\.tab[^{]*\{[^}]*display\s*:\s*none/,
      `the <=${block.maxWidth}px rung must not hide a tab pill — density floor: the island draws exactly `
        + 'five pills at every width'
    );
  }
});

test('the island has no More menu — the retired overflow vocabulary does not exist in this file', () => {
  assert.doesNotMatch(partial, /\.tb-more-btn/, 'no `.tb-more-btn` — the fold this class implemented is retired');
  assert.doesNotMatch(partial, /\.tb-more-menu/, 'no `.tb-more-menu` — at <=560px the rail goes two rows instead of a bottom sheet');
  assert.doesNotMatch(partial, /\.tb-route-btn/, 'no `.tb-route-btn` — the retired flow topbar\'s route-button class');
});

// A111: the two-row rung moved 560 → 1180 (derivation in the ladder test
// above). Every substantive assertion below is unchanged — this is the same
// contract ("the rail goes two rows and keeps every capsule"), pinned at the
// width where this tree's right group actually reaches the island.
// 2026-09-24 optimize-16 U16: INVERTED. The two-row rung existed because the
// right group overflowed onto the centre island; with the island gone the bar
// is one row at every width and `--chrome-h` stays the single-pill band.
test('the bar is one row at every width — no two-row rung, no centre group', () => {
  assert.equal(at(1180), undefined, 'the retired two-row rung is gone');
  assert.doesNotMatch(partial, /--chrome-h\s*:\s*calc\(var\(--chrome-top\)\s*\+\s*var\(--pill-h\)\s*\*\s*2/,
    'the chrome band never doubles');
  assert.equal(topLevelRule(partial, '.cx-c'), null, 'no centre group rule survives');
});

// ── Generated bundle + house rules ─────────────────────────────────────────

test('the fix reached the GENERATED bundle (npm run build:css was run)', () => {
  // styles.css is generated by scripts/build-css.mjs; a partial-only edit is a
  // no-op in the app until it is rebuilt.
  // 2026-09-24 optimize-16 U16: the two-group bar (needs `npm run build:css`).
  assert.match(bundle, /#chrome\s*\{[^}]*grid-template-columns\s*:\s*minmax\(0,\s*1fr\)\s+auto/);
  assert.match(bundle, /@media\s*\(\s*max-width\s*:\s*1000px\s*\)/);
  assert.match(bundle, /@media\s*\(\s*max-width\s*:\s*560px\s*\)/);
  // 2026-09-25 optimize-16 w1d: the activity pill left the bar; the Search
  // capsule is the trailing group's lead control.
  assert.match(bundle, /#searchcap\s*\{/);
  assert.match(bundle, /#dragstrip\s*\{[^}]*-webkit-app-region\s*:\s*drag/);
});

test('02-shell-topbar.css stays tokens-only — no hardcoded hex colors', () => {
  assert.doesNotMatch(partial, /#[0-9a-fA-F]{3,8}\b/, 'every color is a var(--token) or a color-mix over one');
});

test('the -webkit-app-region drag contract matches the frameless-window strip, not the old edge-to-edge bar', () => {
  // FR-3: the floating chrome has no natural drag region of its own (unlike
  // the retired edge-to-edge topbar), so an invisible 12px strip at the
  // window's top edge carries the drag region, and every capsule/popover is
  // explicitly no-drag so it can never become an accidental drag handle.
  // There is no `.tb-routes` in the island — the contract rail is itself
  // `pointer-events:none`, and the page is clicked THROUGH the gaps.
  assert.match(partial, /#dragstrip\s*\{[^}]*-webkit-app-region\s*:\s*drag/);
  assert.match(partial, /\.cpill,\s*\.pop,\s*\.tb-nodrag\s*\{[^}]*-webkit-app-region\s*:\s*no-drag/);
  assert.doesNotMatch(partial, /\.tb-routes/, 'the retired flow topbar\'s `.tb-routes` no-drag rail does not exist — the island has no such class');
});
