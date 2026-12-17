'use strict';

// Status 2026-10-01, revision 1 (critic findings M1–M5, L1–L5): the summary
// verb agrees with its count, the schedule cause names only scheduled
// accounts, two accounts on one platform read differently, a long handle
// widens the chip track instead of breaking, the open detail escapes every
// value, and amber fills avoid the olive --warn in light themes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const rm = require('../electron/v2/read-models/status-read-model');

let V; let A;
test.before(async () => {
  V = await import(url('screens/status/view.js'));
  A = await import(url('adapters/status-adapter.js'));
});

const HOSTILE = '<img src=x onerror=alert(1)>"\'&';
const NOW = Date.parse('2026-09-30T18:00:00Z');
const OLD = { at: '2026-09-26T18:00:00Z' };

function vmWith(artists, over = {}) {
  const raw = { ...rm.buildStatus({
    nowMs: NOW,
    collector: { artists },
    settings: { autoScrapeEnabled: false, autoScrapeHour: 6, workspaceTimezone: 'UTC' },
    backups: { newest: null, count: 0 },
    disk: { freeBytes: 500e9, totalBytes: 1000e9, appDataBytes: 1e9 },
    updater: { state: 'idle', currentVersion: '1.6.0' },
    version: '1.6.0',
    ...over,
  }), notify: { enabled: true } };
  return A.buildStatusVM({ raw, role: 'writer', nowMs: NOW });
}

const conn = (key, base, grade, handle = null, extra = {}) => ({ key, platformKey: key.split(':')[1], base, lane: key.split(':')[0], enabled: true, handle, persona: null, grade, lastCollected: OLD, ...extra });

test('rev1 M4: "1 needs you", "2 need you"', () => {
  const one = vmWith([{ accountId: 'a', name: 'A', connections: [conn('auto:instagram', 'instagram', 'missing')] }]);
  const p1 = one.verdict.summary.find((p) => p.tone === 'bad');
  assert.equal(`${p1.n} ${p1.words}`, '1 needs you');
  const two = vmWith([{ accountId: 'a', name: 'A', connections: [conn('auto:instagram', 'instagram', 'missing')] }], { sheetsLast: { at: '2026-09-28T10:00:00Z', ok: false, error: 'x' }, settings: { autoScrapeEnabled: false, sheetsServiceAccountJsonPath: '/k', sheetsSpreadsheetId: 's', sheetsAutoSyncEnabled: true } });
  const p2 = two.verdict.summary.find((p) => p.tone === 'bad');
  assert.ok(p2.n >= 2);
  assert.equal(p2.words, 'need you');
  assert.match(V.renderStatus(two), new RegExp(`${p2.n}</b> need you`));
});

test('rev1 M3: the schedule cause counts only scheduled accounts; hand-captured ones are named behind the ⓘ', () => {
  const vm = vmWith([{ accountId: 'a', name: 'Delia Marsh', connections: [
    conn('auto:instagram', 'instagram', 'missing', 'delia'),
    conn('auto:tiktok', 'tiktok', 'incomplete', 'delia'),
    conn('team:groover', 'groover', 'missing'),
    conn('team:submithub', 'submithub', 'missing'),
  ] }]);
  const cap = vm.rows.find((r) => r.key === 'captures');
  assert.equal(cap.fig.cause.text, 'Schedule is off, so 2 scheduled accounts are behind');
  assert.match(cap.fig.cause.tip, /Groover and SubmitHub are captured by hand/);
  assert.equal(cap.fig.cause.fix.label, 'Schedule settings…');
  assert.equal(vm.rows.find((r) => r.key === 'schedule').fix.label, 'Turn on…');
  // Only hand-captured accounts behind: the schedule is not blamed.
  const manual = vmWith([{ accountId: 'a', name: 'A', connections: [conn('team:groover', 'groover', 'missing'), conn('auto:instagram', 'instagram', 'current', null, { lastCollected: { at: '2026-09-30T17:00:00Z' } })] }]);
  assert.equal(manual.rows.find((r) => r.key === 'captures').fig.cause, null);
  assert.equal(manual.rows.find((r) => r.key === 'schedule').state, 'off');
});

test('rev1 L4: two Spotify accounts read differently (the hand-captured one is "for Artists"); display names get no "@"', () => {
  const vm = vmWith([{ accountId: 'a', name: 'Delia Marsh', connections: [
    conn('auto:spotify', 'spotify', 'incomplete', 'Delia Marsh'),
    conn('team:spotify', 'spotify', 'incomplete'),
  ] }]);
  const items = vm.rows.find((r) => r.key === 'captures').fig.groups.flatMap((g) => g.items);
  assert.deepEqual(items.map((i) => i.label).sort(), ['Delia Marsh', 'Spotify for Artists']);
  const html = V.renderStatus(vm, { open: { captures: true } });
  assert.doesNotMatch(html, /@Delia Marsh/);
  assert.match(html, /title="[^"]*Spotify for Artists[^"]*captured by hand"/);
});

test('rev1 M5: a long handle widens the whole chip track (one width for every chip), never breaks', () => {
  const vm = vmWith([{ accountId: 'a', name: 'Elias', connections: [
    conn('auto:instagram', 'instagram', 'missing', '@themrsynthmanofficial'),
    conn('auto:instagram_2', 'instagram', 'incomplete', '@max'),
  ] }]);
  const html = V.renderStatus(vm, { open: { captures: true } });
  const tracks = [...html.matchAll(/class="sta-accts" style="grid-template-columns:repeat\(auto-fill, minmax\(min\(100%, (\d+)px\), 1fr\)\)"/g)].map((m) => Number(m[1]));
  assert.equal(tracks.length, 2, 'both groups share the track');
  assert.equal(new Set(tracks).size, 1);
  assert.ok(tracks[0] > 196 && tracks[0] < 320);
  // Short labels keep the CSS default.
  const short = V.renderStatus(vmWith([{ accountId: 'a', name: 'M', connections: [conn('auto:x', 'x', 'missing', 'm')] }]), { open: { captures: true } });
  assert.match(short, /class="sta-accts">/);
});

test('rev1 L5: the OPEN detail escapes hostile handles, artist names and personas', () => {
  const vm = vmWith([
    { accountId: 'a', name: HOSTILE, connections: [
      conn('auto:instagram', 'instagram', 'missing', HOSTILE, { persona: { name: HOSTILE, primary: false } }),
      conn('auto:instagram_2', 'instagram', 'incomplete', HOSTILE),
      conn('team:groover', 'groover', 'missing'),
    ] },
    { accountId: 'b', name: 'B', connections: [conn('auto:tiktok', 'tiktok', 'missing', HOSTILE)] },
  ]);
  const html = V.renderStatus(vm, { open: { captures: true } });
  assert.match(html, /data-detail="captures"/);
  assert.match(html, /class="sta-cause"/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html.replace(/"[^"]*"/g, '""').replace(/>[^<]*</g, '><'), /\son[a-z]+\s*=/i);
  assert.match(html, /&lt;img src=x/);
});

test('rev1 M1: amber fills and glyphs avoid the olive --warn in light themes', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-status.css'), 'utf8');
  assert.match(css, /\.sta-seg--warn \{ background: var\(--warn-static\); \}/);
  assert.match(css, /\.sta-ic--warn \{[^}]*color: var\(--warn-icon\)/);
  assert.doesNotMatch(css, /\.sta-grp--warn \.sta-grp-l/, 'group names are words in text colour; the swatch carries the tone');
  assert.doesNotMatch(css, /sta-cell/, 'no per-account squares');
});
