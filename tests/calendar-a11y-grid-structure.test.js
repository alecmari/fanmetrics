'use strict';

// A11Y regression guard — the #1 recommended task toward 4.0
// (docs/handoffs/ACCESSIBILITY-AUDIT.md + INTEGRATION-REPORT.md: ~90 axe
// CRITICAL aria-required-parent/aria-required-children hits on the calendar
// month grid, because role="gridcell"/"columnheader" children sat directly
// under role="grid" with no role="row" parent).
//
// S3-T4: screens/calendar/view.js was retired in favor of Timeline's
// month-grid view mode (screens/timeline/month-view.js), which copied the
// corrected grid/a11y STRUCTURE forward (role=grid/rowgroup/row) — so this
// guard used to repoint to renderTimelineMonthGrid instead of retiring.
//
// PORT-CAMPAIGN RUL-07 (2026-08-18, W4): Timeline is KILLED — removed from
// the IA. renderer/social/screens/timeline/{view,handlers,month-view,index}.js
// and styles/20-timeline.css are DELETED. A prior pass here (the "W4-GATE
// FIX" comment this replaces) concluded there was no surviving target and
// deleted the four Timeline-grid tests outright, on the claim that Content's
// calendar (screens/content/calendar.js, U-33) had "no ARIA grid/rowgroup/
// row/columnheader/gridcell ancestry at all" — only two bare role="button"
// attributes. THAT CLAIM IS STALE against the current tree: FR-14-CODE
// (2026-08-18, item (h), SD-W4-1 CLOSED in SCOPE-DEBT.md) landed exactly
// this structure into screens/content/calendar.js's `renderContentCalendar`
// — `#content-calgridwrap[role="grid"]` wrapping two `role="rowgroup"`
// children (`#content-caldow` the header, `#content-calgrid` the body),
// each containing `.arow[role="row"]` rows, carrying `role="columnheader"`
// weekday spans and `role="gridcell"` day `<button>`s (verified fresh:
// `grep -c 'role="grid"\|role="rowgroup"\|role="row"\|role="columnheader"\|
// role="gridcell"' screens/content/calendar.js` is well over two). FR-14-TESTS
// (2026-08-18) restores the four tests here, retargeted onto
// renderContentCalendar, at equal assertion strength — same tag-stack
// role-ancestry walker, same aria-required-parent/aria-required-children
// checks, same CSS display:contents check, same arrow-key-nav gridcell-count
// check. One assertion is HONESTLY adapted, not weakened: the original
// "week rows chunked in groups of 7" test required every non-empty row to
// have exactly 7 cells, because the old Timeline renderer always padded a
// trailing partial week back up to 7. Content's calendar.js deliberately
// does NOT do this — its own `_chunk7` header comment states "a trailing
// partial row (fewer than 7 cells) is legal in the grid pattern... no
// trailing pad cell is invented to round it out" — so the restored test
// asserts every row except possibly the LAST has exactly 7 cells, and the
// last has between 1 and 7. This is the honest transcription of the same
// protection (rows never overflow 7 or split mid-week) onto a renderer that
// legitimately differs from the one the original test pinned.
//
// It also covers the other axe CRITICAL class fixed alongside the grid:
// scrollable-region-focusable (playlisting tables). (The third,
// nested-interactive on the dashboard KPI freshness chip, retired S4-U2 —
// Today has no KPI grid/freshness chip at all, genuinely no equivalent.)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadContentCalendar() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'calendar.js')
  );
  return mod.renderContentCalendar;
}

async function loadPlaylistingView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod.renderPlaylistingView;
}

// ── Minimal tag-stack walker ────────────────────────────────────────────────
// Not a full HTML parser — just enough to build a parent/child role tree from
// this codebase's own well-formed, self-closing-void-free HTML-string output.
// Walks every opening/closing tag in document order and records, for every
// element carrying a `role="…"` attribute, the role of its nearest ANCESTOR
// that also carries a role attribute (skipping non-role elements in between,
// exactly like the ARIA "owned by" resolution axe/browsers use for the
// aria-required-parent check when the parent chain has no intervening
// landmark).
function roleAncestryPairs(html) {
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  const VOID = new Set(['br', 'img', 'input', 'hr', 'circle', 'line', 'rect', 'text', 'path']);
  const stack = []; // { tag, role }
  const pairs = []; // { role, parentRole } for every role-carrying element
  let m;
  while ((m = tagRe.exec(html))) {
    const [, closing, tag, attrs, selfClose] = m;
    if (closing) {
      // Pop back to (and including) the matching open tag for this role-bearing
      // stack frame, if any. We pop the LAST pushed frame with this tag name.
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const roleMatch = attrs.match(/\brole="([^"]+)"/);
    const role = roleMatch ? roleMatch[1] : null;
    if (role) {
      const parentFrame = [...stack].reverse().find((f) => f.role);
      pairs.push({ role, parentRole: parentFrame ? parentFrame.role : null });
    }
    if (!selfClose && !VOID.has(tag.toLowerCase())) {
      stack.push({ tag, role });
    }
  }
  return pairs;
}

// A June-2026 fixture (June 2026 starts on a Monday, like the old Timeline
// fixture this replaces — verified: `_monthOf` + `mondayLead('2026-06')` is
// 0, so the grid has no leading `role="presentation"` pad cells and every
// one of the 30 day cells is a real `role="gridcell"`). `fs`/`vm`/`ctx` mirror
// renderContentCalendar's real call shape (screens/content/handlers.js's
// route loader): `fs` needs `persona`/`plats`/`accts` for `passPost`;
// `vm.posts` is the flat post universe `_indexMonth` groups by day; `vm.win`/
// `total`/`shown`/`hidden` feed `coverageFromUniverse` (vm.coverage is
// intentionally omitted so the real fallback path renders, not a
// hand-picked coverage literal); `ctx.contentCalMonth` pins the month
// deterministically instead of relying on defaultCalendarMonth's own
// newest-post inference.
function calendarFixture() {
  const posts = [];
  for (let d = 1; d <= 30; d += 3) {
    posts.push({
      id: d, pk: 'instagram', d: `2026-06-${String(d).padStart(2, '0')}`,
      title: `post ${d}`, platform: 'instagram', basePlatform: 'instagram',
    });
  }
  const vm = {
    win: { from: '2026-06-01', to: '2026-06-30' },
    total: posts.length, shown: posts.length, hidden: 0,
    posts,
  };
  const fs = { persona: 'all', plats: [], accts: [] };
  const ctx = { contentCalMonth: '2026-06' };
  return { fs, vm, ctx };
}

test('A11Y content calendar grid: role="grid" -> role="rowgroup" -> role="row" -> role="columnheader"/"gridcell" (aria-required-parent/children fixed)', async () => {
  const renderContentCalendar = await loadContentCalendar();
  const { fs, vm, ctx } = calendarFixture();
  const html = renderContentCalendar({ fs, vm, rail: null, ctx });
  const pairs = roleAncestryPairs(html);

  const gridcells = pairs.filter((p) => p.role === 'gridcell');
  const columnheaders = pairs.filter((p) => p.role === 'columnheader');
  const rows = pairs.filter((p) => p.role === 'row');
  const rowgroups = pairs.filter((p) => p.role === 'rowgroup');
  const grids = pairs.filter((p) => p.role === 'grid');

  assert.ok(grids.length === 1, 'exactly one role="grid" root');
  assert.ok(columnheaders.length === 7, 'seven columnheaders (one per weekday)');
  assert.ok(gridcells.length >= 28, 'at least 28 gridcells (a full month)');
  assert.ok(rows.length >= 1 + Math.ceil(gridcells.length / 7), 'a header row plus one row per week');
  assert.ok(rowgroups.length === 2, 'exactly two rowgroups (header + body)');

  // aria-required-children: role="grid" must NEVER have a columnheader/gridcell
  // as a DIRECT child — every such element's nearest role-ancestor must be a
  // "row" (through an optional "rowgroup"), never "grid" itself.
  for (const p of [...columnheaders, ...gridcells]) {
    assert.equal(p.parentRole, 'row', `every columnheader/gridcell's nearest role-ancestor must be "row", got "${p.parentRole}"`);
  }
  // aria-required-parent: role="row" must sit under "grid", directly or via a
  // "rowgroup" — never as a bare direct child of an unrelated role.
  for (const p of rows) {
    assert.ok(p.parentRole === 'grid' || p.parentRole === 'rowgroup', `row's nearest role-ancestor must be "grid" or "rowgroup", got "${p.parentRole}"`);
  }
  // Every rowgroup must sit directly under the grid.
  for (const p of rowgroups) {
    assert.equal(p.parentRole, 'grid', 'rowgroup must be a child of the grid');
  }
});

test('A11Y content calendar grid: week rows are chunked in groups of 7 (never overflow, never split mid-week — a genuine trailing partial week is legal, an invented pad cell is not)', async () => {
  const renderContentCalendar = await loadContentCalendar();
  const { fs, vm, ctx } = calendarFixture();
  const html = renderContentCalendar({ fs, vm, rail: null, ctx });
  // Isolate #content-calgrid's own body (never #content-caldow's single
  // 7-columnheader header row) — the grid body closes immediately before
  // the legend section (`.callegend`), which is the one reliable boundary
  // (buttons/spans inside a cell never produce two bare `</div>` in a row,
  // so this slice cannot accidentally end early on a mid-week cell).
  const bodyStart = html.indexOf('id="content-calgrid"');
  const bodyEnd = html.indexOf('class="callegend"');
  assert.ok(bodyStart > -1 && bodyEnd > bodyStart, 'content-calgrid body must be present and precede the legend');
  const body = html.slice(bodyStart, bodyEnd);
  const rowBlocks = [...body.matchAll(/<div class="arow" role="row">([\s\S]*?)<\/div>/g)];
  assert.ok(rowBlocks.length >= 4, 'at least 4 week rows present for a full month');
  for (let i = 0; i < rowBlocks.length; i += 1) {
    const cellCount = (rowBlocks[i][1].match(/(?:role="gridcell"|class="cell pad")/g) || []).length;
    if (i < rowBlocks.length - 1) {
      assert.equal(cellCount, 7, `non-final week row ${i} must have exactly 7 cells`);
    } else {
      assert.ok(cellCount >= 1 && cellCount <= 7, `final week row must have between 1 and 7 cells (a genuine partial week), got ${cellCount}`);
    }
  }
});

test('A11Y content calendar grid: display:contents wrappers preserve the 7-col CSS Grid (no visual regression)', () => {
  const fs = require('fs');
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'styles', '22-content-cal.css'), 'utf8');
  assert.match(css, /\.ctnt-chassis \.arow \{ display: contents; \}/, 'row wrappers are display:contents (transparent to CSS Grid)');
  // The grid track definitions themselves must be untouched — both the header
  // (#content-caldow) and body (#content-calgrid) containers declare their
  // own 7-column track (the header/body split means there are two, unlike
  // Timeline's single #tl-cal-grid).
  assert.match(css, /#content-caldow \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(7, minmax\(0, 1fr\)\);/s, 'content-caldow keeps its 7-column track definition');
  assert.match(css, /#content-calgrid \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(7, minmax\(0, 1fr\)\);/s, 'content-calgrid keeps its 7-column track definition');
});

test('A11Y content calendar grid: arrow-key nav still finds every gridcell (app.js\'s grid.querySelectorAll(\'[role="gridcell"]\') unaffected by row/rowgroup wrappers)', async () => {
  const renderContentCalendar = await loadContentCalendar();
  const { fs, vm, ctx } = calendarFixture();
  const html = renderContentCalendar({ fs, vm, rail: null, ctx });
  // app.js's arrow-key handler does grid.querySelectorAll('[role="gridcell"]')
  // from the [role="grid"] ancestor — querySelectorAll traverses the full
  // subtree regardless of the rowgroup/row nesting depth, so a plain count of
  // [role="gridcell"] occurrences within the grid subtree must be unchanged.
  // Adapted from the original "(gridcellCount + presentationCount) % 7 === 0"
  // check: that relied on Timeline's own trailing-week padding invention
  // (a full month was always rounded UP to a multiple of 7 with extra
  // role="presentation" cells). Content's calendar.js deliberately does not
  // invent a trailing pad cell (`_chunk7`'s own header comment), so the
  // honest equivalent is that gridcells + leading presentation pads equal
  // exactly `lead + daysInMonth` — every real calendar day gets exactly one
  // gridcell, and only LEADING padding (never trailing) is presentation.
  const gridBlock = html.slice(html.indexOf('role="grid"'));
  const gridcellCount = (gridBlock.match(/role="gridcell"/g) || []).length;
  const presentationCount = (gridBlock.match(/role="presentation"/g) || []).length;
  assert.ok(gridcellCount >= 28, 'gridcells are present and queryable within the grid subtree');
  assert.equal(gridcellCount, 30, 'June 2026 has 30 real day gridcells, one per calendar day');
  assert.equal(presentationCount, 0, 'June 2026 starts on a Monday — no leading pad cells, so no role="presentation" cells at all');
});

// (nested-interactive: dashboard KPI freshness chip) RETIRED S4-U2 (THE HOME
// SWAP): screens/dashboard/view.js is deleted. Today (its replacement) has no
// KPI grid and no per-KPI freshness chip at all (an editorial movers/signals/
// pins layout instead) — genuinely no equivalent to repoint to. The generic
// focusable-ancestry walker this test used (roleAncestryPairsGeneric) had no
// other caller in this file and retired alongside it.

// ── scrollable-region-focusable (playlisting tables) ────────────────────────

test('A11Y playlisting: both scrollable table cards are keyboard-focusable with an accessible name (axe scrollable-region-focusable fixed)', async () => {
  const renderPlaylistingView = await loadPlaylistingView();
  // VM shape per tests/playlisting-by-song.test.js's vmFor/row factories (the
  // shape screens/playlisting/adapter.js actually returns).
  const vm = {
    summary: [{ label: 'Total pitched', value: '1', sub: null }],
    funnel: { submitted: 1, responded: 1, accepted: 1, placed: 1 },
    filters: {
      statuses: [{ value: 'accepted', label: 'Accepted' }, { value: 'rejected', label: 'Rejected' }, { value: 'pending', label: 'Pending' }],
      platforms: [{ value: 'groover', label: 'Groover' }],
      tracks: [{ value: 'Neon Nights', label: 'Neon Nights' }],
    },
    submissions: [{
      id: '1',
      curator: 'DJ One',
      playlist: 'Chill Vibes',
      playlistUrl: '',
      platformKey: 'groover',
      platformName: 'Groover',
      statusKey: 'accepted',
      statusLabel: 'Accepted',
      statusTone: 'pos',
      track: 'Neon Nights',
      datePitched: '2026-05-01',
      dateResolved: '2026-05-03',
      feedback: 'Great track',
      creditsNum: null,
      credits: '—',
      source: 'extension',
      sourceBadge: 'From extension',
    }],
  };
  // 2026-09-25 optimize-16 w2b1 (u25): the pitch table is the Log tab's real <table>. Its scroll
  // plate must be reachable and named by keyboard (axe scrollable-region-focusable).
  const ctxP = { artistName: 'Elias Thorne III', playlistingViewMode: 'log' };
  const html = renderPlaylistingView(vm, ctxP);
  // 1.9 Plan D Task 11a: the Log is the kit's K12 table; its region is the plate.
  const plates = [...html.matchAll(/<div class="kit-table" id="ptc-log"([^>]*)>/g)];
  assert.ok(plates.length >= 1, 'the log table renders inside its scroll plate for a non-empty vm');
  for (const block of plates) {
    const attrs = block[1];
    assert.match(attrs, /tabindex="0"/, 'the scroll plate is keyboard-focusable (tabindex="0")');
    assert.match(attrs, /role="region"/, 'the scroll plate has an explicit region role');
    assert.match(attrs, /aria-labelledby="ptc-log-caption"/, 'the scroll plate is named by its caption');
  }
  assert.match(html, /<caption id="ptc-log-caption" class="kit-table__cap kit-vh">Pitch log<\/caption>/);
});

