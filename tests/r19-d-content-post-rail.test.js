'use strict';

// tests/r19-d-content-post-rail.test.js — 1.9 Plan D, Content Task 13a: the
// post page's post-list rail, kept as it is (owner rule 2026-09-27: one
// grid→post model, the rail always shown, never hidden by width, only by
// "Hide list"), with its pieces moved onto the kit: a post with no cover gets
// the kit cover tile, not the old platform-hue tile; the toggle is a quiet kit
// button that keeps aria-pressed; a row with no views and no likes says "no
// figures yet", never 0. The real Content page in the kit DOM double
// (helpers/content-select-harness.js) with the real handlers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHarness } = require('./helpers/content-select-harness');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const CSS = fs.readFileSync(path.join(SOCIAL, 'styles', '22-content-page.css'), 'utf8');

let h;
let NAV;
test.before(async () => {
  h = await createHarness();
  NAV = await import(url('screens', 'content', 'post-nav.js'));
});
test.after(() => h.dispose());

async function openPost(id = 2) {
  await h.reset();
  h.ctx.contentPostOpen = true;
  h.ctx.contentSel = id;
  h.paint();
}

// The page's groups in the grid's order, one of them changed (a lead upload
// with no figures, or a cover the media cache resolved).
function groupsWith(id, over = {}) {
  const groups = h.M.P.sortedGroups(h.ctx.contentFilters, h.ctx.contentUniverse, new Map());
  return groups.map((g) => {
    if (String(g.first.postId) !== String(id)) return g;
    const up = (p) => ({ ...p, ...over });
    return { ...g, first: up(g.first), lead: up(g.lead || g.first), uploads: g.uploads.map(up) };
  });
}

function mount(html) {
  const host = h.doc.getElementById('content-page');
  while (host.firstChild) host.removeChild(host.firstChild);
  for (const n of h.M.MN.nodesFromMarkup(html, h.doc)) host.appendChild(n);
  return host;
}

test('the post page always draws the post-list rail with the current post marked', async () => {
  await openPost(2);
  // (The kit DOM double's selector engine cannot match a curly apostrophe in
  // an attribute selector, so the name is read with getAttribute.)
  const rail = h.doc.querySelector('nav.ctnt-pm__rail');
  assert.ok(rail, 'the rail is drawn');
  assert.equal(rail.getAttribute('aria-label'), 'Posts in the grid’s order');
  assert.equal(rail.querySelector('[aria-current="true"]').dataset.pmRow, '2');
  assert.equal(rail.querySelectorAll('[data-action="pick"][data-pm-row]').length, 3, 'one row per post');
  assert.equal(h.doc.querySelector('.ctnt-pm.is-rail-hidden'), null);
  // Never hidden by width: the only rule that hides the rail is .is-rail-hidden.
  const hides = CSS.match(/[^{}]*\{[^}]*display:\s*none[^}]*\}/g) || [];
  for (const rule of hides.filter((r) => /ctnt-pm__rail/.test(r))) {
    assert.match(rule, /\.ctnt-pm\.is-rail-hidden \.ctnt-pm__rail/, `only Hide list hides the rail: ${rule.trim()}`);
  }
  assert.match(CSS, /\.ctnt-pm \{[^}]*grid-template-columns: 280px minmax\(0, 1fr\)/, '280 px');
  assert.match(CSS, /@container ctntpm \(max-width: 1200px\) \{\s*\.ctnt-pm \{ grid-template-columns: 232px minmax\(0, 1fr\); \}/, '232 px when narrow');
});

test('only Hide list removes it, and it says Show list after', async () => {
  await openPost(2);
  const toggle = () => h.doc.querySelector('[data-action="content-pm-rail-toggle"]');
  assert.equal(toggle().textContent.trim(), 'Hide list');
  assert.equal(toggle().getAttribute('aria-pressed'), 'true');
  assert.ok(toggle().classList.contains('kit-btn'), 'the toggle is a kit button');
  assert.ok(toggle().classList.contains('kit-btn--quiet'), 'quiet');
  await h.click(toggle());
  assert.ok(h.doc.querySelector('.ctnt-pm.is-rail-hidden'));
  assert.equal(toggle().textContent.trim(), 'Show list');
  assert.equal(toggle().getAttribute('aria-pressed'), 'false');
  await h.click(toggle());
  assert.equal(h.doc.querySelector('.ctnt-pm.is-rail-hidden'), null);
  assert.equal(toggle().textContent.trim(), 'Hide list');
});

test('a post with no cover gets the kit fallback tile, not the hue tile', async () => {
  await openPost(2);
  const root = mount(NAV.renderPostRail(groupsWith(1, { cover: null, pk: 'tiktok', bp: 'tiktok' }), null, { mediaCache: {} }));
  const tile = root.querySelector('[data-pm-row="1"] .ctnt-pm__tile');
  assert.ok(tile.querySelector('.kit-cover.kit-cover--none'), 'the kit cover tile');
  assert.equal(root.querySelector('.ctnt-pm__fb'), null, 'no hue tile');
  assert.doesNotMatch(CSS, /ctnt-pm__fb/, 'the hue tile rules are gone');
});

test('a resolved cover still draws the picture', async () => {
  await openPost(2);
  const g = groupsWith(1, {});
  const cover = 'https://cdn.example.test/c1.jpg';
  const one = g.map((x) => (String(x.first.postId) === '1' ? { ...x, covers: [cover], cover } : x));
  const root = mount(NAV.renderPostRail(one, null, { mediaCache: { [cover]: 'data:image/png;base64,AAAA' } }));
  const img = root.querySelector('[data-pm-row="1"] .ctnt-pm__tile img');
  assert.ok(img, 'the art is drawn');
  assert.equal(img.getAttribute('src'), 'data:image/png;base64,AAAA');
});

test('no views and no likes reads "no figures yet", never 0', async () => {
  await openPost(2);
  const root = mount(NAV.renderPostRail(groupsWith(1, { views: null, likes: null }), null, { mediaCache: {} }));
  const fig = root.querySelector('[data-pm-row="1"] .ctnt-pm__fig');
  assert.match(fig.textContent, /no figures yet/);
  assert.doesNotMatch(fig.textContent, /\b0\b/);
});

test('each rail row stays one button with a plain-text figure, and the rail is not a list-keys list', async () => {
  await openPost(2);
  const rail = h.doc.querySelector('nav.ctnt-pm__rail');
  assert.equal(rail.getAttribute('data-list-keys'), null, 'J and K already step posts on this page');
  for (const row of rail.querySelectorAll('[data-pm-row]')) {
    assert.equal(row.tagName.toLowerCase(), 'button');
    assert.equal(row.querySelector('button'), null, 'nothing pressable inside a row');
  }
});

test('the rail rules sit on the spacing and radius tokens', () => {
  const rules = CSS.match(/\.ctnt-pm__(?:rail|railhd|railtoggle|list|row|tile|body|who|logos|line)\b[^{]*\{[^}]*\}/g) || [];
  assert.ok(rules.length >= 8, 'the rail rules are found');
  for (const r of rules) {
    const body = r.slice(r.indexOf('{'));
    for (const m of body.matchAll(/(?:^|[;{\s])(padding|margin|gap|margin-right|border-radius)\s*:\s*([^;]+);/g)) {
      // A 1px hairline (the gap between the platform marks) is not a space.
      assert.doesNotMatch(m[2], /\b(?![01]px\b)\d+px\b/, `${r.slice(0, r.indexOf('{')).trim()} ${m[1]}: ${m[2]} is a token`);
    }
  }
});
