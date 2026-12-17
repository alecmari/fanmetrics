'use strict';

// qa-pixel-remediation.test.js — regression guards for the QA pixel re-check
// remediation pass (2026-07-26).
//
// The re-check found six confirmed findings BIT-IDENTICAL to their pre-fix
// pixels (not missed — never attempted), one regression introduced by the
// topbar rebuild, and three cross-route data contradictions that survived it.
// This file pins the ones whose proof is a STRING the renderer emits, at the
// layer that emits it. The CSS-shaped ones are pinned in
// shell-topbar-overflow-css.test.js (More/active-route ladder) and
// charts-bars.test.js (distribution-bar clamp); the connections status
// duplication is pinned in opfix-sync2-catalog.test.js beside the behaviour it
// replaced.
//
// Each test states the DEFECT, not just the expectation, so a later reader can
// tell whether an intentional redesign has invalidated it or whether the bug
// is simply back.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. TOPBAR — "you are inside More" (regression introduced by the fix wave)
// ─────────────────────────────────────────────────────────────────────────────

let renderShell;
test.before(async () => {
  const mod = await import(rendererUrl('layout/shell.js'));
  renderShell = mod.renderShell;
});

function shellArgs(overrides = {}) {
  return {
    workspace: { artists: [] },
    route: 'dashboard',
    activeArtistId: null,
    bodyHtml: '<div>body</div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

// TRANSCRIBED at W4 (U-91, docs/v5-redesign/PORT-CAMPAIGN/U03-PIN-TABLE.md
// pin #8): the retired topbar's 1360px fold swallowed four of six routes into
// a "More" doorway, which had to borrow the folded route's name/icon back so
// the bar could still say where the user was. U-03's island has NO fold at
// all — five tab pills stay in the rail at every width (density floor: the
// island never overflows, see shell-topbar-overflow-css.test.js's "no rung
// ever hides a primary route"/"the island has no More menu") — so the fact
// this cluster used to reconstruct through a borrowed label is now simply
// the tab pill's OWN `aria-current="page"` state, always attached directly
// to the route it names.
test('active-tab identity: the island tab pill carries its own name + accent directly — nothing is ever folded into a borrowed doorway', () => {
  const html = renderShell(shellArgs({ route: 'content' }));
  // 2026-09-24 optimize-16 U16: the pill is now a sidebar row (glyph + word);
  // the identity it carries is unchanged.
  assert.match(
    html,
    /<button class="tab" type="button" data-action="route" data-route="content" data-nav-id="content" aria-current="page"[^>]*>[\s\S]*?<span class="sb-label">Content<\/span><\/button>/,
    'the Content row carries aria-current="page" and its own label directly — no borrowed identity, no fold'
  );
});

test('More button: retired — no route\'s identity is ever borrowed by another control, at any width', () => {
  for (const route of ['today', 'content', 'music', 'explore', 'connections']) {
    const html = renderShell(shellArgs({ route }));
    assert.doesNotMatch(html, /tb-more-btn/, `${route}: no .tb-more-btn exists anywhere in the island markup`);
    assert.doesNotMatch(html, /holds-active/, `${route}: no borrowed-identity class exists — the concept is retired with the fold`);
  }
});

test('the island never reduces a route to a bare icon — every primary tab renders its own visible label, at every width', () => {
  // DEFECT (retired mechanism): below 1180px the old rail's label went
  // display:none, leaving a bare chevron standing in for four of six routes.
  // The island's CSS ladder (1000/780/620/560) only ever tightens padding and
  // font-size on `#tabs .tab` — it never sets the tab's text to display:none
  // (shell-topbar-overflow-css.test.js pins this directly) — so there is no
  // glyph-only More-menu vocabulary left for this file to guard.
  const html = renderShell(shellArgs({ route: 'today' }));
  assert.doesNotMatch(html, /tb-more-ic/, 'no more-menu glyph vocabulary exists in the island');
  // 2026-09-24 optimize-16 U16: the row gains a glyph, never loses its word —
  // the collapsed rail turns the word into the row's tooltip (opacity, never
  // display:none — 03-sidebar.css), so the accessible name survives there too.
  assert.match(
    html,
    /<button class="tab" type="button" data-action="route" data-route="today" data-nav-id="today" aria-current="page"[^>]*>[\s\S]*?<span class="sb-label">Today<\/span><\/button>/,
    'the row always carries its real word, "Today" — never a bare icon standing in for it'
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. TODAY / SIGNALS — RETIRED (U-20, THE TODAY BOARD SWAP)
// ─────────────────────────────────────────────────────────────────────────────
//
// The two pixel-regression pins that used to live here (an artist-level
// mover carrying no platform chip; a sub-tick move reading "<0.1%" rather
// than a flat "0.0%") proved a defect in the RETIRED briefing's
// `screens/today/signals.js` / `renderSignals()` and `loadTodayVM`
// (docs/v5-redesign/PORT-CAMPAIGN/U20-SWAP-RECIPE.md §5 — U-20 deletes
// `signals.js`/`goals.js`/`briefing.js` and `loadTodayVM` in the same
// commit as the board swap; `signal-layer.test.js` owns the board's own
// fidelity verify and is not this file's to duplicate).
//
// Neither the module nor the shape it proved a defect about exists any
// more: the customizable board's movement widget (`screens/today/widgets/
// top-movers.js`) ranks releases or accounts directly by their OWN capture
// series (`rankReleases`/`rankAccounts`) and never synthesizes a pooled,
// cross-platform "artist-level mover" row in the first place — there is no
// `platform: null` pooled figure left to mislabel. The sub-tick precision
// concern is now the shared, general-purpose `signedPct()` in
// `adapters/_shared/format.js` (zero/missing typed apart per A5/U-09,
// consumed by every widget that prints a percentage change), not a
// Signals-specific formatter — it has no single "layer that emits it" this
// file's own stated scope (line 9-11 above) could still anchor to.
// Transcribing these two pins onto the new widget would not re-prove the
// original defect; it would assert a shape the new architecture never
// produces. Retired rather than speculatively rewritten (L1/S2).

// ─────────────────────────────────────────────────────────────────────────────
// 3. DATA → DEVICES — the roster must not invent a sixth Mac
// ─────────────────────────────────────────────────────────────────────────────

async function loadTeamVMWith(status, members) {
  const prev = globalThis.window;
  globalThis.window = {
    api: {
      team: {
        status: async () => ({ status }),
        members: { list: async () => ({ members }) },
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  try {
    const { loadTeamVM } = await import(rendererUrl('screens/data/team/adapter.js'));
    return await loadTeamVM(null);
  } finally {
    globalThis.window = prev;
  }
}


// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/view.js (deleted runtime orphan)



// ─────────────────────────────────────────────────────────────────────────────
// 4. COUNT BADGES — a badge annotates its host; it does not replace it
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs');

function cssRule(file, selector) {
  const src = fs
    .readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
  const want = selector.replace(/\s+/g, ' ').trim();
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m[1].replace(/\s+/g, ' ').trim() === want) return m[2];
  }
  assert.fail(`no rule \`${selector}\` in ${file}`);
  return '';
}
const declOf = (body, prop) => {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(body);
  return m ? m[1].trim() : null;
};

test('PX-mid-4: the notification count hangs OFF the bell, it does not sit on top of it', () => {
  // DEFECT: `top/right: 2px` inside a 28px button put a 14px disc squarely over
  // a 16px glyph — measured on the QA agency capture, the badge covered roughly
  // two thirds of the bell, so the control read as a red number and the thing
  // it was counting was no longer identifiable.
  const body = cssRule('00-base.css', '.notif-badge');
  assert.ok(declOf(body, 'top').startsWith('-'), 'the badge overhangs the top edge');
  assert.ok(declOf(body, 'right').startsWith('-'), 'and the right edge');
  assert.match(declOf(body, 'box-shadow') || '', /var\(--card-bg\)/, 'a ring in the surface colour keeps it legible over whatever it crosses');
  assert.equal(declOf(body, 'pointer-events'), 'none', 'and it never steals the button\'s hit area');
});


// ─────────────────────────────────────────────────────────────────────────────
// 5. SETTINGS → PERSONAS — not every identifier is a handle
// ─────────────────────────────────────────────────────────────────────────────

test('Personas: an opaque streaming artist id is never dressed up as an @handle', async () => {
  // DEFECT: the local `displayUsername` accepted anything short and space-free
  // and glued an "@" on the front, so a Spotify row read "@4Zt2LZLmPWCXMYYzR5ZbQC"
  // — an id presented as a place you could go and find the account.
  const { renderSettingsPersonas } = await import(rendererUrl('screens/settings/personas.js'));
  const state = {
    personas: {
      personas: [{
        id: 'p1',
        name: 'Kestrel Lane',
        isPrimary: true,
        platformCount: 2,
        followersDisplay: '140,801',
        platforms: [
          {
            platformKey: 'spotify', basePlatform: 'spotify', label: 'Spotify',
            username: '4Zt2LZLmPWCXMYYzR5ZbQC', followersDisplay: '27,485',
          },
          {
            platformKey: 'instagram', basePlatform: 'instagram', label: 'Instagram',
            username: 'kestrellane', followersDisplay: '24,552',
          },
        ],
      }],
    },
  };
  const html = renderSettingsPersonas(state, { activeArtistId: 'artist-1' });
  assert.doesNotMatch(html, /@4Zt2LZLmPWCXMYYzR5ZbQC/, 'an opaque artist id is not a handle');
  assert.match(html, /@kestrellane/, 'a real handle still renders as one');
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. CONTENT LIBRARY — a metric value never paints over the column beside it
// ─────────────────────────────────────────────────────────────────────────────


// ═════════════════════════════════════════════════════════════════════════════
// WAVE 2 (2026-07-26, second pixel re-check) — the twelve findings the first
// remediation left standing.
//
// The pixel verifier re-read the fresh `agency` and `edge` shot sets and
// confirmed 27 of 39 fix-now findings gone and TWELVE still present, each one
// corroborated in code (e.g. "lib.js WAS edited this wave but getInitials was
// skipped"). Same discipline as the block above: pin the proof at the layer
// that emits it, and state the DEFECT so a later reader can tell an intentional
// redesign from the bug coming back.
// ═════════════════════════════════════════════════════════════════════════════

function cssPartial(name) {
  return fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', name), 'utf8');
}

// ── PX-edge-7 — initials are characters, not UTF-16 code units ───────────────
test('Avatars: getInitials never splits a surrogate pair', async () => {
  // DEFECT: `parts[0][0]` / `slice(0, 2)` are code-unit ops, so the `edge`
  // workspace ("𝔈𝔡𝔤𝔢 🧪 Workspace") and artist ("Zoë 🌙 Ashwood") emitted lone
  // high surrogates and every one of the 97 edge frames painted U+FFFD
  // replacement diamonds in the org and account chips.
  const { getInitials } = await import(rendererUrl('lib.js'));

  const fraktur = getInitials('𝔈𝔡𝔤𝔢 🧪 Workspace');
  assert.doesNotMatch(fraktur, /�/, 'no replacement character');
  assert.ok(!/[\uD800-\uDFFF]/.test(fraktur), 'no lone surrogate escapes the function');
  assert.equal(fraktur, 'EW', 'NFKC folds the math alphanumerics and the emoji token is skipped');

  assert.equal(getInitials('Zoë 🌙 Ashwood'), 'ZA', 'the emoji is not an initial');

  // BMP scripts were never broken and must stay byte-identical.
  assert.equal(getInitials('山田太郎とバンド'), '山田');
  assert.equal(getInitials('محمد الشامي'), 'ما');
  assert.equal(getInitials('Duplicate Name'), 'DN');
  assert.equal(getInitials(''), 'SA', 'the empty fallback is unchanged');

  // An emoji-only name has no letter to offer; showing its emoji is honest,
  // and it must still be whole characters.
  const emojiOnly = getInitials('🎧🎛️');
  assert.doesNotMatch(emojiOnly, /�/);
});


test('Post dossier: the adapter fits the figure and keeps the exact one beside it', async () => {
  const { _fitMetricForTest } = await import(rendererUrl('screens/content/post/adapter.js'));
  // 2026-09-24 optimize-16 C2: one compact ladder app-wide (lowercase k, 2dp at M/B, trailing zeros trimmed).
  assert.deepEqual(_fitMetricForTest(9_999_999_999), { value: '10B', exact: '9,999,999,999' });
  assert.deepEqual(_fitMetricForTest(25_900), { value: '25,900', exact: null });
});

test('Post dossier: the metric row can wrap rather than crush its tiles', () => {
  const css = cssPartial('20-post-detail.css');
  assert.match(
    css,
    /\.metric-row\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(148px,\s*1fr\)\)/,
    'repeat(6, 1fr) forced six tiles into one row at any width — the floor is what the fit budget is sized against'
  );
  assert.doesNotMatch(css, /\.metric-row\s*\{\s*[^}]*repeat\(6,\s*1fr\)/);
});




// ── PX-mid-15 — Export stays two-column where a report can still be read ─────
test('Export: the rail narrows through the middle widths instead of unstacking', () => {
  const css = cssPartial('20-export.css');
  assert.doesNotMatch(
    css,
    /@media\s*\(max-width:\s*1100px\)\s*\{\s*\.export-layout\s*\{\s*flex-direction:\s*column/,
    'collapsing at 1100px put the whole report below the fold at a 1024 window'
  );
  // 2026-09-24 optimize-16 (C1): the 248px/216px `.export-rail` width pins and
  // the 780px single-column `.export-layout` pin retired — no reachable
  // renderer module emits `.export-rail`/`.export-layout` any more, so those
  // rules were deleted as dead CSS.
});

// ── PX-mid-19 / PX-empty-5 — blank roster cells become explained gaps ────────
// 2026-09-24 optimize-16 C2: removed cases for screens/data/team/view.js (deleted runtime orphan)

// ── PX-empty-13 — the Workspace time-zone caption stops echoing the picker ───
test('Settings → Workspace: the time-zone caption adds information instead of repeating the select', async () => {
  // DEFECT: the caption printed the SAME string the select already showed —
  // "America/New_York" beside "America/New_York" (edge: "Host local time"
  // twice). One fact rendered twice in one row reads as a rendering bug.
  const { renderSettingsWorkspace } = await import(rendererUrl('screens/settings/workspace.js'));
  const state = {
    workspace: { name: 'Northline Artist Management', artists: [], timezone: 'America/New_York', user: { name: 'You', role: 'admin' }, role: 'admin' },
    settings: {},
  };
  const html = renderSettingsWorkspace(state, state);
  assert.doesNotMatch(
    html,
    /<span class="muted sm">America\/New_York<\/span>/,
    'the caption no longer echoes the string the select beside it already shows'
  );
  assert.match(html, /<span class="muted sm">[^<]*there · GMT[^<]*<\/span>/,
    'it states the current local time and UTC offset — facts the zone id does not carry');

  // Host-local: the caption names the resolved host zone, which the control
  // (reading "Host local time") does not show.
  const hostState = { ...state, workspace: { ...state.workspace, timezone: null } };
  const hostHtml = renderSettingsWorkspace(hostState, hostState);
  assert.doesNotMatch(hostHtml, /<span class="muted sm">Host local time<\/span>/, 'not printed twice');
  assert.match(hostHtml, /<span class="muted sm">Following this Mac · [^<]+<\/span>/,
    'it names the zone the host actually resolved to');
});

// ── PX-mid-31 — a zero goal paints no fill, and the track is visible ─────────
//
// RETIRED at W4 (U-91, U20-SWAP-RECIPE.md): `screens/today/goals.js` (and its
// `renderGoals`) was deleted in the same commit as the briefing→board swap —
// the goal concept now lives in `screens/today/widgets/goal-tracker.js` (a
// different unit's ownership, U-24; its own `.gtrk`/`<i style="width:…">`
// fill markup and zero-fill posture are that unit's to pin, not this
// tests/**-only lane's to invent). This regression guard has no surviving
// subject in this file's scope and is removed rather than left red against a
// deleted module. The visible-track-boundary guard immediately below is
// UNCHANGED — `.tdy-goal-bar`/`.tdy-goal-bar-empty` are still declared in
// 20-today.css regardless of which widget consumes them.
// 'Goals: the progress track carries a visible boundary' — RETIRED
// 2026-09-24 optimize-16 (C1): `.tdy-goal-bar`/`.tdy-goal-bar-empty` had no
// reachable emitter (the goal widget draws `.gtrk`), so both rules were
// deleted as dead CSS.

// ── PX-mid-6 / PX-empty-8 — the stroke and the fill tell one story ───────────
test('Charts: a connectGaps series breaks at declared pen lifts and nowhere else', async () => {
  const { lineChart } = await import(rendererUrl('components/chart-lines.js'));
  // Axis positions 0..8. This lane has readings at 0, 2, 4, 6, 8 (it simply
  // was not re-read on the odd days) and position 5 is a GAP SPACER — a span in
  // which nothing at all was measured, sitting under an Honest Gap hatch band.
  const svg = lineChart({
    series: [{
      name: 'Catalog streams', color: '#0a7', fill: true,
      points: [100, null, 110, null, 120, null, 130, null, 140],
      connectGaps: true, penLifts: [5],
    }],
    yMin: 0, yMax: 150, yTicks: [0, 50, 100, 150], xLabels: ['a', 'b'],
  });
  const strokes = svg.match(/<path class="ln-path"[^>]*d="([^"]*)"/g) || [];
  assert.equal(strokes.length, 1, 'one stroke element');
  const d = /d="([^"]*)"/.exec(strokes[0])[1];
  assert.equal((d.match(/M/g) || []).length, 2,
    'exactly two sub-paths: the curve connects its own missing readings but LIFTS at the spacer');

  // The area fill must claim exactly what the stroke claims — no more.
  const areas = svg.match(/<path class="ln-area"[^>]*d="([^"]*)"/g) || [];
  assert.equal(areas.length, 1, 'one area element');
  const ad = /d="([^"]*)"/.exec(areas[0])[1];
  assert.equal((ad.match(/Z/g) || []).length, 2,
    'two closed regions — the fill has a hole exactly where the line does');
});

test('Charts: a plain null-gapped series fills per run, never one hull across the gap', async () => {
  // DEFECT (PX-empty-8): the area was "a straight-line hull over non-null
  // points (clean closure even when the stroke path has null gaps)" — a smooth
  // unlabelled band running continuously across exactly the spans the stroke
  // refused to interpolate. The fill is what the eye reads as "data was here".
  const { lineChart } = await import(rendererUrl('components/chart-lines.js'));
  const svg = lineChart({
    series: [{ name: 'Streams', color: '#0a7', fill: true, points: [10, 20, null, null, 40, 50] }],
    yMin: 0, yMax: 60, yTicks: [0, 30, 60], xLabels: ['a', 'b'],
  });
  const areas = svg.match(/<path class="ln-area"[^>]*d="([^"]*)"/g) || [];
  assert.equal(areas.length, 1);
  const ad = /d="([^"]*)"/.exec(areas[0])[1];
  assert.equal((ad.match(/Z/g) || []).length, 2, 'two closed regions, not one hull spanning the gap');
});

// FULLY RETIRED at S9 U7 (CSS/fossil sweep). RUL-07 killed the Timeline
// screen and this test's own comment already recorded that
// `adapters/timeline-adapter.js`'s claimed callers (`adapters/
// audience-adapter.js`, `components/time-scope.js`) were stale — neither
// actually imports it (grep-verified: zero real `import`/`from` statements
// anywhere in renderer/social, only comments referencing the path). The file
// was a byte-for-byte re-export shim over components/time-scope.js (the real
// window/zoom/paging source of truth) plus orphaned lane/impact/lead-lag/
// month logic with no renderer caller. Deleted along with its dedicated
// tests/timeline-screen.test.js and tests/timeline-adapter-overlay.test.js.
// The connectGaps/penLifts honesty rule this test pinned has no surviving
// forwarding site (the VIEW half was already ORPHANED per the note above) —
// flagged again here so it is not silently lost: whichever unit builds
// Content's calendar chart from a lane series must carry `connectGaps`/
// `penLifts` through, or the Honest Gap hatch-band treatment regresses.


// ── PX-mid-30 — one org, one chip ────────────────────────────────────────────
test('Org identity: the topbar, Organization and Workspace chips are one treatment', async () => {
  // DEFECT: the same org's "NA" rendered as a hue-seeded green square in the
  // topbar (the ARTIST treatment), a grey outlined circle on Settings →
  // Organization, and a pale-blue square on Settings → Workspace.
  const { orgAvatar, avatar } = await import(rendererUrl('components/ui.js'));
  const chip = orgAvatar('Northline Artist Management', 22);
  assert.match(chip, /class="ui-avatar org-chip"/, 'the org chip is its own class');
  assert.doesNotMatch(chip, /--av-h/, 'and carries no per-name hue — there is one tenant, not a roster');
  assert.match(chip, />NA</);
  // 1.9 Task 15: avatar() draws the kit disc, whose hue rides on --kit-artist-h (was --av-h).
  assert.match(avatar('Aurelia Voss', 22), /--kit-artist-h:\d+/, 'artist chips keep the hue that keeps them apart');

  const shellSrc = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'layout', 'shell.js'), 'utf8'
  );
  assert.match(shellSrc, /orgAvatar\(orgName, 22\)/, 'the topbar uses the org chip, not avatar()');

  const settingsCss = cssPartial('20-settings.css');
  assert.match(settingsCss, /\.org-avatar\s*\{[^}]*background:\s*var\(--accent-tint\)/,
    'Settings → Organization uses the same fill as Workspace and the topbar');
  assert.doesNotMatch(settingsCss, /\.org-avatar\s*\{[^}]*border-radius:\s*50%/,
    'a circle is the person treatment; the org is not a person');
  assert.match(cssPartial('00-base.css'), /\.org-chip\s*\{/, 'the shared recipe exists');
});

test('The Honest Gap mark is one shared idiom', () => {
  assert.match(cssPartial('00-base.css'), /\.gap-mark\s*\{[^}]*text-decoration:\s*underline dotted/,
    'an explained absence must look different from a bare dash and from a broken cell');
});
