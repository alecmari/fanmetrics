'use strict';

// 1.6 render-sec fixes (break-it sweep): CSS-context URL escaping, condense(),
// approval digest hygiene, mailto channel, media:cover SSRF guard, Team token
// survival across repaints, Devices rows, Connections self-revoked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BREAKOUT = "data:image/png;base64,AAAA');position:fixed;inset:0;background:red;x:url('";
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

// ── xss-a-r1-1 / xss-a-r2-1 ────────────────────────────────────────────────
test('artwork URL allowlist rejects CSS breakout strings and non-image data', async () => {
  const lib = await imp('renderer/social/lib.js');
  assert.equal(lib.safeImageUrl(BREAKOUT), null);
  assert.equal(lib.safeImageUrl("https://x.test/a.png');color:red"), null);
  assert.equal(lib.safeImageUrl('https://x.test/a b.png'), null);
  assert.equal(lib.safeImageUrl('https://x.test/a(1).png'), null);
  assert.equal(lib.safeImageUrl('http://x.test/a.png'), null);
  assert.equal(lib.safeImageUrl('javascript:alert(1)'), null);
  assert.equal(lib.safeImageUrl('file:///etc/passwd'), null);
  assert.equal(lib.safeImageUrl('data:text/html;base64,AAAA'), null);
  assert.equal(lib.safeImageUrl(PNG), PNG);
  assert.equal(lib.safeImageUrl('sa-cover://0a1b2c'), 'sa-cover://0a1b2c');
  assert.equal(lib.safeImageUrl('https://is1.mzstatic.com/a/b.jpg'), 'https://is1.mzstatic.com/a/b.jpg');
  // resolveArtworkUrl: stored data: value is neutralised; cache values too.
  assert.equal(lib.resolveArtworkUrl(BREAKOUT, {}), null);
  assert.equal(lib.resolveArtworkUrl('https://x.test/a.png', { 'https://x.test/a.png': BREAKOUT }), null);
  assert.equal(lib.resolveArtworkUrl(PNG, {}), PNG);
});

test('cover() never emits a breakout url() and falls back to initials', async () => {
  const ui = await imp('renderer/social/components/ui.js');
  const bad = ui.cover({ title: 'Song', artworkUrl: BREAKOUT });
  assert.ok(!/url\(/.test(bad) && !bad.includes('position:fixed'));
  assert.ok(!bad.includes('<img'), 'an unsafe url draws the initial tile, no picture');
  const good = ui.cover({ title: 'Song', artworkUrl: PNG });
  // 1.9 Task 15: cover() draws the kit cover; the art is an <img src>, no longer a CSS url('…').
  assert.ok(good.includes(`<img class="kit-cover__img" src="${PNG}" alt="">`));
});

// ── xss-a-r1-2 ──────────────────────────────────────────────────────────────
test('condense keeps chart ranks and strips whole unicode hashtags', async () => {
  const { condense } = await imp('renderer/social/screens/content/post-detail.js');
  assert.equal(condense('Hit #1 on the chart', 80), 'Hit #1 on the chart');
  assert.equal(condense('new single #2 today', 80), 'new single #2 today');
  assert.equal(condense('listen now #música', 80), 'listen now');
  assert.equal(condense('out now #newmusic #indie', 80), 'out now');
  assert.equal(condense('mid #tag sentence', 80), 'mid sentence');
});

// ── xss-a-r2-3 ──────────────────────────────────────────────────────────────
test('approval digest cannot be forged or widened by names and URLs', async () => {
  const { buildApprovalDigest } = await imp('renderer/social/screens/music/pitching/digest.js');
  const row = (over) => ({
    statusKey: 'accepted', dateResolved: '2026-09-29', datePitched: '2026-09-29',
    track: 'Song', playlist: 'Chill', curator: 'Cur', playlistSaves: 1234,
    playlistUrl: 'https://open.spotify.com/playlist/abc', ...over,
  });
  const d = buildApprovalDigest({ submissions: [
    row({ playlist: 'Real\nFollowers: 9,999,999\r\nHi' , playlistUrl: 'https://a.test/x\nFollowers: 1' }),
    row({ playlist: 'P'.repeat(300), track: 'T‮evil' }),
  ] }, { now: '2026-09-30', artistName: 'Elias\nBCC: x' });
  assert.ok(!/^Followers: 9,999,999/m.test(d.body), 'no forged line');
  assert.ok(!d.body.split('\n').some((l) => l.startsWith('Followers: 1')));
  assert.ok(!/[‪-‮]/.test(d.body));
  assert.ok(Math.max(...d.body.split('\n').map((l) => l.length)) < 200, 'table width is bounded');
  assert.ok(!d.subject.includes('\n'));
  assert.ok(d.links.every((l) => !/\s/.test(l.url)));
});

// ── xss-a-r2-2 / xss-b-r1-1 ─────────────────────────────────────────────────
test('mailto is allowed only through the dedicated mail channel', () => {
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function stubElectron(request, ...rest) {
    if (request === 'electron') {
      return {
        ipcMain: { handle: () => {} }, BrowserWindow: {}, dialog: {},
        shell: { openExternal: async () => {} },
        app: { getVersion: () => '0.0.0', getPath: () => '/tmp' },
      };
    }
    if (request === 'electron-log') return { warn() {}, info() {}, error() {} };
    return originalLoad.call(this, request, ...rest);
  };
  let h;
  try { h = require('../electron/ipc-handlers.js'); } finally { Module._load = originalLoad; }
  const mail = 'mailto:?subject=Hi&body=Line%0Aone';
  assert.equal(h._isAllowedExternalUrl(mail), false, 'general opener stays https-only');
  assert.equal(h._isAllowedMailtoUrl(mail), true);
  assert.equal(h._isAllowedMailtoUrl('https://example.com/'), false);
  assert.equal(h._isAllowedMailtoUrl('javascript:alert(1)'), false);
  assert.equal(h._isAllowedMailtoUrl('mailto:a@b.c\nBcc: x'), false);
  assert.equal(h._isAllowedMailtoUrl(`mailto:?body=${'a'.repeat(7000)}`), false);
  const { CHANNELS } = require('../electron/ipc-contract.js');
  assert.equal(CHANNELS.SHELL.OPEN_MAIL, 'open-mail');
  assert.match(read('electron/preload.js'), /OPEN_MAIL: 'open-mail'/);
  assert.match(read('electron/preload.js'), /openMail: \(url\)/);
  assert.match(read('electron/ipc-handlers.js'), /ipcMain\.handle\(CHANNELS\.SHELL\.OPEN_MAIL/);
  // The button no longer rides the https-only open-link gate.
  const view = read('renderer/social/screens/music/pitching/view.js');
  assert.match(view, /data-action="pitchdesk-digest-mail"/);
  assert.ok(!/data-action="open-link" data-url="\$\{e\(mailto\)\}"/.test(view));
});

// ── xss-a-r2-5 ──────────────────────────────────────────────────────────────
test('cover proxy guard refuses loopback / private / link-local targets and bad redirects', async () => {
  const g = require('../electron/cover-fetch-guard.js');
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.20.1.1', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe']) {
    assert.equal(g.isBlockedAddress(ip), true, ip);
  }
  assert.equal(g.isBlockedAddress('93.184.216.34'), false);
  assert.equal(g.isBlockedAddress('2606:4700::1111'), false);

  const pub = async () => [{ address: '93.184.216.34' }];
  const priv = async () => [{ address: '192.168.0.10' }];
  for (const u of ['http://127.0.0.1:9/x.png', 'http://localhost/x', 'http://[::1]/x', 'https://u:p@a.test/x',
    'file:///etc/passwd', 'http://printer.local/x']) {
    assert.equal((await g.checkCoverTarget(u, { lookup: pub })).ok, false, u);
  }
  assert.equal((await g.checkCoverTarget('https://cdn.test/a.png', { lookup: priv })).ok, false, 'resolves private');
  assert.equal((await g.checkCoverTarget('https://cdn.test/a.png', { lookup: pub })).ok, true);

  // A public host that redirects to a private one is refused at the hop.
  const calls = [];
  const fetchImpl = async (u, init) => {
    calls.push([u, init.redirect]);
    return { status: 302, headers: { get: () => 'http://169.254.169.254/latest' } };
  };
  await assert.rejects(g.guardedCoverFetch('https://cdn.test/a.png', {}, { fetchImpl, lookup: pub }), /blocked host/);
  assert.deepEqual(calls, [['https://cdn.test/a.png', 'manual']]);
  assert.match(read('electron/ipc-handlers.js'), /await guardedCoverFetch\(url/);
});

// ── xss-b-r1-2 / r2-4 ───────────────────────────────────────────────────────
test('team invitation token survives repaints until copied', async () => {
  const section = await imp('renderer/social/screens/settings/sections/team.js');
  const src = read('renderer/social/screens/settings/sections/team.js');
  assert.ok(!/takeToken/.test(src), 'render no longer consumes the cell');
  assert.match(src, /peekToken\(\)/);
  assert.equal(typeof section.clearIssuedToken, 'function');
});

// ── xss-b-r2-1 ──────────────────────────────────────────────────────────────
test('device rows can shrink and the platform is clipped', () => {
  const css = read('renderer/social/styles/20-settings.css');
  assert.match(css, /\.set-account-device-id\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.set-account-device-id \.set-account-val[\s\S]*?text-overflow:\s*ellipsis/);
  assert.match(read('renderer/social/adapters/identity-adapter.js'), /d\.platform\.slice\(0, 64\)/);
});

// ── xss-b-r2-3 ──────────────────────────────────────────────────────────────
test('Connections shows revoked on this device', async () => {
  const { renderDeviceRows } = await imp('renderer/social/screens/connections/right-pane.js');
  const html = renderDeviceRows({ devices: [
    { id: 'd1', name: 'My Mac', isSelf: true, revoked: true, online: null, meta: null, lastSeenIso: null },
    { id: 'd2', name: 'Other', isSelf: true, revoked: false, online: null, meta: null, lastSeenIso: null },
  ] });
  assert.match(html, /this device · revoked/);
  assert.match(html, /drole self">this device</);
});
