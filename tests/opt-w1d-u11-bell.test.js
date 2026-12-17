'use strict';

// optimize-16 · wave 1d · unit u11-shell — THE BELL (2026-09-25).
// DESIGN-1.6 §5.1 "Bell" / §1.7 "Bell" and "Reader access": both artists,
// ONE count definition shared by the badge and the popover header, the
// Needs-you group equal to the Connections capsule (same set, same count),
// clickable rows that switch artist, a control-free "Getting old" group for
// readers, a quiet line per artist, and "absent ≠ 0" when the capture queue
// is not readable in this build.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const MAX = { id: 'a622d8bb', name: 'Elias Thorne' };
const KIT = { id: '5e92973e', name: 'Delia Marsh' };
const row = (ttl, windowEnd, extra = {}) => ({ ttl, windowEnd, entity: null, stamp: null, act: { route: 'music' }, ...extra });
const QUEUE = {
  items: [
    { tier: 'required_missing', service: 'Apple Music', artists: [{ name: 'Delia Marsh', accountId: KIT.id }, { name: 'Elias Thorne', accountId: MAX.id }], reason: 'Age & gender are needed once they are 14 days old.' },
    { tier: 'overdue', service: 'Pandora', artists: [{ name: 'Elias Thorne', accountId: MAX.id }], reason: 'Not refreshed since Aug 23.' },
    { tier: 'optional', service: 'SubmitHub', artists: [{ name: 'Elias Thorne', accountId: MAX.id }], reason: 'Optional.' },
  ],
};

test('bell: covers both artists; ONE count (Needs you + unseen Worth knowing) printed by badge and header alike', async () => {
  const { buildBellModel, bellCount, needsYouCount } = await import(url('layout/bell-model.js'));
  const lanes = {
    [MAX.id]: { rows: [row('Amber Signal crossed 1,000 streams', '2026-09-21'), row('Older news', '2026-09-10')], tooSmall: 3 },
    [KIT.id]: { rows: [row('Delia reel jumped', '2026-09-20')], tooSmall: 1 },
  };
  const seen = { at: '2026-09-15T00:00:00Z', marks: { [MAX.id]: '2026-09-15' } };
  const m = buildBellModel({ artists: [MAX, KIT], lanes, queue: QUEUE, collectRole: 'writer', seen });
  assert.deepEqual(m.groups.map((g) => g.id), ['needs', 'worth']);
  assert.equal(m.groups[0].rows.length, 2, 'required + overdue; optional is not "needs you"');
  // 1.9 Task 21 fix round (R128): the Needs-you group reads urgentCaptures,
  // the sidebar's rule; on this queue (no shared key, nothing skipped) the raw
  // urgent tiers come to the same 2.
  assert.equal(needsYouCount(QUEUE), 2, 'the raw urgent tiers of this queue number the same 2 the group lists');
  const worth = m.groups[1].rows;
  assert.deepEqual(worth.map((r) => r.artistId), [MAX.id, KIT.id, MAX.id], 'round-robin in roster order (fairness)');
  assert.deepEqual(worth.map((r) => r.unseen), [true, true, false], 'seen marks are per artist');
  assert.equal(m.count, 2 + 2);
  assert.equal(bellCount(m), m.count);
  assert.equal(m.tooSmall, 4, 'the footer says how many were too small to alert on');

  const { renderShell } = await import(url('layout/shell.js'));
  const { capturesLeft } = await import(url('layout/bell-model.js'));
  // 1.9 Task 21 (F7, D6): the sidebar row prints capturesLeft's total (every
  // tier: 3), in the needs-you tone because 2 of them are urgent.
  const html = renderShell({ workspace: { artists: [MAX, KIT] }, route: 'today', activeArtistId: MAX.id, bodyHtml: '', themeMode: 'dark', theme: {}, bell: m, notifMenuOpen: true, connectionsCount: capturesLeft(QUEUE, { artistId: null }) });
  assert.match(html, /<span class="notif-badge" aria-hidden="true">4<\/span>/);
  // 2026-09-25 optimize-16 w1d fix round: the name says what the 4 adds up —
  // 2 Needs-you to-dos and 2 unseen Worth-knowing rows (to-dos are not "new").
  assert.match(html, /aria-label="Alerts, 2 need you, 2 new"/);
  assert.match(html, /<span class="bell-htitle">Alerts · both artists · since you looked Sep 1[45]<\/span>/);
  assert.match(html, /data-action="bell-mark-seen">Mark all seen</);
  assert.match(html, /<span class="sb-count" aria-hidden="true">3<\/span>/, 'the sidebar capsule prints every capture to do (1.9 Task 21)');
  // 2026-09-27 optimize-16: sidebar-zones REPLACES the plain "Connections"
  // row with its own capture-badge row once the count is real (shell.js
  // renderSidebarFooter/_captureBadgeRowHtml) — its accessible name is its
  // own label ("N captures to do"), not "Connections, N captures to do"
  // (that longer form is what the plain row prints when nothing is due and
  // it stays in place instead). Not a regression: the badge row still
  // dispatches the same route and prints the same count this test already
  // checks above.
  assert.match(html, /aria-label="3 captures to do, 2 need you"/);
  // Rows are clickable and switch artist.
  // 2026-09-27 optimize-16 figure-kit: each row is the kit's compactRow; its
  // body is ONE button that switches artist and opens the finding's home.
  assert.match(html, /<button type="button" class="fk-row-main" data-action="open-artist-at" data-artist-id="5e92973e" data-route="music">/);
  assert.match(html, /<button class="linkbtn" type="button" data-action="route" data-route="settings" data-section="alerts">Why\?<\/button>/);
});

test('bell: an unreadable queue omits Needs you (absent ≠ 0) and the Connections capsule disappears', async () => {
  const { buildBellModel, needsYouCount } = await import(url('layout/bell-model.js'));
  assert.equal(needsYouCount(null), null, 'not readable → null, never 0');
  assert.equal(needsYouCount({ items: [] }), 0);
  const m = buildBellModel({ artists: [MAX], lanes: { [MAX.id]: { rows: [], tooSmall: 0 } }, queue: null, collectRole: 'writer' });
  assert.ok(!m.groups.some((g) => g.id === 'needs'));
  assert.deepEqual(m.quiet, [{ artistId: MAX.id, text: 'Elias Thorne: nothing to report' }]);
  const u = buildBellModel({ artists: [KIT], lanes: {}, queue: null });
  assert.deepEqual(u.quiet.map((q) => q.text), ['Delia Marsh: alerts are not readable right now'], 'a failed lane read is said, not shown as quiet');
  const { renderShell } = await import(url('layout/shell.js'));
  for (const count of [null, 0]) {
    const html = renderShell({ workspace: { artists: [MAX] }, route: 'today', bodyHtml: '', themeMode: 'dark', theme: {}, connectionsCount: count });
    assert.doesNotMatch(html, /class="sb-count"/, `count ${count} draws no capsule`);
  }
});

test('bell: a reader gets a control-free "Getting old" group, no Needs you, and never a count for status', async () => {
  const { buildBellModel } = await import(url('layout/bell-model.js'));
  const lanes = { [MAX.id]: { rows: [row('Pitching statuses are 74 days old', '2026-09-01', { gap: true })], tooSmall: null } };
  const m = buildBellModel({ artists: [MAX, KIT], lanes, queue: QUEUE, collectRole: 'reader' });
  assert.deepEqual(m.groups.map((g) => g.id), ['old']);
  const old = m.groups[0];
  assert.equal(old.readOnly, true);
  assert.ok(old.rows.every((r) => r.target === null), 'no controls, no destinations');
  assert.ok(old.rows.some((r) => /ask whoever runs captures/.test(r.sub)));
  assert.equal(m.count, 0, 'status is not news');
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell({ workspace: { artists: [MAX, KIT] }, route: 'today', bodyHtml: '', themeMode: 'light', theme: {}, bell: m, notifMenuOpen: true, collectRole: 'reader' });
  const pop = html.slice(html.indexOf('id="notifmenu"'), html.indexOf('</section>', html.indexOf('id="notifmenu"')));
  assert.match(pop, /<h3 class="bell-gtitle">Getting old<\/h3>/);
  // The ⓘ (fk-tip) only reveals the full sentence; it is not a control.
  assert.doesNotMatch(pop, /<button(?![^>]*class="fk-tip")/, 'the reader group carries no control');
  assert.doesNotMatch(pop, /data-action=/, 'and no action of any kind');
  assert.doesNotMatch(html, /class="notif-badge"/);
});

test('bell: a writer with the queue sees a capture gap once — as Needs you, not again under Worth knowing', async () => {
  const { buildBellModel } = await import(url('layout/bell-model.js'));
  const lanes = { [MAX.id]: { rows: [row('SubmitHub not captured lately', '2026-09-01', { gap: true }), row('Real news', '2026-09-20')] } };
  const m = buildBellModel({ artists: [MAX], lanes, queue: QUEUE, collectRole: 'writer' });
  const worth = m.groups.find((g) => g.id === 'worth');
  assert.deepEqual(worth.rows.map((r) => r.text), ['Real news']);
  const noQueue = buildBellModel({ artists: [MAX], lanes, queue: null, collectRole: 'writer' });
  assert.equal(noQueue.groups.find((g) => g.id === 'worth').rows.length, 2, 'without the queue the gap stays visible');
});

test('bell: more than three Needs-you items collapse to one line that opens Connections', async () => {
  const { buildBellModel } = await import(url('layout/bell-model.js'));
  const items = Array.from({ length: 4 }, (_, i) => ({ tier: 'overdue', service: `S${i}`, artists: [], reason: 'x' }));
  const m = buildBellModel({ artists: [MAX], lanes: {}, queue: { items } });
  assert.equal(m.groups[0].collapsed, 'Captures to do: 4');
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell({ workspace: { artists: [MAX] }, route: 'today', bodyHtml: '', themeMode: 'dark', theme: {}, bell: m, notifMenuOpen: true });
  // 2026-09-27 optimize-16 figure-kit: one compact row — "Captures to do",
  // a count chip, and one "Open" pill to Connections.
  assert.match(html, /<span class="fk-row-title">Captures to do<\/span><span class="fk-row-fig"><span class="fk-chip fk-count">4<\/span>/);
  assert.match(html, /<button type="button" class="fk-row-act" data-action="route" data-route="connections" title="Open Connections">Open<\/button>/);
});

test('bell: "Mark all seen" moves each artist\'s mark to the newest window its lane holds; storage is per Mac', async () => {
  const { markAllSeen, loadBellSeen, saveBellSeen, BELL_SEEN_KEY } = await import(url('layout/bell-model.js'));
  const marks = markAllSeen({ [MAX.id]: { rows: [row('a', '2026-09-10'), row('b', '2026-09-21')] }, [KIT.id]: { rows: [] } }, '2026-09-25T10:00:00Z');
  // 2026-09-25 optimize-16 w1d fix round: the seen state carries a separate
  // `briefMarks` map (the weekly brief's week end), so a brief can never mark
  // an unseen finding as seen. No brief rows here → an empty briefMarks.
  assert.deepEqual(marks, { at: '2026-09-25T10:00:00Z', marks: { [MAX.id]: '2026-09-21' }, briefMarks: {} });
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  try {
    assert.deepEqual(loadBellSeen(), { at: null, marks: {}, briefMarks: {} });
    saveBellSeen(marks);
    assert.ok(store.has(BELL_SEEN_KEY));
    assert.deepEqual(loadBellSeen(), marks);
    store.set(BELL_SEEN_KEY, '{not json');
    assert.deepEqual(loadBellSeen(), { at: null, marks: {}, briefMarks: {} }, 'a corrupt mark reads as never looked');
  } finally { delete globalThis.localStorage; }
});

test('bell: every model string is escaped where the shell draws it', async () => {
  const { buildBellModel } = await import(url('layout/bell-model.js'));
  const evil = { id: 'x"1', name: '<img src=x onerror=1>' };
  const m = buildBellModel({ artists: [evil], lanes: { [evil.id]: { rows: [row('<b>boom</b>', '2026-09-21', { entity: '"q"' })] } } });
  const { renderShell } = await import(url('layout/shell.js'));
  const html = renderShell({ workspace: { artists: [evil] }, route: 'today', bodyHtml: '', themeMode: 'dark', theme: {}, bell: m, notifMenuOpen: true });
  assert.doesNotMatch(html, /<img src=x|<b>boom/);
  assert.match(html, /&lt;b&gt;boom&lt;\/b&gt;/);
  assert.match(html, /data-artist-id="x&quot;1"/);
});
