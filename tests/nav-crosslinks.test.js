'use strict';

// nav-crosslinks.test.js — verifies N-1, N-2, C-1, E-1 from the nav
// grouping + cross-link spec.
//
// Assertions:
//   N-1: Data nav item uses its own icon, distinct from other Social-section
//        icons (S1-U4: Scrapers/Sync retired as separate nav entries — both
//        folded into the Data screen's Collect/Sync sections; this test now
//        pins Data's icon identity instead of a Sync-vs-Scrapers diff)
//   N-2: NAV_ITEMS contains the two section labels in order with correct route
//        items grouped under each
//   C-1: import allDone footer renders the "View in Discography" button
//   E-1: playlisting null-VM empty state has the updated copy + open-import
//
// C-3 (dashboard empty-releases card renders an open-import button) RETIRED
// S4-U2 (THE HOME SWAP): screens/dashboard/** is deleted; Today has no
// releases card at all (superseded-not-ported). No capability loss —
// Discography's own "No releases yet" empty state (screens/discography/
// view.js's renderImportButton()) carries the identical open-import
// data-action + "Import CSV" label already, on the live Discography route.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ── loaders ─────────────────────────────────────────────────────────────────

async function loadShell() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'layout', 'shell.js'));
}

async function loadImportOverlay() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'overlays', 'import-csv.js'));
}

async function loadPlaylistingView() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js'));
}

// ── helpers ──────────────────────────────────────────────────────────────────

// Minimal all-committed import state (triggers allDone footer).
function allDoneImportState() {
  return {
    importState: {
      open: true,
      service: 'spotify',
      files: [
        {
          name: 'songs.csv',
          path: '/tmp/songs.csv',
          service: 'spotify',
          detected: { serviceLabel: 'Spotify', formatLabel: 'Songs · per-release', dateRange: null, alreadyImported: false },
          preview: { ok: true, token: 'tok-1', counts: { newReleases: 2, newPoints: 0, newSnapshots: 0, noops: 0, errors: 0 } },
          status: 'committed',
          result: { imported: 2, skipped: 0 },
          error: null,
        },
      ],
    },
  };
}

// ── N-1: Data nav item has its own distinct icon ────────────────────────────
// S1-U4: Scrapers ("Collect") and Sync retired as their own NAV_ITEMS entries
// — both are now section pills on the ONE Data screen. The double-refresh
// concern this test used to pin (Sync mustn't reuse Scrapers' icon) no longer
// applies since there's only one nav entry for the honesty center now; this
// pins Data's icon identity + that it doesn't collide with a sibling
// Social-section icon (content's 'film' — S6-C5: Content reuses the same
// glyph Posts had, since layout/shell.js has no separate "content" icon and
// none was needed — today's 'dashboard' — S4-U2: Today reuses the same glyph
// Dashboard had, since layout/shell.js has no separate "today" icon and none
// was needed).

// U1.1 (audit F-00 / D1 + A1) REPURPOSES N-1. It pinned that Data's nav entry
// carried its own distinct icon; Data has no nav entry any more, so that
// assertion has no subject. The test keeps its real job — "no retired route
// has a nav entry" — and simply extends the list it sweeps to cover the whole
// of RETIRED_ROUTES, which is now the stronger version of what it always
// asserted about scrapers/sync/export. Sourced from the router's own Set, so
// this can never disagree with the resolver.
test('N-1: no RETIRED route has a NAV_ITEMS entry (U1.1: Data + Admin de-routed; was "Data uses the grid icon")', async () => {
  const { NAV_ITEMS } = await loadShell();
  const { RETIRED_ROUTES } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'router', 'index.js')
  );
  for (const retired of RETIRED_ROUTES) {
    assert.ok(
      !NAV_ITEMS.some((item) => item.route === retired),
      `${retired} is a retired route and must have no nav entry (it would be a doorway onto a screen the build does not ship)`,
    );
  }
  // The surviving Social-section icon-distinctness pin, rehomed onto the two
  // entries that still exist there.
  const today = NAV_ITEMS.find((item) => item.route === 'today');
  const content = NAV_ITEMS.find((item) => item.route === 'content');
  assert.ok(today && content, 'today and content items exist');
  assert.notEqual(today.iconName, content.iconName, 'today icon must differ from content icon');
  // S6-C5: posts/post-detail no longer have their own nav entries — retired
  // into Content.
  assert.ok(!NAV_ITEMS.some((item) => item.route === 'posts'), 'posts is no longer a nav item');
  assert.ok(!NAV_ITEMS.some((item) => item.route === 'post-detail'), 'post-detail is no longer a nav item');
});

// ── N-2: Section grouping structure ─────────────────────────────────────────

test('N-2: NAV_ITEMS contains Social and Streaming section labels in order', async () => {
  const { NAV_ITEMS } = await loadShell();

  const sectionIndices = {};
  const routeIndices = {};
  NAV_ITEMS.forEach((item, i) => {
    if (item.section) sectionIndices[item.section] = i;
    if (item.route) routeIndices[item.route] = i;
  });

  assert.ok(sectionIndices['Social'] != null, '"Social" section label present');
  assert.ok(sectionIndices['Streaming'] != null, '"Streaming" section label present');
  assert.ok(sectionIndices['Social'] < sectionIndices['Streaming'], '"Social" comes before "Streaming"');

  // U-90/U-91 (W4, ruling C-1 + RUL-07): the section divider LABELS stay
  // 'Social'/'Streaming' — profile.js's MODE_CONFIGS[modeId].navGroupEmphasis
  // still references these two literal strings by name, never by position —
  // but the island's drawn tab order (ELEVATED-APP.html:4496-4501) reshuffles
  // which routes sit under each. RUL-07 kills 'timeline' outright (it is no
  // longer in NAV_ITEMS at all — not just moved). 'connections' is PROMOTED
  // out of Settings into the fifth tab pill, landing in Streaming alongside
  // 'music'/'explore'. 'content' stays in Social (it is Today's neighbor in
  // the drawn order); 'data'/'settings'/'admin' stay peripheral 'menu' items
  // in Streaming exactly as S8-I1 left them.
  const socialIdx = sectionIndices['Social'];
  const streamingIdx = sectionIndices['Streaming'];
  for (const route of ['today', 'content']) {
    assert.ok(routeIndices[route] > socialIdx, `${route} is after the Social label`);
    assert.ok(routeIndices[route] < streamingIdx, `${route} is before the Streaming label`);
  }

  // Streaming section items come after the Streaming label. S1-U4: 'sync' no
  // longer has its own nav entry (folded into Data's Sync section). S5-M4:
  // 'music' replaces both 'discography' and 'playlisting' (THE MUSIC SWAP).
  // S2-X4: 'explore' replaces 'trends'/'compare'. U-90 (ruling C-1):
  // 'connections' is promoted out of Settings into this group as the fifth
  // tab pill, immediately after 'explore' in the drawn order. S8-I1:
  // 'audience' rounds out the group; 'settings' was always here too and is now
  // asserted explicitly. U1.1 (audit F-00): 'data' and 'admin' are dropped
  // from this list — both are RETIRED routes with no nav entry left, and N-1
  // above pins their absence. The two section-divider LABELS themselves are
  // untouched by U1.1 (profile.js's navGroupEmphasis still names both
  // literals), which is exactly what the first half of this test guards.
  // U2.3 (audit F-32/F-23, gate G3): 'audience' is dropped from this list too —
  // it is a RETIRED route now with no nav entry left, exactly as 'data' and
  // 'admin' were dropped at U1.1, and N-1 above pins its absence by sweeping
  // RETIRED_ROUTES against the array. The section-divider labels are untouched.
  for (const route of ['music', 'explore', 'connections', 'settings']) {
    assert.ok(routeIndices[route] > streamingIdx, `${route} is after the Streaming label`);
  }
});

// N-2 (RE-PINNED AGAIN, U-91/W4 — THE ISLAND CHROME, U03-PIN-TABLE.md #7):
// the flat topbar's <nav class="tb-routes"> of six tb-route-btns (incl.
// 'timeline'/'audience') is GONE with the retired topbar itself — U-03's
// island replaces it with a five-pill center capsule, <nav id="tabs"> inside
// #island, one <button class="tab"> per NAV_ITEMS entry carrying
// placement:'primary' (layout/shell.js's renderTabs(), filtered+rendered in
// array order). The surviving intent of N-2 is unchanged: the primary routes
// render as real, actionable data-action="route" buttons, in the ratified
// order, and no route label is ever emitted as a bare non-interactive div.
test('N-2: renderShell topbar renders the five primary routes as data-action="route" tab buttons, in order, never as bare non-interactive divs', async () => {
  const { renderShell } = await loadShell();
  const html = renderShell({
    workspace: { artists: [] },
    route: 'today',
    activeArtistId: null,
    bodyHtml: '',
    themeMode: 'light',
    theme: { mode: 'light' },
    notice: null,
    activity: null,
  });

  // 2026-09-27 optimize-16 sidebar (owner-approved SECOND pass): the sidebar
  // tree is Today · Audience · Releases · Content · Reports (layout/shell.js
  // SIDEBAR_TREE) — five FIXED rows. Roster, Ask and now Pitching all retire
  // from the tab rows entirely (still reachable via ⌘K / Today's "All
  // artists" link / Releases' own "Pitching log ›" link); Explore has no
  // BARE `data-route="explore"` row any more — every Explore row carries its
  // own `data-seg`. RUL-07 still kills 'timeline' outright.
  const expectedOrder = [
    { route: 'today' },
    { route: 'explore', seg: 'audience' },
    { route: 'music', section: 'catalog' },
    { route: 'content' },
    { route: 'explore', seg: 'report' },
    // 1.7 U0: the events Calendar is the sixth row.
    { route: 'event-calendar' },
  ];
  for (const { route, seg, section } of expectedOrder) {
    const re = new RegExp(`<button class="tab" type="button" data-action="route" data-route="${route}"`
      + `${seg ? ` data-seg="${seg}"` : ''}${section ? ` data-section="${section}"` : ''}`);
    assert.match(html, re, `${route}${seg ? `/${seg}` : ''}${section ? `/${section}` : ''} renders as a real, actionable data-action="route" tab button`);
  }

  const centerNavStart = html.indexOf('<nav id="tabs"');
  assert.ok(centerNavStart > -1, 'primary routes <nav id="tabs"> block found');
  const centerNavEnd = html.indexOf('</nav>', centerNavStart);
  const centerNav = html.slice(centerNavStart, centerNavEnd);

  const indices = expectedOrder.map(({ route, seg, section }) => centerNav.indexOf(
    `data-route="${route}"${seg ? ` data-seg="${seg}"` : ''}${section ? ` data-section="${section}"` : ''}`,
  ));
  assert.ok(indices.every((i) => i >= 0), 'every primary route appears inside the sidebar tab cluster');
  for (let i = 1; i < indices.length; i++) {
    assert.ok(indices[i] > indices[i - 1], `row ${i} follows row ${i - 1} in the primary route order`);
  }

  // Peripheral AND demoted routes never render as tab pills in the sidebar.
  assert.match(html, /<nav class="sb-foot"[^>]*>[\s\S]*data-route="connections"/, 'Connections sits in the sidebar footer');
  assert.doesNotMatch(centerNav, /data-nav-id="roster"/, 'Roster is not a primary tab pill (2026-09-27 optimize-16 nav)');
  assert.doesNotMatch(centerNav, /data-nav-id="ask"/, 'Ask is not a primary tab pill (2026-09-27 optimize-16 nav)');
  for (const peripheral of ['data', 'settings', 'admin', 'connections']) {
    assert.doesNotMatch(centerNav, new RegExp(`data-route="${peripheral}"`), `${peripheral} is not a primary tab pill`);
  }
  // RUL-07: timeline is not merely absent from the five — it does not exist
  // anywhere in the rendered chrome at all.
  assert.doesNotMatch(html, /data-route="timeline"/, 'timeline renders nowhere in the shell — RUL-07 kills it, does not hide it');

  // Route labels are never emitted as bare non-interactive divs — every
  // visible label lives inside an actionable <button>, matching N-2's
  // original "section labels are non-interactive" spirit (there is no
  // .nav-section divider left to test directly).
  assert.doesNotMatch(html, /<div[^>]*>(Today|Audience|Releases|Content|Reports|Connections)<\/div>/, 'route labels are never rendered as bare non-interactive divs');

  // RE-PINNED accessible-name contract (was: title === aria-label on a
  // .tb-route-btn — that markup is retired with the topbar). The sidebar's
  // .tab buttons carry no title/aria-label at all beyond the escaped visible
  // label: renderTabs() emits ONLY the label as the button's text content, so
  // its accessible name is that text per the standard button accname
  // computation — the STRONGER guarantee (no separate attribute to drift out
  // of sync with what's on screen), not a weaker one.
  // 2026-09-27 optimize-16 sidebar (second pass): Today and Releases stand in
  // as the pinned rows to check (Roster/Connections/Pitching no longer have a
  // tab row here).
  for (const [route, label] of [['today', 'Today'], ['music', 'Releases']]) {
    const tagMatch = centerNav.match(new RegExp(`<button class="tab" type="button" data-action="route" data-route="[a-z]+"[^>]*data-nav-id="${route}"[^>]*>([\\s\\S]*?)</button>`));
    assert.ok(tagMatch, `${route} tab button found in the sidebar nav`);
    const openTag = tagMatch[0].slice(0, tagMatch[0].indexOf('>') + 1);
    // 2026-09-24 optimize-16 Rail Q: the collapsed icon rail requires an aria-label on every
    // row (owner brief); it must equal the visible word, so the name still cannot drift.
    assert.ok(!/\btitle="/.test(openTag), `${route} tab button carries no title (the styled rail tooltip is the only one)`);
    assert.match(openTag, new RegExp(`aria-label="${label}">$`), `${route} tab button's aria-label is exactly its visible word`);
    assert.match(tagMatch[1], /<span class="sb-ic" aria-hidden="true">/, `${route}'s glyph is aria-hidden, so it adds nothing to the name`);
    assert.equal(tagMatch[1].replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ''), label, `${route} button's visible text content equals its accessible name ("${label}")`);
  }
});

// ── C-1: import allDone footer has "View in Discography" button ──────────────

test('C-1: allDone footer renders "View in Discography" + "Done" buttons', async () => {
  const { renderImportModal } = await loadImportOverlay();
  const html = renderImportModal(allDoneImportState(), {});
  assert.match(html, /data-action="import-close">Done</, '"Done" button present in allDone footer');
  assert.match(html, /data-action="import-view-discography"/, '"View in Discography" button present');
  assert.match(html, /View in Discography/, 'button label text');
});

test('C-1: non-allDone footer does NOT show "View in Discography"', async () => {
  const { renderImportModal } = await loadImportOverlay();
  const html = renderImportModal({ importState: { open: true, service: 'spotify', files: [] } }, {});
  assert.doesNotMatch(html, /import-view-discography/, 'no discography button when not allDone');
});

// ── E-1: playlisting null-VM empty state updated copy + one action ───────────────────

test('E-1: playlisting null-VM empty state uses updated copy and offers one action', async () => {
  const { renderPlaylistingView } = await loadPlaylistingView();
  // Pass null vm — triggers the honest empty state.
  const html = renderPlaylistingView(null, { playlistingFilter: { status: '', platform: '' } });
  // Old misleading copy must not appear.
  assert.doesNotMatch(html, /playlisting read model is connected/, 'stale "read model connected" copy removed');
  // 1.9 Plan D Task 11 (S16): the K17 empty state, one line with no figure in
  // it (an unread record never reads as zero), and one action.
  assert.match(html, /<p class="kit-empty__line">No pitches logged yet\.<\/p>/, 'updated empty-state copy present');
  assert.ok(!/kit-empty__note/.test(html), 'no second sentence');
  // r18-writing fix 3: one action. An owner-data writer gets "Log a pitch…";
  // Import CSV lives in the palette, and only an edition reader (who cannot
  // hand-log) gets the import as the fallback action.
  assert.match(html, /data-action="playlisting-log-pitch"><span class="kit-btn__label">Log a pitch…</, 'Log a pitch… button present');
  assert.ok(!html.includes('data-action="open-import"'), 'no second import button beside it');
  const edReader = renderPlaylistingView(null, { editionRole: 'reader', playlistingFilter: { status: '', platform: '' } });
  assert.match(edReader, /data-action="open-import"/, 'edition reader gets the import fallback');
  assert.ok(!edReader.includes('playlisting-log-pitch"'), 'edition reader never gets the hand log');
});
