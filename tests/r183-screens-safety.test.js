'use strict';

// 1.8.3 safety-net screens: the sync dot, the Status warning cards, the Debug
// panel (Settings › Advanced › Sync details) and the undo button.
// Pure renders + handlers with a stubbed window.api. No window, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const rm = require('../electron/v2/read-models/status-read-model');

let N; let E; let SA; let SH; let V; let H; let ST; let ADV; let DG;
test.before(async () => {
  N = await import(url('adapters/sync-safety-normalize.js'));
  E = await import(url('adapters/edition-sync-adapter.js'));
  SA = await import(url('adapters/sync-safety-adapter.js'));
  ST = await import(url('adapters/status-adapter.js'));
  SH = await import(url('layout/shell.js'));
  V = await import(url('screens/status/view.js'));
  H = await import(url('screens/status/handlers.js'));
  DG = await import(url('screens/settings/sections/diagnostics.js'));
  ADV = await import(url('screens/settings/pages/advanced.js'));
});

const NAMES = new Map([['a1', 'Elias']]);
const P = 'artist:a1';
const ed = (safety) => ({ safety: { shrinkBlocks: [], shrinkWarnings: [], verifyFailures: [], localShrink: [], declined: [], ...safety } });
const AT = '2026-11-03T11:30:00.000Z';
const one = (input, key) => {
  const list = SA.safetyNoticesFrom({ artists: [{ id: 'a1', name: 'Elias' }], ...input });
  const hit = list.filter((n) => n.key === key);
  assert.equal(hit.length, 1, `exactly one ${key} card (got ${list.map((n) => n.key)})`);
  return hit[0];
};
const acts = (n) => (n.actions || []).map((a) => a.action);

// ── 1. dot ───────────────────────────────────────────────────────────────────

test('dot: off by default; paused wins; shrink blocks; crosscheck; waiting', () => {
  let d = SA.syncDotFrom({});
  assert.equal(d.state, 'off');
  assert.equal(d.label, 'Team sync: off');
  d = SA.syncDotFrom({ sync: { state: 'warn' }, flags: { ok: true, paused: { code: 'E_SYNC_PUBLISH_PAUSED' } } });
  assert.equal(d.state, 'paused');
  assert.equal(d.label, 'Team sync: paused by the team owner');
  d = SA.syncDotFrom({ sync: { state: 'ok' }, flags: { ok: true, paused: { code: 'E_SYNC_APP_TOO_OLD' } } });
  assert.equal(d.label, 'Team sync: paused until this Mac is updated');
  // 1.9 R3: an update waiting for a choice is held ("needs a look"), never "not working".
  assert.equal(SA.syncDotFrom({ sync: { state: 'ok' }, edition: ed({ shrinkBlocks: [{ partition: P, kept: null }] }) }).state, 'warn');
  assert.equal(SA.syncDotFrom({ sync: { state: 'ok' }, edition: ed({ shrinkBlocks: [{ partition: P, kept: '2026-11-01T00:00:00Z' }] }) }).state, 'warn');
  assert.equal(SA.syncDotFrom({ sync: { state: 'ok' }, crosscheck: { ok: true, partitions: [{ partition: P, agree: false, verdict: 'behind' }] } }).state, 'ok');
  assert.equal(SA.syncDotFrom({ sync: { state: 'ok' }, crosscheck: { ok: true, partitions: [{ partition: P, agree: false, verdict: 'count_drift' }] } }).state, 'warn');
  d = SA.syncDotFrom({ sync: { state: 'unknown', reason: 'waiting_first' } });
  assert.equal(d.state, 'off');
  assert.equal(d.label, 'Team sync: waiting for the first update');
  d = SA.syncDotFrom({ sync: { state: 'ok', direction: 'send', lastSentAt: new Date().toISOString() } });
  assert.equal(d.label, 'Team sync: working');
  assert.match(d.detail, /^Sent /);
  d = SA.syncDotFrom({ sync: { state: 'ok' }, edition: ed({ verifyFailures: [{ serverKey: 'k1', kind: 'bundle' }] }) });
  assert.equal(d.state, 'warn');
  assert.equal(d.count, 1);
  assert.equal(d.detail, '1 card on Status explains what to do');
});

const SHELL_ARGS = {
  workspace: { artists: [{ id: 'a622d8bb', name: 'Elias Thorne', postCount: 1 }], user: { name: 'Alec Marinov', role: 'Admin' } },
  route: 'today', activeArtistId: 'a622d8bb', bodyHtml: '<p>b</p>', themeMode: 'dark', theme: { mode: 'dark' },
  notice: null, activity: null, org: { id: 'o', name: 'Fanmetrics' },
};
test('dot: the shell badge, its accessible name, escaping, and the off guard', () => {
  const html = SH.renderShell({ ...SHELL_ARGS, syncDot: { state: 'warn', label: 'Team sync: needs a look', detail: '' } });
  const btn = html.slice(html.indexOf('id="acctbtn"'), html.indexOf('</button>', html.indexOf('id="acctbtn"')));
  // 1.9 Plan B Task 16: the dot is K18 (kit-sync); the old state 'warn' draws the held tone.
  assert.ok(btn.includes('<span class="kit-sync kit-sync--held" aria-hidden="true"><span class="kit-sync__mark kit-sync-shape--pause"></span></span>'));
  assert.ok(btn.includes('aria-label="Account menu. Team sync: needs a look"'));
  const none = SH.renderShell({ ...SHELL_ARGS, syncDot: null });
  assert.ok(!none.includes('kit-sync'));
  assert.ok(none.includes('aria-label="Account menu"'));
  const bad = SH.renderShell({ ...SHELL_ARGS, syncDot: { state: 'bad', label: '<img src=x onerror=alert(1)>', detail: '' } });
  assert.ok(!bad.includes('<img src=x'));
  assert.ok(bad.includes('&lt;img'));
  assert.ok(!SH.renderShell({ ...SHELL_ARGS, syncDot: { state: 'off', label: 'x', detail: '' } }).includes('kit-sync'));
  const menu = SH.renderShell({ ...SHELL_ARGS, accountMenuOpen: true, identity: { signedIn: true, email: 'a@b.c' }, syncDot: { state: 'bad', label: 'Team sync: not working', detail: '2 cards on Status explain what to do' } });
  assert.ok(menu.includes('class="acct-safety"') && menu.includes('Open Status') && menu.includes('data-route="status"'));
});

test('dot: css partial is calm (no keyframes), has the paused ring and the reduced-motion rule', () => {
  const css = read('renderer/social/styles/21-status-safety.css');
  // 1.9 Plan B Task 16: the shapes are K18's (13-kit-sync-dot.css); paused and
  // held draw the pause mark there, and this file only places the dot.
  assert.match(css, /#acctbtn \.kit-sync\b/);
  const kitCss = read('renderer/social/styles/13-kit-sync-dot.css');
  assert.match(kitCss, /\.kit-sync-shape--pause/);
  assert.doesNotMatch(kitCss, /@keyframes|animation\s*:/);
  assert.doesNotMatch(css, /@keyframes|animation\s*:/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(css, /cubic-bezier\(/);
});

// ── 2. cards ─────────────────────────────────────────────────────────────────

test('normalize: keeps the five safety lists; drops bad partitions', () => {
  const s = E.normalizeEditionStatus({ role: 'reader' }).safety;
  for (const k of ['shrinkBlocks', 'shrinkWarnings', 'verifyFailures', 'localShrink', 'declined']) assert.deepEqual(s[k], []);
  const full = E.normalizeEditionStatus({
    role: 'writer',
    shrinkBlocks: [{ partition: P, serverKey: 'sk', lost: 30, pct: 40, kept: null, at: AT }, { partition: '../x' }],
    publisher: { shrinkWarnings: { [P]: { partition: P, blocked: false, acked: false, lost: 5, pct: 30 } } },
    serviceEditions: {
      publisher: { partitions: { 'artist:a2:spotify': { error: { code: 'E_EDITION_SHRINK_LOCAL' } } } },
      receiver: { partitions: { 'srv:key1': { localPartition: 'artist:a3', lastError: { code: 'E_EDITION_DECLINED' } } } },
    },
  }).safety;
  assert.equal(full.shrinkBlocks.length, 1);
  assert.equal(full.shrinkBlocks[0].partition, P);
  assert.equal(full.localShrink.length, 2);
  assert.deepEqual(full.localShrink.find((x) => x.partition === 'artist:a2:spotify'), { partition: 'artist:a2:spotify', blocked: true, acked: false, mode: 'enforce', lost: null, pct: null, at: null });
  assert.equal(full.declined[0].serverKey, 'srv:key1');
  assert.equal(full.declined[0].partition, 'artist:a3');
  assert.deepEqual(N.normalizeSafety(null).declined, []);
});

test('labels: partitionLabel', () => {
  assert.equal(SA.partitionLabel('artist:a1:spotify', NAMES), 'Elias · Spotify');
  assert.equal(SA.partitionLabel('org', NAMES), 'Team');
  assert.equal(SA.partitionLabel('artist:zz', NAMES), 'An artist');
});

test('cards: every card has its key, tone, figure, exact line and button actions', () => {
  const flags = (o) => ({ ok: true, ...o });
  let n = one({ flags: flags({ paused: { code: 'E_SYNC_PUBLISH_PAUSED' } }) }, 'paused');
  assert.equal(n.tone, 'warn'); assert.equal(n.figure, 'Sharing paused');
  assert.equal(n.line, 'The team owner paused sharing. Nothing is sent or received until it is turned back on.');
  n = one({ flags: flags({ paused: { code: 'E_SYNC_APP_TOO_OLD' }, minAppVersion: '1.8.3' }) }, 'paused');
  assert.equal(n.tone, 'bad'); assert.equal(n.figure, 'Update needed');
  assert.equal(n.line, 'This version is older than the team allows, so sharing waits. Update to 1.8.3 or newer.');
  assert.deepEqual(n.action, { run: 'check-update', label: 'Update app' });

  n = one({ edition: ed({ verifyFailures: [{ serverKey: 'k1', kind: 'bundle', at: AT }] }) }, 'verify:k1');
  assert.equal(n.tone, 'bad'); assert.equal(n.figure, 'Team reorganization');
  assert.equal(n.line, 'The team’s update for this artist didn’t check out after saving, so it wasn’t kept.');
  assert.deepEqual(n.action, { run: 'edition-check', label: 'Check now' });

  n = one({ edition: ed({ shrinkBlocks: [{ partition: P, lost: 30, pct: 40, kept: null }] }) }, `shrink-block:${P}`);
  assert.equal(n.tone, 'bad'); assert.equal(n.figure, 'Elias');
  assert.equal(n.line, 'The team’s update would have removed a lot from this Mac, so it was not used yet. Review it first.');
  assert.equal(n.tip, '30 rows fewer than this Mac has now (40.0%). This Mac’s numbers stay as they are until you choose.');
  assert.deepEqual(acts(n), ['status-safety-keep', 'status-safety-accept']);
  assert.equal(n.actions[1].primary, true);
  n = one({ edition: ed({ shrinkBlocks: [{ partition: P, kept: '2026-11-01T00:00:00Z' }] }) }, `shrink-block:${P}`);
  assert.equal(n.tone, 'info');
  assert.equal(n.line, 'You kept this Mac’s numbers. The team’s smaller update stays set aside until a newer one arrives.');
  assert.deepEqual(acts(n), ['status-safety-accept']);

  n = one({ edition: ed({ localShrink: [{ partition: P, blocked: true, acked: false, lost: 9, pct: 50 }] }) }, `shrink-local:${P}`);
  assert.equal(n.tone, 'bad');
  assert.equal(n.line, 'This Mac’s numbers got much smaller since the last share, so they were held back. Review them before sharing.');
  assert.equal(n.tip, '9 rows fewer than the last share (50.0%). Nothing was sent for Elias.');
  assert.deepEqual(acts(n), ['status-safety-share']);
  n = one({ edition: ed({ localShrink: [{ partition: P, blocked: false, acked: false }] }) }, `shrink-local:${P}`);
  assert.equal(n.tone, 'warn');
  assert.equal(n.line, 'This Mac’s numbers got much smaller since the last share, and they were shared anyway. Check them before sharing again.');
  assert.equal(n.tip, 'Nothing was sent for Elias.');
  assert.equal(n.actions, undefined);

  n = one({ edition: ed({ declined: [{ serverKey: 'SERVER-KEY', partition: P }] }) }, 'declined:SERVER-KEY');
  assert.equal(n.tone, 'warn');
  assert.equal(n.line, 'This Mac set aside the team’s latest numbers. You can still choose to use them.');
  assert.deepEqual(acts(n), ['status-safety-declined']);
  assert.equal(n.actions[0].partition, 'SERVER-KEY');

  n = one({ edition: ed({ shrinkWarnings: [{ partition: P, lost: 4, pct: 30, at: AT }] }) }, `shrink-warn:${P}`);
  assert.equal(n.tone, 'warn');
  assert.equal(n.line, 'The team’s update was used, but it removed a lot from this Mac. Check it; the copy saved before it can bring it back.');
  assert.deepEqual(acts(n), ['status-safety-keep', 'status-safety-undo']);
  assert.equal(n.actions[0].label, 'Looks right');
  assert.equal(n.actions[1].label, 'Undo this update…');

  n = one({ crosscheck: { ok: true, at: AT, partitions: [
    { partition: P, agree: false, verdict: 'count_drift', local: { rows: 1200 }, team: { rows: 1300 } },
    { partition: 'org', agree: false, verdict: 'hash_drift' },
  ] } }, 'crosscheck');
  assert.equal(n.figure, '2 artists differ');
  assert.equal(n.line, 'Today’s count check found numbers on this Mac that differ from the team’s.');
  assert.match(n.tip, /^Elias: this Mac 1,200 rows, team 1,300\. Team: same counts, different contents\. Checked \d\d:\d\d\.$/);
  assert.deepEqual(acts(n), ['status-safety-xcheck']);

  n = one({ flags: flags({ team: { mismatch: true, thisMacBehind: true, devices: [{ label: 'Al', appVersion: '1.8.3', isMe: false }, { appVersion: '1.8.2', isMe: true }] } }) }, 'versions');
  assert.equal(n.tone, 'warn'); assert.equal(n.line, 'This Mac runs an older version than another Mac on the team.');
  assert.equal(n.tip, 'Al: 1.8.3 · This Mac: 1.8.2');
  assert.deepEqual(n.action, { run: 'check-update', label: 'Update app' });
  n = one({ flags: flags({ team: { mismatch: true, thisMacBehind: false, devices: [] } }) }, 'versions');
  assert.equal(n.tone, 'info'); assert.equal(n.action, null);

  n = one({ flags: flags({ capturePaused: true }) }, 'capture-paused');
  assert.equal(n.tone, 'info'); assert.equal(n.line, 'The team owner paused streaming captures for now.');
});

test('crosscheck card pluralises a single differing artist', () => {
  const n = one({ crosscheck: { ok: true, at: AT, partitions: [
    { partition: P, agree: false, verdict: 'count_drift', local: { rows: 1200 }, team: { rows: 1300 } },
  ] } }, 'crosscheck');
  assert.equal(n.figure, '1 artist differs');
});

test('cards: crosscheck lag/pins never raise a card; E_NOT_READY builds none', () => {
  const lag = SA.safetyNoticesFrom({ crosscheck: { ok: true, partitions: ['behind', 'local_change', 'missing'].map((v) => ({ partition: P, agree: false, verdict: v })) } });
  assert.equal(lag.length, 0);
  const nr = SA.safetyNoticesFrom({ flags: { ok: false, code: 'E_NOT_READY' }, crosscheck: { ok: false, code: 'E_NOT_READY' } });
  assert.deepEqual(nr, []);
});

test('cards: confirm text/action for accept, share, declined, undo; busy; hostile names', () => {
  let n = one({ edition: ed({ shrinkBlocks: [{ partition: P, kept: null }] }), confirm: `accept:${P}` }, `shrink-block:${P}`);
  assert.equal(n.confirm.text, 'Use the team’s smaller update for Elias? A copy of this Mac’s data is saved first, so you can undo it.');
  assert.equal(n.confirm.action, 'status-safety-accept-confirm');
  assert.equal(n.confirm.label, 'Use the team’s update');
  n = one({ edition: ed({ localShrink: [{ partition: P, blocked: true }] }), confirm: `share:${P}` }, `shrink-local:${P}`);
  assert.equal(n.confirm.action, 'status-safety-share-confirm');
  assert.equal(n.confirm.text, 'Share Elias with the team even though it is much smaller? Teammates’ Macs save a copy before they take it in.');
  n = one({ edition: ed({ declined: [{ serverKey: 'SERVER-KEY', partition: P }] }), confirm: 'declined:SERVER-KEY' }, 'declined:SERVER-KEY');
  assert.equal(n.confirm.action, 'status-safety-declined-confirm');
  assert.equal(n.confirm.partition, 'SERVER-KEY');
  const w = ed({ shrinkWarnings: [{ partition: P, at: AT }] });
  n = one({ edition: w, confirm: `undo:${P}` }, `shrink-warn:${P}`);
  assert.equal(n.confirm, null, 'no copy found → no question');
  n = one({ edition: w, confirm: `undo:${P}`, undoPick: { name: 'a', date: '3 Nov 2026', time: '10:00' } }, `shrink-warn:${P}`);
  assert.match(n.confirm.text, /^Undo the team update for Elias\? This Mac goes back to the copy saved 3 Nov 2026 at 10:00, just before it arrived, and Fanmetrics restarts\./);
  assert.equal(n.confirm.label, 'Undo and restart');
  assert.equal(n.confirm.action, 'status-safety-undo-confirm');
  n = one({ edition: ed({ shrinkBlocks: [{ partition: P, kept: null }] }), busy: `accept:${P}` }, `shrink-block:${P}`);
  assert.equal(n.busy, true);
  assert.equal(SA.isSafetyKey('shrink-block:artist:a1'), true);
  assert.equal(SA.isSafetyKey('hold'), false);
});

const GB = 1024 * 1024 * 1024;
function rawStatus() {
  return rm.buildStatus({
    nowMs: Date.parse('2026-09-30T18:00:00Z'), collector: { artists: [] },
    settings: { autoScrapeEnabled: true, autoScrapeHour: 6, workspaceTimezone: 'UTC' }, schedulerState: {}, scheduledRuns: [],
    backups: { newest: { at: '2026-09-30T17:00:00Z', bytes: GB, tag: 'manual' }, count: 2 },
    disk: { freeBytes: 500 * GB, totalBytes: 1000 * GB, appDataBytes: GB }, updater: { state: 'idle', currentVersion: '1.8.3' }, version: '1.8.3',
  });
}
function vmWith(extra) {
  return ST.buildStatusVM({ raw: rawStatus(), sync: { state: 'ok' }, role: 'writer', nowMs: Date.now(), extraNotices: extra });
}

test('dot vs Status headline: the dot counts cards, never a "things" number the headline contradicts', () => {
  const edition = ed({ shrinkBlocks: [{ partition: P, kept: null }], shrinkWarnings: [{ partition: 'artist:a2' }], verifyFailures: [{ serverKey: 'k1', kind: 'bundle' }] });
  const cards = SA.safetyNoticesFrom({ edition, artists: [{ id: 'a1', name: 'Elias' }] });
  assert.equal(cards.filter((n) => n.tone !== 'info').length, 3);
  const dot = SA.syncDotFrom({ sync: { state: 'ok' }, edition });
  const vm = ST.buildStatusVM({ raw: rawStatus(), sync: { state: 'ok' }, role: 'writer', nowMs: Date.now(), edition, extraNotices: cards });
  const shown = vm.notices.filter((n) => SA.isSafetyKey(n.key) && n.tone !== 'info').length;
  console.log(`dot: "${dot.label} · ${dot.detail}" | status: "${vm.verdict.title}" (${vm.verdict.summary.map((p) => `${p.n} ${p.words}`).join(' · ')}) | cards: ${shown}`);
  // The headline still counts rows (all sync cards fold into the one Team sync row).
  assert.equal(vm.rows.find((r) => r.key === 'sync').state, 'warn');
  assert.match(vm.verdict.title, /^\d+ things? to look at$/);
  // The dot names a count Status really shows: the cards.
  assert.equal(dot.count, shown);
  assert.equal(dot.detail, `${shown} cards on Status explain what to do`);
  assert.doesNotMatch(dot.detail, /thing/);
});

test('view: two buttons in sta-sf-two, second primary, partition on both; hostile text escaped', () => {
  const HOSTILE = '<img src=x onerror=alert(1)>';
  const cards = SA.safetyNoticesFrom({ edition: ed({ shrinkBlocks: [{ partition: P, kept: null }] }), artists: [{ id: 'a1', name: HOSTILE }] });
  const html = V.renderStatus(vmWith(cards), { loading: false, error: '', sheet: null, tools: {}, open: null });
  const sec = html.slice(html.indexOf('data-notice="shrink-block:artist:a1"'));
  const card = sec.slice(0, sec.indexOf('</section>'));
  assert.ok(card.includes('data-safety="1"'));
  assert.ok(card.includes('<div class="sta-fix sta-sf-two">'));
  const btns = [...card.matchAll(/<button type="button" class="([^"]+)" data-action="([^"]+)" data-partition="artist:a1">/g)];
  assert.deepEqual(btns.map((b) => b[2]), ['status-safety-keep', 'status-safety-accept']);
  assert.equal(btns[0][1], 'btn');
  assert.equal(btns[1][1], 'btn primary');
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x'));
  // card G busy label
  const g = SA.safetyNoticesFrom({ crosscheck: { ok: true, partitions: [{ partition: P, agree: false, verdict: 'hash_drift' }] }, busy: 'xcheck' });
  assert.match(V.renderStatus(vmWith(g), { loading: false, error: '', sheet: null, tools: {}, open: null }), /disabled aria-busy="true">Comparing…<\/button>/);
});

test('words: result messages', () => {
  assert.equal(SA.safetyResultMessage('keep', { ok: false, code: 'E_DB_READ_ONLY' }, 'Elias'), 'This Mac’s data is read-only right now. Nothing was changed.');
  assert.equal(SA.safetyResultMessage('xcheck', { ok: true, verdict: 'match' }), 'Compared with the team. Everything matches.');
  assert.equal(SA.safetyResultMessage('xcheck', { ok: true, verdict: 'hash_drift' }), 'Compared with the team. Some numbers still differ.');
  assert.equal(SA.safetyResultMessage('accept', { ok: true }, 'Elias'), 'Using the team’s update for Elias. It arrives in a moment.');
  assert.equal(SA.safetyResultMessage('keep', { ok: false }, 'Elias'), 'That didn’t work. Nothing was changed.');
  assert.equal(SA.safetyResultMessage('keep', { ok: false, message: 'Custom.' }, 'Elias'), 'Custom.');
});

test('words: card lines equal the sentences in main (sync-words.js)', () => {
  const W = require('../electron/v2/sync/sync-words.js');
  const fix = (s) => String(s).replace(/'/g, '’');
  const line = (safety) => SA.safetyNoticesFrom({ edition: ed(safety) })[0].line;
  const cases = [
    [W.wordsFor('E_EDITION_VERIFY'), line({ verifyFailures: [{ serverKey: 'k', kind: 'x' }] })],
    [W.wordsFor('E_EDITION_SHRINK'), line({ shrinkBlocks: [{ partition: P, kept: null }] })],
    [W.wordsFor('E_EDITION_SHRINK_LOCAL'), line({ localShrink: [{ partition: P, blocked: true }] })],
    [W.wordsFor('E_EDITION_SHRINK_LOCAL', { mode: 'warn' }), line({ localShrink: [{ partition: P, blocked: false, acked: false }] })],
    [W.wordsFor('E_EDITION_DECLINED'), line({ declined: [{ serverKey: 'k', partition: P }] })],
    [W.wordsFor('E_EDITION_SHRINK', { mode: 'warn' }), line({ shrinkWarnings: [{ partition: P }] })],
  ];
  for (const [main, card] of cases) {
    assert.notEqual(main, W.GENERIC);
    assert.equal(card, fix(main));
  }
});

// ── handlers ─────────────────────────────────────────────────────────────────

function mkCtx(over = {}) {
  const log = { repaints: 0, reloads: 0 };
  const ctx = {
    statusData: { raw: rawStatus(), syncConfirm: null, syncBusy: null, ...over },
    workspace: { artists: [{ id: 'a1', name: 'Elias' }] },
    _render: () => { log.repaints += 1; },
    _rerenderWithLoad: async () => { log.reloads += 1; },
  };
  return { ctx, log };
}
const tgt = (partition) => ({ dataset: { partition } });

test('handlers: keep calls shrinkKeep once; accept needs its question; applyDeclined takes ONE argument', async () => {
  const calls = [];
  globalThis.window = { api: { sync: {
    shrinkKeep: async (p) => { calls.push(['keep', p]); return { ok: true }; },
    shrinkAccept: async (p) => { calls.push(['accept', p]); return { ok: true, checking: true }; },
    publishAnyway: async (p) => { calls.push(['share', p]); return { ok: true }; },
    applyDeclined: async (...a) => { calls.push(['declined', ...a]); return { ok: true }; },
    crosscheck: async (...a) => { calls.push(['xcheck', ...a]); return { ok: true, verdict: 'match' }; },
  } } };
  try {
    const { ctx } = mkCtx();
    await H.actions['status-safety-keep'](tgt(P), ctx, 'click');
    assert.deepEqual(calls, [['keep', P]]);
    assert.equal(ctx.statusData.syncBusy, null);
    await H.actions['status-safety-accept-confirm'](tgt(P), ctx, 'click');
    assert.equal(calls.length, 1, 'no question, no call');
    H.actions['status-safety-accept'](tgt(P), ctx, 'click');
    assert.equal(ctx.statusData.syncConfirm, `accept:${P}`);
    await H.actions['status-safety-accept-confirm'](tgt('artist:other'), ctx, 'click');
    assert.equal(calls.length, 1, 'only the question that is showing');
    await H.actions['status-safety-accept-confirm'](tgt(P), ctx, 'click');
    assert.deepEqual(calls[1], ['accept', P]);
    assert.equal(ctx.statusData.syncConfirm, null);
    H.actions['status-safety-share'](tgt(P), ctx, 'click');
    await H.actions['status-safety-share-confirm'](tgt(P), ctx, 'click');
    assert.deepEqual(calls[2], ['share', P]);
    H.actions['status-safety-declined'](tgt('artist:SERVER-KEY'), ctx, 'click');
    await H.actions['status-safety-declined-confirm'](tgt('artist:SERVER-KEY'), ctx, 'click');
    assert.deepEqual(calls[3], ['declined', 'artist:SERVER-KEY']);
    await H.actions['status-safety-xcheck'](tgt(null), ctx, 'click');
    assert.deepEqual(calls[4], ['xcheck', { force: true }]);
    H.actions['status-safety-accept'](tgt('../x'), ctx, 'click');
    assert.equal(ctx.statusData.syncConfirm, null, 'a malformed partition never opens a question');
  } finally { delete globalThis.window; }
});

test('handlers: Escape returns focus to the button that asked', () => {
  const state = { statusData: { syncConfirm: 'share:artist:a1', syncBusy: null } };
  assert.deepEqual(H.statusEscape(state), { focus: '[data-action="status-safety-share"][data-partition="artist:a1"]' });
  assert.equal(state.statusData.syncConfirm, null);
});

// ── 3. debug panel ───────────────────────────────────────────────────────────

const plain = (h) => h.replace(/&nbsp;|\u00a0/g, ' ');
function advCtx(sd) { return { settingsChassis: { syncDebug: sd }, _render: () => {}, _rerenderWithLoad: async () => {} }; }

test('debug: the group sits after "This build"; not-running still offers Save', () => {
  const ctx = advCtx({ snap: { ok: false, code: 'E_NOT_READY' }, flags: null, cc: null });
  const html = ADV.renderAdvancedPage({}, ctx);
  assert.ok(html.indexOf('data-panel="adv-syncdebug"') > html.indexOf('data-panel="adv-build"'));
  assert.ok(plain(html).includes('Not running'));
  assert.ok(html.includes('data-action="sn-diag-save"'));
});

test('debug: five newest errors, escaped; send disabled with a reason', () => {
  const errs = Array.from({ length: 7 }, (_, i) => ({ at: `2026-11-0${i + 1}T10:00:00.000Z`, kind: 'k', code: 'E_X', partition: 'org', seq: i, words: i === 6 ? '<b>x</b>' : `problem ${i}` }));
  const html = DG.syncDebugRows({}, advCtx({
    snap: { ok: true, role: 'reader', heartbeat: {}, holds: [], shrinkWarnings: [], verifyFailures: [], declined: [], errors: errs },
    flags: { ok: true, diagUploadAllowed: false, shrinkMode: 'enforce', verifyMode: 'warn' }, cc: { ok: false, code: 'E_XCHECK_NOT_RUN' },
  }));
  assert.equal((html.match(/<li>/g) || []).length, 5);
  assert.ok(html.indexOf('&lt;b&gt;x&lt;/b&gt;') < html.indexOf('problem 5'), 'newest first');
  assert.ok(!html.includes('<b>x</b>'));
  assert.match(html, /<button class="sn-btn" type="button" data-action="sn-diag-send" disabled title="The team owner has not turned on diagnostics sharing\.">/);
  assert.ok(plain(html).includes('Size check: holds back · After-save check: warns'));
  assert.ok(plain(html).includes('Not run yet today'));
});

test('debug: send/save carry the right arguments; only the file NAME is shown; crosscheck forces once', async () => {
  const sent = []; const xc = [];
  globalThis.window = { api: {
    diagnostics: { send: async (a) => { sent.push(a); return { ok: true, uploaded: a.upload, fileName: 'SA-diag.zip', message: 'Saved on your Desktop.' }; } },
    sync: { crosscheck: async (a) => { xc.push(a); return { ok: true, verdict: 'match' }; } },
  } };
  try {
    const ctx = advCtx({ snap: { ok: true, role: 'writer' }, flags: null, cc: null, note: '' });
    DG.diagnosticsSectionActions['sn-diag-note']({ value: 'hello' }, ctx, 'input');
    assert.equal(ctx.settingsChassis.syncDebug.note, 'hello');
    await DG.diagnosticsSectionActions['sn-diag-send']({}, ctx, 'click');
    assert.deepEqual(sent[0], { note: 'hello', upload: true });
    assert.equal(ctx.settingsChassis.syncDebug.note, '', 'note cleared once uploaded');
    assert.equal(ctx.settingsChassis.syncDebug.result, 'Saved on your Desktop. File: SA-diag.zip');
    await DG.diagnosticsSectionActions['sn-diag-save']({}, ctx, 'click');
    assert.deepEqual(sent[1], { note: '', upload: false });
    const html = DG.syncDebugRows({}, ctx);
    assert.ok(html.includes('File: SA-diag.zip'));
    assert.ok(!html.includes('/Users/'));
    await DG.diagnosticsSectionActions['sn-sync-crosscheck']({}, ctx, 'click');
    assert.deepEqual(xc, [{ force: true }]);
    const busy = DG.syncDebugRows({}, advCtx({ snap: { ok: true, role: 'writer' }, flags: null, cc: { ok: true, at: AT, partitions: [] }, busy: 'xcheck' }));
    assert.ok(busy.includes('Comparing…'));
  } finally { delete globalThis.window; }
});

// ── 4. undo ──────────────────────────────────────────────────────────────────

test('undo: pickPreApplyCopy picks the newest valid pre-apply copy before the update', () => {
  const list = { ok: true, backups: [
    { name: 'a', kind: 'pre-apply', at: '2026-11-03T10:00:00.000Z' },
    { name: 'b', kind: 'pre-apply', at: '2026-11-03T12:00:00.000Z' },
    { name: 'c', kind: 'nightly', at: '2026-11-03T11:00:00.000Z' },
  ] };
  assert.equal(SA.pickPreApplyCopy(list, '2026-11-03T11:30:00.000Z').name, 'a');
  assert.equal(SA.pickPreApplyCopy(list, null), null);
  const bad = { ok: true, backups: [{ name: 'd', kind: 'pre-apply', at: '2026-11-03T11:00:00.000Z', damaged: true }, { name: 'e', kind: 'pre-apply', at: '2026-11-03T11:10:00.000Z', newer: true }] };
  assert.equal(SA.pickPreApplyCopy(bad, '2026-11-03T11:30:00.000Z'), null);
});

test('undo: the Backups sheet names a pre-apply copy "Before team update"', () => {
  const sheet = ST.backupSheetVM({ open: true, list: { ok: true, backups: [{ name: 'x.sqlite', kind: 'pre-apply', at: '2026-11-03T10:00:00.000Z', bytes: 1000 }] } });
  assert.match(JSON.stringify(sheet), /Before team update/);
});

test('undo: needs a copy, then a confirm, then restores exactly that copy and does not touch applyDeclined', async () => {
  const restores = []; const declined = [];
  let backups = [];
  globalThis.window = { api: {
    backup: { list: async () => ({ ok: true, backups }), restore: async (a) => { restores.push(a); return { ok: true }; } },
    sync: { applyDeclined: async (...a) => { declined.push(a); return { ok: true }; } },
  } };
  try {
    const { ctx } = mkCtx({ edition: ed({ shrinkWarnings: [{ partition: P, at: '2026-11-03T11:30:00.000Z' }] }) });
    await H.actions['status-safety-undo'](tgt(P), ctx, 'click');
    assert.equal(ctx.statusData.syncConfirm, null, 'no copy → no question');
    backups = [{ name: 'a', kind: 'pre-apply', at: '2026-11-03T11:29:50.000Z' }];
    await H.actions['status-safety-undo'](tgt(P), ctx, 'click');
    assert.equal(ctx.statusData.syncConfirm, `undo:${P}`);
    assert.equal(ctx.statusData.undoPick.name, 'a');
    const card = one({ edition: ctx.statusData.edition, confirm: ctx.statusData.syncConfirm, undoPick: ctx.statusData.undoPick }, `shrink-warn:${P}`);
    assert.match(card.confirm.text, /just before it arrived/);
    assert.equal(restores.length, 0, 'nothing restored before the confirm');
    await H.actions['status-safety-undo-confirm'](tgt(P), ctx, 'click');
    assert.deepEqual(restores, [{ name: 'a', confirm: true }]);
    assert.equal(declined.length, 0);
  } finally { delete globalThis.window; }
});
