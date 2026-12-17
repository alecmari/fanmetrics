'use strict';

// 1.6 render-sec revision 2 (critic): built CSS bundle carries the device-row
// rules, label-only ellipsis, Connections rows shrink, condense() on combining
// scripts and surrogate-safe cuts, SSRF transition forms and connect-time
// pinning, mailto shape, token lifecycle through the copy handler, device
// adapter 'this device' only by deviceId.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the BUILT bundle carries the device-row rules (css:build was run)', () => {
  const bundle = read('renderer/social/styles.css');
  assert.match(bundle, /\.set-account-device-id\s*\{[^}]*min-width:\s*0/);
  assert.match(bundle, /\.set-account-label\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.match(bundle, /\.cnxr \.dev \{[^}]*minmax\(0, 1fr\)/);
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, ['scripts/check-css.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('only the device label truncates; the badges are siblings that do not shrink', () => {
  const css = read('renderer/social/styles/20-settings.css');
  assert.match(css, /\.set-account-device-id \.set-account-val > :not\(\.set-account-label\)\s*\{\s*flex-shrink:\s*0/);
  assert.match(read('renderer/social/screens/settings/account.js'),
    /<span class="set-account-label">\$\{escapeHtml\(label\)\}<\/span>\$\{marks\}/);
});

test('Connections device rows can shrink on long teammate strings', () => {
  const css = read('renderer/social/styles/22-connections-right.css');
  assert.match(css, /grid-template-columns:\s*10px minmax\(0, 1fr\) auto/);
  assert.match(css, /\.cnxr \.dmeta \{[^}]*text-overflow:\s*ellipsis/);
  assert.match(css, /\.cnxb \.cnx-cols \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

test('condense handles NFD, Devanagari, ordinals, adjacent and parenthesised tags', async () => {
  const { condense, clip } = await imp('renderer/social/screens/content/post-detail.js');
  assert.equal(condense('new #música', 80), 'new');
  assert.equal(condense('new #música', 80), 'new');
  assert.equal(condense('नया गाना #संगीत', 80), 'नया गाना');
  assert.equal(condense('#1st place', 80), '#1st place');
  assert.equal(condense('Out now!#newmusic', 80), 'Out now!');
  assert.equal(condense('(#tag) hello', 80), '() hello');
  assert.equal(condense('Hit #1 today', 80), 'Hit #1 today');
  // never cut a surrogate pair in half
  const long = '\u{1F525}'.repeat(30);
  for (const out of [condense(long, 9), clip(long, 9)]) {
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(out), JSON.stringify(out));
  }
});

test('SSRF guard: IPv6 transition forms embedding a blocked IPv4 are refused', () => {
  const g = require('../electron/cover-fetch-guard.js');
  for (const ip of ['64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', '2002:c0a8:101::', '::ffff:0:7f00:1',
    '::ffff:7f00:1', '::7f00:1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '64:ff9b:1::1']) {
    assert.equal(g.isBlockedAddress(ip), true, ip);
  }
  for (const ip of ['64:ff9b::808:808', '2002:808:808::', '::ffff:8.8.8.8', '2606:4700::1111']) {
    assert.equal(g.isBlockedAddress(ip), false, ip);
  }
});

test('SSRF guard: the connection itself is pinned (rebinding refused at connect time)', async () => {
  const g = require('../electron/cover-fetch-guard.js');
  const srv = http.createServer((_q, r) => { r.end('hit'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  let hit = false;
  srv.on('request', () => { hit = true; });
  try {
    // 'localhost' resolves to loopback at connect time: refused by the socket lookup.
    await assert.rejects(g.pinnedFetch(`http://localhost:${port}/x`, {}), /blocked host/);
    assert.equal(hit, false);
  } finally {
    srv.close();
  }
  assert.match(read('electron/cover-fetch-guard.js'), /fetchImpl = pinnedFetch/);
});

test('mailto channel accepts only an empty-path subject/body draft', () => {
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function stub(request, ...rest) {
    if (request === 'electron') {
      return { ipcMain: { handle: () => {} }, BrowserWindow: {}, dialog: {}, shell: { openExternal: async () => {} },
        app: { getVersion: () => '0.0.0', getPath: () => '/tmp' } };
    }
    if (request === 'electron-log') return { warn() {}, info() {}, error() {} };
    return originalLoad.call(this, request, ...rest);
  };
  let h;
  try { h = require('../electron/ipc-handlers.js'); } finally { Module._load = originalLoad; }
  assert.equal(h._isAllowedMailtoUrl('mailto:?subject=Hi&body=x'), true);
  assert.equal(h._isAllowedMailtoUrl('mailto:x@y.test?subject=Hi'), false, 'no recipient');
  assert.equal(h._isAllowedMailtoUrl('mailto:?attach=/etc/passwd&body=x'), false, 'no other headers');
  assert.equal(h._isAllowedMailtoUrl('mailto:?bcc=a@b.c&body=x'), false);
});

test('mail fallback: toast follows the refusal code and the clipboard is checked', async () => {
  const src = read('renderer/social/screens/music/pitching/handlers.js');
  assert.match(src, /TOO_LONG[\s\S]{0,80}too long for a mail link/);
  assert.match(src, /typeof navigator\.clipboard\.writeText !== 'function'/);
  const view = read('renderer/social/screens/music/pitching/view.js');
  assert.ok(!/buildDigestMailto/.test(view), 'dead import and variable are gone');
});

test('token lifecycle: failed copy keeps it, successful copy clears it', async () => {
  const section = await imp('renderer/social/screens/settings/sections/team.js');
  const TOKEN = 'inv_lifecycle_0123456789';
  const base = () => ({
    identity: { available: true, enabled: true, signedIn: true, established: true, loadError: null },
    draft: { email: 'a@b.test', role: 'manager' }, issued: null, busy: false, notice: null, error: null,
  });
  const ctx = { settingsChassis: { team: base() }, _render() {} };
  const prior = globalThis.window;
  globalThis.window = { api: { v2: { team: { inviteIssue: async () => ({ ok: true, invitation: {
    invitationId: 'a1b2c3d4-0000-4000-8000-000000000001', token: TOKEN, expiresAt: '2026-08-29T14:32:00.000Z',
    email: 'a@b.test', role: 'manager', reinvite: false, existingRole: null } }) } } } };
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNav = (clipboard) => Object.defineProperty(globalThis, 'navigator', { value: { clipboard }, configurable: true });
  try {
    section.clearIssuedToken();
    await section.teamSectionActions['sn-team-invite-issue'](null, ctx, 'click');
    assert.ok(section.renderTeamSection(ctx.settingsChassis, {}).includes(TOKEN));
    // clipboard throws: still on screen afterwards
    setNav({ writeText: async () => { throw new Error('denied'); } });
    await section.teamSectionActions['sn-team-invite-copy'](null, ctx, 'click');
    assert.ok(section.renderTeamSection(ctx.settingsChassis, {}).includes(TOKEN), 'failed copy keeps the token');
    // clipboard succeeds: cell emptied, next render says shown once
    let copied = null;
    setNav({ writeText: async (t) => { copied = t; } });
    await section.teamSectionActions['sn-team-invite-copy'](null, ctx, 'click');
    assert.equal(copied, TOKEN);
    const after = section.renderTeamSection(ctx.settingsChassis, {});
    assert.ok(!after.includes(TOKEN));
    assert.match(after.replace(/&nbsp;/g, ' '), /shown once/i);
  } finally {
    section.clearIssuedToken();
    if (prior === undefined) delete globalThis.window; else globalThis.window = prior;
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc); else delete globalThis.navigator;
  }
});

test('device adapter: "this device" comes only from a deviceId match', async () => {
  const src = read('renderer/social/adapters/settings-device-adapter.js');
  assert.ok(!/labelIsUseful/.test(src));
  assert.ok(!/m\.isSelf === true/.test(src));
  assert.match(src, /const isSelf = !!selfDeviceId && id === selfDeviceId/);
});
