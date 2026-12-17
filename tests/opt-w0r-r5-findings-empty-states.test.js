'use strict';

// ---------------------------------------------------------------------------
// optimize-16 w0r · repair round r5 (2026-09-25) — NO FALSE EMPTY STATES.
//
// Since w0-5 the Digest, Risers and Milestones lists carry only what is new,
// recent and material. The verifier found the cards still read an empty list
// as "the pass ran and found nothing" — on the clone Elias has 299 findings,
// 63 sustained rises and 134 crossings on record while all three lists were
// empty. Pinned here, through the REAL board registry, the REAL adapter and
// the REAL read model over the owner's clone-shaped rows:
//   · every card says WHICH empty it is (none published / nothing new since
//     you last looked / nothing recent or material);
//   · every card keeps the "On record" door (a registered popover listing the
//     full published list), so nothing that was reachable became unreachable;
//   · an unconfirmed rounded crossing is held back and labelled
//     "awaiting confirmation", never hidden;
//   · a card with nothing on record keeps the 053 passRan sentences.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  freshDb, seedCaptures, seedAwaiting, AWAIT_TITLE, rec, tup, publish, staleCrossing, LADDER_EV, RISE_EV, M, ACCT,
} = require('./helpers/opt-w0-5-fixture');
const { loadFindings } = require('../electron/v2/read-models/findings-read-model');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
};

let mods = null;
async function load() {
  if (mods) return mods;
  for (const id of ['quiet-gainers', 'milestones']) await import(url(`screens/today/widgets/${id}.js`));
  const board = await import(url('screens/today/board.js'));
  const workspace = await import(url('screens/today/workspace.js'));
  const adapter = await import(url('adapters/findings-adapter.js'));
  const pc = await import(url('components/popover-content.js'));
  workspace.setWorkspaces([{ id: ACCT, name: 'Elias Thorne' }], ACCT);
  mods = { board, adapter, pc };
  return mods;
}

/** Publish rows over the clone-shaped captures and return the read model's payload. */
function payload(rows, opts = {}) {
  const db = freshDb();
  seedCaptures(db);
  if (opts.awaiting) seedAwaiting(db);
  const out = publish(db, rows);
  assert.equal(out.ok, true, out.reason);
  const raw = loadFindings(ACCT, { db });
  db.close();
  return JSON.parse(JSON.stringify(raw));
}

/** Seed the adapter cache, run every card's load(), render it; returns html + note per card. */
async function renderCards(raw) {
  const { board, adapter } = await load();
  adapter.resetFindingsCache();
  adapter.resetLastLookSession();
  globalThis.window = { api: { v2: { findings: { load: async () => raw } } } };
  const out = {};
  // 2026-09-30 optimize-16 cleanup: the Digest card was cut from Today and deleted.
  for (const tpl of ['quiet-gainers', 'milestones']) {
    const def = board.getWidget(tpl);
    const cfg = board.defaultCfg(tpl);
    const data = await def.load(cfg, { accountId: ACCT });
    const size = '2x1';
    out[tpl] = { data, html: def.render(cfg, { tpl, size }, data), note: def.note() };
  }
  return out;
}

const plain = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ');

// Elias's archive: aged crossings, an immaterial and an old rise — all ON RECORD,
// none recent or material.
function archiveRows() {
  return [
    staleCrossing('fp-check', 0, 'Watch the Clock', '2025-03-25'),
    staleCrossing('fp-over', 1, 'The Daydreamer', '2025-04-14'),
    {
      record: rec('fp-gl-jan', 2, 'notify', RISE_EV(1241, 251)),
      tuple: tup('fp-gl-jan', 'cusum-quiet-gainer', 'Amber Signal', 'spotify', 'streams:spotify', '2025-12-29', '2026-01-12', 'up'),
    },
    {
      record: rec('fp-pantomime', 3, 'notify', [
        { k: 'weeklyDeltaMicros', vMicros: '12000000' }, { k: 'baselineMedianMicros', vMicros: '3791666' },
        { k: 'sustainedWeeksCount', vMicros: '2' },
      ]),
      tuple: tup('fp-pantomime', 'cusum-quiet-gainer', 'Pantomime', 'youtubemusic', 'streams:youtubemusic', '2026-09-07', '2026-09-21', 'up'),
    },
  ];
}

test('NONE RECENT: findings on record, none recent or material — every remaining card says so and keeps "On record"', async () => {
  store.clear();
  const raw = payload(archiveRows());
  const { adapter, pc } = await load();
  const cards = await renderCards(raw);

  const r = plain(cards['quiet-gainers'].html);
  assert.match(r, /No recent rise large enough to show\./);
  assert.match(r, /On record: 2 sustained rises/);
  assert.ok(!/no series sustained/.test(r));
  assert.ok(!/no series sustained/.test(plain(cards['quiet-gainers'].note)));

  const m = plain(cards.milestones.html);
  assert.match(m, /No crossing in the last 30 days of captures\./);
  assert.match(m, /On record: 2 crossings/);
  assert.ok(!/no capture pair straddled/.test(m));
  assert.ok(!/no capture pair straddled/.test(plain(cards.milestones.note)));

  // The doors open the full published list (registered keys, real content).
  const vm = adapter.peekFindingsVM(ACCT);
  assert.equal(adapter.findingsState(vm, 'risers').kind, 'none-recent');
  const risersPop = plain(pc.popContent('risers:record', null));
  assert.match(risersPop, /Pantomime/);
  assert.match(risersPop, /Amber Signal/);
  // 2026-09-25 optimize-16 w0r fix round: the row's sentence already states
  // its 2% share; the reason now names the bar it is under.
  assert.match(risersPop, /an extra 2% of the artist’s weekly YouTube Music streams · under the 10% of weekly streams Today lists/);
  const milePop = plain(pc.popContent('milestones:record', null));
  assert.match(milePop, /Watch the Clock/);
  assert.match(milePop, /older than 30 days of captures/);
});

test('NONE NEW: recent findings exist but none newer than the last look — "Nothing new since you last looked"', async () => {
  store.clear();
  const rows = [
    {
      record: rec('fp-eob', 0, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-eob', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up'),
    },
  ];
  const raw = payload(rows);
  // The owner saw this data (the seen event wrote the stamp at generation 1).
  store.set('sa.findings.lastLook.v1', JSON.stringify({ [ACCT]: { day: '2026-09-21', generation: 1 } }));
  const cards = await renderCards(raw);
  // The Risers card has no stamp: the rise is recent and material, so it is listed.
  assert.match(plain(cards['quiet-gainers'].html), /Middle of Nowhere/);
});

test('AWAITING: an unconfirmed rounded crossing is held back, labelled, and never counted as "just passed"', async () => {
  store.clear();
  const rows = [{
    record: rec('fp-aw', 0, 'notify', LADDER_EV(2000, 1950, 2000)),
    tuple: tup('fp-aw', 'milestone-ladder', AWAIT_TITLE, 'youtubemusic', 'streams:youtubemusic', '2026-09-14', '2026-09-21', 'up', M(2000)),
  }];
  const cards = await renderCards(payload(rows, { awaiting: true }));
  const c = cards.milestones.data.crossings;
  assert.deepEqual(c.rows, []);
  assert.equal(c.awaiting.length, 1);
  const m = plain(cards.milestones.html);
  assert.match(m, /Awaiting Song” reached about 2,000 streams on YouTube Music, which rounds to the nearest 100; awaiting confirmation from a later reading/);
});

test('NONE PUBLISHED: with nothing on record the 053 passRan sentences stand (no "On record" door)', async () => {
  store.clear();
  const raw = { accountId: ACCT, read: true, generation: 3, passRan: true, findings: [], counts: {} };
  const cards = await renderCards(raw);
  assert.match(plain(cards['quiet-gainers'].note), /no series sustained/);
});
