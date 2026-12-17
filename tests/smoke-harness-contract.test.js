'use strict';

// tests/smoke-harness-contract.test.js — UNIT 9 (bucket H,
// UNIT-9-BUILD-BRIEF.md §7.1/§7.2).
//
// WHY THIS FILE EXISTS
//
// `tests/smoke-electron.cjs` is the only gate that looks at the LIVE DOM, and
// its verdicts are only as good as its tables. Every failure this campaign
// has actually shipped in that harness was a TABLE failure, not a logic one:
//   • unit 8: a design marker (`.set-subnav`) that named a class the restyle
//     had deleted, so the check passed on chrome while the body was missing;
//   • unit 8: two pseudo-routes that resolved to the same screen, so a
//     screenshot was reviewed as Settings when it was Connections;
//   • standing: `settings-connections`'s own comment records a marker whose
//     OR-list quietly passed on its surviving member while implying coverage
//     the dead one no longer gave;
//   • U-91-T (W4): the Settings seam flip (`settingsView: 'rail'`) retired the
//     five-segment subbar the pseudo-route table named, and BOTH tables — the
//     section routes and their five design markers — kept naming markup no
//     live branch emits. Same class as the first two, third recurrence.
// All three are detectable WITHOUT launching Electron — they are statements
// about the harness's own tables and about the source of the views those
// tables point at. Every one of them previously cost a full multi-minute sweep
// (or worse, went undetected because the sweep stayed green).
//
// So: `smoke-electron.cjs` now exports its tables and only runs `main()` when
// it is the entry point (`require.main === module`), and this file asserts the
// contract in milliseconds on every `npm test`.
//
// SCOPE, honestly stated. This file cannot prove a selector matches the LIVE
// DOM — only the sweep can do that, and nothing here replaces the pixel gate.
// What it proves is narrower and still worth having: every walked route has a
// marker; every non-route surface has all four recipe halves; and each unit-9
// marker names a class/attribute its own view file actually emits. A marker
// that survives a class rename is exactly the defect this catches.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const harness = require('./smoke-electron.cjs');
const {
  ALL_ROUTES,
  DESIGN_MARKERS,
  SETTINGS_SECTION_ROUTES,
  NON_ROUTE_SURFACES,
  FIXTURE_SURFACES,
  FIXTURE_SURFACE_HOST,
  EXTRA_WIDTHS,
  CAPTURE_WIDTHS,
  PRIMARY_WIDTH,
  RELOAD_DEPENDENT,
  shotPath,
} = harness;

const ROOT = path.resolve(__dirname, '..');

function readRenderer(relative) {
  return fs.readFileSync(path.join(ROOT, 'renderer', 'social', relative), 'utf8');
}

// ---------------------------------------------------------------------------
// (0) Requiring the harness must not launch anything.
// ---------------------------------------------------------------------------

test('requiring the smoke harness is side-effect-free (main() is guarded by require.main)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  assert.match(
    src,
    /if \(require\.main !== module\) return;/,
    'smoke-electron.cjs must return before main() when it is required rather than run — '
    + 'without the guard, `npm test` would launch Electron once per test file that imports it',
  );
  // The CLI route override must be gated the same way: under `node --test
  // tests/*.test.js` a bare process.argv.slice(2) is the list of test files.
  assert.match(
    src,
    /const CLI_ROUTES = require\.main === module \? process\.argv\.slice\(2\) : \[\];/,
    'the CLI route override must read argv only when the harness IS the entry point',
  );
  assert.ok(
    ALL_ROUTES.every((r) => !r.includes('/') && !r.endsWith('.js')),
    `ALL_ROUTES leaked the test runner's argv: ${ALL_ROUTES.slice(0, 3).join(', ')}`,
  );
});

// ---------------------------------------------------------------------------
// (0b) An externally-killed run must say so, and every run must state how long
// it took.
//
// UNIT 10 GATE REMEDIATION. Four gate runs (8R, 9, the fix wave, 10) were
// reported RED as "the Electron app exited mid-run" when the caller's timeout
// had killed them. The harness could not be read any other way: it printed no
// wall clock, so "died 20s in" (a real crash) and "died 5m29s into a ~6m
// sweep" (a kill) produced identical-looking logs, and node exits silently on
// SIGTERM, so the log simply stopped at whichever route was mid-capture — and
// the next reader diagnosed THAT ROUTE. Unit 10 burned its whole 3-retry
// budget on a phantom `meeting`-route defect this way.
//
// These assertions are about the harness's own reportability, which is the
// only part of "was this a crash or a kill?" that can be settled without
// launching Electron.
// ---------------------------------------------------------------------------

test('an externally-killed sweep announces itself, and the signal handlers stay behind the require.main guard', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');

  const guardAt = src.indexOf('if (require.main !== module) return;');
  assert.ok(guardAt > 0, 'the require.main guard must exist (see the test above)');

  for (const sig of ['SIGTERM', 'SIGINT']) {
    const at = src.indexOf(`'${sig}'`);
    assert.ok(at > 0, `the harness must handle ${sig} — node exits silently on it by default, `
      + 'which is how an external kill gets mis-read as an app crash at whatever route was mid-capture');
    assert.ok(
      at > guardAt,
      `the ${sig} handler must be registered BELOW the require.main guard — a handler installed by `
      + "`require` would change the test runner's own signal behaviour",
    );
  }

  assert.match(
    src,
    /SMOKE_KILLED: received/,
    'the signal path must print a distinct SMOKE_KILLED marker — not SMOKE_ABORTED, which claims '
    + 'the APP died, and not silence, which claims nothing at all',
  );
});

test('both terminal paths print the wall clock, and the abort path names the external-kill hypothesis', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');

  assert.match(src, /SMOKE_ELAPSED: /, 'a finished sweep must print how long it took');
  assert.match(
    src,
    /SMOKE_ABORTED: the Electron app exited mid-run \(after \$\{elapsed\}\)/,
    'the app-death abort must carry the elapsed time — the elapsed IS the evidence that separates '
    + 'a crash from a caller timeout',
  );
  assert.match(
    src,
    /the CALLER killed the run/,
    'the abort message must name the external-kill hypothesis; it is the demonstrated cause of '
    + 'every such abort in this campaign so far',
  );

  // The stale "~4 min" figure is what let a 3-minute and two 5.5-minute
  // caller timeouts look generous. The duration must live in ONE named
  // constant that the messages interpolate, so it can never rot in one place
  // while being right in another.
  assert.match(
    src,
    /const EXPECTED_SWEEP_MINUTES = \d+;/,
    'the sweep duration must be a single named constant',
  );
  assert.doesNotMatch(
    src,
    /~4 min|4-minute sweep/,
    'the retired "~4 min" figure predates 30-odd captures added by units 8R/9/10 — it must not '
    + 'survive anywhere a gate runner might read it as a budget',
  );
});

test('populated drill-in claims require an explicit population contract', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  assert.match(src, /SMOKE_EXPECT_POPULATED === '1'/);
  assert.doesNotMatch(src, /process\.env\.SMOKE_USER_DATA_DIR\s*\n\s*\?/,
    'supplying a directory alone does not prove filtered rows are visible');
});

test('the Content post drill establishes both remembered UI axes before querying cards', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  const drill = src.slice(src.indexOf('async function drillInPosts'), src.indexOf('// (Dashboard:'));
  assert.match(drill, /data-action="content-section-set"\]\[data-value="library"/);
  assert.match(drill, /data-action="view"\]\[data-v="posts"/);
  assert.ok(drill.indexOf('data-value="library"') < drill.indexOf('const pickSel'));
  assert.ok(drill.indexOf('data-v="posts"') < drill.indexOf('const pickSel'));
});

// Plan A fix wave D1: picking a card opens the post page (1.6, the one
// grid→post model), not the retired #content-side rail ("Open the real post
// on…" has not been drawn since 1.6). The drill asserts the post page's own
// markers, and each one is checked here against the renderer source, since the
// smoke run itself launches the app.
test('the Content post drill follows the post page, and its selectors exist in the renderer', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  const drill = src.slice(src.indexOf('async function drillInPosts'), src.indexOf('// (Dashboard:'));
  assert.doesNotMatch(drill, /Open the real post on/, 'the retired rail heading');
  assert.doesNotMatch(drill, /getElementById\('content-side'\)/, 'the retired rail host');
  for (const marker of ['.ctnt-card[data-row][data-action="pick"]', '.ctnt-pm', '.ctnt-pm__row.is-cur', '.ctnt-pm__pos', 'data-action="content-pm-back"']) {
    assert.ok(drill.includes(marker), `the drill uses ${marker}`);
  }
  assert.match(drill, /\^\(\\d\+\) of \(\\d\+\)\$/, 'the "N of M" heading is read as numbers');
  const dir = path.join(__dirname, '..', 'renderer', 'social', 'screens', 'content');
  const renderer = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  // 1.9 Task 7: the card is the list row itself (Enter opens, Space Peeks).
  assert.match(renderer, /<li class="ctnt-card\$\{isSel \? ' is-sel' : ''\}" data-row data-action="pick" data-i=/, 'posts.js: the grid card');
  assert.match(renderer, /<div class="ctnt-pm\$\{/, 'posts.js: the post page');
  assert.match(renderer, /class="ctnt-pm__row\$\{on \? ' is-cur' : ''\}" data-action="pick" data-i=/, 'post-nav.js: the current rail row');
  assert.match(renderer, /class="ctnt-pm__pos n">\$\{e\(`\$\{n\.at \+ 1\} of \$\{n\.total\}`\)\}/, 'post-nav.js: the "N of M" heading');
  assert.match(renderer, /data-action="content-pm-back"/, 'post-nav.js: ‹ Content');
});

// ---------------------------------------------------------------------------
// (1) Table completeness — every walked capture has a marker.
// ---------------------------------------------------------------------------

test('every route in the default walk has a DESIGN_MARKERS entry', () => {
  for (const route of ALL_ROUTES) {
    const marker = DESIGN_MARKERS[route];
    assert.ok(
      typeof marker === 'string' && marker.trim().length > 0,
      `route '${route}' is walked and screenshotted but has no design marker — the capture would `
      + `be saved with nothing asserting that the screen it names actually rendered`,
    );
  }
});

test('every fixture capture name has a marker AND resolves to a real non-route surface recipe', () => {
  for (const name of FIXTURE_SURFACES) {
    assert.ok(DESIGN_MARKERS[name], `fixture capture '${name}' has no design marker`);
    const host = FIXTURE_SURFACE_HOST[name];
    assert.ok(host, `fixture capture '${name}' has no host surface in FIXTURE_SURFACE_HOST`);
    assert.ok(
      NON_ROUTE_SURFACES[host],
      `fixture capture '${name}' maps to host '${host}', which has no recipe`,
    );
    assert.ok(
      ALL_ROUTES.includes(host),
      `fixture capture '${name}' re-photographs '${host}', which must itself be walked so the two `
      + `captures can be compared — that comparison is the only proof the fixtures flag reached the adapter`,
    );
  }
});

test('every EXTRA_WIDTHS route is a walked route with a marker, and its extra widths are genuinely extra', () => {
  for (const [route, widths] of Object.entries(EXTRA_WIDTHS)) {
    assert.ok(ALL_ROUTES.includes(route), `EXTRA_WIDTHS names '${route}', which is not walked`);
    assert.ok(DESIGN_MARKERS[route], `EXTRA_WIDTHS names '${route}', which has no design marker`);
    assert.ok(Array.isArray(widths) && widths.length > 0, `EXTRA_WIDTHS['${route}'] must be a non-empty array`);
    for (const w of widths) {
      assert.equal(typeof w, 'number');
      assert.ok(
        !CAPTURE_WIDTHS.includes(w),
        `EXTRA_WIDTHS['${route}'] lists ${w}px, which CAPTURE_WIDTHS already walks — the extra pass `
        + `would overwrite the standard capture with an identical frame instead of adding one`,
      );
    }
  }
});

test('the Journal extra width is inside the sheet-fallback breakpoint AND is a width the app can actually render at', () => {
  // U9-R1's sheet fallback is the ONE unit-9 responsive branch neither
  // standard width can reach. Two ways to get this wrong, both silent:
  //   (a) the partial's breakpoint moves and the capture width does not — the
  //       fallback stops being photographed, and a pixel gate cannot reject a
  //       surface it is never shown;
  //   (b) the capture width is BELOW electron/main.js's `minWidth: 900`, in
  //       which case the window clamps, the sweep photographs 900px, and the
  //       file is saved under a name claiming a width it never had. The first
  //       unit-9 sweep did exactly this: `requested 880px → innerWidth=900`.
  // `max-width` is inclusive, so a width EQUAL to the breakpoint is inside the
  // fallback — which is what makes 900px both legal and the only reachable
  // choice here.
  const css = readRenderer('styles/30-journal.css');
  const m = css.match(/@media\s*\(max-width:\s*(\d+)px\)/);
  assert.ok(m, '30-journal.css must declare the sheet-fallback max-width media query');
  const breakpoint = Number(m[1]);
  for (const w of EXTRA_WIDTHS.journal) {
    assert.ok(
      w <= breakpoint,
      `journal extra width ${w}px is outside the ${breakpoint}px sheet breakpoint (max-width is inclusive) — the fallback would go unphotographed`,
    );
    assert.ok(
      w >= harness.APP_MIN_WINDOW_WIDTH,
      `journal extra width ${w}px is below the app's own minWidth (${harness.APP_MIN_WINDOW_WIDTH}px, electron/main.js) — `
      + `the window would clamp and the capture would be mislabelled`,
    );
  }
});

test("the app's minimum window width is recorded accurately against electron/main.js", () => {
  // The constant is a READ of a protected zone, not a control over it. If
  // main.js's minWidth ever changes, the clamp warning and the extra-width
  // assertion above both go quietly wrong — so pin the read itself.
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const m = main.match(/minWidth:\s*(\d+)/);
  assert.ok(m, 'electron/main.js must declare a BrowserWindow minWidth');
  assert.equal(
    Number(m[1]),
    harness.APP_MIN_WINDOW_WIDTH,
    'smoke-electron.cjs\'s APP_MIN_WINDOW_WIDTH no longer matches electron/main.js',
  );
});

// ---------------------------------------------------------------------------
// (2) Recipe shape — a click is a request, a DOM read is the confirmation.
// ---------------------------------------------------------------------------

test('every non-route surface recipe has all four halves, and each is a function', () => {
  const halves = ['open', 'assertOpen', 'close', 'assertClosed'];
  for (const [name, recipe] of Object.entries(NON_ROUTE_SURFACES)) {
    for (const half of halves) {
      assert.equal(
        typeof recipe[half],
        'function',
        `non-route surface '${name}' is missing ${half}() — a recipe without a close() leaks its `
        + `surface into the next capture; one without an assert*() confirms its own request`,
      );
    }
  }
});

test('every non-route surface is walked, and every unit-9 walked surface has a recipe', () => {
  for (const name of Object.keys(NON_ROUTE_SURFACES)) {
    assert.ok(
      ALL_ROUTES.includes(name),
      `non-route surface '${name}' has a recipe but is not in ALL_ROUTES — it would never be photographed`,
    );
  }
  // B2a: 'meeting' left this list with its recipe. Its two entry points are
  // both gone (F-41 removed the palette command; Data → Export is retired), so
  // the harness had no way to open it and the recipe reported four failures a
  // run against a door that does not exist. The layer is dormant, not deleted.
  for (const name of ['journal', 'onboarding', 'login', 'roster']) {
    assert.ok(NON_ROUTE_SURFACES[name], `unit-9 surface '${name}' must have a recipe`);
  }
  assert.equal(NON_ROUTE_SURFACES.meeting, undefined,
    'meeting has NO recipe: an unreachable surface must not be walked (B2a)');
  assert.equal(ALL_ROUTES.includes('meeting'), false,
    'and it is not in the walk either — the two go together, as F-41 established');
});

test('the unit-9 surfaces are appended LAST, after the established pixel-gate reference', () => {
  // route-today-* is the pixel gate's positive reference (HANDOFF-OPUS5-
  // RESUME.md §5.1). A surface that leaked its open state would contaminate
  // whatever ran after it; ordering makes that impossible for the reference
  // specifically, independently of the per-recipe close() assertions.
  //
  // U-90 (W4, RUL-07): route-timeline-* was this test's SECOND positive
  // reference; 'timeline' is deleted (Timeline is KILLED, removed from the
  // IA, not hidden) and there is no surviving route to check it against —
  // narrowed to the one reference that still exists rather than inventing an
  // unranked replacement.
  const unit9 = ['journal', 'onboarding', 'login', 'roster'];
  const firstUnit9 = Math.min(...unit9.map((r) => ALL_ROUTES.indexOf(r)));
  for (const ref of ['today']) {
    const idx = ALL_ROUTES.indexOf(ref);
    assert.ok(idx >= 0, `'${ref}' must stay in the walk — it is a pixel-gate positive reference`);
    assert.ok(
      idx < firstUnit9,
      `'${ref}' must be captured BEFORE any unit-9 surface opens`,
    );
  }
  assert.ok(!ALL_ROUTES.includes('timeline'), "'timeline' is deleted (U-90/RUL-07) — it must not reappear in the walk");
  assert.equal(ALL_ROUTES[0], 'today', "the bare 'today' entry must stay first");
  assert.equal(
    ALL_ROUTES[ALL_ROUTES.length - 1],
    'roster',
    'roster runs last of all — its recipe rewrites sa_profile and reloads',
  );
});

test('the reload-dependent set names every surface whose recipe actually reloads', () => {
  // If a recipe reloads but is not declared reload-dependent, a run where
  // page.reload() does not work would capture the PREVIOUS screen under that
  // surface's filename instead of skipping it — the silently-wrong-evidence
  // class this whole harness exists to prevent.
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  for (const name of ['onboarding', 'login', 'roster', ...FIXTURE_SURFACES]) {
    assert.ok(
      RELOAD_DEPENDENT.has(name),
      `'${name}' reloads the renderer and must be listed in RELOAD_DEPENDENT`,
    );
  }
  assert.ok(
    src.includes('RELOAD_PROBE'),
    'the harness must prove page.reload() works once, up front, before any capture depends on it',
  );
});

// ---------------------------------------------------------------------------
// (2b) Boot hermeticity — U9 REMEDIATION 2026-07-24.
// ---------------------------------------------------------------------------
//
// Every localStorage key the harness WRITES persists in a re-used
// SMOKE_USER_DATA_DIR. Each recipe clears its own key in a `finally`, which
// survives a failed step but not a killed process — and this harness is
// killed routinely (bash timeouts, a lost app, Ctrl-C).
//
// The failure that produced this test: a timed-out populated run left
// `sa_dev_fixtures=1` behind, so the NEXT run's entire light pass photographed
// fixture data as if it were the honest state, and the fixtures leg's own
// re-capture came back byte-identical to it. The duplicate-shot fence caught
// one symptom; every other light capture in that run was silently wrong
// evidence that nothing caught at all.
//
// So: whatever the harness writes, it must also clear at boot, BEFORE the
// first capture. This test is the reason a fourth key cannot be added later
// without the reset growing with it.
test('every persistent key the harness writes is cleared at boot, before any capture', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');

  // The keys the recipes write, and what an inherited one would silently do.
  const HARNESS_WRITTEN_KEYS = [
    'sa_dev_fixtures',
    'sa_dev_screen',
    'sa_smoke_profile_backup',
  ];
  for (const key of HARNESS_WRITTEN_KEYS) {
    assert.ok(
      src.includes(`localStorage.setItem('${key}'`)
        || src.includes(`localStorage.setItem(backupKey`)
        || src.includes(`localStorage.setItem(key, id)`),
      `'${key}' is expected to be a key the harness writes — if it no longer is, drop it from this list deliberately`,
    );
  }

  const bootIdx = src.indexOf('BOOT_DEV_STATE_RESET');
  assert.ok(
    bootIdx > 0,
    'the harness must clear inherited dev state at boot (BOOT_DEV_STATE_RESET) — '
      + 'an inherited sa_dev_fixtures makes every capture of the run fixture data wearing an honest filename',
  );
  // The reset must run before the walk, not after it.
  const walkIdx = src.indexOf('async function walkRoutes');
  assert.ok(
    walkIdx > 0 && bootIdx < walkIdx,
    'BOOT_DEV_STATE_RESET must run before walkRoutes — a reset after the first capture resets nothing that matters',
  );
  for (const key of ['sa_dev_fixtures', 'sa_dev_screen']) {
    assert.ok(
      src.includes(`localStorage.removeItem('${key}')`),
      `boot hygiene must clear '${key}' — a run that inherits it photographs a screen the workspace never had`,
    );
  }
  assert.ok(
    src.includes('PROFILE_BACKUP_KEY'),
    'the Roster recipe must stash the pre-mutation sa_profile in a crash-recovery key — '
      + 'without it a run killed inside the recipe pins manager mode into the userData dir forever',
  );
});

test('the Roster close-assertion asserts RESTORATION, never a particular mode', () => {
  // U9 REMEDIATION 2026-07-24. The old assertion was `modeId !== 'manager'`,
  // which is only the same sentence as "restored" in the default artist-mode
  // smoke profile. Against the populated clone — a manager's workspace, which
  // is the only kind where Roster exists at all — a byte-perfect restore
  // reported six failures per run for a state the harness never created.
  //
  // The harness owes exactly one invariant here: it leaves sa_profile the way
  // it found it. It does not own what that value is.
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  assert.ok(
    !/ok\s*=\s*s\.mode\s*!==\s*'manager'/.test(src),
    "the Roster assertClosed must not grade on modeId — a manager workspace's own stored profile is not a leak",
  );
  assert.ok(
    src.includes('_rosterRestoredTo'),
    'the Roster assertClosed must compare the stored profile against the exact pre-open value',
  );
  assert.ok(
    src.includes('if (!_rosterOpened)'),
    'the Roster close() must no-op when open() never ran — otherwise the skip path DELETES a real stored profile',
  );
});

test('the boot active-route check reads the route the app is on, not a hardcoded home', () => {
  // U9 REMEDIATION 2026-07-24. TOPBAR_ACTIVE_ROUTE used to require
  // aria-current inside `.tb-routes`, which assumes the boot route is
  // 'today'. MODE_CONFIGS.manager.landingRoute is 'roster' and Roster's
  // button lives in the artist-switch cluster, so every manager-mode
  // (populated) run hard-failed the check for behaving as designed.
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  const modes = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'profile.js'), 'utf8');
  assert.ok(
    /landingRoute:\s*'roster'/.test(modes),
    'profile.js must still declare a non-today landing route — if it does not, this whole check can go back to assuming .tb-routes',
  );
  assert.ok(
    !/const activeOk = !!primaryCheck\.activeRoute;/.test(src),
    'TOPBAR_ACTIVE_ROUTE must not grade on "something in .tb-routes is marked" — that is only true in artist mode',
  );
  assert.ok(
    src.includes('header.tb [data-action=\\"route\\"][aria-current=\\"page\\"]') || src.includes('header.tb [data-action="route"][aria-current="page"]'),
    'the active-route check must look across the sidebar AND the whole topbar, since the landing route may live outside the primary cluster',
  );
  assert.ok(
    src.includes('#sidebar [data-action="route"][aria-current="page"]') && !src.includes('#island [data-action="route"]'),
    'ROUTES-FIX: primary-route / active-route checks must target the left sidebar (nav#tabs), not the retired #island',
  );
  assert.ok(
    src.includes('markedRoute === expected') || src.includes('markedRoute !== expected'),
    'the marked button must be cross-checked against the route the app actually persisted — '
      + 'otherwise the check passes on the WRONG button being marked',
  );
});

// ---------------------------------------------------------------------------
// (3) Marker ↔ view source — the unit-8 stale-marker class.
// ---------------------------------------------------------------------------

// For each unit-9 surface: the tokens its DESIGN_MARKERS selector is built
// from must appear in the view file that is supposed to emit them. This is
// what turns "somebody renamed .jr-panel" from a 4-minute-sweep discovery
// into a unit-test failure.
const MARKER_SOURCES = {
  journal: { file: 'screens/journal/view.js', tokens: ['class="jr-panel'] },
  onboarding: { file: 'screens/onboarding/view.js', tokens: ['onb-page', 'data-onb="flow"'] },
  login: { file: 'screens/onboarding/login.js', tokens: ['onb-page', 'data-onb="login"'] },
  roster: { file: 'screens/roster/view.js', tokens: ['roster-page'] },
  // W4-CLOSE2 — the fourth recurrence of the stale-marker class, and the
  // reason `content` joins this table rather than staying a hand-checked
  // entry. `.posts-masthead` (screens/content/library/view.js) still EXISTS,
  // which is why no source-read caught it: the marker went stale because
  // U-30's content swap moved the bare 'content' route OFF that body, not
  // because the class was renamed. So the lockstep below is two-sided — the
  // token check here, plus the reachability test underneath it.
  content: { file: 'screens/content/view.js', tokens: ['ctnt-chassis'] },
};

for (const [route, { file, tokens }] of Object.entries(MARKER_SOURCES)) {
  test(`design marker for '${route}' names markup ${file} actually emits`, () => {
    const src = readRenderer(file);
    for (const token of tokens) {
      assert.ok(
        src.includes(token),
        `DESIGN_MARKERS['${route}'] is "${DESIGN_MARKERS[route]}", but ${file} contains no ${token} — `
        + `the marker is stale and the live check would pass on nothing (the unit-8 .set-subnav failure)`,
      );
    }
  });
}

// ── W4-CLOSE2 · the content marker names the body the WALKED route lands on ──
//
// The Settings recurrence (U-91-T, below) and this one share a root cause that
// MARKER_SOURCES alone cannot see: a marker goes stale not only when its class
// is renamed but when a SEAM moves the walked route onto a different body and
// leaves the old one alive but unreachable. A token read passes in that case —
// the class is still in the tree — while the live check can only ever fail.
//
// So this pins the seam itself, from source, in both halves:
//   (a) screens/content/index.js's render lambda derives ctx.contentView for
//       the 'library' section (the default `contentSection`), and
//   (b) screens/content/view.js's renderContentView returns the CHASSIS on
//       exactly that condition.
// If a later unit re-flips Content back onto the library body, this fails here
// in a millisecond rather than in a multi-minute sweep.
test("the content marker names the chassis, which is the body the bare 'content' route resolves to", () => {
  const index = readRenderer('screens/content/index.js');
  const view = readRenderer('screens/content/view.js');

  assert.strictEqual(
    DESIGN_MARKERS.content,
    '.ctnt-chassis',
    'the content marker must name the ported chassis wrapper, not the retired library body',
  );
  assert.ok(
    !DESIGN_MARKERS.content.includes(','),
    `DESIGN_MARKERS['content'] = "${DESIGN_MARKERS.content}" is an OR-list — one always-rendered content selector only`,
  );

  // (a) the default section is 'library', and 'library' is what seeds contentView.
  // 2026-09-25 optimize-16 w2a1: the section switch is retired, so there is
  // no 'library' condition left — the route ALWAYS derives a view ('posts'
  // by default) and the chassis is the only body.
  assert.ok(
    index.includes("ctx.contentView = CONTENT_VIEWS.includes(state.contentView) ? state.contentView : 'posts'"),
    "screens/content/index.js no longer derives ctx.contentView from the 'library' section — "
    + 'the bare content route may no longer land on the chassis, so the marker is unproven',
  );
  // (b) renderContentView's chassis guard is a positive test on contentView.
  assert.ok(
    view.includes('if (ctx.contentFilters && ctx.contentRail) return _renderChassis(ctx);'),
    "screens/content/view.js's renderContentView no longer returns the chassis for a CONTENT_VIEWS "
    + 'contentView — the marker names a body the walked route cannot reach (the unit-8 .set-subnav class)',
  );
  // (c) the wrapper the marker actually selects, emitted by the chassis itself.
  assert.ok(
    view.includes('class="page ctnt-chassis"'),
    'screens/content/view.js no longer emits <div class="page ctnt-chassis"> — the content marker is stale',
  );
  // (d) and the RETIRED marker must not creep back: .posts-masthead lives in a
  //     body the walked route does not render.
  assert.ok(
    !DESIGN_MARKERS.content.includes('posts-masthead'),
    'the retired library-body marker is back — see this test\'s header for why it can only fail',
  );
});

// ── U-91-T (W4) · the Settings pseudo-route table ───────────────────────────
//
// The stale-table class this file exists to catch recurred a THIRD time and
// went undetected here, because nothing statically reconciled
// SETTINGS_SECTION_ROUTES against the section set the app actually draws.
// U-73 flipped screens/settings/index.js's `stateInit.settingsView` to 'rail',
// which retired the five-segment subbar body the table named and promoted
// screens/settings/rail.js's TEN sections in its place; five stale ids and
// five stale DESIGN_MARKERS survived the flip and could only ever fail the
// live sweep. These three tests make the next flip a millisecond failure here
// instead of a multi-minute sweep discovery.
//
// Ground truth is parsed from rail.js's source rather than imported, for the
// same reason MARKER_SOURCES reads files: this is a CommonJS test file and the
// renderer is ESM, and a source read cannot be satisfied by a stub.
function railSectionIds() {
  const src = readRenderer('screens/settings/rail.js');
  const body = src.slice(src.indexOf('export const SETTINGS_RAIL'), src.indexOf('export const SETTINGS_SECTION_IDS'));
  const ids = [...body.matchAll(/\{\s*id:\s*'([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(ids.length >= 2, 'could not parse SETTINGS_RAIL ids out of screens/settings/rail.js');
  return ids;
}

test('every settings pseudo-route names a section the rail chassis actually draws', () => {
  const railIds = railSectionIds();
  for (const [route, section] of Object.entries(SETTINGS_SECTION_ROUTES)) {
    assert.ok(
      railIds.includes(section),
      `SETTINGS_SECTION_ROUTES['${route}'] = '${section}', which is not one of screens/settings/rail.js's `
      + `sections (${railIds.join(', ')}) — the pseudo-route would find no rail item, and the capture would `
      + `show whatever section was already active (the unit-8 wrong-screen failure)`,
    );
    assert.equal(
      route, `settings-${section}`,
      `pseudo-route '${route}' does not follow the settings-<section> shape — the capture filename would not `
      + `name the section it photographs`,
    );
  }
});

test('every rail section is walked — Settings has no unphotographed surface', () => {
  // L3: the rail's section count is the FLOOR. A pixel gate cannot reject a
  // surface it never renders, so a section that exists and has no pseudo-route
  // is invisible to the gate — which is how the retired subbar's own dead
  // sections went unnoticed for a whole wave.
  const walked = new Set(Object.values(SETTINGS_SECTION_ROUTES));
  for (const id of railSectionIds()) {
    assert.ok(
      walked.has(id),
      `rail section '${id}' has no 'settings-${id}' pseudo-route — it is never photographed`,
    );
  }
  for (const route of Object.keys(SETTINGS_SECTION_ROUTES)) {
    assert.ok(ALL_ROUTES.includes(route), `'${route}' is in SETTINGS_SECTION_ROUTES but is not walked`);
  }
});

test('the settings markers name markup the rail chassis actually emits, and pin their own section', () => {
  const chassis = readRenderer('screens/settings/view.js');
  const row = readRenderer('screens/settings/row.js');
  assert.ok(
    chassis.includes('class="sn-inner') && chassis.includes('data-section="'),
    'screens/settings/view.js no longer emits .sn-inner[data-section] — every settings marker is stale',
  );
  assert.ok(
    row.includes('class="sn-title"'),
    'screens/settings/row.js\'s head() no longer emits .sn-title — every settings marker is stale',
  );
  for (const [route, section] of Object.entries(SETTINGS_SECTION_ROUTES)) {
    const marker = DESIGN_MARKERS[route];
    assert.ok(marker, `DESIGN_MARKERS['${route}'] is missing`);
    assert.ok(
      !marker.includes(','),
      `DESIGN_MARKERS['${route}'] = "${marker}" is an OR-list — one always-rendered content selector only`,
    );
    assert.ok(
      marker.includes(`[data-section="${section}"]`),
      `DESIGN_MARKERS['${route}'] = "${marker}" does not pin data-section="${section}" — the check would pass `
      + `on whichever section happened to be open, which is the byte-identical-capture bug in marker form`,
    );
    assert.ok(
      marker.includes('.sn-title'),
      `DESIGN_MARKERS['${route}'] = "${marker}" does not require .sn-title — it would be satisfied by the `
      + `chassis alone, including when the section body falls back to _missingSection()/sectionErrorState()`,
    );
  }
});

test('the unit-9 markers are content-owned single selectors, not chrome and not OR-lists', () => {
  // An OR-list quietly passes on its surviving member while implying coverage
  // its dead members no longer give (settings-connections' own note). For a
  // brand-new surface there is no legacy alternate to tolerate, so the rule is
  // absolute here even though older entries are grandfathered.
  for (const route of ['journal', 'onboarding', 'login', 'roster', ...FIXTURE_SURFACES]) {
    const marker = DESIGN_MARKERS[route];
    assert.ok(
      !marker.includes(','),
      `DESIGN_MARKERS['${route}'] = "${marker}" is an OR-list — one always-rendered content selector only`,
    );
    for (const chrome of ['header.tb', '.app', '.content', '.shell-body', '.page"']) {
      assert.ok(
        !marker.includes(chrome),
        `DESIGN_MARKERS['${route}'] names shell chrome (${chrome}) — a chrome marker passes while the body is missing`,
      );
    }
  }
});

test("the roster marker no longer carries the retired .empty-state/.roster-grid alternates", () => {
  // Unit 9's V5 re-derivation of Roster retired the `.empty-state` shell.
  // Leaving it in the marker would mean the check could pass on markup the
  // screen no longer emits.
  assert.equal(DESIGN_MARKERS.roster, '.roster-page');
  const src = readRenderer('screens/roster/view.js');
  assert.ok(
    !src.includes('empty-state'),
    'screens/roster/view.js still emits .empty-state — either the marker or this assertion is wrong',
  );
});

// ---------------------------------------------------------------------------
// (4) Capture-name uniqueness — the byte-identity fence's precondition.
// ---------------------------------------------------------------------------

test('no two walked captures can collide on a filename', () => {
  const seen = new Map();
  const add = (route, theme, width) => {
    const file = path.basename(shotPath('', route, theme, width));
    const prev = seen.get(file);
    assert.ok(
      !prev,
      `capture filename collision: '${route}' and '${prev}' both write ${file} — the second would `
      + `silently overwrite the first, and only one of the two screens would ever be reviewed`,
    );
    seen.set(file, route);
  };
  for (const route of ALL_ROUTES) {
    for (const theme of ['light', 'dark']) for (const width of CAPTURE_WIDTHS) add(route, theme, width);
  }
  for (const [route, widths] of Object.entries(EXTRA_WIDTHS)) {
    for (const theme of ['light', 'dark']) for (const width of widths) add(route, theme, width);
  }
  for (const route of FIXTURE_SURFACES) {
    for (const theme of ['light', 'dark']) add(route, theme, PRIMARY_WIDTH);
  }
});

test('ROUTES-FIX: status is walked (after music) and has a design marker; NOT-FOUND is never photographed', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  assert.ok(ALL_ROUTES.includes('status'), "'status' must be walked");
  assert.ok(ALL_ROUTES.indexOf('status') > ALL_ROUTES.indexOf('music'), "'status' follows 'music'");
  assert.ok(/^\s+status:\s+'\.sta-page',/m.test(src), "'status' needs a DESIGN_MARKERS entry");
  assert.ok(src.includes('sidebar-settings-back'), 'clickRouteButton must leave the Settings rail through the real back row');
  assert.ok(/NOT-FOUND[\s\S]{0,1500}sectionAssertFailures\.push\(msg\);\s*return 'skipped';/.test(src),
    'a NOT-FOUND route must record a failure and skip the capture, not photograph the previous screen');
});

test('ROUTES-FIX: the duplicate-shot allow-list is one explicit, justified pair', () => {
  const src = fs.readFileSync(path.join(__dirname, 'smoke-electron.cjs'), 'utf8');
  assert.ok(src.includes("const EXPECTED_IDENTICAL_PAIRS = [['roster', 'roster-fixtures']];"),
    'only roster / roster-fixtures may be byte-identical, and the list must stay exactly that pair');
  assert.ok(/sa_dev_fixtures` is read by NO file under renderer/.test(src), 'the allow-list must carry its reason');
});

test('ALL_ROUTES has no duplicate entries', () => {
  const seen = new Set();
  for (const route of ALL_ROUTES) {
    assert.ok(!seen.has(route), `'${route}' appears twice in ALL_ROUTES — it would be captured, then re-captured over itself`);
    seen.add(route);
  }
});
