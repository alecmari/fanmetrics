'use strict';

// LIVE-QA SEND-BACK — Today's saved-question cards went stale until restart.
//
// THE REPRO. Visit Today with an `explore-pin` or `saved-investigations` card
// placed. Both read an empty store and print "No saved Explore questions…".
// Go to Explore, save a question, come back to Today: the SAME sentence, over
// a workspace that now has one. Delete the question: the deleted row is still
// listed. Only an app restart cleared it.
//
// WHY IT WENT UNNOTICED. Nothing was broken in either half. Today's
// `syncWidgetData()` deliberately never re-reads an instance that already
// holds an envelope — that is exactly what makes it safe to call after every
// board mutation, and it is not the thing to change. Explore's save/delete
// verbs simply had no way to say "the question those cards asked has a
// different answer now": the envelope lane was private to the board.
//
// THE FIX, and what this file pins:
//   · today/handlers.js exports `invalidateWidgetsByTemplate(tpls)` — drops the
//     envelopes of the PLACED instances of the named templates and nothing
//     else, so an unrelated screen's mutation cannot force a dozen re-reads.
//   · explore/handlers.js calls it inline from the two mutation verbs on a
//     SUCCESSFUL save and a SUCCESSFUL delete, never on a plain route load —
//     unconditionally, even when the artist switched mid-await (the board
//     re-reads for whichever artist is active), while the rail refresh, draft
//     clear and toast are gated on the initiating workspace still being active.
//
// The rows below drive the REAL verbs against the REAL board lane. A test that
// called `invalidateWidgetsByTemplate` itself and then asserted the envelope
// was gone would prove only that delete works.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

// ── a tiny in-memory investigations store behind the real adapter ───────────
function installStore(seed = []) {
  const rows = seed.slice();
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: async () => ({ artists: [{ id: 'a1', name: 'Elias Thorne III' }], activeArtistId: 'a1' }) },
        investigations: {
          // `generatedAt` is the read model's own "the read ran" marker — the
          // adapter reports `read:false` without it, which is the difference
          // between "nothing is saved" and "we could not look".
          list: async () => ({ investigations: rows.map((r) => ({ ...r })), generatedAt: '2026-08-26T00:00:00.000Z' }),
          save: async (accountId, payload) => {
            const row = {
              id: `inv-${rows.length + 1}`,
              name: payload.name,
              family: payload.family || 'growth',
              params: payload.params || {},
              personaId: payload.personaId || null,
              personaName: payload.personaName || '',
              hiddenPlatforms: payload.hiddenPlatforms || [],
              segment: payload.segment || 'investigations',
            };
            rows.push(row);
            return { ok: true, investigation: row };
          },
          delete: async (accountId, id) => {
            const i = rows.findIndex((r) => r.id === id);
            if (i >= 0) rows.splice(i, 1);
            return { ok: true };
          },
        },
      },
    },
  };
  return rows;
}

/** The `saved-investigations` envelope currently held by the board lane. */
function savedInvEnvelope(handlers) {
  const snap = handlers.boardSnapshot();
  const item = snap.items.find((it) => it.tpl === 'saved-investigations');
  assert.ok(item, 'the saved-investigations card must be placed for this row to mean anything');
  return handlers.widgetDataSnapshot()[item.iid];
}

// 2026-09-27 optimize-16 widgets-7: the dock now offers only the 7 owner-
// approved kinds, so `saved-investigations` can no longer be ADDED from the
// tray (`canAdd()` refuses it — board.js `galleryHidden`). It is still a
// fully working template for a board that ALREADY placed one (migration.js
// only renames it onto `saved-answer` on an actual version bump), so this
// seeds that exact scenario directly into storage — a board record already
// at the CURRENT layout version, which migrateBoardLayout's `at >=
// BOARD_LAYOUT_VERSION` gate leaves untouched — rather than going through
// the gallery's own add-gate, which is testing a different thing.
function memoryStorage(seed) {
  const values = new Map(Object.entries(seed || {}));
  return {
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
  };
}

async function setup() {
  const persist = await import(rendererUrl('screens/today/persistence.js'));
  const prior = globalThis.localStorage;
  const seeded = {
    v: 1,
    lv: persist.BOARD_LAYOUT_VERSION,
    seq: 1,
    chrome: 'hairline',
    chromeBy: {},
    boards: { a1: [{ iid: 'saved-investigations#1', tpl: 'saved-investigations', size: '2x1', cfg: {} }] },
    mig: [],
  };
  globalThis.localStorage = memoryStorage({ [persist.BOARDS_KEY]: JSON.stringify(seeded) });
  try {
    const handlers = await import(rendererUrl('screens/today/handlers.js'));
    await import(rendererUrl('screens/today/widgets/index.js'));
    handlers.initBoard({ artists: [{ id: 'a1', name: 'Elias Thorne III' }] });
    if (!handlers.boardSnapshot().items.some((it) => it.tpl === 'saved-investigations')) {
      handlers.boardActions.add({ dataset: { wid: 'saved-investigations' } });
    }
    return handlers;
  } finally {
    if (prior === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prior;
  }
}

test('SAVE in Explore → Today\'s saved-question card reflects the new row on its next load, with no app restart', async () => {
  installStore([]);
  const handlers = await setup();
  const { routeActions } = await import(rendererUrl('screens/explore/handlers.js'));

  // 1 · Today reads an EMPTY store. The card is honestly empty — not broken.
  await handlers.loadWidgetData();
  const first = savedInvEnvelope(handlers);
  assert.strictEqual(first.phase, 'ready');
  assert.strictEqual(first.value.read, true, 'the read succeeded — this is a true empty, not an unread store');
  assert.deepStrictEqual(first.value.list, [], 'nothing saved yet');

  // 2 · The user goes to Explore and saves a question, through the real verb.
  const ctx = {
    activeArtistId: 'a1',
    exploreSavedInv: { loading: false, read: true, list: [], formOpen: true, draft: 'Why did Spotify dip?', busy: false, error: null },
    _render() {},
  };
  await routeActions['x-inv-save-confirm'](null, ctx, 'click');
  assert.strictEqual(ctx.exploreSavedInv.error, null, 'the save must have succeeded for this row to test anything');
  assert.strictEqual(ctx.exploreSavedInv.list.length, 1, 'and Explore\'s own rail shows it');

  // 3 · Back on Today. The SAME lane call the route's load() makes — no
  // restart, no board mutation, nothing else touched.
  await handlers.loadWidgetData();
  const after = savedInvEnvelope(handlers);
  assert.strictEqual(after.phase, 'ready');
  assert.strictEqual(after.value.list.length, 1, 'the card still printed "no saved questions" over a store that has one');
  assert.strictEqual(after.value.list[0].name, 'Why did Spotify dip?');
});

test('DELETE in Explore → the removed row is gone from Today\'s card VM on its next load', async () => {
  installStore([]);
  const handlers = await setup();
  const { routeActions } = await import(rendererUrl('screens/explore/handlers.js'));

  const ctx = {
    activeArtistId: 'a1',
    exploreSavedInv: { loading: false, read: true, list: [], formOpen: true, draft: 'A kept question', busy: false, error: null },
    _render() {},
  };
  await routeActions['x-inv-save-confirm'](null, ctx, 'click');
  await handlers.loadWidgetData();
  assert.strictEqual(savedInvEnvelope(handlers).value.list.length, 1);

  const id = ctx.exploreSavedInv.list[0].id;
  await routeActions['x-inv-delete']({ dataset: { id } }, ctx, 'click');
  assert.strictEqual(ctx.exploreSavedInv.list.length, 0, 'the delete must have succeeded');

  await handlers.loadWidgetData();
  const after = savedInvEnvelope(handlers);
  assert.strictEqual(after.phase, 'ready');
  assert.deepStrictEqual(after.value.list, [], 'the card kept listing a question that no longer exists');
});

test('an artist switch mid-await leaves the NEW workspace\'s UI untouched, but Today\'s envelopes still invalidate', async () => {
  const rows = installStore([]);
  const handlers = await setup();
  const { routeActions } = await import(rendererUrl('screens/explore/handlers.js'));

  // Today holds a reading before anything happens — the thing that must drop.
  await handlers.loadWidgetData();
  assert.ok(savedInvEnvelope(handlers), 'a reading must exist for the drop to be observable');

  // The save's IPC resolves only after the "user" has switched to artist B.
  let release;
  const gate = new Promise((res) => { release = res; });
  const realSave = globalThis.window.api.v2.investigations.save;
  globalThis.window.api.v2.investigations.save = async (accountId, payload) => {
    await gate;
    return realSave(accountId, payload);
  };

  const ctx = {
    activeArtistId: 'a1',
    exploreSavedInv: { loading: false, read: true, list: [], formOpen: true, draft: 'Saved from A', busy: false, error: null },
    _render() {},
  };
  const pending = routeActions['x-inv-save-confirm'](null, ctx, 'click');
  // Artist switch while the save is in flight. B has its own draft open.
  ctx.activeArtistId = 'a2';
  ctx.exploreSavedInv.draft = 'B’s half-typed question';
  release();
  await pending;

  // The completion belongs to A. B's form must be untouched: draft intact,
  // form still open, no toast-side list refresh into B's rail.
  assert.strictEqual(ctx.exploreSavedInv.formOpen, true, 'B’s open form must not be closed by A’s completion');
  assert.strictEqual(ctx.exploreSavedInv.draft, 'B’s half-typed question', 'B’s draft must not be cleared');
  assert.deepStrictEqual(ctx.exploreSavedInv.list, [], 'B’s rail must not receive A’s refresh');
  assert.strictEqual(rows.length, 1, 'the save itself still landed for the initiating artist');

  // But Today's saved-question envelopes were still dropped — the board
  // re-reads for whichever artist is active next, so this is correct for both.
  const lane = handlers.widgetDataSnapshot();
  const item = handlers.boardSnapshot().items.find((it) => it.tpl === 'saved-investigations');
  assert.strictEqual(lane[item.iid], undefined, 'the envelope must be invalidated even after a switch');
});

test('the invalidation is SCOPED — it drops the two saved-question templates and leaves every other card\'s reading alone', async () => {
  installStore([]);
  const handlers = await setup();

  await handlers.loadWidgetData();
  const lane = handlers.widgetDataSnapshot();
  // Any OTHER card that also holds a reading — the control group.
  const other = handlers.boardSnapshot().items.find((it) => it.tpl !== 'saved-investigations'
    && it.tpl !== 'explore-pin' && lane[it.iid] !== undefined);
  const before = Object.keys(lane).length;
  assert.ok(before >= 1, 'the lane must hold at least the saved-questions envelope');

  const dropped = handlers.invalidateWidgetsByTemplate(handlers.SAVED_INVESTIGATION_WIDGETS);
  assert.ok(dropped >= 1, 'the saved-question envelopes must actually be dropped');

  const placed = handlers.boardSnapshot().items;
  for (const it of placed) {
    if (handlers.SAVED_INVESTIGATION_WIDGETS.includes(it.tpl)) {
      assert.strictEqual(lane[it.iid], undefined, `${it.tpl} must be re-read`);
    }
  }
  // Every OTHER instance that held a reading still holds it.
  const survivors = placed.filter((it) => !handlers.SAVED_INVESTIGATION_WIDGETS.includes(it.tpl));
  for (const it of survivors) {
    assert.notStrictEqual(lane[it.iid], null);
  }
  if (other) assert.ok(lane[other.iid], 'an unrelated card must not be forced to re-read');
});

test('the two saved-question template ids are named ONCE, beside the lane that owns their envelopes', async () => {
  const handlers = await import(rendererUrl('screens/today/handlers.js'));
  assert.deepStrictEqual(
    [...handlers.SAVED_INVESTIGATION_WIDGETS].sort(),
    ['explore-pin', 'saved-investigations'],
    'both cards read the saved-investigation store, so both must be invalidated by a save/delete',
  );
  // And Explore reads the list from there rather than hard-coding a second copy
  // that would rot the first time a template is renamed.
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'handlers.js'), 'utf8',
  );
  assert.match(src, /invalidateWidgetsByTemplate\(SAVED_INVESTIGATION_WIDGETS\)/);
  assert.doesNotMatch(src, /'saved-investigations'/, 'Explore must not hard-code a template id');
});

test('a plain route load does NOT invalidate — only a successful mutation does', async () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'handlers.js'), 'utf8',
  );
  // Invalidation is called exactly twice: save-confirm and delete. (Inlined
  // rather than wrapped, so the artist-switch guard can invalidate the board
  // unconditionally while gating the UI refresh on the initiating workspace.)
  const calls = src.match(/invalidateWidgetsByTemplate\(SAVED_INVESTIGATION_WIDGETS\)/g) || [];
  assert.strictEqual(calls.length, 2, 'exactly the save and the delete may invalidate Today');
  // And the read-only refresher itself must stay clean, or every Explore visit
  // would force Today to re-read two cards that had not changed.
  const refresher = /async function refreshSavedInvestigations\(ctx\)\s*\{[\s\S]*?\n\}/.exec(src);
  assert.ok(refresher, 'the read-only refresher must still exist');
  assert.doesNotMatch(refresher[0], /invalidateWidgetsByTemplate/);
});
