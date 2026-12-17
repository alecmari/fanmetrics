'use strict';

// tests/r19-d-today-capture.test.js — 1.9 Plan D, Today Task 5: This week's
// capture. One count of captures to do, for the artist the shell has chosen
// (the sidebar's and the freshness pill's number), the next source, and
// Continue capture for a writer. Nothing here starts or widens a capture.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const A = { accountId: 'a', name: 'Juniper Vale' };
const B = { accountId: 'b', name: 'The Lanterns' };
// The briefs carry the read model's own entry shapes
// (weekly-brief-read-model.js): captureAll entries are { key, tier, service,
// reason, status } only, with no label and no action; the action rides on the
// writer's captureNextAll entry for the same key. The tile's queue is what
// briefCaptureQueue makes of them, never a hand-shaped item.
const BRIEFS = [
  { artistId: 'a', artistName: A.name, brief: { ok: true, needsYou: {
    captureAll: [{ key: 'account:spotify', tier: 'overdue', service: 'Spotify for Artists', reason: 'Last read 9 days ago.', status: 'due' }],
    captureNextAll: [{ key: 'account:spotify', tier: 'overdue', service: 'Spotify for Artists', reason: 'Last read 9 days ago.', status: 'due',
      action: { label: 'Start', route: 'connections', params: { capture: { platform: 'spotify', id: 'overview' } }, writerOnly: true } }],
  } } },
  { artistId: 'b', artistName: B.name, brief: { ok: true, needsYou: {
    captureAll: [{ key: 'account:instagram', tier: 'due', service: 'Instagram', reason: 'Last read 7 days ago.', status: 'due' }],
    captureNextAll: [],
  } } },
];
let Q = null;

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const cap = await import(url('screens/today/widgets/desk-capture.js'));
  const bell = await import(url('layout/bell-model.js'));
  const board = await import(url('screens/today/board.js'));
  const adapter = await import(url('adapters/today-brief-adapter.js'));
  Q = adapter.briefCaptureQueue(BRIEFS);
  return { ...cap, bell, board, adapter };
}

test('the count matches capturesLeft for the same artist scope', async () => {
  const { captureTileModel, bell } = await mods();
  assert.equal(captureTileModel(Q, { artistId: 'a' }).left, bell.capturesLeft(Q, { artistId: 'a' }).total);
  assert.equal(captureTileModel(Q, { artistId: 'a' }).left, 1);
  assert.equal(captureTileModel(Q, { artistId: null }).left, bell.capturesLeft(Q, { artistId: null }).total);
  assert.equal(captureTileModel(Q, { artistId: null }).left, 2);
  assert.equal(captureTileModel(Q, { artistId: 'a' }).urgent, 1);
});

test('controller ruling: with one artist chosen the tile, the sidebar and the pill say one number; with none, the workspace', async () => {
  const { captureTileModel, bell, adapter } = await mods();
  // The shell's queue says a shared gesture once with both artists; Today's
  // briefs say it once per artist. The briefs are adapted into one queue.
  const SHELL = { items: [
    { key: 'apple:age', tier: 'due', artists: [A, B] },
    { key: 'spotify:a', tier: 'overdue', artists: [A] },
    { key: 'ig:b', tier: 'stale', artists: [B] },
  ] };
  const briefs = [
    { artistId: 'a', artistName: A.name, brief: { ok: true, needsYou: { captureAll: [{ key: 'apple:age', tier: 'due' }, { key: 'spotify:a', tier: 'overdue' }] } } },
    { artistId: 'b', artistName: B.name, brief: { ok: true, needsYou: { captureAll: [{ key: 'apple:age', tier: 'due' }, { key: 'ig:b', tier: 'stale' }] } } },
  ];
  const tileQueue = adapter.briefCaptureQueue(briefs);
  for (const activeArtistId of ['a', 'b', null, '']) {
    const state = { activeArtistId };
    const artistId = bell.workArtistId(state);
    const sidebar = bell.capturesLeft(SHELL, { artistId }).total;                // app.js connectionsCount
    const pill = bell.urgentCaptures(SHELL, { artistId }).length;               // app.js staleItems
    const tile = captureTileModel(tileQueue, { artistId });
    assert.equal(tile.left, sidebar, `count for ${JSON.stringify(activeArtistId)}`);
    assert.equal(tile.urgent, pill, `urgent for ${JSON.stringify(activeArtistId)}`);
  }
  assert.equal(captureTileModel(tileQueue, { artistId: bell.workArtistId({ activeArtistId: 'a' }) }).left, 2);
  assert.equal(captureTileModel(tileQueue, { artistId: bell.workArtistId({ activeArtistId: null }) }).left, 3);
});

test('the tile reads the chosen artist from the desk context', async () => {
  const { deskCaptureTile } = await mods();
  const desk = await import(url('screens/today/desk-context.js'));
  desk.setDeskContext({ activeArtistId: 'a', collectRole: 'writer', brief: { needsYou: { captureQueue: Q, captureTotal: 2 } } });
  assert.match(deskCaptureTile(), /data-num-value="1"/);
  desk.setDeskContext({ activeArtistId: null });
  assert.match(deskCaptureTile(), /data-num-value="2"/);
});

test('next source and Continue capture go to the first item’s route', async () => {
  const { deskCaptureRender } = await mods();
  const html = deskCaptureRender(Q, { artistId: 'a', role: 'writer' });
  assert.match(html, /Next: Spotify for Artists/);
  assert.match(html, /data-action="route"[^>]*data-route="connections"[^>]*>(?:<span[^>]*>)?Continue capture</);
  assert.match(html, /kit-btn--primary/);
  assert.doesNotMatch(html, /Next: Spotify for Artists[\s\S]{0,200}Juniper Vale/); // one artist: name not repeated
});

test('with All artists the next source names whose capture it is', async () => {
  const { deskCaptureRender } = await mods();
  const html = deskCaptureRender(Q, { artistId: null, role: 'writer' });
  assert.match(html, /Next: Spotify for Artists[\s\S]{0,400}Juniper Vale/);
});

test('every number says which artist and which window it is for', async () => {
  const { deskCaptureRender } = await mods();
  const one = deskCaptureRender(Q, { artistId: 'a', role: 'writer', artistName: 'Juniper Vale' });
  assert.match(one, /data-num-account="a"/);
  assert.match(/data-num-label="([^"]*)"/.exec(one)[1], /Juniper Vale.*this week/);
  const all = deskCaptureRender(Q, { artistId: null, role: 'writer' });
  assert.match(/data-num-label="([^"]*)"/.exec(all)[1], /All artists.*this week/);
  assert.notEqual(/data-num="([^"]*)"/.exec(one)[1], /data-num="([^"]*)"/.exec(all)[1]);
});

test('a reader sees the count and where captures are made, with no button', async () => {
  const { deskCaptureRender } = await mods();
  const html = deskCaptureRender(Q, { artistId: null, role: 'reader' });
  // Live look 2: the queue's count is said as captures to do, not as the headline.
  assert.match(html, /data-num-value="2"[^>]*>2 captures to do/);
  assert.match(html, /Captures are made on the writer’s Mac\./);
  assert.doesNotMatch(html, /Continue capture/);
});

test('nothing left draws one line and no zero ring', async () => {
  const { deskCaptureRender } = await mods();
  const html = deskCaptureRender({ items: [], upToDate: { line: 'Every source is up to date.' } }, { artistId: 'a', role: 'writer',
    coverage: [{ artistId: 'a', chips: [{ platform: 'instagram', grade: 'current', accounts: 1 }] }] });
  assert.match(html, /Every source is up to date\./);
  assert.doesNotMatch(html, /kit-ring/);
  assert.doesNotMatch(html, /data-num-value="0"/);
});

test('an unreadable count is a gap, never 0', async () => {
  const { deskCaptureRender } = await mods();
  const html = deskCaptureRender(null, { artistId: 'a', role: 'writer' });
  assert.match(html, /kit-gap/);
  assert.match(html, /Captures to do could not be read\./);
  assert.doesNotMatch(html, />0</);
});

test('the template is a single-instance desk tile with no head-right', async () => {
  const { board } = await mods();
  const def = board.getWidget('desk-capture');
  assert.equal(def.title, 'This week’s capture');
  assert.deepEqual(def.sizes, ['1x1', '1x2']);
  assert.equal(def.defaultSize, '1x1'); // live look 2: 1x1 on a fresh board
  assert.equal(def.multi, false);
  assert.equal(def.quiet, false);
  assert.equal(def.headActions, undefined);
  assert.equal(typeof def.load, 'undefined', 'it reads only the brief already on this Mac; it starts no read of its own');
  assert.ok(board.visibleTpls().includes('desk-capture'));
});

test('the tile starts nothing: Continue capture only navigates', async () => {
  const { deskCaptureRender } = await mods();
  const html = deskCaptureRender(Q, { artistId: null, role: 'writer' });
  const actions = [...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
  for (const a of actions) assert.ok(['route', 'grab', 'remove', 'size'].includes(a), a); // grab, remove and size are the board's edit chrome
});

test('the real queue entry shape draws Continue capture to Connections', async () => {
  const { deskCaptureRender, adapter } = await mods();
  const q = adapter.briefCaptureQueue(BRIEFS);
  assert.equal(q.items[0].label, 'Spotify for Artists');
  assert.equal(q.items[0].action.route, 'connections');
  // An entry with no captureNextAll twin still gets a route to Connections.
  assert.equal(q.items[1].action.route, 'connections');
  const html = deskCaptureRender(q, { artistId: 'a', role: 'writer' });
  assert.match(html, /Next: Spotify for Artists/);
  assert.match(html, /data-action="route"[^>]*data-route="connections"[^>]*>(?:<span[^>]*>)?Continue capture</);
  const b = deskCaptureRender(q, { artistId: 'b', role: 'writer' });
  assert.match(b, /Next: Instagram/);
  assert.match(b, />(?:<span[^>]*>)?Continue capture</);
});

test('a failed read for the chosen artist is a gap with words, never up to date', async () => {
  const { deskCaptureRender, adapter } = await mods();
  const q = adapter.briefCaptureQueue(BRIEFS.slice(1)); // a's brief failed, b's was read
  const errors = [{ artistId: 'a', artistName: 'Juniper Vale', reason: 'read_failed' }];
  const html = deskCaptureRender(q, { artistId: 'a', role: 'writer', errors });
  assert.doesNotMatch(html, /up to date/);
  assert.match(html, /kit-gap/);
  assert.match(html, /Captures to do could not be read for Juniper Vale\./);
  assert.doesNotMatch(html, /data-num-value="0"/);
  // b was read: b's count stands
  const b = deskCaptureRender(q, { artistId: 'b', role: 'writer', errors, coverage: [{ artistId: 'b', chips: [] }] });
  assert.match(b, /data-num-value="1"/);
  assert.doesNotMatch(b, /could not be read/);
});

test('with All artists and one read failed the tile says which artist could not be read', async () => {
  const { deskCaptureRender, adapter } = await mods();
  const q = adapter.briefCaptureQueue(BRIEFS.slice(1));
  const errors = [{ artistId: 'a', artistName: 'Juniper <b>Vale</b>', reason: 'read_failed' }];
  const html = deskCaptureRender(q, { artistId: null, role: 'writer', errors });
  assert.match(html, /Captures to do could not be read for Juniper &lt;b&gt;Vale&lt;\/b&gt;\./);
  assert.match(html, /kit-gap/, 'a partial count is not the workspace count');
  assert.doesNotMatch(html, /data-num-value="1"/);
  // nothing left among the artists read, one failed: still not "up to date"
  const none = deskCaptureRender({ items: [] }, { artistId: null, role: 'writer', errors });
  assert.doesNotMatch(none, /up to date/);
});

test('the desk tile hands the brief errors to the tile', async () => {
  const { deskCaptureTile, adapter } = await mods();
  const desk = await import(url('screens/today/desk-context.js'));
  desk.setDeskContext({ activeArtistId: 'a', collectRole: 'writer', brief: {
    needsYou: { captureQueue: adapter.briefCaptureQueue(BRIEFS.slice(1)) },
    errors: [{ artistId: 'a', artistName: 'Juniper Vale', reason: 'read_failed' }] } });
  assert.match(deskCaptureTile(), /could not be read for Juniper Vale/);
  desk.setDeskContext({ activeArtistId: null, brief: undefined });
});
