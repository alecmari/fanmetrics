'use strict';

// optimize-16 w0-11 — honest artist removal (renderer + IPC wiring).
//
// Before: the confirmation read "Active account data will be deleted from the
// JSON store. The V2 archived history is preserved and the account ID is
// tombstoned." — false: the purge permanently deleted posts, readings,
// releases and personas and removed the data folder, with no backup.
// And the per-account "Remove" in the artist window only stopped tracking
// (history kept), while Settings › Personas › Remove deleted the history —
// with nothing telling them apart.
//
// Pinned here: the confirmation shows the real dry-run counts (Elias Thorne's
// clone numbers), says plainly it's permanent, offers the (whole-workspace)
// export first, never shows a null count as 0; the registered handler loads
// the counts through window.api.accounts.removalPreview; the per-account
// button says it keeps history; the new IPC channel is mirrored end to end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const modalUrl = pathToFileURL(path.join(ROOT, 'renderer/social/overlays/artist-modal.js')).href;

// Elias Thorne, from the read-only clone's dry run (2026-09-25).
const MAX_PREVIEW = {
  ok: true, accountId: 'a622', name: 'Elias Thorne', counted: true, dataFolder: true, permanent: true,
  summary: { posts: 1282, dailyReadings: 2307, releases: 18, notes: 0, goals: 1, comments: 14714, savedQuestions: 0, pitchRows: 462, platforms: 12 },
  span: { firstCapture: '2024-01-01', lastCapture: '2026-09-21' },
};

function drawer(extra = {}) {
  return {
    mode: 'edit', accountId: 'a622', existing: { id: 'a622', name: 'Elias Thorne' },
    draft: { name: 'Elias Thorne', platforms: {} }, busy: false, error: null,
    confirmRemove: true, sessionState: {}, ...extra,
  };
}

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// 2026-09-25 optimize-16 (w0-11 audit): findings/health rows outlive removal by design, so the copy no longer claims 'no copy is kept'.
test('describeRemoval: real counts, permanent, no fabricated zeros', async () => {
  const { describeRemoval } = await import(modalUrl);
  const ready = describeRemoval({ status: 'ready', accountId: 'a622', data: MAX_PREVIEW });
  assert.equal(ready.counts, 'This permanently deletes 1,282 posts, 2,307 daily readings, 18 releases, 0 notes, 1 goal on this Mac.');
  assert.match(ready.extra, /14,714 comments, 462 pitch records/);
  assert.match(ready.extra, /data folder/);
  // 2026-09-25 optimize-16 w0b (u06 format kernel): the year prints only when it is not the current year.
  assert.match(ready.span, /^Their daily readings run from Jan 1, 2024 to Sep 21(, 2026)?\.$/);
  assert.match(ready.permanent, /can’t be undone\. Insight history \(past alerts\) is kept/);

  // A null count (couldn't count) is left out — never rendered as "0".
  const partial = describeRemoval({ status: 'ready', accountId: 'a622', data: { ...MAX_PREVIEW, summary: { ...MAX_PREVIEW.summary, notes: null, goals: null } } });
  assert.doesNotMatch(partial.counts, /notes|goal/);
  assert.match(partial.counts, /1,282 posts/);

  const failed = describeRemoval({ status: 'error', accountId: 'a622' });
  assert.match(failed.counts, /Couldn’t count/);
  assert.doesNotMatch(failed.counts, /\b0\b/);
  assert.match(failed.counts, /If the deletion can’t finish, nothing is removed/);

  const uncounted = describeRemoval({ status: 'ready', accountId: 'a622', data: { ...MAX_PREVIEW, counted: false, summary: null } });
  assert.equal(uncounted.status, 'error');

  const loading = describeRemoval({ status: 'loading', accountId: 'a622' });
  assert.match(loading.counts, /Counting/);

  const noSpan = describeRemoval({ status: 'ready', accountId: 'a622', data: { ...MAX_PREVIEW, span: null } });
  assert.equal(noSpan.span, '', 'no readings → no date line (never a fabricated date)');
});

// 2026-09-25 optimize-16 w1e: the artist modal became the Accounts & history sheet (§5.10). The
// removal is now an alert over the sheet: every dependent count, "Export Elias first…", "can’t be
// undone", and Remove stays disabled until the artist's name is typed. The per-account remove moved
// into the row ⋯ menu ("Stop tracking (keep history)" / "Delete this account’s history (counts)…").
test('confirmation markup: the false "history is preserved" copy is gone; permanent + export-first + real counts', async () => {
  const { renderArtistModal } = await import(modalUrl);
  const html = renderArtistModal(drawer({ removalPreview: { status: 'ready', accountId: 'a622', data: MAX_PREVIEW } }));
  const t = text(html);
  assert.doesNotMatch(t, /archived history is preserved/i);
  assert.doesNotMatch(t, /JSON store/);
  assert.match(t, /Remove Elias Thorne from this Mac\?/);
  for (const c of ['2,307 daily readings', '1,282 post records', '14,714 comments', '18 releases', '462 pitches', '1 goal']) {
    assert.ok(t.includes(c), `lists ${c}`);
  }
  assert.doesNotMatch(t, /\b0 notes\b/, 'zero counts stay out of the short list');
  assert.match(t, /can’t be undone/);
  assert.match(html, /data-action="artist-drawer-export-first"/);
  assert.match(t, /Export Elias first…/);
  assert.match(t, /whole workspace \(every artist\)/, 'export is honest that it is not single-artist');
  assert.match(html, /data-action="artist-drawer-remove-confirm"[^>]*disabled[^>]*>\s*Remove Elias Thorne/, 'Remove waits for the typed name');
  const typed = renderArtistModal(drawer({ removeTyped: 'elias thorne', removalPreview: { status: 'ready', accountId: 'a622', data: MAX_PREVIEW } }));
  assert.doesNotMatch(typed.match(/<button[^>]*artist-drawer-remove-confirm[^>]*>/)[0], /disabled/);

  // A preview for a DIFFERENT artist is never shown against this one.
  const stale = text(renderArtistModal(drawer({ removalPreview: { status: 'ready', accountId: 'other', data: MAX_PREVIEW } })));
  assert.doesNotMatch(stale, /1,282 post/);
  assert.match(stale, /Counting/);

  // Before confirming: the footer opener says what it leads to.
  const closed = text(renderArtistModal(drawer({ confirmRemove: false })));
  assert.match(closed, /Remove Elias Thorne…/);
});

test('the per-account verbs in the sheet: stop tracking keeps history; deleting history is a separate, counted choice', async () => {
  const { renderArtistModal } = await import(modalUrl);
  const history = { status: 'ready', data: { ok: true, accountId: 'a622', name: 'Elias Thorne', history: null, personas: [], wholeArtist: [], hiddenSpans: [], flags: [],
    accounts: [{ platformKey: 'facebook_2', basePlatform: 'facebook', handle: 'b', enabled: true, personaId: null, history: null, readings: 117, posts: 175, postsNoun: 'posts', collectedBy: { words: null }, flags: [] }] } };
  const html = renderArtistModal(drawer({
    confirmRemove: false, history, menuKey: 'facebook_2', tab: 'accounts',
    draft: { name: 'Elias Thorne', platforms: { facebook_2: { enabled: true, username: 'b', url: '' } } },
  }));
  const menu = html.match(/<div class="ah-menu"[^]*?<\/div>\s*<\/div>/);
  assert.ok(menu, 'row menu rendered');
  assert.match(menu[0], /Stop tracking \(keep history\)/);
  assert.match(menu[0], /Delete this account’s history \(117 readings, 175 posts\)…/);
});

test('registered artist-drawer-remove loads the dry-run counts via window.api.accounts.removalPreview', async () => {
  const calls = [];
  globalThis.window = {
    api: {
      accounts: { removalPreview: async (id) => { calls.push(id); return MAX_PREVIEW; } },
      workspaceTransfer: { export: async () => ({ ok: true, path: '/tmp/backup.zip' }) },
    },
  };
  try {
    await import(modalUrl);
    const { getRegisteredAction } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/core/events.js')).href);
    const open = getRegisteredAction('artist-drawer-remove');
    assert.equal(typeof open, 'function', 'artist-modal registers artist-drawer-remove');
    let renders = 0;
    const ctx = { artistDrawer: drawer({ confirmRemove: false }), _render: () => { renders += 1; } };
    await open({ dataset: {} }, ctx, 'click');
    assert.deepEqual(calls, ['a622']);
    assert.equal(ctx.artistDrawer.confirmRemove, true);
    assert.equal(ctx.artistDrawer.removalPreview.status, 'ready');
    assert.equal(ctx.artistDrawer.removalPreview.data.summary.posts, 1282);
    assert.ok(renders >= 2, 'renders the loading state, then the counts');

    // Preview failure → honest "couldn't count", not zeros.
    window.api.accounts.removalPreview = async () => ({ error: 'db down' });
    const ctx2 = { artistDrawer: drawer({ confirmRemove: false }), _render: () => {} };
    await open({ dataset: {} }, ctx2, 'click');
    assert.equal(ctx2.artistDrawer.removalPreview.status, 'error');

    // The modal closed while counting → the late answer is dropped.
    let release;
    window.api.accounts.removalPreview = () => new Promise((r) => { release = r; });
    const ctx3 = { artistDrawer: drawer({ confirmRemove: false }), _render: () => {} };
    const pending = open({ dataset: {} }, ctx3, 'click');
    const d3 = ctx3.artistDrawer;
    ctx3.artistDrawer = null;
    release(MAX_PREVIEW);
    await pending;
    assert.equal(d3.removalPreview.status, 'loading');

    // Export first → the whole-workspace export; the path is shown, nothing deleted.
    const exp = getRegisteredAction('artist-drawer-export-first');
    const ctx4 = { artistDrawer: drawer(), _render: () => {} };
    await exp({ dataset: {} }, ctx4, 'click');
    assert.equal(ctx4.artistDrawer.exportedPath, '/tmp/backup.zip');
    assert.equal(ctx4.artistDrawer.exportBusy, false);
    assert.equal(ctx4.artistDrawer.confirmRemove, true, 'export never removes');
  } finally {
    delete globalThis.window;
  }
});

test('IPC: accounts:removal-preview is declared, mirrored in preload, and handled', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  assert.equal(CHANNELS.ACCOUNTS.REMOVAL_PREVIEW, 'accounts:removal-preview');
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  assert.match(preload, /REMOVAL_PREVIEW: 'accounts:removal-preview'/);
  assert.match(preload, /removalPreview: \(id\) => ipcRenderer\.invoke\(C\.ACCOUNTS\.REMOVAL_PREVIEW, id\)/);
  const handlers = fs.readFileSync(path.join(ROOT, 'electron/ipc-handlers.js'), 'utf8');
  const block = handlers.slice(handlers.indexOf('ipcMain.handle(CHANNELS.ACCOUNTS.REMOVAL_PREVIEW'));
  assert.ok(block.length > 0, 'handler registered');
  const body = block.slice(0, block.indexOf('});'));
  assert.match(body, /validateSender\(event\)/);
  assert.match(body, /validateAccountId\(id\)/);
  assert.match(body, /previewRemoveAccount\(id\)/);
  assert.doesNotMatch(body, /store\.removeAccount\(|purgeAccountData|purgePlatformData/, 'the preview handler never deletes');
});
