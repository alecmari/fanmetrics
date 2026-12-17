'use strict';

// tests/a11y-switch-name-and-scroll-regions.test.js — Wave-4 live-qa, bug 5.
//
// TWO axe findings from the live pass, both structural rather than cosmetic.
//
// (a) CRITICAL · button-name. components/controls.js's `toggle()` emitted
//     `<button class="toggle" role="switch" aria-checked="…"><span class="knob">
//     </span></button>`. Its only child is a decorative span, so the control
//     had NO accessible name at all: four different settings announced as the
//     identical "switch, off", and the row label sitting beside each one was
//     never associated with it. Fixed by making `label` REQUIRED — an absent
//     name throws rather than degrading, because a defaulted "Toggle" would
//     let the next call site ship an unnamed-in-practice control that passes
//     the audit. Every caller is pinned below by name.
//
// (b) SERIOUS · scrollable-region-focusable, x4 (both themes). `.sn-pane__content`
//     (the Settings workbench's inner scroll owner) and `.placements-scroll` (the release
//     dossier's placements list) are `overflow-y:auto` boxes containing no
//     focusable node, so a keyboard user could not reach their scroll boxes
//     and could not read past the fold at all. Both take `tabindex="0"`, a
//     name, and a visible focus ring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const stripJs = (js) => js.replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^[ \t]*\/\/.*$/gm, '')
  .replace(/<!--[\s\S]*?-->/g, ' ');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

// ── (a) the switch must carry a name ────────────────────────────────────────

test('toggle() emits aria-label from the caller\'s label', async () => {
  const { toggle } = await import(rendererUrl('components/controls.js'));
  const html = toggle(true, { action: 'x-act', label: 'Team sync' });
  assert.match(html, /role="switch"/);
  assert.match(html, /aria-checked="true"/);
  assert.match(html, /aria-label="Team sync"/, 'the switch shipped without an accessible name');
});

test('toggle() ESCAPES the name — it reaches an HTML attribute', async () => {
  const { toggle } = await import(rendererUrl('components/controls.js'));
  const html = toggle(false, { action: 'x', label: 'Writer — "Alec\'s" <Mac>' });
  assert.doesNotMatch(html, /aria-label="[^"]*<Mac>/, 'raw markup reached an attribute value');
  assert.match(html, /&quot;|&#39;|&lt;/, 'expected the house escaping on the name');
});

test('toggle() THROWS rather than emitting an unnamed switch', async () => {
  const { toggle } = await import(rendererUrl('components/controls.js'));
  for (const opts of [undefined, {}, { action: 'x' }, { action: 'x', label: '   ' }, { label: null }]) {
    assert.throws(
      () => toggle(true, opts),
      /accessible name/,
      `toggle() silently emitted an unnamed switch for ${JSON.stringify(opts)}`,
    );
  }
});

// Every call site, by file and by the name it must pass. A new caller that
// forgets `label` throws at render time; this list is what stops an EXISTING
// caller from quietly losing its name in a refactor.
const TOGGLE_CALLERS = [
  ['renderer/social/screens/settings/account.js', 'Team sync'],
  ['renderer/social/screens/settings/account.js', 'Evidence writer'],
  ['renderer/social/screens/settings/sections/sync.js', 'Share numbers with the team'],
  // Release 18 (sync-flags): settings.teamCapture (one name since fix round 3).
  ['renderer/social/screens/settings/sections/team.js', 'Streaming captures on this Mac'],
  // 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/engine-view.js (deleted runtime orphan)
  // 'renderer/social/screens/data/export/view.js' — REMOVED (S9-EXPLORE-
  // REDESIGN.md §2.5b, U10): the export workbench view.js is deleted along
  // with its 'Auto-update Google Sheet weekly' toggle. No survivor renders
  // this toggle — the census below now expects one fewer importer.
];

test('every toggle() call site passes a label', () => {
  // The census: which renderer files import the toggle component at all.
  const importers = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const src = read(path.relative(ROOT, p));
      if (/import\s*\{[^}]*\btoggle\b[^}]*\}\s*from\s*['"][^'"]*components\/controls\.js['"]/.test(src)) {
        importers.push(path.relative(ROOT, p));
      }
    }
  };
  walk(path.join(ROOT, 'renderer/social'));

  assert.deepEqual(
    importers.sort(),
    [...new Set(TOGGLE_CALLERS.map((c) => c[0]))].sort(),
    'the set of files importing toggle() changed — a new call site must be added to '
    + 'TOGGLE_CALLERS with the name it passes, so its accessible name is pinned too',
  );

  for (const [file, name] of TOGGLE_CALLERS) {
    // NOT comment-stripped: this is a presence check on a code literal, and
    // the stripper's `/*` rule can swallow a legitimate span of source.
    const src = read(file);
    assert.ok(
      src.includes(`label: '${name}`) || src.includes(`label: \`${name}`),
      `${file} no longer passes the accessible name "${name}" to toggle()`,
    );
  }

  // And no call site may reach toggle() without a label at all.
  for (const file of new Set(TOGGLE_CALLERS.map((c) => c[0]))) {
    const src = stripJs(read(file));
    const calls = src.match(/\btoggle\(([\s\S]*?)\n\s*\}\)|\btoggle\([^)]*\)/g) || [];
    for (const call of calls) {
      if (!/^toggle\(/.test(call)) continue;
      assert.match(call, /label\s*:/, `an unlabelled toggle() call survives in ${file}: ${call}`);
    }
  }
});

// ── (b) the scrollable regions must be reachable ────────────────────────────

// 2026-09-24 optimize-16 Scroll K: both regions below STOPPED being scroll
// boxes — the Settings section and the placements list now flow into
// `main.content`, the one scroll plane — so axe's scrollable-region-focusable
// no longer applies and neither is a tab stop any more. The list is kept
// (empty) so a future inner scroller added here re-arms the three checks;
// the test below pins that the two classes really no longer scroll.
const SCROLL_REGIONS = [];

test('Scroll K: the two former scroll regions no longer own overflow:auto', () => {
  const settings = stripCss(read('renderer/social/styles/20-settings.css'));
  const release = stripCss(read('renderer/social/styles/20-release-detail.css'));
  assert.doesNotMatch(settings, /\.sn-pane__content\s*\{[^}]*overflow(-y)?:\s*auto/);
  assert.doesNotMatch(release, /\.placements-scroll\s*\{[^}]*overflow(-y)?:\s*auto/);
});

for (const region of SCROLL_REGIONS) {
  test(`${region.label} is keyboard-reachable`, () => {
    const src = stripJs(read(region.view));
    const m = region.marker.exec(src);
    assert.ok(m, `no ${region.selector} emitted by ${region.view}`);
    assert.match(m[0], /tabindex="0"/,
      'an overflow:auto box with no focusable content and no tabindex cannot be scrolled '
      + 'by keyboard at all (axe scrollable-region-focusable)');
    assert.match(m[0], /aria-label=/, 'the new tab stop must announce what it is');
    assert.match(m[0], /role="(region|group)"/,
      'aria-label on a bare div is ignored — it needs a role that takes a name');
  });

  test(`${region.label} has a visible focus ring`, () => {
    const css = stripCss(read(region.css));
    const rule = new RegExp(`\\${region.selector}:focus-visible\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(rule, `${region.selector} is a tab stop with no :focus-visible rule — an invisible stop`);
    assert.match(rule[1], /outline\s*:/, 'the focus ring must be a real outline');
  });

  test(`${region.label}'s focus ring reaches the built bundle`, () => {
    const bundle = read('renderer/social/styles.css');
    assert.ok(
      bundle.includes(`${region.selector}:focus-visible`),
      'the rule did not reach the generated styles.css — run `npm run css:build`',
    );
  });
}
