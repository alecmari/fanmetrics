'use strict';

// fix16 ipc-guard (break-it sweep roles-welcome-r1-2, -r1-6): the renderer
// layer for owner-data writes a reader cannot keep.
//   · content grouping (Merge / Split / Group with…) and "Link to <release>"
//     write post_group_overrides / post_release_links, which travel in the
//     edition: canRegroup(ctx) / canLinkRelease(ctx) are false on a reader, so
//     the controls are removed and the handlers stop;
//   · Pitch next "Log pitch" opened a log form with no usable Save on a reader:
//     the button is removed and the prefill handler does nothing.
// Before the fix every reader assertion below failed (button present /
// canRegroup true). Writer and no-ctx callers are unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const R = (rel) => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', rel)).href);

const WRITER = { collectRole: 'writer', editionRole: 'writer' };
const MEMBER_READER = { collectRole: 'reader' };
const EDITION_READER = { collectRole: 'writer', editionRole: 'reader' }; // admin, not the writer

function withApi(fn) {
  const prev = globalThis.window;
  globalThis.window = {
    api: { v2: {
      postGroups: { create() {}, split() {}, undo() {} },
      attribution: { link() {}, undo() {} },
    } },
  };
  return Promise.resolve().then(fn).finally(() => { globalThis.window = prev; });
}

test('canRegroup / canLinkRelease are false for a reader, true for a writer', () => withApi(async () => {
  const A = await R('adapters/content-adapter.js');
  assert.equal(A.canRegroup(WRITER), true);
  assert.equal(A.canRegroup(), true, 'no ctx: unchanged');
  assert.equal(A.canRegroup(MEMBER_READER), false);
  assert.equal(A.canRegroup(EDITION_READER), false);
  assert.equal(A.canLinkRelease(WRITER), true);
  assert.equal(A.canLinkRelease(MEMBER_READER), false);
  assert.equal(A.canLinkRelease(EDITION_READER), false);
}));

test('every content call site passes ctx to canRegroup / canLinkRelease', () => {
  const fs = require('fs');
  const dir = path.join(__dirname, '..', 'renderer', 'social', 'screens', 'content');
  for (const f of ['posts.js', 'post-page.js', 'handlers.js']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /\bcan(?:Regroup|LinkRelease)\(\)/, `${f} calls a gate without ctx`);
  }
});

const NEXT = {
  target: null,
  firstName: 'X',
  items: [{
    playlist: 'P', platformName: 'Daily Playlists', curator: 'C', reason: 'r', followers: 10, demoted: false,
    logDraft: { platformKey: 'dailyplaylists', playlistName: 'P', curatorName: 'C', trackTitleFree: 'T' },
  }],
};

test('Pitch next: "Log pitch" is removed for a reader and kept for a writer', async () => {
  const { renderPitchNext } = await R('screens/music/pitching/followups-view.js');
  assert.match(renderPitchNext(NEXT, WRITER), /data-action="pitching-log-prefill"/);
  assert.doesNotMatch(renderPitchNext(NEXT, MEMBER_READER), /pitching-log-prefill/);
  assert.doesNotMatch(renderPitchNext(NEXT, EDITION_READER), /pitching-log-prefill/);
  assert.match(renderPitchNext(NEXT, EDITION_READER), /ptc-row__song">P</, 'the ranking itself still shows');
});

test('Pitch next: the prefill handler does not open the log form on a reader', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'handlers.js'), 'utf8');
  const body = src.slice(src.indexOf("'pitching-log-prefill'"), src.indexOf("'pitching-log-prefill'") + 400);
  assert.match(body, /if \(ctx && !canWriteOwnerData\(ctx\)\) return;/);
  const view = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js'), 'utf8');
  assert.match(view, /renderPitchNext\(next, ctx\)/);
});
