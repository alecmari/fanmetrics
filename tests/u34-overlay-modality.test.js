'use strict';

// tests/u34-overlay-modality.test.js
//
// UNIT U3.4 — overlay focus, dialog semantics, high-zoom reflow, scrim
// contract. One named assertion per audit defect:
//
//   F-38a  modality is WIDTH-DERIVED: `.jr-panel` renders role="complementary"
//          while docked and role="dialog" aria-modal="true" once the 900px
//          media query turns it into a covering sheet; `.activity-panel` is
//          always a dialog because it always paints a scrim.
//   F-38b  focus restore survives app.js:1204's wholesale `#app.innerHTML`
//          wipe. The pre-fix implementation stored the opener NODE and
//          silently no-opped; this test FAILS against that implementation
//          (proof reproduced in the unit report) and passes against the
//          selector-based one.
//   F-38c  the focus trap wraps in BOTH directions and pulls focus back into
//          the ring when a re-render steals it (core/toast.js:439-447's
//          out-of-ring branch, mirrored not imported).
//   F-39a  the `?` sheet has a real internal scroller, a shrinkable inline
//          size, and gives up `nowrap` at narrow inline sizes.
//   F-39b  the appearance popover's MEASURED 400%-zoom clipping cause (a fixed
//          `width: 300px` that cannot shrink inside a `position: fixed`
//          ancestor that cannot scroll) is fixed with a token-derived ceiling.
//   F-40   all three raw scrims resolve to NO backdrop-filter under
//          html[data-glass="off"] — asserted against the GENERATED styles.css,
//          the shape tests/profile-skins-css.test.js established.
//   F-43   `?` with the palette open and focus in its query input opens the
//          cheat-sheet instead of typing a literal character.
//   aria   one pattern for all three topbar triggers: aria-expanded tracks the
//          target's real visibility, aria-controls is emitted only while the
//          target actually exists.
//
// No jsdom in this repo — the DOM work runs against the same hand-rolled shim
// idiom tests/focus-island.test.js and tests/islands.test.js use.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const rendererUrl = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const GENERATED_CSS = read('renderer', 'social', 'styles.css');
const APP_JS = read('renderer', 'social', 'app.js');
const SHELL_JS = read('renderer', 'social', 'layout', 'shell.js');
const JOURNAL_CSS = read('renderer', 'social', 'styles', '30-journal.css');

// ───────────────────────────────────────────────────────────────────────────
// DOM shim
// ───────────────────────────────────────────────────────────────────────────
function makeDom() {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.parent = null;
      this.focusCount = 0;
    }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    focus() { this.focusCount += 1; doc.activeElement = this; }
    _descendants() {
      const out = [];
      const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).filter(Boolean).some((s) => this._matchOne(s));
    }
    _matchOne(sel) {
      // Supports the forms this module's selectors actually use: a tag name,
      // .class, #id, [attr], [attr="value"], and :not([attr]) / :not([attr="v"]).
      let rest = sel;
      const tag = /^[a-zA-Z]+/.exec(rest);
      if (tag) {
        if (this.tagName !== tag[0].toUpperCase()) return false;
        rest = rest.slice(tag[0].length);
      }
      const RE = /:not\((\[[^\]]+\])\)|\[[^\]]+\]|\.[-\w]+|#[-\w]+/g;
      let m;
      while ((m = RE.exec(rest))) {
        const tok = m[0];
        if (tok.startsWith(':not(')) {
          if (this._attrToken(m[1])) return false;
        } else if (tok[0] === '.') {
          if (!(this.attrs.class || '').split(/\s+/).includes(tok.slice(1))) return false;
        } else if (tok[0] === '#') {
          if (this.attrs.id !== tok.slice(1)) return false;
        } else if (!this._attrToken(tok)) return false;
      }
      return true;
    }
    _attrToken(tok) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(tok);
      if (!m) return false;
      if (m[2] === undefined) return this.hasAttribute(m[1]);
      return this.getAttribute(m[1]) === m[2];
    }
    querySelector(sel) { return this._descendants().find((n) => n.matches(sel)) || null; }
    querySelectorAll(sel) { return this._descendants().filter((n) => n.matches(sel)); }
  }
  const root = new El('div', { id: 'app' });
  doc = {
    activeElement: null,
    body: root,
    _root: root,
    getElementById: (id) => (root.attrs.id === id ? root : root.querySelector('#' + id)),
    querySelector: (sel) => (root.matches(sel) ? root : root.querySelector(sel)),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    contains: (n) => { let p = n; while (p) { if (p === root) return true; p = p.parent; } return false; },
    addEventListener() {},
    removeEventListener() {},
  };
  // Mimic app.js:1204's wholesale wipe: children are genuinely DETACHED.
  const wipe = () => { for (const c of root.children) c.parent = null; root.children = []; };
  return { El, root, doc, wipe };
}

let MOD;
test('load core/overlay-modality.js (no-DOM guarded at import)', async () => {
  MOD = await import(rendererUrl('core/overlay-modality.js'));
  assert.equal(typeof MOD.applyOverlayModality, 'function');
  assert.equal(MOD.COVERING_MEDIA, '(max-width: 900px)');
});

// ───────────────────────────────────────────────────────────────────────────
// F-38a — role / aria-modal by width
// ───────────────────────────────────────────────────────────────────────────
test('F-38a: the Journal renders role="complementary" while DOCKED (> 900px) and never claims aria-modal there', async () => {
  const { renderJournalPanel } = await import(rendererUrl('screens/journal/view.js'));
  const html = renderJournalPanel({ state: 'ready', notes: [], selectedNoteId: null, provenance: 'none' }, { covering: false });
  // 2026-09-25 optimize-16 w1a: the dock body is opaque, never glass (DESIGN-1.6 §2.1).
  assert.match(html, /<aside class="jr-panel" role="complementary"/, 'docked dock is complementary');
  assert.ok(!/aria-modal/.test(html), 'a docked, non-covering panel must not claim aria-modal');
});

test('F-38a: the Journal renders role="dialog" aria-modal="true" once it is a COVERING sheet (<= 900px)', async () => {
  const { renderJournalPanel } = await import(rendererUrl('screens/journal/view.js'));
  const html = renderJournalPanel({ state: 'ready', notes: [], selectedNoteId: null, provenance: 'none' }, { covering: true });
  // 2026-09-25 optimize-16 w1a: the dock body is opaque, never glass (DESIGN-1.6 §2.1).
  assert.match(html, /<aside class="jr-panel" role="dialog" aria-modal="true"/, 'covering sheet is a dialog');
  assert.ok(!/role="complementary"/.test(html), 'a covering sheet must not also claim complementary');
});

test('F-38a: the 900px predicate is declared in BOTH halves — the box in CSS, the meaning in JS', () => {
  assert.match(JOURNAL_CSS, /@media \(max-width: 900px\)/, '30-journal.css owns the breakpoint value');
  const MODALITY_JS = read('renderer', 'social', 'core', 'overlay-modality.js');
  assert.match(MODALITY_JS, /COVERING_MEDIA = '\(max-width: 900px\)'/, 'the JS mirror uses the identical query');
});

test('F-38a: the Activity panel is ALWAYS a dialog — it paints an unconditional scrim, so complementary is a contradiction', async () => {
  const { renderActivityPanel } = await import(rendererUrl('layout/activity-panel.js'));
  const html = renderActivityPanel({ runs: [], inFlight: [], successLast24h: 0, failedLast24h: 0, generatedAt: '' }, {});
  assert.match(html, /<div class="activity-backdrop"/, 'the scrim is still unconditional');
  // U5.9 MARKUP PIN UPDATE, and ONLY the markup half. This line read:
  //     assert.match(html, /<aside class="activity-panel" role="dialog" aria-modal="true"/);
  // which pinned the class ATTRIBUTE and the ARIA in one regex. U5.9 (audit
  // F-42) adds the glass tier classes to that same element — an optical change
  // — so the old literal can no longer match while the ARIA it was really
  // guarding is byte-for-byte unchanged. The two claims are therefore asserted
  // SEPARATELY and neither is weakened: the class list must still carry
  // `activity-panel`, and the three ARIA attributes must still appear in the
  // same order on the same tag. tests/u59-transient-family.test.js pins the
  // ARIA substring exactly, as its own gate.
  assert.match(html, /<aside class="activity-panel[^"]*"[^>]* role="dialog" aria-modal="true" aria-label="Activity"/,
    'the panel is still a dialog, still modal, still labelled');
  assert.ok(!/role="complementary"/.test(html), 'scrim + complementary must not coexist');
});

test('F-38a: applyOverlayModality flips both attributes in both directions (no stale aria-modal left behind)', () => {
  const { El } = makeDom();
  const panel = new El('aside', { class: 'jr-panel', role: 'complementary' });
  MOD.applyOverlayModality(panel, true);
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-modal'), 'true');
  MOD.applyOverlayModality(panel, false);
  assert.equal(panel.getAttribute('role'), 'complementary');
  assert.equal(panel.getAttribute('aria-modal'), null, 'aria-modal must be REMOVED, not set to "false"');
});

// ───────────────────────────────────────────────────────────────────────────
// F-38b — focus restore survives a full #app.innerHTML wipe
// ───────────────────────────────────────────────────────────────────────────
test('F-38b: openerSelectorFor prefers a stable id, then the delegated data-action (+ data-route discriminator)', () => {
  const { El } = makeDom();
  assert.equal(MOD.openerSelectorFor(new El('button', { id: 'apbtn' })), '#apbtn');
  assert.equal(
    MOD.openerSelectorFor(new El('button', { 'data-action': 'journal-toggle' })),
    '[data-action="journal-toggle"]',
  );
  assert.equal(
    MOD.openerSelectorFor(new El('button', { 'data-action': 'route', 'data-route': 'today' })),
    '[data-action="route"][data-route="today"]',
  );
  assert.equal(MOD.openerSelectorFor(new El('button', {})), null, 'an anonymous opener is honestly unrecordable');
  assert.equal(MOD.openerSelectorFor(null), null);
});

test('F-38b: focus restore survives app.js:1204 wiping #app.innerHTML while the panel is open', () => {
  const { El, root, doc, wipe } = makeDom();

  // Render the shell with the Journal CLOSED; the toggle button holds focus.
  const mount = (withPanel) => {
    wipe();
    const toggle = root.appendChild(new El('button', { 'data-action': 'journal-toggle' }));
    doc.activeElement = toggle;
    if (withPanel) {
      const panel = root.appendChild(new El('aside', { class: 'jr-panel' }));
      panel.appendChild(new El('h2', { id: 'jr-title', tabindex: '-1' }));
      panel.appendChild(new El('button', { 'data-action': 'journal-close' }));
    }
    return toggle;
  };

  const opener = mount(false);
  const selector = MOD.openerSelectorFor(doc.activeElement);
  assert.equal(selector, '[data-action="journal-toggle"]');

  // OPEN, then an unrelated re-render wipes #app: the node captured at open is
  // now detached. This is exactly the state the pre-fix node-identity restore
  // could not recover from.
  mount(true);
  mount(true);
  assert.equal(doc.contains(opener), false, 'the node captured at open is genuinely detached after the wipe');

  const fresh = doc.querySelector('[data-action="journal-toggle"]');
  const before = fresh.focusCount;
  assert.equal(MOD.restoreOpener(selector, doc), true, 'the selector re-queries and finds the FRESH toggle');
  assert.equal(fresh.focusCount, before + 1, 'focus lands on the live toggle, not on <body>');
});

test('F-38b: restoreOpener is an honest no-op when the opener genuinely no longer exists', () => {
  const { doc, wipe } = makeDom();
  wipe();
  assert.equal(MOD.restoreOpener('[data-action="journal-toggle"]', doc), false);
  assert.equal(MOD.restoreOpener(null, doc), false);
});

// ───────────────────────────────────────────────────────────────────────────
// F-38c — the focus trap
// ───────────────────────────────────────────────────────────────────────────
function trapFixture() {
  const { El, root, doc } = makeDom();
  const panel = root.appendChild(new El('aside', { class: 'jr-panel' }));
  panel.appendChild(new El('h2', { id: 'jr-title', tabindex: '-1' }));
  const a = panel.appendChild(new El('button', { id: 'a' }));
  const b = panel.appendChild(new El('button', { id: 'b' }));
  const c = panel.appendChild(new El('button', { id: 'c' }));
  const outside = root.appendChild(new El('button', { id: 'outside' }));
  return { panel, a, b, c, outside, doc };
}
const tabEvent = (shiftKey) => {
  let prevented = 0;
  return { key: 'Tab', shiftKey, preventDefault() { prevented += 1; }, get prevented() { return prevented; } };
};

test('F-38c: the ring is swept LIVE and excludes the tabindex="-1" heading', () => {
  const { panel } = trapFixture();
  const ring = MOD.panelFocusRing(panel);
  assert.deepEqual(ring.map((n) => n.getAttribute('id')), ['a', 'b', 'c']);
});

test('F-38c: Tab wraps forward off the last node back to the first, and never reaches the document behind', () => {
  const { panel, a, c, doc } = trapFixture();
  doc.activeElement = c;
  const e = tabEvent(false);
  assert.equal(MOD.handleTrapKeydown(e, panel, doc), true);
  assert.equal(e.prevented, 1, 'Tab is always prevented inside a trapped surface');
  assert.equal(doc.activeElement, a, 'wrapped to the first node');
});

test('F-38c: Shift-Tab wraps backward off the first node to the last', () => {
  const { panel, a, c, doc } = trapFixture();
  doc.activeElement = a;
  MOD.handleTrapKeydown(tabEvent(true), panel, doc);
  assert.equal(doc.activeElement, c, 'wrapped to the last node');
});

test('F-38c: focus stolen OUT of the ring by a re-render is pulled back (first on Tab, last on Shift-Tab)', () => {
  const f1 = trapFixture();
  f1.doc.activeElement = f1.outside;
  MOD.handleTrapKeydown(tabEvent(false), f1.panel, f1.doc);
  assert.equal(f1.doc.activeElement, f1.a, 'Tab from outside the ring pulls back to the ring FIRST');

  const f2 = trapFixture();
  f2.doc.activeElement = f2.outside;
  MOD.handleTrapKeydown(tabEvent(true), f2.panel, f2.doc);
  assert.equal(f2.doc.activeElement, f2.c, 'Shift-Tab from outside the ring pulls back to the ring LAST');
});

test('F-38c: a non-Tab key is never intercepted (Escape stays with app.js\'s precedence chain)', () => {
  const { panel, doc } = trapFixture();
  assert.equal(MOD.handleTrapKeydown({ key: 'Escape' }, panel, doc), false);
  assert.equal(MOD.handleTrapKeydown({ key: 'a' }, panel, doc), false);
  const MODALITY_JS = read('renderer', 'social', 'core', 'overlay-modality.js');
  assert.ok(
    !/event\.key === 'Escape'/.test(MODALITY_JS),
    'this module must NOT add a second Escape listener — app.js owns the whole ordering',
  );
});

// ───────────────────────────────────────────────────────────────────────────
// F-39a — the `?` sheet reflows instead of losing rows
// ───────────────────────────────────────────────────────────────────────────
test('F-39a: shortcutSheetHtml wraps its table in a real scroll container and labels the dialog by its heading', async () => {
  const { shortcutSheetHtml } = await import(rendererUrl('components/command-palette.js'));
  const html = shortcutSheetHtml({ shortcutSheetOpen: true });
  assert.match(html, /<div class="sheet-scroll" data-scroll-preserve="shortcut-sheet">\s*<table class="sheet-table">/, 'the table lives inside .sheet-scroll');
  assert.match(html, /aria-labelledby="sheet-title"/);
  assert.match(html, /<h2 id="sheet-title" tabindex="-1">/, 'the heading is a programmatic focus target, not a tab stop');
  assert.equal(shortcutSheetHtml({ shortcutSheetOpen: false }), '', 'still renders nothing while closed');
});

test('F-39a: the built styles.css gives the sheet an internal scroller, a shrinkable inline size, and no forced nowrap at narrow sizes', () => {
  const scroller = /\.sheet-scroll\s*\{[^}]*\}/.exec(GENERATED_CSS);
  assert.ok(scroller, '.sheet-scroll reached the generated bundle');
  assert.match(scroller[0], /overflow-y:\s*auto/, 'it is a real scroller');
  assert.match(scroller[0], /min-block-size:\s*0/, 'without this the flex item refuses to shrink and never scrolls');

  const dialog = /\.sheet-dialog\s*\{[^}]*\}/.exec(GENERATED_CSS);
  assert.ok(dialog, '.sheet-dialog reached the generated bundle');
  assert.match(dialog[0], /max-inline-size:\s*100%/, 'the sheet shrinks instead of overflowing');
  assert.ok(!/\bwidth:\s*480px/.test(dialog[0]), 'the unshrinkable fixed width is gone');

  const wrapRule = /\.sheet-keys,\s*\n\s*\.sheet-verb\s*\{[^}]*\}/.exec(GENERATED_CSS);
  assert.ok(wrapRule, 'the sheet\'s narrow-width reflow rule reached the bundle');
  assert.match(wrapRule[0], /white-space:\s*normal/, 'both nowrap columns are allowed to wrap');
  assert.match(wrapRule[0], /width:\s*auto/, 'and give up their shrink-wrap width claim');
  const before = GENERATED_CSS.slice(0, wrapRule.index);
  assert.match(
    before.slice(before.lastIndexOf('@media')),
    /^@media \(max-width: 560px\)/,
    'the reflow is scoped to a narrow-width media query, not applied at every size',
  );
});

// ───────────────────────────────────────────────────────────────────────────
// F-39b — the appearance popover's measured clipping cause
// ───────────────────────────────────────────────────────────────────────────
test('F-39b: the appearance popover clipping cause was HORIZONTAL — the measured arithmetic, and the ceiling that fixes it', () => {
  const rule = /#appearance\s*\{[^}]*\}/.exec(GENERATED_CSS);
  assert.ok(rule, '#appearance reached the generated bundle');

  // The MEASUREMENT. At a 320px layout viewport (a 1280px window at 400%
  // zoom) with this tree's own tokens: --chrome-x collapses to 10px at the
  // <=620px rung, the trailing settings circle is --pill-h (38px) wide and the
  // .cx group gap before it is 8px. The panel is anchored `right: 0` to the
  // #apbtn capsule inside `#chrome`, which is `position: fixed`, so its
  // overflow can never become scrollable.
  const viewport = 320, chromeX = 10, pillH = 38, gap = 8, authored = 300;
  const anchorRight = viewport - chromeX - pillH - gap;   // 264
  assert.equal(anchorRight, 264);
  assert.equal(anchorRight - authored, -36, 'a fixed 300px panel hangs 36 CSS px off the LEFT of the viewport');

  // The FIX: a ceiling derived from those same tokens, so the panel shrinks to
  // what its own anchor leaves it. The vertical scroller was already correct
  // and is deliberately untouched.
  assert.match(rule[0], /max-inline-size:\s*calc\(100vw - var\(--chrome-x\) \* 2 - var\(--pill-h\) - 8px\)/);
  assert.ok(!/\bwidth:\s*300px/.test(rule[0]), 'the unshrinkable fixed width is gone');
  const ceiling = viewport - chromeX * 2 - pillH - gap;   // 254
  assert.ok(anchorRight - Math.min(authored, ceiling) >= 0, 'the resolved panel no longer crosses the viewport origin');

  // CSS-ONLY, as scoped: appearance-panel.js is owned by another unit.
  const AP_JS = read('renderer', 'social', 'components', 'appearance-panel.js');
  assert.ok(!/max-inline-size|clipRect|innerWidth/.test(AP_JS), 'the fix required no JS in appearance-panel.js');

  const content = /#appearance > \.lg__content\s*\{[^}]*\}/.exec(GENERATED_CSS);
  assert.ok(content && /overflow-y:\s*auto/.test(content[0]), 'the pre-existing internal scroller is left intact');
});

// ───────────────────────────────────────────────────────────────────────────
// F-40 — the scrim contract
// ───────────────────────────────────────────────────────────────────────────
// U4.2 LEDGER: EXTENDED FROM THREE SCRIMS TO FOUR. `.pal-overlay` — the command
// palette and the `?` shortcut sheet, which share one overlay — was the one
// full-viewport scrim F-40 did not reach: it carried `background: var(--scrim)`
// and no material at all, which is why it read as a weak scrim in light mode
// (a 50% wash over a bright, dense page leaves everything under it legible;
// the other three were already separated by a blur). It now joins the plane at
// the modal rung, which also means the reduced-transparency resolver finally
// switches it off like its three siblings. This test is STRICTER than it was,
// never looser: the same assertions now cover one more surface.
// B3 LEDGER: THE LIST STOPPED BEING HAND-WRITTEN. `.am-backdrop` (the artist
// modal) and `.drawer-backdrop` each shipped their own hardcoded blur and were
// never added to the neutraliser, so for those two surfaces the reduced-
// transparency off-switch silently did nothing. `.collect-overlay` was a third.
// The reason all three were missed is that this test named FOUR SELECTORS and
// therefore could only ever check the four it already knew about — it could
// confirm the family was intact, never that the family was COMPLETE.
//
// It now SWEEPS the built bundle. Every rule that declares a backdrop-filter is
// collected and sorted by HOW it is switched off, because the product has three
// legitimate mechanisms and a hand-written list could see only one of them:
//
//   1 · BY TOKEN, --g2-filter   the Tier-2 glass surfaces (`.dock`, the command
//       palette chrome, the beak pseudo-elements). `html[data-glass="off"]`
//       redefines the token to `none`, so every consumer is off by
//       construction. Asserted here as the token rule, not per selector.
//   2 · BY TOKEN, --card-backdrop   the card family. The token's ONLY
//       definition is `none`, so these carry no material at all today; the
//       declaration is a seam, not a live pass.
//   3 · BY SELECTOR   the scrims, which each declare a literal blur. These are
//       the ones that can be forgotten, and these are what the sweep enforces:
//       any selector naming itself `…-backdrop` or `…-overlay` MUST appear in
//       the neutraliser.
//
// Whatever fits none of the three is pinned as an exact recorded set, so a new
// covering plane that does not follow the naming convention still lands here
// and has to be ruled on rather than defaulting through the gap.
test('F-40: EVERY scrim in the built bundle resolves to NO backdrop-filter under html[data-glass="off"]', () => {
  const css = GENERATED_CSS.replace(/\/\*[\s\S]*?\*\//g, '');

  // selector -> declared backdrop-filter value, for every rule that declares one.
  const declared = new Map();
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = ruleRe.exec(css))) {
    const d = /(?:^|[;\s])backdrop-filter\s*:\s*([^;}]+)/.exec(m[2]);
    if (!d) continue;
    for (const sel of m[1].split(',')) {
      const s = sel.trim();
      if (s) declared.set(s, d[1].trim());
    }
  }
  assert.ok(declared.size > 10, 'the sweep found the material at all (otherwise this test proves nothing)');

  // ---- mechanism 1 · the Tier-2 token is none under the off-switch ---------
  assert.match(css, /html\[data-glass="off"\]\s*\{[^}]*--g2-filter:\s*none/,
    '--g2-filter resolves to none under html[data-glass="off"], which switches off every Tier-2 consumer');
  // ---- mechanism 2 · the card token has exactly one definition, and it is none
  const cardDefs = [...css.matchAll(/--card-backdrop\s*:\s*([^;}]+)/g)].map((x) => x[1].trim());
  assert.deepEqual(cardDefs, ['none'],
    '--card-backdrop is defined once and only as none — the card family carries no live pass');

  // ---- the neutraliser block, read as a selector LIST, not a fixed regex ----
  const offBlock = /((?:html\[data-glass="off"\][^,{]*,\s*)*html\[data-glass="off"\][^,{]*)\{([^}]*backdrop-filter\s*:\s*none[^}]*)\}/.exec(css);
  assert.ok(offBlock, 'there is an html[data-glass="off"] block that sets backdrop-filter: none');
  assert.match(offBlock[2], /backdrop-filter:\s*none/);
  assert.match(offBlock[2], /-webkit-backdrop-filter:\s*none/);
  const neutralised = new Set(
    offBlock[1].split(',').map((s) => s.trim().replace(/^html\[data-glass="off"\]\s*/, '')).filter(Boolean),
  );

  // ---- mechanism 3 · every literal-blur scrim is in that list --------------
  const literal = [...declared.entries()]
    // already-off declarations, the neutraliser's own rows, and the engine's
    // internal `.lg` layers are not carriers to be policed here.
    .filter(([sel, val]) => !/^none\b/.test(val)
      && !/var\(--(?:g2-filter|card-backdrop)\)/.test(val)
      && !/html\[data-glass="off"\]/.test(sel)
      && !/\.lg[\s.:>[]|\.lg$|\.lg__/.test(sel))
    .map(([sel]) => sel)
    .sort();

  const isScrim = (sel) => /\.[a-z0-9-]*(?:-backdrop|-overlay)\b/i.test(sel);
  const scrims = literal.filter(isScrim);
  const other = literal.filter((s) => !isScrim(s));

  assert.ok(scrims.length >= 6,
    `the scrim family is found by sweep, not assumed (found ${scrims.length}): ${scrims.join(', ')}`);
  const missed = scrims.filter((s) => !neutralised.has(s));
  assert.deepEqual(missed, [],
    `every scrim must be in the html[data-glass="off"] family — these are not:\n  ${missed.join('\n  ')}`);

  // ---- the residue, pinned exactly ----------------------------------------
  // Two decorative chips, neither a covering plane: `.drawer-perf` is the
  // drawer's performance HUD pill and `.style-glass` is the settings theme
  // preview swatch, whose whole job is to SHOW what the material looks like.
  // They are recorded rather than swept in, and a third arrival trips this.
  // 2026-09-24 optimize-16 (C1): both chips were dead CSS — no reachable
  // renderer module emits `drawer-perf` or `style-glass` — and were deleted in
  // the dead-CSS sweep, so the recorded residue is now empty.
  assert.deepEqual(other, [],
    'the non-scrim literal-blur carriers are an exact recorded set — a new one is a decision, not a default');
});

test('F-40: the scrim MATERIAL is declared once, in 96-glass.css — the numbered partials keep geometry only', () => {
  const GLASS = read('renderer', 'social', 'styles', '96-glass.css');
  const BASE = read('renderer', 'social', 'styles', '00-base.css');
  const TOAST = read('renderer', 'social', 'styles', '95-toast.css');

  for (const sel of ['.activity-backdrop', '.modal-overlay', '.pal-overlay', '.sa-confirm-backdrop']) {
    const re = new RegExp(`\\${sel}\\s*\\{[^}]*backdrop-filter`);
    assert.ok(re.test(GLASS), `${sel}'s blur is declared in 96-glass.css`);
  }
  // Each surface's own radius is PRESERVED, not converged onto one token.
  assert.match(GLASS, /\.activity-backdrop \{ backdrop-filter: blur\(2px\)/);
  assert.match(GLASS, /\.modal-overlay \{ backdrop-filter: blur\(2\.5px\)/);
  assert.match(GLASS, /\.sa-confirm-backdrop \{ backdrop-filter: blur\(3px\)/);
  // The fourth surface shares the modal rung deliberately — it IS a modal.
  assert.match(GLASS, /\.pal-overlay \{ backdrop-filter: blur\(2\.5px\)/);
  // …and the numbered partial still owns only geometry + the fill token.
  const PAL = read('renderer', 'social', 'styles', '10-command-palette.css');
  const palRule = /\.pal-overlay\s*\{[^}]*\}/.exec(PAL.replace(/\/\*[\s\S]*?\*\//g, ''));
  assert.ok(palRule && !/backdrop-filter/.test(palRule[0]),
    '10-command-palette.css must not declare the blur — material lives in 96-glass.css');
  assert.match(palRule[0], /background:\s*var\(--scrim\)/,
    '--scrim itself is UNTOUCHED: the fix is the missing material, not a darker wash');

  const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const BASE_CODE = stripComments(BASE);
  const TOAST_CODE = stripComments(TOAST);
  const activityRule = /\.activity-backdrop\s*\{[^}]*\}/.exec(BASE_CODE);
  assert.ok(activityRule && !/backdrop-filter/.test(activityRule[0]), '00-base.css no longer declares the activity blur');
  assert.match(activityRule[0], /background:\s*var\(--scrim\)/, 'the raw oklch fill is now the shared --scrim token');
  const modalRule = /\.modal-overlay \{[^}]*\}/.exec(BASE_CODE);
  assert.ok(modalRule && !/backdrop-filter/.test(modalRule[0]), '00-base.css no longer declares the modal blur');
  assert.ok(!/backdrop-filter/.test(TOAST_CODE), '95-toast.css no longer declares the confirm blur');
});

test('F-40: no CSS comment in the touched partials contains the poisoning star-slash sequence in its body', () => {
  for (const f of ['00-base.css', '95-toast.css', '96-glass.css', '10-command-palette.css', '11-appearance.css', '30-journal.css']) {
    const css = read('renderer', 'social', 'styles', f);
    const comments = css.match(/\/\*[\s\S]*?\*\//g) || [];
    for (const c of comments) {
      assert.ok(!c.slice(2, -2).includes('*' + '/'), `${f}: comment body must not contain the terminator sequence`);
    }
  }
});

// ───────────────────────────────────────────────────────────────────────────
// F-43 — `?` inside the open palette
// ───────────────────────────────────────────────────────────────────────────
// app.js is a DOM-dependent monolith with no exported keydown internals, so the
// branch is EXTRACTED and executed against injected fakes — the source-pinning
// idiom of tests/palette-app-wiring.test.js, but running the real code rather
// than matching it.
function runQuestionBranch({ paletteOpen, activeTag }) {
  const m = /if \(event\.key === '\?' && !event\.metaKey && !event\.ctrlKey\) \{([\s\S]*?)\n    \}/.exec(APP_JS);
  assert.ok(m, 'the `?` branch is still recognisable in app.js');
  const calls = [];
  const state = { palette: paletteOpen ? { open: true, query: '' } : null, shortcutSheetOpen: false };
  // W3 LIVE-QA (F-43 send-back): `_keyboardRender` is injected alongside
  // `render` because the branch must call the STAMPING helper — a bare
  // `render()` here is a repaint the TYPE-01 typing guard can swallow while
  // focus sits in the palette's own input, which is exactly how this feature
  // shipped inert. Both are provided so a regression to `render()` shows up as
  // a distinct recorded call rather than a ReferenceError.
  const fn = new Function('event', 'state', 'document', 'toggleShortcutSheet', 'render', '_keyboardRender', 'calls', `
    ${m[1]}
    return 'fellthrough';
  `);
  const event = {
    key: '?',
    metaKey: false,
    ctrlKey: false,
    preventDefault() { calls.push('preventDefault'); },
  };
  const outcome = fn(
    event,
    state,
    { activeElement: { tagName: activeTag } },
    (ctx) => { calls.push('toggleShortcutSheet'); ctx.shortcutSheetOpen = true; ctx.palette = null; },
    () => calls.push('render'),
    () => calls.push('keyboardRender'),
    calls,
  );
  return { calls, state, outcome };
}

test('F-43: `?` with the palette OPEN and focus in its query input opens the sheet and inserts no character', () => {
  const r = runQuestionBranch({ paletteOpen: true, activeTag: 'INPUT' });
  assert.ok(r.calls.includes('preventDefault'), 'the keypress is consumed — no literal "?" reaches the query box');
  assert.ok(r.calls.includes('toggleShortcutSheet'), 'the cheat-sheet opens');
  assert.equal(r.state.shortcutSheetOpen, true);
  assert.equal(r.state.palette, null, 'the single-open invariant hands the palette off to the sheet');
  assert.notEqual(r.outcome, 'fellthrough', 'the branch returns rather than falling through to the palette typing path');
  // W3 LIVE-QA send-back: the repaint must go through `_keyboardRender()`,
  // which stamps `_lastDispatchAt`. With a bare `render()` the state flipped
  // and the paint was DEFERRED by the typing guard — the sheet never appeared.
  assert.ok(r.calls.includes('keyboardRender'), 'the repaint stamps the dispatch clock');
  assert.ok(!r.calls.includes('render'), 'never a bare render() — that paint is deferrable');
});

test('F-43: `?` in an ORDINARY text field still types a literal character (the guard is narrowed, not removed)', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    const r = runQuestionBranch({ paletteOpen: false, activeTag: tag });
    assert.deepEqual(r.calls, [], `${tag}: the branch bails without consuming the key`);
    assert.equal(r.state.shortcutSheetOpen, false);
  }
});

test('F-43: `?` outside any field still opens the sheet', () => {
  const r = runQuestionBranch({ paletteOpen: false, activeTag: 'BODY' });
  assert.ok(r.calls.includes('preventDefault') && r.calls.includes('toggleShortcutSheet'));
  assert.ok(r.calls.includes('keyboardRender'), 'the same stamped repaint on the outside-a-field path');
});

test('F-43: the palette and sheet are registered as disjoint always-covering surfaces', () => {
  const MODALITY_JS = read('renderer', 'social', 'core', 'overlay-modality.js');
  assert.match(
    MODALITY_JS,
    // U-LC1 RE-FILM (a11y advisory): the panel widened from the pill to
    // `.pal-cluster`, the element that contains the pill AND the four glass
    // scope satellites that 96-glass.css's no-glass-on-glass law forces to sit
    // outside it. Registration only — the engine is untouched, and the sheet
    // still has no `.pal-cluster`, so the two controllers stay disjoint.
    /registerCoveringOverlay\(\{ selector: '\.pal-cluster', heading: '#sa-palette-search', covering: 'always' \}\)/,
    'the command palette gets the shared focus entry and trap without claiming the sheet',
  );
  assert.match(
    MODALITY_JS,
    /registerCoveringOverlay\(\{ selector: '\.sheet-dialog', heading: '#sheet-title', covering: 'always' \}\)/,
  );
});

test('F-43: the sheet\'s Escape branch is untouched and still sits after the palette gate', () => {
  const sheetEsc = APP_JS.indexOf("if (event.key === 'Escape' && state.shortcutSheetOpen)");
  const paletteGate = APP_JS.indexOf('if (state.palette && state.palette.open)');
  assert.ok(paletteGate > 0 && sheetEsc > paletteGate, 'ordering preserved');
});

// ───────────────────────────────────────────────────────────────────────────
// Dangling aria-controls — one pattern, three sites
// ───────────────────────────────────────────────────────────────────────────
function ariaFixture(targets) {
  const { El, root, doc } = makeDom();
  const made = {};
  for (const id of ['wsbtn', 'searchbtn', 'apbtn']) made[id] = root.appendChild(new El('button', { id, 'aria-expanded': 'false' }));
  for (const [id, attrs] of Object.entries(targets)) root.appendChild(new El('div', { id, ...attrs }));
  return { doc, made };
}

test('aria: aria-controls is ABSENT while #pal-listbox is absent, and appears the moment the palette mounts it', () => {
  const closed = ariaFixture({ wsmenu: { hidden: '' }, appearance: { hidden: '' } });
  MOD.syncAriaExpansion(closed.doc);
  assert.equal(closed.made.searchbtn.getAttribute('aria-controls'), null, 'no dangling reference while the palette is closed');
  assert.equal(closed.made.searchbtn.getAttribute('aria-expanded'), 'false');

  const open = ariaFixture({ wsmenu: { hidden: '' }, appearance: { hidden: '' }, 'pal-listbox': {} });
  MOD.syncAriaExpansion(open.doc);
  assert.equal(open.made.searchbtn.getAttribute('aria-controls'), 'pal-listbox');
  assert.equal(open.made.searchbtn.getAttribute('aria-expanded'), 'true', 'aria-expanded tracks the palette\'s real state');
});

test('aria: #wsmenu and #appearance are always-mounted, so aria-expanded tracks their `hidden` attribute in both directions', () => {
  const shut = ariaFixture({ wsmenu: { hidden: '' }, appearance: { hidden: '' } });
  MOD.syncAriaExpansion(shut.doc);
  assert.equal(shut.made.wsbtn.getAttribute('aria-expanded'), 'false');
  assert.equal(shut.made.apbtn.getAttribute('aria-expanded'), 'false');
  assert.equal(shut.made.wsbtn.getAttribute('aria-controls'), 'wsmenu');
  assert.equal(shut.made.apbtn.getAttribute('aria-controls'), 'appearance');

  const openn = ariaFixture({ wsmenu: {}, appearance: {} });
  MOD.syncAriaExpansion(openn.doc);
  assert.equal(openn.made.wsbtn.getAttribute('aria-expanded'), 'true');
  assert.equal(openn.made.apbtn.getAttribute('aria-expanded'), 'true');
});

test('aria: shell.js no longer emits the dangling aria-controls="pal-listbox", and keeps the two always-mounted ones', () => {
  const searchBtnTag = /<button id="searchbtn"[\s\S]*?>/.exec(SHELL_JS);
  assert.ok(searchBtnTag, '#searchbtn is still rendered');
  assert.ok(
    !/aria-controls/.test(searchBtnTag[0]),
    '#searchbtn must not name a transient node statically (the surviving mention is the explanatory comment)',
  );
  assert.match(SHELL_JS, /id="wsbtn"[\s\S]{0,200}aria-controls="wsmenu"/);
  assert.match(SHELL_JS, /<div id="wsmenu"[\s\S]{0,400}hidden>/, '#wsmenu is genuinely always-mounted');
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §1.7 "Toolbar", §5.1): the
  // toolbar's gear, palette (Appearance) and doc buttons are removed — theme
  // lives in the avatar menu's four-way control and the rest in Settings ›
  // General › Appearance — so the shell mounts no #apbtn / #appearance pair.
  // syncAriaExpansion still handles the pair when present (tests above).
  assert.doesNotMatch(SHELL_JS, /id="apbtn"/);
  assert.doesNotMatch(SHELL_JS, /<div id="appearance"/);
});

test('aria: syncAriaExpansion never throws in the no-DOM environment', () => {
  assert.doesNotThrow(() => MOD.syncAriaExpansion(null));
});
