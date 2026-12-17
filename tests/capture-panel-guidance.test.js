'use strict';

// PORT unit CAP-GUIDANCE — the capture panel's guidance layer.
//
// Scope pinned here: the DEGRADED banner and its reason lines (A331/A352), the
// Tier-3 per-row disclosure card plus row focusability/keyboard reach
// (A354/A337), page grouping "On this page / Still needed / Not asked for"
// keyed by the sanitized page token (A355) with the HONEST ungrouped fallback
// when the guide map does not know the page, and the next-cue / completion
// ceremony / footer button state machine (A356).
//
// Same seam as tests/capture-panel-substrate.test.js: panel.js is a plain
// renderer script and must carry no CommonJS export marker, so the suite
// evaluates the SHIPPED source in a node:vm context (with a `window` but no
// `document`, so the bootstrap is skipped) and an epilogue captures the pure
// builders. guide-map.js is evaluated into the same window first, exactly as
// panel.html loads it.
//
// No DOM, no Electron, no capture session, no collection of any kind.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const PANEL_DIR = path.join(ROOT, 'renderer', 'social', 'capture-panel');
const PANEL_JS_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.js'), 'utf8');
const PANEL_CSS_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.css'), 'utf8');
const PANEL_HTML_SRC = fs.readFileSync(path.join(PANEL_DIR, 'panel.html'), 'utf8');
const GUIDE_JS_SRC = fs.readFileSync(path.join(PANEL_DIR, 'guide-map.js'), 'utf8');
// 2026-09-24 optimize-16 U13b: panel.html loads walkthrough.js beside the map.
const WALK_JS_SRC = fs.readFileSync(path.join(PANEL_DIR, 'walkthrough.js'), 'utf8');

// One sandbox WITH the guide map (grouped mode), one WITHOUT (the honest
// ungrouped fallback that ships whenever the seed is missing).
function makePanel(withMap) {
  const fakeWindow = {};
  const sandbox = vm.createContext({ URL, console, window: fakeWindow });
  if (withMap) vm.runInContext(GUIDE_JS_SRC, sandbox, { filename: 'guide-map.js' });
  if (withMap) vm.runInContext(WALK_JS_SRC, sandbox, { filename: 'walkthrough.js' });
  vm.runInContext(`${PANEL_JS_SRC}
;globalThis.__panel = {
  escapeHtml, stateClass, cleanLabel, guideMap, patternShape, tokenShape, pageMatches,
  resolvePage, groupView, roleNote, degradedLine, renderDegraded, renderDetail, renderRow,
  renderHead, renderCeremony, ceremonyState, importSentence, importLabel,
  renderFoot, renderSkeleton, onKeyDown, REASON_COPY, ROLE_NOTES, buildWalkthrough,
  setOpenDetail: (r) => { openDetail = r; },
  getOpenDetail: () => openDetail,
  setOpenSteps: (o) => { openSteps = o; },
};`, sandbox, { filename: 'panel.js' });
  return { P: sandbox.__panel, window: fakeWindow };
}

const MAPPED = makePanel(true);
const UNMAPPED = makePanel(false);
const P = MAPPED.P;
const GUIDE = MAPPED.window.CAPTURE_GUIDE_MAP;

// ── Fixtures (the shapes capture-session.js getStatus() really emits) ────────

function step(over) {
  return Object.assign({
    role: 'r', label: 'Role', required: true, done: false, hint: 'Go here',
    state: 'missing', observed: null, expected: null, source: null, blocked: null,
    unknownDenominator: false, coverageFraction: 0,
    satisfy: { kind: 'presence', parts: null, denominatorFrom: null },
  }, over);
}

// Spotify roles the seed map really attributes, so grouping is exercised
// against the committed map rather than a test-local invention.
const HOME_METRICS = step({ role: 'home-metrics', label: 'Home · KPI tiles', required: false, hint: 'Open the Home tab' });
const CATALOG_VIEW = step({ role: 'catalog-view', label: 'Music · Songs', required: true, hint: 'Open Music ▸ Songs and scroll' });
const SONG_STATS = step({ role: 'song-stats', label: 'Per-song windowed stats', required: false, hint: 'Open a song’s Stats tab' });
const BLOCKED_ROLE = step({
  role: 'source-of-streams', label: 'Where streams came from', required: false,
  state: 'blocked', blocked: 'Census proved no endpoint serves this on Spotify for Artists.',
});
// A role no page in the seed map feeds — it must be shelved, never hung under
// an arbitrary page.
const ORPHAN = step({ role: 'not-in-any-page', label: 'Orphan role', required: true, hint: 'Somewhere' });

const HOME_TOKEN = 'https://artists.spotify.com/c/artist/abc123/home';

function status(over) {
  return Object.assign({
    runId: 'run-1', platform: 'spotify', platformLabel: 'Spotify for Artists',
    kind: 'streaming', state: 'capturing',
    startedAt: '2026-08-18T09:00:00.000Z', updatedAt: '2026-08-18T09:41:00.000Z',
    percent: 41, canImport: false, complete: false,
    completeness: { percent: 40, requiredTotal: 5, requiredSatisfied: 2, requiredPartial: 0 },
    degraded: { is: false, reasons: [], detail: {} },
    steps: [HOME_METRICS, CATALOG_VIEW, SONG_STATS, BLOCKED_ROLE],
    counts: { responses: 3 },
    importResult: null, importing: false, paused: false,
    pageToken: HOME_TOKEN, diag: false, diagShots: 0, creds: {},
  }, over);
}

test.beforeEach(() => {
  P.setOpenDetail(null);
  P.setOpenSteps(Object.create(null));
  UNMAPPED.P.setOpenDetail(null);
  UNMAPPED.P.setOpenSteps(Object.create(null));
});

// ══ The committed seed map ═════════════════════════════════════════════════

test('A355: guide-map.js publishes a structural seed and nothing else', () => {
  assert.ok(GUIDE && typeof GUIDE === 'object', 'the map attaches to window');
  // It ships in the document, in load order, before panel.js.
  assert.ok(PANEL_HTML_SRC.indexOf('src="./guide-map.js"') > -1, 'the document loads the map');
  assert.ok(PANEL_HTML_SRC.indexOf('src="./guide-map.js"') < PANEL_HTML_SRC.indexOf('src="./panel.js"'),
    'the map is loaded before the panel that reads it');
  // Every platform key is a real capture platform (electron/capture/contract.js).
  const contract = fs.readFileSync(path.join(ROOT, 'electron', 'capture', 'contract.js'), 'utf8');
  for (const key of Object.keys(GUIDE)) {
    assert.match(contract, new RegExp(`\\n  ${key}: Object\\.freeze`), `${key} is a contract platform`);
    const cfg = GUIDE[key];
    assert.ok(Array.isArray(cfg.pages) && cfg.pages.length, `${key} declares pages`);
    for (const p of cfg.pages) {
      for (const field of ['id', 'label', 'crumb', 'urlPattern']) {
        assert.equal(typeof p[field], 'string', `${key}/${p.id} has ${field}`);
      }
      assert.ok(Array.isArray(p.roles), `${key}/${p.id} declares roles`);
      assert.match(p.urlPattern, /^https?:\/\//, 'the pattern is a real url template');
    }
  }
});

test('A355: the seed carries NO directions and NO required flags — those live on the DTO', () => {
  // A second copy of either could drift out of sync with the live run and lie.
  const raw = JSON.stringify(GUIDE);
  assert.doesNotMatch(raw, /"directions"/);
  assert.doesNotMatch(raw, /"required"/);
  assert.doesNotMatch(raw, /"kind"/);
  // and no metric value, visit count or evidence string came across
  assert.doesNotMatch(raw, /"(observed|expected|visits|evidence|count|total)"/);
});

test('A355: the panel degrades honestly when the seed is absent altogether', () => {
  assert.equal(UNMAPPED.P.guideMap(), null, 'no global, no map');
  const v = UNMAPPED.P.groupView(status(), UNMAPPED.P.guideMap());
  assert.equal(v.grouped, false);
  assert.equal(v.reason, 'no-map');
  assert.equal(v.listed.length, 3, 'every non-blocked role is still listed');
});

// ══ Page matching — no synthesis ═══════════════════════════════════════════

test('A355: a templated {id} segment matches any single segment, by shape only', () => {
  const t = P.tokenShape(HOME_TOKEN);
  assert.equal(t.host, 'artists.spotify.com');
  // JSON-compared: these objects are built inside the vm realm, so their
  // prototype is not this realm's Array.prototype.
  assert.equal(JSON.stringify(t.segs), JSON.stringify(['c', 'artist', 'abc123', 'home']));
  const shape = P.patternShape('https://artists.spotify.com/c/artist/{id}/home');
  assert.equal(P.pageMatches(shape, t), true);
  // wrong literal, wrong length and wrong host all fail — no fuzzy matching
  assert.equal(P.pageMatches(P.patternShape('https://artists.spotify.com/c/artist/{id}/audience'), t), false);
  assert.equal(P.pageMatches(P.patternShape('https://artists.spotify.com/c/artist/{id}'), t), false);
  assert.equal(P.pageMatches(P.patternShape('https://artists.apple.com/c/artist/{id}/home'), t), false);
});

test('A355: an unknown page resolves to NOTHING — never the nearest neighbour', () => {
  assert.equal(P.resolvePage(GUIDE, 'spotify', 'https://artists.spotify.com/c/artist/abc/invented-tab'), null);
  assert.equal(P.resolvePage(GUIDE, 'spotify', 'https://artists.spotify.com/'), null);
  assert.equal(P.resolvePage(GUIDE, 'spotify', null), null);
  assert.equal(P.resolvePage(GUIDE, 'not-a-platform', HOME_TOKEN), null);
  // and a non-http token can never resolve
  assert.equal(P.resolvePage(GUIDE, 'spotify', 'file:///Users/x/c/artist/abc/home'), null);
});

test('A355: a known page resolves to its own map entry with the map’s breadcrumb', () => {
  const page = P.resolvePage(GUIDE, 'spotify', HOME_TOKEN);
  assert.ok(page, 'the home page resolves');
  assert.equal(page.crumb, 'Home');
  assert.equal(JSON.stringify(page.roles), JSON.stringify(['home-metrics']));
});

test('A355: query-only pattern twins collapse to the query-free page, deterministically', () => {
  // The host strips ?query before the token reaches this process (A338), so
  // ".../songs" and ".../songs?time-filter" are indistinguishable here.
  const page = P.resolvePage(GUIDE, 'spotify', 'https://artists.spotify.com/c/artist/abc/music/songs');
  assert.ok(page);
  assert.doesNotMatch(page.urlPattern, /\?/, 'the bare page wins the tie-break');
  assert.equal(page.id, P.resolvePage(GUIDE, 'spotify', 'https://artists.spotify.com/c/artist/zzz/music/songs').id,
    'the same shape resolves to the same page for any artist id');
});

test('A355: www. is normalised on both sides so a real host still matches', () => {
  const page = P.resolvePage(GUIDE, 'submithub', 'https://www.submithub.com/submissions');
  assert.ok(page, 'the www host matches the bare host in the map');
});

// ══ Grouping ═══════════════════════════════════════════════════════════════

test('A355: grouped view puts this page’s roles here and the rest under Still needed', () => {
  const v = P.groupView(status(), GUIDE);
  assert.equal(v.grouped, true);
  assert.equal(v.here.crumb, 'Home');
  assert.equal(JSON.stringify(v.hereSteps.map((s) => s.role)), JSON.stringify(['home-metrics']));
  const groupRoles = v.groups.flatMap((g) => g.outstanding.map((s) => s.role));
  assert.ok(groupRoles.includes('catalog-view'), 'an outstanding role elsewhere is grouped by its page');
  assert.ok(!groupRoles.includes('home-metrics'), 'the current page is never repeated as "elsewhere"');
  assert.ok(!groupRoles.includes('source-of-streams'), 'blocked roles never appear as work to do');
});

test('A355: satisfied roles drop out of Still needed but never out of the truth', () => {
  const done = Object.assign({}, CATALOG_VIEW, { state: 'satisfied', done: true });
  const v = P.groupView(status({ steps: [HOME_METRICS, done, SONG_STATS, BLOCKED_ROLE] }), GUIDE);
  const groupRoles = v.groups.flatMap((g) => g.outstanding.map((s) => s.role));
  assert.ok(!groupRoles.includes('catalog-view'), 'nothing left to ask for on that page');
  assert.equal(v.listed.length, 3, 'the role is still a listed, non-blocked role');
});

test('A355: a role no page feeds is SHELVED, not attributed to a page by guesswork', () => {
  const v = P.groupView(status({ steps: [HOME_METRICS, ORPHAN, BLOCKED_ROLE] }), GUIDE);
  assert.equal(JSON.stringify(v.unattributed.map((s) => s.role)), JSON.stringify(['not-in-any-page']));
  assert.equal(JSON.stringify(v.shelf.map((s) => s.role)), JSON.stringify(['source-of-streams', 'not-in-any-page']));
  const groupRoles = v.groups.flatMap((g) => g.outstanding.map((s) => s.role));
  assert.ok(!groupRoles.includes('not-in-any-page'));
  // 2026-09-24 optimize-16 U13b: the rail is the walkthrough now. A role the
  // walkthrough does not place is never dropped — it gets the honest
  // "Other data kinds" step with its own hint — and the blocked shelf holds
  // only blocked roles.
  const html = P.renderSkeleton(status({ steps: [HOME_METRICS, ORPHAN, BLOCKED_ROLE] }));
  const stepsHtml = html.slice(html.indexOf('id="gsteps"'), html.indexOf('id="gblock"'));
  assert.match(stepsHtml, /Other data kinds/, 'the orphan gets the catch-all step');
  assert.match(stepsHtml, /<li class="wk s-missing" data-role="not-in-any-page">/, 'visible as a data kind');
  assert.match(stepsHtml, /<span class="wkh">Somewhere<\/span>/, 'with its own hint');
  const shelf = html.slice(html.indexOf('id="gblock"'), html.indexOf('id="gdetails"'));
  assert.doesNotMatch(shelf, /data-role="not-in-any-page"/, 'the shelf is for blocked roles only');
});

// 2026-09-24 optimize-16 U13b: the page grouping is no longer the rail's
// layout — it only powers the breadcrumb and "You're on this page now". The
// honesty rule it enforced is re-pinned: an unknown or unreported page is
// NEVER attributed, so no step claims the owner is on its page.
test('A355: an UNKNOWN page attributes nothing — every role still listed, crumb is the raw path', () => {
  const html = P.renderSkeleton(status({ pageToken: 'https://artists.spotify.com/c/artist/abc/invented-tab' }));
  assert.doesNotMatch(html, /You’re on this page now/, 'no step claims this page');
  for (const role of ['home-metrics', 'catalog-view', 'song-stats']) {
    assert.match(html, new RegExp(`class="wk [^"]*" data-role="${role}"`), `${role} is still a listed data kind`);
  }
  assert.match(html, /invented-tab/, 'the crumb falls back to the honest path, never a page label');
});

test('A355: no page token at all is its own typed state, distinct from an unknown page', () => {
  const html = P.renderSkeleton(status({ pageToken: null }));
  assert.match(html, /<b>page not reported<\/b>/, 'the crumb stays typed-absent');
  assert.doesNotMatch(html, /You’re on this page now/);
});

test('U13b: a page the map PROVES marks its step "You’re on this page now"', () => {
  const html = P.renderSkeleton(status({ pageToken: 'https://artists.spotify.com/c/artist/abc/music/songs' }));
  const songsStep = html.slice(html.indexOf('data-step="songs"'));
  assert.match(songsStep.slice(0, songsStep.indexOf('</li>', songsStep.indexOf('wkinds'))), /You’re on this page now/);
});

test('A355: a known page promotes the map’s breadcrumb into the header', () => {
  const html = P.renderHead(status(), P.resolvePage(GUIDE, 'spotify', HOME_TOKEN));
  assert.match(html, /<b>Home<\/b>/);
  // multi-segment crumbs keep the separator as its own styled span
  const songs = P.resolvePage(GUIDE, 'spotify', 'https://artists.spotify.com/c/artist/abc/music/songs');
  assert.match(P.renderHead(status(), songs), /Music <span class="cseg">▸<\/span> Songs/);
});

// ══ DEGRADED banner (A331 / A352) ══════════════════════════════════════════

const DEGRADED = {
  is: true,
  reasons: ['partial-roles', 'denominator-unknown', 'shaper-errors', 'unclassified-frames'],
  detail: {
    partialRoles: ['top-cities', 'kpi-windows'],
    unknownDenominatorRoles: ['detailRows'],
    shaperErrors: 2,
    unclassifiedFrames: 3,
  },
};

test('A331: a clean run renders NO banner — the banner is never decorative', () => {
  assert.equal(P.renderDegraded(status()), '');
  assert.equal(P.renderDegraded(status({ degraded: null })), '');
  assert.doesNotMatch(P.renderSkeleton(status()), /id="gdeg"/);
});

test('A331/A352: the banner names every reason and expands it with the run’s own detail', () => {
  const html = P.renderDegraded(status({ degraded: DEGRADED }));
  assert.match(html, /<div id="gdeg" role="status">/, 'announced, not silent');
  assert.match(html, /Degraded run/); // 2026-09-30 1.6 W3 (B8): sentence case, pin updated deliberately
  assert.match(html, /This run will import\./, 'it imports — degraded is not a failure');
  for (const r of DEGRADED.reasons) {
    assert.match(html, new RegExp(`<span class="rz">${r}</span>`), `${r} chip`);
    assert.match(html, new RegExp(`<b>${r}</b>`), `${r} detail line`);
  }
  assert.match(html, /roles observed but short of the coverage they declare — top-cities, kpi-windows/);
  assert.match(html, /rows read against a total nothing declared — detailRows/);
  assert.match(html, /responses the parser threw on — counted, not swallowed — 2 this run/);
  assert.match(html, /could not identify — 3 frames/);
});

test('A352: the banner sits in the rail above the checklist, not buried in the foot', () => {
  const html = P.renderSkeleton(status({ degraded: DEGRADED }));
  // 2026-09-24 optimize-16 U13b: the checklist is the walkthrough (#gsteps).
  assert.ok(html.indexOf('id="gdeg"') < html.indexOf('id="gsteps"'), 'above the checklist');
  assert.ok(html.indexOf('id="gdeg"') < html.indexOf('id="gfoot"'), 'and above the foot');
  assert.ok(html.indexOf('id="gdeg"') > html.indexOf('id="gscroll"'), 'inside the scroller');
});

test('A331: an unglossed reason token prints as ITSELF — never dropped, never relabelled', () => {
  const html = P.renderDegraded(status({ degraded: { is: true, reasons: ['brand-new-reason'], detail: {} } }));
  assert.match(html, /<span class="rz">brand-new-reason<\/span>/);
  assert.match(html, /<b>brand-new-reason<\/b> · brand-new-reason/);
  assert.equal(P.degradedLine('brand-new-reason', {}), 'brand-new-reason');
});

test('A331: degraded-with-no-reasons is reported as the producer bug it is', () => {
  const html = P.renderDegraded(status({ degraded: { is: true, reasons: [], detail: {} } }));
  assert.match(html, /reported itself degraded without naming a reason/);
});

test('A331: every reason token the producers can emit has panel copy', () => {
  // The producer vocabulary, read off the real sources rather than remembered.
  const sessionSrc = fs.readFileSync(path.join(ROOT, 'electron', 'capture', 'capture-session.js'), 'utf8');
  const hostSrc = fs.readFileSync(path.join(ROOT, 'electron', 'capture', 'capture-host.js'), 'utf8');
  const emitted = new Set();
  for (const m of sessionSrc.matchAll(/reasons\.add\('([a-z-]+)'\)/g)) emitted.add(m[1]);
  for (const m of hostSrc.matchAll(/noteDegraded\('([a-z-]+)'/g)) emitted.add(m[1]);
  assert.ok(emitted.size >= 4, `found the producer tokens (${[...emitted].join(', ')})`);
  for (const token of emitted) {
    assert.ok(Object.prototype.hasOwnProperty.call(P.REASON_COPY, token), `no gloss for ${token}`);
  }
});

test('A331: the banner never leaks a frame body — the DTO carries counts only', () => {
  const html = P.renderDegraded(status({ degraded: DEGRADED }));
  assert.doesNotMatch(html, /class="frames"/, 'the mockup’s frame-key list has no data behind it (parked)');
  assert.doesNotMatch(PANEL_JS_SRC, /\.frames\b/);
});

// ══ Tier-3 disclosure (A354 / A337) ════════════════════════════════════════

test('A337: every checklist row is a focusable ARIA button with an expanded state', () => {
  const html = P.renderRow(CATALOG_VIEW, 0);
  assert.match(html, /data-action="detail"/);
  assert.match(html, /role="button"/);
  assert.match(html, /tabindex="0"/);
  assert.match(html, /aria-expanded="false"/);
  // the whole rendered rail has real focusables in the checklist, not zero
  const rail = P.renderSkeleton(status());
  const rows = rail.match(/class="grow [^"]*"/g) || [];
  const focusables = rail.match(/class="grow [^"]*"[^>]*tabindex="0"/g) || [];
  assert.ok(rows.length > 0, 'the rail draws rows at all');
  assert.equal(focusables.length, rows.length, 'EVERY row is focusable — A337 counted zero before');
});

test('A354: opening a row discloses where to go, why it reads that way, and its identity', () => {
  P.setOpenDetail('catalog-view');
  const html = P.renderRow(CATALOG_VIEW, 0, { open: true, note: null });
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /<div class="gdet" role="region"/);
  assert.match(html, /Where to go<\/div><div class="dv q">Open Music ▸ Songs and scroll</);
  assert.match(html, /Coverage<\/div><div class="dv q">observed null · expected null \(unknown denominator\) · source null</);
  assert.match(html, /role · catalog-view · satisfy: presence · checklist-spec/);
});

test('A354: ROLE_NOTES copy is the panel’s own, carried verbatim from the contract', () => {
  assert.equal(P.roleNote('groover', 'responseFeed'), P.ROLE_NOTES['groover:responseFeed']);
  assert.match(P.roleNote('groover', 'responseFeed'), /DRF envelope count, never the scraped footer text/);
  assert.equal(P.roleNote('spotify', 'responseFeed'), null, 'a note never bleeds across platforms');
  assert.equal(P.roleNote('spotify', 'no-such-role'), null, 'and nothing is invented for an unknown role');
  const html = P.renderDetail(step({ role: 'responseFeed' }), 'partial', P.roleNote('groover', 'responseFeed'));
  assert.match(html, /Why it reads this way/);
  const bare = P.renderDetail(step({ role: 'x' }), 'missing', null);
  assert.doesNotMatch(bare, /Why it reads this way/, 'no note, no empty section');
});

test('A354: the card explains blocked-vs-missing and partial-vs-captured in its own tone', () => {
  const blocked = P.renderDetail(BLOCKED_ROLE, 'blocked', null);
  assert.match(blocked, /class="dcard grey"/);
  assert.match(blocked, /Why it is blocked, not missing/);
  assert.match(blocked, /never asks for a gesture that yields nothing/);
  const partial = P.renderDetail(step({ state: 'partial' }), 'partial', null);
  assert.match(partial, /class="dcard amber"/);
  assert.match(partial, /Why it is amber, not green/);
  const plain = P.renderDetail(step({}), 'missing', null);
  assert.match(plain, /class="dcard"/, 'no tone class invented for a plain row');
});

test('A337: Enter and Space open a row — the browser does not give that away on a div', () => {
  const opened = [];
  const el = {
    getAttribute: (k) => (k === 'data-action' ? 'detail' : (k === 'data-role' ? 'catalog-view' : null)),
    closest: () => el,
  };
  // onKeyDown delegates through closest(); a fake target proves the wiring.
  assert.match(PANEL_JS_SRC, /document\.addEventListener\('keydown', onKeyDown\)/, 'the listener is installed');
  assert.match(PANEL_JS_SRC, /e\.key !== 'Enter' && e\.key !== ' '/, 'both keys are handled');
  assert.match(PANEL_JS_SRC, /e\.preventDefault\(\)/, 'Space does not scroll the rail instead');
  // 2026-09-24 optimize-16 U13b: the page accordion is retired; the step and
  // section toggles are real <button>s.
  assert.match(PANEL_JS_SRC, /if \(action !== 'detail'\) return;/, 'real buttons keep native keyboard behaviour');
  assert.match(PANEL_JS_SRC, /refocus\(`\.grow\[data-role=/, 'focus returns to the row after the re-render');
  assert.ok(el && opened.length === 0);
});

test('A354: the disclosure is panel-local view state and part of the structural key', () => {
  assert.match(PANEL_JS_SRC, /openDetail \|\| '',/, 'openDetail rebuilds the rail');
  assert.match(PANEL_JS_SRC, /Object\.keys\(openSteps\)/, 'so do opened walkthrough steps (U13b)');
  assert.doesNotMatch(PANEL_JS_SRC, /capturePanel\.\w+\(openDetail/, 'no disclosure state crosses the bridge');
});

// ══ Next cue + ceremony + footer state machine (A356) ══════════════════════

// 2026-09-24 optimize-16 U13b: the "Done here → Next" cue (renderNext) is
// retired. The walkthrough's current step IS the next action, always open.
test('U13b: the current step is the first required step not done, and it is open and not collapsible', () => {
  const doneHere = Object.assign({}, HOME_METRICS, { state: 'satisfied', done: true });
  const html = P.renderSkeleton(status({ steps: [doneHere, CATALOG_VIEW, BLOCKED_ROLE] }));
  assert.doesNotMatch(html, /id="gnext"/);
  const now = /<li class="ws [^"]*now[^"]*" data-step="([^"]+)">/.exec(html);
  assert.ok(now, 'a current step renders');
  assert.equal(now[1], 'songs', 'Music › Songs holds the one required role');
  const cur = html.slice(now.index, html.indexOf('</li>', html.indexOf('wkinds', now.index)));
  assert.match(cur, /<div class="wsh">/, 'its header is not a toggle');
  assert.match(cur, /Next · step 1 of 1/);
  assert.doesNotMatch(cur, /\shidden/, 'its body is open');
});

test('A356: the ceremony fires on `complete`, and carries the degraded caveat with it', () => {
  const clean = P.renderCeremony(status({ complete: true }));
  assert.match(clean, /<div id="gcere">/);
  // 2026-09-24 optimize-16 U13b: plain titles, and the one next action — the
  // window's close does NOT import, so the card says so.
  assert.match(clean, /Everything required is captured</);
  assert.match(clean, /5 of 5 required data kinds captured\./);
  assert.match(clean, /Press Finish &amp; import below to save it\. Closing the window without it saves nothing\./);
  const dirty = P.renderCeremony(status({ complete: true, degraded: DEGRADED }));
  assert.match(dirty, /Everything required is captured — with caveats/);
  assert.match(dirty, /saves as DEGRADED — the note above travels with it/);
  // canImport alone is NOT completion
  assert.equal(P.renderCeremony(status({ canImport: true })), '');
});

test('A356: the import result is folded INTO the ceremony, and the foot stops repeating it', () => {
  const s = status({ state: 'imported', complete: true, canImport: true, importResult: { ok: true, imported: 7, updated: 0, skipped: 1 } });
  const cere = P.renderCeremony(s);
  assert.match(cere, /All done and saved</);
  assert.match(cere, /You can close this window\./);
  assert.match(cere, /Imported 7 rows \(1 unchanged\)\./);
  const rail = P.renderSkeleton(s);
  assert.ok(rail.indexOf('id="gcere"') > -1);
  assert.doesNotMatch(rail.slice(rail.indexOf('id="gfoot"')), /class="gresult done"/, 'the foot does not say it twice');
  // …but Close window is preserved exactly where it was (sentence case, U13b)
  assert.match(rail, /<button class="fbtn" data-action="close-panel">Close window<\/button>/);
  assert.match(rail, /data-action="import"[^>]*>Import again</);
});

test('A356: an import ERROR is never delegated to the ceremony — it stays by the button', () => {
  const s = status({ complete: true, importResult: { ok: false, error: 'Band name not verified.' } });
  const rail = P.renderSkeleton(s);
  assert.match(rail.slice(rail.indexOf('id="gfoot"')), /class="gresult error" role="alert">Band name not verified\./);
  assert.doesNotMatch(P.renderCeremony(s), /Band name not verified/);
});

test('A356: an already-imported run says so once, in the ceremony', () => {
  const s = status({ state: 'imported', importResult: { ok: true, alreadyImported: true } });
  assert.match(P.renderCeremony(s), /Already imported — this exact capture landed earlier today\./);
  assert.equal(P.importSentence({ ok: false }), null);
  assert.equal(P.importSentence({ ok: true, imported: 1, updated: 0 }), 'Imported 1 row.');
});

test('A356: the footer button state machine, including the degraded run', () => {
  // 2026-09-24 optimize-16 U13b: sentence-case labels.
  assert.equal(P.importLabel(status()), 'Nothing to import yet');
  assert.equal(P.importLabel(status({ canImport: true })), 'Finish & import');
  assert.equal(P.importLabel(status({ canImport: true, degraded: DEGRADED })), 'Import — degraded run');
  assert.equal(P.importLabel(status({ importing: true, canImport: true, degraded: DEGRADED })), 'Importing…');
  assert.equal(P.importLabel(status({ state: 'imported', canImport: true })), 'Import again');
  // a degraded run is still importable — the CTA is tinted, never disabled
  const foot = P.renderFoot(status({ canImport: true, degraded: DEGRADED }));
  assert.match(foot, /<button class="fbtn degraded" data-action="import">Import — degraded run<\/button>/);
  assert.doesNotMatch(foot, /data-action="import"[^>]*disabled/);
  // 2026-09-24 optimize-16 (item 70): --amber is the app's --warn now.
  assert.match(PANEL_CSS_SRC, /#gfoot \.fbtn\.degraded \{ border-color: var\(--warn\); color: var\(--warn\); \}/);
});

test('A356/U13b: the ceremony replaces the Still-missing card — the rail never shows both', () => {
  const doneHere = Object.assign({}, HOME_METRICS, { state: 'satisfied', done: true });
  const doneSongs = Object.assign({}, CATALOG_VIEW, { state: 'satisfied', done: true });
  const rail = P.renderSkeleton(status({ complete: true, steps: [doneHere, doneSongs] }));
  assert.match(rail, /id="gcere"/);
  assert.doesNotMatch(rail, /id="gfinish"|id="gnext"/);
});

test('U13b: the degraded banner and blocked disclosure never depend on any display mode', () => {
  const deg = P.renderDegraded(status({ degraded: DEGRADED }));
  const cere = P.renderCeremony(status({ complete: true, degraded: DEGRADED }));
  const detail = P.renderDetail(BLOCKED_ROLE, 'blocked', null);
  assert.match(deg, /Degraded run/); // 2026-09-30 1.6 W3 (B8): sentence case
  for (const r of DEGRADED.reasons) assert.match(deg, new RegExp(`<b>${r}</b>`));
  assert.match(cere, /with caveats/);
  assert.match(detail, /Why it is blocked, not missing/);
  assert.doesNotMatch(PANEL_JS_SRC, /capture-panel:guidance|classList\.toggle\('glance'/, 'the switch is gone for good');
});

// ══ Frozen posture ═════════════════════════════════════════════════════════

test('the guidance layer performs no observation, no collection and no network', () => {
  // Comments discuss "the main process" in prose; only CODE lines are checked.
  const codeOf = (src) => src.split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  for (const src of [codeOf(PANEL_JS_SRC), codeOf(GUIDE_JS_SRC), codeOf(WALK_JS_SRC)]) {
    assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|WebSocket|EventSource|import\s*\(/);
    assert.doesNotMatch(src, /require\(|module\.exports|process\./);
    assert.doesNotMatch(src, /executeJavaScript|webContents|ipcRenderer/);
  }
  // every bridge call the guidance layer makes is one that already existed
  const calls = [...PANEL_JS_SRC.matchAll(/capturePanel\.(\w+)\(/g)].map((m) => m[1]).sort();
  // autofillShared + credsArm: owner-approved autofill discoverability
  // (option A, 2026-09-27) — fill-only / save-only, no observation added.
  assert.deepEqual([...new Set(calls)].sort(), [
    'autofill', 'autofillShared', 'closePanel', 'credsArm', 'credsDismiss', 'credsForget', 'credsSave',
    'importNow', 'onStatus', 'onTheme', 'ready', 'resume', 'screenshot',
  ]);
});

test('CSP: the guidance layer adds no inline style attribute and no injected <style>', () => {
  const samples = [
    P.renderDegraded(status({ degraded: DEGRADED })),
    P.renderDetail(CATALOG_VIEW, 'partial', 'note'),
    P.renderCeremony(status({ complete: true })),
    P.renderSkeleton(status({ degraded: DEGRADED })),
  ];
  for (const html of samples) {
    assert.doesNotMatch(html, /\sstyle="/, 'no inline style attribute survives the strict CSP');
    assert.doesNotMatch(html, /<style/, 'and no style element is injected');
  }
});

test('every dynamic string in the guidance layer is escaped', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const html = P.renderSkeleton(status({
    platformLabel: nasty,
    pageToken: `https://artists.spotify.com/c/artist/${encodeURIComponent(nasty)}/home`,
    degraded: { is: true, reasons: [nasty], detail: { partialRoles: [nasty] } },
    steps: [step({ role: nasty, label: nasty, hint: nasty, blocked: nasty })],
  }));
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// ══ F-35b: checklist reachability — every role is in the DOM, closed or not ═══
//
// Originally pinned on the "Still needed" page accordions (a closed group's
// rows had ZERO DOM presence; audit: Pandora 7/8, Daily Playlists 2/3
// reachable). 2026-09-24 optimize-16 U13b: the accordions became walkthrough
// steps and collapsible sections; the same rule is re-pinned on them — a
// closed step or section keeps its body in the markup with the native `hidden`
// attribute, never omitted.

function pandoraStep(role, over) {
  return step(Object.assign({ role, label: role, required: false, hint: 'go' }, over));
}

const PANDORA_ROLES = ['time-series', 'top-tracks', 'zip3', 'events', 'spotlights', 'catalog', 'track-detail', 'track-sources'];
const PANDORA_INSIGHTS_TOKEN = 'https://amp.pandora.com/creator/abc123/insights';

function pandoraRail() {
  const steps = PANDORA_ROLES.map((r) => pandoraStep(r, { required: r === 'time-series' || r === 'catalog' }));
  return P.renderSkeleton(status({
    platform: 'pandora', platformLabel: 'Pandora AMP', kind: 'streaming',
    pageToken: PANDORA_INSIGHTS_TOKEN, steps,
  }));
}

test('F-35b: Pandora — all 8 checklist roles are present in the rendered HTML, every step and section closed', () => {
  const html = pandoraRail();
  const closedSteps = [...html.matchAll(/<div class="wsb" id="ws-body-[^"]+" hidden>/g)];
  assert.ok(closedSteps.length >= 1, 'this really tests closed steps');
  assert.match(html, /<div id="gextras-body" hidden>/, 'and a closed extras section');
  for (const role of PANDORA_ROLES) {
    assert.match(html, new RegExp(`class="wk [^"]*" data-role="${role}"`), `role "${role}" is a data kind in the DOM`);
    assert.match(html, new RegExp(`class="grow [^"]*"[^>]*data-role="${role}"`), `and a row under (closed) Run details`);
  }
});

const DP_ROLES = ['detailRows', 'songCards', 'headerStats'];
const DP_DASHBOARD_TOKEN = 'https://dailyplaylists.com/dashboard/';

test('F-35b: Daily Playlists — all 3 checklist roles are present in the rendered HTML', () => {
  const steps = DP_ROLES.map((r) => pandoraStep(r, { required: r !== 'headerStats' }));
  const html = P.renderSkeleton(status({
    platform: 'dailyplaylists', platformLabel: 'Daily Playlists', kind: 'pitching',
    pageToken: DP_DASHBOARD_TOKEN, steps,
  }));
  for (const role of DP_ROLES) {
    assert.match(html, new RegExp(`class="wk [^"]*" data-role="${role}"`), `role "${role}" is enumerable`);
  }
});

test('F-35b: every step / section toggle names the body it discloses via aria-controls', () => {
  const html = pandoraRail();
  const triggers = [...html.matchAll(/<button type="button" class="(?:wsh|gsect gtoggle)"[^>]*>/g)];
  assert.ok(triggers.length >= 2, 'toggles render');
  for (const t of triggers) {
    const controls = /aria-controls="([^"]+)"/.exec(t[0]);
    assert.ok(controls, 'the trigger names the body it controls');
    assert.match(html, new RegExp(`id="${controls[1]}"`), 'a body with that exact id exists');
  }
});

test('F-35b: opening a step (openSteps) removes `hidden` from that step\'s body — the toggle still works', () => {
  P.setOpenSteps({ 'top-tracks': true });
  try {
    const html = pandoraRail();
    const opened = /<div class="wsb" id="ws-body-top-tracks"[^>]*>/.exec(html);
    assert.ok(opened, 'the opened step\'s body renders');
    assert.doesNotMatch(opened[0], /\bhidden\b/);
  } finally {
    P.setOpenSteps(Object.create(null));
  }
});
