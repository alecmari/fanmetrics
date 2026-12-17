'use strict';

// fix16 w-ui — the renderer half of tonight's cross-team wiring:
//   · Status: the demotion-hold card ("2 artists held", backup path behind ⓘ,
//     "Use the team's data" → window.api.sync.releaseDemotionHold()), plain
//     warnings for the five partition refusals (a collision offers
//     "Replace this Mac's copy with the team's" → resetPartitionFromTeam), and
//     the publisher's nextRetryAt said quietly on the Team sync row;
//   · the Restore sheet names the 'demotion' and 'rejoin' copies and marks
//     damaged ones;
//   · a reader loses regroup / link-release / import-setup and the capture
//     doors (render, CSS and dispatcher), and the workspace transfer imports;
//   · app.js refreshRole binds the role to the org and the account.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HOSTILE = '<img src=x onerror=alert(1)>"\'&';
const NOW = Date.parse('2026-10-01T12:00:00Z');
const UUID_A = '11111111-2222-4333-8444-555555555555';
const UUID_B = '66666666-7777-4888-9999-aaaaaaaaaaaa';

function readerRaw({ hold = null, partitions = {} } = {}) {
  return {
    role: 'reader',
    publisher: { state: 'idle', partitions: {}, pending: [] },
    receiver: { cursor: null, lastCheckAt: '2026-10-01T11:00:00Z', lastError: null, partitions },
    heartbeat: { state: 'ok', beats: 3 },
    writerLabel: 'Alec',
    demotionHold: hold,
  };
}

function rawRows() {
  return { rows: [{ key: 'backups', state: 'ok' }, { key: 'disk', state: 'ok' }, { key: 'app', state: 'ok', version: '1.6.0' }], notify: { enabled: true } };
}

let A; let SA; let V; let C;
test.before(async () => {
  A = await import(R('adapters/edition-sync-adapter.js'));
  SA = await import(R('adapters/status-adapter.js'));
  V = await import(R('screens/status/view.js'));
  C = await import(R('state/collect-role.js'));
});

// ── edition adapter: pure shaping ────────────────────────────────────────────

test('edition adapter: the hold, the refused partitions and the retry time are shaped, never invented', () => {
  const st = A.normalizeEditionStatus(readerRaw({
    hold: { kind: 'demotion', partitions: ['artist:a1', 'artist:a2', 7], unknown: false, backupPath: '/b/before-reader-1.sqlite', diff: { x: 1 } },
    partitions: {
      [`artist:${UUID_A}`]: { localPartition: 'artist:a1', lastError: { code: 'E_EDITION_COLLISION' } },
      [`artist:${UUID_B}`]: { localPartition: 'artist:a2', lastError: { code: 'E_EDITION_FK' } },
      org: { localPartition: 'org', lastError: { code: 'E_EDITION_SIG' } },
    },
  }));
  assert.deepEqual(st.demotionHold.partitions, ['artist:a1', 'artist:a2']);
  assert.equal(st.demotionHold.kind, 'demotion');
  const att = A.editionAttentionFrom(st);
  assert.deepEqual(att.hold.artists, ['artist:a1', 'artist:a2']);
  assert.equal(att.hold.backupPath, '/b/before-reader-1.sqlite');
  // Only the five plain-word refusals; the receiver key is what resetPartitionFromTeam takes.
  assert.deepEqual(att.problems.map((p) => [p.partition, p.code]), [[`artist:${UUID_A}`, 'E_EDITION_COLLISION'], [`artist:${UUID_B}`, 'E_EDITION_FK']]);
  assert.equal(att.retryAt, null, 'a reader has no publisher retry');
  assert.equal(A.editionAttentionFrom(null).hold, null);
  assert.equal(A.normalizeEditionStatus({ ...readerRaw(), demotionHold: 'x' }).demotionHold, null);

  const w = A.normalizeEditionStatus({ role: 'writer', publisher: { state: 'error', lastPublishAt: '2026-10-01T10:00:00Z', nextRetryAt: '2026-10-01T14:05:00', partitions: {}, pending: [] }, receiver: {}, heartbeat: { state: 'ok' } });
  assert.equal(A.editionAttentionFrom(w).retryAt, '2026-10-01T14:05:00');
  assert.equal(A.statusSyncFrom(w, { now: NOW }).retryAt, '2026-10-01T14:05:00');
  const none = A.normalizeEditionStatus({ role: 'writer', publisher: { state: 'idle', lastPublishAt: '2026-10-01T10:00:00Z' }, receiver: {}, heartbeat: { state: 'ok' } });
  assert.equal('retryAt' in A.statusSyncFrom(none, { now: NOW }), false, 'no retry, no field');
});

// ── Status: notices ──────────────────────────────────────────────────────────

test('status: the hold card is figure first, one line, backup path behind ⓘ, and one action', () => {
  const edition = A.normalizeEditionStatus(readerRaw({ hold: { kind: 'demotion', partitions: ['artist:a1', 'artist:a2'], backupPath: '/Backups/before-reader.sqlite' } }));
  const [n] = SA.syncNoticesFrom({ edition, artists: [{ id: 'a1', name: 'Elias' }] });
  assert.equal(n.key, 'hold');
  assert.equal(n.figure, '2 artists held');
  assert.equal(n.line.split('. ').length, 1, 'one line');
  assert.match(n.tip, /\/Backups\/before-reader\.sqlite/);
  assert.deepEqual(n.action, { action: 'status-sync-release', label: 'Use the team’s data' });
  assert.equal(n.confirm, null);
  const one = SA.syncNoticesFrom({ edition: A.normalizeEditionStatus(readerRaw({ hold: { kind: 'rejoin', partitions: ['artist:a1'] } })) })[0];
  assert.equal(one.figure, '1 artist held');
  assert.match(one.tip, /replaces the held changes/);
  const asked = SA.syncNoticesFrom({ edition, confirm: 'hold' })[0];
  assert.equal(asked.confirm.action, 'status-sync-release-confirm');
  assert.match(asked.confirm.text, /copy of this Mac’s data is kept/);

  const html = V.renderStatus(SA.buildStatusVM({ raw: rawRows(), role: 'reader', nowMs: NOW, edition }), {});
  assert.match(html, /class="sta-nfig">2 artists held</);
  assert.match(html, /data-action="status-sync-release"/);
  assert.doesNotMatch(html, /<[^>]*\son(click|change|input|submit)=/i);
});

test('status: the five partition refusals read as plain warnings; a collision offers the reset with a backup', () => {
  const partitions = {};
  const codes = ['E_EDITION_COLLISION', 'E_EDITION_SIDECAR', 'E_EDITION_APPLY', 'E_EDITION_FK', 'E_EDITION_ORG_PENDING'];
  codes.forEach((code, i) => { partitions[`artist:${String(i).repeat(8)}-0000-4000-8000-000000000000`] = { localPartition: `artist:a${i}`, lastError: { code } }; });
  const edition = A.normalizeEditionStatus(readerRaw({ partitions }));
  const list = SA.syncNoticesFrom({ edition, artists: codes.map((_, i) => ({ id: `a${i}`, name: i === 0 ? HOSTILE : `Artist ${i}` })) });
  assert.equal(list.length, 5);
  for (const n of list) {
    assert.ok(n.line && !/E_EDITION/.test(n.line), `${n.key}: plain words`);
    assert.ok(!/E_EDITION/.test(n.tip || ''), `${n.key}: no code in the tip`);
  }
  const col = list.find((n) => n.figure === HOSTILE);
  assert.equal(col.tone, 'bad');
  assert.equal(col.action.action, 'status-sync-reset');
  assert.equal(col.action.label, 'Replace this Mac’s copy with the team’s');
  assert.match(col.action.partition, /^artist:0{8}-/);
  assert.match(col.tip, /backup/);
  const asked = SA.syncNoticesFrom({ edition, artists: [{ id: 'a0', name: 'Elias' }], confirm: `reset:${col.action.partition}` }).find((n) => n.action && n.action.action === 'status-sync-reset');
  assert.match(asked.confirm.text, /^Replace Elias on this Mac with the team’s copy\? A backup/);
  assert.equal(asked.confirm.partition, col.action.partition);

  const vm = SA.buildStatusVM({ raw: rawRows(), role: 'reader', nowMs: NOW, edition, artists: [{ id: 'a0', name: HOSTILE }], sync: { state: 'ok', direction: 'receive', peerLabel: 'Alec' } });
  assert.equal(vm.rows.find((r) => r.key === 'sync').state, 'warn', 'a refused partition is something to look at');
  const html = V.renderStatus(vm, {});
  assert.doesNotMatch(html, /<img src=x/, 'escaped');
  assert.match(html, /data-action="status-sync-reset" data-partition="artist:0{8}-0000-4000-8000-000000000000"/);
});

test('status: the writer row says the publisher’s next try quietly', () => {
  const retryAt = new Date(2026, 9, 1, 14, 5).toISOString();
  const vm = SA.buildStatusVM({ raw: rawRows(), role: 'writer', nowMs: NOW, sync: { state: 'bad', direction: 'send', reason: 'publish_error', lastSentAt: '2026-10-01T10:00:00Z', fixAction: 'publish_now', retryAt } });
  assert.equal(vm.rows.find((r) => r.key === 'sync').note, 'The last send did not finish · Retrying at 14:05');
  const quiet = SA.buildStatusVM({ raw: rawRows(), role: 'writer', nowMs: NOW, sync: { state: 'ok', direction: 'send', lastSentAt: '2026-10-01T10:00:00Z', retryAt } });
  assert.equal(quiet.rows.find((r) => r.key === 'sync').note, 'Retrying at 14:05');
});

test('status: a read-only database is a red card with Restore, except for a settings problem', () => {
  const raw = { ...rawRows(), dbReadOnly: { code: 'E_MIGRATION', kind: 'migration', at: '2026-10-01T09:00:00Z' } };
  const vm = SA.buildStatusVM({ raw, role: 'writer', nowMs: NOW });
  assert.equal(vm.notices[0].key, 'db-read-only');
  assert.equal(vm.notices[0].action.action, 'status-backups-open');
  assert.equal(vm.verdict.tone, 'bad');
  const s = SA.buildStatusVM({ raw: { ...rawRows(), dbReadOnly: { code: 'E_REP_SYNC_SETTINGS_X', kind: 'settings' } }, role: 'writer', nowMs: NOW });
  assert.equal(s.notices[0].action, null);
  assert.doesNotMatch(s.notices[0].line, /Restore/);
});

// FU-BOOT: main's first step (quit and reopen) leads every kind, and only a
// failed migration offers a Restore that can actually run.
test('status: the read-only card leads with quit and reopen; damaged and open files get no Restore', () => {
  for (const kind of ['migration', 'settings', 'damaged', 'disk', 'open', 'unknown-kind']) {
    const [n] = SA.syncNoticesFrom({ raw: { dbReadOnly: { kind, code: 'E_X' } } });
    assert.equal(n.key, 'db-read-only', kind);
    assert.match(n.line, /quit and reopen/, kind);
    if (kind === 'migration') assert.equal(n.action.action, 'status-backups-open');
    // FU-BOOT rev1: a damaged file gets a door to the data folder for the hand steps.
    else if (kind === 'damaged') assert.deepEqual(n.action, { run: 'show-storage', label: 'Show data folder' });
    else assert.equal(n.action, null, kind);
    assert.match(n.tip, /\(E_X\)/);
  }
  const [d] = SA.syncNoticesFrom({ raw: { dbReadOnly: { kind: 'damaged' } } });
  assert.match(d.line, /damaged/);
  assert.match(d.tip, /Restore inside the app can’t fix this/);
  assert.match(d.tip, /backups folder/);
});

test('status: recovery answers read in plain words', () => {
  assert.match(SA.recoveryMessage('hold', { ok: true, backupPath: '/x' }), /copy of this Mac’s data was kept/);
  assert.match(SA.recoveryMessage('reset', { ok: true, backupPath: '/b/x.sqlite' }), /backup/);
  // WUI-4: no backup path, no backup claimed.
  assert.equal(SA.recoveryMessage('reset', { ok: true, backupPath: null }), 'Replaced with the team’s copy.');
  // WUI-3: the service refuses when it can't make a copy; say so.
  assert.equal(SA.recoveryMessage('hold', { ok: false, error: 'E_BACKUP' }), 'No backup could be made, so nothing was changed.');
  assert.match(SA.recoveryMessage('hold', { ok: false, error: 'E_SYNC_BUSY' }), /running/);
  assert.match(SA.recoveryMessage('reset', { ok: false, error: 'E_EDITION_BUSY' }), /running/);
  assert.match(SA.recoveryMessage('reset', { ok: false, error: 'weird' }), /Nothing was changed/);
});

// ── Restore sheet ────────────────────────────────────────────────────────────

test('restore sheet: demotion and rejoin copies have friendly labels; a damaged copy is marked and never confirmable', () => {
  const vm = SA.backupSheetVM({ open: true, list: { ok: true, backups: [
    { name: 'before-reader-1.sqlite', kind: 'demotion', at: '2026-10-01T09:00:00Z', bytes: 1e6 },
    { name: 'before-rejoin-1.sqlite', kind: 'rejoin', at: '2026-10-01T08:00:00Z', bytes: 1e6, damaged: true },
  ] }, confirm: 'before-rejoin-1.sqlite' });
  assert.equal(vm.rows[0].kind, 'Before receiving the team’s data');
  assert.equal(vm.rows[1].kind, 'Before re-joining the team');
  assert.equal(vm.rows[1].damaged, true);
  assert.equal(vm.confirm, null, 'a damaged copy cannot be confirmed');
  const html = V.renderBackupSheet(vm);
  assert.match(html, /Damaged copy/);
  assert.match(html, /data-name="before-rejoin-1\.sqlite" disabled/);
});

// ── handlers: the two IPC calls run only after the question ──────────────────

test('handlers: "Use the team’s data" asks once, then calls releaseDemotionHold; reset sends exactly its partition', async () => {
  const calls = [];
  globalThis.window = { api: { sync: {
    releaseDemotionHold: async () => { calls.push(['release']); return { ok: true, error: null, backupPath: '/b' }; },
    resetPartitionFromTeam: async (p) => { calls.push(['reset', p]); return { ok: false, error: 'E_SYNC_BUSY', backupPath: null }; },
  } } };
  const H = await import(R('screens/status/handlers.js'));
  const ctx = { statusData: { raw: rawRows() }, _render: () => {}, _rerenderWithLoad: async () => {} };
  const btn = (data) => ({ dataset: data });
  await H.actions['status-sync-release-confirm'](btn({}), ctx, 'click');
  assert.deepEqual(calls, [], 'nothing runs before the question');
  H.actions['status-sync-release'](btn({}), ctx, 'click');
  assert.equal(ctx.statusData.syncConfirm, 'hold');
  await H.actions['status-sync-release-confirm'](btn({}), ctx, 'click');
  assert.deepEqual(calls, [['release']]);
  assert.equal(ctx.statusData.syncConfirm, null);
  assert.equal(ctx.statusData.syncBusy, null);

  const pk = `artist:${UUID_A}`;
  H.actions['status-sync-reset'](btn({ partition: pk }), ctx, 'click');
  assert.equal(ctx.statusData.syncConfirm, `reset:${pk}`);
  await H.actions['status-sync-reset-confirm'](btn({ partition: `artist:${UUID_B}` }), ctx, 'click');
  assert.equal(calls.length, 1, 'only the partition the question shows can be replaced');
  await H.actions['status-sync-reset-confirm'](btn({ partition: pk }), ctx, 'click');
  assert.deepEqual(calls[1], ['reset', pk]);
  H.actions['status-sync-reset'](btn({ partition: 'artist:a b' }), ctx, 'click');
  assert.equal(ctx.statusData.syncConfirm, null, 'a malformed partition never reaches the question');
  delete globalThis.window;
});

// ── reader gating ────────────────────────────────────────────────────────────

const REGROUP_LINK_SETUP = ['content-merge', 'content-notsame', 'content-split', 'content-ungroup', 'content-groupwith-open', 'content-groupwith', 'content-rel-link', 'attribution-tag-post', 'attribution-undo-link', 'attribution-marker-input', 'attribution-scan', 'attribution-rescan', 'settings-import-setup', 'settings-import-workspace', 'capture', 'connections-open-capture'];

test('reader: regroup, link-release, import-setup and capture are owner-data writes in all three layers', () => {
  for (const a of REGROUP_LINK_SETUP) {
    assert.ok(C.OWNER_DATA_WRITE_ACTIONS.includes(a), a);
    const node = { dataset: { action: a } };
    assert.equal(C.isRefusedForReader('reader', node), true, `${a}: membership reader`);
    assert.equal(C.isRefusedForOwnerData({ collectRole: 'writer', editionRole: 'reader' }, node), true, `${a}: edition reader`);
    assert.equal(C.isRefusedForOwnerData({ collectRole: 'writer', editionRole: 'writer' }, node), false, `${a}: writer`);
  }
  assert.equal(C.isRefusedForOwnerData({ collectRole: 'writer', editionRole: 'reader' }, { dataset: { action: 'route' } }), false);
  assert.equal(C.isRefusedForOwnerData({ collectRole: 'writer', editionRole: 'reader' }, { dataset: {}, closest: (sel) => (sel === '[data-owner-write]' ? {} : null) }), true);
  const css = read('renderer/social/styles/20-freshness-strip.css');
  for (const a of REGROUP_LINK_SETUP) assert.match(css, new RegExp(`html\\[data-owner-data="read"\\] \\[data-action="${a}"\\]`));
  assert.match(read('renderer/social/styles.css'), /html\[data-owner-data="read"\] \[data-action="connections-open-capture"\]/, 'the bundle is rebuilt');
  const app = read('renderer/social/app.js');
  assert.match(app, /if \(isRefusedForOwnerData\(state, target\)\) return Promise\.resolve\(\);/);
  assert.match(app, /if \(isRefusedForOwnerData\(state, host\)\) return;/);
});

test('reader: the workspace transfer keeps both exports and loses both imports', async () => {
  const W = await import(R('screens/settings/sections/workspace.js'));
  const writer = W.transferRows({ collectRole: 'writer', editionRole: 'writer' });
  for (const a of ['settings-export-workspace', 'settings-import-workspace', 'settings-export-setup', 'settings-import-setup']) assert.match(writer, new RegExp(`data-action="${a}"`), a);
  for (const roles of [{ collectRole: 'reader' }, { collectRole: 'writer', editionRole: 'reader' }]) {
    const html = W.transferRows(roles);
    assert.match(html, /data-action="settings-export-workspace"/);
    assert.match(html, /data-action="settings-export-setup"/);
    assert.doesNotMatch(html, /data-action="settings-import-setup"/, JSON.stringify(roles));
    // WUI-2: main refuses WORKSPACE_TRANSFER.IMPORT on an edition reader too.
    assert.doesNotMatch(html, /data-action="settings-import-workspace"/, JSON.stringify(roles));
    assert.doesNotMatch(html, /Importing adds artists/);
  }
  assert.match(read('renderer/social/screens/settings/pages/data.js'), /transferRows\(c\)/);
});

test('reader: the capture doors are removed where owner data is read-only', async () => {
  const F = await import(R('screens/music/pitching/followups-view.js'));
  const fresh = { text: 'Pitch totals are 9 days old', platforms: [{ key: 'groover', name: 'Groover', pending: 2 }] };
  assert.match(F.renderFreshness(fresh, { collectRole: 'writer', editionRole: 'writer', activeArtistId: 'a1' }), /data-action="capture"/);
  assert.doesNotMatch(F.renderFreshness(fresh, { collectRole: 'writer', editionRole: 'reader', activeArtistId: 'a1' }), /data-action="capture"/);
  const cx = read('renderer/social/screens/connections/cx-view.js');
  assert.doesNotMatch(cx, /writerOnly\(ctx, '<a href="#\/connections" class="cx-(cap|tact)/, 'every Connections capture door goes through ownerDataOnly');
  assert.match(read('renderer/social/screens/explore/audience/who.js'), /ownerDataOnly\(ctx, `<button type="button" class="pp-link aud-warn__do" data-action="connections-open-capture"/);
});

test('app.js refreshRole binds the derivation and the remembered answer to the org and the account', () => {
  const app = read('renderer/social/app.js');
  const fn = app.slice(app.indexOf('async function refreshRole()'), app.indexOf('// Boot\'s bound on the role read'));
  assert.match(fn, /orgId = vm\.orgId \|\| null;/);
  assert.match(fn, /account = vm\.uid \|\| vm\.email \|\| null;/);
  assert.match(fn, /deriveCollectRole\(\{[\s\S]*orgId,\s*account,\s*\}\);/);
  assert.match(fn, /saveConfirmedRole\(result, \{ orgId, account \}\);/);
});

// ── critic round 1 repros (WUI-1, WUI-3, WUI-5, WUI-6, WUI-7) ───────────────

test('WUI-1: the release page’s hashtag scan row and Remove are gone for a reader, kept for the writer', async () => {
  const { renderReleaseDetailView } = await import(R('screens/music/release/view.js'));
  const vm = {
    id: 'rel-1', title: 'Dreamcatcher', meta: 'Single', summary: [], chart: { hasData: false, series: [], xLabels: [] },
    table: [], total: null, history: [], legend: [], ranges: [], overlay: [],
    attribution: { gatePassed: true, postCount: 5, captureCount: 10, minPosts: 3, minCaptures: 4, readoutSentence: 'x',
      linkedPosts: [{ id: 1, postId: 101, snippet: 's', dateLabel: 'Mar 5', promo: { matchType: 'exact' } }] },
  };
  const writer = renderReleaseDetailView(vm, { collectRole: 'writer', editionRole: 'writer' });
  for (const a of ['attribution-scan', 'attribution-rescan', 'attribution-marker-input', 'attribution-undo-link']) assert.match(writer, new RegExp(`data-action="${a}"`), a);
  for (const roles of [{ collectRole: 'reader' }, { collectRole: 'writer', editionRole: 'reader' }]) {
    const html = renderReleaseDetailView(vm, roles);
    for (const a of ['attribution-scan', 'attribution-rescan', 'attribution-marker-input', 'attribution-undo-link']) {
      assert.doesNotMatch(html, new RegExp(`data-action="${a}"`), `${a} ${JSON.stringify(roles)}`);
    }
    assert.match(html, /attr-linked-row/, 'the linked posts themselves stay readable');
  }
});

test('WUI-3: a hold with no backup path never promises a loss — a copy is saved first', () => {
  const edition = A.normalizeEditionStatus(readerRaw({ hold: { kind: 'rejoin', partitions: ['artist:a1'] } }));
  const n = SA.syncNoticesFrom({ edition, confirm: 'hold' })[0];
  assert.equal(n.confirm.text, 'Replace the held changes with the team’s data? A copy of this Mac’s data is saved first.');
  assert.doesNotMatch(`${n.tip} ${n.confirm.text}`, /could(n’t| not) be saved|No copy/);
  assert.match(n.tip, /A copy of this Mac’s data is saved first\./);
  const errd = SA.syncNoticesFrom({ edition: A.normalizeEditionStatus(readerRaw({ hold: { kind: 'demotion', partitions: ['artist:a1'], backupError: 'E_DISK_FULL' } })) })[0];
  assert.match(errd.tip, /E_DISK_FULL/, 'the last backup error stays behind the ⓘ');
  assert.doesNotMatch(errd.line, /E_DISK_FULL/);
});

test('WUI-5: while a hold waits, the collision card offers no reset (the service would refuse it)', () => {
  const pk = `artist:${UUID_A}`;
  const edition = A.normalizeEditionStatus(readerRaw({
    hold: { kind: 'demotion', partitions: ['artist:a1'], backupPath: '/b/x.sqlite' },
    partitions: { [pk]: { localPartition: 'artist:a1', lastError: { code: 'E_EDITION_COLLISION' } } },
  }));
  const list = SA.syncNoticesFrom({ edition, artists: [{ id: 'a1', name: 'Elias' }], confirm: `reset:${pk}` });
  const actions = list.map((n) => n.action && n.action.action).filter(Boolean);
  assert.deepEqual(actions, ['status-sync-release']);
  const col = list.find((n) => n.key === `problem:${pk}`);
  assert.equal(col.action, null);
  assert.equal(col.confirm, null, 'a stale reset question is not shown');
  assert.match(col.tip, /held changes above first/);
});

test('WUI-6: the held artists are named behind the ⓘ, team data included; org switch names the new team', () => {
  const edition = A.normalizeEditionStatus(readerRaw({ hold: { kind: 'demotion', partitions: ['artist:a1', 'artist:a2', 'org'] } }));
  const n = SA.syncNoticesFrom({ edition, artists: [{ id: 'a1', name: 'Elias' }, { id: 'a2', name: HOSTILE }] })[0];
  assert.equal(n.figure, '2 artists held');
  assert.ok(n.tip.startsWith(`Held: Elias, ${HOSTILE}, team data. `), n.tip);
  const html = V.renderStatus(SA.buildStatusVM({ raw: rawRows(), role: 'reader', nowMs: NOW, edition, artists: [{ id: 'a2', name: HOSTILE }] }), {});
  assert.doesNotMatch(html, /<img src=x/, 'held names are escaped');
  const sw = SA.syncNoticesFrom({ edition: A.normalizeEditionStatus(readerRaw({ hold: { kind: 'org_switch', partitions: ['org'] } })), confirm: 'hold' })[0];
  assert.equal(sw.action.label, 'Use the new team’s data');
  assert.equal(sw.confirm.label, 'Use the new team’s data');
  assert.match(sw.confirm.text, /the new team’s data\?/);
});

test('WUI-7: every notice line is one sentence; the retry note lives behind the ⓘ', () => {
  const partitions = {};
  ['E_EDITION_COLLISION', 'E_EDITION_SIDECAR', 'E_EDITION_APPLY', 'E_EDITION_FK', 'E_EDITION_ORG_PENDING'].forEach((code, i) => {
    partitions[`artist:${String(i).repeat(8)}-0000-4000-8000-000000000000`] = { localPartition: `artist:a${i}`, lastError: { code } };
  });
  const list = [
    ...SA.syncNoticesFrom({ edition: A.normalizeEditionStatus(readerRaw({ partitions })), raw: { dbReadOnly: { kind: 'migration' } } }),
    ...['demotion', 'rejoin', 'org_switch'].flatMap((kind) => SA.syncNoticesFrom({ edition: A.normalizeEditionStatus(readerRaw({ hold: { kind, partitions: ['artist:a1'] } })) })),
    ...['settings', 'damaged', 'open'].flatMap((kind) => SA.syncNoticesFrom({ raw: { dbReadOnly: { kind } } })),
  ];
  assert.ok(list.length >= 11);
  for (const n of list) {
    const sentences = n.line.split(/(?<=[.?!])\s+/).filter(Boolean);
    assert.equal(sentences.length, 1, `${n.key}: "${n.line}"`);
  }
  for (const n of list.filter((x) => /^problem:/.test(x.key) && x.action && x.action.run)) assert.match(n.tip, /tried again at the next check/);
});

test('WUI-8: Status reads sync through status-sync-adapter — one edition read gives the row and the notices', async () => {
  const SS = await import(R('adapters/status-sync-adapter.js'));
  let reads = 0;
  const api = { sync: { editionStatus: async () => { reads += 1; return readerRaw({ hold: { kind: 'demotion', partitions: ['artist:a1'] } }); } } };
  const { sync, edition } = await SS.loadStatusSyncWithEdition({ api, now: NOW });
  assert.equal(reads, 1);
  assert.equal(sync.direction, 'receive');
  assert.deepEqual(edition.demotionHold.partitions, ['artist:a1']);
  assert.deepEqual(await SS.loadStatusSyncWithEdition({ api: {} }), { sync: { state: 'not_set_up' }, edition: null });
  const h = read('renderer/social/screens/status/handlers.js');
  assert.match(h, /loadStatusSyncWithEdition/);
  assert.doesNotMatch(h, /from '\.\.\/\.\.\/adapters\/edition-sync-adapter\.js'/, 'Status itself no longer knows how sync works');
});
