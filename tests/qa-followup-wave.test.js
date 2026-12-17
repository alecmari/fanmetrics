'use strict';

// qa-followup-wave.test.js — regression guards for the follow-up fix wave
// (2026-07-26), the pass that took the newly-adjudicated confirmed findings
// from QA-AUDIT-REPORT §6.4 plus the PX-mid-* re-verify's still-present list.
//
// Same discipline as qa-pixel-remediation.test.js: each test states the DEFECT
// it exists to catch, not just the expectation, so a later reader can tell
// whether an intentional redesign invalidated it or whether the bug is back.
// The `.btn-ghost` / `.sr-only` guards live in btn-family-css-coverage.test.js;
// the month-grid tint ceiling is pinned in timeline-screen.test.js beside the
// tint assertion it amends.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'renderer', 'social');
const read = (rel) => fs.readFileSync(path.join(RENDERER, rel), 'utf8');
const rendererUrl = (rel) => 'file://' + path.join(RENDERER, rel);

// Comments stripped so PROSE DESCRIBING A DEFECT can never satisfy — or trip —
// an assertion about live code. Several fixes below are commented with the exact
// expression they removed, which is precisely the string the "must be gone"
// assertions search for; without this they would all fail on their own evidence.
function stripJs(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      if (end === -1) break;
      i = end;
      continue;
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}
const readCode = (rel) => stripJs(read(rel));
// CSS comments stripped the way the spec tokenizer does, so prose describing a
// defect can never satisfy an assertion about live declarations.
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

// ─────────────────────────────────────────────────────────────────────────────
// PITCH DESK
// ─────────────────────────────────────────────────────────────────────────────

test('PD-16: a provenance badge that FOLLOWS text is separated from it', () => {
  // DEFECT: `.prov-badge` is inline-flex with an internal gap and had no outside
  // margin, and `.playlist-date` is `white-space: nowrap`, so every row of the
  // Pitch Desk log read "2026-07-04From capture" / "2025-12-20Manual" as one
  // token. 15 of 15 rows on the agency capture.
  const css = stripComments(read('styles/05-provenance.css'));
  assert.match(
    css,
    /\.prov-badge:not\(:first-child\)\s*\{[^}]*margin-left:\s*var\(--space-2\)/,
    'a badge that follows something must carry its own separation'
  );
  // …and the one container that already gaps its children must not double up.
  assert.match(
    css,
    /\.rd-row\s*>\s*\.prov-badge:not\(:first-child\)\s*\{[^}]*margin-left:\s*0/,
    'chart-cells rankedDelta rows gap their own children — no 18px seam there'
  );
});

test('PD-3 + PD-19: the log count is the rows on screen, over the total, with no hardcoded window', async () => {
  // 2026-09-25 optimize-16 w2b1 (u25): the log is the Pitching screen's Log tab (log-view.js).
  const src = readCode('screens/music/pitching/log-view.js');
  assert.ok(!/pitches · 90 days/.test(src), 'the hardcoded count+window string must be gone');
  assert.match(src, /const rows = applyFilter\(all, filter, sort\);/, 'the count is of the FILTERED rows');
  assert.match(src, /`\$\{fmtCount\(rows\.length\)\} of \$\{fmtCount\(all\.length\)\} pitches`/, 'and names the total as its denominator');
  const { windowLabel } = await import(rendererUrl('screens/music/pitching/compute.js'));
  assert.equal(windowLabel(undefined), 'all time', 'an absent window is All time, not 90 days');
});

test('PD-19: a filter that matches nothing is never "no pitches"', () => {
  const src = readCode('screens/music/pitching/log-view.js');
  // 1.9 Plan D Task 11a: the line is the kit table's empty state.
  assert.match(src, /all\.length \? 'No pitch matches these filters\.' : 'No pitches logged yet\.'/);
});

test('PD-25: "today" is the LOCAL calendar day, never the UTC one', async () => {
  // DEFECT: `new Date().toISOString().slice(0, 10)` was used as today in three
  // places. West of Greenwich that stamps TOMORROW's date on anything logged
  // after ~17:00 — and the Log-pitch modal writes that date to SQLite and the
  // artist-facing digest reprints it. Captured at 21:54 PDT on 2026-07-25, the
  // modal pre-filled 07/26/2026.
  const { toLocalYmd } = await import(rendererUrl('screens/music/pitching/compute.js'));
  // A local instant late in the day must yield ITS OWN date, whatever UTC says.
  const d = new Date(2026, 6, 25, 21, 54, 0); // 2026-07-25 21:54 local
  assert.equal(toLocalYmd(d), '2026-07-25');
  const early = new Date(2026, 0, 1, 0, 5, 0);
  assert.equal(toLocalYmd(early), '2026-01-01', 'zero-padding holds at the year boundary');
  for (const rel of ['screens/music/pitching/compute.js', 'screens/music/pitching/view.js']) {
    assert.ok(
      !/new Date\(\)\.toISOString\(\)\.slice\(0, ?10\)/.test(readCode(rel)),
      `${rel} must not ask UTC what day it is`
    );
  }
});

test('PD-26: credits reach the write path, and an unidentifiable pitch is refused', () => {
  // DEFECT: `credits` was already on the IPC contract and the renderer never
  // sent it, so every hand-logged acceptance entered the cost-per-placement
  // maths as a FREE placement. And platform was the ONLY required field, so a
  // pitch with no track, playlist or curator saved — and then rendered as the
  // "Imported result — curator details not captured" husk row.
  const handlers = read('screens/music/pitching/handlers.js');
  const call = handlers.slice(handlers.indexOf('playlisting.addPitch({'), handlers.indexOf('} catch (err) {', handlers.indexOf('playlisting.addPitch({')));
  assert.match(call, /\bcredits,/, 'credits must be sent with the pitch');
  assert.match(
    handlers,
    /if \(!trackTitle && !playlistName && !curatorName\)/,
    'at least one identifying field is required'
  );
  const view = read('screens/music/pitching/view.js');
  assert.match(view, /data-field="credits"/, 'the modal offers a credits field');
  assert.match(view, /lp-foot-note/, 'the spec §8 provenance footer note is present');
});

test('PD-22: a multi-artist workspace gets a target PICKER, not an arbitrary pick', () => {
  // 2026-09-25 optimize-16 w2b1 (u25): the row actions live in the Log (log-view.js).
  const view = readCode('screens/music/pitching/log-view.js');
  assert.ok(!/const target = otherArtists\[0\];/.test(view), 'the index-0 heuristic must be gone');
  assert.match(view, /others\.length === 1/, 'one other artist → the named button (no choice to make)');
  assert.match(view, /select\('pitch-row-reassign'/, 'two or more → a picker');
  const handlers = read('screens/music/pitching/handlers.js');
  assert.match(handlers, /target\.tagName === 'SELECT'/, 'the handler reads the chosen option');
});

test('PD-23: both Pitch Desk dialogs have a keyboard floor', () => {
  // DEFECT: both declared `role="dialog" aria-modal="true"` and honoured none
  // of it — focus stayed on <body>, Tab walked the page behind them, and
  // neither appeared in app.js's Escape cascade (which has twelve branches).
  const handlers = read('screens/music/pitching/handlers.js');
  assert.match(handlers, /installDialogFocusTrap\('\.lp-modal'\)/);
  assert.match(handlers, /installDialogFocusTrap\('\.pd-digest-drawer'\)/);
  assert.match(handlers, /focusFirstIn\('\.lp-modal', '\.lp-body \.lp-input'\)/, 'focus the first FIELD, not the close ✕');
  assert.match(handlers, /focusFirstIn\('\.pd-digest-drawer'\)/);
  const app = read('app.js');
  assert.match(app, /event\.key === 'Escape' && state\.playlistingLogPitchOpen/);
  assert.match(app, /event\.key === 'Escape' && state\.pitchdeskDigestOpen/);
  assert.match(
    app,
    /state\.playlistingLogPitchOpen\)\s*\{\s*\n\s*if \(state\.playlistingLogPitchBusy\) return;/,
    'Escape must refuse while a save is in flight (mirrors the importState branch)'
  );
});

test('PD-28: the inline status select reads as editable', () => {
  // 2026-09-25 optimize-16 w2b1 (u25): the hand-set status lives in the Log (log-view.js) and is
  // tinted by 22-music-pitch.css.
  const view = readCode('screens/music/pitching/log-view.js');
  assert.match(view, /select\('pitch-status-update', STATUS_OPTIONS/, 'the status control is the shared dropdown');
  const css = stripComments(read('styles/22-music-pitch.css'));
  for (const variant of ['accepted', 'pending', 'rejected']) {
    assert.match(css, new RegExp(`\\.ptc-st--${variant} \\.sa-dd-btn\\s*\\{[^}]*color:`), `${variant} tone is styled`);
  }
});


test('PD-36: the dataset fabricator cannot produce "undefined · N" playlists', () => {
  // DEFECT: `fnv1a` returns a uint32; `seed >> 3` coerces to int32 first, so any
  // seed >= 2^31 went negative, the modulo went negative, and the lookup was
  // `undefined` — glued into `${playlist} · ${…}`. 127 of 300 agency
  // pitch_submissions (42%) and 24 of 70 pitch_status_events carried it, and it
  // printed in the artist-facing digest draft.
  const fab = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'fabricate-qa-datasets.cjs'), 'utf8');
  assert.ok(!/PLAYLISTS\[\(seed >> 3\)/.test(fab), 'the signed shift must be gone');
  assert.match(fab, /PLAYLISTS\[\(seed >>> 3\)/, 'unsigned shift keeps the index in range');
  // Prove the arithmetic, not just the character: the old form is negative for
  // any seed at or above 2^31, the new one never is.
  const hostile = 0xF0000000; // a real fnv1a output shape
  assert.ok((hostile >> 3) % 5 < 0, 'the old expression really did go negative');
  assert.ok((hostile >>> 3) % 5 >= 0, 'the new one cannot');
});

// ─────────────────────────────────────────────────────────────────────────────
// PLATFORM PAINT / MARKS
// ─────────────────────────────────────────────────────────────────────────────

test('PX-empty-22: platformMark asks the right table about its own capability', async () => {
  // DEFECT: `platformMark` gated on `BRAND_PATHS[base]`, but Instagram and
  // TikTok carry their brand treatment INLINE in platformBrandGlyph and have no
  // BRAND_PATHS key — so it fell back to a letter tile for exactly the two
  // platforms whose real logos exist. Today's Briefing grid drew Facebook,
  // Spotify, X and YouTube as logos beside a pink "IG" and a teal "TT" tile:
  // two icon vocabularies inside ONE component.
  const mod = await import(rendererUrl('components/platform.js'));
  assert.equal(typeof mod.hasBrandMark, 'function', 'the capability question has one answer');
  for (const p of ['instagram', 'tiktok', 'spotify', 'youtube', 'facebook']) {
    assert.equal(mod.hasBrandMark(p), true, `${p} has a real brand mark`);
  }
  // The mark and the glyph must agree for every platform that has one.
  for (const p of ['instagram', 'tiktok']) {
    assert.equal(
      mod.platformMark(p, 18),
      mod.platformBrandGlyph(p, 18),
      `${p} must get its logo through platformMark, not a monogram tile`
    );
  }
  // Deliberately NOT widened: the pitch platforms stay monogram chips here (the
  // Sync table's identity-tile law — see the BRAND_PATHS header comment).
  assert.equal(mod.hasBrandMark('groover'), false);
});

test('PX-agency-22: chart series paint from the PAINT channel, with brand hex as the fallback', async () => {
  // DEFECT: two charts on the SAME route painted one platform two colours —
  // Source mix drew Apple Music from `--pf-apple` (magenta) while the release
  // chart two scrolls below drew `platformBrandHex('apple')` (#FC3C44, red).
  // components/platform.js documents charts→paint; chart-core.js's own comment
  // asserted the opposite. The paint channel wins: it is contrast-tuned per
  // theme AND publishes a dash + mark shape, so colour is never the only signal.
  const { platformStroke } = await import(rendererUrl('components/chart-core.js'));
  const apple = platformStroke('apple');
  assert.match(apple, /^var\(--pf-apple,/, 'the paint token leads');
  assert.match(apple, /#FC3C44\)$/i, 'the brand hex rides along as the CSS fallback');
  // C-17 totality: an unknown platform still yields a usable colour string.
  const unknown = platformStroke('unknown-platform-xyz');
  assert.equal(typeof unknown, 'string');
  assert.ok(unknown.length > 0);
  // And the contradicting claim is gone from the source.
  assert.ok(
    !/so a platform's line matches its legend dot \/ brand glyph everywhere/.test(read('components/chart-core.js')),
    'the superseded contract comment must not survive to mislead the next reader'
  );
});

test('PX-agency-21 / PX-empty-27: the release legend can express what the plot encodes', () => {
  // DEFECT: the swatch was `platformDot(l.platformKey, 10)` — a solid dot from
  // the IDENTITY channel. When the resolver separated two same-hue series by
  // DASHING one, both legend swatches stayed plain solid circles while the plot
  // drew one solid and one dash-dotted: the mapping was unrecoverable.
  const src = read('screens/music/release/view.js');
  assert.ok(!/\$\{platformDot\(l\.platformKey, 10\)\}/.test(src), 'the solid identity dot must be gone');
  assert.match(src, /function swatchFor\(platformKey, dashed\)/);
  assert.match(src, /repeating-linear-gradient/, 'a dashed series gets a striped swatch');
  assert.match(src, /platformPaintShape\(platformKey\)/, 'the swatch carries the canonical mark shape too');
  // The dash state is DERIVED from the plot's own resolver, never guessed.
  assert.match(src, /function dashedPlatformKeys\(chart, scale\)/);
  assert.match(src, /disambiguateSeries\(built\)/);
  // …and the plot itself paints from the paint channel.
  assert.match(src, /color: platformPaintVar\(s\.platformKey, platformColor\(s\.platformKey\)\)/);
});

// ─────────────────────────────────────────────────────────────────────────────
// DATA HONESTY — LABELS AND DENOMINATORS
// ─────────────────────────────────────────────────────────────────────────────

test('PX-agency-29 / PX-edge-20: a pooled figure is never printed bare as "followers"', () => {
  // DEFECT: `${persona.followersDisplay} followers` — on agency that read
  // "6 accounts · 33,599,072 followers" for a roll-up that includes Spotify's
  // MONTHLY LISTENERS. The same number is "reach" on Roster and "TOTAL REACH"
  // on Export; a DIFFERENT number (27,461,208, the follower-only total) wore
  // the same word on Timeline and Today.
  const src = readCode('screens/settings/personas.js');
  assert.ok(!/\$\{escapeHtml\(persona\.followersDisplay\)\} followers/.test(src), 'the bare label must be gone');
  assert.match(src, /function _poolTotalHtml\(persona(, social = \[\])?\)/); // signature gained a `social` list (hover-detail work)
  assert.match(src, /mixed \? 'pooled reach' : \(SUBSCRIBER_BASES\.has\(lone\) \? 'subscribers' : 'followers'\)/, 'the word follows what the figure IS');
  assert.match(src, /Followers and monthly listeners pooled:/, 'the Export composition disclosure is reused verbatim');
  // The composition itself is derived beside the sum, so the note cannot drift.
  const adapter = read('adapters/personas-adapter.js');
  assert.match(adapter, /reachMembers/);
  assert.match(adapter, /poolsListeners/);
  assert.match(adapter, /pl\.followers != null && Number\.isFinite\(pl\.followers\)/, 'only contributors are listed');
});

test('PX-indie-23: a partial denominator is disclosed, and an observed zero counts', () => {
  // DEFECT ONE: the tiles printed "Total views 4.8K" and "Avg engagement 4.7%"
  // from 2 of 3 posts, under a note reading "Showing 3 of 3 posts", with no
  // qualifier — the file has extensive honesty machinery for the WHOLLY
  // inapplicable case and none for the partial one, which is more common.
  // DEFECT TWO (unfiled): the mean's `v > 0` filter dropped a GENUINE measured
  // 0.0% engagement, biasing the average upward by exactly the worst posts.
  const src = readCode('screens/content/library/adapter.js');
  assert.ok(
    !/Number\.isFinite\(v\) && v > 0/.test(src),
    'an observed zero is data, not a missing value'
  );
  assert.match(src, /\.filter\(\(v\) => Number\.isFinite\(v\)\)/);
  assert.match(src, /function reportingSub\(reportingCount, existingSub\)/);
  assert.match(src, /based on \$\{formatFullNumber\(reportingCount\)\} of \$\{formatFullNumber\(postCount\)\} posts/);
  assert.match(
    src,
    /const listIsWholePopulation = list\.length > 0 && list\.length === postCount;/,
    'a PAGE of a larger set must not state a population denominator'
  );
});

// 'PX-indie-28: Audience states what it counts and names what it pooled' —
// RETIRED WITH THE TREE (U4.3/U1.1b): screens/audience/view.js is deleted
// outright (G3 absorb-then-retire ruling). No surviving surface to repoint to.


// 'PX-mid-18: a cross-midnight activity feed cannot read backwards' —
// RETIRED WITH THE TREE (U4.3/U1.1b): screens/data/scrapers/adapter.js is
// deleted outright (R3). No surviving surface to repoint to.


// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/view.js (deleted runtime orphan)

// ─────────────────────────────────────────────────────────────────────────────
// CHARTS AND EXPLORE
// ─────────────────────────────────────────────────────────────────────────────

// 'PX-edge-19: a huge Δ7d prints in budget and keeps the exact figure' —
// RETIRED WITH THE TREE (U4.3/U1.1b): screens/data/scrapers/view.js and
// styles/20-scrapers.css are both deleted outright (R3). No surviving
// surface to repoint to.

test('PX-mid-5: an endpoint label pinned to the top of a plot still clears its own stroke', () => {
  // DEFECT: the flipped chip's lift was `Math.max(padT + LBL_FS, ly - LINE_H)`,
  // which CLAMPS at the top of the plot — so a chip whose endpoint sits near the
  // top got no clearance at all. The endpoint of a growth series IS the maximum,
  // so that is the common case, not an edge one: Export's "140,801" resolved to
  // a 3px offset and the stroke and two marker dots ran through the digits.
  const src = readCode('components/chart-lines.js');
  assert.ok(
    !/let ty = flip \? Math\.max\(padT \+ LBL_FS, ly - LINE_H\) : ly;/.test(src),
    'the top-clamped lift must be gone'
  );
  assert.match(src, /const roomAbove = ly - \(padT \+ LBL_FS\);/);
  assert.match(src, /const roomBelow = \(padT \+ plotH\) - ly;/);
  assert.match(src, /else if \(roomBelow >= LINE_H\) ty = ly \+ LINE_H;/, 'a top-pinned chip goes below instead');
  // …and running out of room downward must not fall back onto the stroke.
  assert.ok(
    !/if \(ty > padT \+ plotH\) ty = ly; \/\/ never push off the bottom of the plot/.test(src),
    'the `ty = ly` fallback reinstated the exact overprint'
  );
  assert.match(src, /const tx = flip \? \(width - 2\) : lx \+ 6;/, 'a flipped chip spends the right margin first');
});

test('EX-11: the readout describes the whole snapped instant, and survives a background render', () => {
  // DEFECT (a): the snap already crosses every series with a full-height
  // crosshair, then printed ONE hit's value — promising a comparison it did not
  // deliver. DEFECT (b): app.js called hideTooltip() at the top of EVERY render
  // and nothing re-showed it, so a render the user did not cause erased the
  // reading out from under a motionless cursor.
  //
  // NOTE for a future fixer: do NOT "add a nearest-x crosshair" here. Snapping
  // and the crosshair have shipped since 97122e5; the filed text was wrong about
  // that leg and following it would rebuild working code.
  const src = read('components/chart-tooltip.js');
  assert.match(src, /function siblingHitsAt\(svg, hit\)/);
  assert.match(src, /const rows = siblings\.map\(\(h\) => _rowHtml\(h, h === hit\)\)\.join\(''\);/);
  assert.match(src, /export function hideTooltipForRender\(\)/);
  assert.match(src, /export function restoreTooltipAfterRender\(\)/);
  // The restore is conditional on it being the SAME reading — never a resurrection.
  assert.match(src, /if \(\(hit\.getAttribute\('data-cs'\) \|\| ''\) !== want\.seriesName\) return;/);
  assert.match(src, /if \(\(hit\.getAttribute\('data-cl'\) \|\| ''\) !== want\.label\) return;/);
  const app = read('app.js');
  assert.match(app, /hideTooltipForRender\(\);/);
  assert.match(app, /restoreTooltipAfterRender\(\);/);
});

// EX-12: REMOVED, 2026-08-18 (FR-14-TESTS, SD-U50-1 equal-strength
// transcription). ORIGINAL DEFECT this test pinned the fix for: the shell
// already rendered a global "Scoped to <window>" chip with a ✕, and
// Explore's RETAINED-BUILDER rail also rendered its own "Scoped to <label>"
// + "Clear" — two controls, one scope — plus a range-pill active-state bug
// (a brushed scope left a stale pill showing "active"). FR-14-CODE
// (2026-08-18) deleted the entire retained-builder region (`renderBuilderBody`
// + ~24 helpers, SD-U50-1 CLOSED, SCOPE-DEBT.md) that carried both the
// `.expl-scope-note`/`scope-clear` markup this test asserted ABSENT and the
// `.expl-pill`/`is-overridden` range-pill logic this test asserted PRESENT.
// `grep -c 'expl-scope-note\|scope-clear\|expl-pill\|is-overridden'
// screens/explore/view.js` is 0 — the ported chassis's own scope row
// (`question-bar.js`'s `renderScopes()`, `.xscopes`/`.xscope`) is a
// different presentation with no restated window text and no range-pill
// mechanism at all, so the two-controls-one-scope defect this test guarded
// against cannot recur on the current surface (there is nothing left on the
// rail to duplicate the shell's own scope chip with). No surviving
// counterpart to transcribe onto. Reverting is the only way this test's own
// assertions could pass again, matching the FR-14-CODE closeout report's
// framing of this whole class of red as "expected, not a defect."

// 'EX-10: a canvas-mode switch lands at the top, not mid-document' —
// RETIRED WITH THE SURFACE (S9 · U1). The defect was specific to Explore's
// four CANVAS MODES (overlay / multiples / ranked / compare), which produced
// documents of very different heights under one route, so the shell's numeric
// scroll restore dropped the reader mid-layout.
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3 deletes the mode switcher
// outright ("chart modes are the anti-pattern E-1 removes"), and with it
// `_scrollToTopAfterModeSwitch` and the `explore-set-mode` action that called
// it. There is nothing left on the screen that changes the document's height
// without changing the route.
//
// The equivalent guard on the SURVIVING surface is already green and is not
// weakened by this retirement: `_scrollCanvasToTop()` (still in
// screens/explore/handlers.js) does the same job for the `pick` / `a-askwhy`
// family switches, which are the current way the canvas becomes a different
// document.


// PX-empty-28 / PX-mid-14 (the month-grid heat-ramp contrast ceiling and the
// legend-above-the-grid ordering) RETIRED at RUL-07 (docs/v5-redesign/
// PORT-CAMPAIGN, W4): Timeline is killed — renderer/social/screens/timeline/
// month-view.js and styles/20-timeline.css, the two files both assertions
// read, are DELETED, and do not return without a new ruling. Content's own
// calendar (renderer/social/screens/content/calendar.js, U-33,
// CONTENT-CALENDAR.html) is not a repoint target — it encodes daily post
// volume as a bar-fill height (`.dfill`, scaled by count vs. the month's
// tallest day), not a tinted day-number heat ramp, so there is no surviving
// "tint vs. ink contrast" or "legend above the grid" mechanic to pin here.

test('PX-mid-17: a scraper failure reads as condition, consequence and next step', () => {
  // DEFECT: the Recent-activity row surfaced the engine's own words in a
  // --bad-tinted lozenge — "Navigation timeout of 60000 ms exceeded" — with an
  // unlabelled "×" as the only adjacent control.
  const src = read('lib.js');
  assert.match(src, /didn't respond in time — nothing was collected; the next sweep retries\./);
  assert.match(src, /was unreachable — nothing was collected; the next sweep retries\./);
  assert.match(src, /returned a server error — nothing was collected; the next sweep retries\./);
});
