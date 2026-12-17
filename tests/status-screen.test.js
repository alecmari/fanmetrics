'use strict';

// 1.6 B5 — the Status screen: writer and reader frames, escaping, no inline
// handlers, reader hides the capture rows, exactly one fix per row, missing is
// never 0, the sidebar dot, the Team sync hook, the stylesheet rules.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const rm = require('../electron/v2/read-models/status-read-model');

let V; let A; let S; let SH;
test.before(async () => {
  V = await import(url('screens/status/view.js'));
  A = await import(url('adapters/status-adapter.js'));
  S = await import(url('adapters/status-sync-adapter.js'));
  SH = await import(url('layout/shell.js'));
});

const HOSTILE = '<img src=x onerror=alert(1)>"\'&';
const GB = 1024 * 1024 * 1024;
const NOW = Date.parse('2026-09-30T18:00:00Z');

function facts(over = {}) {
  return {
    nowMs: NOW,
    collector: { artists: [
      { accountId: 'a1', name: 'Elias Thorne', connections: [
        { key: 'auto:instagram', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true, handle: '@max', persona: null, grade: 'current', lastCollected: { at: '2026-09-30T16:00:00Z' } },
        { key: 'auto:instagram_2', platformKey: 'instagram_2', base: 'instagram', lane: 'auto', enabled: true, handle: '@themrsynthman', persona: { name: 'MrSynthman', primary: false }, grade: 'incomplete', lastCollected: { at: '2026-09-28T16:00:00Z' } },
      ] },
    ] },
    settings: { autoScrapeEnabled: true, autoScrapeHour: 6, workspaceTimezone: 'UTC', sheetsServiceAccountJsonPath: '/k', sheetsSpreadsheetId: 's', sheetsAutoSyncEnabled: true },
    schedulerState: { nextScheduledAtMs: NOW + 3600000, timezone: 'UTC' },
    scheduledRuns: [{ startedAt: '2026-09-30T06:04:00Z', status: 'success' }],
    sheetsLast: { at: '2026-09-28T10:00:00Z', ok: false, failedCount: 1, error: 'key rejected' },
    backups: { newest: { at: new Date(NOW - 3600000).toISOString(), bytes: 2 * GB, tag: 'manual' }, count: 2 },
    disk: { freeBytes: 500 * GB, totalBytes: 1000 * GB, appDataBytes: 14 * GB },
    updater: { state: 'downloaded', currentVersion: '1.6.0', latestVersion: '1.6.1' },
    version: '1.6.0',
    ...over,
  };
}
const rawOf = (over) => ({ ...rm.buildStatus(facts(over)), notify: { enabled: true, nextReminderAt: '2026-10-01T09:00:00.000Z' } });

function vmOf(role, over = {}, extra = {}) {
  return A.buildStatusVM({ raw: rawOf(over), sync: { state: 'not_set_up' }, role, nowMs: NOW, orgName: 'Green Door Artists', keep: { known: true, loginItem: { supported: true, enabled: true }, keepAwake: { supported: true, enabled: false } }, ...extra });
}
const rowsIn = (html) => [...html.matchAll(/data-row="([a-z]+)"/g)].map((m) => m[1]);
const fixCount = (html, key) => {
  // A row's detail below it (data-detail) is not the row's fix column.
  const row = html.split(`data-row="${key}"`)[1].split('data-row="')[0].split('<aside')[0].split('data-detail=')[0];
  // The fix is the one status-run / open-artist-at button; the Backups row's
  // quiet "Restore…" opens a sheet and is not a fix.
  return (row.match(/<button[^>]*class="btn[^"]*"[^>]*data-action="(status-run|open-artist-at)"/g) || []).length;
};

function assertClean(html, label) {
  assert.ok(html.length > 200, `${label}: rendered`);
  assert.doesNotMatch(html.replace(/"[^"]*"/g, '""').replace(/>[^<]*</g, '><'), /\son[a-z]+\s*=/i, `${label}: no inline handler attribute`);
  assert.doesNotMatch(html, /<img src=x/, `${label}: hostile markup is escaped`);
  assert.doesNotMatch(html, /<form/i, `${label}: no <form>`);
}

test('writer frame: seven rows in order, each with exactly ONE fix button, dots named, verdict and chips', () => {
  const html = V.renderStatus(vmOf('writer'));
  assertClean(html, 'writer');
  assert.deepEqual(rowsIn(html), ['captures', 'schedule', 'sync', 'sheets', 'backups', 'disk', 'app']);
  for (const k of rowsIn(html)) assert.equal(fixCount(html, k), 1, `${k}: exactly one fix`);
  assert.match(html, /1 thing needs you/, 'red sheets row leads the verdict');
  assert.match(html, /role="img" aria-label="Not working"/);
  assert.match(html, /role="img" aria-label="Needs a look"/);
  assert.match(html, /Open Connections/);
  assert.match(html, /Reconnect/);
  assert.match(html, /Restart to update/);
  assert.match(html, /Back up now/);
  assert.match(html, /Show storage/);
  assert.match(html, /Not set up yet/);
  assert.match(html, /Set up</);
  assert.match(html, /aria-label="Mac notifications"/);
  assert.match(html, /data-action="status-toggle-notify"[^>]*/);
  assert.match(html, /Next reminder/);
  assert.equal((html.match(/data-route="connections"/g) || []).length, 1, 'one Connections entry point (the Captures row), no second link card');
});

test('reader frame: the capture rows are not built, no Connections card, the rest remain', () => {
  const html = V.renderStatus(vmOf('reader'));
  assertClean(html, 'reader');
  assert.deepEqual(rowsIn(html), ['sync', 'sheets', 'backups', 'disk', 'app']);
  assert.doesNotMatch(html, /Captures &amp; sign-ins|data-row="captures"|data-row="schedule"/);
  assert.doesNotMatch(html, /Open Connections|data-route="connections"/);
  assert.match(html, /Receives data/);
});

test('reader verdict ignores red writer-only rows', () => {
  const raw = rawOf({ collector: { artists: [{ accountId: 'a', name: 'A', connections: [{ key: 'auto:x', platformKey: 'x', base: 'x', lane: 'auto', enabled: true, grade: 'missing' }] }] }, sheetsLast: { at: '2026-09-30T10:00:00Z', ok: true } });
  assert.equal(A.statusIsRed(raw, 'writer'), true);
  assert.equal(A.statusIsRed(raw, 'reader'), false);
  const reader = A.buildStatusVM({ raw, role: 'reader', nowMs: NOW });
  assert.notEqual(reader.verdict.tone, 'bad');
});

test('green everywhere: "Everything is working" only when nothing is unknown', () => {
  const ok = A.buildStatusVM({ raw: rawOf({
    collector: { artists: [{ accountId: 'a', name: 'A', connections: [{ key: 'auto:x', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true, grade: 'current' }] }] },
    sheetsLast: { at: '2026-09-30T10:00:00Z', ok: true }, updater: { state: 'idle', currentVersion: '1.6.0' }, scheduledRuns: [{ startedAt: '2026-09-30T06:00:00Z', status: 'success' }],
  }), role: 'writer', nowMs: NOW });
  assert.equal(ok.verdict.tone, 'ok');
  assert.equal(ok.verdict.title, 'Everything is working');
  const unknown = A.buildStatusVM({ raw: rm.buildStatus({ nowMs: NOW, settings: { autoScrapeEnabled: false }, updater: { state: 'idle', currentVersion: '1' } }), role: 'writer', nowMs: NOW });
  assert.equal(unknown.verdict.tone, 'unknown');
  assert.notEqual(unknown.verdict.title, 'Everything is working');
});

test('missing is never 0: an unreadable row draws a dash with its reason behind the ⓘ', () => {
  const html = V.renderStatus(A.buildStatusVM({ raw: rm.buildStatus({ nowMs: NOW }), role: 'writer', nowMs: NOW }));
  assertClean(html, 'unknown');
  assert.match(html, /class="sta-dash"/);
  assert.match(html, /Why this is unknown/);
  assert.match(html, /sta-ic--unknown/);
  assert.doesNotMatch(html, /sta-ic--ok[^>]*aria-label="Working"[^>]*>[\s\S]{0,400}data-row="disk"/, 'no green tile before an unread disk');
  const disk = html.split('data-row="disk"')[1].split('data-row="')[0];
  assert.doesNotMatch(disk.split('</button>').slice(1).join(''), /(^|[^\d.])0 (GB|MB)|(^|[^\d])0% free/);
  assert.match(disk, /sta-ic--unknown/);
});

test('hostile strings are escaped wherever a value reaches the page', () => {
  const raw = rawOf({
    collector: { artists: [{ accountId: 'a"><b>1', name: HOSTILE, connections: [{ key: 'auto:x', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true, handle: HOSTILE, persona: { name: HOSTILE, primary: false }, grade: 'missing' }, { key: 'auto:y', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true, handle: HOSTILE, grade: 'current' }] }] },
    sheetsLast: { at: '2026-09-28T10:00:00Z', ok: false, error: HOSTILE },
  });
  raw.rows.find((r) => r.key === 'captures').problem.line = HOSTILE;
  const vm = A.buildStatusVM({ raw, role: 'writer', nowMs: NOW, orgName: HOSTILE });
  const html = V.renderStatus(vm);
  assertClean(html, 'hostile');
  assert.doesNotMatch(html, /<b>1/, 'no attribute break-out');
  assert.match(html, /&lt;img src=x/);
  assert.match(V.renderStatus(null, { error: HOSTILE }), /&lt;img src=x/);
});

test('Status 2026-10-01: a second account on one platform reads as logo + FULL @handle; a single one as logo + platform name; display names never get "@"', () => {
  const vm = vmOf('writer');
  const cap = vm.rows.find((r) => r.key === 'captures');
  const items = cap.fig.groups.flatMap((g) => g.items);
  assert.deepEqual(items.map((i) => i.label), ['@themrsynthman'], 'only what needs you is listed; @max is working');
  const closed = V.renderStatus(vm);
  assert.doesNotMatch(closed, /data-detail="captures"/, 'nothing stopped: the detail starts closed');
  assert.match(closed, /data-action="status-detail" data-key="captures" aria-expanded="false"/);
  const html = V.renderStatus(vm, { open: { captures: true } });
  assert.match(html, /data-action="status-detail" data-key="captures" aria-expanded="true"/);
  assert.match(html, /class="sta-acct-l is-handle"[^>]*>@themrsynthman</);
  assert.match(html, /title="[^"]*MrSynthman[^"]*"/, 'the persona is named in the chip title');
  assert.match(html, /\+1 working/, 'healthy accounts fold into one line');
  assert.equal(A.shownHandle('Delia Marsh'), 'Delia Marsh');
  assert.equal(A.shownHandle('max'), '@max');
  assert.equal(A.shownHandle('@max'), '@max');
});

test('Status 2026-10-01: captures detail groups by state (stopped, sign-in, overdue), uniform chips, artist avatar only with 2+ artists', () => {
  const platforms = ['instagram', 'tiktok', 'youtube', 'facebook', 'spotify', 'x', 'threads', 'soundcloud', 'apple_music'];
  const grades = ['missing', 'incomplete', 'current'];
  const artists = ['Elias Thorne', 'Delia', 'Nova'].map((name, i) => ({
    accountId: `a${i}`, name,
    connections: platforms.map((p, j) => ({ key: `auto:${p}`, platformKey: p, base: p, lane: 'auto', enabled: true, handle: `@${name.split(' ')[0].toLowerCase()}_${p}`, persona: null, grade: grades[(i + j) % 3] })),
  }));
  const vm = vmOf('writer', { collector: { artists } });
  const cap = vm.rows.find((r) => r.key === 'captures');
  assert.deepEqual(cap.fig.groups.map((g) => g.label), ['Stopped', 'Overdue']);
  assert.equal(cap.fig.total, 27);
  assert.equal(cap.line, '9 stopped · 9 overdue', 'no collection time known: none is claimed');
  const html = V.renderStatus(vm, { open: { captures: true } });
  const strip = html.split('data-row="captures"')[1].split('data-row="')[0];
  // rev1 M2: one segmented bar, one segment per state (never a square per account)
  const bar = strip.split('class="sta-segs"')[1].split('</span>')[0];
  assert.equal((bar.match(/class="sta-seg sta-seg--/g) || []).length, 3, 'stopped | overdue | working');
  assert.match(bar, /sta-seg--bad" style="flex-grow:9"/);
  assert.doesNotMatch(strip, /sta-cell/, 'no square per account');
  // rev1 L1: an account stopped, so the detail leads, open by default; the viewer can close it
  assert.match(V.renderStatus(vm), /data-detail="captures"/, 'stopped accounts open the detail by default');
  assert.doesNotMatch(V.renderStatus(vm, { open: { captures: false } }), /data-detail="captures"/, 'the viewer’s choice wins');
  assert.equal((strip.match(/class="sta-acct"/g) || []).length, 18, 'a chip for each account that needs you');
  assert.doesNotMatch(strip, /is-handle/, 'a single account per platform shows its platform name, no handle');
  assert.match(strip, />Instagram</);
  assert.match(strip, /\+9 working/);
  assert.equal((strip.match(/class="sta-acct-av"/g) || []).length, 18, 'the artist rides along when there are several');
  assert.ok(strip.indexOf('Stopped') < strip.indexOf('Overdue'), 'what needs you first');
  const one = V.renderStatus(vmOf('writer'), { open: { captures: true } });
  assert.doesNotMatch(one.split('data-row="captures"')[1].split('data-row="')[0], /sta-acct-av/, 'no avatar with one artist');
  const css = read('renderer/social/styles/20-status.css');
  assert.match(css, /\.sta-accts \{[^}]*repeat\(auto-fill, minmax\(196px, 1fr\)\)/, 'a tidy grid of uniform chips');
  assert.doesNotMatch(css, /\.sta-acct-l \{[^}]*(max-width|text-overflow|overflow-wrap)/, 'handles are never truncated or broken');
  assert.match(css, /\.sta-acct-l \{[^}]*white-space: nowrap/, 'one line per handle');
  assert.match(css, /\.sta-segs \{[^}]*width: 168px[^}]*flex: none/, 'the bar has one fixed width and never wraps');
});

test('Status 2026-10-01: one row anatomy — a state tile, one line, no dot or wash, aligned actions', () => {
  const html = V.renderStatus(vmOf('writer'));
  const areas = html.split('aria-label="Areas"')[1].split('<aside')[0];
  assert.doesNotMatch(areas, /sta-dot/, 'rows carry no dot');
  assert.doesNotMatch(areas, /class="sta-when"/, 'no floating when-column');
  for (const k of rowsIn(html)) {
    const row = html.split(`data-row="${k}"`)[1].split('data-row="')[0];
    assert.match(row, /class="sta-ic sta-ic--[a-z]+" role="img" aria-label="[A-Z]/, `${k}: a named state tile`);
    assert.equal((row.match(/class="sta-line"/g) || []).length, 1, `${k}: one line`);
  }
  const css = read('renderer/social/styles/20-status.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\.sta-row--(bad|warn) \{[^}]*gradient/, 'no row wash');
  assert.match(css, /\.sta-row \{[^}]*grid-template-columns: 40px minmax\(200px, 1\.15fr\) minmax\(0, 1fr\) 248px/, 'one fixed action column');
  assert.match(css, /\.sta-fix \.btn \{[^}]*min-width: 136px/, 'buttons share a width (Open Connections fits)');
});

test('Status 2026-10-01: the header summary is in words and agrees with the title', () => {
  const vm = vmOf('writer');
  const html = V.renderStatus(vm);
  const sum = html.split('class="sta-sum"')[1].split('</p>')[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
  assert.match(sum, /1 needs you/, 'rev1 M4: the verb agrees with the count');
  assert.doesNotMatch(sum, /1 need you/);
  assert.match(html, /1 thing needs you/);
  for (const p of vm.verdict.summary) assert.equal(p.n, vm.verdict.counts[p.tone]);
});

test('Status 2026-10-01: schedule off + stale captures names the cause once and offers the fix', () => {
  const stale = { collector: { artists: [{ accountId: 'a', name: 'A', connections: [{ key: 'auto:x', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true, grade: 'missing', lastCollected: { at: '2026-09-26T18:00:00Z' } }] }] }, settings: { autoScrapeEnabled: false, autoScrapeHour: 6 } };
  const vm = vmOf('writer', stale);
  const cap = vm.rows.find((r) => r.key === 'captures');
  const sched = vm.rows.find((r) => r.key === 'schedule');
  assert.equal(cap.fig.cause.text, 'Schedule is off, so 1 scheduled account is behind');
  assert.equal(sched.state, 'warn');
  assert.equal(sched.line, 'Off, so nothing runs on its own');
  assert.equal(sched.fix.label, 'Turn on…', 'it navigates, so it carries the ellipsis');
  assert.equal(sched.fix.section, 'connections-keys');
  const html = V.renderStatus(vm, { open: { captures: true } });
  assert.match(html, /class="sta-cause"[\s\S]*data-route="settings" data-section="connections-keys" data-anchor="cn-schedule">Schedule settings…</);
  assert.equal(sched.fix.anchor, 'cn-schedule', 'Turn on… lands on the Schedule block');
  // rev1 L2: where this build does not run the schedule there is no switch to
  // turn on, so the fix says where it goes instead.
  const noSwitch = vmOf('writer', stale, { scheduleRunsHere: false }).rows.find((r) => r.key === 'schedule');
  assert.equal(noSwitch.fix.label, 'Schedule settings…');
  assert.equal(noSwitch.fix.anchor, 'cn-schedule');
  assert.match(V.renderStatus(vmOf('writer', stale)), /data-route="settings" data-section="connections-keys" data-anchor="cn-schedule">Turn on…</);
  // Fresh captures: no cause, the schedule stays a plain "off".
  const fresh = vmOf('writer', { settings: { autoScrapeEnabled: false } });
  assert.equal(fresh.rows.find((r) => r.key === 'captures').fig.cause, null);
  assert.equal(fresh.rows.find((r) => r.key === 'schedule').state, 'off');
});

test('Status 2026-10-01: Restore… only when a backup exists', () => {
  const none = vmOf('writer', { backups: { newest: null, count: 0 } }).rows.find((r) => r.key === 'backups');
  assert.equal(none.secondary, null);
  assert.equal(none.line, 'No backup yet');
  const some = vmOf('writer').rows.find((r) => r.key === 'backups');
  assert.equal(some.secondary.action, 'status-backups-open');
});

test('disk row: one free figure (no percentage beside it) and a visible app segment', () => {
  const html = V.renderStatus(vmOf('writer'));
  const disk = html.split('data-row="disk"')[1].split('data-row="')[0];
  assert.match(disk, /500 GB free/);
  assert.doesNotMatch(disk, /% free/);
  assert.match(read('renderer/social/styles/20-status.css'), /\.sta-disk \.sa \{[^}]*min-width: 6px/);
});

test('schedule strip: done dots, next dot, now line; fix opens Settings', () => {
  const html = V.renderStatus(vmOf('writer'));
  const row = html.split('data-row="schedule"')[1].split('data-row="')[0];
  assert.match(row, /class="t" style="left:25\.\d+%"/, '06:04 sits a quarter across');
  assert.match(row, /class="t t--next"/);
  assert.match(row, /class="now"/);
  assert.match(row, /Next 19:00/);
  assert.match(row, /data-action="open-artist-at" data-route="settings" data-section="connections-keys"/);
});

test('in-place fixes are status-run buttons with a whitelisted run; navigations are open-artist-at', () => {
  const html = V.renderStatus(vmOf('writer'));
  for (const run of ['backup-now', 'show-storage', 'install-update']) assert.match(html, new RegExp(`data-action="status-run" data-key="[a-z]+" data-run="${run}"`));
  assert.match(html, /data-action="status-recheck"/);
  const vm = vmOf('writer', { sheetsLast: { at: '2026-09-30T10:00:00Z', ok: true } });
  assert.match(V.renderStatus(vm), /data-run="sheets-sync"[^>]*>Sync now/);
  assert.match(V.renderStatus(vmOf('writer', { updater: { state: 'idle', currentVersion: '1.6.0' } })), /data-run="check-update"[^>]*>Check</);
});

test('a running fix disables its own button and marks it busy', () => {
  const html = V.renderStatus(vmOf('writer', {}, { busy: 'backup-now' }));
  assert.match(html, /data-run="backup-now" disabled aria-busy="true"/);
});

test('loading and failed states render honestly, with Try again', () => {
  assert.match(V.renderStatus(null, { loading: true }), /Checking this Mac/);
  const err = V.renderStatus(null, { error: 'Nope.' });
  assert.match(err, /Nope\./);
  assert.match(err, /data-action="status-recheck"/);
  assert.equal(A.buildStatusVM({ raw: null }).ok, false);
});

test('Team sync: the adapter hook answers not_set_up today; the row is honest and off', async () => {
  assert.deepEqual(await S.loadStatusSync(), { state: 'not_set_up' });
  const vm = vmOf('writer');
  const sync = vm.rows.find((r) => r.key === 'sync');
  assert.equal(sync.state, 'off');
  assert.equal(sync.fix.section, 'team');
  assert.equal(sync.fig.text, 'Not set up yet');
});

test('Team sync row draws every adapter state: dot, arrow figure, "received/sent ago", one fix', () => {
  const two = new Date(NOW - 2 * 3600 * 1000).toISOString();
  const cases = [
    // [sync answer, dot, when, button, run|section, arrow from -> to]
    [{ state: 'ok', direction: 'receive', peerLabel: 'Alec', lastReceivedAt: two, fixAction: null }, 'ok', 'received 2 hours ago', 'Open Settings', null, ['Alec', 'This Mac']],
    [{ state: 'ok', direction: 'send', peerLabel: null, lastSentAt: two, fixAction: null }, 'ok', 'sent 2 hours ago', 'Open Settings', null, ['This Mac', 'Other Mac']],
    [{ state: 'unknown', direction: 'receive', peerLabel: 'Alec', reason: 'waiting_first', fixAction: 'check_now' }, 'unknown', '—', 'Check now', 'edition-check', null],
    [{ state: 'warn', direction: 'receive', peerLabel: 'Alec', reason: 'stale', lastReceivedAt: two, fixAction: 'check_now' }, 'warn', 'received 2 hours ago', 'Check now', 'edition-check', null],
    [{ state: 'bad', direction: 'receive', peerLabel: 'Alec', reason: 'relay_paused', fixAction: 'wake_relay' }, 'bad', '—', 'Check now', 'edition-check', null],
    [{ state: 'bad', direction: 'send', reason: 'relay_paused', fixAction: 'wake_relay', lastSentAt: two }, 'bad', 'sent 2 hours ago', 'Publish now', 'edition-publish', null],
    [{ state: 'warn', direction: 'send', reason: 'relay_offline', fixAction: 'publish_now' }, 'warn', '—', 'Publish now', 'edition-publish', null],
    [{ state: 'warn', direction: 'receive', peerLabel: 'Alec', reason: 'update_app', fixAction: 'update_app' }, 'warn', '—', 'Update app', 'check-update', null],
  ];
  for (const [sync, dot, when, label, run, arrow] of cases) {
    const vm = vmOf('writer', {}, { sync });
    const r = vm.rows.find((x) => x.key === 'sync');
    assert.equal(r.state, dot, JSON.stringify(sync));
    assert.equal(r.when, when);
    assert.equal(r.fix.label, label);
    if (run) assert.equal(r.fix.run, run);
    if (arrow) assert.deepEqual([r.fig.from, r.fig.to], arrow);
    const html = V.renderStatus(vm);
    const row = html.split('data-row="sync"')[1].split('data-row="')[0];
    assert.match(row, /<svg class="line"/, 'arrow graphic');
    assert.match(row, new RegExp(`>${label}</button>`));
  }
  const notSet = vmOf('writer').rows.find((x) => x.key === 'sync');
  assert.equal(notSet.fix.label, 'Set up');
});

test('formatters: relative age, clock, size and reminder wording', () => {
  assert.equal(A.ago('2026-09-30T17:59:40Z', NOW), 'just now');
  assert.equal(A.ago('2026-09-30T15:00:00Z', NOW), '3 hours ago');
  assert.equal(A.ago('2026-09-27T18:00:00Z', NOW), '3 days ago');
  assert.equal(A.ago(null, NOW), '—');
  assert.equal(A.clock24(6 * 60 + 4), '06:04');
  assert.equal(A.sizeLabel(14 * GB), '14 GB');
  assert.equal(A.sizeLabel(null), '—');
  assert.equal(A.sizeLabel(NaN), '—');
  const tomorrow = new Date(2026, 9, 1, 9, 0).toISOString();
  assert.equal(A.reminderLabel(tomorrow, new Date(2026, 8, 30, 15).getTime()), 'tomorrow 09:00');
  assert.equal(A.reminderLabel(null, NOW), null);
});

test('adapter IPC helpers never throw without a bridge, and the run whitelist is closed', async () => {
  assert.equal((await A.loadStatusRaw('writer')).ok, false);
  assert.equal((await A.runStatusFix('backup-now')).ok, false);
  assert.equal((await A.runStatusFix('format-disk')).ok, false);
  assert.equal(await A.setStatusNotify(true), false);
  // 1.8.4: 'sweep-now' (Run sweep now on the collector Mac; main decides).
  assert.deepEqual([...A.STATUS_RUNS].sort(), ['backup-now', 'check-update', 'edition-check', 'edition-publish', 'install-update', 'sheets-sync', 'show-storage', 'sweep-now']);
  assert.equal((await A.runStatusFix('sweep-now')).ok, false, 'no bridge: refused, never thrown');
});

test('adapter IPC helpers call the bridge with validated arguments', async () => {
  const calls = [];
  globalThis.window = { api: {
    status: {
      load: async (o) => { calls.push(['load', o]); return { rows: [], notify: {} }; },
      backupNow: async () => ({ ok: true }), showStorage: async () => ({ ok: true }),
    },
    settings: { patch: async (p) => { calls.push(['patch', p]); return { success: true }; } },
    sheets: { sync: async (id) => { calls.push(['sheets', id]); return { ok: true }; } },
    app: { checkUpdate: async () => ({}), installUpdate: async () => ({ ok: true }) },
  } };
  try {
    assert.equal((await A.loadStatusRaw('reader', { light: true })).ok, true);
    assert.deepEqual(calls[0], ['load', { role: 'reader', light: true }]);
    assert.equal((await A.runStatusFix('backup-now')).message, 'Backup saved.');
    assert.equal((await A.runStatusFix('sheets-sync')).ok, true);
    assert.equal(calls.find((c) => c[0] === 'sheets')[1], null);
    assert.equal(await A.setStatusNotify(false), true);
    assert.deepEqual(calls.find((c) => c[0] === 'patch')[1], { statusNotifyEnabled: false });
  } finally { delete globalThis.window; }
});

// ── sidebar ─────────────────────────────────────────────────────────────────

test('sidebar footer: a Status row for every role, a red dot only when a row is red', () => {
  const ids = SH.SIDEBAR_FOOTER.map((i) => i.id);
  assert.deepEqual(ids, ['files', 'connections', 'status', 'settings']); // 1.7 U0: Files heads the footer
  const status = SH.SIDEBAR_FOOTER.find((i) => i.id === 'status');
  assert.equal(status.route, 'status');
  assert.notEqual(status.writerOnly, true, 'readers see Status');
  assert.ok(SH.sidebarDestinations({ collectRole: 'reader' }).some((d) => d.id === 'status'));
  assert.equal(SH.sidebarCurrentId('status', {}), 'status');
  const shell = read('renderer/social/layout/shell.js');
  assert.match(shell, /dot: item\.id === 'status' && statusRed === true/);
  assert.match(shell, /sb-statusdot/);
  assert.match(read('renderer/social/app.js'), /statusRed: state\.statusRed === true/);
});

test('the route is registered and loads through the one channel', () => {
  assert.match(read('renderer/social/screens/index.js'), /import '\.\/status\/index\.js'/);
  const idx = read('renderer/social/screens/status/index.js');
  assert.match(idx, /registerScreen\('status'/);
  const h = read('renderer/social/screens/status/handlers.js');
  for (const a of ['status-recheck', 'status-run', 'status-toggle-notify']) assert.match(h, new RegExp(`'${a}'`));
});

test('styles: the partial exists, uses tokens only and no all-caps or sub-12px type, and ships in the bundle', () => {
  const css = read('renderer/social/styles/20-status.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(css, /rgba?\(/, 'no raw rgb');
  assert.doesNotMatch(css, /text-transform\s*:\s*uppercase/);
  assert.doesNotMatch(css, /--fs-(meta|stamp|kicker)/);
  for (const m of css.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12, `font-size ${m[1]}px`);
  assert.match(read('renderer/social/styles.css'), /\.sta-wrap/, 'the bundle carries the partial');
});
