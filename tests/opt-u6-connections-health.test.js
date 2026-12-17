'use strict';

// optimize-16 · U6 (2026-09-24) — Connections: honest health grading (item 55),
// the status table (item 56), plain right-rail words (item 57) and TikTok
// partial-thread marking (item 58).
//
// Pure: the adapter runs over a stubbed window.api; views are string functions.

const { test } = require('node:test');
const assert = require('node:assert/strict');

let adapter; let view; let table; let handlers; let node; let card;
async function _load() {
  if (adapter) return;
  adapter = await import('../renderer/social/adapters/connections-adapter.js');
  view = await import('../renderer/social/screens/connections/view.js');
  table = await import('../renderer/social/screens/connections/status-table.js');
  handlers = await import('../renderer/social/screens/connections/handlers.js');
  node = await import('../renderer/social/screens/connections/node-panel.js');
  card = await import('../renderer/social/screens/connections/card.js');
}

const ACCOUNT = { id: 'acct-mel', name: 'Elias Thorne' };
const DAY = 86400000;
const GRADED_AT = Date.UTC(2026, 8, 24, 16, 0, 0); // the board's own clock
const CAPTURED = Date.UTC(2026, 8, 21, 18, 22, 0); // three days earlier

function row(platformKey, lane, extra = {}) {
  return {
    accountId: ACCOUNT.id, platformKey, artistName: ACCOUNT.name,
    status: 'stale', lastSyncedAt: CAPTURED, rowCount: 20, captureOutcome: 'ok', lane, ...extra,
  };
}

function stub({ rows, runs = [], generatedAt = GRADED_AT, comments = null }) {
  return {
    team: { coordLoad: async () => ({ freshness: rows, generatedAt }) },
    accounts: { list: async () => ({ accounts: [ACCOUNT] }) },
    activity: { load: async () => ({ runs }) },
    comments: comments ? { loadPlatform: async (_a, p) => comments[p] || null } : undefined,
    v2: {
      coverage: { load: async () => ({ accounts: [] }) },
      workspace: { load: async () => ({ artists: [{ id: ACCOUNT.id, name: ACCOUNT.name, enabledPlatforms: [] }] }) },
      health: { load: async () => null },
      personas: { list: async () => ({ personas: [] }) },
    },
  };
}

async function board(opts) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = { api: stub(opts) };
  try {
    return await adapter.loadConnectionsBoardVM({ accountId: ACCOUNT.id });
  } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
}

test('the renderer cadence mirror equals the freshness board read model default', async () => {
  await _load();
  const rm = require('../electron/v2/read-models/freshness-board-read-model.js');
  assert.deepEqual({ ...adapter.GRADE_CADENCE_DAYS_BY_TIER }, { ...rm.DEFAULT_CADENCE_DAYS_BY_TIER });
  // 2026-09-24 optimize-16 U26: the board grades by capture LANE (API 0.5d,
  // browser 1d, For-Artists 7d, pitching 7d) × 3 missed captures, not the old
  // 3/3/5 tier table — the lane mirror is pinned too.
  assert.deepEqual({ ...adapter.EXPECTED_INTERVAL_DAYS_BY_LANE }, { ...rm.EXPECTED_INTERVAL_DAYS_BY_LANE });
  assert.equal(adapter.STALE_AFTER_INTERVALS, rm.STALE_AFTER_INTERVALS);
  assert.equal(adapter.gradeCadenceOf('streaming', { basePlatform: 'spotify' }).days, 21);
  assert.equal(adapter.gradeCadenceOf('streaming', { basePlatform: 'youtubemusic' }).days, 3,
    'a scraped streaming surface grades on the daily collector lane, as the board does');
  assert.equal(adapter.gradeCadenceOf('pitching').days, 21);
  assert.equal(adapter.gradeCadenceOf('social', { cadenceLane: 'api' }).days, 1.5);
  assert.equal(adapter.gradeCadenceOf('social', { staleAfterDays: 9 }).days, 9, 'a carried stale-after wins');
  assert.equal(adapter.gradeCadenceOf('nonsense'), null, 'an unknown tier states no schedule rather than guessing');
});

test('item 55: ages are measured on the grading clock — a stale card never reads "captured 0d ago"', async () => {
  await _load();
  // 2026-09-24 optimize-16 U26: the row carries the board's own lane +
  // stale-after (a 3-day browser-lane grade), so the stated default matches it.
  const vm = await board({ rows: [row('amazon', 'streaming', { cadenceLane: 'browser', staleAfterDays: 3 })] });
  const amazon = vm.connections[0];
  assert.equal(vm.generatedForDate, '2026-09-24', 'the anchor is the board\'s own grading date');
  assert.equal(vm.anchorIsGradeClock, true);
  assert.match(vm.anchorSource, /freshness board/);
  assert.equal(amazon.gapDays, 3, 'the age printed is the age that was graded');
  assert.equal(amazon.healthWord, 'stale');
  assert.equal(amazon.gradeCadence.days, 3);

  const html = card.renderConnectionCard(amazon, 0, {});
  assert.ok(!/captured <b><span class="nd">0d<\/span> ago/.test(html), 'no "0d ago" beside a stale grade');
  assert.ok(html.includes('3d'), 'the card states the real three-day age');
  assert.ok(!html.includes('◇ no cadence'), 'it no longer says "no cadence" beside a cadence-made grade');
  assert.ok(html.includes('no schedule set'), 'it says no schedule is set, and names the default');
  assert.ok(html.includes('3-day default'));
});

test('item 55: without a board clock the anchor falls back to the newest capture, exactly as before', async () => {
  await _load();
  const vm = await board({ rows: [row('amazon', 'streaming', { status: 'fresh' })], generatedAt: null });
  assert.equal(vm.anchorIsGradeClock, false);
  assert.equal(vm.generatedForDate, '2026-09-21');
  assert.equal(vm.connections[0].gapDays, 0);
  assert.ok(card.renderConnectionCard(vm.connections[0], 0, {}).includes('captured <b>today</b>'));
});

test('item 55: a collector-node connection with zero failed runs reads overdue, never ERROR', async () => {
  await _load();
  const runs = [0, 1, 2, 3].map((k) => ({
    id: 'r' + k, accountId: ACCOUNT.id, platformKey: 'instagram',
    startedAt: new Date(CAPTURED - k * DAY).toISOString(), status: 'success',
  }));
  const vm = await board({ rows: [row('instagram', 'social')], runs });
  const ig = vm.connections[0];
  assert.equal(ig.lane, 'node');
  assert.equal(ig.health, 'error', 'the raw grade (filters, counts) is unchanged');
  assert.equal(ig.healthWord, 'stale');

  const html = node.renderNodeFailureCard(ig, 1, {});
  assert.ok(!/<span class="pip error"/.test(html), 'no danger pip');
  assert.ok(html.includes('overdue'), 'the word is overdue');
  assert.ok(!html.includes('◇ no failure reason recorded'), 'no "missing failure reason" when nothing failed');
  assert.ok(html.includes('none failed'));
});

test('item 56: one status-table row per connection, plain state words, details fold the card', async () => {
  await _load();
  const vm = await board({ rows: [
    row('spotify', 'streaming'), row('dailyplaylists', 'pitching', { lastSyncedAt: CAPTURED - 67 * DAY }),
    row('instagram', 'social', { status: 'fresh', lastSyncedAt: GRADED_AT - 3600000 }),
  ] });
  const html = view.renderConnectionsBoardView(vm, {}).replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
  assert.equal((html.match(/data-conn-row="/g) || []).length, vm.connections.length, 'one row per connection');
  assert.ok(html.includes('role="table"'));
  for (const h of ['Platform', 'Account', 'Lane', 'Last capture', 'Window left', 'State']) {
    assert.ok(html.includes('role="columnheader">' + h + '<'), 'column ' + h);
  }
  assert.ok(html.includes('25 of 28 days left'), 'the Spotify window countdown, measured on the grading clock');
  assert.ok(html.includes('>Overdue<') && html.includes('>Current<'));
  assert.ok(!/class="surf /.test(html), 'no card is open at rest');

  // Headline: the longest-overdue hand-run surface, plus the Spotify window.
  const head = html.slice(html.indexOf('data-conn-headline'), html.indexOf('role="table"'));
  assert.ok(head.includes('Daily Playlists'), 'the most urgent hand-run item leads');
  assert.ok(head.includes('Spotify for Artists: '), 'the data window rides the headline too');
  assert.ok(head.includes('data-action="capture"'), 'with its Start capture action');

  // Open a row: its card is drawn inside the details row.
  const sp = vm.connections.find((c) => c.basePlatform === 'spotify');
  const open = view.renderConnectionsBoardView(vm, { connOpen: sp.uid });
  assert.ok(open.includes('data-conn-detail="' + sp.uid.replace(/&/g, '&amp;') + '"') || open.includes('data-conn-detail='));
  assert.ok(/class="surf /.test(open), 'the full card is inside the open row');
});

test('item 55: filter bar, headline and table count the same grades', async () => {
  await _load();
  const vm = await board({ rows: [
    row('spotify', 'streaming'), row('groover', 'pitching', { status: 'due-soon' }),
    row('instagram', 'social', { status: 'fresh' }),
  ] });
  const c = table.connectionStateCounts(vm.connections);
  assert.deepEqual([c.stale, c.warn, c.ok], [1, 1, 1]);
  const html = view.renderConnectionsBoardView(vm, {});
  assert.match(html, /<\/span>overdue <b><span class="nd">1<\/span><\/b>/);
  assert.match(html, /<\/span>due soon <b><span class="nd">1<\/span><\/b>/);
  const head = html.slice(html.indexOf('data-conn-headline'), html.indexOf('role="table"'));
  assert.ok(/1<\/span> overdue/.test(head) && /1<\/span> due soon/.test(head) && /1<\/span> current/.test(head));
});

test('item 56: the row and procedure handlers open one row at a time', async () => {
  await _load();
  const ctx = { connOpen: null, connHow: null, connStep: 0, _render: () => {} };
  handlers.boardActions.row({ dataset: { uid: 'u1' } }, ctx);
  assert.equal(ctx.connOpen, 'u1');
  handlers.boardActions.row({ dataset: { uid: 'u2' } }, ctx);
  assert.equal(ctx.connOpen, 'u2');
  handlers.boardActions.how({ dataset: { uid: 'u3' } }, ctx);
  assert.equal(ctx.connOpen, 'u3', 'opening a procedure opens its row');
  handlers.boardActions.row({ dataset: { uid: 'u3' } }, ctx);
  assert.equal(ctx.connOpen, null);
  assert.equal(ctx.connHow, null, 'closing the row closes its procedure');
});

test('item 58: TikTok threads shorter than the reported count are marked partial', async () => {
  await _load();
  const snap = {
    saved_at: '2026-09-21T18:05:45.000Z',
    posts: [
      { commentCount: 38, comments: 0, error: 'no comment API response' },
      { commentCount: 37, comments: new Array(19).fill({}) },
      { commentCount: 2, comments: [{}, {}] },
    ],
  };
  const s = adapter.summarizeCommentThreads(snap);
  assert.deepEqual({ posts: s.posts, partialPosts: s.partialPosts, unreadPosts: s.unreadPosts, partial: s.partial },
    { posts: 3, partialPosts: 2, unreadPosts: 1, partial: true });
  assert.equal(adapter.summarizeCommentThreads(null), null, 'no snapshot is not a zero');
  assert.equal(adapter.summarizeCommentThreads({ posts: [] }), null);

  const vm = await board({ rows: [row('tiktok', 'social')], comments: { tiktok: snap } });
  const tt = vm.connections[0];
  assert.equal(tt.commentThreads.partialPosts, 2);
  const html = view.renderConnectionsBoardView(vm, {});
  assert.ok(html.includes('partial thread (pagination stopped)'));

  const clean = await board({ rows: [row('tiktok', 'social')], comments: { tiktok: { posts: [{ commentCount: 2, comments: [{}, {}] }] } } });
  assert.ok(!view.renderConnectionsBoardView(clean, {}).includes('partial thread'), 'a complete thread is not flagged');
});

test('item 57: the right rail speaks plainly', async () => {
  await _load();
  const rp = await import('../renderer/social/screens/connections/right-pane.js');
  const vm = await board({ rows: [row('spotify', 'streaming')] });
  const pane = rp.renderConnectionsRightPane(vm, { connIntegrity: null });
  for (const jargon of ['Dispositions', 'Capture discipline', 'disagree on purpose', 'findings hash', 'absent ≠ 0']) {
    assert.ok(!pane.includes(jargon), 'no "' + jargon + '" in the rail');
  }
});

test('every interpolated name in the table is escaped', async () => {
  await _load();
  const evil = '<img src=x onerror=alert(1)>';
  const conn = {
    uid: evil, accountId: 'a', accountName: evil, personaName: null, platformKey: 'spotify', basePlatform: 'spotify',
    lane: 'artists', surface: { name: 'Spotify for Artists', known: true }, lastCaptureDate: '2026-09-21', gapDays: 3,
    health: 'error', healthWord: 'stale', healthWordReason: evil, meter: { state: 'window-unknown' },
  };
  const html = table.renderStatusRow(conn, 1, {});
  assert.ok(!html.includes('<img'), 'no raw markup survives');
});
