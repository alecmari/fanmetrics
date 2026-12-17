'use strict';

// tests/r19-d-content-post-head.test.js — 1.9 Plan D, Content Task 13 (HIGH
// RISK: undo paths): the post page's header and actions. The More menu is the
// kit menu (K5) and a focus layer while open: Esc closes the menu only, and
// ⌘Z does nothing while it is open. Esc on the page goes back to the list,
// and stands down while another layer (Peek, a sheet) is on top. The caption
// is a quote; the cover is the kit cover tile; back and prev/next are kit
// buttons and J/K still step. Three changes get an Undo: "Not related" (kept
// on this Mac), Link to a release, and Pin to Today (both directions). Each
// restores the exact prior state; behind a menu, a modal or in a text field
// ⌘Z makes no call and keeps the entry; a refused undo is said once and
// spent; after an artist switch the entry is dropped unrun. A reader Mac sees
// no owner-data item.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHarness, ARTIST } = require('./helpers/content-select-harness');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;

const DEAD = 'That change can’t be undone any more. Nothing changed.';
const REL_KEY = 'content.releaseSuggest.notRelated.v1';
const PINS_KEY = 'today.pins.v1';

const store = new Map();
const LS = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};

let h;
let X; // extra modules
test.before(async () => {
  h = await createHarness();
  X = {
    PP: await import(url('screens', 'content', 'post-page.js')),
    DOORS: await import(url('screens', 'content', 'doors.js')),
    PINS: await import(url('adapters', 'pins-adapter.js')),
    PD: await import(url('screens', 'content', 'post-detail.js')),
  };
});
test.after(() => { X.DOORS._setPinDoorForTest(null); delete globalThis.localStorage; h.dispose(); });

const act = (name) => h.M.EV.getRegisteredAction(name, 'content');
// The page as drawn (the kit DOM double keeps no markup to read back).
const pageHtml = () => h.M.P.renderPostsWorkspace({ fs: h.ctx.contentFilters, vm: h.ctx.contentUniverse, ctx: h.ctx });
const menuHtml = () => { const m = /<div class="kit-menu[^"]*" id="content-post-more"[\s\S]*?<\/div>/.exec(pageHtml()); return m ? m[0] : ''; };

async function openPost(id = 2, opts = {}) {
  await h.reset(opts);
  globalThis.localStorage = LS;
  store.clear();
  X.DOORS._setPinDoorForTest(X.PINS);
  h.ctx.contentPostOpen = true;
  h.ctx.contentSel = id;
  h.paint();
  h.doc.body.focus();
}

const menuEl = () => h.doc.getElementById('content-post-more');
const moreBtn = () => h.doc.getElementById('content-pagebtn');
async function openMenu() {
  await h.click(moreBtn());
  assert.ok(menuEl(), 'the menu is open');
}

function attribution() {
  const calls = [];
  let n = 0;
  // Content WB fix wave (C-1): Link reads the live links before and after the
  // write, and the undo checks them again; the double keeps them (not recorded
  // in `calls`; tests/r19-d-content-link-over-live.test.js covers the reads).
  const live = new Map();
  h.doc.window.api.v2.attribution = {
    linkedPosts: async (a, rid) => ({ links: [...live.values()].filter((l) => l.releaseId === rid) }),
    link: async (a, p) => {
      calls.push(['link', a, p]); n += 1;
      live.set(`L${n}`, { id: `L${n}`, postId: p.postId, releaseId: p.releaseId, matchType: 'manual', marker: null, linkedAt: '2026-11-01T00:00:00.000Z' });
      return { ok: true, id: `L${n}` };
    },
    undo: async (a, id) => {
      calls.push(['unlink', a, id]);
      const r = h.answers.unlink ? h.answers.unlink(a, id) : { ok: true };
      if (r && r.ok) live.delete(id);
      return r;
    },
  };
  return calls;
}

// ── the menu, Esc and the keys ──────────────────────────────────────────────

test('the More menu is the kit menu: one id, its button says it is open and what it controls', async () => {
  await openPost();
  const btn = moreBtn();
  assert.equal(btn.getAttribute('aria-haspopup'), 'menu');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.getAttribute('aria-controls'), 'content-post-more');
  assert.equal(menuEl(), null, 'closed: not in the page');
  await openMenu();
  const m = menuEl();
  assert.equal(m.getAttribute('role'), 'menu');
  assert.ok(m.classList.contains('kit-menu'));
  assert.equal(m.getAttribute('aria-label'), 'More for this post');
  assert.equal(moreBtn().getAttribute('aria-expanded'), 'true');
  assert.ok(m.querySelectorAll('.kit-menu__item[role="menuitem"]').length >= 2);
  assert.equal(h.doc.activeElement && h.doc.activeElement.getAttribute('role'), 'menuitem', 'focus is in the menu');
});

test('Esc on the post page goes back to the list; with the menu open, Esc only closes the menu', async () => {
  await openPost();
  await openMenu();
  await h.key('Escape');
  assert.equal(h.ctx.contentPostOpen, true, 'still on the post page');
  assert.equal(menuEl(), null, 'the menu closed');
  assert.equal(h.doc.activeElement, moreBtn(), 'focus is back on More');
  await h.key('Escape');
  assert.equal(h.ctx.contentPostOpen, false, 'back to the list');
});

test('Esc with Peek or the X1 sheet open closes only that layer (the page stands down)', async () => {
  await openPost();
  for (const n of h.M.MN.nodesFromMarkup('<div id="t-sheet"><button type="button">x</button></div>', h.doc)) h.doc.body.appendChild(n);
  // A layer whose own owner keeps Escape (no onClose): the stack passes the
  // key on, and the page must not act under it.
  const id = h.M.FL.pushLayer({ root: '#t-sheet', modal: true });
  try {
    await h.key('Escape');
    assert.equal(h.ctx.contentPostOpen, true, 'the post page stays open under the layer');
  } finally {
    h.M.FL.popLayer(id, { restoreFocus: false });
    const s = h.doc.getElementById('t-sheet'); s.parentNode.removeChild(s);
  }
  h.M.PK.registerPeek('post', () => ({ title: 'Post', html: '<p>x</p>' }));
  assert.equal(h.M.PK.openPeek({ kind: 'post', id: '1', opener: null, ctx: h.ctx }), true);
  await h.key('Escape');
  assert.equal(h.M.PK.isPeekOpen(), false, 'Esc closed Peek');
  assert.equal(h.ctx.contentPostOpen, true, 'and only Peek');
});

test('Tab in the open menu closes it and leaves focus on More', async () => {
  await openPost();
  await openMenu();
  await h.key('Tab');
  assert.equal(menuEl(), null);
  assert.equal(h.doc.activeElement, moreBtn());
});

test('J and K still step to the next and previous post', async () => {
  await openPost(2);
  const next = h.doc.querySelector('.ctnt-pm__head [data-pm-dir="next"]');
  const prev = h.doc.querySelector('.ctnt-pm__head [data-pm-dir="prev"]');
  assert.ok(next && prev);
  assert.ok(next.classList.contains('kit-btn') && prev.classList.contains('kit-btn'), 'kit buttons');
  const want = Number(next.getAttribute('data-i'));
  await h.key('j');
  assert.equal(h.ctx.contentSel, want);
  const back = Number(h.doc.querySelector('.ctnt-pm__head [data-pm-dir="prev"]').getAttribute('data-i'));
  await h.key('k');
  assert.equal(h.ctx.contentSel, back);
  const b = h.doc.querySelector('.ctnt-pm__head [data-action="content-pm-back"]');
  assert.ok(b && b.classList.contains('kit-btn'), 'the back link is a kit button');
});

test('a reader sees no Group, Split or Undo grouping items', async () => {
  await openPost(2, { role: 'reader' });
  await openMenu();
  const html = menuHtml();
  assert.ok(html, 'the menu is drawn');
  assert.doesNotMatch(html, /content-groupwith-open|content-split|content-ungroup/);
  const labels = [...menuEl().querySelectorAll('[role="menuitem"]')].map((n) => n.textContent);
  assert.ok(labels.length >= 1);
  for (const l of labels) assert.match(l, /^Open on /);
});

// ── the header ──────────────────────────────────────────────────────────────

test('the caption is a quote; the cover is the kit cover tile', async () => {
  await openPost(2, { rows: [{ id: 1 }, { id: 2, caption: 'Tour starts Friday' }, { id: 3 }] });
  const html = pageHtml();
  assert.match(html, /<blockquote[^>]*>“Tour starts Friday”<\/blockquote>/);
  assert.match(html, /class="kit-cover kit-cover--lg/);
});

test('the engagement chip has no em dash and keeps its meaning', () => {
  const html = X.PD.postDetailHead({ caption: 'x', bp: 'instagram', pk: 'instagram', type: 'Video', views: null, likes: null, comments: null, d: null }, { posts: [] });
  assert.doesNotMatch(html, /—/);
  assert.match(html, /engagement rate not computable/i);
});

// ── ⌘Z gates on the post page ───────────────────────────────────────────────

test('⌘Z with the More menu open makes no call and keeps the entry', async () => {
  await openPost();
  let ran = 0;
  h.M.U.pushUndo({ label: 'x', undo: async () => { ran += 1; return true; } });
  await openMenu();
  assert.equal(await h.cmdZ(), false);
  assert.equal(ran, 0);
  assert.equal(h.M.U.canUndo(), true);
  await h.key('Escape');
  assert.equal(await h.cmdZ(), true);
  assert.equal(ran, 1);
});

// ── "Not related" (kept on this Mac) ────────────────────────────────────────

test('"Not related" then ⌘Z brings the suggestion back, exactly as stored before', async () => {
  await openPost();
  store.set(REL_KEY, JSON.stringify([`${ARTIST}|9|r9`]));
  const before = store.get(REL_KEY);
  await act('content-rel-no')({ dataset: { key: '2', releaseId: 'r1' } }, h.ctx, 'click');
  assert.equal(h.M.A.releaseDismissed(ARTIST, '2', 'r1'), true);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'success');
  assert.equal(h.M.U.canUndo(), true, 'an Undo entry');
  assert.equal(await h.cmdZ(), true);
  assert.equal(h.M.A.releaseDismissed(ARTIST, '2', 'r1'), false, 'the suggestion shows again');
  assert.equal(store.get(REL_KEY), before, 'the stored list is what it was');
});

test('"Not related" already said: no undo entry is pushed (it could not restore anything)', async () => {
  await openPost();
  store.set(REL_KEY, JSON.stringify([`${ARTIST}|2|r1`]));
  await act('content-rel-no')({ dataset: { key: '2', releaseId: 'r1' } }, h.ctx, 'click');
  assert.equal(h.M.U.canUndo(), false);
});

test('"Not related": ⌘Z in a text field or behind a modal keeps the entry; after an artist switch it is dropped unrun', async () => {
  await openPost();
  await act('content-rel-no')({ dataset: { key: '2', releaseId: 'r1' } }, h.ctx, 'click');
  for (const n of h.M.MN.nodesFromMarkup('<input type="text" id="t-field">', h.doc)) h.doc.getElementById('content-page').appendChild(n);
  h.doc.getElementById('t-field').focus();
  assert.equal(await h.cmdZ(), false);
  h.doc.body.focus();
  for (const n of h.M.MN.nodesFromMarkup('<div role="dialog" aria-modal="true" id="t-dialog"></div>', h.doc)) h.doc.body.appendChild(n);
  assert.equal(await h.cmdZ(), false);
  const d = h.doc.getElementById('t-dialog'); d.parentNode.removeChild(d);
  assert.equal(h.M.A.releaseDismissed(ARTIST, '2', 'r1'), true, 'nothing ran');
  assert.equal(h.M.U.canUndo(), true);
  h.toasts.length = 0;
  h.ctx.activeArtistId = 'artist-2';
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.toasts.map((t) => t.text), [DEAD]);
  assert.equal(h.M.A.releaseDismissed(ARTIST, '2', 'r1'), true, 'the other artist’s answer is untouched');
  assert.equal(await h.cmdZ(), false, 'spent');
});

test('"Not related": a refused undo is said once and spent', async () => {
  await openPost();
  await act('content-rel-no')({ dataset: { key: '2', releaseId: 'r1' } }, h.ctx, 'click');
  store.set(REL_KEY, JSON.stringify([])); // cleared elsewhere meanwhile
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'error');
  assert.equal(await h.cmdZ(), false, 'spent');
  assert.equal(h.toasts.length, 1, 'said once');
});

// ── Link to a release ───────────────────────────────────────────────────────

test('link to release then ⌘Z unlinks exactly the links it made', async () => {
  await openPost();
  const calls = attribution();
  await act('content-rel-link')({ dataset: { ids: '2', releaseId: 'r1', title: 'Night Swim' } }, h.ctx, 'click');
  assert.deepEqual(calls, [['link', ARTIST, { postId: 2, releaseId: 'r1' }]]);
  assert.equal(h.toasts.at(-1).kind, 'success');
  assert.equal(h.M.U.canUndo(), true, 'an Undo entry');
  calls.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(calls, [['unlink', ARTIST, 'L1']], 'unlinkRelease called once with that link');
  assert.equal(h.M.U.canUndo(), false);
});

test('link: ⌘Z behind the menu makes no call; after an artist switch it is dropped unrun', async () => {
  await openPost();
  const calls = attribution();
  await act('content-rel-link')({ dataset: { ids: '2', releaseId: 'r1', title: 'Night Swim' } }, h.ctx, 'click');
  calls.length = 0;
  await openMenu();
  assert.equal(await h.cmdZ(), false);
  assert.deepEqual(calls, []);
  await h.key('Escape');
  h.ctx.activeArtistId = 'artist-2';
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(calls, [], 'never unlinks for another artist');
  assert.deepEqual(h.toasts.map((t) => t.text), [DEAD]);
});

test('link: a refused unlink is said once, never as undone, and spent', async () => {
  await openPost();
  const calls = attribution();
  await act('content-rel-link')({ dataset: { ids: '2', releaseId: 'r1', title: 'Night Swim' } }, h.ctx, 'click');
  h.answers.unlink = () => ({ error: 'no' });
  h.toasts.length = 0;
  calls.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'error');
  assert.doesNotMatch(h.toasts[0].text, /undone\./i);
  assert.equal(await h.cmdZ(), false);
});

test('a reader is offered no link and no undo for one', async () => {
  await openPost(2, { role: 'reader' });
  const calls = attribution();
  await act('content-rel-link')({ dataset: { ids: '2', releaseId: 'r1', title: 'Night Swim' } }, h.ctx, 'click');
  assert.deepEqual(calls, []);
  assert.equal(h.M.U.canUndo(), false);
});

// ── Pin to Today (both directions) ──────────────────────────────────────────

const pinBtn = () => h.doc.querySelector('[data-action="content-pin-today"]');
const storedPins = () => JSON.parse(store.get(PINS_KEY) || '{"v":1,"pins":[]}').pins;
const noId = (p) => { const { id, ...rest } = p; return rest; };

test('pin to Today then ⌘Z unpins; unpin then ⌘Z pins again, as it was', async () => {
  await openPost();
  await h.click(pinBtn());
  assert.equal(storedPins().length, 1);
  assert.equal(pinBtn().getAttribute('aria-pressed'), 'true');
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(storedPins(), [], 'unpinned');
  assert.equal(pinBtn().getAttribute('aria-pressed'), 'false');

  await h.click(pinBtn());
  const was = storedPins()[0];
  h.toasts.length = 0;
  await h.click(pinBtn());
  assert.deepEqual(storedPins(), []);
  assert.equal(h.toasts.at(-1).text, 'Removed from Today.');
  assert.equal(h.M.U.canUndo(), true, 'an Undo entry');
  assert.equal(await h.cmdZ(), true);
  const now = storedPins();
  assert.equal(now.length, 1);
  assert.deepEqual(noId(now[0]), noId(was), 'the same pin: label, place, time');
  assert.equal(pinBtn().getAttribute('aria-pressed'), 'true');
});

test('pin: a reader Mac may pin and undo (stored only on this Mac)', async () => {
  await openPost(2, { role: 'reader' });
  await h.click(pinBtn());
  assert.equal(storedPins().length, 1);
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(storedPins(), []);
});

test('pin: after an artist switch the entry is dropped unrun; a refused undo is said once', async () => {
  await openPost();
  await h.click(pinBtn());
  h.ctx.activeArtistId = 'artist-2';
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.toasts.map((t) => t.text), [DEAD]);
  assert.equal(storedPins().length, 1, 'the pin stays');
  h.ctx.activeArtistId = ARTIST;
  // Unpin, then the post is pinned again elsewhere before ⌘Z: refused, once.
  h.paint();
  await h.click(pinBtn());
  X.PINS.addPin({ accountId: ARTIST, kind: 'post', ref: '2', label: 'again', route: 'content', section: null });
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'error');
  assert.equal(storedPins().length, 1, 'no second pin');
  assert.equal(await h.cmdZ(), false, 'spent');
});

// ── Content WB fix wave (review M-1): the "exact restore" guards with a full store ──

test('unpin then ⌘Z with Today full (200 pins): refused once, no pin dropped, no pin added', async () => {
  await openPost();
  await h.click(pinBtn());
  await h.click(pinBtn()); // unpinned: an Undo that would pin it again
  assert.equal(h.M.U.canUndo(), true);
  for (let i = 0; i < 200; i += 1) {
    X.PINS.addPin({ accountId: ARTIST, kind: 'post', ref: `other-${i}`, label: `p${i}`, route: 'content', section: null }, { now: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() });
  }
  const full = storedPins().map((p) => p.id).sort();
  assert.equal(full.length, 200);
  h.toasts.length = 0;
  assert.equal(await h.cmdZ(), true);
  assert.deepEqual(h.toasts.map((t) => t.text), ['Today has no room for this pin. Nothing changed.']);
  assert.deepEqual(storedPins().map((p) => p.id).sort(), full, 'every pin as it was');
});

test('"Not related" with the answers list full (500): stored, but no Undo is offered', async () => {
  await openPost();
  const full = Array.from({ length: 500 }, (_, i) => `${ARTIST}|old-${i}|r9`);
  store.set(REL_KEY, JSON.stringify(full));
  h.toasts.length = 0;
  await act('content-rel-no')({ dataset: { key: '2', releaseId: 'r1' } }, h.ctx, 'click');
  assert.equal(h.M.A.releaseDismissed(ARTIST, '2', 'r1'), true, 'the answer is kept');
  assert.equal(h.M.U.canUndo(), false, 'no Undo: the oldest answer was dropped to make room');
});
