// scroll-reset-census — every scrollable container is CLASSIFIED, or the gate is red.
//
// ORIGIN (owner bug, 2026-08-24): "every time I change a setting in the
// appearance menu, it resets the window back to the top. I'm worried this
// issue exists in other places as well." It did — a recon sweep found ten
// more scrollers destroyed by innerHTML swaps with no preservation (post
// drawer via background timers, settings rail, export rail, compare tray,
// shortcut sheet, …). The root cause of the DRIFT, as opposed to any single
// bug, is that data-scroll-preserve is an opt-in nothing enforced.
//
// THE GATE: extract every class that owns an `overflow[-y]: auto` declaration
// in renderer/social/styles/*.css. Every one of them must appear in the
// CLASSIFIED map below as exactly one of:
//   'attr'          — at least one JS emission of the class carries
//                     data-scroll-preserve (render()'s snapshot/restore pass
//                     then covers it);
//   'local'         — a hand-rolled save/restore protects it because its swap
//                     runs OUTSIDE render() (pinned individually below);
//   'exempt: <why>' — a ruled reason it needs no preservation. An empty or
//                     vague reason is a review failure, not a category.
// A NEW scroller class fails this test until its author classifies it — that
// is the point. A class that leaves the CSS must leave the map (asserted both
// directions) so the census never rots into folklore.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const STYLES = path.join(ROOT, 'renderer', 'social', 'styles');
const RENDERER = path.join(ROOT, 'renderer', 'social');

const CLASSIFIED = {
  // 2026-09-24 optimize-16 Scroll K (one scroll plane per screen): these rows
  // LEFT the census because their classes no longer scroll — they flow into
  // `main.content`: ctnt-pane, mus-page, mus-detail, mus-right, mus-chassis
  // and page (the old `.content:has(.page.mus-chassis)` clip), mpr, mpt-rows,
  // placements-scroll, hist-body, sn-pane__content, xask-scroll, wbody.
  // The per-screen allowlist of what MAY still scroll is pinned in
  // tests/opt-scrollK-one-plane.test.js.
  /* ── attr: emission carries data-scroll-preserve ──────────────────────── */
  // 2026-09-24 optimize-16 Scroll K: Content's one sticky secondary scroller
  // (the open post's detail + right rail), view.js data-scroll-preserve="content-detail".
  'ctnt-detail': 'attr',
  // 2026-10-05 1.7 U9 drop overlay (overlays/drop/sheet.js): the file list under
  // the drop sheet repaints while rows are filed; data-scroll-preserve="drop-list".
  'dp-list': 'attr',
  // … and its selected-file inspector (data-scroll-preserve="drop-insp").
  'dp-insp': 'attr',
  // 2026-10-05 1.7 U6 event sheet (overlays/event-sheet/view.js, dupe.js): the
  // sheet body repaints on every edit; each emission carries data-scroll-preserve.
  'evs-body': 'attr',
  // 2026-09-25 optimize-16 w2a1i: the coverage-map cell popover's day list
  // (screens/connections/cx-view.js) can repaint under an open popover when
  // a capture completes; data-scroll-preserve="cx-pop-days".
  'cx-pop__days': 'attr',
  // … and the raw "All runs" table region under Run history
  // (data-scroll-preserve="cx-runs").
  'cx-runs-wrap': 'attr',
  // 2026-10-01 Status storage sheet (screens/status/tools-view.js): the
  // "what goes" list under an open category; a toggle re-renders the sheet
  // with the list still open, so it carries data-scroll-preserve="sta-cat-<key>-goes".
  'sta-goes': 'attr',
  // … and the Export diagnostics sheet's log excerpt (data-scroll-preserve="sta-dexcerpt").
  'sta-dexcerpt': 'attr',
  // 2026-09-27 Connections redesign: the platform detail sheet's body
  // (data-scroll-preserve="cx-sheet") repaints under a capture completion.
  'cx-sheet__body': 'attr',
  // 1.9 Plan D Content Task 13: the post page's menu is the kit menu now
  // (drawn only while open, short, no toggle inside); the old body's rule in
  // 22-content-posts.css is dead until a CSS sweep removes it.
  'ctnt-menu__content': 'exempt: retired post page menu body; no renderer emits it since Content Task 13, dead CSS awaiting a sweep',
  // 1.6 B5 (2026-09-30): the Status screen's Backups sheet (Restore) list;
  // it repaints under a list reload / switch flip (data-scroll-preserve="sta-sheet").
  'sta-sheet': 'attr',
  // Content's grid pane (screens/content/posts.js, data-scroll-preserve="content-grid").
  'ctnt-grid__scroll': 'attr',
  // 2026-09-27 optimize-16 1.6 post page: the list rail (≥1600px) keeps its place (data-scroll-preserve="content-pm-rail").
  'ctnt-pm__rail': 'attr',
  // Audience "View as table" (screens/explore/audience.js vatTable,
  // data-scroll-preserve="aud-vat-<caption>").
  'aud-vat__scroll': 'attr',
  'aud-menu__list': 'exempt: the Audience pop-up menu is a native <details> that every repaint re-renders closed (screens/explore/audience/common.js popupMenu), so there is never an open list whose position could be carried across a render',
  'activity-body': 'attr',
  'goal-sheet': 'exempt: the New goal sheet (U4) opens fresh each time and holds a short form; there is no scroll position to carry across renders',
  // 2026-09-25 optimize-16 w1e: the artist modal became the Accounts & history
  // sheet; its one body scroller carries data-scroll-preserve="artist-modal-body".
  'ah-body': 'attr',
  'ah-alert__d': 'exempt: the removal alert’s count list opens fresh on each Remove press and closes on any action; there is no scroll position to carry across renders',
  'ge-sheet__content': 'exempt: the goal editor sheet opens fresh each time and holds a short form; there is no scroll position to carry across renders',
  'chart-table-scroll': 'attr', // keyed by table id; id-less tables opt out by design
  cnxr: 'attr',
  'cpt-expanded__scroll': 'attr',
  dscroll: 'attr', // Today dock — ALSO locally restored (dock replaceChild runs outside render)
  // S9 · U5 (live-QA 2) — the family menu's row region.
  'xq-mscroll': 'attr',
  // 2026-09-24 optimize-16 U16: the sidebar's row column (layout/shell.js)
  // scrolls on a short window; its scrollTop must survive every chrome commit.
  'sb-body': 'attr',
  // S9 · U5 — the Compare segment's picker slide-over row list.
  'xc-rows': 'attr',
  // S9 · U10 — the Report segment's "Edit sections" catalog panel. It is a
  // re-rendering surface (every checkbox toggle repaints the whole screen), so
  // it is `attr`, not exempt: a reader eight groups down the catalog must not
  // be sent back to the top by checking a box.
  'xrpt-cat-body': 'attr',
  'imp-modal__content': 'exempt: CSV-import modal, fresh per open; no re-render occurs while it scrolls',
  'jr-body': 'attr',
  'lp-body': 'attr',
  // 'mm-frame' removed 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode is retired into Present.
  'pr-thumbs': 'attr',   // Present › Rehearse thumbnail sorter
  'pr-rh-notes': 'attr', // Present › Rehearse speaker notes
  'mrl-rows': 'attr',
  'pd-digest-drawer__content': 'attr',
  // 2026-09-27 optimize-16 W2 integrate (u25): the Pitch Desk kanban and the
  // per-platform breakdown list are retired (DESIGN-1.6 §5.4); nothing emits
  // these classes any more, but their CSS still sits in 20-playlisting.css
  // (not this unit's partial) until the W3 bloat sweep deletes it.
  'pd-k-col-body': 'exempt: retired Pitch Desk kanban column; no renderer emits it, dead CSS awaiting the W3 sweep',
  // 2026-09-27 optimize-16 W2 integrate (u25): the Pitching Log, Curators and
  // Review tables' horizontal scroll plate — three emissions, three keys; a
  // sort or filter repaint must not jump a reader back to the first column.
  'ptc-log__scroll': 'attr',
  // 2026-09-27 optimize-16 W2 integrate (u25): the old pitch tables are
  // replaced by the Log's .ptc-log__scroll (classified attr above).
  'sheet-scroll': 'attr',
  // 2026-09-27 optimize-16 w2c (unit 2.7): the answer sheet's body — patched in
  // place when a read lands (components/answer-sheet.js), keeps its scroll.
  'ask-sheet-body': 'attr',
  // 2026-09-25 optimize-16 w1a: the retired Settings rail's dead CSS
  // (sn-rail__scroll) is deleted from 20-settings.css, so it leaves the census.
  // 1.5.2 (Unit F) — the "What's new" popup's note list. It is `attr`, not
  // exempt: the popup is rendered off state.whatsNew and survives any re-render
  // that happens while it is open, so a reader halfway down a multi-version
  // note list must not be sent back to the top.
  'wn-body': 'attr',
  // 1.6 B5: the Help sheet (overlays/help.js) — the topic rail and the reading pane
  // repaint on every keystroke in the search box; data-scroll-preserve="help-cats" / "help-main".
  'cz-body': 'attr', // … the sheet body (scrolls as one plane when stacked), data-scroll-preserve="cz-body"
  'cz-left': 'attr', // 1.6 B4 Customizer sheet: data-scroll-preserve="cz-left"
  'cz-ctl': 'attr', // … and the controls column, data-scroll-preserve="cz-ctl"
  'hlp-cats': 'attr',
  'hlp-main': 'attr',
  xcanvas: 'attr',
  'xg-rows': 'attr',
  xrail: 'attr',

  // 1.9 Plan B Task 10, K11 (components/kit/sheet.js): the kit sheet's and
  // modal's bodies scroll when taller than the dialog; every emission carries
  // data-scroll-preserve="<id>-body".
  'kit-sheet__body': 'attr',
  'kit-modal__body': 'attr',
  // 1.9 Plan B Task 17, K12 (components/kit/table.js): the table's scroll
  // region scrolls when a caller bounds it (--kit-table-max) and is redrawn on
  // every sort; every emission carries data-scroll-preserve="<id>-rows".
  'kit-table': 'attr',

  /* ── local: hand-rolled save/restore, pinned below ────────────────────── */
  // 1.9 Plan A: the post drawer was removed as unreachable, so its two
  // .post-drawer-scoped scrollers left the census and its local save/restore
  // test went with it. The shared .drawer rule still owns overflow:auto.
  'lg__content': 'local', // the appearance sheet's scroller (repaint() is outside render());
  // other .lg__content instances are ephemeral popover bodies, fresh per open

  /* ── exempt: ruled reasons ────────────────────────────────────────────── */
  content: 'exempt: THE route scroller — captureBeforeRender/applyAfterRender own it (core/scroll-keeper.js)',
  lg: 'exempt: the material capsule class itself; its scrolling instances are classified by their own class',
  modal: 'exempt: modals are fresh per open and app render does not run beneath an open modal commit',
  'sa-dd-menu': 'exempt: dropdown menu, ephemeral per open',
  // 2026-09-25 optimize-16 w1d: the bell popover (DESIGN-1.6 §5.1) is
  // state-backed and survives re-renders (a bell refresh repaints the chrome
  // while it is open), so its list keeps its place.
  'bell-body': 'attr',
  'pal-listbox': 'exempt: command-palette results — the list CHANGES with every keystroke; resetting to the top is the correct behaviour',
  'pd-digest-drawer': 'exempt: outer aside; its scroller is pd-digest-drawer__content, classified attr',
  'geo-side': 'exempt: dead CSS — no live JS emission (verified 2026-08-24)',
  drawer: 'exempt: dead CSS — the post drawer was its only emitter, removed as unreachable (1.9 Plan A)',
  // 2026-09-24 optimize-16 (C1): the dormant rows export-preview, export-rail,
  // rail-placements-list, ss-wrap, xt-erows, cal-side and console-log were
  // removed with their dead CSS (the dead-CSS sweep deleted every rule with no
  // reachable emitter).
  scroll: 'exempt: generic utility class; scrolling instances carry their own classified class',
  // 2026-09-25 optimize-16 w0bi (chart kernel partial 12-chart-kernel.css):
  'ck-table__scroll': 'exempt: the chart kernel "View as table" lives in a closed-by-default <details>; a re-render recloses it, so there is no scroll position to carry',
  'ck-keyall__pop': 'exempt: the chart kernel "?" full-key popover is a closed-by-default <details>, fresh per open; a re-render recloses it',
  // 2026-09-25 optimize-16 w1b (unit 1.8): the About-this-number card's definition rows (header, hero and lede pinned, rows scroll, 70vh cap, §4.7).
  'pp-about__dl': 'exempt: the About card is an ephemeral anchored popover, fresh per open; ←/→ re-anchors to a different number, where starting at the top is correct; the one same-passport re-render (run record loaded) restores its own scrollTop in components/about-card.js installAboutCard',
};

/* ── the CSS inventory ────────────────────────────────────────────────────── */

function scrollerClasses() {
  const found = new Set();
  for (const f of fs.readdirSync(STYLES)) {
    if (!f.endsWith('.css')) continue;
    let css = fs.readFileSync(path.join(STYLES, f), 'utf8');
    css = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(css))) {
      if (!/overflow(?:-y)?\s*:\s*auto/.test(m[2])) continue;
      for (const part of m[1].split(',')) {
        const compounds = part.trim().split(/\s+/);
        if (!compounds.length) continue;
        const last = compounds[compounds.length - 1];
        for (const cls of last.match(/\.([A-Za-z_][\w-]*)/g) || []) {
          found.add(cls.slice(1));
        }
      }
    }
  }
  return found;
}

function rendererSources() {
  const out = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.js')) out.push(fs.readFileSync(p, 'utf8'));
    }
  };
  walk(RENDERER);
  return out;
}

test('CENSUS: every overflow:auto scroller class is classified, both directions', () => {
  const inventory = scrollerClasses();
  // 2026-09-25 optimize-16 w1a: floor 40 → 35 — dead rail CSS was deleted.
  assert.ok(inventory.size >= 35, `inventory looks implausibly small (${inventory.size}) — extraction broke`);
  for (const cls of inventory) {
    assert.ok(Object.prototype.hasOwnProperty.call(CLASSIFIED, cls),
      `NEW SCROLLER: .${cls} owns overflow:auto but is not classified. `
      + 'Add data-scroll-preserve to its emission (class attr) or a ruled exemption to '
      + 'tests/scroll-reset-census.test.js — see the header for the three categories.');
  }
  for (const cls of Object.keys(CLASSIFIED)) {
    assert.ok(inventory.has(cls),
      `STALE ROW: .${cls} is classified but no longer owns overflow:auto in any stylesheet — remove the row.`);
  }
});

test('CENSUS: every attr-classified class actually ships with data-scroll-preserve', () => {
  const sources = rendererSources();
  for (const [cls, kind] of Object.entries(CLASSIFIED)) {
    if (kind !== 'attr') continue;
    let emitted = 0;
    let protectedEmit = 0;
    const re = new RegExp('class="[^"]*\\b' + cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b[^"]*"', 'g');
    for (const src of sources) {
      let m;
      while ((m = re.exec(src))) {
        emitted += 1;
        /* a ±400-char window rather than the tag alone: chart-table builds
           its attribute through a const interpolated into the tag, and the
           literal lives a few lines above the emission */
        const win = src.slice(Math.max(0, m.index - 400), m.index + 400);
        if (win.includes('data-scroll-preserve')) protectedEmit += 1;
      }
    }
    assert.ok(emitted >= 1, `.${cls} is classified attr but nothing in renderer/social emits it`);
    assert.ok(protectedEmit >= 1,
      `.${cls} is classified attr but no emission carries data-scroll-preserve — the classification is a lie`);
  }
});

test('CENSUS: exempt reasons are real sentences, not category-dodging', () => {
  for (const [cls, kind] of Object.entries(CLASSIFIED)) {
    if (!kind.startsWith('exempt')) continue;
    const reason = kind.replace(/^exempt:\s*/, '');
    assert.ok(reason.length >= 20, `.${cls}'s exemption reason is too thin to review: "${reason}"`);
  }
});

/* ── the local save/restores, pinned individually ─────────────────────────── */

function read(...p) {
  return fs.readFileSync(path.join(ROOT, ...p), 'utf8');
}

test('LOCAL: the appearance sheet keeps its scroll across repaint() (the reported bug)', () => {
  const src = read('renderer', 'social', 'components', 'appearance-panel.js');
  const swap = src.indexOf('host.innerHTML = renderAppearancePanel()');
  assert.ok(swap >= 0, 'the mount swap exists');
  const capture = src.indexOf("host.querySelector('.lg__content')");
  assert.ok(capture >= 0 && capture < swap,
    'the scroller scrollTop is captured BEFORE the innerHTML swap destroys it');
  const after = src.slice(swap);
  assert.match(after, /scrollHeight[\s\S]{0,120}clientHeight/,
    'the restore clamps to the new content height (EX-10 shape-change hazard)');
  assert.match(after, /\.scrollTop = /, 'the restore actually writes scrollTop back');
});

test('LOCAL: the Today dock keeps its tray scroll across the editor replaceChild', () => {
  const src = read('renderer', 'social', 'screens', 'today', 'handlers.js');
  const swap = src.indexOf('host.replaceChild(fresh, existing)');
  assert.ok(swap >= 0, 'the dock replaceChild exists');
  const capture = src.indexOf("existing.querySelector('.dscroll')");
  assert.ok(capture >= 0 && capture < swap, 'the .dscroll scrollTop is captured before the replace');
  assert.match(src.slice(swap), /fresh\.querySelector\('\.dscroll'\)[\s\S]{0,300}scrollTop = /,
    'and restored onto the fresh dock, clamped');
});
