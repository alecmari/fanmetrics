'use strict';

// fix16 mop-up, revision 2 — the critic's variants of the first-round fixes,
// kept as permanent tests:
//   C1  _editionMessage redacts JSON-quoted, URL-encoded, space-separated and
//       known-shape credentials (a Graph error body is put into a message)
//   C2  the PDF CSP meta is never placed after a doctype the HTML parser
//       ignores (JS \s whitespace that HTML does not treat as whitespace)
//   C3  a profile URL typed without a scheme is kept (as https), not dropped
//   C4  status words containing sid/sig/auth/session are not redacted
//   C5  an inherent id clash is not re-downloaded for a head that applied
//       before it (the org head)
//   C6  a failed membership read for another account never yields a confirmed
//       writer from this Mac's local workspace role
//   C7  the capture panel's own escaper drops bidi controls too
//   C8  the keepTarget merge flow, driven step by step, and the confirm says
//       what is set aside
//   C9  nested settings drop pw/bearer/cookie keys and embedded home paths
// No network, no Electron, no live profile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installElectronStub, makeTempBase, cleanup } = require('./helpers/concurrency');
const { createFakeEditionRelay } = require('./helpers/fake-edition-relay');

const BASE = makeTempBase('fix16-mopup-r2');
installElectronStub(BASE);
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }
process.on('exit', () => cleanup(BASE));

const ROOT = path.resolve(__dirname, '..');
const R = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);

test('C1: credential text in any common form never leaves the Mac in an edition message', () => {
  const { _editionMessage: m } = require('../electron/v2/read-models/presentation/collection/collector-status');
  const cases = {
    'HTTP 401 {"access_token":"SECRET1","x":1}': 'SECRET1',
    "token 'SECRET2' rejected": 'SECRET2',
    'Authorization: Token SECRET3': 'SECRET3',
    'failed with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab': 'ghp_',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123': 'eyJ',
    'x-api-key SECRET4 invalid': 'SECRET4',
    'sessionid%3DSECRET5': 'SECRET5',
    'wss://ws.example/x?token=SECRET6': 'SECRET6',
    'cookie sessionid=SECRET7; csrftoken=SECRET8': 'SECRET',
    'password is SECRET9': 'SECRET9',
    'Bearer: SECRET10': 'SECRET10',
    "{'client_secret': 'S11'}": 'S11',
    'graph error EAAGm0PX4ZCpsBAKZCZBabcdefghij12345 expired': 'EAAG',
    '/users/alec/x': 'alec',
    '\\\\server\\share\\alec\\x': 'alec',
    '/root/.config/x': '/root',
    '/private/tmp/claude-501/x/y': 'claude-501',
    '/tmp/abc/storage.json': 'abc',
  };
  for (const [input, leak] of Object.entries(cases)) {
    const out = m(input);
    assert.ok(!out.includes(leak), `${JSON.stringify(input)} leaked ${leak}: ${out}`);
  }
  // The shape src/scrapers/facebook-graph.js builds from a response body.
  const body = JSON.stringify({ error: { message: 'bad', access_token: 'EAAsecretvalue' } });
  assert.ok(!m(`facebook-graph: HTTP 400 — ${body.slice(0, 300)}`).includes('EAAsecretvalue'));
});

test('C4: honest status words are not over-redacted', () => {
  const { _editionMessage: m } = require('../electron/v2/read-models/presentation/collection/collector-status');
  for (const s of [
    'Outside: 3 posts skipped', 'Upload signal: weak', 'Author: Delia', 'design: v2',
    'Spotify needs a token refresh', 'Login session: expired', 'Song key: C minor',
    'Timeout 30000ms exceeded', 'HTTP 401 from https://api.spotify.com/v1/me',
  ]) assert.equal(m(s), s);
});

test('C2: non-HTML whitespace before the doctype cannot push the CSP meta into <body>', () => {
  const H = require('../electron/ipc-handlers');
  const inputs = [
    ' <!doctype html><img src=https://evil.test/a>',
    '\v<!doctype html><img src=https://evil.test/a>',
    '<!-- x -->　<!doctype html><link rel=stylesheet href=https://evil.test/x.css>',
  ];
  for (const html of inputs) {
    const out = H._withPdfCsp(html);
    assert.ok(out.startsWith('<meta http-equiv="Content-Security-Policy"'), `meta first: ${JSON.stringify(out.slice(0, 80))}`);
  }
  // Real HTML whitespace and a leading comment still keep the doctype first.
  assert.match(H._withPdfCsp('\n\t <!doctype html><p>x</p>'), /^\n\t <!doctype html><meta /);
  assert.match(H._withPdfCsp('<!-- a -->\r\n<!doctype html><p>x</p>'), /^<!-- a -->\r\n<!doctype html><meta /);
});

test('C3: a scheme-less profile URL survives export and import as https', () => {
  const sp = require('../electron/setup-profile');
  assert.equal(sp._safeProfileUrl('instagram.com/foo'), 'https://instagram.com/foo');
  assert.equal(sp._safeProfileUrl('www.tiktok.com/@a'), 'https://www.tiktok.com/@a');
  assert.equal(sp._safeProfileUrl('open.spotify.com/artist/1?si=abc'), 'https://open.spotify.com/artist/1');
  assert.equal(sp._safeProfileUrl('javascript:alert(1)'), null);
  assert.equal(sp._safeProfileUrl('file:///Users/a/x'), null);
  assert.equal(sp._safeProfileUrl('not a url'), null);
  assert.equal(sp._sanitizePlatforms({ youtube: { url: 'youtube.com/@x' } }).youtube.url, 'https://youtube.com/@x');
});

test('C9: nested settings drop pw/bearer/cookie keys and name no home directory', () => {
  const wt = require('../electron/workspace-transfer');
  const clean = wt._stripSecretKeys(wt._sanitizeSettings({
    workspaceName: { deep: { pw: 'p', bearer: 'Bearer z', sessionCookie: 'c', note: 'see /Users/alec/x.json', author: 'K', creds: { user: 'u', pw: 'p' } } },
  }));
  const s = JSON.stringify(clean);
  for (const leak of ['"pw"', 'Bearer', '"sessionCookie"', '/Users/', 'alec']) assert.ok(!s.includes(leak), `${leak} leaked: ${s}`);
  assert.equal(clean.workspaceName.deep.note, 'see ~/x.json');
  assert.equal(clean.workspaceName.deep.author, 'K', 'a key that merely contains "auth" stays');
  assert.equal(clean.workspaceName.deep.creds.user, 'u');
});

test('C6: a failed read for another account never becomes a confirmed writer from the local role', async () => {
  const { deriveCollectRole: d } = await import(R('state/collect-role.js'));
  const foreign = { role: 'writer', account: 'alec', orgId: 'A' };
  assert.deepEqual(d({ signedIn: true, memberships: null, workspaceRole: 'owner', lastConfirmed: foreign, account: 'boss' }),
    { role: 'reader', source: 'default', confirmed: false });
  assert.deepEqual(d({ signedIn: true, memberships: null, workspaceRole: 'admin', lastConfirmed: foreign, orgId: 'B' }),
    { role: 'reader', source: 'default', confirmed: false });
  // The same account, or no remembered answer, keeps the local role.
  // FU-BOOT rev2 (N2): in this Mac's org. With no org known it is a reader.
  assert.equal(d({ signedIn: true, memberships: null, workspaceRole: 'owner', lastConfirmed: foreign, account: 'alec', orgId: 'A' }).role, 'writer');
  assert.equal(d({ signedIn: true, memberships: null, workspaceRole: 'owner', account: 'alec', orgId: 'A' }).role, 'writer');
  assert.equal(d({ signedIn: true, memberships: null, workspaceRole: 'owner', lastConfirmed: foreign, account: 'alec' }).role, 'reader');
  assert.equal(d({ signedIn: true, memberships: null, workspaceRole: 'owner', account: 'alec' }).role, 'reader');
  // FU-BOOT rev1 (C3): with no account to check against (identity read
  // failed), the local role names the DB's owner, not who is signed in.
  assert.deepEqual(d({ signedIn: true, memberships: null, workspaceRole: 'owner' }), { role: 'reader', source: 'default', confirmed: false });
  // A live answer still decides.
  assert.equal(d({ signedIn: true, memberships: [{ orgId: 'A', role: 'owner' }], lastConfirmed: foreign, account: 'boss' }).role, 'writer');
});

test('C7: the capture panel escaper drops bidi controls', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/social/capture-panel/panel.js'), 'utf8');
  const fnSrc = /function escapeHtml\(value\) \{[\s\S]*?\n\}/.exec(src);
  assert.ok(fnSrc, 'panel.js has its own escapeHtml');
  const escapeHtml = new Function(`${fnSrc[0]}; return escapeHtml;`)();
  assert.equal(escapeHtml('A‮gnp.exe‬ <b> ⁦x⁩'), 'Agnp.exe &lt;b&gt; x');
});

test('C8: "Keep B\'s readings" runs preview → choice → re-preview → confirm (saying what is set aside) → merge', async () => {
  const A = await import(R('overlays/artist-window-actions.js'));
  const T = await import(R('overlays/artist-tools.js'));
  const calls = [];
  const okPv = { ok: true, planKey: 'k2', from: { name: 'Dup' }, to: { name: 'Real' }, summary: { posts: 2 } };
  const io = {
    previewMerge: async (f, t, o) => { calls.push(['preview', f, t, o || null]); return o && o.keepTarget ? okPv : { ok: false, error: 'Different readings. Choose "Keep Real\'s readings for those days".', canKeepTarget: true, keepTargetLabel: 'Keep Real\'s readings for those days' }; },
    confirmModal: async (o) => { calls.push(['confirm', o.confirmLabel, o.message]); return true; },
    runMerge: async (f, t, k, o) => { calls.push(['merge', f, t, k, o]); return { ok: true, undoToken: 'abcdef12' }; },
  };
  const done = await A.mergeArtistFlow('dup', 'real', io);
  assert.equal(done.res.undoToken, 'abcdef12');
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [
    ['preview', 'dup'], ['confirm', 'Keep Real\'s readings for those days'], ['preview', 'dup'], ['confirm', 'Merge artists'], ['merge', 'dup'],
  ]);
  assert.deepEqual(calls[2][3], { keepTarget: true });
  assert.deepEqual(calls[4].slice(3), ['k2', { keepTarget: true }]);
  assert.match(calls[3][2], /Real’s is kept and Dup’s is set aside \(Undo brings it back\)/);
  // Declining the choice merges nothing.
  calls.length = 0;
  const declined = await A.mergeArtistFlow('dup', 'real', { ...io, confirmModal: async () => false });
  assert.equal(declined, null);
  assert.ok(!calls.some((c) => c[0] === 'merge'));
  // A plain merge's confirm does not mention it.
  assert.doesNotMatch(T.mergePreviewMessage(okPv), /set aside/);
});

test('C5: an inherent id clash is tried once per check even when the org head applied first', async () => {
  const { generateDeviceKeys } = require('../electron/shared/device-crypto');
  const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
  const build = require('../electron/v2/sync/edition-build');
  const { createEditionPublisher } = require('../electron/v2/sync/edition-publisher');
  const { createEditionReceiver } = require('../electron/v2/sync/edition-receiver');
  const NOW = '2026-09-30T00:00:00Z';
  const freshDb = (name) => { const f = path.join(BASE, name); bootstrap(f); closeDatabase(); return f; };
  const open = (f) => { const db = new DatabaseSync(f); db.exec('PRAGMA foreign_keys = ON'); return db; };
  const insertPost = (db, acct, ext) => db.prepare('INSERT INTO posts (account_id,platform_key,base_platform,external_post_id,canonical_key,indexed_at) VALUES (?,?,?,?,?,?)')
    .run(acct, 'tiktok', 'tiktok', ext, `ck-${ext}`, NOW);

  const keys = generateDeviceKeys('w');
  const relay = createFakeEditionRelay({ devices: {
    'install-w': { id: 'dev-w', publicKey: keys.signPub, writer: true },
    'install-r': { id: 'dev-r', publicKey: 'x', writer: false },
  } });
  const wfile = freshDb('c5-w.db');
  const W = open(wfile);
  W.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-a', 'A', NOW, NOW);
  insertPost(W, 'acct-a', 'p-writer');
  const pub = createEditionPublisher({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, installId: 'install-w', isWriter: true }),
    getSigningKey: async () => keys.signPrivPkcs8,
    sourceDbPath: wfile,
    recordBuilt: (r) => build.recordBuiltEdition(W, r),
    workDir: path.join(BASE, 'c5-work'),
    getAccounts: () => ({ accounts: [{ id: 'acct-a', name: 'A', platforms: {} }] }),
    getSettings: () => ({ workspaceName: 't' }),
  });
  await pub.publishNow();

  // The reader holds its own post under the same row id, outside any partition.
  const R2 = open(freshDb('c5-r.db'));
  R2.prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('acct-local', 'Local', NOW, NOW);
  insertPost(R2, 'acct-local', 'p-reader-own');
  const downloads = [];
  const realDownload = relay.storage.download.bind(relay.storage);
  relay.storage.download = async (bucket, p) => { downloads.push(p); return realDownload(bucket, p); };
  const recv = createEditionReceiver({
    relay,
    getContext: async () => ({ signedIn: true, orgId: relay.orgId, isWriter: false, role: 'reader', deviceId: 'dev-r' }),
    getDb: () => R2,
    statePath: path.join(BASE, 'c5-r-state.json'),
    applyOptions: { applyRoster: false, applySettings: false },
  });
  const res = await recv.checkNow();
  const heads = await relay.rpc('edition_heads_since', { p_org_id: relay.orgId, p_since: null });
  const artistHead = heads.find((h) => h.partition_key !== 'org');
  const orgHead = heads.find((h) => h.partition_key === 'org');
  assert.ok(artistHead && orgHead, JSON.stringify(heads));
  assert.equal(downloads.filter((p) => p === orgHead.object_path).length, 1, 'org applied once');
  assert.equal(downloads.filter((p) => p === artistHead.object_path).length, 1,
    `an inherent clash is not re-downloaded for the org head: ${JSON.stringify(downloads)} ${JSON.stringify(res)}`);
  assert.deepEqual(res.results.map((r) => [r.partition === 'org' ? 'org' : 'artist', r.status, r.code || null]),
    [['org', 'applied', null], ['artist', 'refused', 'E_EDITION_COLLISION']]);
  assert.equal(R2.prepare('SELECT COUNT(*) n FROM posts WHERE external_post_id = ?').get('p-reader-own').n, 1, 'the reader\'s own row is untouched');
  W.close();
  R2.close();
});
