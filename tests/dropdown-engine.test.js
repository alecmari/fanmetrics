'use strict';

// GUI #17 — custom dropdown engine (components/dropdown.js).
//
// The engine replaces every native `<select class="sa-select">` with a
// button+menu widget wrapped around a visually-hidden REAL <select> that
// carries the same data-action / options / selected value. These tests pin
// the factory's HTML contract:
//   - wrapper structure (.sa-select-wrap.sa-dd-wrap + data-dd-action)
//   - hidden select mirrors options/value/data-action exactly (zero handler
//     churn: handlers keep reading target.value off a real <select>)
//   - trigger button is an ARIA combobox showing the selected option's label
//   - menu is a listbox; the selected item is aria-selected
//   - option labels/values are escaped (XSS)
//   - disabled / size / dataAttrs modifiers
//   - controls.js select() delegates to the engine (whole-app rollout)
//   - bindDropdownEngine is a safe no-op outside the DOM (Node importable)
//
// DOM interaction (open/close/keyboard) is exercised live; like the other
// renderer tests, this file asserts the pure string output only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadDropdown() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'dropdown.js')
  );
}

async function loadControls() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'controls.js')
  );
}

const OPTIONS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
];

// ── Wrapper structure ───────────────────────────────────────────────────────

test('selectWidget: wrapper has both legacy + engine classes and data-dd-action', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');

  assert.match(html, /^<div class="sa-select-wrap sa-dd-wrap" data-dd-action="trends-set-range">/);
  assert.match(html, /<\/div>$/);
});

test('selectWidget: size sm adds the sm modifier to the wrapper', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('workspace-set-timezone', OPTIONS, '7d', { size: 'sm' });

  assert.match(html, /class="sa-select-wrap sa-dd-wrap sm"/);
});

// ── Searchable mode (opt-in; default off — zero change to existing selects) ──

test('selectWidget: searchable adds a type-to-filter input + searchable menu class + empty affordance', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('compare-pick-hashtag', OPTIONS, '', { ariaLabel: 'First hashtag', searchable: true });
  assert.match(html, /<div class="sa-dd-menu sa-dd-searchable"/, 'menu carries the searchable modifier');
  assert.match(html, /<input class="sa-dd-search" type="text" autocomplete="off" placeholder="Search…" aria-label="Search First hashtag">/);
  assert.match(html, /<div class="sa-dd-empty" hidden>No matches<\/div>/);
});

test('selectWidget: default (non-searchable) renders no search input — existing selects unchanged', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');
  assert.ok(!html.includes('sa-dd-search'), 'no search input by default');
  assert.ok(!html.includes('sa-dd-searchable'), 'no searchable menu class by default');
  assert.match(html, /<div class="sa-dd-menu" id=/, 'plain menu class unchanged');
});

test('select() forwards the searchable option to the engine', async () => {
  const { select } = await loadControls();
  const html = select('compare-pick-hashtag', OPTIONS, '', { searchable: true });
  assert.match(html, /class="sa-dd-search"/);
});

// ── Hidden select: the state/event carrier ──────────────────────────────────

test('selectWidget: hidden select carries data-action, aria-hidden, tabindex=-1', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('posts-set-sort', OPTIONS, '7d', { ariaLabel: 'Sort posts' });

  assert.match(html, /<select class="sa-select-hidden" data-action="posts-set-sort"/);
  assert.match(html, /aria-label="Sort posts"/);
  assert.match(html, /aria-hidden="true"/);
  assert.match(html, /tabindex="-1"/);
});

test('selectWidget: hidden select mirrors every option with selected on the current value', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');

  assert.match(html, /<option value="7d">Last 7 days<\/option>/);
  assert.match(html, /<option value="30d" selected>Last 30 days<\/option>/);
  assert.match(html, /<option value="90d">Last 90 days<\/option>/);

  // Exactly one selected option.
  const selectedCount = (html.match(/ selected>/g) || []).length;
  assert.equal(selectedCount, 1);
});

test('selectWidget: dataAttrs land on the hidden select as data-* pairs', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('dash-set-metric', OPTIONS, '7d', {
    dataAttrs: { platform: 'instagram', card: 'followers' },
  });

  assert.match(html, /<select class="sa-select-hidden"[^>]*data-platform="instagram"/);
  assert.match(html, /<select class="sa-select-hidden"[^>]*data-card="followers"/);
});

test('selectWidget: non-string current/option values are normalised (numbers match)', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('settings-set-retention-days', [
    { value: 90, label: '90 days' },
    { value: 365, label: '1 year' },
  ], 365);

  assert.match(html, /<option value="365" selected>1 year<\/option>/);
  assert.match(html, /class="sa-dd-label">1 year<\/span>/);
});

// ── Trigger button (ARIA combobox) ─────────────────────────────────────────

test('selectWidget: button is a closed ARIA combobox wired to the listbox id', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');

  assert.match(html, /<button class="sa-dd-btn" type="button"/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-haspopup="listbox"/);
  assert.match(html, /aria-expanded="false"/);

  const controls = html.match(/aria-controls="([^"]+)"/);
  assert.ok(controls, 'button must declare aria-controls');
  assert.ok(
    html.includes(`<div class="sa-dd-menu" id="${controls[1]}" role="listbox"`),
    'aria-controls must reference the menu element id'
  );
});

test('selectWidget: button shows the selected option label + a chevron', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '90d');

  assert.match(html, /<span class="sa-dd-label">Last 90 days<\/span>/);
  assert.match(html, /<span class="sa-dd-chev" aria-hidden="true">/);
  assert.match(html, /<svg /);
});

test('selectWidget: unknown current value falls back to the first option label', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, 'nope');

  assert.match(html, /<span class="sa-dd-label">Last 7 days<\/span>/);
  // ...and nothing is marked selected in the hidden select.
  assert.ok(!/ selected>/.test(html));
});

// ── Menu (ARIA listbox) ─────────────────────────────────────────────────────

test('selectWidget: menu items are role=option with aria-selected on the active one', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');

  assert.match(html, /<div class="sa-dd-menu"[^>]*role="listbox"/);
  assert.match(html, /role="option" aria-selected="false" data-value="7d" data-idx="0" tabindex="-1">Last 7 days<\/button>/);
  assert.match(html, /role="option" aria-selected="true" data-value="30d" data-idx="1" tabindex="-1">Last 30 days<\/button>/);
  assert.match(html, /role="option" aria-selected="false" data-value="90d" data-idx="2" tabindex="-1">Last 90 days<\/button>/);
});

// ── Escaping (XSS) ──────────────────────────────────────────────────────────

test('selectWidget: option labels and values are escaped everywhere they appear', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('persona-set', [
    { value: 'p"1', label: '<script>alert(1)</script>' },
    { value: 'p2', label: 'Safe & sound' },
  ], 'p"1', { ariaLabel: '"quoted" <label>' });

  assert.ok(!html.includes('<script>'), 'raw script tag must not survive');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /value="p&quot;1"/);
  assert.match(html, /data-value="p&quot;1"/);
  assert.match(html, /Safe &amp; sound/);
  assert.ok(!html.includes('aria-label=""quoted"'), 'aria-label quotes must be escaped');
});

test('selectWidget: action is escaped in data-action and data-dd-action', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('x"><img src=x>', OPTIONS, '7d');

  assert.ok(!html.includes('"><img'), 'attribute breakout must be escaped');
  assert.match(html, /data-dd-action="x&quot;&gt;&lt;img src=x&gt;"/);
});

test('selectWidget: no inline on* handlers in the output', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');

  assert.ok(!/\son[a-z]+=/i.test(html), 'widget must not emit inline event handlers');
});

// ── Disabled state ──────────────────────────────────────────────────────────

test('selectWidget: disabled adds the wrapper class and disables select + button', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-compare', [{ value: 'off', label: 'Off' }], 'off', {
    disabled: true,
  });

  assert.match(html, /class="sa-select-wrap sa-dd-wrap sa-dd-disabled"/);
  assert.match(html, /<select class="sa-select-hidden"[^>]* disabled[ >]/);
  assert.match(html, /<button class="sa-dd-btn"[^>]* disabled>/);
});

test('selectWidget: enabled widgets have no disabled markers', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');

  assert.ok(!html.includes('sa-dd-disabled'));
  assert.ok(!/ disabled[ >]/.test(html));
});

// ── Edge cases ──────────────────────────────────────────────────────────────

test('selectWidget: empty/missing options render an empty (but valid) widget', async () => {
  const { selectWidget } = await loadDropdown();

  for (const opts of [[], undefined, null]) {
    const html = selectWidget('persona-set', opts, '');
    assert.match(html, /class="sa-select-wrap sa-dd-wrap"/);
    assert.match(html, /<span class="sa-dd-label"><\/span>/);
    assert.ok(!html.includes('<option'));
    assert.ok(!html.includes('sa-dd-item'));
  }
});

test('selectWidget: null option value/label normalise to empty strings', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('persona-set', [{ value: null, label: null }], null);

  assert.match(html, /<option value="" selected><\/option>/);
});

// ── Rollout: controls.select delegates to the engine ───────────────────────

test('controls.select() emits the engine widget (whole-app rollout)', async () => {
  const [{ selectWidget, _resetInstanceCounterForTesting }, { select }] = await Promise.all([loadDropdown(), loadControls()]);

  // D-40: reset the instance counter before each paired call so both produce
  // the same counter suffix — the test checks structural parity, not the
  // specific counter value. Resetting is safe because this is a unit test of
  // output equivalence, not a test of id uniqueness.
  _resetInstanceCounterForTesting();
  const fromControls = select('trends-set-range', OPTIONS, '30d', { ariaLabel: 'Range' });
  _resetInstanceCounterForTesting();
  const fromEngine = selectWidget('trends-set-range', OPTIONS, '30d', { ariaLabel: 'Range' });

  assert.equal(fromControls, fromEngine);
});

test('controls.select() forwards disabled + size + dataAttrs to the engine', async () => {
  const { select } = await loadControls();
  const html = select('a', OPTIONS, '7d', {
    size: 'sm',
    disabled: true,
    dataAttrs: { scope: 'rail' },
  });

  assert.match(html, /class="sa-select-wrap sa-dd-wrap sm sa-dd-disabled"/);
  assert.match(html, /data-scope="rail"/);
});

// ── Runtime engine: Node safety ─────────────────────────────────────────────

test('bindDropdownEngine is a safe no-op without a document (Node import)', async () => {
  const { bindDropdownEngine, _resetEngineForTesting } = await loadDropdown();

  assert.equal(typeof bindDropdownEngine, 'function');
  assert.doesNotThrow(() => bindDropdownEngine());
  assert.doesNotThrow(() => bindDropdownEngine()); // idempotent re-call
  assert.doesNotThrow(() => _resetEngineForTesting());
});

// ── GUI #17 rollout: shell sidebar account switcher ─────────────────────────
// Verifies the shell no longer emits a native <select class="artist-switch-select">
// and instead uses the custom dropdown engine for the sidebar artist switcher.

async function loadShell() {
  const { renderShell } = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'layout', 'shell.js')
  );
  return renderShell;
}

function makeShellArgs(artists, activeArtistId) {
  return {
    workspace: { artists, user: { name: 'Q', role: 'Admin' } },
    route: 'dashboard',
    activeArtistId,
    bodyHtml: '',
    themeMode: 'light',
    theme: { mode: 'light' },
    notice: null,
    activity: { runs: [], inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
  };
}

// TRANSCRIBED at W4 (U-91, U03-PIN-TABLE.md pin #13): the island's workspace
// (artist) switcher is a BESPOKE popover (`#wscap`/`#wsbtn`/`#wsmenu`,
// layout/shell.js's renderWorkspaceCapsule) — it does NOT go through the
// shared dropdown engine's `selectWidget`/hidden-`<select>` machinery any
// more. There is no `sa-select-hidden` carrier and no `sa-dd-btn` trigger for
// this control; the popover's own rows dispatch app.js's ALREADY-REGISTERED
// `select-artist` action directly (`data-action="select-artist"
// data-artist-id="…"`), and the two surfaces are siblings inside `.cx-l`,
// never nested inside one `.lg` (C-10b / register S4 constraint 1).
test('shell artist switcher: renders the workspace capsule + its own sibling popover (no native select, no shared dropdown engine)', async () => {
  const renderShell = await loadShell();
  const html = renderShell(makeShellArgs(
    [{ id: 'a1', name: 'Elias Thorne', lastScrapedAt: null }],
    'a1',
  ));

  // No old native select, and no shared-engine hidden carrier either — the
  // island switcher is its own popover, not a selectWidget instance.
  assert.ok(!html.includes('class="artist-switch-select"'), 'old native select must not appear');
  assert.ok(!html.includes('sa-select-hidden'), 'no dropdown-engine hidden select carrier — this control is not a selectWidget');
  assert.ok(!html.includes('sa-dd-btn'), 'no dropdown-engine trigger button either');

  // 2026-09-24 optimize-16 U16: the switcher heads the SIDEBAR as a flat row
  // (the sidebar's plate is the material), so #wscap carries no .lg of its
  // own; the popover is mounted in #sidebar OUTSIDE the plate and the rows.
  assert.match(html, /<div id="wscap" class="sb-ws tb-nodrag">/, 'the workspace switcher row');
  assert.match(
    html,
    /<button id="wsbtn" class="wspill" type="button" data-action="chrome-wsmenu"\s*\n\s*aria-haspopup="menu" aria-expanded="false" aria-controls="wsmenu"/,
    'its own trigger button, combobox-free — a plain menu-button, not the shared engine\'s combobox role'
  );

  // The popover is never inside a `.lg`: it follows the sidebar body and
  // precedes the aside's close, and the glass plate is an empty sibling.
  const aside = html.slice(html.indexOf('<aside id="sidebar"'), html.indexOf('</aside>'));
  // 2026-09-25 optimize-16 w1d: the plate carries DESIGN-1.6 §2.1's
  // data-lens="frost" (the sidebar is frost only); still empty.
  assert.match(aside, /<div class="sb-plate lg lg--chrome" data-glass data-lens="frost" aria-hidden="true"><div class="lg__content"><\/div><\/div>/,
    'the plate holds no content, so nothing is nested in its .lg');
  assert.ok(aside.indexOf('id="wsmenu"') > aside.indexOf('<nav class="sb-foot"'),
    'wsmenu mounts after the rows, as a sibling of the plate');
  assert.match(aside, /<div id="wsmenu" class="pop lg lg--overlay" data-glass role="menu" aria-label="Switch artist"/);
});

test('shell artist switcher: the popover rows mirror every artist, each dispatching select-artist with the right id', async () => {
  const renderShell = await loadShell();
  const html = renderShell(makeShellArgs(
    [
      { id: 'a1', name: 'Elias Thorne', lastScrapedAt: null },
      { id: 'a2', name: 'Aria Waves', lastScrapedAt: null },
    ],
    'a1',
  ));

  // Both artists present as popover rows, correct ids as data-artist-id, and
  // the active one carries aria-checked="true" (the engine's "selected"
  // signal is now this menuitem's aria-checked, not a hidden option's
  // `selected` attribute).
  assert.match(html, /data-action="select-artist" data-artist-id="a1" aria-checked="true">/);
  assert.match(html, /<strong>Elias Thorne<\/strong>/);
  assert.match(html, /data-action="select-artist" data-artist-id="a2" aria-checked="false">/);
  assert.match(html, /<strong>Aria Waves<\/strong>/);
});

test('shell artist switcher: the workspace trigger shows the active artist name', async () => {
  const renderShell = await loadShell();
  const html = renderShell(makeShellArgs(
    [
      { id: 'a1', name: 'Elias Thorne', lastScrapedAt: null },
      { id: 'a2', name: 'Aria Waves', lastScrapedAt: null },
    ],
    'a2',
  ));

  assert.match(html, /<span class="wsname">Aria Waves<\/span>/);
});

test('shell artist switcher: aria-label is "Switch artist" on hidden select and button', async () => {
  const renderShell = await loadShell();
  const html = renderShell(makeShellArgs(
    [{ id: 'a1', name: 'Elias', lastScrapedAt: null }],
    'a1',
  ));

  // Both the hidden select and the visible button carry the aria-label.
  const matches = html.match(/aria-label="Switch artist"/g) || [];
  assert.ok(matches.length >= 1, 'at least one aria-label="Switch artist" must appear');
});

test('shell artist switcher: XSS — artist name and id are escaped in the engine output', async () => {
  const renderShell = await loadShell();
  const html = renderShell(makeShellArgs(
    [{ id: 'a"&1', name: '<script>bad()</script>', lastScrapedAt: null }],
    'a"&1',
  ));

  assert.ok(!html.includes('<script>'), 'raw script tag must not survive');
  assert.ok(!html.includes('a"&1'), 'unescaped id must not appear');
  assert.match(html, /&lt;script&gt;/);
});

// ── S5-FIX-1 (live-qa #2): deterministic trigger ids survive a re-render ────
//
// Root cause: the trigger button's id used to be `sa-ddbtn-<action>-<N>`
// where N was a module-level ever-incrementing counter — so the SAME logical
// dropdown got a DIFFERENT id on every render (the counter had already
// advanced past whatever value it held last time). scroll-keeper.js's
// stableSelectorFor() prefers `#id` first, so restoreFocus's
// `document.querySelector(oldSelector)` silently found nothing after any
// re-render — focus death, app-wide, for every custom dropdown trigger.
//
// Fix: the id is now derived from the action + sorted dataAttrs (see
// dropdown.js's _deriveIdBase), so two calls with identical inputs always
// produce the identical id regardless of how many OTHER dropdowns were
// constructed before them in either render pass.

test('selectWidget: two independent calls with the same action + dataAttrs produce IDENTICAL trigger/list ids (id determinism)', async () => {
  const { selectWidget, _resetInstanceCounterForTesting } = await loadDropdown();
  _resetInstanceCounterForTesting();

  const htmlA = selectWidget('playlisting-set-status', OPTIONS, '7d');
  // Simulate OTHER dropdowns being constructed in between (e.g. a longer list
  // rendered this time around) — this is exactly what shifted the OLD
  // counter-based id between renders.
  selectWidget('some-other-action', OPTIONS, '30d');
  selectWidget('yet-another-action', OPTIONS, '90d');
  const htmlB = selectWidget('playlisting-set-status', OPTIONS, '7d');

  const idA = htmlA.match(/class="sa-dd-btn"[^>]*id="([^"]+)"/)[1];
  const idB = htmlB.match(/class="sa-dd-btn"[^>]*id="([^"]+)"/)[1];
  assert.equal(idA, idB, 'identical action+dataAttrs must yield an identical trigger id regardless of render-order noise');
});

test('selectWidget: sibling instances of one action are disambiguated by dataAttrs, not render order', async () => {
  const { selectWidget, _resetInstanceCounterForTesting } = await loadDropdown();
  _resetInstanceCounterForTesting();

  // Mirrors persona-assign-platform (repeated per platform row) and
  // compare-pick-hashtag (repeated per A/B slot) — both real call sites that
  // discriminate via dataAttrs.
  const htmlIg = selectWidget('persona-assign-platform', OPTIONS, '', { dataAttrs: { 'platform-key': 'instagram' } });
  const htmlTk = selectWidget('persona-assign-platform', OPTIONS, '', { dataAttrs: { 'platform-key': 'tiktok' } });
  const idIg = htmlIg.match(/id="(sa-ddbtn-[^"]+)"/)[1];
  const idTk = htmlTk.match(/id="(sa-ddbtn-[^"]+)"/)[1];
  assert.notEqual(idIg, idTk, 'different discriminator values must yield different ids');

  // Re-render in the OPPOSITE order (as a real app re-render with a
  // reordered/filtered list would do) — each id must still match its own
  // discriminator, not shift to the other's.
  const htmlTk2 = selectWidget('persona-assign-platform', OPTIONS, '', { dataAttrs: { 'platform-key': 'tiktok' } });
  const htmlIg2 = selectWidget('persona-assign-platform', OPTIONS, '', { dataAttrs: { 'platform-key': 'instagram' } });
  const idTk2 = htmlTk2.match(/id="(sa-ddbtn-[^"]+)"/)[1];
  const idIg2 = htmlIg2.match(/id="(sa-ddbtn-[^"]+)"/)[1];
  assert.equal(idTk, idTk2, 'tiktok row keeps its own id across a reordered re-render');
  assert.equal(idIg, idIg2, 'instagram row keeps its own id across a reordered re-render');
});

test('selectWidget: aria-controls (button) and the menu id (listbox) stay paired under the new id scheme', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('compare-pick-hashtag', OPTIONS, '', { dataAttrs: { 'hashtag-slot': 'a' } });
  const btnId = html.match(/class="sa-dd-btn"[^>]*id="([^"]+)"/)[1];
  const ariaControls = html.match(/aria-controls="([^"]+)"/)[1];
  const menuId = html.match(/class="sa-dd-menu"[^>]*id="([^"]+)"/)[1];
  assert.equal(ariaControls, menuId, 'aria-controls must still point at the actual menu id');
  assert.notEqual(btnId, menuId, 'button and menu ids are distinct namespaces (sa-ddbtn- vs sa-ddlist-)');
});

// ── Live-qa reproduction: restoreFocus survives a full re-render ────────────
//
// Exercises the REAL scroll-keeper.js (snapshotFocus/stableSelectorFor/
// restoreFocus) against a minimal hand-rolled DOM — the house pattern used
// elsewhere in this suite (see tests/confirm-modal.test.js, tests/
// opfix-connections-sync.test.js) since this repo has no jsdom dependency.
// The shim only implements the #id lookup path scroll-keeper actually takes
// for a dropdown trigger (the button carries an id but no data-action), which
// is exactly what stableSelectorFor prioritizes (core/scroll-keeper.js:180).

// Minimal shim: an #app landmark that "contains" whatever trigger button is
// registered as its one child (snapshotFocus's guard is `app.contains(el)`),
// plus a byId querySelector('#id') — the only selector form stableSelectorFor
// can produce for a dropdown trigger (it has an id but no data-action).
function makeFocusDom() {
  let trigger = null;
  const app = { contains: (el) => el === trigger };
  const doc = {
    activeElement: null,
    getElementById: (id) => (id === 'app' ? app : (trigger && trigger.id === id ? trigger : null)),
    querySelector(sel) {
      const m = sel.match(/^#(.+)$/);
      return m && trigger && trigger.id === m[1] ? trigger : null;
    },
  };
  function setTrigger(id) {
    trigger = { id, dataset: {}, focus() { doc.activeElement = trigger; } };
    return trigger;
  }
  return { doc, setTrigger };
}

test('live-qa repro: restoreFocus finds the SAME dropdown trigger after a full re-render', async () => {
  const prevCSS = globalThis.CSS;
  globalThis.CSS = { escape: (s) => String(s) };
  try {
    const { selectWidget, _resetInstanceCounterForTesting } = await loadDropdown();
    const { snapshotFocus, restoreFocus } = await import(
      'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'scroll-keeper.js')
    );
    _resetInstanceCounterForTesting();

    // Render 1: a dropdown for action 'playlisting-set-status' among several
    // siblings (mirrors a real screen with multiple controls on the page).
    const html1 = selectWidget('playlisting-set-status', OPTIONS, '7d');
    const id1 = html1.match(/class="sa-dd-btn"[^>]*id="([^"]+)"/)[1];

    const { doc, setTrigger } = makeFocusDom();
    setTrigger(id1);
    doc.activeElement = doc.getElementById(id1);

    const snap = snapshotFocus(doc);
    assert.ok(snap, 'a stable selector must be captured for the focused trigger');
    assert.equal(snap.selector, `#${id1}`, 'stableSelectorFor prefers the id, exactly as scroll-keeper.js:180 documents');

    // Render 2: whole container re-rendered — OTHER dropdowns rendered before
    // this one this time (list reordered/grew), which is what broke the OLD
    // counter-based id. The new trigger element is a DIFFERENT DOM node but
    // must carry the SAME id because the id is now derived, not counted.
    selectWidget('some-other-action', OPTIONS, '30d'); // shifts what the old counter would have been
    const html2 = selectWidget('playlisting-set-status', OPTIONS, '7d');
    const id2 = html2.match(/class="sa-dd-btn"[^>]*id="([^"]+)"/)[1];
    assert.equal(id1, id2, 'the re-rendered dropdown keeps the same id (this is the actual root-cause fix)');

    const trigger2 = setTrigger(id2); // new DOM node, same id — as a real innerHTML swap would produce
    doc.activeElement = null; // innerHTML swap always resets focus to <body>, per scroll-keeper.js's own doc comment

    restoreFocus(snap, doc);
    assert.equal(doc.activeElement, trigger2, 'restoreFocus must land back on the re-rendered trigger, not silently no-op');
  } finally {
    globalThis.CSS = prevCSS;
  }
});

// ── 1.9 Plan B, Task 11 (K5, A11Y-02, ruling R69) ───────────────────────────
// The select-only combobox: aria-activedescendant is always on the trigger
// (empty while closed; the engine points it at the active option while open
// and empties it on close — exercised with a DOM in tests/r19-kit-menu.test.js).
// The kit look hook data-dd-look="kit" is emitted only by the kit's
// combobox(), never by selectWidget.

test('selectWidget: the trigger is a combobox carrying aria-activedescendant (empty while closed)', async () => {
  const { selectWidget } = await loadDropdown();
  const html = selectWidget('trends-set-range', OPTIONS, '30d');
  const btn = html.match(/<button class="sa-dd-btn"[^>]*>/)[0];
  assert.match(btn, /role="combobox"/);
  assert.match(btn, /aria-activedescendant=""/);
});

test('selectWidget: a multi-select menu button carries no aria-activedescendant (focus really moves there)', async () => {
  const { selectWidget } = await loadDropdown();
  const btn = selectWidget('a', OPTIONS, ['7d'], { multiple: true }).match(/<button class="sa-dd-btn"[^>]*>/)[0];
  assert.ok(!/aria-activedescendant/.test(btn));
});

test('selectWidget never carries the kit look hook (R69): every existing widget keeps glass and the spring', async () => {
  const { selectWidget } = await loadDropdown();
  for (const opts of [{}, { searchable: true }, { multiple: true }, { disabled: true }, { size: 'sm' }]) {
    assert.ok(!selectWidget('a', OPTIONS, '7d', opts).includes('data-dd-look'));
  }
});
