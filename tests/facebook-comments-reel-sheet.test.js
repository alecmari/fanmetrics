'use strict';

// Regression proof for the Reels-surface comment path (live gate 2026-07-05).
//
// Live evidence (scratchpad EVIDENCE-fb-comments.md): every stored
// /PageName/videos/<id> permalink redirects to facebook.com/reel/<id> — the
// mcomponent (FB Lite web) surface, where:
//   1. comments only exist behind a div[role=button][aria-label="Comment, N
//      comments"] opener (the old whole-string-anchored expander patterns
//      never matched it);
//   2. once the sheet opens, each comment's text node carries an aria-label
//      ending "…interact with this comment", and the author is the sibling
//      TextArea in the same MContainer;
//   3. the first [aria-label="Comments" i] match is the sheet's EMPTY h1
//      title — anchoring extraction there returned 0 forever.
//
// These tests cover: the opener patterns, reel-surface detection, the
// sheet-markup extraction strategy (fixture built from the captured live
// sheet structure), the root-anchor fall-through fix, and the sheet-mode
// _fetchCommentsForPost flow (in-sheet scroll instead of load-more).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Stub facebook-browser before requiring facebook-comments (keeps Playwright
// out of the test process — same pattern as facebook-comments-handle.test.js).
const stubPath = path.resolve(__dirname, '..', 'electron', 'facebook-browser.js');
require.cache[stubPath] = {
  id: stubPath,
  filename: stubPath,
  loaded: true,
  exports: { createContext: async () => { throw new Error('__TEST_STUB__'); } },
};

const { __test } = require('../src/scrapers/facebook-comments');

// ── Opener patterns: permissive substring matching, live labels ─────────────

function openerMatches(label) {
  const { patterns, exclusions } = __test.REEL_COMMENT_OPENER;
  if (exclusions.some((p) => p.test(label))) return false;
  return patterns.some((p) => p.test(label));
}

test('opener matches the live reel comment-button labels', () => {
  // All four captured live on the reel surface (fb-comments-dom-evidence.json)
  assert.ok(openerMatches('Comment, 3 comments'));
  assert.ok(openerMatches('Comment, 2 comments'));
  assert.ok(openerMatches('Comment, 4 thousand comments'));
  assert.ok(openerMatches('Comment, 16 thousand comments'));
});

test('opener tolerates count-phrase variants (substring, not whole-string)', () => {
  assert.ok(openerMatches('Like and comment. 1.2K comments so far'));
  assert.ok(openerMatches('12 comentarios'));
  assert.ok(openerMatches('3 commentaires'));
  assert.ok(openerMatches('5 Kommentare'));
});

test('opener never clicks non-opener comment controls', () => {
  assert.equal(openerMatches('Post a comment'), false);
  assert.equal(openerMatches('Write a comment…'), false);
  assert.equal(openerMatches('Comment menu, double tap and hold to open'), false);
  assert.equal(openerMatches('Nice one!, Double tap and hold to interact with this comment'), false);
  assert.equal(openerMatches('Like, 24 reactions'), false);
});

// ── Reel-surface detection ───────────────────────────────────────────────────

test('detect: reel URL is enough — no DOM probe needed', async () => {
  let probed = false;
  const page = {
    url: () => 'https://www.facebook.com/reel/1522096259160632/?in_reels_tab_context=TRUE',
    evaluate: async () => { probed = true; return false; },
  };
  assert.equal(await __test._detectReelSurface(page), true);
  assert.equal(probed, false, 'must not evaluate when the URL already says reel');
});

test('detect: non-reel URL falls back to the MScreen DOM probe', async () => {
  const page = {
    url: () => 'https://www.facebook.com/artist/posts/123',
    evaluate: async (_fn, args) => {
      assert.equal(args, __test.REEL_SURFACE_PROBE);
      return true; // DOM says mcomponent surface
    },
  };
  assert.equal(await __test._detectReelSurface(page), true);
});

test('detect: pages without url() (legacy stubs) take the classic path', async () => {
  const page = { evaluate: async () => { throw new Error('must not be called'); } };
  assert.equal(await __test._detectReelSurface(page), false);
});

// ── Sheet-markup extraction (fixture from the captured live sheet) ──────────
//
// Minimal fake-DOM shaped exactly like the captured comment container
// (fb-comments-sheet-structure.json):
//   MContainer
//     ├─ TextArea[aria-hidden] → "Linda Signer"          (author row)
//     └─ TextArea[role=button][aria-label="<text>, Double tap and hold to
//         interact with this comment"]                    (comment row)

function fakeEl({ attrs = {}, text = '' } = {}) {
  return {
    _attrs: attrs,
    textContent: text,
    children: [],
    childElementCount: 0,
    previousElementSibling: null,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    closest() { return null; },
    contains() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

function makeSheetComment({ author, text, ariaText }) {
  const container = fakeEl({ attrs: { 'data-mcomponent': 'MContainer' } });
  const authorEl = fakeEl({
    attrs: { 'data-mcomponent': 'TextArea', 'aria-hidden': 'true' },
    text: author,
  });
  const commentEl = fakeEl({
    attrs: {
      'data-mcomponent': 'TextArea',
      role: 'button',
      'aria-label': ariaText !== undefined ? ariaText : `${text}, Double tap and hold to interact with this comment`,
    },
    text,
  });
  commentEl.closest = (sel) => (sel === '[data-mcomponent="MContainer"]' ? container : null);
  commentEl.previousElementSibling = authorEl;
  container.querySelectorAll = (sel) =>
    (sel === '[data-mcomponent="TextArea"]' ? [authorEl, commentEl] : []);
  return { container, authorEl, commentEl };
}

/** Install a fake global document, run _extractCommentsOnce, restore. */
async function extractWith(docStub) {
  const page = { evaluate: async (fn) => fn() };
  const hadDoc = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const prevDoc = globalThis.document;
  globalThis.document = docStub;
  try {
    return await __test._extractCommentsOnce(page);
  } finally {
    if (hadDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
  }
}

test('sheet strategy: extracts author + text from the captured markup shape', async () => {
  const c1 = makeSheetComment({ author: 'Linda Signer', text: 'Will it be online too?' });
  const c2 = makeSheetComment({ author: 'Catherine Bolton', text: 'Really fun show. 🥳🥳🥳' });
  // Non-comment aria nodes that must be ignored:
  const header = fakeEl({ attrs: { 'aria-label': 'Comments' }, text: 'Comments' });
  const menu = fakeEl({ attrs: { 'aria-label': 'Comment menu, double tap and hold to open', role: 'button' } });
  const opener = fakeEl({ attrs: { 'aria-label': 'Comment, 3 comments', role: 'button' }, text: '3' });

  const doc = {
    querySelectorAll: (sel) =>
      (sel === '[aria-label]' ? [header, menu, opener, c1.commentEl, c2.commentEl] : []),
    querySelector: () => null,
  };

  const { comments, root } = await extractWith(doc);
  assert.equal(root, 'mcomponent-sheet');
  assert.equal(comments.length, 2);
  assert.deepEqual(
    comments.map((c) => [c.user, c.text]),
    [
      ['Linda Signer', 'Will it be online too?'],
      ['Catherine Bolton', 'Really fun show. 🥳🥳🥳'],
    ]
  );
});

test('sheet strategy: suffix match is tolerant (no comma, no "double", trailing period)', async () => {
  const variant = makeSheetComment({
    author: 'Ana Reyes',
    text: 'brilliant track',
    ariaText: 'brilliant track tap and hold to interact with this comment.',
  });
  const doc = {
    querySelectorAll: (sel) => (sel === '[aria-label]' ? [variant.commentEl] : []),
    querySelector: () => null,
  };
  const { comments, root } = await extractWith(doc);
  assert.equal(root, 'mcomponent-sheet');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].user, 'Ana Reyes');
  assert.equal(comments[0].text, 'brilliant track');
});

test('sheet strategy: author-less sheet nodes are dropped, never fabricated', async () => {
  const orphan = makeSheetComment({ author: '', text: 'ghost comment' });
  orphan.commentEl.previousElementSibling = null;
  const doc = {
    querySelectorAll: (sel) => (sel === '[aria-label]' ? [orphan.commentEl] : []),
    querySelector: () => null,
  };
  const { comments, root } = await extractWith(doc);
  assert.equal(root, 'mcomponent-sheet');
  assert.deepEqual(comments, []);
});

// ── Root-anchor fall-through fix ─────────────────────────────────────────────

function makeArticleComment({ author, text }) {
  const article = fakeEl({ attrs: { role: 'article' } });
  const dirAuto = fakeEl({ attrs: { dir: 'auto' }, text });
  dirAuto.closest = (sel) => (sel === '[role="article"]' ? article : null);
  const link = fakeEl({ attrs: { role: 'link', href: '/profile' }, text: author });
  article.querySelectorAll = (sel) => {
    if (sel === 'div[dir="auto"]') return [dirAuto];
    return [];
  };
  article.querySelector = (sel) => (sel.includes('a[role="link"]') ? link : null);
  return article;
}

test('empty Comments header no longer swallows extraction — falls through to the anchor with comment children', async () => {
  // Anchor 1: the sheet's empty h1 title (no comment-shaped descendants).
  const emptyHeader = fakeEl({ attrs: { 'aria-label': 'Comments' }, text: 'Comments' });
  // Anchor 2: a real comments region containing a role=article comment.
  const article = makeArticleComment({ author: 'Jane Doe', text: 'Great song, on repeat all week!' });
  const region = fakeEl({ attrs: { 'aria-label': 'Comments' } });
  region.querySelector = (sel) => (sel.includes('[role="article"]') ? article : null);
  region.querySelectorAll = (sel) => (sel === '[role="article"]' ? [article] : []);

  const doc = {
    querySelectorAll: (sel) => {
      if (sel === '[aria-label]') return []; // no sheet nodes → legacy path
      if (sel.includes('aria-label="Comments"')) return [emptyHeader, region];
      return [];
    },
    querySelector: () => null,
  };

  const { comments, root } = await extractWith(doc);
  assert.equal(root, 'aria-comments-region', 'must anchor to the SECOND candidate, not the empty header');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].user, 'Jane Doe');
  assert.equal(comments[0].text, 'Great song, on repeat all week!');
});

test('when every Comments anchor is empty, extraction falls back to the document root', async () => {
  const emptyHeader = fakeEl({ attrs: { 'aria-label': 'Comments' }, text: 'Comments' });
  const doc = {
    querySelectorAll: (sel) => {
      if (sel.includes('aria-label="Comments"')) return [emptyHeader];
      return [];
    },
    querySelector: () => null,
  };
  const { comments, root } = await extractWith(doc);
  assert.equal(root, 'document', 'must not stop at the childless header');
  assert.deepEqual(comments, []);
});

// ── Sheet-mode _fetchCommentsForPost flow ────────────────────────────────────
//
// Fake Playwright page WITH url() (reel redirect). Evaluate calls are
// dispatched on argument identity, same technique as the legacy stub tests.

function makeReelFakePage({ extractionQueue, openerLabel = 'Comment, 3 comments', waitCounts = [1], filterOpens = false }) {
  const calls = { opener: 0, wait: 0, scrollSheet: 0, loadMore: 0, expand: 0, filterOpen: 0, filterPick: 0, extraction: 0, overlay: 0 };
  const queue = [...extractionQueue];
  const waits = [...waitCounts];
  let last = { comments: [], root: 'document' };

  const page = {
    calls,
    url: () => 'https://www.facebook.com/reel/1522096259160632/?in_reels_tab_context=TRUE',
    goto: async () => {},
    evaluate: async (_fn, args) => {
      if (args === __test.REEL_COMMENT_OPENER) { calls.opener++; return openerLabel; }
      if (args === __test.SHEET_WAIT_PROBE) { calls.wait++; return waits.length > 1 ? waits.shift() : waits[0]; }
      if (args === __test.SHEET_SCROLL_ARGS) { calls.scrollSheet++; return true; }
      if (args === __test.SHEET_FILTER_OPEN_ARGS) { calls.filterOpen++; return filterOpens; }
      if (args === __test.SHEET_FILTER_PICK_ARGS) { calls.filterPick++; return false; }
      if (args === __test.REEL_SURFACE_PROBE) { return true; }
      if (args === __test.LOAD_MORE_COMMENT_PATTERNS) { calls.loadMore++; return false; }
      if (args === __test.COMMENTS_EXPANDER_PATTERNS) { calls.expand++; return false; }
      // No-arg evaluates: overlay strip first, then extraction passes.
      if (calls.overlay === 0) { calls.overlay++; return undefined; }
      calls.extraction++;
      if (queue.length > 0) last = queue.shift();
      return last;
    },
  };
  return page;
}

const FAST = { initialWaitMs: 0, scrollDelayMs: 0, sheetWaitMs: 0, sheetPollMs: 0, filterWaitMs: 0 };
const REEL_POST_URL = 'https://www.facebook.com/DeliaMarshMusic/videos/1522096259160632';

test('reel flow: opens the sheet, extracts sheet comments, scrolls IN-SHEET (never load-more/expander)', async () => {
  const sheetComments = [
    { user: 'Linda Signer', text: 'Will it be online too?', likes: 0, date: '' },
  ];
  const page = makeReelFakePage({
    extractionQueue: [
      { comments: sheetComments, root: 'mcomponent-sheet' },
      { comments: sheetComments, root: 'mcomponent-sheet' }, // no growth → stop
    ],
  });

  const result = await __test._fetchCommentsForPost(page, REEL_POST_URL, null, FAST);

  assert.equal(result.length, 1);
  assert.equal(result[0].user, 'Linda Signer');
  assert.equal(result[0].text, 'Will it be online too?');
  assert.ok(page.calls.opener >= 1, 'comment-sheet opener must be clicked');
  assert.ok(page.calls.wait >= 1, 'must wait patiently for sheet content');
  assert.equal(page.calls.loadMore, 0, 'load-more buttons do not exist on the sheet');
  assert.equal(page.calls.expand, 0, 'window-scroll expander must not run in sheet mode');

  // Ids stay post-scoped and content-derived (DEEP-007/ST-12 invariant).
  const h = __test._postHash(REEL_POST_URL);
  assert.equal(result[0].id, __test._deriveCommentId(h, 'Linda Signer', 'Will it be online too?'));
});

test('reel flow: sheet that renders 0 nodes gets in-sheet scroll retries, then gives up empty (no fabrication)', async () => {
  const page = makeReelFakePage({
    extractionQueue: [{ comments: [], root: 'document' }],
    waitCounts: [0],
  });

  const result = await __test._fetchCommentsForPost(page, REEL_POST_URL, null, FAST);

  assert.deepEqual(result, [], 'no comments fabricated');
  assert.ok(page.calls.scrollSheet >= 1, 'in-sheet scroll must be attempted while empty');
  assert.equal(
    page.calls.extraction,
    1 + __test.EMPTY_EXTRACTION_MAX_ATTEMPTS,
    'retry budget still bounds the loop in sheet mode'
  );
  assert.equal(page.calls.loadMore, 0);
});

test('reel flow: filter switch is attempted best-effort and its failure never breaks extraction', async () => {
  const sheetComments = [{ user: 'Catherine Bolton', text: 'Really fun show. 🥳🥳🥳', likes: 0, date: '' }];
  const page = makeReelFakePage({
    extractionQueue: [
      { comments: sheetComments, root: 'mcomponent-sheet' },
      { comments: sheetComments, root: 'mcomponent-sheet' },
    ],
    filterOpens: true, // menu opens, but "All comments" is never found
  });

  const result = await __test._fetchCommentsForPost(page, REEL_POST_URL, null, FAST);
  assert.equal(result.length, 1);
  assert.ok(page.calls.filterOpen >= 1, 'filter switch must be attempted');
  assert.ok(page.calls.filterPick >= 1);
});

test('non-reel pages with url() keep the classic path untouched', async () => {
  const classic = [{ user: 'Bo', text: 'first!', likes: 0, date: '' }];
  const calls = { reelProbe: 0, opener: 0, loadMore: 0, overlay: 0, extraction: 0 };
  const queue = [
    { comments: classic, root: 'aria-comments-region' },
    { comments: classic, root: 'aria-comments-region' },
  ];
  let last = queue[queue.length - 1];
  const page = {
    url: () => 'https://www.facebook.com/artist/posts/pfbidTESTPOST',
    goto: async () => {},
    evaluate: async (_fn, args) => {
      if (args === __test.REEL_SURFACE_PROBE) { calls.reelProbe++; return false; } // classic surface
      if (args === __test.REEL_COMMENT_OPENER) { calls.opener++; return null; }
      if (args === __test.LOAD_MORE_COMMENT_PATTERNS) { calls.loadMore++; return false; }
      if (args === __test.COMMENTS_EXPANDER_PATTERNS) { return false; }
      if (calls.overlay === 0) { calls.overlay++; return undefined; }
      calls.extraction++;
      if (queue.length > 0) last = queue.shift();
      return last;
    },
  };

  const result = await __test._fetchCommentsForPost(page, 'https://www.facebook.com/artist/posts/pfbidTESTPOST', null, FAST);
  assert.equal(result.length, 1);
  assert.equal(result[0].user, 'Bo');
  assert.equal(calls.reelProbe, 1, 'DOM probe runs once for non-reel URLs');
  assert.equal(calls.opener, 0, 'sheet opener must not fire on the classic surface');
});
