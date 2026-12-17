'use strict';

// settings-rehome.test.js — Verifies the IA declutter (Unit A) is complete and
// consistent, UPDATED for S1-U4 (the strangler swap): Health retired from
// Settings entirely (it's now a Data screen section, not a settings
// sub-section) while Connections stays put. Sections:
// (a) SECTIONS + SUBNAV + both SETTINGS_SECTIONS Sets contain connections
//     (NOT health) and match each other.
// (b) REHOMED_ROUTES (+ REHOMED_SECTIONS) redirect logic is defined in
//     router/index.js for connections→settings and health→data (+
//     scrapers/sync/export→data).
// (c) No bare data-route="connections" string remains anywhere under
//     renderer/social/ (grep over source text). data-route="health" is
//     EXPECTED now (old deep links still emit it; REHOMED_ROUTES catches it).
// (d) screens/index.js does not import ./live/ (barrel removed from boot path).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer', 'social');
const SCREENS_DIR = path.resolve(RENDERER_DIR, 'screens');

function readSource(rel) {
  return fs.readFileSync(path.resolve(RENDERER_DIR, rel), 'utf8');
}

// ── (a) SECTIONS / SUBNAV / SETTINGS_SECTIONS consistency ────────────────────

test('settings/index.js SECTIONS map contains connections, NOT health (S1-U4: health retired from Settings)', () => {
  const src = readSource('screens/settings/index.js');
  assert.match(src, /connections:\s*\{/, 'connections section registered in SECTIONS map');
  assert.doesNotMatch(src, /\n\s*health:\s*\{/, 'health section no longer registered in SECTIONS map');
});

// OE-U1: owner finding — "the integrations and connections menu on the
// settings are not merged and one of them looks god awful compared to the
// other". 'integrations' retired as its own SECTIONS entry AND as its own
// file; its render now happens INSIDE the 'connections' entry.
test("settings/index.js SECTIONS map does NOT contain 'integrations' (OE-U1)", () => {
  const src = readSource('screens/settings/index.js');
  assert.doesNotMatch(src, /\n\s*integrations:\s*\{/, 'integrations section no longer registered in SECTIONS map');
  assert.doesNotMatch(src, /from '\.\/integrations\.js'/, 'no import of the retired integrations.js');
});

test('screens/settings/integrations.js no longer exists (OE-U1: deleted after the merge, not carried verbatim)', () => {
  assert.ok(
    !fs.existsSync(path.resolve(SCREENS_DIR, 'settings', 'integrations.js')),
    'screens/settings/integrations.js deleted'
  );
});

// UNIT-8 REDO (owner pixel-reject, 2026-07-24): the assertion that used to
// live here checked views/settings-shell.js's SUBNAV list — an in-body local
// nav rail. That rail is exactly what the owner rejected on sight, and the
// page grammar reserves a local rail for Explore alone; Settings' section
// switch is now a topbar SUBBAR, declared by screens/settings/index.js's
// SECTION_SEGMENTS + its registerScreen `subbar(ctx)` hook (the same mechanism
// Timeline/Music/Data adopted in units 2/3/4/7).
//
// The lesson recorded with this rewrite: the OLD test passed against the
// rejected UI. A test that asserts "the nav list has the right ids" cannot
// tell you the nav list should not exist. So this replacement asserts the
// SHAPE of the shell (no nav markup at all), not just its contents.
// Asserted against the RENDERED OUTPUT, not the source text: the source still
// carries a long header comment explaining what was deleted and why (naming
// `.set-subnav`, `SUBNAV_GROUPS` and `settings-set-section`), and a grep-based
// assertion would trip over the explanation of the fix. Rendering is also the
// stronger claim — it proves the user sees no rail, not merely that a
// particular identifier is absent from a file.
test('settingsShell() renders NO local nav rail (UNIT-8 REDO: section switch moved to the topbar subbar)', async () => {
  const mod = await import('file://' + path.resolve(RENDERER_DIR, 'views', 'settings-shell.js'));
  const html = mod.settingsShell('<p id="section-body">body</p>');

  assert.match(html, /<p id="section-body">body<\/p>/, 'the section body is passed through');
  assert.doesNotMatch(html, /<nav[\s>]/, 'no <nav> element');
  assert.doesNotMatch(html, /<aside[\s>]/, 'no <aside> second column');
  assert.doesNotMatch(html, /set-subnav/, 'no .set-subnav local nav rail');
  assert.doesNotMatch(html, /settings-set-section/, 'no in-body section-switch buttons');
  assert.doesNotMatch(html, /<button/, 'the shell itself contributes no controls at all');
});

test('settings/index.js SECTION_SEGMENTS is the topbar subbar rail (UNIT-8 REDO)', () => {
  const src = readSource('screens/settings/index.js');
  assert.match(src, /const SECTION_SEGMENTS\s*=\s*\[/, 'SECTION_SEGMENTS declared');
  assert.match(src, /subbar\s*\(\s*ctx\s*\)\s*\{/, 'registerScreen declares a subbar(ctx) hook');

  const match = src.match(/const SECTION_SEGMENTS\s*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(match, 'SECTION_SEGMENTS array literal found');
  const ids = [...match[1].matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]);

  // KICKOFF §5 item 8's ratified V5 Settings trio leads the rail, in order.
  assert.deepEqual(ids.slice(0, 3), ['appearance', 'connections', 'organization'],
    'the three ratified V5 Settings sections lead the subbar, in KICKOFF order');
  // Scraping / Export & Sync are retired as Settings sections outright — their
  // controls merged into the Data screen (Data → Collect / Data → Export).
  assert.ok(!ids.includes('scraping'), 'scraping is no longer a Settings section (merged into Data → Collect)');
  assert.ok(!ids.includes('export-sync'), 'export-sync is no longer a Settings section (merged into Data → Export)');
  assert.ok(!ids.includes('health'), 'health is no longer a Settings section (S1-U4: Data → Health)');
  assert.ok(!ids.includes('integrations'), 'integrations is no longer a Settings section (OE-U1: merged into connections)');
});

// UNIT-8 REDO: the merge is only real once the old files are GONE. Left on
// disk they are dead code that the next reader (human or agent) mistakes for
// a live surface — the same trap `screens/settings/integrations.js` was
// deleted to avoid at OE-U1, asserted directly above.
test('screens/settings/scraping.js no longer exists (UNIT-8 REDO: merged into Data → Collect)', () => {
  assert.ok(
    !fs.existsSync(path.resolve(SCREENS_DIR, 'settings', 'scraping.js')),
    'screens/settings/scraping.js deleted — its controls live in screens/data/sections/collect.js'
  );
});

test('screens/settings/export-sync.js no longer exists (UNIT-8 REDO: merged into Data → Export)', () => {
  assert.ok(
    !fs.existsSync(path.resolve(SCREENS_DIR, 'settings', 'export-sync.js')),
    'screens/settings/export-sync.js deleted — its controls live in the Data screen\'s Export section'
  );
});

test('settings/handlers.js SETTINGS_SECTIONS Set contains connections, NOT health, NOT integrations', () => {
  const src = readSource('screens/settings/handlers.js');
  const match = src.match(/const SETTINGS_SECTIONS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(match, 'SETTINGS_SECTIONS Set literal found in handlers.js');
  const ids = match[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
  assert.ok(ids.includes('connections'), 'connections in handlers.js SETTINGS_SECTIONS');
  assert.ok(!ids.includes('health'), 'health no longer in handlers.js SETTINGS_SECTIONS');
  assert.ok(!ids.includes('integrations'), 'integrations no longer in handlers.js SETTINGS_SECTIONS (OE-U1)');
});

test('state/index.js SETTINGS_SECTIONS Set contains connections, NOT health, NOT integrations', () => {
  // seam E1: the SETTINGS_SECTIONS declaration moved verbatim to
  // state/index.js; app.js now only imports the constant.
  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'state', 'index.js'), 'utf8');
  const match = appSrc.match(/const SETTINGS_SECTIONS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(match, 'SETTINGS_SECTIONS Set literal found in state/index.js');
  const ids = match[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
  assert.ok(ids.includes('connections'), 'connections in state/index.js SETTINGS_SECTIONS');
  assert.ok(!ids.includes('health'), 'health no longer in state/index.js SETTINGS_SECTIONS');
  assert.ok(!ids.includes('integrations'), 'integrations no longer in state/index.js SETTINGS_SECTIONS (OE-U1)');
});

// OE-U1 REHOMED section seed: settings-set-section intercepts a stale
// section='integrations' deep-link and seeds 'connections' instead of
// letting it silently no-op — same posture as the S1-U4 health redirect.
test("settings/handlers.js 'settings-set-section' redirects section='integrations' to 'connections' (OE-U1)", () => {
  const src = readSource('screens/settings/handlers.js');
  assert.match(src, /section === 'integrations'/, "settings-set-section intercepts section==='integrations'");
  assert.match(src, /section = 'connections'/, "redirects by seeding section = 'connections'");
});

// OE-U1 REHOMED section seed at boot-restore time: a persisted
// sa_settings_section='integrations' also lands on 'connections', not a
// silent default fallback to 'personas'.
test("state/index.js restoreState() seeds a persisted section='integrations' to 'connections' (OE-U1)", () => {
  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'state', 'index.js'), 'utf8');
  assert.match(appSrc, /section === 'integrations'/, "restoreState intercepts a persisted section==='integrations'");
  assert.match(appSrc, /state\.settingsSection = 'connections'/, "seeds state.settingsSection = 'connections'");
});

test('both SETTINGS_SECTIONS Sets (state/index.js + handlers.js) contain the same ids', () => {
  // seam E1: the SETTINGS_SECTIONS declaration moved verbatim to state/index.js.
  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'state', 'index.js'), 'utf8');
  const handlersrc = readSource('screens/settings/handlers.js');
  const appMatch = appSrc.match(/const SETTINGS_SECTIONS = new Set\(\[([^\]]+)\]\)/);
  const handlerMatch = handlersrc.match(/const SETTINGS_SECTIONS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(appMatch && handlerMatch, 'both SETTINGS_SECTIONS Sets found');
  const appIds = appMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).sort();
  const handlerIds = handlerMatch[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).sort();
  assert.deepEqual(appIds, handlerIds, 'state/index.js and handlers.js SETTINGS_SECTIONS are identical');
});

// ── (b) REHOMED_ROUTES + REHOMED_SECTIONS defined ────────────────────────────

test("router/index.js defines REHOMED_ROUTES + REHOMED_SECTIONS for health/scrapers/sync/export — connections is DELIBERATELY ABSENT (U-90, ruling C-1: promoted to a first-class route, not rehomed)", () => {
  // Seam E4: REHOMED_ROUTES moved from app.js to router/index.js — the ONE
  // source now; app.js and the restoreState() rehome hook both import it (+
  // REHOMED_SECTIONS, S1-U4) from here instead of each holding their own copy.
  const routerSrc = fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', 'router', 'index.js'), 'utf8');
  assert.match(routerSrc, /const REHOMED_ROUTES\s*=\s*\{/, 'REHOMED_ROUTES constant defined');
  // U-90 (W4, ruling C-1): connections is GONE from REHOMED_ROUTES. It used to
  // redirect onto Settings while it was a sub-section; the port promotes it to
  // a first-class route (screens/connections/**, in the boot barrel and the
  // island's fifth tab pill), so a surviving redirect entry would silently
  // undo the promotion — every click on the Connections tab would land back
  // on Settings. This is an EXACT-ABSENCE pin, not a retarget: the key itself
  // must not appear in the object literal at all.
  assert.doesNotMatch(routerSrc, /connections:\s*'[a-z-]+'/, 'connections key must NOT appear in REHOMED_ROUTES — it is a first-class route now, never redirected');
  // U1.1 (audit F-00) FLIPS the polarity for health/scrapers/sync/team,
  // exactly as U-90 flipped it for connections above and for the same class of
  // reason: an alias that redirects onto a RETIRED chassis is worse than no
  // alias, because it lands the user on a screen the build does not ship. All
  // four are RETIRED_ROUTES members now, so the keys must be absent from both
  // maps — an EXACT-ABSENCE pin, not a retarget. 'export' LEFT this loop
  // (S9-EXPLORE-REDESIGN.md §2.5b, U10): it is REHOMED now, not retired — see
  // the positive pin below, mirroring compare/posts/dashboard.
  for (const retired of ['health', 'scrapers', 'sync', 'team']) {
    assert.doesNotMatch(
      routerSrc, new RegExp(`\\n\\s*${retired}:\\s*'[a-z-]+'`),
      `${retired} must NOT appear as a key in REHOMED_ROUTES/REHOMED_SECTIONS — it is a retired route, resolved by resolveRoute()`,
    );
  }
  assert.match(routerSrc, /const REHOMED_SECTIONS\s*=\s*\{/, 'REHOMED_SECTIONS constant defined');
  // Same absence pin on the companion map — connections has no sub-navigation
  // seed to apply because it is not being redirected anywhere.
  assert.doesNotMatch(routerSrc, /connections:\s*'connections'/, 'connections section id must NOT appear in REHOMED_SECTIONS — nothing redirects onto it any more');
  // The rehomes that SURVIVE U1.1 — pinned so the retired-key sweep above can
  // never be satisfied by gutting the maps wholesale.
  // S9 · U1: the compare rehome SURVIVES but its section id changed from the
  // deleted canvas mode ('compare') to the crossplat FAMILY — §2.4's "repoint
  // the compare deep link". Still an exact pin, still proving the map was not
  // gutted wholesale; it just names where the link honestly lands now.
  assert.match(routerSrc, /compare:\s*'compare'/, 'S9 · U5: the compare section id in REHOMED_SECTIONS names the built Compare SEGMENT (retargeted from U1\'s interim crossplat family)');
  assert.match(routerSrc, /posts:\s*'library'/, 'posts section id in REHOMED_SECTIONS is library');
  assert.match(routerSrc, /dashboard:\s*'today'/, 'dashboard still rehomes to today');
  // S9-EXPLORE-REDESIGN.md §2.5b, U10: export joins the REHOMED set, landing
  // on the Report SEGMENT exactly like compare lands on its own segment above.
  assert.match(routerSrc, /export:\s*'explore'/, 'export rehomes to explore in REHOMED_ROUTES');
  assert.match(routerSrc, /export:\s*'report'/, 'export section id in REHOMED_SECTIONS names the Report segment');
});

// ── (c) No bare data-route="connections" in source (health is EXPECTED now) ──

function collectJsFiles(dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (e.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

// U1.1 (audit F-00) REPLACES this gate's subject. It banned bare
// `data-route="connections"` — correct when Connections was a Settings
// SUB-SECTION and the only working form was the `data-route="settings"
// data-section="connections"` pair. U-90 promoted Connections to a
// first-class, registry-owned route (the island's fifth tab), so the bare form
// is now correct too, and U1.1 depends on it: every CTA rehomed off the
// retired Data/Admin surfaces points at it that way. Both forms resolve today
// (SETTINGS_SECTIONS still contains 'connections' and ~10 shipped call sites
// use the pair), so neither can honestly be banned.
//
// The file-sweep MECHANISM is kept and re-aimed at the gate this unit actually
// needs: no source file outside the retired trees themselves may emit a
// data-route naming a RETIRED route. That is the census this unit's acceptance
// runs by hand, pinned so it cannot regress silently. screens/data/** and
// screens/admin/** are excluded because they are unreachable, not yet deleted
// (U1.1b) — their internal cross-links are inert.
test('no data-route names a RETIRED route anywhere outside screens/data|admin (U1.1; was the bare-connections ban)', () => {
  const files = collectJsFiles(RENDERER_DIR);
  const violations = [];
  // 'export' LEFT this list (S9-EXPLORE-REDESIGN.md §2.5b, U10): it is
  // REHOMED now (REHOMED_ROUTES: export → explore), not retired — a
  // data-route="export" would resolve fine via navigateTo(), same posture as
  // 'posts'/'dashboard'/'compare', none of which are in this list either.
  const RETIRED = ['data', 'admin', 'health', 'scrapers', 'sync', 'team'];
  const pattern = new RegExp(`data-route="(${RETIRED.join('|')})"`);
  for (const f of files) {
    const rel = path.relative(RENDERER_DIR, f);
    if (rel.startsWith(`screens${path.sep}data${path.sep}`) || rel.startsWith(`screens${path.sep}admin${path.sep}`)) continue;
    const src = fs.readFileSync(f, 'utf8');
    const m = src.match(pattern);
    if (m) violations.push(`${rel}: emits ${m[0]}`);
  }
  assert.deepEqual(violations, [], `Live entry points onto retired routes found:\n${violations.join('\n')}`);
});

// ── (d) screens/index.js barrel does not import ./live/, ./scrapers/, ── ─────
// ./sync/, ./export/, ./health/ (S1-U4: all retired as top-level routes) ─────

test('screens/index.js does not import ./live/ (live screen removed from boot barrel)', () => {
  const src = fs.readFileSync(path.resolve(SCREENS_DIR, 'index.js'), 'utf8');
  assert.doesNotMatch(src, /import.*['"]\.\/live\//,
    'screens/index.js must not import the live/ folder (deleted)');
});

test('screens/index.js does not import health as a top-level route', () => {
  const src = fs.readFileSync(path.resolve(SCREENS_DIR, 'index.js'), 'utf8');
  assert.doesNotMatch(src, /^import.*['"]\.\/health\//m,
    'health is now a Data screen section, not a barrel import');
});

// U-90 (W4, ruling C-1) FLIPS the polarity of this gate for 'connections'
// specifically: it used to be a settings sub-section reached with NO barrel
// import of its own (renderConnectionsView pulled in-place by
// screens/settings/index.js); the port promotes it to a first-class,
// registry-owned route — the fifth tab pill in the island chrome — which
// means screens/index.js MUST import it now, exactly like every other
// top-level route's own screens/<name>/index.js. A missing import here is
// the promotion silently failing to register at all (the screen exists and
// is built, but nothing in the boot barrel ever runs its registerScreen()).
test('screens/index.js DOES import connections as a top-level route (U-90, ruling C-1: promoted out of Settings)', () => {
  const src = fs.readFileSync(path.resolve(SCREENS_DIR, 'index.js'), 'utf8');
  assert.match(src, /^import\s+['"]\.\/connections\/index\.js['"];?\s*$/m,
    "screens/index.js must import './connections/index.js' as a top-level barrel entry");
});

test('screens/index.js does not import scrapers, sync, or export as top-level routes (S1-U4)', () => {
  const src = fs.readFileSync(path.resolve(SCREENS_DIR, 'index.js'), 'utf8');
  assert.doesNotMatch(src, /^import.*['"]\.\/scrapers\//m,
    'scrapers is now the Data screen\'s Collect section, not a barrel import');
  assert.doesNotMatch(src, /^import.*['"]\.\/sync\//m,
    'sync is now a Data screen section, not a barrel import');
  assert.doesNotMatch(src, /^import.*['"]\.\/export\//m,
    'export is now a Data screen section, not a barrel import');
});

test('screens/scrapers/, screens/sync/, screens/export/, screens/health/ no longer exist as directories', () => {
  // S1-U4: all four retired routes' directories were deleted; their reused
  // view/handlers/adapter code moved under screens/data/**.
  assert.ok(!fs.existsSync(path.join(SCREENS_DIR, 'scrapers')), 'screens/scrapers/ deleted');
  assert.ok(!fs.existsSync(path.join(SCREENS_DIR, 'sync')), 'screens/sync/ deleted');
  assert.ok(!fs.existsSync(path.join(SCREENS_DIR, 'export')), 'screens/export/ deleted');
  assert.ok(!fs.existsSync(path.join(SCREENS_DIR, 'health')), 'screens/health/ deleted');
});

// ── §10 Single-header: section renders must not include their own H1 ──────────

test('§10: renderConnectionsView (empty state) contains no h1 or page-title', async () => {
  const mod = await import('file://' + path.resolve(RENDERER_DIR, 'screens', 'connections', 'view.js'));
  const html = mod.renderConnectionsView({ apiVMs: [] }, {});
  assert.ok(!/<h1[\s>]/i.test(html), 'connections empty state has no <h1> element');
  assert.ok(!html.includes('page-title'), 'connections empty state has no page-title class');
});

test('§10: renderConnectionsView (with accounts) contains no h1 or page-title', async () => {
  const mod = await import('file://' + path.resolve(RENDERER_DIR, 'screens', 'connections', 'view.js'));
  const vm = {
    apiVMs: [{
      platform: 'spotify', accountId: 'acc-1', label: 'Spotify',
      section: 'api', authModel: 'keyless', connected: true,
      expired: false, freshness: 'Public API', inCatalog: false,
      loopbackConnected: false, oauthPending: false, prereqNote: null,
      fields: [],
    }],
  };
  const html = mod.renderConnectionsView(vm, {});
  assert.ok(!/<h1[\s>]/i.test(html), 'connections view has no <h1> element');
  assert.ok(!html.includes('page-title'), 'connections view has no page-title class');
});

// §10's renderHealthView pin retired with the tree (U4.3/U1.1b):
// screens/data/health/** is deleted outright (R3 — health was never one of
// the KEEP-DORMANT sync/team/export trees). No replacement view exists to
// repoint this assertion to.

// ── S1-U4: settings deep-link with section=health redirects to data+health ──

// U1.1 (audit F-00 / D16): retargeted from Data ▸ Health to Connections. The
// interception itself is still pinned — a stale section='health' deep-link
// must never fall through to the SETTINGS_SECTIONS allowlist and silently
// no-op. Only the destination changed, and the dataSection seed is now pinned
// ABSENT so a half-done retarget cannot pass.
test("settings/handlers.js 'settings-set-section' redirects section='health' to Connections (U1.1 / D16, was Data ▸ Health)", () => {
  const src = readSource('screens/settings/handlers.js');
  assert.match(src, /section === 'health'/, "settings-set-section intercepts section==='health'");
  assert.match(src, /navigateTo\(ctx, 'connections'/, "redirects via navigateTo(ctx, 'connections', …)");
  assert.doesNotMatch(src, /ctx\.dataSection = /, 'no ctx.dataSection seed survives — the Data screen is retired');
});
